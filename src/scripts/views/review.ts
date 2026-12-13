// One game's review: board with eval bar, eval graph, summary, current-move card, move list and controls.
import { colorOf, resultFor } from "../../lib/chesscom.ts";
import { get } from "../../lib/store.ts";
import { prioritize, status, subscribe } from "../../lib/queue.ts";
import { parseGame, fmtEval } from "../../lib/review.ts";
import { GRADES, ORDER } from "../../lib/grades.ts";
import type { Analysis, Color, Game, GameReview, Grade, MoveReview } from "../../lib/types.ts";
import { state, gameById, reviewOf } from "../data.ts";
import { makeBoard, type Board } from "../board.ts";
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
    graph.innerHTML = `<svg class="evalgraph" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Evaluation graph. Tap to jump to a move.">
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
    if (rt) return;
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

  // ---------- navigation ----------
  function go(p: number, scroll = true) {
    stopRetry();
    ply = Math.max(0, Math.min(n, p));
    const m = mv(ply), pm = parsed[ply - 1];
    const arrow = m?.best && m.grade !== "book" ? m.best.uci : undefined;
    board!.show({ fen: fens[ply], last: pm?.uci, grade: m?.grade, arrow });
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
    go(ply, false);
  }

  // ---------- events ----------
  $("main").addEventListener("click", (e) => { // not on root: it outlives this view
    const t = e.target as HTMLElement;
    const step = t.closest<HTMLElement>("[data-step]");
    if (step) return go(ply + Number(step.dataset.step));
    if (t.closest("[data-next]")) return nextMistake();
    const m = t.closest<HTMLElement>(".m[data-ply]");
    if (m) return go(Number(m.dataset.ply));
    if (t.closest("[data-retry]")) return startRetry();
    if (t.closest("[data-exit]")) return go(ply);
    if (t.closest("[data-answer]")) return rt?.answer();
  });
  graph.addEventListener("click", (e) => {
    const svg = graph.querySelector("svg");
    if (!svg || !n) return;
    const r = svg.getBoundingClientRect();
    go(Math.round(((e.clientX - r.left) / r.width) * n));
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || (e.target as Element).closest?.("input, textarea")) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); go(ply - 1); }
    if (e.key === "ArrowRight") { e.preventDefault(); go(ply + 1); }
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

  return () => { alive = false; stopRetry(); unsub(); clearInterval(watchdog); document.removeEventListener("keydown", onKey); board?.destroy(); };
}
