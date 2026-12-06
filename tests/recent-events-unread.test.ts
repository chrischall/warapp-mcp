// warapp_recent_events must not read "nothing happened" when it could not know: an empty list from a push socket that
// never ran, is down, or does not watch the game says why (`eventsUnread`), and with `game_id` it falls back to what the
// board cache knows of the last turn. A live, quiet socket's empty list stays plain. Synthetic ids, no war.app call.
import { afterEach, describe, expect, it } from 'vitest';
import { decodeRequest, fromHex } from '../src/protocol/codec.js';
import { writeBoardCache } from '../src/trend.js';
import { eventsUnreadReason } from '../src/tools/push.js';
import type { TerritoryState } from '../src/board.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { fakeSocketIo, type FakeSocketIo } from './push/fake-socket.js';

const GAME = 12345678;
const ANN = '3312345644';
const ANN_ID = 3312345644;
const OTHER = 1000; // made-up id of another player
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN}</p>` };

function game(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) => (i === 0 ? { ...p, id: ANN, name: 'Ann', hasCommittedOrders: 'True' } : p));
  return { ...f, id: String(GAME), state: 'Playing', numberOfTurns: '2', players, ...extra };
}

let h: Harness | undefined;
let socket: FakeSocketIo | undefined;
afterEach(async () => {
  socket?.close();
  await h?.harness.close();
  h = undefined;
  socket = undefined;
});

const flush = () => new Promise((r) => setTimeout(r, 0));
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (cond()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${what}`);
}
const subscribes = (s: FakeSocketIo) =>
  s.posts
    .filter((p) => p.body.startsWith('3:::'))
    .map((p) => {
      const req = decodeRequest(fromHex(p.body.slice(4)), { hasAuth: false });
      req.body.bool();
      return req.body.list((r) => r.string());
    });

const held = (territoryId: number, playerId: number, armies = 3): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });

describe('warapp_recent_events: an empty list it could not know is never complete', () => {
  it('with no push socket running, says why the list is empty and that it is not "no events"', async () => {
    socket = fakeSocketIo();
    h = await liveHarness({ feed: [game()], pages: ME_PAGE, socket });
    const p = payload(await h.call('warapp_recent_events', {}));
    expect(p.events).toEqual([]);
    expect(p.eventsUnread).toMatchObject({ reason: 'push-not-started', since: null });
    expect(String((p.eventsUnread as { line: string }).line)).toMatch(/not .*no events/i);
  });

  it('with game_id and no socket, falls back to the board cache: the last turn, territories lost and gained', async () => {
    socket = fakeSocketIo();
    h = await liveHarness({ feed: [game()], pages: ME_PAGE, socket });
    // Turn 2's board: 1 and 2 mine, 3 the other's; turn 3's (now): 1 mine, 2 and 3 the other's... and 3 back to me.
    await writeBoardCache(h.dataDir, GAME, ANN_ID, 2, { source: 'browser', verified: true, territories: [held(1, ANN_ID), held(2, ANN_ID), held(3, OTHER)] });
    await writeBoardCache(h.dataDir, GAME, ANN_ID, 3, { source: 'browser', verified: true, territories: [held(1, ANN_ID), held(2, OTHER), held(3, ANN_ID)] });
    const p = payload(await h.call('warapp_recent_events', { game_id: GAME }));
    expect(p.events).toEqual([]);
    expect(p.eventsUnread).toMatchObject({ reason: 'push-not-started', since: null });
    expect(p.lastTurn).toMatchObject({
      source: 'board-cache',
      fromTurn: 2,
      toTurn: 3,
      current: true,
      territoriesLost: [{ territoryId: 2, to: OTHER }],
      territoriesGained: [{ territoryId: 3, from: OTHER }],
    });
  });

  it("the board cache's broken bonuses are judged at the game's values: a bonus the game overrides to 0 is never broken", async () => {
    // Bonus 118 (+2 on the map) is 159, 161 and 157: all Ann's on turn 2, 157 the other's on turn 3.
    const run = async (overrides: unknown[]) => {
      socket?.close();
      await h?.harness.close();
      socket = fakeSocketIo();
      const g = game();
      h = await liveHarness({ feed: [{ ...g, settings: { ...(g.settings as Record<string, unknown>), OverriddenBonuses: overrides } }], pages: ME_PAGE, socket });
      await writeBoardCache(h.dataDir, GAME, ANN_ID, 2, { source: 'browser', verified: true, territories: [held(159, ANN_ID), held(161, ANN_ID), held(157, ANN_ID)] });
      await writeBoardCache(h.dataDir, GAME, ANN_ID, 3, { source: 'browser', verified: true, territories: [held(159, ANN_ID), held(161, ANN_ID), held(157, OTHER)] });
      return payload(await h.call('warapp_recent_events', { game_id: GAME })).lastTurn as { bonusesBroken: { bonusId: number; value: number }[] };
    };
    expect((await run([])).bonusesBroken).toEqual([{ bonusId: 118, value: 2 }]);
    expect((await run([{ bonusID: 118, value: 5 }])).bonusesBroken).toEqual([{ bonusId: 118, value: 5 }]);
    expect((await run([{ bonusID: 118, value: 0 }])).bonusesBroken).toEqual([]);
  });

  it('with game_id and no cached boards, says there is nothing to fall back on', async () => {
    socket = fakeSocketIo();
    h = await liveHarness({ feed: [game()], pages: ME_PAGE, socket });
    const p = payload(await h.call('warapp_recent_events', { game_id: GAME }));
    expect(p.eventsUnread).toMatchObject({ reason: 'push-not-started' });
    expect(p.lastTurn).toBeUndefined();
    expect(String((p.eventsUnread as { line: string }).line)).toMatch(/warapp_plan_turn/);
  });

  it('a live, quiet socket watching the game gives a plain empty list, with the time it has listened since', async () => {
    socket = fakeSocketIo();
    h = await liveHarness({ feed: [game()], pages: ME_PAGE, socket });
    const ac = new AbortController();
    const waiting = h.harness.client.callTool({ name: 'warapp_wait_for_turn', arguments: { game_ids: [GAME], timeout_seconds: 600 } }, { signal: ac.signal });
    await until(() => subscribes(socket!).length === 1, 'subscribe');
    await socket.idle();
    let p = payload(await h.call('warapp_recent_events', {}));
    for (let i = 0; i < 50 && !(p.listening as { since?: unknown }).since; i++) {
      await flush();
      p = payload(await h.call('warapp_recent_events', {}));
    }
    expect(p.events).toEqual([]);
    expect(p.eventsUnread).toBeUndefined();
    expect((p.listening as { since: Record<string, string> }).since[String(GAME)]).toMatch(/^\d{4}-\d\d-\d\dT/);
    // A game the socket does not watch: unknown, not quiet.
    p = payload(await h.call('warapp_recent_events', { game_id: 77 }));
    expect(p.eventsUnread).toMatchObject({ reason: 'game-not-watched' });
    ac.abort();
    await expect(waiting).rejects.toThrow();
  });
});

describe('eventsUnreadReason', () => {
  const st = (over: Partial<Parameters<typeof eventsUnreadReason>[0]> = {}) => ({ started: true, connected: true, watching: [GAME], ...over });
  it('names why the socket did not cover the window, and nothing when it did', () => {
    expect(eventsUnreadReason(st({ started: false, connected: false, watching: [] }), undefined)).toBe('push-not-started');
    expect(eventsUnreadReason(st({ connected: false }), GAME)).toBe('push-not-connected');
    expect(eventsUnreadReason(st({ watching: [] }), undefined)).toBe('no-games-watched');
    expect(eventsUnreadReason(st(), undefined)).toBeUndefined();
    // Watched, but its Subscribe has not gone through: not yet listening.
    expect(eventsUnreadReason(st(), GAME)).toBe('game-not-watched');
    expect(eventsUnreadReason(st({ listeningSince: { [String(GAME)]: '2026-01-01T00:00:00.000Z' } }), GAME)).toBeUndefined();
  });
});
