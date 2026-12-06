import { afterEach, describe, expect, it } from 'vitest';
import { armiesToTake } from '../src/analysis/index.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordSeenTurn } from '../src/decision-log.js';
import { MAX_LEAVERS, MAX_LISTED_PLAYERS } from '../src/tools/game.js';
import { MAX_TURN_ORDER_IDS } from '../src/tools/turn-order.js';
import { readOutlookLog, recordOutlook } from '../src/outlook-log.js';
import { harnessFor, liveHarness, lobbyFixture, payload, textOf, TOKEN, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;

/** The lobby fixture turned into an in-progress game with a (synthetic, loose-format) standing. */
function playingFixture(): Record<string, unknown> {
  const f = lobbyFixture();
  return {
    ...f,
    state: 'Playing',
    numberOfTurns: '3',
    players: (f.players as Array<Record<string, string>>).map((p, i) => ({
      ...p,
      hasCommittedOrders: i === 1 ? 'True' : 'False',
    })),
    standing: [
      { terrID: '159', ownedBy: '1000', armies: '4', fogLevel: 'Visible' },
      { terrID: '161', ownedBy: '1000', armies: '3', fogLevel: 'Visible' },
      { terrID: '157', ownedBy: 'Neutral', armies: '2', fogLevel: 'Visible' },
      { terrID: '158', ownedBy: '1001', armies: '7', fogLevel: 'Visible' },
      { terrID: '135', ownedBy: 'Neutral', armies: '0', fogLevel: 'Fogged' },
    ],
  };
}

describe('warapp_get_game', () => {
  it('compact (default): state, turn, players with committed flags, settings digest, map summary', async () => {
    h = await harnessFor(playingFixture());
    const res = await h.call('warapp_get_game', { game_id: GAME });
    const p = payload(res);
    expect(p.untrusted_content).toBe(true);
    // #130: `turn` is the turn being played (numberOfTurns + 1), as every turn tool reports it;
    // the completed turns are `turnsCompleted`.
    expect(p.game).toMatchObject({ id: GAME, name: 'Synthetic lobby game', state: 'Playing', turn: 4, turnsCompleted: 3 });
    const players = p.players as Array<Record<string, unknown>>;
    expect(players).toHaveLength(9);
    expect(players[0]).toEqual({ id: 1000, name: 'Player 1', state: 'Playing', committed: false });
    expect(players[1]!.committed).toBe(true);
    expect(p.waitingOn).toHaveLength(8);
    expect(p.map).toEqual({ id: 39905, name: expect.any(String), territories: 761, bonuses: 372 });
    const settings = p.settings as Record<string, unknown>;
    expect(settings).toMatchObject({ offensiveKillRate: expect.any(Number), defensiveKillRate: expect.any(Number) });
    expect(Array.isArray(settings.cards)).toBe(true);
    expect(settings).not.toHaveProperty('raw');
    expect(p.boardAvailable).toBe(true);
    // Settings are always requested; history/chat only when asked.
    expect(h.calls[0]!.url).toContain('GetSettings=true');
    expect(h.calls[0]!.url).not.toContain('GetHistory');
    expect(h.calls[0]!.url).not.toContain('GetChat');
    expect(textOf(res)).not.toContain(TOKEN);
  });

  it('flags AI players in compact', async () => {
    const f = lobbyFixture();
    const players = f.players as Array<Record<string, string>>;
    players[2] = { ...players[2]!, isAI: 'True', humanTurnedIntoAI: 'True' };
    h = await harnessFor({ ...f, state: 'Playing' });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    expect((p.players as Array<Record<string, unknown>>)[2]).toMatchObject({ ai: true, turnedIntoAI: true });
    expect(p.waitingOn).toHaveLength(8);
  });

  it('#971: a surrendered seat reads as out, flagged static when no AI plays it, and is never waited on or near a boot', async () => {
    const f = playingFixture();
    const players = (f.players as Array<Record<string, string>>).map((p, i) => (i === 0 ? { ...p, state: 'SurrenderAccepted' } : p));
    h = await harnessFor({ ...f, players });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    const rows = p.players as Array<Record<string, unknown>>;
    expect(rows[0]).toEqual({ id: 1000, name: 'Player 1', state: 'SurrenderAccepted', committed: false, staticSeat: true });
    expect(rows[2]).not.toHaveProperty('staticSeat');
    expect(p.waitingOn).not.toContain('Player 1');
    expect((p.leavers as { players: Array<Record<string, unknown>> }).players.map((x) => x.id)).not.toContain(1000);
    // A game whose surrendered seats an AI plays: still out, but not static.
    await h.harness.close();
    h = await harnessFor({ ...f, players, settings: { ...(f.settings as Record<string, unknown>), SurrenderedPlayersTurnIntoAIs: 'True' } });
    const q = payload(await h.call('warapp_get_game', { game_id: GAME }));
    expect((q.players as Array<Record<string, unknown>>)[0]).not.toHaveProperty('staticSeat');
  });

  it('compact reads the end-of-game settings and lists the players close to a boot, saying lastTurnTime is unverified (#178)', async () => {
    h = await harnessFor(playingFixture());
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    expect(p.endRules).toMatchObject({ instantSurrender: true, surrenderedTurnIntoAI: false, autoBootMinutes: 2880 });
    const l = p.leavers as { players: Array<Record<string, unknown>>; unverified: string };
    expect(l.players[0]).toMatchObject({ id: 1000, name: 'Player 1', becomes: 'neutral', autoBootInMinutes: 0 });
    expect(l.players.map((x) => x.id)).not.toContain(1001);
    expect(l.unverified).toMatch(/lastTurnTime/);
  });

  it('#632: compact says which players can be booted now, and how (past the direct-boot time)', async () => {
    h = await harnessFor(playingFixture());
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    const l = p.leavers as { players: Array<Record<string, unknown>>; bootNote?: string };
    expect(l.players[0]).toMatchObject({ id: 1000, directBootInMinutes: 0, canBootNow: true });
    expect(l.bootNote).toMatch(/warapp_boot_player/);
    // A boot time not yet passed: not bootable now, no note.
    const f = playingFixture();
    await h.harness.close();
    h = await harnessFor({ ...f, lastTurnTime: new Date(Date.now() - 60_000).toISOString().slice(0, 19) });
    const q = payload(await h.call('warapp_get_game', { game_id: GAME }));
    const m = q.leavers as { players: Array<Record<string, unknown>>; bootNote?: string };
    expect(m.players[0]).toMatchObject({ canBootNow: false });
    expect(m.players[0]!.directBootInMinutes).toBeGreaterThan(0);
    expect(m.bootNote).toBeUndefined();
  });

  it('compact lists at most MAX_LEAVERS leavers, the soonest boots first, and counts the rest (a mega game)', async () => {
    const f = playingFixture();
    const base = (f.players as Array<Record<string, string>>)[0]!;
    const players = Array.from({ length: MAX_LEAVERS + 9 }, (_, i) => ({
      ...base,
      id: String(5000 + i),
      name: `Seat ${i}`,
      hasCommittedOrders: 'False',
    }));
    h = await harnessFor({ ...f, players });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    const l = p.leavers as { players: Array<Record<string, unknown>>; omitted?: number };
    expect(l.players).toHaveLength(MAX_LEAVERS);
    expect(l.omitted).toBe(9);
    const soonest = l.players.map((x) => Math.min(Number(x.autoBootInMinutes ?? Infinity), Number(x.directBootInMinutes ?? Infinity)));
    expect(soonest).toEqual([...soonest].sort((a, b) => a - b));
    // Every waiting human is still named in waitingOn.
    expect(p.waitingOn).toHaveLength(MAX_LEAVERS + 9);
  });

  describe('a 200-seat game on turn 1 (a mega game: 45815034 answered 63 KB)', () => {
    const ME = 5150;
    /** 200 seats: 170 playing (20 of them AIs; me the seat at index 150), 15 eliminated, 10 booted, 5 surrendered. */
    function megaFixture(): Record<string, unknown> {
      const f = playingFixture();
      const base = (f.players as Array<Record<string, string>>)[0]!;
      const stateOf = (i: number) => (i < 170 ? 'Playing' : i < 185 ? 'Eliminated' : i < 195 ? 'Booted' : 'SurrenderAccepted');
      const isAI = (i: number) => i === 149 || (i > 150 && i < 170);
      const players = Array.from({ length: 200 }, (_, i) => ({
        ...base,
        id: String(5000 + i),
        name: `Seat number ${i}`,
        state: stateOf(i),
        isAI: isAI(i) ? 'True' : 'False',
        hasCommittedOrders: i % 7 === 0 ? 'True' : 'False',
      }));
      return { ...f, players, numberOfTurns: '0', lastTurnTime: new Date(Date.now() - 60_000).toISOString().slice(0, 19) };
    }

    async function megaHarness(): Promise<Harness> {
      const dataDir = mkdtempSync(join(tmpdir(), 'warapp-mega-'));
      // A decision log of mine, so turnOrder is reported (nothing read yet: every seat unknown).
      await recordSeenTurn(dataDir, GAME, ME, { turn: 0, orders: [] });
      return liveHarness({ feed: [megaFixture()], dataDir });
    }

    it('keeps the compact reply well under 30,000 characters', async () => {
      h = await megaHarness();
      const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
      expect(p.turnOrder).toBeDefined();
      const size = JSON.stringify(p).length;
      // 35,941 before the cap on players and the counted turn order; 11,800 after.
      expect(size).toBeLessThan(20_000);
    });

    it('lists the seats still playing, capped, me included, and counts the rest by state', async () => {
      h = await megaHarness();
      const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
      const players = p.players as Array<Record<string, unknown>>;
      expect(players.every((x) => x.state === 'Playing')).toBe(true);
      // The first MAX_LISTED_PLAYERS seats still playing, in the game's order, then me.
      expect(players.map((x) => x.id)).toEqual([...Array.from({ length: MAX_LISTED_PLAYERS }, (_, i) => 5000 + i), ME]);
      expect(p.playersOmitted).toEqual({
        count: 200 - players.length,
        byState: { Playing: 170 - players.length, Eliminated: 15, Booted: 10, SurrenderAccepted: 5 },
        ai: 20,
        note: expect.stringMatching(/waitingOn/),
      });
      // waitingOn still names every human still to commit.
      const waiting = Array.from({ length: 170 }, (_, i) => i).filter((i) => i % 7 !== 0 && !(i === 149 || (i > 150 && i < 170)));
      expect(p.waitingOn).toEqual(waiting.map((i) => `Seat number ${i}`));
    });

    it('counts the unknown turn order instead of listing every seat, and keeps only the known per-opponent rows', async () => {
      h = await megaHarness();
      const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
      const t = p.turnOrder as { turns: Array<Record<string, unknown>>; perOpponent: unknown[]; perOpponentUnknown?: number; firstMover: unknown };
      expect(t.turns.length).toBeGreaterThan(0);
      for (const row of t.turns) {
        expect(row).not.toHaveProperty('unknown');
        expect(row.unknownCount).toBe(169);
        expect(row.beforeMe).toEqual([]);
        expect(row.afterMe).toEqual([]);
      }
      expect(t.perOpponent).toEqual([]);
      expect(t.perOpponentUnknown).toBe(169);
      expect(t.firstMover).toBeNull();
      // The full view stays exhaustive.
      const full = payload(await h.call('warapp_get_game', { game_id: GAME, view: 'full' }));
      const ft = full.turnOrder as { turns: Array<{ unknown: unknown[] }>; perOpponent: unknown[] };
      expect(ft.turns[0]!.unknown).toHaveLength(169);
      expect(ft.perOpponent).toHaveLength(169);
      expect(MAX_TURN_ORDER_IDS).toBe(10);
    });
  });

  it('compact lists no leavers in a game with no AutoBoot or DirectBoot: nobody is close to a boot (#178)', async () => {
    const f = playingFixture();
    const settings = { ...(f.settings as Record<string, unknown>) };
    delete settings.AutoBoot;
    delete settings.DirectBoot;
    h = await harnessFor({ ...f, settings });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    expect((p.waitingOn as unknown[]).length).toBeGreaterThan(0);
    expect(p.leavers).toBeUndefined();
  });

  it('records my final result in the outlook log of a finished game this server planned, and only then (#178)', async () => {
    const f = lobbyFixture();
    const finished = {
      ...f,
      state: 'Finished',
      players: (f.players as Array<Record<string, string>>).map((p, i) => ({ ...p, state: i === 0 ? 'Won' : 'Eliminated' })),
    };
    h = await liveHarness({ feed: [finished, finished] });
    await h.call('warapp_get_game', { game_id: GAME });
    expect(await readOutlookLog(h.dataDir, GAME, 1000)).toBeUndefined();
    await recordOutlook(h.dataDir, GAME, 1000, { state: null, heldTurns: 1, k: 3, threshold: 2.4, basis: 'b', turns: [] });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    expect(p.leavers).toBeUndefined();
    expect((await readOutlookLog(h.dataDir, GAME, 1000))?.result).toBe('Won');
  });

  it('a lobby has no board and no turn yet', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_get_game', { game_id: GAME }));
    expect(p.boardAvailable).toBe(false);
    expect((p.game as Record<string, unknown>).turn).toBeNull();
  });

  it('full keeps every normalized field but summarizes the map', async () => {
    h = await harnessFor(playingFixture());
    const p = payload(await h.call('warapp_get_game', { game_id: GAME, view: 'full' }));
    const game = p.game as Record<string, unknown>;
    expect(game.players).toHaveLength(9);
    expect((game.settings as Record<string, unknown>).raw).toBeDefined();
    expect(game.map).toEqual({ id: 39905, name: expect.any(String), territories: 761, bonuses: 372 });
    expect((game.standing as { territories: unknown[] }).territories).toHaveLength(5);
  });

  it('raw returns the whole normalized game (map included), minified like every answer, still fenced', async () => {
    h = await harnessFor();
    const res = await h.call('warapp_get_game', { game_id: GAME, view: 'raw' });
    expect(textOf(res)).not.toContain('\n  ');
    const p = payload(res);
    expect(p.untrusted_content).toBe(true);
    expect(((p.game as { map: { territories: unknown[] } }).map.territories)).toHaveLength(761);
  });

  it('passes include_history / include_chat through as GetHistory / GetChat', async () => {
    h = await harnessFor({ ...lobbyFixture(), chat: [{ text: 'hi' }] });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME, include_history: true, include_chat: true }));
    expect(h.calls[0]!.url).toContain('GetHistory=true');
    expect(h.calls[0]!.url).toContain('GetChat=true');
    expect(p.chat).toEqual([{ text: 'hi' }]);
  });

  it('carries the raw history in a window of whole turns, with history_from / history_to (#709)', async () => {
    const turn = (n: number) => ({ [`standing${n}`]: [{ terrID: '1', ownedBy: 'Neutral', armies: '2', fogLevel: 'Visible' }], [`turn${n}`]: { date: 'x', orders: [] } });
    h = await harnessFor({ ...lobbyFixture(), state: 'Finished', ...turn(0), ...turn(1), ...turn(2) });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME, include_history: true, view: 'raw', history_from: 1, history_to: 1 }));
    expect(Object.keys((p.game as { history: object }).history)).toEqual(['standing1', 'turn1']);
    expect(p.historyWindow).toMatchObject({ turns: { first: 1, last: 1 }, of: { first: 0, last: 2 } });
    const whole = payload(await h.call('warapp_get_game', { game_id: GAME, include_history: true, view: 'raw' }));
    expect(whole.historyWindow).toMatchObject({ turns: { first: 0, last: 2 } });
    expect(whole.historyWindow).not.toHaveProperty('next');
    // The full view keeps the history's summary only: the turns are for the server, or an explicit raw read.
    const full = payload(await h.call('warapp_get_game', { game_id: GAME, include_history: true, view: 'full' }));
    expect(full.game).not.toHaveProperty('history');
    expect(full).toHaveProperty('historyRead');
  });

  it('rejects a bad game id before any request', async () => {
    h = await harnessFor();
    const res = await h.call('warapp_get_game', { game_id: 0 });
    expect(res.isError).toBe(true);
    expect(h.calls).toHaveLength(0);
  });

  it('surfaces a not-found game as an error with the hint', async () => {
    h = await harnessFor({ termsOfUse: 'x', error: 'Loading the game produced an error: ServerGameKeyNotFound' });
    const res = await h.call('warapp_get_game', { game_id: 99 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/no game 99/);
    expect(textOf(res)).toMatch(/GameID=/);
  });
});

describe('warapp_get_map', () => {
  it('compact: ranked bonus table (easiest first, positive only) + chokepoints, limited', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_get_map', { game_id: GAME }));
    expect(p.map).toEqual({ id: 39905, name: expect.any(String), territories: 761, bonuses: 372 });
    const bonuses = p.bonuses as Array<Record<string, number>>;
    expect(bonuses).toHaveLength(25);
    expect(p.bonusesShown).toBe('25 of 316');
    // #70: the compact table hides zero- and negative-value bonuses, and says how many.
    expect(p.bonusesHidden).toMatch(/^56 zero- or negative-value bonuses not listed/);
    for (let i = 1; i < bonuses.length; i++) expect(bonuses[i - 1]!.score).toBeGreaterThanOrEqual(bonuses[i]!.score!);
    expect(Object.keys(bonuses[0]!).sort()).toEqual(
      ['bonusId', 'borders', 'entryPoints', 'name', 'score', 'territories', 'value', 'valuePerTerritory'].sort(),
    );
    const chokes = p.chokepoints as Array<Record<string, unknown>>;
    expect(chokes.length).toBeGreaterThan(0);
    expect(chokes.length).toBeLessThanOrEqual(20);
    expect(chokes[0]).toHaveProperty('reasons');
  });

  it('filters by bonus name (case-insensitive substring) with the members spelled out', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, bonus: 'broken branch' }));
    const bonuses = p.bonuses as Array<Record<string, unknown>>;
    expect(bonuses.map((b) => b.name)).toEqual(['Broken Branch Riverlords']);
    const b = bonuses[0]!;
    expect(b.value).toBe(2);
    expect((b.territories as Array<{ id: number; name: string }>).map((t) => t.name).sort()).toEqual(
      ['Hornwood', 'Sheepshead Hills', "Widow's Watch"],
    );
    expect(Array.isArray(b.borders)).toBe(true);
    expect(Array.isArray(b.entryPoints)).toBe(true);
    expect(p).not.toHaveProperty('chokepoints');
  });

  it("reports the game's overridden bonus values (#62)", async () => {
    const f = lobbyFixture();
    h = await harnessFor({
      ...f,
      settings: { ...(f.settings as Record<string, unknown>), OverriddenBonuses: [{ bonusID: '118', value: '9' }] },
    });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, bonus: 'broken branch' }));
    expect((p.bonuses as Array<{ value: number }>)[0]!.value).toBe(9);
  });

  it('income_map: only the bonuses that pay under the game\'s overrides, each with its size and members, and the base income', async () => {
    const f = lobbyFixture();
    h = await harnessFor({
      ...f,
      settings: {
        ...(f.settings as Record<string, unknown>),
        MinimumArmyBonus: 15,
        // Broken Branch (118, +2 on the map) is worth nothing in this game; 119 is worth 40.
        OverriddenBonuses: [
          { bonusID: 118, value: 0 },
          { bonusID: 119, value: 40 },
        ],
      },
    });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, income_map: true }));
    const im = p.incomeMap as {
      baseIncome: number;
      paying: number;
      notPaying: number;
      bonuses: Array<{ bonusId: number; name: string; value: number; size: number; territories: Array<{ id: number; name: string }> }>;
    };
    expect(im.baseIncome).toBe(15);
    // 316 positive on the map, one of them overridden to 0.
    expect(im.paying).toBe(315);
    expect(im.notPaying).toBe(372 - 315);
    expect(im.bonuses).toHaveLength(315);
    expect(im.bonuses.some((b) => b.bonusId === 118)).toBe(false);
    expect(im.bonuses.every((b) => b.value > 0 && b.size === b.territories.length)).toBe(true);
    // Highest value first.
    expect(im.bonuses[0]!.bonusId).toBe(119);
    expect(im.bonuses[0]!.value).toBe(40);
    const values = im.bonuses.map((b) => b.value);
    expect([...values].sort((a, b) => b - a)).toEqual(values);
    expect(p).not.toHaveProperty('chokepoints');
  });

  it('income_map honours limit and the bonus filter, and never lists a zero bonus the filter names', async () => {
    const f = lobbyFixture();
    h = await harnessFor({
      ...f,
      settings: { ...(f.settings as Record<string, unknown>), OverriddenBonuses: [{ bonusID: 118, value: 0 }] },
    });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, income_map: true, limit: 3 }));
    expect((p.incomeMap as { bonuses: unknown[] }).bonuses).toHaveLength(3);
    expect((p.incomeMap as { bonusesShown: string }).bonusesShown).toBe('3 of 315');
    const q = payload(await h.call('warapp_get_map', { game_id: GAME, income_map: true, bonus: 'broken branch' }));
    expect((q.incomeMap as { bonuses: unknown[] }).bonuses).toEqual([]);
  });

  it('sort: value orders by value desc; limit caps rows', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, sort: 'value', limit: 5 }));
    const values = (p.bonuses as Array<{ value: number }>).map((b) => b.value);
    expect(values).toHaveLength(5);
    expect([...values].sort((a, b) => b - a)).toEqual(values);
  });

  it('sort: name orders alphabetically', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, sort: 'name', limit: 10 }));
    const names = (p.bonuses as Array<{ name: string }>).map((b) => b.name);
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names);
  });

  it('an unmatched bonus filter is an error naming the filter', async () => {
    h = await harnessFor();
    const res = await h.call('warapp_get_map', { game_id: GAME, bonus: 'zzz-nothing' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/zzz-nothing/);
  });

  it('full: every bonus (non-positive included) with member lists, every chokepoint', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, view: 'full' }));
    expect(p.bonuses).toHaveLength(372);
    expect(p).not.toHaveProperty('bonusesHidden');
    expect((p.bonuses as Array<Record<string, unknown>>)[0]).toHaveProperty('territories');
  });

  it('reuses the cached map on a second call (GetMap=false)', async () => {
    h = await harnessFor(lobbyFixture(), { ...lobbyFixture(), map: {} });
    await h.call('warapp_get_map', { game_id: GAME });
    const p = payload(await h.call('warapp_get_map', { game_id: GAME, limit: 1 }));
    expect(h.calls[1]!.url).toContain('GetMap=false');
    expect(p.bonuses).toHaveLength(1);
  });
});

describe('warapp_analyze_board', () => {
  it('errors clearly when neither the feed nor the live board has one for the game', async () => {
    h = await harnessFor();
    const res = await h.call('warapp_analyze_board', { game_id: GAME, player: 1000 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/war\.app has no board for game 12345678 yet/i);
    expect(textOf(res)).toMatch(/WaitingForPlayers/);
    expect(h.exchanges.map((e) => e.request.method)).toEqual([41]);
  });

  it('asks which player when none is given, listing them', async () => {
    h = await harnessFor(playingFixture());
    const res = await h.call('warapp_analyze_board', { game_id: GAME });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/⟦Player 1⟧ \(1000\)/);
  });

  it('rejects an unknown player', async () => {
    h = await harnessFor(playingFixture());
    const res = await h.call('warapp_analyze_board', { game_id: GAME, player: 'Nobody' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Nobody/);
  });

  it('analyzes the board for a player by name: income, closest bonuses, threats, assumptions', async () => {
    h = await harnessFor(playingFixture());
    const p = payload(await h.call('warapp_analyze_board', { game_id: GAME, player: 'player 1' }));
    expect(p.untrusted_content).toBe(true);
    expect(p.player).toEqual({ id: 1000, name: 'Player 1' });
    expect(p.boardVerified).toBe(false);
    expect(p.territoryCount).toBe(2);
    expect(p.armies).toBe(7);
    expect((p.income as { total: number }).total).toBeGreaterThan(0);
    const closest = p.closestBonuses as Array<Record<string, unknown>>;
    const bb = closest.find((b) => b.name === 'Broken Branch Riverlords')!;
    expect(bb).toBeDefined();
    const settings = lobbyFixture().settings as Record<string, number>;
    expect(bb.missing).toEqual([
      {
        territoryId: 157,
        name: "Widow's Watch",
        owner: 'neutral',
        armies: 2,
        armiesToTake: armiesToTake(2, {
          offensiveKillRate: settings.OffensiveKillRate,
          defensiveKillRate: settings.DefensiveKillRate,
        }),
      },
    ]);
    const threats = p.threats as Array<Record<string, unknown>>;
    expect(threats[0]).toMatchObject({ territoryId: 158, player: 'Player 2', armies: 7 });
    expect((p.assumptions as string[]).join(' ')).toMatch(/unverified/);
  });

  it('full: the whole analysis with player ids', async () => {
    h = await harnessFor(playingFixture());
    const p = payload(await h.call('warapp_analyze_board', { game_id: GAME, player: 1000, view: 'full', limit: 1 }));
    expect(p.playerId).toBe(1000);
    expect(p.players).toHaveLength(9);
    expect(p.closestBonuses).toHaveLength(1);
    expect((p.threats as Array<{ playerId: number }>)[0]!.playerId).toBe(1001);
  });

  it('accepts the player by id', async () => {
    h = await harnessFor(playingFixture());
    const p = payload(await h.call('warapp_analyze_board', { game_id: GAME, player: '1001' }));
    expect(p.player).toEqual({ id: 1001, name: 'Player 2' });
    expect(p.territoryCount).toBe(1);
  });
});

describe('warapp_plan_route', () => {
  it('finds the shortest path between two territories by name', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_plan_route', { game_id: GAME, from: "widow's watch", to: 'Hornwood' }));
    expect(p.from).toEqual({ id: 157, name: "Widow's Watch" });
    expect(p.to).toEqual({ id: 159, name: 'Hornwood' });
    expect(p.hops).toBe(2);
    const path = p.path as Array<{ id: number; name: string }>;
    expect(path[0]!.id).toBe(157);
    expect(path[path.length - 1]!.id).toBe(159);
  });

  it('accepts territory ids', async () => {
    h = await harnessFor();
    const p = payload(await h.call('warapp_plan_route', { game_id: GAME, from: '159', to: 161 }));
    expect(p.hops).toBe(1);
  });

  it('a unique partial name resolves; an ambiguous one lists candidates', async () => {
    h = await harnessFor();
    const ok = payload(await h.call('warapp_plan_route', { game_id: GAME, from: 'Sheepshead', to: 'Hornwood' }));
    expect(ok.from).toEqual({ id: 161, name: 'Sheepshead Hills' });
    const res = await h.call('warapp_plan_route', { game_id: GAME, from: 'Mistwood', to: 'Hornwood' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Mistwood.*matches 2 territories/s);
  });

  it('an unknown territory is an error naming it', async () => {
    h = await harnessFor();
    const res = await h.call('warapp_plan_route', { game_id: GAME, from: 'Atlantis', to: 'Hornwood' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Atlantis/);
  });
});
