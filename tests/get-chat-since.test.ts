// warapp_get_chat defaults to what is new (owner-approved): the unread messages by this machine's cursor, with the
// CHAT_CONTEXT messages before the first of them and counts of what was left out; `since_turn` shows a turn on; `limit`
// or `all: true` the most recent messages as before. `mark_seen` is unchanged. Synthetic ids and messages only.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { CHAT_CONTEXT, chatWindow, OLDER_HINT } from '../src/tools/chat.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, type SyntheticMessage } from './protocol/chat-bundle.js';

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

function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '9', players };
}

/** Ten messages, one per turn 1–10, Bob and Ann alternating (Bob on odd turns). */
const TEN: SyntheticMessage[] = Array.from({ length: 10 }, (_, i) => ({
  id: i + 1,
  date: at(i + 1),
  from: i % 2 ? ANN.inGame : BOB.inGame,
  text: `m${i + 1}`,
  turn: i + 1,
}));

function server(chat: () => SyntheticMessage[]) {
  return (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, chat()) };
    throw new Error(`unexpected method ${req.method}`);
  };
}

const texts = (p: Record<string, unknown>) => (p.messages as Array<{ text: string }>).map((m) => m.text.replace(/[^a-z0-9]/gi, ''));

describe('chatWindow', () => {
  const lines = (news: boolean[], turns?: Array<number | null>) => news.map((isNew, i) => ({ isNew, turn: turns ? turns[i]! : i + 1 }));

  it('by default: the new messages with the few before them, the rest counted', () => {
    const w = chatWindow(lines([false, false, false, false, false, false, true, false, true, false]), {});
    expect(w).toEqual({ view: 'new', shown: [3, 4, 5, 6, 7, 8, 9], omitted: { before: 3, after: 0 } });
    expect(CHAT_CONTEXT).toBe(3);
  });

  it('with nothing new: the last few messages', () => {
    expect(chatWindow(lines(Array(8).fill(false)), {})).toEqual({ view: 'new', shown: [5, 6, 7], omitted: { before: 5, after: 0 } });
    expect(chatWindow([], {})).toEqual({ view: 'new', shown: [], omitted: { before: 0, after: 0 } });
  });

  it('limit or all: the newest `limit` (default 50) whatever is new, as before', () => {
    const news = lines([true, false, false, false, false]);
    expect(chatWindow(news, { limit: 2 })).toEqual({ view: 'latest', shown: [3, 4], omitted: { before: 3, after: 0 } });
    expect(chatWindow(news, { all: true })).toEqual({ view: 'latest', shown: [0, 1, 2, 3, 4], omitted: { before: 0, after: 0 } });
    const many = lines(Array(60).fill(false));
    expect(chatWindow(many, { all: true }).shown).toHaveLength(50);
  });

  it('since_turn: the messages of that turn on, a turnless one left out and counted', () => {
    const w = chatWindow(lines([false, false, true, false, false], [1, 2, null, 3, 4]), { sinceTurn: 2 });
    expect(w).toEqual({ view: 'since-turn', shown: [1, 3, 4], omitted: { before: 2, after: 0 }, turnUnknown: 1 });
    expect(chatWindow(lines([false, false, false]), { sinceTurn: 2, limit: 1 }).shown).toEqual([2]);
  });
});

describe('warapp_get_chat views', () => {
  it('defaults to the unread messages plus three before them, with what was omitted', async () => {
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: server(() => TEN) });
    // Mark the first eight seen; two more arrive.
    await h.call('warapp_get_chat', { game_id: GAME, mark_seen: true, all: true });
    const twelve = [...TEN, { id: 11, date: at(11), from: BOB.inGame, text: 'm11', turn: 11 }, { id: 12, date: at(12), from: BOB.inGame, text: 'm12', turn: 11 }];
    await h.harness.close();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: server(() => twelve), dataDir: h.dataDir });
    const p = payload(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(p.view).toBe('new');
    expect(texts(p)).toEqual(['m8', 'm9', 'm10', 'm11', 'm12']);
    expect((p.messages as Array<{ new: boolean }>).map((m) => m.new)).toEqual([false, false, false, true, true]);
    expect(p.omitted).toEqual({ before: 7, after: 0, more: OLDER_HINT });
    expect(p.count).toBe(12);
    expect(p.shown).toBe(5);
  });

  it('all: true and limit give the old view; since_turn the turns asked', async () => {
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: server(() => TEN) });
    await h.call('warapp_get_chat', { game_id: GAME, mark_seen: true, all: true });
    const all = payload(await h.call('warapp_get_chat', { game_id: GAME, all: true }));
    expect(all.view).toBe('latest');
    expect(texts(all)).toHaveLength(10);
    expect(all).not.toHaveProperty('omitted');
    const two = payload(await h.call('warapp_get_chat', { game_id: GAME, limit: 2 }));
    expect(texts(two)).toEqual(['m9', 'm10']);
    expect(two.omitted).toEqual({ before: 8, after: 0, more: OLDER_HINT });
    const since = payload(await h.call('warapp_get_chat', { game_id: GAME, since_turn: 8 }));
    expect(since.view).toBe('since-turn');
    expect(texts(since)).toEqual(['m8', 'm9', 'm10']);
    // Nothing new: the last three.
    const quiet = payload(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(texts(quiet)).toEqual(['m8', 'm9', 'm10']);
  });

  it('mark_seen still marks every message, those the default left out counted', async () => {
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: server(() => TEN) });
    // All five of Bob's are new; since_turn 9 shows two, so the four unread before it are marked but not shown.
    const p = payload(await h.call('warapp_get_chat', { game_id: GAME, mark_seen: true, since_turn: 9 }));
    expect(texts(p)).toEqual(['m9', 'm10']);
    expect(p.markedUnshown).toBe(4);
    const after = payload(await h.call('warapp_get_chat', { game_id: GAME }));
    expect((after.messages as Array<{ new: boolean }>).every((m) => !m.new)).toBe(true);
  });

  it('a fresh cursor reads everything as new, up to the cap; group_id and since_turn combine with the channel (#890 review)', async () => {
    const mixed: SyntheticMessage[] = [
      ...TEN,
      { id: 21, date: at(21), from: BOB.inGame, group: 11193, text: 'g1', turn: 17 },
      { id: 22, date: at(22), from: BOB.inGame, group: 11193, text: 'g2', turn: 18 },
      { id: 23, date: at(23), from: BOB.inGame, group: 11194, text: 'h1', turn: 18 },
      { id: 24, date: at(24), from: BOB.inGame, group: 11193, text: 'g3', turn: 19 },
    ];
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: server(() => mixed) });
    // Never marked on this machine: every message is new.
    const fresh = payload(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(fresh.view).toBe('new');
    expect(texts(fresh)).toHaveLength(14);
    expect(fresh).not.toHaveProperty('omitted');
    const g = payload(await h.call('warapp_get_chat', { game_id: GAME, group_id: 11193, since_turn: 18 }));
    expect(texts(g)).toEqual(['g2', 'g3']);
    expect(g.omitted).toMatchObject({ before: 1, more: OLDER_HINT });
    const bad = await h.call('warapp_get_chat', { game_id: GAME, group_id: 11193, channel: 'public' });
    expect(bad.isError).toBe(true);
  });
});
