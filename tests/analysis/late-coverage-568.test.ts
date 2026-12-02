// #568 step 2 (DRAFT, owner approval pending): a free-for-all opponent's final income estimate, on turns 11+ while
// its tracked figure was read from 25–50% of its frontier and the figure sits on the fog prior's side (source
// `prior`), is raised by LATE_COVERAGE_CORRECTIONS' factor — never above what it could earn, never lowered, the
// Reinforcement card left on top. 1v1, team games, turns 1–10 and every other band are unchanged.
// Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { estimateStages } from '../../src/decision-log.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { trackOpponents } from '../../src/analysis/opponents.js';
import { applyLateCoverage } from '../../src/analysis/plan/estimates.js';
import { LATE_COVERAGE_CORRECTIONS, lateCoverageFactor } from '../../src/analysis/planner-settings.js';
import { planEnemyEstimates, planTurn, type EnemyDeployEstimate, type PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine } from './helpers.js';

const at = { format: 'ffa' as const, turn: 11, coverage: 0.3, source: 'prior' };

describe('lateCoverageFactor', () => {
  it('one cell: a free-for-all, turns 11+, 25–50% coverage, the estimate on the prior', () => {
    expect(LATE_COVERAGE_CORRECTIONS).toHaveLength(1);
    expect(LATE_COVERAGE_CORRECTIONS[0]).toMatchObject({ format: 'ffa', fromTurn: 11, band: '25-50', source: 'prior', factor: 1.38 });
    expect(lateCoverageFactor(at)).toBe(1.38);
    expect(lateCoverageFactor({ ...at, turn: 30, coverage: 0.25 })).toBe(1.38);
    expect(lateCoverageFactor({ ...at, coverage: 0.499 })).toBe(1.38);
  });

  it('none in a 1v1, a team game, turns 1–10, another band, or another source', () => {
    expect(lateCoverageFactor({ ...at, format: '1v1' })).toBeNull();
    expect(lateCoverageFactor({ ...at, format: 'team' })).toBeNull();
    expect(lateCoverageFactor({ ...at, format: null })).toBeNull();
    expect(lateCoverageFactor({ ...at, turn: 10 })).toBeNull();
    expect(lateCoverageFactor({ ...at, turn: null })).toBeNull();
    expect(lateCoverageFactor({ ...at, coverage: 0.24 })).toBeNull();
    expect(lateCoverageFactor({ ...at, coverage: 0.5 })).toBeNull();
    expect(lateCoverageFactor({ ...at, coverage: null })).toBeNull();
    expect(lateCoverageFactor({ ...at, source: 'tracked' })).toBeNull();
    expect(lateCoverageFactor({ ...at, source: 'visible' })).toBeNull();
  });
});

/** An estimate as applyLateCoverage reads it: the figure, its card, what it could earn, its coverage and source. */
const est = (estimate: number, extra: Partial<EnemyDeployEstimate> = {}): EnemyDeployEstimate =>
  ({
    playerId: 20,
    estimate,
    couldEarn: 1000,
    card: null,
    coverage: { read: 3, frontier: 10, share: 0.3 },
    source: 'prior',
    ...extra,
  }) as EnemyDeployEstimate;

describe('applyLateCoverage', () => {
  const ctx = { format: 'ffa' as const, turn: 11 };

  it('raises the income by the factor, rounded, and keeps the figure it replaced', () => {
    const [e] = applyLateCoverage([est(50)], ctx);
    expect(e).toMatchObject({ estimate: 69, lateCoverage: { was: 50, factor: 1.38, figure: 69, band: '25-50', n: 23 } });
  });

  it('the Reinforcement card stays on top, uncorrected', () => {
    const [e] = applyLateCoverage([est(55, { card: { armies: 5, due: 3 } })], ctx);
    expect(e).toMatchObject({ estimate: 74, lateCoverage: { was: 50, figure: 69 } });
  });

  it('never above what it could earn, and never lowered', () => {
    expect(applyLateCoverage([est(50, { couldEarn: 60 })], ctx)[0]).toMatchObject({ estimate: 60, lateCoverage: { was: 50, figure: 60 } });
    const capped = applyLateCoverage([est(50, { couldEarn: 40 })], ctx)[0]!;
    expect(capped.estimate).toBe(50);
    expect(capped.lateCoverage).toBeUndefined();
  });

  it('leaves every other estimate alone, the same objects', () => {
    const others = [
      est(50, { source: 'tracked' }),
      est(50, { coverage: { read: 6, frontier: 10, share: 0.6 } as never }),
      est(50, { coverage: null }),
    ];
    expect(applyLateCoverage(others, ctx)).toEqual(others);
    const one = [est(50)];
    expect(applyLateCoverage(one, { format: '1v1', turn: 11 })).toBe(one);
    expect(applyLateCoverage(one, { format: 'team', turn: 11 })).toBe(one);
    expect(applyLateCoverage(one, { format: 'ffa', turn: 10 })).toBe(one);
    expect(applyLateCoverage(one, { format: null, turn: 11 })).toBe(one);
  });
});

// A board where opponent A's estimate is the thin-evidence figure toward the fog prior (source `prior`), read
// from a quarter of its frontier; a third player B keeps it a free-for-all.
const ME = 10;
const A = 20;
const B = 30;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true, baseIncome: 5 };
const map: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [1, 2, 4, 5, 20, 21, 22, 40, 41].map((id) => {
    const edges: [number, number][] = [[1, 2], [2, 4], [4, 5], [5, 20], [5, 21], [5, 22], [20, 21], [21, 22], [1, 40], [40, 41], [22, 41]];
    return { id, name: `T${id}`, connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)) };
  }),
  bonuses: [
    { id: 900, name: 'B900', value: 60, territoryIds: [20, 21, 22], bonusIds: [] },
    { id: 901, name: 'B901', value: 60, territoryIds: [40, 41], bonusIds: [] },
  ],
  distributionModes: [],
};
const g = buildGraph(map);
const player = (playerId: number) => (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });
const boardAt = (a5: number): BoardState => board([mine(1, 40), mine(2, 3), mine(4, 40), player(A)(5, a5), fogged(20), fogged(21), fogged(22), player(B)(40, 5), fogged(41)]);
const turns = [10, 25, 40, 55];
const tracks = trackOpponents(g, turns.map((a5, i) => ({ turn: 8 + i, board: boardAt(a5) })), ME, STD);
const game = (turn: number, players = [{ id: ME }, { id: A }, { id: B }]) => ({ players, turn, symmetricStart: true });
const estimatesAt = (turn: number, players?: { id: number; team?: number }[]) =>
  planEnemyEstimates({ graph: g, board: boardAt(55), previousBoard: boardAt(40), tracks, me: ME, income: 60, settings: STD, game: game(turn, players), turn }).estimates.find(
    (e) => e.playerId === A,
  )!;

describe('the planner\'s estimate, late at partial coverage', () => {
  it('a free-for-all opponent on the prior at 25–50% coverage, turn 11: raised', () => {
    const before = estimatesAt(10);
    expect(before).toMatchObject({ source: 'prior' });
    expect(before.coverage?.share).toBeGreaterThanOrEqual(0.25);
    expect(before.coverage?.share).toBeLessThan(0.5);
    expect(before.lateCoverage).toBeUndefined();
    const after = estimatesAt(11);
    expect(after.lateCoverage).toMatchObject({ factor: 1.38 });
    expect(after.estimate).toBe(Math.min(after.couldEarn, Math.round(after.lateCoverage!.was * 1.38)) + (after.card?.armies ?? 0));
    expect(after.estimate).toBeGreaterThan(before.estimate);
  });

  it('the same board in a team game is unchanged', () => {
    const team = estimatesAt(11, [{ id: ME, team: 0 }, { id: A, team: 1 }, { id: B, team: 0 }]);
    expect(team.lateCoverage).toBeUndefined();
  });

  it('the decision log keeps the corrected figure as its own stage, `late`, only when it applied', () => {
    expect(estimateStages(estimatesAt(11))).toMatchObject({ late: estimatesAt(11).lateCoverage!.figure });
    expect(estimateStages(estimatesAt(10))).not.toHaveProperty('late');
  });

  it('the plan warns with both figures', () => {
    const plan = planTurn({ graph: g, board: boardAt(55), previousBoard: boardAt(40), tracks, me: ME, income: 60, settings: STD, turn: 11, game: game(11), options: { adapt: true } });
    const e = estimatesAt(11);
    expect(plan.warnings.join('\n')).toContain(
      `Player ${A}'s income estimate ~${e.lateCoverage!.was} is raised to ~${e.lateCoverage!.figure} (#568, draft): past free-for-alls read 0.55× the true income on turns 11+ at 25-50 frontier coverage when the estimate stood on the fog prior (23 samples, 7 games), so it is multiplied by 1.38.`,
    );
  });
});
