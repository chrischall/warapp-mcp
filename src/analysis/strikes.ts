// #815: strike options against enemy stacks, as data for a model deciding its own turn. Pure and deterministic
// (ties on ascending ids). The planner's sure strikes (#813, plan/sure-strikes.ts) take the options that win at the
// reinforced size from this list; everything else here is report only.
//
// Every enemy territory in view beside mine (armies shown; a teammate's never) that a stack of mine beside it, or
// the two most movable together, reaches with a deploy within my income. For each:
// - its `defenders` (a commander as 7), and what its owner can add before my attack lands: `gather`, its stacks
//   beside it moving in first (#593's bait: each less its guard, in view only), and `share`, its deploy estimate
//   divided over its territories beside mine (#774's `leadDeployAt` model: one deploy cannot land in full on each);
// - `need`, the fewest attackers that win against what is seen, and `needIfReinforced`, against seen + gather +
//   share, at the brief's win chance (certain without luck, LUCK_WIN_CHANCE with luck), the game's kill rates and
//   rounding; per source (each stack of mine beside it, the most movable first) what a deploy there must add for each,
//   and `converging`, the two most movable sources together;
// - what a capture does: the bonuses its owner holds in full in view that it breaks (`incomeDenied`, their summed
//   value), the armies it kills (`killed`, the defenders), a commander killed and an elimination (`eliminates`: a
//   commander on it, or the owner's only territory in view — `null` when the fog hides land that may be its);
// - the counter-risk per source, the source sending the risked size (deploying what it lacks, within the income):
//   what it is left with, and the opponent beside it (the target left out) whose smallest deploy then takes it
//   (`headroom`, as the headroom table reads a border), with the bonuses I hold that fall with it.
// `risked` is the reinforced size when some option reaches it within the income, else the seen size. Ranked: an
// elimination first, then value (income denied + armies killed) per army risked, then value, then id.
//
// Not tried: teammates of the owner moving in, two opponents together, cards, chains, Local Deployment's bound.

import type { TerritoryState } from '../board.js';
import { bonusTerritories } from './bonuses.js';
import { armiesForChance, specialUnitStrength } from './combat.js';
import { neighborsOf } from './graph.js';
import { captureChance, combatOf, type BriefInput } from './turn-brief.js';

export interface StrikeCounter {
  /** The opponent beside the source (the target left out) whose deploy takes it soonest. */
  opponent: number;
  /** What its stacks beside the source attack with, each less its guard. */
  attackers: number;
  /** The smallest deploy of its that takes the source as the strike leaves it (0: its stacks alone do). */
  headroom: number;
  /** The bonuses I hold in full that the source is in (they fall with it). */
  falls: number[];
}

export interface StrikeSource {
  from: number;
  /** Armies it can send (less its guard, special units counted). */
  movable: number;
  /** What a deploy here must add to win against what is seen, and against seen + gather + share. */
  short: number;
  shortIfReinforced: number | null;
  /** What stays on it after sending the risked size (armies; its commander counted when it stays). */
  left: number;
  /** Absent when no enemy stack in view other than the target borders it. */
  counter?: StrikeCounter;
}

export interface StrikeOption {
  territory: number;
  owner: number;
  /** Armies on it, a commander as 7. */
  defenders: number;
  /** What its owner's stacks beside it can move in first, and from where. */
  gather: number;
  gatherFrom: number[];
  /** Its owner's deploy estimate, and the share of it that lands here (over `fronts` territories beside mine). */
  deploy: number;
  share: number;
  fronts: number;
  need: number;
  /** `null`: no attack wins against that. */
  needIfReinforced: number | null;
  sources: StrikeSource[];
  converging?: { from: [number, number]; movable: number; short: number; shortIfReinforced: number | null };
  breaks: { bonus: number; value: number }[];
  incomeDenied: number;
  killed: number;
  commander?: true;
  /** `true`: it eliminates the owner; `null`: its only territory in view, but land is hidden. Absent otherwise. */
  eliminates?: true | null;
  risked: number;
  /** (incomeDenied + killed) / risked, to 2 places. */
  valuePerArmy: number;
}

const byNum = (a: number, b: number) => a - b;

/** Every strike on an enemy territory beside mine that a deploy within the income reaches, the best first. */
export function strikeOptions(input: BriefInput): StrikeOption[] {
  const { graph, me } = input;
  const at = new Map(input.board.territories.map((t) => [t.territoryId, t]));
  const guard = input.settings?.oneArmyStandsGuard === false ? 0 : 1;
  const combat = combatOf(input.settings);
  const chance = captureChance(input.settings);
  const sureFor = (d: number) => armiesForChance(d, chance, combat);
  const ownerOf = (t: TerritoryState | undefined) => (t?.owner.kind === 'player' ? t.owner.playerId : undefined);
  const isEnemy = (p: number | undefined): p is number => p !== undefined && p !== me && !input.friends?.has(p);
  const movableOf = (t: TerritoryState) => Math.max(0, (t.armies ?? 0) - guard) + specialUnitStrength(t.specialUnits);
  const mine = new Set(input.board.territories.filter((t) => ownerOf(t) === me).map((t) => t.territoryId));
  const fogged = input.board.territories.some((t) => t.owner.kind === 'unknown');
  const income = Math.max(0, input.income);

  const frontsMemo = new Map<number, number>();
  const frontsOf = (p: number) => {
    if (!frontsMemo.has(p)) {
      let k = 0;
      for (const t of input.board.territories) if (ownerOf(t) === p && neighborsOf(graph, t.territoryId).some((n) => mine.has(n))) k++;
      frontsMemo.set(p, Math.max(1, k));
    }
    return frontsMemo.get(p)!;
  };
  const heldBonuses = (p: number, id: number) =>
    [...graph.bonusById.values()]
      .filter((b) => b.value > 0)
      .filter((b) => {
        const members = bonusTerritories(graph, b.id);
        return members.includes(id) && members.every((m) => ownerOf(at.get(m)) === p);
      })
      .sort((a, b) => a.id - b.id);

  const out: StrikeOption[] = [];
  for (const t of input.board.territories) {
    const id = t.territoryId;
    const owner = ownerOf(t);
    if (!isEnemy(owner) || t.armies === null || mine.has(id)) continue;
    const srcIds = neighborsOf(graph, id).filter((n) => mine.has(n));
    if (!srcIds.length) continue;
    const defenders = t.armies + specialUnitStrength(t.specialUnits);
    const need = sureFor(defenders);
    if (need === null) continue;
    const gatherFrom = neighborsOf(graph, id)
      .filter((n) => {
        const x = at.get(n);
        return x !== undefined && x.armies !== null && ownerOf(x) === owner && movableOf(x) > 0;
      })
      .sort(byNum);
    const gather = gatherFrom.reduce((s, n) => s + movableOf(at.get(n)!), 0);
    const deploy = Math.max(0, input.estimateOf(owner) ?? 0);
    const fronts = frontsOf(owner);
    const share = Math.ceil(deploy / fronts);
    const needIfReinforced = sureFor(defenders + gather + share);
    const shortOf = (n: number | null, m: number) => (n === null ? null : Math.max(0, n - m));
    const ranked = srcIds
      .map((n) => ({ from: n, movable: movableOf(at.get(n)!) }))
      .sort((a, b) => b.movable - a.movable || a.from - b.from);
    const pair = ranked.length >= 2 ? { from: [ranked[0]!.from, ranked[1]!.from] as [number, number], movable: ranked[0]!.movable + ranked[1]!.movable } : undefined;
    const options = [ranked[0]!.movable, ...(pair ? [pair.movable] : [])];
    if (Math.min(...options.map((m) => need - m)) > income) continue;
    const reachesReinforced = needIfReinforced !== null && options.some((m) => needIfReinforced - m <= income);
    const risked = reachesReinforced ? needIfReinforced! : need;

    const sources: StrikeSource[] = ranked.map(({ from, movable }) => {
      const s = at.get(from)!;
      const armies = s.armies ?? 0;
      const special = specialUnitStrength(s.specialUnits);
      const add = Math.min(income, Math.max(0, risked - movable));
      const sent = Math.min(risked, movable + add);
      const fromArmies = Math.min(sent, Math.max(0, armies - guard) + add);
      const left = armies + add - fromArmies;
      const leftDefense = left + (sent > fromArmies ? 0 : special);
      const counter = counterAt(from, leftDefense);
      return {
        from,
        movable,
        short: shortOf(need, movable)!,
        shortIfReinforced: shortOf(needIfReinforced, movable),
        left,
        ...(counter ? { counter } : {}),
      };
    });

    const breaks = heldBonuses(owner, id).map((b) => ({ bonus: b.id, value: b.value }));
    const incomeDenied = breaks.reduce((s, b) => s + b.value, 0);
    const commander = (t.specialUnits ?? []).some((u) => u.kind === 'commander');
    const onlyOne = !input.board.territories.some((x) => x.territoryId !== id && ownerOf(x) === owner);
    const eliminates = commander || (onlyOne && !fogged) ? true : onlyOne ? null : undefined;
    const killed = defenders;
    out.push({
      territory: id,
      owner,
      defenders,
      gather,
      gatherFrom,
      deploy,
      share,
      fronts,
      need,
      needIfReinforced,
      sources,
      ...(pair ? { converging: { ...pair, short: shortOf(need, pair.movable)!, shortIfReinforced: shortOf(needIfReinforced, pair.movable) } } : {}),
      breaks,
      incomeDenied,
      killed,
      ...(commander ? { commander: true as const } : {}),
      ...(eliminates !== undefined ? { eliminates } : {}),
      risked,
      valuePerArmy: Math.round(((incomeDenied + killed) / Math.max(1, risked)) * 100) / 100,
    });

    // The opponent beside `from` (the target left out) whose smallest deploy takes it holding `defense`.
    function counterAt(from: number, defense: number): StrikeCounter | undefined {
      const stacks = new Map<number, number>();
      for (const n of neighborsOf(graph, from)) {
        if (n === id) continue;
        const x = at.get(n);
        const p = ownerOf(x);
        if (!isEnemy(p) || !x || x.armies === null) continue;
        stacks.set(p, (stacks.get(p) ?? 0) + movableOf(x));
      }
      const take = sureFor(defense);
      let best: StrikeCounter | undefined;
      for (const [p, attackers] of [...stacks].sort((a, b) => a[0] - b[0])) {
        const headroom = take === null ? Infinity : Math.max(0, take - attackers);
        if (!Number.isFinite(headroom)) continue;
        if (!best || headroom < best.headroom) best = { opponent: p, attackers, headroom, falls: [] };
      }
      if (best) best.falls = heldBonuses(me, from).map((b) => b.id);
      return best;
    }
  }
  const elim = (r: StrikeOption) => (r.eliminates === true ? 1 : 0);
  return out.sort(
    (a, b) =>
      elim(b) - elim(a) ||
      b.valuePerArmy - a.valuePerArmy ||
      b.incomeDenied + b.killed - (a.incomeDenied + a.killed) ||
      a.territory - b.territory,
  );
}
