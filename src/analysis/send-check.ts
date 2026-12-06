// How many armies each move may send, by the rule warapp_submit_turn refuses on (`validateTurn`, src/tools/turn.ts).
// Pure: the walk that validator runs over the moves in list order, by territory id, so the planner invariant test
// (tests/analysis/send-invariant.test.ts, #7b) checks plans against exactly the rule a submit checks.
//
// Each source's total sent so far is held against its armies when the moves start (its standing armies, its deploys,
// less what it airlifts out: the caller's `atMoves`), less the guard, and under Multi-Attack every army moved in
// earlier in the list (an upper bound: an attack's survivors are fewer). Without Multi-Attack armies moved in do not
// move on, and none of them stands guard: the guard comes out of the territory's own armies and deploys (verified for a
// transfer arrival, live play 2026-12-06: 3 of its own plus 1 transferred in earlier in the list, ordered to attack
// with 3, sent 2; Airlift arrivals and a failed attack's survivors follow by the same rule, inferred, not verified).
// #292 had assumed an arrival could be the guard. A percentage order (#165) never over-sends.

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
  /** Without Multi-Attack, armies moved in earlier in the list landed on the source: they never stand guard (verified for a transfer arrival, live play 2026-12-06). */
  arrived: boolean;
}

export interface SendCheck {
  /** Under Multi-Attack: sources not mine at the start that a move earlier in the list went into. */
  chained: Set<number>;
  over?: OverSend;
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
  let over: OverSend | undefined;
  const entered = new Set<number>();
  moves.forEach((m, index) => {
    const start = chained.has(m.from) ? 0 : a.atMoves(m.from);
    const max = start + (inflow.get(m.from) ?? 0) - (a.guard ? 1 : 0);
    const moved = m.percent ? Math.max(0, max - (sent.get(m.from) ?? 0)) : m.armies;
    if (!m.percent) {
      const armies = (sent.get(m.from) ?? 0) + m.armies;
      sent.set(m.from, armies);
      if (armies > max && !over) over = { index, from: m.from, armies, max, arrived: !a.multiAttack && (arrived.get(m.from) ?? 0) > 0 };
    }
    if (!lands(m, entered)) return;
    entered.add(m.to);
    if (a.multiAttack) inflow.set(m.to, (inflow.get(m.to) ?? 0) + moved);
    else if (moved > 0) arrived.set(m.to, (arrived.get(m.to) ?? 0) + moved);
  });
  return { chained, ...(over ? { over } : {}), inflow };
}
