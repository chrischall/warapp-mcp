# Opponent income calibration (#568), 2026-12-02

How close the planner's opponent income estimates came to the truth, scored against finished games. Aggregates
only: no game id, no player, no per-game row. The scored rows themselves are the regression fixture
`tests/fixtures/income-calibration-samples.json` (see "The regression fixture" below).

## Sources, dates and sample sizes

| Source | What it scores | Taken | Size |
|---|---|---|---|
| `warapp_calibration` (`samples: true`), hosted | Each estimate a planned turn worked from (the decision log) ÷ that opponent's true income on the board the turn was played on (the finished game's history) | 2026-12-02 | 21 finished games scored (22 logs, 1 without the truth, 0 lotteries), 368 samples |
| `warapp_calibration` (`harness: true`), the kept result | The #318 harness: tracker, fog prior and plan estimate replayed over the boards kept, by format and coverage band; the rebuilt-view and fog-view checks; the opening benchmark | finished 2026-12-02 05:44Z | 58 captured histories, 21 scored on seen boards (413 samples), 32 more on rebuilt boards (1,348 samples), 52 benchmarked |

The repo was at 0.30.0 (released 2026-12-02 03:47Z); the hosted server that ran the harness is presumably that
release, which the tool does not state. The decision-log samples were each made by whichever build planned that
turn: 83 of the 368 (from games 1–10 by place) predate the per-stage logging of #568 and carry no stages; those older
builds also predate the free-for-all track calibration of 2026-11-29.

Every ratio below is estimate ÷ truth. `geoMean` is the geometric mean; "under ½" is the share under 0.5×; "over
1.5×" is the report's `over` (`CALIBRATION_HIGH` is 1.5); "over 2×" is counted from the rows. "Mean error" is
estimate − truth in armies.

## Overall and by format

| Slice | n | geoMean | median | under ½ | over 1.5× | over 2× | mean error |
|---|---|---|---|---|---|---|---|
| all | 368 | 0.944 | 1.00 | 13.3% | 18.8% | 5.4% | −65 |
| 1v1 | 128 | 1.012 | 0.99 | 0% | 10.9% | 1.6% | −14 |
| FFA | 198 | 0.907 | 1.00 | 22.2% | 23.2% | 8.6% | −112 |
| team | 42 | 0.916 | 1.00 | 11.9% | 21.4% | 2.4% | −2 |

Seats: 2 seats are the 1v1 row; 3–6 seats (240) read 0.909 with 20.4% under ½.

## By phase

| Phase | n | geoMean | median | under ½ | over 1.5× | mean error |
|---|---|---|---|---|---|---|
| turns 1–4 | 50 | 1.135 | 1.00 | 0% | 20.0% | +1 |
| turns 5–10 | 131 | 1.073 | 1.07 | 7.6% | 28.2% | −14 |
| turns 11+ | 187 | 0.821 | 0.93 | 20.9% | 11.8% | −119 |

## By frontier coverage band

| Coverage | n | geoMean | median | under ½ | over 1.5× | mean error |
|---|---|---|---|---|---|---|
| none (no track) | 56 | 1.149 | 1.00 | 3.6% | 21.4% | −2 |
| under 25% | 41 | 0.925 | 0.95 | 9.8% | 14.6% | −11 |
| 25–50% | 211 | 0.858 | 0.93 | 17.1% | 12.8% | −121 |
| 50–75% | 49 | 1.055 | 1.16 | 14.3% | 36.7% | +41 |
| 75%+ | 11 | 1.409 | 2.00 | 0% | 54.5% | +3 |

## Phase by coverage

| Phase | Coverage | n | geoMean | under ½ | over 1.5× |
|---|---|---|---|---|---|
| turns 1–4 | none | 32 | 1.111 | 0% | 15.6% |
| turns 1–4 | 25–50% | 8 | 1.142 | 0% | 12.5% |
| turns 1–4 | under 25%, 50–75%, 75%+ | 10 | — | 0% | — |
| turns 5–10 | none | 21 | 1.215 | 9.5% | 33.3% |
| turns 5–10 | under 25% | 32 | 0.976 | 0% | 15.6% |
| turns 5–10 | 25–50% | 67 | 1.026 | 11.9% | 28.4% |
| turns 5–10 | 50–75% | 7 | 1.297 | 0% | 42.9% |
| turns 5–10 | 75%+ | 4 | 1.814 | 0% | 75.0% |
| turns 11+ | none | 3 | 1.121 | 0% | 0% |
| turns 11+ | under 25% | 8 | 0.773 | 50.0% | 12.5% |
| **turns 11+** | **25–50%** | **136** | **0.772** | **20.6%** | **5.1%** (over 2×: 1.5%) |
| turns 11+ | 50–75% | 40 | 0.999 | 17.5% | 35.0% |

The turns 11+ × 25–50% cell by format: 1v1 54 samples at 0.899 with none under ½; FFA 75 at 0.706 (34.7% under ½);
team 7 at 0.621. Its mean error is −176 armies.

## By source, evidence, tracker method and leader

| Slice | n | geoMean | median | under ½ | over 1.5× | mean error |
|---|---|---|---|---|---|---|
| source: prior | 205 | 0.951 | 0.96 | 14.6% | 18.5% | −27 |
| source: tracked | 135 | 0.892 | 1.00 | 14.1% | 17.8% | −137 |
| source: visible | 25 | 1.225 | 1.00 | 0% | 28.0% | +1 |
| source: observed | 3 | 0.790 | 0.67 | 0% | 0% | −5 |
| thin evidence | 252 | 0.868 | 0.93 | 15.9% | 13.1% | −103 |
| solid evidence | 116 | 1.130 | 1.10 | 7.8% | 31.0% | +17 |
| method: max-observed | 159 | 0.957 | 1.00 | 8.8% | 13.8% | +4 |
| method: carried | 45 | 0.945 | 0.98 | 17.8% | 22.2% | −16 |
| method: visible | 56 | 1.142 | 1.05 | 3.6% | 33.9% | −2 |
| method: rise-capped | 7 | 0.948 | 1.09 | 42.9% | 42.9% | −56 |
| method: unlogged | 101 | 0.830 | 1.00 | 21.8% | 14.9% | −232 |
| leader (highest true income) | 268 | 0.858 | 0.96 | 14.2% | 10.4% | −93 |
| trailer | 100 | 1.218 | 1.32 | 11.0% | 41.0% | +8 |

Trailers over 2×: 17%. "Leader" here is the opponent with the highest TRUE income that turn, which the planner
cannot know. Ranked instead by the planner's own estimate (the highest estimate that turn), the non-1v1 opponents
it ranked below the top read 0.848 (69 samples), not high: most of the trailers' over-read is the selection by the
truth (an opponent whose true income came out low is a "trailer" partly because its truth was low), not a bias the
planner can correct on what it sees.

## Pipeline stages

Each stage's figure ÷ the truth, over the estimates that logged their stages (since #568) and where the stage applied.

| Stage | n | geoMean | median | under ½ | over 1.5× | mean error |
|---|---|---|---|---|---|---|
| visible | 285 | 0.140 | 0.15 | 89.8% | 0.4% | −130 |
| observed | 231 | 0.228 | 0.28 | 74.9% | 0% | −115 |
| tracked | 247 | 0.649 | 0.71 | 26.3% | 7.7% | −21 |
| prior | 259 | 0.694 | 0.72 | 29.0% | 13.9% | −58 |
| blend | 113 | 0.843 | 0.86 | 20.4% | 17.7% | −21 |
| thin | 189 | 0.884 | 0.89 | 10.6% | 12.2% | −24 |

The tracker alone reads low (0.65), and every later stage lifts it: the final estimate reads 1.01 on the same logged
rows (285). Raising the tracker directly by its own shortfall would stack on top of the prior, blend and thin-evidence
lifts that already compensate, and overshoot.

## Correcting the tracked figure by coverage band (what-if, leave one game out)

| Damping | geoMean | under ½ | over 1.5× | under 25% | 25–50% | 50–75% (over 1.5×) |
|---|---|---|---|---|---|---|
| 0 | 0.649 | 26.3% | 7.7% | 0.385 | 0.628 | 0.958 (25.5%) |
| 0.25 | 0.721 | 22.7% | 10.5% | 0.474 | 0.704 | 0.990 (27.7%) |
| 0.5 | 0.803 | 19.8% | 16.2% | 0.589 | 0.790 | 1.023 (34.0%) |
| 0.75 | 0.890 | 18.2% | 22.3% | 0.724 | 0.883 | 1.059 (36.2%) |
| 1 | 0.991 | 15.0% | 27.9% | 0.893 | 0.994 | 1.093 (42.6%) |

(The tracked stage alone, 247 samples; band columns are geoMeans.) Each step of damping buys a few points of
under-½ for more over-1.5×, and the 50–75% band is already over at 0.

## Why low estimates stayed low (`heldBy`)

75 estimates read under ⅔ of the truth; 25 predate the logging that names the step. Of the 50 named: nothing the
boards showed reached the truth (`readings`) 36 (72%); only the ambiguous armies reached it (`ambiguous`) 12 (24%);
the tracker reached it but a later stage did not 1; no track 1.

## Catch-up after a jump

26 true income jumps of 1.5× or more fell on a planned turn, and all 26 were caught: median lag 0 turns, mean 0.58
(lags 0: 21, 1: 1, 3: 3, 5: 1). 32 more jumps fell on turns not planned (`unwatched`, left out).

## Consequences proxy

258 planned turns with the outcome kept. 38 had an estimate under ½ the truth; 15 of them (39%) lost a territory the
plan did not concede. The other 220 turns: 108 (49%). As in earlier runs, the proxy does not show the under-reads
causing losses (a lost territory has many causes).

## Attacks by planned win chance

2,815 attacks planned as certain ran: 2,649 captured, 71 did not run (source emptied, or target already mine).
34 ran under a 50% chance, none expected, none captured.

## The harness (kept result of 2026-12-02 05:44Z)

### Seen boards: tracker, fog prior and plan estimate ÷ truth by band

| Format | Band | tracker (n, geoMean, under ½) | prior | plan |
|---|---|---|---|---|
| 1v1 | under 25% | 12, 0.575, 33% | 12, 0.289, 8% | 12, 0.851, 0% |
| 1v1 | 25–50% | 90, 0.681, 16% | 89, 0.597, 27% | 89, 0.815, 1% |
| 1v1 | 50–75% | 14, 0.754, 21% | 14, 0.546, 43% | 14, 0.912, 0% |
| FFA | under 25% | 42, 0.390, 62% | 41, 0.901, 10% | 41, 0.770, 22% |
| FFA | 25–50% | 130, 0.299, 67% | 126, 0.528, 47% | 126, 0.598, 41% |
| FFA | 50–75% | 37, 0.502, 30% | 36, 0.920, 28% | 36, 0.856, 11% |
| team | 25–50% | 23, 0.369, 74% | — | 23, 0.862, 9% |

### Rebuilt boards (the 32 games with no boards seen, fog applied to the full history)

| Format | Band | tracker | prior | plan |
|---|---|---|---|---|
| FFA | under 25% | 105, 0.293 | 101, 0.773 | 101, 0.676 |
| FFA | 25–50% | 765, 0.334 | 433, 0.537 | 435, 0.629 |
| FFA | 50–75% | 192, 0.602 | 137, 0.737 | 137, 0.871 |
| 1v1 | 25–50% | 137, 0.482 | 134, 0.432 | 136, 0.602 |
| 1v1 | 50–75% | 43, 0.563 | 40, 0.354 | 41, 0.639 |

### Rebuilt against seen, same games (`rebuiltCheck`, geoMean ratio rebuilt ÷ seen)

| Format | tracker | prior | plan |
|---|---|---|---|
| 1v1 | 0.996 (121 pairs) | 1.000 (122) | 0.997 (127) |
| FFA | 1.022 (209) | 1.000 (225) | 0.980 (225) |
| team | 0.989 (45) | — | 0.970 (52) |

The rebuilt view agrees with the seen one within 3% for every estimator, so the rebuilt figures can stand beside the
seen ones (the rebuilt games are mostly older and played before the tool, a different population).

### Fog view check (`fogViewCheck`)

The rebuilt fogged view against the boards seen: 21 games, 333 turns, 197,399 territories (42,447 visible), **0
mismatches** of any kind (shown-but-hidden, hidden-but-shown, owner, armies, armies unread), by fog setting (all
Foggy), vision card (off 19 games, not played 2) and team (solo 18, team 3).

### Opening benchmark (median income after turn 8; replay = the planner replaying my real start)

| Format | games | replay | real | winner |
|---|---|---|---|---|
| 1v1 | 27 (25 at turn 8) | 25 | 16 | 27 |
| FFA | 22 | 49 | 31.5 | 57.5 |
| team | 3 (2 at turn 8) | 25 | 18.5 | 92.5 |
| all | 52 (49) | 30 | 21 | 31 |

By era, current games (20): replay 32, real 28, winner 40; pre-tool games (24): replay 29.5, real 16, winner 30.
The replay ran ahead of my real start in 36 of 49 games at turn 8 and behind in 10. The benchmark sees no fog, no
attacks on me and no cards.

## Reading

- **1v1 is calibrated:** geoMean 1.01, none under ½, 10.9% over 1.5×; in the harness the plan estimate reads 0.82–0.91
  by band with at most 1% under ½. No 1v1 change is indicated.
- **The residual misses are late:** turns 11+ at 25–50% coverage reads 0.772 with 20.6% under ½ (−176 armies on
  average), almost all of it free-for-all opponents with the highest true income (FFA in that cell: 0.706, 34.7% under
  ½). Turns 1–10 read at or above the truth.
- **Trailers read high** against the truth (1.218, 41% over 1.5×, 17% over 2×), but by the planner's own ranking they
  do not (0.848): that over-read is largely the selection by the truth, not something a correction on what the planner
  sees can remove.
- **The tracker alone reads low (0.65) and the later stages compensate** (the final figure is 1.01 on the same rows).
  Raising the tracker directly would overshoot: the stages that lift it would lift it again.
- The 83 rows from builds before the stage logging read lower (0.746) than the 285 after (1.010); much of the late
  under-read in the cell comes from them.

## The regression fixture

`tests/fixtures/income-calibration-samples.json` holds the 368 scored rows: every field a number, a boolean or one
of the report's enums (format, phase, band, source, method, heldBy, the pipeline stages as numbers); games are
numbered by their place in the report, never by id; no player, map or territory name. They are derived numbers
(estimate beside truth), not captured replies. `tests/analysis/income-calibration-regression.test.ts` scores them
with the report's own `errorView` and pins the headline errors (overall and the turns 11+ × 25–50% cell: distance of
the geoMean from 1, under ½, over 1.5×, over 2×) as a ratchet.
