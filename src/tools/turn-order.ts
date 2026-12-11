// #693: the turn order for a game, from this server's decision log (the visible orders of each resolved turn it kept,
// #570) and, when given, the live board's own last turn — no request of its own. Pure model: src/analysis/turn-order.ts.
import { ordersMoves } from '../analysis/static-seats.js';
import { factOfTurn, readTurnOrder, type OrderFact, type TurnOrderRead, type TurnOrderRow } from '../analysis/turn-order.js';
import { readDecisionLog, type DecisionLog } from '../decision-log.js';
import type { Game } from '../normalize.js';
import { readSeenTurn } from '../turn-orders.js';
import { currentTurn } from './common.js';

/** Turns projected after the one being played. */
export const TURN_ORDER_HORIZON = 5;

export const TURN_ORDER_NOTE =
  'From the client code: a Cycle or No-luck Cycle game keeps one cycle, taken forward and backward on alternate turns ' +
  '(whoever moved first moves last next turn; a seat that leaves drops out), and an Order Priority or Order Delay play ' +
  're-sorts its own turn only. Under Random every turn is drawn afresh. `known` rows are read from that turn: war.app\'s ' +
  'own MoveOrder when sent, else inferred from the order the visible moves ran in: moves run one per player per round ' +
  'and the order reverses after every round (A B C, C B A, …), so a player\'s j-th visible move before my j-th move puts ' +
  'it before me when j is odd, after me when j is even. `projected` rows apply the rule. Players by GameFeed id.';

/**
 * A turn-order row's `beforeMe` / `afterMe` / `unknown`, and `perOpponent`'s unknown entries, are listed up to this many;
 * past it they are counted (`compactTurnOrder`). A 200-seat game listed 199 unknown ids on each of six rows and 199
 * `{player, thisTurn: null}` entries: 28 KB of a 63 KB reply.
 */
export const MAX_TURN_ORDER_IDS = 10;

const ROW_LISTS = ['beforeMe', 'afterMe', 'unknown'] as const;

/** A turn-order row as shown: a list past {@link MAX_TURN_ORDER_IDS} becomes `<list>Count`. */
export type ShownTurnOrderRow = Omit<TurnOrderRow, (typeof ROW_LISTS)[number]> &
  Partial<Pick<TurnOrderRow, (typeof ROW_LISTS)[number]>> & { beforeMeCount?: number; afterMeCount?: number; unknownCount?: number };

export type ShownTurnOrder<T extends TurnOrderRead = TurnOrderRead> = Omit<T, 'turns'> & { turns: ShownTurnOrderRow[]; perOpponentUnknown?: number };

/**
 * The turn order as the compact views show it (`warapp_get_game` compact, `warapp_plan_turn` full): a row's
 * `beforeMe` / `afterMe` / `unknown` longer than {@link MAX_TURN_ORDER_IDS} is replaced by its count
 * (`beforeMeCount`, …; the whole `order`, when known, is kept), and more than that many opponents unread
 * (`thisTurn` null, no conflict) leave `perOpponent` for a count, `perOpponentUnknown`. Every known relation, conflict,
 * `firstMover` and note stay. Nothing long: the same object back (a small game's answer is byte-identical).
 */
export function compactTurnOrder<T extends TurnOrderRead>(read: T): ShownTurnOrder<T> {
  const long = (l: readonly number[]) => l.length > MAX_TURN_ORDER_IDS;
  const unread = read.perOpponent.filter((p) => p.thisTurn === null && !p.conflict);
  const cutRows = read.turns.some((r) => ROW_LISTS.some((k) => long(r[k])));
  const cutOpponents = unread.length > MAX_TURN_ORDER_IDS;
  if (!cutRows && !cutOpponents) return read;
  const turns = read.turns.map((r) => {
    if (!ROW_LISTS.some((k) => long(r[k]))) return r;
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if ((ROW_LISTS as readonly string[]).includes(k) && long(v as number[])) row[`${k}Count`] = (v as number[]).length;
      else row[k] = v;
    }
    return row as ShownTurnOrderRow;
  });
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(read)) {
    if (k === 'turns') out.turns = turns;
    else if (k === 'perOpponent' && cutOpponents) {
      out.perOpponent = read.perOpponent.filter((p) => !unread.includes(p));
      out.perOpponentUnknown = unread.length;
    } else out[k] = v;
  }
  return out as ShownTurnOrder<T>;
}

/** The facts the log (and the live board's last turn, which wins for its turn) hold. */
export function orderFacts(log: Pick<DecisionLog, 'turns'> | undefined, me: number, info?: { seen?: ReturnType<typeof readSeenTurn> }): OrderFact[] {
  const out = new Map<number, OrderFact>();
  for (const [k, e] of Object.entries(log?.turns ?? {})) {
    if (!/^\d+$/.test(k) || !e.seen) continue;
    const f = factOfTurn({ turn: Number(k), ...e.seen }, me, e.sent ? { sentMoves: e.sent.moves.length } : {});
    if (f) out.set(f.turn, f);
  }
  const live = info?.seen;
  if (live) {
    const sent = log?.turns[String(live.turn)]?.sent;
    const f = factOfTurn(live, me, sent ? { sentMoves: sent.moves.length } : {});
    if (f) out.set(f.turn, f);
  }
  return [...out.values()];
}

/**
 * The turn order for `me` in `game` while it is played; `undefined` when not playing, my seat is out, or no data dir.
 * `log` saves a read when the caller holds it; `info` is the live LatestGameInfo when the caller read one.
 */
export async function turnOrderFor(a: {
  dataDir: string | undefined;
  game: Game;
  me: number;
  info?: unknown;
  log?: DecisionLog;
}): Promise<(TurnOrderRead & { note: string }) | undefined> {
  const { game, me } = a;
  const turn = currentTurn(game);
  if (!a.dataDir || turn === null || game.state !== 'Playing') return undefined;
  if (game.players.find((p) => p.id === me)?.state !== 'Playing') return undefined;
  const log = a.log ?? (await readDecisionLog(a.dataDir, game.id, me).catch(() => undefined));
  const seen = a.info !== undefined ? readSeenTurn(a.info, game.players) : undefined;
  const facts = orderFacts(log, me, seen && seen.turn === turn - 1 ? { seen } : {});
  // #971: a seat an AI took over after a surrender or boot still moves in the snake; a static seat does not.
  const playing = game.players.filter((p) => p.id !== me && ordersMoves(p, game.endRules)).map((p) => p.id);
  return {
    ...readTurnOrder({ moveOrder: game.settings?.moveOrder, turn, me, playing, facts, horizon: TURN_ORDER_HORIZON }),
    note: TURN_ORDER_NOTE,
  };
}
