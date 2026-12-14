// chess.com public API: username, game archives, and turning raw games into the contract's Game.
import type { Color, Game, Player, TimeClass } from "./types.ts";
import { get, putMany } from "./store.ts";

const API = "https://api.chess.com/pub/player/";
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const NO_ANSWER = "chess.com didn't answer. Try again in a moment.";
const OFFLINE = "Couldn't reach chess.com. Check your connection and try again.";
const DRAWS = new Set(["agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"]);

/** The fields we read from one game in https://api.chess.com/pub/player/{user}/games/{YYYY}/{MM}. */
export interface RawGame {
  uuid: string; url: string; pgn?: string; end_time: number; rated: boolean;
  rules: string; time_class: TimeClass; time_control: string; initial_setup?: string;
  white: Player; black: Player;
}

export interface SyncState { done: string[]; oldest?: string } // months as "YYYY/MM"

// ---- username (a trust boundary: it ends up in URLs) ----

export function normalizeUser(name: string | null | undefined): string | null {
  const u = (name ?? "").trim().toLowerCase();
  return /^[a-z0-9_-]{3,25}$/.test(u) ? u : null;
}

function mustUser(name: string): string {
  const u = normalizeUser(name);
  if (!u) throw new Error("That doesn't look like a chess.com username.");
  return u;
}

// localStorage can be missing or throw (Safari private mode, blocked site data, full), so failed writes live in memory.
const mem = new Map<string, string | null>();
function load(key: string): string | null {
  if (mem.has(key)) return mem.get(key)!;
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
    mem.delete(key);
  } catch {
    mem.set(key, value);
  }
}

// "ply:" keys are from the app's old name; keep them, or saved usernames and sync state are lost.
export const savedUser = () => normalizeUser(load("ply:user"));
export const saveUser = (name: string) => save("ply:user", mustUser(name));
export const forgetUser = () => save("ply:user", null);

// ---- network ----

async function call(url: string): Promise<Response> {
  try {
    let res = await fetch(url);
    if (res.status === 429) { // rate limited: wait once, then retry once
      await new Promise((r) => setTimeout(r, 2000));
      res = await fetch(url);
    }
    return res;
  } catch {
    throw new Error(OFFLINE);
  }
}

async function json(url: string): Promise<any> {
  const res = await call(url);
  if (!res.ok) throw new Error(NO_ANSWER);
  return res.json().catch(() => { throw new Error(NO_ANSWER); });
}

export async function userExists(name: string): Promise<boolean> {
  const u = normalizeUser(name);
  if (!u) return false;
  const res = await call(API + encodeURIComponent(u));
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw new Error(NO_ANSWER);
}

// ---- pure game helpers ----

/** Standard chess from the normal start, with at least one move played. */
export function keep(raw: RawGame): boolean {
  const pgn = raw.pgn ?? "";
  const moves = pgn.replace(/^\[.*\]\s*$/gm, ""); // drop header lines; clock comments also contain "]"
  return raw.rules === "chess"
    && /(^|\s)1\.\s*[a-zA-Z]/.test(moves)
    && !pgn.includes('[SetUp "1"]')
    && (!raw.initial_setup || raw.initial_setup === START);
}

export function toGame(raw: RawGame): Game {
  const p = (x: Player): Player => ({ username: x.username, rating: x.rating, result: x.result });
  return {
    uuid: raw.uuid, url: raw.url, pgn: raw.pgn ?? "", end: raw.end_time,
    timeClass: raw.time_class, timeControl: raw.time_control, rated: raw.rated,
    white: p(raw.white), black: p(raw.black),
  };
}

export function colorOf(game: Game, user: string): Color | null {
  const u = user.toLowerCase();
  return game.white.username.toLowerCase() === u ? "white" : game.black.username.toLowerCase() === u ? "black" : null;
}

export function resultFor(game: Game, user: string): "win" | "loss" | "draw" {
  const c = colorOf(game, user);
  if (!c) throw new Error(`${user} didn't play in game ${game.uuid}`);
  const r = game[c].result;
  return r === "win" ? "win" : DRAWS.has(r) ? "draw" : "loss";
}

/** Which months to download. `months` is sorted "YYYY/MM", oldest first. */
export function monthsToFetch(months: string[], state: SyncState, older = false): string[] {
  const i = state.oldest ? months.indexOf(state.oldest) : -1;
  if (older) return i > 0 ? [months[i - 1]] : [];
  // Everything from the oldest loaded month up that isn't finished: the newest, plus any gap since the last visit.
  const from = i >= 0 ? i : Math.max(0, months.length - 2); // first run: newest month and the one before it
  return months.slice(from).filter((m) => !state.done.includes(m));
}

// ---- sync ----

export async function sync(name: string, opts: { older?: boolean } = {}): Promise<{ added: number; hasOlder: boolean }> {
  const user = mustUser(name);
  const base = API + encodeURIComponent(user) + "/games/";
  const list: { archives?: string[] } = await json(base + "archives");
  // Archive URLs are remote input: keep only the YYYY/MM and rebuild the URL ourselves.
  const months = (list.archives ?? []).map((u) => /(\d{4}\/\d{2})$/.exec(u)?.[1]).filter((m): m is string => !!m).sort();

  const key = "ply:sync:" + user;
  let state: SyncState;
  try { state = { done: [], ...JSON.parse(load(key) ?? "{}") }; } catch { state = { done: [] }; }

  let added = 0;
  for (const m of monthsToFetch(months, state, opts.older)) {
    const raw: RawGame[] = (await json(base + m)).games ?? [];
    const games = raw.filter(keep).map(toGame);
    const before = await Promise.all(games.map((g) => get<Game>("games", g.uuid)));
    await putMany("games", games);
    added += before.filter((g) => g === undefined).length;
    // The newest month can still grow; any month before it is final.
    if (m !== months.at(-1)) state.done.push(m);
    if (!state.oldest || m < state.oldest) state.oldest = m;
    save(key, JSON.stringify(state)); // after each month, so a later failure keeps the progress
  }
  return { added, hasOlder: months.indexOf(state.oldest ?? "") > 0 };
}
