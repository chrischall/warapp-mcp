// #731 (owner decision 2026-12-03): in a free-for-all of FFA_BIG_SEATS (7) or more seats, a fog prior at least
// FFA_BIG_PRIOR_RATIO (1.5) × the evidence (the larger of its visible and tracked income) is capped at that multiple of
// the evidence (never below it), whatever share of its frontier is read, before #235's blend and #368's thin evidence
// use it; thin evidence's upper bound (the past winners' pace included) is capped there too. #783's halving stays; the
// lower of the two works. `prior` still reports the whole figure.
// Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { trackOpponents } from '../../src/analysis/opponents.js';
import {
  enemyDeployEstimates,
  FFA_BIG_PRIOR_RATIO,
  FFA_BIG_SEATS,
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
 * both of its territories, so less of its frontier is read (under #783's 40%).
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

/** A free-for-all of `seats` seats: one opponent still in view, the others out (their seats stand still, #368). */
function ffa(myIncome: number, seats: number): EnemyIncomePrior {
  const out = Array.from({ length: seats - 2 }, (_, i) => ({ id: 100 + i, state: 'Eliminated' }));
  return { myIncome, format: 'ffa', opponents: 1, ...(out.length ? { out } : {}) };
}

function estimate(wide: boolean, prior: EnemyIncomePrior) {
  const { g, at, tracks } = world(wide);
  const [e] = enemyDeployEstimates(g, at(55), ME, STD, at(40), tracks, prior, { turn: 4 });
  return e!;
}

describe('#731: the fog prior is capped on an opponent far above the evidence in a 7+ seat free-for-all', () => {
  it('the gate: 7 seats, 1.5× the evidence', () => {
    expect(FFA_BIG_SEATS).toBe(7);
    expect(FFA_BIG_PRIOR_RATIO).toBe(1.5);
  });

  it('a 7-seat trailer with a prior of 40 against a tracked 15, its frontier thinly read: the prior is capped at 23', () => {
    const e = estimate(true, ffa(40, 7));
    expect(e.coverage!.share).toBeLessThan(0.4);
    expect(e.prior).toBe(40);
    expect(e.priorHalved).toBeUndefined();
    expect(e.priorCapped).toEqual({ prior: 40, figure: 23, evidence: 15, seats: 7 });
    expect(e.thinEvidence).toMatchObject({ prior: 23, upper: 23 });
    expect(e.estimate).toBeLessThanOrEqual(23);
    expect(e.estimate).toBeGreaterThanOrEqual(15);
  });

  it('a 6-seat free-for-all keeps the whole prior', () => {
    const e = estimate(true, ffa(40, 6));
    expect(e.priorCapped).toBeUndefined();
    expect(e.thinEvidence).toMatchObject({ prior: 40 });
  });

  it('a 1v1 keeps the whole prior', () => {
    const e = estimate(true, { myIncome: 40 });
    expect(e.priorCapped).toBeUndefined();
    expect(e.thinEvidence).toMatchObject({ prior: 40 });
  });

  it('a prior under 1.5× the evidence is kept whole', () => {
    const e = estimate(true, ffa(22, 7));
    expect(e.priorCapped).toBeUndefined();
    expect(e.thinEvidence).toMatchObject({ prior: 22 });
  });

  it("the past winners' pace above the cap is capped too", () => {
    const prior: EnemyIncomePrior = { ...ffa(40, 7), winnerPace: { basis: 'format', afterTurn: 4, games: 5, ratio: 2 } };
    const e = estimate(true, prior);
    expect(e.priorCapped).toMatchObject({ figure: 23 });
    expect(e.thinEvidence!.upper).toBe(23);
    expect(e.thinEvidence!.pace).toBeUndefined();
  });

  it('well read, the lower of #783 halving and the cap works: a prior of 40 halves to 20, under the cap of 23', () => {
    const e = estimate(false, ffa(40, 7));
    expect(e.coverage!.share).toBeGreaterThanOrEqual(0.4);
    expect(e.priorHalved).toMatchObject({ figure: 20 });
    expect(e.priorCapped).toBeUndefined();
    expect(e.priorBlend).toMatchObject({ prior: 20 });
  });

  it('the plan says so', () => {
    const { g, at, tracks } = world(true);
    const plan = planTurn({
      graph: g,
      board: at(55),
      previousBoard: at(40),
      tracks,
      me: ME,
      income: 40,
      settings: STD,
      turn: 4,
      // The five others are out, no AI on their seats (#368): their share of the fog is A's.
      game: { players: [{ id: ME }, { id: A }, ...[30, 31, 32, 33, 34].map((id) => ({ id, state: 'Eliminated' }))], turn: 4, symmetricStart: true },
      options: { adapt: true },
    });
    expect(plan.warnings.join('\n')).toMatch(/Player 20's fog prior ~\d+ is capped to ~\d+ in a 7\+ seat FFA \(#731\): it is at least 1\.5× what the evidence gives \(~15\)/);
  });
});
