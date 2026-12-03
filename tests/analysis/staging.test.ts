// #791 item 9: which bonuses a set of orders stages for next turn, and what each still needs. Report only: no
// verdict (research: a "fundable next turn" call was wrong most of the time). Synthetic maps only.
import { describe, expect, it } from 'vitest';
import { armiesForChance, armiesToTake } from '../../src/analysis/combat.js';
import { LUCK_WIN_CHANCE } from '../../src/analysis/plan/shared.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { MAX_STAGING, stagingReport, type StagingInput } from '../../src/analysis/staging.js';
import type { SimTerritory } from '../../src/analysis/turn-sim.js';
import type { GameMap } from '../../src/normalize.js';

const ME = 10;
const FOE = 20;
const MATE = 30;
const STD = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

function makeMap(n: number, edges: [number, number][], bonuses: [number, number, number[]][]): GameMap {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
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

// 1 ─ 2 ─ 3 ─ 4 ─ 6 (foe, 7)      1, 2 mine; 3, 4, 5 neutral; 7 fogged; 8 a teammate's; 9 two steps past 5.
//     │ └ 7 └ 5 ─ 9
//     8
const MAP = makeMap(
  9,
  [[1, 2], [2, 3], [3, 4], [3, 5], [4, 6], [2, 7], [2, 8], [5, 9]],
  [
    [100, 3, [2, 3]], // one step: 3 missing
    [200, 5, [4, 5]], // two steps: 3 first
    [300, 4, [2, 7]], // a fogged member
    [400, 2, [2, 8]], // a teammate's member: not mine to complete
    [500, -1, [3]], // negative: never staged
    [600, 1, [1]], // held already
    [700, 6, [9]], // three steps away
  ],
);
const terr = (owner: SimTerritory['owner'], armies: number, commander?: number): SimTerritory => ({
  owner,
  armies,
  ...(commander !== undefined ? { commander } : {}),
});
const AFTER = new Map<number, SimTerritory>([
  [1, terr(ME, 10)],
  [2, terr(ME, 4)],
  [3, terr('neutral', 2)],
  [4, terr('neutral', 3)],
  [5, terr('neutral', 1)],
  [6, terr(FOE, 7)],
  [7, terr('unknown', 0)],
  [8, terr(MATE, 3)],
  [9, terr('neutral', 1)],
]);

function input(over: Partial<StagingInput> = {}): StagingInput {
  return {
    graph: buildGraph(MAP),
    after: AFTER,
    me: ME,
    friends: new Set([MATE]),
    deployOf: (p) => (p === FOE ? 5 : 0),
    settings: STD,
    ...over,
  };
}

describe('stagingReport (#791 item 9)', () => {
  it('lists the bonuses one or two steps away, best value per army first, the fogged last', () => {
    expect(stagingReport(input()).map((e) => e.bonusId)).toEqual([100, 200, 300]);
  });

  it('gives a one-step bonus its missing members, their luck-free cost, the armies beside it and no capture now', () => {
    const [b] = stagingReport(input());
    expect(b).toEqual({ bonusId: 100, value: 3, steps: 1, missing: [3], need: armiesToTake(2, STD), standing: 3, threat: null });
  });

  it("gives a two-step bonus the captures it needs now and their cost, then next turn's missing members and the threat", () => {
    const b = stagingReport(input()).find((e) => e.bonusId === 200)!;
    expect(b.steps).toBe(2);
    expect(b.capturesNow).toEqual([3]);
    expect(b.costNow).toBe(armiesToTake(2, STD));
    expect(b.missing).toEqual([4, 5]);
    expect(b.need).toBe(armiesToTake(3, STD)! + armiesToTake(1, STD)!);
    expect(b.standing).toBe(0);
    // The foe's stack beside 4, less its guard, and its whole deploy estimate.
    expect(b.threat).toEqual({ player: FOE, armies: 6, deploy: 5 });
  });

  it('marks a bonus with a fogged member, its needs unknown', () => {
    const b = stagingReport(input()).find((e) => e.bonusId === 300)!;
    expect(b).toMatchObject({ steps: 1, missing: [7], need: null, fogged: true, standing: 3 });
  });

  it('never stages a negative, held, teammate-held or far bonus', () => {
    const ids = stagingReport(input()).map((e) => e.bonusId);
    for (const id of [400, 500, 600, 700]) expect(ids).not.toContain(id);
  });

  it('counts a commander beside the bonus as 7 for its owner, and reports the larger threat of two players', () => {
    const after = new Map(AFTER);
    after.set(6, terr(FOE, 2, FOE));
    after.set(9, terr(40, 9));
    const b = stagingReport(input({ after, deployOf: (p) => (p === FOE ? 5 : 1) })).find((e) => e.bonusId === 200)!;
    // FOE: 1 above the guard + 7 for its commander, + 5 deploy = 13; player 40: 8 + 1 = 9.
    expect(b.threat).toEqual({ player: FOE, armies: 8, deploy: 5 });
  });

  it('counts the guard as nothing when the game turns it off', () => {
    const [b] = stagingReport(input({ settings: { ...STD, oneArmyStandsGuard: false } }));
    expect(b!.standing).toBe(4);
  });

  it(`keeps at most ${MAX_STAGING}, and none when I hold nothing`, () => {
    const many = makeMap(
      8,
      [[1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8]],
      [2, 3, 4, 5, 6, 7, 8].map((t) => [t, 1, [t]] as [number, number, number[]]),
    );
    const after = new Map<number, SimTerritory>([[1, terr(ME, 5)], ...[2, 3, 4, 5, 6, 7, 8].map((t) => [t, terr('neutral', 1)] as [number, SimTerritory])]);
    expect(stagingReport(input({ graph: buildGraph(many), after }))).toHaveLength(MAX_STAGING);
    expect(stagingReport(input({ after: new Map([...AFTER].filter(([, t]) => t.owner !== ME)) }))).toEqual([]);
  });

  it("sizes a missing member with an enemy commander on it as its armies plus 7 (#808 item 9)", () => {
    const after = new Map(AFTER);
    after.set(3, terr(FOE, 2, FOE));
    const b = stagingReport(input({ after })).find((e) => e.bonusId === 100)!;
    expect(b.need).toBe(armiesToTake(9, STD));
  });

  it('sizes the needs at the win chance freeCaptures uses: certain without luck, LUCK_WIN_CHANCE with it (#808 item 9)', () => {
    const lucky = { ...STD, luckModifier: 0.16 };
    const after = new Map(AFTER);
    after.set(3, terr('neutral', 10));
    const b = stagingReport(input({ after, settings: lucky })).find((e) => e.bonusId === 100);
    const want = armiesForChance(10, LUCK_WIN_CHANCE, { offensiveKillRate: 60, defensiveKillRate: 70, luck: 0.16 });
    expect(want).toBeGreaterThan(armiesToTake(10, STD)!);
    expect(b).toMatchObject({ need: want });
    expect(stagingReport(input({ after })).find((e) => e.bonusId === 100)).toMatchObject({ need: armiesToTake(10, STD) });
  });

  it('reads a territory the board does not list as fogged', () => {
    const after = new Map(AFTER);
    after.delete(3);
    const r = stagingReport(input({ after }));
    expect(r.find((e) => e.bonusId === 100)).toMatchObject({ need: null, fogged: true });
    expect(r.find((e) => e.bonusId === 200)).toMatchObject({ costNow: null, fogged: true });
  });
});

describe('the step toward a member two away', () => {
  it('goes through a member of the bonus before a cheaper territory outside it', () => {
    // 1 mine; 2 (5, a member) and 3 (1, not) both lead to 4, the other member. Bonus 100 = {2, 4}.
    const map = makeMap(4, [[1, 2], [1, 3], [2, 4], [3, 4]], [[100, 4, [2, 4]]]);
    const after = new Map<number, SimTerritory>([
      [1, terr(ME, 20)],
      [2, terr('neutral', 5)],
      [3, terr('neutral', 1)],
      [4, terr('neutral', 2)],
    ]);
    const [entry] = stagingReport({ ...input(), graph: buildGraph(map), after });
    expect(entry).toMatchObject({ bonusId: 100, steps: 2, capturesNow: [2] });
  });
});
