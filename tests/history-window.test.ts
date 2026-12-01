// #709: the raw history bounded to whole turns, oldest first, within a size, with where to read on.
import { describe, expect, it } from 'vitest';
import { historyWindow } from '../src/history-window.js';

const board = (n: number) => Array.from({ length: n }, (_, i) => ({ terrID: String(i), ownedBy: 'Neutral', armies: '2', fogLevel: 'Visible' }));
const history = (turns: number, size = 10) => {
  const h: Record<string, unknown> = { distributionStanding: board(size) };
  for (let n = 0; n < turns; n++) {
    h[`standing${n}`] = board(size);
    h[`turn${n}`] = { date: 'x', orders: [] };
  }
  h[`standing${turns}`] = board(size);
  return h;
};

describe('historyWindow (#709)', () => {
  it('keeps everything when it fits, with the window said', () => {
    const h = history(3);
    const r = historyWindow(h);
    expect(r.history).toEqual(h);
    expect(r.window).toMatchObject({ turns: { first: 0, last: 3 }, of: { first: 0, last: 3 } });
    expect(r.window).not.toHaveProperty('next');
  });

  it('keeps whole turns, oldest first, while they fit, and says where to read on', () => {
    const h = history(10, 50);
    const one = JSON.stringify(h.standing0).length + JSON.stringify(h.turn0).length;
    const r = historyWindow(h, { maxChars: JSON.stringify(h.distributionStanding).length + 3.5 * one });
    expect(r.window!.turns).toEqual({ first: 0, last: 2 });
    expect(r.window!.next).toBe(3);
    expect(r.window!.note).toMatch(/history_from 3/);
    expect(Object.keys(r.history as object)).toEqual(['distributionStanding', 'standing0', 'turn0', 'standing1', 'turn1', 'standing2', 'turn2']);
    // The next page starts there, without the distribution standing.
    const p2 = historyWindow(h, { from: 3, maxChars: 3.5 * one });
    expect(Object.keys(p2.history as object)[0]).toBe('standing3');
    expect(p2.window!.turns!.first).toBe(3);
  });

  it('takes a range, clamped to the turns there are', () => {
    const r = historyWindow(history(10), { from: 4, to: 5 });
    expect(Object.keys(r.history as object)).toEqual(['standing4', 'turn4', 'standing5', 'turn5']);
    expect(historyWindow(history(3), { from: -5, to: 99 }).window!.turns).toEqual({ first: 0, last: 3 });
  });

  it('leaves a history it cannot read as it is', () => {
    expect(historyWindow('x')).toEqual({ history: 'x' });
    expect(historyWindow({ other: 1 })).toEqual({ history: { other: 1 } });
  });

  it("keeps one player's orders, and leaves the boards out on request", () => {
    const h: Record<string, unknown> = {
      distributionStanding: board(3),
      standing0: board(3),
      turn0: { date: 'x', orders: [{ type: 'GameOrderDeploy', playerID: '123' }, { type: 'GameOrderDeploy', playerID: '456' }] },
    };
    const mine = historyWindow(h, { player: '123' }).history as Record<string, { orders: unknown[] }>;
    expect(mine.turn0!.orders).toEqual([{ type: 'GameOrderDeploy', playerID: '123' }]);
    expect(mine).toHaveProperty('standing0');
    expect(Object.keys(historyWindow(h, { boards: false }).history as object)).toEqual(['turn0']);
  });
});
