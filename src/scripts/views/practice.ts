// Practice: your own mistakes as puzzles, one at a time on the Retry board. Progress is saved per position.
import { get, put } from "../../lib/store.ts";
import type { Analysis, Color, PracticeItem } from "../../lib/types.ts";
import { state, allReviews, practiceSet } from "../data.ts";
import { makeBoard, type Board } from "../board.ts";
import { retry, type Retry, type RetryState } from "../retry.ts";
import { esc, icon, cap } from "../ui.ts";
import { topbar, wireChip } from "./shell.ts";

const MSG: Record<RetryState, string> = { ready: "Your move. Drag or tap a piece.", checking: "Checking…", right: "Correct!", wrong: "Not quite, try again" };

export function practice(root: HTMLElement, ids: string[]): () => void {
  let alive = true, board: Board | undefined, rt: Retry | undefined;
  root.dataset.view = "practice";
  root.innerHTML = `${topbar({ back: "#/insights", backLabel: "Back to insights", title: "Practice" })}<main class="review prac-view"><p class="loading muted">Gathering your positions…</p></main>`;
  wireChip(root);
  const main = root.querySelector<HTMLElement>("main")!;

  void (async () => {
    const want = new Set(ids);
    const all = await practiceSet(await allReviews());
    if (!alive) return;
    const items = want.size ? all.filter((i) => want.has(i.id)) : all;
    if (!items.length) {
      main.innerHTML = `<div class="gone glass"><h1>Nothing to practise yet</h1><p class="muted">Positions come from the mistakes in your reviewed games. Review a few more and come back.</p><a class="btn btn-tinted" href="#/">Back to games</a></div>`;
      return;
    }
    main.innerHTML = `<section class="stage" aria-label="Board"><div class="board-col"><div class="board main-board" role="img"></div></div></section>
      <aside class="side">
        <section class="sec movecard pz-card" aria-live="polite"></section>
        <nav class="dock controls" aria-label="Puzzle controls">
          <button class="icon-btn" type="button" data-hint aria-label="Show hint">${icon("bulb")}</button>
          <button class="btn btn-primary" type="button" data-skip>Next</button>
          <button class="icon-btn" type="button" data-reveal aria-label="Reveal the answer">${icon("eye")}</button>
        </nav>
      </aside>`;
    const card = main.querySelector<HTMLElement>(".pz-card")!, boardEl = main.querySelector<HTMLElement>(".main-board")!;
    const sub = root.querySelector(".tb-title")!.appendChild(document.createElement("span"));
    sub.className = "sub";
    const count = () => { sub.textContent = `${items.filter((x) => x.solved).length} of ${items.length} solved`; };
    let i = 0, cur: PracticeItem;
    let attempts = 0;

    function head(s: RetryState) {
      const side: Color = cur.fen.split(" ")[1] === "b" ? "black" : "white";
      const g = state.games.find((x) => x.uuid === cur.uuid);
      const opp = g ? (g.white.username.toLowerCase() === state.user ? g.black.username : g.white.username) : "";
      card.innerHTML = `<div class="mc-head"><span class="disc ${side}"></span><div>
          <div class="mc-san">Find the better move for ${cap(side)}</div>
          <div class="mc-grade">From your game vs ${esc(opp)}, move ${Math.ceil(cur.ply / 2)}${cur.solved ? " · solved before" : ""}</div></div></div>
        <p class="mc-note rt-msg ${s}">${MSG[s]}</p>
        <div class="mc-foot"><div class="mc-meta"><span>${i + 1} of ${items.length}</span></div></div>`;
      main.querySelector("[data-skip]")!.textContent = i + 1 < items.length ? "Next" : "Finish";
    }

    async function save(ok: boolean) {
      cur = { ...cur, solved: cur.solved || ok, tries: cur.tries + 1, last: Date.now() };
      items[i] = cur;
      count();
      try { await put("practice", cur); } catch (e) { console.error(e); }
    }

    async function show(k: number) {
      rt?.stop();
      i = k;
      if (i >= items.length) return done();
      cur = items[i];
      attempts = 0;
      count();
      const an = await get<Analysis>("analyses", cur.uuid).catch(() => undefined);
      if (!alive) return;
      const ev = an?.evals[cur.ply - 1];
      if (!ev) return show(i + 1); // analysis gone (e.g. engine upgrade): skip rather than judge against nothing
      const side: Color = cur.fen.split(" ")[1] === "b" ? "black" : "white";
      board ??= makeBoard(boardEl, side);
      board.cg.set({ orientation: side });
      boardEl.setAttribute("aria-label", `Puzzle: ${side} to move. Find the better move.`);
      rt = retry(board, { fen: cur.fen, best: ev.lines[0], second: ev.lines[1] }, (s) => {
        if (!alive) return;
        head(s);
        if (s === "right" || s === "wrong") { attempts++; void save(s === "right"); }
      });
    }

    function done() {
      const solved = items.filter((x) => x.solved).length;
      card.innerHTML = `<div class="mc-head"><div><div class="mc-san">Set finished</div><div class="mc-grade">${solved} of ${items.length} solved</div></div></div>
        <p class="mc-note">Every review adds new positions from your games.</p>
        <div class="mc-foot"><div class="mc-meta"></div><a class="btn btn-tinted" href="#/insights">Back to insights</a></div>`;
      main.querySelector<HTMLButtonElement>("[data-skip]")!.textContent = "Start again";
      i = items.length;
    }

    main.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-hint]")) rt?.hint();
      else if (t.closest("[data-reveal]")) { rt?.answer(); if (!attempts) void save(false); attempts++; }
      else if (t.closest("[data-skip]")) void show(i >= items.length ? 0 : i + 1);
    });
    void show(0);
  })();
  return () => { alive = false; rt?.stop(); board?.destroy(); };
}
