// Request counts (the audit of 2026-12-04): a read one call makes twice is asked once, and a game fact that cannot
// change once the game has started is asked once per process. Synthetic games only; every id is made up.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { DIPLOMACY2_MOD_ID } from '../src/mod-alliances.js';
import { HISTORY_ASKED_TTL_MS } from '../src/tools/game-facts.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeGameSettings } from './protocol/mods-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const MODS = [
  { ModID: '677', Name: 'Meteor Strike 2' },
  { ModID: String(DIPLOMACY2_MOD_ID), Name: 'Diplomacy 2' },
];

function game(mods: unknown[] = MODS, state = 'Playing'): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state, numberOfTurns: '2', players, settings: { ...(f.settings as Record<string, unknown>), Mods: mods } };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
];

/** Every /Services request, by method; a GameRefresh by what it asks: `details` (nonChat only) or `chat`. */
let seen: string[] = [];
const label = (req: DecodedRequest): string => {
  if (req.method !== Method.GameRefresh) return String(req.method);
  const r = req.body.fork();
  r.int32();
  const [chat, nonChat] = [r.bool(), r.bool()];
  return nonChat && !chat ? 'details' : chat && !nonChat ? 'chat' : 'both';
};
const count = (what: string | number) => seen.filter((s) => s === String(what)).length;

type Routes = Partial<Record<number, (req: DecodedRequest, n: number) => Partial<ReplyFrame>>>;
const routes = (r: Routes) => (req: DecodedRequest, n: number): Partial<ReplyFrame> => {
  seen.push(label(req));
  const f = r[req.method];
  if (!f) throw new Error(`unexpected method ${req.method}`);
  return f(req, n);
};
const details = () => ({
  body: (w: Writer) => writeGameDetailsAndChat(w, null, null, { public: new Map([[677, '<m><e k="s|Storms" v="i|1" /></m>']]), mine: null }),
});
const settings = () => ({ body: (w: Writer) => writeGameSettings(w, new Map([[677, '<m><e k="s|MeteorDamage" v="i|5" /></m>']])) });
const board = () => ({ body: (w: Writer) => writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame]) });
const MOD_ROUTES: Routes = { [Method.GameRefresh]: details, [Method.GetGameSettings]: settings, [Method.GetLatestGameInfo]: board };

const harness = (feed: unknown[], r: Routes = MOD_ROUTES) => {
  seen = [];
  return liveHarness({ feed, pages: ME_PAGE, warapp: routes(r) });
};

describe('mod games: the game details are read once per call', () => {
  it('warapp_plan_turn reads the details once for the surrender check, Diplomacy 2 and the mods view', async () => {
    h = await harness([game()]);
    const res = await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    expect(res.isError, textOf(res)).toBeFalsy();
    const p = payload<{ mods?: Array<{ id: number; publicData: unknown }>; modAlliances?: { read: boolean } }>(res);
    // Every reader still got the details.
    expect(p.mods?.find((m) => m.id === 677)?.publicData).toEqual({ Storms: 1 });
    expect(p.modAlliances).toMatchObject({ read: true });
    expect(count('details')).toBe(1);
  });

  it('warapp_check_plan reads the details once', async () => {
    h = await harness([game()]);
    const res = await h.call('warapp_check_plan', { game_id: GAME, orders: [{ kind: 'deploy', territory: 159, armies: 5 }] });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(count('details')).toBe(1);
  });

  it('the memo is per call: a second call reads the details again', async () => {
    h = await harness([game()]);
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    expect(count('details')).toBe(2);
  });
});

describe("mod games: a started game's mod settings are read once per process", () => {
  it('warapp_get_game and warapp_plan_turn ask GetGameSettings once for a game in play', async () => {
    h = await harness([game()]);
    const first = payload<{ mods?: Array<{ id: number; settings: unknown }> }>(await h.call('warapp_get_game', { game_id: GAME }));
    const second = payload<{ mods?: Array<{ id: number; settings: unknown }> }>(await h.call('warapp_get_game', { game_id: GAME }));
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    expect(first.mods?.find((m) => m.id === 677)?.settings).toEqual({ MeteorDamage: 5 });
    expect(second.mods).toEqual(first.mods);
    expect(count(Method.GetGameSettings)).toBe(1);
  });

  it('a lobby is asked every time', async () => {
    h = await harness([game(MODS, 'WaitingForPlayers')]);
    await h.call('warapp_get_game', { game_id: GAME });
    await h.call('warapp_get_game', { game_id: GAME });
    expect(count(Method.GetGameSettings)).toBe(2);
  });

  it('a failed settings read is not remembered', async () => {
    let n = 0;
    h = await harness([game()], {
      ...MOD_ROUTES,
      [Method.GetGameSettings]: () => {
        if (n++ === 0) throw new Error('boom');
        return settings();
      },
    });
    const failed = payload<{ settingsUnread?: string }>(await h.call('warapp_get_game', { game_id: GAME }));
    const ok = payload<{ mods?: Array<{ id: number; settings: unknown }> }>(await h.call('warapp_get_game', { game_id: GAME }));
    expect(failed.settingsUnread).toBeTruthy();
    expect(ok.mods?.find((m) => m.id === 677)?.settings).toEqual({ MeteorDamage: 5 });
    expect(count(Method.GetGameSettings)).toBe(2);
  });
});

describe('GetHistory that gave nothing is not asked again for a while (per game, account and turn)', () => {
  const historyReads = () => h!.calls.filter((c) => c.url.includes('GetHistory=true')).length;
  const NO_MODS: Routes = { [Method.GameRefresh]: details, [Method.GetLatestGameInfo]: board };

  it('a second plan and a check of the same turn do not ask the empty history again, and plan the same', async () => {
    h = await harness([game([])], NO_MODS);
    const first = payload<{ moves: unknown }>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME }));
    const second = payload<{ moves: unknown }>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME }));
    await h.call('warapp_check_plan', { game_id: GAME, orders: [{ kind: 'deploy', territory: 159, armies: 5 }] });
    expect(second.moves).toEqual(first.moves);
    expect(historyReads()).toBe(1);
  });

  it('an empty answer is remembered for HISTORY_ASKED_TTL_MS only: a later plan of the same turn asks again', async () => {
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    try {
      h = await harness([game([])], NO_MODS);
      await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
      await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
      expect(historyReads()).toBe(1);
      skew = HISTORY_ASKED_TTL_MS + 1000;
      await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
      expect(historyReads()).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('a failed history read is not remembered: the next call asks again', async () => {
    // Every history request, the failed one included (it never reaches the stub's call list).
    let asked = 0;
    seen = [];
    h = await liveHarness({
      feed: [game([])],
      pages: ME_PAGE,
      warapp: routes(NO_MODS),
      beforeFeed: async (url) => {
        if (url.includes('GetHistory=true') && asked++ === 0) throw new Error('network down');
      },
    });
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    // Failed, then answered with nothing (remembered), then not asked.
    expect(asked).toBe(2);
  });
});

describe("warapp_recent_events: a started game's mods are read once per process", () => {
  const feedReads = () => h!.calls.filter((c) => c.url.includes(`GameID=${GAME}`)).length;

  it('a game in play without mods is read from GameFeed once, then known to run none', async () => {
    h = await harness([game([])]);
    const first = payload<Record<string, unknown>>(await h.call('warapp_recent_events', { game_id: GAME }));
    const second = payload<Record<string, unknown>>(await h.call('warapp_recent_events', { game_id: GAME }));
    expect(first).not.toHaveProperty('modActivity');
    expect(second).not.toHaveProperty('modActivity');
    expect(feedReads()).toBe(1);
  });

  it('a lobby is read every time (its mods may still change)', async () => {
    h = await harness([game([], 'WaitingForPlayers')]);
    await h.call('warapp_recent_events', { game_id: GAME });
    await h.call('warapp_recent_events', { game_id: GAME });
    expect(feedReads()).toBe(2);
  });

  it('a game with mods is still read each time (its players and mod names come from the read)', async () => {
    h = await harness([game()]);
    const first = payload<{ modActivity?: unknown }>(await h.call('warapp_recent_events', { game_id: GAME }));
    const second = payload<{ modActivity?: unknown }>(await h.call('warapp_recent_events', { game_id: GAME }));
    expect(first.modActivity).toBeDefined();
    expect(second.modActivity).toEqual(first.modActivity);
    expect(feedReads()).toBe(2);
  });
});
