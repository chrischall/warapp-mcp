// #1079: an opponent's deploy orders in view on a resolved turn, added up, with the armies of a Reinforcement card it
// played (or may have played out of sight) taken off: what its income paid for at least. Synthetic ids only.
import { describe, expect, it } from 'vitest';
import type { TurnBoard } from '../src/analysis/opponents.js';
import type { GameSettings, Player } from '../src/normalize.js';
import { loggedSeenDeploys, seenDeploysOf, withLastTurn, withSeenDeploys } from '../src/seen-deploys.js';
import type { SeenOrder } from '../src/turn-orders.js';

const A = 111;
const B = 222;
const deploy = (player: number | null, armies: number, territoryId = 1): SeenOrder => ({ player, kind: 'deploy', territoryId, armies });
const play = (player: number, card = 'Reinforcement'): SeenOrder => ({ player, kind: 'card', card });

const settings = (raw: Record<string, unknown> = {}, cards: string[] = []): GameSettings => ({ cards, raw }) as unknown as GameSettings;
/** A Reinforcement card of 3 pieces worth 12, one piece a turn: a first card after three capturing turns. */
const CARD = { NumPieces: 3, InitialPieces: 0, MinimumPiecesPerTurn: 1, Weight: 1, FixedArmies: 12, Mode: 0 };
const cards = (over: Record<string, unknown> = {}, card: Record<string, unknown> = {}) =>
  settings({ NumberOfCardsToReceiveEachTurn: 1, MaxCardsHold: 3, CardPlayingsFogged: false, ReinforcementCard: { ...CARD, ...card }, ...over }, ['Reinforcement']);
const solo = [{ team: null }, { team: null }];
const of = (orders: SeenOrder[], s: GameSettings | undefined, turn = 9, players: { team?: number | null }[] = solo) => seenDeploysOf(orders, { settings: s, players }, turn);

describe('seenDeploysOf (#1079)', () => {
  it("adds up each player's deploys in view, and nothing else", () => {
    const orders = [deploy(A, 40), deploy(B, 7), deploy(A, 26, 2), { player: A, kind: 'move', from: 1, to: 2, armies: 90 } as SeenOrder, deploy(null, 500)];
    expect(of(orders, settings())).toEqual([
      { playerId: A, armies: 66, card: 0, plays: 0 },
      { playerId: B, armies: 7, card: 0, plays: 0 },
    ]);
  });
  it('gives no row to a player with no deploy in view', () => {
    expect(of([play(A)], cards())).toEqual([]);
    expect(of([deploy(A, 0)], settings())).toEqual([]);
  });
  it('takes off the armies of each Reinforcement card seen played, and of no other card', () => {
    expect(of([deploy(A, 66), play(A), play(A, 'Bomb'), play(B)], cards())).toEqual([{ playerId: A, armies: 66, card: 12, plays: 1 }]);
    expect(of([deploy(A, 66), play(A), play(A)], cards())[0]).toMatchObject({ card: 24, plays: 2 });
  });
  it('takes nothing off when every card play shows and none was seen', () => {
    expect(of([deploy(A, 66)], cards())).toEqual([{ playerId: A, armies: 66, card: 0, plays: 0 }]);
  });
  it('allows for one card where a play may be hidden and a card may be in hand', () => {
    const hidden = { playerId: A, armies: 66, card: 12, plays: 0, hidden: true };
    expect(of([deploy(A, 66)], cards({ CardPlayingsFogged: true }))).toEqual([hidden]);
    expect(of([deploy(A, 66)], cards({ CardPlayingsFogged: undefined }))).toEqual([hidden]);
  });
  it('allows for none before a first card can be in hand, but in a team game (a shared hand) always', () => {
    const s = cards({ CardPlayingsFogged: true });
    expect(of([deploy(A, 66)], s, 3)).toEqual([{ playerId: A, armies: 66, card: 0, plays: 0 }]);
    expect(of([deploy(A, 66)], s, 3, [{ team: 0 }, { team: 1 }])[0]).toMatchObject({ card: 12, hidden: true });
  });
  it('allows for one when the pieces a turn are not stated', () => {
    expect(of([deploy(A, 66)], cards({ CardPlayingsFogged: true, NumberOfCardsToReceiveEachTurn: undefined }), 2)[0]).toMatchObject({ card: 12, hidden: true });
  });
  it('takes off the most a progressive card can be worth: the percentage of every territory on the map, or of the turns played', () => {
    const map = { territories: Array.from({ length: 101 }) };
    const on = (card: Record<string, unknown>, orders: SeenOrder[], turn = 9) =>
      seenDeploysOf(orders, { settings: cards({}, { FixedArmies: undefined, ProgressivePercentage: 0.1, ...card }), players: solo, map }, turn);
    expect(on({ Mode: 1 }, [deploy(A, 66), play(A)])).toEqual([{ playerId: A, armies: 66, card: 11, plays: 1, upTo: true }]);
    expect(on({ Mode: 1 }, [deploy(A, 66), play(A), play(A)])[0]).toMatchObject({ card: 22, plays: 2 });
    expect(on({ Mode: 2, ProgressivePercentage: 1.5 }, [deploy(A, 66), play(A)])).toEqual([{ playerId: A, armies: 66, card: 12, plays: 1, upTo: true }]);
    // No card to take off: no bound to name.
    expect(on({ Mode: 1 }, [deploy(B, 5)])).toEqual([{ playerId: B, armies: 5, card: 0, plays: 0 }]);
  });
  it('reads nothing for a player whose card armies cannot be bounded', () => {
    // By territories with no map; a card that states no percentage.
    expect(of([deploy(A, 66), play(A), deploy(B, 5)], cards({}, { Mode: 1, ProgressivePercentage: 0.1 }))).toEqual([{ playerId: B, armies: 5, card: 0, plays: 0 }]);
    expect(of([deploy(A, 66)], cards({ CardPlayingsFogged: true }, { Mode: 1 }))).toEqual([]);
  });
  it('reads nothing in a commerce game, whatever an army costs: gold saved on earlier turns may have paid', () => {
    const commerce = (armyCostMultiplier: number) => ({ ...settings(), commerce: true, commerceRules: { armyCostMultiplier } }) as GameSettings;
    expect(of([deploy(A, 9)], commerce(0))).toEqual([]);
    expect(of([deploy(A, 9)], commerce(20))).toEqual([]);
  });
  it('reads nothing without the settings: a card cannot be ruled out', () => {
    expect(of([deploy(A, 66)], undefined)).toEqual([]);
  });
});

const tb = (turn: number): TurnBoard => ({ turn, board: { territories: [] } }) as unknown as TurnBoard;
const row = (armies: number) => [{ playerId: A, armies, card: 0, plays: 0 }];

describe('the figures on my boards (#1079)', () => {
  it('withSeenDeploys puts each turn its own, and leaves a turn with none as it was', () => {
    const boards = [tb(3), tb(4)];
    const out = withSeenDeploys(boards, new Map([[4, row(9)], [7, row(1)]]));
    expect(out[0]).toBe(boards[0]);
    expect(out[1]).toEqual({ ...boards[1], seenDeploys: row(9) });
    expect(boards[1]).not.toHaveProperty('seenDeploys');
  });
  it('loggedSeenDeploys reads every turn the decision log kept orders for', () => {
    const log = { turns: { '3': { seen: { orders: [deploy(A, 9)] } }, '4': {}, '5': { seen: { orders: [] } } } };
    expect(loggedSeenDeploys(log as never, { settings: settings(), players: solo })).toEqual(new Map([[3, row(9)]]));
    expect(loggedSeenDeploys(undefined, { settings: settings(), players: solo })).toEqual(new Map());
  });
  it('withLastTurn leaves the boards alone when the reply shows no resolved turn', () => {
    const boards = [tb(3)];
    const game = { settings: settings(), players: [] as Player[] };
    expect(withLastTurn(boards, undefined, game, 4)).toBe(boards);
    expect(withLastTurn(boards, {}, game, null)).toBe(boards);
  });
});
