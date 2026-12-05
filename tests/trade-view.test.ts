// warapp_trade_view: what I could trade to one player (my territories bordering theirs, cheapest first) and, mirrored,
// theirs bordering me that would complete a bonus of mine. A small synthetic map and board; every id is made up and
// nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { untrustedText } from '../src/tools/common.js';
import { capFogged, MAX_FOGGED_LISTED } from '../src/tools/trade-view.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
// Synthetic GameFeed ids: the in-game id wrapped in two check digits each end.
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CY = { feed: '5522222211', inGame: 222222 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

// The map: 1 North-A, 2 North-B (bonus 10 North +3); 3 East-A, 4 East-B (11 East +2); 5 Waste (12 Wastes +0);
// 6, 7, 8 South (13 South +4); 9 and 11 (14 Far +5); 10 Mist and 12 Ford in no bonus.
const EDGES: Array<[number, number]> = [
  [1, 2], [1, 4], [3, 4], [3, 9], [4, 5], [4, 11], [4, 12], [5, 6], [5, 7], [6, 8], [6, 11], [7, 8], [8, 10], [10, 12],
];
const NAMES: Record<number, string> = {
  1: 'North-A', 2: 'North-B', 3: 'East-A', 4: 'East-B', 5: 'Waste', 6: 'South-A', 7: 'South-B', 8: 'South-C',
  9: 'Far-A', 10: 'Mist', 11: 'Far-B', 12: 'Ford',
};
const MAP = {
  id: '900001',
  name: 'Trade Test Map',
  territories: Object.keys(NAMES).map((k) => {
    const id = Number(k);
    const connectedTo = EDGES.flatMap(([a, b]) => (a === id ? [b] : b === id ? [a] : []));
    return { id: String(id), name: NAMES[id], connectedTo };
  }),
  bonuses: [
    { id: '10', name: 'North', value: '3', territoryIDs: [1, 2] },
    { id: '11', name: 'East', value: '2', territoryIDs: [3, 4] },
    { id: '12', name: 'Wastes', value: '0', territoryIDs: [5] },
    { id: '13', name: 'South', value: '4', territoryIDs: [6, 7, 8] },
    { id: '14', name: 'Far', value: '5', territoryIDs: [9, 11] },
  ],
  distributionModes: [],
};

function game(state = 'Playing', teams?: [string, string, string]): Record<string, unknown> {
  const f = lobbyFixture();
  const base = { isAI: 'False', humanTurnedIntoAI: 'False', hasCommittedOrders: 'False', state: 'Playing' };
  const team = (i: number) => (teams ? { team: teams[i] } : {});
  const players = [
    { ...base, id: ANN.feed, name: 'Ann', ...team(0) },
    { ...base, id: BOB.feed, name: 'Bob', ...team(1) },
    { ...base, id: CY.feed, name: 'Cy', ...team(2) },
  ];
  return { ...f, id: String(GAME), state, numberOfTurns: state === 'Playing' ? '3' : '-1', players, map: MAP };
}

const BOARD: SyntheticTerritory[] = [
  { id: 1, fogLevel: 1, owner: ANN.inGame, armies: 5 },
  { id: 2, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 3, fogLevel: 1, owner: ANN.inGame, armies: 2 },
  { id: 5, fogLevel: 1, owner: ANN.inGame, armies: 1 },
  { id: 8, fogLevel: 1, owner: ANN.inGame, armies: 4 },
  { id: 12, fogLevel: 1, owner: ANN.inGame, armies: 2 },
  { id: 4, fogLevel: 2, owner: BOB.inGame, armies: 6 },
  { id: 6, fogLevel: 2, owner: BOB.inGame, armies: 3 },
  { id: 11, fogLevel: 2, owner: BOB.inGame, armies: 2 },
  { id: 7, fogLevel: 2, owner: 0, armies: 2 },
  { id: 9, fogLevel: 2, owner: CY.inGame, armies: 4 },
  { id: 10, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

function warapp(asked: number[]) {
  return (req: DecodedRequest): Partial<ReplyFrame> => {
    asked.push(req.method);
    if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
    throw new Error(`unexpected method ${req.method}`);
  };
}

type Row = Record<string, unknown>;
const T = (id: number) => ({ id, name: NAMES[id] });

describe('warapp_trade_view', () => {
  it('lists my territories bordering the player, cheapest first, with their bonuses and other neighbours', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [game()], warapp: warapp(asked), pages: ME_PAGE });
    const p = payload(await h.call('warapp_trade_view', { game_id: GAME, player: Number(BOB.feed) }));
    expect(asked.filter((m) => m === Method.GetLatestGameInfo)).toHaveLength(1);
    expect(p.player).toEqual({ id: Number(BOB.feed), name: untrustedText('Bob') });
    expect(p.me).toEqual({ id: Number(ANN.feed), name: untrustedText('Ann') });
    const give = p.give as Row[];
    // East-A (3) is in East, one capture from complete: it costs a bonus about to be mine, so it sorts after the free rows.
    expect(give.map((r) => (r.territory as { id: number }).id)).toEqual([5, 12, 8, 3, 1]);
    expect(p.game).toEqual({ id: GAME, turn: 4, turnsCompleted: 3 });
    expect(give[0]).toEqual({
      territory: T(5),
      armies: 1,
      bonuses: [{ id: 12, name: 'Wastes', value: 0, iHold: true, missing: 0, wouldLose: 0 }],
      paying: false,
      wouldLose: 0,
      nearlyHeld: false,
      borders: [4, 6],
      otherNeighbours: [{ id: 7, owner: 'neutral' }],
      onlyTouchesXAndMe: false,
    });
    expect(give[3]).toMatchObject({
      territory: T(3),
      bonuses: [{ id: 11, name: 'East', value: 2, iHold: false, missing: 1, wouldLose: 0 }],
      nearlyHeld: true,
      paying: true,
      otherNeighbours: [{ id: 9, owner: Number(CY.feed) }],
      onlyTouchesXAndMe: false,
    });
    // Only a fogged neighbour besides the player: unknown, never guessed.
    expect(give[1]).toMatchObject({ territory: T(12), bonuses: [], paying: false, otherNeighbours: [{ id: 10, owner: 'fog' }], onlyTouchesXAndMe: null });
    expect(give[2]).toMatchObject({ territory: T(8), nearlyHeld: false, otherNeighbours: [{ id: 7, owner: 'neutral' }, { id: 10, owner: 'fog' }], onlyTouchesXAndMe: false });
    expect(give[4]).toMatchObject({
      territory: T(1),
      armies: 5,
      bonuses: [{ id: 10, name: 'North', value: 3, iHold: true, missing: 0, wouldLose: 3 }],
      paying: true,
      wouldLose: 3,
      otherNeighbours: [],
      onlyTouchesXAndMe: true,
    });
    expect(p.giveShown).toBe('5 of 5');
    expect(p).not.toHaveProperty('take');
    expect(p.names).toEqual({ [CY.feed]: untrustedText('Cy') });
    // Fog: the fogged territories beside mine may be the player's too.
    expect(p.fog).toMatchObject({ foggedBesideMe: [10], foggedBesideMeCount: 1 });
    expect(typeof (p.fog as Row).note).toBe('string');
  });

  it('mirror: the player\'s territories bordering me that would complete a bonus of mine, completes first', async () => {
    h = await liveHarness({ feed: [game()], warapp: warapp([]), pages: ME_PAGE });
    const p = payload(await h.call('warapp_trade_view', { game_id: GAME, player: BOB.feed, mirror: true }));
    expect(p.take).toEqual([
      { territory: T(4), armies: 6, bonus: { id: 11, name: 'East', value: 2 }, missing: 0, completes: true },
      { territory: T(6), armies: 3, bonus: { id: 13, name: 'South', value: 4 }, missing: 1, completes: false },
    ]);
    expect(p.takeShown).toBe('2 of 2');
  });

  it('limit caps the rows and says how many there were', async () => {
    h = await liveHarness({ feed: [game()], warapp: warapp([]), pages: ME_PAGE });
    const p = payload(await h.call('warapp_trade_view', { game_id: GAME, player: BOB.feed, limit: 2 }));
    expect((p.give as Row[]).map((r) => (r.territory as { id: number }).id)).toEqual([5, 12]);
    expect(p.giveShown).toBe('2 of 5');
  });

  it('refuses the signed-in player, a player not in the game, a teammate and a game not being played', async () => {
    h = await liveHarness({ feed: [game()], warapp: warapp([]), pages: ME_PAGE });
    let res = await h.call('warapp_trade_view', { game_id: GAME, player: ANN.feed });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/yourself|signed-in/i);
    res = await h.call('warapp_trade_view', { game_id: GAME, player: 9988877766 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not a player/i);
    await h.harness.close();

    h = await liveHarness({ feed: [game('Playing', ['0', '0', '1'])], warapp: warapp([]), pages: ME_PAGE });
    res = await h.call('warapp_trade_view', { game_id: GAME, player: BOB.feed });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/teammate/i);
    await h.harness.close();

    const asked: number[] = [];
    h = await liveHarness({ feed: [game('WaitingForPlayers')], warapp: warapp(asked), pages: ME_PAGE });
    res = await h.call('warapp_trade_view', { game_id: GAME, player: BOB.feed });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not being played/i);
    expect(asked).toEqual([]);
  });

  it('refuses a player id that is not a GameFeed id', async () => {
    h = await liveHarness({ feed: [game()], warapp: warapp([]), pages: ME_PAGE });
    const res = await h.call('warapp_trade_view', { game_id: GAME, player: 'Bob' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not a GameFeed player id/);
  });

  it('refuses when the signed-in account cannot be read', async () => {
    h = await liveHarness({ feed: [game()], warapp: warapp([]) });
    const res = await h.call('warapp_trade_view', { game_id: GAME, player: BOB.feed });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/signed in/i);
  });

  it('says when the teams could not be read', async () => {
    h = await liveHarness({ feed: [game()], warapp: warapp([]), pages: ME_PAGE });
    const p = payload(await h.call('warapp_trade_view', { game_id: GAME, player: BOB.feed }));
    expect((p.warnings as string[]).some((w) => /team/i.test(w))).toBe(true);
  });
});

describe('capFogged', () => {
  it('lists those bordering the player first, then by id, at most MAX_FOGGED_LISTED, with the whole count', () => {
    const ids = Array.from({ length: 30 }, (_, i) => 100 - i);
    const r = capFogged(ids, (id) => id === 90 || id === 75);
    expect(r.foggedBesideMeCount).toBe(30);
    expect(r.foggedBesideMe).toHaveLength(MAX_FOGGED_LISTED);
    expect(r.foggedBesideMe.slice(0, 3)).toEqual([75, 90, 71]);
  });
});
