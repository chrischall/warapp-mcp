// #731: in a free-for-all, the fog prior (my income) is halved before #235's blend and #368's thin evidence on an
// opponent whose frontier is read from FFA_PRIOR_MIN_COVERAGE or more when that prior is FFA_PRIOR_LEAD_RATIO times
// what the evidence gives (its visible or tracked income, the larger): there the blend toward my income read the
// opponents who were not the top earner far above their truth.
// Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { trackOpponents } from '../../src/analysis/opponents.js';
import {
  enemyDeployEstimates,
  FFA_PRIOR_LEAD_RATIO,
  FFA_PRIOR_MIN_COVERAGE,
  planTurn,
  type EnemyIncomePrior,
  type PlannerSettings,
} from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine } from './helpers.js';

const ME = 10;
const A = 20;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true, baseIncome: 10 };

/**
 * Mine: 1, 2, 4. Its: 5 and 6, beside my 4. The fog: 20, 21, 22 (bonus 900, +30), and with `wide` 23 too, beside
 * both of its territories, so less of its frontier is read.
 */
function world(wide: boolean) {
  const fog = wide ? [20, 21, 22, 23] : [20];
  const edges: [number, number][] = [[1, 2], [2, 4], [4, 5], [4, 6], [5, 6], [20, 21], [21, 22], ...fog.flatMap((f): [number, number][] => [[5, f], [6, f]])];
  const ids = [1, 2, 4, 5, 6, 20, 21, 22, ...(wide ? [23] : [])];
  const map: GameMap = {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: [...new Set(edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)))],
    })),
    bonuses: [{ id: 900, name: 'B900', value: 30, territoryIds: [20, 21, 22], bonusIds: [] }],
    distributionModes: [],
  };
  const g = buildGraph(map);
  const enemy = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: A }, armies });
  const at = (a5: number): BoardState =>
    board([mine(1, 40), mine(2, 3), mine(4, 40), enemy(5, a5), enemy(6, 2), ...ids.filter((t) => t >= 20).map((t) => fogged(t))]);
  // Its stack on T5 grows +15 a turn beside the fog: tracked 15.
  const tracks = trackOpponents(g, [10, 25, 40, 55].map((a5, i) => ({ turn: i + 1, board: at(a5) })), ME, STD);
  return { g, at, tracks };
}

const ffa = (myIncome: number): EnemyIncomePrior => ({ myIncome, format: 'ffa', opponents: 1 });

function estimate(wide: boolean, prior: EnemyIncomePrior) {
  const { g, at, tracks } = world(wide);
  const [e] = enemyDeployEstimates(g, at(55), ME, STD, at(40), tracks, prior, { turn: 4 });
  return e!;
}

describe('#731: the FFA fog prior is halved on a well-seen opponent it reads far above the evidence', () => {
  it('the gate: 1.5× the evidence, 40% of its frontier read', () => {
    expect(FFA_PRIOR_LEAD_RATIO).toBe(1.5);
    expect(FFA_PRIOR_MIN_COVERAGE).toBe(0.4);
  });

  it('a prior of 40 against a tracked 15, with 2 of its 3 frontier territories read: the blend works from 20', () => {
    const e = estimate(false, ffa(40));
    expect(e.coverage!.share).toBeGreaterThanOrEqual(0.4);
    expect(e.prior).toBe(40);
    expect(e.priorHalved).toEqual({ prior: 40, figure: 20, evidence: 15, share: e.coverage!.share });
    expect(e.priorBlend).toMatchObject({ prior: 20, toward: 15 });
    expect(e.estimate).toBe(e.priorBlend!.figure);
    expect(e.estimate).toBeLessThan(20);
  });

  it('a 1v1 keeps the whole prior', () => {
    const e = estimate(false, { myIncome: 40 });
    expect(e.priorHalved).toBeUndefined();
    expect(e.priorBlend).toMatchObject({ prior: 40, toward: 15 });
  });

  it('a prior under 1.5× the evidence is kept whole', () => {
    const e = estimate(false, ffa(22));
    expect(e.priorHalved).toBeUndefined();
    expect(e.priorBlend).toMatchObject({ prior: 22 });
  });

  it('under 40% of its frontier read, the prior is kept whole', () => {
    const e = estimate(true, ffa(40));
    expect(e.coverage!.share).toBeLessThan(0.4);
    expect(e.priorHalved).toBeUndefined();
    expect(e.thinEvidence).toMatchObject({ prior: 40 });
  });

  it('the plan says so', () => {
    const { g, at, tracks } = world(false);
    const plan = planTurn({
      graph: g,
      board: at(55),
      previousBoard: at(40),
      tracks,
      me: ME,
      income: 40,
      settings: STD,
      turn: 4,
      game: { players: [{ id: ME }, { id: A }, { id: 30 }], turn: 4, symmetricStart: true },
      options: { adapt: true },
    });
    expect(plan.warnings.join('\n')).toMatch(
      /Player 20's fog prior ~\d+ is halved to ~\d+ \(#731\): it is at least 1\.5× what the evidence gives \(~15\), and \d+% of its frontier is read/,
    );
  });
});
