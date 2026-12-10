# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev      # Start dev server (Vite, hot reload)
npm run build    # Production build
npm run preview  # Preview production build
npm test         # Unit tests for src/scoring.js (Node's built-in test runner, no extra deps)
```

## Environment

Copy `.env.local.example` to `.env.local` and set `VITE_SCRIPT_URL` to the deployed Google Apps Script URL. Without it, the PIN screen is skipped and saving is disabled (a setup banner is shown).

The Apps Script needs two Script Properties, `PIN_VICTOR` and `PIN_MAX`; without them every request is rejected. Setup steps are at the top of `google-apps-script.js`. Changing that file has no effect until it is pasted into the Apps Script editor and redeployed as a new version.

The app is deployed under the `/fcb/` base path (configured in `vite.config.js`).

## Architecture

React app with almost all UI and data fetching in `src/App.jsx` (~1500 lines). Pure scoring logic lives in `src/scoring.js` (tested in `src/scoring.test.js`) — put any logic that decides points or results there, not in components. `src/index.css` contains all styles with no CSS framework.

### Data sources

- **ESPN API** (public, no auth): Two fetch functions hit `site.api.espn.com`:
  - `fetchUpcoming()` — the site.api scoreboard no longer accepts date ranges, so it lists Barça event IDs from the core API (`sports.core.api.espn.com/.../teams/83/events?dates=`) and resolves each via the site.api `summary` endpoint. Matches in progress (`state: 'in'`) are kept, so the predict card stays on a live match (locked, other prediction revealed).
  - `fetchCompleted()` — queries the team schedule endpoint for 3 seasons per league, filtered to completed matches within the last ~2 years. For matches not ending in `STATUS_FULL_TIME` (AET / penalties) it fetches the `summary` and replaces the score with the 90-minute score (sum of the first two `linescores`). If that fails the match gets `scoreReliable: false` and is excluded from scoring.
  - `fetchPlayerStats(seasonYear)` — queries the roster endpoint with stats; results are cached in `localStorage` for 12 hours
- **Google Apps Script** (`VITE_SCRIPT_URL`, source in `google-apps-script.js`): Backs a Google Sheet with columns `matchId | victorHome | victorAway | maxHome | maxAway | kickoff | league`. The **server** enforces the game rules — the client checks are only UX:
  - `fetchPredictions(player, pin)` — GET `?action=getData&player=&pin=`. Returns `{ error: 'auth' }` on a bad PIN. The other player's values are blanked until kickoff; `<player>Submitted` says whether they've submitted.
  - `savePrediction({ matchId, league, player, pin, h, a })` — GET `?action=save&...` (GET to avoid CORS preflight). The script re-checks kickoff against ESPN (`UrlFetchApp`), rejects with `locked` after kickoff, validates scores (integers 0–20) and serializes writes with `LockService`. Errors are shown to the user (`SAVE_ERRORS`); nothing is fire-and-forget.

### App state

- **Player identity** (`victor` or `max`) and PIN are stored in `localStorage` as `barca_player` / `barca_pin`. The gate screen asks for the PIN and validates it against the script; clicking the player chip logs out.
- **Tab routing** uses URL hash (`#predict`, `#results`, `#standings`, `#players`) — synced via `window.location.hash` and a `hashchange` listener
- **Predictions** are keyed by ESPN event ID and held in a `predictions` state map (`{ [matchId]: { victorHome, victorAway, maxHome, maxAway } }`). The column names mean **home team goals** and **away team goals** — always in standard football notation regardless of which team is Barca. The UI always renders the home team on the left and the away team on the right, so the left input binds to `predH` (home) and the right input to `predA` (away) with no swapping.
- **Scoring** (`src/scoring.js`): `calcPoints(barcaGoals, oppGoals, predBarca, predOpp)` returns 5 (exact), 3 (correct GD), 1 (correct result), or 0. Because predictions are stored in home/away order, always go through `pointsFor(match, pred, playerId)`, which does the home/away → Barça/opponent swap in one place.
- **Game rule: only the 90 minutes count.** Extra-time goals are ignored and a penalty shoot-out is a draw. `match.barcaGoals` / `opponentGoals` / `result` are the 90-minute values; `finalGoals` and `shootout` hold the rest, shown by `ExtraTimeNote`.

### Tabs

| Tab | Description |
|-----|-------------|
| `predict` | Prediction form for the next upcoming (or in-progress) match + list of next 5 matches. Inputs are locked once `match.date <= now` (clock ticks every 30s); predictions are reloaded at that moment because the server only reveals the opponent's prediction after kickoff. |
| `results` | Filterable list of completed matches with each player's prediction and points. Filters: result (W/D/L) and season. |
| `standings` | Head-to-head point totals for the current season, a breakdown table of **every** completed match of the season (including ones with no sheet row, shown as "sense pronòstic"), a scoring guide and last season's recap. |
| `players` | Player cards with radar charts (outfield) or stat grids (GK). Radar modal rendered via `createPortal` to escape card `transform` context. Stats held in state per season (`statsBySeason`) and cached in `localStorage` for 12 h. Radar values are season totals; labels must describe the ESPN stat literally (e.g. `foulsSuffered` = "F. rebudes"). Photos (`public/players/NN.jpg`, by shirt number) are shown only for the current season. |

### Key conventions

- ESPN's Barca team ID is `83` (`BARCA_ID` constant)
- Leagues are defined in the `LEAGUES` array at the top of `App.jsx`; adding a new competition only requires adding an entry there
- UI text is in Catalan
- CSS custom properties are defined in `:root` in `index.css` — use `var(--barca-blue)`, `var(--surface)`, etc. for all colors
