// #808 items 1 and 5: the structured plan's brief — card armies counted in what can be deployed this turn, and a hold
// the fog hides said as unknown in the views. Synthetic map; pure, no war.app traffic.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/analysis/graph.js';
import type { GameMap } from '../src/normalize.js';
import { bonusHoldsView, borderHoldsView, briefOf, type BriefArgs } from '../src/tools/plan-brief.js';
import { board, fogged, mine, neutral } from './analysis/helpers.js';

const ME = 10;
const FOE = 20;
// 1 ─ 2 ─ 3     bonus 300 (+3) = {1, 2}, mine; 3 the foe's stack of 12. 4 beside 1.
// └ 4
const MAP: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [
    { id: 1, name: 'T1', connectedTo: [2, 4] },
    { id: 2, name: 'T2', connectedTo: [1, 3] },
    { id: 3, name: 'T3', connectedTo: [2] },
    { id: 4, name: 'T4', connectedTo: [1] },
  ],
  bonuses: [{ id: 300, name: 'B300', value: 3, territoryIds: [1, 2], bonusIds: [] }],
  distributionModes: [],
};

const args = (over: Partial<BriefArgs> = {}): BriefArgs => ({
  graph: buildGraph(MAP),
  map: MAP,
  board: board([mine(1, 3), mine(2, 3), mine(3, 12, FOE), neutral(4, 2)]),
  me: ME,
  friends: new Set(),
  income: 4,
  nextIncome: 4,
  estimates: [],
  settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
  deploys: [],
  moves: [],
  completing: [],
  ...over,
});

describe('briefOf (#808 item 5)', () => {
  it("counts the Reinforcement card armies played this turn in what a hold or a capture can draw on", () => {
    // T3's 11 attack T2: 8 hold it, 5 short — above an income of 4, within 4 + a 5-army card.
    const without = briefOf(args());
    expect(without.borders[0]).toMatchObject({ territory: 2, shortVsDeploy: 5, holdable: false });
    expect(without.bonuses[0]).toMatchObject({ bonus: 300, cost: 5, income: 4, holdable: false });
    const withCard = briefOf(args({ cardArmies: 5 }));
    expect(withCard.borders[0]).toMatchObject({ territory: 2, shortVsDeploy: 5, holdable: true });
    expect(withCard.bonuses[0]).toMatchObject({ bonus: 300, cost: 5, income: 9, holdable: true });
    // T4's 6 neutrals need 10: T1 moves 2, so 8 more — above 4, within 9.
    const six = board([mine(1, 3), mine(2, 3), mine(3, 12, FOE), neutral(4, 6)]);
    expect(briefOf(args({ board: six })).captures).toEqual([]);
    expect(briefOf(args({ board: six, cardArmies: 5 })).captures).toEqual([expect.objectContaining({ territory: 4, from: 1, movable: 2, deploy: 8 })]);
  });
});

describe('the brief views say an unknown hold (#808 item 1)', () => {
  it('carries unknown and holdable: null into the named rows', () => {
    const b = briefOf(args({ board: board([mine(1, 3), mine(2, 3), fogged(3), neutral(4, 2)]) }));
    const borders = borderHoldsView(b.borders, MAP).borders;
    expect(borders).toEqual([
      expect.objectContaining({ territory: { id: 2, name: 'T2' }, opponent: null, holdable: null, unknown: { reason: 'armies hidden', territories: [{ id: 3, name: 'T3' }] } }),
    ]);
    const [bonus] = bonusHoldsView(b.bonuses, MAP);
    expect(bonus).toMatchObject({ holdable: null, unknown: { reason: 'armies hidden', territories: [{ id: 3, name: 'T3' }] } });
    expect(bonus!.borders).toEqual([{ territory: { id: 2, name: 'T2' }, opponent: null, short: 0, unknown: true }]);
  });
});
