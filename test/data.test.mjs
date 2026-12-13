// Data layer: chess.com parsing (pure parts) and the opening book. Run: node --test test/data.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Chess } from "chess.js";
import { fenKey } from "../src/lib/types.ts";
import { keep, toGame, colorOf, resultFor, normalizeUser, monthsToFetch, savedUser, saveUser, forgetUser } from "../src/lib/chesscom.ts";

const raw = JSON.parse(readFileSync(new URL("./fixture-chesscom.json", import.meta.url), "utf8"));

test("keep + toGame on the fixture", () => {
  assert.ok(keep(raw));
  const g = toGame(raw);
  assert.equal(g.uuid, "ccf39549-e1e2-11f1-bcaa-9ce65f01000f");
  assert.equal(g.timeClass, "blitz");
  assert.equal(g.timeControl, "300+1");
  assert.equal(g.end, 1794850613);
  assert.equal(g.rated, true);
  assert.deepEqual(g.white, { username: "Hikaru", rating: 3450, result: "win" });
  assert.deepEqual(g.black, { username: "opponent1", rating: 3269, result: "resigned" });
  assert.match(g.pgn, /\{\[%clk 0:05:00\.6\]\}/);
});

test("keep rejects chess960, set-up and no-move games", () => {
  assert.equal(keep({ ...raw, rules: "chess960" }), false);
  assert.equal(keep({ ...raw, pgn: raw.pgn.replace(/\n\n1\..*$/s, "\n\n1-0\n") }), false);
  assert.equal(keep({ ...raw, pgn: undefined }), false);
  assert.equal(keep({ ...raw, pgn: raw.pgn.replace("[Round", '[SetUp "1"]\n[Round') }), false);
  assert.equal(keep({ ...raw, initial_setup: "4k3/8/8/8/8/8/8/4K3 w - - 0 1" }), false);
  assert.ok(keep({ ...raw, initial_setup: "" }));
});

test("colorOf / resultFor (Hikaru won as white)", () => {
  const g = toGame(raw);
  assert.equal(colorOf(g, "hikaru"), "white");
  assert.equal(colorOf(g, "OPPONENT1"), "black");
  assert.equal(colorOf(g, "someone"), null);
  assert.equal(resultFor(g, "Hikaru"), "win");
  assert.equal(resultFor(g, "opponent1"), "loss");
  const draw = { ...g, white: { ...g.white, result: "repetition" }, black: { ...g.black, result: "repetition" } };
  assert.equal(resultFor(draw, "hikaru"), "draw");
  assert.equal(resultFor({ ...g, black: { ...g.black, result: "timevsinsufficient" } }, "opponent1"), "draw");
});

test("normalizeUser", () => {
  assert.equal(normalizeUser("  Hikaru "), "hikaru");
  assert.equal(normalizeUser("Magnus_Carlsen-2"), "magnus_carlsen-2");
  for (const bad of ["ab", "a".repeat(26), "hi karu", "../admin", "x?y=1", "", null]) assert.equal(normalizeUser(bad), null, String(bad));
});

test("saved user survives a localStorage that refuses writes", () => {
  const fail = () => { throw new Error("QuotaExceededError"); };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: fail, removeItem: fail } });
  try {
    saveUser(" Hikaru ");
    assert.equal(savedUser(), "hikaru");
    forgetUser();
    assert.equal(savedUser(), null);
    assert.throws(() => saveUser("no way!"));
  } finally {
    delete globalThis.localStorage;
  }
});

test("monthsToFetch", () => {
  const months = ["2026/08", "2026/09", "2026/10", "2026/11", "2026/12"];
  assert.deepEqual(monthsToFetch(months, { done: [] }), ["2026/11", "2026/12"]); // first run
  assert.deepEqual(monthsToFetch(months, { done: ["2026/11"], oldest: "2026/11" }), ["2026/12"]);
  assert.deepEqual(monthsToFetch(months, { done: [], oldest: "2026/10" }), ["2026/10", "2026/11", "2026/12"]); // gap after a break
  assert.deepEqual(monthsToFetch(months, { done: ["2026/11"], oldest: "2026/11" }, true), ["2026/10"]);
  assert.deepEqual(monthsToFetch(months, { done: [], oldest: "2026/08" }, true), []);
  assert.deepEqual(monthsToFetch(["2026/12"], { done: [] }), ["2026/12"]);
  assert.deepEqual(monthsToFetch([], { done: [] }), []);
});

test("openings.json names common positions", () => {
  const book = JSON.parse(readFileSync(new URL("../public/openings.json", import.meta.url), "utf8"));
  const after = (...sans) => { const c = new Chess(); for (const s of sans) c.move(s); return book[fenKey(c.fen())]; };
  assert.match(after("e4")[1], /King's Pawn/);
  assert.deepEqual(after("e4", "e5", "Nf3", "Nc6", "Bc4"), ["C50", "Italian Game"]);
});
