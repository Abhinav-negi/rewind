# Rewind: free chess.com game review

Type your chess.com username and Rewind reviews your games like chess.com's Game Review, for free, plus a personal coach built from your own mistakes.

**▶ Use it now: [rewind-chess.vercel.app](https://rewind-chess.vercel.app)**

![Rewind home page](docs/screenshot.png)

- **Stockfish 19 runs in your browser.** No account, and your games are never uploaded: they come straight from chess.com's public API to your browser. Your games and reviews stay on your device (IndexedDB). The site only counts visits anonymously.
- **Move grades:** Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Miss, Blunder. Plus accuracy, an eval graph, best-move arrows and a plain-words note on every mistake.
- **Coach:** trends across your games, your top 3 weak spots with tips, and practice puzzles from your own mistakes.
- **Works as an app on iPhone:** Safari → Share → Add to Home Screen.

Accuracy uses Lichess's published formula, so it runs a little stricter than chess.com's (whose model is private).

## Develop

Needs Node.js 22.23.4 or newer.

```bash
npm install
npm run dev     # http://localhost:4321
npm test        # maths, data, coach and UI tests (runs the real engine in Node)
npm run build
```

Static site (Astro + plain TypeScript), deployed on Vercel. `src/lib/` holds the logic (engine, review maths, chess.com sync, storage, coach); `src/scripts/` holds the screens.

## Licence

GPL-3.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Not affiliated with Chess.com.
