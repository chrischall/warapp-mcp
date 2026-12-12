// #1048 / #1051: a turn-queue brief plans without the Airlift, Bomb and Blockade plans (a brief never shows them, and
// each is several more planner runs), while warapp_plan_turn with the same hand still makes them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { inProcessPlanPool, resetPlanPool, type PlanPool } from '../src/plan-pool.js';
import { cardPlanBudget } from '../src/tools/turn.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

const airlift = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/analysis/airlift-plan.js', async (original) => {
  const real = await original<typeof import('../src/analysis/airlift-plan.js')>();
  return {
    ...real,
    planAirlift: (...args: Parameters<typeof real.planAirlift>) => {
      airlift.calls++;
      return real.planAirlift(...args);
    },
  };
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  airlift.calls = 0;
  resetPlanPool();
  cardPlanBudget.ms = 20_000;
});

/** A pool that runs every job on this thread and records each job's kind and budget (#1048). */
function recordingPool(): { pool: PlanPool; jobs: Array<{ kind: string; deadline?: number }> } {
  const inner = inProcessPlanPool();
  const jobs: Array<{ kind: string; deadline?: number }> = [];
  const pool: PlanPool = {
    run: (kind, input, opts) => {
      const d = (input as { deadline?: number }).deadline;
      jobs.push({ kind, ...(d !== undefined ? { deadline: d } : {}) });
      return inner.run(kind, input, opts);
    },
    get queued() {
      return inner.queued;
    },
    close: () => inner.close(),
  };
  return { pool, jobs };
}

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME_PAGE = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const AIR = '55555555666666667777777788888888';
const BOMB = '55555555666666667777777799999999';
const BOMB_TYPE = 13;
const piece = { NumPieces: 4, InitialPieces: 0, MinimumPiecesPerTurn: 0, Weight: 1.0 };
const SETTINGS = { ...(lobbyFixture().settings as Record<string, unknown>), AirliftCard: piece, MaxCardsHold: 5 };

function game(settings: Record<string, unknown> = SETTINGS): Record<string, unknown> {
  const f = lobbyFixture();
  const who = [
    { id: ANN.feed, name: 'Ann' },
    { id: BOB.feed, name: 'Bob' },
  ];
  const players = (f.players as Array<Record<string, string>>).slice(0, 2).map((p, i) => ({ ...p, ...who[i]! }));
  return { ...f, state: 'Playing', numberOfTurns: '2', players, settings };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 2 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 2 },
  { id: 157, fogLevel: 1, owner: ANN.inGame, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 30 },
  { id: 135, fogLevel: 1, owner: ANN.inGame, armies: 2 },
  { id: 1567, fogLevel: 1, owner: ANN.inGame, armies: 40 },
  { id: 453745, fogLevel: 1, owner: ANN.inGame, armies: 1 },
];

const LIST: SyntheticGame[] = [
  {
    id: GAME,
    name: 'Airlift game',
    lastTurn: 2,
    state: 3,
    players: [
      { id: ANN.inGame, name: 'Ann', state: 2, committed: false },
      { id: BOB.inGame, name: 'Bob', state: 2, committed: true },
    ],
    bootTimeMs: 72 * 3_600_000,
  },
];

async function start(o: { bomb?: boolean } = {}): Promise<Harness> {
  return liveHarness({
    feed: [game(o.bomb ? { ...SETTINGS, BombCard: piece } : SETTINGS)],
    pages: ME_PAGE,
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, LIST) };
      if (req.method === Method.GetLatestGameInfo)
        return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame, BOB.inGame], { [ANN.inGame]: [{ id: AIR, type: 6 }, ...(o.bomb ? [{ id: BOMB, type: BOMB_TYPE }] : [])] }) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

describe('#1048: the turn queue plans without the card plans', () => {
  it('warapp_plan_turn makes the Airlift plan with an Airlift in hand', async () => {
    h = await start();
    const p = payload<Record<string, unknown>>(await h.call('warapp_plan_turn', { game_id: GAME, structured: false }));
    expect(p).toHaveProperty('airliftPlan');
    expect(airlift.calls).toBeGreaterThan(0);
  });

  it('warapp_turn_queue plans the same game and never asks for it', async () => {
    h = await start();
    const q = payload<{ games: Array<{ id: number; status: string }> }>(await h.call('warapp_turn_queue', {}));
    expect(q.games).toEqual([expect.objectContaining({ id: GAME, status: 'planned' })]);
    expect(airlift.calls).toBe(0);
  });
});

describe('#1048: the card plans run in the plan worker, under one time budget', () => {
  it('runs the Airlift search as a plan job that stops by the card plans\' deadline', async () => {
    const rec = recordingPool();
    resetPlanPool(rec.pool);
    const before = Date.now();
    h = await start();
    const p = payload<Record<string, unknown>>(await h.call('warapp_plan_turn', { game_id: GAME, structured: false }));
    expect(p).toHaveProperty('airliftPlan');
    const job = rec.jobs.find((j) => j.kind === 'airliftPlan');
    // An absolute deadline (autoplay's review): a job that waits in the pool has used its time waiting.
    expect(job?.deadline).toBeGreaterThan(before);
    expect(job?.deadline).toBeLessThanOrEqual(Date.now() + cardPlanBudget.ms);
    expect(airlift.calls).toBe(1);
  });

  // #1065: a search stops before a candidate that would not fit, with time left on the clock; the Bomb's first candidate,
  // always tried, would then run over it.
  it('an Airlift search cut short spends the budget: no Bomb plan is started after it', async () => {
    const kindsWith = async (partial: boolean) => {
      const rec = recordingPool();
      const run: PlanPool['run'] = async (kind, input, opts) => {
        const r = await rec.pool.run(kind, input, opts);
        return kind === 'airliftPlan' && partial ? { ...(r as object), partial: true } as typeof r : r;
      };
      resetPlanPool({ run, queued: 0, close: () => rec.pool.close() });
      h = await start({ bomb: true });
      const p = payload<Record<string, unknown>>(await h.call('warapp_plan_turn', { game_id: GAME, view: 'full' }));
      await h.harness.close();
      h = undefined;
      return { kinds: rec.jobs.map((j) => j.kind), p };
    };
    expect((await kindsWith(false)).kinds).toContain('bombPlan');
    const cut = await kindsWith(true);
    expect(cut.kinds).toContain('airliftPlan');
    expect(cut.kinds).not.toContain('bombPlan');
    expect(String(cut.p.bombPlanNote)).toMatch(/ran out before it was tried/);
  });

  it('tries no card plan once the budget is spent, and says so', async () => {
    const rec = recordingPool();
    resetPlanPool(rec.pool);
    cardPlanBudget.ms = 0;
    h = await start();
    const p = payload<Record<string, unknown>>(await h.call('warapp_plan_turn', { game_id: GAME, view: 'full' }));
    expect(p.airliftPlan).toBeNull();
    expect(String(p.airliftPlanNote)).toMatch(/time budget .* ran out before it was tried \(#1048\)/);
    expect(rec.jobs.some((j) => j.kind === 'airliftPlan')).toBe(false);
    expect(airlift.calls).toBe(0);
  });
});
