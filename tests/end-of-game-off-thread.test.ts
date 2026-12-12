// #1065: the finished-game pass's heavy computations (the tracker's calibration and the decision log's
// truth) run as plan pool jobs, so a warapp_my_games sweep never holds the server's other calls. A finished
// game is processed once for good, so a failed worker or a cancelled call may lose none of it. Synthetic answers only.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withCallSignal } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../src/board.js';
import { WarappClient } from '../src/client.js';
import { type DecisionEntry, readDecisionLog, updateDecisionLog } from '../src/decision-log.js';
import { readLessons } from '../src/lessons-store.js';
import type { PlanJobKind } from '../src/plan-jobs.js';
import { inProcessPlanPool, resetPlanPool, type PlanPool } from '../src/plan-pool.js';
import { playerSaltForWrite } from '../src/player-record-store.js';
import { endOfGame, sweepFinished } from '../src/tools/end-of-game.js';
import { writeBoardCache, writeOrdersCache } from '../src/trend.js';
import { failingPool } from './failing-plan-pool.js';
import { CREDS, stubFetch } from './helpers.js';

const GAME = 12345679;
const ME = 4412345677;
const FOE = 7176543229;
const JOBS: readonly PlanJobKind[] = ['calibrationSamples', 'decisionTruth'];

afterEach(() => resetPlanPool());

const terr = (id: number, owner: number | 'Neutral', armies: number) => ({ terrID: String(id), ownedBy: String(owner), armies: String(armies), fogLevel: 'Visible' });
const finished = {
  id: String(GAME),
  state: 'Finished',
  name: 'Named Game',
  numberOfTurns: '2',
  players: [
    { id: String(ME), name: 'Alpha', isAI: 'False', humanTurnedIntoAI: 'False', hasCommittedOrders: 'False', state: 'Eliminated' },
    { id: String(FOE), name: 'Beta', isAI: 'False', humanTurnedIntoAI: 'False', hasCommittedOrders: 'False', state: 'Won' },
  ],
  settings: { Map: '77', MinimumArmyBonus: '5' },
  map: {
    id: '77',
    name: 'Line',
    territories: Array.from({ length: 30 }, (_, i) => i + 1).map((id) => ({ id: String(id), name: `T${id}`, connectedTo: [id - 1, id + 1].filter((n) => n >= 1 && n <= 30) })),
    bonuses: [{ id: '100', name: 'East', value: '4', territoryIDs: [3] }],
  },
  standing0: [terr(1, ME, 5), terr(2, 'Neutral', 2), terr(3, FOE, 5)],
  standing1: [terr(1, ME, 4), terr(2, ME, 3), terr(3, FOE, 9)],
  standing2: [terr(1, FOE, 6), terr(2, FOE, 1), terr(3, FOE, 4)],
};
const t = (id: number, owner: number | 'neutral', armies: number): TerritoryState => ({
  territoryId: id,
  owner: owner === 'neutral' ? { kind: 'neutral' } : { kind: 'player', playerId: owner },
  armies,
});
const seen = (territories: TerritoryState[]): BoardState => ({ source: 'gamefeed', verified: true, territories });
const ONE = seen([t(1, ME, 5), t(2, 'neutral', 2), t(3, FOE, 5)]);
const TWO = seen([t(1, ME, 4), t(2, ME, 3), t(3, FOE, 9)]);
const entry = (turn: number, board: BoardState): DecisionEntry =>
  ({
    kind: 'planned',
    board: { kind: 'full', ...board },
    input: { income: 5, turn },
    planner: { version: 'test' },
    decision: {
      goal: 'balanced', deploys: [], moves: [], expected: { captures: [], bonusesCompleted: [], nextIncome: 5 }, conceded: [], offence: [],
      enemyDeploy: 5, rationale: [], warnings: [], outlook: 'even', estimates: [{ player: FOE, estimate: 5, source: 'tracked', coverage: 0.2, thin: true }],
    },
  }) as unknown as DecisionEntry;

/** A data directory of a game this server cached and logged two turns of. */
async function played() {
  const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-eog-thread-'));
  await playerSaltForWrite(dir);
  await writeBoardCache(dir, GAME, ME, 1, ONE);
  await writeBoardCache(dir, GAME, ME, 2, TWO);
  // Orders I sent: without any the game is a no-show, kept out of the lessons.
  await writeOrdersCache(dir, GAME, ME, 1, { deploys: [{ territoryId: 1, armies: 5 }], moves: [{ from: 1, to: 2, armies: 6 }] });
  await updateDecisionLog(dir, GAME, ME, (l) => ({ ...l, turns: { '1': entry(1, ONE), '2': entry(2, TWO) } }), { mode: 'on' });
  return dir;
}

/** What a pass kept in `dir`. */
async function keptIn(dir: string) {
  const log = await readDecisionLog(dir, GAME, ME);
  // Each data directory has its own salt, so the game's key differs.
  const lessons = JSON.parse(JSON.stringify(await readLessons(dir)).replace(/"[0-9a-f]{16,}"/g, '"key"')) as unknown;
  return { lessons, truth: Object.values(log!.turns).map((e) => ({ truth: e.truth, accuracy: e.accuracy })), summary: log!.accuracySummary };
}

/** One pass over it: what it answered and what it kept. */
async function pass() {
  const dir = await played();
  const { fetchImpl } = stubFetch(finished);
  const client = new WarappClient({ env: CREDS, fetchImpl, sleep: async () => undefined });
  const result = await endOfGame({ client, dataDir: dir, env: {} }, GAME, ME, undefined);
  return { result, ...(await keptIn(dir)) };
}

function recordingPool(): { pool: PlanPool; kinds: string[] } {
  const inner = inProcessPlanPool();
  const kinds: string[] = [];
  return {
    kinds,
    pool: {
      run: (kind, input, opts) => {
        // Recorded once done: a job that failed (an input that cannot cross, say) is worked out on this thread, unseen.
        const r = inner.run(kind, input, opts);
        return r.then((v) => {
          kinds.push(kind);
          return v;
        });
      },
      get queued() {
        return inner.queued;
      },
      close: () => inner.close(),
    },
  };
}

describe('#1065: the finished-game pass off the main thread', () => {
  it('makes the calibration and the truth in the plan pool', async () => {
    const rec = recordingPool();
    resetPlanPool(rec.pool);
    const r = await pass();
    expect(rec.kinds).toEqual([...JOBS]);
    expect(r.result).toMatchObject({ status: 'captured', processed: { lessons: 'kept' } });
    expect(r.truth.every((x) => x.truth && x.accuracy)).toBe(true);
    expect(r.summary).toBeDefined();
  });

  it('loses nothing when the worker fails: the work is done on this thread instead', async () => {
    const whole = await pass();
    const f = failingPool(JOBS);
    resetPlanPool(f.pool);
    expect(await pass()).toEqual(whole);
    expect(f.failed).toEqual([...JOBS]);
  });

  /** GameFeed as fetch answers it: a request whose signal is aborted fails. Each game id asked for is kept. */
  function feed(onRequest: () => void = () => undefined) {
    const asked: number[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const id = Number(new URL(String(url)).searchParams.get('GameID'));
      asked.push(id);
      onRequest();
      await new Promise((r) => setTimeout(r, 1));
      init?.signal?.throwIfAborted();
      return new Response(JSON.stringify({ ...finished, id: String(id) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { asked, client: new WarappClient({ env: CREDS, fetchImpl, sleep: async () => undefined }) };
  }
  const GAMES = [GAME, GAME + 1];

  it('a cancel during one game: that game is kept whole, the next is left for a later call with nothing spent', async () => {
    const whole = await pass();
    for (const when of ['the request', 'a job'] as const) {
      const call = new AbortController();
      const inner = inProcessPlanPool();
      const pool: PlanPool = {
        run: (kind, input, opts) => {
          if (when === 'a job') call.abort();
          return inner.run(kind, input, opts);
        },
        queued: 0,
        close: () => inner.close(),
      };
      resetPlanPool(pool);
      const f = feed(() => {
        if (when === 'the request') call.abort();
      });
      const dir = await played();
      const deps = { client: f.client, dataDir: dir, env: {} };
      const r = await withCallSignal(call.signal, () => sweepFinished(deps, ME, GAMES));
      expect(r).toMatchObject({ processed: [{ gameId: GAME, status: 'captured' }], pending: 1 });
      expect(new Set(f.asked)).toEqual(new Set([GAME]));
      const { result: _r, ...kept } = whole;
      expect(await keptIn(dir)).toEqual(kept);
      // The next call processes the game left.
      expect(await sweepFinished(deps, ME, GAMES)).toMatchObject({ processed: [{ gameId: GAME + 1, status: 'captured' }], pending: 0 });
    }
  });

  it('a call cancelled before a game starts spends nothing on it; a read in hand is still processed', async () => {
    const call = new AbortController();
    call.abort();
    const f = feed();
    const dir = await played();
    const deps = { client: f.client, dataDir: dir, env: {} };
    expect(await withCallSignal(call.signal, () => endOfGame(deps, GAME, ME, undefined))).toEqual({ status: 'cancelled' });
    expect(await withCallSignal(call.signal, () => sweepFinished(deps, ME, GAMES))).toMatchObject({ processed: [], pending: 2 });
    expect(f.asked).toEqual([]);
    const read = await f.client.getGame(GAME, { history: true, settings: true });
    expect(await withCallSignal(call.signal, () => endOfGame(deps, GAME, ME, read, { history: read }))).toMatchObject({ status: 'captured' });
  });
});
