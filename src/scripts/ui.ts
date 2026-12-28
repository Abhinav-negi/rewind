// Small pure helpers shared by the views: escaping, icons, dates, clocks, labels. No DOM access at import time.
import { GRADES, badgeSvg } from "../lib/grades.ts";
import type { Color, Game, Grade, TimeClass } from "../lib/types.ts";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escape anything (chess.com data is untrusted) before it goes into innerHTML. */
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

// Same paths as src/components/Icon.astro (24×24 strokes in currentColor).
const P = {
  bullet: `<path d="M5 15.5 15 5.5a3.5 3.5 0 0 1 3.5 3.5l-10 10Z"/><path d="m4 20 3-3"/>`,
  blitz: `<path d="M13.5 3 6 13.5h5.5L10.5 21 18 10.5h-5.5Z"/>`,
  rapid: `<circle cx="12" cy="13.5" r="7"/><path d="M12 10v3.5l2.5 1.5M10 3.5h4M12 3.5v3"/>`,
  daily: `<circle cx="12" cy="12" r="3.6"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>`,
  prev: `<path d="m14.5 6-6 6 6 6"/>`,
  next: `<path d="m9.5 6 6 6-6 6"/>`,
  first: `<path d="m17.5 6-6 6 6 6M7 6v12"/>`,
  last: `<path d="m6.5 6 6 6-6 6M17 6v12"/>`,
  down: `<path d="m7 10 5 5 5-5"/>`,
  back: `<path d="M15 5.5 8.5 12l6.5 6.5"/>`,
  retry: `<path d="M5 12a7 7 0 1 0 2.1-5"/><path d="M5 4.5V8h3.5"/>`,
  bulb: `<path d="M9.5 17.5h5M10 20.5h4M12 3.5a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V17h5v-.6c0-.8.4-1.5 1-2A6 6 0 0 0 12 3.5Z"/>`,
  board: `<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 4v16M4 12h16"/>`,
  eye: `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>`,
};
export type IconName = keyof typeof P;
export const icon = (name: IconName, cls = "") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] ?? ""}</svg>`;

/** Same markup as src/components/Badge.astro. */
export const badge = (g: Grade, size: "sm" | "md" | "lg" = "md", label = false) =>
  `<span class="badge badge-${size}" title="${GRADES[g].label}">${badgeSvg(g)}${label ? `<span class="badge-label">${GRADES[g].label}</span>` : `<span class="sr">${GRADES[g].label}</span>`}</span>`;

export const TIME_CLASSES: TimeClass[] = ["bullet", "blitz", "rapid", "daily"];
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "180+2" -> "3+2", "180" -> "3 min", "30" -> "30 sec", "1/86400" -> "1 day". */
export function tcLabel(tc: string): string {
  const daily = /^1\/(\d+)$/.exec(tc);
  if (daily) { const d = Math.round(+daily[1] / 86400); return `${d} day${d === 1 ? "" : "s"}`; }
  const m = /^(\d+)(?:\+(\d+))?$/.exec(tc);
  if (!m) return "";
  const base = +m[1], inc = +(m[2] ?? 0);
  const b = base >= 60 ? String(+(base / 60).toFixed(1)) : `${base}s`;
  return inc ? `${b}+${inc}` : base >= 60 ? `${b} min` : `${base} sec`;
}

/** "2h ago", "Yesterday", "Dec 11", "Dec 11, 2024". `now` is ms, for tests. */
export function ago(sec: number, now = Date.now()): string {
  const d = now / 1000 - sec;
  if (d < 3600) return `${Math.max(1, Math.floor(d / 60))}m ago`;
  const then = new Date(sec * 1000), today = new Date(now);
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(then.toDateString()).getTime()) / 864e5);
  if (days === 0) return `${Math.floor(d / 3600)}h ago`;
  if (days === 1) return "Yesterday";
  return then.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(then.getFullYear() !== today.getFullYear() && { year: "numeric" }) });
}

export const shortDate = (sec: number) => new Date(sec * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export const fmtClock = (s: number) => {
  const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};
export const fmtSpent = (s: number) => (s < 1 ? "under 1s" : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`);

/** Readable opening from the PGN's ECOUrl tag slug, e.g. ".../Italian-Game-Two-Knights-Defense-4.d3" -> "Italian Game Two Knights Defense". */
export function openingFromPgn(pgn: string): string | undefined {
  const url = /\[ECOUrl "([^"]*)"\]/.exec(pgn)?.[1];
  let slug = url?.split("/").pop() ?? "";
  try { slug = decodeURIComponent(slug); } catch { /* keep raw */ }
  const words: string[] = [];
  for (const w of slug.split("-")) {
    if (!w || /^\d/.test(w)) break; // move text like "4.d3" or "2...Nf6" starts the line, not the name
    words.push(w);
  }
  if (words.at(-1) === "with") words.pop(); // "Modern-Defense-with-1-e4"
  return words.length ? words.join(" ").replace(/\b(King|Queen)s\b/g, "$1's") : undefined;
}

const WIN_BY: Record<string, string> = {
  resigned: "by resignation", checkmated: "by checkmate", timeout: "on time", abandoned: "by abandonment",
};
const DRAW_BY: Record<string, string> = {
  agreed: "by agreement", repetition: "by repetition", stalemate: "by stalemate", insufficient: "by insufficient material",
  "50move": "by the 50-move rule", timevsinsufficient: "on time vs insufficient material",
};
/** "Won by resignation", "Lost on time", "Draw by repetition". Codes go through fixed tables, never into the page raw. */
export function resultText(game: Game, me: Color, res: "win" | "loss" | "draw"): string {
  const opp: Color = me === "white" ? "black" : "white";
  if (res === "draw") return `Draw ${DRAW_BY[game[me].result] ?? ""}`.trim();
  if (res === "win") return `Won ${WIN_BY[game[opp].result] ?? ""}`.trim();
  return `Lost ${WIN_BY[game[me].result] ?? ""}`.trim();
}

export const RES_LABEL = { win: "Won", loss: "Lost", draw: "Draw" } as const;

/** Progress ring (Home rows) for a fraction 0..1. */
export function ring(frac: number): string {
  const C = 2 * Math.PI * 9, pct = Math.round(frac * 100);
  return `<span class="ring"><svg viewBox="0 0 22 22" aria-hidden="true"><circle class="track" cx="11" cy="11" r="9" fill="none" stroke-width="2.4"/><circle class="val" cx="11" cy="11" r="9" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="${((C * pct) / 100).toFixed(2)} ${C.toFixed(2)}"/></svg>Reviewing ${pct}%</span>`;
}
export const QUEUED = `<span class="queued"><svg viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2 3.2"/></svg>Queued</span>`;
export const accPill = (acc: number) => `<span class="acc" aria-label="Accuracy ${acc.toFixed(1)}">${acc.toFixed(1)}</span>`;

/** Sparkline / line-chart path through points already in pixel space. */
export const pathOf = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
