// Guard from the gameplay agent's review of #878: a write never runs inside a read tool's call scope (`inCallScope`,
// src/tools/game-refresh.ts), so its plan, execute and read-back read the game details fresh. requestGameDetails is
// spied on, and each call records whether a scope was open: a confirm-gated write's (warapp_accept_surrender) plan and
// execute must see none. The control: warapp_plan_turn (callScoped) does, so the spy would catch a refactor wrapping
// registerWrite in callScoped. Synthetic fixtures only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeGameDetailsAndChat, type SyntheticSeat } from './protocol/chat-bundle.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

const seen = vi.hoisted(() => [] as boolean[]);
vi.mock('../src/tools/game-refresh.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/tools/game-refresh.js')>();
  return {
    ...orig,
    requestGameDetails: vi.fn((...a: Parameters<typeof orig.requestGameDetails>) => {
      seen.push(orig.inOpenCallScope());
      return orig.requestGameDetails(...a);
    }),
  };
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  seen.length = 0;
});

const GAME = 12345678;
const ME = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5512121233', inGame: 121212 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };

function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const template = (f.players as Array<Record<string, string>>)[0]!;
  const seat = (id: string, name: string) => ({ ...template, id, name, hasCommittedOrders: 'False', state: 'Playing' });
  return {
    ...f,
    id: String(GAME),
    state: 'Playing',
    numberOfTurns: '5',
    settings: { ...(f.settings as Record<string, unknown>), InstantSurrender: false, SurrenderedPlayersTurnIntoAIs: false },
    players: [seat(ME.feed, 'Me'), seat(BOB.feed, 'Bob'), seat(CAT.feed, 'Cat')],
  };
}

const BOARD: SyntheticTerritory[] = [
  { id: 158, fogLevel: 2, owner: BOB.inGame, armies: 5 },
  { id: 159, fogLevel: 1, owner: ME.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ME.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: CAT.inGame, armies: 2 },
];
const PENDING: SyntheticSeat[] = [{ id: ME.inGame }, { id: BOB.inGame, surrendered: true }, { id: CAT.inGame }];
const AFTER: SyntheticSeat[] = [{ id: ME.inGame }, { id: BOB.inGame, surrendered: true, acceptedBy: [ME.inGame] }, { id: CAT.inGame }];

function server() {
  let refreshes = 0;
  const details = [PENDING, PENDING, AFTER];
  return (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method === Method.GameRefresh) {
      const seats = details[Math.min(refreshes++, details.length - 1)]!;
      return { body: (w: Writer) => writeGameDetailsAndChat(w, null, seats) };
    }
    if (req.method === Method.GetLatestGameInfo) return { body: (w: Writer) => writeLatestGameInfo(w, BOARD, [ME.inGame]) };
    if (req.method === Method.AcceptSurrender) return { body: (w: Writer) => w.bool(false) };
    throw new Error(`unexpected method ${req.method}`);
  };
}

describe('writes never run inside a call scope', () => {
  it("a confirm-gated write's plan and execute read the game details with no scope open", async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame()], warapp: server() });
    const preview = payload(await h.call('warapp_accept_surrender', { game_id: GAME, player: 'Bob' }));
    expect(seen.length, 'the plan reads the details').toBeGreaterThan(0);
    const planReads = seen.length;
    const p = payload(await h.call('warapp_accept_surrender', { game_id: GAME, player: 'Bob', confirmToken: preview.confirmToken }));
    expect(p).toMatchObject({ status: 'pending', outcome: 'confirmed' });
    // The confirm's plan and the execute's read-back read again.
    expect(seen.length).toBeGreaterThan(planReads + 1);
    expect(seen.every((open) => !open)).toBe(true);
  });

  it('the control: a read tool that opens a scope is seen inside one', async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [feedGame()], warapp: server() });
    await h.call('warapp_plan_turn', { structured: false, game_id: GAME });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((open) => open)).toBe(true);
  });
});
