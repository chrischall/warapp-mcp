// The planner's view of a game's settings (`plannerSettings`), and the opponents' Reinforcement card clock it
// carries (`opponentReinforcement`, #164). Pure: GameFeed's normalized settings in, the planner's settings out.
// Every tool and analysis that runs the planner, the tracker or the estimates reads the rates through here.
// #568 step 2: the table of corrections to the final income estimate (`LATE_COVERAGE_CORRECTIONS`) lives here too.
import { CARD_REINFORCEMENT, type Card } from '../cards.js';
import { commerceRules } from '../commerce.js';
import type { GameSettings } from '../normalize.js';
import { cardClock } from '../strategy/card-clock.js';
import { coverageBucket } from './game-lessons.js';
import type { PlannerSettings, ReinforcementClock } from './plan/shared.js';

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
function progressiveCard(rec: Record<string, unknown>): ReinforcementClock['progressive'] {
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

/**
 * #568 step 2 (DRAFT, owner approval pending): a correction to the FINAL income estimate where the calibration
 * against finished games found it read low and nowhere else. One cell per entry; `factor` multiplies the estimate's
 * income (its Reinforcement card stays on top, uncorrected), never above what the opponent could earn, never down.
 *
 * Fitted on `tests/fixtures/income-calibration-samples.json` (warapp_calibration of 2026-12-02: 21 finished games,
 * 368 scored estimates; docs/analysis/income-calibration.md). The cell turns 11+ × 25–50% coverage read 0.772× the
 * truth (136 samples): 1v1 0.899× with none under ½ (left alone), free-for-alls 0.706× with 35% under ½. Within the
 * free-for-alls the estimates on the fog prior's side (final source `prior`: thin evidence sized above its lower
 * bound) read 0.545× (23 samples, 7 games, 52% under ½, none over 1.5×), while those on the track read 0.769× with
 * 10% over 1.5× already, so only the prior's side is raised. Team games have no sample in that cell.
 *
 * The factor is the cell's geometric mean of truth ÷ estimate (1.834) shrunk toward 1 by n ÷ (n + 20) in log space,
 * so a small cell cannot swing it: exp(23/43 × ln 1.834) = 1.38. Leaving one game out (each game corrected by the
 * other games' factor, 1.16–1.43), the cell's 23 went from 0.545× to 0.685× with 52% → 26% under ½ and 0% → 13%
 * over 1.5×; all 368: geoMean 0.944 → 0.957, under ½ 13.3% → 11.7%, over 1.5× 18.8% → 19.6%, over 2× unchanged.
 * Not fitted, and left out: a pull-down for trailers — their over-read is against the TRUE leader, which the planner
 * cannot know; ranked by the planner's own estimates the non-1v1 trailers read 0.848×, not high.
 */
export const LATE_COVERAGE_CORRECTIONS = [
  { format: 'ffa', fromTurn: 11, band: '25-50', source: 'prior', factor: 1.38, geoMean: 0.545, n: 23, games: 7 },
] as const;

/** One cell of {@link LATE_COVERAGE_CORRECTIONS}. */
export type LateCoverageCell = (typeof LATE_COVERAGE_CORRECTIONS)[number];

/**
 * #568: the {@link LATE_COVERAGE_CORRECTIONS} cell an estimate falls in — its game's format (`1v1`, `ffa`, `team`;
 * `null` unknown), the turn played, its tracked figure's frontier coverage share and its final source — or `null`.
 */
export function lateCoverageCell(c: { format: string | null; turn: number | null | undefined; coverage: number | null; source: string }): LateCoverageCell | null {
  if (c.turn === null || c.turn === undefined || c.coverage === null) return null;
  const band = coverageBucket(c.coverage);
  return LATE_COVERAGE_CORRECTIONS.find((x) => x.format === c.format && c.turn! >= x.fromTurn && x.band === band && x.source === c.source) ?? null;
}

/** #568: {@link lateCoverageCell}'s factor, or `null` outside every cell. */
export function lateCoverageFactor(c: Parameters<typeof lateCoverageCell>[0]): number | null {
  return lateCoverageCell(c)?.factor ?? null;
}
