// Shared fixture for the fewer-calls-per-turn tests (tests/fewer-turn-calls.test.ts, tests/confirm-token-only.test.ts):
// a synthetic board on the anonymized lobby fixture's map, war.app answering the board and SendOrders. No war.app traffic.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FetchproxyTimeoutError } from '@fetchproxy/server';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticOrder, type SyntheticTerritory } from './protocol/live-bundle.js';

export const GAME = 12345678;
export const ANN = { feed: '3312345644', inGame: 123456 };
export const BOB = { feed: '7176543229', inGame: 765432 };
export const signedIn = (feed: string) => ({ 'https://war.app/InviteToken': `<p>Your invite token is ${feed}</p>` });

export type FeedGame = Record<string, unknown> & { players: Array<Record<string, string>> };
export function game(opts: { committed?: boolean } = {}): FeedGame {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann', hasCommittedOrders: opts.committed ? 'True' : 'False' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players };
}

// Ann: Hornwood 159 (6), Sheepshead Hills 161 (3); income 5. Bob holds Bolton Moors 158 (7).
export const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];
export const GOOD = [
  { kind: 'deploy', territory: 159, armies: 3 },
  { kind: 'deploy', territory: 161, armies: 2 },
  { kind: 'move', from: 161, to: 157, armies: 4 },
];
export const OTHER = [
  { kind: 'deploy', territory: 159, armies: 5 },
  { kind: 'move', from: 161, to: 157, armies: 2 },
];

/**
 * war.app: the board (with `myOrders` as LatestGameInfo's first field) and SendOrders, which marks Ann committed in the
 * GameFeed game (so the read-back reads `committed`) unless it refuses or does not answer.
 */
export function server(feed: FeedGame, opts: { myOrders?: SyntheticOrder[]; send?: 'ok' | 'refuse' | 'timeout' } = {}) {
  const sent: number[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GetLatestGameInfo) {
      const mine = opts.myOrders ? { player: ANN.inGame, orders: opts.myOrders } : null;
      return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame], {}, undefined, undefined, undefined, mine) };
    }
    if (req.method === Method.SendOrders) {
      sent.push(req.body.remaining);
      if (opts.send === 'refuse') return { error: { code: 11, message: 'x' } };
      if (opts.send === 'timeout') throw new FetchproxyTimeoutError({ url: 'https://war.app/Services?m=SendOrders&js=1', timeoutMs: 30000, retrySafe: false });
      feed.players[0]!.hasCommittedOrders = 'True';
      return { body: (w) => w.bool(false) };
    }
    throw new Error(`unexpected method ${req.method}`);
  };
  return { sent, warapp };
}

export const tmp = () => mkdtempSync(join(tmpdir(), 'warapp-turn-calls-'));

export async function harness(opts: { committed?: boolean; myOrders?: SyntheticOrder[]; send?: 'ok' | 'refuse' | 'timeout'; dataDir?: string } = {}) {
  const feed = game(opts.committed ? { committed: true } : {});
  const s = server(feed, opts);
  const pages = signedIn(ANN.feed);
  const h: Harness = await liveHarness({ feed: [feed], pages, warapp: s.warapp, dataDir: opts.dataDir ?? tmp() });
  return { ...s, pages, feed, h };
}

export interface Phase1 {
  status: string;
  confirmToken: string;
  expiresAt: string;
  confirmTool?: string;
  instruction: string;
  preview: Record<string, unknown> & { willSend: { orders: unknown[] }; gameNote?: unknown };
}

