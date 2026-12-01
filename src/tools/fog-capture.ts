// #568 (owner decision 2026-12-01): keep my fogged view of every turn of a game while it is played (src/fog-history.ts),
// by one GetTurns request for the turns not kept yet — and (data audit 2026-12-01) not in the decision log, which keeps my
// exact board of every turn planned or observed here: in a game planned every turn no request is made. warapp_plan_turn starts it alongside the plan's own work and awaits
// it before answering (so the answer waits for this request at most), never failing the plan; a game not in play, no
// data dir, or any failure: nothing kept. Never throws.
import { readFogHistory, missingTurns, mergeFogHistory, readTurnsReturn } from '../fog-history.js';
import type { Game } from '../normalize.js';
import { exactBoards, readDecisionLog, recordSeenTurn, type DecisionLogMode } from '../decision-log.js';
import { playersByInGameId } from '../live.js';
import type { DecodedRecord } from '../protocol/decoded.js';
import { readCachedOrders, writeOrdersCache } from '../trend.js';
import { MAX_SEEN_ORDERS, seenOrderOf } from '../turn-orders.js';
import { mySeenOrders } from './decision-capture.js';
import { Method, writeGetTurnsParams } from '../protocol/methods.js';
import { turnsCompleted } from './common.js';
import type { LiveContext } from './live-context.js';

const GET_TURNS_RETURN = 'warlight.shared.GetTurnsReturn';

/**
 * The turns kept by this call (`0`: none needed or none read). `logged`: the turns the decision log keeps an exact board of, when the caller already read the log (warapp_plan_turn
 * reads it once per call); read here when not given.
 */
export async function captureFogHistory(
  ctx: Pick<LiveContext, 'dataDir' | 'rpc' | 'bundle'> & Partial<Pick<LiveContext, 'decisionLog'>>,
  game: Pick<Game, 'id' | 'state' | 'numberOfTurns' | 'players'>,
  me: number,
  opts: { logged?: Promise<ReadonlySet<number>> } = {},
): Promise<number> {
  try {
    if (!ctx.dataDir || game.state !== 'Playing') return 0;
    const completed = turnsCompleted(game as Game) ?? 0;
    if (completed < 1) return 0;
    const have = await readFogHistory(ctx.dataDir, game.id, me);
    // Data audit 2026-12-01: a turn whose resulting board the decision log keeps (this plan's own board included:
    // capturePlan runs first) is not asked; the harness replays from the logged boards.
    const logged = opts.logged ? await opts.logged : await readDecisionLog(ctx.dataDir, game.id, me).then((log) => new Set(log ? exactBoards(log).keys() : []), () => new Set<number>());
    const missing = missingTurns(have, completed, logged);
    if (!missing.length) return 0;
    const env = await ctx.rpc.call('GetTurns', Method.GetTurns, (w) => writeGetTurnsParams(w, { gameId: game.id, turns: missing.map((n) => n - 1) }));
    if (!env.body.bool()) return 0;
    const got = readTurnsReturn((await ctx.bundle()).readClass(GET_TURNS_RETURN, env.body));
    if (!got) return 0;
    const turns = Object.fromEntries(Object.entries(got.turns).filter(([n]) => Number(n) <= completed));
    if (!Object.keys(turns).length && !got.start) return 0;
    // Data audit 2026-12-01: each turn read is a turn this server did not plan; keep its visible orders on its
    // decision-log entry (#570's `seen`) and, when the board cache has none, my own orders (a turn submitted by hand).
    await keepOrders(ctx.dataDir, game, me, ctx.decisionLog, Object.fromEntries(Object.entries(got.orders).filter(([n]) => Number(n) <= completed)));
    return (await mergeFogHistory(ctx.dataDir, game.id, me, { ...(got.start ? { start: got.start } : {}), turns })) ? Object.keys(turns).length : 0;
  } catch {
    return 0;
  }
}

/** Each read turn's visible orders into the decision log, and my own into the board cache where it has none. Never throws. */
async function keepOrders(dir: string, game: Pick<Game, 'id' | 'players'>, me: number, mode: DecisionLogMode | undefined, orders: Record<string, DecodedRecord[]>): Promise<void> {
  try {
    const byInGame = playersByInGameId(game.players);
    const cached = await readCachedOrders(dir, game.id, me);
    for (const [n, list] of Object.entries(orders)) {
      const turn = Number(n);
      const seen = list.slice(0, MAX_SEEN_ORDERS).map((o) => seenOrderOf(o, byInGame));
      await recordSeenTurn(dir, game.id, me, { turn, orders: seen, ...(list.length > MAX_SEEN_ORDERS ? { omitted: list.length - MAX_SEEN_ORDERS } : {}) }, mode ? { mode } : {});
      const mine = mySeenOrders(seen, me);
      if (mine && !cached.has(turn)) await writeOrdersCache(dir, game.id, me, turn, mine);
    }
  } catch {
    // best effort
  }
}
