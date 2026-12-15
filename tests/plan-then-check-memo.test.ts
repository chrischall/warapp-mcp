// #1065 (hosted re-time of 0.42.1): warapp_check_plan compares the orders with the default plan warapp_plan_turn has just
// made, so it must hand the plan pool the same input: what warapp_plan_turn keeps after planning (this turn's bonus
// attempts, #298) may not change it, or the plan, seconds on a big map, is made again. Synthetic boards only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultPlanStats, resetDefaultPlans } from '../src/analysis/below-plan.js';
import { resetPlanMemo } from '../src/plan-jobs.js';
import { inProcessPlanPool, resetPlanPool, type PlanPool } from '../src/plan-pool.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo } from './protocol/live-bundle.js';
import { ANN, BOARD, BOB, GAME, game, signedIn } from './turn-calls-fixture.js';

let h: Harness | undefined;
beforeEach(() => {
  resetPlanMemo();
  resetDefaultPlans();
});
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  resetPlanPool();
  resetPlanMemo();
  resetDefaultPlans();
});

/** Every planner input the pool was handed, by job. */
function inputsPool() {
  const inner = inProcessPlanPool();
  const inputs: { kind: string; input: Record<string, unknown> }[] = [];
  const pool: PlanPool = {
    run: (kind, input, opts) => {
      if (kind === 'planTurn') inputs.push({ kind, input: structuredClone(input) as unknown as Record<string, unknown> });
      if (kind === 'belowPlan') inputs.push({ kind, input: structuredClone((input as unknown as { input: Record<string, unknown> }).input) });
      return inner.run(kind, input, opts);
    },
    get queued() {
      return inner.queued;
    },
    close: () => inner.close(),
  };
  return { pool, inputs };
}

// Bob holds Widow's Watch (157), the one member of bonus 118 Ann lacks: taking it is a contested attempt, which is kept.
// His 8 on 158 leave Ann no army lead in view, so the lead lever (#813) stays off.
const CONTESTED = BOARD.map((t) => (t.id === 157 ? { ...t, owner: BOB.inGame, armies: 1 } : t.id === 158 ? { ...t, armies: 8 } : t));
const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
  if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, CONTESTED, [ANN.inGame]) };
  throw new Error(`unexpected method ${req.method}`);
};
interface Plan {
  orders: unknown[];
}

describe('#1065: check_plan after plan_turn reuses the plan just made', () => {
  for (const [name, stored] of [
    ['no attempt kept before', undefined],
    ['an attempt last turn, not judged yet', [{ bonusId: 118, attempts: [{ turn: 3, allIn: false }] }]],
    ['an attempt forgotten by age and a drop run out', [{ bonusId: 118, attempts: [{ turn: -9, allIn: false }], drop: { from: 0, until: 2 } }]],
  ] as const)
    it(`the same planner input, and one plan: ${name}`, async () => {
      const rec = inputsPool();
      resetPlanPool(rec.pool);
      h = await liveHarness({ feed: [{ ...game(), numberOfTurns: '3' }], pages: signedIn(ANN.feed), warapp });
      const file = join(h.dataDir, 'bonus-attempts', `${GAME}-${ANN.feed}.json`);
      if (stored) {
        mkdirSync(join(h.dataDir, 'bonus-attempts'), { recursive: true });
        writeFileSync(file, JSON.stringify({ gameId: GAME, playerId: Number(ANN.feed), bonuses: stored }));
      }
      const p = payload<Plan>(await h.call('warapp_plan_turn', { game_id: GAME, structured: false, view: 'full' }));
      // This turn's attempt is kept, so a check that read it as it stands would hand the planner another input.
      expect(JSON.parse(readFileSync(file, 'utf8')).bonuses[0].attempts).toContainEqual({ turn: 4, allIn: false });
      const orders = p.orders;
      const misses = defaultPlanStats().misses;
      const res = await h.call('warapp_check_plan', { game_id: GAME, orders });
      expect(res.isError).toBeFalsy();
      const planned = rec.inputs.find((x) => x.kind === 'planTurn')!.input;
      const checked = rec.inputs.find((x) => x.kind === 'belowPlan')!.input;
      expect(checked).toEqual(planned);
      expect(defaultPlanStats().misses).toBe(misses);
    });
});
