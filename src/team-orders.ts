// Teammates' entered orders and picks (C1, docs/PLAN-TEAMS.md), projected from a decoded LatestGameInfo.
//
// From the client bundle (read 2026-11-14, not live): LatestGameInfo carries, after the standings, a dict
// in-game player id → `warlight.shared.TeammateOrders` { a stamp (int), the orders entered (a list of
// GameOrder, during a turn), the picks entered (a list of territory ids, while distributing) }. The client
// shows a teammate's orders and picks from it, and counts the card plays and discards in it against the
// team's hand. VERIFIED live 2026-11-22 (V5, #435): war.app fills it with a teammate's entered orders before the
// teammate commits, never with mine, and sends it empty when no teammate has entered anything (no value names
// it then: read as unknown). Still UNVERIFIED: the pick list while distributing, and what it holds after a commit.
//
// Field names are minified, so the dict is found by the registered type name of its values, and an order's
// kind by its class name. Within an order, fields are read by kind and read order, as the bundle's readers
// fill them: Deploy (territory, free flag, armies, then the base: player …); AttackTransfer (attack-teammates
// flag, mode byte, by-percent flag, from, Armies, to, then the base); a card play (its own fields, the card
// GUID, the base); Discard (the GUID, the base). Tolerant throughout: absent means unknown, an entry it
// cannot read is listed as unread, nothing throws.

import { specialUnitFrom } from './live.js';
import type { BoardState } from './board.js';
import { cardTypeByName, cardTypeName, normalizeGuid } from './cards.js';
import { playersByInGameId } from './live.js';
import type { Player } from './normalize.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { isInt } from './scalars.js';

const TEAMMATE_ORDERS = 'warlight.shared.TeammateOrders';
const ORDER_PREFIX = 'warlight.shared.GameOrder';
const DEPLOY = 'warlight.shared.GameOrderDeploy';
const ATTACK_TRANSFER = 'warlight.shared.GameOrderAttackTransfer';
const DISCARD = 'warlight.shared.GameOrderDiscard';
const PLAY_CARD = 'warlight.shared.GameOrderPlayCard';
const ARMIES = 'warlight.shared.Armies';
const COMMANDER = 'warlight.shared.Commander';

/** AttackTransfer's mode byte (docs/WEB-PROTOCOL.md "Orders"). */
const MODES: Readonly<Record<number, TeamMove['mode']>> = { 1: 'attack', 2: 'transfer', 3: 'attack-transfer' };

/** Card-play classes whose name is not the card's (the Emergency Blockade card plays as "Abandon"). */
const CARD_CLASS_TYPES: Readonly<Record<string, number>> = { Abandon: 3 };

export interface TeamDeploy {
  territoryId: number;
  armies: number;
}

export interface TeamMove {
  from: number;
  to: number;
  /** Armies, or the percentage when `percent`. */
  armies: number;
  mode: 'attack' | 'transfer' | 'attack-transfer';
  percent?: true;
  attackTeammates?: true;
  /** The mover's commander goes with it. */
  commander?: true;
  /** GUIDs of the mods' units that go with it. */
  units?: string[];
}

export interface TeamCardPlay {
  /** The card instance GUID, when the order carries a readable one. */
  cardId?: string;
  /** The card type id; `null` when the class names none this server knows (e.g. a fogged play). */
  type: number | null;
  name: string;
}

/** The orders one teammate has entered this turn. */
export interface TeamOrders {
  deploys: TeamDeploy[];
  moves: TeamMove[];
  cards: TeamCardPlay[];
  discards: Array<{ cardId?: string }>;
  /** Orders present but not read: their class (short name), or `unknown`. */
  unread: string[];
}

/** One teammate's entry, keyed by in-game id. */
export interface RawTeammateOrders {
  inGameId: number;
  /** `null`: war.app sent no order list (none entered, or not sent: unknown). */
  orders: TeamOrders | null;
  /** Territory ids in priority order; `null`: no pick list sent. */
  picks: number[] | null;
}

/** One teammate's entry at the tool boundary: the player by GameFeed id (the in-game id when unknown). */
export interface TeammateOrders {
  playerId: number;
  orders: TeamOrders | null;
  picks: number[] | null;
}

type Obj = DecodedRecord;
const shortName = (type: unknown) => (typeof type === 'string' ? type.replace(/^warlight\.shared\./, '') : 'unknown');

/** The teammate-orders dict of a decoded LatestGameInfo: the field whose values are TeammateOrders. */
function teammateDict(info: unknown): Array<[unknown, Obj]> | undefined {
  if (!isObj(info)) return undefined;
  for (const v of fields(info)) {
    if (!Array.isArray(v)) continue;
    const pairs = v.filter((e): e is [unknown, unknown] => Array.isArray(e) && e.length === 2);
    if (pairs.some(([, x]) => isObj(x) && x.$type === TEAMMATE_ORDERS)) {
      return pairs.filter((p): p is [unknown, Obj] => isObj(p[1]) && p[1].$type === TEAMMATE_ORDERS);
    }
  }
  return undefined;
}

/**
 * One order as read, kept in its place in the list (my own orders, src/my-orders.ts, need the sequence; a
 * teammate's are grouped by kind). A card play keeps its own fields (those read before its GUID, in read
 * order) for the caller to interpret by class.
 */
export type DecodedOrder =
  | { kind: 'deploy'; territoryId: number; armies: number }
  | ({ kind: 'move' } & TeamMove)
  | {
      kind: 'card';
      /** The class name after `GameOrderPlayCard` (e.g. `Gift`, `Abandon`). */
      cls: string;
      type: number | null;
      name: string;
      cardId?: string;
      /** The card's own fields, before the GUID, in read order. */
      own: unknown[];
    }
  | { kind: 'discard'; cardId?: string };

/** The short class name of a decoded order (`GameOrderDeploy`), `unknown` when it has none. */
export const orderClass = (o: unknown): string => (isObj(o) ? shortName(o.$type) : 'unknown');

/** An Armies record's count, whether my commander rides in it and the mods' units that do (GUIDs); `undefined` when it is not one. */
export function armiesOf(a: unknown): { count: number; commander: boolean; units: string[] } | undefined {
  if (!isObj(a) || a.$type !== ARMIES) return undefined;
  const f = fields(a);
  const numbers = f.filter(isInt);
  if (numbers.length !== 1) return undefined;
  const units = f.find((x): x is unknown[] => Array.isArray(x)) ?? [];
  return {
    count: numbers[0]!,
    commander: units.some((u) => isObj(u) && u.$type === COMMANDER),
    units: units.flatMap((u) => {
      const unit = specialUnitFrom(u);
      return unit?.kind === 'custom' ? [unit.id] : [];
    }),
  };
}

/** Decodes one GameOrder record by class and read order; `undefined` when its shape is not understood. */
export function decodeOrder(o: unknown): DecodedOrder | undefined {
  if (!isObj(o) || typeof o.$type !== 'string' || !o.$type.startsWith(ORDER_PREFIX)) return undefined;
  const type = o.$type;
  const f = fields(o);
  const ints = f.filter(isInt);
  if (type === DEPLOY) {
    if (ints.length < 2) return undefined;
    return { kind: 'deploy', territoryId: ints[0]!, armies: ints[1]! };
  }
  if (type === ATTACK_TRANSFER) {
    // attackTeammates, mode, byPercent, from, Armies, to, then the base (player …).
    const [attackTeammates, mode, percent, from, armies, to] = f;
    const army = armiesOf(armies);
    if (typeof attackTeammates !== 'boolean' || typeof percent !== 'boolean' || !isInt(mode) || !isInt(from) || !isInt(to) || !army) {
      return undefined;
    }
    const m = MODES[mode];
    if (!m) return undefined;
    return {
      kind: 'move',
      from,
      to,
      armies: army.count,
      mode: m,
      ...(percent ? { percent: true as const } : {}),
      ...(attackTeammates ? { attackTeammates: true as const } : {}),
      ...(army.commander ? { commander: true as const } : {}),
      ...(army.units.length ? { units: army.units } : {}),
    };
  }
  const at = f.findIndex((v) => normalizeGuid(v) !== undefined);
  const cardId = at >= 0 ? normalizeGuid(f[at]) : undefined;
  if (type === DISCARD) return { kind: 'discard', ...(cardId !== undefined ? { cardId } : {}) };
  if (type.startsWith(PLAY_CARD)) {
    const cls = type.slice(PLAY_CARD.length);
    const t = CARD_CLASS_TYPES[cls] ?? cardTypeByName(cls) ?? null;
    return {
      kind: 'card',
      cls,
      type: t,
      name: t !== null ? cardTypeName(t) : cls || 'card',
      ...(cardId !== undefined ? { cardId } : {}),
      own: at >= 0 ? f.slice(0, at) : [],
    };
  }
  return undefined;
}

/** Reads one order into `out`; false when its shape is not understood. */
function readOrder(o: Obj, out: TeamOrders): boolean {
  const d = decodeOrder(o);
  if (!d) return false;
  if (d.kind === 'deploy') out.deploys.push({ territoryId: d.territoryId, armies: d.armies });
  else if (d.kind === 'move') {
    const { kind: _kind, ...move } = d;
    out.moves.push(move);
  } else if (d.kind === 'discard') out.discards.push(d.cardId !== undefined ? { cardId: d.cardId } : {});
  else out.cards.push({ ...(d.cardId !== undefined ? { cardId: d.cardId } : {}), type: d.type, name: d.name });
  return true;
}

function ordersOf(list: unknown): TeamOrders | null {
  if (!Array.isArray(list)) return null;
  const out: TeamOrders = { deploys: [], moves: [], cards: [], discards: [], unread: [] };
  for (const o of list) {
    if (o === null) continue;
    if (!isObj(o) || typeof o.$type !== 'string' || !o.$type.startsWith(ORDER_PREFIX) || !readOrder(o, out)) {
      out.unread.push(isObj(o) ? shortName(o.$type) : 'unknown');
    }
  }
  return out;
}

/**
 * Every teammate entry of a decoded LatestGameInfo, by in-game id (ascending). `undefined` when the info
 * carries no teammate orders at all (not a team game, or war.app sent none: unknown). Never throws.
 */
export function readTeammateOrders(info: unknown): Map<number, RawTeammateOrders> | undefined {
  const dict = teammateDict(info);
  if (!dict) return undefined;
  const out = new Map<number, RawTeammateOrders>();
  for (const [key, entry] of dict.filter(([k]) => isInt(k)).sort((a, b) => (a[0] as number) - (b[0] as number))) {
    // The stamp, the orders, the picks, in read order.
    const [, orders, picks] = fields(entry);
    out.set(key as number, {
      inGameId: key as number,
      orders: ordersOf(orders),
      picks: Array.isArray(picks) ? picks.filter(isInt) : null,
    });
  }
  return out;
}

/** {@link readTeammateOrders} keyed by GameFeed id (the in-game id when the player is unknown). */
export function teammateOrdersOf(info: unknown, players: readonly Player[]): TeammateOrders[] | undefined {
  const raw = readTeammateOrders(info);
  if (!raw) return undefined;
  const byInGame = playersByInGameId(players);
  return [...raw.values()].map((r) => ({ playerId: byInGame.get(r.inGameId)?.id ?? r.inGameId, orders: r.orders, picks: r.picks }));
}

/** Why a teammate's orders could not be read (#956). */
export type TeammateOrdersUnavailable = 'ai' | 'out' | 'no-order-list' | 'committed-not-sent' | 'none-entered';

/** One teammate's orders as the tools report them: read, or unavailable with the reason (never left empty, #956). */
export type TeammateOrdersStatus =
  | { player: number; committed: boolean; status: 'read'; orders: TeamOrders }
  | { player: number; committed: boolean; status: 'unavailable'; reason: TeammateOrdersUnavailable; why: string };

const UNAVAILABLE_WHY: Readonly<Record<TeammateOrdersUnavailable, string>> = {
  ai: 'an AI plays this seat: war.app makes its orders when the turn runs, so none are shared beforehand',
  out: 'this teammate is no longer playing, so it enters no orders',
  'no-order-list': "war.app's entry for this teammate carries no order list (its picks only, or nothing)",
  'committed-not-sent':
    'this teammate has committed, but war.app sent none of its orders: whether war.app shares a teammate\'s orders ' +
    'once it commits is UNVERIFIED live (before a commit it does, V5), so they are unknown, not "none"',
  'none-entered':
    'war.app sent no orders for this teammate and it has not committed: it has entered none yet (war.app shares a ' +
    "teammate's entered orders before it commits, V5)",
};

/**
 * Each teammate's entered orders (`entries`, `BoardState.teammateOrders`; `undefined` when war.app sent no
 * teammate orders at all) as read, or unavailable with the reason, in `mates`' order. Pure; never throws.
 */
export function teammateOrdersStatus(entries: readonly TeammateOrders[] | undefined, mates: readonly Player[]): TeammateOrdersStatus[] {
  return mates.map((p) => {
    const committed = p.hasCommittedOrders;
    const entry = entries?.find((e) => e.playerId === p.id);
    if (entry?.orders) return { player: p.id, committed, status: 'read' as const, orders: entry.orders };
    const reason: TeammateOrdersUnavailable =
      p.isAI || p.humanTurnedIntoAI
        ? 'ai'
        : p.state !== undefined && p.state !== 'Playing'
          ? 'out'
          : entry
            ? 'no-order-list'
            : committed
              ? 'committed-not-sent'
              : 'none-entered';
    return { player: p.id, committed, status: 'unavailable' as const, reason, why: UNAVAILABLE_WHY[reason] };
  });
}

/**
 * `board` with my teammates' entered orders (`BoardState.teammateOrders`, by GameFeed id, my own entry left
 * out) when the decoded LatestGameInfo carries a teammate-orders dict; the board unchanged otherwise (a 1v1 or
 * FFA board, or war.app sent none: unknown), so no key is added. Never throws.
 */
export function withTeammateOrders(board: BoardState, info: unknown, me: Player, players: readonly Player[]): BoardState {
  const entries = teammateOrdersOf(info, players)?.filter((e) => e.playerId !== me.id);
  return entries ? { ...board, teammateOrders: entries } : board;
}
