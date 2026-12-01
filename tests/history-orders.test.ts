// #568: my own orders per turn, read from a finished game's GameFeed history (the cached board's `orders`).
import { describe, expect, it } from 'vitest';
import { historyOrdersOf } from '../src/analysis/history-orders.js';
import { finishedRecordOf, historyOfRecord } from '../src/finished-store.js';
import type { BoardState } from '../src/board.js';

const ANN = 4412345677; // in-game 123456
const BOB = 7176543229; // in-game 765432
const players = [{ id: ANN }, { id: BOB }];
const move = (player: number, from: number, to: number, n: number, extra: Record<string, unknown> = {}) => ({
  type: 'GameOrderAttackTransfer',
  playerID: player,
  from: String(from),
  to: String(to),
  attackTransfer: 'AttackTransfer',
  attackTeammates: false,
  byPercent: false,
  numArmies: String(n),
  result: { isAttack: 'True', isSuccessful: 'True', armies: String(n), attackingArmiesKilled: '1', defendingArmiesKilled: '1' },
  ...extra,
});

describe('historyOrdersOf (#568)', () => {
  it("reads my deploys and moves per turn played (`turn<N>` is turn N + 1), by in-game id, as the cache keeps them", () => {
    const history = {
      standing0: [],
      turn0: {
        orders: [
          { type: 'GameOrderDeploy', playerID: 123456, armies: '4', deployOn: '24' },
          { type: 'GameOrderDeploy', playerID: 765432, armies: '5', deployOn: '3' },
          move(123456, 24, 46, 7),
          move(765432, 3, 4, 3),
          move(123456, 24, 41, 50, { byPercent: true }), // a percentage: its count is no army count
          move(123456, 24, 42, 3, { attackTransfer: 'Transfer' }), // Transfer Only may not run
          { type: 'GameOrderReceiveCard', playerID: 123456, cardsMadeWhole: [] },
        ],
      },
      standing1: [],
      turn1: { date: 'x', orders: [{ type: 'GameOrderStateTransition', playerID: 765432, newState: 'Booted' }] },
    };
    const got = historyOrdersOf(history, players, ANN);
    expect([...got.keys()]).toEqual([1, 2]);
    expect(got.get(1)).toEqual({ deploys: [{ territoryId: 24, armies: 4 }], moves: [{ from: 24, to: 46, armies: 7 }] });
    // A turn with no order of mine is known: I sent nothing.
    expect(got.get(2)).toEqual({ deploys: [], moves: [] });
    expect(historyOrdersOf({ history }, players, BOB).get(1)).toEqual({ deploys: [{ territoryId: 3, armies: 5 }], moves: [{ from: 3, to: 4, armies: 3 }] });
  });

  it('reads GameFeed ids too, skips what does not read, and never throws', () => {
    const history = { turn3: { orders: [null, 5, { type: 'GameOrderDeploy', playerID: ANN, armies: '2', deployOn: '9' }, { type: 'GameOrderDeploy', playerID: ANN }] } };
    expect(historyOrdersOf(history, players, ANN).get(4)).toEqual({ deploys: [{ territoryId: 9, armies: 2 }], moves: [] });
    expect(historyOrdersOf('nope', players, ANN).size).toBe(0);
    expect(historyOrdersOf(null, players, ANN).size).toBe(0);
  });
});

describe('the finished record keeps my orders beside its boards (#568)', () => {
  const board = (n: number): BoardState => ({ source: 'gamefeed', verified: true, territories: [{ territoryId: 1, owner: { kind: 'player', playerId: ANN }, armies: n }] });
  it('stores the turns whose starting board it keeps, and gives them back with the history', () => {
    const orders = new Map([
      [1, { deploys: [{ territoryId: 1, armies: 5 }], moves: [{ from: 1, to: 2, armies: 3 }] }],
      [2, { deploys: [], moves: [] }],
      [9, { deploys: [{ territoryId: 1, armies: 1 }], moves: [] }], // board 8 not kept: left out
    ]);
    const rec = finishedRecordOf({
      salt: 's',
      me: ANN,
      status: 'captured',
      game: { players: [{ id: ANN, name: 'a', isAI: false, state: 'Won' }, { id: BOB, name: 'b', isAI: false, state: 'Eliminated' }] } as never,
      boards: [0, 1].map((turn) => ({ turn, board: board(turn + 1) })),
      myOrders: orders,
    });
    expect(rec.myOrders).toEqual([
      { turn: 1, d: [[1, 5]], m: [[1, 2, 3]] },
      { turn: 2, d: [], m: [] },
    ]);
    const h = historyOfRecord(rec, 's', [ANN, BOB]);
    if (typeof h === 'string') throw new Error(h);
    expect([...h.orders!]).toEqual([...orders].filter(([t]) => t !== 9));
    // A record kept before it has none: unknown, never "none sent".
    expect(historyOfRecord({ ...rec, myOrders: undefined }, 's', [ANN, BOB]) as { orders?: unknown }).not.toHaveProperty('orders');
  });
});
