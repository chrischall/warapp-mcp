// #1048: plans made in the built plan worker (dist/plan-worker.js) are byte for byte the plans made on this thread, on
// golden-corpus inputs: the structured clone across the thread boundary loses nothing the planner reads or returns.
// Needs `npm run build` (CI builds first); skipped without it.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { belowPlanOn } from '../src/analysis/below-plan.js';
import { benchGame } from '../src/analysis/bench-board.js';
import { decisionTruth } from '../src/analysis/decision-truth.js';
import { calibrationSamples } from '../src/analysis/game-lessons.js';
import { strategyOptions } from '../src/analysis/options.js';
import { planTurn } from '../src/analysis/planner.js';
import { plannerSettings } from '../src/analysis/planner-settings.js';
import { PLAN_JOBS } from '../src/plan-jobs.js';
import { workerPlanPool } from '../src/plan-pool.js';
import { suiteInputs, syntheticInput } from './analysis/golden/corpus.js';
import { planHash } from './analysis/golden/hash.js';

const WORKER = fileURLToPath(new URL('../dist/plan-worker.js', import.meta.url));

it.skipIf(!existsSync(WORKER))('the built worker gives the same plans as this thread', async () => {
  const pool = workerPlanPool(WORKER);
  try {
    const inputs = [...Array.from({ length: 40 }, (_, i) => syntheticInput(i * 50)), ...suiteInputs().slice(0, 200)];
    for (const input of inputs) {
      const w = await pool.run('planTurn', input);
      expect(w.deploys).toBeDefined();
      expect(planHash(() => w, input)).toBe(planHash(planTurn, input));
    }
  } finally {
    pool.close();
  }
}, 120_000);

// #1065: the compound jobs give the same answers in the worker as on this thread (their results compared as JSON: a
// structured clone keeps every field a JSON round trip does).
it.skipIf(!existsSync(WORKER))('the built worker gives the same comparisons, strategy views and submit checks', async () => {
  const pool = workerPlanPool(WORKER);
  try {
    const inputs = [...Array.from({ length: 10 }, (_, i) => syntheticInput(i * 200)), ...suiteInputs().slice(0, 30)];
    for (const input of inputs) {
      const plan = planTurn(input);
      const settings = input.settings ?? plannerSettings(undefined);
      // The plan's deploys without its moves: a set of orders that differs from the default plan.
      const given = { deploys: plan.deploys, moves: [] };
      const below = { input, holds: { graph: input.graph, board: input.board, me: input.me, settings }, given };
      expect(JSON.stringify(await pool.run('belowPlan', below))).toBe(JSON.stringify(belowPlanOn(below)));
      const strategy = {
        input,
        plan,
        graph: input.graph,
        board: input.board,
        me: input.me,
        settings,
        // Every other player on the board at the plan's enemy deploy.
        estimates: [
          ...new Set(input.board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId !== input.me ? [t.owner.playerId] : []))),
        ].map((playerId) => ({ playerId, estimate: plan.enemyDeploy })),
      };
      expect(JSON.stringify(await pool.run('strategy', strategy))).toBe(JSON.stringify(strategyOptions(strategy)));
      const headroom = {
        graph: input.graph,
        board: input.board,
        me: input.me,
        deploys: plan.deploys,
        moves: plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies })),
        settings,
      };
      expect(JSON.stringify(await pool.run('submitChecks', headroom))).toBe(JSON.stringify(PLAN_JOBS.submitChecks(headroom)));
    }
  } finally {
    pool.close();
  }
}, 240_000);

// #1065: the finished-game pass's jobs. Their answers hold Maps, so they are compared as values.
it.skipIf(!existsSync(WORKER))('the built worker gives the same calibration and decision-log truth', async () => {
  const pool = workerPlanPool(WORKER);
  try {
    const { graph, me, seats, settings, history: cached } = benchGame({ w: 14, h: 12, players: 4, turn: 12 });
    // The same cells with the fog lifted, each numbered by the turns completed before it was played on.
    const whole = benchGame({ w: 14, h: 12, players: 4, turn: 12, fog: false }).history.map((b) => ({ turn: b.turn - 1, board: b.board }));
    const opponents = seats.filter((s) => s !== me);
    const game = { players: seats.map((id) => ({ id })) };
    const calibration = { graph, me, cached, history: whole, plannerSettings: settings, incomeSettings: {}, game, opponents };
    const samples = calibrationSamples(calibration);
    expect(samples.length).toBeGreaterThan(0);
    expect(await pool.run('calibrationSamples', calibration)).toEqual(samples);
    const logged = new Map(cached.map((b) => [b.turn, { board: b.board, outlook: 'even' as const, estimates: opponents.map((player) => ({ player, estimate: 5, coverage: 0.3, thin: false })), myIncome: null }]));
    const truth = { graph, me, opponents, history: whole, numberOfTurns: 12, incomeSettings: {}, plannerSettings: settings, game, logged };
    const here = decisionTruth(truth);
    expect(here.accuracy.size).toBeGreaterThan(0);
    expect(await pool.run('decisionTruth', truth)).toEqual(here);
  } finally {
    pool.close();
  }
}, 60_000);
