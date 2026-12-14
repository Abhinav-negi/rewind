// Home: the insights card, a time-control filter and the games list, patched live while analysis runs.
import { colorOf, resultFor } from "../../lib/chesscom.ts";
import { status, subscribe } from "../../lib/queue.ts";
import { buildInsights, type Insights } from "../../lib/insights.ts";
import type { Game, TimeClass } from "../../lib/types.ts";
import { state, on, refresh, cachedReview, reviewOf, allReviews } from "../data.ts";
import { esc, icon, tcLabel, ago, openingFromPgn, RES_LABEL, cap, ring, QUEUED, accPill, pathOf, TIME_CLASSES } from "../ui.ts";
import { topbar, wireChip } from "./shell.ts";

export const MIN_REVIEWED = 3;
const PAGE = 100; // rows drawn at a time: a busy account has thousands of games a month
let filter: TimeClass | "all" = "all"; // kept between visits in this session
let shown = PAGE;

function stCell(g: Game): string {
  const r = cachedReview(g.uuid), me = colorOf(g, state.user)!;
  if (r) return accPill(r.accuracy[me]);
  const s = status(g.uuid);
  if (s.state === "running") return ring(s.total ? s.done! / s.total : 0);
  return s.state === "queued" ? QUEUED : "";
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
      <span class="ins-tip-text">Rewind reviews your newest games in the background while this page is open.</span>
    </div>
  </div>`;
}

export function home(root: HTMLElement): () => void {
  let alive = true;
  root.dataset.view = "home";
  root.innerHTML = `${topbar({ play: true })}
  <main class="home">
    <div class="ins-slot"></div>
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
    const cell = list.querySelector(`[data-uuid="${CSS.escape(e.uuid)}"] .st`);
    if (!e.finished) { if (cell) cell.innerHTML = ring(e.total ? e.done / e.total : 0); return; }
    const g = state.games.find((x) => x.uuid === e.uuid);
    if (g) void reviewOf(g).then(() => alive && renderInsight());
  });
  const offs = [on("games", () => { renderList(); void renderInsight(); }), on("status", renderLine)];

  renderList();
  renderLine();
  void renderInsight();
  return () => { alive = false; unsub(); offs.forEach((f) => f()); };
}
