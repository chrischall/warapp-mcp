// #774: with a big FFA army lead, the lead strikes and lead steps were each sized for the owner's
// WHOLE deploy landing on that one territory, so one stack beside three weak territories of one
// player could fund a single strike. The owner deploys its income once: under the lead lever each
// target is sized for its share of that deploy (the deploy ÷ its territories beside mine). Every
// map, id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const ME = 10;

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
const enemy = (territoryId: number, armies: number, playerId: number): TerritoryState => ({
  territoryId,
  owner: { kind: 'player', playerId },
  armies,
});
const attacks = (p: TurnPlan) => p.moves.filter((m) => m.kind === 'attack');
const why = (p: TurnPlan) => p.rationale.join('\n');

// My stack on T1 faces player 20's T11, T12 and T13 (3 armies each). Player 20 also holds T14
// behind T11; player 30 holds T15 behind that. Player 20's deploy is set at 24.
const g = buildGraph(
  makeMap(
    [1, 2, 11, 12, 13, 14, 15],
    [
      [1, 2],
      [1, 11],
      [1, 12],
      [1, 13],
      [11, 14],
      [14, 15],
    ],
    [[901, 2, [1, 2]]],
  ),
);
const input = (stack: number): PlanInput => ({
  graph: g,
  board: board([mine(1, stack), mine(2, 1), enemy(11, 3, 20), enemy(12, 3, 20), enemy(13, 3, 20), enemy(14, 3, 20), enemy(15, 3, 30)]),
  me: ME,
  income: 10,
  settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
  game: { players: [{ id: ME }, { id: 20 }, { id: 30 }], turn: 12 },
  options: { adapt: true, sureStrikes: false, enemyDeploy: 24 },
});

describe('#774: lead strikes share the owner\'s one deploy', () => {
  it('sizes each lead strike for its share of the owner\'s deploy, so one stack strikes all three', () => {
    const p = planTurn(input(80));
    expect(why(p)).toMatch(/FFA army lead/);
    const hit = attacks(p).filter((m) => [11, 12, 13].includes(m.to));
    expect(hit.map((m) => m.to).sort()).toEqual([11, 12, 13]);
    expect(why(p)).toMatch(/its ~8 share of its ~24 deploy \(split over its 3 territories beside mine\)/);
  });
});
