// #1065: the compute of the #275 pattern 3 comparison (warapp_check_plan's and the submit preview's `bordersBelowPlan`,
// src/tools/turn.ts), as one plan pool job: the default plan, its border guess, the borders the given orders leave
// below it, and #505's bonus delay. One job, so the plan stays in the thread that made it: `bonusDelay` reads
// `planCloseness`, a WeakMap keyed by the plan object, which a structured clone loses. Pure: the caller reads the
// live board, the history and the guess salt first.
import { bonusDelay, type BonusDelay } from './bonus-delay.js';
import { borderGuess, type GuessInput } from './guess.js';
import { BELOW_PLAN_MIN_SHORT, holdsBelowPlan, type HoldDiffInput, type HoldOrders, type HoldShortfall } from './hold-diff.js';
import { planTurn, type PlanInput } from './planner.js';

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

/**
 * The borders `given` leaves below the default plan (or its border guess, when the given deploys are the guess's),
 * and the bonus those orders finish later (#505; `undefined` when it cannot be worked out). Throws when the plan
 * cannot be made (the caller reads that as no comparison).
 */
export function belowPlanOn(j: BelowPlanJob): BelowPlanOutcome {
  const { input, given } = j;
  const plan = planTurn(input);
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
    delay = bonusDelay({ input, plan, given });
  } catch {
    delay = undefined;
  }
  return { rows, against: guess ? 'guess' : 'plan', ...(delay ? { bonusDelay: delay } : {}) };
}
