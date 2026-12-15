// The `mod` order: what a mod lets a player buy or a card it added, in warapp_submit_turn, warapp_check_plan,
// warapp_get_my_orders and the mods view. Synthetic games only; the encodings are read from the client bundle and the mods'
// published sources, UNVERIFIED live.
import { afterEach, describe, expect, it } from 'vitest';
import { Writer, type DecodedRequest, type ReplyFrame } from '../src/protocol/codec.js';
import { Method, writeCustomOrder, writePlayCustomCardOrder } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeLatestGameInfo, type SyntheticCard, type SyntheticOrder, type SyntheticTerritory } from './protocol/live-bundle.js';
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
const [WORKER, UTILITY, BEHEMOTH, TAX, FORT] = [639, 1001, 1025, 1061, 1071];
const MODS = [WORKER, UTILITY, BEHEMOTH, TAX, FORT].map((id) => ({ ModID: String(id), Name: `Mod ${id}` }));
const FORT_TYPE = 1000003;
const FORT_CARDS: SyntheticCard[] = [{ id: 'a1'.repeat(16), type: FORT_TYPE }, { id: 'b2'.repeat(16), type: FORT_TYPE }];

function game(opts: { committed?: boolean; mods?: unknown[]; commerce?: boolean } = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann', ...(opts.committed ? { hasCommittedOrders: 'True' } : {}) } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  const settings = { ...(f.settings as Record<string, unknown>), Mods: opts.mods ?? MODS, ...(opts.commerce === false ? {} : { Commerce: { ArmyCostMultiplier: 0 } }) };
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings };
}

const unit = (name: string, owner: number) => ({ kind: 'custom' as const, id: 'c'.repeat(32), owner, health: null, name: JSON.stringify({ Name: name, ModID: 1 }) });
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7, structures: { '1': 3, 'c|1071|Fort': 2 }, units: [unit('Shield', 0)] },
];
const SETTINGS = new Map<number, string>([
  [WORKER, '<m><e k="s|CostToBuyWorker" v="i|40" /><e k="s|MaxWorkers" v="i|1" /><e k="s|NumCities" v="i|5" /></m>'],
  [UTILITY, '<m><e k="s|ShieldEnabled" v="b|1" /></m>'],
  [BEHEMOTH, '<m><e k="s|BehemothMaxSimultaneousPerPlayer" v="i|5" /></m>'],
  [TAX, '<m><e k="s|TaxRate" v="d|0.25" /><e k="s|TaxStartAmount" v="i|0" /></m>'],
  [FORT, '<m><e k="s|NumPieces" v="i|3" /></m>'],
]);
const CARDS = [{ id: 1000001, mod: UTILITY, name: 'Shield' }, { id: FORT_TYPE, mod: FORT, name: 'Fort Card' }];

interface Opts {
  board?: SyntheticTerritory[];
  hand?: SyntheticCard[];
  gold?: number;
  entered?: SyntheticOrder[];
  readBack?: SyntheticOrder[];
  settings?: 'unreadable';
}
function server(opts: Opts = {}) {
  const sent: Uint8Array[] = [];
  const asked: number[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    asked.push(req.method);
    if (req.method === Method.GetLatestGameInfo) {
      const orders = sent.length ? opts.readBack : opts.entered;
      return {
        body: (w) =>
          writeLatestGameInfo(
            w, opts.board ?? BOARD, [ANN.inGame, BOB.inGame], { [ANN.inGame]: opts.hand ?? FORT_CARDS }, undefined, undefined, undefined,
            orders ? { player: ANN.inGame, orders } : null, undefined, { [ANN.inGame]: opts.gold ?? 100 },
          ),
      };
    }
    if (req.method === Method.GetGameSettings) return { body: (w) => (opts.settings ? w.bool(false) : writeGameSettings(w, SETTINGS, CARDS)) };
    if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, null, { public: new Map(), mine: null }) };
    if (req.method === Method.SendOrders) {
      sent.push(req.body.raw(req.body.remaining));
      return { body: (w) => w.bool(true).bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, asked, warapp };
}
async function start(s: ReturnType<typeof server>, over: Parameters<typeof game>[0] = {}) {
  h = await liveHarness({ feed: [game(over), game(over), game({ ...over, committed: true })], pages: ME_PAGE, warapp: s.warapp });
}
type Preview = { confirmToken: string; preview: { warnings?: string[]; willSend: { orders: Record<string, unknown>[] } } };
const submit = (orders: unknown[], more: object = {}) => h!.call('warapp_submit_turn', { game_id: GAME, orders, ...more });
async function commit(orders: unknown[]) {
  const first = await submit(orders);
  expect(first.isError, textOf(first)).toBeFalsy();
  const preview = payload<Preview>(first);
  return { preview, result: await submit(orders, { confirmToken: preview.confirmToken }) };
}
const hex = (fill: (w: Writer) => void) => {
  const w = new Writer();
  fill(w);
  return Buffer.from(w.bytes()).toString('hex');
};

const deploy = (armies: number) => ({ kind: 'deploy', territory: 159, armies });
const BUY = { kind: 'mod', mod: WORKER, action: 'buy-worker', target: 159 };
const PLAY = { kind: 'mod', mod: FORT, action: 'play-fort', target: 161 };
const terr = (id: number) => (lobbyFixture().map as { territories: { id: string; name: string }[] }).territories.find((t) => Number(t.id) === id)!.name;
const READ_BACK: SyntheticOrder[] = [
  { kind: 'deploy', territory: 159, armies: 60 },
  { kind: 'custom-card', card: FORT_CARDS[0]!.id, type: FORT_TYPE, message: 'x', payload: 'BuildFortCard_161', phase: 100 },
  { kind: 'custom', message: 'x', payload: 'BuyWorker_159', gold: 40 },
];

describe('warapp_submit_turn: mod orders', () => {
  it("buys with gold and plays a mod's card, each as the mod's menu sends it, and reads both back", async () => {
    const s = server({ readBack: READ_BACK });
    await start(s);
    const { preview, result } = await commit([BUY, PLAY, deploy(60)]);
    expect(preview.preview.willSend.orders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'mod', mod: WORKER, action: 'buy-worker', gold: 40, target: { id: 159, name: expect.stringMatching(/^⟦/) } }),
        expect.objectContaining({ kind: 'mod', mod: FORT, action: 'play-fort', card: expect.objectContaining({ id: FORT_CARDS[0]!.id }) }),
      ]),
    );
    expect(preview.preview.warnings!.join('\n')).toMatch(/buy-worker of mod 639 on 159, 40 gold; play-fort of mod 1071 on 161: .*UNVERIFIED live/);
    expect(preview.preview.warnings!.join('\n')).not.toMatch(/carryover tax at/);
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(payload(result)).toMatchObject({ status: 'committed', modOrderReadBack: { status: 'verified', orders: [{ mod: WORKER, target: 159 }, { mod: FORT, target: 161 }] } });
    const frame = Buffer.from(s.sent[0]!).toString('hex');
    const fort = hex((w) =>
      writePlayCustomCardOrder(w, { playerId: ANN.inGame, cardId: FORT_CARDS[0]!.id, cardType: FORT_TYPE, message: `Create a fort on ${terr(161)}`, payload: 'BuildFortCard_161', phase: 100 }),
    );
    const worker = hex((w) => writeCustomOrder(w, { playerId: ANN.inGame, message: `Buy a Worker on ${terr(159)}`, payload: 'BuyWorker_159', modId: WORKER, gold: 40 }));
    expect(frame.endsWith(`${fort}01${worker}030000000000`)).toBe(true);
  });

  it('what a purchase costs is gone from the deploys', async () => {
    const s = server({ gold: 100 });
    await start(s);
    const r = await submit([BUY, deploy(61)]);
    expect(r.isError).toBe(true);
    expect(s.sent).toHaveLength(0);
    expect((await submit([BUY, deploy(60)])).isError).toBeFalsy();
  });

  it('fails loudly when the committed orders lack one', async () => {
    const s = server({ readBack: READ_BACK.slice(0, 2) });
    await start(s);
    const { result } = await commit([BUY, PLAY, deploy(60)]);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/buy-worker of mod 639 on 159, 40 gold is missing.*Nothing was resent/);
    expect(s.sent).toHaveLength(1);
  });

  it('warns of the tax on gold left, and of a fort and a Shield where it attacks', async () => {
    await start(server({ gold: 100 }));
    const p = payload<Preview>(await submit([deploy(60), { kind: 'move', from: 159, to: 158, armies: 5 }]));
    const w = p.preview.warnings!.join('\n');
    expect(w).toMatch(/leave 40 gold unspent, and about 10 of it goes to the carryover tax/);
    expect(w).toMatch(/Territory 158 has 2 forts/);
    expect(w).toMatch(/Territory 158 is under a Shield/);
  });

  it.each<[string, object[], RegExp, Opts?, Parameters<typeof game>[0]?]>([
    ['a mod the game does not run', [{ ...BUY, mod: 594 }], /does not run mod 594/],
    ['a mod with no action', [{ ...BUY, mod: TAX }], /no action for mod 1061/],
    ['an unknown action', [{ ...BUY, action: 'x' }], /no action of that name/],
    ['a territory that is not mine', [{ ...BUY, target: 158 }], /158 is not yours/],
    ['a card the host did not enable', [{ ...PLAY, mod: UTILITY, action: 'play-monolith' }], /did not enable/],
    ['a card I do not hold', [{ ...PLAY, mod: UTILITY, action: 'play-shield' }], /You hold no card \(type 1000001\)/],
    ['more plays than I hold cards', [PLAY, PLAY, PLAY], /no card \(type 1000003\) left/],
    ['a second Worker past the limit', [BUY, BUY], /may hold 1 of that unit.*1 more in these orders/],
    ['a Worker when I have one', [BUY], /may hold 1 of that unit at a time and have 1/, { board: [{ ...BOARD[0]!, units: [unit('Worker', ANN.inGame)] }, ...BOARD.slice(1)] }],
    ['more gold than I have', [BUY], /cost 40 gold, but you have 30/, { gold: 30 }],
    ['a purchase in a game without gold', [BUY], /not a commerce game/, {}, { commerce: false }],
    ['gold for a fixed price', [{ ...BUY, gold: 5 }], /takes no `gold`/],
    ['no gold named', [{ ...BUY, mod: BEHEMOTH, action: 'buy-behemoth' }], /needs `gold`/],
    ['an option it does not have', [{ ...BUY, option: '2' }], /takes no `option`/],
    ['settings that cannot be read', [BUY], /could not be read/, { settings: 'unreadable' }],
  ])('refuses %s, sending nothing', async (_what, orders, message, opts, over) => {
    const s = server(opts);
    await start(s, over);
    const r = await submit([deploy(1), ...orders]);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(message);
    expect(textOf(r)).toMatch(/othing was sent/);
    expect(s.sent).toHaveLength(0);
  });

  it('a game whose mods have nothing to check costs no settings read', async () => {
    const s = server();
    await start(s, { mods: [{ ModID: String(WORKER), Name: 'W' }] });
    expect((await submit([deploy(60)])).isError).toBeFalsy();
    expect(s.asked).not.toContain(Method.GetGameSettings);
  });
});

describe('the read-only tools', () => {
  it('check_plan takes the cost out of the deploys and refuses what the submit would', async () => {
    await start(server());
    const r = await h!.call('warapp_check_plan', { game_id: GAME, orders: [BUY, PLAY, deploy(60)] });
    expect(r.isError, textOf(r)).toBeFalsy();
    const { warnings } = payload<{ warnings: string[] }>(r);
    expect(warnings.join('\n')).toMatch(/buy-worker of mod 639 on 159, 40 gold/);
    expect(warnings.join('\n')).not.toMatch(/carryover tax at/);
    const bad = await h!.call('warapp_check_plan', { game_id: GAME, orders: [deploy(1), { ...BUY, target: 158 }] });
    expect(textOf(bad)).toMatch(/158 is not yours/);
  });

  it('get_my_orders gives them back in the shape submit_turn takes', async () => {
    await start(server({ entered: READ_BACK }));
    const { orders, shown } = payload<{ data: { orders: unknown[]; shown: string[] } }>(await h!.call('warapp_get_my_orders', { game_id: GAME })).data;
    expect(orders).toEqual(expect.arrayContaining([{ kind: 'mod', mod: FORT, action: 'play-fort', target: 161 }, { kind: 'mod', mod: WORKER, action: 'buy-worker', target: 159 }]));
    expect(shown.join('\n')).toMatch(/Mod order: play-fort of mod 1071 on ⟦.*⟧ \(161\)/);
  });

  it('get_game lists what each mod lets me do, and the cards it added', async () => {
    await start(server());
    const { mods } = payload<{ mods: { id: number; cards?: unknown; actions?: { action: string }[] }[] }>(await h!.call('warapp_get_game', { game_id: GAME }));
    const of = (id: number) => mods.find((m) => m.id === id)!;
    expect(of(WORKER).actions?.map((a) => a.action)).toEqual(['buy-worker']);
    expect(of(UTILITY).actions?.map((a) => a.action)).toEqual(['play-shield']);
    expect(of(FORT).cards).toEqual([{ cardType: FORT_TYPE, name: '⟦Fort Card⟧' }]);
    expect(of(TAX).actions).toBeUndefined();
  });

  it('the live board shows a mod\'s structures beside the cities', async () => {
    await start(server());
    const text = textOf(await h!.call('warapp_get_live_board', { game_id: GAME, view: 'full' }));
    expect(text).toMatch(/"structures":\s*\{\s*"⟦Fort⟧":\s*2/);
  });
});
