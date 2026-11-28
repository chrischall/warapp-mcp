// What the team surrender (#630), the vote to end (#631) and the boot (#632) share: the game read and
// refused the same way before anything is sent, and the game details read for the votes.
import { parseGameId } from '../client.js';
import { inGameOf, playersByInGameId } from '../live.js';
import type { Game, Player } from '../normalize.js';
import type { DetailsSeat } from '../surrender-pending.js';
import { untrustedText } from './common.js';
import type { LiveContext } from './live-context.js';
import { readDetailsSeats } from './surrender-pending.js';
import { mySeat, refuse, requireMe, requirePlaying } from './write-kit.js';

/** The game, my GameFeed id and my seat, refused unless the game is being played (or picked) and my seat plays as a human. */
export async function gameInPlay(
  ctx: LiveContext,
  gameIdInput: number | string,
  what: string,
  opts: { picking?: boolean } = {},
): Promise<{ gameId: number; me: number; game: Game; seat: Player; meInGame: number }> {
  const gameId = parseGameId(gameIdInput);
  const me = await requireMe(ctx);
  const game = await ctx.client.getGame(gameId, { map: false, settings: true });
  if (game.state === 'Finished') refuse(`Game ${gameId} is already over, so ${what} is not possible and nothing was sent.`, 'Check warapp_get_game.');
  const states = opts.picking === false ? ['Playing'] : ['Playing', 'DistributingTerritories'];
  if (!states.includes(game.state)) {
    refuse(`Game ${gameId} is not being played (game state: ${game.state}), so ${what} is not possible and nothing was sent.`, 'Check warapp_get_game.');
  }
  const seat = mySeat(game, me);
  requirePlaying(game, seat);
  if (seat.humanTurnedIntoAI) {
    refuse(`Your seat in game ${gameId} is played by an AI now, so ${what} is not possible and nothing was sent.`, 'Check warapp_get_game.');
  }
  const meInGame = inGameOf(seat);
  if (meInGame === undefined) refuse(`Your in-game id in game ${gameId} could not be read, so nothing was sent.`, 'Check warapp_get_game.');
  return { gameId, me, game, seat, meInGame };
}

/** The game details' seats, refused when they cannot be read (the votes live only there). */
export async function requireDetailsSeats(ctx: LiveContext, gameId: number, what: string): Promise<DetailsSeat[]> {
  const seats = await readDetailsSeats(ctx, gameId);
  if (!seats) {
    refuse(
      `Could not read game ${gameId}'s details, so ${what} cannot be told and nothing was sent.`,
      'Make sure a war.app tab signed in to your account is open and paired (reload or focus it if it is frozen), then retry.',
    );
  }
  return seats;
}

/** In-game ids as players: the GameFeed id (`null` when none maps), the in-game id and the name (untrusted). */
export function seatsView(game: Game, ids: readonly number[]): Array<{ player: number | null; inGameId: number; name: string | null }> {
  const byInGame = playersByInGameId(game.players);
  return ids.map((id) => {
    const p = byInGame.get(id);
    return { player: p?.id ?? null, inGameId: id, name: p ? untrustedText(p.name) : null };
  });
}

/** One in-game id by its GameFeed id when known, for a preview's sentences (ids only, never names). */
export function seatLabel(game: Game, id: number): string {
  const p = playersByInGameId(game.players).get(id);
  return p ? `player ${p.id}` : `in-game ${id}`;
}
