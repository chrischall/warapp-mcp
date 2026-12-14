import type { CallToolResult } from '@modelcontextprotocol/server';
// #816: warapp_turn_queue — one read-only call returning a compact brief for every game waiting on me, boot-soonest
// first: the list's facts, my strategy note, the structured plan (warapp_plan_turn's `structured: true`, compacted),
// the stored outlook and the unread diplomacy. Synthetic board on the anonymized lobby fixture's map; no war.app
// traffic beyond the stubs.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { writeGameNote } from '../src/game-note-store.js';
import { inProcessPlanPool, PlanWorkStopped, resetPlanPool, type PlanPool } from '../src/plan-pool.js';
import { compactPlan, fitBrief, MAX_BRIEF_CHARS, QUEUE_LIST_MAX, QUEUE_NOTE, queueOrder, turnQueueTiming } from '../src/tools/turn-queue.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat, type SyntheticMessage } from './protocol/chat-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  turnQueueTiming.secondMs = 1000;
  turnQueueTiming.minReadMs = 10_000;
  resetPlanPool();
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const SOON = 12345679;
const QUIET = 12345680;
const PICKS = 12345681;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };
const HOUR = 3_600_000;

function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state: 'Playing', numberOfTurns: '2', players };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

const seat = (committed: boolean) => ({ id: ANN.inGame, name: 'Ann', state: 2, committed });
const bob = { id: BOB.inGame, name: 'Bob', state: 2, committed: true };

function listOf(extra: Partial<Record<number, Partial<SyntheticGame>>> = {}): SyntheticGame[] {
  const base: SyntheticGame[] = [
    { id: GAME, name: 'Long clock', lastTurn: 6, state: 3, players: [seat(false), bob], bootTimeMs: 72 * HOUR },
    { id: SOON, name: 'Short clock', lastTurn: 9, state: 3, players: [seat(false), bob], bootTimeMs: 2 * HOUR },
    { id: QUIET, name: 'Committed', lastTurn: 4, state: 3, players: [seat(true), bob], bootTimeMs: 1 * HOUR },
  ];
  return base.map((g) => ({ ...g, ...(extra[g.id] ?? {}) }));
}

async function harness(
  dir: string,
  opts: {
    games?: SyntheticGame[];
    chat?: SyntheticMessage[];
    beforeFeed?: (url: string) => Promise<void>;
    /** Hold the first web-client reply of a method back (ms). */
    delay?: Partial<Record<number, number>>;
  } = {},
): Promise<Harness> {
  const games = opts.games ?? listOf();
  const delayed = new Set<number>();
  return liveHarness({
    feed: [feedGame()],
    pages: SIGNED_IN,
    dataDir: dir,
    ...(opts.beforeFeed ? { beforeFeed: opts.beforeFeed } : {}),
    warapp: async (req: DecodedRequest): Promise<Partial<ReplyFrame>> => {
      const wait = opts.delay?.[req.method];
      if (wait && !delayed.has(req.method)) {
        delayed.add(req.method);
        await new Promise((r) => setTimeout(r, wait));
      }
      if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, games) };
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
      if (req.method === Method.GameRefresh)
        return { body: (w) => writeGameDetailsAndChat(w, opts.chat ?? null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

const tmp = () => mkdtempSync(join(tmpdir(), 'warapp-queue-'));
type Entry = Record<string, unknown> & { id: number; status: string };
type Queue = { games: Entry[]; count: number; waitingOnYou: number; more?: number[]; queueNote: string };
const queue = async (args: Record<string, unknown> = {}) => payload<Queue>(await h!.call('warapp_turn_queue', args));

describe('queueOrder (#816)', () => {
  it('puts the least boot time left first, unknown last, then opening turns, then by id', () => {
    const g = (id: number, left: number | null | undefined, opening = false) => ({
      id,
      turn: opening ? 2 : 10,
      ...(left === undefined ? {} : { boot: { leftMinutes: left, ...(opening ? { opening: true as const } : {}) } }),
    });
    const order = queueOrder([g(1, undefined), g(2, 300), g(3, 60), g(4, 300, true), g(5, null), g(6, 60)]).map((x) => x.id);
    expect(order).toEqual([3, 6, 4, 2, 1, 5]);
  });
});

describe('compactPlan (#816)', () => {
  const t = (id: number) => ({ id, name: `T${id}` });
  const structured = {
    income: 12,
    cardArmies: 5,
    nextIncome: 15,
    nextIncomeLow: 10,
    firstMover: { who: 'me', source: 'explicit' },
    opponents: [{ player: { id: 7, name: '⟦Bob⟧' }, estimate: 9, source: 'tracked', range: { low: 6, high: 14 }, coverage: 0.3 }],
    borders: [
      { territory: t(1), armies: 3, opponent: 7, shortVsDeploy: 4, holdable: false },
      { territory: t(2), armies: 9, opponent: 7, shortVsDeploy: 0, holdable: true },
      { territory: t(3), armies: 2, opponent: 7, shortVsDeploy: null, holdable: null },
    ],
    bordersMore: 4,
    freeCaptures: Array.from({ length: 7 }, (_, i) => ({
      territory: t(10 + i),
      attackers: 3,
      from: t(1),
      bonuses: [{ id: 50, name: 'B50', value: 2, missingAfter: i === 0 ? 0 : 1, completes: i === 0 }],
    })),
    freeCapturesMore: 2,
    bonusHolds: Array.from({ length: 6 }, (_, i) => ({ bonus: { id: 60 + i, name: `B${60 + i}` }, value: 3, status: 'held', holdable: true })),
    bonusesAtRisk: [{ id: 61, value: 3, conceded: [1] }],
    conceded: [1, 3],
    commander: { territory: 1, safe: true, needs: 0 },
    warnings: 4,
    orders: [{ type: 'deploy' }, { type: 'attack' }],
  };

  it('carries the one-line turns to each next card when the plan has one', () => {
    expect(compactPlan({ ...structured, cardsNext: 'Capturing turns to the next card …' }, false).cardsNext).toBe('Capturing turns to the next card …');
    expect(compactPlan(structured, false)).not.toHaveProperty('cardsNext');
    // #997: the cards in effect, one line from warapp_plan_turn's structured answer.
    expect(compactPlan({ ...structured, activeCards: 'Diplomacy 7176543229↔me until turn 5 (relied)' }, false).activeCards).toBe(
      'Diplomacy 7176543229↔me until turn 5 (relied)',
    );
    expect(compactPlan(structured, false)).not.toHaveProperty('activeCards');
  });

  it('keeps figures and ids, only the borders that need a decision, and counts what it leaves out', () => {
    const c = compactPlan(structured, false);
    expect(c).toMatchObject({
      income: 12,
      cardArmies: 5,
      nextIncome: 15,
      nextIncomeLow: 10,
      firstMover: 'me',
      opponents: [{ id: 7, estimate: 9, source: 'tracked', range: [6, 14], coverage: 0.3 }],
      weakBorders: [
        { territory: 'T1 (1)', short: 4, holdable: false },
        { territory: 'T3 (3)', holdable: null },
      ],
      bordersUnlisted: 4,
      freeCapturesMore: 7 - QUEUE_LIST_MAX + 2,
      bonusHoldsMore: 6 - QUEUE_LIST_MAX,
      bonusesAtRisk: [61],
      conceded: 2,
      commander: { safe: true },
      warnings: 4,
      orders: 2,
    });
    expect((c.freeCaptures as Array<Record<string, unknown>>)[0]).toMatchObject({ territory: 'T10 (10)', completes: ['B50 (50)'] });
    expect((c.freeCaptures as Array<Record<string, unknown>>)[1]).not.toHaveProperty('completes');
    expect(compactPlan(structured, true).orders).toEqual(structured.orders);
  });

  it('#829 item 9: keeps the strike options, compact and capped at 3, counting the rest', () => {
    const strike = (i: number) => ({
      territory: t(30 + i),
      owner: 7,
      defenders: 4,
      need: 6 + i,
      needIfReinforced: 9 + i,
      sources: [{ from: t(1), movable: 12 }],
      incomeDenied: 2,
      killed: 4,
      risked: 9,
      valuePerArmy: [0.6, 0.5, 0.4, 0.3, 0.2][i],
      ...(i === 0 ? { eliminates: true } : {}),
    });
    const c = compactPlan({ ...structured, strikes: [0, 1, 2, 3, 4].map(strike), strikesMore: 2 }, false);
    expect(c.strikes).toEqual([
      { territory: 'T30 (30)', owner: 7, need: 6, needIfReinforced: 9, valuePerArmy: 0.6, eliminates: true },
      { territory: 'T31 (31)', owner: 7, need: 7, needIfReinforced: 10, valuePerArmy: 0.5 },
      { territory: 'T32 (32)', owner: 7, need: 8, needIfReinforced: 11, valuePerArmy: 0.4 },
    ]);
    expect(c.strikesMore).toBe(5 - 3 + 2);
    expect(compactPlan(structured, false)).not.toHaveProperty('strikes');
  });

  it('#837 item 1: marks a strike that is not sure, with how many neighbours the fog hides; a sure one stays as it was', () => {
    const base = { owner: 7, need: 6, needIfReinforced: 9, valuePerArmy: 0.5 };
    const c = compactPlan(
      {
        ...structured,
        strikes: [
          { ...base, territory: t(30), sure: true },
          { ...base, territory: t(31), sure: false, unseen: [40, 41] },
          { ...base, territory: t(32), needIfReinforced: null, sure: false },
        ],
      },
      false,
    );
    expect(c.strikes).toEqual([
      { territory: 'T30 (30)', ...base },
      { territory: 'T31 (31)', ...base, sure: false, unseen: 2 },
      { territory: 'T32 (32)', ...base, needIfReinforced: null, sure: false },
    ]);
  });

  it('#842 item 3: keeps the deploy that makes a strike sure', () => {
    const base = { owner: 7, need: 6, needIfReinforced: 9, valuePerArmy: 0.5 };
    const c = compactPlan({ ...structured, strikes: [{ ...base, territory: t(30), sure: false, sureWithDeploy: 1 }] }, false);
    expect(c.strikes).toEqual([{ territory: 'T30 (30)', ...base, sure: false, sureWithDeploy: 1 }]);
  });

  it('reads a sparse answer without throwing', () => {
    expect(compactPlan({ income: 5 }, false)).toMatchObject({ income: 5, opponents: [], weakBorders: [], freeCaptures: [], conceded: 0, orders: 0 });
  });
});

describe('fitBrief (#816)', () => {
  it('cuts the lists and the note until the brief fits, says what was cut, and keeps the orders out of the count', () => {
    const row = (i: number) => ({ territory: `${"Somewhere far away ".repeat(4)}(${i})`, attackers: 12, from: `Somewhere else entirely (${i + 1000})` });
    const orders = Array.from({ length: 40 }, (_, i) => ({ type: 'deploy', territory: i, armies: 1 }));
    const brief = fitBrief({
      id: 1,
      note: { text: 'n'.repeat(600), turn: 3 },
      plan: { income: 9, opponents: [], weakBorders: [row(1), row(2), row(3), row(4), row(5)], freeCaptures: [row(6), row(7), row(8), row(9), row(10)], bonusHolds: [], orders },
    });
    const plan = brief.plan as Record<string, unknown>;
    expect(plan.orders).toBe(orders);
    expect(JSON.stringify({ ...brief, plan: { ...plan, orders: orders.length } }).length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    expect(brief.cut).toEqual(expect.arrayContaining(['freeCaptures']));
    expect(plan.freeCapturesMore).toBe((5 - (plan.freeCaptures as unknown[]).length));
    // The note is cut once the lists are as short as they go, and says by how much.
    const long = fitBrief({ id: 3, note: { text: 'n'.repeat(3000), turn: 1 }, plan: { income: 1, freeCaptures: [] } });
    expect(long.cut).toEqual(['note']);
    expect(long.note).toMatchObject({ cut: 2800 });
    // A brief that fits is left alone.
    expect(fitBrief({ id: 2, plan: { income: 1 } })).toEqual({ id: 2, plan: { income: 1 } });
  });
});

describe('warapp_turn_queue (#816)', () => {
  it('briefs every game waiting on me, boot-soonest first, each small, with the note, the plan and the outlook', async () => {
    const dir = tmp();
    await writeGameNote(dir, GAME, Number(ANN.feed), { text: 'Expand east; truce with Bob until turn 9.', turn: 6 });
    // The owner approves SOON's turns: the brief says so (a flag with no note text shows no note).
    await writeGameNote(dir, SOON, Number(ANN.feed), { ownerApproves: true, turn: 9 });
    h = await harness(dir);
    const q = await queue();
    // The committed game is not waiting on me: left out.
    expect(q.games.map((g) => g.id)).toEqual([SOON, GAME]);
    expect(q.count).toBe(2);
    const [soon, long] = q.games as [Entry, Entry];
    expect(soon).toMatchObject({ id: SOON, turn: 10, format: '1v1', status: 'planned', bootMinutes: 120 });
    expect(long).toMatchObject({ id: GAME, status: 'planned', note: { text: 'Expand east; truce with Bob until turn 9.', turn: 6 } });
    expect(long).not.toHaveProperty('ownerApproves');
    expect(soon.ownerApproves).toBe(true);
    expect(soon).not.toHaveProperty('note');
    const plan = long.plan as Record<string, unknown>;
    expect(typeof plan.income).toBe('number');
    expect(typeof plan.nextIncome).toBe('number');
    expect(Array.isArray(plan.opponents)).toBe(true);
    expect(typeof plan.orders).toBe('number'); // a count unless include_orders
    // The plan logged its outlook: the brief reads it back.
    expect(long.outlook).toBeDefined();
    for (const g of q.games) expect(JSON.stringify(g).length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    // The field guide is in the description (sent once), the answer keeps a one-line pointer (it was a third of it).
    expect(q.queueNote.length).toBeLessThanOrEqual(120);
    expect(q.queueNote).toMatch(/description/);
    const tool = (await h!.harness.client.listTools()).tools.find((t) => t.name === 'warapp_turn_queue')!;
    expect(tool.description).toContain(QUEUE_NOTE);
    expect(QUEUE_NOTE).toMatch(/board cache/);
  });

  it('#1089: a free-for-all brief names the income leader in four fields, from the same read as warapp_plan_turn', async () => {
    h = await harness(tmp());
    const q = await queue({ game_ids: [GAME] });
    const planned = payload<{ incomeLeader: { tier: string; player: number; income: number; outOfView: { count: number } } }>(await h.call('warapp_plan_turn', { game_id: GAME, structured: true }));
    const l = planned.incomeLeader;
    expect((q.games[0]!.plan as { incomeLeader: unknown }).incomeLeader).toEqual({ tier: l.tier, player: l.player, income: l.income, outOfView: l.outOfView.count });
    expect(QUEUE_NOTE).toMatch(/incomeLeader/);
  });

  it('include_orders gives the orders exactly as warapp_plan_turn structured does', async () => {
    h = await harness(tmp());
    const q = await queue({ include_orders: true, max_games: 1 });
    const planned = payload<{ orders: unknown[] }>(await h.call('warapp_plan_turn', { game_id: SOON, structured: true }));
    expect((q.games[0]!.plan as { orders: unknown[] }).orders).toEqual(planned.orders);
  });

  it('a game the owner approves still gives its orders for review: only the token path is closed (#892 review)', async () => {
    const dir = tmp();
    await writeGameNote(dir, SOON, Number(ANN.feed), { ownerApproves: true, turn: 9 });
    h = await harness(dir);
    const q = await queue({ include_orders: true, game_ids: [SOON] });
    const planned = payload<{ orders: unknown[] }>(await h.call('warapp_plan_turn', { game_id: SOON, structured: true }));
    expect(q.games[0]!.ownerApproves).toBe(true);
    expect(planned.orders.length).toBeGreaterThan(0);
    expect((q.games[0]!.plan as { orders: unknown[] }).orders).toEqual(planned.orders);
  });

  it("the brief's outlook is warapp_plan_turn structured's, built by one function (#852)", async () => {
    h = await harness(tmp());
    const q = await queue({ game_ids: [GAME] });
    const planned = payload<{ outlook?: unknown }>(await h.call('warapp_plan_turn', { game_id: GAME, structured: true }));
    expect(q.games[0]!.outlook).toBeDefined();
    expect(planned.outlook).toEqual(q.games[0]!.outlook);
  });

  it('max_games bounds the plans; the rest are named in `more`, to ask for with game_ids', async () => {
    h = await harness(tmp());
    const q = await queue({ max_games: 1 });
    expect(q.games.map((g) => g.id)).toEqual([SOON]);
    expect(q.more).toEqual([GAME]);
    const next = await queue({ game_ids: q.more });
    expect(next.games.map((g) => g.id)).toEqual([GAME]);
    expect(next).not.toHaveProperty('more');
  });

  it('a game whose plan outruns its timeout is a partial result with a reason, never a failed call', async () => {
    turnQueueTiming.secondMs = 60;
    let held = false;
    h = await harness(tmp(), {
      beforeFeed: async (url) => {
        if (url.includes(`GameID=${SOON}`) && !held) {
          held = true;
          await new Promise((r) => setTimeout(r, 2_000));
        }
      },
    });
    const q = await queue({ per_game_timeout_seconds: 5 });
    const soon = q.games.find((g) => g.id === SOON)!;
    expect(soon.status).toBe('timeout');
    expect(soon.reason).toMatch(/5 s/);
    // The other game is still briefed in the same answer (planned, or timed out itself on a loaded machine).
    expect(['planned', 'timeout']).toContain(q.games.find((g) => g.id === GAME)!.status);
  });

  it('#829 item 10: a timed-out plan starts no more war.app requests, and says it was stopped', async () => {
    turnQueueTiming.secondMs = 60;
    let held = false;
    let feedSent = 0;
    h = await harness(tmp(), {
      beforeFeed: async (url) => {
        feedSent++;
        if (url.includes(`GameID=${SOON}`) && !held) {
          held = true;
          await new Promise((r) => setTimeout(r, 1_500));
        }
      },
    });
    const q = await queue({ per_game_timeout_seconds: 5 });
    const soon = q.games.find((g) => g.id === SOON)!;
    expect(soon.status).toBe('timeout');
    expect(soon.reason).toMatch(/stopped/);
    const requests = () => h!.exchanges.length + feedSent;
    const before = requests();
    // The held read now answers: the abandoned plan must not go on to read the board.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(requests()).toBe(before);
  });

  it('#829 item 10: a slow chat read never throws away a plan that finished', async () => {
    turnQueueTiming.secondMs = 60;
    const chat: SyntheticMessage[] = [{ id: 501, from: BOB.inGame, privateTo: ANN.inGame, text: 'Truce?', turn: 9 }];
    h = await harness(tmp(), { games: listOf({ [SOON]: { unread: { private: true } } }), chat, delay: { [Method.GameRefresh]: 2_500 } });
    const q = await queue({ game_ids: [SOON], per_game_timeout_seconds: 30, diplomacy: true });
    const soon = q.games[0]!;
    expect(soon.status).toBe('planned');
    expect(soon.plan).toBeDefined();
    expect(soon.diplomacy).toMatchObject({ unread: 'unreadable' });
    expect(String((soon.diplomacy as Record<string, unknown>).reason)).toMatch(/chat read took longer/);
  });

  it('#832: the list timeout names the time it actually waited, not the floor left after it', async () => {
    turnQueueTiming.secondMs = 10;
    turnQueueTiming.minReadMs = 50;
    h = await harness(tmp(), { delay: { [Method.GetMyGames]: 1_000 } });
    const r = (await h.call('warapp_turn_queue', { time_budget_seconds: 20 })) as CallToolResult;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/did not answer within 20 s/);
  });

  it('#829 item 14: the game list read is bounded by the budget: a list that does not answer is a clear refusal', async () => {
    turnQueueTiming.secondMs = 1;
    turnQueueTiming.minReadMs = 50;
    h = await harness(tmp(), { delay: { [Method.GetMyGames]: 1_000 } });
    const r = (await h.call('warapp_turn_queue', { time_budget_seconds: 10 })) as CallToolResult;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/game list did not answer/);
  });

  it('#1081: an explicit budget above the default is waited whole for the game list', async () => {
    turnQueueTiming.secondMs = 5;
    turnQueueTiming.minReadMs = 10;
    h = await harness(tmp(), { delay: { [Method.GetMyGames]: 2_000 } });
    const r = (await h.call('warapp_turn_queue', { time_budget_seconds: 100 })) as CallToolResult;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/did not answer within 100 s/);
  });

  it.each([
    ['in the call', false],
    ['as a background job (a context derived twice)', true],
  ])('#1048: its list read refreshes the boot clocks warapp_session_status warns from, %s', async (_how, background) => {
    const all = listOf();
    const games = all.filter((g) => g.id !== SOON);
    h = await harness(tmp(), { games });
    const bootSoon = async () => payload<{ pace?: { bootSoon: Array<{ id: number }> } }>(await h!.call('warapp_session_status')).pace?.bootSoon.map((g) => g.id);
    await h.call('warapp_my_games');
    expect(await bootSoon()).toEqual([]);
    games.push(all.find((g) => g.id === SOON)!);
    const started = payload<{ job?: { id: string } }>(await h.call('warapp_turn_queue', { max_games: 1, background }));
    if (background) {
      const done = payload<{ job: { state: string } }>(await h.call('warapp_job_status', { job_id: started.job!.id, wait_seconds: 30 }));
      expect(done.job.state).toBe('done');
    }
    expect(await bootSoon()).toEqual([SOON]);
  });

  it('a game the plan refuses is `failed` with the reason; the call still answers', async () => {
    h = await liveHarness({
      feed: [{ ...feedGame(), state: 'Finished' }],
      pages: SIGNED_IN,
      dataDir: tmp(),
      warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
        if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, listOf()) };
        throw new Error(`unexpected method ${req.method}`);
      },
    });
    const q = await queue();
    expect(q.games.map((g) => g.status)).toEqual(['failed', 'failed']);
    expect(q.games[0]!.reason).toMatch(/not in a turn phase/);
  });

  it('keeps 600 characters of a long note and counts the rest; a team game reads as teams', async () => {
    const dir = tmp();
    await writeGameNote(dir, SOON, Number(ANN.feed), { text: 'z'.repeat(900), turn: 9 });
    const teamSeat = (p: { id: number; name: string; state: number; committed: boolean }, team: number) => ({ ...p, team });
    h = await harness(dir, {
      games: listOf({ [SOON]: { players: [teamSeat(seat(false), 0), teamSeat(bob, 1), { id: 1, name: 'C', state: 2, committed: true, team: 0 }] } }),
    });
    const soon = (await queue({ game_ids: [SOON] })).games[0]!;
    expect(soon.format).toBe('teams');
    expect(soon.note).toMatchObject({ cut: 300 });
    expect([...((soon.note as { text: string }).text)].length).toBeLessThanOrEqual(601);
  });

  it('stops starting plans once the time budget is spent: the rest go to `more`', async () => {
    turnQueueTiming.secondMs = 1;
    // The first plan's timeout is sized to end exactly at the budget, and a timer may fire a millisecond early, so the
    // clock is moved on past the budget by the plan's own feed read: whether the budget is spent never rests on timer slop.
    const realNow = Date.now.bind(Date);
    let skew = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    h = await harness(tmp(), {
      beforeFeed: async () => {
        skew += 1000;
        await new Promise((r) => setTimeout(r, 40));
      },
    });
    const q = await queue({ time_budget_seconds: 10 });
    expect(q.games).toHaveLength(1);
    expect(q).toMatchObject({ outOfTime: true, more: [GAME] });
  });

  it('briefs the first game even when the list read alone spends the whole budget', async () => {
    turnQueueTiming.secondMs = 1;
    h = await harness(tmp(), {
      beforeFeed: async () => {
        await new Promise((r) => setTimeout(r, 40));
      },
    });
    const q = await queue({ time_budget_seconds: 10 });
    expect(q.games.length).toBeGreaterThanOrEqual(1);
  });

  it('a game still picking is listed with a pointer to the pick tools, not planned', async () => {
    h = await harness(tmp(), {
      games: [...listOf(), { id: PICKS, name: 'Picking', lastTurn: -1, state: 5, players: [seat(false), bob], bootTimeMs: 24 * HOUR }],
    });
    const q = await queue();
    const picks = q.games.find((g) => g.id === PICKS)!;
    expect(picks.status).toBe('picks');
    expect(picks.reason).toMatch(/warapp_plan_picks/);
    expect(picks).not.toHaveProperty('plan');
  });

  it("shows another player's unread private message where war.app flags private chat, cut short; never mine", async () => {
    const chat: SyntheticMessage[] = [
      { id: 501, from: BOB.inGame, privateTo: ANN.inGame, text: `Truce? ${'x'.repeat(400)}`, turn: 9 },
      { id: 502, from: ANN.inGame, privateTo: BOB.inGame, text: 'mine', turn: 9 },
      { id: 503, from: BOB.inGame, text: 'public banter', turn: 9 },
    ];
    h = await harness(tmp(), { games: listOf({ [SOON]: { unread: { private: true } } }), chat });
    const q = await queue();
    const soon = q.games.find((g) => g.id === SOON)!;
    expect(soon.unread).toEqual(['private']);
    const d = soon.diplomacy as { messages: Array<Record<string, unknown>> };
    expect(d.messages).toHaveLength(1);
    expect(d.messages[0]).toMatchObject({ fromId: Number(BOB.feed), channel: 'private', toMe: true });
    expect((d.messages[0]!.text as string).length).toBeLessThan(260);
    // No unread flag on the other game: its chat is not read.
    expect(q.games.find((g) => g.id === GAME)).not.toHaveProperty('diplomacy');
  });

  it('the diplomacy read uses the plan\'s own GameFeed read of the game: one chat read, not two', async () => {
    const chat: SyntheticMessage[] = [{ id: 501, from: BOB.inGame, privateTo: ANN.inGame, text: 'Truce?', turn: 9 }];
    h = await harness(tmp(), { games: listOf({ [SOON]: { unread: { private: true } } }), chat });
    const q = await queue({ game_ids: [SOON] });
    const soon = q.games.find((g) => g.id === SOON)!;
    expect(soon.status).toBe('planned');
    expect((soon.diplomacy as { messages: unknown[] }).messages).toHaveLength(1);
    const chatReads = h.calls.filter((c) => c.url.includes(`GameID=${SOON}`) && /GetChat=true/.test(`${c.url} ${String(c.init.body ?? '')}`));
    expect(chatReads).toHaveLength(1);
  });

  it('a game of more than two seats with no team record asks the game list once: the queue\'s own list is used for the teams', async () => {
    let lists = 0;
    // The game list's seats (GameFeed's game has more than two, none on a team): judged a free-for-all or not, it is read.
    const three = listOf({ [SOON]: { players: [seat(false), bob, { id: 1004, name: 'Cat', state: 2, committed: true }] } });
    h = await liveHarness({
      feed: [feedGame()],
      pages: SIGNED_IN,
      dataDir: tmp(),
      warapp: async (req: DecodedRequest): Promise<Partial<ReplyFrame>> => {
        if (req.method === Method.GetMyGames) {
          lists++;
          return { body: (w: Writer) => writeMyGamesReturn(w, three) };
        }
        if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
        if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
        throw new Error(`unexpected method ${req.method}`);
      },
    });
    const q = await queue({ game_ids: [SOON] });
    expect(q.games.find((g) => g.id === SOON)?.status).toBe('planned');
    expect(lists).toBe(1);
  });
});

describe('#1048: a long queue stops when it is given up on', () => {
  it.each(['planTurn', 'headroomTable'])('a timed-out game stops its %s job at once: the plan pool sees the game abandoned', async (slow) => {
    turnQueueTiming.secondMs = 60;
    let abandoned = 0;
    const real = inProcessPlanPool();
    // A job that never ends on its own (a huge map): it settles only when the queue gives up on the game.
    const stuck: PlanPool = {
      run: ((kind: string, input: unknown, o: { signal?: AbortSignal } = {}) =>
        kind !== slow
          ? (real.run as (k: string, i: unknown, o?: object) => Promise<unknown>)(kind, input, o)
          : new Promise((_, reject) =>
              o.signal?.addEventListener('abort', () => {
                abandoned++;
                reject(new PlanWorkStopped());
              }),
            )) as PlanPool['run'],
      queued: 0,
      close() {},
    };
    resetPlanPool(stuck);
    h = await harness(tmp());
    const q = await queue({ game_ids: [SOON], per_game_timeout_seconds: 5 });
    expect(q.games[0]).toMatchObject({ id: SOON, status: 'timeout' });
    expect(abandoned).toBe(1);
  });

  it('a call the client cancels briefs no further game', async () => {
    // The stub answers every game with the same body, so a game's own plan reads other ids too: count requests
    // instead, against a queue of the first game alone.
    const run = async (cancel: boolean) => {
      let reads = 0;
      let held = false;
      h = await harness(tmp(), {
        beforeFeed: async (url) => {
          reads++;
          if (url.includes(`GameID=${SOON}`) && !held) {
            held = true;
            await new Promise((r) => setTimeout(r, 400));
          }
        },
      });
      const call = new AbortController();
      const answer = h.harness.client.callTool({ name: 'warapp_turn_queue', arguments: cancel ? {} : { game_ids: [SOON] } }, { signal: call.signal });
      if (cancel) {
        setTimeout(() => call.abort(), 100);
        await expect(answer).rejects.toThrow();
        // The game being planned when the call was cancelled finishes; give the next one time to start, if it would.
        await new Promise((r) => setTimeout(r, 1_000));
      } else await answer;
      const n = reads + h.exchanges.length;
      await h.harness.close();
      h = undefined;
      return n;
    };
    const firstOnly = await run(false);
    // The cancel also stops the first game's own plan at its next checkpoint, so it may read less than that.
    expect(await run(true)).toBeLessThanOrEqual(firstOnly);
  });
});
