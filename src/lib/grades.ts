// Move grades: labels, symbols and our own badge glyphs. Colours come from --g-<grade> in tokens.css.

import type { Grade } from "./types.ts";
export type { Grade }; // components and mocks import Grade from here

export const ORDER: Grade[] = [
  "brilliant", "great", "best", "excellent", "good", "book", "inaccuracy", "mistake", "miss", "blunder",
];

export const GRADES: Record<Grade, { label: string; sym: string }> = {
  brilliant: { label: "Brilliant", sym: "!!" },
  great: { label: "Great", sym: "!" },
  best: { label: "Best", sym: "★" },
  excellent: { label: "Excellent", sym: "" },
  good: { label: "Good", sym: "" },
  book: { label: "Book", sym: "" },
  inaccuracy: { label: "Inaccuracy", sym: "?!" },
  mistake: { label: "Mistake", sym: "?" },
  miss: { label: "Miss", sym: "" },
  blunder: { label: "Blunder", sym: "??" },
};

const text = (t: string) =>
  `<text x="10" y="14.1" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,system-ui,sans-serif" font-size="11.5" font-weight="800" letter-spacing="-0.7" fill="#fff">${t}</text>`;
const line = `fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"`;

/** White glyph drawn in a 20×20 box, to sit on the grade-coloured disc. */
export function glyph(g: Grade): string {
  switch (g) {
    case "best":
      return `<path d="M10 4.2 11.5 8 15.6 8.2 12.4 10.8 13.5 14.8 10 12.5 6.5 14.8 7.6 10.8 4.4 8.2 8.5 8Z" fill="#fff" stroke="#fff" stroke-width=".8" stroke-linejoin="round"/>`;
    case "excellent":
      return `<path d="M4.3 10.4 6.9 13 11.9 7.6" ${line}/><path d="M10.2 12.4 10.8 13 15.8 7.6" ${line}/>`;
    case "good":
      return `<path d="M6 10.3 8.7 13 14.1 7.4" ${line}/>`;
    case "book":
      return `<path d="M9.3 6.4C8 5.5 6.2 5.2 4.7 5.5v8.6c1.5-.3 3.3 0 4.6.9Z M10.7 6.4c1.3-.9 3.1-1.2 4.6-.9v8.6c-1.5-.3-3.3 0-4.6.9Z" fill="#fff"/>`;
    case "miss":
      return `<path d="M6.8 6.8 13.2 13.2 M13.2 6.8 6.8 13.2" ${line}/>`;
    default:
      return text(GRADES[g].sym);
  }
}

/** Inline badge for lists and cards. */
export function badgeSvg(g: Grade): string {
  return `<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" style="fill:var(--g-${g})"/>${glyph(g)}</svg>`;
}

/** Badge for a chessground customSvg shape: drawn in the square's 0–100 box, at its top-right corner,
 *  with a light ring so it separates from green squares. */
export function boardBadge(g: Grade): string {
  return `<g transform="translate(66 -10)">
    <circle cx="22" cy="22" r="22" fill="rgba(0,0,0,.18)" transform="translate(0 2)"/>
    <circle cx="22" cy="22" r="22" fill="#fff" fill-opacity=".94"/>
    <circle cx="22" cy="22" r="19" style="fill:var(--g-${g})"/>
    <g transform="translate(3 3) scale(1.9)">${glyph(g)}</g>
  </g>`;
}
