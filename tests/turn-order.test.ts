// #693: who moves before whom, this turn and the next few, from the turns this server saw. Synthetic orders only.
import { describe, expect, it } from 'vitest';
import { factOfTurn, readTurnOrder, type OrderFact } from '../src/analysis/turn-order.js';
import type { SeenOrder } from '../src/turn-orders.js';

const ME = 10;
const A = 20;
const B = 30;
const C = 40;

const mv = (player: number, from = 1, to = 2): SeenOrder => ({ player, kind: 'move', from, to, armies: 3, mode: 'attack-transfer' });
const dep = (player: number): SeenOrder => ({ player, kind: 'deploy', territoryId: 1, armies: 2 });
const card = (player: number, name: string): SeenOrder => ({ player, kind: 'card', card: name });

describe('factOfTurn', () => {
  it('counts a move that moved nothing and the order that ran in its slot, listed right after it, as one slot', () => {
    // Round 1 runs A then me; A's first order had no armies left (actual 0), so its second, listed right after it,
    // took the slot. Round 2 reverses: me, then A. Counted as two slots, A reads before me in rounds 1 and 2: no fact.
    const skipped: SeenOrder = { ...mv(A), actual: 0 };
    const orders = [skipped, { ...mv(A), actual: 3 }, mv(ME), mv(ME), mv(A)];
    expect(factOfTurn({ turn: 5, orders }, ME)).toEqual({ turn: 5, source: 'orders', before: [A] });
    // My own order that moved nothing still counts as sent: the turn is read, not refused as withdrawn orders.
    const mine = [mv(A), { ...mv(ME), actual: 0 }, mv(ME)];
    expect(factOfTurn({ turn: 7, orders: mine }, ME, { sentMoves: 2 })).toEqual({ turn: 7, source: 'orders', before: [A] });
  });

  it("keeps a move that moved nothing as its player's slot when that player's next move is not right after it", () => {
    // Live 2026-12-01 (game 2 of the read): A0 M M A M — the order that ran in A's slot was out of view; A0 still
    // shows A's slot came before my first move (round 1: A before me).
    const orders = [{ ...mv(A), actual: 0 }, mv(ME), mv(ME), mv(A), mv(ME)];
    expect(factOfTurn({ turn: 2, orders }, ME)).toEqual({ turn: 2, source: 'orders', before: [A] });
  });


  it('takes the MoveOrder whole when war.app sent it with my seat in it', () => {
    expect(factOfTurn({ turn: 4, orders: [], moveOrder: [A, ME, B] }, ME)).toEqual({ turn: 4, source: 'move-order', full: [A, ME, B] });
  });

  it('reads a player as before me when its j-th visible move ran before my j-th move in an odd round', () => {
    // A's first move before my first; B's only visible move after my first (its round is unknown: no fact).
    const orders = [dep(ME), dep(A), mv(A), mv(ME), mv(B), mv(ME)];
    expect(factOfTurn({ turn: 6, orders }, ME)).toEqual({ turn: 6, source: 'orders', before: [A] });
  });

  it('reads a player as AFTER me when it ran before my move in an even round (each round reverses the order)', () => {
    // The client runs one move per player per round and reverses the order after every round (A B C, C B A, A B C):
    // C's second visible move ran in round 2 at least; before my second (round 2), so C is next to me in round 2's
    // reversed order — after me in the turn's order.
    const orders = [mv(ME), mv(C), mv(C), mv(ME)];
    expect(factOfTurn({ turn: 6, orders }, ME)).toEqual({ turn: 6, source: 'orders', after: [C] });
    // Seen before me in rounds 1 and 3 (odd) only: before, as a snake gives.
    expect(factOfTurn({ turn: 6, orders: [mv(A), mv(ME), mv(ME), mv(A), mv(ME)] }, ME)).toEqual({ turn: 6, source: 'orders', before: [A] });
  });

  it('drops a player read both ways in one turn (an odd and an even round): the turn is not what the rule says', () => {
    const orders = [mv(A), mv(ME), mv(A), mv(ME)];
    expect(factOfTurn({ turn: 6, orders }, ME)).toBeNull();
  });

  it('matches a turn shaped like a No-luck Cycle one, where war.app sent the order too (snake rounds)', () => {
    // Order A B ME C: rounds A B ME C | C ME B A | A B ME C. Fog hides most of their moves.
    const orders = [mv(B), mv(ME), mv(ME), mv(B), mv(A), mv(A), mv(ME), mv(C)];
    const f = factOfTurn({ turn: 6, orders }, ME)!;
    expect(f).toEqual({ turn: 6, source: 'orders', before: [B] });
    // B's j=1 move before my first: before, as the MoveOrder [A, B, ME, C] says.
  });

  it('gives nothing when I made no move, nobody is read before me, or an Order Priority/Delay ran', () => {
    expect(factOfTurn({ turn: 3, orders: [mv(A), dep(ME)] }, ME)).toBeNull();
    expect(factOfTurn({ turn: 3, orders: [mv(ME), mv(A)] }, ME)).toBeNull();
    expect(factOfTurn({ turn: 3, orders: [card(B, 'Order Priority'), mv(A), mv(ME)] }, ME)).toBeNull();
    expect(factOfTurn({ turn: 3, orders: [mv(A), mv(ME), card(ME, 'Order Delay')] }, ME)).toBeNull();
    expect(factOfTurn({ turn: 3, orders: [card(A, 'Order Delay')], moveOrder: [A, ME] }, ME)).toBeNull();
  });

  it('gives nothing when fewer of my moves ran than I sent (my rounds are then unknown)', () => {
    expect(factOfTurn({ turn: 3, orders: [mv(A), mv(ME)] }, ME, { sentMoves: 2 })).toBeNull();
    expect(factOfTurn({ turn: 3, orders: [mv(A), mv(ME)] }, ME, { sentMoves: 1 })).toEqual({ turn: 3, source: 'orders', before: [A] });
  });
});

describe('readTurnOrder', () => {
  const playing = [A, B, C];

  it('projects a known Cycle order: forward and reversed turn by turn', () => {
    const facts: OrderFact[] = [{ turn: 7, source: 'move-order', full: [A, ME, B, C] }];
    const r = readTurnOrder({ moveOrder: 'Cycle', turn: 8, me: ME, playing, facts, horizon: 2 });
    expect(r.turns.map((t) => [t.turn, t.status, t.order])).toEqual([
      [7, 'known', [A, ME, B, C]],
      [8, 'projected', [C, B, ME, A]],
      [9, 'projected', [A, ME, B, C]],
      [10, 'projected', [C, B, ME, A]],
    ]);
    expect(r.turns[1]).toMatchObject({ beforeMe: [C, B], afterMe: [A], unknown: [] });
    expect(r.perOpponent).toEqual([
      { player: A, thisTurn: 'after', basis: 'move-order', fromTurn: 7, facts: 1, fromMoveOrder: true },
      { player: B, thisTurn: 'before', basis: 'move-order', fromTurn: 7, facts: 1, fromMoveOrder: true },
      { player: C, thisTurn: 'before', basis: 'move-order', fromTurn: 7, facts: 1, fromMoveOrder: true },
    ]);
    expect(r.firstMover).toBeNull();
  });

  it('drops a seat no longer playing from the projected order', () => {
    const r = readTurnOrder({ moveOrder: 'Cycle', turn: 8, me: ME, playing: [A, C], facts: [{ turn: 7, source: 'move-order', full: [A, ME, B, C] }], horizon: 0 });
    expect(r.turns.at(-1)).toMatchObject({ turn: 8, order: [C, ME, A] });
  });

  it('builds relations from inferred facts across turns, flipping with each turn between', () => {
    const facts: OrderFact[] = [
      { turn: 5, source: 'orders', before: [A] },
      { turn: 6, source: 'orders', before: [B, C] },
    ];
    const r = readTurnOrder({ moveOrder: 'NoLuckCycle', turn: 7, me: ME, playing, facts, horizon: 1 });
    // A before me on 5 → before on 7; B and C before me on 6 → after on 7.
    expect(r.perOpponent).toEqual([
      { player: A, thisTurn: 'before', basis: 'orders', fromTurn: 5, facts: 1 },
      { player: B, thisTurn: 'after', basis: 'orders', fromTurn: 6, facts: 1 },
      { player: C, thisTurn: 'after', basis: 'orders', fromTurn: 6, facts: 1 },
    ]);
    expect(r.turns.find((t) => t.turn === 7)).toMatchObject({ status: 'projected', order: null, beforeMe: [A], afterMe: [B, C], unknown: [] });
    expect(r.turns.find((t) => t.turn === 8)).toMatchObject({ beforeMe: [B, C], afterMe: [A] });
    // The past turns as read, nothing projected into them.
    expect(r.turns.find((t) => t.turn === 5)).toMatchObject({ status: 'known', beforeMe: [A], afterMe: [], unknown: [B, C] });
  });

  it('takes an "after me" fact (an even round) and flips it with each turn like any other', () => {
    const facts: OrderFact[] = [{ turn: 6, source: 'orders', after: [C] }];
    const r = readTurnOrder({ moveOrder: 'Cycle', turn: 7, me: ME, playing, facts, horizon: 1 });
    expect(r.perOpponent.find((p) => p.player === C)).toEqual({ player: C, thisTurn: 'before', basis: 'orders', fromTurn: 6, facts: 1 });
    expect(r.turns.find((t) => t.turn === 6)).toMatchObject({ status: 'known', beforeMe: [], afterMe: [C], unknown: [A, B] });
    expect(r.turns.find((t) => t.turn === 8)).toMatchObject({ beforeMe: [], afterMe: [C] });
  });

  it('names the first mover only when every opponent agrees', () => {
    const allAfter = readTurnOrder({ moveOrder: 'Cycle', turn: 6, me: ME, playing, facts: [{ turn: 5, source: 'orders', before: [A, B, C] }], horizon: 0 });
    expect(allAfter.firstMover).toEqual({ who: 'me', turn: 6, basis: 'orders' });
    const allBefore = readTurnOrder({ moveOrder: 'Cycle', turn: 6, me: ME, playing: [A], facts: [{ turn: 4, source: 'orders', before: [A] }], horizon: 0 });
    expect(allBefore.firstMover).toEqual({ who: 'opponent', turn: 6, basis: 'orders' });
    const partial = readTurnOrder({ moveOrder: 'Cycle', turn: 6, me: ME, playing, facts: [{ turn: 5, source: 'orders', before: [A] }], horizon: 0 });
    expect(partial.firstMover).toBeNull();
  });

  it('counts the turns read for each opponent and marks one read from war.app\'s MoveOrder', () => {
    const facts: OrderFact[] = [
      { turn: 3, source: 'move-order', full: [B, ME, A] },
      { turn: 4, source: 'orders', before: [A] },
      { turn: 6, source: 'orders', before: [A] },
    ];
    const r = readTurnOrder({ moveOrder: 'Cycle', turn: 7, me: ME, playing: [A, B, C], facts, horizon: 0 });
    // A: after me on 3 (MoveOrder), before on 4 and 6, all agreeing through the cycle → after on 7. B: before on 3 → 7.
    expect(r.perOpponent).toEqual([
      { player: A, thisTurn: 'after', basis: 'orders', fromTurn: 6, facts: 3, fromMoveOrder: true },
      { player: B, thisTurn: 'before', basis: 'move-order', fromTurn: 3, facts: 1, fromMoveOrder: true },
      { player: C, thisTurn: null, basis: null },
    ]);
  });

  it('reports a conflict rather than picking a side', () => {
    const facts: OrderFact[] = [
      { turn: 5, source: 'orders', before: [A] },
      { turn: 6, source: 'orders', before: [A] },
    ];
    const r = readTurnOrder({ moveOrder: 'Cycle', turn: 7, me: ME, playing: [A], facts, horizon: 0 });
    expect(r.perOpponent).toEqual([{ player: A, thisTurn: null, basis: null, conflict: true }]);
    expect(r.firstMover).toBeNull();
  });

  it('under Random lists past turns only and says upcoming ones are unknown', () => {
    const r = readTurnOrder({ moveOrder: 'Random', turn: 6, me: ME, playing, facts: [{ turn: 5, source: 'move-order', full: [B, ME, A, C] }], horizon: 1 });
    expect(r.cyclic).toBe(false);
    expect(r.turns.map((t) => [t.turn, t.status])).toEqual([
      [5, 'known'],
      [6, 'unknown'],
      [7, 'unknown'],
    ]);
    expect(r.turns[1]).toMatchObject({ order: null, beforeMe: [], afterMe: [], unknown: [A, B, C] });
    expect(r.perOpponent.every((p) => p.thisTurn === null)).toBe(true);
    expect(r.firstMover).toBeNull();
  });

  it('keeps at most the newest past turns asked', () => {
    const facts: OrderFact[] = [3, 4, 5, 6].map((turn) => ({ turn, source: 'orders' as const, before: [turn % 2 ? A : B] }));
    const r = readTurnOrder({ moveOrder: 'Cycle', turn: 7, me: ME, playing: [A, B], facts, horizon: 0, pastTurns: 2 });
    expect(r.turns.map((t) => t.turn)).toEqual([5, 6, 7]);
  });
});
