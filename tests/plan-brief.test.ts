// #808 items 1 and 5: the structured plan's brief — card armies counted in what can be deployed this turn, and a hold
// the fog hides said as unknown in the views. Synthetic map; pure, no war.app traffic.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/analysis/graph.js';
import type { GameMap } from '../src/normalize.js';
import { strikeOptions } from '../src/analysis/strikes.js';
import { bonusHoldsView, borderHoldsView, briefOf, eliminationOf, freeCapturesView, strikesView, type BriefArgs } from '../src/tools/plan-brief.js';
import type { StrikeScope } from '../src/analysis/strike-scope.js';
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
  const base = (target: number | undefined, friends = new Set<number>(), scope?: StrikeScope): { weakest: unknown; elimination?: unknown } =>
    eliminationOf({
      graph: buildGraph(MAP),
      board: board([mine(1, 3), mine(2, 3), mine(3, 12, FOE), neutral(4, 2)]),
      me: ME,
      friends,
      income: 4,
      estimates: [],
      settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
      target,
      ...(scope ? { scope } : {}),
    });
  it('says my own id or a teammate\'s is no target, not out of view', () => {
    expect(base(ME).elimination).toEqual({ player: ME, notTarget: 'me', reason: expect.any(String) });
    expect(base(FOE, new Set([FOE])).elimination).toEqual({ player: FOE, notTarget: 'teammate', reason: expect.any(String) });
  });
  it('still says a player with nothing in view is out of view, and routes an opponent in view', () => {
    expect(base(99).elimination).toEqual({ player: 99, inView: false });
    expect(base(FOE).elimination).toMatchObject({ player: FOE, territories: 1, reliable: true });
  });
  it('never routes a truce partner, a player at peace or an avoided one, and names why (#829 item 6)', () => {
    for (const why of ['truce', 'at-peace', 'avoided'] as const) {
      const scope: StrikeScope = { excluded: new Map([[FOE, why]]), noTarget: () => false, oneOpponent: false };
      expect(base(FOE, new Set(), scope).elimination).toEqual({ player: FOE, notTarget: why, reason: expect.stringContaining('no elimination route') });
    }
  });
  it('blocks a route through a territory the plan must not attack: no first step, not reliable (#829 item 6)', () => {
    const scope: StrikeScope = { excluded: new Map(), noTarget: (t) => t === 3, oneOpponent: false };
    const e = base(FOE, new Set(), scope).elimination as Record<string, unknown>;
    expect(e).toMatchObject({ player: FOE, blocked: [3], reliable: false, firstStep: [] });
  });
});

describe('briefOf leaves out what the plan would not attack (#829 item 6)', () => {
  const settings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
  // 1 (mine, 30) beside the foe's 3 (12) via 2 (mine): T2 ─ T3.
  const rich = () => args({ board: board([mine(1, 3), mine(2, 30), mine(3, 12, FOE), neutral(4, 2)]), income: 20, estimates: [], settings });
  it('lists the strike without a scope, and drops it for an excluded owner or a no-target territory', () => {
    expect(briefOf(rich()).strikes.map((r) => r.territory)).toEqual([3]);
    const partner: StrikeScope = { excluded: new Map([[FOE, 'truce']]), noTarget: () => false, oneOpponent: false };
    expect(briefOf({ ...rich(), scope: partner }).strikes).toEqual([]);
    const covered: StrikeScope = { excluded: new Map(), noTarget: (t) => t === 3, oneOpponent: false };
    expect(briefOf({ ...rich(), scope: covered }).strikes).toEqual([]);
  });
  it('sizes a 1v1 strike against the whole deploy and says so in the view (#829 item 8)', () => {
    const oneVsOne: StrikeScope = { excluded: new Map(), noTarget: () => false, oneOpponent: true };
    const rows = briefOf({ ...rich(), scope: oneVsOne }).strikes;
    expect(strikesView(rows, MAP).strikes[0]).toMatchObject({ wholeDeploy: true, sure: true });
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
  it('#842 item 3: a strike reads `sure` only when a source already reaches the reinforced need; else it names the deploy that makes it sure', () => {
    const settings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
    const at = (stack: number) =>
      strikeOptions({ graph: buildGraph(LINE), board: board([neutral(1, 2), mine(2, stack), mine(3, 1, FOE)]), me: ME, income: 5, estimateOf: () => 2, settings });
    // 2 movable against 1 + a deploy of 2: the reinforced need is beyond the stack, within the income.
    const short = at(3)[0]!;
    expect(short.sure).toBe(true);
    const lacking = short.sources[0]!.shortIfReinforced!;
    expect(lacking).toBeGreaterThan(0);
    const v = strikesView([short], LINE).strikes[0]!;
    expect(v.sure).toBe(false);
    expect(v.sureWithDeploy).toBe(lacking);
    // A stack that already reaches it: sure, nothing to add.
    const big = strikesView(at(12), LINE).strikes[0]!;
    expect(big.sure).toBe(true);
    expect(big).not.toHaveProperty('sureWithDeploy');
  });
});

describe('#844 item 7: sureWithDeploy is capped at what can be deployed there', () => {
  // 1 ─ 2 ─ 3   bonus 300 (+3) = {1}. I hold 1 and 2; the foe's 1 on 3, beside 2 only.
  const POOLED: GameMap = {
    id: 2,
    name: 'Pooled',
    territories: [
      { id: 1, name: 'T1', connectedTo: [2] },
      { id: 2, name: 'T2', connectedTo: [1, 3] },
      { id: 3, name: 'T3', connectedTo: [2] },
    ],
    bonuses: [{ id: 300, name: 'B300', value: 3, territoryIds: [1], bonusIds: [] }],
    distributionModes: [],
  };
  const estimate = { playerId: FOE, estimate: 2 } as unknown as BriefArgs['estimates'][number];
  const pooled = (over: Partial<BriefArgs>) =>
    args({ graph: buildGraph(POOLED), map: POOLED, board: board([mine(1, 1), mine(2, 3), mine(3, 1, FOE)]), estimates: [estimate], ...over });
  const strike = (a: BriefArgs) => {
    const b = briefOf(a);
    return strikesView(b.strikes, POOLED, undefined, b.deployable).strikes.find((s) => s.territory.id === 3)!;
  };
  it('within the income it names the deploy', () => {
    // 1 + a share of 2 = 3 defenders need 5: T2 moves 2, so 3 short — within an income of 4.
    expect(strike(pooled({ income: 4 }))).toMatchObject({ sure: false, sureWithDeploy: 3 });
  });
  it('above the income it is not offered, and says the deploy is more than can land there', () => {
    const s = strike(pooled({ income: 2 }));
    expect(s.sure).toBe(false);
    expect(s).not.toHaveProperty('sureWithDeploy');
    expect(s).toMatchObject({ sureBeyondDeploy: 3 });
  });
  it('under Local Deployment only the free income reaches a source outside the held bonuses', () => {
    // Income 4 = +3 bonus 300's own (T1 only) + 1 anywhere: 1 can land on T2.
    const s = strike(pooled({ income: 4, localDeployments: true }));
    expect(s).not.toHaveProperty('sureWithDeploy');
    expect(s).toMatchObject({ sure: false, sureBeyondDeploy: 3 });
    // A card's armies go anywhere: 1 + 2 = 3 reaches it.
    expect(strike(pooled({ income: 4, cardArmies: 2, localDeployments: true }))).toMatchObject({ sureWithDeploy: 3 });
  });
});

describe('#849 item 7: a converging pair can receive no more than its best source can under Local Deployment', () => {
  // 1 ─ 3 ─ 2   bonus 100 (+3) = {1}, bonus 200 (+3) = {2}; both mine; 3 the foe's, between them. Income 7: 1 anywhere.
  const SPLIT: GameMap = {
    id: 3,
    name: 'Split',
    territories: [
      { id: 1, name: 'T1', connectedTo: [3] },
      { id: 2, name: 'T2', connectedTo: [3] },
      { id: 3, name: 'T3', connectedTo: [1, 2] },
    ],
    bonuses: [
      { id: 100, name: 'B100', value: 3, territoryIds: [1], bonusIds: [] },
      { id: 200, name: 'B200', value: 3, territoryIds: [2], bonusIds: [] },
    ],
    distributionModes: [],
  };
  const brief = (localDeployments: boolean) =>
    briefOf(args({ graph: buildGraph(SPLIT), map: SPLIT, board: board([mine(1, 2), mine(2, 2), mine(3, 1, FOE)]), income: 7, localDeployments }));
  it('one source: the free armies plus its own pool', () => {
    expect(brief(true).deployable([1])).toBe(4);
    expect(brief(true).deployable([2])).toBe(4);
  });
  it('the pair: the larger of the two, never both pools summed (7)', () => {
    expect(brief(true).deployable([1, 2])).toBe(4);
  });
  it('without Local Deployment the whole income, as before', () => {
    expect(brief(false).deployable([1, 2])).toBe(7);
  });
});
