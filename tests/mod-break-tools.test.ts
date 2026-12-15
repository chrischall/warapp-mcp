// Breaking a mod alliance: a `break_alliance` order in warapp_submit_turn and warapp_check_plan, as the Diplomacy 2
// plugin (mod 191) writes it. Synthetic games only, UNVERIFIED live.
import { afterEach, describe, expect, it } from 'vitest';
import { Writer, type DecodedRequest, type ReplyFrame } from '../src/protocol/codec.js';
import { Method, writeCustomOrder } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticOrder, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const MOD = 191;
const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

function game(opts: { committed?: boolean; mods?: unknown[] } = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann', ...(opts.committed ? { hasCommittedOrders: 'True' } : {}) } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  const mods = opts.mods ?? [{ ModID: String(MOD), Name: 'Diplomacy 2' }];
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings: { ...(f.settings as Record<string, unknown>), Mods: mods } };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];
const ALLIED = `<m><e k="s|Alliances"><v><e k="d|1.0"><v><e k="s|ID" v="d|2.0" /><e k="s|PlayerOne" v="d|${BOB.inGame}.0" /><e k="s|PlayerTwo" v="d|${ANN.inGame}.0" /></v></e></v></e></m>`;
const PAYLOAD = `Diplomacy2_BreakAlliance_${BOB.inGame}`;

/** `entered`: my orders on war.app before the send; `readBack`: after it. */
function server(opts: { pub?: string; entered?: SyntheticOrder[]; readBack?: SyntheticOrder[] } = {}) {
  const sent: Uint8Array[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetLatestGameInfo) {
      const orders = sent.length ? opts.readBack : opts.entered;
      return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame], {}, undefined, undefined, undefined, orders ? { player: ANN.inGame, orders } : null) };
    }
    if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, null, { public: new Map([[MOD, opts.pub ?? ALLIED]]), mine: null }) };
    if (req.method === Method.SendOrders) {
      sent.push(req.body.raw(req.body.remaining));
      return { body: (w) => w.bool(true).bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp };
}

const DEPLOY = { kind: 'deploy', territory: 159, armies: 5 };
const BREAK = { kind: 'break_alliance', player: 'Bob' };
const back: SyntheticOrder[] = [{ kind: 'deploy', territory: 159, armies: 5 }, { kind: 'custom', message: 'Breaking alliance with Bob', payload: PAYLOAD }];
type Preview = { confirmToken: string; preview: { warnings?: string[]; willSend: { orders: Record<string, unknown>[] } } };

async function start(s: ReturnType<typeof server>, over: Record<string, unknown> = {}) {
  h = await liveHarness({ feed: [game(over), game(over), game({ ...over, committed: true })], pages: ME_PAGE, warapp: s.warapp });
}
async function commit(orders: unknown[]) {
  const args = { game_id: GAME, orders };
  const p = payload<Preview>(await h!.call('warapp_submit_turn', args));
  expect(p.confirmToken).toEqual(expect.any(String));
  return { preview: p, result: await h!.call('warapp_submit_turn', { ...args, confirmToken: p.confirmToken }) };
}

describe('warapp_submit_turn: break_alliance', () => {
  it("sends the mod's own order last, says what it does, and reads it back", async () => {
    const s = server({ readBack: back });
    await start(s);
    const { preview, result } = await commit([BREAK, DEPLOY]);
    const warnings = preview.preview.warnings!.join('\n');
    expect(warnings).toMatch(/breaks your Diplomacy 2 alliance with player 7176543229.*end of this turn.*from the next turn/s);
    expect(warnings).not.toMatch(/Bob/);
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(payload(result)).toMatchObject({ status: 'committed', outcome: 'confirmed', allianceBreakReadBack: { status: 'verified', players: [Number(BOB.feed)] } });
    const w = new Writer();
    writeCustomOrder(w, { playerId: ANN.inGame, message: 'Breaking alliance with Bob', payload: PAYLOAD, modId: MOD });
    const order = Buffer.from(w.bytes()).toString('hex');
    expect(s.sent).toHaveLength(1);
    // The order, then the turn number and SendOrders' two bools.
    expect(Buffer.from(s.sent[0]!).toString('hex').endsWith(`${order}030000000000`)).toBe(true);
  });

  it('fails loudly when the committed orders do not hold the break', async () => {
    const s = server({ readBack: back.slice(0, 1) });
    await start(s);
    const { result } = await commit([DEPLOY, BREAK]);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/the break of your alliance with player 7176543229 is missing.*Nothing was resent/);
    expect(s.sent).toHaveLength(1);
  });

  it.each([
    ['a player I have no alliance with', {}, '<m></m>', /no Diplomacy 2 alliance with player 7176543229/],
    ['a game whose mods keep no alliances', { mods: [] }, ALLIED, /runs no mod that keeps alliances/],
    ['alliances that cannot be read', {}, 'garbage', /could not be read/],
  ])('refuses %s, sending nothing', async (_what, over, pub, message) => {
    const s = server({ pub });
    await start(s, over);
    const r = await h!.call('warapp_submit_turn', { game_id: GAME, orders: [DEPLOY, BREAK] });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(message);
    expect(textOf(r)).toMatch(/othing was sent/);
    expect(s.sent).toHaveLength(0);
  });

  it('refuses the same break twice', async () => {
    await start(server());
    const r = await h!.call('warapp_submit_turn', { game_id: GAME, orders: [DEPLOY, BREAK, BREAK] });
    expect(textOf(r)).toMatch(/break the alliance with player 7176543229 twice/);
  });

  it('warns when a break entered in the web client would be dropped, and not when these orders keep it', async () => {
    await start(server({ entered: back }));
    const without = payload<Preview>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: [DEPLOY] }));
    expect(without.preview.warnings!.join('\n')).toMatch(/hold a break of your alliance with player 7176543229.*will drop it.*break_alliance/s);
    const kept = payload<Preview>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: [DEPLOY, BREAK] }));
    expect(kept.preview.warnings!.join('\n')).not.toMatch(/will drop it/);
  });

  it('warns when a recorded truce with that player is still active', async () => {
    await start(server());
    payload(await h!.call('warapp_record_agreement', { game_id: GAME, player: 'Ann', with: 'Bob', status: 'agreed' }));
    const p = payload<Preview>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: [DEPLOY, BREAK] }));
    expect(p.preview.warnings!.join('\n')).toMatch(/agreement with player 7176543229 is still active.*notice/s);
  });
});

describe('warapp_check_plan and warapp_get_my_orders', () => {
  it('check_plan says when the break applies, and refuses one the submit would refuse', async () => {
    await start(server());
    const ok = payload<{ warnings: string[] }>(await h!.call('warapp_check_plan', { game_id: GAME, orders: [DEPLOY, BREAK] }));
    expect(ok.warnings.join('\n')).toMatch(/breaks your Diplomacy 2 alliance with player 7176543229/);
    const bad = await h!.call('warapp_check_plan', { game_id: GAME, orders: [DEPLOY, { kind: 'break_alliance', player: 'Ann' }] });
    expect(bad.isError).toBe(true);
  });

  it('get_my_orders gives the break back in the shape submit_turn takes', async () => {
    await start(server({ entered: back }));
    const p = payload<{ data: { orders: unknown[]; shown: string[] } }>(await h!.call('warapp_get_my_orders', { game_id: GAME })).data;
    expect(p.orders).toContainEqual({ kind: 'break_alliance', player: Number(BOB.feed) });
    expect(p.shown.join('\n')).toMatch(/Break the mod alliance with .*7176543229/);
  });
});
