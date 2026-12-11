// #876 (owner decisions 2026-12-10): warapp_chat_inbox's `mark_read` marks war.app's read marks for exactly what the
// answer returned (never past a new message it did not show), and `short_if_unchanged` answers in a few fields when
// nothing is new by this machine's cursor nor war.app's flags. Synthetic ids and messages only; nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, writeSendChatReply, type SyntheticMessage } from './protocol/chat-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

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
  { id: 2, date: at(2), from: BOB.inGame, text: 'truce?', privateTo: ANN.inGame, turn: 1 },
  { id: 3, date: at(3), from: BOB.inGame, text: 'push north', channel: 1, turn: 2 },
  { id: 4, date: at(4), from: BOB.inGame, text: 'hello', turn: 2 },
  { id: 5, date: at(5), from: BOB.inGame, group: 9, text: 'group line' },
];

function feedGame(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '2', players, ...extra };
}

type Mark = { gameId: number; pub: string | null; team: string | null; priv: Array<[number, string | null]> | null; groups: Array<[number, string | null]> | null };
type Reply = Partial<ReplyFrame> | { status: number; body: string; url: string };

/**
 * A fake war.app: GameRefresh answers `chat`; the game list shows `unread`; a mark clears the flags (unless
 * `keepUnread`) or answers `markReply`; once a mark came in, `listReply` answers the list instead (the read-back).
 */
function warapp(
  opts: { chat?: SyntheticMessage[]; unread?: SyntheticGame['unread']; keepUnread?: boolean; markReply?: () => Reply; listReply?: () => Reply } = {},
) {
  const marks: Mark[] = [];
  const game: SyntheticGame = {
    id: GAME,
    name: 'G',
    lastTurn: 1,
    state: 3,
    players: [],
    unread: opts.unread ?? { public: true, team: true, private: true, group: true },
  };
  const dict = (r: DecodedRequest['body']) => (r.bool() ? [...(r.dict((x) => x.int32(), (x) => x.string()) ?? [])] : null);
  const handler = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, opts.chat ?? CHAT) };
    // The older-message reads (#363, #387): nothing older here.
    if (req.method === Method.RetrieveChat || req.method === Method.RetrievePrivateMessageHistory || req.method === Method.RetrieveGameGroupMessageHistory) {
      return { body: (w) => writeSendChatReply(w, []) };
    }
    if (req.method === Method.GetMyGames) {
      if (marks.length && opts.listReply) return opts.listReply() as Partial<ReplyFrame>;
      return { body: (w) => writeMyGamesReturn(w, [game]) };
    }
    if (req.method === Method.RegisterChatView) {
      const r = req.body;
      marks.push({ gameId: r.int32(), pub: r.string(), team: r.string(), priv: dict(r), groups: dict(r) });
      if (opts.markReply) return opts.markReply() as Partial<ReplyFrame>;
      if (!opts.keepUnread) game.unread = {};
      return { body: (w) => w.bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { marks, handler };
}

const methods = () => h!.exchanges.map((e) => e.request.method);
const games = (p: Record<string, unknown>) => p.games as Array<Record<string, unknown>>;

describe('warapp_chat_inbox mark_read (#876)', () => {
  it('marks every channel the answer showed, then reads the flags back once', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const p = payload(await h.call('warapp_chat_inbox', { game_ids: [GAME], mark_read: true }));
    expect(fake.marks).toEqual([{ gameId: GAME, pub: '4', team: '3', priv: [[BOB.inGame, '2']], groups: [[9, '5']] }]);
    expect(games(p)[0]!.markedRead).toMatchObject({ status: 'read', outcome: 'confirmed', channels: ['public', 'team', 'private', 'unknown'] });
    expect(p.markRead).toMatchObject({ games: 1 });
  });

  it('never marks past a new message the answer left out: a channel with one unshown is held back', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    // limit 1 shows only the newest new message (the group line): the others stay unread on war.app.
    const p = payload(await h.call('warapp_chat_inbox', { game_ids: [GAME], mark_read: true, limit: 1 }));
    expect(fake.marks).toEqual([{ gameId: GAME, pub: '-1', team: '-1', priv: null, groups: [[9, '5']] }]);
    expect(games(p)[0]!.markedRead).toMatchObject({ status: 'partly-marked', outcome: 'accepted', channels: ['unknown'], heldBack: 3 });
  });

  it('sends nothing without mark_read, and refuses mark_read when the signed-in account cannot be read', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    payload(await h.call('warapp_chat_inbox', { game_ids: [GAME] }));
    expect(methods()).not.toContain(Method.RegisterChatView);
    await h.harness.close();
    const fake2 = warapp();
    h = await liveHarness({ feed: [feedGame()], warapp: fake2.handler });
    const res = await h.call('warapp_chat_inbox', { game_ids: [GAME], mark_read: true });
    expect(res.isError).toBe(true);
    expect(fake2.marks).toEqual([]);
  });

  it('a war.app refusal marks that game refused and the answer still comes', async () => {
    const fake = warapp({ markReply: () => ({ error: { code: 17, message: 'no' } }) });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const res = await h.call('warapp_chat_inbox', { game_ids: [GAME], mark_read: true });
    expect(res.isError).toBeFalsy();
    expect(games(payload(res))[0]!.markedRead).toMatchObject({ status: 'refused', outcome: 'not_applied' });
  });

  it('is no longer read-only by its annotations (it may write read marks), and never destructive', async () => {
    h = await liveHarness();
    const t = (await h.harness.client.listTools()).tools.find((x) => x.name === 'warapp_chat_inbox');
    expect(t?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
  });
});

describe('warapp_chat_inbox short_if_unchanged (#876)', () => {
  it('answers in a few fields when nothing is new here and war.app flags nothing', async () => {
    const fake = warapp({ chat: [{ id: 1, date: at(1), from: ANN.inGame, text: 'gl hf', turn: 1 }], unread: {} });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const p = payload(await h.call('warapp_chat_inbox', { short_if_unchanged: true }));
    expect(p).toMatchObject({ unchanged: true, read: 1, quietCount: 1, notReadClear: 1 });
    // The game war.app shows read was not read here: the note must not claim nothing is unseen on this machine.
    expect(String(p.unchangedNote)).not.toMatch(/no message this machine has not marked seen/);
    expect(String(p.unchangedNote)).toMatch(/1 game war\.app shows read was not read here/);
    expect(String(p.unchangedNote)).toMatch(/warapp_get_chat/);
    expect(p).not.toHaveProperty('games');
    expect(p).not.toHaveProperty('quiet');
    // #875 A2: the list shows the game read, so neither GameFeed nor the web chat is asked.
    expect(h.calls).toHaveLength(0);
    expect(h.exchanges.map((e) => e.request.method)).not.toContain(Method.GameRefresh);
  });

  it('answers in full when war.app flags a channel unread, even with nothing new here', async () => {
    const fake = warapp({ chat: [{ id: 4, date: at(4), from: BOB.inGame, text: 'hello', turn: 2 }], unread: { public: true } });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    payload(await h.call('warapp_chat_inbox', { game_ids: [GAME], mark_seen: true }));
    const p = payload(await h.call('warapp_chat_inbox', { short_if_unchanged: true }));
    expect(p.unchanged).toBeUndefined();
    expect(games(p)).toHaveLength(1);
  });

  it('answers in full when a game could not be read', async () => {
    const fake = warapp({ unread: { public: true } });
    const handler = (req: DecodedRequest) => (req.method === Method.GameRefresh ? { error: { code: 17, message: 'no' } } : fake.handler(req));
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: handler });
    const p = payload(await h.call('warapp_chat_inbox', { short_if_unchanged: true }));
    expect(p.unchanged).toBeUndefined();
  });
});
