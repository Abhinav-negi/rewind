// Run manually: `node scripts/make-icons.mjs`. Writes favicon.svg, app icons and og.png into public/; keep the outputs in the repo.
// shortcut: borrows resvg from the transmute project and Noto Sans from /usr/share/fonts (this PC only); add @resvg/resvg-js as a devDependency if it must run elsewhere.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const { Resvg } = createRequire(import.meta.url)("/home/abhinav/Vibe Coded/transmute/web/node_modules/@resvg/resvg-js/index.js");
const pub = fileURLToPath(new URL("../public", import.meta.url));
const fontFiles = ["Regular", "Bold"].map((w) => `/usr/share/fonts/truetype/noto/NotoSans-${w}.ttf`);
for (const f of fontFiles) assert.ok(existsSync(f), `missing font ${f}: resvg would silently drop the text`);

const png = (svg, size) => {
  const img = new Resvg(svg, { fitTo: { mode: "width", value: size }, font: { fontFiles, loadSystemFonts: false, defaultFontFamily: "Noto Sans" } }).render();
  assert.equal(img.width, size);
  return img.asPng();
};

// Light tokens from src/styles/tokens.css (resvg has no CSS variables).
const ink = "#17201C", ink2 = "#55605B", light = "#EFE9DA", dark = "#8FA38B", teal = "#1C9AA6";
const ground = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F4F6F3"/><stop offset="1" stop-color="#E5E9E4"/></linearGradient>`;
const shadow = (blur) => `<filter id="sh" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="${blur / 2}" stdDeviation="${blur}" flood-color="#101814" flood-opacity=".2"/></filter>`;

// The Brand.astro mark on a 24 grid: a square, half filled (a ply is half a move), plus a teal grade dot.
const mark = (id, ring = false) =>
  `<clipPath id="${id}"><rect width="24" height="24" rx="7"/></clipPath>` +
  `<g clip-path="url(#${id})"><rect width="24" height="24" fill="${light}"/><path d="M0 0h12v24H0z" fill="${dark}"/>` +
  `<circle cx="17.5" cy="6.5" r="4.2" fill="${teal}" stroke="#fff" stroke-width="1.5"/></g>` +
  // hairline edge like .brand-mark's, only at favicon size: scaled up it reads as an outline
  (ring ? `<rect x=".25" y=".25" width="23.5" height="23.5" rx="6.75" fill="none" stroke="${ink}" stroke-opacity=".09" stroke-width=".5"/>` : "");

writeFileSync(join(pub, "favicon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${mark("m", true)}</svg>\n`);

// App icons: opaque ground, mark centred. `share` = mark width / icon width; maskable keeps it inside the 80% safe circle.
const icon = (share) => {
  const s = 100 * share, o = (100 - s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs>${ground}${shadow(3)}</defs><rect width="100" height="100" fill="url(#bg)"/>` +
    `<g filter="url(#sh)" transform="translate(${o} ${o}) scale(${s / 24})">${mark("m")}</g></svg>`;
};
writeFileSync(join(pub, "icon-192.png"), png(icon(0.62), 192));
writeFileSync(join(pub, "icon-512.png"), png(icon(0.62), 512));
writeFileSync(join(pub, "apple-touch-icon.png"), png(icon(0.62), 180));
assert.ok(0.5 * Math.SQRT2 / 2 < 0.4, "maskable mark must fit the safe circle");
writeFileSync(join(pub, "icon-maskable-512.png"), png(icon(0.5), 512));

// Open Graph card, 1200x630: wordmark, the headline, and a bare board with one brilliant move.
const sq = 60, bx = 708, by = 75; // 8x8 board, 480px
let squares = "";
for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
  if ((r + f) % 2) squares += `<rect x="${f * sq}" y="${r * sq}" width="${sq}" height="${sq}" fill="${dark}"/>`;
}
const hit = (f, r) => `<rect x="${f * sq}" y="${r * sq}" width="${sq}" height="${sq}" fill="${teal}" fill-opacity=".38"/>`;
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs>${ground}${shadow(24)}<clipPath id="b"><rect width="480" height="480" rx="18"/></clipPath></defs>
<rect width="1200" height="630" fill="url(#bg)"/>
<g transform="translate(84 76) scale(2.5)">${mark("m")}</g>
<text x="160" y="121" font-weight="700" font-size="46" letter-spacing="-1.6" fill="${ink}">Rewind</text>
<text font-weight="700" font-size="68" letter-spacing="-2.4" fill="${ink}"><tspan x="80" y="282">Free chess game</tspan><tspan x="80" y="360">review for your</tspan><tspan x="80" y="438">chess.com games</tspan></text>
<text x="84" y="520" font-size="27" fill="${ink2}">Stockfish in your browser. No premium.</text>
<g transform="translate(${bx} ${by})">
  <g filter="url(#sh)"><rect width="480" height="480" rx="18" fill="${light}"/></g>
  <g clip-path="url(#b)"><rect width="480" height="480" fill="${light}"/>${squares}${hit(5, 5)}${hit(4, 3)}</g>
  <g transform="translate(${4 * sq + 50} ${3 * sq + 8})"><circle r="24" fill="#fff" fill-opacity=".95"/><circle r="20" fill="${teal}"/>
  <text y="8" text-anchor="middle" font-weight="700" font-size="23" letter-spacing="-1.2" fill="#fff">!!</text></g>
</g>
</svg>`;
writeFileSync(join(pub, "og.png"), png(og, 1200));
console.log("wrote favicon.svg, icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png, og.png");
