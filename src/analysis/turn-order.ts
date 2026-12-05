// Turn order (#693): who moves before whom, this turn and the next few, from the turns this server saw. Pure.
//
// The rule, read from the client bundle's ServerGame (the server code ships in it): a game keeps one fixed
// `CyclicMoveOrder` (a list of player ids, random at the start, or by first-turn speed under NoLuckCycle); each turn
// the players still playing take it forward on an even turn count and REVERSED on an odd one (the client's help:
// "ABCD becomes DCBA"), then the turn's Order Priority / Order Delay plays re-sort it for that turn only. So whoever
// moved first moves last on the next turn, in a free-for-all as in a 1v1, and a seat that leaves drops out without
// changing the others' order. Under `Random` every turn is drawn afresh. Not yet seen live: a projection is the rule's.
//
// What is known of a past turn (an `OrderFact`):
// - `move-order`: the turn's own MoveOrder, when war.app sent it (src/turn-orders.ts; null on every live read so far);
// - `orders`: inferred from the order the turn's visible moves ran in. Moves run in rounds — one attack/transfer per
//   player per round — and the client REVERSES the player order after every round (A B C, C B A, A B C, …: the
//   turn's order on odd rounds, reversed on even ones; read from the client bundle, and every live turn read so far
//   fits it, war.app's own MoveOrder included). A player's j-th visible move ran in round j or later (fog may hide
//   earlier ones; an order that cannot run is skipped within its slot, so each round runs one per player). When it ran
//   before my j-th move (all of mine are visible, and in round j when every move I sent ran), that player moved before
//   me in round j: before me in the turn's order when j is odd, AFTER me when j is even. A player read both ways in one
//   turn is dropped. The converse (a move after mine) is never sound under fog.
// A turn with a visible Order Priority or Order Delay play is not used (it re-sorts that turn); one not visible (card
// plays fogged) can still skew a fact, so facts that disagree are reported as a conflict, never resolved.

export type OrderRelation = 'before' | 'after';
export type OrderBasis = 'move-order' | 'orders';

export interface OrderFact {
  turn: number;
  source: OrderBasis;
  /** The whole move order (GameFeed ids, first mover first): `move-order` facts. */
  full?: number[];
  /** The players read as moving before me: `orders` facts. */
  before?: number[];
  /** The players read as moving after me (seen before my move in an even, reversed round): `orders` facts. */
  after?: number[];
}

/** The cards that re-sort a turn's move order. */
const RESORTING_CARDS = new Set(['Order Priority', 'Order Delay']);

interface SeenLike {
  turn: number;
  orders: readonly { player: number | null; kind: string; card?: string; actual?: number }[];
  moveOrder?: readonly number[];
}

/**
 * What one resolved turn says about the move order relative to me (`null`: nothing). `sentMoves`: how many moves I
 * sent that turn, when known — fewer of mine in the list means one did not run, and my rounds are then unknown.
 */
export function factOfTurn(seen: SeenLike, me: number, o: { sentMoves?: number } = {}): OrderFact | null {
  if (seen.orders.some((x) => x.kind === 'card' && x.card !== undefined && RESORTING_CARDS.has(x.card))) return null;
  if (seen.moveOrder && seen.moveOrder.length >= 2 && seen.moveOrder.includes(me)) return { turn: seen.turn, source: 'move-order', full: [...seen.moveOrder] };
  // A move that moved nothing (`actual` 0: no armies left on its source) shares its slot with the player's next order,
  // which war.app runs in it and lists right after it (finished games' histories, 2026-12-01: 34 of 41; the other 7
  // were the player's last order). Counted apart, the pair would shift the player's later rounds by one. One not
  // followed by its player's move keeps its place: under fog the order that ran in that slot may be out of view.
  const moves = seen.orders.map((x, i) => [x, i] as const).filter(([x]) => x.kind === 'move' && x.player !== null);
  const at = new Map<number, number[]>();
  let listedMine = 0;
  moves.forEach(([x, i], k) => {
    if (x.player === me) listedMine++;
    if (x.actual === 0 && moves[k + 1]?.[0].player === x.player) return;
    const list = at.get(x.player!) ?? [];
    list.push(i);
    at.set(x.player!, list);
  });
  const mine = at.get(me) ?? [];
  if (!mine.length || (o.sentMoves !== undefined && listedMine < o.sentMoves)) return null;
  const before: number[] = [];
  const after: number[] = [];
  for (const [player, idx] of at) {
    if (player === me) continue;
    // The rounds (1-based) where this player's move ran before mine: odd → before me, even → after me (snake).
    const rounds = idx.map((pos, j) => (j < mine.length && pos < mine[j]! ? j + 1 : 0)).filter((r) => r > 0);
    const inOdd = rounds.some((r) => r % 2 === 1);
    const inEven = rounds.some((r) => r % 2 === 0);
    if (inOdd && !inEven) before.push(player);
    else if (inEven && !inOdd) after.push(player);
  }
  if (!before.length && !after.length) return null;
  return { turn: seen.turn, source: 'orders', ...(before.length ? { before } : {}), ...(after.length ? { after } : {}) };
}

export interface TurnOrderRow {
  turn: number;
  /** `known`: read from that turn; `projected`: from the cycle rule; `unknown`: nothing to go on. */
  status: 'known' | 'projected' | 'unknown';
  /** The whole order (GameFeed ids, me included) when known or projected from a whole order; else null. */
  order: number[] | null;
  beforeMe: number[];
  afterMe: number[];
  unknown: number[];
  /** A known row: what it was read from. */
  basis?: OrderBasis;
}

export interface OpponentOrder {
  player: number;
  thisTurn: OrderRelation | null;
  basis: OrderBasis | null;
  fromTurn?: number;
  /** A relation read: the turns (facts) that placed this player, all agreeing through the cycle. */
  facts?: number;
  /** A relation read: one of those turns was war.app's own MoveOrder, not an inference from the visible moves. */
  fromMoveOrder?: true;
  /** Facts that disagree (a fogged Order Priority/Delay, or a misread): left unknown. */
  conflict?: true;
}

export interface TurnOrderRead {
  moveOrder: string | null;
  /** Whether the order follows the cycle (Cycle, NoLuckCycle), so later turns can be projected. */
  cyclic: boolean;
  turns: TurnOrderRow[];
  perOpponent: OpponentOrder[];
  /** Who moves first this turn, only when every opponent still playing reads the same way. */
  firstMover: { who: 'me' | 'opponent'; turn: number; basis: OrderBasis } | null;
}

const flip = (r: OrderRelation): OrderRelation => (r === 'before' ? 'after' : 'before');
const odd = (n: number) => Math.abs(n) % 2 === 1;
const at = (r: OrderRelation, from: number, to: number): OrderRelation => (odd(to - from) ? flip(r) : r);

/** A fact's relations at its own turn: every player it places against me. */
function relationsOf(f: OrderFact, me: number): Map<number, OrderRelation> {
  const out = new Map<number, OrderRelation>();
  if (f.full) {
    const mine = f.full.indexOf(me);
    f.full.forEach((p, i) => p !== me && out.set(p, i < mine ? 'before' : 'after'));
  }
  for (const p of f.before ?? []) out.set(p, 'before');
  for (const p of f.after ?? []) out.set(p, 'after');
  return out;
}

function rowOf(turn: number, status: TurnOrderRow['status'], rel: Map<number, OrderRelation>, playing: readonly number[], order: number[] | null): TurnOrderRow {
  const pick = (r: OrderRelation) => (order ? order.filter((p) => rel.get(p) === r) : playing.filter((p) => rel.get(p) === r));
  return { turn, status, order, beforeMe: pick('before'), afterMe: pick('after'), unknown: playing.filter((p) => !rel.has(p)) };
}

export function readTurnOrder(a: {
  moveOrder: string | undefined;
  /** The turn being played. */
  turn: number;
  me: number;
  /** The opponents still playing (GameFeed ids, never me). */
  playing: readonly number[];
  facts: readonly OrderFact[];
  /** Turns projected after this one (default 5). */
  horizon?: number;
  /** Past turns listed, newest (default 5). */
  pastTurns?: number;
}): TurnOrderRead {
  const { turn, me, playing } = a;
  const cyclic = a.moveOrder === 'Cycle' || a.moveOrder === 'NoLuckCycle';
  const facts = [...a.facts].filter((f) => f.turn < turn).sort((x, y) => x.turn - y.turn);
  const past = facts.slice(-(a.pastTurns ?? 5)).map((f) => {
    const rel = relationsOf(f, me);
    return { ...rowOf(f.turn, 'known', rel, f.full ? f.full.filter((p) => p !== me) : [...rel.keys()].filter((p) => p !== me), f.full ?? null), basis: f.source };
  });
  // Past rows list every seat the fact placed; the unknown are the players still playing it did not place.
  for (const r of past) r.unknown = playing.filter((p) => !r.beforeMe.includes(p) && !r.afterMe.includes(p));

  const perOpponent: OpponentOrder[] = playing.map((player) => {
    if (!cyclic) return { player, thisTurn: null, basis: null };
    let seen: { rel: OrderRelation; basis: OrderBasis; from: number } | undefined;
    let conflict = false;
    let count = 0;
    let fromMoveOrder = false;
    for (const f of facts) {
      const r = relationsOf(f, me).get(player);
      if (!r) continue;
      const now = at(r, f.turn, turn);
      if (seen && seen.rel !== now) conflict = true;
      seen = { rel: now, basis: f.source, from: f.turn };
      count++;
      if (f.source === 'move-order') fromMoveOrder = true;
    }
    if (conflict) return { player, thisTurn: null, basis: null, conflict: true };
    return seen
      ? { player, thisTurn: seen.rel, basis: seen.basis, fromTurn: seen.from, facts: count, ...(fromMoveOrder ? { fromMoveOrder: true as const } : {}) }
      : { player, thisTurn: null, basis: null };
  });

  const ahead: TurnOrderRow[] = [];
  const whole = cyclic ? [...facts].reverse().find((f) => f.full) : undefined;
  for (let t = turn; t <= turn + (a.horizon ?? 5); t++) {
    if (!cyclic) {
      ahead.push(rowOf(t, 'unknown', new Map(), playing, null));
      continue;
    }
    const rel = new Map<number, OrderRelation>();
    for (const p of perOpponent) if (p.thisTurn) rel.set(p.player, at(p.thisTurn, turn, t));
    let order: number[] | null = null;
    if (whole && playing.every((p) => whole.full!.includes(p) && rel.has(p))) {
      const kept = whole.full!.filter((p) => p === me || playing.includes(p));
      order = odd(t - whole.turn) ? kept.reverse() : kept;
    }
    ahead.push(rowOf(t, rel.size ? 'projected' : 'unknown', rel, playing, order));
  }

  const now = perOpponent.map((p) => p.thisTurn);
  const basisNow = perOpponent.some((p) => p.basis === 'orders') ? 'orders' : 'move-order';
  const firstMover =
    playing.length && now.every((r) => r === 'after')
      ? { who: 'me' as const, turn, basis: basisNow as OrderBasis }
      : playing.length && now.every((r) => r === 'before')
        ? { who: 'opponent' as const, turn, basis: basisNow as OrderBasis }
        : null;

  return { moveOrder: a.moveOrder ?? null, cyclic, turns: [...past, ...ahead], perOpponent, firstMover };
}
