// #505: on turns 1–4, or while #319's opening warning fires, orders that drop a capture the default plan
// makes toward the nearest bonus (rule 4f's, `planCloseness`) are told what it costs. Every bonus either set
// of orders (the default plan's, the given ones) completes or advances is compared: when it finishes on the
// given orders against when it finishes on the plan's, weighed by the bonus income each earns by a short
// horizon (this turn + {@link BONUS_DELAY_HORIZON}). A delay alone warns as it always did ("these orders finish
// bonus X on turn 4 instead of turn 3"); a delay the same orders make up for elsewhere (another bonus finished
// sooner) warns only when the income lost by the horizon is the larger, and names both sides. Advice only:
// never a refusal.
//
// Each finish turn is rule 4f's turns-to-finish read on the board after the turn: each set of orders is
// resolved once with the turn simulator, mine alone (the rest of the board stands still, luck at its
// expectation), the next turn planned once on the result at the income it leaves, and its `turnsOf` read for
// every positive bonus (`planCloseness`). A bonus complete after the turn finishes this turn. No I/O, ids
// ascending.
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
  /** Rule 4f's nearest bonus's name, which `dropped` advance. */
  nearest: string;
  /** The turn the default plan's orders finish the worst delay's bonus on. */
  plannedTurn: number;
  /** The turn the given orders finish it on. */
  givenTurn: number;
  /** Every bonus the given orders finish later, worst first. */
  delays: BonusShift[];
  /** Every bonus the given orders finish sooner, best first. */
  gains: BonusShift[];
  /** The bonus income the given orders earn by `horizon` less what the plan's earn (negative: they earn less). */
  net: number;
  /** The last turn the income is counted to (this turn + {@link BONUS_DELAY_HORIZON}). */
  horizon: number;
  /** Whether #319 fired (else the turn is in 1–4). */
  spread: boolean;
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
 * The turn `orders` finish each positive bonus on: this turn when it is held in full after them, else this
 * turn plus rule 4f's turns to finish on the board they leave (planned once, at the income they leave); a
 * bonus the next plan has no figure for is absent. One simulation and at most one plan per order set.
 */
function finishTurns(input: PlanInput, turn: number, orders: GivenOrders, plan: (i: PlanInput) => TurnPlan): Map<number, number> {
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
    if (!(b.value > 0) || !b.territoryIds.length) continue;
    if (b.territoryIds.every((t) => held.has(t))) out.set(b.id, turn);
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

/** The positive bonuses with a member, not mine at the start, that `moves` attack. */
function advanced(input: PlanInput, moves: GivenOrders['moves']): number[] {
  const mine = landOf(input.board, input.me);
  const hit = new Set(moves.filter((m) => !mine.has(m.to)).map((m) => m.to));
  return input.graph.map.bonuses.filter((b) => b.value > 0 && b.territoryIds.some((t) => hit.has(t))).map((b) => b.id);
}

/**
 * #505: whether `given` drops a capture `plan` (the default plan on `input`) makes toward rule 4f's nearest
 * bonus, on turns 1–{@link BONUS_DELAY_LAST_TURN} or while #319 fires, and so earns less bonus income by the
 * horizon. Every bonus either set completes or advances (and the nearest) is compared; a delay is weighed
 * against the bonuses the same orders finish sooner. `undefined` otherwise: no such capture dropped, no delay,
 * gains that make up for the delays, or no figure. Pure.
 */
export function bonusDelay(a: { input: PlanInput; plan: TurnPlan; given: GivenOrders; planner?: (i: PlanInput) => TurnPlan }): BonusDelay | undefined {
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
  const planned = finishTurns(input, turn, { deploys: plan.deploys, moves: plan.moves }, planner);
  const got = finishTurns(input, turn, given, planner);
  const horizon = turn + BONUS_DELAY_HORIZON;
  const ids = new Set<number>([c.nearest, ...advanced(input, plan.moves), ...advanced(input, given.moves)]);
  for (const m of [planned, got]) for (const [id, f] of m) if (f === turn) ids.add(id);
  const delays: BonusShift[] = [];
  const gains: BonusShift[] = [];
  let net = 0;
  for (const id of [...ids].sort((x, y) => x - y)) {
    const p = planned.get(id);
    const g = got.get(id);
    const b = input.graph.map.bonuses.find((x) => x.id === id);
    if (p === undefined || g === undefined || p === g || !b) continue;
    net += b.value * (paidBy(g, horizon) - paidBy(p, horizon));
    (g > p ? delays : gains).push({ bonusId: id, bonus: b.name || `#${id}`, value: b.value, plannedTurn: p, givenTurn: g });
  }
  if (!delays.length) return undefined;
  // A delay alone warns as it always did; one the same orders make up for warns only when it costs more by the horizon.
  if (gains.length && net >= 0) return undefined;
  const cost = (s: BonusShift) => s.value * Math.abs(paidBy(s.givenTurn, horizon) - paidBy(s.plannedTurn, horizon));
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

const shiftText = (s: BonusShift) => `bonus ${s.bonus} on turn ${s.givenTurn} instead of turn ${s.plannedTurn}`;

/** #505: the warning for a {@link BonusDelay}; none without one. Advice only, no names but the bonuses'. */
export function bonusDelayWarning(d: BonusDelay | undefined): string | undefined {
  if (!d) return undefined;
  const ts = d.dropped.map((t) => `territory ${t}`).join(', ');
  const caps = `capture${d.dropped.length === 1 ? '' : 's'} of ${ts}`;
  const onlyNearest = d.delays.length === 1 && !d.gains.length && d.delays[0]!.bonus === d.nearest;
  const toward = onlyNearest ? 'toward it' : `toward bonus ${d.nearest}`;
  const finishes = d.delays.map(shiftText).join(', ') + (d.gains.length ? `, but ${d.gains.map(shiftText).join(', ')}` : '');
  const net = d.gains.length ? `; net −${Math.abs(d.net)} armies of bonus income by turn ${d.horizon}` : '';
  return (
    `These orders finish ${finishes} (#505)${net}: they drop the default plan's ${caps} ${toward}, the nearest bonus to ` +
    `complete (rule 4f${d.spread ? "; #319's opening warning fires" : ''}). Each turn is rule 4f's turns to finish on the ` +
    'board each set of orders leaves, the rest of the board standing still. Advice only: the orders are sent as given.'
  );
}
