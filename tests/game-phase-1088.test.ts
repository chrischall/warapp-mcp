// #1088: every game reads as one of lobby / playing / out (my seat has left while the others play on) / ended, so a game
// I was eliminated from never reads as "waiting on others".
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { briefGameLine, gamePhase, summarizeMyGames, type RawMyGame } from '../src/my-games.js';
import { collectedOf } from '../src/tools/end-of-game.js';
import { mySeatOf } from '../src/tools/game.js';
import { withCollected } from '../src/tools/my-games.js';
import { MAX_OUT_LISTED, notWaitingWhy, outGamesView } from '../src/tools/turn-queue.js';
import { writeBoardCache } from '../src/trend.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';

const ME = 101;
// GameState codes: 2 waiting for players, 3 playing, 4 finished, 5 distributing. Player codes: 1 invited, 2 playing,
// 3 eliminated, 4 won, 7 surrender accepted, 8 booted.
const game = (id: number, stateCode: number, mine: number | null, extra: Partial<RawMyGame> = {}): RawMyGame => ({
  id,
  name: `Game ${id}`,
  lastTurn: stateCode === 2 ? -1 : 9,
  stateCode,
  players: [
    ...(mine === null ? [] : [{ id: ME, name: 'Me', stateCode: mine, committed: false }]),
    { id: 202, name: 'Other', stateCode: 2, committed: false },
  ],
  ...extra,
});

describe('gamePhase', () => {
  it('reads ended, out, lobby and playing', () => {
    expect(gamePhase(4, 4)).toBe('ended');
    expect(gamePhase(4, 3)).toBe('ended');
    expect(gamePhase(3, 3)).toBe('out');
    expect(gamePhase(3, 7)).toBe('out');
    expect(gamePhase(5, 8)).toBe('out');
    expect(gamePhase(3, undefined)).toBe('out');
    expect(gamePhase(2, 1)).toBe('lobby');
    expect(gamePhase(2, 2)).toBe('lobby');
    expect(gamePhase(3, 2)).toBe('playing');
    expect(gamePhase(5, 2)).toBe('playing');
  });
});

describe('summarizeMyGames and the brief line', () => {
  const games = summarizeMyGames(
    [
      game(1, 3, 3), // eliminated while the others play on
      game(2, 3, 2), // my turn
      game(3, 4, 4, { seenEndGame: true }), // over, closed
      game(4, 4, 3), // over, not closed
      game(5, 2, 1), // lobby
    ],
    ME,
  );
  const byId = new Map(games.map((g) => [g.id, g]));

  it('gives every game its phase, and an ended game whether it is closed', () => {
    expect(byId.get(1)).toMatchObject({ phase: 'out', out: 'Eliminated', waitingOnYou: false });
    expect(byId.get(2)).toMatchObject({ phase: 'playing', waitingOnYou: true });
    expect(byId.get(3)).toMatchObject({ phase: 'ended', ended: { closed: true } });
    expect(byId.get(4)).toMatchObject({ phase: 'ended', ended: { closed: false } });
    expect(byId.get(5)).toMatchObject({ phase: 'lobby' });
    expect(byId.get(2)).not.toHaveProperty('ended');
    expect(byId.get(1)).not.toHaveProperty('ended');
  });

  it('never says "waiting on others" for a game my seat has left, and says an ended game is over', () => {
    expect(briefGameLine(byId.get(1)!)).toBe('1 — Game 1 — turn 10 — you are out (Eliminated), others play on');
    expect(briefGameLine(byId.get(2)!)).toBe('2 — Game 2 — turn 10 — waiting on you');
    expect(briefGameLine(byId.get(3)!)).toBe('3 — Game 3 — Finished — ended, closed');
    expect(briefGameLine(byId.get(4)!)).toBe('4 — Game 4 — Finished — ended');
    expect(briefGameLine(byId.get(5)!)).toBe('5 — Game 5 — WaitingForPlayers — waiting on others');
    // My seat not in the list reads as out, with no state to name.
    const [gone] = summarizeMyGames([game(6, 3, null)], ME);
    expect(briefGameLine(gone!)).toBe('6 — Game 6 — turn 10 — you are out (left), others play on');
  });
});

describe('collectedOf and withCollected', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('reads the standing of a finished game', () => {
    expect(collectedOf({ state: 'unknown' })).toBeNull();
    expect(collectedOf({ state: 'not-processed' })).toBe(false);
    expect(collectedOf({ state: 'record-unreadable' })).toBe(false);
    expect(collectedOf({ state: 'processed-record-pruned' })).toBe(true);
    const recorded = (status: string) => ({ state: 'recorded', outdated: false, status }) as unknown as Parameters<typeof collectedOf>[0];
    expect(collectedOf(recorded('captured'))).toBe(true);
    expect(collectedOf(recorded('read-failed'))).toBe(false);
  });

  it('adds collected to ended games only, and leaves the list alone without a data dir or account', async () => {
    const games = summarizeMyGames([game(3, 4, 4), game(2, 3, 2)], ME);
    expect(await withCollected(games, undefined, {}, ME)).toBe(games);
    dir = await mkdtemp(join(tmpdir(), 'phase-1088-'));
    expect(await withCollected(games, dir, {}, undefined)).toBe(games);
    const none = summarizeMyGames([game(2, 3, 2)], ME);
    expect(await withCollected(none, dir, {}, ME)).toBe(none);
    const out = await withCollected(games, dir, {}, ME);
    // Nothing kept on this fresh machine: its pass has not run.
    expect(out.find((g) => g.id === 3)!.ended).toEqual({ closed: false, collected: false });
    expect(out.find((g) => g.id === 2)).not.toHaveProperty('ended');
    // Profiling off: nothing can be told.
    const off = await withCollected(games, dir, { WARAPP_PLAYER_PROFILE: 'off' }, ME);
    expect(off.find((g) => g.id === 3)!.ended).toEqual({ closed: false, collected: null });
  });
});

describe('mySeatOf (warapp_get_game)', () => {
  const players = (state: string | undefined) => [
    { id: 7, name: 'Me', state, hasCommittedOrders: false },
    { id: 8, name: 'Other', state: 'Playing', hasCommittedOrders: false },
  ];
  const seat = (gameState: string, state: string | undefined, me: number | null = 7) =>
    mySeatOf({ state: gameState, players: players(state) } as unknown as Parameters<typeof mySeatOf>[0], me ?? undefined);

  it('says when my seat is out while the others play on', () => {
    const out = seat('Playing', 'Eliminated');
    expect(out).toMatchObject({ id: 7, state: 'Eliminated', phase: 'out' });
    expect(out!.note).toMatch(/nothing here waits on me/);
    expect(seat('Playing', 'SurrenderAccepted')!.phase).toBe('out');
    expect(seat('DistributingTerritories', 'Booted')!.phase).toBe('out');
  });

  it('reads playing, lobby and ended', () => {
    expect(seat('Playing', 'Playing')).toEqual({ id: 7, state: 'Playing', phase: 'playing' });
    expect(seat('WaitingForPlayers', 'Invited')).toEqual({ id: 7, state: 'Invited', phase: 'lobby' });
    expect(seat('Finished', 'Eliminated')).toEqual({ id: 7, state: 'Eliminated', phase: 'ended' });
    expect(seat('Playing', undefined)).toEqual({ id: 7, state: null, phase: 'playing' });
  });

  it('is undefined without my seat', () => {
    expect(seat('Playing', 'Playing', null)).toBeUndefined();
    expect(seat('Playing', 'Playing', 99)).toBeUndefined();
  });
});

describe('the turn queue (#1088)', () => {
  it('lists the games my seat has left, bounded', () => {
    expect(outGamesView(summarizeMyGames([game(2, 3, 2)], ME))).toEqual({});
    const view = outGamesView(summarizeMyGames([game(1, 3, 3), game(2, 3, 2), game(9, 3, 7)], ME));
    expect(view.out).toEqual([
      { id: 1, turn: 10, state: 'Eliminated' },
      { id: 9, turn: 10, state: 'SurrenderAccepted' },
    ]);
    expect(view).not.toHaveProperty('outMore');
    expect(String(view.outNote)).toMatch(/no turn of mine comes/);
    const many = summarizeMyGames(
      Array.from({ length: MAX_OUT_LISTED + 3 }, (_, i) => game(1000 + i, 3, 8)),
      ME,
    );
    const capped = outGamesView(many);
    expect((capped.out as unknown[]).length).toBe(MAX_OUT_LISTED);
    expect(capped.outMore).toBe(3);
  });

  it('says why each asked-for game is not in the queue', () => {
    const raw = [game(1, 3, 3), game(2, 3, 2, { players: [{ id: ME, name: 'Me', stateCode: 2, committed: true }] }), game(3, 4, 4), game(5, 2, 1)];
    const summary = summarizeMyGames(raw.filter((g) => g.stateCode !== 4), ME);
    const why = notWaitingWhy([1, 2, 3, 5, 77], summary, new Map(raw.map((g) => [g.id, g])));
    expect(why).toEqual({
      1: { phase: 'out', state: 'Eliminated' },
      2: { phase: 'playing', reason: 'committed' },
      3: { phase: 'ended' },
      5: { phase: 'lobby' },
      77: { phase: 'not-listed' },
    });
    const [gone] = summarizeMyGames([game(6, 3, null)], ME);
    expect(notWaitingWhy([6], [gone!], new Map())).toEqual({ 6: { phase: 'out', state: 'left' } });
  });
});

describe('warapp_get_game: my seat (#1088)', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.harness.close();
    h = undefined;
  });
  const GAME_ID = 12345678;
  const MINE = 3312345644;
  const OTHER = 7176543229;
  function playing(myState: string, gameState = 'Playing'): Record<string, unknown> {
    const f = lobbyFixture();
    const [a, b] = f.players as Array<Record<string, string>>;
    return {
      ...f,
      id: String(GAME_ID),
      state: gameState,
      numberOfTurns: '9',
      players: [
        { ...a, id: String(MINE), name: 'Me', state: myState, hasCommittedOrders: 'False' },
        { ...b, id: String(OTHER), name: 'Rival', state: 'Playing', hasCommittedOrders: 'False' },
      ],
    };
  }
  const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${MINE}</p>` };

  it('an eliminated seat reads out, before the players and waitingOn, which names only the others', async () => {
    h = await liveHarness({ feed: [playing('Eliminated')], pages: SIGNED_IN });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME_ID })) as Record<string, any>;
    expect(p.mySeat).toMatchObject({ id: MINE, state: 'Eliminated', phase: 'out' });
    expect(p.mySeat.note).toMatch(/nothing here waits on me/);
    expect(p.waitingOn).toEqual(['Rival']);
    expect(Object.keys(p).indexOf('mySeat')).toBe(Object.keys(p).indexOf('game') + 1);
  });

  it('the board cache names my seat without the signed-in account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'phase-1088-cache-'));
    await writeBoardCache(dir, GAME_ID, MINE, 9, { source: 'browser', verified: true, territories: [] });
    h = await liveHarness({ feed: [playing('Playing')], dataDir: dir });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME_ID })) as Record<string, any>;
    expect(p.mySeat).toEqual({ id: MINE, state: 'Playing', phase: 'playing' });
  });

  it('a finished game says whether its history and stats were collected; no seat known says nothing', async () => {
    // Profiling off: the signed-in account is never read for a finished game; the board cache still names my seat.
    const dir = mkdtempSync(join(tmpdir(), 'phase-1088-ended-'));
    await writeBoardCache(dir, GAME_ID, MINE, 9, { source: 'browser', verified: true, territories: [] });
    h = await liveHarness({ feed: [playing('Eliminated', 'Finished')], dataDir: dir, pages: SIGNED_IN, env: { WARAPP_PLAYER_PROFILE: 'off' } });
    const p = payload(await h.call('warapp_get_game', { game_id: GAME_ID, view: 'full' })) as Record<string, any>;
    expect(p.mySeat).toEqual({ id: MINE, state: 'Eliminated', phase: 'ended', collected: null });
    expect(h.bridge.requests.some((r) => r.path.includes('InviteToken'))).toBe(false);
    await h.harness.close();
    h = await liveHarness({ feed: [playing('Playing')] });
    const q = payload(await h.call('warapp_get_game', { game_id: GAME_ID })) as Record<string, any>;
    expect(q).not.toHaveProperty('mySeat');
  });
});
