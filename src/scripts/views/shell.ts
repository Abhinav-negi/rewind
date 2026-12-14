// Top bar shared by every view: brand or back button, a title, and the username chip.
import { forgetUser } from "../../lib/chesscom.ts";
import { state } from "../data.ts";
import { esc, icon } from "../ui.ts";

const BRAND = `<a class="brand" href="#/" aria-label="Rewind, your games">
  <svg class="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" fill="var(--sq-light)"/><path d="M0 0h12v24H0z" fill="var(--sq-dark)"/><circle cx="17.5" cy="6.5" r="4.2" fill="var(--g-brilliant)" stroke="#fff" stroke-width="1.5"/></svg>
  <span class="brand-word">Rewind</span></a>`;

/** `title` and `sub` must already be escaped. */
export function topbar(o: { back?: string; backLabel?: string; title?: string; sub?: string; chip?: boolean; play?: boolean } = {}): string {
  const u = esc(state.user);
  const lead = o.back
    ? `<a class="icon-btn back" href="${o.back}" aria-label="${o.backLabel ?? "Back"}">${icon("back")}</a>`
    : BRAND;
  const title = o.title ? `<div class="tb-title"><span class="topbar-title">${o.title}</span>${o.sub ? `<span class="sub">${o.sub}</span>` : ""}</div>` : "";
  const chip = o.chip === false ? "" : `<button class="chip" data-switch aria-label="Signed in as ${u}. Switch user"><span class="avatar">${esc(state.user.charAt(0).toUpperCase())}</span><span class="chip-name">${u}</span>${icon("down")}</button>`;
  const play = o.play ? `<a class="btn btn-tinted tb-play" href="#/play">${icon("board")}<span>Play<span class="tb-long"> the bot</span></span></a>` : "";
  return `<header class="topbar"><div class="topbar-in">${lead}${title}<span class="spacer"></span>${play}${chip}</div></header>`;
}

/** Wire the username chip: confirm, forget the user, back to the landing page. */
export function wireChip(root: HTMLElement) {
  root.querySelector("[data-switch]")?.addEventListener("click", () => {
    if (!confirm(`Switch away from ${state.user}? Your reviews stay saved on this device.`)) return;
    forgetUser();
    location.href = "/";
  });
}
