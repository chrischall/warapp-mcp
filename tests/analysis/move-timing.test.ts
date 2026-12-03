// #791 item 7: where my k-th move falls in the turn's move sequence against each other player's moves. Pure; made-up ids.
import { describe, expect, it } from 'vitest';
import { moveTiming } from '../../src/analysis/move-timing.js';

const A = 2200002200;
const B = 3300003300;

const theirs = (r: ReturnType<typeof moveTiming>, move: number, player: number) =>
  r.moves.find((m) => m.move === move)!.players.find((p) => p.player === player)!;

describe('moveTiming: the snake, no cards', () => {
  it('a player before me in the turn order runs its k-th move before my k-th on odd k, after on even k', () => {
    const r = moveTiming({ moves: [1, 2, 3, 4], players: [{ player: A, relation: 'before' }] });
    expect([1, 2, 3, 4].map((k) => theirs(r, k, A).theirMovesBefore)).toEqual([1, 1, 3, 3]);
    expect(r.moves.map((m) => m.round)).toEqual([1, 2, 3, 4]);
    expect(r.approximate).toBe(false);
  });

  it('a player after me runs its k-th move after my k-th on odd k, before it on even k', () => {
    const r = moveTiming({ moves: [1, 2, 3, 4], players: [{ player: A, relation: 'after' }] });
    expect([1, 2, 3, 4].map((k) => theirs(r, k, A).theirMovesBefore)).toEqual([0, 2, 2, 4]);
  });

  it('the ally case: "he leaves by his 4th move" — my 4th runs after his 4th only when he is after me', () => {
    const before = moveTiming({ moves: [4, 5], players: [{ player: A, relation: 'before' }] });
    expect(theirs(before, 4, A).theirMovesBefore).toBe(3);
    expect(theirs(before, 5, A).theirMovesBefore).toBe(5);
    const after = moveTiming({ moves: [4], players: [{ player: A, relation: 'after' }] });
    expect(theirs(after, 4, A).theirMovesBefore).toBe(4);
  });

  it('an unknown relation gives both possibilities', () => {
    const r = moveTiming({ moves: [3], players: [{ player: A, relation: null }] });
    expect(theirs(r, 3, A)).toMatchObject({ theirMovesBefore: null, either: [2, 3] });
    expect(r.moves[0]!.slot).toBeNull();
  });

  it('places my move in its round when every relation is known', () => {
    const players = [
      { player: A, relation: 'before' as const },
      { player: B, relation: 'after' as const },
    ];
    const r = moveTiming({ moves: [1, 2], players });
    // Order A, me, B: round 1 A me B, round 2 B me A.
    expect(r.moves[0]!.slot).toEqual({ position: 2, of: 3 });
    const r2 = moveTiming({ moves: [1, 2], players: [{ player: A, relation: 'before' }, { player: B, relation: 'before' }] });
    expect(r2.moves.map((m) => m.slot)).toEqual([
      { position: 3, of: 3 },
      { position: 1, of: 3 },
    ]);
  });
});

describe('moveTiming: Order Priority (client help text, approximate)', () => {
  it('my Order Priority puts me first against a player who plays none', () => {
    const r = moveTiming({ moves: [1, 2], players: [{ player: A, relation: 'before' }], me: { priority: 1 } });
    expect(theirs(r, 1, A).theirMovesBefore).toBe(0);
    expect(theirs(r, 2, A).theirMovesBefore).toBe(2);
    expect(theirs(r, 1, A).relation).toBe('after');
    expect(r.approximate).toBe(true);
  });

  it("theirs puts them first; equal counts keep the drawn order; more cards beat fewer", () => {
    expect(theirs(moveTiming({ moves: [1], players: [{ player: A, relation: 'after', priority: 1 }] }), 1, A).theirMovesBefore).toBe(1);
    expect(theirs(moveTiming({ moves: [1], players: [{ player: A, relation: 'after', priority: 1 }], me: { priority: 1 } }), 1, A).theirMovesBefore).toBe(0);
    expect(theirs(moveTiming({ moves: [1], players: [{ player: A, relation: 'after', priority: 2 }], me: { priority: 1 } }), 1, A).theirMovesBefore).toBe(1);
  });

  it('a priority play settles an unknown relation', () => {
    const r = moveTiming({ moves: [1], players: [{ player: A, relation: null }], me: { priority: 1 } });
    expect(theirs(r, 1, A)).toMatchObject({ theirMovesBefore: 0, relation: 'after' });
  });
});

describe('moveTiming: Order Delay (client help text, approximate)', () => {
  it('my moves from the card on run after every move of a player who plays none', () => {
    const r = moveTiming({ moves: [1, 2, 3], players: [{ player: A, relation: 'after' }], me: { delayBefore: 2 } });
    expect(theirs(r, 1, A).theirMovesBefore).toBe(0);
    expect(theirs(r, 2, A).theirMovesBefore).toBe('all');
    expect(theirs(r, 3, A).theirMovesBefore).toBe('all');
    expect(r.moves[1]).toMatchObject({ delayed: true, round: null, slot: null });
  });

  it('their moves from their card on run after mine', () => {
    const r = moveTiming({ moves: [3, 5], players: [{ player: A, relation: 'before', delayBefore: 3 }] });
    expect(theirs(r, 3, A).theirMovesBefore).toBe(2);
    expect(theirs(r, 5, A).theirMovesBefore).toBe(2);
  });

  it('#808: says "(their Order Delay)" only when the Delay, not the round-by-round count, set the number', () => {
    // Before me, their card before their 3rd move: my 2nd move sees 1 of theirs by the snake alone (the Delay allows 2).
    const r = moveTiming({ moves: [2, 4], players: [{ player: A, relation: 'before', delayBefore: 3 }] });
    expect(theirs(r, 2, A).theirMovesBefore).toBe(1);
    expect(theirs(r, 2, A).line).not.toMatch(/Order Delay/);
    // My 4th: the snake gives 3, the Delay holds it at 2.
    expect(theirs(r, 4, A).theirMovesBefore).toBe(2);
    expect(theirs(r, 4, A).line).toMatch(/\(their Order Delay\)/);
    // An unknown relation the Delay settles is labelled; one it does not touch is not.
    const u = moveTiming({ moves: [1, 4], players: [{ player: A, relation: null, delayBefore: 2 }] });
    expect(theirs(u, 4, A).line).toMatch(/\(their Order Delay\)/);
    expect(theirs(u, 1, A).line).not.toMatch(/Order Delay/);
  });

  it('their delay settles an unknown relation once it is at or below my k', () => {
    const r = moveTiming({ moves: [4], players: [{ player: A, relation: null, delayBefore: 2 }] });
    expect(theirs(r, 4, A).theirMovesBefore).toBe(1);
  });

  it('both delayed: their moves above their card run first, the delayed ones mix as they normally would', () => {
    const r = moveTiming({ moves: [3], players: [{ player: A, relation: 'before', delayBefore: 2 }], me: { delayBefore: 1 } });
    expect(theirs(r, 3, A).theirMovesBefore).toBe(3);
    const r2 = moveTiming({ moves: [2], players: [{ player: A, relation: 'after', delayBefore: 4 }], me: { delayBefore: 1 } });
    expect(theirs(r2, 2, A).theirMovesBefore).toBe(3);
  });

  it('both delayed with the relation unknown: both counts, unless their card settles it', () => {
    const open = moveTiming({ moves: [3], players: [{ player: A, relation: null, delayBefore: 2 }], me: { delayBefore: 1 } });
    expect(theirs(open, 3, A)).toMatchObject({ theirMovesBefore: null, either: [2, 3] });
    const settled = moveTiming({ moves: [3], players: [{ player: A, relation: null, delayBefore: 5 }], me: { delayBefore: 1 } });
    expect(theirs(settled, 3, A).theirMovesBefore).toBe(4);
  });

  it('a card at the end of a list (no `before`) changes nothing', () => {
    const r = moveTiming({ moves: [2], players: [{ player: A, relation: 'before' }], me: {} });
    expect(theirs(r, 2, A).theirMovesBefore).toBe(1);
  });
});

describe('moveTiming: an unknown relation in words', () => {
  it('names the one move in doubt', () => {
    const r = moveTiming({ moves: [1, 3], players: [{ player: A, relation: null }] });
    expect(theirs(r, 1, A).line).toBe("Its move 1 runs before yours only if it is before you in this turn's order (unknown); its moves after that run after yours.");
    expect(theirs(r, 3, A).line).toMatch(/^Player 2200002200's moves 1–2 run before your move 3\. Its move 3 runs before yours only if/);
  });
});

describe('moveTiming: lines', () => {
  it('says each opponent in words, by id', () => {
    const r = moveTiming({ moves: [4], players: [{ player: A, relation: 'before' }] });
    expect(theirs(r, 4, A).line).toBe(`Player ${A}'s moves 1–3 run before your move 4; its move 4 on run after it.`);
    const none = moveTiming({ moves: [1], players: [{ player: A, relation: 'after' }] });
    expect(theirs(none, 1, A).line).toBe(`Every move of player ${A} runs after your move 1.`);
    const all = moveTiming({ moves: [1], players: [{ player: A, relation: 'after' }], me: { delayBefore: 1 } });
    expect(theirs(all, 1, A).line).toBe(`Every move of player ${A} runs before your move 1 (your Order Delay).`);
  });
});
