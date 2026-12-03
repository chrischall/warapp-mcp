// #791 item 7: warapp_move_order — where each of my moves falls against the other players' (synthetic ids; the decision
// log seeded in a temp data dir; GameFeed stubbed; no request to war.app's web client).
import { afterEach, describe, expect, it } from 'vitest';
import { recordSeenTurn } from '../src/decision-log.js';
import { writeFirstMover } from '../src/move-order.js';
import type { SeenOrder } from '../src/turn-orders.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ME = 3312345644;
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` };
const A = 7176543229;
const B = 5512121233;

const mv = (player: number): SeenOrder => ({ player, kind: 'move', from: 1, to: 2, armies: 3, mode: 'attack-transfer' });

/** The lobby fixture as a game in play on turn 9 (8 completed), with `seats` players. */
function playing(o: { seats?: number; moveOrder?: string; state?: string } = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).slice(0, o.seats ?? 3).map((p, i) => ({ ...p, id: String([ME, A, B][i]) }));
  return {
    ...f,
    state: o.state ?? 'Playing',
    numberOfTurns: '8',
    players,
    settings: { ...(f.settings as Record<string, unknown>), MoveOrder: o.moveOrder ?? 'Cycle' },
  };
}

type Out = {
  turn: number;
  me: number;
  approximate: boolean;
  basis: Array<{ player: number; relation: string | null; source: string; verified: boolean }>;
  moves: Array<{ move: number; round: number | null; slot: unknown; players: Array<{ player: number; theirMovesBefore: unknown; line: string }> }>;
  notes: string[];
};

describe('warapp_move_order', () => {
  it('projects each opponent from the turns kept and places my moves against theirs, one GameFeed read without the map', async () => {
    h = await liveHarness({ feed: [playing()] });
    // Turn 8: A moved before me, B after (round 1). Turn 9 reverses it: A after me, B before me.
    await recordSeenTurn(h.dataDir, GAME, ME, { turn: 8, orders: [mv(A), mv(ME), mv(B)] });
    await recordSeenTurn(h.dataDir, GAME, ME, { turn: 6, orders: [mv(B), mv(ME), mv(A)] });
    const p = payload<Out>(await h.call('warapp_move_order', { game_id: GAME, moves: [1, 4] }));
    expect(p.turn).toBe(9);
    expect(p.me).toBe(ME);
    expect(p.approximate).toBe(false);
    expect(p.basis).toEqual([
      expect.objectContaining({ player: A, relation: 'after', source: 'projected', verified: true }),
      expect.objectContaining({ player: B, relation: 'after', source: 'projected', verified: true }),
    ]);
    const m4 = p.moves.find((m) => m.move === 4)!;
    expect(m4.players.find((x) => x.player === A)!.theirMovesBefore).toBe(4);
    expect(p.moves[0]!.slot).toEqual({ position: 1, of: 3 });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.url).toContain('GetMap=false');
    expect(h.exchanges).toHaveLength(0);
    expect(p.notes.join(' ')).toMatch(/verified live/i);
  });

  it('takes a given move order over the kept turns', async () => {
    h = await liveHarness({ feed: [playing()], pages: SIGNED_IN });
    const p = payload<Out>(await h.call('warapp_move_order', { game_id: GAME, moves: [1], move_order: [B, ME, A] }));
    expect(p.basis).toEqual([
      expect.objectContaining({ player: A, relation: 'after', source: 'given' }),
      expect.objectContaining({ player: B, relation: 'before', source: 'given' }),
    ]);
    expect(p.moves[0]!.players.find((x) => x.player === B)!.theirMovesBefore).toBe(1);
  });

  it('#793: with `players`, lists only those but places my move among every opponent still playing', async () => {
    h = await liveHarness({ feed: [playing()], pages: SIGNED_IN });
    const p = payload<Out>(await h.call('warapp_move_order', { game_id: GAME, moves: [1, 2], move_order: [B, ME, A], players: [A] }));
    expect(p.basis.map((b) => b.player)).toEqual([A]);
    expect(p.moves[0]!.players.map((x) => x.player)).toEqual([A]);
    // B moves before me in round 1 (second of three), after me in round 2 (first of three), whatever the filter.
    expect(p.moves[0]!.slot).toEqual({ position: 2, of: 3 });
    expect(p.moves[1]!.slot).toEqual({ position: 2, of: 3 });
    // The other filter: A first, me second whichever player is listed.
    const q = payload<Out>(await h.call('warapp_move_order', { game_id: GAME, moves: [1], move_order: [A, ME, B], players: [B] }));
    expect(q.moves[0]!.slot).toEqual({ position: 2, of: 3 });
  });

  it('applies card plays and says the card rule is the client help text, not verified live', async () => {
    h = await liveHarness({ feed: [playing()], pages: SIGNED_IN });
    const p = payload<Out>(
      await h.call('warapp_move_order', {
        game_id: GAME,
        moves: [1, 2],
        move_order: [ME, A, B],
        cards: [{ card: 'Order Delay', before: 2 }, { player: B, card: 'Order Priority' }],
      }),
    );
    expect(p.approximate).toBe(true);
    const [m1, m2] = p.moves;
    expect(m1!.players.find((x) => x.player === B)!.theirMovesBefore).toBe(1);
    expect(m2!.players.find((x) => x.player === A)!.theirMovesBefore).toBe('all');
    expect(m2!.round).toBeNull();
    expect(p.notes.join(' ')).toMatch(/help text.*not verified live/i);
  });

  it('under Random says the order is drawn afresh, every relation unknown', async () => {
    h = await liveHarness({ feed: [playing({ moveOrder: 'Random' })] });
    await recordSeenTurn(h.dataDir, GAME, ME, { turn: 8, orders: [mv(A), mv(ME), mv(B)] });
    const p = payload<Out>(await h.call('warapp_move_order', { game_id: GAME }));
    expect(p.basis.every((b) => b.relation === null)).toBe(true);
    expect(p.moves.map((m) => m.move)).toEqual([1, 2, 3, 4, 5]);
    expect(p.notes.join(' ')).toMatch(/Random/);
  });

  it('in a two-player game reads the kept first mover (#127), saying its source', async () => {
    h = await liveHarness({ feed: [playing({ seats: 2 })] });
    await recordSeenTurn(h.dataDir, GAME, ME, { turn: 3, orders: [] });
    await writeFirstMover(h.dataDir, GAME, ME, { turn: 8, firstMover: 'opponent', source: 'explicit' });
    const p = payload<Out>(await h.call('warapp_move_order', { game_id: GAME, moves: [1] }));
    expect(p.basis).toEqual([expect.objectContaining({ player: A, relation: 'after', source: 'first-mover:explicit', verified: true })]);
  });

  it('refuses a game not in play, a player not in it, and a move order without me', async () => {
    h = await liveHarness({ feed: [playing({ state: 'Finished' })], pages: SIGNED_IN });
    let res = await h.call('warapp_move_order', { game_id: GAME, move_order: [ME, A, B] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not being played/);
    await h.harness.close();
    h = await liveHarness({ feed: [playing()], pages: SIGNED_IN });
    res = await h.call('warapp_move_order', { game_id: GAME, move_order: [ME, A, B], cards: [{ player: 4242, card: 'Order Priority' }] });
    expect(textOf(res)).toMatch(/4242/);
    res = await h.call('warapp_move_order', { game_id: GAME, move_order: [A, B] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/move_order/);
  });
});
