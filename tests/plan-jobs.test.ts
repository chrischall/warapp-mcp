// #1048: the card plans' jobs. A budget becomes a stop asked between candidates; without one the search runs whole.
import { describe, expect, it } from 'vitest';
import { runPlanJob, stopAfter } from '../src/plan-jobs.js';

describe('stopAfter', () => {
  it('stops once the deadline has passed on the given clock', () => {
    let t = 1000;
    const stop = stopAfter(1050, () => t)!;
    expect(stop()).toBe(false);
    for (t = 1010; t < 1050; t += 10) expect(stop()).toBe(false);
    t = 1050;
    expect(stop()).toBe(true);
  });

  it('gives no stop without a deadline', () => {
    expect(stopAfter(undefined)).toBeUndefined();
  });
});

describe('the card plan jobs', () => {
  it('are in the job table, and refuse what is not', () => {
    for (const kind of ['airliftPlan', 'bombPlan', 'wallPlan', 'blockadePlan'])
      expect(() => runPlanJob(kind, { cards: 0, multiplier: 0 })).not.toThrow(/no such plan job/);
    expect(() => runPlanJob('toString', {})).toThrow(/no such plan job/);
  });

  it('play nothing without a card, deadline or not', () => {
    expect(runPlanJob('bombPlan', { cards: 0, deadline: Date.now() + 10 })).toEqual({ considered: 0 });
    expect(runPlanJob('airliftPlan', { cards: 0 })).toEqual({ considered: 0, invalid: 0 });
  });
});
