// Chat reactions and shared images (#634): warapp_get_chat and warapp_chat_inbox report each message's images and
// reactions (other players' words, delimited), and warapp_react_to_message adds or removes my reaction with
// SetReaction (287), confirm-gated. Synthetic ids, names and messages only; nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, writeReaction, type SyntheticMessage, type SyntheticReaction } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const SIGNED_IN_ANN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min));

const CHAT: SyntheticMessage[] = [
  { id: 1, date: at(1), from: ANN.inGame, text: 'gl hf', turn: 1 },
  {
    id: 2,
    date: at(2),
    from: BOB.inGame,
    text: 'look at this',
    turn: 1,
    images: ['abc123'],
    reactions: [
      { by: ANN.inGame, name: 'Ann', type: 2 },
      { by: 4242, name: 'Spectator Sam', type: 3 },
    ],
  },
];

function feedGame(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '2', players, ...extra };
}

type Sent = { target: number; messageId: string | null; extra: number; type: number; add: boolean };
type Reply = Partial<ReplyFrame> | { status: number; body: string; url: string };

/** A fake war.app: GameRefresh answers `chat`; SetReaction records what came and answers `reply` (default: the reactions after it). */
function warapp(opts: { chat?: SyntheticMessage[]; reply?: (sent: Sent) => Reply } = {}) {
  const sent: Sent[] = [];
  const chat = opts.chat ?? CHAT;
  const handler = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, chat) };
    if (req.method === Method.SetReaction) {
      const r = req.body;
      const s: Sent = { target: r.u8(), messageId: r.string(), extra: r.int32(), type: r.u8(), add: r.bool() };
      sent.push(s);
      if (opts.reply) return opts.reply(s) as Partial<ReplyFrame>;
      const before = chat.find((m) => String(m.id) === s.messageId)?.reactions ?? [];
      const others = before.filter((x) => !(x.by === ANN.inGame && x.type === s.type));
      const after: SyntheticReaction[] = s.add ? [...others, { by: ANN.inGame, name: 'Ann', type: s.type }] : others;
      return { body: (w) => w.bool(true).list(after, (ww, x) => writeReaction(ww.bool(true), x)) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, handler };
}

const methods = () => h!.exchanges.map((e) => e.request.method);

async function confirmed(args: Record<string, unknown>) {
  const preview = payload(await h!.call('warapp_react_to_message', args));
  expect(preview.confirmToken).toEqual(expect.any(String));
  return h!.call('warapp_react_to_message', { ...args, confirmToken: preview.confirmToken });
}

describe('the chat reads show images and reactions (#634)', () => {
  it('warapp_get_chat: image references and reactions, names delimited, mine flagged', async () => {
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: warapp().handler });
    const p = payload(await h.call('warapp_get_chat', { game_id: GAME }));
    const messages = p.messages as Array<Record<string, unknown>>;
    const look = messages.find((m) => String(m.text).includes('look at this'))!;
    expect(look.images).toEqual([expect.stringContaining('abc123')]);
    expect(look.images).not.toEqual(['abc123']);
    expect(look.reactions).toEqual([
      { type: 'heart', from: expect.stringContaining('Ann'), fromId: Number(ANN.feed), mine: true },
      { type: 'laugh', from: expect.stringContaining('Spectator Sam'), fromId: null, mine: false },
    ]);
    // A name is never passed through raw.
    expect((look.reactions as Array<{ from: string }>)[1]!.from).not.toBe('Spectator Sam');
    const plain = messages.find((m) => String(m.text).includes('gl hf'))!;
    expect(plain).not.toHaveProperty('images');
    expect(plain).not.toHaveProperty('reactions');
  });

  it('#996: every message of a web read carries its id, the one warapp_react_to_message takes', async () => {
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: warapp().handler });
    const messages = payload(await h.call('warapp_get_chat', { game_id: GAME })).messages as Array<Record<string, unknown>>;
    expect(messages.map((m) => m.id)).toEqual(['1', '2']);
    expect(messages.some((m) => 'idMissing' in m)).toBe(false);
    const inbox = textOf(await h.call('warapp_chat_inbox', { game_ids: [GAME] }));
    expect(inbox).toContain('"id":"2"');
  });

  it('warapp_chat_inbox shows them on the new messages too', async () => {
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: warapp().handler });
    const text = textOf(await h.call('warapp_chat_inbox', { game_ids: [GAME] }));
    expect(text).toContain('abc123');
    expect(text).toContain('"type":"laugh"');
  });
});

describe('warapp_react_to_message (#634)', () => {
  it('is a confirm-gated write, not destructive, idempotent, open-world; adding is verified, removing is not', async () => {
    h = await liveHarness();
    const t = (await h.harness.client.listTools()).tools.find((x) => x.name === 'warapp_react_to_message');
    expect(t?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    expect(t?.description).toMatch(/SetReaction/);
    expect(t?.description).toMatch(/Adding a reaction is VERIFIED live/);
    expect(t?.description).toMatch(/removing one is UNVERIFIED live/);
  });

  it('previews by ids (the message text delimited) and sends nothing until confirmed', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const preview = payload(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '2', reaction: 'thumbs-up' }));
    expect(preview.confirmToken).toEqual(expect.any(String));
    expect(fake.sent).toEqual([]);
    expect(methods()).not.toContain(Method.SetReaction);
    expect(JSON.stringify(preview)).toContain('message 2');
  });

  it('adds my reaction: target 0, the message id, 0, the kind, add; confirmed by the reply', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const p = payload(await confirmed({ game_id: GAME, message_id: '2', reaction: 'thumbs-up' }));
    expect(fake.sent).toEqual([{ target: 0, messageId: '2', extra: 0, type: 0, add: true }]);
    expect(p).toMatchObject({ status: 'reacted', outcome: 'confirmed', gameId: GAME, messageId: '2', reaction: 'thumbs-up' });
    // Adding was verified live (2026-12-11): no unverified note on it.
    expect(p).not.toHaveProperty('unverified');
    expect(p.reactions).toEqual({ 'thumbs-up': 1, heart: 1, laugh: 1 });
    expect(p.mine).toEqual(['heart', 'thumbs-up']);
  });

  it('removes my reaction (`remove: true`), confirmed when the reply no longer has it', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const p = payload(await confirmed({ game_id: GAME, message_id: '2', reaction: 'heart', remove: true }));
    expect(fake.sent).toEqual([{ target: 0, messageId: '2', extra: 0, type: 2, add: false }]);
    expect(p).toMatchObject({ status: 'removed', outcome: 'confirmed' });
    expect(String(p.unverified)).toMatch(/Removing a reaction .*UNVERIFIED live/);
    expect(p.mine).toEqual([]);
  });

  it('refuses a reaction I already have, removing one I do not, and a message not in the chat, before any send', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    expect(textOf(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '2', reaction: 'heart' }))).toMatch(/already/);
    expect(textOf(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '2', reaction: 'angry', remove: true }))).toMatch(
      /no angry reaction of yours/,
    );
    expect(textOf(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '99', reaction: 'heart' }))).toMatch(/not found/);
    expect(fake.sent).toEqual([]);
  });

  it('an automated reaction is refused while WARAPP_CHAT_AUTOMATION is off, before any request', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const text = textOf(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '2', reaction: 'laugh', automated: true }));
    expect(text).toMatch(/automated chat is off/);
    expect(h.exchanges).toEqual([]);
  });

  it("a refusal is war.app's words: nothing changed, never resent", async () => {
    const fake = warapp({ reply: () => ({ error: { code: 639, message: 'x' } }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const text = textOf(await confirmed({ game_id: GAME, message_id: '2', reaction: 'laugh' }));
    expect(text).toMatch(/timed out/);
    expect(fake.sent).toHaveLength(1);
  });

  it('no answer is unknown, never resent; an unreadable reply is accepted; a reply without it unconfirmed', async () => {
    let fake = warapp({ reply: () => ({ status: 502, body: 'bad gateway', url: 'https://war.app/Services' }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    expect(payload(await confirmed({ game_id: GAME, message_id: '2', reaction: 'laugh' }))).toMatchObject({ status: 'unknown', outcome: 'unknown' });
    expect(fake.sent).toHaveLength(1);
    await h.harness.close();

    fake = warapp({ reply: () => ({ body: (w) => w.bool(true).int32(1).bool(true).string('junk') }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    expect(payload(await confirmed({ game_id: GAME, message_id: '2', reaction: 'laugh' }))).toMatchObject({ outcome: 'accepted' });
    await h.harness.close();

    fake = warapp({ reply: () => ({ body: (w) => w.bool(true).list([], () => {}) }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    expect(payload(await confirmed({ game_id: GAME, message_id: '2', reaction: 'laugh' }))).toMatchObject({ outcome: 'unconfirmed' });
  });

  it('an automated reaction goes through with WARAPP_CHAT_AUTOMATION on, marked automated in the preview and result', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler, env: { WARAPP_CHAT_AUTOMATION: 'on' } });
    const args = { game_id: GAME, message_id: '2', reaction: 'laugh', automated: true };
    const preview = payload(await h.call('warapp_react_to_message', args));
    expect(JSON.stringify(preview)).toContain('An automated reaction');
    const p = payload(await h.call('warapp_react_to_message', { ...args, confirmToken: preview.confirmToken }));
    expect(p).toMatchObject({ status: 'reacted', outcome: 'confirmed', automated: true });
    expect(fake.sent).toHaveLength(1);
  });

  it('reacts to a message with no reactions yet, and refuses removing one from it', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    expect(textOf(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '1', reaction: 'laugh', remove: true }))).toMatch(
      /no laugh reaction of yours/,
    );
    const p = payload(await confirmed({ game_id: GAME, message_id: '1', reaction: 'laugh' }));
    expect(p).toMatchObject({ status: 'reacted', outcome: 'confirmed', reactions: { laugh: 1 }, mine: ['laugh'] });
  });

  it('names the game null when GameFeed gives no name', async () => {
    const fake = warapp();
    const game = feedGame();
    delete game.name;
    h = await liveHarness({ feed: [game], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const preview = payload<Record<string, any>>(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '2', reaction: 'laugh' }));
    expect((preview.preview ?? preview).game).toMatchObject({ id: GAME, name: null });
  });

  it("words war.app's refusals of the message, and passes an error it has no words for through", async () => {
    let fake = warapp({ reply: () => ({ error: { code: 773, message: 'x' } }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    expect(textOf(await confirmed({ game_id: GAME, message_id: '2', reaction: 'laugh' }))).toMatch(/can't react to this message \(war.app error 773\)/);
    await h.harness.close();
    fake = warapp({ reply: () => ({ error: { code: 999, message: 'x' } }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const res = await confirmed({ game_id: GAME, message_id: '2', reaction: 'laugh' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).not.toMatch(/can't react/);
    expect(fake.sent).toHaveLength(1);
  });

  it('refuses when the chat was read only from GameFeed (no message ids)', async () => {
    h = await liveHarness({
      feed: [feedGame({ chat: [{ playerID: String(BOB.inGame), message: 'hi', date: '11/1/2026 10:00:00' }] })],
      pages: SIGNED_IN_ANN,
      warapp: () => {
        throw new Error('no web read');
      },
    });
    expect(textOf(await h.call('warapp_react_to_message', { game_id: GAME, message_id: '2', reaction: 'heart' }))).toMatch(/web/);
  });
});
