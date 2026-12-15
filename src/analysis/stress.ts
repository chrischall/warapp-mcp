// A stress test for a proposed turn: the plan's orders are resolved (turn-sim.ts) against the
// replies an opponent could make with ONE deploy, and the ones that cost something are
// reported, worst first. Pure and deterministic; ties resolve on ascending ids.
//
// The planner judges each border and each capture by a rule. This judges the whole list of
// orders at once, by carrying the turn out: a border the plan's own transfer emptied, a capture
// that leaves two armies beside a stack, an attack that fails when its target is reinforced.
//
// Replies tried for each opponent (its deploy is the caller's estimate, all of it in one place):
//   attack      deploy on one stack next to a territory I hold (or will hold after my own
//               orders) and attack it with everything that stack can move, its commander too;
//   reinforce   deploy on a territory my plan attacks and sit still;
//   gather      (#593 5c) deploy on a territory my plan attacks and move every stack of its own
//               beside it in first (all each can move, its commander left behind): the bait a
//               lightly held territory beside a big stack is. Tried when one of those stacks can
//               move, with it moving first only and never when I am known to move first, as a dodge
//               is (moving second, its stacks strike what I took: the attack reply covers that);
//   all-attack  every stack with a target attacks at once, the deploy on the largest: once
//               spread (each stack takes the most valuable target no other has taken) and once
//               concentrated (each takes its most valuable target). Tried when two or more
//               stacks have targets: it is what needs no deploy. With `targets` (#274, the
//               commander check), also every stack beside a target converging on it, the
//               deploy on each of them in turn, that stack attacking first.
//   dodge       (#180) a stack my orders attack moves out first, its deploy on it and its
//               commander along, into each exit it can take: its own neighbour, or a neutral or
//               a territory of mine its armies break (luck-free, on the board after my deploys).
//               Run with it moving first only (moving second it is struck where it stands, which
//               the other replies cover), so never when I am known to move first; an order of
//               mine from a territory it took first does nothing (turn-sim.ts). A dodge into my
//               territory is the `attack` reply moving first and is not run twice. `dodges`
//               lists every one tried: what it took, the armies that got away, and what my
//               strike then hit. A stack with nothing to move of its own (its armies less the
//               guard 0, no commander) is not tried: it has nothing to get away. A player my orders finish off unanswered (its commander killed,
//               or, on a board with no fog, nothing left) that a reply keeps in the game is
//               `eliminationsFailed`: the reply the end of a game turns on.
//   joint       (#180) two opponents strike one territory of mine (now, or after my orders)
//               together, each from its largest stack beside it with its deploy: teammates
//               always, any two opponents in a free-for-all only when I lead (`leader`, the
//               caller's call: they gang up on the leader), and #680 any two at peace by a pact I am not
//               in (`pacts`, marked `pact`: counted in `safe` as teammates are). Both relative orders are tried, with
//               me first and with me last. `jointFalls` lists the territories that fall to some
//               pair, with the armies they would need to hold (luck-free: one more than the two
//               attacks together kill; armies alone, a commander of mine there not counted).
//   chain       (#180) under Multi-Attack, a stack's survivors carry on: after a capture they
//               attack again, less the guard. For each stack (its deploy on it, its commander
//               left behind) the chains through territories not its own or a teammate's (and
//               not in the fog) are searched on the exact combat model, at most
//               CHAIN_MAX_STEPS attacks deep and CHAIN_MAX_NODES attacks tried, on the board
//               after my deploys; the one of two attacks or more that takes the most of mine
//               (the income it breaks, then territories, then the shortest, then the first
//               found in ascending ids) is tried.
// Each is run with me moving first and with the opponent moving first, unless the first mover
// is known; runs that end the same are reported once.
//
// Local Deployment (#180, `localDeployments`): every reply's deploy is bounded as the planner
// bounds it (#128, #293; local-deploy.ts `enemyDeployReaching`): the opponent's free income plus the
// pools of the bonuses it could hold (no member shown with another owner) that contain the territory
// deployed on; a deploy figure above that never lands on one territory, except with per-territory
// income (`perTerritoryIncome`), where what no bonus it could hold carries may land anywhere.
//
// One turn ahead (`exposedNextTurn`, computed by lookahead.ts, which the planner shares): a territory of mine that no enemy stack touches today can
// be a border tomorrow. For each stack, each territory beside it that it can take this turn (mine
// or neutral), and each territory of mine beyond that one, the two turns are carried out: the
// stack takes the one in between with its deploy, then attacks on with the survivors and its next
// deploy. A territory that falls is listed with the armies it would need to hold. I am taken to
// add nothing next turn: it shows what the orders leave exposed, not what will happen.
//
// Truces (B2 T6, `truces`): a partner stays among the opponents, so `safe` still means safe against a
// break. A reply in which a partner attacks a territory of mine its truce covers (any order of its, a
// chain's path or a dodge into it included) is marked `breaksTruce`, and `safeIfTruceHolds` is the
// verdict over the other replies alone (`null` when none is left to try). A reply that mixes a break
// with attacks elsewhere (every stack at once) is left out whole: its attacks elsewhere are each tried
// alone too.
//
// What this does NOT cover, so "safe" is only ever "safe against these": stacks hidden by fog,
// armies included (`blindBorders` lists my territories at the start of the turn next to them, and
// `blindCaptures` the territories my orders take beside them), a deploy split over
// several stacks, two opponents together other than on one territory of mine (and two
// free-for-all opponents at all unless I lead), more than one chain per stack, cards, and an
// opponent that deploys more than the estimate. When no reply could be tried at all, `safe` is
// `null`: nothing is known.

import type { BoardState } from '../board.js';
import { bonusTerritories } from './bonuses.js';
import { breaksLuckFree, searchChains } from './chains.js';
import { DEFAULT_DEFENSIVE_KILL_RATE, DEFAULT_OFFENSIVE_KILL_RATE, straightKills } from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';
import { couldHoldBonusPools, enemyDeployReaching, freeIncome } from './local-deploy.js';
import { twoStepReaches } from './lookahead.js';
import { DEFAULT_BASE_INCOME } from './player.js';
import { ownerShown } from './plan/shared.js';
import {
  prepareTurn,
  roundHalfDown,
  simTerritories,
  unitsWorth,
  withOthers,
  type SimDeploy,
  type SimEvent,
  type SimOrder,
  type SimResult,
  type SimSettings,
  type SimTerritory,
  type SimUnit,
  type TurnPatch,
} from './turn-sim.js';

interface StressOpponent {
  id: number;
  /** Armies it is expected to deploy this turn. */
  deploy: number;
  /** Its base income: under Local Deployment, what it may deploy anywhere (never below {@link DEFAULT_BASE_INCOME}). */
  base?: number;
  /** #293: the Reinforcement card armies its deploy counts: under Local Deployment, free like the base. */
  card?: number;
}

export interface StressInput {
  graph: MapGraph;
  board: BoardState;
  me: number;
  deploys: readonly { territoryId: number; armies: number }[];
  /**
   * My Airlift card plays (owner request 2026-11-24): run after every deploy (mine and each reply's) and before
   * every move, the source losing the armies and the destination gaining them, which cannot move again that turn.
   */
  airlifts?: readonly { from: number; to: number; armies: number; commander?: boolean }[];
  /** My Emergency Blockades (phase 37) and Blockades (phase 60): the territory, given up on purpose, and its wall's multiplier. */
  abandons?: readonly { target: number; multiplier: number }[];
  blockades?: readonly { target: number; multiplier: number }[];
  /** My Bombs (their targets): phase 30, after every deploy, before the Airlifts and every move; the target keeps half, rounded down. */
  bombs?: readonly number[];
  /** My attacks and transfers, in the order they will be submitted, with their options (#165). */
  moves: readonly SimOrder[];
  opponents: readonly StressOpponent[];
  settings?: SimSettings;
  teams?: ReadonlyMap<number, number>;
  /** Who moves first this turn, when known (me, or the opponent replying); otherwise both are tried. */
  firstMover?: 'me' | 'opponent';
  /** I play an Order Priority card this turn (my first order runs before everything). */
  orderPriority?: boolean;
  /** #997: attacks a Diplomacy card in effect cancels (turn-sim's `blockedAttacks`), in the baseline and every reply. */
  blockedAttacks?: readonly { player: number; against: number }[];
  /** Most replies listed (default {@link DEFAULT_MAX_REPLIES}); `harmful` counts them all. */
  maxReplies?: number;
  /** Also look one turn ahead (`exposedNextTurn`); default `true`. */
  lookAhead?: boolean;
  /** The game has Local Deployment: each opponent's deploy is bounded by where it lands (#180). */
  localDeployments?: boolean;
  /**
   * #293 review: the game has per-territory income (`BonusArmyPer`): under Local Deployment what an
   * opponent's deploy holds beyond every bonus it could hold may land anywhere ({@link enemyDeployReaching}).
   */
  perTerritoryIncome?: boolean;
  /** #433: the game's base income, the floor of an opponent's free income under Local Deployment (default {@link DEFAULT_BASE_INCOME}). */
  baseIncome?: number;
  /** I lead a free-for-all: any two opponents may strike one territory of mine together (#180). */
  leader?: boolean;
  /**
   * #680: pairs of opponents at peace by a pact I am not in (a reported pact, a Diplomacy card or a Diplomacy 2
   * alliance between them): each pair is tried striking one territory of mine together, as teammates are, and the
   * joint reply and fall are marked `pact`. They count in `safe` as a teammates' joint strike does.
   */
  pacts?: readonly (readonly [number, number])[];
  /**
   * B2 T6: the truces in force — each partner and the territories of mine its truce covers. A partner
   * is still tried; replies that break a truce are marked, and `safeIfTruceHolds` leaves them out.
   */
  truces?: readonly { player: number; covered: readonly number[] }[];
  /**
   * #274: try only the replies that strike one of these territories (an order of theirs, a chain's
   * path or a joint strike onto it); `considered`, `safe` and the rest count those alone. The look-ahead
   * is unaffected (turn it off with `lookAhead: false`).
   */
  targets?: readonly number[];
}

const DEFAULT_MAX_REPLIES = 8;
/** The chain search's caps (#180), shared with the planner (chains.ts, #199). */
export { CHAIN_MAX_NODES, CHAIN_MAX_STEPS } from './chains.js';

type StressReplyKind = 'attack' | 'reinforce' | 'gather' | 'all-attack' | 'dodge' | 'joint' | 'chain';

export interface StressReply {
  opponent: number;
  kind: StressReplyKind;
  /** Where its deploy went, and how much. */
  deployTo: number;
  deploy: number;
  /**
   * `attack`, `dodge`, `chain` (its first attack), `joint` (the first opponent's attack): the
   * order, and the armies that actually left.
   */
  from?: number;
  to?: number;
  armies?: number;
  /** `all-attack`, `joint`: every order tried. */
  attacks?: { from: number; to: number }[];
  /** `gather`: each stack that moved into the target, and the armies that actually arrived. */
  movedIn?: { from: number; armies: number }[];
  /** `joint`: the second opponent, its deploy and where it went. */
  partner?: number;
  partnerDeployTo?: number;
  partnerDeploy?: number;
  /** `joint`: which of the two moved first for this outcome; absent when it ends the same either way. */
  firstOpponent?: number;
  /** #680 `joint`: the two are at peace by a pact I am not in (not teammates). */
  pact?: true;
  /** `chain`: the stack, then every territory it attacks in turn. */
  path?: number[];
  /** Who has to move first for this outcome; absent when it ends the same either way. */
  firstMover?: 'me' | 'opponent';
  /** Territories I held at the start of the turn and no longer hold. */
  lost: number[];
  /** Territories my plan takes that this reply stops it taking. */
  capturesFailed: number[];
  /** Territories my plan takes that are taken back before the turn ends. */
  retaken: number[];
  /** Bonuses I would hold after my plan and do not hold after this reply. */
  bonusesLost: { id: number; value: number }[];
  incomeLost: number;
  commanderLost: boolean;
  /** Players my plan leaves with nothing (or kills the commander of) that this reply keeps in the game (#180). */
  eliminationsFailed: number[];
  /** Armies each side ends with, against the plan going unanswered (negative: fewer). */
  myArmies: number;
  theirArmies: number;
  /** B2 T6: a truce partner attacks a territory of mine its truce covers (only with `truces`). */
  breaksTruce?: true;
}

/** A stack my orders attack, moving out first (#180): see the header. */
export interface StressDodge {
  opponent: number;
  stack: number;
  exit: number;
  exitOwner: 'own' | 'neutral' | 'mine';
  /** Its own armies on the stack at the start of the turn (before its deploy). */
  armies: number;
  /** Its deploy estimate there, at most. */
  deploy: number;
  /** Armies that left the stack. */
  sent: number;
  /** It holds the exit at the end, having moved in or taken it. */
  took: boolean;
  /** Its armies on the exit at the end (0 when it does not hold it). */
  escaped: number;
  /** Its commander went along and lives there. */
  commander: boolean;
  /** My orders onto the stack's territory, as they ran. */
  strikes: { from: number; result: SimEvent['result']; sent: number }[];
  /** It costs me something (it is then among the replies too). */
  harmful: boolean;
}

/** A territory of mine two opponents take together (#180): see the header. */
export interface StressJoint {
  territory: number;
  /** Armies on it after my orders, unanswered. */
  armies: number;
  opponents: [number, number];
  /** Each one's stack, and the armies it attacks with (its deploy included, less the guard). */
  from: [number, number];
  attackers: [number, number];
  /** Armies it would need to hold against both (luck-free). */
  needs: number;
  bonusesLost: { id: number; value: number }[];
  incomeLost: number;
  /** #680: the two are at peace by a pact I am not in (not teammates). */
  pact?: true;
}

/** A territory of mine that a stack two steps away could take next turn (see the header). */
export interface StressExposure {
  territory: number;
  /** Armies on it after my orders and this turn's reply. */
  armies: number;
  opponent: number;
  /** The stack today, and the territory in between that it takes this turn. */
  from: number;
  via: number;
  /** Armies that would attack it next turn: the survivors and the next deploy, less the guard. */
  attackers: number;
  /** Armies it would need to hold against them. */
  needs: number;
  /** Bonuses I would hold after my plan that go with it. */
  bonusesLost: { id: number; value: number }[];
  incomeLost: number;
  /** #376, only with `truces`: it falls only if a truce partner breaks the truce (listed after the rest). */
  breaksTruce?: true;
}

interface StressReport {
  /** `false` under luck or weighted rounding: battles were resolved at their expectation. */
  exact: boolean;
  /** Unstated rules an outcome rested on (see turn-sim.ts). */
  assumptions: string[];
  /** The plan with nobody answering: what it takes, what it holds, and each order's result. */
  baseline: {
    /** Territories my orders take and hold, nobody answering. */
    captured: number[];
    /** Targets of a failed attack of mine that no later order of mine took. */
    failed: number[];
    /** Targets of a failed attack of mine that a later order of mine took (the softener before a finisher). */
    softened: number[];
    heldBonuses: number[];
    log: SimEvent[];
    /** #791 item 9: every territory after the orders, nobody answering (what warapp_check_plan's `staging` reads). */
    after: ReadonlyMap<number, SimTerritory>;
  };
  /** Replies tried (each under one or more move orders: `runs` counts those). */
  considered: number;
  runs: number;
  /** Replies that cost a territory, a capture, a bonus, an elimination or my commander under some move order. */
  harmful: number;
  /** The most damaging of them, worst first, at most `maxReplies`. */
  replies: StressReply[];
  worst?: StressReply;
  /**
   * Everything some single reply costs, with the number of outcomes that cost it. Only one of
   * them happens: one deploy, one place. Outcomes that kill my commander are counted under
   * `commander` alone (everything goes with it).
   */
  atRisk: {
    commander: number;
    territories: { id: number; replies: number }[];
    captures: { id: number; replies: number }[];
    bonuses: { id: number; value: number; replies: number }[];
  };
  /** Every dodge tried (#180), by opponent, stack and exit. */
  dodges: StressDodge[];
  /** Territories two opponents take together (#180), costliest first, one per territory. */
  jointFalls: StressJoint[];
  /** Territories I hold at the start of the turn next to one whose owner or armies are hidden: nothing there was tested. */
  blindBorders: number[];
  /** Territories my orders take next to one whose owner or armies are hidden (not in `blindBorders`). */
  blindCaptures: number[];
  /**
   * One turn ahead: territories no enemy stack touches now that one could take next turn by
   * first taking the territory in between, if I add nothing. Costliest first. This turn's
   * `safe` does not count them.
   */
  exposedNextTurn: StressExposure[];
  /**
   * `true`: no reply tried costs anything (it says nothing about `blindBorders`). `false`: one
   * does. `null`: no reply could be tried, so nothing is known.
   */
  safe: boolean | null;
  /**
   * B2 T6, only with `truces`: `safe` over the replies that break no truce — `null` when every reply
   * tried is a break (or none could be tried).
   */
  safeIfTruceHolds?: boolean | null;
}

const byNum = (a: number, b: number) => a - b;

/** One opponent's part in a reply. */
interface Side {
  player: number;
  deployTo: number;
  deploy: number;
  orders: SimOrder[];
}

interface Candidate extends Side {
  kind: StressReplyKind;
  /** `joint`: the second opponent. */
  partner?: Side;
  /** #680 `joint`: the pair is at peace by a pact. */
  pact?: true;
  path?: number[];
  /** Read as a dodge too (an `attack` reply into my territory is one, moving first). */
  dodge?: { stack: number; exit: number; exitOwner: StressDodge['exitOwner'] };
}

interface Run {
  firstMover: 'me' | 'opponent';
  moveOrder: number[];
  firstOpponent?: number;
}

export function stressPlan(input: StressInput): StressReport {
  const { graph, board, me } = input;
  const start = simTerritories(board);
  const teams = input.teams;
  const sameTeam = (a: number, b: number): boolean => teams !== undefined && teams.get(a) !== undefined && teams.get(a) === teams.get(b);
  const friendly = (owner: unknown): boolean => owner === me || (typeof owner === 'number' && sameTeam(owner, me));
  const off = input.settings?.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const def = input.settings?.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE;
  const guard = input.settings?.oneArmyStandsGuard === false ? 0 : 1;

  const myDeploys: SimDeploy[] = input.deploys.map((d) => ({ player: me, territoryId: d.territoryId, armies: d.armies }));
  const myOrders: SimOrder[] = input.moves.map((m) => ({ ...m }));
  const myAirlifts = (input.airlifts ?? []).map((a) => ({ ...a, player: me }));
  // My orders are resolved once on their own; each reply is that turn with the opponents' orders added, which runs
  // again only the orders of mine theirs can meet (`withOthers`: exactly the whole turn's outcome).
  const prepared = prepareTurn({
    graph,
    board,
    start,
    deploys: myDeploys,
    ...(input.bombs?.length ? { bombs: input.bombs.map((target) => ({ player: me, target })) } : {}),
    ...(input.abandons?.length ? { abandons: input.abandons.map((w) => ({ ...w, player: me })) } : {}),
    ...(input.blockades?.length ? { blockades: input.blockades.map((w) => ({ ...w, player: me })) } : {}),
    ...(myAirlifts.length ? { airlifts: myAirlifts } : {}),
    player: me,
    orders: myOrders,
    ...(input.settings ? { settings: input.settings } : {}),
    ...(teams ? { teams } : {}),
    ...(input.orderPriority ? { orderPriority: [me] } : {}),
    ...(input.blockedAttacks?.length ? { blockedAttacks: input.blockedAttacks } : {}),
  });
  const simulate = (sides: readonly Side[], moveOrder: number[]): TurnPatch =>
    withOthers(prepared, {
      deploys: sides.flatMap((x) => (x.deploy > 0 ? [{ player: x.player, territoryId: x.deployTo, armies: x.deploy }] : [])),
      orders: sides.map((x) => ({ player: x.player, orders: x.orders })),
      moveOrder,
    });

  const baseline = prepared.result;
  // A territory I wall off (an Emergency Blockade or a Blockade) is given up on purpose: never a loss to a reply.
  const walled = new Set([...(input.abandons ?? []), ...(input.blockades ?? [])].map((w) => w.target));
  const mineAtStart = new Set([...start].filter(([id, t]) => t.owner === me && !walled.has(id)).map(([id]) => id));
  const mineAfter = (r: SimResult): Set<number> => new Set([...r.territories].filter(([, t]) => t.owner === me).map(([id]) => id));
  const baseMine = mineAfter(baseline);
  const planned = [...baseMine].filter((id) => !mineAtStart.has(id)).sort(byNum);
  const mineEither = new Set([...mineAtStart, ...baseMine]);

  const bonusIds = [...graph.bonusById.keys()].sort(byNum);
  const heldBonuses = (held: ReadonlySet<number>): number[] =>
    bonusIds.filter((id) => {
      const ts = bonusTerritories(graph, id);
      return ts.length > 0 && ts.every((t) => held.has(t));
    });
  const baseBonuses = heldBonuses(baseMine);
  const bonusValue = (id: number): number => graph.bonusById.get(id)?.value ?? 0;
  /** Each territory's bonuses among those I hold after my plan. */
  const baseBonusesOf = new Map<number, number[]>();
  for (const b of baseBonuses) {
    for (const t of new Set(bonusTerritories(graph, b))) baseBonusesOf.set(t, [...(baseBonusesOf.get(t) ?? []), b]);
  }
  /** My bonuses (after my plan) that go with any of these territories, in id order. */
  const bonusesWith = (ids: readonly number[]): number[] =>
    ids.length === 1 ? (baseBonusesOf.get(ids[0]!) ?? []) : [...new Set(ids.flatMap((t) => baseBonusesOf.get(t) ?? []))].sort(byNum);
  /** What a territory is worth to an attacker choosing a target: the bonuses of mine it breaks. */
  const worth = (id: number): number => bonusesWith([id]).reduce((n, b) => n + bonusValue(b), 0);

  const holdsAny = (r: SimResult, player: number): boolean => [...r.territories.values()].some((t) => t.owner === player);

  const besideFog = (id: number): boolean => neighborsOf(graph, id).some((n) => start.get(n)?.owner === 'unknown');
  const blindBorders = [...mineAtStart].filter(besideFog).sort(byNum);
  const blindCaptures = planned.filter(besideFog);

  // Local Deployment (#180, #293): each opponent's bonuses it could hold pay only into their own territories.
  const onBoard = new Map(board.territories.map((t) => [t.territoryId, t]));
  const shownOwner = (t: number): number | null | undefined => {
    const o = ownerShown(onBoard.get(t))?.owner;
    return o === undefined ? undefined : o.kind === 'player' ? o.playerId : null;
  };
  const pools = input.localDeployments ? couldHoldBonusPools(graph, input.opponents.map((o) => o.id), shownOwner) : undefined;
  const deployOn = (opp: StressOpponent, on: number): number => {
    const all = Math.max(0, Math.floor(opp.deploy));
    return pools ? enemyDeployReaching(all, freeIncome(opp.base ?? 0, input.baseIncome ?? DEFAULT_BASE_INCOME, opp.card ?? 0), pools.get(opp.id) ?? [], [on], input.perTerritoryIncome === true) : all;
  };

  /** Luck-free: `sent` armies (and a commander, when it goes along) take `t` as it stands. */
  const breaks = (sent: number, withCommander: boolean, t: SimTerritory | undefined, units: readonly SimUnit[] = []): boolean =>
    breaksLuckFree(sent, withCommander, t, { offensiveKillRate: off, defensiveKillRate: def }, units);
  /** The board after my deploys: what dodges and chains are searched on. */
  const afterMyDeploys = new Map([...start].map(([id, t]) => [id, { ...t }]));
  for (const d of myDeploys) {
    const c = afterMyDeploys.get(d.territoryId);
    if (c && c.owner === me && d.armies > 0) c.armies += d.armies;
  }
  // My Bombs (phase 30) halve their targets after every deploy, before the Airlifts and moves.
  for (const t of input.bombs ?? []) {
    const c = afterMyDeploys.get(t);
    if (c && c.owner !== 'unknown' && c.owner !== me) c.armies = Math.floor(c.armies / 2);
  }
  // My Emergency Blockades (phase 37) wall their territories before the moves.
  for (const w of input.abandons ?? []) {
    const c = afterMyDeploys.get(w.target);
    if (c && c.owner !== 'unknown') {
      c.owner = 'neutral';
      c.armies = roundHalfDown(c.armies * w.multiplier);
      delete c.commander;
    }
  }
  // My Airlifts land before any move, so the dodges and chains are searched on the board after them too.
  for (const a of myAirlifts) {
    const src = afterMyDeploys.get(a.from);
    const dst = afterMyDeploys.get(a.to);
    if (!src || !dst || a.from === a.to || src.owner !== me || !friendly(dst.owner)) continue;
    const sent = Math.max(0, Math.min(Math.floor(a.armies), src.armies));
    src.armies -= sent;
    dst.armies += sent;
    if (a.commander && src.commander === me && dst.owner === me) {
      delete src.commander;
      dst.commander = me;
    }
  }
  const allOf = (s: number, deploy: number): number => (start.get(s)?.armies ?? 0) + deploy;
  /** Each player's stacks on the board, in id order. */
  const stacksBy = new Map<number, number[]>();
  for (const [t, at] of start) if (typeof at.owner === 'number') stacksBy.set(at.owner, [...(stacksBy.get(at.owner) ?? []), t]);
  for (const ts of stacksBy.values()) ts.sort(byNum);
  const stacksOf = (id: number): readonly number[] => stacksBy.get(id) ?? [];

  /** The best chain out of `s` (see the header), or none of two attacks or more that takes a territory of mine. */
  const chainFrom = (opp: number, s: number, dep: number): Candidate | undefined => {
    const first = Math.max(0, allOf(s, dep) - guard);
    if (first <= 0) return undefined;
    let best: { path: number[]; sends: number[]; income: number; mine: number } | undefined;
    const hostile = (owner: SimTerritory['owner']): boolean => owner === 'neutral' || (typeof owner === 'number' && owner !== opp && !sameTeam(owner, opp));
    searchChains({
      graph,
      territories: afterMyDeploys,
      from: s,
      sending: first,
      guard,
      offensiveKillRate: off,
      defensiveKillRate: def,
      hostile: (_id, t) => hostile(t.owner),
      onAttack: ({ path: p, sends: sd, captured }) => {
        if (!captured) return;
        const took = p.slice(1).filter((x) => mineEither.has(x));
        if (p.length >= 3 && took.length) {
          const income = bonusesWith(took).reduce((k, b) => k + Math.max(0, bonusValue(b)), 0);
          const better =
            !best ||
            income > best.income ||
            (income === best.income && (took.length > best.mine || (took.length === best.mine && p.length < best.path.length)));
          if (better) best = { path: [...p], sends: [...sd], income, mine: took.length };
        }
      },
    });
    if (!best) return undefined;
    const b = best;
    // The first order asks for everything (the resolver sends what can move); each next one the survivors less the guard.
    const orders: SimOrder[] = b.path.slice(1).map((to, i) => ({ from: b.path[i]!, to, armies: i === 0 ? allOf(s, dep) : b.sends[i]! }));
    return { player: opp, kind: 'chain', deployTo: s, deploy: dep, orders, path: b.path };
  };

  // ---- the replies to try ----
  const candidates: Candidate[] = [];
  const myTargets = new Set(input.moves.map((m) => m.to));
  const opponents = [...input.opponents].sort((a, b) => a.id - b.id).filter((o) => o.id !== me && !friendly(o.id));
  for (const opp of opponents) {
    const stacks = stacksOf(opp.id);
    /** For each stack, my territories (now, or after my plan) it touches. */
    const reach = new Map<number, number[]>();
    for (const s of stacks) {
      const ts = neighborsOf(graph, s).filter((n) => mineEither.has(n));
      if (ts.length) reach.set(s, ts);
    }
    const attacks = new Map<string, Candidate>();
    for (const [s, ts] of reach) {
      const dep = deployOn(opp, s);
      for (const t of ts) {
        const c: Candidate = { player: opp.id, kind: 'attack', deployTo: s, deploy: dep, orders: [{ from: s, to: t, armies: allOf(s, dep), withCommander: true, withUnits: true }] };
        attacks.set(`${s}>${t}`, c);
        candidates.push(c);
      }
    }
    for (const s of stacks) {
      const dep = deployOn(opp, s);
      if (myTargets.has(s) && dep > 0) candidates.push({ player: opp.id, kind: 'reinforce', deployTo: s, deploy: dep, orders: [] });
      // #593 5c: its stacks beside the target move in first, largest first.
      if (myTargets.has(s) && input.firstMover !== 'me') {
        const beside = neighborsOf(graph, s)
          .filter((n) => start.get(n)?.owner === opp.id && (start.get(n)?.armies ?? 0) > guard)
          .sort((a, b) => (start.get(b)?.armies ?? 0) - (start.get(a)?.armies ?? 0) || a - b);
        if (beside.length) {
          candidates.push({ player: opp.id, kind: 'gather', deployTo: s, deploy: dep, orders: beside.map((n) => ({ from: n, to: s, armies: allOf(n, 0) })) });
        }
      }
    }
    if (reach.size >= 2) {
      const bySize = [...reach.keys()].sort((a, b) => (start.get(b)?.armies ?? 0) - (start.get(a)?.armies ?? 0) || a - b);
      const largest = bySize[0]!;
      const dep = deployOn(opp, largest);
      const ranked = (st: number): number[] => [...reach.get(st)!].sort((a, b) => worth(b) - worth(a) || a - b);
      const ordersFor = (choice: ReadonlyMap<number, number>): SimOrder[] =>
        [...reach.keys()].map((st) => ({
          from: st,
          to: choice.get(st)!,
          armies: allOf(st, st === largest ? dep : 0),
          withCommander: true,
          withUnits: true,
        }));
      // Spread: largest stack first, each taking its most valuable target no other stack has
      // taken yet, so two stacks that reach the same two territories hit both.
      const taken = new Set<number>();
      const spread = new Map<number, number>();
      for (const st of bySize) {
        const ts = ranked(st);
        const pick = ts.find((t) => !taken.has(t)) ?? ts[0]!;
        taken.add(pick);
        spread.set(st, pick);
      }
      // Concentrated: every stack on its most valuable target, so several fall on one.
      const together = new Map([...reach.keys()].map((st) => [st, ranked(st)[0]!]));
      const variants = [ordersFor(spread), ordersFor(together)];
      const same = JSON.stringify(variants[0]) === JSON.stringify(variants[1]);
      for (const orders of same ? [variants[0]!] : variants) {
        candidates.push({ player: opp.id, kind: 'all-attack', deployTo: largest, deploy: dep, orders });
      }
    }
    // #274 review 2: with `targets` (the commander check), every stack beside a target converges on
    // it, the deploy on each in turn and that stack attacking first: the all-attack above puts the
    // deploy on the largest stack, which may face another territory altogether.
    for (const t of input.targets ? [...new Set(input.targets)].sort(byNum) : []) {
      const beside = [...reach].filter(([, ts]) => ts.includes(t)).map(([st]) => st);
      if (beside.length < 2) continue;
      const bySize = [...beside].sort((a, b) => (start.get(b)?.armies ?? 0) - (start.get(a)?.armies ?? 0) || a - b);
      for (const d of bySize) {
        const dep = deployOn(opp, d);
        const orders = [d, ...bySize.filter((x) => x !== d)].map((st) => ({ from: st, to: t, armies: allOf(st, st === d ? dep : 0), withCommander: true, withUnits: true }));
        const key = JSON.stringify([d, orders]);
        if (candidates.some((c) => c.kind === 'all-attack' && c.player === opp.id && JSON.stringify([c.deployTo, c.orders]) === key)) continue;
        candidates.push({ player: opp.id, kind: 'all-attack', deployTo: d, deploy: dep, orders });
      }
    }
    // Dodge (#180): a stack my orders attack moves out first, never when I am known to move first.
    if (input.firstMover !== 'me') {
      for (const s of stacks.filter((x) => myTargets.has(x))) {
        const dep = deployOn(opp, s);
        const withCommander = start.get(s)?.commander === opp.id;
        const units = start.get(s)?.units?.filter((u) => u.owner === opp.id) ?? [];
        // Nothing of its own to move (the guard aside), no commander and no unit: nothing gets away.
        if (!withCommander && !units.length && (start.get(s)?.armies ?? 0) - guard <= 0) continue;
        for (const exit of [...neighborsOf(graph, s)].sort(byNum)) {
          const t = afterMyDeploys.get(exit);
          if (!t || t.owner === 'unknown') continue;
          const exitOwner: StressDodge['exitOwner'] | undefined =
            t.owner === opp.id ? 'own' : t.owner === 'neutral' ? 'neutral' : t.owner === me ? 'mine' : undefined;
          if (exitOwner === undefined) continue;
          if (exitOwner !== 'own' && !breaks(Math.max(0, allOf(s, dep) - guard), withCommander, t, units)) continue;
          const dodge = { stack: s, exit, exitOwner };
          // Into my territory it is the attack reply, moving first: read the dodge from that run.
          const same = attacks.get(`${s}>${exit}`);
          if (same) same.dodge = dodge;
          else candidates.push({ player: opp.id, kind: 'dodge', deployTo: s, deploy: dep, orders: [{ from: s, to: exit, armies: allOf(s, dep), withCommander: true, withUnits: true }], dodge });
        }
      }
    }
    // Chains (#180): under Multi-Attack, survivors carry on.
    if (input.settings?.multiAttack) {
      for (const s of stacks) {
        const c = chainFrom(opp.id, s, deployOn(opp, s));
        if (c) candidates.push(c);
      }
    }
  }

  // Joint (#180): two opponents on one territory of mine.
  const pactKeys = new Set((input.pacts ?? []).map(([x, y]) => `${Math.min(x, y)},${Math.max(x, y)}`));
  /** Per opponent: each territory of mine (now, or after my plan) and the largest of its stacks beside it. */
  const largestBy = new Map<number, Map<number, number>>();
  const largestBeside = (id: number, t: number): number | undefined => {
    let beside = largestBy.get(id);
    if (!beside) {
      beside = new Map();
      for (const st of stacksOf(id)) {
        for (const n of neighborsOf(graph, st)) {
          if (!mineEither.has(n)) continue;
          const known = beside.get(n);
          // The largest, the lowest id among equals (the stacks come in id order).
          if (known === undefined || (start.get(st)?.armies ?? 0) > (start.get(known)?.armies ?? 0)) beside.set(n, st);
        }
      }
      largestBy.set(id, beside);
    }
    return beside.get(t);
  };
  for (let i = 0; i < opponents.length; i++) {
    for (let j = i + 1; j < opponents.length; j++) {
      const [a, b] = [opponents[i]!, opponents[j]!];
      const atPeace = !sameTeam(a.id, b.id) && pactKeys.has(`${Math.min(a.id, b.id)},${Math.max(a.id, b.id)}`);
      if (!sameTeam(a.id, b.id) && !input.leader && !atPeace) continue;
      for (const t of [...mineEither].sort(byNum)) {
        const [sa, sb] = [largestBeside(a.id, t), largestBeside(b.id, t)];
        if (sa === undefined || sb === undefined) continue;
        const side = (o: StressOpponent, s: number): Side => {
          const dep = deployOn(o, s);
          return { player: o.id, deployTo: s, deploy: dep, orders: [{ from: s, to: t, armies: allOf(s, dep), withCommander: true, withUnits: true }] };
        };
        candidates.push({ ...side(a, sa), kind: 'joint', partner: side(b, sb), ...(atPeace ? { pact: true as const } : {}) });
      }
    }
  }

  // #274: only the replies that strike the territories asked about.
  if (input.targets) {
    const wanted = new Set(input.targets);
    const strikes = (x: Side, path?: readonly number[]) => x.orders.some((o) => wanted.has(o.to)) || (path ?? []).some((t) => wanted.has(t));
    const kept = candidates.filter((c) => strikes(c, c.path) || (c.partner !== undefined && strikes(c.partner)));
    candidates.length = 0;
    candidates.push(...kept);
  }

  // ---- B2 T6: which replies break a truce ----
  const covers = new Map<number, Set<number>>();
  for (const t of input.truces ?? []) covers.set(t.player, new Set([...(covers.get(t.player) ?? []), ...t.covered]));
  const sideBreaks = (x: Side, path?: readonly number[]): boolean => {
    const c = covers.get(x.player);
    return c !== undefined && (x.orders.some((o) => c.has(o.to)) || (path ?? []).some((t) => c.has(t)));
  };
  const breaksTruce = (c: Candidate): boolean => sideBreaks(c, c.path) || (c.partner !== undefined && sideBreaks(c.partner));

  // ---- run them ----
  const assumptions = new Set(baseline.assumptions);
  const baseCaptured = new Set(baseline.log.filter((e) => e.player === me && e.result === 'captured').map((e) => e.to));
  /**
   * Players my plan kills the commander of, or leaves with nothing — only on a board with no fog:
   * with fog, a player may hold territories nobody sees.
   */
  const noFog = [...start.values()].every((t) => t.owner !== 'unknown');
  const finished = [...new Set([...start.values()].flatMap((t) => (typeof t.owner === 'number' && t.owner !== me ? [t.owner] : [])))]
    .filter((p) => baseline.eliminated.includes(p) || (noFog && !holdsAny(baseline, p)))
    .sort(byNum);
  const finishedSet = new Set(finished);
  const plannedSet = new Set(planned);
  /** What my own orders already cost me of what I held at the start (a failed walk-out never does; kept for exactness). */
  const lostAlone = [...mineAtStart].filter((id) => !baseMine.has(id));
  let runs = 0;
  let harmfulCandidates = 0;
  /** B2 T6: replies that break no truce, and those of them that cost something. */
  let keptCandidates = 0;
  let harmfulKept = 0;
  const harmful: StressReply[] = [];
  const dodges: StressDodge[] = [];
  const joints = new Map<number, StressJoint>();

  /**
   * What a reply costs, read from the territories it may have changed (`r.touched`): every other one ended as it
   * does with my orders alone, so each count is the baseline's, moved by those territories.
   */
  const judge = (c: Candidate, r: TurnPatch, run: Run): StressReply | undefined => {
    const sides: Side[] = [c, ...(c.partner ? [c.partner] : [])];
    const theirs = (o: unknown) => sides.some((x) => x.player === o);
    const lostNow = new Set<number>();
    const goneNow: number[] = [];
    const broken = new Set<number>();
    const holding = new Set<number>();
    let myArmies = 0;
    let theirArmies = 0;
    for (const id of r.touched) {
      const now = r.at(id)!;
      const alone = baseline.territories.get(id);
      if (now.owner === me) myArmies += now.armies;
      else {
        if (mineAtStart.has(id)) lostNow.add(id);
        if (plannedSet.has(id)) goneNow.push(id);
        if (baseMine.has(id)) for (const b of baseBonusesOf.get(id) ?? []) broken.add(b);
        if (theirs(now.owner)) theirArmies += now.armies;
        if (typeof now.owner === 'number' && finishedSet.has(now.owner)) holding.add(now.owner);
      }
      if (alone?.owner === me) myArmies -= alone.armies;
      else if (alone && theirs(alone.owner)) theirArmies -= alone.armies;
    }
    for (const id of lostAlone) if (r.at(id)?.owner !== me) lostNow.add(id);
    const lost = [...lostNow].sort(byNum);
    const tookHere = new Set(r.log.filter((e) => e.player === me && e.result === 'captured').map((e) => e.to));
    const commanderLost = r.eliminated.includes(me);
    // With my commander gone everything is: which captures stuck no longer means anything.
    const gone = commanderLost ? [] : goneNow.sort(byNum);
    const retaken = gone.filter((id) => tookHere.has(id));
    const capturesFailed = gone.filter((id) => !tookHere.has(id));
    const bonusesLost = baseBonuses.filter((id) => broken.has(id)).map((id) => ({ id, value: bonusValue(id) }));
    const eliminationsFailed = commanderLost ? [] : finished.filter((p) => !r.eliminated.includes(p) && holding.has(p));
    if (!lost.length && !retaken.length && !capturesFailed.length && !bonusesLost.length && !commanderLost && !eliminationsFailed.length) {
      return undefined;
    }
    const sent = r.log.find((e) => e.player === c.player && e.index === 0)?.sent;
    const single = c.kind === 'attack' || c.kind === 'dodge' || c.kind === 'joint' || c.kind === 'chain';
    return {
      opponent: c.player,
      kind: c.kind,
      deployTo: c.deployTo,
      deploy: c.deploy,
      ...(single ? { from: c.orders[0]!.from, to: c.orders[0]!.to, armies: sent ?? 0 } : {}),
      ...(c.kind === 'gather'
        ? {
            movedIn: c.orders.map((o, i) => ({ from: o.from, armies: r.log.find((e) => e.player === c.player && e.index === i)?.sent ?? 0 })),
          }
        : {}),
      ...(c.kind === 'all-attack' || c.kind === 'joint' ? { attacks: sides.flatMap((x) => x.orders.map((o) => ({ from: o.from, to: o.to }))) } : {}),
      ...(c.partner ? { partner: c.partner.player, partnerDeployTo: c.partner.deployTo, partnerDeploy: c.partner.deploy } : {}),
      ...(run.firstOpponent !== undefined ? { firstOpponent: run.firstOpponent } : {}),
      ...(c.pact ? { pact: true as const } : {}),
      ...(c.path ? { path: c.path } : {}),
      firstMover: run.firstMover,
      lost,
      capturesFailed,
      retaken,
      bonusesLost,
      incomeLost: bonusesLost.reduce((n, b) => n + b.value, 0),
      commanderLost,
      eliminationsFailed,
      myArmies,
      // Against what they would have with their deploys and nothing else happening.
      theirArmies: theirArmies - sides.reduce((n, x) => n + x.deploy, 0),
      ...(breaksTruce(c) ? { breaksTruce: true as const } : {}),
    };
  };
  /** Two outcomes are the same when they cost me the same things. */
  const signature = (x: StressReply): string => JSON.stringify({ ...x, firstMover: undefined, firstOpponent: undefined });

  const runsFor = (c: Candidate): Run[] => {
    const firsts: ('me' | 'opponent')[] = c.kind === 'dodge' || c.kind === 'gather' ? ['opponent'] : input.firstMover !== undefined ? [input.firstMover] : ['me', 'opponent'];
    if (!c.partner) return firsts.map((f) => ({ firstMover: f, moveOrder: f === 'me' ? [me, c.player] : [c.player, me] }));
    const pair = [c.player, c.partner.player];
    return firsts.flatMap((f) =>
      [pair, [...pair].reverse()].map((p) => ({ firstMover: f, firstOpponent: p[0]!, moveOrder: f === 'me' ? [me, ...p] : [...p, me] })),
    );
  };

  for (const c of candidates) {
    const sides: Side[] = [c, ...(c.partner ? [c.partner] : [])];
    const plan = runsFor(c);
    const found: StressReply[] = [];
    let theyFirst: { r: TurnPatch; harmful: boolean } | undefined;
    let falls = false;
    for (const run of plan) {
      const r = simulate(sides, run.moveOrder);
      runs++;
      for (const a of r.assumptions) assumptions.add(a);
      const reply = judge(c, r, run);
      if (reply) found.push(reply);
      if (run.firstMover === 'opponent') theyFirst ??= { r, harmful: reply !== undefined };
      if (c.kind === 'joint' && r.at(c.orders[0]!.to)?.owner !== me) falls = true;
    }
    if (found.length) harmfulCandidates++;
    if (!breaksTruce(c)) {
      keptCandidates++;
      if (found.length) harmfulKept++;
    }
    // Outcomes that are the same are reported once: with no first mover named when every run
    // ends that way, and with no first opponent when both of theirs do under one first mover.
    const groups = new Map<string, StressReply[]>();
    for (const f of found) groups.set(signature(f), [...(groups.get(signature(f)) ?? []), f]);
    for (const g of groups.values()) {
      if (g.length === plan.length && plan.length > 1) {
        const { firstMover: _f, firstOpponent: _o, ...same } = g[0]!;
        harmful.push(same);
      } else if (g.length > 1 && c.partner && g.every((x) => x.firstMover === g[0]!.firstMover)) {
        const { firstOpponent: _o, ...same } = g[0]!;
        harmful.push(same);
      } else {
        harmful.push(g[0]!);
      }
    }
    if (c.dodge && theyFirst) {
      const { stack, exit, exitOwner } = c.dodge;
      const r = theyFirst.r;
      const out = r.log.find((e) => e.player === c.player && e.index === 0);
      const end = r.at(exit);
      const took = end?.owner === c.player && (out?.result === 'captured' || out?.result === 'transferred');
      dodges.push({
        opponent: c.player,
        stack,
        exit,
        exitOwner,
        armies: start.get(stack)?.armies ?? 0,
        deploy: c.deploy,
        sent: out?.sent ?? 0,
        took,
        // What got away: a capture's survivors are all arrivals; a transfer into its own territory
        // joins armies already there, so only what it sent counts (at most what stands there now).
        escaped: !took ? 0 : out!.result === 'transferred' ? Math.min(out!.sent, end!.armies) : end!.armies,
        commander: took && end!.commander === c.player,
        strikes: r.log.filter((e) => e.player === me && e.to === stack).map((e) => ({ from: e.from, result: e.result, sent: e.sent })),
        harmful: theyFirst.harmful,
      });
    }
    if (c.partner && falls) {
      const t = c.orders[0]!.to;
      const strength = (x: Side) => {
        const armies = Math.max(0, allOf(x.deployTo, x.deploy) - guard);
        return { armies, power: armies + unitsWorth(start.get(x.deployTo), x.player, true) };
      };
      const [pa, pb] = [strength(c), strength(c.partner)];
      const bonusesLost = bonusesWith([t]).map((id) => ({ id, value: bonusValue(id) }));
      const j: StressJoint = {
        territory: t,
        armies: baseline.territories.get(t)?.armies ?? 0,
        opponents: [c.player, c.partner.player],
        from: [c.deployTo, c.partner.deployTo],
        attackers: [pa.armies, pb.armies],
        needs: straightKills(pa.power, off) + straightKills(pb.power, off) + 1,
        bonusesLost,
        incomeLost: bonusesLost.reduce((n, b) => n + b.value, 0),
        ...(c.pact ? { pact: true as const } : {}),
      };
      const known = joints.get(t);
      if (!known || j.needs > known.needs) joints.set(t, j);
    }
  }
  dodges.sort((a, b) => a.opponent - b.opponent || a.stack - b.stack || a.exit - b.exit);
  const jointFalls = [...joints.values()].sort(
    (a, b) => Math.max(0, b.incomeLost) - Math.max(0, a.incomeLost) || b.needs - b.armies - (a.needs - a.armies) || a.territory - b.territory,
  );

  // Worst first: my commander, an elimination undone, then income, territories held, captures undone, armies.
  const order = harmful
    .map((r, i) => ({ r, i }))
    .sort(
      (a, b) =>
        // #376: a reply a truce rules out comes after every reply that keeps the truces, so `worst` is a real threat.
        Number(a.r.breaksTruce === true) - Number(b.r.breaksTruce === true) ||
        Number(b.r.commanderLost) - Number(a.r.commanderLost) ||
        b.r.eliminationsFailed.length - a.r.eliminationsFailed.length ||
        // A negative bonus lost is no reason to rank a reply below one that takes nothing.
        Math.max(0, b.r.incomeLost) - Math.max(0, a.r.incomeLost) ||
        b.r.lost.length - a.r.lost.length ||
        b.r.retaken.length + b.r.capturesFailed.length - (a.r.retaken.length + a.r.capturesFailed.length) ||
        a.r.myArmies - a.r.theirArmies - (b.r.myArmies - b.r.theirArmies) ||
        a.i - b.i,
    )
    .map((x) => x.r);

  const tally = (pick: (r: StressReply) => readonly number[]): { id: number; replies: number }[] => {
    const n = new Map<number, number>();
    for (const r of harmful) if (!r.commanderLost) for (const id of pick(r)) n.set(id, (n.get(id) ?? 0) + 1);
    return [...n].sort((a, b) => a[0] - b[0]).map(([id, replies]) => ({ id, replies }));
  };
  const replies = order.slice(0, Math.max(0, input.maxReplies ?? DEFAULT_MAX_REPLIES));

  // ---- one turn ahead (the shared look-ahead, lookahead.ts) ----
  const exposed = new Map<number, StressExposure>();
  if (input.lookAhead !== false) {
    const reaches = twoStepReaches({
      graph,
      board,
      me,
      opponents: input.opponents,
      deploys: input.deploys,
      ...(input.airlifts?.length ? { airlifts: input.airlifts } : {}),
      ...(input.bombs?.length ? { bombs: input.bombs } : {}),
      ...(input.abandons?.length ? { abandons: input.abandons } : {}),
      ...(input.blockades?.length ? { blockades: input.blockades } : {}),
      moves: input.moves,
      ...(input.settings ? { settings: input.settings } : {}),
      ...(teams ? { teams } : {}),
      ...(input.firstMover !== undefined ? { firstMover: input.firstMover } : {}),
      ...(input.orderPriority ? { orderPriority: true } : {}),
    });
    for (const r of reaches) {
      if (!r.falls) continue;
      const bonusesLost = bonusesWith([r.territory]).map((id) => ({ id, value: bonusValue(id) }));
      const found: StressExposure = {
        territory: r.territory,
        armies: r.armies,
        opponent: r.opponent,
        from: r.from,
        via: r.via,
        attackers: r.attackers,
        needs: r.needs,
        bonusesLost,
        incomeLost: bonusesLost.reduce((n, b) => n + b.value, 0),
        // #376: the partner of a truce covering the territory or the step to it breaks the truce to take it.
        ...(covers.get(r.opponent)?.has(r.territory) || covers.get(r.opponent)?.has(r.via) ? { breaksTruce: true as const } : {}),
      };
      const known = exposed.get(r.territory);
      if (!known || found.attackers > known.attackers) exposed.set(r.territory, found);
    }
  }
  const exposedNextTurn = [...exposed.values()].sort(
    (a, b) =>
      Number(a.breaksTruce === true) - Number(b.breaksTruce === true) ||
      Math.max(0, b.incomeLost) - Math.max(0, a.incomeLost) || b.needs - b.armies - (a.needs - a.armies) || a.territory - b.territory,
  );
  // A failed attack on a territory a later order of mine took softened it: it did not fail.
  const captured = [...baseCaptured].filter((id) => baseMine.has(id)).sort(byNum);
  const failedTargets = [...new Set(baseline.log.filter((e) => e.player === me && e.kind === 'attack' && e.result === 'failed').map((e) => e.to))].sort(byNum);
  return {
    exact: baseline.exact,
    assumptions: [...assumptions],
    baseline: {
      captured,
      failed: failedTargets.filter((id) => !captured.includes(id)),
      softened: failedTargets.filter((id) => captured.includes(id)),
      heldBonuses: baseBonuses,
      log: baseline.log.filter((e) => e.player === me),
      after: baseline.territories,
    },
    considered: candidates.length,
    runs,
    harmful: harmfulCandidates,
    replies,
    ...(replies[0] ? { worst: replies[0] } : {}),
    atRisk: {
      commander: harmful.filter((r) => r.commanderLost).length,
      territories: tally((r) => r.lost),
      captures: tally((r) => [...r.capturesFailed, ...r.retaken]),
      bonuses: tally((r) => r.bonusesLost.map((b) => b.id)).map((x) => ({ id: x.id, value: bonusValue(x.id), replies: x.replies })),
    },
    dodges,
    jointFalls,
    blindBorders,
    blindCaptures,
    exposedNextTurn,
    safe: candidates.length === 0 ? null : harmful.length === 0,
    ...(input.truces?.length ? { safeIfTruceHolds: keptCandidates === 0 ? null : harmfulKept === 0 } : {}),
  };
}
