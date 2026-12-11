// #1041: warapp_get_chat's `debug_reactions` view. Live 2026-12-11 the chat read showed no reactions on a game-group
// message whose reaction was set (seen in the app, then removed through SetReaction), so where war.app sends them is not
// known. This asks each candidate read once and reports what each carried: GameRefresh chat only (as the chat read asks
// it), GameRefresh with the details too (nonChat), and each of my groups' RetrieveGameGroupMessageHistory — per reply
// the messages' own field 7, GameDetailsAndChat's reactions dict, and the bytes left after the result. Read-only;
// message ids, reaction kinds and counts only, never text or a name.
import { myGroupIds, MAX_GROUP_HISTORY } from './chat.js';
import { probeHistoryReactions, probeRefreshReactions, readGameGroups, type ChatLine, type ReactionsProbe } from '../chat.js';
import { Method, writeGameRefreshParams, writeRetrieveGameGroupMessageHistoryParams } from '../protocol/methods.js';
import { WarappServerError } from '../protocol/rpc.js';
import type { Game } from '../normalize.js';
import type { LiveContext } from './live-context.js';

export const REACTIONS_DEBUG_NOTE =
  'Diagnostics for #1041: where war.app sends a message\'s reactions. Each read is asked once: `field7` the reactions in ' +
  "each message's own field, `dict` GameRefresh's reactions dict (message id → reactions), `trailingBytes` what the reply " +
  'held after the part read. Ids and kinds only.';

type DebugRead =
  | ({ read: 'GameRefresh'; chat: true; details: boolean } & (ReactionsProbe | { error: string }))
  | ({ read: 'RetrieveGameGroupMessageHistory'; group: number } & (ReactionsProbe | { error: string }));

const why = (e: unknown): string => (e instanceof WarappServerError ? `war.app error ${e.code}` : 'the request failed or timed out');
const failed = (f: { failure: string }) => ({ error: `reply not read (${f.failure})` });

/** The debug block: the reads in order (chat-only refresh, refresh with details, each group's history). Never throws. */
export async function reactionsDebug(
  ctx: LiveContext,
  game: Game,
  meInGame: number | undefined,
  lines: readonly ChatLine[],
  groupId?: number,
): Promise<{ note: string; reads: DebugRead[] }> {
  const reads: DebugRead[] = [];
  const lobby = game.state === 'WaitingForPlayers';
  let groups: ReturnType<typeof readGameGroups>;
  for (const details of [false, true]) {
    const head = { read: 'GameRefresh' as const, chat: true as const, details };
    try {
      const env = await ctx.rpc.call('GameRefresh', Method.GameRefresh, (w) =>
        writeGameRefreshParams(w, { gameId: game.id, chat: true, nonChat: details, lobby }),
      );
      const bundle = await ctx.bundle();
      groups ??= readGameGroups(bundle, env.body.fork());
      const probe = probeRefreshReactions(bundle, env.body);
      reads.push({ ...head, ...('failure' in probe ? failed(probe) : probe) });
    } catch (e) {
      reads.push({ ...head, error: why(e) });
    }
  }
  const ids = meInGame === undefined ? [] : myGroupIds(lines, groups, game.id, meInGame);
  const asked = [...new Set([...(groupId === undefined ? [] : [groupId]), ...ids])].slice(0, MAX_GROUP_HISTORY);
  for (const group of asked) {
    const head = { read: 'RetrieveGameGroupMessageHistory' as const, group };
    try {
      const env = await ctx.rpc.call('RetrieveGameGroupMessageHistory', Method.RetrieveGameGroupMessageHistory, (w) =>
        writeRetrieveGameGroupMessageHistoryParams(w, { gameId: game.id, group }),
      );
      const probe = probeHistoryReactions(await ctx.bundle(), env.body);
      reads.push({ ...head, ...('failure' in probe ? failed(probe) : probe) });
    } catch (e) {
      reads.push({ ...head, error: why(e) });
    }
  }
  return { note: REACTIONS_DEBUG_NOTE, reads };
}
