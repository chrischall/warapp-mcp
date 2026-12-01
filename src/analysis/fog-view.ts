// #568 (owner decision 2026-12-01): my fogged view of a turn, rebuilt from the whole board a finished game's GameFeed
// history keeps (every territory `Visible`: war.app lifts the fog once a game ends). Used where this server cached no
// board of its own for that turn, so the calibration harness can replay the tracker on games it never planned
// (`record-only`). An approximation, named as such wherever it is counted: the fog rule is the wiki's by GameFeed's
// fog setting (UNVERIFIED live), and the vision a card gives (Reconnaissance, Spy, Surveillance) or a mod adds is not
// modelled. A teammate's land counts as mine for vision (team vision, unverified). Pure.
import type { BoardState, TerritoryState } from '../board.js';
import { neighborsOf, type MapGraph } from './graph.js';

/** What a fog setting shows of a territory beside none of mine: its owner, or nothing. */
const OWNERS_EVERYWHERE = new Set(['LightFog', 'ModerateFog']);
/** Settings under which I see my own territories only (the wiki: no neighbour shown). */
const OWN_ONLY = new Set(['VeryFoggy', 'ExtremeFog']);

/** How the view was made: `fog` names the setting read (`Foggy` assumed when absent). */
export interface FogViewBasis {
  fog: string;
  assumed: boolean;
}

/**
 * `board` (a whole board) as `me` sees it under `fog`: under `NoFog` as it is; otherwise my territories (and my
 * teammates') and — except under Very Foggy / Extreme fog — every territory beside them shown whole; the rest show
 * their owner only under Light / Moderate fog, else nothing.
 */
export function fogView(
  graph: MapGraph,
  board: BoardState,
  me: number,
  fog: string | undefined,
  allies: ReadonlySet<number> = new Set(),
): BoardState {
  const mode = fog ?? 'Foggy';
  if (mode === 'NoFog') return { ...board, territories: board.territories.map((t) => ({ ...t, fogLevel: 'Visible' })) };
  const own = (t: TerritoryState) => t.owner.kind === 'player' && (t.owner.playerId === me || allies.has(t.owner.playerId));
  const mine = new Set(board.territories.filter(own).map((t) => t.territoryId));
  const seen = new Set(mine);
  if (!OWN_ONLY.has(mode)) for (const t of mine) for (const n of neighborsOf(graph, t)) seen.add(n);
  const ownersShown = OWNERS_EVERYWHERE.has(mode);
  return {
    ...board,
    territories: board.territories.map((t): TerritoryState => {
      if (mine.has(t.territoryId)) return { ...t, fogLevel: 'You' };
      if (seen.has(t.territoryId)) return { ...t, fogLevel: 'Visible' };
      if (ownersShown) return { territoryId: t.territoryId, owner: t.owner, armies: null, fogLevel: 'OwnerOnly' };
      return { territoryId: t.territoryId, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' };
    }),
  };
}

/** The basis a rebuilt view reports. */
export const fogViewBasis = (fog: string | undefined): FogViewBasis => ({ fog: fog ?? 'Foggy', assumed: fog === undefined });
