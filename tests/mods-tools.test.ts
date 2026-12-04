// #860: any mod's settings and public data in warapp_get_game and warapp_plan_turn, and the events and custom units mods
// leave in warapp_recent_events. A synthetic game runs mods 677 and 336; its GetGameSettings carries 677's settings, its
// details (GameRefresh) 677's public data, and its board an event and a custom unit. Every id, name and value is made up.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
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
const MODS = [{ ModID: '336', Name: 'Local Deployment Helper' }, { ModID: '677', Name: 'Meteor Strike 2' }];

function game(mods: unknown[] = MODS): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings: { ...(f.settings as Record<string, unknown>), Mods: mods } };
}

const SETTINGS = '<m><e k="s|MeteorDamage" v="i|5" /><e k="s|Note" v="s|hello &quot;all&quot;" /></m>';
const PUBLIC = '<m><e k="s|NormalStormsLastTurn" v="i|1" /></m>';

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 0, units: [{ kind: 'custom', id: 'c'.repeat(32), owner: 0, health: 5, name: '{"Name":"Alien","ModID":677}' }] },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
];

type Routes = Partial<Record<number, (req: DecodedRequest, n: number) => Partial<ReplyFrame>>>;
let seen: number[] = [];
const routes = (r: Routes) => (req: DecodedRequest, n: number): Partial<ReplyFrame> => {
  seen.push(req.method);
  const f = r[req.method];
  if (!f) throw new Error(`unexpected method ${req.method}`);
  return f(req, n);
};
const settingsReply = (req: DecodedRequest) => {
  expect(req.email).toBeNull();
  expect(req.body.int32()).toBe(GAME);
  return { body: (w: Writer) => writeGameSettings(w, new Map([[677, SETTINGS], [336, '<Root/>']])) };
};
const detailsReply = () => ({
  body: (w: Writer) => writeGameDetailsAndChat(w, null, null, { public: new Map([[677, PUBLIC]]), mine: null }),
});
const boardReply = () => ({
  body: (w: Writer) =>
    writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame], {}, undefined, undefined, {
      index: 1,
      orders: [
        { player: 0, order: { kind: 'event', message: 'Meteor landed on 157', mod: 677, changes: [{ territory: 157, setArmiesTo: 0 }] } },
        { player: ANN.inGame, order: { kind: 'deploy', territory: 159, armies: 2 } },
      ],
    }),
});

const harness = (r: Routes, mods: unknown[] = MODS, feed?: unknown[]) => {
  seen = [];
  return liveHarness({ feed: feed ?? [game(mods)], pages: ME_PAGE, warapp: routes(r) });
};

interface ModsBlock {
  mods?: Array<{ id: number; name: string | null; known?: { changesTurnRules: boolean; note: string }; settings: unknown; publicData: unknown }>;
  settingsUnread?: string;
  publicDataUnread?: string;
  modsNote?: string;
}

describe('warapp_get_game: every mod with its settings and public data (#860)', () => {
  it('shows each mod, its known note, its settings and public data as plain keys and values', async () => {
    h = await harness({ [Method.GetGameSettings]: settingsReply, [Method.GameRefresh]: detailsReply });
    const p = payload<ModsBlock>(await h.call('warapp_get_game', { game_id: GAME }));
    expect(p.mods).toEqual([
      expect.objectContaining({ id: 336, name: '⟦Local Deployment Helper⟧', settings: {}, publicData: {}, known: expect.objectContaining({ changesTurnRules: false }) }),
      expect.objectContaining({
        id: 677,
        name: '⟦Meteor Strike 2⟧',
        settings: { MeteorDamage: 5, Note: '⟦hello ʺallʺ⟧' },
        publicData: { NormalStormsLastTurn: 1 },
        known: expect.objectContaining({ changesTurnRules: true }),
      }),
    ]);
    expect(p.modsNote).toMatch(/UNVERIFIED live/);
    expect(seen.filter((m) => m !== Method.GetLatestGameInfo).sort()).toEqual([Method.GameRefresh, Method.GetGameSettings].sort());
  });

  it('a game without mods makes no request', async () => {
    h = await harness({}, []);
    const p = payload<ModsBlock>(await h.call('warapp_get_game', { game_id: GAME }));
    expect(p.mods).toBeUndefined();
    expect(seen.filter((m) => m === Method.GameRefresh || m === Method.GetGameSettings)).toEqual([]);
  });

  it('a failed read is said, never an error', async () => {
    h = await harness({
      [Method.GetGameSettings]: () => {
        throw new Error('boom');
      },
      [Method.GameRefresh]: () => ({ body: (w: Writer) => w.bool(false) }),
    });
    const p = payload<ModsBlock>(await h.call('warapp_get_game', { game_id: GAME }));
    expect(p.mods?.map((m) => [m.settings, m.publicData])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(p.settingsUnread).toBeTruthy();
    expect(p.publicDataUnread).toMatch(/shape/);
  });
});

describe('warapp_plan_turn carries the mods block (#860)', () => {
  it('has the settings beside the known mod note in the warnings', async () => {
    h = await harness({ [Method.GetGameSettings]: settingsReply, [Method.GameRefresh]: detailsReply, [Method.GetLatestGameInfo]: boardReply });
    const p = payload<ModsBlock & { warnings: string[] }>(await h.call('warapp_plan_turn', { game_id: GAME }));
    expect(p.mods?.find((m) => m.id === 677)?.settings).toEqual({ MeteorDamage: 5, Note: '⟦hello ʺallʺ⟧' });
    expect(p.warnings.some((w) => /Meteor Strike 2 \(mod 677\)/.test(w))).toBe(true);
  });
});

describe('warapp_recent_events: mod events and custom units (#860)', () => {
  interface Activity {
    modActivity?: {
      turn?: number;
      events?: Array<Record<string, unknown>> | null;
      customUnits?: Array<Record<string, unknown>> | null;
      eventCounts?: Array<{ shape: string | null; count: number }>;
      unread?: string;
    };
  }

  it("lists the last turn's events and the custom units for a game with mods", async () => {
    h = await harness({ [Method.GetLatestGameInfo]: boardReply });
    const p = payload<Activity>(await h.call('warapp_recent_events', { game_id: GAME }));
    expect(p.modActivity?.turn).toBe(2);
    expect(p.modActivity?.events).toEqual([
      { player: null, message: '⟦Meteor landed on 157⟧', mod: 677, changes: [{ territoryId: 157, setArmiesTo: 0 }] },
    ]);
    // 157 borders Ann's 161: a unit near me, its health read.
    expect(p.modActivity?.customUnits).toEqual([{ name: '⟦Alien⟧', owner: 'neutral', territoryId: 157, mod: 677, health: 5, nearMe: true }]);
    expect(p.modActivity?.eventCounts).toEqual([{ shape: '⟦Meteor landed on <n>⟧', count: 1 }]);
  });

  it('a game without mods, or no game, reads nothing more', async () => {
    h = await harness({}, []);
    expect(payload<Activity>(await h.call('warapp_recent_events', { game_id: GAME })).modActivity).toBeUndefined();
    expect(payload<Activity>(await h.call('warapp_recent_events', {})).modActivity).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('a failed GameFeed read says whether the game runs mods could not be read, never an error (#862)', async () => {
    h = await harness({}, MODS, [{ termsOfUse: 'x', error: 'boom' }]);
    const p = payload<Activity & { modActivity?: { note?: string } }>(await h.call('warapp_recent_events', { game_id: GAME }));
    expect(p.modActivity?.unread).toMatch(/whether it runs mods/);
    expect(p.modActivity?.note).toMatch(/could not be read/);
    expect(seen).toEqual([]);
  });

  it('the description says what it reads (#862)', async () => {
    h = await harness({}, []);
    const tools = await h.harness.client.listTools();
    const d = tools.tools.find((t) => t.name === 'warapp_recent_events')!.description!;
    expect(d).toMatch(/one GameFeed read/);
    expect(d).not.toMatch(/none for a game without mods/);
  });

  it('a failed board read is said, never an error', async () => {
    h = await harness({
      [Method.GetLatestGameInfo]: () => {
        throw new Error('boom');
      },
    });
    expect(payload<Activity>(await h.call('warapp_recent_events', { game_id: GAME })).modActivity?.unread).toBeTruthy();
  });
});

describe('warapp_recent_events: my territories and the units near me first (#860)', () => {
  interface Activity {
    modActivity?: {
      turn?: number;
      events?: Array<{ changes?: Array<{ territoryId: number }> }> | null;
      eventsOmitted?: number;
      eventCounts?: Array<{ shape: string | null; count: number }>;
      mine?: Array<Record<string, unknown>>;
      mineBasis?: string;
      customUnits?: Array<Record<string, unknown>> | null;
      unitsNearBasis?: string;
      note?: string;
    };
  }
  const alien = (id: string, health: number | null) =>
    ({ kind: 'custom', id: id.repeat(32), owner: 0, health, name: '{"Name":"Alien","ModID":677}' }) as const;
  // Board order puts the far unit first: 162 borders none of Ann's land; 158 and 157 border it, 159 is Ann's.
  const NOW: SyntheticTerritory[] = [
    { id: 162, fogLevel: 2, owner: 0, armies: 0, units: [alien('a', 20)] },
    { id: 158, fogLevel: 2, owner: BOB.inGame, armies: 4, units: [alien('b', null)] },
    { id: 157, fogLevel: 2, owner: 0, armies: 0, units: [alien('c', 3)] },
    { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6, units: [alien('d', 1)] },
    { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 1 },
  ];
  const BEFORE: SyntheticTerritory[] = [
    { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
    { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 9 },
  ];
  const meteor = (territory: number, name: string) => ({
    player: 0,
    order: { kind: 'event' as const, message: `Meteor landed on ${name}`, mod: 677, changes: [{ territory, setArmiesTo: territory === 161 ? 1 : 0 }] },
  });
  const board = (previous?: SyntheticTerritory[]) => () => ({
    body: (w: Writer) =>
      writeLatestGameInfo(
        w,
        NOW,
        [ANN.inGame, BOB.inGame],
        {},
        undefined,
        undefined,
        {
          index: 1,
          orders: [meteor(162, "Moat Cailin's Approaches"), meteor(157, "Widow's Watch"), meteor(158, 'Bolton Moors'), meteor(161, 'Sheepshead Hills')],
        },
        undefined,
        previous,
      ),
  });

  it('puts the events on land I held at the start of the turn first, counts them by kind, and says what they did to me', async () => {
    h = await harness({ [Method.GetLatestGameInfo]: board(BEFORE) });
    const a = payload<Activity>(await h.call('warapp_recent_events', { game_id: GAME })).modActivity!;
    expect(a.events?.map((e) => e.changes?.[0]?.territoryId)).toEqual([161, 162, 157, 158]);
    expect(a.eventCounts).toEqual([{ shape: '⟦Meteor landed on <territory>⟧', count: 4 }]);
    expect(a.mineBasis).toBe('turn-start');
    expect(a.mine).toEqual([{ territoryId: 161, name: '⟦Sheepshead Hills⟧', events: 1, armiesBefore: 9, armiesAfter: 1 }]);
    // Near me first (on or beside my land), by health; then the rest, by health where it reads, else in board order.
    expect(a.customUnits?.map((u) => [u.territoryId, u.health ?? null, u.nearMe ?? false])).toEqual([
      [157, 3, true],
      [159, 1, true],
      [158, null, true],
      [162, 20, false],
    ]);
    expect(a.unitsNearBasis).toBe('map');
  });

  it("without last turn's standing, judges my land by what I hold now, and says so", async () => {
    h = await harness({ [Method.GetLatestGameInfo]: board() });
    const a = payload<Activity>(await h.call('warapp_recent_events', { game_id: GAME })).modActivity!;
    expect(a.mineBasis).toBe('now');
    expect(a.events?.[0]?.changes?.[0]?.territoryId).toBe(161);
    expect(a.mine).toEqual([{ territoryId: 161, name: '⟦Sheepshead Hills⟧', events: 1, armiesAfter: 1 }]);
    expect(a.note).toMatch(/hold now/);
  });

  it('without the map, near means on my land, and says so', async () => {
    const noMap = { ...game() };
    delete (noMap as { map?: unknown }).map;
    h = await harness({ [Method.GetLatestGameInfo]: board(BEFORE) }, MODS, [noMap]);
    const a = payload<Activity>(await h.call('warapp_recent_events', { game_id: GAME })).modActivity!;
    expect(a.unitsNearBasis).toBe('on-my-territories');
    expect(a.customUnits?.map((u) => [u.territoryId, u.nearMe ?? false])).toEqual([
      [159, true],
      [162, false],
      [157, false],
      [158, false],
    ]);
    // No names without the map; the shapes still count the numbers out.
    expect(a.mine).toEqual([{ territoryId: 161, events: 1, armiesBefore: 9, armiesAfter: 1 }]);
    // One more GameFeed read for the map, which also had none.
    expect(h.calls).toHaveLength(2);
  });
});
