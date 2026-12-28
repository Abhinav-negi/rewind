// One game's review: overall report, board with eval bar and players, coach card, move list, eval graph and controls.
// Position 0 doubles as the report screen: its card carries "Start review".
import { Chess } from "chess.js";
import type { Key } from "@lichess-org/chessground/types";
import { colorOf, resultFor } from "../../lib/chesscom.ts";
import { analyse } from "../../lib/engine.ts";
import { get } from "../../lib/store.ts";
import { prioritize, status, subscribe } from "../../lib/queue.ts";
import { parseGame, fmtEval, winPercent, basicGrade } from "../../lib/review.ts";
import { GRADES, ORDER } from "../../lib/grades.ts";
import { ENGINE_ID } from "../../lib/types.ts";
import type { Analysis, Color, Game, GameReview, Grade, Line, MoveReview, Phase } from "../../lib/types.ts";
import { state, gameById, reviewOf } from "../data.ts";
import { allowMoves, makeBoard, type Board } from "../board.ts";
import { retry, type Retry, type RetryState } from "../retry.ts";
import { esc, icon, badge, cap, tcLabel, ago, resultText, fmtClock, fmtSpent, openingFromPgn } from "../ui.ts";
import { topbar } from "./shell.ts";

const FIXABLE = new Set<Grade>(["inaccuracy", "mistake", "miss", "blunder"]);
const QUIET = new Set<Grade>(["best", "excellent", "good", "book"]); // badges drawn softer in the move list
// Said when review.ts has no note of its own for the move.
const PLAIN: Partial<Record<Grade, string>> = {
  best: "The engine's first choice here.", excellent: "Almost as strong as the best move.",
  good: "A sound move, with something a little stronger available.", book: "A known opening move.",
};
const PHASES: Phase[] = ["opening", "middlegame", "endgame"];
const DOTS: Partial<Record<Grade, string>> = { mistake: "diamond", miss: "triangle", blunder: "circle" }; // shape, not colour alone
const H = 64;

const moveNo = (ply: number) => `${Math.ceil(ply / 2)}${ply % 2 ? "." : "…"}`;
const sym = (g?: Grade) => (g && /^[!?]+$/.test(GRADES[g].sym) ? GRADES[g].sym : "");

export function review(root: HTMLElement, uuid: string): () => void {
  let alive = true;
  const stops: (() => void)[] = [];
  root.dataset.view = "review";
  root.innerHTML = `${topbar({ back: "#/", backLabel: "Back to games", chip: false })}<main class="review"><p class="loading muted">Loading game…</p></main>`;

  void (async () => {
    const game = await gameById(uuid).catch(() => undefined);
    if (!alive) return;
    const gone = (title: string, text: string) => {
      root.querySelector("main")!.innerHTML = `<div class="gone glass"><h1>${title}</h1><p class="muted">${text}</p><a class="btn btn-tinted" href="#/">Back to games</a></div>`;
    };
    if (!game || !colorOf(game, state.user)) return gone("Game not found", `It isn't saved on this device for ${esc(state.user)}.`);
    try { stops.push(mount(root, game)); }
    catch (e) { console.error(e); gone("Can't open this game", "Its moves couldn't be read."); }
  })();
  return () => { alive = false; stops.forEach((f) => f()); };
}

function mount(root: HTMLElement, game: Game): () => void {
  let alive = true;
  const me = colorOf(game, state.user)!, them: Color = me === "white" ? "black" : "white";
  const { fens, moves: parsed } = parseGame(game.pgn);
  const n = parsed.length;
  let rv: GameReview | undefined, an: Analysis | undefined;
  let ply = 0;
  let board: Board | undefined, rt: Retry | undefined, checked = false, broken = false, redo = ""; // redo: where a deeper second review stands, "" = not asked for
  // Free play: your own moves from game position `base`. Going back to the game clears it.
  type Step = { uci: string; san: string; fen: string; eval?: Line; grade?: Grade; end?: "Checkmate" | "Draw" };
  let ex: { base: number; baseEval?: Line; line: Step[] } | undefined, exToken = 0;

  const tcl = tcLabel(game.timeControl);
  const result = resultText(game, me, resultFor(game, state.user));
  const sub = `${esc(cap(game.timeClass))}${tcl ? " " + esc(tcl) : ""} · ${ago(game.end)}`;
  const strip = (c: Color) => `<div class="pstrip" data-side="${c}"><span class="disc ${c}"></span><span class="pname">${esc(game[c].username)}</span><span class="prating num">${esc(game[c].rating)}</span><span class="spacer"></span><span class="clock num"></span></div>`;
  root.innerHTML = `${topbar({ back: "#/", backLabel: "Back to games", title: `vs ${esc(game[them].username)}`, sub, chip: false })}
  <main class="review game">
    <section class="stage" aria-label="Board">
      <div class="evalbar v${me === "black" ? " flip" : ""}"><div class="fill"></div></div>
      <div class="board-col">
        ${strip(them)}
        <div class="evalbar h"><div class="fill"></div></div>
        <div class="board main-board" role="img"></div>
        ${strip(me)}
      </div>
    </section>
    <aside class="side" aria-label="Move by move">
      <section class="sec movecard" aria-label="Current move" aria-live="polite"></section>
      <section class="sec movelist" aria-label="Moves"><div class="moves"></div></section>
      <section class="sec graph" aria-label="Evaluation over the game"></section>
      <nav class="dock controls" aria-label="Move controls">
        <button class="icon-btn" type="button" data-go="first" aria-label="First: back to the report">${icon("first")}</button>
        <button class="icon-btn" type="button" data-step="-1" aria-label="Previous move">${icon("prev")}</button>
        <button class="icon-btn" type="button" data-step="1" aria-label="Next move">${icon("next")}</button>
        <button class="icon-btn" type="button" data-go="last" aria-label="Last move">${icon("last")}</button>
        <button class="btn btn-primary" type="button" data-next disabled>Next mistake</button>
      </nav>
    </aside>
    <aside class="sec report" aria-label="Overall review"></aside>
  </main>`;
  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const card = $(".movecard"), list = $(".movelist"), graph = $(".graph"), boardEl = $(".main-board");
  board = makeBoard(boardEl, me);

  const mv = (p: number): MoveReview | undefined => rv?.moves[p - 1];
  const mistakes = () => (rv?.moves ?? []).filter((m) => m.color === me && FIXABLE.has(m.grade)).map((m) => m.ply);

  // ---------- parts ----------
  function report() {
    const player = (c: Color) => `<th scope="col"><span class="pname">${esc(game[c].username)}</span><span class="prating num"><span class="disc ${c}"></span>${esc(game[c].rating)}${c === me ? " · You" : ""}</span></th>`;
    const row = (label: string, value: (c: Color) => string, cls = "") => {
      const td = (c: Color) => { const v = value(c); return `<td class="num${v === "0" || v === "–" ? " zero" : ""}">${v}</td>`; };
      return `<tr class="${cls}">${td(me)}<th scope="row">${label}</th>${td(them)}</tr>`;
    };
    const opening = rv?.opening?.name ?? openingFromPgn(game.pgn);
    $(".report").innerHTML = `<header class="rp-head"><h1>${result}</h1>${opening ? `<p class="muted">${esc(opening)}</p>` : ""}</header>
      <table class="rp-table rp-acc"><caption class="sr">Players and accuracy</caption>
        <thead><tr>${player(me)}<td></td>${player(them)}</tr></thead>
        <tbody>${row("Accuracy", (c) => rv?.accuracy[c].toFixed(1) ?? "–")}</tbody></table>
      <table class="rp-table rp-grades"><caption class="sr">Moves by grade, you then your opponent</caption>
        <tbody>${ORDER.map((g) => row(badge(g, "md", true), (c) => String(rv?.counts[c][g] ?? "–"))).join("")}</tbody></table>
      <table class="rp-table rp-phases"><caption>Accuracy by phase</caption>
        <tbody>${PHASES.map((p) => row(cap(p), (c) => rv?.phaseAccuracy[c][p]?.toFixed(1) ?? "–")).join("")}</tbody></table>
      <p class="rp-deep"></p>`;
    deeper();
  }

  const current = () => an?.engine === ENGINE_ID;
  /** A review by an older, shallower engine stays up, with one quiet way to redo it. */
  function deeper() {
    $(".rp-deep").innerHTML = !rv || current() ? ""
      : redo.endsWith("%") ? `Reviewing again, deeper: <span class="num">${redo}</span>`
      : `${redo} <button class="link" type="button" data-again>Review again, deeper</button>`;
  }

  /** Time left for `c` after ply p: their last clock so far, or the starting time. */
  function clockAt(c: Color, p: number): string {
    for (let i = p; i > 0; i--) if (parsed[i - 1].color === c && parsed[i - 1].clock !== undefined) return fmtClock(parsed[i - 1].clock!);
    const base = /^(\d+)(\+\d+)?$/.exec(game.timeControl)?.[1];
    return base ? fmtClock(Number(base)) : "";
  }
  function players() {
    const turn = fens[ply].split(" ")[1] === "b" ? "black" : "white";
    for (const el of root.querySelectorAll<HTMLElement>(".pstrip")) {
      const c = el.dataset.side as Color;
      el.classList.toggle("turn", c === turn);
      const t = clockAt(c, ply);
      el.querySelector(".clock")!.innerHTML = t && `<span class="sr">Clock </span>${t}`;
    }
  }

  function progress(done: number, total: number) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    if (rv) { redo = `${pct}%`; return deeper(); } // the old review keeps its place until the new one is saved
    graph.innerHTML = `<div class="analysing"><div class="an-head"><span>Reviewing</span><span class="num">${pct}%</span></div>
      <div class="pbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Analysis progress"><i style="width:${pct}%"></i></div></div>`;
  }

  function drawGraph() {
    if (!rv) return;
    const W = Math.max(1, graph.clientWidth - 32); // drawn at real size (minus the padding), so dots stay round
    const x = (i: number) => (n ? (i / n) * W : 0), y = (w: number) => H - (w / 100) * H;
    const area = `M0 ${H} ` + rv.whiteWin.map((w, i) => `L${x(i).toFixed(1)} ${y(w).toFixed(1)}`).join(" ") + ` L${W} ${H} Z`;
    const dots = rv.moves.filter((m) => DOTS[m.grade]).map((m) => {
      const cx = x(m.ply), cy = y(rv!.whiteWin[m.ply]), r = m.ply === ply ? 5.5 : 4, shape = DOTS[m.grade];
      const d = shape === "circle" ? `<circle cx="${cx}" cy="${cy}" r="${r}"/>`
        : shape === "diamond" ? `<path d="M${cx} ${cy - r * 1.25}L${cx + r * 1.25} ${cy}L${cx} ${cy + r * 1.25}L${cx - r * 1.25} ${cy}Z"/>`
        : `<path d="M${cx} ${cy - r * 1.3}L${cx + r * 1.2} ${cy + r * 0.9}L${cx - r * 1.2} ${cy + r * 0.9}Z"/>`;
      return `<g class="eg-dot" style="fill:var(--g-${m.grade})"><title>${moveNo(m.ply)} ${esc(m.san)}: ${GRADES[m.grade].label}</title>${d}</g>`;
    }).join("");
    graph.innerHTML = `<svg class="evalgraph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Evaluation graph. Slide along it to move through the game.">
      <rect class="eg-bg" width="${W}" height="${H}" rx="8"/><clipPath id="egc"><rect width="${W}" height="${H}" rx="8"/></clipPath>
      <g clip-path="url(#egc)"><path class="eg-white" d="${area}"/><line class="eg-mid" x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}"/>
      <line class="eg-cur" x1="${x(ply)}" x2="${x(ply)}" y1="0" y2="${H}"/></g>${dots}</svg>`;
  }

  function moveList() {
    let h = "";
    for (let k = 0; k < Math.ceil(n / 2); k++) {
      h += `<span class="n num">${k + 1}</span>`;
      for (const p of [2 * k + 1, 2 * k + 2]) {
        if (p > n) break;
        const g = mv(p)?.grade;
        h += `<button type="button" class="m${p === ply && !ex ? " cur" : ""}" data-ply="${p}">${esc(parsed[p - 1].san)}${g ? `<span class="${QUIET.has(g) ? "quiet" : ""}">${badge(g, "sm")}</span>` : ""}</button>`;
      }
    }
    $(".moves").innerHTML = h;
  }

  function moveCard() {
    if (rt || ex) return;
    const m = mv(ply), p = parsed[ply - 1];
    const line = an?.evals[ply];
    const evalTxt = rv ? (line === null ? "#" : fmtEval(line?.lines[0] ?? null, "white")) : "";
    if (!p) {
      const ms = mistakes();
      const [title, text] = rv
        ? ["Your review is ready", `You played at <b class="num">${rv.accuracy[me].toFixed(1)}</b> accuracy, ${esc(game[them].username)} at <b class="num">${rv.accuracy[them].toFixed(1)}</b>. ${ms.length ? `${ms.length} of your moves ${ms.length === 1 ? "is" : "are"} worth another look.` : "No mistakes to fix in this one."}`]
        : broken ? ["This game has no review yet", "You can still step through the moves."]
        : checked ? ["Reviewing this game", "Stockfish is grading every move on this device, which can take a few minutes. You can already step through them."]
        : ["Starting position", `${n} moves`];
      card.innerHTML = `<div class="mc-head"><div><div class="mc-san">${title}</div></div></div><p class="mc-note">${text}</p>
        ${rv && n ? `<button class="btn btn-primary btn-block" type="button" data-start>Start review</button>` : ""}`;
      return;
    }
    const best = m?.best && m.grade !== "book" ? ` Best was ${m.best.san}.` : "";
    const note = m ? (m.note ?? (PLAIN[m.grade] ?? "") + best) : "";
    const noteHtml = esc(note).replace(/Best was (\S+?)([ .])/, "Best was <b>$1</b>$2");
    // review.ts already puts the clock into mistake notes; don't say it twice.
    const clock = m?.clock !== undefined && !note.includes("You spent") ? `${m.spent !== undefined ? cap(fmtSpent(m.spent)) + " spent · " : ""}${fmtClock(m.clock)} left` : "";
    const canRetry = m && m.color === me && FIXABLE.has(m.grade) && an?.evals[ply - 1];
    card.innerHTML = `<div class="mc-head">
        ${m ? badge(m.grade, "lg") : ""}
        <div><div class="mc-san">${moveNo(ply)} ${esc(p.san)}${sym(m?.grade)}</div><div class="mc-grade">${m ? GRADES[m.grade].label : checked ? "Not graded yet" : "&nbsp;"}</div></div>
        <span class="spacer"></span>${evalTxt ? `<span class="num mc-eval">${evalTxt}</span>` : ""}
      </div>
      ${noteHtml ? `<p class="mc-note">${noteHtml}</p>` : ""}
      <div class="mc-foot">
        <div class="mc-meta">${clock ? `<span class="num">${clock}</span>` : ""}${m?.opening && m.grade === "book" ? `<span>${esc(m.opening.name)}</span>` : ""}</div>
        ${canRetry ? `<button class="btn btn-tinted retry" type="button" data-retry>${icon("retry")}Retry</button>` : ""}
      </div>`;
  }

  function retryCard(s: RetryState) {
    const who = cap(parsed[ply - 1].color);
    const msg = { ready: "Your move. Drag or tap a piece.", checking: "Checking…", right: "Correct!", wrong: "Not quite, try again" }[s];
    card.innerHTML = `<div class="mc-head"><span class="disc ${parsed[ply - 1].color}"></span>
        <div><div class="mc-san">Find a better move for ${who}</div><div class="mc-grade">Instead of ${moveNo(ply)} ${esc(parsed[ply - 1].san)}</div></div></div>
      <p class="mc-note rt-msg ${s}">${msg}</p>
      <div class="mc-foot"><div class="mc-meta"><button class="link" type="button" data-answer>Show answer</button></div>
        <button class="btn btn-tinted" type="button" data-exit>Back to review</button></div>`;
  }

  function startRetry() {
    const ev = an?.evals[ply - 1];
    if (!ev || !board) return;
    const t = { fen: parsed[ply - 1].fenBefore, best: ev.lines[0], second: ev.lines[1] };
    rt = retry(board, t, (s) => alive && retryCard(s));
    boardEl.setAttribute("aria-label", `Retry: ${cap(parsed[ply - 1].color)} to move. Find a better move.`);
  }
  function stopRetry() { rt?.stop(); rt = undefined; }

  // ---------- free play ----------
  function played(orig: Key, dest: Key, promotion = "q") { // shortcut: your promotions are always a queen; no picker yet
    const c = new Chess(ex?.line.at(-1)?.fen ?? fens[ply]);
    let m;
    try { m = c.move({ from: orig, to: dest, promotion }); } catch { return ex ? showLine() : go(ply); }
    if (!ex && m.lan === parsed[ply]?.uci) return go(ply + 1); // the game's own move: stay on the main line
    ex ??= { base: ply, line: [] };
    ex.line.push({ uci: m.lan, san: m.san, fen: c.fen(), end: c.isCheckmate() ? "Checkmate" : c.isGameOver() ? "Draw" : undefined });
    showLine();
  }

  const lineBefore = (i: number): Line | undefined => (i ? ex!.line[i - 1].eval : an?.evals[ex!.base]?.lines[0] ?? ex!.baseEval);
  const search = async (fen: string) => (await analyse(fen, 14, 1)).lines[0];

  /** Grade step i like a game move: win % lost by the mover, against the position before it. */
  function gradeStep(i: number) {
    const s = ex!.line[i], before = lineBefore(i);
    const mine = (w: number) => (s.fen.split(" ")[1] === "b" ? w : 100 - w); // the mover's view of a White win %
    const after = s.end === "Checkmate" ? 100 : s.end ? 50 : s.eval && mine(winPercent(s.eval));
    if (!before || after === undefined) return;
    s.grade = s.end === "Checkmate" || s.uci === before.pv[0] ? "best" : basicGrade(Math.max(0, mine(winPercent(before)) - after) / 100);
  }

  async function think(s: Step) {
    const token = ++exToken;
    await new Promise((r) => setTimeout(r, 250)); // moves played fast: only search where you stop
    if (token !== exToken || !ex) return;
    const x = ex, i = x.line.indexOf(s);
    if (i < 0) return;
    try {
      if (i === 0 && !lineBefore(0)) x.baseEval = await search(fens[x.base]);
      const prev = x.line[i - 1];
      if (prev && !prev.eval && !prev.end) prev.eval = await search(prev.fen);
      if (!s.eval && !s.end) s.eval = await search(s.fen);
    } catch (e) { console.error(e); return; }
    if (!alive || ex !== x || x.line.indexOf(s) < 0) return;
    gradeStep(x.line.indexOf(s));
    if (token === exToken && x.line.at(-1) === s) showLine(false);
  }

  function showLine(ask = true) {
    const s = ex?.line.at(-1);
    if (!ex || !s) return go(ex?.base ?? ply);
    const best = s.end ? undefined : s.eval?.pv[0];
    board!.show({ fen: s.fen, last: s.uci, grade: s.grade, arrow: best, playable: true });
    allowMoves(board!, s.fen, (o, d) => played(o, d));
    root.querySelector("main")!.style.setProperty("--lm", s.grade ? `var(--g-${s.grade})` : "");
    const whiteMoved = s.fen.split(" ")[1] === "b";
    const w = s.end === "Checkmate" ? (whiteMoved ? 100 : 0) : s.end ? 50 : s.eval && winPercent(s.eval);
    if (w !== undefined) for (const b of root.querySelectorAll<HTMLElement>(".evalbar")) b.style.setProperty("--w", `${w.toFixed(1)}%`);
    const evalTxt = s.end === "Checkmate" ? "#" : s.end ? "½" : s.eval ? fmtEval(s.eval, "white") : "…";
    for (const el of list.querySelectorAll(".m.cur")) el.classList.remove("cur");
    boardEl.setAttribute("aria-label", `Your line, after ${s.san}${s.grade ? `, ${GRADES[s.grade].label.toLowerCase()}` : ""}.${best ? " Arrow shows the engine's best reply." : ""}`);
    lineCard(s, evalTxt, best);
    if (ask && (!s.grade || (!s.eval && !s.end))) void think(s);
  }

  /** Moves as text from ply p+1 on, numbered like a scoresheet. */
  function movesText(fen: string, ucis: string[], p: number): string {
    const c = new Chess(fen), out: string[] = [];
    for (const [i, u] of ucis.entries()) {
      try { out.push(`${(p + i + 1) % 2 || !i ? moveNo(p + i + 1) + " " : ""}${esc(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san)}`); }
      catch { break; }
    }
    return out.join(" ");
  }

  function lineCard(s: Step, evalTxt: string, best?: string) {
    const x = ex!, from = x.base ? `${moveNo(x.base)} ${esc(parsed[x.base - 1].san)}` : "the start";
    const yours = movesText(fens[x.base], x.line.map((m) => m.uci), x.base);
    const engine = best ? movesText(s.fen, s.eval!.pv.slice(0, 6), x.base + x.line.length) : "";
    card.innerHTML = `<div class="mc-head">
        ${s.grade ? badge(s.grade, "lg") : ""}
        <div><div class="mc-san">Your line</div><div class="mc-grade">${s.end ?? (s.grade ? `${esc(s.san)} · ${GRADES[s.grade].label}` : "Thinking…")}</div></div>
        <span class="spacer"></span><span class="num mc-eval">${evalTxt}</span>
      </div>
      <p class="mc-note">After ${from}: <b>${yours}</b></p>
      ${engine ? `<p class="mc-note faint">Engine continues ${engine}</p>` : ""}
      <div class="mc-foot"><div class="mc-meta"><span>${engine ? "▶ plays the engine's move · ◀ takes back" : "◀ takes back"}</span></div>
        <button class="btn btn-tinted" type="button" data-exit>Back to game</button></div>`;
  }

  function lineStep(d: number) {
    const s = ex!.line.at(-1)!, u = s.end ? undefined : s.eval?.pv[0];
    if (d < 0) { ex!.line.pop(); exToken++; return showLine(); }
    if (u) played(u.slice(0, 2) as Key, u.slice(2, 4) as Key, u[4]);
  }

  // ---------- navigation ----------
  function go(p: number, scroll = true) {
    stopRetry();
    ex = undefined; exToken++;
    ply = Math.max(0, Math.min(n, p));
    const m = mv(ply), pm = parsed[ply - 1];
    const arrow = m?.best && m.grade !== "book" ? m.best.uci : undefined;
    board!.show({ fen: fens[ply], last: pm?.uci, grade: m?.grade, arrow, playable: true });
    allowMoves(board!, fens[ply], (o, d) => played(o, d));
    boardEl.setAttribute("aria-label", pm ? `Position after ${moveNo(ply)} ${pm.san}${m ? `, ${GRADES[m.grade].label.toLowerCase()}` : ""}.${m?.best ? ` Arrow shows the best move, ${m.best.san}.` : ""}` : "Starting position.");
    root.querySelector("main")!.style.setProperty("--lm", m ? `var(--g-${m.grade})` : "");
    const w = rv ? `${rv.whiteWin[ply].toFixed(1)}%` : "50%";
    for (const b of root.querySelectorAll<HTMLElement>(".evalbar")) b.style.setProperty("--w", w);
    for (const el of list.querySelectorAll(".m.cur")) el.classList.remove("cur");
    const cur = list.querySelector<HTMLElement>(`.m[data-ply="${ply}"]`);
    cur?.classList.add("cur");
    const nb = $("[data-next]"); // on the report, "Start review" is the main button
    nb.classList.toggle("btn-primary", !!ply);
    nb.classList.toggle("btn-tinted", !ply);
    players();
    drawGraph();
    moveCard();
    if (scroll) keepVisible(cur);
  }

  /** Scroll only the move list (a column on desktop, a sideways strip on phones), and as little as possible, to show the move and one neighbour. */
  function keepVisible(cur: HTMLElement | null) {
    if (!cur) return list.scrollTo(0, 0);
    const fit = (pos: number, at: number, size: number, view: number) => Math.max(at + 2 * size - view, Math.min(pos, at - size));
    list.scrollTo(fit(list.scrollLeft, cur.offsetLeft, cur.offsetWidth, list.clientWidth), fit(list.scrollTop, cur.offsetTop, cur.offsetHeight, list.clientHeight));
  }

  function nextMistake() {
    const ms = mistakes();
    if (ms.length) go(ms.find((p) => p > ply) ?? ms[0]);
  }

  function graded() {
    report();
    moveList();
    const nb = $<HTMLButtonElement>("[data-next]"), ms = mistakes();
    nb.disabled = !ms.length;
    nb.textContent = ms.length ? "Next mistake" : "No mistakes";
    if (ex) showLine(); else if (!rt) go(ply, false); // a review finishing mustn't wipe your line or end a Retry
  }

  // ---------- events ----------
  $("main").addEventListener("click", (e) => { // not on root: it outlives this view
    const t = e.target as HTMLElement;
    const step = t.closest<HTMLElement>("[data-step]");
    if (step) return ex ? lineStep(Number(step.dataset.step)) : go(ply + Number(step.dataset.step));
    const end = t.closest<HTMLElement>("[data-go]");
    if (end) return go(end.dataset.go === "last" ? n : 0);
    if (t.closest("[data-again]")) return start();
    if (t.closest("[data-start]")) { go(1); return $("[data-step='1']").focus({ preventScroll: true }); } // the button just left the page
    if (t.closest("[data-next]")) return nextMistake();
    const m = t.closest<HTMLElement>(".m[data-ply]");
    if (m) return go(Number(m.dataset.ply));
    if (t.closest("[data-retry]")) return startRetry();
    if (t.closest("[data-exit]")) return go(ply);
    if (t.closest("[data-answer]")) return rt?.answer();
  });
  // Scrub: a mouse hovering, or a finger sliding, along the graph moves through the game.
  const scrub = (e: PointerEvent) => {
    const svg = graph.querySelector("svg");
    if (!svg || !n) return;
    const r = svg.getBoundingClientRect();
    const p = Math.max(0, Math.min(n, Math.round(((e.clientX - r.left) / r.width) * n)));
    if (p !== ply) go(p);
  };
  graph.addEventListener("pointerdown", (e) => {
    if (!graph.querySelector("svg")) return; // keep the "Try again" button clickable while there's no graph
    graph.setPointerCapture(e.pointerId); // finger keeps scrubbing even if it drifts off the graph
    scrub(e);
  });
  graph.addEventListener("pointermove", (e) => {
    // Hover scrubs only on the game itself, so crossing the graph doesn't end a Retry or your own line.
    if (graph.hasPointerCapture(e.pointerId) || (e.pointerType === "mouse" && !ex && !rt)) scrub(e);
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || (e.target as Element).closest?.("input, textarea")) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); if (ex) lineStep(-1); else go(ply - 1); }
    if (e.key === "ArrowRight") { e.preventDefault(); if (ex) lineStep(1); else go(ply + 1); }
    if (e.key === "Home") { e.preventDefault(); go(0); }
    if (e.key === "End") { e.preventDefault(); go(n); }
  };
  document.addEventListener("keydown", onKey);

  // ---------- analysis ----------
  let unsub = () => {};
  let watchdog = 0;
  async function load(): Promise<boolean> {
    an = await get<Analysis>("analyses", game.uuid);
    rv = await reviewOf(game, an);
    return !!rv;
  }
  function failed(stopped = false) {
    if (rv) { redo = stopped ? "Stopped." : "That didn't work."; return deeper(); }
    broken = true;
    moveCard();
    graph.innerHTML = `<div class="analysing"><p>${stopped ? "The review was stopped." : "Couldn't review this game."}</p><button class="btn btn-tinted" type="button" data-again>${stopped ? "Start again" : "Try again"}</button></div>`;
  }
  async function ended(stopped = false) {
    await load();
    if (!alive) return;
    if (rv && current()) graded(); else failed(stopped);
  }
  function start() {
    broken = false;
    moveCard();
    unsub();
    unsub = subscribe((e) => {
      if (e.uuid !== game.uuid) return;
      if (!e.finished) return progress(e.done, e.total);
      clearInterval(watchdog);
      unsub();
      ended(e.total === 0); // stopBatch() reports a dropped game as 0 of 0
    });
    prioritize(game);
    const s = status(game.uuid);
    progress(s.done ?? 0, s.total ?? 0);
    // No event comes for a game that was already saved before we asked, so look in now and then.
    clearInterval(watchdog);
    watchdog = window.setInterval(() => {
      const st = status(game.uuid).state;
      if (st !== "none" && st !== "done") return;
      clearInterval(watchdog);
      unsub();
      void ended();
    }, 3000);
  }

  report();
  moveList();
  go(ply);
  void (async () => {
    const ok = await load();
    checked = true;
    if (!alive) return;
    if (ok) {
      graded();
      if (current() || status(game.uuid).state === "none") return; // else it's being redone right now: follow along
    }
    start();
  })();

  return () => { alive = false; exToken++; stopRetry(); unsub(); clearInterval(watchdog); document.removeEventListener("keydown", onKey); board?.destroy(); };
}
