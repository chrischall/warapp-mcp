// A game's base income below 5 (MinimumArmyBonus 1, 2 or 4) is what every opponent earns with no bonus: war.app's
// own end-of-game stats show such players deploying 1 a turn in a base-1 game, so the estimate's floor is the
// game's base, not 5 (#731 follow-up: 54 trailer samples in two such FFAs read ~5× their true income).
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { enemyDeployEstimates, type PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const ME = 10;
const ENEMY = 20;

const EDGES: [number, number][] = [
  [1, 2],
  [2, 3],
  [3, 4],
];
const map: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [1, 2, 3, 4].map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: EDGES.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
  })),
  bonuses: [{ id: 1, name: 'B1', value: 3, territoryIds: [1, 2], bonusIds: [] }],
  distributionModes: [],
};
const g = buildGraph(map);
const enemy = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: ENEMY }, armies });
const settings = (baseIncome?: number): PlannerSettings => ({
  offensiveKillRate: 60,
  defensiveKillRate: 70,
  oneArmyStandsGuard: true,
  ...(baseIncome === undefined ? {} : { baseIncome }),
});
// The enemy holds T3 and T4 (no bonus); I hold T1 and T2.
const b = board([mine(1, 5, ME), mine(2, 5, ME), enemy(3, 4), enemy(4, 4)]);
const estimateOf = (s: PlannerSettings) => enemyDeployEstimates(g, b, ME, s).find((e) => e.playerId === ENEMY)!.estimate;

describe('an opponent with no bonus earns the game base income (#731 follow-up)', () => {
  it('reads base 1 as 1, not 5', () => {
    expect(estimateOf(settings(1))).toBe(1);
  });
  it('reads base 2 as 2', () => {
    expect(estimateOf(settings(2))).toBe(2);
  });
  it('keeps the default 5 when the base is unread', () => {
    expect(estimateOf(settings())).toBe(5);
  });
  it('reads base 0 as 0 with no bonus, and adds a visible bonus on top', () => {
    expect(estimateOf(settings(0))).toBe(0);
    // The enemy holds bonus B1 (+3, T1 and T2) in full; I hold T3 beside it.
    const held = board([enemy(1, 4), enemy(2, 4), mine(3, 5, ME), mine(4, 5, ME)]);
    expect(enemyDeployEstimates(g, held, ME, settings(0)).find((e) => e.playerId === ENEMY)!.estimate).toBe(3);
  });
  it('keeps a base above 5 as before', () => {
    expect(estimateOf(settings(8))).toBe(8);
  });
});
