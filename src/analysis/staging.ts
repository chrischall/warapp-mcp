// #791 item 9: what a set of orders stages for next turn, as data — report only, no verdict. Pure and deterministic
// (ties on ascending ids); no planner decision reads it, so the golden corpus is unchanged.
//
// On the board my orders leave with nobody answering (every capture landing, nothing conceded falling), each positive
// bonus not held whose every missing member is one step from my land (`steps: 1`) or at most two (`steps: 2`): the
// captures it needs now (two steps: for each member two away, one territory one away beside it, a member first, else
// the cheapest) and their cost, the members still missing next turn and the armies that take them (at the turn brief's
// win chance, this game's kill rates, luck and rounding, against the defenders standing there now, a commander as 7),
// my armies already beside them, and the strongest single
// threat to it (one enemy's stacks beside the bonus, each less its guard, a commander as 7, plus that enemy's whole
// deploy estimate). A fogged member, or a fogged step, makes the needs unknown (`null`) and the entry `fogged`.
//
// Research (#791): a planner term built on this did not help in the self-play arena, and a "fundable and holdable next
// turn" verdict was wrong most of the time (in 1v1, such bonuses were completed the next turn 12% of the time), so this
// module states the needs and the threat side by side and never judges whether they can be met.

import { bonusTerritories } from './bonuses.js';
import { armiesForChance, luckFraction, type CombatSettings, type KillRates } from './combat.js';
import { bfsDistances, neighborsOf, type MapGraph } from './graph.js';
import { LUCK_WIN_CHANCE } from './plan/shared.js';
import type { SimTerritory } from './turn-sim.js';

/** The most bonuses one report lists. */
export const MAX_STAGING = 5;
/** A commander's strength in a fight (as the turn resolver counts it). */
const COMMANDER = 7;

export interface StagingInput {
  graph: MapGraph;
  /** The board after my orders, nobody answering (the stress test's baseline). */
  after: ReadonlyMap<number, SimTerritory>;
  me: number;
  /** Teammates: never a threat, and a bonus with one of their territories in it is not mine to complete. */
  friends?: ReadonlySet<number>;
  /** An enemy's whole deploy estimate. */
  deployOf: (player: number) => number;
  settings?: KillRates & { oneArmyStandsGuard?: boolean; luckModifier?: number; roundingMode?: string };
  max?: number;
}

export interface StagingEntry {
  bonusId: number;
  value: number;
  /** 1: every missing member is beside my land after the orders; 2: some are two steps away. */
  steps: 1 | 2;
  /** Two steps only: the captures now that bring every member one step away, and their cost (`null` when fogged). */
  capturesNow?: number[];
  costNow?: number | null;
  /** Members still missing next turn, and the armies they need then (`null` when one is fogged). */
  missing: number[];
  need: number | null;
  /** My armies beside a missing member after the orders, each stack less its guard. */
  standing: number;
  /** The one enemy with the most beside the bonus: its stacks there (guards out, commander 7) and its deploy estimate. */
  threat: { player: number; armies: number; deploy: number } | null;
  fogged?: true;
}

export function stagingReport(input: StagingInput): StagingEntry[] {
  const { graph: g, after, me } = input;
  const friends = input.friends ?? new Set<number>();
  const guard = input.settings?.oneArmyStandsGuard === false ? 0 : 1;
  const rates: KillRates = {
    ...(input.settings?.offensiveKillRate !== undefined ? { offensiveKillRate: input.settings.offensiveKillRate } : {}),
    ...(input.settings?.defensiveKillRate !== undefined ? { defensiveKillRate: input.settings.defensiveKillRate } : {}),
  };
  const mine = new Set([...after].filter(([, t]) => t.owner === me).map(([id]) => id));
  if (!mine.size) return [];
  const dist = bfsDistances(g, mine);
  // #808 item 9: sized as the turn brief's freeCaptures are — at the planner's win chance (certain without luck,
  // LUCK_WIN_CHANCE with it), at the game's luck and rounding, a commander standing there counted as 7.
  const combat: CombatSettings = {
    ...rates,
    ...(input.settings?.luckModifier !== undefined ? { luck: input.settings.luckModifier } : {}),
    ...(input.settings?.roundingMode !== undefined ? { rounding: input.settings.roundingMode } : {}),
  };
  const chance = luckFraction(input.settings?.luckModifier) > 0 ? LUCK_WIN_CHANCE : 1;
  /** Armies to take a territory; `null` when it is fogged or unlisted. */
  const cost = (t: number): number | null => {
    const s = after.get(t);
    return !s || s.owner === 'unknown' ? null : armiesForChance(s.armies + (s.commander !== undefined ? COMMANDER : 0) + (s.units ?? []).reduce((n, u) => n + Math.max(u.defence, u.toughness), 0), chance, combat);
  };
  const sum = (ids: readonly number[]): number | null => {
    let n = 0;
    for (const t of ids) {
      const c = cost(t);
      if (c === null) return null;
      n += c;
    }
    return n;
  };
  const byNum = (a: number, b: number) => a - b;
  const isFriend = (o: SimTerritory['owner'] | undefined) => typeof o === 'number' && o !== me && friends.has(o);
  const isEnemy = (o: SimTerritory['owner'] | undefined): o is number => typeof o === 'number' && o !== me && !friends.has(o);

  const out: StagingEntry[] = [];
  for (const b of g.map.bonuses) {
    if (b.value <= 0) continue;
    const ts = bonusTerritories(g, b.id);
    if (!ts.length || ts.some((t) => isFriend(after.get(t)?.owner))) continue;
    const missingNow = ts.filter((t) => !mine.has(t));
    if (!missingNow.length || missingNow.some((t) => (dist.get(t) ?? Infinity) > 2)) continue;
    const far = missingNow.filter((t) => dist.get(t) === 2).sort(byNum);
    // Each member two away needs a step one away beside it: one already chosen, else a member, else the cheapest.
    const steps = new Set<number>();
    for (const t of far) {
      const opts = neighborsOf(g, t).filter((n) => dist.get(n) === 1);
      if (opts.some((n) => steps.has(n))) continue;
      const pick = [...opts].sort(
        (x, y) => Number(ts.includes(y)) - Number(ts.includes(x)) || (cost(x) ?? Infinity) - (cost(y) ?? Infinity) || x - y,
      )[0];
      if (pick !== undefined) steps.add(pick);
    }
    const capturesNow = [...steps].sort(byNum);
    const missing = missingNow.filter((t) => !steps.has(t));
    const need = sum(missing);
    const costNow = far.length ? sum(capturesNow) : undefined;
    const fogged = need === null || costNow === null;
    const rest = new Set(missing);
    let standing = 0;
    for (const x of [...mine].sort(byNum))
      if (neighborsOf(g, x).some((n) => rest.has(n))) standing += Math.max(0, (after.get(x)?.armies ?? 0) - guard);
    // The threat: per enemy, its stacks beside the bonus (each once), and its whole deploy.
    const members = new Set(ts);
    const stacks = new Map<number, number>();
    const seen = new Set<number>();
    for (const t of ts)
      for (const n of neighborsOf(g, t)) {
        if (members.has(n) || seen.has(n)) continue;
        seen.add(n);
        const s = after.get(n);
        if (!s || !isEnemy(s.owner)) continue;
        const armies = Math.max(0, s.armies - guard) + (s.commander === s.owner ? COMMANDER : 0);
        stacks.set(s.owner, (stacks.get(s.owner) ?? 0) + armies);
      }
    let threat: StagingEntry['threat'] = null;
    for (const [player, armies] of [...stacks].sort(([a], [b]) => a - b)) {
      const deploy = Math.max(0, input.deployOf(player));
      if (!threat || armies + deploy > threat.armies + threat.deploy) threat = { player, armies, deploy };
    }
    out.push({
      bonusId: b.id,
      value: b.value,
      steps: far.length ? 2 : 1,
      ...(far.length ? { capturesNow, costNow: costNow ?? null } : {}),
      missing,
      need,
      standing,
      threat,
      ...(fogged ? { fogged: true as const } : {}),
    });
  }
  // Value per army it costs (now and next turn), best first; a fogged one after every one whose cost is known.
  const per = (e: StagingEntry) => (e.fogged ? -1 : e.value / Math.max(1, (e.costNow ?? 0) + (e.need ?? 0)));
  return out
    .sort((a, b) => per(b) - per(a) || b.value - a.value || a.bonusId - b.bonusId)
    .slice(0, input.max ?? MAX_STAGING);
}
