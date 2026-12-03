// #791 items 2–4: warapp_plan_turn's `structured: true` answer — the plan as data, no prose — and the free captures and
// bonus holds its full view carries. Built from what the plan already computed (estimates, the plan's orders) and the
// pure brief (src/analysis/turn-brief.ts); report only, so no order changes.
import type { BoardState } from '../board.js';
import type { MapGraph } from '../analysis/graph.js';
import type { EnemyDeployEstimate } from '../analysis/plan/shared.js';
import type { SimOrder } from '../analysis/turn-sim.js';
import { borderHolds, bonusHolds, freeCaptures, type BonusHold, type BorderHold, type BriefSettings, type FreeCapture } from '../analysis/turn-brief.js';
import type { GameMap } from '../normalize.js';
import { bonusNamer, namer } from './common.js';

/** The most borders and free captures the structured answer lists; the rest are counted (`…More`). */
export const BRIEF_LIST_MAX = 30;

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
}

export interface Brief {
  borders: BorderHold[];
  captures: FreeCapture[];
  bonuses: BonusHold[];
}

/** The three tables, worked out once per plan. */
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
  return { borders: borderHolds(input), captures: freeCaptures(input), bonuses: bonusHolds(input) };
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
      bonuses: r.bonuses.map((b) => ({ ...bonus(b.id), value: b.value, missingAfter: b.missingAfter, completes: b.missingAfter === 0 })),
      exposes: r.exposes.map((x) => ({ territory: name(x.territory), player: x.player })),
      ...(r.foggedBeside ? { foggedBeside: r.foggedBeside } : {}),
    })),
    ...(rows.length > max ? { freeCapturesMore: rows.length - max } : {}),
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
    }));
}
