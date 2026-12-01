// #568 (owner decision 2026-12-01): keep my fogged view of every turn of a game while it is played (src/fog-history.ts),
// by one GetTurns request for the turns not kept yet. warapp_plan_turn starts it alongside the plan's own work and awaits
// it before answering (so the answer waits for this request at most), never failing the plan; a game not in play, no
// data dir, or any failure: nothing kept. Never throws.
import { readFogHistory, missingTurns, mergeFogHistory, readTurnsReturn } from '../fog-history.js';
import type { Game } from '../normalize.js';
import { Method, writeGetTurnsParams } from '../protocol/methods.js';
import { turnsCompleted } from './common.js';
import type { LiveContext } from './live-context.js';

const GET_TURNS_RETURN = 'warlight.shared.GetTurnsReturn';

/** The turns kept by this call (`0`: none needed or none read). */
export async function captureFogHistory(ctx: Pick<LiveContext, 'dataDir' | 'rpc' | 'bundle'>, game: Pick<Game, 'id' | 'state' | 'numberOfTurns'>, me: number): Promise<number> {
  try {
    if (!ctx.dataDir || game.state !== 'Playing') return 0;
    const completed = turnsCompleted(game as Game) ?? 0;
    if (completed < 1) return 0;
    const have = await readFogHistory(ctx.dataDir, game.id, me);
    const missing = missingTurns(have, completed);
    if (!missing.length) return 0;
    const env = await ctx.rpc.call('GetTurns', Method.GetTurns, (w) => writeGetTurnsParams(w, { gameId: game.id, turns: missing.map((n) => n - 1) }));
    if (!env.body.bool()) return 0;
    const got = readTurnsReturn((await ctx.bundle()).readClass(GET_TURNS_RETURN, env.body));
    if (!got) return 0;
    const turns = Object.fromEntries(Object.entries(got.turns).filter(([n]) => Number(n) <= completed));
    if (!Object.keys(turns).length && !got.start) return 0;
    return (await mergeFogHistory(ctx.dataDir, game.id, me, { ...(got.start ? { start: got.start } : {}), turns })) ? Object.keys(turns).length : 0;
  } catch {
    return 0;
  }
}
