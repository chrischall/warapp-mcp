import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { gameOutlook } from '../../src/analysis/outlook.js';
import { atPeaceWith, type KnownPact } from '../../src/analysis/pacts.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

// Owner decision 2026-12-06 ("hopeless counts alliances"): the crossed surrender line's advice says the game is hopeless
// only when MY SIDE's income (mine plus my active allies') stays below half of the STRONGEST SIDE's (the leader plus
// the players at peace with it) for 3 turns, on a solid read, with no bonus or ally path back. Text only: the line's
// crossing maths, streak and fields are unchanged, and nothing acts on it.

const ME = 1;
const LEADER = 2;

/** T1–T8 in a line, bonus East = T6–T8 (+5). Me on T1 (5), player 4 on T2 (5), player 3 on T4 (5), the leader T6–T8 (10). */
const map: GameMap = {
  id: 1,
  name: 'Line',
  territories: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, name: `T${id}`, connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 8) })),
  bonuses: [{ id: 2, name: 'East', value: 5, territoryIds: [6, 7, 8], bonusIds: [] }],
  distributionModes: [],
};
const p = (territoryId: number, playerId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });
const b = () => board([mine(1, 10, ME), p(2, 4, 5), neutral(3, 2), p(4, 3, 5), neutral(5, 2), p(6, LEADER, 10), p(7, LEADER, 10), p(8, LEADER, 10)]);
const boards: TurnBoard[] = Array.from({ length: 3 }, (_, i) => ({ turn: 4 + i, board: b() }));
const players = [{ id: ME }, { id: LEADER }, { id: 3 }, { id: 4 }, { id: 5, state: 'Eliminated' }];
const outlook = (alliances?: Parameters<typeof gameOutlook>[0]['alliances']) =>
  gameOutlook({ graph: buildGraph(map), me: ME, boards, game: { players }, ...(alliances ? { alliances } : {}) });
const none = () => [] as number[];

describe('hopeless counts alliances (owner 2026-12-06)', () => {
  const plain = outlook();
  const singleText =
    /surrender only when the game is hopeless \(below half of player 2's income, now ~5, for 2 turns running on a solid read \(3 when only the calibrated estimate puts my side below\), with no bonus or ally path back\)\. Hopeless check \(0 solid turns below half so far, 2 needed\): not met\.$/;

  it('crosses on the fixture (the line itself compares the strongest single player)', () => {
    expect(plain.surrenderLine).toMatchObject({ crossed: true, myIncome: 5, theirIncome: 10, playerId: LEADER, line: 6.67 });
    expect(plain.surrenderLine!.advice).toMatch(singleText);
    expect(plain.surrenderLine!.hopeless).toBeUndefined();
  });

  it('no allies on either side: the single-player text, unchanged', () => {
    const o = outlook({ mine: [], peersOf: none });
    expect(o.surrenderLine!.advice).toBe(plain.surrenderLine!.advice);
    expect(o.surrenderLine!.hopeless).toBeUndefined();
    expect(o.basis).toBe(plain.basis);
  });

  it('an ally of mine: my side sums my income and theirs, named by id', () => {
    const o = outlook({ mine: [4], peersOf: none });
    const { advice, hopeless, ...rest } = o.surrenderLine!;
    // The crossing is untouched.
    const { advice: _a, ...plainRest } = plain.surrenderLine!;
    expect(rest).toEqual(plainRest);
    expect(advice).toContain(
      "surrender only when the game is hopeless: my side's income (me with player 4) below half of the strongest side's (player 2 alone), ~10 against ~10 now (half is ~5), for 2 turns running on a solid read (3 when only the calibrated estimate puts my side below), with no bonus or ally path back.",
    );
    expect(hopeless).toEqual({ mySide: 10, theirSide: 10, ratio: 1, members: { mine: [ME, 4], theirs: [LEADER] } });
    expect(o.basis).toContain(advice);
  });

  it("a leader with a pact partner: the strongest side sums the leader's income and its partner's", () => {
    const pacts: KnownPact[] = [{ parties: [LEADER, 3], source: 'reported', agreement: 'p1' }];
    const o = outlook({ mine: [], peersOf: (id) => atPeaceWith(pacts, id) });
    expect(o.surrenderLine!.advice).toContain(
      "my side's income (me alone) below half of the strongest side's (player 2 with player 3), ~5 against ~15 now (half is ~7.5),",
    );
    expect(o.surrenderLine!.hopeless).toEqual({ mySide: 5, theirSide: 15, ratio: 0.33, members: { mine: [ME], theirs: [LEADER, 3] } });
    expect(o.surrenderLine!.crossed).toBe(true);
  });

  it('a broken pair is left out of the strongest side', () => {
    // A three-way pact whose leader–3 pair broke: 4 is at peace with both, but 2 and 3 never sum on one side. Anchor 4
    // admits the higher of them (the leader, 10) and drops 3 (5); the leader's own side is 2 with 4.
    const pacts: KnownPact[] = [{ parties: [LEADER, 3, 4], source: 'reported', agreement: 'p2', brokenPairs: [[LEADER, 3]] }];
    const o = outlook({ mine: [], peersOf: (id) => atPeaceWith(pacts, id) });
    expect(o.surrenderLine!.advice).toContain("the strongest side's (player 2 with player 4), ~5 against ~15 now");
    expect(o.surrenderLine!.hopeless!.members.theirs).toEqual([LEADER, 4]);
  });

  it('an ally who is out of the game, or not an opponent with a figure, is left out', () => {
    const o = outlook({ mine: [4, 5, ME, 99], peersOf: () => [5, ME, 4] });
    // 5 is eliminated, 99 is not in the game, I am never my own ally; 4 is on my side, so never on the leader's too.
    expect(o.surrenderLine!.hopeless).toEqual({ mySide: 10, theirSide: 10, ratio: 1, members: { mine: [ME, 4], theirs: [LEADER] } });
    expect(o.surrenderLine!.advice).toContain("(me with player 4) below half of the strongest side's (player 2 alone)");
  });

  it('only every ally out of the game: the single-player text, unchanged', () => {
    const o = outlook({ mine: [5], peersOf: () => [5] });
    expect(o.surrenderLine!.advice).toBe(plain.surrenderLine!.advice);
    expect(o.surrenderLine!.hopeless).toBeUndefined();
  });
});

describe('outlookAlliances: the tool layer\'s alliance facts for the hopeless text', () => {
  it('none without truces, or with no relation and no pact', async () => {
    const { outlookAlliances } = await import('../../src/tools/turn.js');
    expect(outlookAlliances(undefined)).toBeUndefined();
    expect(outlookAlliances({ relations: [], pacts: [] })).toBeUndefined();
  });

  it('my binding relations (a broken one left out, each player once), and peers through pacts with broken pairs left out', async () => {
    const { outlookAlliances } = await import('../../src/tools/turn.js');
    const a = outlookAlliances({
      relations: [
        { player: 7, state: 'active' },
        { player: 4, state: 'notice' },
        { player: 7, state: 'active' },
        { player: 9, state: 'broken' },
      ],
      pacts: [{ parties: [LEADER, 3, 6], source: 'reported', agreement: 'p3', brokenPairs: [[LEADER, 6]] }],
    })!;
    expect(a.mine).toEqual([4, 7]);
    expect(a.peersOf(LEADER)).toEqual([3]);
    expect(a.peersOf(3)).toEqual([LEADER, 6]);
  });
});

describe('hopeless takes the strongest SIDE, not the income leader\'s side (review of #951)', () => {
  // T1–T10 in a line: me on T1 (5); players 2 and 3 on bonuses worth 10 each (15 apiece); player 4 on one worth 15 (20).
  const wide: GameMap = {
    id: 2,
    name: 'Wide',
    territories: Array.from({ length: 10 }, (_, i) => i + 1).map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 10),
    })),
    bonuses: [
      { id: 1, name: 'Two', value: 10, territoryIds: [3, 4], bonusIds: [] },
      { id: 2, name: 'Three', value: 10, territoryIds: [6, 7], bonusIds: [] },
      { id: 3, name: 'Four', value: 15, territoryIds: [9, 10], bonusIds: [] },
    ],
    distributionModes: [],
  };
  const wb = () =>
    board([mine(1, 10, ME), neutral(2, 2), p(3, 2, 5), p(4, 2, 5), neutral(5, 2), p(6, 3, 5), p(7, 3, 5), neutral(8, 2), p(9, 4, 5), p(10, 4, 5)]);
  const wideBoards: TurnBoard[] = Array.from({ length: 3 }, (_, i) => ({ turn: 4 + i, board: wb() }));
  const wideGame = { players: [{ id: ME }, { id: 2 }, { id: 3 }, { id: 4 }] };
  const wideOutlook = (alliances?: Parameters<typeof gameOutlook>[0]['alliances']) =>
    gameOutlook({ graph: buildGraph(wide), me: ME, boards: wideBoards, game: wideGame, ...(alliances ? { alliances } : {}) });

  it('a pact of 2 and 3 (15 + 15) outweighs the income leader 4 alone (20): the strongest side is 2+3 at 30', () => {
    const plain = wideOutlook();
    expect(plain.surrenderLine).toMatchObject({ crossed: true, playerId: 4, theirIncome: 20 });
    const pacts: KnownPact[] = [{ parties: [2, 3], source: 'reported', agreement: 'p4' }];
    const o = wideOutlook({ mine: [], peersOf: (id) => atPeaceWith(pacts, id) });
    // The line itself still judges the single leader.
    const { advice: _a, hopeless, ...rest } = o.surrenderLine!;
    const { advice: _b, ...plainRest } = plain.surrenderLine!;
    expect(rest).toEqual(plainRest);
    expect(hopeless).toEqual({ mySide: 5, theirSide: 30, ratio: 0.17, members: { mine: [ME], theirs: [2, 3] } });
    expect(o.surrenderLine!.advice).toContain("my side's income (me alone) below half of the strongest side's (player 2 with player 3), ~5 against ~30 now (half is ~15),");
  });

  it("a tie goes to the side holding the line's leader", () => {
    // 2 and 3 on bonuses worth 5 (10 apiece), the leader 4 on one worth 15 (20): a pact of 2 and 3 ties the leader at 20.
    const tied: GameMap = { ...wide, bonuses: wide.bonuses.map((x) => (x.id === 3 ? x : { ...x, value: 5 })) };
    const pacts: KnownPact[] = [{ parties: [2, 3], source: 'reported', agreement: 'p5' }];
    const o = gameOutlook({ graph: buildGraph(tied), me: ME, boards: wideBoards, game: wideGame, alliances: { mine: [], peersOf: (id) => atPeaceWith(pacts, id) } });
    expect(o.surrenderLine).toMatchObject({ crossed: true, playerId: 4, theirIncome: 20 });
    // Neither side has more: the leader's side (4 alone) stands, and with no ally on it or mine, the single-player text.
    expect(o.surrenderLine!.hopeless).toBeUndefined();
    expect(o.surrenderLine!.advice).toMatch(/hopeless \(below half of player 4's income, now ~10,/);
  });

  it('a side of three, the leader in it, is named leader first', () => {
    const pacts: KnownPact[] = [{ parties: [2, 3, 4], source: 'reported', agreement: 'p6' }];
    const o = wideOutlook({ mine: [], peersOf: (id) => atPeaceWith(pacts, id) });
    expect(o.surrenderLine!.hopeless).toEqual({ mySide: 5, theirSide: 50, ratio: 0.1, members: { mine: [ME], theirs: [4, 2, 3] } });
  });

  it('a peer joins a side only at peace with every member already on it (two pacts through 3, 2 and 4 not at peace)', () => {
    const pacts: KnownPact[] = [
      { parties: [2, 3], source: 'reported', agreement: 'p7' },
      { parties: [3, 4], source: 'reported', agreement: 'p8' },
    ];
    // 3's side: 3, then 4 (20, the higher), then 2 (15) dropped — not at peace with 4: 35, never 50. 4's side 4+3 = 35
    // too; the tie goes to the side holding the leader, named leader first.
    const o = wideOutlook({ mine: [], peersOf: (id) => atPeaceWith(pacts, id) });
    expect(o.surrenderLine!.hopeless).toEqual({ mySide: 5, theirSide: 35, ratio: 0.14, members: { mine: [ME], theirs: [4, 3] } });
  });
});
