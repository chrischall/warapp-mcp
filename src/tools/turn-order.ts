// #693: the turn order for a game, from this server's decision log (the visible orders of each resolved turn it kept,
// #570) and, when given, the live board's own last turn — no request of its own. Pure model: src/analysis/turn-order.ts.
import { factOfTurn, readTurnOrder, type OrderFact, type TurnOrderRead } from '../analysis/turn-order.js';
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
  const playing = game.players.filter((p) => p.id !== me && p.state === 'Playing').map((p) => p.id);
  return {
    ...readTurnOrder({ moveOrder: game.settings?.moveOrder, turn, me, playing, facts, horizon: TURN_ORDER_HORIZON }),
    note: TURN_ORDER_NOTE,
  };
}
