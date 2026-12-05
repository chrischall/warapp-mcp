// Owner decision 2026-12-05: a first mover read from the turn order (#693) counts as known (verified) in a Cycle or
// No-luck Cycle game with no Order Priority and no Order Delay card in play, every opponent still playing agreeing.
// Otherwise it stays inferred: it orders the moves, never sizes a hold. Synthetic board on the anonymized lobby
// fixture's map, synthetic decision-log turns; no war.app traffic.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planTurn } from '../src/analysis/planner.js';
import { knownFirst } from '../src/analysis/plan/withdraw.js';
import type { PlanCtx } from '../src/analysis/plan/state.js';
import { recordSeenTurn } from '../src/decision-log.js';
import { readFirstMover } from '../src/move-order.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import type { SeenOrder } from '../src/turn-orders.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';

// A pass-through spy: every plan is the real planner's; the tests read the options the tool passed.
vi.mock('../src/analysis/planner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/analysis/planner.js')>();
  return { ...actual, planTurn: vi.fn(actual.planTurn) };
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const ME = Number(ANN.feed);
const OPP = Number(BOB.feed);
const CARD = { NumPieces: 6, InitialPieces: 0, MinimumPiecesPerTurn: 1, Weight: 1 };

/** A 1v1 of the fixture's first two players on turn `turn` (the fixture: Cycle, Order Priority and Delay 'none'). */
function game(turn: number, settings: Record<string, unknown> = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const ids = [ANN, BOB];
  const players = (f.players as Array<Record<string, string>>)
    .slice(0, 2)
    .map((p, i) => ({ ...p, id: ids[i]!.feed, name: ['Ann', 'Bob'][i]!, state: 'Playing' }));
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

/** Plans turn 9 after a kept turn 8 on which Bob's first move ran before mine: I move first on turn 9. */
async function planTurn9(settings: Record<string, unknown> = {}, args: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-turn-order-first-'));
  await recordSeenTurn(dir, GAME, ME, { turn: 8, orders: [mv(OPP), mv(ME)] });
  h = await liveHarness({
    feed: [game(9, settings)],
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
