// #1048 / #1051: a turn queue whose call is cancelled briefs no further game and says so (`cancelled: true`, the rest
// in `more`). A client never sees the answer of a call it cancelled, so the call's own signal (mcp-utils'
// `currentCallSignal`, which mcp-host's cancel aborts) is stood in for here, and the answer read as usual.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { resetPlanPool } from '../src/plan-pool.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

const call = vi.hoisted(() => ({ signal: undefined as AbortSignal | undefined }));
vi.mock('@chrischall/mcp-utils', async (original) => {
  const real = await original<typeof import('@chrischall/mcp-utils')>();
  return { ...real, currentCallSignal: () => call.signal ?? real.currentCallSignal() };
});

let h: Harness | undefined;
afterEach(async () => {
  call.signal = undefined;
  resetPlanPool();
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const SOON = 12345679;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const HOUR = 3_600_000;

function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
];

const seat = { id: ANN.inGame, name: 'Ann', state: 2, committed: false };
const bob = { id: BOB.inGame, name: 'Bob', state: 2, committed: true };
const LIST: SyntheticGame[] = [
  { id: GAME, name: 'Long clock', lastTurn: 6, state: 3, players: [seat, bob], bootTimeMs: 72 * HOUR },
  { id: SOON, name: 'Short clock', lastTurn: 9, state: 3, players: [seat, bob], bootTimeMs: 2 * HOUR },
];

describe('#1048: a cancelled turn queue', () => {
  it('briefs no further game, says cancelled and lists the rest in more', async () => {
    const cancel = new AbortController();
    call.signal = cancel.signal;
    let held = false;
    h = await liveHarness({
      feed: [feedGame()],
      pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` },
      dataDir: mkdtempSync(join(tmpdir(), 'warapp-queue-cancel-')),
      // The client cancels while the first game (SOON: the least boot time left) is being read.
      beforeFeed: async (url) => {
        if (url.includes(`GameID=${SOON}`) && !held) {
          held = true;
          cancel.abort();
        }
      },
      warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
        if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, LIST) };
        if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
        if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
        throw new Error(`unexpected method ${req.method}`);
      },
    });
    const q = payload<{ games: Array<{ id: number; status: string }>; more?: number[]; cancelled?: boolean }>(
      await h.call('warapp_turn_queue', {}),
    );
    expect(q.cancelled).toBe(true);
    expect(q.games.map((g) => g.id)).toEqual([SOON]);
    // The game being planned when the call was cancelled stopped too (its plan never ran).
    expect(q.games[0]!.status).not.toBe('planned');
    expect(q.more).toEqual([GAME]);
  });
});
