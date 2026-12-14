// One game's review: board with eval bar, eval graph, summary, current-move card, move list and controls.
import { Chess } from "chess.js";
import type { Key } from "@lichess-org/chessground/types";
import { colorOf, resultFor } from "../../lib/chesscom.ts";
import { analyse } from "../../lib/engine.ts";
import { get } from "../../lib/store.ts";
import { prioritize, status, subscribe } from "../../lib/queue.ts";
import { parseGame, fmtEval, winPercent, basicGrade } from "../../lib/review.ts";
import { GRADES, ORDER } from "../../lib/grades.ts";
import type { Analysis, Color, Game, GameReview, Grade, Line, MoveReview } from "../../lib/types.ts";
import { state, gameById, reviewOf } from "../data.ts";
import { allowMoves, makeBoard, type Board } from "../board.ts";
import { retry, type Retry, type RetryState } from "../retry.ts";
import { esc, icon, badge, cap, tcLabel, ago, resultText, fmtClock, fmtSpent } from "../ui.ts";
import { topbar } from "./shell.ts";

const FIXABLE = new Set<Grade>(["inaccuracy", "mistake", "miss", "blunder"]);
const NOTABLE = new Set<Grade>(["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"]);
const DOTS: Partial<Record<Grade, string>> = { mistake: "diamond", miss: "triangle", blunder: "circle" }; // shape, not colour alone
const W = 400, H = 76;
const desktop = () => matchMedia("(min-width: 900px)").matches;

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
    if (!game || !colorOf(game, state.user)) {
      root.querySelector("main")!.innerHTML = `<div class="gone glass"><h1>Game not found</h1><p class="muted">It isn't saved on this device for ${esc(state.user)}.</p><a class="btn btn-tinted" href="#/">Back to games</a></div>`;
      return;
    }
    stops.push(mount(root, game));
  })();
  return () => { alive = false; stops.forEach((f) => f()); };
}

function mount(root: HTMLElement, game: Game): () => void {
  let alive = true;
  const me = colorOf(game, state.user)!, them: Color = me === "white" ? "black" : "white";
  const { fens, moves: parsed } = parseGame(game.pgn);
  const n = parsed.length;
  let rv: GameReview | undefined, an: Analysis | undefined;
  let ply = n ? 1 : 0;
  let board: Board | undefined, rt: Retry | undefined, checked = false;
  // Free play: your own moves from game position `base`. Going back to the game clears it.
  type Step = { uci: string; san: string; fen: string; eval?: Line; grade?: Grade; end?: "Checkmate" | "Draw" };
  let ex: { base: number; baseEval?: Line; line: Step[] } | undefined, exToken = 0;

  const tcl = tcLabel(game.timeControl);
  const sub = `${resultText(game, me, resultFor(game, state.user))} · ${esc(cap(game.timeClass))}${tcl ? " " + esc(tcl) : ""} · ${ago(game.end)}`;
  root.innerHTML = `${topbar({ back: "#/", backLabel: "Back to games", title: `vs ${esc(game[them].username)}`, sub, chip: false })}
  <main class="review">
    <section class="stage" aria-label="Board">
      <div class="evalbar v${me === "black" ? " flip" : ""}"><div class="fill"></div></div>
      <div class="board-col">
        <div class="evalstrip"><div class="evalbar h"><div class="fill"></div></div><span class="num evalnum"></span></div>
        <div class="board main-board" role="img"></div>
      </div>
    </section>
    <aside class="side">
      <section class="sec summary" aria-label="Summary"></section>
      <section class="sec graph" aria-label="Evaluation over the game"></section>
      <section class="sec movecard" aria-label="Current move" aria-live="polite"></section>
      <section class="sec movelist" aria-label="Moves"><div class="moves"></div></section>
      <nav class="dock controls" aria-label="Move controls">
        <button class="icon-btn" type="button" data-step="-1" aria-label="Previous move">${icon("prev")}</button>
        <button class="btn btn-primary" type="button" data-next disabled>Next mistake</button>
        <button class="icon-btn" type="button" data-step="1" aria-label="Next move">${icon("next")}</button>
      </nav>
    </aside>
  </main>`;
  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const side = $(".side"), card = $(".movecard"), list = $(".movelist"), graph = $(".graph"), boardEl = $(".main-board");
  board = makeBoard(boardEl, me);

  const mv = (p: number): MoveReview | undefined => rv?.moves[p - 1];
  const mistakes = () => (rv?.moves ?? []).filter((m) => m.color === me && FIXABLE.has(m.grade)).map((m) => m.ply);

  // ---------- parts ----------
  function summary() {
    const player = (c: Color) => `<th scope="col"><span class="disc ${c}"></span><span class="pname">${esc(game[c].username)}</span><span class="prating num">${esc(game[c].rating)}${c === me ? " · You" : ""}</span></th>`;
    const acc = (c: Color) => (rv ? rv.accuracy[c].toFixed(1) : "–");
    const counts = ORDER.map((g) => ({ g, you: rv?.counts[me][g] ?? 0, opp: rv?.counts[them][g] ?? 0 }));
    const table = (rows: typeof counts) => `<table class="gtable"><caption class="sr">Moves by grade</caption>
      <thead><tr><th scope="col"><span class="sr">Grade</span></th><th scope="col">You</th><th scope="col">Opp.</th></tr></thead>
      <tbody>${rows.map((c) => `<tr><th scope="row">${badge(c.g, "sm", true)}</th><td class="num${c.you ? "" : " zero"}">${c.you}</td><td class="num${c.opp ? "" : " zero"}">${c.opp}</td></tr>`).join("")}</tbody></table>`;
    $(".summary").innerHTML = `<table class="sumtable"><caption class="sr">Players and accuracy</caption>
      <thead><tr><td></td>${player(me)}${player(them)}</tr></thead>
      <tbody><tr class="accrow"><th scope="row">Accuracy</th><td class="num">${acc(me)}</td><td class="num">${acc(them)}</td></tr></tbody></table>
      ${rv ? `<div class="grades">${table(counts.slice(0, 5))}${table(counts.slice(5))}</div>` : ""}`;
  }

  function progress(done: number, total: number) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    graph.innerHTML = `<div class="analysing"><div class="an-head"><span>Analysing this game</span><span class="num">${pct}%</span></div>
      <div class="pbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Analysis progress"><i style="width:${pct}%"></i></div>
      <p class="faint">Stockfish runs on this device. Grades appear when it's done.</p></div>`;
  }

  function drawGraph() {
    if (!rv) return;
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
        h += `<button type="button" class="m" data-ply="${p}">${esc(parsed[p - 1].san)}${g && NOTABLE.has(g) ? badge(g, "sm") : ""}</button>`;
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
      card.innerHTML = `<div class="mc-head"><div><div class="mc-san">Starting position</div><div class="mc-grade">${n} moves · use the arrows to step through</div></div></div>`;
      return;
    }
    const note = m ? (m.note ?? (m.best && m.grade !== "book" ? `Best was ${m.best.san}.` : "")) : "";
    const noteHtml = esc(note).replace(/Best was (\S+?)([ .])/, "Best was <b>$1</b>$2");
    // review.ts already puts the clock into mistake notes; don't say it twice.
    const clock = m?.clock !== undefined && !note.includes("You spent") ? `${m.spent !== undefined ? fmtSpent(m.spent) + " spent · " : ""}${fmtClock(m.clock)} left` : "";
    const canRetry = m && m.color === me && FIXABLE.has(m.grade) && an?.evals[ply - 1];
    card.innerHTML = `<div class="mc-head">
        ${m ? badge(m.grade, "lg") : ""}
        <div><div class="mc-san">${moveNo(ply)} ${esc(p.san)}${sym(m?.grade)}</div><div class="mc-grade">${m ? GRADES[m.grade].label : checked ? "Not graded yet" : "&nbsp;"}</div></div>
        <span class="spacer"></span>${evalTxt ? `<span class="num mc-eval">${evalTxt}</span>` : ""}
      </div>
      ${noteHtml ? `<p class="mc-note">${noteHtml}</p>` : ""}
      <div class="mc-foot">
        <div class="mc-meta">${clock ? `<span class="num">${clock}</span>` : ""}${m?.opening ? `<span>${esc(m.opening.name)}</span>` : ""}</div>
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
    if (!ex) {
      ex = { base: ply, line: [] };
      if (desktop()) side.scrollTop = side.scrollHeight; // pins the sticky move card fully in view on short screens
    }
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
    $(".evalnum").textContent = evalTxt;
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
    const line = an?.evals[ply];
    $(".evalnum").textContent = rv ? (line === null ? "#" : fmtEval(line?.lines[0] ?? null, "white")) : "";
    for (const el of list.querySelectorAll(".m.cur")) el.classList.remove("cur");
    const cur = list.querySelector<HTMLElement>(`.m[data-ply="${ply}"]`);
    cur?.classList.add("cur");
    drawGraph();
    moveCard();
    if (scroll) keepVisible(cur);
  }

  // Desktop: the side panel scrolls under a sticky move card and controls; keep the current move between them.
  function keepVisible(cur: HTMLElement | null) {
    if (!desktop() || side.scrollHeight <= side.clientHeight) return;
    if (!cur) { side.scrollTop = 0; return; }
    const top = cur.offsetTop, h = cur.offsetHeight;
    const lo = side.scrollTop + card.offsetHeight, hi = side.scrollTop + side.clientHeight - $(".controls").offsetHeight;
    // Scroll as little as possible (one spare row), so the summary stays in view for as long as it can.
    if (top - h < lo) side.scrollTop -= lo - (top - h);
    else if (top + 2 * h > hi) side.scrollTop += top + 2 * h - hi;
  }

  function nextMistake() {
    const ms = mistakes();
    if (ms.length) go(ms.find((p) => p > ply) ?? ms[0]);
  }

  function graded() {
    summary();
    moveList();
    const nb = $<HTMLButtonElement>("[data-next]"), ms = mistakes();
    nb.disabled = !ms.length;
    nb.textContent = ms.length ? "Next mistake" : "No mistakes";
    if (ex) showLine(); else go(ply, false); // analysis finishing mustn't wipe a line you're exploring
  }

  // ---------- events ----------
  $("main").addEventListener("click", (e) => { // not on root: it outlives this view
    const t = e.target as HTMLElement;
    const step = t.closest<HTMLElement>("[data-step]");
    if (step) return ex ? lineStep(Number(step.dataset.step)) : go(ply + Number(step.dataset.step));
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
  function failed() {
    graph.innerHTML = `<div class="analysing"><p>Couldn't analyse this game.</p><button class="btn btn-tinted" type="button" data-again>Try again</button></div>`;
    graph.querySelector("[data-again]")!.addEventListener("click", (e) => { e.stopPropagation(); start(); });
  }
  function start() {
    prioritize(game);
    const s = status(game.uuid);
    progress(s.done ?? 0, s.total ?? 0);
    // The queue drops a failed game without an event, so look in now and then.
    clearInterval(watchdog);
    watchdog = window.setInterval(async () => {
      const st = status(game.uuid).state;
      if (st !== "none" && st !== "done") return;
      clearInterval(watchdog);
      if (!(await load()) && alive) failed();
      else if (alive) { unsub(); graded(); }
    }, 3000);
  }

  summary();
  moveList();
  go(ply);
  void (async () => {
    const ok = await load();
    checked = true;
    if (!alive) return;
    if (ok) return graded();
    moveCard();
    unsub = subscribe(async (e) => {
      if (e.uuid !== game.uuid) return;
      if (!e.finished) return progress(e.done, e.total);
      clearInterval(watchdog);
      unsub();
      if (await load()) { if (alive) graded(); } else if (alive) failed();
    });
    start();
  })();

  return () => { alive = false; exToken++; stopRetry(); unsub(); clearInterval(watchdog); document.removeEventListener("keydown", onKey); board?.destroy(); };
}
