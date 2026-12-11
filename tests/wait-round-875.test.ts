// #875 item 2 (owner decision 2026-12-10): after a push-socket (re)connect, one game-list read decides which watched
// games changed; only those are re-read, and a re-read after a connect reads no game details (a pending surrender is
// read at the start and on a push for that game). Synthetic ids only; nothing reaches war.app.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameUpdate } from '../src/push/listener.js';
import { waitForTurn, type CheckReason, type GameCheck } from '../src/tools/push.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function settleUntil(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await vi.advanceTimersByTimeAsync(0);
  }
  throw new Error(`never reached: ${what}`);
}

function fakePush() {
  const fns = new Set<(u: GameUpdate) => void>();
  const connectFns = new Set<(e: { reconnect: boolean }) => void>();
  const watched: number[][] = [];
  return {
    watched,
    emit: (gameId: number) => fns.forEach((f) => f({ gameId, at: 'now' })),
    reconnect: () => connectFns.forEach((f) => f({ reconnect: true })),
    push: {
      watch: async (ids: readonly number[]) => {
        watched.push([...ids]);
      },
      onUpdate: (f: (u: GameUpdate) => void) => {
        fns.add(f);
        return () => fns.delete(f);
      },
      onConnect: (f: (e: { reconnect: boolean }) => void) => {
        connectFns.add(f);
        return () => connectFns.delete(f);
      },
    },
  };
}

const notReady = (id: number): GameCheck => ({ id, name: null, state: 'Playing', turn: 1, waitingOnYou: false });

describe('waitForTurn: one list read per round (#875 item 2)', () => {
  it('after a reconnect re-reads only the games the round names, with the reason "round"', async () => {
    const fp = fakePush();
    const checks: Array<[number, CheckReason]> = [];
    let rounds = 0;
    const pending = waitForTurn({
      gameIds: [1, 2, 3],
      timeoutMs: 1000,
      push: fp.push,
      round: async () => {
        rounds++;
        return new Set([2]);
      },
      check: async (id, why) => {
        checks.push([id, why]);
        return notReady(id);
      },
    });
    await settleUntil(() => checks.length === 3 && fp.watched.length === 1, 'initial checks');
    fp.reconnect();
    await settleUntil(() => checks.length === 4, 'the round re-read');
    fp.emit(3);
    await settleUntil(() => checks.length === 5, 'the push re-read');
    await vi.advanceTimersByTimeAsync(1000);
    const out = await pending;
    expect(out.status).toBe('timed_out');
    expect(rounds).toBe(1);
    expect(checks).toEqual([
      [1, 'start'],
      [2, 'start'],
      [3, 'start'],
      [2, 'round'],
      [3, 'push'],
    ]);
  });

  it('re-reads every game when the round cannot tell (the list read failed)', async () => {
    const fp = fakePush();
    const checks: number[] = [];
    const pending = waitForTurn({
      gameIds: [1, 2],
      timeoutMs: 1000,
      push: fp.push,
      round: async () => undefined,
      check: async (id) => {
        checks.push(id);
        return notReady(id);
      },
    });
    await settleUntil(() => checks.length === 2 && fp.watched.length === 1, 'initial checks');
    fp.reconnect();
    await settleUntil(() => checks.length === 4, 'both re-read');
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(checks.slice(2).sort()).toEqual([1, 2]);
  });

  it('a push queued beside a round read keeps its reason, so its details are read', async () => {
    const fp = fakePush();
    const checks: Array<[number, CheckReason]> = [];
    let release: (() => void) | undefined;
    const pending = waitForTurn({
      gameIds: [1],
      timeoutMs: 1000,
      push: fp.push,
      round: () =>
        new Promise((resolve) => {
          release = () => resolve(new Set([1]));
        }),
      check: async (id, why) => {
        checks.push([id, why]);
        return notReady(id);
      },
    });
    await settleUntil(() => checks.length === 1 && fp.watched.length === 1, 'initial check');
    fp.reconnect();
    fp.emit(1);
    await settleUntil(() => checks.length === 2, 'the push re-read');
    release!();
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(checks[1]).toEqual([1, 'push']);
  });
});
