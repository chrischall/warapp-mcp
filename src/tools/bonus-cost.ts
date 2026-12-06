// #952: given orders that complete a bonus worth 0 or less in this game. #950 stopped reporting such a bonus as a
// completion, but nothing said so when orders actually took one (a turn agent took the last territory of a −4 bonus as a
// "cheap completion"). One pure check, warapp_check_plan's and warapp_submit_turn's preview's: report only, never a
// refusal. Values are the graph's — the game's, overrides applied (`mapOf` → `applyBonusOverrides`, then `graphOf`).

import { bonusTerritories } from '../analysis/bonuses.js';
import type { MapGraph } from '../analysis/graph.js';
import { simulateTurn, type SimAirlift, type SimEvent, type SimOrder, type SimResult, type SimTerritory, type SimInput } from '../analysis/turn-sim.js';
import type { BoardState } from '../board.js';
import { untrustedText } from '../untrusted-text.js';

/** One bonus worth 0 or less the orders complete: by the given list's order number, the bonus, its value, the territory. */
export interface BonusCost {
  /** The completing move's place in the given orders list (1-based). */
  order: number;
  bonus: number;
  /** The map's name (third-party text: shown only through `untrustedText`). */
  name: string;
  /** The game's value (≤ 0). */
  value: number;
  /** The capture that completed it: the last member my orders took, in the order the turn ran them. */
  territory: number;
}

/**
 * My orders alone, nobody answering (warapp_check_plan's stress test runs the same baseline): what
 * warapp_submit_turn's preview reads {@link bonusCosts} from. Airlifts land before the moves, as the stress test has them.
 */
export function simulateMyOrders(a: {
  graph: MapGraph;
  board: BoardState;
  me: number;
  deploys: readonly { territoryId: number; armies: number }[];
  moves: readonly SimOrder[];
  settings?: SimInput['settings'];
  teams?: ReadonlyMap<number, number>;
  orderPriority?: boolean;
  airlifts?: readonly Omit<SimAirlift, 'player'>[];
}): SimResult {
  return simulateTurn({
    graph: a.graph,
    board: a.board,
    deploys: a.deploys.map((d) => ({ player: a.me, ...d })),
    orders: [{ player: a.me, orders: a.moves }],
    moveOrder: [a.me],
    ...(a.settings ? { settings: a.settings } : {}),
    ...(a.teams ? { teams: a.teams } : {}),
    ...(a.orderPriority ? { orderPriority: [a.me] } : {}),
    ...(a.airlifts?.length ? { airlifts: a.airlifts.map((x) => ({ player: a.me, ...x })) } : {}),
  });
}

/**
 * The bonuses worth 0 or less that the orders complete: after them (`after`, `log`: a turn simulated with my orders and
 * no opponent's) I hold every member, and at the start (`board`) I did not. Each is named by the move that took its last
 * member (`log`'s order, my moves numbered by `orderNumber`, 0-based move index → the given list's 1-based number).
 * Sorted by order, then bonus id. Pure.
 */
export function bonusCosts(a: {
  graph: MapGraph;
  board: BoardState;
  me: number;
  after: ReadonlyMap<number, SimTerritory>;
  log: readonly SimEvent[];
  orderNumber: (moveIndex: number) => number;
}): BonusCost[] {
  const atStart = new Set(
    a.board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === a.me ? [t.territoryId] : [])),
  );
  const held = (t: number) => a.after.get(t)?.owner === a.me;
  const captures = a.log.filter((e) => e.player === a.me && e.result === 'captured');
  const out: BonusCost[] = [];
  for (const b of a.graph.bonusById.values()) {
    if (b.value > 0) continue;
    const members = bonusTerritories(a.graph, b.id);
    if (!members.length || !members.every(held) || members.every((t) => atStart.has(t))) continue;
    const last = captures.filter((e) => members.includes(e.to)).at(-1);
    if (!last) continue;
    out.push({ order: a.orderNumber(last.index), bonus: b.id, name: b.name, value: b.value, territory: last.to });
  }
  return out.sort((x, y) => x.order - y.order || x.bonus - y.bonus);
}

/**
 * The attacks that, if they land, complete a bonus worth 0 or less (a follow-up to #952): {@link bonusCosts} reads only
 * the captures of my orders run alone, so an attack that run scores as failing (close, under-sized, luck on) said
 * nothing though it may land live. An attack is a move not `transfer-only` on a territory not mine at the start; one is
 * named when the run did not take its target and, with that target taken, I would hold every member of a bonus worth ≤ 0
 * I did not hold at the start — the other members counted held after the run, or as the target of another of my attacks
 * in the list (a chain: an attack from a territory an earlier one was to take). An attack the run took is
 * {@link bonusCosts}' (never two lines for one order). The `territory` is the target. Sorted by order, then bonus. Pure.
 */
export function bonusRisks(a: {
  graph: MapGraph;
  board: BoardState;
  me: number;
  after: ReadonlyMap<number, SimTerritory>;
  moves: readonly Pick<SimOrder, 'to' | 'mode'>[];
  orderNumber: (moveIndex: number) => number;
}): BonusCost[] {
  const atStart = new Set(
    a.board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === a.me ? [t.territoryId] : [])),
  );
  const held = (t: number) => a.after.get(t)?.owner === a.me;
  const attacks = a.moves.flatMap((m, i) => (m.mode !== 'transfer-only' && !atStart.has(m.to) ? [{ i, to: m.to }] : []));
  const targets = new Set(attacks.map((x) => x.to));
  const out: BonusCost[] = [];
  for (const x of attacks) {
    if (held(x.to)) continue;
    for (const b of a.graph.bonusById.values()) {
      if (b.value > 0) continue;
      const members = bonusTerritories(a.graph, b.id);
      if (!members.includes(x.to) || !members.every((t) => held(t) || targets.has(t))) continue;
      out.push({ order: a.orderNumber(x.i), bonus: b.id, name: b.name, value: b.value, territory: x.to });
    }
  }
  return out.sort((x, y) => x.order - y.order || x.bonus - y.bonus);
}

/** A negative value with a true minus sign. */
const signedValue = (v: number) => (v < 0 ? `−${-v}` : String(v));

/** One line per {@link BonusCost}: what a negative bonus costs a turn, or that a 0 bonus pays nothing. Ids, the name delimited. */
export function bonusCostWarnings(costs: readonly BonusCost[]): string[] {
  return costs.map((c) =>
    c.value < 0
      ? `Order ${c.order} completes bonus ${c.bonus} ${untrustedText(c.name)} worth ${signedValue(c.value)} (territory ${c.territory}): it costs ${-c.value} income a turn.`
      : `Order ${c.order} completes bonus ${c.bonus} ${untrustedText(c.name)} (territory ${c.territory}): it pays nothing in this game.`,
  );
}

/** One line per {@link bonusRisks} row: what the attack would cost a turn if it lands, or that a 0 bonus would pay nothing. */
export function bonusRiskWarnings(risks: readonly BonusCost[]): string[] {
  return risks.map(
    (r) =>
      `Order ${r.order} attacks territory ${r.territory}: if it lands it completes bonus ${r.bonus} ${untrustedText(r.name)} worth ${signedValue(r.value)}: ${
        r.value < 0 ? `it would cost ${-r.value} income a turn.` : 'it would pay nothing in this game.'
      }`,
  );
}
