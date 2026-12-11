// #1041: warapp_get_chat's `debug_reactions` shows where war.app sends a message's reactions — GameRefresh's reactions
// dict (chat only, and with the details too), each message's own field 7, and anything after a group history's list —
// ids, kinds and byte counts only. Synthetic ids and messages; nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, writeSendChatReply, type SyntheticMessage } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const GROUP = 77;
const SIGNED_IN_ANN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min));

function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : i === 2 ? { ...p, id: '5598765411', name: 'Cat' } : p,
  );
  return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '2', players };
}

const publicLine: SyntheticMessage = { id: 1, date: at(1), from: ANN.inGame, text: 'gl hf', turn: 1, reactions: [{ by: BOB.inGame, name: 'Bob', type: 2 }] };
const groupLine: SyntheticMessage = { id: 5, date: at(5), from: ANN.inGame, group: GROUP, text: 'group plan', turn: 1 };

/** GameRefresh: the dict only with the details (nonChat) or the group's view; the group history has 4 bytes after its list. */
function warapp() {
  const refreshes: Array<{ chat: boolean; nonChat: boolean }> = [];
  const handler = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) {
      const r = req.body;
      r.int32();
      const asked = { chat: r.bool(), nonChat: r.bool() };
      refreshes.push(asked);
      r.string();
      r.string();
      r.bool();
      r.bool();
      const views = r.bool() ? r.dict((rr) => rr.int32(), (rr) => rr.string()) : null;
      return {
        body: (w) =>
          writeGameDetailsAndChat(w, [publicLine], null, {}, {
            ...(asked.nonChat || views?.get(GROUP) === '5' ? { reactions: new Map([[5, [{ by: ANN.inGame, name: 'Ann', type: 0 }]]]) } : {}),
            groups: [{ id: GROUP, gameId: GAME, creator: ANN.inGame, name: 'G', members: [ANN.inGame, BOB.inGame] }],
          }),
      };
    }
    if (req.method === Method.RetrieveGameGroupMessageHistory) {
      return {
        body: (w) => {
          writeSendChatReply(w, [groupLine]);
          w.int32(9);
        },
      };
    }
    if (req.method === Method.RetrieveChat || req.method === Method.RetrievePrivateMessageHistory) return { body: (w) => writeSendChatReply(w, []) };
    throw new Error(`unexpected method ${req.method}`);
  };
  return { refreshes, handler };
}

describe('warapp_get_chat debug_reactions (#1041)', () => {
  it('reports each read: the dict, field 7 and the bytes after a group history, ids and kinds only', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const p = payload(await h.call('warapp_get_chat', { game_id: GAME, all: true, debug_reactions: true }));
    const debug = p.reactionsDebug as { note: string; reads: Array<Record<string, unknown>> };
    expect(debug.note).toMatch(/#1041/);
    expect(debug.reads).toEqual([
      { read: 'GameRefresh', chat: true, details: false, messages: 1, field7: [{ id: '1', kinds: ['heart'] }], dict: 'absent', trailingBytes: 0 },
      {
        read: 'GameRefresh',
        chat: true,
        details: true,
        messages: 1,
        field7: [{ id: '1', kinds: ['heart'] }],
        dict: [{ id: '5', kinds: ['thumbs-up'] }],
        trailingBytes: 0,
      },
      { read: 'GameRefresh', chat: true, details: false, reactionsSince: '0', messages: 1, field7: [{ id: '1', kinds: ['heart'] }], dict: 'absent', trailingBytes: 0 },
      {
        read: 'GameRefresh',
        chat: true,
        details: false,
        reactionsSince: '0',
        groupViews: [GROUP],
        messages: 1,
        field7: [{ id: '1', kinds: ['heart'] }],
        dict: [{ id: '5', kinds: ['thumbs-up'] }],
        trailingBytes: 0,
      },
      { read: 'RetrieveGameGroupMessageHistory', group: GROUP, messages: 1, field7: [], trailingBytes: 4 },
    ]);
    expect(fake.refreshes).toContainEqual({ chat: true, nonChat: true });
    // No text and no names in the debug block.
    const text = JSON.stringify(debug);
    expect(text).not.toContain('group plan');
    expect(text).not.toContain('Ann');
  });

  it('asks nothing more without it', async () => {
    const fake = warapp();
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: fake.handler });
    const p = payload(await h.call('warapp_get_chat', { game_id: GAME, all: true }));
    expect(p).not.toHaveProperty('reactionsDebug');
    expect(fake.refreshes).not.toContainEqual({ chat: true, nonChat: true });
  });

  it('a failed read is named, never thrown', async () => {
    const fake = warapp();
    const handler = (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.RetrieveGameGroupMessageHistory && h!.exchanges.filter((e) => e.request.method === Method.RetrieveGameGroupMessageHistory).length > 1) {
        throw new Error('boom');
      }
      return fake.handler(req);
    };
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN_ANN, warapp: handler });
    const text = textOf(await h.call('warapp_get_chat', { game_id: GAME, all: true, debug_reactions: true }));
    expect(text).toContain('"read":"RetrieveGameGroupMessageHistory","group":77,"error"');
  });
});
