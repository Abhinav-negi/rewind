// App state shared by the views: the user, their stored games, sync status, and graded reviews (memoised).
import { all, get } from "../lib/store.ts";
import { colorOf, sync } from "../lib/chesscom.ts";
import { reviewGame } from "../lib/review.ts";
import { loadBook } from "../lib/openings.ts";
import { enqueue } from "../lib/queue.ts";
import { practiceItems } from "../lib/insights.ts";
import { ENGINE_ID } from "../lib/types.ts";
import type { Analysis, Game, GameReview, PracticeItem } from "../lib/types.ts";

export const state = { user: "", games: [] as Game[], hasOlder: true, syncing: false, error: "" };

/** "games" = the stored list changed; "status" = syncing/error changed. */
export const bus = new EventTarget();
const emit = (type: "games" | "status") => bus.dispatchEvent(new Event(type));
export function on(type: "games" | "status", fn: () => void): () => void {
  bus.addEventListener(type, fn);
  return () => bus.removeEventListener(type, fn);
}

/** The user's stored games, newest first. */
export async function loadGames(): Promise<Game[]> {
  const games = (await all<Game>("games")).filter((g) => colorOf(g, state.user) !== null).sort((a, b) => b.end - a.end);
  state.games = games;
  return games;
}

export const gameById = async (uuid: string) => state.games.find((g) => g.uuid === uuid) ?? get<Game>("games", uuid);

/** Download new games (or one older month), then queue the newest unanalysed ones. Errors stay in state.error. */
export async function refresh(older = false): Promise<void> {
  state.syncing = true;
  state.error = "";
  emit("status");
  try {
    const r = await sync(state.user, { older });
    state.hasOlder = r.hasOlder;
  } catch (e) {
    state.error = (e as Error).message;
  }
  try { await loadGames(); } catch (e) { state.error ||= (e as Error).message; }
  state.syncing = false;
  emit("status");
  emit("games");
  if (!older) {
    const done = new Set((await all<Analysis>("analyses").catch(() => [])).filter((a) => a.engine === ENGINE_ID).map((a) => a.uuid));
    await enqueue(state.games.filter((g) => !done.has(g.uuid)).slice(0, 25));
    emit("games"); // rows can now show "Queued"
  }
}

const reviews = new Map<string, GameReview>();
export const cachedReview = (uuid: string) => reviews.get(uuid);

/** Graded review for a game, or undefined while it has no current analysis. One bad game must not break a list. */
export async function reviewOf(game: Game, analysis?: Analysis): Promise<GameReview | undefined> {
  const hit = reviews.get(game.uuid);
  if (hit) return hit;
  const a = analysis ?? (await get<Analysis>("analyses", game.uuid));
  if (a?.engine !== ENGINE_ID) return;
  try {
    const r = reviewGame(game, a, await loadBook().catch(() => undefined));
    reviews.set(game.uuid, r);
    return r;
  } catch (e) {
    console.error(`couldn't review ${game.uuid}`, e);
  }
}

/** Reviews of every stored game that has a current analysis, newest first. */
export async function allReviews(): Promise<GameReview[]> {
  const byId = new Map((await all<Analysis>("analyses")).map((a) => [a.uuid, a]));
  const out: GameReview[] = [];
  for (const g of state.games) {
    const a = byId.get(g.uuid);
    if (!a) continue;
    if (!reviews.has(g.uuid)) await new Promise((r) => setTimeout(r)); // grading is CPU work: let the page paint between games
    const r = await reviewOf(g, a);
    if (r) out.push(r);
  }
  return out;
}

/** Puzzles from the user's own mistakes, with saved progress laid over them. Unsolved first. */
export async function practiceSet(reviews: GameReview[]): Promise<PracticeItem[]> {
  const saved = new Map((await all<PracticeItem>("practice").catch(() => [])).map((p) => [p.id, p]));
  // The computed list is the base, so stale rows (another username, an old engine) never show up.
  const items = practiceItems(state.user, state.games, reviews).map((it) => {
    const s = saved.get(it.id);
    return s ? { ...it, solved: s.solved, tries: s.tries, last: s.last } : it;
  });
  return [...items.filter((i) => !i.solved), ...items.filter((i) => i.solved)];
}
