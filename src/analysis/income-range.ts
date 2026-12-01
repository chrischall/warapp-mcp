// #698: the low end of next turn's income. `expected.nextIncome` is the best case — every capture lands and nothing
// I hold falls — and checked against what I received it was never low and too high on 45% of turns (46 of the 49
// misses lost a territory). The low end is the same income rule over the holdings after the plan less every border
// the plan concedes and every border the headroom table (#275) says falls to a single deploy below its opponent's own
// estimate. Report only: no plan reads it (owner decision 2026-12-01: a range first, an expected figure once the
// logged win chances and outcomes measure one).
import type { BoardState } from '../board.js';
import type { HeadroomRow } from './headroom.js';
import type { MapGraph } from './graph.js';
import { boardIncome, type IncomeRules } from './player.js';

export interface IncomeLow {
  /** Next income if those borders fall: `nextIncome` less what their loss takes off, never below 0. */
  low: number;
  /** The borders counted as falling, ascending: conceded, then (with `belowEstimate`) the headroom's. */
  falls: number[];
  /** Of `falls`, those a deploy below the opponent's estimate takes (not conceded by the plan). */
  belowEstimate: number[];
}

/**
 * The low end, from the plan's figures (pure). Taken as a difference from `nextIncome` so an army cap's cut (#253),
 * which `nextIncome` already carries, is not run again. `undefined` when it equals `nextIncome` (nothing falls, or the
 * falls cost nothing).
 */
export function nextIncomeLow(a: {
  graph: MapGraph;
  rules: IncomeRules;
  board: BoardState;
  me: number;
  captures: readonly number[];
  conceded: readonly number[];
  nextIncome: number;
  headroom: readonly HeadroomRow[];
  estimateOf: (player: number) => number | undefined;
}): IncomeLow | undefined {
  const after = new Set(a.captures);
  for (const t of a.board.territories) if (t.owner.kind === 'player' && t.owner.playerId === a.me) after.add(t.territoryId);
  const conceded = a.conceded.filter((t) => after.has(t));
  const belowEstimate = [
    ...new Set(
      a.headroom
        .filter((r) => after.has(r.territory) && !conceded.includes(r.territory) && r.deploy !== null && r.deploy < (a.estimateOf(r.opponent) ?? -Infinity))
        .map((r) => r.territory),
    ),
  ].sort((x, y) => x - y);
  const falls = [...new Set([...conceded, ...belowEstimate])].sort((x, y) => x - y);
  if (!falls.length) return undefined;
  const kept = new Set([...after].filter((t) => !falls.includes(t)));
  const lost = boardIncome(a.graph, after, a.rules).total - boardIncome(a.graph, kept, a.rules).total;
  if (lost <= 0) return undefined;
  return { low: Math.max(0, a.nextIncome - lost), falls, belowEstimate };
}
