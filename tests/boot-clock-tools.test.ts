// #983: warapp_get_game reads each player's boot clock (turn start, bank) from the game details, as the client's
// Clock dialog does, instead of guessing from lastTurnTime. Synthetic games only; every id is made up.
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const HOUR = 3_600_000;

/** A banking-boot game being played: Bob has not committed, everyone else has; its lastTurnTime 45 h ago. */
function game(): Record<string, unknown> {
  const f = lobbyFixture();
  const at = new Date(Date.now() - 45 * HOUR).toISOString().slice(0, 19);
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0
      ? { ...p, id: ANN.feed, name: 'Ann', hasCommittedOrders: 'True' }
      : i === 1
        ? { ...p, id: BOB.feed, name: 'Bob', hasCommittedOrders: 'False' }
        : { ...p, hasCommittedOrders: 'True' },
  );
  const settings = { ...(f.settings as Record<string, unknown>), AutoBoot: 2880, DirectBoot: 2880, BankingBootTimes: { BankAmount: 0, InitialBankInMinutes: 480 } };
  return { ...f, state: 'Playing', numberOfTurns: '5', lastTurnTime: at, players, settings };
}

let seen: number[] = [];
const harness = (detailsBody: ((w: Writer) => void) | 'fail') =>
  liveHarness({
    feed: [game()],
    pages: ME_PAGE,
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      seen.push(req.method);
      if (req.method !== Method.GameRefresh) throw new Error(`unexpected method ${req.method}`);
      if (detailsBody === 'fail') throw new Error('no details');
      return { body: detailsBody };
    },
  });

describe('warapp_get_game: boots from each player’s own clock (#983)', () => {
  it("counts Bob's bank and his own turn start: ~17 h 50 m to the boot, not the ~3 h lastTurnTime gives", async () => {
    seen = [];
    const bobStart = new Date(Date.now() - (38 * 60 + 10) * 60_000);
    h = await harness((w) =>
      writeGameDetailsAndChat(w, null, [
        { id: ANN.inGame, committed: true, bankMs: 8 * HOUR },
        { id: BOB.inGame, bankMs: 8 * HOUR, turnStartedAt: bobStart, turnTimesSec: [3600, 3600] },
      ]),
    );
    const res = await h.call('warapp_get_game', { game_id: GAME });
    expect(res.isError, textOf(res)).toBeFalsy();
    const l = payload<{ leavers: { players: Array<Record<string, unknown>>; unverified: string; clockUnread?: string } }>(res).leavers;
    expect(l.players).toHaveLength(1);
    const bob = l.players[0]!;
    expect(bob).toMatchObject({ id: Number(BOB.feed), name: 'Bob', basis: 'clock', canBootNow: false });
    expect(bob.autoBootInMinutes).toBeGreaterThanOrEqual(17 * 60 + 49);
    expect(bob.autoBootInMinutes).toBeLessThanOrEqual(17 * 60 + 50);
    expect(bob.clock).toMatchObject({ bankMinutes: 480, bankLeftMinutes: 480, averageTurnMinutes: 60 });
    expect(l.unverified).toMatch(/Clock dialog/);
    expect(l.clockUnread).toBeUndefined();
    // One details read.
    expect(seen.filter((m) => m === Method.GameRefresh)).toHaveLength(1);
  });

  it('view "full" lists no leavers, so it makes no details read for their clocks', async () => {
    seen = [];
    h = await harness((w) => writeGameDetailsAndChat(w, null, [{ id: BOB.inGame, bankMs: 8 * HOUR }]));
    const res = await h.call('warapp_get_game', { game_id: GAME, view: 'full' });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(seen.filter((m) => m === Method.GameRefresh)).toHaveLength(0);
  });

  it('an unreadable details read falls back to lastTurnTime and says the boots may be far too soon', async () => {
    seen = [];
    h = await harness('fail');
    const res = await h.call('warapp_get_game', { game_id: GAME });
    expect(res.isError, textOf(res)).toBeFalsy();
    const l = payload<{ leavers: { players: Array<Record<string, unknown>>; clockUnread?: string } }>(res).leavers;
    expect(l.players[0]).toMatchObject({ basis: 'lastTurnTime', autoBootInMinutes: 180 });
    expect(l.clockUnread).toMatch(/far too soon/);
  });
});
