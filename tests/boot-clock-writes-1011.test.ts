// #1011: warapp_boot_player's gate and warapp_surrender's leavers count each player's own boot clock (turn start and
// bank, from the game details) as warapp_get_game does (#983), falling back to lastTurnTime when it does not read.
// Synthetic games only; every id is made up.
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

/** A banking-boot game being played (DirectBoot and AutoBoot 48 h): Bob has not committed; lastTurnTime 50 h ago. */
function game(): Record<string, unknown> {
  const f = lobbyFixture();
  const at = new Date(Date.now() - 50 * HOUR).toISOString().slice(0, 19);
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

function harness(details: ((w: Writer) => void) | 'fail') {
  const seen: number[] = [];
  return liveHarness({
    feed: [game(), game(), game()],
    pages: ME_PAGE,
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      seen.push(req.method);
      if (req.method === Method.GameRefresh) {
        if (details === 'fail') throw new Error('no details');
        return { body: details };
      }
      throw new Error(`unexpected method ${req.method}`);
    },
  }).then((x) => Object.assign(x, { seen }));
}

/** Bob's own turn began `startedHoursAgo` hours ago with `bankHours` banked. */
const bobClock = (startedHoursAgo: number, bankHours: number) => (w: Writer) =>
  writeGameDetailsAndChat(w, null, [
    { id: ANN.inGame, committed: true, bankMs: 8 * HOUR },
    { id: BOB.inGame, bankMs: bankHours * HOUR, turnStartedAt: new Date(Date.now() - startedHoursAgo * HOUR) },
  ]);

describe('warapp_boot_player counts the boot clock (#1011)', () => {
  it('refuses while Bob still has banked time, though lastTurnTime is past the direct boot', async () => {
    const hh = await harness(bobClock(45, 8));
    h = hh;
    const res = await hh.call('warapp_boot_player', { game_id: GAME, player: 'Bob' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/has not passed: \d+ minute\(s\) to go/);
    expect(hh.seen).not.toContain(Method.BootPlayer);
  });

  it("previews a due boot at Bob's own direct-boot time (turn start + boot + bank), basis clock", async () => {
    const hh = await harness(bobClock(60, 1));
    h = hh;
    const pv = payload<Record<string, any>>(await hh.call('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
    const preview = (pv.preview ?? pv) as Record<string, any>;
    expect(preview.basis).toBe('clock');
    const start = Date.parse(preview.turnStartedAt);
    expect(Math.abs(start - (Date.now() - 60 * HOUR))).toBeLessThan(5_000);
    expect(Date.parse(preview.directBootAt)).toBe(start + 48 * HOUR + 1 * HOUR);
    expect(preview.bankMinutes).toBe(60);
  });

  it('falls back to lastTurnTime when the details do not read, and says so', async () => {
    const hh = await harness('fail');
    h = hh;
    const pv = payload<Record<string, any>>(await hh.call('warapp_boot_player', { game_id: GAME, player: 'Bob' }));
    const preview = (pv.preview ?? pv) as Record<string, any>;
    expect(preview.basis).toBe('lastTurnTime');
    expect(String(preview.clockUnread)).toMatch(/could not be read/);
  });
});

describe("warapp_surrender's leavers count the boot clock (#1011)", () => {
  it('a player lastTurnTime puts past its boot but its clock puts 11 h off is listed with its own times', async () => {
    const hh = await harness(bobClock(45, 8));
    h = hh;
    const pv = payload<Record<string, any>>(await hh.call('warapp_surrender', { game_id: GAME }));
    const preview = (pv.preview ?? pv) as Record<string, any>;
    const bob = (preview.leavers.players as Array<Record<string, any>>).find((l) => l.id === Number(BOB.feed))!;
    expect(bob.basis).toBe('clock');
    const start = Date.now() - 45 * HOUR;
    expect(Math.abs(Date.parse(bob.directBootAt) - (start + 56 * HOUR))).toBeLessThan(5_000);
    expect(Math.abs(Date.parse(bob.autoBootAt) - (start + 56 * HOUR))).toBeLessThan(5_000);
  });

  it('a player whose clock is past the 24 h window is not listed', async () => {
    const hh = await harness(bobClock(1, 8));
    h = hh;
    const pv = payload<Record<string, any>>(await hh.call('warapp_surrender', { game_id: GAME }));
    const preview = (pv.preview ?? pv) as Record<string, any>;
    expect(preview.leavers).toBeUndefined();
  });
});
