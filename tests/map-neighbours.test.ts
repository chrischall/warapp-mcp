// warapp_get_map's `neighbours_of` (#791 item 6): a territory's neighbours with their bonuses and, in a game being
// played, each one's owner and armies from the live board under fog. The fixture map and a synthetic board; nothing
// reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { MAX_NEIGHBOURS_OF } from '../src/tools/map.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };

function game(state: string): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state, numberOfTurns: state === 'Playing' ? '2' : '-1', players };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

function warapp(asked: number[]) {
  return (req: DecodedRequest): Partial<ReplyFrame> => {
    asked.push(req.method);
    if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
    return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
  };
}

type Row = Record<string, unknown>;

describe('warapp_get_map neighbours_of (#791)', () => {
  it('a lobby: the neighbours by id and name with their bonus ids, map only, no war.app request', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [game('WaitingForPlayers')], warapp: warapp(asked) });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 'Bolton Moors' }));
    expect(asked).toEqual([]);
    expect(p.territory).toEqual({ id: 158, name: 'Bolton Moors', bonusIds: [116, 212] });
    const rows = p.neighbours as Row[];
    expect(rows.map((r) => r.id)).toEqual([134, 135, 157, 159, 161]);
    expect(rows.find((r) => r.id === 159)).toEqual({ id: 159, name: 'Hornwood', bonusIds: [118, 212] });
    expect(p.board).toBe('none');
    expect(p).not.toHaveProperty('bonuses');
  });

  it('a game being played: owner and armies from the live board, fogged ones say so', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [game('Playing')], warapp: warapp(asked) });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 158 }));
    expect(asked).toEqual([Method.GetLatestGameInfo]);
    expect(p.territory).toEqual({ id: 158, name: 'Bolton Moors', bonusIds: [116, 212], owner: 'Bob', ownerId: Number(BOB.feed), armies: 7 });
    const byId = new Map((p.neighbours as Row[]).map((r) => [r.id, r]));
    expect(byId.get(159)).toEqual({ id: 159, name: 'Hornwood', bonusIds: [118, 212], owner: 'Ann', ownerId: Number(ANN.feed), armies: 6 });
    expect(byId.get(157)).toMatchObject({ owner: 'neutral', ownerId: null, armies: 2 });
    expect(byId.get(135)).toMatchObject({ owner: 'fogged', ownerId: null, armies: null, fogged: true });
    // Not on the board war.app sent: unknown, never guessed.
    expect(byId.get(134)).toMatchObject({ owner: null, ownerId: null, armies: null });
    expect(p.board).toBe('live');
  });

  it('board: false skips the live read', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [game('Playing')], warapp: warapp(asked) });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 158, board: false }));
    expect(asked).toEqual([]);
    expect(p.board).toBe('none');
    expect((p.neighbours as Row[])[0]).not.toHaveProperty('owner');
  });

  it('a failed board read answers the map neighbours and says why the board is missing', async () => {
    h = await liveHarness({
      feed: [game('Playing')],
      warapp: () => ({ error: { code: 1, message: 'nope' } }),
    });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 158 }));
    expect(p.board).toBe('unread');
    expect(typeof p.boardUnread).toBe('string');
    expect((p.neighbours as Row[]).length).toBe(5);
  });

  it('an unknown territory is refused, naming the input', async () => {
    h = await liveHarness({ feed: [game('WaitingForPlayers')] });
    const res = await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 'Nowhere at all' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Nowhere at all/);
  });

  it('a misspelt name: the closest territory and bonus names, each with its kind and id', async () => {
    h = await liveHarness({ feed: [game('WaitingForPlayers')] });
    const res = await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 'Boltan Moors' });
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/Boltan Moors/);
    expect(text).toMatch(/Bolton Moors.{0,4} \(territory 158\)/);
  });

  it('a bonus name: says it is a bonus and lists its member territories', async () => {
    h = await liveHarness({ feed: [game('WaitingForPlayers')] });
    const res = await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 'the flayed man' });
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/is a bonus \(id 116\)/);
    expect(text).toMatch(/Bolton Moors.{0,4} \(158\)/);
  });
});

describe('warapp_get_map neighbours_of as a list', () => {
  it('one entry per item in order, one board read for the whole batch, a miss reported in its entry', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [game('Playing')], warapp: warapp(asked) });
    const p = payload(
      await h.call('warapp_get_map', { game_id: GAME, neighbours_of: [158, 'Hornwod', 'The Flayed Man', 'Hornwood'] }),
    );
    expect(asked).toEqual([Method.GetLatestGameInfo]);
    expect(h.calls.length).toBe(1);
    expect(p.board).toBe('live');
    const results = p.results as Row[];
    expect(results.map((r) => r.input)).toEqual([158, 'Hornwod', 'The Flayed Man', 'Hornwood']);
    expect(results[0]!.territory).toMatchObject({ id: 158, name: 'Bolton Moors', owner: 'Bob', armies: 7 });
    expect((results[0]!.neighbours as Row[]).map((r) => r.id)).toEqual([134, 135, 157, 159, 161]);
    expect(results[1]).toMatchObject({ found: false });
    expect(results[1]!.error).toMatch(/No territory matches/);
    expect((results[1]!.suggestions as Row[])[0]).toEqual({ kind: 'territory', id: 159, name: 'Hornwood' });
    expect(results[2]).toMatchObject({ found: false, bonus: { id: 116, name: 'The Flayed Man' } });
    expect(((results[2]!.bonus as Row).territories as Row[]).map((t) => t.id).sort((a, b) => Number(a) - Number(b))).toEqual([133, 134, 135, 158]);
    expect(results[3]!.territory).toMatchObject({ id: 159, owner: 'Ann', armies: 6 });
    expect(p).not.toHaveProperty('territory');
  });

  it('a lobby list reads no board', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [game('WaitingForPlayers')], warapp: warapp(asked) });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, neighbours_of: ['Bolton Moors'] }));
    expect(asked).toEqual([]);
    expect(p.board).toBe('none');
    expect((p.results as Row[])[0]!.territory).toEqual({ id: 158, name: 'Bolton Moors', bonusIds: [116, 212] });
  });

  it(`refuses more than ${MAX_NEIGHBOURS_OF} entries, and an empty list`, async () => {
    h = await liveHarness({ feed: [game('WaitingForPlayers')] });
    const over = await h.call('warapp_get_map', { game_id: GAME, neighbours_of: Array.from({ length: MAX_NEIGHBOURS_OF + 1 }, () => 158) });
    expect(over.isError).toBe(true);
    expect(textOf(over)).toMatch(new RegExp(`at most ${MAX_NEIGHBOURS_OF}`));
    const empty = await h.call('warapp_get_map', { game_id: GAME, neighbours_of: [] });
    expect(empty.isError).toBe(true);
  });

  it('a part of several names: refused alone as before; in a list its entry says so and the rest answer', async () => {
    h = await liveHarness({ feed: [game('WaitingForPlayers')] });
    const one = await h.call('warapp_get_map', { game_id: GAME, neighbours_of: 'the' });
    expect(one.isError).toBe(true);
    expect(textOf(one)).toMatch(/matches \d+ territories/);
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, neighbours_of: ['the', 158] }));
    const results = p.results as Row[];
    expect(results[0]).toMatchObject({ input: 'the', found: false });
    expect(results[0]!.error).toMatch(/matches \d+ territories/);
    expect(results[0]).not.toHaveProperty('suggestions');
    expect(results[1]).toMatchObject({ found: true, territory: { id: 158 } });
  });
});

