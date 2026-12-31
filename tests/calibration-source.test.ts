// What the calibration harness (#318, scripts/calibrate.mjs) scores: the end-of-game records alone, the
// one history read per finished game (P2), matched to the game's settings record when it is still kept,
// read on their own (their own settings, the stored map) when it aged out. Synthetic only.
import { storedText } from './stored-text.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { BoardState } from '../src/board.js';
import { calibrationSourceStream, calibrationSources } from '../src/calibration-source.js';
import { calibrationHarness } from '../src/tools/calibration-harness.js';
import { harnessResultPath, resetHarnessJobs } from '../src/tools/calibration-job.js';
import { harnessView } from '../src/tools/calibration.js';
import { finishedDir, finishedPath, finishedRecordOf, writeFinishedRecord } from '../src/finished-store.js';
import { writeStoredMap } from '../src/map-store.js';
import { normalizeMap, type Game } from '../src/normalize.js';
import { playerSaltForWrite } from '../src/player-record-store.js';
import { gameRecordPath, nameFreeSettings, writeGameRecord } from '../src/replay.js';
import { writeBoardCache, writeOrdersCache } from '../src/trend.js';
import { liveHarness } from './helpers.js';

const ANN = 4412345677;
const BOB = 7176543229;
const MAP = normalizeMap({
  id: '77',
  name: 'Line',
  territories: [1, 2, 3].map((id) => ({ id: String(id), name: `T${id}`, connectedTo: [id - 1, id + 1].filter((n) => n >= 1 && n <= 3) })),
  bonuses: [{ id: '100', name: 'West', value: '3', territoryIDs: [1, 2] }],
});

function game(id: number): Game {
  return {
    id,
    name: 'Secret',
    state: 'Finished',
    numberOfTurns: 1,
    players: [
      { id: ANN, name: 'Ann', isAI: false, humanTurnedIntoAI: false, hasCommittedOrders: false, state: 'Won' },
      { id: BOB, name: 'Bob', isAI: false, humanTurnedIntoAI: false, hasCommittedOrders: false, state: 'Eliminated' },
    ],
    settings: { raw: { Map: '77', MinimumArmyBonus: '5' }, mapId: 77, minimumArmyBonus: 5 } as never,
  } as Game;
}

const board = (owner3: number): BoardState => ({
  source: 'gamefeed',
  verified: false,
  territories: [
    { territoryId: 1, owner: { kind: 'player', playerId: ANN }, armies: 5 },
    { territoryId: 2, owner: { kind: 'neutral' }, armies: 2 },
    { territoryId: 3, owner: { kind: 'player', playerId: owner3 }, armies: 4 },
  ],
});

async function keep(dir: string, salt: string, id: number, status: 'captured' | 'read-failed' = 'captured') {
  const g = game(id);
  await writeFinishedRecord(
    dir,
    finishedPath(dir, salt, ANN, id),
    finishedRecordOf({ salt, me: ANN, status, game: g, settings: nameFreeSettings(g), mapId: 77, boards: [{ turn: 0, board: board(BOB) }, { turn: 1, board: board(ANN) }] }),
  );
}

describe('calibrationSources (#318)', () => {
  it('matches a record to its settings record (my cached boards with it), and reads one whose settings record aged out on its own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    for (const id of [501, 502]) {
      await writeGameRecord(dir, game(id));
      await keep(dir, salt, id);
    }
    await writeBoardCache(dir, 501, ANN, 1, board(BOB));
    // 502's settings record aged out: the record keeps its own settings.
    unlinkSync(gameRecordPath(dir, 502));
    // A settings record whose game was never processed, and a failed pass.
    await writeGameRecord(dir, game(503));
    await keep(dir, salt, 504, 'read-failed');

    const r = await calibrationSources(dir);
    expect(r.statuses).toEqual({ captured: 2, 'read-failed': 1, missing: 1 });
    expect(r.inputs.map((i) => i.source).sort()).toEqual(['record-only', 'settings-record']);
    const matched = r.inputs.find((i) => i.source === 'settings-record')!;
    expect(matched.history.me).toBe(ANN);
    expect(matched.cached.map((b) => b.turn)).toEqual([1]);
    const alone = r.inputs.find((i) => i.source === 'record-only')!;
    // Labels, not ids: the key is never reversed.
    expect(alone.history.me).toBe(1);
    expect(alone.history.players.map((p) => p.id)).toEqual([1, 2]);
    // #568: with no board of its own, its fogged view is rebuilt from the history (each history board n as turn n + 1).
    expect(alone.boards).toBe('rebuilt');
    expect(alone.cached.map((b) => b.turn)).toEqual(alone.history.boards.map((b) => b.turn + 1));
    expect(alone.cached[0]!.board.territories.some((t) => t.fogLevel === 'You')).toBe(true);
    expect(alone.settings.mapId).toBe(77);
    expect(alone.map.id).toBe(77);
    expect(r.skipped).toEqual({});
  });

  it('#569: the harness (warapp_calibration harness: true, scripts/calibrate.mjs) runs over the same records, aggregates only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    for (const id of [511, 512]) {
      await writeGameRecord(dir, game(id));
      await keep(dir, salt, id);
    }
    await writeBoardCache(dir, 511, ANN, 1, board(BOB));
    unlinkSync(gameRecordPath(dir, 512));
    const r = await calibrationHarness(dir, { turns: 1 });
    expect(r.counts.histories).toEqual({ captured: 2 });
    expect(r.counts.recordOnly).toBe(1);
    // #568: the record-only game's boards are rebuilt by the fog rule; it is counted apart from the scored games.
    expect(r.counts.boards).toMatchObject({ rebuilt: 1 });
    expect(r.counts.scored + r.counts.rebuiltScored).toBeLessThanOrEqual(2);
    expect(Object.keys(r.calibrationRebuilt).length > 0 || r.counts.rebuiltSamples === 0).toBe(true);
    expect(r.counts.benchmarked).toBeGreaterThan(0);
    expect(r.benchmark).toHaveProperty('all');
    expect(r.byEra).toBeDefined();
    // #506: both games' openings read; I won both (the winner is me), and a player took none of my land.
    const losses = Object.values(r.earlyLosses);
    expect(losses.reduce((n, e) => n + e!.all.games, 0)).toBe(2);
    expect(losses.reduce((n, e) => n + e!.all.iWon, 0)).toBe(2);
    expect(losses.reduce((n, e) => n + e!.all.iLost, 0)).toBe(0);
    const text = JSON.stringify(r);
    for (const id of ['511', '512', String(ANN), String(BOB), 'Ann', 'Bob', 'Secret']) expect(text).not.toContain(id);
  });

  it('a game past its time budget is set aside by its place in the run, and the run goes on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    for (const id of [511, 512]) {
      await writeGameRecord(dir, game(id));
      await keep(dir, salt, id);
    }
    const progress: number[][] = [];
    // A budget already spent: every game stops at its first turn's checkpoint.
    const r = await calibrationHarness(dir, { turns: 1, gameBudgetMs: -1, progress: (d, t, slow) => progress.push([d, t, slow ?? 0]) });
    expect(r.counts.slow).toEqual([1, 2]);
    expect(r.counts.benchmarked).toBe(0);
    expect(progress).toEqual([[1, 2, 1], [2, 2, 2]]);
    // With the default budget nothing is set aside.
    expect((await calibrationHarness(dir, { turns: 1 })).counts.slow).toEqual([]);
  });

  it('the harness reports progress after each game and stops when the call is cancelled (300 s idle timeout)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    for (const id of [521, 522]) {
      await writeGameRecord(dir, game(id));
      await keep(dir, salt, id);
    }
    const seen: [number, number][] = [];
    await calibrationHarness(dir, { turns: 1, progress: (done, total) => seen.push([done, total]) });
    expect(seen).toEqual([
      [1, 2],
      [2, 2],
    ]);
    const stop = new AbortController();
    const after: number[] = [];
    await expect(
      calibrationHarness(dir, {
        turns: 1,
        signal: stop.signal,
        progress: (done) => {
          after.push(done);
          stop.abort(new Error('cancelled'));
        },
      }),
    ).rejects.toThrow('cancelled');
    expect(after).toEqual([1]);
  });

  it('warapp_calibration runs the harness as a background job: a small run answers at once and is kept', async () => {
    resetHarnessJobs();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    // Ids too long to turn up by chance in a duration or a count.
    for (const id of [8_800_531, 8_800_532]) {
      await writeGameRecord(dir, game(id));
      await keep(dir, salt, id);
    }
    const h = await liveHarness({ dataDir: dir });
    try {
      const call = async (args: Record<string, unknown>) => {
        const r = await h.harness.client.callTool({ name: 'warapp_calibration', arguments: args });
        expect(r.isError).toBeFalsy();
        return JSON.parse((r.content as Array<{ text: string }>)[0]!.text).harness;
      };
      const first = await call({ harness: true });
      expect(first).toMatchObject({ status: 'done', counts: { histories: { captured: 2 } } });
      expect(first.approximations.length).toBeGreaterThan(0);
      expect(existsSync(harnessResultPath(dir))).toBe(true);
      // Kept: the next call returns it as it was.
      expect((await call({ harness: true })).finishedAt).toBe(first.finishedAt);
      // Timestamps are dropped first: their digits are not a game id (a `.532` millisecond field once failed this).
      const text = readFileSync(harnessResultPath(dir), 'utf8').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '');
      for (const id of ['8800531', '8800532', String(ANN), String(BOB), 'Ann', 'Bob', 'Secret']) expect(text).not.toContain(id);
      expect(h.calls).toHaveLength(0);
    } finally {
      await h.harness.close();
    }
  });

  it('a harness run that outlasts the wait answers with its progress, never waiting it out', async () => {
    resetHarnessJobs();
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const view = await harnessView(dir, false, 0);
    expect(['started', 'running', 'done']).toContain(view.status);
    await vi.waitFor(async () => expect((await harnessView(dir, false, 0)).status).toBe('done'));
  });

  it('skips a record without a stored map or settings, and says why', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await keep(dir, salt, 601);
    const g = game(602);
    await writeFinishedRecord(dir, finishedPath(dir, salt, ANN, 602), finishedRecordOf({ salt, me: ANN, status: 'captured', game: g, boards: [{ turn: 0, board: board(BOB) }] }));
    mkdirSync(finishedDir(dir), { recursive: true });
    writeFileSync(join(finishedDir(dir), `${'f'.repeat(32)}.json`), '{');
    const r = await calibrationSources(dir);
    expect(r.inputs).toEqual([]);
    expect(r.skipped).toEqual({ 'no-map': 1, 'no-settings': 1 });
    expect(r.statuses).toEqual({ captured: 2, unreadable: 1 });
  });

  it('streams the games one at a time: the next record is read only once the last game is taken, the counts complete at the end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    for (const id of [801, 802]) {
      await writeGameRecord(dir, game(id));
      await keep(dir, salt, id);
    }
    await writeBoardCache(dir, 801, ANN, 1, board(BOB));
    await writeGameRecord(dir, game(803));
    await writeBoardCache(dir, 803, ANN, 1, board(BOB));
    const counts = { statuses: {} as Record<string, number>, skipped: {} };
    const stream = calibrationSourceStream(dir, counts);
    const first = await stream.next();
    expect(first.done).toBe(false);
    // The settings records are listed first (802 names no player of mine); one record read so far.
    expect(counts.statuses).toEqual({ missing: 1, captured: 1 });
    const rest = [];
    for await (const input of stream) rest.push(input);
    expect(rest).toHaveLength(1);
    // 803 has a settings record and no end-of-game record: counted once the records are all read.
    expect(counts.statuses).toEqual({ missing: 2, captured: 2 });
    const all = await calibrationSources(dir);
    expect([first.value, ...rest]).toEqual(all.inputs);
    expect(all.statuses).toEqual(counts.statuses);
  });

  it('reads nothing with no salt (no pass ever ran)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    await writeGameRecord(dir, game(701));
    expect(await calibrationSources(dir)).toEqual({ inputs: [], statuses: { missing: 1 }, skipped: {} });
  });

  it('#503: recovers a record-only game id from a local cache of it, and reads whether it was planned, my boot turn, failed attacks and sent turns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    const g = game(45_700_001);
    const base = finishedRecordOf({ salt, me: ANN, status: 'captured', game: g, settings: nameFreeSettings(g), mapId: 77, boards: [{ turn: 0, board: board(BOB) }, { turn: 1, board: board(ANN) }] });
    // Planned (an outlook line), my seat booted on turn 3, a failed attack on turn 2.
    await writeFinishedRecord(dir, finishedPath(dir, salt, ANN, 45_700_001), {
      ...base,
      outlook: { turn: 3, state: 'even', heldTurns: 1 },
      outcome: { result: 'booted', turn: 5, outTurn: 3, leftTurn: 3, winners: [] },
      failedAttacks: [{ turn: 2, to: 2, from: [1], sent: 3, before: { owner: 'neutral', armies: 2 }, after: { owner: 'neutral', armies: 1 } }],
    });
    // No settings record, but the board cache (with the orders sent on turn 1) still names the game.
    await writeBoardCache(dir, 45_700_001, ANN, 1, board(BOB));
    await writeOrdersCache(dir, 45_700_001, ANN, 1, { deploys: [{ territoryId: 1, armies: 5 }], moves: [] });
    // A record nothing local names: no id.
    const g2 = game(45_700_002);
    await writeFinishedRecord(dir, finishedPath(dir, salt, ANN, 45_700_002), finishedRecordOf({ salt, me: ANN, status: 'captured', game: g2, settings: nameFreeSettings(g2), mapId: 77, boards: [{ turn: 0, board: board(BOB) }] }));
    const r = await calibrationSources(dir);
    const named = r.inputs.find((i) => i.opening.gameId !== undefined)!;
    expect(named.source).toBe('record-only');
    expect(named.opening).toEqual({ gameId: 45_700_001, planned: true, bootedTurn: 3, failedAttackTurns: [2], sentTurns: [1] });
    const anon = r.inputs.find((i) => i.opening.gameId === undefined)!;
    expect(anon.opening).toEqual({ planned: false, bootedTurn: null, failedAttackTurns: [], sentTurns: [] });
  });

  it("names a record-only game from a cache file's header alone, and from the whole file when its header is not first", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP);
    const ids = [45_700_011, 45_700_012, 45_700_013];
    for (const id of ids) {
      const g = game(id);
      await writeFinishedRecord(dir, finishedPath(dir, salt, ANN, id), finishedRecordOf({ salt, me: ANN, status: 'captured', game: g, settings: nameFreeSettings(g), mapId: 77, boards: [{ turn: 0, board: board(BOB) }, { turn: 1, board: board(ANN) }] }));
    }
    // A decision log far past the head read (header first, as every writer writes it).
    const { recordObservations } = await import('../src/decision-log.js');
    const many = Array.from({ length: 120 }, (_, i) => ({ turn: i + 1, board: board(i % 2 ? ANN : BOB), source: 'live' as const }));
    await recordObservations(dir, ids[0]!, ANN, many);
    expect(storedText(join(dir, 'decisions', `${ids[0]}.json`)).length).toBeGreaterThan(4096);
    // A board cache whose header comes after its turns: read whole.
    mkdirSync(join(dir, 'boards'), { recursive: true });
    writeFileSync(join(dir, 'boards', `${ids[1]}.json`), JSON.stringify({ turns: { '1': board(BOB) }, gameId: ids[1], playerId: ANN }));
    // An outlook log whose head is a header naming another game: names nothing.
    mkdirSync(join(dir, 'outlook'), { recursive: true });
    writeFileSync(join(dir, 'outlook', `${ids[2]}.json`), JSON.stringify({ gameId: 1, playerId: ANN, turns: {} }));
    const named = (await calibrationSources(dir)).inputs.map((i) => i.opening.gameId).filter((x) => x !== undefined);
    expect(named.sort()).toEqual([ids[0], ids[1]]);
  });
});

describe('rebuiltBias (#568): the rebuilt view against the boards seen, same opponent and turn', async () => {
  const { rebuiltBias } = await import('../src/tools/calibration-harness.js');
  const s = (turn: number, opponent: number, plan: number | null, truth = 10) => ({ turn, opponent, truth, coverage: null, tracker: null, prior: null, plan });
  it('pairs by turn and opponent, and says how far and which way the rebuilt view reads', () => {
    const r = rebuiltBias([s(2, 7, 10), s(3, 7, 8), s(4, 7, 5)], [s(2, 7, 4), s(3, 7, 8), s(9, 7, 1)]);
    expect(r.plan).toEqual({ pairs: 2, seen: 0.894, rebuilt: 0.566, ratio: 0.632, lower: 0.5, higher: 0 });
    expect(r.tracker).toBeUndefined();
    expect(rebuiltBias([s(2, 7, null)], [s(2, 7, 5)])).toEqual({});
  });
});

describe('fogViewCheck (#722): the rebuilt view against the boards seen, by fog setting, vision card, team and mods', () => {
  const MAP4 = normalizeMap({
    id: '78',
    name: 'Line4',
    territories: [1, 2, 3, 4].map((id) => ({ id: String(id), name: `T${id}`, connectedTo: [id - 1, id + 1].filter((n) => n >= 1 && n <= 4) })),
    bonuses: [{ id: '100', name: 'West', value: '3', territoryIDs: [1, 2] }],
  });
  const spyGame = (id: number): Game =>
    ({
      ...game(id),
      numberOfTurns: 3,
      settings: { raw: { Map: '78', MinimumArmyBonus: '5', SpyCard: { Duration: 1 } }, mapId: 78, minimumArmyBonus: 5, cards: ['Spy'] } as never,
    }) as Game;
  // The whole board: every territory shown (as a finished game's history keeps it).
  const whole = (turn: number): BoardState => ({
    source: 'gamefeed',
    verified: false,
    territories: [
      { territoryId: 1, owner: { kind: 'player', playerId: ANN }, armies: 5 + turn * 5 },
      { territoryId: 2, owner: { kind: 'neutral' }, armies: 2 },
      { territoryId: 3, owner: { kind: 'player', playerId: BOB }, armies: 5 + turn * 6 },
      { territoryId: 4, owner: { kind: 'player', playerId: BOB }, armies: 5 + turn * 6 },
    ],
  });

  it('compares every turn of a scored seen game, counts it by its buckets and splits the boards a vision card of mine shows on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP4);
    const g = spyGame(901);
    await writeGameRecord(dir, g);
    await writeFinishedRecord(
      dir,
      finishedPath(dir, salt, ANN, 901),
      finishedRecordOf({ salt, me: ANN, status: 'captured', game: g, settings: nameFreeSettings(g), mapId: 78, boards: [0, 1, 2, 3].map((turn) => ({ turn, board: whole(turn) })) }),
    );
    // What I saw: the whole board each turn (more than Foggy shows: territories 3 and 4 are past my neighbour 2).
    for (const turn of [1, 2, 3]) await writeBoardCache(dir, 901, ANN, turn, whole(turn - 1));
    await writeOrdersCache(dir, 901, ANN, 1, { deploys: [{ territoryId: 1, armies: 5 }], moves: [], cards: [{ card: 'Spy', player: Number(String(BOB).slice(2, -2)) }] });
    const src = await calibrationSources(dir);
    expect(src.inputs[0]!.myCards).toEqual({ plays: [{ turn: 1, card: 'Spy', player: Number(String(BOB).slice(2, -2)) }], turns: [1] });
    const r = await calibrationHarness(dir, { turns: 1 });
    expect(r.counts.scored).toBe(1);
    const c = r.fogViewCheck;
    expect(c.all).toMatchObject({ games: 1, turns: 3, territories: 12, visible: 12, mismatches: { shownButHidden: 0, hiddenButShown: 4, owner: 0, armies: 0 } });
    expect(c.all.examples[0]).toEqual({ game: 1, turn: 1, territory: 3, kind: 'hiddenButShown' });
    expect(Object.keys(c.byFog)).toEqual(['Foggy']);
    expect(c.byVision.played).toMatchObject({ games: 1, turns: 3 });
    // The Spy played on turn 1 shows Bob's two territories on board 2, and the rebuilt view has them too.
    expect(c.visionEffect.inEffect).toMatchObject({ turns: 1, mismatches: { hiddenButShown: 0 } });
    expect(c.visionEffect.outside).toMatchObject({ turns: 2, mismatches: { hiddenButShown: 4 } });
    expect(c.visionPlays).toEqual([{ game: 1, turn: 1, card: 'Spy' }]);
    expect(c.byTeam.solo).toMatchObject({ games: 1 });
    expect(c.byMods.none).toMatchObject({ games: 1 });
    const text = JSON.stringify(c);
    for (const id of ['901', String(ANN), String(BOB), 'Ann', 'Bob', 'Secret']) expect(text).not.toContain(id);
  });

  it('numbers each game by its place in the run, with or without a progress callback', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-calsrc-'));
    const salt = (await playerSaltForWrite(dir))!;
    await writeStoredMap(dir, MAP4);
    for (const id of [911, 912]) {
      const g = spyGame(id);
      await writeGameRecord(dir, g);
      await writeFinishedRecord(
        dir,
        finishedPath(dir, salt, ANN, id),
        finishedRecordOf({ salt, me: ANN, status: 'captured', game: g, settings: nameFreeSettings(g), mapId: 78, boards: [0, 1, 2, 3].map((turn) => ({ turn, board: whole(turn) })) }),
      );
      for (const turn of [1, 2, 3]) await writeBoardCache(dir, id, ANN, turn, whole(turn - 1));
      await writeOrdersCache(dir, id, ANN, 1, { deploys: [{ territoryId: 1, armies: 5 }], moves: [], cards: [{ card: 'Spy' }] });
    }
    const quiet = await calibrationHarness(dir, { turns: 1 });
    expect(quiet.fogViewCheck.visionPlays.map((p) => p.game)).toEqual([1, 2]);
    const told = await calibrationHarness(dir, { turns: 1, progress: () => {} });
    expect(told.fogViewCheck).toEqual(quiet.fogViewCheck);
  });

  it('myCardPlaysOf: the cache first, the decision log on a turn the cache lacks', async () => {
    const { myCardPlaysOf } = await import('../src/calibration-source.js');
    const cached = new Map<number, { cards?: { card: string }[] }>([
      [2, { cards: [{ card: 'Airlift' }] }],
      [3, {}],
    ]);
    const logged = new Map<number, { sent?: { cards?: { card: string }[] } }>([
      [2, { sent: { cards: [{ card: 'Spy' }] } }],
      [4, { sent: { cards: [{ card: 'Reconnaissance' }, { card: 'Bomb' }] } }],
      [5, {}],
    ]);
    expect(myCardPlaysOf(cached, logged)).toEqual({
      plays: [
        { turn: 2, card: 'Airlift' },
        { turn: 4, card: 'Reconnaissance' },
        { turn: 4, card: 'Bomb' },
      ],
      turns: [2, 4],
    });
  });

  it('myCardPlaysOf: a target the cache did not keep comes from the log, one play each', async () => {
    const { myCardPlaysOf } = await import('../src/calibration-source.js');
    const cached = new Map([[2, { cards: [{ card: 'Spy' }, { card: 'Spy' }, { card: 'Reconnaissance', target: 9 }] }]]);
    const logged = new Map([[2, { sent: { cards: [{ card: 'Spy', cardId: 'a', player: 5 }, { card: 'Spy', cardId: 'b', player: 6 }, { card: 'Reconnaissance', cardId: 'c', target: 8 }] } }]]);
    expect(myCardPlaysOf(cached, logged).plays).toEqual([
      { turn: 2, card: 'Spy', player: 5 },
      { turn: 2, card: 'Spy', player: 6 },
      { turn: 2, card: 'Reconnaissance', target: 9 },
    ]);
  });
});
