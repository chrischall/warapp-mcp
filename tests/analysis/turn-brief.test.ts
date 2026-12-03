// #791 items 2–4: the brief a model deciding its own turn reads — border holds, free captures and whether a
// bonus can be held against one enemy deploy. Synthetic maps only.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { armiesForChance, armiesToTake } from '../../src/analysis/combat.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { borderHolds, bonusHolds, freeCaptures, holdAgainst, type BriefInput } from '../../src/analysis/turn-brief.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const MATE = 30;
const STD = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

function makeMap(n: number, edges: [number, number][], bonuses: [number, number, number[]][] = []): GameMap {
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

const foe = (id: number, armies: number, player = FOE): TerritoryState => mine(id, armies, player);

// 1 ─ 2 ─ 3      1 and 2 mine (bonus 200, +2), 3 the foe's stack.
// │    └ 6       6 in the fog.
// 4 ─ 5          4 a neutral (bonus 100, +3, with 1), 5 a foe territory beside no land of mine.
const MAP = makeMap(
  6,
  [[1, 2], [2, 3], [1, 4], [4, 5], [2, 6]],
  [[100, 3, [1, 4]], [200, 2, [1, 2]]],
);
const ENTRIES = [mine(1, 5), mine(2, 3), foe(3, 6), neutral(4, 2), foe(5, 1), fogged(6)];

function input(over: Partial<BriefInput> = {}, entries: TerritoryState[] = ENTRIES): BriefInput {
  return { graph: buildGraph(MAP), board: board(entries), me: ME, income: 5, estimateOf: () => 4, settings: STD, ...over };
}

describe('holdAgainst (#791)', () => {
  it('is the fewest defenders the attack cannot take, without luck exactly one below armiesToTake', () => {
    for (const a of [1, 2, 5, 9, 17, 40]) {
      const d = holdAgainst(a, STD)!;
      expect(armiesToTake(d, STD)!).toBeGreaterThan(a);
      if (d > 0) expect(armiesToTake(d - 1, STD)!).toBeLessThanOrEqual(a);
    }
    expect(holdAgainst(0, STD)).toBe(0);
  });

  it('holds for more with luck on (the planner\'s 95% chance) and follows the kill rates', () => {
    const lucky = { ...STD, luckModifier: 0.16 };
    expect(holdAgainst(20, lucky)!).toBeGreaterThanOrEqual(holdAgainst(20, STD)!);
    // 20/80: attackers kill 20%, defenders 80%: a few defenders hold off many.
    expect(holdAgainst(20, { offensiveKillRate: 20, defensiveKillRate: 80 })!).toBeLessThan(holdAgainst(20, STD)!);
  });
});

describe('borderHolds (#791 item 2)', () => {
  it('gives each border its hold against the stacks alone and against the stacks plus the whole deploy', () => {
    // 3 sends 5 (6 less the guard): 4 hold; with its deploy of 4, 9 attack: 6 hold. 3 stand there.
    // 6 a neutral in view: nothing beside 2 is hidden.
    const seen = [...ENTRIES.slice(0, 5), neutral(6, 2)];
    expect(borderHolds(input({}, seen))).toEqual([
      { territory: 2, armies: 3, opponent: FOE, from: [3], attackers: 5, deploy: 4, vsStacks: 4, vsDeploy: 6, shortVsStacks: 1, shortVsDeploy: 3, holdable: true },
    ]);
    // #808: with 6 in the fog the same figures are what is seen only, and the hold is unknown.
    expect(borderHolds(input())).toEqual([
      {
        territory: 2, armies: 3, opponent: FOE, from: [3], attackers: 5, deploy: 4, vsStacks: 4, vsDeploy: 6, shortVsStacks: 1, shortVsDeploy: 3,
        holdable: null,
        unknown: { reason: 'armies hidden', territories: [6] },
      },
    ]);
  });

  it('is not holdable when the shortfall against the full deploy is above my income', () => {
    expect(borderHolds(input({ income: 2 }))[0]).toMatchObject({ shortVsDeploy: 3, holdable: false });
  });

  it('never counts a teammate as an enemy', () => {
    const entries = [mine(1, 5), mine(2, 3), foe(3, 6, MATE), neutral(4, 2), foe(5, 1), neutral(6, 2)];
    expect(borderHolds(input({ friends: new Set([MATE]) }, entries))).toEqual([]);
  });

  it('sizes each border for the opponent that needs the most', () => {
    // 1 borders 4, now a second foe's stack of 12 with a deploy of 1: 12 attack, against 3's owner's 9.
    const entries = [mine(1, 5), mine(2, 3), foe(3, 6), foe(4, 12, 40), foe(5, 1), fogged(6)];
    const rows = borderHolds(input({ estimateOf: (p) => (p === 40 ? 1 : 4) }, entries));
    expect(rows.find((r) => r.territory === 1)).toMatchObject({ opponent: 40, attackers: 11, deploy: 1, vsDeploy: holdAgainst(12, STD) });
  });
});

describe('freeCaptures (#791 item 3)', () => {
  it('lists what one stack plus my income takes, with the bonus it completes and the enemy it newly borders', () => {
    const rows = freeCaptures(input());
    // The foe's 6 on 3 needs 10: 2 can move from 2, 8 more is above my income of 5.
    expect(rows).toEqual([
      {
        territory: 4,
        owner: 'neutral',
        defenders: 2,
        attackers: armiesToTake(2, STD),
        from: 1,
        movable: 4,
        deploy: 0,
        bonuses: [{ id: 100, value: 3, missingAfter: 0 }],
        exposes: [{ territory: 5, player: FOE }],
        foggedBeside: 0,
      },
    ]);
  });

  it('sizes an enemy territory also for its owner deploying first, and puts completions first', () => {
    const rows = freeCaptures(input({ income: 10 }));
    expect(rows.map((r) => r.territory)).toEqual([4, 3]);
    expect(rows[1]).toMatchObject({ owner: FOE, defenders: 6, attackers: 10, from: 2, movable: 2, deploy: 8, attackersIfReinforced: armiesToTake(10, STD) });
  });

  it("uses the game's kill rates and luck", () => {
    const lucky = { ...STD, luckModifier: 0.16 };
    const [row] = freeCaptures(input({ settings: lucky }));
    expect(row!.attackers).toBe(armiesForChance(2, 0.95, { offensiveKillRate: 60, defensiveKillRate: 70, luck: 0.16 }));
    const [cheap] = freeCaptures(input({ settings: { offensiveKillRate: 80, defensiveKillRate: 20 } }));
    expect(cheap!.attackers).toBe(armiesToTake(2, { offensiveKillRate: 80, defensiveKillRate: 20 }));
  });
});

describe('bonusHolds (#791 item 4)', () => {
  it('flags a held bonus holdable when a deploy within my income holds every border against one enemy deploy', () => {
    expect(bonusHolds(input({}, [...ENTRIES.slice(0, 5), neutral(6, 2)]))).toEqual([
      { bonus: 200, value: 2, status: 'held', borders: [{ territory: 2, opponent: FOE, short: 3 }], blind: [], cost: 3, income: 5, holdable: true },
    ]);
    // #808: 6 in the fog beside 2: the cost is what is seen, and whether it holds is unknown.
    expect(bonusHolds(input())).toEqual([
      {
        bonus: 200, value: 2, status: 'held', borders: [{ territory: 2, opponent: FOE, short: 3, unknown: true }], blind: [2], cost: 3, income: 5,
        holdable: null,
        unknown: { reason: 'armies hidden', territories: [6] },
      },
    ]);
    expect(bonusHolds(input({ income: 2 }))[0]).toMatchObject({ cost: 3, holdable: false });
  });

  it('judges a bonus the plan completes on the board after the orders, against next turn\'s income', () => {
    // 1 takes 4 with 3: 2 arrive. 5 (1 army, nothing to move) plus its owner's 4 attack 4 there: 3 hold, 1 short.
    const rows = bonusHolds(input({ completing: [100], moves: [{ from: 1, to: 4, armies: 3 }], nextIncome: 8 }));
    expect(rows.find((r) => r.bonus === 100)).toEqual({
      bonus: 100,
      value: 3,
      status: 'completing',
      borders: [{ territory: 4, opponent: FOE, short: holdAgainst(4, STD)! - 2 }],
      blind: [],
      cost: holdAgainst(4, STD)! - 2,
      income: 8,
      holdable: true,
    });
  });
});

// #808 item 1: a hold judged without the armies that could attack is unknown, never `holdable: true` at no cost.
describe('hidden armies (#808 item 1)', () => {
  // 1 ─ 2 ─ 3 ─ 4      bonus 300 (+3) = {1, 2}, mine. 3 beside 2 shows its owner, not its armies; 4 the fog.
  //  └ 5               5 beside 1 in the fog.
  const HMAP = makeMap(5, [[1, 2], [2, 3], [3, 4], [1, 5]], [[300, 3, [1, 2]]]);
  const ownerOnly = (id: number): TerritoryState => ({ territoryId: id, owner: { kind: 'player', playerId: FOE }, armies: null, fogLevel: 'OwnerOnly' }) as TerritoryState;
  const hin = (entries: TerritoryState[], over: Partial<BriefInput> = {}): BriefInput => ({
    graph: buildGraph(HMAP),
    board: board(entries),
    me: ME,
    income: 5,
    estimateOf: () => 4,
    settings: STD,
    ...over,
  });

  it('says a bonus bordered only by fog and an owner-only enemy is unknown, naming the hidden territories', () => {
    const [row] = bonusHolds(hin([mine(1, 3), mine(2, 3), ownerOnly(3), fogged(4), fogged(5)]));
    expect(row).toMatchObject({ bonus: 300, holdable: null, unknown: { reason: 'armies hidden', territories: [3, 5] } });
  });

  it('lists those borders in borderHolds marked unknown, never holdable: true', () => {
    const rows = borderHolds(hin([mine(1, 3), mine(2, 3), ownerOnly(3), fogged(4), fogged(5)]));
    expect(rows.map((r) => r.territory).sort()).toEqual([1, 2]);
    expect(rows.find((r) => r.territory === 2)).toMatchObject({ opponent: FOE, from: [], deploy: 4, holdable: null, unknown: { reason: 'armies hidden', territories: [3] } });
    expect(rows.find((r) => r.territory === 1)).toMatchObject({ opponent: null, holdable: null, unknown: { reason: 'armies hidden', territories: [5] } });
  });

  it('keeps holdable: false when what is seen already needs more than the income', () => {
    // 5 is a seen stack of 20: whatever 3 hides, 1 alone already cannot be held on 5.
    const [row] = bonusHolds(hin([mine(1, 3), mine(2, 3), ownerOnly(3), fogged(4), foe(5, 20)]));
    expect(row).toMatchObject({ holdable: false, unknown: { territories: [3] } });
  });

  it('is unchanged on a board that hides nothing beside the bonus', () => {
    const [row] = bonusHolds(hin([mine(1, 3), mine(2, 3), foe(3, 2), neutral(4, 2), neutral(5, 2)]));
    expect(row).toMatchObject({ holdable: true });
    expect(row).not.toHaveProperty('unknown');
  });
});

// #808 item 8: the stack a free capture is sent from counts its special units, as borderHolds does.
describe('special units in freeCaptures (#808 item 8)', () => {
  it("counts my commander in the source stack's movable armies", () => {
    const withCommander = { ...mine(1, 1), specialUnits: [{ kind: 'commander', id: 'c', playerId: ME }] } as TerritoryState;
    const entries = [withCommander, mine(2, 1), foe(3, 6), neutral(4, 2), foe(5, 1), fogged(6)];
    const row = freeCaptures(input({ income: 0 }, entries)).find((r) => r.territory === 4);
    expect(row).toMatchObject({ from: 1, movable: 7, deploy: 0 });
  });
});
