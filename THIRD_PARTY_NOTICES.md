# Third-party notices

Rewind is free software under the GNU GPL v3 (see `LICENSE`). It includes or builds on:

| Part | Where | Licence |
|---|---|---|
| [Stockfish.js 19](https://github.com/nmrugg/stockfish.js) (lite, single-threaded) by Nathan Rugg, based on [Stockfish](https://github.com/official-stockfish/Stockfish) by the Stockfish developers | `public/sf/` (unmodified release files) | GPL-3.0 |
| [chessground](https://github.com/lichess-org/chessground) by Lichess, with the cburnett piece set by Colin M.L. Burnett | npm `@lichess-org/chessground` | GPL-3.0-or-later |
| [chess.js](https://github.com/jhlywa/chess.js) by Jeff Hlywa | npm `chess.js` | BSD-2-Clause |
| [Lichess chess-openings](https://github.com/lichess-org/chess-openings) | `public/openings.json` (built by `scripts/build-openings.mjs`) | CC0-1.0 |
| Win-percentage and accuracy formulas from [Lichess (lila)](https://github.com/lichess-org/lila) | re-implemented in `src/lib/review.ts` | AGPL-3.0 (formulas re-implemented) |
| [Astro](https://astro.build) | build tool | MIT |

Move-grade thresholds (Best to Blunder) follow chess.com's published expected-points table. Rewind is not affiliated with Chess.com; it reads games through chess.com's public API.
