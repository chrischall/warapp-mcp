// 9d: what limited each short order of the turn simulator (report only: the orders are never changed).
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { limitLine, simulateTurn, type SimInput, type SimOrder, type SimSettings } from '../../src/analysis/turn-sim.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const A = 10;
const B = 20;
const STD: SimSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

/** Territories 1..n in a line, plus any extra edges. */
function line(n: number, extra: [number, number][] = []): GameMap {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const edges: [number, number][] = [...ids.slice(1).map((id): [number, number] => [id - 1, id]), ...extra];
  return {
    id: 1,
    name: 'Line',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: [],
    distributionModes: [],
  };
}

const own = (id: number, armies: number, player: number): TerritoryState => mine(id, armies, player);

function run(n: number, entries: TerritoryState[], orders: Record<number, SimOrder[]>, over: Partial<SimInput> = {}, extra: [number, number][] = []) {
  return simulateTurn({
    graph: buildGraph(line(n, extra)),
    board: board(entries),
    deploys: [],
    orders: Object.entries(orders).map(([player, list]) => ({ player: Number(player), orders: list })),
    moveOrder: [A, B],
    settings: STD,
    ...over,
  });
}

const why = (r: ReturnType<typeof simulateTurn>) => r.log.map((e) => e.limitedBy ?? null);

describe('simulateTurn: what limited a short order (9d, report only)', () => {
  it('fewer armies than asked: the territory never held that many', () => {
    const r = run(2, [own(1, 4, A), neutral(2, 0)], { [A]: [{ from: 1, to: 2, armies: 9 }] });
    expect(r.log[0]).toMatchObject({ sent: 3, limitedBy: 'fewer-armies' });
    expect(limitLine(r.log[0]!)).toBe(
      'Order 1 (territory 1 → 2) sent 3 of 9: territory 1 never held that many (its armies, deploys and arrivals, less the guard).',
    );
  });

  it('an order that asks for 0 armies is skipped with nothing limiting it, never an unmapped code (#943 review)', () => {
    const r = run(2, [own(1, 4, A), neutral(2, 0)], { [A]: [{ from: 1, to: 2, armies: 0 }] });
    expect(r.log[0]).toMatchObject({ sent: 0, result: 'skipped', reason: 'no-armies' });
    expect(r.log[0]!.limitedBy).toBeUndefined();
    expect(limitLine(r.log[0]!)).toBeUndefined();
  });

  it('deploys count toward what a territory holds', () => {
    const r = run(2, [own(1, 4, A), neutral(2, 0)], { [A]: [{ from: 1, to: 2, armies: 6 }] }, { deploys: [{ player: A, territoryId: 1, armies: 3 }] });
    expect(r.log[0]).toMatchObject({ sent: 6 });
    expect(r.log[0]!.limitedBy).toBeUndefined();
  });

  it('the guard: every army there but the one that stays', () => {
    const r = run(2, [own(1, 4, A), neutral(2, 0)], { [A]: [{ from: 1, to: 2, armies: 4 }] });
    expect(r.log[0]).toMatchObject({ sent: 3, limitedBy: 'guard' });
    expect(limitLine(r.log[0]!)).toBe('Order 1 (territory 1 → 2) sent 3 of 4: one army stays on territory 1 as its guard.');
    // With the guard off, all 4 go and nothing limited it.
    const off = run(2, [own(1, 4, A), neutral(2, 0)], { [A]: [{ from: 1, to: 2, armies: 4 }] }, { settings: { ...STD, oneArmyStandsGuard: false } });
    expect(off.log[0]).toMatchObject({ sent: 4 });
    expect(off.log[0]!.limitedBy).toBeUndefined();
  });

  it('a source an earlier order already emptied', () => {
    const r = run(
      3,
      [own(1, 6, A), neutral(2, 0), neutral(3, 0)],
      {
        [A]: [
          { from: 1, to: 2, armies: 5 },
          { from: 1, to: 3, armies: 3 },
        ],
      },
      {},
      [[1, 3]],
    );
    expect(why(r)).toEqual([null, 'emptied']);
    expect(r.log[1]).toMatchObject({ result: 'skipped', reason: 'no-armies' });
    expect(limitLine(r.log[1]!)).toBe('Order 2 (territory 1 → 3) did nothing: earlier orders had already moved armies out of territory 1.');
  });

  it('a source that lost armies defending earlier in the turn', () => {
    // B attacks territory 1 first and kills 3 of its 9 (5 × 0.6); A then asks for 8 of the 6 left.
    const r = run(
      3,
      [own(1, 9, A), neutral(2, 0), own(3, 6, B)],
      { [A]: [{ from: 1, to: 2, armies: 8 }], [B]: [{ from: 3, to: 1, armies: 5 }] },
      { moveOrder: [B, A] },
      [[1, 3]],
    );
    const mine = r.log.find((e) => e.player === A)!;
    expect(mine).toMatchObject({ sent: 5, limitedBy: 'attacked' });
    expect(limitLine(mine)).toBe('Order 1 (territory 1 → 2) sent 5 of 8: territory 1 lost armies defending earlier in the turn.');
  });

  it('armies that arrived this turn cannot move again', () => {
    const r = run(3, [own(1, 6, A), own(2, 2, A), neutral(3, 0)], {
      [A]: [
        { from: 1, to: 2, armies: 5 },
        { from: 2, to: 3, armies: 5 },
      ],
    });
    expect(why(r)).toEqual([null, 'arrived']);
    // One of territory 2's own 2 may go, the other stands guard (an arrival never does); the 5 that arrived may not.
    expect(r.log[1]).toMatchObject({ sent: 1 });
    expect(limitLine(r.log[1]!)).toBe('Order 2 (territory 2 → 3) sent 1 of 5: armies that arrived on territory 2 this turn cannot move again.');
  });

  it('an arrival is not the guard: its own armies less one is the limit, named as the guard (verified live 2026-12-06)', () => {
    const r = run(3, [own(1, 6, A), own(2, 3, A), neutral(3, 0)], {
      [A]: [
        { from: 1, to: 2, armies: 1 },
        { from: 2, to: 3, armies: 3 },
      ],
    });
    expect(r.log[1]).toMatchObject({ sent: 2, limitedBy: 'guard' });
  });

  it("Multi-Attack off: a capture's survivors do not attack on", () => {
    const orders = {
      [A]: [
        { from: 1, to: 2, armies: 10 },
        { from: 2, to: 3, armies: 5 },
      ],
    };
    const r = run(3, [own(1, 11, A), neutral(2, 2), neutral(3, 2)], orders);
    expect(why(r)).toEqual([null, 'multi-attack-off']);
    expect(limitLine(r.log[1]!)).toBe(
      'Order 2 (territory 2 → 3) did nothing: Multi-Attack is off, so armies that attacked into or back onto territory 2 this turn cannot move again.',
    );
    const multi = run(3, [own(1, 11, A), neutral(2, 2), neutral(3, 2)], orders, { settings: { ...STD, multiAttack: true } });
    expect(why(multi)).toEqual([null, null]);
  });

  it("the skips say why too: not adjacent, the order's mode, a source lost", () => {
    const r = run(3, [own(1, 5, A), own(2, 2, A), own(3, 2, B)], {
      [A]: [
        { from: 1, to: 3, armies: 2 },
        { from: 1, to: 2, armies: 2, mode: 'attack-only' },
        { from: 2, to: 3, armies: 1, mode: 'transfer-only' },
      ],
    });
    expect(why(r)).toEqual(['not-adjacent', 'attack-only', 'transfer-only']);
    expect(limitLine(r.log[0]!)).toBe('Order 1 (territory 1 → 3) did nothing: territory 3 does not border territory 1.');
    expect(limitLine(r.log[1]!)).toBe('Order 2 (territory 1 → 2) did nothing: it is attack-only and territory 2 was friendly when it ran.');
    expect(limitLine(r.log[2]!)).toBe('Order 3 (territory 2 → 3) did nothing: it is transfer-only and territory 3 was not friendly when it ran.');
    const lost = run(3, [own(1, 5, A), own(2, 2, A), own(3, 9, B)], { [A]: [{ from: 2, to: 1, armies: 1 }], [B]: [{ from: 3, to: 2, armies: 8 }] }, { moveOrder: [B, A] });
    const mine = lost.log.find((e) => e.player === A)!;
    expect(mine.limitedBy).toBe('source-lost');
    expect(limitLine(mine)).toBe('Order 1 (territory 2 → 1) did nothing: territory 2 was no longer mine when it ran.');
  });

  it('an order that sent all it asked carries no reason; a percentage order is limited only when it sent nothing', () => {
    const r = run(3, [own(1, 11, A), own(2, 0, A), neutral(3, 0)], {
      [A]: [
        { from: 1, to: 2, armies: 4 },
        { from: 1, to: 2, armies: 50, byPercent: true },
        { from: 2, to: 3, armies: 100, byPercent: true },
      ],
    });
    expect(r.log[0]!.limitedBy).toBeUndefined();
    expect(r.log[1]!.limitedBy).toBeUndefined();
    expect(limitLine(r.log[0]!)).toBeUndefined();
    // Territory 2 holds only armies that arrived, none of which may move.
    expect(r.log[2]).toMatchObject({ sent: 0, limitedBy: 'arrived' });
  });

  it('the guard is reported when the only army left is the guard', () => {
    const r = run(2, [own(1, 1, A), neutral(2, 0)], { [A]: [{ from: 1, to: 2, armies: 1 }] });
    expect(r.log[0]).toMatchObject({ result: 'skipped', limitedBy: 'guard' });
    expect(limitLine(r.log[0]!)).toBe('Order 1 (territory 1 → 2) did nothing: one army stays on territory 1 as its guard.');
  });
});
