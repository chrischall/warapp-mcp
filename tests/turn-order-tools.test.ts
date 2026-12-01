// #693: the turn order read from the decision log the server keeps (synthetic ids, a temp data dir; no request).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordSeenTurn } from '../src/decision-log.js';
import type { Game } from '../src/normalize.js';
import type { SeenOrder } from '../src/turn-orders.js';
import { orderFacts, turnOrderFor } from '../src/tools/turn-order.js';

const ME = 1100001100;
const A = 2200002200;
const B = 3300003300;

const mv = (player: number): SeenOrder => ({ player, kind: 'move', from: 1, to: 2, armies: 3, mode: 'attack-transfer' });

const game = (o: Partial<Game> = {}): Game =>
  ({
    id: 555,
    state: 'Playing',
    numberOfTurns: 8,
    settings: { moveOrder: 'Cycle' },
    players: [ME, A, B].map((id) => ({ id, name: `p${id}`, state: 'Playing', isAI: false, humanTurnedIntoAI: false, hasCommittedOrders: false })),
    ...o,
  }) as unknown as Game;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'turn-order-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('turnOrderFor', () => {
  it('reads the kept turns and projects this turn and the next five', async () => {
    await recordSeenTurn(dir, 555, ME, { turn: 8, orders: [mv(A), mv(ME), mv(B)] });
    await recordSeenTurn(dir, 555, ME, { turn: 6, orders: [mv(B), mv(ME), mv(A)] });
    const r = (await turnOrderFor({ dataDir: dir, game: game(), me: ME }))!;
    expect(r.perOpponent).toEqual([
      { player: A, thisTurn: 'after', basis: 'orders', fromTurn: 8 },
      { player: B, thisTurn: 'after', basis: 'orders', fromTurn: 6 },
    ]);
    expect(r.firstMover).toEqual({ who: 'me', turn: 9, basis: 'orders' });
    expect(r.turns.filter((t) => t.status === 'projected').map((t) => t.turn)).toEqual([9, 10, 11, 12, 13, 14]);
    expect(r.turns.find((t) => t.turn === 10)).toMatchObject({ beforeMe: [A, B], afterMe: [] });
    expect(r.note).toMatch(/forward and backward/);
  });

  it("takes the live board's last turn, MoveOrder included, over nothing kept", async () => {
    const info = {
      $type: 'warlight.shared.LatestGameInfo',
      t: { $type: 'warlight.shared.GameTurn', mo: [22, 11, 33], ac: [], vh: 7, d: 'x' },
    };
    // In-game ids are the GameFeed id less two digits each end.
    const r = (await turnOrderFor({ dataDir: dir, game: game(), me: ME, info }))!;
    expect(r.turns.find((t) => t.turn === 8)).toMatchObject({ status: 'known', basis: 'move-order' });
    expect(r.turns.find((t) => t.turn === 9)).toMatchObject({ status: 'projected', order: [B, ME, A] });
  });

  it('is undefined while the game is not played, my seat is out, or there is no data dir', async () => {
    expect(await turnOrderFor({ dataDir: undefined, game: game(), me: ME })).toBeUndefined();
    expect(await turnOrderFor({ dataDir: dir, game: game({ state: 'Finished' }), me: ME })).toBeUndefined();
    const out = game();
    out.players[0]!.state = 'Eliminated';
    expect(await turnOrderFor({ dataDir: dir, game: out, me: ME })).toBeUndefined();
  });

  it('reads nothing from a turn where fewer of my moves ran than I sent', () => {
    const log = { turns: { '7': { seen: { orders: [mv(A), mv(ME)] }, sent: { deploys: [], moves: [{}, {}] } } } } as never;
    expect(orderFacts(log, ME)).toEqual([]);
  });
});
