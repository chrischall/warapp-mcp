// #773: in a free-for-all, #420/#603 sized only an opponent's single most valuable border of mine for its
// whole deploy and each of its other borders at the stacks beside it alone — a border beside a guard-only
// stack read no threat at all. Two opponents spreading small deploys over their fronts then took a thin
// bonus border of mine every turn. The planner now uses one model on both sides (#774's lead attacks): the
// opponent deploys once, shared over its territories beside mine, so each other border holds against its
// stacks plus that share. A 1v1 keeps #603's stacks alone. Every map, id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { trackOpponents, type TurnBoard } from '../../src/analysis/opponents.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const ME = 10;
const FOE = 20;
const OTHER = 30;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

function makeMap(ids: number[], edges: [number, number][], bonuses: [number, number, number[]][]): GameMap {
  return {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}
const enemy = (territoryId: number, armies: number, playerId = FOE): TerritoryState => ({
  territoryId,
  owner: { kind: 'player', playerId },
  armies,
});

// My +4 bonus B901 {1, 2, 3}: T1 faces player 20's T4, T2 its T5, T3 its T6. Its T7 lies behind them
// (its +4 bonus B902 {4, 5, 6, 7}); player 30's T8 lies behind T7, beside no land of mine.
const g = buildGraph(
  makeMap(
    [1, 2, 3, 4, 5, 6, 7, 8],
    [[1, 2], [2, 3], [1, 4], [2, 5], [3, 6], [4, 7], [5, 7], [6, 7], [7, 8]],
    [[901, 4, [1, 2, 3]], [902, 4, [4, 5, 6, 7]]],
  ),
);
const turn = (t: number, four: number, eight = OTHER): TurnBoard => ({
  turn: t,
  board: board([mine(1, 6), mine(2, 2), mine(3, 2), enemy(4, four), enemy(5, 2), enemy(6, 2), enemy(7, 1), enemy(8, 3, eight)]),
});
// (In the 1v1 below T8 is player 20's.) Its stack on T4 grew 3 → 4 → 5: a top-up seen, so #420 sizes one border only.
const tracks = trackOpponents(g, [turn(1, 3), turn(2, 4), turn(3, 5)], ME, STD);
const input = (players: number[], experiments?: string[]): PlanInput => ({
  graph: g,
  board: turn(4, 5, players.includes(OTHER) ? OTHER : FOE).board,
  me: ME,
  income: 12,
  settings: STD,
  turn: 4,
  tracks,
  game: { players: players.map((id) => ({ id })), turn: 4 },
  ...(experiments ? { options: { experiments } } : {}),
});
const why = (p: TurnPlan) => p.rationale.join('\n');
const deployOn = (p: TurnPlan, t: number) => p.deploys.filter((d) => d.territoryId === t).reduce((n, d) => n + d.armies, 0);

describe('#773: an FFA opponent\'s other borders hold against its shared deploy', () => {
  it('T2 and T3 are sized for its share of the deploy (spread over its 3 territories beside mine), and held', () => {
    const p = planTurn(input([ME, FOE, OTHER]));
    const line = p.rationale.find((r) => r.includes('(#420)') && r.includes('most valuable border'));
    expect(line).toBeDefined();
    expect(line).toContain('T1 (#1)');
    expect(line).toMatch(/T2 \(#2\), T3 \(#3\) are sized at its stacks beside them plus its ~3 share of its ~9 deploy \(if it spreads it over its 3 territories beside mine, #773\)/);
    // 1 movable + its share takes 2 armies: each needs one more.
    expect(deployOn(p, 2)).toBeGreaterThan(0);
    expect(deployOn(p, 3)).toBeGreaterThan(0);
    expect(why(p)).not.toMatch(/stacks beside them alone/);
  });

  it('a 1v1 keeps #603: the other borders at the stacks beside them alone', () => {
    const p = planTurn(input([ME, FOE]));
    expect(why(p)).toMatch(/T2 \(#2\), T3 \(#3\) are sized at its stacks beside them alone/);
    expect(deployOn(p, 2)).toBe(0);
    expect(deployOn(p, 3)).toBe(0);
  });

  it('the research switch legacy-alone restores #603 in a free-for-all', () => {
    const p = planTurn(input([ME, FOE, OTHER], ['legacy-alone']));
    expect(why(p)).toMatch(/T2 \(#2\), T3 \(#3\) are sized at its stacks beside them alone/);
  });
});
