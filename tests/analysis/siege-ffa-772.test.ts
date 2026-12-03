// #772: a siege on one of two FFA opponents, not yet ready (my income 1.67× the target's, under the
// 1.8× trigger), planned no attack on its target: every territory of the target outside a fully
// visible bonus was held back as a no-target, and the lead lever was off under an explicit goal, so
// the captures and strikes went to the other player. A siege presses its target. Every map, id and
// name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlanOptions, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const ME = 10;
const TARGET = 20;
const OTHER = 30;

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
const ownerOf = (t: number) => (t >= 30 ? OTHER : t >= 20 ? TARGET : ME);

// My T1 (60) faces the target's T21 and T22 (3 each); my T2 (40) faces the other player's T31 and T32
// (3 each). Behind them, the target's T23 and the other's T33. No bonus of either opponent is fully in
// view, so the siege has no break to fund. T22 completes my +4 bonus B901 (T1, T3, T22).
const g = buildGraph(
  makeMap(
    [1, 2, 3, 21, 22, 23, 31, 32, 33],
    [
      [1, 2],
      [1, 3],
      [1, 21],
      [1, 22],
      [21, 23],
      [22, 23],
      [2, 31],
      [2, 32],
      [31, 33],
      [32, 33],
    ],
    [[901, 4, [1, 3, 22]]],
  ),
);
const input = (options: PlanOptions): PlanInput => ({
  graph: g,
  board: board([
    mine(1, 60),
    mine(2, 40),
    mine(3, 2),
    enemy(21, 3, TARGET),
    enemy(22, 3, TARGET),
    enemy(23, 8, TARGET),
    enemy(31, 3, OTHER),
    enemy(32, 3, OTHER),
    enemy(33, 8, OTHER),
  ]),
  me: ME,
  income: 20,
  settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
  game: { players: [{ id: ME }, { id: TARGET }, { id: OTHER }], turn: 28 },
  // Each opponent deploys 12: my 20 is 1.67× the target's, under the siege's 1.8× trigger.
  options: { adapt: true, sureStrikes: false, enemyDeploy: 12, ...options },
});

describe('#772: a siege not yet ready presses its target', () => {
  const siege = planTurn(input({ goal: 'siege', siegeTarget: TARGET }));
  const plain = planTurn(input({}));

  it('reads the siege as held (1.67×, under the trigger)', () => {
    expect(siege.siege).toMatchObject({ target: TARGET, ready: false, ratio: 1.67 });
  });

  it('attacks the target: the completion and the other territory beside my stack, as the default plan does', () => {
    const hit = attacks(siege).filter((m) => ownerOf(m.to) === TARGET).map((m) => m.to).sort();
    expect(hit).toEqual([21, 22]);
    expect(attacks(plain).filter((m) => ownerOf(m.to) === TARGET).map((m) => m.to).sort()).toEqual([21, 22]);
    expect(siege.rationale.join('\n')).not.toMatch(/the siege holds the assault/);
    expect(siege.rationale.join('\n')).toMatch(/still presses it \(#772\)/);
  });

  it('the lead lever runs under the siege too (#167, #774)', () => {
    expect(siege.rationale.join('\n')).toMatch(/FFA army lead/);
  });

  it('attacks the other player no more than the default plan does', () => {
    const other = (p: TurnPlan) => attacks(p).filter((m) => ownerOf(m.to) === OTHER);
    for (const m of other(siege)) expect(other(plain).some((d) => d.to === m.to && d.armies >= m.armies)).toBe(true);
  });
});

// My T2 (20) faces the other player's T24 (2) and the target's T25 (2); my T1 (40) stands behind it.
// The default plan takes only the other player's T24; the siege takes its target's T25 as well.
describe("#772: a siege takes its target's territory where the default plan does not", () => {
  const g2 = buildGraph(
    makeMap(
      [1, 2, 3, 24, 25, 34, 35],
      [
        [1, 2],
        [1, 3],
        [2, 24],
        [2, 25],
        [24, 34],
        [25, 35],
      ],
      [],
    ),
  );
  const input2 = (options: PlanOptions): PlanInput => ({
    graph: g2,
    board: board([mine(1, 40), mine(2, 20), mine(3, 1), enemy(24, 2, OTHER), enemy(25, 2, TARGET), enemy(34, 1, OTHER), enemy(35, 1, TARGET)]),
    me: ME,
    income: 0,
    settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
    game: { players: [{ id: ME }, { id: TARGET }, { id: OTHER }], turn: 28 },
    options: { adapt: true, sureStrikes: false, enemyDeploy: 3, ...options },
  });
  const to = (p: TurnPlan) => attacks(p).map((m) => m.to).sort();

  it('attacks the target', () => {
    expect(to(planTurn(input2({})))).toEqual([24]);
    expect(to(planTurn(input2({ goal: 'siege', siegeTarget: TARGET })))).toEqual([24, 25]);
  });
});
