// The planner with mods on: `modAdvice`, the units a move takes along, and this turn's cards in the checks. Synthetic games
// only; UNVERIFIED live.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeLatestGameInfo, type SyntheticCard, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameSettings } from './protocol/mods-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const [DRAGONS, WORKER, UTILITY, FORT] = [594, 639, 1001, 1071];
const DRAGON = 'c'.repeat(32);
const META = JSON.stringify({ Name: 'Green Dragon', ModID: DRAGONS, AttackPower: 120, DefensePower: 80 });
const SETTINGS = new Map<number, string>([
  [WORKER, '<m><e k="s|CostToBuyWorker" v="i|40" /><e k="s|MaxWorkers" v="i|1" /><e k="s|NumCities" v="i|5" /></m>'],
  [UTILITY, '<m><e k="s|ShieldEnabled" v="b|1" /></m>'],
  [FORT, '<m><e k="s|NumPieces" v="i|3" /></m>'],
  [DRAGONS, '<m></m>'],
]);
const CARDS = [{ id: 1000001, mod: UTILITY, name: 'Shield' }, { id: 1000003, mod: FORT, name: 'Fort Card' }];
const HAND: SyntheticCard[] = [{ id: 'a1'.repeat(16), type: 1000003 }, { id: 'b2'.repeat(16), type: 1000001 }];

const board = (over: { dragon?: boolean; fort?: boolean; strong?: boolean } = {}): SyntheticTerritory[] => [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6, ...(over.dragon ? { units: [{ kind: 'custom', id: DRAGON, owner: ANN.inGame, health: 100, name: META }] } : {}) },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: over.strong ? 900 : 3 },
  // Nobody in view is beside this one.
  { id: 9001, fogLevel: 1, owner: ANN.inGame, armies: 1 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7, ...(over.fort ? { structures: { 'c|1071|Fort': 1 } } : {}) },
];

async function start(b: SyntheticTerritory[], opts: { mods?: boolean; settings?: 'unreadable' } = {}) {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) => (i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p));
  const Mods = opts.mods === false ? [] : [DRAGONS, WORKER, UTILITY, FORT].map((id) => ({ ModID: String(id), Name: `Mod ${id}` }));
  const game = { ...f, state: 'Playing', numberOfTurns: '2', players, settings: { ...(f.settings as object), Mods, Commerce: { ArmyCostMultiplier: 0 } } };
  const sent: Uint8Array[] = [];
  const asked: number[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    asked.push(req.method);
    if (req.method === Method.GetLatestGameInfo)
      return { body: (w) => writeLatestGameInfo(w, b, [ANN.inGame, BOB.inGame], { [ANN.inGame]: HAND }, undefined, undefined, undefined, null, undefined, { [ANN.inGame]: 100 }) };
    if (req.method === Method.GetGameSettings) return { body: (w) => (opts.settings ? w.bool(false) : writeGameSettings(w, SETTINGS, CARDS)) };
    if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, null, { public: new Map(), mine: null }) };
    if (req.method === Method.SendOrders) {
      sent.push(req.body.raw(req.body.remaining));
      return { body: (w) => w.bool(true).bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  h = await liveHarness({ feed: [game, game, game], pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` }, warapp });
  return { sent, asked };
}

interface Advice { modAdvice?: { suggestions: { mod?: number; order: Record<string, unknown>; why: string; gold?: number }[]; unread?: string; note: string }; orders: { kind: string }[] }
const plan = async (more: object = {}) => {
  const r = await h!.call('warapp_plan_turn', { game_id: GAME, ...more });
  expect(r.isError, textOf(r)).toBeFalsy();
  return payload<Advice>(r);
};

describe('warapp_plan_turn: modAdvice', () => {
  it('names the purchase and the card worth it, each an order the submit accepts, and keeps them out of `orders`', async () => {
    await start(board({ strong: true }));
    const p = await plan();
    const of = (mod: number) => p.modAdvice!.suggestions.find((s) => s.mod === mod);
    expect(of(WORKER)).toMatchObject({ order: { kind: 'mod', mod: WORKER, action: 'buy-worker' }, gold: 40 });
    expect(of(FORT)).toMatchObject({ order: { kind: 'mod', mod: FORT, action: 'play-fort' } });
    expect(p.orders.some((o) => o.kind === 'mod')).toBe(false);
    const preview = await h!.call('warapp_submit_turn', { game_id: GAME, orders: [of(WORKER)!.order, of(FORT)!.order, { kind: 'deploy', territory: 159, armies: 1 }] });
    expect(preview.isError, textOf(preview)).toBeFalsy();
  });

  it('comes in the structured and the full answers too', async () => {
    await start(board());
    expect((await plan({ structured: true })).modAdvice?.suggestions.length).toBeGreaterThan(0);
    expect((await plan({ view: 'full' })).modAdvice?.suggestions.length).toBeGreaterThan(0);
  });

  it('offers my dragon to an attack, its id in the order', async () => {
    await start(board({ dragon: true }));
    const row = (await plan()).modAdvice!.suggestions.find((s) => s.order.kind === 'move')!;
    expect(row.order).toMatchObject({ from: 159, units: [DRAGON] });
    expect(row.why).toMatch(/⟦Green Dragon⟧/);
  });

  it('says when the settings cannot be read', async () => {
    await start(board(), { settings: 'unreadable' });
    expect((await plan()).modAdvice).toMatchObject({ suggestions: [], unread: expect.any(String) });
  });

  it('is absent, and asks nothing more, in a game without mods', async () => {
    const s = await start(board(), { mods: false });
    expect(await plan()).not.toHaveProperty('modAdvice');
    expect(s.asked).not.toContain(Method.GetGameSettings);
  });
});

describe('a move that takes a unit along', () => {
  const move = (units: unknown) => [{ kind: 'deploy', territory: 159, armies: 1 }, { kind: 'move', from: 159, to: 158, armies: 5, units }];
  it('is checked as one attack with the unit, and captures', async () => {
    await start(board({ dragon: true }));
    const r = await h!.call('warapp_check_plan', { game_id: GAME, orders: move(true) });
    expect(r.isError, textOf(r)).toBeFalsy();
    const without = await h!.call('warapp_check_plan', { game_id: GAME, orders: [{ kind: 'deploy', territory: 159, armies: 1 }, { kind: 'move', from: 159, to: 158, armies: 5 }] });
    const captured = (x: typeof r) => payload<{ plan: { captures: { id: number }[] } }>(x).plan.captures.map((c) => c.id);
    expect(captured(r)).toEqual([158]);
    expect(captured(without)).toEqual([]);
  });

  it('is sent with the unit as it arrived', async () => {
    const s = await start(board({ dragon: true }));
    const first = await h!.call('warapp_submit_turn', { game_id: GAME, orders: move(true) });
    expect(first.isError, textOf(first)).toBeFalsy();
    const { confirmToken } = payload<{ confirmToken: string }>(first);
    await h!.call('warapp_submit_turn', { game_id: GAME, orders: move(true), confirmToken });
    expect(s.sent).toHaveLength(1);
    const frame = Buffer.from(s.sent[0]!);
    expect(frame.includes(Buffer.from(META))).toBe(true);
    expect(textOf(first)).not.toContain('AttackPower');
  });

  it.each([[true, /No mod unit of yours/], [['d'.repeat(32)], /No unit of yours with id/]])('is refused when there is none to take (%s)', async (units, message) => {
    const s = await start(board());
    const r = await h!.call('warapp_submit_turn', { game_id: GAME, orders: move(units) });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(message);
    expect(s.sent).toHaveLength(0);
  });
});

describe('the checks', () => {
  it("count a Shield among this turn's orders", async () => {
    await start(board());
    const rows = async (orders: object[]) => {
      const r = await h!.call('warapp_check_plan', { game_id: GAME, orders, view: 'full', enemy_deploy: 40 });
      expect(r.isError, textOf(r)).toBeFalsy();
      return payload<{ headroom: { territory: unknown; deploy: number | null }[] }>(r).headroom;
    };
    const bare = await rows([{ kind: 'deploy', territory: 159, armies: 1 }]);
    const shielded = await rows([{ kind: 'deploy', territory: 159, armies: 1 }, { kind: 'mod', mod: UTILITY, action: 'play-shield', target: 159 }]);
    const of = (xs: typeof bare) => xs.find((x) => JSON.stringify(x.territory).includes('159'))?.deploy ?? null;
    expect(of(bare)).not.toBeNull();
    expect(of(shielded)).toBeNull();
  });

  it('the plan attacks no fort', async () => {
    await start(board({ fort: true }));
    const { orders } = await plan();
    expect(orders.filter((o) => (o as { to?: number }).to === 158)).toEqual([]);
  });
});

describe('the cards a mod added, by name', () => {
  const PLAY = { kind: 'mod', mod: UTILITY, action: 'play-shield', target: 159 };
  const names = (held: { name: string }[]) => held.map((c) => c.name).sort();

  it('warapp_get_game names them in my hand', async () => {
    await start(board());
    const g = payload<{ cards: { held: { name: string }[] } }>(await h!.call('warapp_get_game', { game_id: GAME }));
    expect(names(g.cards.held)).toEqual(['⟦Fort Card⟧', '⟦Shield⟧']);
  });

  it('warapp_plan_turn names them in my hand', async () => {
    await start(board());
    const p = textOf(await h!.call('warapp_plan_turn', { game_id: GAME, view: 'full' }));
    expect(p).toContain('⟦Fort Card⟧');
    expect(p).not.toContain('Card 1000003');
  });

  it('the submit preview names the card played', async () => {
    await start(board());
    const r = await h!.call('warapp_submit_turn', { game_id: GAME, orders: [PLAY, { kind: 'deploy', territory: 159, armies: 5 }] });
    expect(textOf(r)).toContain('⟦Shield⟧');
    expect(textOf(r)).not.toContain('Card 1000001');
  });

  it('keeps the number when the settings cannot be read, and fails nothing', async () => {
    await start(board(), { settings: 'unreadable' });
    const g = payload<{ cards: { held: { name: string }[] } }>(await h!.call('warapp_get_game', { game_id: GAME }));
    expect(names(g.cards.held)).toEqual(['Card 1000001', 'Card 1000003']);
  });
});
