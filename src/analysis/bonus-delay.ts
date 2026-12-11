// #505: on turns 1–4, or while #319's opening warning fires, orders that drop a capture the default plan
// makes toward the nearest bonus (rule 4f's, `planCloseness`) are told what it costs. Every bonus whose finish
// turn differs between the two sets of orders (the default plan's, the given ones) is compared, weighed by the
// bonus income each earns by a short horizon (this turn + {@link BONUS_DELAY_HORIZON}); a negative bonus finished
// sooner is a loss. A loss alone warns as it always did ("these orders finish bonus X on turn 4 instead of turn
// 3"); a loss the same orders make up for elsewhere (another bonus finished sooner) warns only when the income
// lost by the horizon is the larger, and names the bonuses on both sides. Advice only: never a refusal.
//
// Each finish turn is rule 4f's turns-to-finish read on the board after the turn: each set of orders is
// resolved once with the turn simulator, mine alone (the rest of the board stands still, luck at its
// expectation), the next turn planned once on the result at the income it leaves, and its `turnsOf` read for
// every positive bonus (`planCloseness`). A bonus complete after the turn finishes this turn; a negative bonus
// not complete reads past the horizon (no plan heads for one). No I/O, ids ascending.
import type { BoardState } from '../board.js';
import { planCloseness, planTurn, type PlanInput, type TurnPlan } from './planner.js';
import { boardIncome } from './player.js';
import { simulateTurn, type SimSettings, type SimTerritory } from './turn-sim.js';

/** The last turn the check runs on without #319 firing. */
export const BONUS_DELAY_LAST_TURN = 4;

/** The turns past this one over which a finish turn's income is weighed (the horizon is the turn + 4). */
export const BONUS_DELAY_HORIZON = 4;

/** What a set of orders sent: the deploys and the attack and transfer orders. */
export interface GivenOrders {
  deploys: readonly { territoryId: number; armies: number }[];
  moves: readonly { from: number; to: number; armies: number }[];
}

/** One bonus whose finish turn the given orders move. */
export interface BonusShift {
  bonusId: number;
  /** The bonus's name on the map. */
  bonus: string;
  /** Its value on the map the plan reads (the game's overrides applied). */
  value: number;
  /** The turn the default plan's orders finish it on. */
  plannedTurn: number;
  /** The turn the given orders finish it on. */
  givenTurn: number;
}

export interface BonusDelay {
  /** The worst delay's bonus (the most income lost by the horizon); kept for compatibility. */
  bonusId: number;
  /** The worst delay's name on the map. */
  bonus: string;
  /** The nearest bonus's missing members the default plan attacks and the given orders do not. */
  dropped: number[];
  /** Rule 4f's nearest bonus, which `dropped` advance. */
  nearestId: number;
  /** Its name on the map. */
  nearest: string;
  /** The turn the default plan's orders finish the worst loss's bonus on. */
  plannedTurn: number;
  /** The turn the given orders finish it on. */
  givenTurn: number;
  /**
   * Every bonus whose finish costs income on the given orders, worst first: a positive bonus finished later, a
   * negative one finished sooner. A finish past the horizon (a negative bonus not finished this turn) reads
   * `horizon + 1`.
   */
  delays: BonusShift[];
  /** Every bonus whose finish earns income on the given orders, best first. */
  gains: BonusShift[];
  /** The bonus income the given orders earn by `horizon` less what the plan's earn (negative: they earn less). */
  net: number;
  /** The last turn the income is counted to (this turn + {@link BONUS_DELAY_HORIZON}). */
  horizon: number;
  /** Whether #319 fired (else the turn is in 1–4). */
  spread: boolean;
}

/**
 * What {@link bonusDelay} works out from the default plan alone, kept by the caller beside that plan so that several
 * order sets compared with one plan (a check and its alternatives) pay for it once. Only ever shared between calls
 * with the same input, plan and planner.
 */
export interface BonusDelayMemo {
  /** The turn the plan's own orders finish each bonus on. */
  planned?: Map<number, number>;
}

const simSettingsOf = (s: NonNullable<PlanInput['settings']>): SimSettings => ({
  ...(s.offensiveKillRate !== undefined ? { offensiveKillRate: s.offensiveKillRate } : {}),
  ...(s.defensiveKillRate !== undefined ? { defensiveKillRate: s.defensiveKillRate } : {}),
  ...(s.luckModifier !== undefined ? { luckModifier: s.luckModifier } : {}),
  ...(s.roundingMode !== undefined ? { roundingMode: s.roundingMode } : {}),
  ...(s.oneArmyStandsGuard !== undefined ? { oneArmyStandsGuard: s.oneArmyStandsGuard } : {}),
  ...(s.multiAttack !== undefined ? { multiAttack: s.multiAttack } : {}),
});

const ownerOf = (owner: SimTerritory['owner']): BoardState['territories'][number]['owner'] =>
  typeof owner === 'number' ? { kind: 'player', playerId: owner } : owner === 'neutral' ? { kind: 'neutral' } : { kind: 'unknown' };

const landOf = (b: BoardState, me: number) =>
  new Set(b.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === me ? [t.territoryId] : [])));

/**
 * The turn `orders` finish each bonus of non-zero value on: this turn when it is held in full after them; else,
 * for a positive bonus, this turn plus rule 4f's turns to finish on the board they leave (planned once, at the
 * income they leave; absent when the next plan has no figure), and for a negative one `beyond` (no plan heads
 * for a negative bonus, so only the orders themselves finish one). One simulation and at most one plan per order
 * set; the rest is one pass over the map's bonuses.
 */
function finishTurns(input: PlanInput, turn: number, beyond: number, orders: GivenOrders, plan: (i: PlanInput) => TurnPlan): Map<number, number> {
  const r = simulateTurn({
    graph: input.graph,
    board: input.board,
    deploys: orders.deploys.map((d) => ({ player: input.me, territoryId: d.territoryId, armies: d.armies })),
    orders: [{ player: input.me, orders: orders.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies })) }],
    moveOrder: [input.me],
    settings: simSettingsOf(input.settings ?? {}),
  });
  const after: BoardState = {
    source: input.board.source,
    verified: false,
    territories: input.board.territories.map((t) => {
      const s = r.territories.get(t.territoryId);
      return s ? { ...t, owner: ownerOf(s.owner), armies: s.owner === 'unknown' ? t.armies : s.armies } : t;
    }),
  };
  const held = landOf(after, input.me);
  const out = new Map<number, number>();
  const open: number[] = [];
  for (const b of input.graph.map.bonuses) {
    if (!b.value || !b.territoryIds.length) continue;
    if (b.territoryIds.every((t) => held.has(t))) out.set(b.id, turn);
    else if (b.value < 0) out.set(b.id, beyond);
    else open.push(b.id);
  }
  if (!open.length) return out;
  const rules = { base: input.settings?.baseIncome ?? 0, per: 0 };
  const gain = boardIncome(input.graph, held, rules).total - boardIncome(input.graph, landOf(input.board, input.me), rules).total;
  const next = plan({
    ...input,
    board: after,
    previousBoard: input.board,
    income: Math.max(0, input.income + gain),
    turn: turn + 1,
    ...(input.game ? { game: { ...input.game, turn: turn + 1 } } : {}),
  });
  const turns = planCloseness(next)?.turns;
  for (const id of open) {
    const n = turns?.get(id);
    if (n !== undefined) out.set(id, turn + Math.max(1, n));
  }
  return out;
}

/** The turns a bonus finished on turn `finish` pays by `horizon` (held after that turn, paying from the next). */
const paidBy = (finish: number, horizon: number) => Math.max(0, horizon - finish);

/**
 * #505: whether `given` drops a capture `plan` (the default plan on `input`) makes toward rule 4f's nearest
 * bonus, on turns 1–{@link BONUS_DELAY_LAST_TURN} or while #319 fires, and so earns less bonus income by the
 * horizon. Every bonus whose finish turn differs between the two sets of orders is compared (#927 review: no
 * order need touch it — armies stacked at its border bring it forward too), a negative bonus finished sooner
 * counted as a loss; a shift that changes no income by the horizon (#934 review: both finishes at or past it) is
 * neither. The losses are weighed against the gains. `undefined` otherwise: no such capture dropped, no loss, gains
 * that make up for the losses (net >= 0), or no figure. Pure.
 */
export function bonusDelay(a: {
  input: PlanInput;
  plan: TurnPlan;
  given: GivenOrders;
  planner?: (i: PlanInput) => TurnPlan;
  /** What earlier calls with this same `input`, `plan` and `planner` worked out (see {@link BonusDelayMemo}). */
  memo?: BonusDelayMemo;
}): BonusDelay | undefined {
  const { input, plan, given } = a;
  const turn = input.turn ?? input.game?.turn;
  const c = planCloseness(plan);
  if (turn === undefined || turn === null || !c || c.nearest === undefined) return undefined;
  if (!(turn >= 1 && turn <= BONUS_DELAY_LAST_TURN) && !c.spread) return undefined;
  const missing = new Set(c.remaining.get(c.nearest) ?? []);
  const mine = landOf(input.board, input.me);
  const sent = new Set(given.moves.filter((m) => !mine.has(m.to)).map((m) => m.to));
  const toward = new Set(plan.expected.captures.filter((t) => missing.has(t)));
  const dropped = [...new Set(plan.moves.filter((m) => toward.has(m.to) && !sent.has(m.to)).map((m) => m.to))].sort((x, y) => x - y);
  if (!dropped.length) return undefined;
  const planner = a.planner ?? planTurn;
  const horizon = turn + BONUS_DELAY_HORIZON;
  // The plan's own finish turns depend on no given order: one simulation and one plan, kept for the next order set.
  const planned = a.memo?.planned ?? finishTurns(input, turn, horizon + 1, { deploys: plan.deploys, moves: plan.moves }, planner);
  if (a.memo) a.memo.planned = planned;
  const got = finishTurns(input, turn, horizon + 1, given, planner);
  const delays: BonusShift[] = [];
  const gains: BonusShift[] = [];
  let net = 0;
  for (const b of [...input.graph.map.bonuses].sort((x, y) => x.id - y.id)) {
    const p = planned.get(b.id);
    const g = got.get(b.id);
    if (p === undefined || g === undefined || p === g) continue;
    const change = b.value * (paidBy(g, horizon) - paidBy(p, horizon));
    // #934 review: a shift that changes no income by the horizon (both finishes at or past it) is neither.
    if (change === 0) continue;
    net += change;
    // A loss: a positive bonus finished later, or a negative one finished sooner.
    const loss = b.value > 0 ? g > p : g < p;
    (loss ? delays : gains).push({ bonusId: b.id, bonus: b.name || `#${b.id}`, value: b.value, plannedTurn: p, givenTurn: g });
  }
  if (!delays.length) return undefined;
  // Every shift kept costs or earns income by the horizon, so a loss alone has net < 0; one the same orders make up
  // for warns only when it costs more by the horizon.
  if (net >= 0) return undefined;
  const cost = (s: BonusShift) => Math.abs(s.value * (paidBy(s.givenTurn, horizon) - paidBy(s.plannedTurn, horizon)));
  const rank = (x: BonusShift, y: BonusShift) =>
    cost(y) - cost(x) || Math.abs(y.givenTurn - y.plannedTurn) - Math.abs(x.givenTurn - x.plannedTurn) || x.bonusId - y.bonusId;
  delays.sort(rank);
  gains.sort(rank);
  const worst = delays[0]!;
  const nearest = input.graph.map.bonuses.find((b) => b.id === c.nearest)?.name ?? `#${c.nearest}`;
  return {
    bonusId: worst.bonusId,
    bonus: worst.bonus,
    dropped,
    nearestId: c.nearest,
    nearest,
    plannedTurn: worst.plannedTurn,
    givenTurn: worst.givenTurn,
    delays,
    gains,
    net,
    horizon,
    spread: c.spread,
  };
}

/** At most this many bonuses named on each side of the warning; the rest counted. */
const WARNING_SHIFTS = 3;

const when = (t: number, horizon: number) => (t > horizon ? `after turn ${horizon}` : `turn ${t}`);
const shiftText = (s: BonusShift, horizon: number) =>
  `${s.value < 0 ? `negative bonus ${s.bonus} (${s.value})` : `bonus ${s.bonus}`} on ${when(s.givenTurn, horizon)} instead of ${when(s.plannedTurn, horizon)}`;
const listed = <T>(xs: readonly T[], show: (x: T) => string) =>
  xs.slice(0, WARNING_SHIFTS).map(show).join(', ') + (xs.length > WARNING_SHIFTS ? ` and ${xs.length - WARNING_SHIFTS} more` : '');

/** #505: the warning for a {@link BonusDelay}; none without one. Advice only, no names but the bonuses'. */
export function bonusDelayWarning(d: BonusDelay | undefined): string | undefined {
  if (!d) return undefined;
  const ts = d.dropped.map((t) => `territory ${t}`).join(', ');
  const caps = `capture${d.dropped.length === 1 ? '' : 's'} of ${ts}`;
  const shifts = (xs: readonly BonusShift[]) => listed(xs, (s) => shiftText(s, d.horizon));
  const finishes = shifts(d.delays) + (d.gains.length ? `, but ${shifts(d.gains)}` : '');
  const net = d.gains.length ? `; net −${Math.abs(d.net)} armies of bonus income by turn ${d.horizon}` : '';
  const named = (xs: readonly BonusShift[]) => listed(xs, (s) => `bonus ${s.bonus}`);
  const cause = `the loss is in ${named(d.delays)}` + (d.gains.length ? `, the gain in ${named(d.gains)}` : '');
  return (
    `These orders finish ${finishes} (#505)${net}: ${cause}. They drop the default plan's ${caps} (toward bonus ${d.nearest}, ` +
    `rule 4f's nearest bonus${d.spread ? "; #319's opening warning fires" : ''}). Each turn is rule 4f's turns to finish on the ` +
    'board each set of orders leaves, the rest of the board standing still. Advice only: the orders are sent as given.'
  );
}

