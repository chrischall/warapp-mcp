// The game context the per-opponent deploy estimates read (`PlanGameContext`), built in one place for
// warapp_plan_turn (`livePlanSetup`) and the stress test (`stressOpponents`: warapp_check_plan and the
// submit's commander check), so both size an opponent alike on the same board. Before this, the stress
// test's context dropped the #568 damping, the #775 lead gate and the #427 seen plays, and an FFA check
// read every enemy deploy ~20% lower than the plan on the same board.
import { cardRules } from '../cards.js';
import { symmetricStart, unevenStart, type PlanGameContext } from '../analysis/index.js';
import { trackCalibrationDampingFor, trackCalibrationLeadGateFor } from '../analysis/plan/deploy-estimates.js';
import type { FogPace, ReinforcementPlays } from '../analysis/plan/shared.js';
import type { OutlookCalibration } from '../analysis/outlook.js';
import { profileFormatOf } from '../analysis/opponent-profile.js';
import { opponentReinforcement } from '../analysis/planner-settings.js';
import { seatEndRules } from '../analysis/static-seats.js';
import type { Card } from '../cards.js';
import type { Game, Player } from '../normalize.js';
import { isTeamGame } from '../teams.js';
import { readSeenPlays } from '../trend.js';
import { lastTurnPlays, reinforcementPlaysShown, seenReinforcementPlays } from './card-advice.js';

export interface EstimateContextInput {
  game: Game;
  turn: number | null;
  /** My hand (a team's shared hand): the opponents' Reinforcement card clock reads its rules (#164). */
  hand: readonly Card[];
  /** #166: the opponent's opening simulated from the starts the award proved. */
  opening?: ReadonlyMap<number, number> | undefined;
  /** #419: the past winners' pace at this turn. */
  mapPace?: FogPace | undefined;
  /** #568: past games' tracker estimate ÷ truth per coverage band; its damping and #775's gate follow the format. */
  trackCalibration?: OutlookCalibration | undefined;
  /** #427: the Reinforcement plays seen in the turns' orders ({@link readReinforcementPlays}). */
  reinforcementPlays?: ReinforcementPlays | undefined;
}

/** The estimates' game context: one builder for warapp_plan_turn and the stress test. */
export function estimateGameContext(a: EstimateContextInput): PlanGameContext {
  const { game, turn, hand } = a;
  const rules = cardRules(game.settings);
  const format = profileFormatOf(game.players);
  const reinforcement = opponentReinforcement(game.settings, hand);
  const uneven = unevenStart(game.settings);
  return {
    players: game.players.map((p) => ({
      id: p.id,
      ...(p.team !== undefined ? { team: p.team } : {}),
      ...(p.state !== undefined ? { state: p.state } : {}),
      ...(p.isAI ? { isAI: true } : {}),
      ...(p.humanTurnedIntoAI ? { humanTurnedIntoAI: true } : {}),
    })),
    // #178, #270: who the game ends with, and whether a surrendered or booted seat is an AI's.
    ...(game.endRules && Object.keys(seatEndRules(game.endRules)).length ? { endRules: seatEndRules(game.endRules) } : {}),
    turn,
    ...(game.settings?.fog !== undefined ? { fog: game.settings.fog } : {}),
    ...(game.settings?.commanders !== undefined ? { commanders: game.settings.commanders } : {}),
    // PLAN-TEAMS C3.6: a joint capture under a cyclic order says whose attack must run first.
    ...(isTeamGame(game.players) && game.settings?.moveOrder !== undefined ? { moveOrder: game.settings.moveOrder } : {}),
    cards: rules.inPlay.length > 0,
    // #435: the shared-bonus handover needs a Gift card in play.
    cardsInPlay: [...rules.inPlay],
    // #119: a game that started even gets the fog prior; #235: why not, when it was not.
    symmetricStart: symmetricStart(game.settings),
    ...(uneven ? { unevenStart: uneven } : {}),
    ...(a.opening ? { opening: a.opening } : {}),
    ...(a.mapPace ? { mapPace: a.mapPace } : {}),
    // #568: this format's own calibration raises each tracked figure by its coverage band's damped factor; #775: in a
    // free-for-all the lift is held back on an opponent I lead.
    ...(a.trackCalibration
      ? {
          trackCalibration: a.trackCalibration,
          trackCalibrationDamping: trackCalibrationDampingFor(format),
          ...(trackCalibrationLeadGateFor(format) ? { trackCalibrationLeadGate: true } : {}),
        }
      : {}),
    // #164: an opponent's Reinforcement card, from the turn the card clock says one can be in hand.
    ...(reinforcement ? { reinforcement } : {}),
    // #427: the Reinforcement plays seen in the turns' orders (card plays not fogged): a play restarts the clock.
    ...(a.reinforcementPlays ? { reinforcementPlays: a.reinforcementPlays } : {}),
  };
}

/**
 * #427: who played a Reinforcement card in the last turn's orders, and the turns kept before it — read only when
 * the game does not fog card plays (else every play would not show). Reads the kept plays; writes nothing.
 */
export async function readReinforcementPlays(
  dataDir: string | undefined,
  game: Game,
  me: Player,
  info: unknown,
  turn: number | null,
): Promise<{ lastPlays: { turn: number; players: number[] } | undefined; playsShown: boolean; reinforcementPlays: ReinforcementPlays | undefined }> {
  const lastPlays = lastTurnPlays(info, game.players, turn);
  const playsShown = reinforcementPlaysShown(game.settings);
  const kept = playsShown && dataDir ? await readSeenPlays(dataDir, game.id, me.id) : new Map<number, number[]>();
  if (lastPlays) kept.set(lastPlays.turn, lastPlays.players);
  return { lastPlays, playsShown, reinforcementPlays: seenReinforcementPlays(game.settings, kept) };
}
