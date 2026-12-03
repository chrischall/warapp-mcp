// #815: strike options against enemy stacks — certain-win sizes against what is seen and against what its owner can
// add first (its stacks beside it moving in, #593, and its deploy share, #774), what each capture kills or breaks,
// and the counter-risk to the source. Synthetic maps only.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { armiesForChance } from '../../src/analysis/combat.js';
import { LUCK_WIN_CHANCE } from '../../src/analysis/plan/shared.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { strikeOptions } from '../../src/analysis/strikes.js';
import type { BriefInput } from '../../src/analysis/turn-brief.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const OTHER = 40;
const MATE = 30;
const STD = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
const sure = (d: number) => armiesForChance(d, 1, STD)!;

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

//   4(foe 6) ─ 3(foe 5) ─ 1(me 16) ─ 7(foe 1)
//               │          │
//               └──────── 2(me 4) ─ 5(other 8)
//                          │
//                          6 (neutral)
// Bonus 300 (+3): 3, 4 (the foe's).  Bonus 400 (+2): 1, 2 (mine).
const MAP = makeMap(
  7,
  [[1, 3], [2, 3], [1, 2], [3, 4], [1, 7], [2, 5], [2, 6]],
  [[300, 3, [3, 4]], [400, 2, [1, 2]]],
);
const ENTRIES = [mine(1, 16), mine(2, 4), foe(3, 5), foe(4, 6), foe(5, 8, OTHER), neutral(6, 2), foe(7, 1)];

function input(over: Partial<BriefInput> = {}, entries: TerritoryState[] = ENTRIES): BriefInput {
  return { graph: buildGraph(MAP), board: board(entries), me: ME, income: 5, estimateOf: () => 4, settings: STD, ...over };
}

describe('strikeOptions (#815)', () => {
  it('sizes a strike against what is seen and against its owner\'s gather plus deploy share, with what it breaks', () => {
    const rows = strikeOptions(input());
    const s = rows.find((r) => r.territory === 3)!;
    // The foe's 3 and 7 border mine: its deploy of 4 is shared over 2 fronts, 2 each. 4 can move 5 in first.
    expect(s).toMatchObject({
      owner: FOE,
      defenders: 5,
      gather: 5,
      gatherFrom: [4],
      deploy: 4,
      share: 2,
      need: sure(5),
      needIfReinforced: sure(5 + 5 + 2),
      breaks: [{ bonus: 300, value: 3 }],
      incomeDenied: 3,
      killed: 5,
    });
    // Each stack of mine beside it, the most movable first, with what a deploy there must add.
    expect(s.sources.map((x) => [x.from, x.movable, x.short, x.shortIfReinforced])).toEqual([
      [1, 15, Math.max(0, sure(5) - 15), Math.max(0, sure(12) - 15)],
      [2, 3, Math.max(0, sure(5) - 3), Math.max(0, sure(12) - 3)],
    ]);
    // Two sources together.
    expect(s.converging).toEqual({
      from: [1, 2],
      movable: 18,
      short: Math.max(0, sure(5) - 18),
      shortIfReinforced: Math.max(0, sure(12) - 18),
    });
    // Risked: the reinforced size, which a deploy within the income reaches.
    expect(s.risked).toBe(sure(12));
    expect(s.valuePerArmy).toBe(Math.round(((3 + 5) / sure(12)) * 100) / 100);
  });

  it('gives the counter-risk to each source: what is left there and the deploy that then takes it', () => {
    const s = strikeOptions(input()).find((r) => r.territory === 3)!;
    const two = s.sources.find((x) => x.from === 2)!;
    // 2 sends the reinforced size (deploying what it lacks): 1 is left; the other player's 8 move 7.
    expect(two.left).toBe(1);
    expect(two.counter).toEqual({ opponent: OTHER, attackers: 7, headroom: Math.max(0, sure(1) - 7), falls: [400] });
    // 1 faces the foe's 7 (1 army, none movable) only: a deploy of the foe's takes what 1 keeps.
    const one = s.sources.find((x) => x.from === 1)!;
    // 1 sends the reinforced size, deploying what its 15 lack.
    expect(one.left).toBe(16 + Math.max(0, sure(12) - 15) - sure(12));
    expect(one.counter).toMatchObject({ opponent: FOE, attackers: 0, headroom: sure(one.left), falls: [400] });
  });

  it('lists only enemy territories in view that a stack of mine plus the income reaches; a teammate\'s never', () => {
    const entries = [mine(1, 16), mine(2, 4), foe(3, 5), foe(4, 6), foe(5, 60, OTHER), neutral(6, 2), foe(7, 1, MATE)];
    const rows = strikeOptions(input({ friends: new Set([MATE]) }, entries));
    // 5: 60 is far past 3 + 5. 7: a teammate's. 6: a neutral (freeCaptures has it).
    expect(rows.map((r) => r.territory)).toEqual([3]);
    // Hidden armies are not sized.
    const hidden = strikeOptions(input({}, [mine(1, 12), mine(2, 4), { ...foe(3, 5), armies: null }, fogged(4), neutral(5, 2), neutral(6, 2), neutral(7, 2)]));
    expect(hidden).toEqual([]);
  });

  it('marks a commander kill and an elimination, and ranks them first', () => {
    const cmdr = { ...foe(7, 1), specialUnits: [{ kind: 'commander' as const, id: 'x', playerId: FOE }] };
    const rows = strikeOptions(input({}, [...ENTRIES.slice(0, 6), cmdr]));
    expect(rows[0]).toMatchObject({ territory: 7, commander: true, eliminates: true, defenders: 8, killed: 8 });
    expect(rows.find((r) => r.territory === 3)).not.toHaveProperty('commander');
    expect(rows.find((r) => r.territory === 3)).not.toHaveProperty('eliminates');
  });

  it('says a lone territory eliminates its owner only when no land is hidden; null with fog', () => {
    // The other player holds 5 alone.
    const small = [mine(1, 12), mine(2, 12), foe(3, 5), foe(4, 6), foe(5, 2, OTHER), neutral(6, 2), foe(7, 1)];
    expect(strikeOptions(input({}, small)).find((r) => r.territory === 5)).toMatchObject({ eliminates: true });
    const foggy = [...small.slice(0, 5), fogged(6), foe(7, 1)];
    expect(strikeOptions(input({}, foggy)).find((r) => r.territory === 5)).toMatchObject({ eliminates: null });
  });

  it('ranks by value (income denied plus armies killed) per army risked', () => {
    const rows = strikeOptions(input());
    const ratios = rows.map((r) => r.valuePerArmy);
    expect([...ratios].sort((a, b) => b - a)).toEqual(ratios);
  });

  it('sizes for the luck chance with luck on', () => {
    const lucky = { ...STD, luckModifier: 0.16 };
    const s = strikeOptions(input({ settings: lucky })).find((r) => r.territory === 3)!;
    expect(s.need).toBe(armiesForChance(5, LUCK_WIN_CHANCE, { offensiveKillRate: 60, defensiveKillRate: 70, luck: 0.16 }));
  });

  it('is sure only when nothing beside the target is hidden: an owner stack with hidden armies or a fogged neighbour is unseen, never 0 (#829 item 7)', () => {
    expect(strikeOptions(input()).find((r) => r.territory === 3)).toMatchObject({ sure: true });
    expect(strikeOptions(input()).find((r) => r.territory === 3)).not.toHaveProperty('unseen');
    // 4, the owner's, shown with its armies hidden.
    const hiddenArmies = ENTRIES.map((t) => (t.territoryId === 4 ? { ...t, armies: null } : t));
    const a = strikeOptions(input({}, hiddenArmies)).find((r) => r.territory === 3)!;
    expect(a).toMatchObject({ sure: false, unseen: [4], gather: 0 });
    // 4 fogged: its owner unknown.
    const foggy = ENTRIES.map((t) => (t.territoryId === 4 ? fogged(4) : t));
    expect(strikeOptions(input({}, foggy)).find((r) => r.territory === 3)).toMatchObject({ sure: false, unseen: [4] });
    // Another player's stack in view beside it is not the owner's gather: still sure.
    const others = ENTRIES.map((t) => (t.territoryId === 4 ? foe(4, 6, OTHER) : t));
    expect(strikeOptions(input({}, others)).find((r) => r.territory === 3)).toMatchObject({ sure: true, gather: 0 });
  });

  it("sizes against the owner's whole deploy when it is my only opponent (a 1v1), not a share over its fronts (#829 item 8)", () => {
    // The foe's 3 and 7 border mine: two fronts, so its deploy of 4 shares 2 a front; as the only opponent all 4 can land on 3.
    const shared = strikeOptions(input()).find((r) => r.territory === 3)!;
    expect(shared).toMatchObject({ share: 2, fronts: 2, needIfReinforced: sure(5 + 5 + 2) });
    expect(shared).not.toHaveProperty('wholeDeploy');
    const whole = strikeOptions({ ...input(), oneOpponent: true }).find((r) => r.territory === 3)!;
    expect(whole).toMatchObject({ share: 4, fronts: 2, wholeDeploy: true, needIfReinforced: sure(5 + 5 + 4) });
  });
});
