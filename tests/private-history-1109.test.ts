// #1109: in a game of many seats a chat read asked the private history of only the eight lowest seats, so every real
// conversation was missed (a 232-seat game showed no private message at all). Known conversations are asked first: the
// lines read, the ones kept on this machine (sent or read before) and `private_with`; `private_sweep` asks every seat.
// Synthetic ids only; nothing reaches war.app.
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import {
  MAX_KNOWN_PRIVATE,
  MAX_PRIVATE_HISTORY,
  MAX_PRIVATE_SWEEP,
  privateCounterpartsOf,
  privateCounterpartsToAsk,
  privateWithIds,
} from '../src/tools/chat.js';
import { MAX_KEPT_COUNTERPARTS, privateCounterpartsPath, readPrivateCounterparts, rememberPrivateCounterparts } from '../src/private-counterparts.js';
import type { ChatLine } from '../src/chat.js';
import type { Game } from '../src/normalize.js';
import { quietReads } from '../src/tools/chat-inbox.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, writeSendChatReply } from './protocol/chat-bundle.js';

describe('privateCounterpartsToAsk', () => {
  const seats = Array.from({ length: 40 }, (_, i) => 1000 + i);

  it('asks the lowest seats when nothing is known, as before', () => {
    const r = privateCounterpartsToAsk(seats, []);
    expect(r.ask).toEqual(seats.slice(0, MAX_PRIVATE_HISTORY));
    expect(r.notAsked).toBe(40 - MAX_PRIVATE_HISTORY);
  });

  it('asks the known conversations first, then fills with the lowest seats', () => {
    const r = privateCounterpartsToAsk(seats, [1039, 1020, 1039, 99]);
    expect(r.ask.slice(0, 2)).toEqual([1039, 1020]);
    expect(r.ask).toHaveLength(MAX_PRIVATE_HISTORY);
    expect(r.ask.slice(2)).toEqual([1000, 1001, 1002, 1003, 1004, 1005]);
    expect(r.notAsked).toBe(40 - MAX_PRIVATE_HISTORY);
  });

  it('asks every known conversation up to its own bound, beyond the fill', () => {
    const known = seats.slice(5, 35);
    const r = privateCounterpartsToAsk(seats, known);
    expect(r.ask).toEqual(known.slice(0, MAX_KNOWN_PRIVATE));
    expect(r.notAsked).toBe(40 - MAX_KNOWN_PRIVATE);
  });

  it('sweeps every seat, bounded; nothing left out in a small game', () => {
    expect(privateCounterpartsToAsk(seats, [1030], true)).toEqual({ ask: [1030, ...seats.filter((s) => s !== 1030)], notAsked: 0 });
    const huge = Array.from({ length: MAX_PRIVATE_SWEEP + 5 }, (_, i) => i + 1);
    expect(privateCounterpartsToAsk(huge, [], true).notAsked).toBe(5);
    expect(privateCounterpartsToAsk([3, 1, 2], [])).toEqual({ ask: [1, 2, 3], notAsked: 0 });
  });
});

describe('privateCounterpartsOf and privateWithIds', () => {
  const line = (over: Partial<ChatLine>): ChatLine => ({ sender: 1, text: 't', channel: 'private', ...over }) as ChatLine;

  it('names the other side of my private lines, newest first, once each', () => {
    const lines = [
      line({ sender: 7, to: 5 }),
      line({ sender: 5, to: 8 }),
      line({ sender: 9, channel: 'public' }),
      line({ sender: 7, to: 5 }),
      line({ sender: 5, to: undefined }),
      line({ sender: null as unknown as number, to: 5 }),
    ];
    expect(privateCounterpartsOf(lines, 5)).toEqual([7, 8]);
  });

  it('reads GameFeed ids and exact names, and lists what names nobody', () => {
    const players = [
      { id: 11123422, name: 'North King', feedId: '11123422' },
      { id: 11456722, name: 'twin', feedId: '11456722' },
      { id: 11789022, name: 'Twin', feedId: '11789022' },
    ] as unknown as Game['players'];
    const r = privateWithIds(players, [11123422, ' north  king ', '11456722', 'twin', 'nobody', 99999999]);
    expect(r.ids).toEqual([1234, 4567]);
    expect(r.unknown).toEqual([expect.stringContaining('twin'), expect.stringContaining('nobody'), '99999999']);
  });
});

describe('the kept counterparts', () => {
  it('keeps the newest first, bounded, per account; an unreadable file reads as none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'private-1109-'));
    expect(await readPrivateCounterparts(dir, 1, 50)).toEqual([]);
    expect(await rememberPrivateCounterparts(dir, 1, 50, [])).toBe(false);
    expect(await rememberPrivateCounterparts(dir, 1, 50, [3, 4])).toBe(true);
    expect(await rememberPrivateCounterparts(dir, 1, 50, [3, 4])).toBe(false);
    expect(await rememberPrivateCounterparts(dir, 1, 50, [5, 4])).toBe(true);
    expect(await readPrivateCounterparts(dir, 1, 50)).toEqual([5, 4, 3]);
    // Another account's file reads as none, and is replaced on its write.
    expect(await readPrivateCounterparts(dir, 1, 51)).toEqual([]);
    await rememberPrivateCounterparts(dir, 1, 50, Array.from({ length: MAX_KEPT_COUNTERPARTS + 10 }, (_, i) => i + 100));
    expect((await readPrivateCounterparts(dir, 1, 50)).length).toBe(MAX_KEPT_COUNTERPARTS);
    writeFileSync(privateCounterpartsPath(dir, 2), 'not json');
    expect(await readPrivateCounterparts(dir, 2, 50)).toEqual([]);
    // A file that cannot be written: nothing kept, never a throw.
    const blocked = join(dir, 'blocked');
    mkdirSync(blocked);
    writeFileSync(join(blocked, 'chat'), 'a file where the folder should be');
    expect(await rememberPrivateCounterparts(blocked, 1, 50, [1])).toBe(false);
  });
});

describe('warapp_get_chat in a game of many seats (#1109)', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.harness.close();
    h = undefined;
  });
  const GAME = 12345678;
  // Thirty seats: GameFeed id = two check digits + in-game id + two check digits.
  const SEATS = Array.from({ length: 30 }, (_, i) => ({ feed: `11${100001 + i}22`, inGame: 100001 + i }));
  const ME = SEATS[0]!;
  const FAR = SEATS[25]!;
  const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
  function feedGame(): Record<string, unknown> {
    const f = lobbyFixture();
    const base = (f.players as Array<Record<string, string>>)[1]!;
    const players = SEATS.map((s, i) => ({ ...base, id: s.feed, name: `P${i}`, isAI: 'False' }));
    return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '2', players };
  }
  function server(asked: number[]) {
    return async (req: DecodedRequest): Promise<Partial<ReplyFrame>> => {
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, []) };
      if (req.method === Method.RetrieveChat || req.method === Method.RetrieveGameGroupMessageHistory) return { body: (w) => writeSendChatReply(w, []) };
      if (req.method === Method.RetrievePrivateMessageHistory) {
        const r = req.body;
        r.int32();
        r.string();
        const counterpart = r.int32();
        asked.push(counterpart);
        // The far seat wrote to me; war.app counts it as seen, so only its history has it.
        const msgs = counterpart === FAR.inGame ? [{ id: 900, from: FAR.inGame, privateTo: ME.inGame, text: 'hello', turn: 1 }] : [];
        return { body: (w) => writeSendChatReply(w, msgs) };
      }
      throw new Error(`unexpected method ${req.method}`);
    };
  }

  it('misses a far seat by default and says how many seats were not asked', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp: server(asked) });
    const p = payload<Record<string, any>>(await h.call('warapp_get_chat', { game_id: GAME, all: true }));
    expect(asked).toHaveLength(MAX_PRIVATE_HISTORY);
    expect(p.messages).toEqual([]);
    expect(p.privateNotAsked).toBe(29 - MAX_PRIVATE_HISTORY);
    expect(p.privateNote).toMatch(/private_with/);
  });

  it('reads it when named, then keeps the conversation and reads it first next time', async () => {
    const asked: number[] = [];
    const dir = mkdtempSync(join(tmpdir(), 'private-1109-tool-'));
    h = await liveHarness({ feed: [feedGame(), feedGame()], pages: SIGNED_IN, warapp: server(asked), dataDir: dir });
    const p = payload<Record<string, any>>(await h.call('warapp_get_chat', { game_id: GAME, all: true, private_with: [FAR.feed, 'nobody'] }));
    expect(asked[0]).toBe(FAR.inGame);
    expect(p.messages.map((m: { text: string }) => m.text)).toEqual([expect.stringContaining('hello')]);
    expect(p.privateWithUnknown).toEqual([expect.stringContaining('nobody')]);
    expect(await readPrivateCounterparts(dir, GAME, Number(ME.feed))).toEqual([FAR.inGame]);
    asked.length = 0;
    const q = payload<Record<string, any>>(await h.call('warapp_get_chat', { game_id: GAME, all: true }));
    expect(asked[0]).toBe(FAR.inGame);
    expect(q.messages).toHaveLength(1);
  });

  it('a sweep asks every seat', async () => {
    const asked: number[] = [];
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp: server(asked) });
    const p = payload<Record<string, any>>(await h.call('warapp_get_chat', { game_id: GAME, all: true, private_sweep: true }));
    expect(asked.sort((a, b) => a - b)).toEqual(SEATS.slice(1).map((s) => s.inGame));
    expect(p.messages).toHaveLength(1);
    expect(p).not.toHaveProperty('privateNotAsked');
  });
});

describe('cheaper and louder chat reads (#1109, chat improvements)', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.harness.close();
    h = undefined;
  });

  it('quietReads: a channel war.app flags as read is read cheaply', () => {
    expect(quietReads(undefined)).toEqual({});
    expect(quietReads({ public: true, team: true, private: true, group: true })).toEqual({});
    expect(quietReads({ public: false, team: false, private: false, group: false })).toEqual({ fill: false, groupLookup: false });
    expect(privateCounterpartsToAsk([1, 2, 3], [], false, false)).toEqual({ ask: [], notAsked: 3 });
    expect(privateCounterpartsToAsk([1, 2, 3], [3], false, false)).toEqual({ ask: [3], notAsked: 2 });
  });

  const GAME = 12345678;
  const SEATS = Array.from({ length: 12 }, (_, i) => ({ feed: `11${100001 + i}22`, inGame: 100001 + i }));
  const ME = SEATS[0]!;
  const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
  function feedGame(): Record<string, unknown> {
    const f = lobbyFixture();
    const base = (f.players as Array<Record<string, string>>)[1]!;
    const players = SEATS.map((s, i) => ({ ...base, id: s.feed, name: `P${i}`, isAI: 'False' }));
    return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '2', players };
  }
  function server(opts: { unread: { public?: boolean; private?: boolean; group?: boolean }; details?: 'garbage' | 'none' }) {
    const calls = { privateHistory: 0, details: 0 };
    const handler = async (req: DecodedRequest): Promise<Partial<ReplyFrame>> => {
      if (req.method === Method.GameRefresh) {
        const r = req.body;
        r.int32();
        r.bool();
        const nonChat = r.bool();
        if (nonChat) {
          calls.details++;
          if (opts.details === 'garbage') return { body: (w) => w.bool(true).int32(7) };
          return { body: (w) => writeGameDetailsAndChat(w, null) };
        }
        return { body: (w) => writeGameDetailsAndChat(w, [{ id: 1, from: SEATS[3]!.inGame, text: 'hi all', turn: 1 }]) };
      }
      if (req.method === Method.RetrieveChat || req.method === Method.RetrieveGameGroupMessageHistory) return { body: (w) => writeSendChatReply(w, []) };
      if (req.method === Method.RetrievePrivateMessageHistory) {
        calls.privateHistory++;
        return { body: (w) => writeSendChatReply(w, []) };
      }
      if (req.method === Method.GetMyGames) {
        const g: SyntheticGame = { id: GAME, name: 'G', lastTurn: 1, state: 3, players: [], unread: opts.unread };
        return { body: (w) => writeMyGamesReturn(w, [g]) };
      }
      throw new Error(`unexpected method ${req.method}`);
    };
    return { calls, handler };
  }

  it('the inbox asks no private history and no group lookup in a game war.app flags as read there', async () => {
    const s = server({ unread: { public: true } });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp: s.handler });
    const p = payload<Record<string, any>>(await h.call('warapp_chat_inbox'));
    expect(p.games.map((g: { id: number }) => g.id)).toEqual([GAME]);
    expect(s.calls).toEqual({ privateHistory: 0, details: 0 });
  });

  it('the inbox reads fully where war.app flags unread private and group chat', async () => {
    const s = server({ unread: { public: true, private: true, group: true } });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp: s.handler });
    payload(await h.call('warapp_chat_inbox'));
    expect(s.calls).toEqual({ privateHistory: MAX_PRIVATE_HISTORY, details: 1 });
  });

  it('a groups list that does not read names the group channel unread; a game with none does not', async () => {
    const bad = server({ unread: {}, details: 'garbage' });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp: bad.handler });
    const p = payload<Record<string, any>>(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(bad.calls.details).toBe(1);
    expect(p.olderUnread).toEqual(['unknown']);
    await h.harness.close();
    const none = server({ unread: {}, details: 'none' });
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp: none.handler });
    const q = payload<Record<string, any>>(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(none.calls.details).toBe(1);
    expect(q).not.toHaveProperty('olderUnread');
  });
});
