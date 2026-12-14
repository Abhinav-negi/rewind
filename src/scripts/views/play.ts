// Practice board: play the bot at a chosen level, with a switch that suggests your best move. The game is kept on this device.
import { Chess } from "chess.js";
import { analyse, botMove, type Strength } from "../../lib/engine.ts";
import type { Color } from "../../lib/types.ts";
import { allowMoves, makeBoard } from "../board.ts";
import { esc, icon } from "../ui.ts";
import { topbar } from "./shell.ts";

// Below 1320 Stockfish has no rating mode, so the first levels use its skill setting instead.
const LEVELS: { name: string; about: string; s: Strength }[] = [
  { name: "Beginner", about: "makes big mistakes", s: { skill: 0, ms: 100 } },
  { name: "Novice", about: "misses a lot", s: { skill: 2, ms: 150 } },
  { name: "Casual", about: "plays loosely", s: { skill: 5, ms: 200 } },
  { name: "Club", about: "about 1400", s: { elo: 1400, ms: 300 } },
  { name: "Strong", about: "about 1700", s: { elo: 1700, ms: 400 } },
  { name: "Expert", about: "about 2000", s: { elo: 2000, ms: 600 } },
  { name: "Master", about: "about 2400", s: { elo: 2400, ms: 800 } },
  { name: "Max", about: "full Stockfish", s: { ms: 1500 } },
];
const KEY = "ply:play"; // "ply:" like the app's other saved keys
interface Saved { level: number; side: Color; suggest: boolean; moves: string[] }

function load(): Saved {
  const d: Saved = { level: 3, side: "white", suggest: false, moves: [] };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      level: Number.isInteger(s.level) && s.level >= 0 && s.level < LEVELS.length ? s.level : d.level,
      side: s.side === "black" ? "black" : "white",
      suggest: s.suggest === true,
      moves: Array.isArray(s.moves) ? s.moves.filter((m: unknown) => typeof m === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m)) : [],
    };
  } catch { return d; }
}

const colorOf = (c: Chess): Color => (c.turn() === "w" ? "white" : "black");
const uciOf = (u: string) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });

export function play(root: HTMLElement): () => void {
  let alive = true, token = 0, asked = ""; // asked: the position a search is already running for
  const st = load();
  const game = new Chess();
  for (const u of st.moves) { try { game.move(uciOf(u)); } catch { break; } } // a damaged save just stops early
  st.moves = game.history({ verbose: true }).map((m) => m.lan);
  let suggestion: { fen: string; uci: string; san: string } | undefined;

  root.dataset.view = "play";
  root.innerHTML = `${topbar({ back: "#/", backLabel: "Back to games", title: "Practice board", chip: false })}
  <main class="review play">
    <section class="stage" aria-label="Board"><div class="board-col"><div class="board main-board" role="img" aria-label="Practice board"></div></div></section>
    <aside class="side">
      <section class="sec setup" aria-label="Game setup">
        <label class="lvl"><span class="lvl-head"><span>Bot level</span><span class="lvl-name"></span></span>
          <input type="range" min="1" max="${LEVELS.length}" step="1" value="${st.level + 1}" aria-describedby="lvl-note"></label>
        <div class="setup-row">
          <div class="seg side-pick" role="group" aria-label="You play">
            <button type="button" data-side="white">White</button><button type="button" data-side="black">Black</button>
          </div>
          <button class="btn btn-tinted" type="button" data-new>New game</button>
        </div>
        <p class="faint" id="lvl-note">Ratings are Stockfish's own estimate, not chess.com ratings.</p>
      </section>
      <section class="sec movecard status" aria-live="polite"></section>
      <section class="sec movelist" aria-label="Moves"><div class="moves"></div></section>
      <nav class="dock controls" aria-label="Game controls">
        <button class="icon-btn" type="button" data-undo aria-label="Take back your last move">${icon("prev")}</button>
        <button class="btn btn-quiet suggest" type="button" data-suggest>${icon("bulb")}<span></span></button>
      </nav>
    </aside>
  </main>`;
  const $ = <T extends Element = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const board = makeBoard($(".main-board"), st.side);
  board.playable(true);
  const range = $<HTMLInputElement>(".lvl input");

  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* storage blocked: the game just isn't kept */ } };
  const mine = () => colorOf(game) === st.side;

  function result(): string | undefined {
    if (game.isCheckmate()) return mine() ? "Checkmate. The bot wins." : "Checkmate. You win!";
    if (game.isStalemate()) return "Draw by stalemate.";
    if (game.isInsufficientMaterial()) return "Draw: not enough pieces left to mate.";
    if (game.isThreefoldRepetition()) return "Draw by repetition.";
    if (game.isDraw()) return "Draw by the 50-move rule.";
  }

  function render() {
    const over = result(), fen = game.fen(), last = st.moves.at(-1);
    const sug = st.suggest && !over && mine() && suggestion?.fen === fen ? suggestion : undefined;
    board.show({ fen, last, arrow: sug?.uci, playable: true });
    if (!over && mine()) allowMoves(board, fen, (o, d) => moved(o + d));
    else board.cg.set({ turnColor: colorOf(game), movable: { color: st.side, dests: new Map() } });

    const lv = LEVELS[st.level];
    $(".lvl-name").textContent = `${st.level + 1} · ${lv.name}, ${lv.about}`;
    for (const b of root.querySelectorAll<HTMLElement>("[data-side]")) b.setAttribute("aria-pressed", String(b.dataset.side === st.side));
    const sb = $("[data-suggest]");
    sb.setAttribute("aria-pressed", String(st.suggest));
    sb.querySelector("span")!.textContent = st.suggest ? "Suggestions on" : "Suggest moves";
    $<HTMLButtonElement>("[data-undo]").disabled = !game.history().some((_, i) => (i % 2 === 0) === (st.side === "white"));

    const status = over ?? (mine() ? "Your move" : "Bot is thinking…");
    const hint = !st.suggest || over || !mine() ? "" : sug ? `Suggested: <b>${esc(sug.san)}</b>` : "Finding a good move…";
    $(".status").innerHTML = `<div class="mc-head"><span class="disc ${over ? st.side : colorOf(game)}"></span>
        <div><div class="mc-san">${status}</div><div class="mc-grade">You play ${st.side} · Level ${st.level + 1}</div></div></div>
      ${hint ? `<p class="mc-note">${hint}</p>` : ""}`;

    const h = game.history();
    let rows = "";
    for (let k = 0; k < h.length; k += 2) rows += `<span class="n num">${k / 2 + 1}</span><span class="m">${esc(h[k])}</span><span class="m">${esc(h[k + 1] ?? "")}</span>`;
    $(".moves").innerHTML = rows;
    if (matchMedia("(min-width: 900px)").matches) $(".moves").lastElementChild?.scrollIntoView({ block: "nearest" }); // on phones this would jump the page

    $(".main-board").setAttribute("aria-label", `Practice board. ${status}${sug ? ` Suggested move ${sug.san}.` : ""}`);
    if (asked === fen || over) return;
    if (!mine()) void botTurn();
    else if (st.suggest && !sug) void suggest();
  }

  function moved(uci: string) {
    try { game.move({ ...uciOf(uci), promotion: uci[4] ?? "q" }); } catch { return render(); } // shortcut: your promotions are always a queen
    st.moves.push(game.history({ verbose: true }).at(-1)!.lan);
    save();
    render();
  }

  async function botTurn() {
    const t = ++token, fen = game.fen(), started = Date.now();
    asked = fen;
    let uci = "";
    try { uci = await botMove(fen, LEVELS[st.level].s); } catch (e) { console.error(e); }
    if (asked === fen) asked = "";
    await new Promise((r) => setTimeout(r, Math.max(0, 450 - (Date.now() - started)))); // an instant reply feels like a machine gun
    if (!alive || t !== token || game.fen() !== fen || !uci) return;
    moved(uci);
  }

  async function suggest() {
    const t = ++token, fen = game.fen();
    asked = fen;
    let uci: string | undefined;
    try { uci = (await analyse(fen, 14, 1)).lines[0]?.pv[0]; } catch (e) { console.error(e); }
    if (asked === fen) asked = "";
    if (!alive || t !== token || game.fen() !== fen || !uci) return;
    suggestion = { fen, uci, san: new Chess(fen).move(uciOf(uci)).san };
    render();
  }

  function newGame() {
    token++; asked = "";
    game.reset();
    st.moves = [];
    board.cg.set({ orientation: st.side });
    save();
    render();
  }

  /** Take back to your previous turn: your last move and the bot's reply to it. */
  function undo() {
    token++; asked = "";
    do { game.undo(); st.moves.pop(); } while (st.moves.length && !mine());
    save();
    render();
  }

  $("main").addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const side = t.closest<HTMLElement>("[data-side]")?.dataset.side as Color | undefined;
    if (side && side !== st.side) {
      const started = game.history().some((_, i) => (i % 2 === 0) === (st.side === "white")) && !result();
      if (started && !confirm(`Start a new game as ${side}? This one will be lost.`)) return;
      st.side = side;
      newGame();
    }
    if (t.closest("[data-new]")) {
      if (game.history().length && !result() && !confirm("Start a new game? This one will be lost.")) return;
      newGame();
    }
    if (t.closest("[data-undo]")) undo();
    if (t.closest("[data-suggest]")) { st.suggest = !st.suggest; save(); render(); }
  });
  range.addEventListener("input", () => { st.level = Number(range.value) - 1; save(); render(); });

  render();
  return () => { alive = false; token++; board.destroy(); };
}
