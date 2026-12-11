// #875 A1 (owner decision 2026-12-10): a game's older-message reads (private histories per counterpart, game-group
// histories) go 4 at a time, not one by one. Synthetic ids only; nothing reaches war.app.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { CHAT_HISTORY_BATCH } from '../src/tools/chat.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, writeSendChatReply } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
// Nine seats: GameFeed id = two check digits + in-game id + two check digits.
const SEATS = Array.from({ length: 9 }, (_, i) => ({ feed: `11${100001 + i}22`, inGame: 100001 + i }));
const ME = SEATS[0]!;
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
const tick = () => new Promise((r) => setTimeout(r, 5));

function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, id: SEATS[i]!.feed, name: `P${i}` }));
  return { ...f, id: String(GAME), name: 'G', state: 'Playing', numberOfTurns: '2', players };
}

describe('older chat reads in batches (#875 A1)', () => {
  it('asks the private histories 4 at a time and still reads every one', async () => {
    let inFlight = 0;
    let most = 0;
    const counterparts: number[] = [];
    const warapp = async (req: DecodedRequest): Promise<Partial<ReplyFrame>> => {
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, []) };
      if (req.method === Method.RetrieveChat || req.method === Method.RetrieveGameGroupMessageHistory) return { body: (w) => writeSendChatReply(w, []) };
      if (req.method === Method.RetrievePrivateMessageHistory) {
        const r = req.body;
        r.int32();
        r.string();
        counterparts.push(r.int32());
        inFlight++;
        most = Math.max(most, inFlight);
        await tick();
        inFlight--;
        return { body: (w) => writeSendChatReply(w, []) };
      }
      throw new Error(`unexpected method ${req.method}`);
    };
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp });
    const p = payload(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(p.source).toBe('web');
    expect(CHAT_HISTORY_BATCH).toBe(4);
    expect(most).toBe(4);
    expect(counterparts.sort((a, b) => a - b)).toEqual(SEATS.slice(1).map((s) => s.inGame));
    expect(p).not.toHaveProperty('olderUnread');
  });

  it('names the private channel unread when one read of a batch fails, keeping the others', async () => {
    const warapp = async (req: DecodedRequest): Promise<Partial<ReplyFrame>> => {
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, []) };
      if (req.method === Method.RetrieveChat || req.method === Method.RetrieveGameGroupMessageHistory) return { body: (w) => writeSendChatReply(w, []) };
      if (req.method === Method.RetrievePrivateMessageHistory) {
        const r = req.body;
        r.int32();
        r.string();
        if (r.int32() === SEATS[3]!.inGame) throw new Error('read failed');
        return { body: (w) => writeSendChatReply(w, []) };
      }
      throw new Error(`unexpected method ${req.method}`);
    };
    h = await liveHarness({ feed: [feedGame()], pages: SIGNED_IN, warapp });
    const p = payload<{ olderUnread?: string[] }>(await h.call('warapp_get_chat', { game_id: GAME }));
    expect(p.olderUnread).toContain('private');
  });
});
