// The planner's view of a game's settings (`plannerSettings`), and the opponents' Reinforcement card clock it
// carries (`opponentReinforcement`, #164). Pure: GameFeed's normalized settings in, the planner's settings out.
// Every tool and analysis that runs the planner, the tracker or the estimates reads the rates through here.
import { CARD_REINFORCEMENT, type Card } from '../cards.js';
import { commerceRules } from '../commerce.js';
import type { GameSettings } from '../normalize.js';
import { cardClock } from '../strategy/card-clock.js';
import type { PlannerSettings, ReinforcementClock } from './plan/shared.js';
import type { GameFormat } from './profile.js';

// ---- #506: the 1v1 opening guard (plan/orders.ts, planner.ts's `planGuarded`) ----
// Owner decisions of 2026-12-01 (build it) and 2026-12-02 (its precedence, the shortfall, the fog). Measured on the
// current-era games' full histories, turns 1–4: a territory of mine beside a territory of the opponent (a player not my
// teammate) "fell" when another player held it after that turn.
//   1v1:  one army 7 of 11 fell (64%), two or more 2 of 23 (9%); 7 of the 11 were left on one army by my own move out.
//   FFA:  one army 14 of 30 (47%), two or more 18 of 58 (31%) — a small gap, and most FFA losses had 2+ armies, so a
//         one-army rule would not fix FFA openings (#760 takes those over). Team games: 3 of 5 against 9 of 15.
// So only a 1v1 gets the guard. The sample is small (11 one-army borders); the figures are in #506's comments.
/** The last turn the opening guard runs (turns 1 to this). */
export const OPENING_GUARD_LAST = 4;
/** The armies a guarded border keeps: topped up to it from the deploy budget, never moved below it. */
export const OPENING_GUARD = 2;
/** The formats the opening guard runs in. */
export const OPENING_GUARD_FORMATS: readonly GameFormat[] = ['1v1'];

/** The planner's view of the game settings. */
export function plannerSettings(s: GameSettings | undefined): PlannerSettings {
  if (!s) return {};
  const out: PlannerSettings = {};
  if (s.offensiveKillRate !== undefined) out.offensiveKillRate = s.offensiveKillRate;
  if (s.defensiveKillRate !== undefined) out.defensiveKillRate = s.defensiveKillRate;
  if (s.luckModifier !== undefined) out.luckModifier = s.luckModifier;
  if (s.roundingMode !== undefined) out.roundingMode = s.roundingMode;
  if (s.oneArmyStandsGuard !== undefined) out.oneArmyStandsGuard = s.oneArmyStandsGuard;
  if (s.multiAttack !== undefined) out.multiAttack = s.multiAttack;
  if (s.bonusArmyPer !== undefined && s.bonusArmyPer > 0) out.bonusArmyPer = s.bonusArmyPer;
  if (s.minimumArmyBonus !== undefined) out.baseIncome = s.minimumArmyBonus;
  if (s.localDeployments) out.localDeployments = true;
  if (s.noSplit) out.noSplit = true;
  if (s.armyCap !== undefined && s.armyCap !== null && s.armyCap > 0) out.armyCap = s.armyCap;
  // #332: a commerce game's rising army price (0, one gold per army, changes nothing and is left out).
  const m = commerceRules(s)?.armyCostMultiplier ?? 0;
  if (m > 0) out.armyCostMultiplier = m;
  if (s.wastelands && s.wastelands.count > 0) out.wastelands = { ...s.wastelands };
  // #428: the game's neutral size (a fogged bonus member no board showed is costed as one): the larger
  // of the two the settings give, since such a member may have been in the distribution or outside it.
  const sizes = [s.initialNonDistributionArmies, s.initialNeutralsInDistribution].filter((n): n is number => n !== undefined && n >= 0);
  if (sizes.length) out.neutralArmies = Math.max(...sizes);
  // #271 review: the first turn an opponent may play a Bomb (a bomb reads as a failed attack on my hold).
  const bombFrom = cardClock(s)?.cards.find((c) => c.card === 'Bomb')?.firstPlayableTurn.fastest;
  if (bombFrom !== undefined && bombFrom !== null) out.bombFrom = bombFrom;
  // #293 review: an opponent's fixed Reinforcement card on the clock (no hand here: a progressive one
  // is unknown), which the observed deploy counts in its free income under Local Deployment.
  // A progressive card is valued per opponent by the game clock (`PlanGameContext.reinforcement`), not here.
  const reinforcement = opponentReinforcement(s, []);
  if (reinforcement && !reinforcement.progressive) out.opponentReinforcement = reinforcement;
  // AllowTransferOnly is deliberately not mapped: it toggles the per-order
  // "transfer only" mode, while every planned move is sent as AttackTransfer
  // (mode 3), which transfers between my own territories in any game. The
  // per-order options (#165) are the caller's to set on warapp_submit_turn.
  return out;
}

/**
 * A progressive Reinforcement card's formula from its settings: `Mode` 1 / `ProgressiveByNumberOfTerritories`
 * (by territories) or 2 / `ProgressiveByTurnNumber` (by turn), with a usable `ProgressivePercentage`. The names
 * are the mod API's `ReinforcementCardMode`; the numbers follow its order — both UNVERIFIED against GameFeed.
 * `undefined` for a flat card (Mode 0 / Fixed, or none) or an unknown one.
 */
export function progressiveCard(rec: Record<string, unknown>): ReinforcementClock['progressive'] {
  const mode = rec.Mode === undefined ? undefined : String(rec.Mode).toLowerCase();
  const by = mode === '1' || mode === 'progressivebynumberofterritories' ? 'territories' : mode === '2' || mode === 'progressivebyturnnumber' ? 'turns' : undefined;
  const pct = Number(rec.ProgressivePercentage);
  return by && Number.isFinite(pct) && pct > 0 ? { by, percentage: pct } : undefined;
}

/**
 * #164: an opponent's Reinforcement card for the threat model: the first turn one can be in a hand,
 * the armies it adds (a fixed card's `FixedArmies`; a progressive card's formula in `progressive`, each
 * opponent valued by it, with the Reinforcement card in my hand as `armies`, 0 with none) and the capturing turns each further card takes. `undefined` when no Reinforcement card
 * is in play, none ever comes, or what it adds is unknown.
 *
 * #427 (proposed, owner approval pending): the clock runs at the EXPECTED weighted rate — the card's
 * minimum per capturing turn plus its weighted share of the pieces drawn at random (`capturePieceValue`'s
 * rate) — not the fastest (every random piece a Reinforcement piece), which counted a card every turn or
 * two where one comes every few. Where no piece is drawn at random (most games) the two are the same.
 */
export function opponentReinforcement(settings: GameSettings | undefined, hand: readonly Card[]): ReinforcementClock | undefined {
  const clock = cardClock(settings);
  const entry = clock?.cards.find((c) => c.card === 'Reinforcement');
  if (!clock || !entry) return undefined;
  const drawWeight = clock.cards.reduce((n, c) => n + c.weight, 0);
  const rate = entry.minimumPerTurn + (entry.weight > 0 && drawWeight > 0 ? (clock.randomPerTurn * entry.weight) / drawWeight : 0);
  // Capturing turns until the k-th card is complete (pieces carried over); null when it never comes.
  const turnsFor = (k: number): number | null => {
    const need = k * entry.pieces - entry.initialPieces;
    return need <= 0 ? 0 : rate > 0 ? Math.ceil(need / rate - 1e-9) : null;
  };
  const firstTurns = turnsFor(1);
  if (firstTurns === null) return undefined;
  const raw = settings!.raw.ReinforcementCard;
  const rec = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const fixed = Number(rec.FixedArmies);
  const inHand = hand.find((c) => c.type === CARD_REINFORCEMENT && c.armies !== undefined && c.armies > 0)?.armies;
  const progressive = progressiveCard(rec);
  const armies = !progressive && Number.isFinite(fixed) && fixed > 0 ? Math.floor(fixed) : inHand;
  if (!progressive && (armies === undefined || armies <= 0)) return undefined;
  const second = turnsFor(2);
  // Pieces arrive at the end of a turn, so the first card is playable the turn after its last piece.
  return {
    firstTurn: firstTurns + 1,
    armies: armies ?? 0,
    turnsPerCard: second === null ? null : Math.max(1, second - firstTurns),
    ...(progressive ? { progressive } : {}),
  };
}
