// #983 / #1011: each player's boot clock from the game details, shared by warapp_get_game's leavers, warapp_boot_player's
// gate and warapp_surrender's leavers. One GameRefresh, read only when it can matter.
import type { SeatClock } from '../boot-clock.js';
import { inGameOf } from '../live.js';
import type { Game } from '../normalize.js';
import type { DetailsSeat } from '../surrender-pending.js';

/** A boot setting at or past this many minutes is off (ten years: war.app's "never"). */
export const NO_BOOT_MINUTES = 10 * 365 * 24 * 60;

/**
 * #983: each player's boot clock from the game details (one GameRefresh), read only when the game is played and some
 * human has not committed in a game that boots. `unread` says why it was not used, when it was wanted.
 */
export async function leaverClocks(
  game: Game,
  seats: ((game: Game) => Promise<readonly DetailsSeat[] | undefined>) | undefined,
): Promise<{ clockOf?: (playerId: number) => SeatClock | undefined; unread?: string }> {
  if (!seats || game.state !== 'Playing') return {};
  const rules = game.endRules ?? {};
  const boots = [rules.autoBootMinutes, rules.directBootMinutes].some((m) => m !== undefined && m > 0 && m < NO_BOOT_MINUTES);
  const waiting = game.players.some((p) => (p.state ?? 'Playing') === 'Playing' && !p.isAI && !p.humanTurnedIntoAI && !p.hasCommittedOrders);
  if (!boots || !waiting) return {};
  const read = await seats(game).catch(() => undefined);
  if (!read) return { unread: CLOCK_UNREAD };
  const byInGame = new Map(read.filter((s) => s.clock).map((s) => [s.id, s.clock!]));
  return {
    clockOf: (playerId) => {
      const p = game.players.find((x) => x.id === playerId);
      const id = p ? inGameOf(p) : undefined;
      return id === undefined ? undefined : byInGame.get(id);
    },
  };
}

export const CLOCK_UNREAD =
  "The game details (each player's turn clock and bank) could not be read, so the boots below are worked out from " +
  "lastTurnTime with banked time not counted (UNVERIFIED): they may be far too soon.";
