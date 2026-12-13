// Opening book: public/openings.json (built by scripts/build-openings.mjs), loaded once.
import type { Book } from "./types.ts";

let book: Promise<Book> | null = null;

export function loadBook(): Promise<Book> {
  book ??= fetch("/openings.json")
    .then((r) => { if (!r.ok) throw new Error("Couldn't load the opening book."); return r.json(); })
    .then((o: Record<string, [string, string]>) => new Map(Object.entries(o).map(([k, [eco, name]]) => [k, { eco, name }])))
    .catch((e) => { book = null; throw e; });
  return book;
}
