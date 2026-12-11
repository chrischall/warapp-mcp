// #1065: the compute of the #275 pattern 3 comparison (warapp_check_plan's and the submit preview's `bordersBelowPlan`,
// src/tools/turn.ts), as one plan pool job: the default plan, its border guess, the borders the given orders leave
// below it, and #505's bonus delay. One job, so the plan stays in the thread that made it: `bonusDelay` reads
// `planCloseness`, a WeakMap keyed by the plan object, which a structured clone loses. Pure: the caller reads the
// live board, the history and the guess salt first.
import { contentKey, lruMemo, type MemoStats } from '../plan-memo.js';
import { bonusDelay, type BonusDelay, type BonusDelayMemo } from './bonus-delay.js';
import { borderGuess, type GuessInput } from './guess.js';
import { BELOW_PLAN_MIN_SHORT, holdsBelowPlan, type HoldDiffInput, type HoldOrders, type HoldShortfall } from './hold-diff.js';
import { planTurn, type PlanInput, type TurnPlan } from './planner.js';

export interface BelowPlanJob {
  /** The planner's input, as warapp_plan_turn builds it (`livePlanSetup`). */
  input: PlanInput;
  /** The border guess's input but the plan, when a guess salt is kept (none is drawn otherwise). */
  guess?: Omit<GuessInput, 'plan'>;
  /** The hold comparison's board, seats, teams and settings. */
  holds: Omit<HoldDiffInput, 'plan' | 'conceded' | 'given' | 'minShort'>;
  /** The orders compared. */
  given: HoldOrders;
}

export interface BelowPlanOutcome {
  rows: HoldShortfall[];
  against: 'plan' | 'guess';
  bonusDelay?: BonusDelay;
}

/** The same deploys, merged per territory (order and splitting ignored). */
function sameDeploys(a: HoldOrders['deploys'], b: HoldOrders['deploys']): boolean {
  const total = (ds: HoldOrders['deploys']) => {
    const m = new Map<number, number>();
    for (const d of ds) if (d.armies) m.set(d.territoryId, (m.get(d.territoryId) ?? 0) + d.armies);
    return m;
  };
  const x = total(a);
  const y = total(b);
  return x.size === y.size && [...x].every(([t, n]) => y.get(t) === n);
}

/** A default plan kept in this thread, and what #505 worked out on it that no given order changes. */
interface KeptPlan {
  plan: TurnPlan;
  delay: BonusDelayMemo;
}

/**
 * The plans kept at once: a check, its alternatives and the submit preview share one input. Live objects on the heap
 * with no byte bound (a 1,300-territory plan is large), so two (#1069 review): the plan job's own answer is kept as
 * bytes in `runPlanJob`'s bounded memo besides.
 */
const KEPT_PLANS = 2;

/**
 * The default plans made in this thread, by their input's content (src/plan-memo.ts). The plan OBJECT is kept, not a
 * copy: `bonusDelay` reads `planCloseness`, keyed by it. Nothing here or downstream changes a plan once made.
 */
const plans = lruMemo<KeptPlan>({ maxEntries: KEPT_PLANS });

/** What the kept default plans answered in this thread. */
export const defaultPlanStats = (): MemoStats => plans.stats();

/** Test seam: forget the kept default plans. */
export const resetDefaultPlans = (): void => plans.clear();

/**
 * The default plan on `input`, made once per input content in this thread: the main check, each `alternatives` row,
 * the submit preview and the confirm after it all compare their orders with the same plan. An input that cannot be
 * keyed is planned each time, as before.
 */
export function defaultPlanOf(input: PlanInput): KeptPlan {
  const key = contentKey(input);
  const kept = key === undefined ? undefined : plans.get(key);
  if (kept) return kept;
  const made: KeptPlan = { plan: planTurn(input), delay: {} };
  if (key !== undefined) plans.set(key, made);
  return made;
}

/**
 * The borders `given` leaves below the default plan (or its border guess, when the given deploys are the guess's),
 * and the bonus those orders finish later (#505; `undefined` when it cannot be worked out). Throws when the plan
 * cannot be made (the caller reads that as no comparison).
 */
export function belowPlanOn(j: BelowPlanJob): BelowPlanOutcome {
  const { input, given } = j;
  const { plan, delay: delayMemo } = defaultPlanOf(input);
  const guessed = j.guess ? borderGuess({ ...j.guess, plan }) : undefined;
  const guess = guessed?.kind === 'guess' && sameDeploys(given.deploys, guessed.deploys) ? guessed : undefined;
  const rows = holdsBelowPlan({
    ...j.holds,
    plan: {
      deploys: guess ? guess.deploys : plan.deploys,
      // #274: the plan's commander walk takes it along, as the given orders do.
      moves: plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies, ...(m.commander ? { withCommander: true } : {}) })),
    },
    conceded: plan.conceded,
    given,
    // #306: a border only 1 or 2 short is the plan's surplus, not a real difference.
    minShort: BELOW_PLAN_MIN_SHORT,
  });
  // #505: the same default plan, compared for every bonus either order set finishes or advances, weighed by income to
  // the turn + 4 (one more plan per order set, only when a capture toward the nearest bonus is dropped).
  let delay: BonusDelay | undefined;
  try {
    delay = bonusDelay({ input, plan, given, memo: delayMemo });
  } catch {
    delay = undefined;
  }
  return { rows, against: guess ? 'guess' : 'plan', ...(delay ? { bonusDelay: delay } : {}) };
}
