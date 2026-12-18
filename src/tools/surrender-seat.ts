// What a surrendered seat becomes (#1113), shared by warapp_surrender and warapp_team_surrender. Owner rule
// 2026-12-17: never surrender when it is known an AI will take my place (the AI keeps playing my armies and income
// against my neighbours), so both refuse unless the call says `ai_takes_seat_ok: true`. A setting GameFeed did not
// give is `unknown`, said so and never taken for neutral.
import { z } from 'zod';
import { surrenderBecomesOf, type Game, type SurrenderBecomes } from '../normalize.js';
import { gameStarted } from './game-facts.js';
import { failureText, type LiveContext } from './live-context.js';
import { refuse } from './write-kit.js';

/** The override's argument, the same on both tools. */
export const aiTakesSeatOkArg = z
  .boolean()
  .optional()
  .describe(
    "Surrender even though an AI takes the seat (the game's SurrenderedPlayersTurnIntoAIs): refused without it. Only when the " +
      'owner has decided so for this game, after being told (default false).',
  );

/** What a surrendered seat becomes, and how many returns from AI the game allows, as a preview shows them. */
export interface SeatAfter {
  surrenderBecomes: SurrenderBecomes;
  returnsFromAI: number | 'unknown';
}

export const seatAfterSurrender = (game: Pick<Game, 'endRules'>): SeatAfter => ({
  surrenderBecomes: surrenderBecomesOf(game.endRules),
  returnsFromAI: game.endRules?.timesCanComeBackFromAI ?? 'unknown',
});

/** The returns a game allows, as a sentence. */
export const returnsText = (n: SeatAfter['returnsFromAI']): string =>
  n === 'unknown'
    ? 'How many returns from AI the game allows was not reported.'
    : `The game allows ${n === 0 ? 'no return' : n === 1 ? '1 return' : `${n} returns`} from AI (TimesCanComeBackFromAI).`;

/** The unreported setting, as a sentence. */
export const UNKNOWN_SEAT_TEXT =
  "What a surrendered seat becomes was not reported (the game's SurrenderedPlayersTurnIntoAIs): an AI may take this seat and play on, or its land may turn neutral.";

/** Refuse a surrender that hands the seat to an AI, unless `ok`. `seats`: the seats handed over, for the sentence. */
export function refuseAISeat(game: Pick<Game, 'endRules' | 'id'>, ok: boolean, seats = 'this seat'): void {
  const after = seatAfterSurrender(game);
  if (ok || after.surrenderBecomes !== 'AI') return;
  refuse(
    `An AI takes ${seats} when you surrender game ${game.id}: it keeps playing the armies and income against your former neighbours, so nothing was sent.`,
    `${returnsText(after.returnsFromAI)} Play on, or pass ai_takes_seat_ok: true only once the owner has decided to surrender this game anyway.`,
  );
}

/**
 * Whether what the preview read may no longer hold when the write is sent: the setting was not reported, or the game
 * had not started (its host can still change it). A started game's settings are fixed.
 */
export const seatMayChange = (game: Pick<Game, 'endRules' | 'state'>): boolean =>
  surrenderBecomesOf(game.endRules) === 'unknown' || !gameStarted(game.state);

/** The check again, just before sending: read the game fresh and refuse as the plan does. A failed read sends nothing. */
export async function recheckAISeat(ctx: Pick<LiveContext, 'client'>, gameId: number, seats?: string): Promise<void> {
  let game: Game;
  try {
    game = await ctx.client.getGame(gameId, { map: false, settings: true });
  } catch (e) {
    refuse(
      `Game ${gameId} could not be read again before surrendering (${failureText(e)}), so whether an AI takes the seat cannot be told and nothing was sent.`,
      'Retry shortly.',
    );
  }
  refuseAISeat(game, false, seats);
}
