// Owner decision 2026-12-05: a first mover read from the turn order (#693) counts as known (verified) in a Cycle or
// No-luck Cycle game with no Order Priority and no Order Delay card in play, every opponent still playing agreeing.
// Otherwise it stays inferred: it orders the moves, never sizes a hold. Synthetic board on the anonymized lobby
// fixture's map, synthetic decision-log turns; no war.app traffic.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetDefaultPlans } from '../src/analysis/below-plan.js';
import { planTurn } from '../src/analysis/planner.js';
import { stressPlan } from '../src/analysis/stress.js';
import { firstMoverUnknownWhy } from '../src/tools/turn.js';
import { knownFirst } from '../src/analysis/plan/withdraw.js';
import type { PlanCtx } from '../src/analysis/plan/state.js';
import { recordSeenTurn } from '../src/decision-log.js';
import { readFirstMover } from '../src/move-order.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { resetPlanMemo } from '../src/plan-jobs.js';
import { Method } from '../src/protocol/methods.js';
import type { SeenOrder } from '../src/turn-orders.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

// A pass-through spy: every plan is the real planner's; the tests read the options the tool passed.
vi.mock('../src/analysis/planner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/analysis/planner.js')>();
  return { ...actual, planTurn: vi.fn(actual.planTurn) };
});
// The same for the stress test: the first mover warapp_check_plan sizes the replies on (live-play #3).
vi.mock('../src/analysis/stress.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/analysis/stress.js')>();
  return { ...actual, stressPlan: vi.fn(actual.stressPlan) };
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
  // The spies count calls: a plan or stress test kept from an earlier test (src/plan-memo.ts) would make none.
  resetPlanMemo();
  resetDefaultPlans();
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5524681355', inGame: 246813 };
const ME = Number(ANN.feed);
const OPP = Number(BOB.feed);
const OPP2 = Number(CAT.feed);
const CARD = { NumPieces: 6, InitialPieces: 0, MinimumPiecesPerTurn: 1, Weight: 1 };

/** A game of the fixture's first `seats` players on turn `turn` (the fixture: Cycle, Order Priority and Delay 'none'). */
function game(turn: number, settings: Record<string, unknown> = {}, seats = 2): Record<string, unknown> {
  const f = lobbyFixture();
  const ids = [ANN, BOB, CAT];
  const players = (f.players as Array<Record<string, string>>)
    .slice(0, seats)
    .map((p, i) => ({ ...p, id: ids[i]!.feed, name: ['Ann', 'Bob', 'Cat'][i]!, state: 'Playing' }));
  return { ...f, state: 'Playing', numberOfTurns: String(turn - 1), players, settings: { ...(f.settings as object), ...settings } };
}

const FOG: Omit<SyntheticTerritory, 'id'> = { fogLevel: 4, owner: -1, armies: 0, fogged: true };
const board: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 9 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 9 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, ...FOG },
  { id: 135, ...FOG },
];

const mv = (player: number): SeenOrder => ({ player, kind: 'move', from: 1, to: 2, armies: 3, mode: 'attack-transfer' });

interface Payload {
  firstMover: { who: 'you' | 'opponent'; source: string; verified?: boolean; line: string } | null;
}

type Seen = Parameters<typeof recordSeenTurn>[3];
/** Two agreeing inferred turns: Bob's first move ran before mine on turns 6 and 8, so I move first on turn 9. */
const TWO_INFERRED: Seen[] = [
  { turn: 6, orders: [mv(OPP), mv(ME)] },
  { turn: 8, orders: [mv(OPP), mv(ME)] },
];

/** Plans turn 9 on the kept turns `seen` (default: two agreeing inferred turns, I move first). */
async function planTurn9(settings: Record<string, unknown> = {}, args: Record<string, unknown> = {}, o: { seen?: Seen[]; seats?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-turn-order-first-'));
  for (const s of o.seen ?? TWO_INFERRED) await recordSeenTurn(dir, GAME, ME, s);
  h = await liveHarness({
    feed: [game(9, settings, o.seats)],
    dataDir: dir,
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
      return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame]) };
    },
  });
  vi.mocked(planTurn).mockClear();
  const p = payload<Payload>(await h.call('warapp_plan_turn', { structured: false, game_id: GAME, player: 'Ann', ...args }));
  const calls = vi.mocked(planTurn).mock.calls;
  const options = calls[calls.length - 1]![0].options ?? {};
  return { p, options, dir };
}

describe('warapp_plan_turn — a first mover from the turn order (owner decision 2026-12-05)', () => {
  it('is known in a Cycle 1v1 with no Order Priority or Order Delay in play', async () => {
    const { p, options, dir } = await planTurn9();
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: true });
    expect(p.firstMover!.line).toMatch(/from the turn order \(Cycle, no Order Priority\/Delay in play\): verified/);
    expect(options.movesFirst).toBe(true);
    expect(options.movesFirstUnverified).toBeUndefined();
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(true);
    // Never written to the move-order store.
    expect(await readFirstMover(dir, GAME, ME)).toBeUndefined();
  });

  it('stays unverified on one inferred turn: the relation rests on one move-parity reading under fog', async () => {
    const { p, options } = await planTurn9({}, {}, { seen: [{ turn: 8, orders: [mv(OPP), mv(ME)] }] });
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: false });
    expect(p.firstMover!.line).toContain(`one inferred turn for player ${OPP}: not verified`);
    expect(options.movesFirst).toBe(true);
    expect(options.movesFirstUnverified).toBe(true);
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(false);
  });

  it("is known on one turn read from war.app's own MoveOrder", async () => {
    // Turn 8's MoveOrder put Bob first, so I move first on turn 9.
    const { p, options } = await planTurn9({}, {}, { seen: [{ turn: 8, orders: [mv(OPP), mv(ME)], moveOrder: [OPP, ME] }] });
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: true });
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(true);
  });

  it('stays unverified when one opponent of several has only one inferred turn', async () => {
    // Bob and Cat ran before me on turn 8 (both after me on 9); only Bob also on turn 6.
    const seen: Seen[] = [
      { turn: 6, orders: [mv(OPP), mv(ME)] },
      { turn: 8, orders: [mv(OPP), mv(OPP2), mv(ME)] },
    ];
    const { p, options } = await planTurn9({}, {}, { seen, seats: 3 });
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: false });
    expect(p.firstMover!.line).toContain(`one inferred turn for player ${OPP2}: not verified`);
    expect(p.firstMover!.line).not.toContain(`player ${OPP}:`);
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(false);
  });

  it('is known in a No-luck Cycle game too', async () => {
    const { p, options } = await planTurn9({ MoveOrder: 'NoLuckCycle' });
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: true });
    expect(p.firstMover!.line).toContain('No-luck Cycle');
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(true);
  });

  it('stays unverified with Order Priority in play', async () => {
    const { p, options } = await planTurn9({ OrderPriorityCard: CARD });
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: false });
    expect(p.firstMover!.line).toMatch(/not verified/);
    expect(options.movesFirst).toBe(true);
    expect(options.movesFirstUnverified).toBe(true);
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(false);
  });

  it('stays unverified with Order Delay in play', async () => {
    const { p, options } = await planTurn9({ OrderDelayCard: CARD });
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: false });
    expect(options.movesFirst).toBe(true);
    expect(options.movesFirstUnverified).toBe(true);
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(false);
  });

  it('gives no first mover under a Random move order', async () => {
    const { p, options } = await planTurn9({ MoveOrder: 'Random' });
    expect(p.firstMover).toBeNull();
    expect(options.movesFirst).toBeUndefined();
    expect(knownFirst({ opts: options } as unknown as PlanCtx)).toBe(false);
  });

  it('an explicit first_mover still wins over the turn order', async () => {
    const { p, options } = await planTurn9({}, { first_mover: 'opponent' });
    expect(p.firstMover).toMatchObject({ who: 'opponent', source: 'explicit', verified: true });
    expect(options.movesFirst).toBe(false);
    expect(options.movesFirstUnverified).toBeUndefined();
  });
});

describe('warapp_check_plan — the turn order resolves its first mover too (live-play #3)', () => {
  async function check9(seen: Seen[]) {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-turn-order-check-'));
    for (const s of seen) await recordSeenTurn(dir, GAME, ME, s);
    h = await liveHarness({
      feed: [game(9)],
      dataDir: dir,
      warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
        if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
        return { body: (w) => writeLatestGameInfo(w, board, [ANN.inGame]) };
      },
    });
    vi.mocked(stressPlan).mockClear();
    const p = payload<Payload & { firstMoverWhy?: string }>(
      await h.call('warapp_check_plan', { game_id: GAME, player: 'Ann', orders: [{ kind: 'deploy', territory: 159, armies: 5 }] }),
    );
    const calls = vi.mocked(stressPlan).mock.calls;
    return { p, stressFirst: calls[calls.length - 1]![0].firstMover, dir };
  }

  it('verified: reported and the stress test sized on it, never written', async () => {
    const { p, stressFirst, dir } = await check9(TWO_INFERRED);
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: true });
    expect(p.firstMover!.line).toMatch(/verified\)\.$/);
    expect(p).not.toHaveProperty('firstMoverWhy');
    expect(stressFirst).toBe('me');
    expect(await readFirstMover(dir, GAME, ME)).toBeUndefined();
  });

  it('unverified: reported, both orders still tried', async () => {
    const { p, stressFirst } = await check9([{ turn: 8, orders: [mv(OPP), mv(ME)] }]);
    expect(p.firstMover).toMatchObject({ who: 'you', source: 'turn-order', verified: false });
    expect(stressFirst).toBeUndefined();
  });
});

describe('firstMoverUnknownWhy (live-play #3)', () => {
  const g = (moveOrder: string) => ({ settings: { moveOrder } }) as unknown as Parameters<typeof firstMoverUnknownWhy>[0];
  it('names the reason no source gave a first mover', () => {
    expect(firstMoverUnknownWhy(g('Random'), true, undefined)).toBe('Random move order');
    expect(firstMoverUnknownWhy(g('Cycle'), false, undefined)).toBe('teams unknown');
    const conflict = { perOpponent: [{ player: OPP, thisTurn: null, conflict: true }] } as unknown as Parameters<typeof firstMoverUnknownWhy>[2];
    expect(firstMoverUnknownWhy(g('Cycle'), true, conflict)).toBe('turn orders read conflict');
    expect(firstMoverUnknownWhy(g('Cycle'), undefined, { perOpponent: [] })).toBe('no source');
  });
});
