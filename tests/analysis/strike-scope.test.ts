// #829 item 6: the players and territories warapp_plan_turn's strike options and elimination route may not name — read
// the way the planner reads them. Synthetic map, made-up ids.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import type { PlanInput } from '../../src/analysis/planner.js';
import { strikeScope } from '../../src/analysis/strike-scope.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const ME = 10;
const FOE = 20;
const OTHER = 30;
const THIRD = 40;
const MATE = 50;

// A star: my 1 in the middle; 2 FOE's, 3 OTHER's, 4 THIRD's, 5 MATE's, 6 FOE's.
const MAP: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [
    { id: 1, name: 'T1', connectedTo: [2, 3, 4, 5, 6] },
    { id: 2, name: 'T2', connectedTo: [1] },
    { id: 3, name: 'T3', connectedTo: [1] },
    { id: 4, name: 'T4', connectedTo: [1] },
    { id: 5, name: 'T5', connectedTo: [1] },
    { id: 6, name: 'T6', connectedTo: [1] },
  ],
  bonuses: [],
  distributionModes: [],
};

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  graph: buildGraph(MAP),
  board: board([mine(1, 20), mine(2, 3, FOE), mine(3, 3, OTHER), mine(4, 3, THIRD), mine(5, 3, MATE), mine(6, 3, FOE)]),
  me: ME,
  income: 5,
  turn: 6,
  settings: { offensiveKillRate: 60, defensiveKillRate: 70 },
  game: { players: [{ id: ME, team: 1 }, { id: FOE, team: 2 }, { id: OTHER, team: 3 }, { id: THIRD, team: 4 }, { id: MATE, team: 1 }], turn: 6 },
  ...over,
  options: { adapt: true, ...over.options },
});

describe('strikeScope (#829 item 6)', () => {
  it('excludes players at peace, truce partners and avoided players, and the territories the plan must not attack (a free-for-all)', () => {
    const ffa = { players: [{ id: ME }, { id: FOE }, { id: OTHER }, { id: THIRD }, { id: MATE }], turn: 6 };
    const truce = { player: FOE, coveredMine: [1], coveredTheirs: [2], state: 'active' as const, trust: 'clear' as const };
    const card = { player: OTHER, coveredMine: [], coveredTheirs: [], state: 'active' as const, trust: 'clear' as const, enforced: true, card: 'Diplomacy' as const };
    const s = strikeScope(input({ game: ffa, relations: [truce, card], options: { avoid: { players: [THIRD], territories: [6] } } }));
    expect([...s.excluded]).toEqual([
      [FOE, 'truce'],
      [OTHER, 'at-peace'],
      [THIRD, 'avoided'],
    ]);
    // The truce covers 2 (not 6, avoided by itself); the Diplomacy card every one of OTHER's (3); THIRD's 4 as an avoided player's.
    expect([1, 2, 3, 4, 5, 6].filter(s.noTarget)).toEqual([2, 3, 4, 6]);
    expect(s.oneOpponent).toBe(false);
  });

  it('excludes nobody but teammates in a team game without relations or avoids, and reads a 1v1', () => {
    expect([...strikeScope(input()).excluded]).toEqual([[MATE, 'teammate']]);
    const oneVsOne = strikeScope(input({ board: board([mine(1, 20), mine(2, 3, FOE)]), game: { players: [{ id: ME }, { id: FOE }], turn: 6 } }));
    expect(oneVsOne.excluded.size).toBe(0);
    expect(oneVsOne.oneOpponent).toBe(true);
  });
});
