// The turn just resolved, as this player saw it (#570): every visible order of every player in the
// LatestGameInfo's `warlight.shared.GameTurn` (docs/WEB-PROTOCOL.md "The last turn's orders", VERIFIED live
// 2026-11-22: { a null, the order list, int32 turn 0-based, a date }; the list held every player's visible
// deploys and moves, card plays and other turn events). Each order is read by `decodeOrder` (the same reader as
// my own and my teammates' entered orders, src/team-orders.ts) and its player is the last integer field of the
// order record, the base's player in-game id — the position #427 read for Reinforcement plays (verified); for
// deploys and moves it follows the bundle's base reader (UNVERIFIED live). A card play keeps its card name only
// (its own fields hold in-game ids not mapped here); any other order kind (a card received, an active card worn
// off, …) is kept by its class name only. Attack results (the `…Result` records) are not decoded: what an attack
// achieved shows on the next board. Ids and counts only, never a name. Pure; tolerant: nothing throws.
// #693: the GameTurn's first field is its MoveOrder (the bundle's reader: an optional list of int32 in-game player ids
// in the order they moved, then the orders, the turn number and the time). Live it has been null on every read so far
// (Cycle games, where war.app leaves the cycle for players to deduce); when it is sent it is kept as `moveOrder`.
// A move's result is read for one figure only, the armies it actually moved (`actual`): an order that could not run
// moved 0 and is still listed, beside the player's next order that ran in its slot.
import { playersByInGameId } from './live.js';
import type { Player } from './normalize.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { armiesOf, decodeOrder, orderClass } from './team-orders.js';
import { cardTargetsOf } from './my-orders.js';
import { isInt } from './scalars.js';

/** Orders kept per turn at most (a mega game can show hundreds); the rest are counted. */
export const MAX_SEEN_ORDERS = 3000;

const GAME_TURN = /\.GameTurn$/;

/** One visible order of the resolved turn, ids and counts only. */
export interface SeenOrder {
  /** The player's GameFeed id; `null` when no seat matches (or none was read). */
  player: number | null;
  kind: 'deploy' | 'move' | 'card' | 'discard' | 'other';
  territoryId?: number;
  armies?: number;
  from?: number;
  to?: number;
  mode?: 'attack' | 'transfer' | 'attack-transfer';
  percent?: true;
  commander?: true;
  /** A card play: the card's name. */
  card?: string;
  /**
   * A card play's targets (data audit 2026-12-01), as `warapp_get_my_orders` reads them: a territory (`target`), a bonus,
   * a player (GameFeed id), Gift's territory and player, Diplomacy's players, Airlift's from, to and armies. Absent when
   * they did not read (or name a player not in the game).
   */
  targets?: Record<string, unknown>;
  /** Any other order: its class name (e.g. `GameOrderReceiveCard`). */
  cls?: string;
  /**
   * A move: the armies it actually moved, from its result (`ActualArmies`), when the result carries them. 0: the order
   * could not run (nothing left on its source) and the player's next order ran in its slot (finished games' histories, 2026-12-01).
   */
  actual?: number;
  /**
   * A move's result (data audit 2026-12-01; the bundle's GameOrderAttackTransferResult, read order: ActualArmies,
   * AttackingArmiesKilled, an optional damage dict, DefendingArmiesKilled, an optional luck figure, IsAttack,
   * IsSuccessful): whether it attacked, whether it succeeded (captured, or a transfer ran), and the attackers and
   * defenders killed. Absent when the result did not read. Decision logs kept by 0.45.0 and earlier hold it misread:
   * never an attack, and the two killed figures swapped (#860). UNVERIFIED live.
   */
  result?: { attack: boolean; success: boolean; killed: [attackers: number, defenders: number] };
}

export interface SeenTurn {
  /** The turn played (1-based). */
  turn: number;
  orders: SeenOrder[];
  /** Orders past {@link MAX_SEEN_ORDERS}, not kept. */
  omitted?: number;
  /** #693: the turn's move order as war.app sent it (GameFeed ids, first mover first); absent when not sent. */
  moveOrder?: number[];
}


const ATTACK_RESULT = /\.GameOrderAttackTransferResult$/;

/**
 * The armies a move actually moved: its result record (the base order's optional result, after the player) read by
 * the bundle's reader as ActualArmies, AttackingArmiesKilled, …, each an `Armies` — the first is ActualArmies.
 * `undefined` without a result or its armies. In a finished game's GameFeed history the same field is
 * `result.armies`, "0" on the orders that moved nothing.
 */
function actualArmies(o: DecodedRecord): number | undefined {
  const result = fields(o).find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && ATTACK_RESULT.test(v.$type));
  if (!result) return undefined;
  const first = fields(result).find((v) => armiesOf(v) !== undefined);
  return first === undefined ? undefined : armiesOf(first)!.count;
}

/** A move's result: attack and success flags, attackers and defenders killed; `undefined` when it does not read. */
function resultOf(o: DecodedRecord): SeenOrder['result'] {
  const result = fields(o).find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && ATTACK_RESULT.test(v.$type));
  if (!result) return undefined;
  const own = fields(result);
  const counts = own.map((v) => armiesOf(v)).filter((a) => a !== undefined);
  // The last two: the client's constructor puts a flag of its own ahead of the fields it reads (#860).
  const flags = own.filter((v): v is boolean => typeof v === 'boolean').slice(-2);
  if (counts.length < 3 || flags.length < 2) return undefined;
  return { attack: flags[0]!, success: flags[1]!, killed: [counts[1]!.count, counts[2]!.count] };
}

/** One decoded order as a {@link SeenOrder}, its player mapped to a GameFeed id by `byInGame`. Pure. */
export function seenOrderOf(o: DecodedRecord, byInGame: ReadonlyMap<number, Pick<Player, 'id'>>): SeenOrder {
  const inGame = fields(o).filter(isInt).at(-1);
  const player = inGame !== undefined && byInGame.has(inGame) ? byInGame.get(inGame)!.id : null;
  const d = decodeOrder(o);
  if (!d) return { player, kind: 'other', cls: orderClass(o) };
  if (d.kind === 'deploy') return { player, kind: 'deploy', territoryId: d.territoryId, armies: d.armies };
  if (d.kind === 'move')
    return {
      player,
      kind: 'move',
      from: d.from,
      to: d.to,
      armies: d.armies,
      mode: d.mode,
      ...(d.percent ? { percent: true as const } : {}),
      ...(d.commander ? { commander: true as const } : {}),
      ...((n) => (n === undefined ? {} : { actual: n }))(actualArmies(o)),
      ...((r) => (r ? { result: r } : {}))(resultOf(o)),
    };
  if (d.kind === 'card') {
    const t = cardTargetsOf(d, (n) => (n === 0 ? 0 : byInGame.get(n)?.id));
    return { player, kind: 'card', card: d.name, ...(t.fields && t.missingPlayer === undefined && Object.keys(t.fields).length ? { targets: t.fields } : {}) };
  }
  return { player, kind: 'discard' };
}

/** The resolved turn in a decoded LatestGameInfo, its players mapped to GameFeed ids; `undefined` without one. */
export function readSeenTurn(info: unknown, players: readonly Player[]): SeenTurn | undefined {
  if (!isObj(info)) return undefined;
  const turn = fields(info).find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && GAME_TURN.test(v.$type));
  if (!turn) return undefined;
  const own = fields(turn);
  const ints = own.filter(isInt);
  // The order list is the last list; a list before it is the MoveOrder (#693).
  const lists = own.filter((v): v is unknown[] => Array.isArray(v));
  const list = lists.at(-1);
  if (ints.length !== 1 || !list) return undefined;
  const byInGame = playersByInGameId(players);
  const order = lists.length === 2 ? lists[0]! : undefined;
  const moveOrder =
    order && order.length > 0 && order.every((v) => isInt(v) && byInGame.has(v)) ? order.map((v) => byInGame.get(v as number)!.id) : undefined;
  const orders: SeenOrder[] = [];
  let omitted = 0;
  for (const o of list) {
    if (!isObj(o)) continue;
    if (orders.length >= MAX_SEEN_ORDERS) {
      omitted++;
      continue;
    }
    orders.push(seenOrderOf(o, byInGame));
  }
  return { turn: ints[0]! + 1, orders, ...(omitted ? { omitted } : {}), ...(moveOrder ? { moveOrder } : {}) };
}
