# Research and verification — warapp-mcp

How to check a game mechanic, or measure the tools against real games, before changing code that rests on it, and
what has been found that way. Read this before research, and before a change whose correctness depends on how
war.app behaves rather than on what the client bundle says.

## Ground rules

- **Live reads need the owner's go-ahead,** given for the task at hand; they are read-only (no `mark_seen`, no write
  tool). Tests and agents never call war.app (root `CLAUDE.md`).
- **Never read `~/.config/warapp-mcp/.env` or `session.json`.** The local server loads them itself.
- **Nothing captured goes into the repo:** raw replies, histories, chat text and names stay in the session scratchpad.
  Keep ids, counts and order types only; the repo gets aggregates (an issue comment, a docs line), never a per-game
  dump. Grep a diff for the account email before committing.
- **The client bundle is read locally, never quoted** into the repo (root `CLAUDE.md`).

## Before you start

- **Check what is already decided.** Read the relevant `CLAUDE.md` paragraph for owner decisions before proposing one
  (2026-12-01: an FFA tracker damping of 0.75 was proposed as new when the owner had chosen it on 2026-11-29).
- **Check what is already measured.** `warapp_calibration` and its harness cover more than their names suggest (the
  harness counted opening losses since #674 while an issue still said nothing measured them).
- **Prefer finished games to waiting for live turns.** A rule about how turns resolve can usually be checked on
  every finished game at once (below), instead of waiting for the next turn of a game in play.

## Data sources: what each can answer

| Source | How to read it | What it holds | Limits |
|---|---|---|---|
| A finished game's GameFeed history | `warapp_get_game` `{ include_history: true, view: "raw" }` | `history.turnN` = `{ date, orders }` with **every player's orders in the order they ran** (deploys round by round, then attacks/transfers, then card receipts); `standingN` boards; `distributionStanding` | Served once a game is finished; no `MoveOrder` field; ~1 MB per game, so extract in the script |
| The decision log | `~/.config/warapp-mcp/decisions/<gameId>.json` (local), `warapp_turn_history` (hosted) | Per planned turn: the plan (`decision`: moves with `winChance`, `expected`), `sent`, `seen` (the visible orders of the resolved turn, `moveOrder` when sent), `next.income`, `incomeLow` (#698) | Local logs hold few turns (play runs hosted). Hosted `warapp_turn_history` groups orders by player, so the order they ran is lost there |
| The live board's last turn | `warapp_turn_history { read_last_turn: true }`, `warapp_get_game` | The resolved turn's visible orders; war.app's own `MoveOrder` | `MoveOrder` seen only in No-luck Cycle games so far |
| `warapp_calibration` | hosted or local | Opponent income estimate ÷ true income on finished games, by format, phase, coverage, stage; `harness: true` adds the opening benchmark and `earlyLosses` | The harness runs in the background, and every poll returns the whole report (very large): poll rarely |
| The cached client bundle | `~/.config/warapp-mcp/bundle/<version>.<sha>.js` | The protocol: method ids (the `MessageType` switch of names), each request's writer and reply reader | Minified names change per build: find a method by its name string in the switch, then its writer by the method id |

**Finding a method's request shape in the bundle:** search for the method's name (e.g.
`"RetrieveGameGroupMessageHistory"`) to get its id from the `MessageType` switch, then search for the writer that
passes that id beside the protocol number (in build 639313901457980872 the calls look like `za.pc(<size>,<id>,…)`)
and read what it writes after the auth; its caller shows where each argument comes from. Use Python with `-I` or
`grep -o` with short patterns: the file is 17 MB on one line, and long ugrep patterns fail.

## Methods

- **The local harness.** To run the branch's own tools (not the hosted release), spawn the built server over stdio
  with the MCP client in `node_modules`:
  `new StdioClientTransport({ command: 'node', args: ['<repo>/dist/bundle.js'], env: { ...process.env } })`, then
  `client.callTool(...)` per game. `npm run build` first. Write results to the session scratchpad, keeping ids and
  counts only.
- **Before and after.** To show a fix changes the live result, build the commit before it in a git worktree
  (`git worktree add <scratch>/old <sha>`, symlink `node_modules`, `npm run build`), run the same read with both
  builds and compare counts, then `git worktree remove`.
- **Order from a finished history.** A turn's player order is the order of first appearance in its first round of
  deploys, or of attacks (a seat with no income may attack without deploying, so check each phase on its own). Read an
  attack whose `result.armies` is "0" with the order right after it as one slot. Leave out a turn with an Order Priority or Order Delay
  play (`GameOrderPlayCard…` with OrderPriority/OrderDelay in the type): it re-sorts that turn only.
- **Own income against the truth.** Compare a turn's `decision.expected.nextIncome` with the next turn's
  `next.income` in the decision log, and look at the board for lost territories and failed captures.

## Findings

- **Turn order (#693; #694, #696, #701), verified 2026-12-01.** A Cycle or No-luck Cycle game keeps one order and
  reverses it every turn over the seats still playing: 198 of 198 consecutive-turn pairs in 13 finished games, the 14
  with an Order Priority/Delay play left out. Random draws afresh (26 of 30 pairs neither reversed nor the same).
  Within a turn the order **snakes**: one order per player per round, reversed every round (A B C, C B A, …), which
  every one of 247 deploy phases fits. So an opponent's j-th move before my j-th means it moves before me when j is
  odd, after me when j is even (#696; #694 had read every case as "before"). The `ABBCDD` attack phases (24 of 223)
  are explained (#704): an order that cannot run (nothing left on its source) is still listed, with `ActualArmies` 0,
  and the player's next order, listed right after it, ran in its slot; 6 were my check misplacing a seat that attacked
  without deploying. All 247 attack phases fit. The live last turn carries the same result, kept as `actual`.
- **Game-group chat (#697, #699), verified 2026-12-01.** GameRefresh leaves out a group's messages once war.app counts
  them as seen, as it does on the other channels. The group's history is RetrieveGameGroupMessageHistory (47: game
  id, oldest message id received, group id). On the one game with groups: 1 group message before the fix, 18 after.
- **My next-turn income forecast (#698), 2026-12-01.** Over 110 planned turns in 9 games: exact on 60, too high on
  49 (426 armies in total), too low once (an override). 46 of the 49 lost a territory, and 36 had a capture fail.
  The forecast is a best case; #700 added `nextIncomeLow`. An expected figure is to be measured from the log's
  `winChance`s and outcomes before one is shown.
- **Opponent income estimates (#568), 2026-12-01.** 17 finished games, 285 samples: median estimate ÷ truth 0.96
  overall, 0.99 in 1v1 (never under 0.5), 0.79 in free-for-alls, 0.78 on turns 11+ at 25–50% coverage. The FFA
  damping of 0.75 was the owner's decision of 2026-11-29; most of these games predate it. Worst over-estimate: a
  4-seat FFA at 74 against a true 12, a rise-capped prior that outlived the opponent's collapse.
- **Opening losses (#506), harness of 2026-11-30.** Current era (12 games): I lost land to a player in turns 1–4 in 5,
  the winner in 4; territories lost 22 against 5, mostly in FFAs. Pre-tool era: 15 of 36 against 7. Still short of
  the ~10 more current-era games #506 asks for.
