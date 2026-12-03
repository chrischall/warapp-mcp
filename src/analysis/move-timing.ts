// #791 item 7: where my k-th attack/transfer falls in the turn's move sequence, against each other player's moves —
// for timing a move with an ally ("he leaves by his 4th move; my attack must run after"). Pure.
//
// The snake (VERIFIED live 2026-12-01, docs/WARAPP-API.md "Move order"): the moves run one per player per round in the
// turn's order, and the order reverses every round (A B C, C B A, …). So a player's j-th move runs in round j, and
// against my k-th: its moves 1..k-1 run before mine; its k-th runs before mine when it is before me in the turn's order
// and k is odd, or after me and k is even; its moves k+1.. run after. That holds whatever the others' move counts: a
// player out of orders drops out of the round without moving anyone else. An order that cannot run (nothing left on its
// source) hands its slot to that player's next order, so the counts are of the orders that run.
//
// The cards (from the client's own help text in its bundle, NOT verified live; every answer that uses one is
// `approximate`; paraphrased in docs/WEB-PROTOCOL.md): Order Priority moves every player who plays one to the front of
// this turn's order, more cards before fewer, equal counts keeping the drawn order. Order Delay holds its player's
// orders below the card until the others' have run, like endless filler moves; when several players play one, their
// held-back orders run interleaved as they would have without the cards. One Order Delay per player is modelled.

export type Relation = 'before' | 'after';

export interface TimingPlayer {
  player: number;
  /** Its place in this turn's order against me, before any card: `null` unknown. */
  relation: Relation | null;
  /** Order Priority cards it plays this turn (default 0). */
  priority?: number;
  /** Its Order Delay sits above its move `delayBefore` (1-based); absent: none, or at the end (no effect). */
  delayBefore?: number;
}

export interface TimingInput {
  /** My moves asked about, 1-based, in my list's order. */
  moves: readonly number[];
  players: readonly TimingPlayer[];
  me?: { priority?: number; delayBefore?: number };
}

export interface TimingAgainst {
  player: number;
  /** Its place against me this turn once Order Priority plays are applied: `null` unknown. */
  relation: Relation | null;
  /** Its moves 1..n run before my move; n+1 on after. `'all'`: every one. `null`: unknown, see `either`. */
  theirMovesBefore: number | 'all' | null;
  /** With the relation unknown: the two counts it may be. */
  either?: [number, number];
  line: string;
}

export interface TimingMove {
  move: number;
  /** The round it runs in (`null`: held back by my Order Delay). */
  round: number | null;
  delayed: boolean;
  /** Its place within that round, when every relation is known and no Order Delay plays. */
  slot: { position: number; of: number } | null;
  players: TimingAgainst[];
}

export interface TimingResult {
  moves: TimingMove[];
  /** True when an Order Priority or Order Delay play shapes any answer (the client's help text, not verified live). */
  approximate: boolean;
}

const odd = (n: number) => n % 2 === 1;

/** How many of a player's moves run before my k-th, from the snake alone. */
function snakeCount(rel: Relation, k: number): number {
  return (rel === 'before') === odd(k) ? k : k - 1;
}

function effectiveRelation(p: TimingPlayer, myPriority: number): Relation | null {
  const theirs = p.priority ?? 0;
  if (theirs > myPriority) return 'before';
  if (theirs < myPriority) return 'after';
  return p.relation;
}

function lineOf(player: number, move: number, n: number | 'all', why: string): string {
  if (n === 'all') return `Every move of player ${player} runs before your move ${move}${why}.`;
  if (n === 0) return `Every move of player ${player} runs after your move ${move}${why}.`;
  const range = n === 1 ? 'move 1 runs' : `moves 1–${n} run`;
  return `Player ${player}'s ${range} before your move ${move}${why}; its move ${n + 1} on run after it.`;
}

function unknownLine(player: number, move: number, [lo, hi]: [number, number]): string {
  const sure = lo === 0 ? '' : `Player ${player}'s ${lo === 1 ? 'move 1 runs' : `moves 1–${lo} run`} before your move ${move}. `;
  return `${sure}Its move ${hi} runs before yours only if it is before you in this turn's order (unknown); its moves after that run after yours.`;
}

export function moveTiming(input: TimingInput): TimingResult {
  const myPriority = input.me?.priority ?? 0;
  const myDelay = input.me?.delayBefore ?? Infinity;
  const anyPriority = myPriority > 0 || input.players.some((p) => (p.priority ?? 0) > 0);
  let approximate = false;

  const moves = input.moves.map((k): TimingMove => {
    const delayed = k >= myDelay;
    const players = input.players.map((p): TimingAgainst => {
      const relation = effectiveRelation(p, myPriority);
      const theirDelay = p.delayBefore ?? Infinity;
      if (anyPriority || delayed || theirDelay !== Infinity) approximate = true;
      // #808: "their Order Delay" only when the Delay set the number: below what the snake alone gives (with the
      // relation unknown, below my k, where it settles the either/or).
      const theirsSet = theirDelay !== Infinity && theirDelay - 1 < (relation ? snakeCount(relation, k) : k);
      const why = delayed ? ' (your Order Delay)' : theirsSet ? ' (their Order Delay)' : '';
      let count: number | 'all' | null;
      let either: [number, number] | undefined;
      if (delayed && theirDelay === Infinity) count = 'all';
      else if (delayed) {
        // Both delayed: their moves above their card run first; the delayed ones mix as the snake would have run them.
        if (relation) count = Math.max(theirDelay - 1, snakeCount(relation, k));
        else {
          const lo = Math.max(theirDelay - 1, k - 1);
          const hi = Math.max(theirDelay - 1, k);
          if (lo === hi) count = lo;
          else [count, either] = [null, [lo, hi]];
        }
      } else if (relation) count = Math.min(snakeCount(relation, k), theirDelay - 1);
      else {
        const lo = Math.min(k - 1, theirDelay - 1);
        const hi = Math.min(k, theirDelay - 1);
        if (lo === hi) count = lo;
        else [count, either] = [null, [lo, hi]];
      }
      const line =
        count === null
          ? unknownLine(p.player, k, either!)
          : lineOf(p.player, k, count, why);
      return { player: p.player, relation, theirMovesBefore: count, ...(either ? { either } : {}), line };
    });
    const noDelay = myDelay === Infinity && input.players.every((p) => p.delayBefore === undefined);
    const known = players.every((p) => p.relation !== null);
    let slot: TimingMove['slot'] = null;
    if (noDelay && known) {
      const ahead = players.filter((p) => p.relation === (odd(k) ? 'before' : 'after')).length;
      slot = { position: ahead + 1, of: players.length + 1 };
    }
    return { move: k, round: delayed ? null : k, delayed, slot, players };
  });
  return { moves, approximate };
}
