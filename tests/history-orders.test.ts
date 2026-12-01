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

describe('withHistoryOrders (#568): the end-of-game pass reads every turn I gave orders on', async () => {
  const { withHistoryOrders } = await import('../src/tools/end-of-game.js');
  it('keeps the cache, adds the history where the cache has nothing, and never invents a turn without orders', () => {
    const cached = new Map([[12, { deploys: [{ territoryId: 1, armies: 5 }], moves: [] }]]);
    const hist = new Map([
      [3, { deploys: [{ territoryId: 2, armies: 4 }], moves: [] }],
      [4, { deploys: [], moves: [] }],
      [12, { deploys: [{ territoryId: 9, armies: 9 }], moves: [] }],
    ]);
    const got = withHistoryOrders(cached, hist);
    expect([...got.keys()]).toEqual([3, 12]);
    expect(got.get(12)).toEqual(cached.get(12));
  });
});

describe('#698: my attacks as they ran, beside the plan\'s win chance', async () => {
  const { historyAttacksOf } = await import('../src/analysis/history-orders.js');
  const { attackOutcomes, chanceBand } = await import('../src/analysis/decision-truth.js');
  const res = (armies: number, isAttack: boolean, ok: boolean) => ({ isAttack: isAttack ? 'True' : 'False', isSuccessful: ok ? 'True' : 'False', armies: String(armies) });
  const history = {
    turn4: {
      orders: [
        move(123456, 1, 2, 6, { result: res(6, true, true) }), // planned 0.9: captured
        move(123456, 1, 3, 4, { result: res(4, true, false) }), // planned 0.6: failed
        move(123456, 1, 5, 3, { result: res(0, true, false) }), // planned: never ran (source emptied)
        move(123456, 1, 6, 2, { result: res(2, false, true) }), // a transfer, not planned: left out
        move(123456, 7, 8, 5, { result: res(5, true, true) }), // an attack not planned (by hand)
        move(765432, 9, 1, 5, { result: res(5, true, false) }), // not mine
      ],
    },
    turn2: { orders: [move(123456, 1, 2, 1, { result: res(1, true, false) }), move(123456, 1, 2, 1, { result: 'x' })] }, // the second's result does not read: left out
  };
  it('reads results and joins them to the plan by from → to', () => {
    const all = historyAttacksOf(history, players, ANN);
    expect([...all.keys()]).toEqual([3, 5]);
    expect(all.get(3)).toHaveLength(1);
    const ran = all.get(5)!;
    expect(ran).toHaveLength(5);
    const got = attackOutcomes(ran, [
      { from: 1, to: 2, winChance: 0.9 },
      { from: 1, to: 3, winChance: 0.6 },
      { from: 1, to: 5, winChance: 1 },
    ]);
    expect(got.map((a) => [a.to, a.winChance, a.actual, a.captured])).toEqual([
      [2, 0.9, 6, true],
      [3, 0.6, 4, false],
      [5, 1, 0, false],
      [8, null, 5, true],
    ]);
    expect([0.3, 0.5, 0.7, 0.95, 1].map(chanceBand)).toEqual(['under-50', '50-70', '70-90', '90-99', 'certain']);
  });
});

describe('attacksBetween (data audit 2026-12-01): truce outcomes from the whole history', async () => {
  const { attacksBetween } = await import('../src/analysis/history-orders.js');
  const owned = (who: Record<number, number>) => ({
    source: 'gamefeed' as const,
    verified: false,
    territories: Object.entries(who).map(([t, p]) => ({ territoryId: Number(t), owner: { kind: 'player' as const, playerId: p }, armies: 3 })),
  });
  const res = (isAttack: boolean) => ({ isAttack: isAttack ? 'True' : 'False', isSuccessful: 'False', armies: '3' });
  const history = {
    turn3: { orders: [move(765432, 2, 1, 3, { result: res(true) }), move(123456, 1, 2, 3, { result: res(true) })] },
    turn4: { orders: [move(765432, 2, 1, 3, { result: res(false) })] }, // a transfer: no attack
    turn6: { orders: [move(765432, 2, 1, 3, { result: res(true) }), move(123456, 1, 2, 3, { result: res(true) })] }, // past the truce
  };
  it('lists the turns each side attacked the other within the turns given, holders from the turn\'s board', () => {
    const boards = new Map([3, 4, 5, 6].map((n) => [n, owned({ 1: ANN, 2: BOB })]));
    expect(attacksBetween(history, players, boards, ANN, BOB, 2, 5)).toEqual({ aOnB: [4], bOnA: [4] });
    expect(attacksBetween(history, players, boards, ANN, BOB, 1, 9)).toEqual({ aOnB: [4, 7], bOnA: [4, 7] });
    expect(attacksBetween('x', players, boards, ANN, BOB, 1, 9)).toEqual({ aOnB: [], bOnA: [] });
  });
});
