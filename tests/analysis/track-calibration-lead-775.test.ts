// #775: in a free-for-all, #568's track calibration is held back on an opponent I out-earn at least
// FFA_LEAD_INCOME_RATIO times over whose frontier is read from FFA_LEAD_MIN_COVERAGE or more: there the tracker
// reads it about right (16 finished FFAs: the raw tracked figure 1.00× the truth), and the lift read it 1.5×.
// Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { trackOpponents } from '../../src/analysis/opponents.js';
import {
  enemyDeployEstimates,
  FFA_LEAD_INCOME_RATIO,
  FFA_LEAD_MIN_COVERAGE,
  planTurn,
  trackCalibrationLeadGateFor,
  type PlannerSettings,
} from '../../src/analysis/planner.js';
import type { OutlookCalibration } from '../../src/analysis/outlook.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine } from './helpers.js';

const ME = 10;
const A = 20;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true, baseIncome: 10 };

/**
 * Mine: 1, 2, 4 (bonus 800 worth `myBonus`). Its: 5 and 6, beside my 4. The fog: 20, 21, 22 (bonus 900, +30), and
 * with `wide` 23 too, beside both of its territories, so less of its frontier is read.
 */
function world(myBonus: number, wide: boolean) {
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
    bonuses: [
      { id: 900, name: 'B900', value: 30, territoryIds: [20, 21, 22], bonusIds: [] },
      ...(myBonus ? [{ id: 800, name: 'B800', value: myBonus, territoryIds: [1, 2, 4], bonusIds: [] }] : []),
    ],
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

// Every band reads 0.4× (a factor of 0.4 ** 0.75 = 0.503 at the free-for-all's damping: 15 → 30).
const calibration: OutlookCalibration = { '25-50': { geoMean: 0.4, n: 20 }, '50-75': { geoMean: 0.4, n: 20 } };

function estimate(myBonus: number, wide: boolean, leadGate: boolean | undefined) {
  const { g, at, tracks } = world(myBonus, wide);
  const [e] = enemyDeployEstimates(g, at(55), ME, STD, at(40), tracks, undefined, {
    turn: 4,
    calibration,
    damping: 0.75,
    ...(leadGate !== undefined ? { leadGate } : {}),
  });
  return e!;
}

describe('#775: the FFA lift is held back on a well-seen opponent I out-earn', () => {
  it('the gate is a free-for-all\'s only, at 2× my income and 40% of its frontier', () => {
    expect(FFA_LEAD_INCOME_RATIO).toBe(2);
    expect(FFA_LEAD_MIN_COVERAGE).toBe(0.4);
    expect(trackCalibrationLeadGateFor('ffa')).toBe(true);
    expect(trackCalibrationLeadGateFor('team')).toBe(false);
    expect(trackCalibrationLeadGateFor('1v1')).toBe(false);
  });

  it('I earn 40 (≥ 2 × its tracked 15) with 2 of its 3 frontier territories read: no lift, and it says why', () => {
    const e = estimate(30, false, true);
    expect(e.coverage!.share).toBeGreaterThanOrEqual(0.4);
    expect(e.trackCalibration).toBeUndefined();
    expect(e.trackCalibrationHeld).toEqual({ raw: 15, band: '50-75', factor: expect.closeTo(0.503, 3), figure: 30, myIncome: 40, share: e.coverage!.share });
    expect(e).toMatchObject({ tracked: 15, estimate: 15 });
  });

  it('without the gate (team games, or the context does not set it) the lift stands as before', () => {
    expect(estimate(30, false, false)).toMatchObject({ tracked: 30, trackCalibration: { raw: 15, figure: 30 } });
    expect(estimate(30, false, undefined)).toMatchObject({ tracked: 30, trackCalibration: { raw: 15, figure: 30 } });
  });

  it('I trail it (my income 10 under 2 × 15): the lift stands', () => {
    const e = estimate(0, false, true);
    expect(e).toMatchObject({ tracked: 30, trackCalibration: { raw: 15, figure: 30 } });
    expect(e.trackCalibrationHeld).toBeUndefined();
  });

  it('I lead, but under 40% of its frontier is read: the lift stands', () => {
    const e = estimate(30, true, true);
    expect(e.coverage!.share).toBeLessThan(0.4);
    expect(e.trackCalibration).toMatchObject({ raw: 15, figure: 30 });
    expect(e.trackCalibrationHeld).toBeUndefined();
  });

  it('the plan warns that the lift was held back', () => {
    const { g, at, tracks } = world(30, false);
    const plan = planTurn({
      graph: g,
      board: at(55),
      previousBoard: at(40),
      tracks,
      me: ME,
      income: 40,
      settings: STD,
      turn: 4,
      game: {
        players: [{ id: ME }, { id: A }, { id: 30 }],
        turn: 4,
        symmetricStart: false,
        trackCalibration: calibration,
        trackCalibrationDamping: 0.75,
        trackCalibrationLeadGate: true,
      },
      options: { adapt: true },
    });
    expect(plan.warnings.join('\n')).toMatch(
      /Player 20's tracked income ~15 is not raised to ~30 \(#775\): I earn 40, at least 2× it, and \d+% of its frontier is read, where past free-for-alls' tracker read such an opponent about right\./,
    );
    expect(plan.warnings.join('\n')).not.toMatch(/Player 20's tracked income ~15 is raised/);
  });
});
