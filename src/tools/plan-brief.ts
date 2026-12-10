// #791 items 2–4: warapp_plan_turn's `structured: true` answer — the plan as data, no prose — and the free captures and
// bonus holds its full view carries. Built from what the plan already computed (estimates, the plan's orders) and the
// pure brief (src/analysis/turn-brief.ts); report only, so no order changes.
import type { BoardState } from '../board.js';
import type { MapGraph } from '../analysis/graph.js';
import type { EnemyDeployEstimate } from '../analysis/plan/shared.js';
import type { SimOrder } from '../analysis/turn-sim.js';
import { eliminationRoute, weakestNeighbours, type EliminationRoute } from '../analysis/elimination-route.js';
import { borderHolds, bonusHolds, freeCaptures, type BonusHold, type BorderHold, type BriefSettings, type FreeCapture } from '../analysis/turn-brief.js';
import type { NotTargetWhy, StrikeScope } from '../analysis/strike-scope.js';
import { deployPools } from '../analysis/local-deploy.js';
import { strikeOptions, sureDeploy, type StrikeOption } from '../analysis/strikes.js';
import type { GameMap } from '../normalize.js';
import { bonusNamer, namer } from './common.js';

/** The most borders and free captures the structured answer lists; the rest are counted (`…More`). */
export const BRIEF_LIST_MAX = 30;
/** #815: the most strike options the structured answer lists (the rest counted), and the sources each names. */
export const STRIKES_MAX = 8;
export const STRIKE_SOURCES_MAX = 2;

export interface BriefArgs {
  graph: MapGraph;
  map: GameMap;
  board: BoardState;
  me: number;
  friends: ReadonlySet<number>;
  /** What I deploy this turn, card armies out (the structured answer's `income`). */
  income: number;
  /** #808 item 5: the Reinforcement card armies the plan plays this turn: deployable now, so the brief counts them. */
  cardArmies?: number;
  nextIncome: number;
  estimates: readonly EnemyDeployEstimate[];
  settings: BriefSettings;
  deploys: readonly { territoryId: number; armies: number }[];
  moves: readonly SimOrder[];
  completing: readonly number[];
  /**
   * #829 item 6: the players and territories the plan itself would not attack (`strikeScope`), left out of `strikes`,
   * and whether the game is a 1v1 (the strikes sized for the opponent's whole deploy). Absent: teammates only.
   */
  scope?: StrikeScope;
  /** #844 item 7: Local Deployment is on, so a held bonus's armies land only on its own territories. */
  localDeployments?: boolean;
}

export interface Brief {
  borders: BorderHold[];
  captures: FreeCapture[];
  bonuses: BonusHold[];
  /** #815: strike options against enemy stacks (structured answer only). */
  strikes: StrikeOption[];
  /**
   * #844 item 7: the most this turn's deploy (card armies in) can put on one of `territories`: the whole of it, or
   * under Local Deployment the armies that may go anywhere plus the pools of the held bonuses containing that one.
   * #849 item 7: the largest per territory, never the pools of several summed — the shortfall of a converging pair
   * (`sureWithDeploy`) is deployed on one of its sources.
   */
  deployable: (territories: readonly number[]) => number;
}

/** The tables, worked out once per plan. */
export function briefOf(a: BriefArgs): Brief {
  const estimateOf = (p: number) => a.estimates.find((e) => e.playerId === p)?.estimate;
  const input = {
    graph: a.graph,
    board: a.board,
    me: a.me,
    friends: a.friends,
    income: a.income + (a.cardArmies ?? 0),
    nextIncome: a.nextIncome,
    estimateOf,
    settings: a.settings,
    deploys: a.deploys,
    moves: a.moves,
    completing: a.completing,
  };
  const scope = a.scope;
  const strikes = strikeOptions({ ...input, ...(scope?.oneOpponent ? { oneOpponent: true } : {}) }).filter(
    (r) => !scope || (!scope.excluded.has(r.owner) && !scope.noTarget(r.territory)),
  );
  const total = Math.max(0, input.income);
  const pools = a.localDeployments
    ? deployPools(
        a.graph,
        new Set(a.board.territories.filter((t) => t.owner.kind === 'player' && t.owner.playerId === a.me).map((t) => t.territoryId)),
        total,
      )
    : undefined;
  const deployableAt = (t: number) =>
    pools ? Math.min(total, pools.anywhere + pools.bonuses.filter((b) => b.territoryIds.includes(t)).reduce((n, b) => n + b.value, 0)) : total;
  const deployable = (territories: readonly number[]) => (pools ? Math.max(0, ...territories.map(deployableAt)) : total);
  return { borders: borderHolds(input), captures: freeCaptures(input), bonuses: bonusHolds(input), strikes, deployable };
}

/** The free captures with names, capped (the rest counted). */
export function freeCapturesView(rows: readonly FreeCapture[], map: GameMap, max = BRIEF_LIST_MAX) {
  const name = namer(map);
  const bonus = bonusNamer(map);
  return {
    freeCaptures: rows.slice(0, max).map((r) => ({
      territory: name(r.territory),
      owner: r.owner,
      defenders: r.defenders,
      attackers: r.attackers,
      from: name(r.from),
      movable: r.movable,
      deploy: r.deploy,
      ...(r.attackersIfReinforced !== undefined ? { attackersIfReinforced: r.attackersIfReinforced } : {}),
      // #952: a capture that would complete a bonus worth less than 0 says what it costs, one worth 0 that it pays nothing.
      bonuses: r.bonuses.map((b) => ({
        ...bonus(b.id),
        value: b.value,
        missingAfter: b.missingAfter,
        completes: b.missingAfter === 0 && b.value > 0,
        ...(b.missingAfter === 0 && b.value < 0 ? { costs: -b.value } : {}),
        ...(b.missingAfter === 0 && b.value === 0 ? { paysNothing: true as const } : {}),
      })),
      exposes: r.exposes.map((x) => ({ territory: name(x.territory), player: x.player })),
      ...(r.foggedBeside ? { foggedBeside: r.foggedBeside } : {}),
    })),
    ...(rows.length > max ? { freeCapturesMore: rows.length - max } : {}),
  };
}

/**
 * #842 item 3 / #844 item 7: sure as it stands — the reinforced need already reached by a source (or the converging
 * pair); else `sureWithDeploy`, the smallest deploy at one of them that reaches it and that `deployable` can put there
 * this turn; when none can, `sureBeyondDeploy`, the smallest such deploy, more than can land there.
 */
function sureView(r: StrikeOption, deployable?: (territories: readonly number[]) => number) {
  const d = sureDeploy(r);
  if (d === null) return { sure: false };
  if (d === 0) return { sure: true };
  const options = [
    ...r.sources.map((x) => ({ short: x.shortIfReinforced, at: [x.from] })),
    ...(r.converging ? [{ short: r.converging.shortIfReinforced, at: [...r.converging.from] }] : []),
  ].filter((o): o is { short: number; at: number[] } => o.short !== null && o.short !== undefined);
  const fits = options.filter((o) => !deployable || o.short <= deployable(o.at)).map((o) => o.short);
  return fits.length ? { sure: false, sureWithDeploy: Math.min(...fits) } : { sure: false, sureBeyondDeploy: d };
}

/**
 * #815: the strike options with names, capped (the rest counted), each naming its most movable sources (the rest
 * counted). Players by id; a field that says nothing (no gather, no bonus broken, no counter) is left out.
 * `deployable` (the brief's) caps `sureWithDeploy` at what can land at a source this turn (#844 item 7).
 */
export function strikesView(
  rows: readonly StrikeOption[],
  map: GameMap,
  max = STRIKES_MAX,
  deployable?: (territories: readonly number[]) => number,
) {
  const name = namer(map);
  const bonus = bonusNamer(map);
  return {
    strikes: rows.slice(0, max).map((r) => ({
      territory: name(r.territory),
      owner: r.owner,
      defenders: r.defenders,
      ...(r.gather ? { gather: r.gather, gatherFrom: r.gatherFrom } : {}),
      deploy: r.deploy,
      share: r.share,
      ...(r.wholeDeploy ? { wholeDeploy: true } : {}),
      need: r.need,
      needIfReinforced: r.needIfReinforced,
      ...sureView(r, deployable),
      ...(r.unseen ? { unseen: r.unseen } : {}),
      sources: r.sources.slice(0, STRIKE_SOURCES_MAX).map((x) => ({
        from: name(x.from),
        movable: x.movable,
        short: x.short,
        shortIfReinforced: x.shortIfReinforced,
        left: x.left,
        ...(x.counter ? { counter: x.counter } : {}),
      })),
      ...(r.sources.length > STRIKE_SOURCES_MAX ? { sourcesMore: r.sources.length - STRIKE_SOURCES_MAX } : {}),
      ...(r.converging ? { converging: r.converging } : {}),
      ...(r.breaks.length ? { breaks: r.breaks.map((b) => ({ ...bonus(b.bonus), value: b.value })) } : {}),
      incomeDenied: r.incomeDenied,
      killed: r.killed,
      ...(r.commander ? { commander: true } : {}),
      ...(r.eliminates !== undefined ? { eliminates: r.eliminates } : {}),
      risked: r.risked,
      valuePerArmy: r.valuePerArmy,
    })),
    ...(rows.length > max ? { strikesMore: rows.length - max } : {}),
  };
}

/** The bonus holds with names. */
export function bonusHoldsView(rows: readonly BonusHold[], map: GameMap) {
  const name = namer(map);
  const bonus = bonusNamer(map);
  return rows.map((r) => ({
    bonus: bonus(r.bonus),
    value: r.value,
    status: r.status,
    holdable: r.holdable,
    cost: r.cost,
    income: r.income,
    borders: r.borders.map((b) => ({ territory: name(b.territory), opponent: b.opponent, short: b.short, ...(b.unknown ? { unknown: true } : {}) })),
    ...(r.blind.length ? { blind: r.blind.map(name) } : {}),
    ...(r.unknown ? { unknown: { reason: r.unknown.reason, territories: r.unknown.territories.map(name) } } : {}),
  }));
}

/** The border holds with names, capped (the rest counted). */
export function borderHoldsView(rows: readonly BorderHold[], map: GameMap, max = BRIEF_LIST_MAX) {
  const name = namer(map);
  return {
    borders: rows.slice(0, max).map((r) => ({
      territory: name(r.territory),
      armies: r.armies,
      opponent: r.opponent,
      from: r.from.map(name),
      attackers: r.attackers,
      deploy: r.deploy,
      vsStacks: r.vsStacks,
      vsDeploy: r.vsDeploy,
      shortVsStacks: r.shortVsStacks,
      shortVsDeploy: r.shortVsDeploy,
      holdable: r.holdable,
      ...(r.unknown ? { unknown: { reason: r.unknown.reason, territories: r.unknown.territories.map(name) } } : {}),
    })),
    ...(rows.length > max ? { bordersMore: rows.length - max } : {}),
  };
}

/** Each opponent's income: the planner's estimate and its source, the tracked figure and the thin-evidence range when there is one. */
export function opponentIncomesView(estimates: readonly EnemyDeployEstimate[], playerRef: (id: number) => { id: number; name: string | null }, keep: (id: number) => boolean) {
  return estimates
    .filter((e) => keep(e.playerId))
    .map((e) => ({
      player: playerRef(e.playerId),
      estimate: e.estimate,
      source: e.source,
      visible: e.base + e.bonusIncome,
      tracked: e.tracked,
      ...(e.thinEvidence ? { range: { low: e.thinEvidence.lower, high: e.thinEvidence.upper } } : {}),
      ...(e.coverage ? { coverage: Math.round(e.coverage.share * 100) / 100 } : {}),
      ...(e.card ? { cardBonus: e.card.armies } : {}),
      // #986: a tracked figure raised by past games' calibration says so, with its basis.
      ...(e.trackCalibration
        ? {
            calibration: {
              from: e.trackCalibration.raw,
              band: e.trackCalibration.band,
              geoMean: Math.round(e.trackCalibration.geoMean * 1000) / 1000,
              damping: e.trackCalibration.damping,
              figure: e.trackCalibration.figure,
            },
          }
        : {}),
    }));
}

/**
 * #818: the elimination route as data — the weakest neighbours (my strength 2.4×+ theirs at their likely high) and, for
 * the player asked for (else the weakest), the turns and armies to take its every territory in view and this turn's
 * first step as orders. Territories by id only (the names are in `borders`/`freeCaptures`); report only.
 */
export function eliminationOf(a: {
  graph: MapGraph;
  board: BoardState;
  me: number;
  friends: ReadonlySet<number>;
  /** What I deploy each turn: the income with this turn's Reinforcement card armies out (turn.ts passes `myIncome`). */
  income: number;
  estimates: readonly EnemyDeployEstimate[];
  settings: BriefSettings;
  /** The player asked for (GameFeed id); absent: the weakest neighbour. */
  target?: number | undefined;
  /** #829 item 6: the players and territories the plan itself would not attack (`strikeScope`). */
  scope?: StrikeScope;
}) {
  const incomes = new Map(a.estimates.map((e) => [e.playerId, { estimate: e.estimate, ...(e.thinEvidence ? { high: e.thinEvidence.upper } : {}) }]));
  const excluded = a.scope?.excluded;
  const weakest = weakestNeighbours({ graph: a.graph, board: a.board, me: a.me, friends: a.friends, income: a.income, incomes }).filter(
    (w) => !excluded?.has(w.player),
  );
  const target = a.target ?? weakest[0]?.player;
  // #826: my own id or a teammate's is no target; said so, never "out of view". #829 item 6: nor a player at peace,
  // under a binding truce, or avoided.
  const notTarget: 'me' | NotTargetWhy | undefined =
    target === undefined ? undefined : target === a.me ? 'me' : a.friends.has(target) ? 'teammate' : excluded?.get(target);
  const route =
    target === undefined || notTarget
      ? undefined
      : eliminationRoute({
          graph: a.graph,
          board: a.board,
          me: a.me,
          target,
          friends: a.friends,
          income: a.income,
          targetIncome: incomes.get(target)?.estimate ?? 0,
          settings: a.settings,
        });
  return {
    weakest: weakest.map((w) => ({ player: w.player, ratio: w.ratio, armies: w.armies, income: w.income })),
    ...(route
      ? { elimination: eliminationView(route, incomes.has(route.target), blockedOf(a.board, route.target, a.scope?.noTarget)) }
      : notTarget && target !== undefined
        ? { elimination: { player: target, notTarget, reason: NOT_TARGET_REASON[notTarget] } }
        : target !== undefined
        ? { elimination: { player: target, inView: false as const } }
        : {}),
  };
}

const NOT_TARGET_REASON: Record<'me' | NotTargetWhy, string> = {
  me: 'that is you',
  teammate: 'a teammate: no elimination route',
  'at-peace': 'at peace with you this turn (a Diplomacy card or an enforced truce): no elimination route',
  truce: 'a truce with you binds this turn: no elimination route',
  avoided: 'a player you asked to avoid: no elimination route',
};

/** {@link eliminationOf}'s fields as the answer carries them: `weakest` only when some neighbour is, `elimination` only with a target. */
export function eliminationFields(e: ReturnType<typeof eliminationOf> | undefined) {
  if (!e) return {};
  return { ...(e.weakest.length ? { weakest: e.weakest } : {}), ...('elimination' in e ? { elimination: e.elimination } : {}) };
}

/**
 * #829 item 6: the target's territories the plan must not attack (a truce's covered one, an avoided one): with any, its
 * elimination is blocked — they are named and no first step is offered.
 */
function blockedOf(board: BoardState, target: number, noTarget?: (t: number) => boolean): number[] {
  if (!noTarget) return [];
  return board.territories
    .filter((t) => t.owner.kind === 'player' && t.owner.playerId === target && noTarget(t.territoryId))
    .map((t) => t.territoryId)
    .sort((a, b) => a - b);
}

function eliminationView(r: EliminationRoute, incomeKnown: boolean, blocked: readonly number[]) {
  return {
    player: r.target,
    territories: r.territories,
    armies: r.armies,
    ...(r.fogged.length ? { fogged: r.fogged } : {}),
    ...(r.mayHoldMore ? { mayHoldMore: r.mayHoldMore } : {}),
    wholeInView: r.wholeInView,
    // #829 item 12: only a route wholly in view is to be trusted (under fog none came true on time in the #818 arena).
    reliable: r.reliable && blocked.length === 0,
    ...(blocked.length ? { blocked } : {}),
    income: { mine: r.income.mine, theirs: r.income.theirs, ...(incomeKnown ? {} : { theirsUnknown: true }) },
    eliminatedOn: r.eliminatedOn,
    attackers: r.attackers,
    incomeSpent: r.incomeSpent,
    incomeElsewhere: r.incomeElsewhere,
    // Per turn, each capture as [territory, defenders, attackers, from, deploy]; the deploy spent; staging [territory, armies]; its land left.
    turns: r.turns.map((t) => ({
      turn: t.turn,
      takes: t.takes.map((k) => [k.territory, k.defenders, k.attackers, k.from, k.deploy]),
      deploy: t.deploy,
      ...(t.staged ? { staged: [t.staged.territory, t.staged.armies] } : {}),
      left: t.left,
    })),
    firstStep: blocked.length
      ? []
      : [
          ...r.firstStep.deploys.map((d) => ({ kind: 'deploy' as const, territory: d.territoryId, armies: d.armies })),
          ...r.firstStep.moves.map((m) => ({ kind: 'move' as const, from: m.from, to: m.to, armies: m.armies })),
        ],
  };
}
