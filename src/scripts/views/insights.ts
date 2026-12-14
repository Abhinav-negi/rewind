// Insights: trends across reviewed games, the coach's top 3 suggestions, and the practice set.
import { buildInsights, type Insights, type Suggestion } from "../../lib/insights.ts";
import type { Phase, PracticeItem } from "../../lib/types.ts";
import { state, allReviews, practiceSet } from "../data.ts";
import { makeBoard, type Board } from "../board.ts";
import { esc, icon, cap, pathOf, shortDate, TIME_CLASSES } from "../ui.ts";
import { topbar, wireChip } from "./shell.ts";
import { MIN_REVIEWED } from "./home.ts";

const PHASES: Phase[] = ["opening", "middlegame", "endgame"];
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const sideOf = (fen: string) => (fen.split(" ")[1] === "b" ? "black" : "white");

/** Accuracy line: games averaged into at most 16 points so a long history stays readable. */
function accChart(ins: Insights, W: number, H: number, cls: string): string {
  const size = Math.ceil(ins.trend.length / 16);
  const pts: { t: number; acc: number }[] = [];
  for (let i = 0; i < ins.trend.length; i += size) {
    const b = ins.trend.slice(i, i + size);
    pts.push({ t: b.at(-1)!.t, acc: b.reduce((s, p) => s + p.acc, 0) / b.length });
  }
  const lo = Math.floor(Math.min(...pts.map((p) => p.acc)) / 5) * 5, hi = Math.max(lo + 10, Math.ceil(Math.max(...pts.map((p) => p.acc)) / 5) * 5);
  const ticks = Array.from({ length: (hi - lo) / 5 + 1 }, (_, i) => lo + i * 5).filter((_, i, a) => a.length <= 5 || i % 2 === 0);
  const X0 = 26, X1 = W - 6, Y0 = 10, Y1 = H - 24;
  const px = (i: number) => (pts.length > 1 ? X0 + (i / (pts.length - 1)) * (X1 - X0) : (X0 + X1) / 2);
  const py = (v: number) => Y1 - ((v - lo) / (hi - lo)) * (Y1 - Y0);
  const line = pathOf(pts.map((p, i) => [px(i), py(p.acc)]));
  const last = pts.length - 1;
  const label = (i: number) => (i === last ? "Latest" : shortDate(pts[i].t));
  const xl = [...new Set([0, Math.round(last / 2), last])].filter((i, k, a) => k === 0 || label(i) !== label(a[k - 1]));
  return `<svg class="chart ${cls}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Average accuracy over time, from ${pts[0].acc.toFixed(1)} to ${pts[last].acc.toFixed(1)}.">
    ${ticks.map((t) => `<line class="grid" x1="${X0}" x2="${X1}" y1="${py(t)}" y2="${py(t)}"/><text x="${X0 - 8}" y="${py(t) + 4}" text-anchor="end">${t}</text>`).join("")}
    <path class="area" d="${line} L${px(last)} ${Y1} L${X0} ${Y1} Z"/><path class="line" d="${line}"/>
    <circle class="pt" cx="${px(last)}" cy="${py(pts[last].acc)}" r="4.5"/>
    ${xl.map((i) => `<text x="${px(i)}" y="${H - 4}" text-anchor="${i === 0 ? "start" : i === last ? "end" : "middle"}">${label(i)}</text>`).join("")}
  </svg>`;
}

function trends(ins: Insights): string {
  const d = ins.recent !== undefined && ins.previous !== undefined ? ins.recent - ins.previous : undefined;
  const tcs = TIME_CLASSES.map((c) => ({ c, ...ins.byTimeClass[c] })).filter((t) => t.won + t.drawn + t.lost > 0);
  const total = PHASES.reduce((s, p) => s + ins.mistakesByPhase[p], 0);
  const pcts = PHASES.map((p) => (total ? Math.round((ins.mistakesByPhase[p] / total) * 100) : 0));
  const top = pcts.indexOf(Math.max(...pcts));
  const ck = ins.clock;
  return `<section class="block" aria-labelledby="t-trends"><h2 id="t-trends">Trends</h2><div class="trends">
    <article class="card glass c-acc">
      <header class="ch"><h3>Accuracy over time</h3><span class="ch-val num">${(ins.recent ?? 0).toFixed(1)}${d !== undefined ? ` <span class="${d >= 0 ? "win" : "loss"}">${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}</span>` : ""}</span></header>
      ${accChart(ins, 600, 210, "d-only")}${accChart(ins, 320, 170, "p-only")}
    </article>
    <article class="card glass c-tc">
      <header class="ch"><h3>By time control</h3></header>
      <ul class="tcl">${tcs.map((t) => `<li>
        <span class="tc">${icon(t.c)}${cap(t.c)}</span>
        <span class="faint num games">${t.won + t.drawn + t.lost}</span>
        <span class="wdl" role="img" aria-label="${t.won} won, ${t.drawn} drawn, ${t.lost} lost">${t.won ? `<i class="w" style="flex:${t.won}"></i>` : ""}${t.drawn ? `<i class="d" style="flex:${t.drawn}"></i>` : ""}${t.lost ? `<i class="l" style="flex:${t.lost}"></i>` : ""}</span>
        <span class="num tacc">${t.acc !== undefined ? t.acc.toFixed(1) : "–"}</span></li>`).join("")}</ul>
      <div class="legend"><span><i class="w"></i>Won</span><span><i class="d"></i>Drawn</span><span><i class="l"></i>Lost</span><span class="spacer"></span><span>Games and accuracy</span></div>
    </article>
    <article class="card glass c-phase">
      <header class="ch"><h3>Where mistakes happen</h3></header>
      ${total ? `<div class="phases" role="img" aria-label="Mistakes, misses and blunders by phase: ${PHASES.map((p, i) => `${p} ${pcts[i]}%`).join(", ")}.">
        ${PHASES.map((p, i) => `<div class="ph${i === top ? " hi" : ""}"><span class="num ph-pct">${pcts[i]}%</span><span class="ph-bar" style="--h:${pcts[i]}"></span><span class="ph-name">${cap(p)}</span></div>`).join("")}
      </div><p class="note">Share of your ${plural(total, "mistake")}, misses and blunders in each phase.</p>`
      : `<p class="note">No mistakes, misses or blunders in your reviewed games yet.</p>`}
    </article>
    <article class="card glass c-clock">
      <header class="ch"><h3>When your clock is low</h3></header>
      ${ck ? `<div class="clock">
        <div class="cl-row"><span class="cl-name">Normal clock</span><span class="cl-bar"><i style="width:${ck.normalAcc.toFixed(1)}%"></i></span><span class="num cl-val">${ck.normalAcc.toFixed(1)}</span></div>
        <div class="cl-row low"><span class="cl-name">Low clock (under 15 s or a tenth of your time)</span><span class="cl-bar"><i style="width:${ck.lowAcc.toFixed(1)}%"></i></span><span class="num cl-val">${ck.lowAcc.toFixed(1)}</span></div>
      </div><p class="note">${Math.abs(ck.normalAcc - ck.lowAcc).toFixed(0)} points ${ck.lowAcc <= ck.normalAcc ? "lower" : "higher"} when time is short, over ${plural(ck.lowMoves, "move")}.</p>`
      : `<p class="note">Not enough low-clock moves yet to compare.</p>`}
    </article>
  </div></section>`;
}

function suggestion(s: Suggestion, items: Map<string, PracticeItem>): string {
  const first = s.practice.map((id) => items.get(id)).find(Boolean);
  const n = s.practice.filter((id) => items.has(id)).length;
  return `<article class="card glass tip">
    ${first ? `<div class="board mini tip-board" data-fen="${esc(first.fen)}" role="img" aria-label="Example position from your games"></div>` : `<div class="tip-board tip-icon">${icon("bulb")}</div>`}
    <h3>${esc(s.title)}</h3>
    <p class="advice">${icon("bulb")}<span>${esc(s.tip)}</span></p>
    <div class="tip-actions">
      ${n ? `<a class="btn btn-tinted" href="#/practice?ids=${s.practice.filter((id) => items.has(id)).map(encodeURIComponent).join(",")}">Practice these (${n})</a>` : ""}
      ${s.lesson ? `<a class="link lesson" href="${esc(s.lesson.url)}" target="_blank" rel="noopener">${esc(s.lesson.label)}</a>` : ""}
    </div>
  </article>`;
}

function practiceBlock(items: PracticeItem[]): string {
  const solved = items.filter((i) => i.solved).length, next = items.find((i) => !i.solved);
  const opp = (uuid: string) => {
    const g = state.games.find((x) => x.uuid === uuid);
    return g ? (g.white.username.toLowerCase() === state.user ? g.black.username : g.white.username) : "";
  };
  const bar = items.length <= 60
    ? `<div class="segbar" role="img" aria-label="${solved} of ${items.length} solved">${items.map((_, i) => `<i class="${i < solved ? "on" : ""}"></i>`).join("")}</div>`
    : `<div class="pbar" role="img" aria-label="${solved} of ${items.length} solved"><i style="width:${(solved / items.length) * 100}%"></i></div>`;
  return `<section class="block" aria-labelledby="t-prac"><h2 id="t-prac">Practice</h2><div class="prac">
    <article class="card glass set">
      <p class="set-label">Your puzzle set</p>
      <p class="set-big num">${plural(items.length, "position")} · ${solved} solved</p>
      ${bar}
      <p class="muted set-copy">Every position comes from a mistake in your own games. Each review adds new ones.</p>
      <a class="btn btn-primary set-go" href="#/practice">${solved && !next ? "Practice again" : "Start practice"}</a>
    </article>
    ${next ? `<a class="card glass puzzle" href="#/practice" aria-label="Start with this puzzle">
      <div class="pz-head"><span class="disc ${sideOf(next.fen)}"></span><div>
        <p class="pz-q">Find the better move for ${cap(sideOf(next.fen))}</p>
        <p class="faint pz-src">From your game vs ${esc(opp(next.uuid))}, move ${Math.ceil(next.ply / 2)}</p></div></div>
      <div class="board pz-board" data-fen="${esc(next.fen)}" role="img" aria-label="Puzzle: ${sideOf(next.fen)} to move."></div>
    </a>` : ""}
  </div></section>`;
}

export function insights(root: HTMLElement): () => void {
  let alive = true;
  const boards: Board[] = [];
  root.dataset.view = "insights";
  root.innerHTML = `${topbar({ back: "#/", backLabel: "Back to games", title: "Insights" })}<main class="ins"><p class="loading muted">Reading your reviews…</p></main>`;
  wireChip(root);
  const main = root.querySelector<HTMLElement>("main")!;

  void (async () => {
    const reviews = await allReviews();
    if (!alive) return;
    if (reviews.length < MIN_REVIEWED) {
      main.innerHTML = `<div class="intro"><h1>Insights</h1></div><div class="card glass ins-wait">
        <p class="set-big num">${reviews.length} of ${MIN_REVIEWED} games reviewed</p>
        <div class="segbar">${Array.from({ length: MIN_REVIEWED }, (_, i) => `<i class="${i < reviews.length ? "on" : ""}"></i>`).join("")}</div>
        <p class="muted">Your coach needs at least ${MIN_REVIEWED} reviewed games to spot patterns. Rewind reviews your newest games in the background while the app is open.</p>
        <a class="btn btn-tinted" href="#/">Back to games</a></div>`;
      return;
    }
    const ins = buildInsights(state.user, state.games, reviews);
    const items = await practiceSet(reviews);
    if (!alive) return;
    const byId = new Map(items.map((i) => [i.id, i]));
    main.innerHTML = `<div class="intro"><h1>Insights</h1>
        <p class="muted">From your ${plural(ins.games, "reviewed game")}${ins.first ? (shortDate(ins.first) === shortDate(ins.last!) ? `, all from ${shortDate(ins.first)}` : `, ${shortDate(ins.first)} to ${shortDate(ins.last!)}`) : ""}.</p></div>
      ${trends(ins)}
      <section class="block" aria-labelledby="t-sugg"><h2 id="t-sugg">What to work on</h2><div class="sugg">
        ${ins.suggestions.length ? ins.suggestions.map((s) => suggestion(s, byId)).join("")
          : `<article class="card glass"><p class="muted">No clear pattern yet. Keep playing and reviewing; the coach needs a few more games to be sure.</p></article>`}
      </div></section>
      ${items.length ? practiceBlock(items) : ""}`;
    for (const el of main.querySelectorAll<HTMLElement>(".board[data-fen]")) {
      const b = makeBoard(el, sideOf(el.dataset.fen!), !el.classList.contains("mini"));
      b.show({ fen: el.dataset.fen! });
      boards.push(b);
    }
  })();
  return () => { alive = false; boards.forEach((b) => b.destroy()); };
}
