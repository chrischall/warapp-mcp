// warapp_my_games' triage view and filters (#791 item 1): one short row per game, `waiting_only` / `unread_only`,
// and the last stored plan's incomes and surrender line read from this server's outlook log (no war.app request).
// Synthetic games, ids and names only; nothing reaches war.app.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { outlookLogPath } from '../src/outlook-log.js';
import { compactOutlookOf, storedPlanOf } from '../src/tools/my-games.js';
import { liveHarness, payload, textOf, type Harness } from './helpers.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';
import { writeGameDetailsAndChat, type SyntheticSeat } from './protocol/chat-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const ME = { token: '4412345677', inGame: 123456 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.token}</p>` };
const PLAYING = 3;
const WAITING = 2;
const P_PLAYING = 2;
const P_ELIMINATED = 3;
const H = 3_600_000;

const seat = (committed: boolean) => ({ id: ME.inGame, name: 'Ann', state: P_PLAYING, committed });
const other = (id: number, state = P_PLAYING) => ({ id, name: `P${id}`, state, committed: true });

const GAMES: SyntheticGame[] = [
  // Waiting on me, 4 hours to the boot, one opponent out.
  { id: 3001, name: 'Mine to move', lastTurn: 6, state: PLAYING, bootTimeMs: 36 * H, turnForMs: 32 * H, players: [seat(false), other(700001), other(700002, P_ELIMINATED)] },
  // Committed, unread public chat.
  { id: 3002, name: 'Chatty', lastTurn: 3, state: PLAYING, unread: { public: true }, players: [seat(true), other(700003)] },
  // Committed, quiet.
  { id: 3003, name: 'Quiet', lastTurn: 9, state: PLAYING, players: [seat(true), other(700004)] },
  // A lobby with unread private chat.
  { id: 3004, name: 'Lobby', lastTurn: -1, state: WAITING, unread: { private: true }, players: [seat(false), other(700005)] },
];

async function harness(games: SyntheticGame[], dataDir?: string, details: Record<number, SyntheticSeat[]> = {}) {
  h = await liveHarness({
    pages: SIGNED_IN,
    ...(dataDir ? { dataDir } : {}),
    warapp: (req) => {
      if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, games) };
      // Details only for the games given: the others read as unknown.
      if (req.method === Method.GameRefresh) {
        const seats = details[req.body.int32()];
        return seats ? { body: (w: Writer) => writeGameDetailsAndChat(w, null, seats) } : { error: { code: 17, message: 'no' } };
      }
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

/** An outlook log as warapp_plan_turn keeps it (figures only), for `gameId` as me. */
function writeOutlook(dir: string, gameId: number, turn: number, extra: Record<string, unknown> = {}) {
  mkdirSync(join(dir, 'outlook'), { recursive: true });
  writeFileSync(
    outlookLogPath(dir, gameId),
    JSON.stringify({
      gameId,
      playerId: Number(ME.token),
      turns: {
        [turn]: {
          mine: 40,
          low: 50,
          high: 90,
          ratio: { low: 0.4, high: 0.8 },
          state: 'even',
          income: { mine: 12, low: 18, high: 30, estimate: 24, lean: 'behind', calibrated: true, playerId: 9970000199 },
        },
      },
      latest: { turn, state: 'even', heldTurns: 2, basis: 'words', ...extra },
    }),
  );
}

const rowsOf = (p: Record<string, unknown>) => p.games as Array<Record<string, unknown>>;
const requests = () => h!.exchanges.map((e) => e.request.method);

describe('warapp_my_games triage: surrenders not read (#808)', () => {
  it('says when the details of some games could not be read, so a missing surrenderOwed is not silent', async () => {
    await harness(GAMES);
    const p = payload(await h!.call('warapp_my_games', { view: 'triage' }));
    expect(String(p.surrenderNote)).toMatch(/The details of 3 game\(s\) could not be read/);
    expect(String(p.surrenderNote)).toMatch(/surrenderOwed/);
  });

  it('carries no surrenderNote when every game was read', async () => {
    const seats = [{ id: ME.inGame }];
    await harness(GAMES, undefined, { 3001: seats, 3002: seats, 3003: seats });
    const p = payload(await h!.call('warapp_my_games', { view: 'triage' }));
    expect(p).not.toHaveProperty('surrenderNote');
  });
});

describe('warapp_my_games view "triage" (#791)', () => {
  it('one short row per game: id, turn, waiting, boot minutes, players left, unread channels; no names', async () => {
    await harness(GAMES);
    const res = await h!.call('warapp_my_games', { view: 'triage' });
    const p = payload(res);
    expect(rowsOf(p)).toEqual([
      { id: 3001, turn: 7, waiting: true, bootMinutes: 240, bootSoon: true, left: 2 },
      // Unread private chat comes next, as in the default view.
      { id: 3004, turn: null, state: 'WaitingForPlayers', phase: 'lobby', left: 2, unread: ['private'] },
      { id: 3002, turn: 4, left: 2, unread: ['public'] },
      { id: 3003, turn: 10, left: 2 },
    ]);
    expect(p).toMatchObject({ count: 4, waitingOnYou: 1, unreadGames: 2, listed: 4, complete: true });
    expect(JSON.stringify(p)).not.toMatch(/Mine to move|Chatty|Ann|P700001/);
  });

  it("adds the last stored plan's incomes and surrender line from the outlook log, with no extra request", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-triage-'));
    writeOutlook(dir, 3001, 7, { surrenderLine: { crossed: false, turnsBelow: 2, line: 0.667 } });
    writeOutlook(dir, 3003, 9);
    await harness(GAMES, dir);
    const compact = payload(await h!.call('warapp_my_games'));
    const asked = requests().length;
    const p = payload(await h!.call('warapp_my_games', { view: 'triage' }));
    // The same requests as the default view: the list and the details reads, nothing more.
    expect(requests().length - asked).toBe(asked);
    expect(rowsOf(compact).length).toBe(4);
    const rows = rowsOf(p);
    expect(rows[0]).toEqual({
      id: 3001,
      turn: 7,
      waiting: true,
      bootMinutes: 240,
      bootSoon: true,
      left: 2,
      plan: { turn: 7, myIncome: 12, strongest: { estimate: 24, low: 18, high: 30, calibrated: true } },
      // #1113: a log that kept no setting reads unknown, never neutral.
      surrenderLine: { crossed: false, turnsBelow: 2 },
      surrenderBecomes: 'unknown',
    });
    // A plan two turns old says which turn it is for; no line logged: none shown.
    expect(rows[3]).toEqual({ id: 3003, turn: 10, left: 2, plan: { turn: 9, myIncome: 12, strongest: { estimate: 24, low: 18, high: 30, calibrated: true } } });
  });

  it("ignores another account's log", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-triage-'));
    writeOutlook(dir, 3001, 7);
    const raw = JSON.parse(readFileSync(outlookLogPath(dir, 3001), 'utf8'));
    writeFileSync(outlookLogPath(dir, 3001), JSON.stringify({ ...raw, playerId: 5599999911 }));
    await harness(GAMES, dir);
    const rows = rowsOf(payload(await h!.call('warapp_my_games', { view: 'triage' })));
    expect(rows[0]).not.toHaveProperty('plan');
  });

  it('a pending surrender owed by me marks the row, puts it first and counts as waiting', async () => {
    await harness(GAMES, undefined, { 3003: [{ id: ME.inGame }, { id: 700004, surrendered: true }] });
    const p = payload(await h!.call('warapp_my_games', { view: 'triage', waiting_only: true }));
    expect(rowsOf(p)).toEqual([
      { id: 3001, turn: 7, waiting: true, bootMinutes: 240, bootSoon: true, left: 2 },
      { id: 3003, turn: 10, left: 2, surrenderOwed: true },
    ]);
    expect(p).toMatchObject({ filteredOut: 2, surrenderPending: 1 });
  });
});

describe('warapp_my_games filters (#791)', () => {
  it('waiting_only keeps the games waiting on me; the counts still describe every game', async () => {
    await harness(GAMES);
    const p = payload(await h!.call('warapp_my_games', { waiting_only: true }));
    expect(rowsOf(p).map((g) => g.id)).toEqual([3001]);
    expect(p).toMatchObject({ count: 1, filteredOut: 3, waitingOnYou: 1, listed: 4 });
  });

  it('unread_only keeps the games with unread chat on any channel', async () => {
    await harness(GAMES);
    const p = payload(await h!.call('warapp_my_games', { unread_only: true }));
    expect(rowsOf(p).map((g) => g.id).sort()).toEqual([3002, 3004]);
  });

  it('both: a game passing either (the ones that need me)', async () => {
    await harness(GAMES);
    const p = payload(await h!.call('warapp_my_games', { view: 'triage', waiting_only: true, unread_only: true }));
    expect(rowsOf(p).map((g) => g.id)).toEqual([3001, 3004, 3002]);
  });

  it('brief honours the filters', async () => {
    await harness(GAMES);
    const body = JSON.parse(textOf(await h!.call('warapp_my_games', { view: 'brief', unread_only: true }))) as { data: string[] };
    expect(body.data).toEqual(['3004 — Lobby — WaitingForPlayers — waiting on others — unread private', '3002 — Chatty — turn 4 — waiting on others — unread public']);
  });

  it('without filters the default answer carries no filteredOut', async () => {
    await harness(GAMES);
    const p = payload(await h!.call('warapp_my_games'));
    expect(p).not.toHaveProperty('filteredOut');
    expect(p.count).toBe(4);
  });
});

describe('warapp_my_games triage size (#791)', () => {
  it('a 30-game list: triage is a small fraction of the default view', async () => {
    const games: SyntheticGame[] = Array.from({ length: 30 }, (_, i) => ({
      id: 6000 + i,
      name: `Game number ${i} with a longer name`,
      lastTurn: 5 + i,
      state: PLAYING,
      bootTimeMs: 72 * H,
      ...(i % 5 === 0 ? { unread: { public: true } } : {}),
      players: [seat(i % 3 !== 0), other(710000 + i), other(720000 + i), other(730000 + i, i % 4 === 0 ? P_ELIMINATED : P_PLAYING)],
    }));
    await harness(games);
    const full = textOf(await h!.call('warapp_my_games'));
    const triage = textOf(await h!.call('warapp_my_games', { view: 'triage' }));
    // Measured 2026-12-03: default 18,185 characters, triage 2,497.
    expect(triage.length).toBeLessThan(full.length / 5);
  });
});

describe('storedPlanOf (#791)', () => {
  it('nothing without a log or a latest turn; the in-view incomes from a log kept before #436', () => {
    expect(storedPlanOf(undefined)).toBeUndefined();
    expect(storedPlanOf({ gameId: 1, playerId: 2, turns: {} })).toBeUndefined();
    const turn = { mine: 1, low: 1, high: 1, ratio: { low: 1, high: 1 }, state: 'even' as const };
    const latest = { turn: 4, state: 'even' as const, heldTurns: 1, basis: '' };
    expect(
      storedPlanOf({
        gameId: 1,
        playerId: 2,
        turns: { '4': { ...turn, figures: { mine: { armies: 9, income: 7 }, strongest: { playerId: 3, armies: 5, income: 6 } } } },
        latest,
      }),
    ).toEqual({ plan: { turn: 4, myIncome: 7, strongest: { inView: 6 } } });
    expect(storedPlanOf({ gameId: 1, playerId: 2, turns: { '4': turn }, latest })).toBeUndefined();
  });
});

describe('storedPlanOf calibration basis (#986)', () => {
  it("names the outlook's own undamped calibration beside its strongest estimate", () => {
    const turn = { mine: 1, low: 1, high: 1, ratio: { low: 1, high: 1 }, state: 'even' as const };
    const latest = { turn: 11, state: 'even' as const, heldTurns: 1, basis: '' };
    const calibration = { tracked: 55, band: '0-25', geoMean: 0.27, damping: 1 };
    const income = { mine: 107, low: 55, high: 204, estimate: 204, lean: 'behind', calibrated: true, calibration };
    const out = storedPlanOf({ gameId: 1, playerId: 2, turns: { '11': { ...turn, income } }, latest }) as { plan: { strongest: Record<string, unknown> } };
    expect(out.plan.strongest).toMatchObject({ estimate: 204, calibration });
    expect(out.plan.strongest.calibrationNote).toMatch(/undamped.*opponents\[\]\.estimate damps/);
    const bare = storedPlanOf({ gameId: 1, playerId: 2, turns: { '11': { ...turn, income: { ...income, calibration: undefined } } }, latest }) as {
      plan: { strongest: Record<string, unknown> };
    };
    expect(bare.plan.strongest.calibrationNote).toBeUndefined();
  });
});

describe('compactOutlookOf (#852)', () => {
  const turn = { mine: 1, low: 1, high: 1, ratio: { low: 1, high: 1 }, state: 'even' as const };
  const income = { mine: 10, low: 18, high: 30, estimate: 24, lean: 'behind', calibrated: true };
  it('nothing without a latest outlook', () => {
    expect(compactOutlookOf(undefined)).toBeUndefined();
    expect(compactOutlookOf({ gameId: 1, playerId: 2, turns: {} })).toBeUndefined();
  });
  it('the state, the lean, my income against the strongest estimate and the surrender line with its need and level', () => {
    const latest = { turn: 6, state: 'even' as const, lean: 'behind' as const, heldTurns: 3, basis: 'x', surrenderLine: { crossed: false, turnsBelow: 2, line: 16 } };
    expect(compactOutlookOf({ gameId: 1, playerId: 2, turns: { '6': { ...turn, income } }, latest })).toEqual({
      state: 'even',
      lean: 'behind',
      plan: { turn: 6, myIncome: 10, strongest: { estimate: 24, low: 18, high: 30, calibrated: true } },
      surrenderLine: { crossed: false, turnsBelow: 2, needed: 3, line: 16 },
      surrenderBecomes: 'unknown',
    });
  });
  it('a winning state with no income or line keeps the state alone', () => {
    const latest = { turn: 6, state: 'winning' as const, heldTurns: 3, basis: 'x' };
    expect(compactOutlookOf({ gameId: 1, playerId: 2, turns: { '6': turn }, latest })).toEqual({ state: 'winning' });
  });
});
