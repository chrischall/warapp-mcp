// The end-of-game truth beside the decision log's estimates (#412 task 3, owner request 2026-11-19), pure.
// Once a finished game's history is read, every turn of the game gets a `truth` block from the history
// board it was played on, and every logged turn an `accuracy` block comparing what it logged with that
// truth; the game gets an `accuracySummary`. No I/O, no clock; ids ascending; ids and numbers only.
//
// Turn numbers (as src/analysis/game-lessons.ts and the #318 calibration): a history board is numbered by
// completed turns, so turn T is played on history board T − 1, and the estimate logged on turn T is
// scored against the opponent's income on history board T − 1 — the calibration's own alignment.
import type { BoardState } from '../board.js';
import type { GameSettings } from '../normalize.js';
import { type CalibrationSample, COVERAGE_BUCKETS, CALIBRATION_HIGH, CALIBRATION_LOW, type CoverageBucket, coverageBucket } from './game-lessons.js';
import { turnIncomes } from './finished-game.js';
import type { MapGraph } from './graph.js';
import type { TrackGame } from './opponents.js';
import { gameOutlook, OUTLOOK_TURNS, readingOf, type OutlookReading } from './outlook.js';
import { type PlannerSettings, visibleState } from './plan/shared.js';
import type { HistoryAttack } from './history-orders.js';

/** One opponent's true figures on the board a turn was played on. */
export interface OpponentTruth {
  player: number;
  /** `boardIncome`: base (or per-territory) + full bonuses, cards and the army cap aside. */
  income: number;
  /** `null` when the history hid any of its armies. */
  armies: number | null;
  /**
   * #437: its territories in view whose count did not read: `armies` leaves them out, so it is a lower bound
   * then. Absent when every count read (a commander's territory reads since 2026-11-20: `commanders`).
   */
  armiesUnread?: number;
  /** #437: its own commanders on its land (each fights as 7; not in `armies`, the plain armies); absent when none. */
  commanders?: number;
  territories: number;
  bonuses: number[];
  /** Its true start-of-turn armies on each territory my logged board showed fogged or owner-only: `[territory, armies]`. */
  hidden: [number, number][];
}

/** The truth for one turn: the history board it was played on, read whole. */
export interface TurnTruth {
  /** The history board read (completed turns): the turn − 1. */
  board: number;
  /** `armiesUnread` as {@link OpponentTruth}'s: `armies` is a lower bound when present. */
  mine: { income: number; armies: number | null; territories: number; armiesUnread?: number; commanders?: number };
  opponents: OpponentTruth[];
}

/** One estimate the turn logged against the opponent's true income. */
export interface EstimateAccuracy {
  player: number;
  estimate: number;
  truth: number;
  /** estimate ÷ truth; `null` when the truth is 0 (the opponent out). */
  ratio: number | null;
  source: string | null;
  coverage: number | null;
  thin: boolean;
}

/** What a logged turn got right and wrong. */
export interface TurnAccuracy {
  estimates: EstimateAccuracy[];
  /**
   * My outlook state as logged against the state the true figures give (`gameOutlook` on the history boards).
   * `right` is the strict grade (the same reading); `rightDirection` the looser one beside it,
   * {@link outlookRightDirection}. Both `null` with no verdict. `rightDirection` is absent in accuracy written
   * before it: read it with {@link outlookRightDirection} from `logged` and `truth`.
   */
  outlook: { logged: OutlookReading | null; truth: OutlookReading | null; right: boolean | null; rightDirection?: boolean | null };
  /** The income the "stack ≥ my income" test reads: the one logged, else my true income. */
  myIncome: number;
  /** Territories my logged board hid that held an enemy stack ≥ that income; `null` with no board logged. */
  hiddenStacks: number | null;
  /** #698: my attacks that turn as they ran, beside the plan's win chance (absent without the history's orders). */
  attacks?: AttackOutcome[];
}

/**
 * The outlook's hits and misses over many turns: `right`/`wrong` the strict grade, `rightDirection`/`wrongDirection`
 * the right-direction one ({@link outlookRightDirection}). Both count the same turns (those with a verdict).
 * A summary written before the tally lacks the direction counts.
 */
export interface OutlookTally {
  right: number;
  wrong: number;
  rightDirection?: number;
  wrongDirection?: number;
}

/** Which way a reading points: winning or an even state leaning ahead, losing or one leaning behind; else none. */
function sideOf(r: OutlookReading): 'ahead' | 'behind' | null {
  if (r === 'winning' || r === 'ahead') return 'ahead';
  if (r === 'losing' || r === 'behind') return 'behind';
  return null;
}

/**
 * The right-direction grade of a logged outlook (owner decision 2026-12-02, beside #755's strict grade, which is
 * kept): the logged reading points the same way as the truth.
 *
 * - The ahead side is `winning` or `ahead` (an even state leaning ahead); the behind side is `losing` or `behind`
 *   (an even state leaning behind). So `losing` against `behind`, `behind` against `losing`, `winning` against
 *   `ahead` and `ahead` against `winning` are strict misses but right-direction.
 * - `even` with no lean has no side and counts only as `even`: `even` against `behind` (or `ahead`), and either lean
 *   against `even`, is a strict miss AND a direction miss. `stalemate` likewise counts only as itself.
 * - An `unknown` lean logged is never right-direction (it says nothing of the way), unless the truth is the same
 *   reading: a strict match is always right-direction, so the tally never counts fewer hits than the strict grade.
 * - No reading logged, or no truth: `null`, no verdict, as the strict grade.
 */
export function outlookRightDirection(logged: OutlookReading | null, truth: OutlookReading | null): boolean | null {
  if (logged === null || truth === null) return null;
  if (logged === truth) return true;
  const side = sideOf(logged);
  return side !== null && side === sideOf(truth);
}

/** A turn's right-direction grade as kept, or, in accuracy written before it, read from its logged and true readings. */
export function keptRightDirection(o: TurnAccuracy['outlook']): boolean | null {
  return o.rightDirection !== undefined ? o.rightDirection : outlookRightDirection(o.logged, o.truth);
}

/** Estimate ÷ truth over many samples. */
export interface RatioView {
  n: number;
  mean: number;
  geoMean: number;
  /** Shares of samples under {@link CALIBRATION_LOW} and over {@link CALIBRATION_HIGH}. */
  under: number;
  over: number;
}

export interface AccuracySummary {
  estimates: RatioView | null;
  byCoverage: Partial<Record<CoverageBucket, RatioView>>;
  bySource: Record<string, RatioView>;
  /** The strict grade's hits and misses, and beside them the right-direction tally's ({@link outlookRightDirection}). */
  outlook: OutlookTally;
  /** Turns with a truth block, and how many of them hid an enemy stack ≥ my income. */
  turns: number;
  turnsWithHiddenStacks: number;
  /** #698: the planned attacks by win-chance band (absent without the history's orders). */
  attacks?: Partial<Record<ChanceBand, AttackBand>>;
}

/** What a logged entry offers the scoring: only what it logged. */
export interface LoggedTurn {
  board?: BoardState;
  /** #454: the finer reading logged (the income lean beside an even state, else the state). */
  outlook: OutlookReading | null;
  estimates: readonly { player: number; estimate: number; source?: string; coverage: number | null; thin: boolean }[];
  /** My income as logged that turn (card armies out), when known. */
  myIncome: number | null;
  /** #698: the plan's attacks with the win chance it gave each (absent in entries without a decision). */
  moves?: readonly { from: number; to: number; winChance?: number }[];
}

/** #698: one attack of mine on a logged turn, as the history ran it, beside the plan's win chance. */
export interface AttackOutcome {
  from: number;
  to: number;
  /** The plan's win chance for this attack; `null` when the plan had no such attack (sent by hand, or changed). */
  winChance: number | null;
  /** Armies sent, and that moved (0: it never ran, its source emptied first). */
  armies: number;
  actual: number;
  /** The target was not mine when it ran, and it captured. */
  attack: boolean;
  captured: boolean;
}

/** #698: attacks by the plan's win chance: how many ran as attacks, the chances summed (expected captures), and captures. */
export interface AttackBand {
  n: number;
  expected: number;
  captured: number;
  /** Planned attacks that never ran as an attack (moved nothing, or the target was already mine). */
  notRun: number;
}

/** The win-chance bands the summary counts attacks in. */
export const CHANCE_BANDS = ['under-50', '50-70', '70-90', '90-99', 'certain'] as const;
export type ChanceBand = (typeof CHANCE_BANDS)[number];
export function chanceBand(c: number): ChanceBand {
  return c >= 1 ? 'certain' : c >= 0.9 ? '90-99' : c >= 0.7 ? '70-90' : c >= 0.5 ? '50-70' : 'under-50';
}

/** #1144: planned attacks on one kind of target: how many ran, what the plan expected, what the likely chances expected, and captures. */
export interface AttackTally {
  n: number;
  expected: number;
  captured: number;
  /** Of `n`, the attacks with a likely chance (`attackOdds`), those chances summed, and what of them took. */
  likely: { n: number; expected: number; captured: number };
}

/** #1144: attacks on players and on neutrals apart, over the attacks that ran; a target whose owner did not read is left out. */
export function addTarget(
  by: Partial<Record<'players' | 'neutrals', AttackTally>>,
  a: AttackOutcome,
  owner: string | undefined,
  likely: number | undefined,
): void {
  if (a.winChance === null || !a.attack || a.actual === 0 || (owner !== 'player' && owner !== 'neutral')) return;
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  const b = (by[owner === 'player' ? 'players' : 'neutrals'] ??= { n: 0, expected: 0, captured: 0, likely: { n: 0, expected: 0, captured: 0 } });
  b.n++;
  b.expected = r(b.expected + a.winChance);
  if (a.captured) b.captured++;
  if (likely === undefined) return;
  b.likely.n++;
  b.likely.expected = r(b.likely.expected + likely);
  if (a.captured) b.likely.captured++;
}

/** Count one attack in its win-chance band (a planned one only; one that never ran as an attack as `notRun`). */
export function addAttack(bands: Partial<Record<ChanceBand, AttackBand>>, a: AttackOutcome): void {
  if (a.winChance === null) return;
  const b = (bands[chanceBand(a.winChance)] ??= { n: 0, expected: 0, captured: 0, notRun: 0 });
  if (!a.attack || a.actual === 0) {
    b.notRun++;
    return;
  }
  b.n++;
  b.expected = Math.round((b.expected + a.winChance) * 1e6) / 1e6;
  if (a.captured) b.captured++;
}

/** #698: the attacks of a turn's history beside the plan's moves. Pure. */
export function attackOutcomes(ran: readonly HistoryAttack[], planned: LoggedTurn['moves']): AttackOutcome[] {
  const chance = new Map((planned ?? []).filter((m) => m.winChance !== undefined).map((m) => [`${m.from}>${m.to}`, m.winChance!]));
  return ran
    .filter((a) => a.attack || chance.has(`${a.from}>${a.to}`))
    .map((a) => ({
      from: a.from,
      to: a.to,
      winChance: chance.get(`${a.from}>${a.to}`) ?? null,
      armies: a.armies,
      actual: a.actual,
      attack: a.attack,
      captured: a.attack && a.success,
    }));
}

export interface TruthInput {
  graph: MapGraph;
  me: number;
  /** The players scored: my opponents. */
  opponents: readonly number[];
  /** The FULL history the end-of-game pass read (before the finished record's head/tail cut). */
  history: readonly { turn: number; board: BoardState }[];
  /** Completed turns at the end; absent: the newest history board's. */
  numberOfTurns?: number;
  incomeSettings: Pick<GameSettings, 'minimumArmyBonus' | 'bonusArmyPer'> | undefined;
  plannerSettings?: PlannerSettings;
  /** The game around the boards (every seat as still playing), for the outlook. */
  game?: TrackGame;
  /** The logged turns, by turn played. */
  logged: ReadonlyMap<number, LoggedTurn>;
  /** #698: my attack/transfer orders by turn played, with their results (`historyAttacksOf`). */
  attacks?: ReadonlyMap<number, readonly HistoryAttack[]>;
}

export interface TruthResult {
  truth: Map<number, TurnTruth>;
  accuracy: Map<number, TurnAccuracy>;
  summary: AccuracySummary;
  /** Turns of the game (or logged) whose board the history lacks, ascending. */
  missing: number[];
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
const ownerOf = (t: { owner: BoardState['territories'][number]['owner'] }) => (t.owner.kind === 'player' ? t.owner.playerId : undefined);

/** The ratio view of estimate ÷ truth samples (truth > 0); `null` with none. */
export function ratioView(ratios: readonly number[]): RatioView | null {
  if (!ratios.length) return null;
  const n = ratios.length;
  return {
    n,
    mean: round(ratios.reduce((s, r) => s + r, 0) / n),
    geoMean: round(Math.exp(ratios.reduce((s, r) => s + Math.log(Math.max(r, 1e-6)), 0) / n)),
    under: round(ratios.filter((r) => r < CALIBRATION_LOW).length / n),
    over: round(ratios.filter((r) => r > CALIBRATION_HIGH).length / n),
  };
}

/**
 * The outlook the true figures give on turn T: `gameOutlook` over the history boards up to T − 1, each as the turn
 * played on it, and of it turn T's own reading (#755: its state, or its income lean beside an even state).
 */
function trueOutlook(input: TruthInput, byBoard: ReadonlyMap<number, BoardState>, turn: number): OutlookReading | null {
  const boards: { turn: number; board: BoardState }[] = [];
  // The outlook reads the latest run of consecutive turns; a few more boards than that give the tracker its window.
  for (let b = turn - 1; b >= 0 && boards.length < OUTLOOK_TURNS + 3; b--) {
    const board = byBoard.get(b);
    if (!board) break;
    boards.unshift({ turn: b + 1, board });
  }
  if (!boards.length) return null;
  try {
    const o = gameOutlook({
      graph: input.graph,
      me: input.me,
      boards,
      ...(input.plannerSettings ? { settings: input.plannerSettings } : {}),
      ...(input.game ? { game: input.game } : {}),
    });
    // #755: the truth is the turn graded, read on the outlook's own bands (#454's finer reading, as the decision
    // log keeps it), not the outlook's held reading: holding OUTLOOK_TURNS in a row graded a slide even, even,
    // behind as `even` at half the opponent's income. No verdict before the outlook has its turns, as before.
    const last = o.turns.at(-1);
    return o.state === null || !last ? null : readingOf(last);
  } catch {
    return null;
  }
}

/**
 * Every turn's truth (turns 1 … the game's last, and any logged turn), every logged turn's accuracy, and
 * the game's summary. A turn whose history board the history lacks is `missing`. Pure.
 */
export function decisionTruth(input: TruthInput): TruthResult {
  const byBoard = new Map(input.history.map((b) => [b.turn, b.board]));
  const last = input.numberOfTurns ?? Math.max(0, ...input.history.map((b) => b.turn));
  const turns = new Set<number>();
  for (let t = 1; t <= last; t++) turns.add(t);
  for (const t of input.logged.keys()) if (t >= 1) turns.add(t);
  const players = [...new Set(input.opponents)].filter((p) => p !== input.me).sort((a, b) => a - b);
  const truth = new Map<number, TurnTruth>();
  const accuracy = new Map<number, TurnAccuracy>();
  const missing: number[] = [];
  const samples: (CalibrationSample & { source: string | null })[] = [];
  const outlook = { right: 0, wrong: 0, rightDirection: 0, wrongDirection: 0 };
  let withHidden = 0;
  const bands: Partial<Record<ChanceBand, AttackBand>> = {};
  for (const turn of [...turns].sort((a, b) => a - b)) {
    const real = byBoard.get(turn - 1);
    if (!real) {
      missing.push(turn);
      continue;
    }
    const logged = input.logged.get(turn);
    const seen = new Map((logged?.board?.territories ?? []).map((t) => [t.territoryId, t]));
    const hiddenOnMine = (id: number) => !!logged?.board && !visibleState(seen.get(id));
    const incomes = turnIncomes(input.graph, real, [input.me, ...players], input.incomeSettings);
    const mine = incomes.get(input.me)!;
    const opponents: OpponentTruth[] = players.map((p) => {
      const x = incomes.get(p)!;
      const hidden = real.territories
        .filter((t) => ownerOf(t) === p && t.armies !== null && hiddenOnMine(t.territoryId))
        .map((t) => [t.territoryId, t.armies!] as [number, number])
        .sort((a, b) => a[0] - b[0]);
      return {
        player: p,
        income: x.income,
        armies: x.armies,
        ...(x.armiesUnread ? { armiesUnread: x.armiesUnread } : {}),
        ...(x.commanders ? { commanders: x.commanders } : {}),
        territories: x.territories,
        bonuses: x.bonuses,
        hidden,
      };
    });
    const myUnread = mine.armiesUnread ? { armiesUnread: mine.armiesUnread } : {};
    const myCommanders = mine.commanders ? { commanders: mine.commanders } : {};
    truth.set(turn, {
      board: turn - 1,
      mine: { income: mine.income, armies: mine.armies, territories: mine.territories, ...myUnread, ...myCommanders },
      opponents,
    });
    if (!logged) continue;
    const myIncome = logged.myIncome ?? mine.income;
    const hiddenStacks = logged.board ? opponents.reduce((s, o) => s + o.hidden.filter(([, a]) => a >= myIncome && a > 0).length, 0) : null;
    if (hiddenStacks) withHidden++;
    const estimates: EstimateAccuracy[] = [...logged.estimates]
      .filter((e) => players.includes(e.player))
      .sort((a, b) => a.player - b.player)
      .map((e) => {
        const t = opponents.find((o) => o.player === e.player)!.income;
        const ratio = t > 0 ? round(e.estimate / t) : null;
        if (ratio !== null) samples.push({ turn, opponent: e.player, estimate: e.estimate, truth: t, coverage: e.coverage, source: e.source ?? null });
        return { player: e.player, estimate: e.estimate, truth: t, ratio, source: e.source ?? null, coverage: e.coverage, thin: e.thin };
      });
    const trueState = logged.outlook !== null ? trueOutlook(input, byBoard, turn) : null;
    const right = logged.outlook !== null && trueState !== null ? logged.outlook === trueState : null;
    if (right === true) outlook.right++;
    if (right === false) outlook.wrong++;
    const rightDirection = outlookRightDirection(logged.outlook, trueState);
    if (rightDirection === true) outlook.rightDirection++;
    if (rightDirection === false) outlook.wrongDirection++;
    const ran = input.attacks?.get(turn);
    const attacks = ran ? attackOutcomes(ran, logged.moves) : undefined;
    for (const a of attacks ?? []) addAttack(bands, a);
    accuracy.set(turn, { estimates, outlook: { logged: logged.outlook, truth: trueState, right, rightDirection }, myIncome, hiddenStacks, ...(attacks ? { attacks } : {}) });
  }
  const ratios = (xs: typeof samples) => xs.map((s) => s.estimate / s.truth);
  const byCoverage: AccuracySummary['byCoverage'] = {};
  for (const b of COVERAGE_BUCKETS) {
    const v = ratioView(ratios(samples.filter((s) => coverageBucket(s.coverage) === b)));
    if (v) byCoverage[b] = v;
  }
  const bySource: Record<string, RatioView> = {};
  for (const src of [...new Set(samples.map((s) => s.source ?? 'unknown'))].sort()) {
    bySource[src] = ratioView(ratios(samples.filter((s) => (s.source ?? 'unknown') === src)))!;
  }
  return {
    truth,
    accuracy,
    summary: {
      estimates: ratioView(ratios(samples)),
      byCoverage,
      bySource,
      outlook,
      turns: truth.size,
      turnsWithHiddenStacks: withHidden,
      ...(input.attacks ? { attacks: Object.fromEntries(CHANCE_BANDS.filter((b) => bands[b]).map((b) => [b, bands[b]!])) } : {}),
    },
    missing,
  };
}

/** Whether a turn's accuracy shows an estimate off by more than 1.5× or under 0.5× (#412 compaction's rule). */
export function estimateOff(a: TurnAccuracy | undefined): boolean {
  return !!a?.estimates.some((e) => e.ratio !== null && (e.ratio > CALIBRATION_HIGH || e.ratio < CALIBRATION_LOW));
}
