// warapp_get_map's `neighbours_of` (#791 item 6): a territory's neighbours with their bonuses and, in a game being
// played, each one's owner and armies from the live board under fog. The fixture map and a synthetic board; nothing
// reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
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
});
