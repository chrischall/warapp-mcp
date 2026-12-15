// One turn ahead (#156, #172): a territory of mine that no enemy stack touches today can be a
// border tomorrow. For each stack, each territory beside it that it can take this turn (mine or
// neutral), and each territory of mine beyond that one, the two turns are carried out: the stack
// takes the one in between with its deploy (under whichever move order leaves it strongest
// there), then attacks on with the survivors and its next deploy. I am taken to add nothing next
// turn. Each step is a simulated turn under the game's settings, so with One Army Must Stand Guard
// off the stack moves every army both times and arrives whole (#276); with it on, one stays behind
// at each step. Pure and deterministic; the reaches come out in a fixed order (opponents, stacks and
// territories ascending, as the graph lists neighbours).
//
// The one computation behind `warapp_check_plan`'s `exposedNextTurn` (stress.ts, which keeps
// only the reaches that take the territory) and the planner's two-step hold (planner.ts rule 6,
// which keeps what the territory needs against them). `needs` is luck-free (check_plan's measure);
// the planner measures its hold from `power` as its one-step holds are, never below `needs`.

import type { BoardState } from '../board.js';
import { DEFAULT_OFFENSIVE_KILL_RATE, straightKills } from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';
import { prepareTurn, simTerritories, turnAfter, unitsWorth, withOthers, type SimDeploy, type SimOrder, type SimSettings, type TurnPatch } from './turn-sim.js';

interface TwoStepInput {
  graph: MapGraph;
  board: BoardState;
  me: number;
  /** Each opponent and the armies it is expected to deploy each turn. */
  opponents: readonly { id: number; deploy: number }[];
  /** My deploys this turn (default none: the board as it stands). */
  deploys?: readonly { territoryId: number; armies: number }[];
  /** My Emergency Blockades (phase 37) and Blockades (phase 60) this turn (default none). */
  abandons?: readonly { target: number; multiplier: number }[];
  blockades?: readonly { target: number; multiplier: number }[];
  /** My Bombs this turn (phase 30: after the deploys, before the Airlifts and moves; default none). */
  bombs?: readonly number[];
  /** My Airlifts this turn (after the deploys, before the moves; default none). */
  airlifts?: readonly { from: number; to: number; armies: number; commander?: boolean }[];
  /**
   * My attacks and transfers this turn, in order (default none), with their options (#165:
   * attack-only / transfer-only, percentage, commander) so the turn is simulated as submitted.
   */
  moves?: readonly SimOrder[];
  settings?: SimSettings;
  teams?: ReadonlyMap<number, number>;
  /** Who moves first this turn, when known; otherwise both are tried. */
  firstMover?: 'me' | 'opponent';
  /** I play an Order Priority card this turn. */
  orderPriority?: boolean;
  /** Only these of my territories are looked at (default every one I hold after my orders). */
  only?: (territory: number) => boolean;
}

/** A territory of mine a stack two steps away could attack next turn (see the header). */
export interface TwoStepReach {
  territory: number;
  /** Armies on it after my orders and this turn's capture of the territory in between. */
  armies: number;
  opponent: number;
  /** The stack today, and the territory in between that it takes this turn. */
  from: number;
  via: number;
  /** Armies that would attack it next turn: the survivors and the next deploy, less the guard. */
  attackers: number;
  /** That attack's strength: {@link attackers} and the opponent's commander when it comes along. */
  power: number;
  /** Armies it would need to hold against them: one more than that attack can kill (luck-free). */
  needs: number;
  /** That attack takes it as it stands. */
  falls: boolean;
}

const byNum = (a: number, b: number) => a - b;

export function twoStepReaches(input: TwoStepInput): TwoStepReach[] {
  const { graph, board, me, teams } = input;
  const start = simTerritories(board);
  const friendly = (owner: unknown): boolean =>
    owner === me || (typeof owner === 'number' && teams !== undefined && teams.get(owner) !== undefined && teams.get(owner) === teams.get(me));
  const myDeploys: SimDeploy[] = (input.deploys ?? []).map((d) => ({ player: me, territoryId: d.territoryId, armies: d.armies }));
  const myOrders: SimOrder[] = (input.moves ?? []).map((m) => ({ ...m }));
  // My orders are resolved once on their own; each stack's step is that turn with its orders added, which runs again
  // only the orders of mine it can meet (`withOthers`: exactly the whole turn's outcome).
  const prepared = prepareTurn({
    graph,
    board,
    start,
    deploys: myDeploys,
    ...(input.bombs?.length ? { bombs: input.bombs.map((target) => ({ player: me, target })) } : {}),
    ...(input.abandons?.length ? { abandons: input.abandons.map((w) => ({ ...w, player: me })) } : {}),
    ...(input.blockades?.length ? { blockades: input.blockades.map((w) => ({ ...w, player: me })) } : {}),
    ...(input.airlifts?.length ? { airlifts: input.airlifts.map((a) => ({ ...a, player: me })) } : {}),
    player: me,
    orders: myOrders,
    ...(input.settings ? { settings: input.settings } : {}),
    ...(teams ? { teams } : {}),
    ...(input.orderPriority ? { orderPriority: [me] } : {}),
  });
  const simulate = (deploys: SimDeploy[], theirs: { player: number; orders: SimOrder[] }, moveOrder: number[]): TurnPatch =>
    withOthers(prepared, { deploys, orders: [theirs], moveOrder });
  const baseline = prepared.result;
  const mineAfter = new Set([...baseline.territories].filter(([, t]) => t.owner === me).map(([id]) => id));
  const only = input.only ?? (() => true);
  const off = input.settings?.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const firsts: ('me' | 'opponent')[] = input.firstMover !== undefined ? [input.firstMover] : ['me', 'opponent'];
  const out: TwoStepReach[] = [];
  for (const opp of [...input.opponents].sort((a, b) => a.id - b.id)) {
    if (opp.id === me || friendly(opp.id)) continue;
    const deploy = Math.max(0, Math.floor(opp.deploy));
    const theirDeploy = (territoryId: number): SimDeploy[] => (deploy > 0 ? [{ player: opp.id, territoryId, armies: deploy }] : []);
    const stacks = [...start].filter(([, t]) => t.owner === opp.id).map(([id]) => id).sort(byNum);
    for (const from of stacks) {
      const beside = new Set(neighborsOf(graph, from));
      for (const via of beside) {
        const between = start.get(via);
        // The territory in between must be one it can attack and whose defenders are known.
        if (!between || between.owner === 'unknown' || between.owner === opp.id) continue;
        if (typeof between.owner === 'number' && between.owner !== me && teams?.get(between.owner) !== undefined && teams.get(between.owner) === teams.get(opp.id)) continue;
        // Beyond it: territories I hold after my orders that this stack does not touch today.
        const beyond = neighborsOf(graph, via).filter((t) => t !== from && mineAfter.has(t) && !beside.has(t) && only(t));
        if (!beyond.length) continue;
        // This turn: the stack takes it, under whichever move order leaves it strongest there.
        let first: TurnPatch | undefined;
        for (const order1 of firsts) {
          const r = simulate(
            theirDeploy(from),
            { player: opp.id, orders: [{ from, to: via, armies: (start.get(from)?.armies ?? 0) + deploy, withCommander: true, withUnits: true }] },
            order1 === 'me' ? [me, opp.id] : [opp.id, me],
          );
          const held = r.at(via);
          if (held?.owner !== opp.id) continue;
          if (!first || held.armies > (first.at(via)?.armies ?? 0)) first = r;
        }
        if (!first) continue;
        for (const territory of beyond) {
          const there = first.at(territory);
          if (!there || there.owner !== me) continue;
          // Next turn: it deploys there again and attacks on; I add nothing.
          const second = turnAfter(prepared, first, {
            deploys: theirDeploy(via),
            orders: [{ player: opp.id, orders: [{ from: via, to: territory, armies: (first.at(via)?.armies ?? 0) + deploy, withCommander: true, withUnits: true }] }],
            moveOrder: [opp.id],
          });
          const blow = second.log[0];
          if (!blow) continue;
          const attackers = blow.sent;
          const power = attackers + unitsWorth(first.at(via), opp.id, true);
          out.push({
            territory,
            armies: there.armies,
            opponent: opp.id,
            from,
            via,
            attackers,
            power,
            needs: straightKills(power, off) + 1,
            falls: second.at(territory)?.owner !== me,
          });
        }
      }
    }
  }
  return out;
}
