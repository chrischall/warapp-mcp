// #1048: plans made in the built plan worker (dist/plan-worker.js) are byte for byte the plans made on this thread, on
// golden-corpus inputs: the structured clone across the thread boundary loses nothing the planner reads or returns.
// Needs `npm run build` (CI builds first); skipped without it.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { planTurn } from '../src/analysis/planner.js';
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
