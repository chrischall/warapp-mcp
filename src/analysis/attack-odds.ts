// #1144: how likely a planned attack on a player's territory is to take it, counting that its owner may add armies
// there first. `winChance` is exact against the defenders standing there now, which leaves that out. Measured 2026-12-31 on 1,272 such attacks planned at 90% or more, with the turn's resolved orders kept, all but one of
// the 656 whose target got no visible armies first took it, and 241 of the 616 whose target did. The owner's deploy cannot be
// known, but how often it was enough follows how much the attack has to spare: the defenders it could kill beyond
// those seen, as a share of the owner's estimated income (under 10%: 65% took it; 10–25%: 82%; 25–50%: 91%; more:
// 98% and over), and how many of that owner's territories the plan attacks (its one deploy is split over them).
// The fit is on 1,250 targets of 61 games; with each game left out in turn it said 37 / 52 / 72 / 92% where 43 / 56 /
// 73 / 93% took (Brier 0.186, against 0.299 for the plan's own chance and 0.221 for one flat average). An
// association in games already played, not an experiment. Report only: no plan reads it. Pure.
import type { BoardState } from '../board.js';
import { DEFAULT_OFFENSIVE_KILL_RATE, expectedKills, specialUnitStrength } from './combat.js';

/** logit(took) = at0 + spare × ln(spare share + SPARE_FLOOR) + targets × ln(targets of that owner attacked). */
const FIT = { at0: 3.19, spare: 1.4, targets: 0.63 } as const;
/** Keeps an attack with nothing to spare finite; shares below 0.02 read as 0.02. */
const SPARE_FLOOR = 0.05;
const SPARE_MIN = 0.02;

/** What the lean answer's `attackOdds` says it is. */
export const ODDS_NOTE = 'Attacks on players, counting that the owner may add armies first; winChance counts only the defenders there now.';

/** Rows of the lean answer: the least likely attacks. */
export const LEAN_ODDS_MAX = 5;

export interface AttackOdds {
  /** The attacked player (GameFeed id). */
  owner: number;
  /** The plan's own chance against the defenders seen: its best attack's on this target. */
  winChance: number;
  /** The chance counting what the owner may add first; never above {@link winChance}. */
  likelyChance: number;
}

/**
 * The likely chance of each territory of a player the plan attacks, by territory. Left out: a target whose armies are
 * hidden, whose owner has no estimate above 0, or that the plan does not expect to take (a chance of 0: a jab).
 */
export function attackOdds(input: {
  board: Pick<BoardState, 'territories'>;
  moves: readonly { from: number; to: number; armies: number; kind: 'attack' | 'transfer'; winChance?: number }[];
  estimates: ReadonlyMap<number, number>;
  offensiveKillRate?: number;
}): Map<number, AttackOdds> {
  const at = new Map(input.board.territories.map((t) => [t.territoryId, t]));
  const sent = new Map<number, { owner: number; armies: number; chance: number }>();
  for (const m of input.moves) {
    const owner = at.get(m.to)?.owner;
    if (m.kind !== 'attack' || owner?.kind !== 'player') continue;
    const s = sent.get(m.to) ?? { owner: owner.playerId, armies: 0, chance: 0 };
    sent.set(m.to, { ...s, armies: s.armies + m.armies, chance: Math.max(s.chance, m.winChance ?? 0) });
  }
  const targets = new Map<number, number>();
  for (const s of sent.values()) targets.set(s.owner, (targets.get(s.owner) ?? 0) + 1);
  const out = new Map<number, AttackOdds>();
  for (const [to, s] of sent) {
    const t = at.get(to)!;
    const income = input.estimates.get(s.owner) ?? 0;
    if (t.armies === null || !(income > 0) || s.chance <= 0) continue;
    const spare = expectedKills(s.armies, input.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE) - t.armies - specialUnitStrength(t.specialUnits);
    const logit = FIT.at0 + FIT.spare * Math.log(Math.max(SPARE_MIN, spare / income) + SPARE_FLOOR) + FIT.targets * Math.log(targets.get(s.owner)!);
    out.set(to, { owner: s.owner, winChance: s.chance, likelyChance: s.chance / (1 + Math.exp(-logit)) });
  }
  return out;
}

/**
 * The lean answer's summary: how many of a player's territories the plan attacks, how many of them it can expect to
 * take, and the least likely ones. `undefined` with none. Pure.
 */
export function leanAttackOdds<T>(odds: ReadonlyMap<number, AttackOdds>, place: (territory: number) => T): { targets: number; likelyTaken: number; least: { to: T; likelyChance: number }[]; note: string } | undefined {
  if (!odds.size) return undefined;
  const rows = [...odds].sort((a, b) => a[1].likelyChance - b[1].likelyChance || a[0] - b[0]);
  return {
    targets: rows.length,
    likelyTaken: Math.round(rows.reduce((s, [, o]) => s + o.likelyChance, 0) * 10) / 10,
    least: rows.slice(0, LEAN_ODDS_MAX).map(([to, o]) => ({ to: place(to), likelyChance: roundOdds(o.likelyChance) })),
    note: ODDS_NOTE,
  };
}

/** To 2 places: the fit is no finer. */
export const roundOdds = (p: number): number => Math.round(p * 100) / 100;
