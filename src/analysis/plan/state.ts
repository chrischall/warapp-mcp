// What one planning pass (`planPass` in planner.ts) works from and what it builds (#133).
//
// `PlanCtx` is read-only: the inputs and everything derived from them before the first order is
// planned (the estimates phase, plan/estimates.ts) — the graph, the board, the settings, the kill
// rates and combat model, the opponents' deploy estimates, the game profile and the goal it picks.
// `PlanState` is what the phases share and change: the warnings and rationale, and the orders the
// plan has made so far. A phase moved out of planner.ts takes `(ctx, state)` explicitly instead of
// closing over planPass's locals; planPass still names each field as the local it was.

import type { Siege } from './siege.js';
import type { IncomeTrend } from '../income-trend.js';
import type { BoardState, TerritoryState } from '../../board.js';
import type { CombatSettings } from '../combat.js';
import type { MapGraph } from '../graph.js';
import type { Refusal } from './captures.js';
import type { Truce, TrucePass } from './relations.js';
import type { GameProfile } from '../profile.js';
import type { ArmyCapIncome } from '../player.js';
import type {
  CardAdvice,
  EnemyDeployEstimate,
  FrontView,
  EnemyIncomePrior,
  PlanGameContext,
  PlanGoal,
  PlannedMove,
  PlannerSettings,
  PlanOptions,
} from './shared.js';
import type { CommanderPlace } from './commander.js';

/** The opponents, their estimates, the game profile and the goal it picks (rule 0p). */
export interface OpponentsCtx {
  g: MapGraph;
  board: BoardState;
  me: number;
  s: PlannerSettings;
  baseIncome: number;
  opts: PlanOptions;
  income: number;
  /** #253: `income` before the army cap's cut (equal to it with no cut): the prior and the standing read it. */
  earnedIncome: number;
  /** #253: the army cap's arithmetic this turn, when the caller computed it. */
  incomeCap?: ArmyCapIncome;
  /** The game context (`input.game`); planPass calls it `ctx`. */
  game: PlanGameContext;
  /** My teammates (#128): players on my team, never a threat, a target or an estimate. */
  allies: Set<number>;
  /** A player whose stacks threaten me and whose territories I may attack: not me, not a teammate. */
  foe: (p: number) => boolean;
  /**
   * PLAN-TEAMS C3.4: per opponent my teammates' entered orders attack this turn (`board.teammateOrders`,
   * V5, unverified live), the teammates attacking it, sorted. Empty with no teammate orders read.
   */
  teamFocus: ReadonlyMap<number, readonly number[]>;
  /** B2: the truces in force (plan/relations.ts); with none, every check is false. */
  truce: Truce;
  /** The turn being planned, when known (the opening board is the first turn's only, #128). */
  turnNow: number | null;
  incomePrior: EnemyIncomePrior | undefined;
  /** #235: why a free-for-all with no teams got no fog prior; `undefined` when it did, or is no such game. */
  incomePriorSkipped: string | undefined;
  /** The deploy estimates of the opponents (teammates out). */
  estimateList: EnemyDeployEstimate[];
  /** An opponent's income: its deploy estimate less the Reinforcement card the clock adds (#164). */
  incomeOf: (e: EnemyDeployEstimate) => number;
  profile: GameProfile;
  /** The profile picks the goal and tunes the scoring (rule 0p): adapting, with no explicit goal. */
  auto: boolean;
  /** Rule 0p.3: behind on income. */
  behind: boolean;
  /** Rule 0p.3 (#72): behind on income in a 1v1 — strike, never defend. */
  strike: boolean;
  goal: PlanGoal;
  balanced: boolean;
  /** #382: the siege of this turn under `goal: 'siege'` (the plan is otherwise `balanced`). */
  siege?: Siege;
  /** #382: why `goal: 'siege'` found no one to besiege (the plan is then `balanced`). */
  siegeWarning?: string;
  /** #382: the profile's siege fits but its trigger fired: the line that says it hands back. */
  /** Rule 0p.3: behind — size attacks at the minimum (no pressure margin). */
  minimal: boolean;
  /** #303: my income trend ({@link TurnPlan.incomeTrend}); absent without history. */
  incomeTrend?: IncomeTrend;
  pressureFactor: number;
  /** The pressure margin over an estimated deploy: none when sizing at the minimum. */
  marginFor: (d: number) => number;
  /** Goals that refuse to complete a bonus they cannot hold (R3); the others only warn. */
  guarded: boolean;
  focus: Set<number>;
  reserve: number;
  /** The caller overrode the enemy deploy (`options.enemyDeploy`). */
  custom: boolean;
  mineAtStart: Set<number>;
  enemyDeploy: number;
  /** The opponents' estimates by player. */
  estimates: Map<number, EnemyDeployEstimate>;
  /** The deploy assumed for one opponent's threat: the override, else its own estimate. */
  deployOf: (player: number) => number;
  /** One opponent's income per turn: {@link deployOf} less the Reinforcement card it adds (#164). */
  incomeOfPlayer: (player: number) => number;
  /**
   * #275 (b): the deploy `player` is sized for at my territory `t` while its estimate is untrusted: the
   * caller's figure when `t` is in a bonus I hold in full at the start; 0 otherwise (and with no mark,
   * or under an explicit enemy deploy).
   */
  untrustedAt: (player: number, t: number) => number;
  /** #201: the game is decided, with the turns it has left. */
  decidedGame: { state: 'winning' | 'losing'; turns: number; loser: number; rate: number; estimated?: true } | undefined;
  /** #988: losing, but on a read the surrender line calls thin: the payback horizon is not shortened. */
  decidedThin?: { coverage: number | null; tracked: number };
  /** The turns every payback test counts (#201). */
  paybackTurns: number;
  /**
   * The turns a capture's payback test counts (pass 3, a bonus's economy, staging, a two-move stage, a push's
   * cap, the stand-still completion): {@link paybackTurns} (#603: #432's shorter horizon is gone).
   */
  capturePaybackTurns: number;
}

/** The territories as the board shows them, and what they are worth (cards aside). */
export interface BoardCtx {
  /** Each territory on the map, as the board shows it; planPass calls it `state`. */
  territories: Map<number, TerritoryState>;
  label: (id: number) => string;
  /** A bonus by name and id, as the rationale names it. */
  bonusName: (id: number) => string;
  isMine: (id: number) => boolean;
  mine: number[];
  mineSet: Set<number>;
  boardIncomeNow: number;
  cardArmies: number;
  /** The income change (#70, #85) from holding `after` instead of what I held at the start. */
  incomeGain: (after: ReadonlySet<number>) => number;
  /** {@link incomeGain} of my land at the start with `added` brought in and `removed` taken away: no set built. */
  incomeGainWith: (added: Iterable<number>, removed?: Iterable<number>) => number;
  nextIncomeWith: (gain: number) => number;
  incomeAfter: (after: ReadonlySet<number>) => number;
  armiesOf: (id: number) => number;
  unitsAt: (id: number) => number;
  /** A commander stands there (mine on its way out this turn left out, as in `unitsAt`): no ordinary capture is sized on it. */
  commanderOn: (id: number) => boolean;
  uncounted: (id: number) => boolean;
  /** What an uncounted territory holds, and why that stops an attack. */
  uncountedWhy: (id: number) => string;
  /** The units there whose strength the board does not carry, in words; empty for none. */
  strangeKind: (id: number) => string;
  defenceAt: (id: number) => number;
  /** The territories of each bonus. */
  bonusTs: Map<number, readonly number[]>;
  /** The bonuses each territory is in (superbonuses through their members included). */
  bonusesWith: Map<number, number[]>;
  completedBy: (after: ReadonlySet<number>) => number[];
  completedOver: (holds: (t: number) => boolean, fresh: Iterable<number>) => number[];
  territoryShare: (k: number) => number;
  plainWorth: (_t: number, gain: number) => number;
  inFocus: (t: number) => boolean;
  /**
   * #274: where my commander stands and, when it walks toward safety this turn (plan/commander.ts),
   * its step. Absent with no commander of mine on the board (or more than one).
   */
  commanderAt: CommanderPlace | undefined;
  /** #281: the neutrals a static seat left (planTurn's conversion, #270), by territory, with that player. */
  vacated: ReadonlyMap<number, number>;
}

/** The combat model: kill rates, luck, rounding, and what a capture or a hold costs. */
export interface CombatCtx {
  guard: number;
  bombOn: boolean;
  rates: { offensiveKillRate: number; defensiveKillRate: number };
  combat: CombatSettings;
  chanceOf: (armies: number, defenders: number) => number;
  minWin: number;
  exactCombat: boolean;
  heldAtStart: Set<number>;
  chanceAt: (t: number) => number;
  costOf: (defenders: number, chance?: number) => number | null;
  costAt: (t: number, defenders?: number) => number | null;
  toTake: (defenders: number) => number | null;
  econCostAt: (x: number) => number;
  luck: number;
  weightedRounding: boolean;
  noSplit: boolean;
}

/** Where I stand on armies (#167, #201, rule 0p.3) and what that switches. */
export interface StandingCtx {
  armyLead: { my: number; rival: number | undefined; theirs: number; ratio: number };
  leadLever: boolean;
  /** The army lead {@link leadLever} starts above: FFA_LEAD_FROM in a free-for-all (#813), else SECOND_FRONT_LEAD. */
  leadFrom: number;
  clearLeader: number | undefined;
  ffaLeader: boolean;
  holdPasses: 'worst' | 'expected' | undefined;
  leadText: () => string;
  myCommanders: Set<number>;
  /** Rule 0p.3 (#72): behind on armies in a 1v1, with the totals the rationale names. */
  armiesBehindVs: { myArmies: number; rival: number; theirs: number } | undefined;
  armiesBehind: boolean;
}

/** Everything a planning pass reads and never changes. */
export type PlanCtx = OpponentsCtx & BoardCtx & CombatCtx & StandingCtx & {
  /** #421: a stockpile on a flat income (`pileOf`): my armies in view and how many turns of income they are. */
  pile?: { my: number; turns: number };
};

/**
 * What the phases of one planning pass share and change. The collections are shared as they are,
 * so a phase that takes the state sees (and makes) the same changes planPass's locals of the same
 * name do; the values a phase reassigns (`budget`, `holdings`, `cardAdvice`, and the capture
 * passes' `anchor`, `assumeGone`, `refusal`, `evenTradesOnly` and `spendKeeps`) are read and
 * written as `ps.<field>` everywhere.
 */
export interface PlanState {
  /** The income not yet deployed (the deploy book, plan/orders.ts, opens it at the income). */
  budget: number;
  /**
   * What protected value is judged against (R2): my holdings at the start of the turn until the
   * capture passes have run, then those plus this turn's captures.
   */
  holdings: ReadonlySet<number>;
  /** The card to play this turn, if any (rule 1s; rule 1b's withdrawals): reassigned as orders are made. */
  cardAdvice: CardAdvice | null;
  /**
   * #274 review: my commander walks from a territory the opponent's first attack may take before
   * the walk runs (the transit hold falls short, or a fogged neighbour): only then is the walk my
   * first order, for Order Priority (plan/commander.ts `commanderTransit`).
   */
  commanderCaught?: true;
  /**
   * #274 review 2: the transit hold covers only what lands before my first order (some player has two
   * stacks beside it, and holding against them all does not fit): the walk is my first order, with no
   * Order Priority advised for it (plan/commander.ts `commanderTransit`).
   */
  commanderWalkFirst?: true;
  /**
   * What decides my first order (plan/move-order.ts), for the holds that count only the withdrawal
   * in that slot when I am known to move first (`firstSlotOf`, plan/withdraw.ts): the conceded
   * borders, the players this plan finishes off, the commander strikes and whose. Set once the
   * strikes are planned; before that the largest withdrawal is taken to go first.
   */
  firstSlot?: {
    conceded: ReadonlySet<number>;
    finishedOff: ReadonlySet<number>;
    strikes: ReadonlySet<number>;
    struck: ReadonlySet<number>;
  };
  warnings: string[];
  rationale: string[];
  /** Armies deployed on each territory of mine. */
  deployed: Map<number, number>;
  /** Armies each territory of mine may still send (after the guard). */
  avail: Map<number, number>;
  locked: Set<number>;
  /** #179: what a territory covering a finished-off player's exit keeps, in `avail` terms. */
  coverKeep: Map<number, number>;
  /** #218 (comment): the leftover kept central with no front to go to (rule 5): rule 6 never moves it away. */
  centralKeep: Map<number, number>;
  /**
   * #226 review: borders rule 5's leftover deployed to for defence (a comfortable margin, a hold
   * before the strike stack) or to save toward a step: the #226 margin takes nothing from them.
   */
  leftoverKept: Set<number>;
  /** #179: a buffer in an FFA left standing: no pass captures its territories this turn. */
  spared: Set<number>;
  /** #201: players left standing because absorbing them would not catch the leader. */
  unabsorbed: Set<number>;
  /** #201: the "Absorb player …" line per player, dropped when no attack on that player is made. */
  absorbLines: Map<number, string>;
  captured: Set<number>;
  /** Targets taken by a combined (multi-source) capture. */
  combined: Set<number>;
  moves: PlannedMove[];
  /** Armies withdrawn into each territory this turn (they stay there: armies never move twice). */
  incoming: Map<number, number>;
  /** Armies that occupy each capture this turn (its finishing attack's survivors). */
  survivorsAt: Map<number, number>;
  /**
   * #422: members of a bonus completed under R3's payback exemption that may fall next turn, with the
   * rationale line that says so: what stands there is what the completion can lose, so the leftover never
   * rides an attack onto one (#288). Read through {@link paybackLive}.
   */
  paybackFalls: Map<number, string>;
  /**
   * #422: bonuses completed under R3's payback exemption, with their rationale line: expected to fall next
   * turn, so rule 1c keeps no conceded border for them and neither #122's garrison nor #265's weak-member
   * call funds their members. Read through {@link paybackLive}.
   */
  paybackBonuses: Map<number, string>;
  /** Every capture planned, in the order it was made (a rolled-back one may repeat; filter by `captured`). */
  captureOrder: number[];
  /** How to take back each capture's attacks (rule 4c's guard), by target. */
  captureUndo: Map<number, () => void>;
  /** #431: conceded borders a doomed stack merged or attacked out of: no deploy goes there after. */
  doomedOut: Set<number>;
  /** #593: the territories an expansion capture (`tryExpand`) took, for the dead-advance check on the finished plan. */
  expanded: Set<number>;
  /** Captures that stage a positive bonus under rule 4c(c), with the bonus they stage. */
  staged: Map<number, number>;
  /** The expansion stack: the source of the first bonus pass's finishing attack (the leftover deploy's home). */
  anchor: number | undefined;
  /**
   * #969: where each capture of a pass that ranks exposed captures last (pass 3, #953's sure captures) stood before
   * that key (`[pass, rank]`), so the leftover's expansion stack (`rideFirst`, plan/exposed.ts) does not move with it.
   */
  rideOrder: Map<number, readonly [number, number]>;
  /** #978: the captures #969 ranked last (exposed) when a pass ranked them, for the check on the finished plan. */
  exposedRanked: Set<number>;
  /** #218: the main front's forecast at my whole income (rule 2f), when the front outlook ran. */
  front?: FrontView;
  /** Territories a pass assumes fall this turn (finishing a player off): they threaten nothing. */
  assumeGone: (n: number) => boolean;
  /**
   * #593 follow-up (the Kenya case): the territory a break (rule 4a, a visible or probable enemy bonus) is
   * capturing right now. A conceded border beside it may be its source, funded from this turn's deploy
   * (`concededSource`), as a lead step's may (#214). Unset otherwise.
   */
  breakTarget: number | undefined;
  /**
   * #953: the sure neutral capture the leftover is paying for right now (plan/sure-leftover.ts). A conceded border
   * beside it may be its source, funded from the leftover (`concededSource`): the deploy leaves with the attack —
   * never one of `not` (the borders the step leaves alone).
   */
  sureTarget?: { t: number; not: ReadonlySet<number> } | undefined;
  /** Why the last tryCapture refused (R3, No-Split on a source that could take it); else size. */
  refusal: Refusal;
  /**
   * Rule 4e in contact (#107): a capture of a player's territory must trade at least even. Set while
   * the fallback tries an enemy capture; a combined capture that loses more than it kills is then
   * refused (as when behind on armies, rule 0p.3).
   */
  evenTradesOnly: boolean;
  /**
   * #240 review: set only while rule 4e's contact ranking tries each candidate to see what its
   * capture leaves exposed: a repulsed territory is then tried at its plain size, so it ranks as the
   * plan without the evidence ranks it (its real try still sends the sure size, or nothing).
   */
  plainRepulsed: boolean;
  /**
   * #240 review: repulsed territories captured at their plain size because the turn could not fund
   * the sure size when they were taken (the leftover may: the plan without the evidence pays it there,
   * #120 and #226). Once the margin has run, one still below its sure size is dropped (planTurn).
   */
  repulsedPending: Set<number>;
  /**
   * #774: the lead strikes' targets (the FFA lead lever), each with the share of its owner's deploy it
   * is sized for: the #226 margin's line names that share.
   */
  leadStruck: Map<number, number>;
  /**
   * Set only while rule 4e retries a step that failed on its size, to name the border it would
   * have stripped (its hold check then reports it, as before #121).
   */
  spendKeeps: boolean;
  /**
   * #416 (owner 2026-11-22): set only while #319's bind holds a capture back (plan/spread-bind.ts): my
   * territories beside the nearest bonus's missing members (`from`), which a capture of anything but that
   * bonus's own members (`members`) may not attack from.
   */
  bind?: { from: ReadonlySet<number>; members: ReadonlySet<number> };
  /**
   * #215 review: why the leftover's worse-order step (plan/leftover.ts) made no deploy on a border
   * that holds only with the armies withdrawn into it — `budget` (it could not afford it whole),
   * `room` (Local Deployment), `order` (No-Split: it issues an order, which its deploys would leave with) or `closed` (conceded) — so
   * the report names the real reason.
   */
  firstOnlySkip: Map<number, 'budget' | 'room' | 'order' | 'closed'>;
  /** B2 (T2, T3, T5): the truce holds of this pass; absent with no binding truce. */
  truce?: TrucePass;
  /**
   * #235: the FFA leader's borders (#201) whose hold against every adjacent opponent together does
   * not pay: `borderAt` sizes them for the strongest single opponent instead, as in any FFA. The
   * value is the rationale line, stated by the report only for a border the plan does not concede.
   */
  soloHeld: Map<number, string>;
  /**
   * #253, rule 4h: the candidates the army cap's spend of idle armies tried and did not take, with why
   * (a clause after the territory's name): the offence report's "Not attacking" line repeats it.
   */
  capRefused: Map<number, string>;
}

/** PLAN-TEAMS C3: a territory a teammate visibly holds (never one in a no-team game). */
export function teammateAt(pc: Pick<PlanCtx, 'allies' | 'territories'>, id: number): boolean {
  if (!pc.allies.size) return false;
  const o = pc.territories.get(id)?.owner;
  return o?.kind === 'player' && pc.allies.has(o.playerId);
}

/** An empty plan state: nothing deployed, moved, captured or said yet. */
export function newPlanState(): PlanState {
  return {
    budget: 0,
    holdings: new Set(),
    cardAdvice: null,
    warnings: [],
    rationale: [],
    deployed: new Map(),
    avail: new Map(),
    locked: new Set(),
    coverKeep: new Map(),
    centralKeep: new Map(),
    leftoverKept: new Set(),
    spared: new Set(),
    unabsorbed: new Set(),
    absorbLines: new Map(),
    captured: new Set(),
    combined: new Set(),
    moves: [],
    incoming: new Map(),
    survivorsAt: new Map(),
    paybackFalls: new Map(),
    paybackBonuses: new Map(),
    captureOrder: [],
    captureUndo: new Map(),
    doomedOut: new Set(),
    expanded: new Set(),
    staged: new Map(),
    anchor: undefined,
    rideOrder: new Map(),
    exposedRanked: new Set(),
    assumeGone: () => false,
    breakTarget: undefined,
    refusal: undefined,
    evenTradesOnly: false,
    plainRepulsed: false,
    repulsedPending: new Set(),
    leadStruck: new Map(),
    spendKeeps: false,
    firstOnlySkip: new Map(),
    soloHeld: new Map(),
    capRefused: new Map(),
  };
}

/**
 * #422: whether `id` is in a payback map (`ps.paybackBonuses` or `ps.paybackFalls`) for a completion this
 * plan still makes. Every rollback of a capture rewinds the rationale with it (whichever path undoes it), so
 * the completion stands exactly while the line that states it does.
 */
export function paybackLive(ps: Pick<PlanState, 'rationale'>, m: ReadonlyMap<number, string>, id: number): boolean {
  const line = m.get(id);
  return line !== undefined && ps.rationale.includes(line);
}
