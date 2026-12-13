// #1079: what an opponent's deploy orders in view on a resolved turn add up to (the GameTurn's visible orders, #570),
// with the armies of a Reinforcement card taken off, so what is left was paid by its income: a lower bound on that
// turn's deploy from income (a deploy into the fog is not shown), which the opponent tracker reads as a floor. The card
// is settled here, from the game's settings, so the tracker needs no card rule. Pure; nothing throws.
import type { SeenDeploys, TurnBoard } from './analysis/opponents.js';
import { progressiveCard } from './analysis/planner-settings.js';
import { byNum } from './analysis/plan/util.js';
import type { DecisionLog } from './decision-log.js';
import type { Game, GameSettings } from './normalize.js';
import { cardClock, reinforcementHand } from './strategy/card-clock.js';
import { isTeamGame } from './teams.js';
import { readSeenTurn, type SeenOrder } from './turn-orders.js';

/** What of a game the figures need: its settings (the cards), its seats (a team shares one hand) and its map's size (a card worth a share of it). */
export interface SeenDeploysGame {
  settings?: GameSettings;
  players: readonly { team?: number | null }[];
  map?: { territories: readonly unknown[] };
}

/**
 * The most armies one Reinforcement card played by `turn` can be worth: a fixed card's own; a progressive one's
 * percentage of every territory on the map (it counts the ones players hold) or of the turns played. `null` unknown.
 */
function mostPerCard(game: SeenDeploysGame, fixed: number | null, turn: number): { armies: number; upTo: boolean } | null {
  if (fixed !== null) return { armies: fixed, upTo: false };
  const card = game.settings?.raw.ReinforcementCard;
  const progressive = card && typeof card === 'object' ? progressiveCard(card as Record<string, unknown>) : undefined;
  const of = progressive?.by === 'turns' ? turn - 1 : game.map?.territories.length;
  return progressive && of !== undefined ? { armies: Math.max(1, Math.ceil(progressive.percentage * of - 1e-9)), upTo: true } : null;
}

/**
 * Each player's deploys in view on `turn`, added up, by player id ascending. The card armies taken off: every
 * Reinforcement play in view; with none in view, one card's when a play could be hidden (`CardPlayingsFogged` on or not
 * stated) and a card could be in hand (the fastest clock; always in a team game, where teammates fill one hand). Only
 * one hidden card is allowed for. A progressive card counts at the most it can be worth ({@link mostPerCard}, `upTo`). No
 * row for a player with no deploy in view, nor for one whose card armies cannot be bounded; none at all without the settings, nor in
 * a commerce game: gold carries over, so a deploy may be paid by several turns' income.
 */
export function seenDeploysOf(orders: readonly SeenOrder[], game: SeenDeploysGame, turn: number): SeenDeploys[] {
  if (!game.settings || game.settings.commerce) return [];
  const armies = new Map<number, number>();
  const plays = new Map<number, number>();
  for (const o of orders) {
    if (o.player === null) continue;
    if (o.kind === 'deploy') armies.set(o.player, (armies.get(o.player) ?? 0) + Math.max(0, o.armies ?? 0));
    else if (o.kind === 'card' && o.card === 'Reinforcement') plays.set(o.player, (plays.get(o.player) ?? 0) + 1);
  }
  const hand = reinforcementHand(game.settings, turn);
  const each = mostPerCard(game, hand?.armiesPerCard ?? null, turn);
  const mayHide =
    hand !== undefined && cardClock(game.settings)?.playsHidden !== false && (hand.cards === null || hand.cards >= 1 || isTeamGame(game.players));
  return [...armies.keys()].sort(byNum).flatMap((playerId): SeenDeploys[] => {
    const sum = armies.get(playerId)!;
    if (sum <= 0) return [];
    const played = plays.get(playerId) ?? 0;
    const hidden = played === 0 && mayHide;
    const cards = played || (hidden ? 1 : 0);
    if (cards > 0 && each === null) return [];
    return [{ playerId, armies: sum, card: cards ? cards * each!.armies : 0, plays: played, ...(hidden ? { hidden: true as const } : {}), ...(cards && each!.upTo ? { upTo: true as const } : {}) }];
  });
}

/** `boards` with each turn's figures; a turn with none keeps the board object it had. */
export function withSeenDeploys(boards: readonly TurnBoard[], byTurn: ReadonlyMap<number, SeenDeploys[]>): TurnBoard[] {
  return boards.map((b) => {
    const s = byTurn.get(b.turn);
    return s?.length ? { ...b, seenDeploys: s } : b;
  });
}

/** The figures of every turn the decision log kept the visible orders of. */
export function loggedSeenDeploys(log: Pick<DecisionLog, 'turns'> | undefined, game: SeenDeploysGame): Map<number, SeenDeploys[]> {
  const out = new Map<number, SeenDeploys[]>();
  for (const [key, e] of Object.entries(log?.turns ?? {})) {
    const figures = e.seen ? seenDeploysOf(e.seen.orders, game, Number(key)) : [];
    if (figures.length) out.set(Number(key), figures);
  }
  return out;
}

/**
 * `boards` (my earlier ones) with the turn just resolved read from this turn's LatestGameInfo: the decision log gets
 * those orders only after the plan is made. Unchanged when the reply shows no such turn.
 */
export function withLastTurn(boards: TurnBoard[], info: unknown, game: Pick<Game, 'settings' | 'players' | 'map'>, turn: number | null): TurnBoard[] {
  if (turn === null) return boards;
  const last = readSeenTurn(info, game.players);
  if (last?.turn !== turn - 1) return boards;
  const figures = seenDeploysOf(last.orders, game, last.turn);
  return figures.length ? withSeenDeploys(boards, new Map([[last.turn, figures]])) : boards;
}
