// warapp_mod_gift_gold: gold to another player in a game whose mod allows it (Gift Gold Ultra 3, mod 566). Synthetic games
// only; the message's encoding is read from the client bundle and the mod's source, UNVERIFIED live.
import { afterEach, describe, expect, it } from 'vitest';
import { modTableXml, parseModTable, type ModTable, type ModValue } from '../src/mod-data.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeLatestGameInfo } from './protocol/live-bundle.js';
import { writeGameSettings } from './protocol/mods-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const MOD = 566;
const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const table = (o: Record<string, ModValue>): ModTable => new Map(Object.entries(o));

function game(opts: { mods?: unknown[]; commerce?: boolean; bob?: Record<string, string> } = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann', state: 'Playing' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob', state: 'Playing', ...opts.bob } : p,
  );
  const settings = { ...(f.settings as Record<string, unknown>), Mods: opts.mods ?? [{ ModID: String(MOD), Name: 'Gift' }], ...(opts.commerce === false ? {} : { Commerce: { ArmyCostMultiplier: 0 } }) };
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings };
}

const plans = (...rows: Record<string, ModValue>[]) =>
  modTableXml(table({ PayP: table({ Plan: new Map(rows.map((r, i) => [i + 1, table({ ID: ANN.inGame, targetplayer: BOB.inGame, goldsent: 5, cont: 1, ...r })])) }) }));

function server(opts: { settings?: string; gold?: number; before?: string; after?: string; reply?: ModTable | null | 'none' } = {}) {
  const sent: Record<string, unknown>[] = [];
  let before = opts.before;
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetLatestGameInfo) {
      return { body: (w) => writeLatestGameInfo(w, [], [ANN.inGame, BOB.inGame], {}, undefined, undefined, undefined, null, undefined, { [ANN.inGame]: opts.gold ?? 100 }) };
    }
    if (req.method === Method.GetGameSettings) return { body: (w) => writeGameSettings(w, new Map([[MOD, opts.settings ?? '<m><e k="s|Plan" v="i|20" /></m>']])) };
    if (req.method === Method.GameRefresh) {
      const data = sent.length ? opts.after : before;
      return { body: (w) => writeGameDetailsAndChat(w, null, null, { public: data ? new Map([[MOD, data]]) : null, mine: null }) };
    }
    if (req.method === Method.GameCustomMessage) {
      const r = req.body;
      r.int32();
      expect(r.int32()).toBe(MOD);
      r.bool();
      sent.push(Object.fromEntries(parseModTable(r.string()!)!));
      const reply = opts.reply === undefined ? table({ Message: 'Sent', realGold: 30, NewtargetID: BOB.inGame }) : opts.reply;
      if (reply === 'none') throw new Error('no answer');
      return { body: (w) => w.string(reply === null ? null : modTableXml(reply)) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp, change: (xml: string) => (before = xml) };
}
const start = async (s: ReturnType<typeof server>, over: Parameters<typeof game>[0] = {}) => {
  h = await liveHarness({ feed: [game(over)], pages: ME_PAGE, warapp: s.warapp });
};
type Preview = { confirmToken: string; summary?: string; preview: Record<string, unknown> };
const call = (args: object) => h!.call('warapp_mod_gift_gold', { game_id: GAME, ...args });
async function run(args: object, between?: () => void) {
  const first = await call(args);
  expect(first.isError, textOf(first)).toBeFalsy();
  const preview = payload<Preview>(first);
  between?.();
  return { preview, result: await call({ ...args, confirmToken: preview.confirmToken }) };
}

describe('warapp_mod_gift_gold', () => {
  it('gives gold once, from me, and reports what arrived', async () => {
    const s = server();
    await start(s);
    const { preview, result } = await run({ player: 'Bob', gold: 30, message: 'for the wall' });
    expect(JSON.stringify(preview)).toMatch(/30 of your 100 gold goes to player 7176543229 at once\. It cannot be taken back/);
    expect(JSON.stringify(preview)).not.toMatch(/taxes it/);
    expect(s.sent).toEqual([expect.objectContaining({ ourID: ANN.inGame, TargetPlayerID: BOB.inGame, Gold: 30, setup: 0, Desc: 'for the wall', reveal: false })]);
    expect(payload(result)).toMatchObject({ status: 'given', outcome: 'confirmed', player: Number(BOB.feed), gold: 30, received: 30, modSaid: '⟦Sent⟧' });
  });

  it('sends nothing before the confirmation', async () => {
    const s = server();
    await start(s);
    payload(await call({ player: 'Bob', gold: 30 }));
    expect(s.sent).toEqual([]);
  });

  it('repeats for a number of turns or until cancelled, and names the tax', async () => {
    const s = server({ settings: '<m><e k="s|Plan" v="i|20" /><e k="s|Percent" v="i|50" /></m>' });
    await start(s);
    const { preview } = await run({ player: 'Bob', gold: 30, repeat: 5 });
    expect(JSON.stringify(preview)).toMatch(/every turn, 5 turns in all.*at most 15 arrives.*cannot be cancelled/);
    await run({ player: 'Bob', gold: 30, repeat: 'until-cancelled' });
    expect(s.sent).toEqual([expect.objectContaining({ Gold: 0, setgold: 30, setturn: 5, Cont: true, setup: 2 }), expect.objectContaining({ setgold: 30, Cont: false, setup: 2 })]);
  });

  it('a gift the mod refuses is not applied; an answer that does not read, or none, is never a success', async () => {
    await start(server({ reply: table({ Message: 'You have less then 30 gold' }) }));
    expect(payload((await run({ player: 'Bob', gold: 30 })).result)).toMatchObject({ status: 'not_given', outcome: 'not_applied' });
    await h!.harness.close();
    await start(server({ reply: null }));
    expect(payload((await run({ player: 'Bob', gold: 30 })).result)).toMatchObject({ outcome: 'unconfirmed' });
    await h!.harness.close();
    await start(server({ reply: 'none' }));
    expect(payload((await run({ player: 'Bob', gold: 30 })).result)).toMatchObject({ outcome: 'unknown' });
  });

  it('cancels my repeated gift, confirmed once the list no longer has it', async () => {
    const s = server({ before: plans({ ID: 999 }, {}), after: plans({ ID: 999 }), reply: table({ Message: 'Payment Plan removed' }) });
    await start(s);
    const { result } = await run({ action: 'cancel' });
    expect(s.sent).toEqual([expect.objectContaining({ setup: 5, planid: 2, ourID: ANN.inGame })]);
    expect(payload(result)).toMatchObject({ status: 'cancelled', outcome: 'confirmed', plan: 2 });
  });

  it.each([
    ['moved to another number', plans({}, { ID: 999 })],
    ['is another gift under the same number', plans({ ID: 999 }, { goldsent: 77 })],
  ])('refuses a cancellation when the gift %s since the preview', async (_what, now) => {
    const s = server({ before: plans({ ID: 999 }, {}) });
    await start(s);
    const { result } = await run({ action: 'cancel' }, () => s.change(now));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Nothing was sent|nothing was sent/);
    expect(s.sent).toEqual([]);
  });

  it.each<[string, object, RegExp, Parameters<typeof server>[0]?, Parameters<typeof game>[0]?]>([
    ['more gold than I have', { player: 'Bob', gold: 101 }, /You have 100 gold/],
    ['a gift to myself', { player: 'Ann', gold: 5 }, /to yourself/],
    ['a player out of the game', { player: 'Bob', gold: 5 }, /no longer playing/, {}, { bob: { state: 'SurrenderAccepted' } }],
    ['a gift without gold', { player: 'Bob' }, /needs `player` and `gold`/],
    ['more turns than the host allows', { player: 'Bob', gold: 5, repeat: 21 }, /at most 20 turns/],
    ['a game without such a mod', { player: 'Bob', gold: 5 }, /no mod that lets players give gold/, {}, { mods: [] }],
    ['a game without gold', { player: 'Bob', gold: 5 }, /not a commerce game/, {}, { commerce: false }],
    ["another player's repeated gift", { action: 'cancel', plan: 1 }, /no repeated gift 1/, { before: plans({ ID: 999 }) }],
    ['a timed gift', { action: 'cancel' }, /lets nobody cancel it/, { before: plans({ cont: 2 }) }],
    ['an unnamed one of two', { action: 'cancel' }, /Name the repeated gift/, { before: plans({}, {}) }],
    ['an automated gift', { player: 'Bob', gold: 5, automated: true }, /WARAPP_CHAT_AUTOMATION/],
  ])('refuses %s', async (_what, args, message, opts, over) => {
    const s = server(opts);
    await start(s, over);
    const r = await call(args);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(message);
    expect(s.sent).toEqual([]);
  });
});
