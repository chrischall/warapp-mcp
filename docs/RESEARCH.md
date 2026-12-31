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
| A finished game's GameFeed history | `warapp_get_game` `{ include_history: true, view: "raw" }`, or `WarappClient.getGame(id, { history: true })` in a script (the local server's raw view of a 2,770-territory game crashed it on 2026-12-01, failing every call after) | The **whole board** each turn (every territory `Visible`: truth, not my fogged view), and `history.turnN` = `{ date, orders }` with **every player's orders in the order they ran** (deploys round by round, then attacks/transfers, then card receipts); `standingN` boards; `distributionStanding` | Served once a game is finished; no `MoveOrder` field; ~1 MB per game, so extract in the script |
| The decision log | `~/.config/warapp-mcp/decisions/<gameId>.json` (local), `warapp_turn_history` (hosted) | Per planned turn: the plan (`decision`: moves with `winChance`, `expected`), `sent`, `seen` (the visible orders of the resolved turn, `moveOrder` when sent), `next.income`, `incomeLow` (#698) | Local logs hold few turns (play runs hosted). Hosted `warapp_turn_history` groups orders by player, so the order they ran is lost there |
| The live board's last turn | `warapp_turn_history { read_last_turn: true }`, `warapp_get_game` | The resolved turn's visible orders; war.app's own `MoveOrder` | `MoveOrder` seen only in No-luck Cycle games so far |
| `warapp_calibration` | hosted or local | Opponent income estimate ÷ true income on finished games, by format, phase, coverage, stage; `harness: true` adds the opening benchmark, `earlyLosses`, the rebuilt view's effect on the estimates (`rebuiltCheck`) and its territory-by-territory check against the boards seen by fog setting, vision card, team and mods (`fogViewCheck`, #722) | The harness runs in the background, and every poll returns the whole report (very large): poll rarely |
| `GetTurns` (84), the client's history slider | `WarappRpc.call('GetTurns', 84, w => w.int32(game).bool(true).list(turns, int32).bool(true))` | `GetTurnsReturn`: the starting board(s), then each turn's `GameTurn` (MoveOrder, every visible order with its result and the standing updates the client applies to rebuild that turn's board) | **Works for games still in play** (every past turn, not only the last) and finished ones; error 575 when a game's history cannot be downloaded. Kept per game while it is played (`src/fog-history.ts`, #568); a finished game's reads every territory `Visible`. `GetGameStandings` (85) refuses a list of turns (126 `StandingNonStandard`) |
| My game list, finished games included | A form POST to `/MultiPlayer/PastGames` (`Offset`, `Sort` 3/0/1, `PerPage` up to 200); reply: hex, int32 total, int32 count, then `GameInfo` records (`gameOf`) | Every game of mine, the ones in play included (92 on 2026-12-01) | The page's HTML itself shows only the sidebar's games. `warapp_backfill_history` sees the finished ones through `GetMyGames` (53, all captured) |
| The cached client bundle | `~/.config/warapp-mcp/bundle/<version>.<sha>.js.br` (`brotli -d`; plain `.js` before #1140) | The protocol: method ids (the `MessageType` switch of names), each request's writer and reply reader | Minified names change per build: find a method by its name string in the switch, then its writer by the method id |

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

- **The private notes page (#1117), verified 2026-12-18.** Read live in a signed-in browser, one account, 11 players:
  `/Discussion/Notes?p=` takes the bare in-game id, not the invite token; it holds one note per player, the signed-in
  account's own; the raw text is `TextArea_0` (the display element adds an "Edited" line, even on a cleared note). The
  header's time is not a written date. Not checked: multi-line or BBCode text, very long notes, a signed-out page, and
  whether the bridge and the direct leg return the same HTML. Details in `docs/WARAPP-API.md` "Private notes page".
- **Own income: the best case against the real (#698), backfill 2026-12-01.** Rebuilt on my real orders over 878 turns
  of 46 finished games: exact 64%, real below 36%, never above; 86% of the shortfall is land lost. Captures: 96% on a
  neutral, 53% on a player (41% current era). A territory facing a player fell 31% of turns (interior: never), from 4%
  (FFA, my stack bigger than any beside) to 57% (1v1, threat 4× mine). Details on #698.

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
  them as seen, as it does on the other channels. The group's history is RetrieveGameGroupMessageHistory (48: game
  id, oldest message id received, group id). On the one game with groups: 1 group message before the fix, 18 after.
- **My next-turn income forecast (#698), 2026-12-01.** Over 110 planned turns in 9 games: exact on 60, too high on
  49 (426 armies in total), too low once (an override). 46 of the 49 lost a territory, and 36 had a capture fail.
  The forecast is a best case; #700 added `nextIncomeLow`. An expected figure is to be measured from the log's
  `winChance`s and outcomes before one is shown.
- **Opponent income estimates (#568), 2026-12-01.** 17 finished games, 285 samples: median estimate ÷ truth 0.96
  overall, 0.99 in 1v1 (never under 0.5), 0.79 in free-for-alls, 0.78 on turns 11+ at 25–50% coverage. The FFA
  damping of 0.75 was the owner's decision of 2026-11-29; most of these games predate it. Worst over-estimate: a
  4-seat FFA at 74 against a true 12, a rise-capped prior that outlived the opponent's collapse.
- **The rebuilt fogged view (#568), harness of 2026-12-01.** On the 17 games this server saw, the boards rebuilt from
  the history under the fog rule read the tracker at 0.71× the seen boards' figure in 1v1 (78 pairs, lower in 73%),
  0.87× in FFA, 0.71× in team games; the fog prior, which reads no board history, was identical. Not the fog rule:
  the rebuilt boards equal the cached ones territory for territory (124 turns, 17,456 visible territories, no
  visibility difference). The cause is my own orders, which the cache keeps beside each board and the tracker
  measures opponents' deploys with (#119): the same boards with the cached orders attached read exactly as seen
  (1v1 0.598 = 0.598, FFA 0.255 = 0.255), and the cached boards with their orders dropped fell to the rebuilt level.
  Since collector 2 the finished record keeps my orders per turn (`myOrders`, read from the history's `turn<N>`:
  turn N + 1's orders — checked against the cache on game 45672032) and the harness puts them on rebuilt and captured
  boards; records kept before need `warapp_backfill_history` with `reread: "outdated"`.
  The harness's `fogViewCheck` (#722) repeats that check in every run, by fog setting, vision card, team and mods. On
  the local data copy (13 seen games, 124 turns, 61,096 territories, 17,456 shown whole): every game Foggy, no vision
  card in play, no mods, one team game (8 turns); no visibility, owner or army difference; 10 `armiesUnread` (one
  game's commander territory, whose count an older record did not read). The settings #722 asks about are not in it.
  **2026-12-31, on games in play (no finished game needed):** what a logged board shows beyond my land, its neighbours and
  my teammates' is what a card showed. 80 Foggy games (1,168 boards, 173,360 territories in view) and 5 LightFog games (90
  boards) had nothing beyond the rule and nothing missing. Reconnaissance (14 plays, 3 games) showed exactly its
  territory and the neighbours; Spy (3 plays, 3 games) only the player's own territories, not those beside them; each on
  the one board after the turn played (every card lasted 1 turn). A teammate's Spy shows its target's land to me too.
  `cardVision` models my own plays. Still unseen: a card lasting 2 turns or more, my own Surveillance, ModerateFog,
  VeryFoggy, ExtremeFog, vision mods.
- **Attacks on players fail when their owner adds armies there, and sending more is not the answer (#1144), 2026-12-31.**
  Of 1,272 such attacks planned at 90% or more, 655 of the 656 whose target got nothing took it, 241 of the 616 whose target
  did. Then 1,352 logged turns of 95 games were planned again under each rule and resolved (`simulateTurn`) against the orders
  the others really gave, which could not depend on mine (one turn ahead only; orders I could not see are missing in every
  arm alike). Check: my sent orders took 63% of a player's territories in the simulator, 61% in fact. Against the planner
  as it is (2,183 of 2,896 such targets taken; 95% intervals over whole games):

  | Attacks sized for | Players' territories taken | My land | My bonus income |
  |---|---|---|---|
  | +10% of the owner's estimated income, every attack | −1,017 (−1,823 to −377) | −1,542 | −556 (−1,053 to −165) |
  | +25%, every attack | −1,332 (−2,309 to −613) | −1,699 | −743 (−1,348 to −273) |
  | +10%, only breaking a bonus its owner holds | −20 (−36 to −8) | −83 (−253 to +52) | +3 (−55 to +86) |
  | +25%, only those | −39 (−72 to −16) | −11 (−59 to +44) | −4 (−56 to +64) |
  | idle armies on the attack's source only | +21 (+7 to +37) | +3 (−12 to +18) | −58 (−131 to −8) |

  A cheap attack that fails two times in five still beats the attacks a margin gives up, so no rule changed.
- **Opening losses (#506), harness of 2026-11-30.** Current era (12 games): I lost land to a player in turns 1–4 in 5,
  the winner in 4; territories lost 22 against 5, mostly in FFAs. Pre-tool era: 15 of 36 against 7. Still short of
  the ~10 more current-era games #506 asks for.
- **Deploy orders in view against the real deploy (#1079), 2026-12-13.** Four finished games (2 FFAs, 2 team games), the
  `seen` orders kept while playing against the finished history: of 99 opponent player-turns 55 had a deploy in view, whose
  sum was the whole deploy on 4, less on 51 and above it on none. My own seat matched on 50 of 50 turns. On 42 pairs (from 3 of the 4 games) the sum beat the tracked income 19 times, each
  time with the tracked income below the real deploy of the next turn too. Not settled: no opponent's Reinforcement play was ever in
  view (mine were), though card armies were deployed on a few turns (so one hidden card is allowed for); 15 rows are one opponent's; no
  mod, commerce or Local Deployment game. Offline, the local logs (12 games, 28 rows, 126 tracks) changed no track and the
  calibration harness's report is identical: they hold too few kept turns to measure the effect on estimate ÷ truth.
- **Who leads a free-for-all on income (#1089), 2026-12-14.** 29 finished free-for-alls replayed on the estimator of that
  day: 527 planned turns, 983 opponent-turns with an estimate; 4 games have 7 or more seats. Turns of one game are not
  independent.

  | Estimate ÷ truth | n | Geometric mean | Under half | Over 1.5× |
  |---|---|---|---|---|
  | Top earner | 432 | 0.914 | 18.8% | 20.1% |
  | Others | 551 | 1.890 | 2.4% | 62.8% |
  | 3–6 seats, top earner / others | 353 / 274 | 1.019 / 1.765 | 11.9% / 0.4% | 19.5% / 58.8% |
  | 7+ seats, top earner / others | 79 / 277 | 0.561 / 2.022 | 49.4% / 4.3% | 22.8% / 66.8% |

  Frontier coverage does not separate the two: in every band the top earner reads 0.77–1.07 and the others 1.5–2.1. The
  true top earner ranked first, on 420 turns with two or more opponents left (a random pick: 45%): the plan's estimate 49%
  (58% at 3–6 seats, 23% at 7+), without the #568 lift 53%, the tracker alone 45%, territories in view 51%, armies in view
  48%, income in view 43%. When the one named is wrong the true one had no estimate at all on 42% of turns. So the plan says
  how sure it is (`incomeLeader`) instead: the built read, over 417 turns of 28 games, names the true top earner on 96% of
  `leads` turns (46 turns, 10 games), 70% of `probably` (70, 14) and 37% of `unknown` (301, 28); giving each game one
  vote, 89%, 64% and 45% (with #1090). A first version let a fog prior read `leads`: right on 3 of 7 such turns.
- **Estimator changes tried for the same question (#1089), all rejected, 2026-12-14.** The gate: the top earners' mean must
  not fall, and no group's share under half may rise by more than a point. Error is the mean of |ln(estimate ÷ truth)|.

  | Candidate | Top earner | Others | Error | Gate |
  |---|---|---|---|---|
  | Baseline | 0.914 | 1.890 | 0.654 | |
  | No #568 lift | 0.694 | 1.373 | 0.571 | fails |
  | Lift damped further (power 0.5 / 0.75) | 0.788 / 0.849 | 1.601 / 1.725 | 0.576 / 0.603 | fails |
  | Lift capped at 1× / 2× / 3× my income | 0.728 / 0.802 / 0.846 | 1.567 / 1.746 / 1.805 | 0.587 / 0.618 / 0.631 | fails |
  | No lift on a jump (2× / 3×) | 0.849 / 0.882 | 1.689 / 1.763 | 0.637 / 0.645 | fails |
  | #775 hold off | 0.959 | 2.025 | 0.663 | passes |
  | #731 halving off / 7+ seat cap off | 0.931 / 0.931 | 1.929 / 2.023 | 0.651 / 0.663 | passes |
  | Estimates capped together at what the board can pay | 0.859 | 1.826 | 0.624 | fails |
  | Lift bands re-measured on the current tracker | 0.809 | 1.613 | 0.570 | fails |

  Choosing on the other games and testing on the one left out gave no family a gain worth having: the lift rules, the
  tracker rules and the joint cap fell back to the baseline (the lift family on 28 of 29 folds, the other two on all), and
  switching the gates off made the held-out error worse (0.659). Keeping every board instead of ten gained 0.003. The gate
  itself blocks correcting an over-read top earner. These figures predate #1090, which shipped on the owner's decision
  though it misses the gate by 0.007: a fallen hold's kills are no longer read as the attacker's income (top earner 0.907,
  others 1.857, error 0.643).
- **The lift's stored bands are stale (#1089), 2026-12-14.** Stored tracker ÷ truth 0.236, 0.383 and 0.631 for the
  under-25, 25–50 and 50–75% coverage bands; the tracker of that day reads 0.388, 0.531 and 0.760 on these games (n 156,
  650, 132), so the lift multiplies by about 2.95, 2.05 and 1.41 where 2.03, 1.61 and 1.23 would fit. Each band keeps the
  samples of the tracker that made them and is never recomputed. Correcting it is the largest error gain measured and fails
  the gate above, so it is the owner's call.
