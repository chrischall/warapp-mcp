// How many armies each move may send, by the rule warapp_submit_turn refuses on (`validateTurn`, src/tools/turn.ts).
// Pure: the walk that validator runs over the moves in list order, by territory id, so the planner invariant test
// (tests/analysis/send-invariant.test.ts, #7b) checks plans against exactly the rule a submit checks.
//
// Each source's total sent so far is held against its armies when the moves start (its standing armies, its deploys,
// less what it airlifts out: the caller's `atMoves`), less the guard, and under Multi-Attack every army moved in
// earlier in the list (an upper bound: an attack's survivors are fewer). Without Multi-Attack armies moved in do not
// move on, but one of them can stand guard (#292), so a source with an arrival earlier in the list may send all of its
// own: `guardedByArrival`, a warning in the validator. A percentage order (#165) never over-sends.

/** #292: an attack-only move into a friendly territory, or a transfer-only move into one not friendly, moves nothing. */
export type SendMode = 'attack-only' | 'transfer-only' | 'attack-transfer';

export interface SendMove {
  from: number;
  to: number;
  armies: number;
  percent?: boolean;
  mode?: SendMode;
}

export interface OverSend {
  /** The move's place in the list (0-based): the first whose source's running total passes its limit. */
  index: number;
  from: number;
  /** The source's running total, this move included. */
  armies: number;
  max: number;
  /** The limit counts an army moved in earlier in the list as the guard. */
  arrivalGuard: boolean;
}

export interface SendCheck {
  /** Under Multi-Attack: sources not mine at the start that a move earlier in the list went into. */
  chained: Set<number>;
  over?: OverSend;
  /** Sources that send all their own armies, relying on an arrival as the guard (#292), with the total. */
  guardedByArrival: Map<number, number>;
  /** Under Multi-Attack: the armies moved into each territory over the list (what `over`'s limit counts). */
  inflow: Map<number, number>;
}

export function sendCheck(a: {
  moves: readonly SendMove[];
  /** Mine at the start of the turn (not fogged). */
  mine: (id: number) => boolean;
  /** What can move from a territory when the moves start: armies and deploys, less what it airlifts out. */
  atMoves: (id: number) => number;
  guard: boolean;
  multiAttack?: boolean;
}): SendCheck {
  const { moves, mine } = a;
  const lands = (m: SendMove, entered: ReadonlySet<number>) => {
    const ours = mine(m.to) || entered.has(m.to);
    return m.mode === 'attack-only' ? !ours : m.mode === 'transfer-only' ? ours : true;
  };
  const chained = new Set<number>();
  if (a.multiAttack) {
    const reached = new Set<number>();
    const movedOut = new Set<number>();
    for (const m of moves) {
      if (!mine(m.from) && !movedOut.has(m.from) && reached.has(m.from)) chained.add(m.from);
      movedOut.add(m.from);
      if (lands(m, reached)) reached.add(m.to);
    }
  }
  const sent = new Map<number, number>();
  const inflow = new Map<number, number>();
  const arrived = new Map<number, number>();
  const guardedByArrival = new Map<number, number>();
  let over: OverSend | undefined;
  const entered = new Set<number>();
  moves.forEach((m, index) => {
    const start = chained.has(m.from) ? 0 : a.atMoves(m.from);
    const strict = start + (inflow.get(m.from) ?? 0) - (a.guard ? 1 : 0);
    const arrivalGuard = a.guard && !a.multiAttack && (arrived.get(m.from) ?? 0) > 0;
    const max = arrivalGuard ? start : strict;
    const moved = m.percent ? Math.max(0, strict - (sent.get(m.from) ?? 0)) : m.armies;
    if (!m.percent) {
      const armies = (sent.get(m.from) ?? 0) + m.armies;
      sent.set(m.from, armies);
      if (armies > max && !over) over = { index, from: m.from, armies, max, arrivalGuard };
      else if (armies > strict) guardedByArrival.set(m.from, armies);
    }
    if (!lands(m, entered)) return;
    entered.add(m.to);
    if (a.multiAttack) inflow.set(m.to, (inflow.get(m.to) ?? 0) + moved);
    else if (moved > 0) arrived.set(m.to, (arrived.get(m.to) ?? 0) + moved);
  });
  return { chained, ...(over ? { over } : {}), guardedByArrival, inflow };
}
