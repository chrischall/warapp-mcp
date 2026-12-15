// The estimates phase of a planning pass (#133): everything planTurn derives from its input before
// the first order — the opponents' deploy estimates and the fog prior (#119), the game profile and
// the goal it picks (rule 0p), the combat model and capture costs (S2, #126), what the board's
// territories are worth (#70, #85, #125), where I stand on armies (#167, #201, rule 0p.3) — and the
// rationale and warnings that state them. Pure: it reads the input and writes only
// `state.warnings` / `state.rationale`.
import { callMemo } from './call-memo.js';
import { siegeOf, type Siege } from './siege.js';
import { pileOf } from './stockpile.js';
import type { BoardState } from '../../board.js';
import { armiesForGold } from '../../commerce.js';
import { holdsSeat } from '../../player-states.js';
import { isTeamGame, teammatesOf } from '../../teams.js';
import { bonusTerritories } from '../bonuses.js';
import { CHAIN_MAX_STEPS } from '../chains.js';
import {
  armiesForChance,
  armiesToTake,
  DEFAULT_DEFENSIVE_KILL_RATE,
  DEFAULT_OFFENSIVE_KILL_RATE,
  luckFraction,
  holdingStrength,
  specialUnitStrength,
  wardText,
  straightKills,
  winChance,
} from '../combat.js';
import { neighborsOf, type MapGraph } from '../graph.js';
import type { MyOrders, OpponentTrack } from '../opponents.js';
import { incomeTrend } from '../income-trend.js';
import { OUTLOOK_TURNS } from '../outlook.js';
import { boardIncome, DEFAULT_BASE_INCOME, incomeFrom, type ArmyCapIncome } from '../player.js';
import {
  AHEAD_PRESSURE_FACTOR,
  captureCost,
  combatSettings,
  DECIDED_PAYBACK_MIN,
  defaultMinWinChance,
  enemyDeployEstimates,
  HOLD_FALL_CHANCE,
  LUCK_WIN_CHANCE,
  minWinChanceOf,
  ownerShown,
  PAYBACK_TURNS,
  PRESSURE_FACTOR,
  pressureMargin,
  FFA_LEAD_FROM,
  SECOND_FRONT_LEAD,
  visibleState,
  type EnemyDeployEstimate,
  type EnemyIncomePrior,
  type KnownIncome,
  type PlanGameContext,
  type PlanGoal,
  type PlanInput,
  type PlannerSettings,
  type TurnPlan,
} from './shared.js';
import { AHEAD_RATIO, BEHIND_RATIO, gameProfile, type ProfilePlayer } from '../profile.js';
import type { BoardCtx, CombatCtx, OpponentsCtx, PlanCtx, PlanState, StandingCtx } from './state.js';
import { byNum } from './util.js';
import { sanctionedIncome } from '../cards-in-effect.js';
import { skirtedNeutrals, truceOf } from './relations.js';
import { teamFocusOf } from './team.js';
import { neutralizeSeats, staticSeats } from '../static-seats.js';
import { commanderPlace, guardOwed, type CommanderPlace } from './commander.js';
import { chargeDeploys, deployPools } from '../local-deploy.js';
import { fogVacated, VACATED_FOG_ARMIES } from './vacated.js';

/**
 * The fog prior to apply (#119, {@link EnemyIncomePrior}): only when the game says the start was
 * symmetric (`symmetricStart`), with no teams — a 1v1 (one opponent), or (#226) a free-for-all, where
 * every opponent beside the fog gets the same prior. #368: a player out (eliminated, booted,
 * surrendered) whose seat no AI plays (`seats`, #270) no longer turns it off: its share of what the
 * board hides goes to the opponents still playing (`opponents` counts them, `out` names it), so the
 * prior is still at least my income, capped at an even share among the survivors. A seat an AI plays
 * is an opponent like any other. Without a player list, only one opponent in sight counts (a 1v1 as
 * far as the board tells). #235: in a free-for-all with no teams (two or more opponents seated) that
 * gets none, `skipped` says why.
 */
function fogPrior(
  board: BoardState,
  me: number,
  ctx: PlanGameContext,
  myIncome: number,
  seats: ReadonlyMap<number, string> = new Map(),
): { prior: EnemyIncomePrior | undefined; skipped?: string } {
  const players = (ctx.players ?? []).filter((p) => holdsSeat(p.state));
  if (isTeamGame(players)) return { prior: undefined };
  const ffa = players.filter((p) => p.id !== me).length > 1;
  const why = (reason: string) => ({ prior: undefined, ...(ffa ? { skipped: reason } : {}) });
  if (ctx.symmetricStart !== true) return why(ctx.unevenStart ?? 'the game does not say every player started even');
  // #368: the players out whose seats stand still; their share is split among the rest.
  const out = players
    .filter((p) => p.id !== me && seats.has(p.id))
    .sort((a, b) => a.id - b.id)
    .map((p) => ({ id: p.id, state: p.state ?? 'Playing' }));
  const opponents = players.length
    ? players.filter((p) => p.id !== me && !seats.has(p.id)).length
    : new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId !== me ? [t.owner.playerId] : []))).size;
  if (opponents < 1 || (!players.length && opponents !== 1)) return { prior: undefined };
  return {
    prior: {
      myIncome: Math.max(0, myIncome),
      ...(opponents > 1 || out.length ? { format: 'ffa' as const, opponents } : {}),
      ...(out.length ? { out } : {}),
      ...(ctx.opening ? { opening: ctx.opening } : {}),
      // #419: the past winners' pace, thin evidence's upper bound when above the prior.
      ...(ctx.mapPace ? { winnerPace: ctx.mapPace } : {}),
    },
  };
}

/**
 * In a team game, the enemy seats still playing (off my team, not a static seat, #270): thin evidence's upper bound
 * is an even share among them of what the board hides. 0 outside a team game or without a player list.
 */
function enemySeatsInTeamGame(me: number, list: readonly ProfilePlayer[] | undefined, seats: ReadonlyMap<number, string>): number {
  const players = (list ?? []).filter((p) => holdsSeat(p.state));
  if (!isTeamGame(players)) return 0;
  const allies = alliesOf(me, players);
  return players.filter((p) => p.id !== me && !allies.has(p.id) && !seats.has(p.id)).length;
}

/** The players on `me`'s team (#128), from the game's player list; none in a no-team game. */
export function alliesOf(me: number, players: readonly ProfilePlayer[] | undefined): Set<number> {
  const mine = players?.find((p) => p.id === me);
  return new Set(mine ? teammatesOf(players ?? [], mine).map((p) => p.id) : []);
}

/**
 * The per-opponent deploy estimates a plan works from: {@link enemyDeployEstimates} with the fog
 * prior (#119, {@link fogPrior}) when the game context allows it, and the turn being played (the
 * opening board is the first turn's only, #128). {@link planTurn} and warapp_check_plan both use
 * it, so they work from the same figures. `income` is my board income, card armies left out.
 * #253: with `incomeCap` (the army cap's arithmetic for this turn) `income` is what the cap leaves,
 * and the fog prior reads it with the cut added back: the cap is mine alone, so the prior compares
 * what I earn, not what I am paid. Without it, `income` is read as given.
 * Every visible player is listed, teammates included (the caller filters them).
 */
export function planEnemyEstimates(input: {
  graph: MapGraph;
  board: BoardState;
  me: number;
  income: number;
  /** #253: the army cap's arithmetic, when `income` is the cut figure: the prior adds the cut back. */
  incomeCap?: ArmyCapIncome;
  settings?: PlannerSettings;
  previousBoard?: BoardState;
  /** #226: my orders on the turn `previousBoard` was played: a failed attack's kills count back. */
  previousOrders?: MyOrders;
  tracks?: readonly OpponentTrack[];
  game?: PlanGameContext;
  turn?: number | null;
  /** G2: the Sanctions on other players the decoder is sure of ({@link applySanctions}). */
  sanctions?: readonly { player: number; percentage: number; untilTurn: number; fromTurn?: number }[];
  /** #368: per-player incomes the user knows ({@link applyKnown}): each replaces that player's estimate. */
  known?: readonly KnownIncome[];
}): { estimates: EnemyDeployEstimate[]; prior: EnemyIncomePrior | undefined; priorSkipped?: string } {
  const ctx = input.game ?? {};
  // #270: a static seat (out, no AI on it) deploys nothing: its territories read as neutrals.
  const seats = staticSeats(ctx.players, ctx.endRules, input.me);
  const board = neutralizeSeats(input.board, seats);
  const previousBoard = input.previousBoard ? neutralizeSeats(input.previousBoard, seats) : undefined;
  const tracks = input.tracks?.filter((t) => !seats.has(t.playerId));
  const capCut = input.incomeCap ? Math.max(0, Math.floor(input.incomeCap.uncapped - input.incomeCap.received)) : 0;
  const fog = fogPrior(board, input.me, ctx, input.income + capCut, seats);
  const prior = statedScale(fog.prior, board, input.me, input.known ?? []);
  const skipped = fog.skipped;
  const turn = input.turn ?? ctx.turn ?? null;
  const teamSeats = enemySeatsInTeamGame(input.me, ctx.players, seats);
  const estimates = enemyDeployEstimates(input.graph, board, input.me, input.settings ?? {}, previousBoard, tracks, prior, {
    turn,
    fog: ctx.fog,
    reinforcement: ctx.reinforcement,
    ...(ctx.reinforcementPlays ? { plays: ctx.reinforcementPlays } : {}),
    ...(previousBoard && input.previousOrders ? { previousOrders: input.previousOrders } : {}),
    ...(ctx.trackCalibration ? { calibration: ctx.trackCalibration } : {}),
    ...(ctx.trackCalibrationDamping !== undefined ? { damping: ctx.trackCalibrationDamping } : {}),
    ...(ctx.trackCalibrationLeadGate ? { leadGate: true } : {}),
    ...(teamSeats > 0 ? { teamSeats } : {}),
  });
  const priced = applyKnown(
    applyArmyPrice(applySanctions(estimates, input.sanctions ?? [], turn), input.settings?.armyCostMultiplier ?? 0),
    input.known ?? [],
  );
  return { estimates: priced, prior, ...(skipped ? { priorSkipped: skipped } : {}) };
}

/** #567: the fewest players in view with an income stated in chat before #444's scale applies. */
export const MIN_STATED_PLAYERS = 2;
/**
 * #567: the scale is (mean stated ÷ my income) to this power: the square root, so a stated mean half mine
 * scales the others' prior to ~0.71 of it, not 0.5. Offline evidence (13 finished FFAs, true incomes): the
 * full ratio set the others' prior far below their truth.
 */
export const STATED_DAMPING = 0.5;

/**
 * #444: the incomes stated in chat (`known` with `source: 'chat'`, #567) for players in view (not me) scale
 * the prior of every other opponent when their mean is below my income: `EnemyIncomePrior.stated`. #567: only
 * from {@link MIN_STATED_PLAYERS} such players, and by the mean's ratio to mine to the {@link STATED_DAMPING}
 * power (`scale`; `ratio` keeps the ratio itself). A `board` income (the default) never scales anyone. The prior
 * unchanged otherwise.
 */
function statedScale(
  prior: EnemyIncomePrior | undefined,
  board: BoardState,
  me: number,
  known: readonly KnownIncome[],
): EnemyIncomePrior | undefined {
  if (!prior || !known.length || prior.myIncome <= 0) return prior;
  const inView = new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' ? [t.owner.playerId] : [])));
  const players = known
    .filter((k) => k.source === 'chat' && k.player !== me && inView.has(k.player))
    .map((k) => ({ id: k.player, income: Math.max(0, Math.floor(k.income)) }));
  if (players.length < MIN_STATED_PLAYERS) return prior;
  const raw = players.reduce((n, x) => n + x.income, 0) / players.length / prior.myIncome;
  return raw < 1 ? { ...prior, stated: { players, mine: prior.myIncome, ratio: raw, scale: raw ** STATED_DAMPING } } : prior;
}

/**
 * #368: each estimate whose player the user gave a known income for (what it said in chat, say): that
 * income replaces the estimate's, whatever its source; a Reinforcement card the clock adds stays on top.
 * `known` keeps the income given and the one it replaced (`was`, card left out). Unchanged without.
 */
export function applyKnown(estimates: EnemyDeployEstimate[], known: readonly { player: number; income: number }[]): EnemyDeployEstimate[] {
  if (!known.length) return estimates;
  const by = new Map(known.map((k) => [k.player, Math.max(0, Math.floor(k.income))]));
  return estimates.map((e) => {
    const income = by.get(e.playerId);
    if (income === undefined) return e;
    const card = e.card?.armies ?? 0;
    return { ...e, estimate: income + card, known: { income, was: e.estimate - card } };
  });
}

/**
 * #567: an opponent whose estimate moved because a known (stated) income scaled its fog prior (#444):
 * `was` its estimate without the known incomes, `now` with them; `by` the incomes that scaled it.
 */
export interface StatedShift {
  player: number;
  was: number;
  now: number;
  by: readonly { id: number; income: number }[];
}

/**
 * #567: the opponents whose estimate the #444 scale moved: each in `scaled` (estimates made with the known
 * incomes) whose fog prior was scaled (`stated`) and whose estimate differs from `plain` (made without them).
 * A player whose own income was given (`known`) is left out: its figure is the one supplied. Ascending ids. Pure.
 */
export function statedShifts(
  plain: readonly EnemyDeployEstimate[],
  scaled: readonly EnemyDeployEstimate[],
  prior: EnemyIncomePrior | undefined,
): StatedShift[] {
  if (!prior?.stated) return [];
  const before = new Map(plain.map((e) => [e.playerId, e.estimate]));
  return scaled
    .filter((e) => e.stated && !e.known && before.has(e.playerId) && before.get(e.playerId) !== e.estimate)
    .map((e) => ({ player: e.playerId, was: before.get(e.playerId)!, now: e.estimate, by: prior.stated!.players }))
    .sort((a, b) => a.player - b.player);
}

/** #567: the warning naming each opponent a known income moved (#444), and by how much; `null` with none. */
export function statedShiftWarning(shifts: readonly StatedShift[], name: (id: number) => string = String): string | null {
  if (!shifts.length) return null;
  const by = shifts[0]!.by.map((x) => `player ${name(x.id)}'s ${x.income}`).join(', ');
  const moved = shifts.map((x) => `player ${name(x.player)} ~${x.was} → ~${x.now}`).join(', ');
  return (
    `The known income${shifts[0]!.by.length === 1 ? '' : 's'} given (${by}) moved ${shifts.length === 1 ? 'another opponent\'s estimate' : 'other opponents\' estimates'}: ${moved} (#444: ` +
    'incomes stated in chat scale the fog prior of every opponent who stated none). To size them without it, give those incomes source "board" or leave them out.'
  );
}

/**
 * #332: in a commerce game with a rising army price (multiplier m > 0), what each estimate read off the board
 * (`visible`, `exact`: its base and bonuses, in gold) buys in armies, its Reinforcement card's armies kept on top.
 * An observed, tracked or prior figure is already armies and is left as it is. Unchanged with m = 0.
 */
export function applyArmyPrice(estimates: EnemyDeployEstimate[], m: number): EnemyDeployEstimate[] {
  if (!(m > 0)) return estimates;
  return estimates.map((e) => {
    if (e.source !== 'visible' && e.source !== 'exact') return e;
    const card = e.card?.armies ?? 0;
    const gold = e.estimate - card;
    return { ...e, estimate: armiesForGold(gold, m) + card, armyPrice: { gold, multiplier: m } };
  });
}

/**
 * G2 (PLAN-TEAMS D3; owner spec 2026-11-23): each estimate under the Sanctions on its player. Every income
 * figure used for it is cut by the client's rule ({@link sanctionedIncome}): the estimate's income (its
 * Reinforcement card left out, kept on top), whatever its source — read off the board, observed, tracked or
 * the fog prior — and thin evidence's range (tracked, prior, trend, lower, upper, midpoint, toward, figure).
 * The card bites from the turn after it is played (`fromTurn`) through its last turn: a figure read only from
 * deploys made on or after `fromTurn` (an observed deploy of last turn, every turn behind a tracked figure)
 * already carries the cut and is left whole (`carried`); a card with no `fromTurn` cuts every figure. A
 * negative percentage raises them. Unchanged without.
 */
export function applySanctions(
  estimates: EnemyDeployEstimate[],
  sanctions: readonly { player: number; percentage: number; untilTurn: number; fromTurn?: number }[],
  turn?: number | null,
): EnemyDeployEstimate[] {
  if (!sanctions.length) return estimates;
  return estimates.map((e) => {
    const on = sanctions.filter((x) => x.player === e.playerId);
    if (!on.length) return e;
    const percentages = on.map((x) => x.percentage);
    const card = e.card?.armies ?? 0;
    const before = e.estimate - card;
    const untilTurn = Math.max(...on.map((x) => x.untilTurn));
    const starts = on.map((x) => x.fromTurn).filter((t): t is number => t !== undefined);
    const fromTurn = starts.length === on.length ? Math.min(...starts) : undefined;
    // The turns of deploys behind the figure: last turn's for an observed one, the track's for a tracked one.
    const behind =
      e.source === 'observed'
        ? turn !== null && turn !== undefined
          ? [turn - 1]
          : []
        : e.source === 'tracked' || (e.thinEvidence && e.source !== 'prior')
          ? (e.trackedTurns ?? [])
          : [];
    const trackTurns = e.trackedTurns ?? [];
    const carried = fromTurn !== undefined && behind.length > 0 && behind.every((t) => t >= fromTurn);
    const trackCarried = fromTurn !== undefined && trackTurns.length > 0 && trackTurns.every((t) => t >= fromTurn);
    const cut = (x: number) => sanctionedIncome(x, percentages);
    const z = e.thinEvidence;
    let thinEvidence = z;
    let after: number;
    if (z) {
      // The track's figures stay whole when every turn behind them was under the card; the prior is always cut.
      const track = (x: number) => (trackCarried ? x : cut(x));
      const lower = track(z.lower);
      const upper = Math.max(lower, cut(z.upper));
      const midpoint = lower + Math.ceil((upper - lower) / 2 - 1e-9);
      const toward = Math.min(upper, Math.max(lower, trackCarried && z.toward === z.tracked ? z.toward : cut(z.toward)));
      const figure = toward + Math.ceil(z.weight * (midpoint - toward) - 1e-9);
      thinEvidence = {
        ...z,
        tracked: track(z.tracked),
        prior: z.prior === null ? null : cut(z.prior),
        trend: z.trend === null ? null : track(z.trend),
        lower,
        upper,
        midpoint,
        toward,
        figure,
        ...(z.pace ? { pace: { ...z.pace, figure: cut(z.pace.figure) } } : {}),
      };
      // The estimate is the figure when thin evidence set it, else the figure it chose, cut alike.
      after = before === z.figure ? figure : carried ? before : cut(before);
    } else after = carried ? before : cut(before);
    return {
      ...e,
      estimate: after + card,
      ...(thinEvidence !== z ? { thinEvidence } : {}),
      sanctioned: {
        percentages,
        untilTurn,
        ...(fromTurn !== undefined ? { fromTurn } : {}),
        before,
        after,
        applied: !carried,
        ...(carried ? { carried: true as const } : {}),
      },
    };
  });
}

/** The opponents' estimates, the game profile and the goal it picks (rule 0p). */
/**
 * The opponents' deploy estimates of one {@link planTurn} call (`planEstimates.during`), kept by the identity of what
 * they are read from: a plan on a large board makes 6–18 passes over one input, each of which worked them out again.
 */
export const planEstimates = callMemo<ReturnType<typeof planEnemyEstimates>>();

function opponentsCtx(input: PlanInput): OpponentsCtx {
  const { graph: g, board, me } = input;
  const s = input.settings ?? {};
  const baseIncome = Math.max(0, Math.floor(s.baseIncome ?? DEFAULT_BASE_INCOME));
  const opts = input.options ?? {};
  const income = Math.max(0, Math.floor(input.income));
  // #253: what I earn before the army cap's cut. The fog prior and the standing compare economies,
  // and the cap is mine alone, so they read it; what I deploy (`income`) is what the cap leaves.
  const capCut = input.incomeCap ? Math.max(0, Math.floor(input.incomeCap.uncapped - input.incomeCap.received)) : 0;
  const earnedIncome = income + capCut + Math.max(0, Math.floor(input.committed ?? 0));
  const ctx = input.game ?? {};
  /** My teammates (#128): players on my team, never a threat, a target or an estimate. */
  const allies = alliesOf(me, ctx.players);
  /** Not me, not a teammate: whose deploy is estimated. */
  const notAlly = (p: number) => p !== me && !allies.has(p);
  /** The turn being planned, when known (the opening board is the first turn's only, #128). */
  const turnNow = input.turn ?? ctx.turn ?? null;
  const estimateIncome = earnedIncome - Math.max(0, Math.floor(input.cardArmies ?? 0));
  const sanctions = input.sanctions?.length ? input.sanctions : undefined;
  // #368: a what-if enemyDeploy sizes every opponent itself, so a known income is left out under it.
  const known = input.knownIncome?.length && opts.enemyDeploy === undefined ? input.knownIncome : undefined;
  // One planTurn call plans the same board in many passes: the estimates, a pure reading of these, are made once
  // per call for the same ones (`planEstimates`; nothing below changes them).
  const { estimates: allEstimates, prior: incomePrior, priorSkipped: incomePriorSkipped } = planEstimates.of(
    [g, board, me, estimateIncome, input.settings, input.previousBoard, input.previousOrders, input.tracks, input.game, turnNow, sanctions, known],
    () =>
      planEnemyEstimates({
        graph: g,
        board,
        me,
        income: estimateIncome,
        settings: s,
        ...(input.previousBoard ? { previousBoard: input.previousBoard } : {}),
        ...(input.previousOrders ? { previousOrders: input.previousOrders } : {}),
        ...(input.tracks ? { tracks: input.tracks } : {}),
        game: ctx,
        turn: turnNow,
        ...(sanctions ? { sanctions } : {}),
        ...(known ? { known } : {}),
      }),
  );
  const estimateList = allEstimates.filter((e) => notAlly(e.playerId));
  /** An opponent's income: its deploy estimate less the Reinforcement card the clock adds (#164). */
  const incomeOf = (e: EnemyDeployEstimate) => e.estimate - (e.card?.armies ?? 0);
  // ---- 0p. the game profile ----
  const profile = gameProfile({
    graph: g,
    board,
    me,
    players: ctx.players ?? [],
    settings: {
      ...(s.luckModifier !== undefined ? { luckModifier: s.luckModifier } : {}),
      ...(s.roundingMode !== undefined ? { roundingMode: s.roundingMode } : {}),
      ...(ctx.cards !== undefined ? { cards: ctx.cards } : {}),
      ...(s.localDeployments !== undefined ? { localDeployments: s.localDeployments } : {}),
      ...(s.noSplit !== undefined ? { noSplit: s.noSplit } : {}),
      ...(ctx.commanders !== undefined ? { commanders: ctx.commanders } : {}),
      ...(ctx.fog !== undefined ? { fog: ctx.fog } : {}),
      ...(s.offensiveKillRate !== undefined ? { offensiveKillRate: s.offensiveKillRate } : {}),
      ...(s.defensiveKillRate !== undefined ? { defensiveKillRate: s.defensiveKillRate } : {}),
      ...(s.oneArmyStandsGuard !== undefined ? { oneArmyStandsGuard: s.oneArmyStandsGuard } : {}),
    },
    ...(ctx.turn !== undefined ? { turn: ctx.turn } : {}),
    ...(ctx.picking !== undefined ? { picking: ctx.picking } : {}),
    ...(ctx.endRules ? { endRules: ctx.endRules } : {}),
    // #427: my Reinforcement card is a one-off deploy like an opponent's, so the standing reads income without it.
    income: earnedIncome - Math.max(0, Math.floor(input.cardArmies ?? 0)),
    // #164 x #167: an opponent's Reinforcement card is a one-off deploy, not income: the standing
    // and the FFA ranking read each estimate less its card. PLAN-TEAMS C3: teammates' estimates go
    // too, for the team standing (the profile keeps them off the opponents' side).
    estimates: allEstimates.filter((e) => e.playerId !== me).map((e) => ({ ...e, estimate: incomeOf(e) })),
    // #275 (b): an untrusted opponent is compared at its figure, and the game is never even while it runs
    // (not under a what-if enemy_deploy, which sizes everything itself).
    ...(input.untrusted?.length && input.options?.enemyDeploy === undefined ? { untrusted: input.untrusted.map((u) => ({ playerId: u.player, deploy: u.deploy })) } : {}),
    // #94: opponents the tracker found with nothing in view, for the 'unknown' standing note.
    unseen: (input.tracks ?? []).flatMap((t) =>
      t.earnedAtLeast ? [{ playerId: t.playerId, turnsUnseen: t.turnsUnseen, turnsUnseenAtLeast: t.turnsUnseenAtLeast, earnedAtLeast: t.earnedAtLeast.total }] : [],
    ),
  });
  // B2: the truces in force (plan/relations.ts). T9: a player an enforced truce holds is no foe.
  const truce = truceOf(input, { notFoe: (p) => !notAlly(p), format: profile.format, turnNow });
  /** A player whose stacks threaten me and whose territories I may attack: not me, not a teammate. */
  const foe = (p: number) => notAlly(p) && !truce.enforced.has(p);
  /** The profile picks the goal and tunes the scoring (rule 0p): adapting, with no explicit goal. */
  const auto = opts.adapt === true && opts.goal === undefined;
  /** Rule 0p.3: behind on income. */
  const behind = auto && profile.standing === 'behind';
  /** Rule 0p.3 (#72): behind on income in a 1v1 — strike (stay balanced, break first), never defend. */
  const strike = behind && profile.format === '1v1';
  // #382: a siege plans as balanced; `siege` below carries what differs.
  const goal: PlanGoal = opts.goal === 'siege' ? 'balanced' : (opts.goal ?? (behind && !strike ? 'defend' : 'balanced'));
  const balanced = goal === 'balanced';
  /** Rule 0p.3: behind — size attacks at the minimum (no pressure margin). */
  const minimal = behind;
  /** #303: my income over the last turns, this one (what I deploy, card armies out) last. */
  const trendNow =
    turnNow !== null && input.incomeHistory?.length
      ? incomeTrend(input.incomeHistory, { turn: turnNow, income: Math.max(0, income - Math.max(0, Math.floor(input.cardArmies ?? 0))) })
      : undefined;
  /** Rule 0p.3: ahead in a 1v1 — pressure allowed at {@link AHEAD_PRESSURE_FACTOR}. */
  const pressureFactor = auto && profile.format === '1v1' && profile.standing === 'ahead' ? AHEAD_PRESSURE_FACTOR : PRESSURE_FACTOR;
  /** The pressure margin over an estimated deploy: none when sizing at the minimum. */
  const marginFor = (d: number) => (minimal ? 0 : pressureMargin(d));
  /** Goals that refuse to complete a bonus they cannot hold (R3); the others only warn. */
  const guarded = balanced || goal === 'defend';
  const focus = new Set(opts.focusBonusIds ?? []);
  const reserve = Math.min(income, Math.max(0, Math.floor(opts.reserve ?? 0)));
  const custom = opts.enemyDeploy !== undefined;
  const mineAtStart = new Set(
    board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === me ? [t.territoryId] : [])),
  );
  // As {@link defaultEnemyDeploy}, over the opponents only (teammates out, #128).
  const enemyDeploy = custom
    ? Math.max(0, Math.floor(opts.enemyDeploy!))
    : estimateList.reduce(
        (m, e) =>
          board.territories.some(
            (t) =>
              t.owner.kind === 'player' &&
              t.owner.playerId === e.playerId &&
              (t.armies !== null || (ownerShown(t) !== undefined && !visibleState(t))) &&
              g.territoryById.has(t.territoryId) &&
              neighborsOf(g, t.territoryId).some((n) => mineAtStart.has(n)),
          )
            ? Math.max(m, e.estimate)
            : m,
        baseIncome,
      );
  const estimates = new Map(estimateList.map((e) => [e.playerId, e]));
  /** The deploy assumed for one opponent's threat: the override, else its own estimate. */
  const deployOf = (player: number) => (custom ? enemyDeploy : (estimates.get(player)?.estimate ?? baseIncome));
  /** One opponent's income per turn: {@link deployOf} less the Reinforcement card it adds (#164). */
  const incomeOfPlayer = (player: number) => {
    const e = custom ? undefined : estimates.get(player);
    return e ? incomeOf(e) : deployOf(player);
  };
  // #275 (b): the untrusted marks, and the members of the positive bonuses I hold in full at the start.
  const untrusted = new Map((custom ? [] : (input.untrusted ?? [])).map((u) => [u.player, Math.max(0, Math.floor(u.deploy))]));
  const guardedByHeld = new Set<number>();
  if (untrusted.size)
    for (const b of g.map.bonuses) {
      if (b.value <= 0) continue;
      const ts = bonusTerritories(g, b.id);
      if (ts.length && ts.every((t) => mineAtStart.has(t))) for (const t of ts) guardedByHeld.add(t);
    }
  const untrustedAt = (player: number, t: number): number => (guardedByHeld.has(t) ? (untrusted.get(player) ?? 0) : 0);
  // ---- #382: the siege (plan/siege.ts) ----
  const siegeArgs = {
    g,
    state: new Map(board.territories.map((t) => [t.territoryId, t])),
    mineAtStart,
    foe,
    incomeOfPlayer,
    deployOf,
    myIncome: Math.max(0, earnedIncome - Math.max(0, Math.floor(input.cardArmies ?? 0))),
    tracks: input.tracks,
    settings: s,
    ...(input.turn !== undefined ? { turn: input.turn } : {}),
    ...(input.siegeMemory ? { memory: input.siegeMemory } : {}),
  };
  const sieged = opts.goal === 'siege' ? siegeOf({ ...siegeArgs, target: opts.siegeTarget }) : undefined;
  const siege: Siege | undefined = sieged && 'siege' in sieged ? sieged.siege : undefined;
  // #772: a siege presses its target whether or not the trigger fired (`ready` is reported only): until
  // #772 the target's territories outside its breakable bonuses were no targets before it, so a siege short
  // of the trigger attacked the other players instead.
  // #441: the neutrals an avoided player is visibly collecting are no targets either; #457: nor a truce partner's.
  const skirted = skirtedNeutrals({ ...input, board }, { foe, deployOf, settings: s, ...(truce.keptWith ? { truce: truce.keptWith } : {}) });
  const truceNow: typeof truce = skirted.size
    ? {
        ...truce,
        skirted,
        avoided: (t: number) => skirted.has(t) || truce.avoided(t),
        noTarget: (t: number) => skirted.has(t) || truce.noTarget(t),
      }
    : truce;
  /**
   * #201: the planning horizon. Once the outlook (#178) says the game is decided — winning or losing
   * for OUTLOOK_TURNS turns running — every payback test counts the turns the game has left instead
   * of PAYBACK_TURNS: the loser's strength over the winner's income per turn (winning: the strongest
   * opponent's strength, its high when bounded, over my income; losing: mine over the strongest
   * opponent's deploy estimate), at least DECIDED_PAYBACK_MIN, at most PAYBACK_TURNS. Adapting only.
   * #208: winning on the likely high alone (`estimated`) counts that likely high, said as an estimate.
   * #228: losing on the estimate (`estimated`: mine far below the likely high, corroborated by the
   * main front or my income) counts the same figures as losing on the bound, said as an estimate.
   * #988: never losing on a read the surrender line calls thin (`surrenderThin` on the latest turn: an estimate
   * lifted above the tracked figure, its frontier read under the evidence bar, the tracked figure alone not below):
   * the payback stays at PAYBACK_TURNS (`decidedThin`, a rationale line).
   */
  const lastTurn = opts.outlook?.turns.at(-1);
  const decidedThin = auto && opts.outlook?.state === 'losing' && lastTurn?.surrenderThin ? lastTurn.surrenderThin : undefined;
  const decidedGame = (() => {
    const o = opts.outlook;
    const last = o?.turns.at(-1);
    if (!auto || !o || !last || (o.state !== 'winning' && o.state !== 'losing') || decidedThin) return undefined;
    const likely = o.state === 'winning' && last.estimated && last.likely ? last.likely.high : undefined;
    const lostOnEstimate = o.state === 'losing' && last.estimated === true;
    const loser =
      likely ?? (o.state === 'winning' ? (last.strongest ? (last.strongest.high ?? last.strongest.low) : 0) : last.mine);
    const rate = o.state === 'winning' ? income : last.strongest ? incomeOfPlayer(last.strongest.playerId) : 0;
    if (rate <= 0) return undefined;
    const turns = Math.min(PAYBACK_TURNS, Math.max(DECIDED_PAYBACK_MIN, Math.ceil(loser / rate)));
    return turns < PAYBACK_TURNS ? { state: o.state, turns, loser, rate, ...(likely !== undefined || lostOnEstimate ? { estimated: true as const } : {}) } : undefined;
  })();
  /** The turns every payback test counts: {@link PAYBACK_TURNS}, or fewer once the game is decided (#201). */
  const paybackTurns = decidedGame?.turns ?? PAYBACK_TURNS;
  return {
    g,
    board,
    me,
    s,
    baseIncome,
    opts,
    income,
    earnedIncome,
    ...(input.incomeCap ? { incomeCap: input.incomeCap } : {}),
    game: ctx,
    allies,
    foe,
    teamFocus: teamFocusOf(board, allies, foe),
    truce: truceNow,
    turnNow,
    incomePrior,
    incomePriorSkipped,
    estimateList,
    incomeOf,
    profile,
    auto,
    behind,
    strike,
    goal,
    balanced,
    ...(siege ? { siege } : {}),
    ...(sieged && 'warning' in sieged ? { siegeWarning: sieged.warning } : {}),
    minimal,
    ...(trendNow ? { incomeTrend: trendNow } : {}),
    pressureFactor,
    marginFor,
    guarded,
    focus,
    reserve,
    custom,
    mineAtStart,
    enemyDeploy,
    estimates,
    deployOf,
    incomeOfPlayer,
    untrustedAt,
    decidedGame,
    ...(decidedThin ? { decidedThin: { coverage: decidedThin.coverage, tracked: decidedThin.tracked } } : {}),
    paybackTurns,
    capturePaybackTurns: paybackTurns,
  };
}

/** The territories as the board shows them, and what holding them is worth (#70, #85, #125). */
function boardCtx(input: PlanInput, o: OpponentsCtx): BoardCtx {
  const { g, board, me, s, baseIncome, income, focus } = o;
  const state = new Map<number, BoardState['territories'][number]>();
  for (const t of board.territories) if (g.territoryById.has(t.territoryId)) state.set(t.territoryId, t);
  const label = (id: number) => `${g.territoryById.get(id)!.name} (#${id})`;
  const bonusName = (id: number) => `${g.bonusById.get(id)!.name} (#${id})`;
  const isMine = (id: number) => {
    const o = state.get(id)?.owner;
    return o?.kind === 'player' && o.playerId === me;
  };
  const mine = [...state.keys()].filter(isMine).sort(byNum);
  const mineSet = new Set(mine);
  // Next turn's income (#85): this turn's, less its card armies, moved by what the one income rule
  // ({@link boardIncome}) says the holdings `after` change — bonuses completed (negative ones
  // too), per-territory armies, the floor at 0.
  const incomeRulesNow = { base: baseIncome, per: s.bonusArmyPer ?? 0 };
  const boardIncomeNow = boardIncome(g, mineSet, incomeRulesNow).total;
  const cardArmies = Math.max(0, Math.floor(input.cardArmies ?? 0));
  /**
   * The income change (#70, #85) from holding `after` instead of what I held at the start: the one
   * income rule's ({@link boardIncome}) total over `after` less its total now — every bonus whose
   * completion changes (negative ones and superbonuses included), per-territory armies, and the
   * floor at 0 on both sides, so a change computed below the floor is what war.app pays.
   * Next income, R3, rule 4c's scoring and its guard all read it.
   */
  const incomeGain = (after: ReadonlySet<number>): number => boardIncome(g, after, incomeRulesNow).total - boardIncomeNow;
  /**
   * {@link incomeGain} of my land at the start with the territories of `added` brought in and those of `removed`
   * taken away, read off the bonuses those are in (`incomeFrom`): the same figure, without the set built or every
   * bonus on the map asked.
   */
  const incomeAtStart = incomeFrom(g, mineSet, incomeRulesNow);
  const incomeGainWith = (added: Iterable<number>, removed?: Iterable<number>): number =>
    incomeAtStart.with(added, removed) - boardIncomeNow;
  /** Next income after a change of `gain`: this turn's, less its card armies, moved by `gain`. */
  const nextIncomeWith = (gain: number) => Math.max(0, income + Math.max(0, Math.floor(input.committed ?? 0)) - cardArmies + gain);
  const incomeAfter = (after: ReadonlySet<number>) => nextIncomeWith(incomeGain(after));
  const armiesOf = (id: number) => state.get(id)?.armies ?? 0;
  // #274: where my commander stands, and its step toward safety when it walks this turn: within
  // COMMANDER_CLEAR_MOVES moves of an enemy or fogged territory, with a territory of mine farther
  // from all of them reachable (plan/commander.ts). Only with one commander of mine on the board.
  const myCommanderHomes = mine.filter((id) => (state.get(id)?.specialUnits ?? []).some((u) => u.kind === 'commander' && u.playerId === me));
  const hostile = [...state.values()]
    .filter((t) => t.owner.kind === 'unknown' || t.armies === null || (t.owner.kind === 'player' && t.owner.playerId !== me && !o.allies.has(t.owner.playerId)))
    .map((t) => t.territoryId);
  const place = myCommanderHomes.length === 1 ? commanderPlace(g, myCommanderHomes[0]!, (t) => mineSet.has(t), hostile) : undefined;
  // Owner 2026-12-06: with the guard on, a walk off a territory with no army needs one deployed there first (the deploy
  // book pays it before any other deploy, `guardOwed`); when nothing can be deployed there, the commander stays.
  const owed = place?.retreat ? guardOwed((s.oneArmyStandsGuard ?? true) !== false, armiesOf(place.territory)) : 0;
  const guardPayable = (id: number, n: number) => {
    if (income < n) return false;
    if (!s.localDeployments) return true;
    const pools = deployPools(g, mineSet, income);
    return !pools.bonuses.length || chargeDeploys(pools, new Map([[id, n]])).anywhereUsed <= pools.anywhere;
  };
  const commanderAt: CommanderPlace | undefined =
    place && o.opts.commanderWalks === false
      ? { territory: place.territory, distance: place.distance, pinned: true as const }
      : place?.retreat && owed > 0 && !guardPayable(place.territory, owed)
        ? { territory: place.territory, distance: place.distance, guardless: { to: place.retreat.to } }
        : place;
  const leaving = commanderAt?.retreat?.from;
  /**
   * The armies the special units on `id` fight as (a commander: {@link COMMANDER_STRENGTH}); #274: my
   * commander walking away this turn is not counted where it stood (nor, until it lands, where it goes).
   */
  const unitsStanding = (id: number) =>
    id === leaving ? state.get(id)?.specialUnits?.filter((u) => !(u.kind === 'commander' && u.playerId === me)) : state.get(id)?.specialUnits;
  const unitsAt = (id: number) => (mineSet.has(id) ? holdingStrength : specialUnitStrength)(unitsStanding(id));
  const commanderOn = (id: number) => unitsStanding(id)?.some((u) => u.kind === 'commander') === true;
  /**
   * #128: a territory holding a special unit whose strength the board does not carry (a boss, a custom unit with no
   * plain strength): it counts as 0 everywhere, so no attack on it is sized as sure. So does one a mod wards (a
   * fort, a Shield, a Monolith): no attack takes it, whatever its size.
   */
  const strange = (id: number) => (state.get(id)?.specialUnits ?? []).filter((u) => u.kind !== 'commander' && !u.combat);
  const uncounted = (id: number) => state.get(id)?.wards !== undefined || strange(id).length > 0;
  const strangeKind = (id: number) =>
    [...new Set(strange(id).map((u) => (u.kind === 'boss' ? 'a boss' : u.kind === 'custom' ? 'a custom unit' : 'a special unit')))].join(' and ');
  /** What an {@link uncounted} territory holds, and why that stops an attack. */
  const uncountedWhy = (id: number) => wardText(state.get(id)?.wards) ?? `${strangeKind(id)}, whose strength the board does not carry`;
  /**
   * What a territory defends as now: its armies plus its special units. #417 (the breach force): land a
   * static seat left whose armies the fog hides stands on {@link VACATED_FOG_ARMIES} at most.
   */
  const defenceAt = (id: number) => (fogVacated(input.vacated, state.get(id), id) ? VACATED_FOG_ARMIES : armiesOf(id)) + unitsAt(id);

  // ---- income change (#70): the one computation nextIncome, R3 and the negative-bonus rules use ----
  const bonusTs = new Map(g.map.bonuses.map((b) => [b.id, bonusTerritories(g, b.id)]));
  /** The bonuses each territory is in (superbonuses through their members included). */
  const bonusesWith = new Map<number, number[]>();
  for (const [id, ts] of bonusTs) for (const t of ts) bonusesWith.set(t, [...(bonusesWith.get(t) ?? []), id]);
  /**
   * Bonuses complete over `after` that were not complete at the start of the turn, sorted by id.
   * Such a bonus has a territory in `after` that was not mine at the start, so only the bonuses of
   * those territories are looked at (every bonus on the map was, many times a plan: #172 review).
   */
  const completedBy = (after: ReadonlySet<number>): number[] => completedOver((t) => after.has(t), after);
  /**
   * {@link completedBy} over the territories `holds` says are held, given every one of them that
   * was not mine at the start (`fresh`; mine are skipped).
   */
  const completedOver = (holds: (t: number) => boolean, fresh: Iterable<number>): number[] => {
    const out = new Set<number>();
    for (const t of fresh) {
      if (mineSet.has(t)) continue;
      for (const id of bonusesWith.get(t) ?? []) if (!out.has(id) && bonusTs.get(id)!.every(holds)) out.add(id);
    }
    return [...out].sort(byNum);
  };
  /**
   * The per-territory income (#125; Extra Armies for Territories) that `k` more territories add to
   * what I hold now: floor(territories / per) over the base, at 1/per a territory once past it (a
   * fraction, so a capture that does not cross a multiple of `per` still counts its share). 0 off.
   */
  const territoryShare = (k: number): number => {
    const per = s.bonusArmyPer ?? 0;
    if (per <= 0 || k <= 0) return 0;
    const now = mine.length;
    const exact = (n: number) => Math.max(baseIncome, n / per);
    return Math.round((exact(now + k) - exact(now)) * 100) / 100;
  };
  /** Income a turn that capturing `_t` adds on its own (#125): its bonuses' and its per-territory share. */
  const plainWorth = (_t: number, gain: number): number => Math.max(gain, territoryShare(1));
  /** `t` is in a bonus the caller focused: the negative-bonus rules never refuse it. */
  const inFocus = (t: number) => [...focus].some((id) => bonusTs.get(id)?.includes(t));
  return {
    territories: state,
    label,
    bonusName,
    isMine,
    mine,
    mineSet,
    boardIncomeNow,
    cardArmies,
    incomeGain,
    incomeGainWith,
    nextIncomeWith,
    incomeAfter,
    armiesOf,
    unitsAt,
    uncounted,
    uncountedWhy,
    commanderOn,
    strangeKind,
    defenceAt,
    bonusTs,
    bonusesWith,
    completedBy,
    completedOver,
    territoryShare,
    plainWorth,
    inFocus,
    commanderAt,
    vacated: input.vacated ?? new Map(),
  };
}

/** The combat model (S2, #126): kill rates, luck, rounding, and what a capture or a hold costs. */
function combatCtx(o: OpponentsCtx, b: BoardCtx): CombatCtx {
  const { g, board, me, s, opts, foe } = o;
  const { territories: state, isMine, armiesOf, defenceAt } = b;
  const guard = (s.oneArmyStandsGuard ?? true) ? 1 : 0;
  /** #163: an opponent may hold a Bomb: every hold is sized as if its stack were halved first. */
  const bombOn = opts.opponentsMayHoldBomb === true;
  const rates = {
    offensiveKillRate: s.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE,
    defensiveKillRate: s.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE,
  };
  /** The exact combat model's settings (S2): kill rates, luck, rounding. */
  const combat = combatSettings(s);
  const chanceOf = (armies: number, defenders: number) => winChance(armies, defenders, combat);
  /** The least win chance an ordinary capture is sized for (S2; #126: 95% by default with luck on). */
  const minWin = opts.minWinChance !== undefined ? minWinChanceOf(opts.minWinChance) : defaultMinWinChance(s);
  /** Exact results: 0% luck under straight rounding, where every chance is 0 or 1. */
  const exactCombat = !combat.luck && combat.rounding !== 'WeightedRandom';
  /**
   * #126: the chance each capture of `t` is sized for, so the captures a bonus still needs reach
   * {@link minWin} together: minWin^(1/k), k the most members not mine of any positive bonus `t`
   * is in (1 outside a bonus). 1 when minWin is.
   */
  const missingOf = new Map<number, number>();
  const heldAtStart = new Set(
    board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === me ? [t.territoryId] : [])),
  );
  for (const bonus of g.map.bonuses) {
    if (bonus.value <= 0) continue;
    const ts = bonusTerritories(g, bonus.id);
    const missing = ts.filter((x) => !heldAtStart.has(x)).length;
    for (const x of ts) missingOf.set(x, Math.max(missingOf.get(x) ?? 1, missing));
  }
  const chanceAt = (t: number) => (minWin >= 1 ? 1 : minWin ** (1 / (missingOf.get(t) ?? 1)));
  const costMemo = new Map<string, number | null>();
  /** An ordinary capture's size against `defenders`, at `chance` (default {@link minWin}). */
  const costOf = (defenders: number, chance = minWin): number | null => {
    const key = `${defenders}|${chance}`;
    if (!costMemo.has(key)) costMemo.set(key, captureCost(defenders, s, chance));
    return costMemo.get(key)!;
  };
  /** An ordinary capture of `t`'s size against `defenders` (default what defends it now), at {@link chanceAt}. */
  const costAt = (t: number, defenders = defenceAt(t)): number | null => costOf(defenders, chanceAt(t));
  /** {@link toTake} by defenders, for this plan's settings. */
  const takeMemo = new Map<number, number | null>();
  /**
   * The attack that takes `defenders` (holds, threats, retakes): `armiesToTake` with exact results;
   * else (#126) the fewest attackers whose win chance exceeds {@link HOLD_FALL_CHANCE}, so a stack
   * that "needs N to take, above the threat" falls to that threat at most that often.
   */
  const toTake = (defenders: number): number | null => {
    if (exactCombat) return armiesToTake(defenders, rates);
    if (!takeMemo.has(defenders))
      takeMemo.set(defenders, defenders <= 0 ? 1 : armiesForChance(defenders, HOLD_FALL_CHANCE + 1e-9, combat));
    return takeMemo.get(defenders)!;
  };
  /**
   * What capturing `x` costs the economy (#125): the armies its attackers lose (the defenders'
   * kills at the defensive rate) plus the one army left on it — not the armies sent, whose
   * survivors are still mine. That one army is waived when a territory of mine beside it that
   * faces no visible enemy already has idle armies enough to take it (nothing is deployed for
   * it). Infinity when it cannot be taken.
   */
  const econCostAt = (x: number): number => {
    const c = costAt(x);
    if (c === null) return Infinity;
    const lost = Math.min(c - 1, straightKills(defenceAt(x), rates.defensiveKillRate));
    const idle = neighborsOf(g, x).some(
      (n) =>
        isMine(n) &&
        armiesOf(n) - guard >= c &&
        !neighborsOf(g, n).some((y) => {
          const o = state.get(y)?.owner;
          return o?.kind === 'player' && foe(o.playerId);
        }),
    );
    return lost + (idle ? 0 : 1);
  };
  const luck = luckFraction(s.luckModifier);
  const weightedRounding = s.roundingMode !== undefined && s.roundingMode !== 'StraightRound';
  const noSplit = s.noSplit === true;
  return {
    guard,
    bombOn,
    rates,
    combat,
    chanceOf,
    minWin,
    exactCombat,
    heldAtStart,
    chanceAt,
    costOf,
    costAt,
    toTake,
    econCostAt,
    luck,
    weightedRounding,
    noSplit,
  };
}

/**
 * #813 (research): `full-offence-<N>` in `PlanOptions.experiments` starts the free-for-all lead lever above an army lead
 * of N× instead of {@link FFA_LEAD_FROM}× (`full-offence-3`: the rule before #813).
 */
export const FULL_OFFENCE_PREFIX = 'full-offence-';

/** #813: the full offence's N from `PlanOptions.experiments`, or null when none is named. */
export function fullOffenceLead(experiments: readonly string[] | undefined): number | null {
  const e = experiments?.find((x) => x.startsWith(FULL_OFFENCE_PREFIX));
  if (!e) return null;
  const n = Number(e.slice(FULL_OFFENCE_PREFIX.length));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Where I stand on armies (#167, #201, rule 0p.3), and the rules that switches. */
function standingCtx(o: OpponentsCtx, b: BoardCtx): StandingCtx {
  const { me, opts, foe, profile, auto } = o;
  const { territories: state, mine, unitsAt } = b;
  /**
   * #167: my army lead over the largest opponent in view — my visible armies and special units over
   * theirs (Infinity with no opponent in view). Rule 0p.2 scales with it, and above
   * `leadFrom`× it is off (FFA_LEAD_FROM in a free-for-all since #813).
   */
  const armyLead = (() => {
    const by = new Map<number, number>();
    for (const [id, st] of state)
      if (st.owner.kind === 'player' && st.armies !== null) by.set(st.owner.playerId, (by.get(st.owner.playerId) ?? 0) + st.armies + unitsAt(id));
    const my = by.get(me) ?? 0;
    const rival = [...by].filter(([p]) => foe(p)).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return { my, rival: rival?.[0], theirs: rival?.[1] ?? 0, ratio: rival && rival[1] > 0 ? my / rival[1] : Infinity };
  })();
  /**
   * #167: adapting (rule 0p), the lead switches rule 0p.2 off. Visible armies only, so under fog a
   * strong player showing one small stack would inflate it: the lever also needs me first in the
   * profile's FFA ranking on strength (armies + STRENGTH_INCOME_TURNS × income), when there is one.
   */
  // #772: an adapting siege keeps the lead lever (its lead strikes take the target first, plan/strike.ts).
  const leadGoal = opts.goal === undefined || opts.goal === 'siege';
  // #813: full offence from any army lead in a free-for-all; an explicit siege and every other format keep the old one.
  const leadFrom =
    profile.format === 'ffa' && profile.opponents >= 2 && opts.goal !== 'siege' ? (fullOffenceLead(opts.experiments) ?? FFA_LEAD_FROM) : SECOND_FRONT_LEAD;
  const leadLever =
    opts.adapt === true &&
    leadGoal &&
    armyLead.rival !== undefined &&
    armyLead.ratio > leadFrom &&
    (profile.ranking === undefined || profile.ranking.myRank === 1);
  /**
   * #167: a clear FFA leader that is not me (strength at least AHEAD_RATIO × the next player's): the
   * player the others combine against, never a second front.
   */
  const clearLeader = (() => {
    const r = profile.ranking;
    if (!(opts.adapt === true && opts.goal === undefined) || !r || r.commonThreat === null || r.players.length < 2) return undefined;
    return r.players[0]!.strength >= AHEAD_RATIO * r.players[1]!.strength ? r.commonThreat : undefined;
  })();
  /**
   * #201: I lead this free-for-all on strength (adapting, two or more opponents left): the others
   * may combine against me, so a border is held against every adjacent opponent together, and a
   * break is sized to land against its owner's one deploy.
   */
  const ffaLeader = opts.adapt === true && leadGoal && profile.format === 'ffa' && profile.opponents >= 2 && profile.ranking?.leader === me;
  /**
   * #201: fund holds by the standing (adapting). Ahead: every held bonus is held for the worst case
   * (each border against the whole deploy) before any capture, completions included. Behind: each
   * border is sized for the expected attack (#59: movable armies next to it plus the whole deploy
   * estimate), not the worst case the growth trend projects, and the plan says what that gambles —
   * only the trend above the deploy, never the deploy itself (sizing below it broke #118);
   * my commander's territory is never sized so (1k). Ahead, a held bonus never waits behind the
   * expansion share either.
   */
  const holdPasses: 'worst' | 'expected' | undefined =
    opts.adapt === true && opts.goal === undefined
      ? profile.standing === 'ahead'
        ? 'worst'
        : profile.standing === 'behind'
          ? 'expected'
          : undefined
      : undefined;
  /** "3.3×" */
  const leadText = () => (Number.isFinite(armyLead.ratio) ? `${(Math.round(armyLead.ratio * 10) / 10).toFixed(1)}×` : 'unbounded (no opponent army in view)');
  /** My territories where my own commander stands: must-hold (rule 1k). */
  const myCommanders = new Set(
    mine.filter((id) => (state.get(id)?.specialUnits ?? []).some((u) => u.kind === 'commander' && u.playerId === me)),
  );
  // #274: a commander that walks this turn is pinned where it goes, no longer where it stood.
  const step = b.commanderAt?.retreat;
  if (step) {
    myCommanders.delete(step.from);
    myCommanders.add(step.to);
  }

  // ---- rule 0p.3 (#72): behind on armies ----
  // Adapting in a 1v1: my visible armies against the strongest opponent's visible armies, each
  // with the special units standing on them (a commander fights as COMMANDER_STRENGTH). Behind
  // (below BEHIND_RATIO×, strictly, as the plan states) means no trade below even: a combined
  // capture of a player's territory whose attacks lose more armies than they kill is not made.
  // A single capture needs no check: it kills every defender and loses at most
  // round(defenders × defensive rate) ≤ defenders, so it never trades below even (pinned by
  // tests at unusual kill rates) — revisit this if single-capture sizing ever changes.
  let armiesBehindVs: StandingCtx['armiesBehindVs'];
  if (auto && profile.format === '1v1') {
    const totals = new Map<number, number>();
    for (const st of state.values())
      if (st.owner.kind === 'player' && st.armies !== null)
        totals.set(
          st.owner.playerId,
          (totals.get(st.owner.playerId) ?? 0) + st.armies + specialUnitStrength(st.specialUnits),
        );
    const myArmies = totals.get(me) ?? 0;
    const [rival, theirs] = [...totals]
      .filter(([p]) => foe(p))
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [undefined, 0];
    if (rival !== undefined && theirs > 0 && myArmies < BEHIND_RATIO * theirs) armiesBehindVs = { myArmies, rival, theirs };
  }
  return {
    armyLead,
    leadLever,
    leadFrom,
    clearLeader,
    ffaLeader,
    holdPasses,
    leadText,
    myCommanders,
    armiesBehindVs,
    armiesBehind: armiesBehindVs !== undefined,
  };
}

/** Everything a planning pass reads and never changes (the estimates phase). */
export function planContext(input: PlanInput): PlanCtx {
  const o = opponentsCtx(input);
  const b = boardCtx(input, o);
  const c = combatCtx(o, b);
  const pileArgs = {
    territories: b.territories, mineSet: b.mineSet, unitsAt: b.unitsAt, foe: o.foe, income: o.income,
    ...(o.incomeTrend ? { incomeTrend: o.incomeTrend } : {}), auto: o.auto, goal: o.goal, noSplit: c.noSplit,
  };
  const reserve = o.reserve;
  // #421: the pile itself, for the break and all-in spends.
  const pile = pileOf(pileArgs);
  return {
    ...o, ...b, ...c, ...standingCtx(o, b), reserve,
    ...(pile ? { pile: { my: pile.my, turns: pile.turns } } : {}),
  };
}

/**
 * The rationale and warnings that state what the estimates phase decided: the goal and the profile
 * behind it (rule 0p), a decided game (#201), being behind on armies (rule 0p.3), the combat model's
 * settings (S2, #126), a possible Bomb (#163), Multi-Attack and No-Split (#124). The first lines of
 * every plan, in this order.
 */
export function noteEstimates(ctx: PlanCtx, state: PlanState): void {
  const { board, s, opts, earnedIncome: income, estimateList, profile, auto, strike, minimal, pressureFactor, decidedGame, decidedThin } = ctx;
  const { rates, minWin, exactCombat, bombOn, luck, weightedRounding, noSplit, armiesBehindVs } = ctx;
  const { warnings, rationale } = state;
  const profileText = `${profile.format}, ${profile.phase}, ${profile.standing}`;
  if (opts.adapt && opts.goal !== undefined) {
    // #385: under `siege` the planner runs as `balanced`, so name the goal the caller gave.
    rationale.push(`Goal ${opts.goal} was given explicitly, so it overrides the game profile (${profileText}): none of the profile's rules apply.`);
    // Also a warning: live, a script that always passed `goal: balanced` switched the 1v1 rules
    // (strike stack, breaks before expansion) off for two whole games, and nobody noticed.
    warnings.push(
      `Goal ${opts.goal} was given explicitly, so none of the game-profile rules for ${profile.format === 'ffa' ? 'an FFA' : profile.format === 'teams' ? 'a team game' : 'a 1v1'} apply this turn (standing ${profile.standing}): leave the goal out to let the profile choose it and apply them.`,
    );
  } else if (auto) {
    const strongest = estimateList.reduce((m, e) => Math.max(m, e.estimate), 0);
    // #287: a 1v1 can read behind on the armies in view alone; then the incomes are not why.
    const behindWhy =
      income <= BEHIND_RATIO * strongest
        ? `behind on income (${income} against ~${strongest})`
        : `behind on the board, not on income (${income} against ~${strongest}: the standing says why)`;
    rationale.push(
      strike
          ? `Goal balanced from the game profile (${profileText}): ${behindWhy} in a 1v1 — strike: break the opponent's bonuses with minimal attacks before expansion that completes nothing (holds of my own bonuses that pay for themselves still come first), sized at the minimum (no extra margin beyond what the rules require).`
          : minimal
          ? `Goal defend from the game profile (${profileText}): ${behindWhy}, so defend first and size attacks at the minimum (no extra margin beyond what the rules require).`
          : `Goal balanced from the game profile (${profileText}): the base goal.`,
    );
    if (pressureFactor !== PRESSURE_FACTOR)
      rationale.push(
        `Ahead in a 1v1 (${income} against ~${strongest}): keep attacking — pressure on an opponent next to the fog is allowed when each capture costs up to ${pressureFactor}× a typical neutral capture (instead of ${PRESSURE_FACTOR}×).`,
      );
  }
  if (decidedGame)
    rationale.push(
      `Outlook (#201): ${decidedGame.state} for ${OUTLOOK_TURNS} turns running${
        decidedGame.state === 'losing' && decidedGame.estimated ? ' (on an estimate under fog, #228: not a bound)' : ''
      }, so the game is decided — ${
        decidedGame.state === 'winning'
          ? `the strongest opponent's ${decidedGame.estimated ? 'likely strength' : 'strength'} of ${decidedGame.loser}${decidedGame.estimated ? ' (an estimate, not a bound)' : ''} over my income of ${decidedGame.rate}`
          : `my strength of ${decidedGame.loser} over the strongest opponent's ~${decidedGame.rate} a turn`
      } leaves ~${decidedGame.turns} turns, so every payback test counts ${decidedGame.turns} turns instead of ${PAYBACK_TURNS}.`,
    );
  if (decidedThin)
    rationale.push(
      `Outlook (#201, #988): losing, but on a thin read (the strongest estimate lifted above its tracked ~${decidedThin.tracked}, ${
        decidedThin.coverage === null ? 'its frontier unmeasured' : `${Math.round(decidedThin.coverage * 100)}% of its frontier read`
      }, as the surrender line judges it): payback stays at ${PAYBACK_TURNS} turns.`,
    );
  if (armiesBehindVs) {
    const { myArmies, rival, theirs } = armiesBehindVs;
    rationale.push(
      `Behind on armies (${myArmies} visible against player ${rival}'s ${theirs}): no trade below even — a capture of a player's territory whose attacks lose more armies than they kill is not made.`,
    );
  }

  if (!board.verified)
    warnings.push('Board state comes from an unverified parser of the GameFeed standing; check it against the game.');
  if (luck > 0)
    warnings.push(
      minWin < 1
        ? `Luck is ${Math.round(luck * 100)}%: each capture is sized for at least a ${Math.round(minWin * 100)}% win chance (min_win_chance${opts.minWinChance === undefined ? `, ${Math.round(LUCK_WIN_CHANCE * 100)}% by default with luck on` : ''}), so it can fail; each attack's winChance says how likely it is.`
        : `Luck is ${Math.round(luck * 100)}%: each capture is sized to be certain (min_win_chance 1: the fewest armies whose every roll takes it); each attack's winChance says how likely it is.`,
    );
  if (s.offensiveKillRate === undefined || s.defensiveKillRate === undefined)
    warnings.push(
      `Kill rates missing from the game settings; assuming ${rates.offensiveKillRate}% offense, ${rates.defensiveKillRate}% defense.`,
    );
  if (s.roundingMode === 'WeightedRandom')
    warnings.push(
      `This game uses ${s.roundingMode} rounding: capture and hold sizes are computed under it (a fraction of a kill can round either way), and each attack's winChance says how likely it is.`,
    );
  else if (weightedRounding)
    warnings.push(`Capture costs assume straight rounding; this game uses ${s.roundingMode}, which the combat model does not know.`);
  if (minWin < 1)
    rationale.push(
      `Captures are sized for at least a ${Math.round(minWin * 100)}% win chance (min_win_chance), not a guaranteed take: each gets the fewest armies whose exact win chance reaches it, and the captures a bonus still needs reach it together (each at that chance to the power 1/k, k the bonus's missing members). Attacks sized for a worst case (finishing a player off, fog pressure, commander strikes) stay certain: their win chance is 1.`,
    );
  if (!exactCombat)
    rationale.push(
      `Holds are sized so the attack assumed wins at most ${Math.round(HOLD_FALL_CHANCE * 100)}%: "need N to take" is the smallest attack that wins more often than that${luck > 0 ? ` at ${Math.round(luck * 100)}% luck` : ''}${weightedRounding ? ` under ${s.roundingMode} rounding` : ''}.`,
    );
  if (bombOn)
    rationale.push(
      'An opponent may hold a Bomb (#163): it halves one territory of mine next to it after the deploys and before any move, so every hold here is sized as if its stack were halved first (my commander unharmed), and the leftover goes to two stacks, not one, unless it concentrates for an attack.',
    );
  if (s.multiAttack)
    rationale.push(
      `Multi-attack is on: the plan does not chain its own attacks from captured territories, but an enemy stack's chain — a capture, then the survivors on from it, through territories not mine — counts as a threat to the territory of mine, or the capture, it reaches (luck-free, at most ${CHAIN_MAX_STEPS} attacks deep).`,
    );
  // #441: a neutral skipped for an avoided player, beside my land (one the plan could reach this turn); #457: or a truce partner.
  for (const [n, k] of ctx.truce.skirted ?? [])
    if (neighborsOf(ctx.g, n).some((x) => ctx.mineSet.has(x))) {
      const why = k.why === 'stack' ? `its only enemy neighbour is player ${k.player}` : `it sits in a bonus player ${k.player} visibly holds most of`;
      rationale.push(
        k.truce
          ? `Not taking ${ctx.label(n)}: ${why}, with whom a truce binds you, and taking it may read as a breach to player ${k.player} — raise it with player ${k.player} instead (it is taken only when it completes a bonus of mine) (#457).`
          : `Not taking ${ctx.label(n)}: ${why}, whom the plan avoids, and its capture would not hold next turn, so taking it would only provoke that player (#441).`,
      );
    }
  if (noSplit) {
    rationale.push(
      'No-Split: each territory issues at most one attack or transfer this turn, and it sends the whole stack (every army there, this turn\'s deploys included, less the guard); a territory that would split keeps its first (best) order, and one that must hold issues none.',
    );
  }
}

/** The plan for a player holding no territory: nothing to deploy or move. */
export function emptyPlan(ctx: PlanCtx, state: PlanState): TurnPlan {
  const { me, goal, profile, income, cardArmies, enemyDeploy } = ctx;
  const { warnings, rationale } = state;
  warnings.push(`Player ${me} holds no territories on this board, so there is nothing to deploy or move.`);
  return {
    goal,
    profile,
    deploys: [],
    moves: [],
    expected: { captures: [], bonusesCompleted: [], nextIncome: Math.max(0, income - cardArmies) },
    warnings,
    rationale,
    enemyDeploy,
    conceded: [],
    cardAdvice: null,
    multiSourceCaptures: [],
    frontier: { borders: 0, enemyBorders: 0, holdCost: 0, income },
    offence: [],
  };
}

