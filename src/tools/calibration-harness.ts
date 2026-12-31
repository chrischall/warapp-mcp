// The #318 calibration and opening-benchmark harness over the data directory: the body of
// `scripts/calibrate.mjs`, moved here (#569) so the script and warapp_calibration's `harness: true` share it.
// It reads the end-of-game records, settings records, stored maps and cached boards (src/calibration-source.ts)
// and returns aggregates only — no game id, player id or name. No request, nothing written. The pure parts are
// src/analysis/calibrate.ts; docs/PLAN-PROFILES.md "Calibration" says what it approximates.
import { profileFormatOf } from '../analysis/opponent-profile.js';
import { trackGame } from '../analysis/opponents.js';
import { applyBonusOverrides } from '../analysis/overrides.js';
import {
  aggregateBenchmarks,
  aggregateEstimates,
  benchmarkByEra,
  earlyLossesByEra,
  estimateSamples,
  openingBenchmark,
  openingEra,
  openingFlags,
  openingLosses,
  ratioSummary,
  type Benchmark,
  type BenchmarkAggregate,
  type EraEntry,
  type EstimateSample,
  type LossEntry,
  type RatioSummary,
} from '../analysis/calibrate.js';
import { FogViewCheck, fogGameInfo, type FogViewCheckResult } from '../analysis/fog-view-check.js';
import { addCalibration, type Calibration } from '../analysis/game-lessons.js';
import { boardsFor, calibrationSourceStream, type BoardsBasis, type CalibrationSources, type SkipReason } from '../calibration-source.js';
import { holdsSeat } from '../player-states.js';
import { graphOf } from './common.js';
import { plannerSettings } from './turn.js';

export interface HarnessCounts {
  /** End-of-game records by status, plus `missing`: settings records with no record yet. */
  histories: Record<string, number>;
  skipped: Partial<Record<SkipReason, number>>;
  scored: number;
  recordOnly: number;
  benchmarked: number;
  samples: number;
  /** #568: the games by where their boards came from (`BoardsBasis`), and the turns the captured fogged view gave. */
  boards: Partial<Record<BoardsBasis, number>>;
  capturedTurns: number;
  /** Turns the decision log's boards added to the board cache's. */
  loggedTurns: number;
  /** Games set aside past their time budget, by their place in the run (1-based; no id). */
  slow: number[];
  /**
   * #568: the games scored and samples taken on boards rebuilt by the fog rule — apart from `scored` and `samples`,
   * which count only boards this server saw (cached or captured), as `calibrationRebuilt` is apart from `calibration`.
   */
  rebuiltScored: number;
  rebuiltSamples: number;
}

export interface HarnessResult {
  counts: HarnessCounts;
  /**
   * format → estimator (tracker, prior, plan) → coverage band → summary, over the boards this server saw (cached while it
   * played, or captured then: #568) — the figures as before.
   */
  calibration: Record<string, Record<string, Record<string, RatioSummary | null>>>;
  /**
   * #568 (owner decision 2026-12-01): the same over the games with no board of their own, seen through the fog rule from
   * the history (`rebuilt`): an approximation, kept apart so it never moves the figures above.
   */
  calibrationRebuilt: Record<string, Record<string, Record<string, RatioSummary | null>>>;
  /**
   * #568: how far the rebuilt view (`fogView`) moves an estimate, measured on the games this server did see: each is
   * scored again on boards rebuilt from its history, and the two estimates of the same opponent on the same turn compared.
   * format → estimator → the pairs' summary. What `calibrationRebuilt` is worth rests on it.
   */
  rebuiltCheck: Record<string, Partial<Record<'tracker' | 'prior' | 'plan', RebuiltBias>>>;
  /**
   * #722: the same scored games' boards seen against the rebuilt view, territory by territory (shown, hidden, owner,
   * armies), by the game's fog setting, my vision cards (and the boards a played one shows on), team play and mods.
   * Report only: nothing reads it.
   */
  fogViewCheck: FogViewCheckResult;
  benchmark: Record<string, BenchmarkAggregate>;
  byEra: ReturnType<typeof benchmarkByEra>;
  /**
   * #506: per era and format, the games I lost a territory to a player in turns 1 to 4 against the games the winner
   * did, read from every finished game's history boards (a teammate's capture is no loss).
   */
  earlyLosses: ReturnType<typeof earlyLossesByEra>;
}

/** #568: one estimator's pairs (seen board, rebuilt view) of the same opponent on the same turn. */
export interface RebuiltBias {
  pairs: number;
  /** Geometric means of estimate ÷ truth: on the boards this server saw, and on the rebuilt view. */
  seen: number;
  rebuilt: number;
  /** Geometric mean of rebuilt ÷ seen: under 1, the rebuilt view reads opponents lower. */
  ratio: number;
  /** Share of pairs the rebuilt view reads lower, and higher. */
  lower: number;
  higher: number;
}

const ESTIMATORS = ['tracker', 'prior', 'plan'] as const;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const geo = (xs: readonly number[]) => r3(Math.exp(xs.reduce((a, x) => a + Math.log(x), 0) / xs.length));

/** #568: the pairs of `seen` and `rebuilt` samples (same turn, same opponent), per estimator with both positive. Pure. */
export function rebuiltBias(seen: readonly EstimateSample[], rebuilt: readonly EstimateSample[]): Partial<Record<(typeof ESTIMATORS)[number], RebuiltBias>> {
  const other = new Map(rebuilt.map((s) => [`${s.turn}:${s.opponent}`, s]));
  const out: Partial<Record<(typeof ESTIMATORS)[number], RebuiltBias>> = {};
  for (const k of ESTIMATORS) {
    const pairs = seen.flatMap((a) => {
      const b = other.get(`${a.turn}:${a.opponent}`);
      const x = a[k];
      const y = b?.[k];
      return x && y && x > 0 && y > 0 && a.truth > 0 ? [{ x, y, t: a.truth }] : [];
    });
    if (!pairs.length) continue;
    out[k] = {
      pairs: pairs.length,
      seen: geo(pairs.map((p) => p.x / p.t)),
      rebuilt: geo(pairs.map((p) => p.y / p.t)),
      ratio: geo(pairs.map((p) => p.y / p.x)),
      lower: r3(pairs.filter((p) => p.y < p.x).length / pairs.length),
      higher: r3(pairs.filter((p) => p.y > p.x).length / pairs.length),
    };
  }
  return out;
}

/** What the opening benchmark approximates: printed by the script and reported by the tool. */
export const HARNESS_APPROXIMATIONS = [
  'Opening benchmark approximations: the planner sees the whole board (no fog); opponents never attack me —',
  'they hold the land and armies the history shows, except land I hold in the replay; card plays are left out;',
  'with luck or weighted rounding a battle is resolved at its expectation (counted as inexact).',
  'Eras (#503): pre-tool = never planned by this server, or no local cache names the game; pre-rule-4f = turn 1',
  'before 2026-11-13 08:24Z by its turn-1 time where known, else game id below 45690000 (ids are assigned at creation,',
  'so the id boundary approximates the time); current = the rest. A game with a turn with no orders of mine (read off',
  'the history boards: no capture, no failed attack, no orders cached; army growth alone is not orders) or a boot of my seat in turns',
  '1-4 is reported apart, never averaged in.',
];

export interface HarnessOptions {
  /** The opening benchmark's length (default the module's). */
  turns?: number;
  /**
   * Called after each game with the games done and the total. Each game replays the planner many times, so
   * on a busy data dir the run outlasts the 300 s a call may stay silent (Claude Code's idle timeout and
   * mcp-host's `UPSTREAM_TIMEOUT_MS`, both reset by a progress notification).
   */
  progress?: (done: number, total: number, slow?: number) => void;
  /** Stops the run between games (the call was cancelled): rejects with the signal's reason. */
  signal?: AbortSignal;
  /** A game's time budget (default {@link GAME_BUDGET_MS}). */
  gameBudgetMs?: number;
}

/** A game's time budget in the harness (ms): past it the game is set aside (`counts.slow`). */
export const GAME_BUDGET_MS = 5 * 60_000;

/** Thrown by the per-turn checkpoint when a game passes its budget. */
class SlowGame extends Error {}

/** Lets the event loop run between games, so a progress notification or a cancellation gets through. */
const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Run the harness over `dir`. Never requests. */
export async function calibrationHarness(dir: string, opts: HarnessOptions = {}): Promise<HarnessResult> {
  // Two reads of the sources, one game held at a time: the first counts the games (the progress total) and what
  // cannot be scored, the second scores them. Holding every game's history, map and boards for the whole run grew
  // with the data dir (58 MB live for 46 games here; hosted keeps several times that).
  const src: Pick<CalibrationSources, 'statuses' | 'skipped'> = { statuses: {}, skipped: {} };
  let total = 0;
  for await (const _ of calibrationSourceStream(dir, src)) total++;
  const counts: HarnessCounts = { histories: src.statuses, skipped: src.skipped, scored: 0, recordOnly: 0, benchmarked: 0, samples: 0, boards: {}, capturedTurns: 0, loggedTurns: 0, slow: [], rebuiltScored: 0, rebuiltSamples: 0 };
  const byFormat: Record<string, Record<string, Calibration>> = {};
  const rebuiltByFormat: Record<string, Record<string, Calibration>> = {};
  const checkSeen: Record<string, EstimateSample[]> = {};
  const checkRebuilt: Record<string, EstimateSample[]> = {};
  const fogCheck = new FogViewCheck();
  const benchByFormat: Record<string, Benchmark[]> = {};
  const eraEntries: EraEntry[] = [];
  const lossEntries: LossEntry[] = [];
  let done = 0;
  // #722: each game's place in the run (1-based). Not `done`, which only counts when a progress callback is given.
  let place = 0;
  for await (const input of calibrationSourceStream(dir, { statuses: {}, skipped: {} })) {
    opts.signal?.throwIfAborted();
    place++;
    const { history: h, settings, map, cached } = input;
    if (input.source === 'record-only') counts.recordOnly++;
    counts.boards[input.boards] = (counts.boards[input.boards] ?? 0) + 1;
    counts.capturedTurns += input.capturedTurns;
    counts.loggedTurns += input.loggedTurns;
    // A game over its time budget is set aside (counted, by its place in the run), so one slow game never holds the run:
    // its figures read so far stand only where they were already counted, the rest of it is left out.
    const deadline = Date.now() + (opts.gameBudgetMs ?? GAME_BUDGET_MS);
    const checkpoint = () => {
      if (Date.now() > deadline) throw new SlowGame();
    };
    try {
    const me = h.me;
    const graph = graphOf(applyBonusOverrides(map, settings));
    const seated = h.players.filter((p) => holdsSeat(p.state));
    const format = profileFormatOf(seated);
    const mine = seated.find((p) => p.id === me);
    const myTeam = typeof mine?.team === 'number' && mine.team >= 0 ? mine.team : undefined;
    const opponents = seated.filter((p) => p.id !== me && (myTeam === undefined || p.team !== myTeam)).map((p) => p.id);
    const asPlaying = seated.map(({ state: _s, ...p }) => p);
    const ps = plannerSettings(settings);
    const samples = estimateSamples({
      graph,
      me,
      cached,
      history: h.boards,
      plannerSettings: ps,
      incomeSettings: settings,
      settings,
      game: trackGame(asPlaying, settings, map),
      players: asPlaying,
      opponents,
      checkpoint,
    });
    if (input.boards === 'rebuilt') {
      counts.rebuiltSamples += samples.length;
      if (samples.length) counts.rebuiltScored++;
    } else {
      counts.samples += samples.length;
      if (samples.length) counts.scored++;
    }
    const agg = aggregateEstimates(samples);
    // #568: a game this server saw is scored again on boards rebuilt from its history, to measure the rebuilt view.
    if (input.boards !== 'rebuilt' && input.boards !== 'none' && samples.length) {
      const again = boardsFor({ cached: [], captured: [], history: h, map, fog: settings.fog, vision: { plays: input.myCards.plays, settings } });
      // #722: the rebuilt view against the boards seen, territory by territory (counts only; no board is kept).
      const fogInfo = fogGameInfo({ game: place, settings, me, players: h.players, plays: input.myCards.plays, cardTurns: input.myCards.turns, seenTurns: cached.map((b) => b.turn) });
      fogCheck.add(fogInfo, cached, again.cached);
      const rebuiltSamples = estimateSamples({
        graph,
        me,
        cached: again.cached,
        history: h.boards,
        plannerSettings: ps,
        incomeSettings: settings,
        settings,
        game: trackGame(asPlaying, settings, map),
        players: asPlaying,
        opponents,
        checkpoint,
      });
      (checkSeen[format] ??= []).push(...samples.map((s) => ({ ...s, turn: s.turn + 1e6 * done })));
      (checkRebuilt[format] ??= []).push(...rebuiltSamples.map((s) => ({ ...s, turn: s.turn + 1e6 * done })));
    }
    const f = ((input.boards === 'rebuilt' ? rebuiltByFormat : byFormat)[format] ??= {});
    for (const [k, c] of Object.entries(agg)) f[k] = addCalibration(f[k] ?? {}, c);
    const bench = openingBenchmark({
      checkpoint,
      graph,
      me,
      history: h.boards,
      plannerSettings: ps,
      incomeSettings: settings,
      players: asPlaying,
      winners: seated.filter((p) => p.state === 'Won').map((p) => p.id),
      ...(opts.turns ? { turns: opts.turns } : {}),
    });
    // #503: the era (turn-1 time where known — no record keeps one yet — else the game id).
    const o = input.opening;
    const { era, basis } = openingEra({ planned: o.planned, ...(o.gameId !== undefined ? { gameId: o.gameId } : {}) });
    // #506: land lost to a player in the opening, mine against the winner's (a teammate's capture is no loss).
    const allies = (id: number) => {
      const team = seated.find((p) => p.id === id)?.team;
      return typeof team === 'number' && team >= 0 ? seated.filter((p) => p.id !== id && p.team === team).map((p) => p.id) : [];
    };
    const won = seated.filter((p) => p.state === 'Won').map((p) => p.id);
    const iWon = won.includes(me);
    const winner = iWon ? me : won[0];
    lossEntries.push({
      era,
      format,
      mine: openingLosses({ player: me, history: h.boards, allies: allies(me) }),
      winner: winner === undefined ? null : openingLosses({ player: winner, history: h.boards, allies: allies(winner) }),
      iWon,
    });
    if (bench.turns.length) {
      counts.benchmarked++;
      (benchByFormat[format] ??= []).push(bench);
      // #503: the opening window's flags (turns with no orders of mine, a boot of my seat).
      const flags = openingFlags({
        me,
        history: h.boards,
        sentTurns: o.sentTurns,
        failedAttackTurns: o.failedAttackTurns,
        booted: { turn: o.bootedTurn },
      });
      eraEntries.push({ era, basis, format, territories: graph.territoryById.size, flags, bench });
    }
    } catch (e) {
      if (!(e instanceof SlowGame)) throw e;
      counts.slow.push(done + 1);
    }
    opts.progress?.(++done, total, counts.slow.length);
    await yieldToLoop();
  }
  opts.signal?.throwIfAborted();
  const summarize = (from: Record<string, Record<string, Calibration>>): HarnessResult['calibration'] => {
    const out: HarnessResult['calibration'] = {};
    for (const [format, ests] of Object.entries(from))
      for (const [k, c] of Object.entries(ests))
        for (const [band, stats] of Object.entries(c)) ((out[format] ??= {})[k] ??= {})[band] = ratioSummary(stats);
    return out;
  };
  const calibration = summarize(byFormat);
  const calibrationRebuilt = summarize(rebuiltByFormat);
  const benchmark: Record<string, BenchmarkAggregate> = {};
  for (const [format, list] of Object.entries(benchByFormat)) benchmark[format] = aggregateBenchmarks(list);
  benchmark.all = aggregateBenchmarks(Object.values(benchByFormat).flat());
  const rebuiltCheck: HarnessResult['rebuiltCheck'] = {};
  for (const format of Object.keys(checkSeen)) rebuiltCheck[format] = rebuiltBias(checkSeen[format]!, checkRebuilt[format] ?? []);
  return { counts, calibration, calibrationRebuilt, rebuiltCheck, fogViewCheck: fogCheck.result(), benchmark, byEra: benchmarkByEra(eraEntries), earlyLosses: earlyLossesByEra(lossEntries) };
}
