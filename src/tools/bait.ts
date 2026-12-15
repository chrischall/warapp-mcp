// #593 5c: the bait warning. A lightly held territory of a player's beside its big stack reads as
// a cheap capture, but that stack can move in before my attack lands (it moves first in the
// zigzag, or my attack is not my first order), and the attack then meets everything at once. The
// owner's rematch lost four 2–3 army attacks this way; the Tibet one met 24 moved in and 12
// deployed. The submit preview has no deploy estimate (warapp_check_plan's `gather` reply adds it):
// this counts only the armies there and what its stacks beside it can move in, so whatever it
// names is short before a single army is deployed.
//
// Live-play 9c: who moves first decides whether its stacks can move at all before my attack. With a verified first
// mover the snake (src/analysis/move-timing.ts, verified) says how many of its moves run before my k-th: none before my
// first move when I move first, so that attack is never bait; any other attack keeps the warning. Unknown or
// unverified, every attack is warned of as before, and the line says the order is not known.
import { armiesToTake, COMMANDER_STRENGTH, specialUnitStrength } from '../analysis/combat.js';
import { neighborsOf, type MapGraph } from '../analysis/graph.js';
import { moveTiming } from '../analysis/move-timing.js';
import type { PlannerSettings } from '../analysis/plan/shared.js';
import { combatUnits, inGameOf, OWNER_NEUTRAL, type LiveTerritory } from '../live.js';
import type { Player } from '../normalize.js';
import type { MoveMode } from './order-options.js';

type Place = { id: number; name: string };

export interface BaitInput {
  graph: MapGraph;
  board: readonly LiveTerritory[];
  /** My in-game id. */
  me: number;
  moves: ReadonlyArray<{ from: Place; to: Place; armies: number; mode?: MoveMode; commander?: boolean; attackTeammates?: boolean }>;
  settings: PlannerSettings;
  /** A territory in a sentence, as the preview names it. */
  label: (place: Place) => string;
  /** A territory id with its name. */
  name: (id: number) => Place;
  teammates?: ReadonlySet<number>;
  /** The owner's GameFeed id for an in-game id (every other preview line names players by it); undefined keeps the in-game id. */
  player?: (inGameId: number) => number | string | undefined;
  /**
   * Who moves first this turn, as warapp_plan_turn resolves it (`planFirstMover`); `verified` sizes holds (`knownFirst`).
   * Absent or null: unknown.
   */
  firstMover?: { who: 'me' | 'opponent'; verified: boolean } | null;
  /**
   * #971: in-game ids of the static seats (#270, src/analysis/static-seats.ts): players out of the game whose seat no AI
   * plays. Their stacks never move, so an attack on their land is no bait, as a neutral's is not.
   */
  staticOwners?: ReadonlySet<number>;
}

/** #971: the in-game ids (the live board's owners) of `seats`, the static seats keyed by player id (`staticSeats`). */
export function staticInGameOwners(players: ReadonlyArray<Pick<Player, 'id' | 'feedId'>>, seats: ReadonlyMap<number, unknown>): Set<number> {
  const out = new Set<number>();
  for (const p of players) {
    const id = seats.has(p.id) ? inGameOf(p) : undefined;
    if (id !== undefined) out.add(id);
  }
  return out;
}

/** How many of an opponent's moves run before my `k`-th move (1-based) under a verified first mover. */
function theirMovesBefore(who: 'me' | 'opponent', k: number): number {
  const against = moveTiming({ moves: [k], players: [{ player: 0, relation: who === 'me' ? 'after' : 'before' }] }).moves[0]!.players[0]!;
  return typeof against.theirMovesBefore === 'number' ? against.theirMovesBefore : k;
}

/** The preview's warning, or `undefined` when no attack can be met that way. */
export function baitAttackWarning(input: BaitInput): string | undefined {
  const { graph, board, me, settings, label, name } = input;
  const teammates = input.teammates ?? new Set<number>();
  const staticOwners = input.staticOwners ?? new Set<number>();
  const standing = new Map(board.map((t) => [t.territoryId, t]));
  const guard = settings.oneArmyStandsGuard === false ? 0 : 1;
  const rates = {
    ...(settings.offensiveKillRate !== undefined ? { offensiveKillRate: settings.offensiveKillRate } : {}),
    ...(settings.defensiveKillRate !== undefined ? { defensiveKillRate: settings.defensiveKillRate } : {}),
  };
  /**
   * My attacks by target, in the order first listed: a player's visible territory, not a teammate's unless asked.
   * Never a neutral's (#617: the live board's owner 0, whose stacks never move), a static seat's (#971: out, no AI on it)
   * or a hidden or pickable one (below 0).
   */
  const known = input.firstMover?.verified ? input.firstMover.who : undefined;
  const byTarget = new Map<number, { from: Place; to: Place; armies: number; k: number; before: number }>();
  for (const [i, m] of input.moves.entries()) {
    const t = standing.get(m.to.id);
    if (m.mode === 'transfer-only' || !t || t.fogged || t.owner === me || t.owner <= OWNER_NEUTRAL) continue;
    if (teammates.has(t.owner) && m.attackTeammates !== true) continue;
    if (staticOwners.has(t.owner)) continue;
    const power = m.armies + (m.commander ? COMMANDER_STRENGTH : 0);
    const g = byTarget.get(m.to.id);
    // Its moves run before my (i + 1)-th move: every one but its last can reinforce under an unknown order.
    const before = known ? theirMovesBefore(known, i + 1) : Infinity;
    if (g) {
      g.armies += power;
      if (g.before === 0 && before > 0) Object.assign(g, { k: i + 1, before });
    } else byTarget.set(m.to.id, { from: m.from, to: m.to, armies: power, k: i + 1, before });
  }
  const parts: string[] = [];
  for (const [id, a] of byTarget) {
    // A verified first mover: no move of its runs before any of these attacks, so nothing moves in first.
    if (a.before === 0) continue;
    const target = standing.get(id)!;
    const owner = target.owner;
    const stacks = neighborsOf(graph, id)
      .map((n) => standing.get(n))
      .filter((s): s is LiveTerritory => s !== undefined && !s.fogged && s.owner === owner && (s.armies ?? 0) > guard)
      .map((s) => ({ id: s.territoryId, moves: (s.armies ?? 0) - guard }))
      .sort((x, y) => y.moves - x.moves || x.id - y.id);
    if (!stacks.length) continue;
    const defenders = (target.armies ?? 0) + specialUnitStrength(combatUnits(target.specialUnits)) + stacks.reduce((n, s) => n + s.moves, 0);
    const needs = armiesToTake(defenders, rates);
    if (needs !== null && a.armies >= needs) continue;
    parts.push(
      `${label(a.from)} → ${label(a.to)} with ${a.armies}${
        known ? ` (your move ${a.k}; its ${a.before === 1 ? 'move 1 runs' : `moves 1–${a.before} run`} first)` : ''
      }: player ${input.player?.(owner) ?? owner}'s stacks beside it can move in first (${stacks
        .map((s) => `${label(name(s.id))} ${s.moves} movable`)
        .join(', ')}), ${defenders} defenders before any deploy, which ${needs === null ? 'no attack can take' : `needs ${needs}`}`,
    );
  }
  if (!parts.length) return undefined;
  const order = known
    ? `${known === 'me' ? 'You move' : 'It moves'} first this turn (verified): the moves named run before the attack in the zigzag. `
    : `That happens when it moves first, or when its moves run before the attack in the zigzag. Who moves first this turn is ${
        input.firstMover ? `not verified (read as ${input.firstMover.who === 'me' ? 'you' : 'it'} first)` : 'not known'
      }. `;
  return `Possible bait (#593): ${parts.join('; ')}. ${order}warapp_check_plan tries it with its deploy too (the \`gather\` reply).`;
}
