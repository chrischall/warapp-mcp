// #568 (owner decision 2026-12-01): my fogged view of a turn, rebuilt from the whole board a finished game's GameFeed
// history keeps (every territory `Visible`: war.app lifts the fog once a game ends). Used where this server cached no
// board of its own for that turn, so the calibration harness can replay the tracker on games it never planned
// (`record-only`). An approximation, named as such wherever it is counted: the fog rule is the wiki's by GameFeed's
// fog setting. Foggy and LightFog are VERIFIED against the boards seen (#722, 2026-12-31: 1,168 boards of 80 Foggy games and
// 90 of 5 LightFog games, no territory shown or hidden otherwise); the other settings are not, and a mod's vision is not
// modelled. My own vision cards are (`cardVision`). A teammate's land counts as mine for vision: team vision, VERIFIED live 2026-12-11 (#722) on two team games
// (25 and 3,200 territories, 7 turns, 0 differences against the boards seen). A vision card a teammate plays reveals to
// the whole team (a teammate's Surveillance showed its bonus on my board, a teammate's Spy its target's land), and that is not
// modelled: only my own plays are recorded. Pure.
import type { BoardState, TerritoryState } from '../board.js';
import type { GameSettings } from '../normalize.js';
import { neighborsOf, type MapGraph } from './graph.js';

/** What my vision cards show on one board beyond the fog rule: these territories, and all land of these owners. */
export interface CardVision {
  territories: ReadonlySet<number>;
  owners: ReadonlySet<number | 'neutral'>;
}

/** A card play by the turn played, with its target when recorded: a territory, a player (in-game id; 0 the neutral), a bonus. */
export interface VisionPlay {
  turn: number;
  card: string;
  target?: number;
  player?: number;
  bonus?: number;
}

/** The boards a vision card played on `turn` shows on: the next `duration` turns (1 when the settings give none). */
export function visionWindow(turn: number, duration: number | undefined): number[] {
  return Array.from({ length: duration ?? 1 }, (_, i) => turn + 1 + i);
}

/** A card's `Duration` in the game's settings, when it reads. */
export function cardDuration(settings: Pick<GameSettings, 'raw'>, card: string): number | undefined {
  const raw = settings.raw?.[`${card}Card`];
  const d = typeof raw === 'object' && raw !== null ? Number((raw as Record<string, unknown>).Duration) : Number.NaN;
  return Number.isInteger(d) && d >= 1 ? d : undefined;
}

/**
 * What my vision cards show on the board of `turn`; `undefined` when none does. Seen live (#722, 2026-12-31, against the
 * boards of games in play, every card lasting 1 turn): Reconnaissance shows its territory and the neighbours (14 plays),
 * Spy the player's own territories and nothing beside them (3 plays). Surveillance, its bonus's territories, is the wiki's
 * rule and was seen from a teammate's play only. A play whose target was not recorded shows nothing here. Pure.
 */
export function cardVision(input: {
  graph: MapGraph;
  plays: readonly VisionPlay[];
  settings: Pick<GameSettings, 'raw'>;
  players: readonly { id: number }[];
  turn: number;
}): CardVision | undefined {
  const territories = new Set<number>();
  const owners = new Set<number | 'neutral'>();
  for (const p of input.plays) {
    if (!visionWindow(p.turn, cardDuration(input.settings, p.card)).includes(input.turn)) continue;
    if (p.card === 'Reconnaissance' && p.target !== undefined) {
      for (const t of [p.target, ...neighborsOf(input.graph, p.target)]) territories.add(t);
    } else if (p.card === 'Spy' && p.player !== undefined) {
      // An order names the in-game id: the GameFeed id without its two check digits each end.
      const id = p.player === 0 ? 'neutral' : input.players.find((x) => String(x.id).slice(2, -2) === String(p.player))?.id;
      if (id !== undefined) owners.add(id);
    } else if (p.card === 'Surveillance' && p.bonus !== undefined) {
      for (const t of input.graph.bonusById.get(p.bonus)?.territoryIds ?? []) territories.add(t);
    }
  }
  return territories.size || owners.size ? { territories, owners } : undefined;
}

/** What a fog setting shows of a territory beside none of mine: its owner, or nothing. */
const OWNERS_EVERYWHERE = new Set(['LightFog', 'ModerateFog']);
/** Settings under which I see my own territories only (the wiki: no neighbour shown). */
const OWN_ONLY = new Set(['VeryFoggy', 'ExtremeFog']);

/**
 * `board` (a whole board) as `me` sees it under `fog`: under `NoFog` as it is; otherwise my territories (and my
 * teammates') and — except under Very Foggy / Extreme fog — every territory beside them shown whole; the rest show
 * their owner only under Light / Moderate fog, else nothing. What `cards` shows is shown whole too.
 */
export function fogView(
  graph: MapGraph,
  board: BoardState,
  me: number,
  fog: string | undefined,
  allies: ReadonlySet<number> = new Set(),
  cards?: CardVision,
): BoardState {
  const mode = fog ?? 'Foggy';
  if (mode === 'NoFog') return { ...board, territories: board.territories.map((t) => ({ ...t, fogLevel: 'Visible' })) };
  const own = (t: TerritoryState) => t.owner.kind === 'player' && (t.owner.playerId === me || allies.has(t.owner.playerId));
  const mine = new Set(board.territories.filter(own).map((t) => t.territoryId));
  const seen = new Set(mine);
  if (!OWN_ONLY.has(mode)) for (const t of mine) for (const n of neighborsOf(graph, t)) seen.add(n);
  const byCard = (t: TerritoryState) =>
    cards !== undefined &&
    (cards.territories.has(t.territoryId) ||
      (t.owner.kind === 'player' ? cards.owners.has(t.owner.playerId) : t.owner.kind === 'neutral' && cards.owners.has('neutral')));
  const ownersShown = OWNERS_EVERYWHERE.has(mode);
  return {
    ...board,
    territories: board.territories.map((t): TerritoryState => {
      if (mine.has(t.territoryId)) return { ...t, fogLevel: 'You' };
      if (seen.has(t.territoryId) || byCard(t)) return { ...t, fogLevel: 'Visible' };
      if (ownersShown) return { territoryId: t.territoryId, owner: t.owner, armies: null, fogLevel: 'OwnerOnly' };
      return { territoryId: t.territoryId, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' };
    }),
  };
}

