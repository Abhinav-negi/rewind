// Home: "review my last 10 / 20", the insights card, a time-control filter and the games list, patched live while reviews run.
import { colorOf, resultFor } from "../../lib/chesscom.ts";
import { batchStatus, status, stopBatch, subscribe } from "../../lib/queue.ts";
import { buildInsights, type Insights } from "../../lib/insights.ts";
import { get } from "../../lib/store.ts";
import { ENGINE_ID } from "../../lib/types.ts";
import type { Analysis, Game, TimeClass } from "../../lib/types.ts";
import { state, on, refresh, cachedReview, reviewOf, allReviews, reviewLast } from "../data.ts";
import { esc, icon, tcLabel, ago, openingFromPgn, RES_LABEL, cap, ring, QUEUED, accPill, pathOf, TIME_CLASSES } from "../ui.ts";
import { topbar, wireChip } from "./shell.ts";

export const MIN_REVIEWED = 3;
const PAGE = 100; // rows drawn at a time: a busy account has thousands of games a month
let filter: TimeClass | "all" = "all"; // kept between visits in this session
let shown = PAGE;
// The batch started from this page, kept while you visit a game: which games it covers, and how the last one ended.
let batch: { ids: string[]; stopped: boolean } | undefined;
let outcome: { title: string; text: string; bad?: boolean } | undefined;

function stCell(g: Game): string {
  const r = cachedReview(g.uuid), me = colorOf(g, state.user)!;
  const s = status(g.uuid);
  if (s.state === "running") return ring(s.total ? s.done! / s.total : 0); // before the pill: an older review may be being redone
  if (s.state === "queued") return QUEUED;
  return r ? accPill(r.accuracy[me]) : `<span class="todo">Open to review</span>`;
}

function row(g: Game): string {
  const me = colorOf(g, state.user)!, opp = me === "white" ? g.black : g.white;
  const res = resultFor(g, state.user), tcl = esc(tcLabel(g.timeControl));
  const tc = TIME_CLASSES.includes(g.timeClass) ? g.timeClass : null;
  const opening = cachedReview(g.uuid)?.opening?.name ?? openingFromPgn(g.pgn) ?? "";
  return `<a class="row" role="listitem" href="#/g/${encodeURIComponent(g.uuid)}" data-uuid="${esc(g.uuid)}">
    <span class="rbar ${res}"></span>
    <span class="result ${res}">${RES_LABEL[res]}</span>
    <span class="opp"><span class="opp-name">${esc(opp.username)}</span><span class="opp-r num">${esc(opp.rating)}</span><span class="sr">, ${RES_LABEL[res]}</span></span>
    <span class="mine num">${esc(g[me].rating)}</span>
    <span class="meta">
      <span class="tc" title="${tc ? cap(tc) : ""} ${tcl}">${tc ? icon(tc) : ""}<span class="tcl">${tcl}</span></span>
      <span class="open">${esc(opening)}</span>
      <span class="date">${ago(g.end)}</span>
    </span>
    <span class="st">${stCell(g)}</span>
  </a>`;
}

const HEAD = `<div class="row head" aria-hidden="true"><span></span><span>Result</span><span>Opponent</span><span>You</span>
  <span class="meta"><span>Time</span><span>Opening</span><span>Played</span></span><span class="st">Accuracy</span></div>`;

function insightCard(ins: Insights): string {
  const pts = ins.trend.slice(-30).map((p) => p.acc);
  const lo = Math.min(...pts) - 2, hi = Math.max(...pts) + 2, SW = 240, SH = 56;
  const xy = pts.map((a, i): [number, number] => [pts.length > 1 ? (i / (pts.length - 1)) * SW : SW / 2, SH - ((a - lo) / (hi - lo)) * SH]);
  const line = pathOf(xy);
  const delta = ins.recent !== undefined && ins.previous !== undefined ? ins.recent - ins.previous : undefined;
  const before = Math.min(30, ins.games - 30);
  const deltaText = delta === undefined ? "" : `${delta >= 0 ? "Up" : "Down"} ${Math.abs(delta).toFixed(1)} from the ${before} before`;
  const top = ins.suggestions[0];
  return `<a class="insight glass" href="#/insights">
    <div class="ins-num">
      <span class="ins-label">Accuracy, last ${Math.min(30, ins.games)} games</span>
      <span class="ins-big num">${(ins.recent ?? 0).toFixed(1)}</span>
      <span class="ins-delta num${delta !== undefined && delta < 0 ? " down" : ""}">${deltaText}</span>
    </div>
    <svg class="spark ins-spark" viewBox="0 0 ${SW} ${SH}" preserveAspectRatio="none" aria-hidden="true">
      <path class="area" d="${line} L${SW} ${SH} L0 ${SH} Z"/><path class="line" d="${line}" vector-effect="non-scaling-stroke"/>
    </svg>
    <div class="ins-tip">
      <span class="ins-tip-label">${top ? "Your #1 pattern" : "Your coach"}</span>
      <span class="ins-tip-text">${esc(top?.title ?? "No clear weak spot yet. See your trends and practice positions.")}</span>
    </div>
    ${icon("next", "ins-go")}
  </a>`;
}

function emptyCard(n: number): string {
  return `<div class="insight glass ins-empty">
    <div class="ins-num">
      <span class="ins-label">Your coach</span>
      <span class="ins-big num">${n}<span class="of">/${MIN_REVIEWED}</span></span>
      <span class="ins-sub">games reviewed</span>
    </div>
    <div class="segbar ins-spark" aria-hidden="true">${Array.from({ length: MIN_REVIEWED }, (_, i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</div>
    <div class="ins-tip">
      <span class="ins-tip-label">Insights unlock after ${MIN_REVIEWED} reviewed games</span>
      <span class="ins-tip-text">Review your last 10 games and your trends and weak spots show up here.</span>
    </div>
  </div>`;
}

const plural = (n: number) => `${n} game${n === 1 ? "" : "s"}`;
const leftText = (ms: number) => (ms < 60_000 ? "Less than a minute left" : `About ${Math.round(ms / 60_000)} min left`);

const BATCH_RUN = `<div class="b-head"><h2 role="status"></h2><span class="b-eta num"></span></div>
  <div class="pbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-label="Review progress"><i></i></div>
  <div class="b-row"><p>Keep this page open. You can open any game meanwhile.</p><button class="btn btn-tinted" type="button" data-stop>Stop</button></div>`;
const BATCH_IDLE = `<h2 role="status"></h2><p></p>
  <div class="b-row"><button class="btn btn-primary" type="button" data-last="10"></button><button class="btn btn-tinted" type="button" data-last="20"></button></div>`;

export function home(root: HTMLElement): () => void {
  let alive = true;
  root.dataset.view = "home";
  root.innerHTML = `${topbar({ play: true })}
  <main class="home">
    <div class="home-top"><section class="batch glass" aria-label="Review several games"></section><div class="ins-slot"></div></div>
    <div class="listhead">
      <h1>Games</h1>
      <div class="seg filter" role="group" aria-label="Time control">
        ${(["all", ...TIME_CLASSES] as const).map((c) => `<button type="button" data-f="${c}" aria-pressed="${c === filter}">${cap(c)}</button>`).join("")}
      </div>
    </div>
    <p class="syncline" role="status" aria-live="polite"></p>
    <div class="list glass" role="list"></div>
    <button class="btn btn-quiet more" type="button">Load older games</button>
  </main>`;
  wireChip(root);
  const list = root.querySelector<HTMLElement>(".list")!, more = root.querySelector<HTMLButtonElement>(".more")!;
  const line = root.querySelector<HTMLElement>(".syncline")!, slot = root.querySelector<HTMLElement>(".ins-slot")!;
  const box = root.querySelector<HTMLElement>(".batch")!;
  const visible = () => state.games.filter((g) => filter === "all" || g.timeClass === filter);

  function renderList() {
    const games = visible();
    const empty = state.syncing ? "Loading your games from chess.com…"
      : filter === "all" ? "No games saved on this device yet." : `No ${filter} games yet.`;
    list.innerHTML = games.length ? HEAD + games.slice(0, shown).map(row).join("") : `<p class="empty">${empty}</p>`;
    more.hidden = !(games.length > shown || (state.hasOlder && !state.syncing));
  }

  function renderLine() {
    line.classList.toggle("err", !!state.error);
    line.innerHTML = state.error ? `${esc(state.error)} <button class="link" type="button" data-retry>Try again</button>` : state.syncing ? "Updating…" : "";
    more.disabled = state.syncing;
    more.textContent = state.syncing && more.dataset.loading ? "Loading…" : "Load older games";
  }

  // ---------- review my last 10 / 20 ----------
  let starting = false;
  /** `frac`: how far the game under review is, 0..1. Text is patched in place, so Stop keeps its focus. */
  function renderBatch(frac = 0) {
    const b = batchStatus(), mode = b ? "run" : "idle";
    if (box.dataset.mode !== mode) { box.dataset.mode = mode; box.innerHTML = b ? BATCH_RUN : BATCH_IDLE; }
    const h = box.querySelector("h2")!;
    const say = (el: Element, text: string) => { if (el.textContent !== text) el.textContent = text; }; // unchanged text isn't announced again
    if (b) {
      const pct = Math.round((Math.min(b.done + frac, b.total) / b.total) * 100);
      say(h, `Reviewing ${Math.min(b.done + 1, b.total)} of ${b.total}`);
      say(box.querySelector(".b-eta")!, b.etaMs === undefined ? "Working out the time…" : leftText(b.etaMs));
      box.querySelector<HTMLElement>(".pbar i")!.style.width = `${pct}%`;
      box.querySelector(".pbar")!.setAttribute("aria-valuenow", String(pct));
      return;
    }
    const kind = filter === "all" ? "" : `${filter} `;
    say(h, outcome?.title ?? "Review your games");
    h.classList.toggle("err", !!outcome?.bad);
    say(box.querySelector("p")!, outcome?.text ?? "Stockfish goes through your latest games on this device and grades every move.");
    for (const btn of box.querySelectorAll<HTMLButtonElement>("[data-last]")) {
      say(btn, `Review my last ${btn.dataset.last}${kind && ` ${kind.trim()}`}`);
      btn.disabled = starting || !visible().length;
    }
  }

  /** The batch is over: count what really got reviewed, so a game that failed is never reported as done. */
  async function settle() {
    const b = batch;
    batch = undefined;
    if (b) {
      const saved = await Promise.all(b.ids.map((id) => get<Analysis>("analyses", id).catch(() => undefined)));
      const got = saved.filter((a) => a?.engine === ENGINE_ID).length; // an older engine's review doesn't count
      const missing = b.ids.length - got;
      outcome = !missing ? { title: `Done, ${plural(got)} reviewed`, text: "Open any of them below to step through it." }
        : b.stopped ? { title: "Stopped", text: `${got} of ${b.ids.length} reviewed. Start again to pick up the rest.` }
        : { title: `${missing} of ${plural(b.ids.length)} couldn't be reviewed`, text: "Start again to retry, or open the game to review it on its own.", bad: true };
    }
    if (alive) { renderBatch(); renderList(); }
  }

  box.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-stop]")) {
      if (batch) batch.stopped = true;
      stopBatch();
      return;
    }
    const n = Number(t.closest<HTMLElement>("[data-last]")?.dataset.last);
    if (!n || starting) return;
    starting = true;
    outcome = undefined;
    batch = { ids: visible().slice(0, n).map((g) => g.uuid), stopped: false };
    renderBatch();
    try {
      const queued = await reviewLast(n, filter);
      if (!queued) { outcome = { title: "Nothing new to review", text: `Your last ${plural(batch?.ids.length ?? n)} here are already reviewed or in progress.` }; batch = undefined; }
    } catch (err) {
      console.error(err);
      batch = undefined;
      outcome = { title: "Couldn't start the review", text: "Try again in a moment.", bad: true };
    }
    starting = false;
    if (batch && !batchStatus()) return void settle(); // it already ended, e.g. its only game couldn't be read
    if (!alive) return;
    renderBatch();
    renderList(); // rows can now show "Queued"
    box.querySelector<HTMLElement>("[data-stop]")?.focus({ preventScroll: true }); // the button you pressed is gone
  });

  let busy = false, again = false;
  async function renderInsight() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const reviews = await allReviews();
      if (!alive) return;
      slot.innerHTML = reviews.length < MIN_REVIEWED ? emptyCard(reviews.length) : insightCard(buildInsights(state.user, state.games, reviews));
      renderList(); // fills accuracy pills and opening names for games graded just now
    } catch (e) { console.error(e); } finally { busy = false; }
    if (again && alive) { again = false; void renderInsight(); }
  }

  root.querySelector(".filter")!.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-f]");
    if (!b) return;
    filter = b.dataset.f as typeof filter;
    shown = PAGE;
    for (const x of root.querySelectorAll(".filter button")) x.setAttribute("aria-pressed", String(x === b));
    if (!batch) outcome = undefined; // it was about the other filter
    renderBatch();
    renderList();
  });
  more.addEventListener("click", async () => {
    shown += PAGE;
    if (visible().length >= shown) return renderList();
    more.dataset.loading = "1";
    await refresh(true);
    delete more.dataset.loading;
  });
  line.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest("[data-retry]")) void refresh(); });

  const unsub = subscribe((e) => {
    renderBatch(e.finished || !e.total ? 0 : e.done / e.total);
    if (batch && !starting && !batchStatus()) void settle();
    const cell = list.querySelector(`[data-uuid="${CSS.escape(e.uuid)}"] .st`);
    if (!e.finished) { if (cell) cell.innerHTML = ring(e.total ? e.done / e.total : 0); return; }
    const g = state.games.find((x) => x.uuid === e.uuid);
    if (g) void reviewOf(g).then(() => { if (alive) void renderInsight(); });
  });
  const offs = [on("games", () => { renderBatch(); renderList(); void renderInsight(); }), on("status", renderLine)];

  if (batch && !batchStatus()) void settle(); // it ended while you were on another page
  renderBatch();
  renderList();
  renderLine();
  void renderInsight();
  return () => { alive = false; unsub(); offs.forEach((f) => f()); };
}
