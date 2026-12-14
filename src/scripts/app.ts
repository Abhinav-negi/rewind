// Rewind app entry: hash router (#/, #/g/<uuid>, #/insights, #/practice?ids=…, #/play) and start-up sync.
import { savedUser } from "../lib/chesscom.ts";
import { state, loadGames, refresh } from "./data.ts";
import { home } from "./views/home.ts";
import { review } from "./views/review.ts";
import { insights } from "./views/insights.ts";
import { practice } from "./views/practice.ts";
import { play } from "./views/play.ts";

const root = document.getElementById("app")!;
let cleanup: (() => void) | undefined;

function route() {
  cleanup?.();
  window.scrollTo(0, 0);
  const [path, query = ""] = (location.hash.slice(1) || "/").split("?");
  const game = /^\/g\/([0-9a-f-]{8,64})$/i.exec(path); // the hash is user-editable: only uuid-shaped ids get through
  if (game) cleanup = review(root, game[1]);
  else if (path === "/insights") cleanup = insights(root);
  else if (path === "/play") cleanup = play(root);
  else if (path === "/practice") cleanup = practice(root, new URLSearchParams(query).get("ids")?.split(",").filter(Boolean) ?? []);
  else cleanup = home(root);
}

async function start(user: string) {
  state.user = user;
  try { await loadGames(); } catch (e) { state.error = (e as Error).message; }
  window.addEventListener("hashchange", route);
  route();
  void refresh();
}

// Ask the browser to keep saved games and reviews when space runs low (it may say no; nothing else changes).
void navigator.storage?.persist?.().catch(() => {});

const user = savedUser();
if (user) void start(user);
else location.replace("/");
