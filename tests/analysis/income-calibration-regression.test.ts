// #568 deliverable 4: a regression baseline for the opponent income estimates, over the scored rows of 21 finished
// games (`tests/fixtures/income-calibration-samples.json`, warapp_calibration's `samples: true` of 2026-12-02:
// 368 rows, name-free, games numbered by their place in the report). Each row is a derived number — the estimate a
// planned turn worked from beside that opponent's true income — not a captured reply.
//
// What this guards: the rows hold the estimates as the planner logged them, so a change inside the estimate
// pipeline does not re-run here. A correction applied to the FINAL figure (a factor on the logged estimate, given
// the row's format, turn, coverage and source) is applied to every row by `rescore` below, and the headline errors
// are scored again by the report's own `errorView`. It is a ratchet: it fails when an error gets worse than the
// baseline by more than TOLERANCE. When an approved estimator change improves a figure, update BASELINE to the new
// figure in the same change, deliberately, and say so in its PR (the test prints the figures it read).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { coverageBucket } from '../../src/analysis/game-lessons.js';
import { errorView, phaseOf, type IncomeSample } from '../../src/analysis/income-calibration.js';
import { lateCoverageFactor } from '../../src/analysis/planner-settings.js';

interface FixtureRow extends Omit<IncomeSample, 'heldBy'> {
  heldBy: string | null;
}

const fixture = JSON.parse(readFileSync(new URL('../fixtures/income-calibration-samples.json', import.meta.url), 'utf8')) as {
  taken: string;
  games: number;
  samples: FixtureRow[];
};

/**
 * The estimate the planner would now use for a logged row: #568 step 2's late-game partial-coverage factor on its
 * income (the card, when its stages kept one, stays on top), as `applyLateCoverage` applies it. What the opponent
 * could earn is not in the rows, so that cap is not applied here: these figures bound the change from above.
 */
function rescore(row: FixtureRow): number {
  const factor = lateCoverageFactor({ format: row.format, turn: row.turn, coverage: row.coverage, source: row.source });
  if (factor === null) return row.estimate;
  const card = row.stages?.card ?? 0;
  return Math.max(row.estimate, Math.round((row.estimate - card) * factor) + card);
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

interface Headline {
  n: number;
  /** |ln geoMean|: how far the geometric mean of estimate ÷ truth is from 1, either way. */
  distance: number;
  /** Share under ½ the truth (the report's `under`). */
  under: number;
  /** Share over 1.5× the truth (the report's `over`). */
  over: number;
  /** Share over 2× the truth. */
  over2x: number;
}

function headline(rows: readonly FixtureRow[]): Headline {
  const scored = rows.map((r) => {
    const estimate = rescore(r);
    return { ratio: r3(estimate / r.truth), error: estimate - r.truth };
  });
  const v = errorView(scored)!;
  return {
    n: v.n,
    distance: r3(Math.abs(Math.log(v.geoMean))),
    under: v.under,
    over: v.over,
    over2x: r3(scored.filter((s) => s.ratio > 2).length / scored.length),
  };
}

/** The late-game partial-coverage cell #568 names: turns 11+ with 25–50% of the frontier read, every format. */
const lateCell = (r: FixtureRow) => r.phase === 'turns-11-up' && r.band === '25-50';

/**
 * The figures of 2026-12-02 (21 games, 368 rows; the cell 136 rows), with #568 step 2's late-game correction.
 * As logged (step 1): overall distance 0.058, under 0.133, over 0.188, over2x 0.054; the cell 0.259, 0.206, 0.051,
 * 0.015. Step 2 (DRAFT, owner approval pending) moved the geoMean nearer 1 and the share under ½ down, and raised
 * the share over 1.5× (overall 0.188 → 0.196, the cell 0.051 → 0.074): a trade-off updated here deliberately; the
 * share over 2× is unchanged. Update deliberately, never to make a worse figure pass.
 */
const BASELINE: Record<'overall' | 'late25to50', Headline> = {
  overall: { n: 368, distance: 0.038, under: 0.111, over: 0.196, over2x: 0.054 },
  late25to50: { n: 136, distance: 0.205, under: 0.147, over: 0.074, over2x: 0.015 },
};
/** Rounding slack: a figure may read this much worse than its baseline before the ratchet fails. */
const TOLERANCE = 0.005;

function ratchet(name: keyof typeof BASELINE, now: Headline) {
  const base = BASELINE[name];
  expect(now.n, `${name}: the fixture's row count changed`).toBe(base.n);
  for (const k of ['distance', 'under', 'over', 'over2x'] as const)
    expect(
      now[k],
      `${name}.${k} got worse: ${now[k]} against the baseline ${base[k]}. An estimator change must not make the ` +
        'headline income errors worse; if this change is an approved trade-off, update BASELINE deliberately and say so in the PR.',
    ).toBeLessThanOrEqual(base[k] + TOLERANCE);
}

describe('income calibration regression (#568)', () => {
  it('reads a name-free fixture whose rows agree with the report’s own banding', () => {
    expect(fixture.samples).toHaveLength(368);
    expect(new Set(fixture.samples.map((r) => r.game)).size).toBe(fixture.games);
    for (const r of fixture.samples) {
      expect(r.phase).toBe(phaseOf(r.turn));
      expect(r.band).toBe(coverageBucket(r.coverage));
      expect(r.truth).toBeGreaterThan(0);
      expect(r.error).toBe(r.estimate - r.truth);
      for (const v of Object.values(r)) expect(typeof v === 'string' ? v.length : 0).toBeLessThan(16);
    }
  });

  it('scores the fixture as warapp_calibration reported it', () => {
    const all = errorView(fixture.samples)!;
    expect(all).toMatchObject({ n: 368, geoMean: 0.944, under: 0.133, over: 0.188 });
    const cell = errorView(fixture.samples.filter(lateCell))!;
    expect(cell).toMatchObject({ n: 136, geoMean: 0.772, under: 0.206, over: 0.051 });
  });

  it('the headline errors are no worse than the baseline, overall', () => {
    const now = headline(fixture.samples);
    console.info('income calibration regression, overall:', JSON.stringify(now));
    ratchet('overall', now);
  });

  it('the headline errors are no worse than the baseline, turns 11+ at 25–50% coverage', () => {
    const now = headline(fixture.samples.filter(lateCell));
    console.info('income calibration regression, turns 11+ × 25–50%:', JSON.stringify(now));
    ratchet('late25to50', now);
  });
});
