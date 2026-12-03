// #808 items 1 and 5: the structured plan's brief — card armies counted in what can be deployed this turn, and a hold
// the fog hides said as unknown in the views. Synthetic map; pure, no war.app traffic.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/analysis/graph.js';
import type { GameMap } from '../src/normalize.js';
import { strikeOptions } from '../src/analysis/strikes.js';
import { bonusHoldsView, borderHoldsView, briefOf, eliminationOf, freeCapturesView, strikesView, type BriefArgs } from '../src/tools/plan-brief.js';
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

describe('eliminationOf (#826)', () => {
  const base = (target: number, friends = new Set<number>()): { weakest: unknown; elimination?: unknown } =>
    eliminationOf({
      graph: buildGraph(MAP),
      board: board([mine(1, 3), mine(2, 3), mine(3, 12, FOE), neutral(4, 2)]),
      me: ME,
      friends,
      income: 4,
      estimates: [],
      settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
      target,
    });
  it('says my own id or a teammate\'s is no target, not out of view', () => {
    expect(base(ME).elimination).toEqual({ player: ME, notTarget: 'me', reason: expect.any(String) });
    expect(base(FOE, new Set([FOE])).elimination).toEqual({ player: FOE, notTarget: 'teammate', reason: expect.any(String) });
  });
  it('still says a player with nothing in view is out of view, and routes an opponent in view', () => {
    expect(base(99).elimination).toEqual({ player: 99, inView: false });
    expect(base(FOE).elimination).toMatchObject({ player: FOE, territories: 1 });
  });
});

describe('the capture and strike views name what a row exposes and breaks', () => {
  // 1 (mine, 10) ─ 2 (neutral, 2) ─ 3 (the foe's 1), 3 alone in bonuses 200 (+2) and 300 (+3).
  const LINE: GameMap = {
    id: 2,
    name: 'Line',
    territories: [
      { id: 1, name: 'T1', connectedTo: [2] },
      { id: 2, name: 'T2', connectedTo: [1, 3] },
      { id: 3, name: 'T3', connectedTo: [2] },
    ],
    bonuses: [
      { id: 300, name: 'B300', value: 3, territoryIds: [3], bonusIds: [] },
      { id: 200, name: 'B200', value: 2, territoryIds: [3], bonusIds: [] },
    ],
    distributionModes: [],
  };
  it('a free capture beside the foe names the territory and player it newly borders', () => {
    const b = briefOf(args({ graph: buildGraph(LINE), map: LINE, board: board([mine(1, 10), neutral(2, 2), mine(3, 1, FOE)]), estimates: [] }));
    const row = freeCapturesView(b.captures, LINE).freeCaptures.find((r) => r.territory.id === 2)!;
    expect(row.exposes).toEqual([{ territory: { id: 3, name: 'T3' }, player: FOE }]);
  });
  it('a strike lists every bonus it breaks, by id, with names', () => {
    const settings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
    const rows = strikeOptions({ graph: buildGraph(LINE), board: board([mine(1, 10), mine(2, 6), mine(3, 1, FOE)]), me: ME, income: 5, estimateOf: () => 1, settings });
    expect(rows[0]).toMatchObject({ territory: 3, breaks: [{ bonus: 200, value: 2 }, { bonus: 300, value: 3 }], incomeDenied: 5 });
    expect(strikesView(rows, LINE).strikes[0]!.breaks).toEqual([
      { id: 200, name: 'B200', value: 2 },
      { id: 300, name: 'B300', value: 3 },
    ]);
  });
});
