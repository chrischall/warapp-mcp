// The details-only GameRefresh and its per-call memo (src/tools/game-refresh.ts), on a fake rpc: no war.app traffic.
import { describe, expect, it } from 'vitest';
import { Reader, type ReplyEnvelope } from '../src/protocol/codec.js';
import { BoundedMemo, createGameFacts, gameStarted, MAX_GAME_FACTS } from '../src/tools/game-facts.js';
import { callScoped, inCallScope, inOpenCallScope, outsideCallScope, requestGameDetails } from '../src/tools/game-refresh.js';
import type { LiveContext } from '../src/tools/live-context.js';

function fakeRpc() {
  const asked: string[] = [];
  const rpc = {
    call: async (name: string) => {
      asked.push(name);
      return { version: 0, method: 40, msgNum: asked.length, body: new Reader(new Uint8Array([1, 2, 3])) } satisfies ReplyEnvelope;
    },
  };
  return { asked, ctx: { rpc } as unknown as Pick<LiveContext, 'rpc'> };
}

describe('outsideCallScope', () => {
  it('runs a write\'s reads outside the scope it is called from: asked fresh, never memoized', async () => {
    const { asked, ctx } = fakeRpc();
    await inCallScope(async () => {
      expect(inOpenCallScope()).toBe(true);
      await requestGameDetails(ctx, 1);
      await outsideCallScope(async () => {
        expect(inOpenCallScope()).toBe(false);
        await requestGameDetails(ctx, 1);
        await requestGameDetails(ctx, 1);
      });
      expect(inOpenCallScope()).toBe(true);
    });
    expect(asked).toHaveLength(3);
    expect(inOpenCallScope()).toBe(false);
  });
});

describe('requestGameDetails', () => {
  it('outside a call scope asks every time', async () => {
    const { asked, ctx } = fakeRpc();
    await requestGameDetails(ctx, 1);
    await requestGameDetails(ctx, 1);
    expect(asked).toHaveLength(2);
  });

  it('within a call scope asks once per game and lobby flag, each reader with its own copy of the reply', async () => {
    const { asked, ctx } = fakeRpc();
    await inCallScope(async () => {
      const [a, b] = await Promise.all([requestGameDetails(ctx, 1), requestGameDetails(ctx, 1)]);
      expect(a.body.u8()).toBe(1);
      expect(a.body.u8()).toBe(2);
      // The other reader starts at the result, whatever the first one consumed.
      expect(b.body.u8()).toBe(1);
      expect((await requestGameDetails(ctx, 1)).body.u8()).toBe(1);
      await requestGameDetails(ctx, 1, { lobby: true });
      await requestGameDetails(ctx, 2);
    });
    expect(asked).toHaveLength(3);
  });

  it('a failed request is shared within the call, and the next call asks again', async () => {
    let n = 0;
    const ctx = {
      rpc: {
        call: async () => {
          n++;
          throw new Error('timeout');
        },
      },
    } as unknown as Pick<LiveContext, 'rpc'>;
    const run = callScoped(async () => {
      await expect(requestGameDetails(ctx, 1)).rejects.toThrow('timeout');
      await expect(requestGameDetails(ctx, 1)).rejects.toThrow('timeout');
    });
    await run();
    await run();
    expect(n).toBe(2);
  });

  it('nothing outlives the call: a read started after the call ended asks again', async () => {
    const { asked, ctx } = fakeRpc();
    let later: (() => Promise<unknown>) | undefined;
    await inCallScope(async () => {
      await requestGameDetails(ctx, 1);
      later = () => requestGameDetails(ctx, 1);
    });
    await later!();
    expect(asked).toHaveLength(2);
  });
});

describe('game facts', () => {
  it('BoundedMemo keeps the most recently used entries', () => {
    const m = new BoundedMemo<number, string>(2);
    m.set(1, 'a');
    m.set(2, 'b');
    expect(m.get(1)).toBe('a');
    m.set(3, 'c');
    expect([m.has(1), m.has(2), m.has(3)]).toEqual([true, false, true]);
    expect(m.get(2)).toBeUndefined();
  });

  it('a game has started once it is played or finished, never in a lobby or while picking', () => {
    expect(['Playing', 'Finished', 'WaitingForPlayers', 'DistributingTerritories', undefined].map(gameStarted)).toEqual([true, true, false, false, false]);
    expect(createGameFacts().modSettings.max).toBe(MAX_GAME_FACTS);
  });
});
