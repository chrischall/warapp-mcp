// Attack arithmetic under straight rounding and no luck.
import type { TerritoryWards, UnitCombat } from '../board.js';

export const DEFAULT_OFFENSIVE_KILL_RATE = 60;
export const DEFAULT_DEFENSIVE_KILL_RATE = 70;

export interface KillRates {
  /** Percent of attackers that kill a defender (default 60). */
  offensiveKillRate?: number;
  /** Percent of defenders that kill an attacker (default 70). */
  defensiveKillRate?: number;
}

/**
 * Fewest attacking armies that take a territory held by `defenders` armies,
 * assuming straight rounding and 0% luck: enough to kill every defender
 * (`round(a·off) ≥ d`) with at least one survivor to move in
 * (`a − round(d·def) ≥ 1`). `null` when attackers cannot kill at all.
 */
export function armiesToTake(defenders: number, rates: KillRates = {}): number | null {
  // Both terms are the luck-free share `expectedKills` rounded half up, solved for exactly.
  const off = rates.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const def = rates.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE;
  if (defenders <= 0) return 1;
  if (off <= 0) return null;
  // round(a·off/100) ≥ d  ⇔  a·off ≥ 100d − 50 (integer-exact for integer rates).
  const toKill = Math.ceil((100 * defenders - 50) / off);
  const lost = straightKills(defenders, def);
  return Math.max(toKill, lost + 1);
}

/**
 * The luck-free kill share of `n` armies at `ratePct`%: `n·rate/100`, computed in that order
 * so a share that is exactly .5 stays .5 (`n * (rate / 100)` reads 45 at 70% as
 * 31.499999999999996 and rounds it down). Every kill count — {@link armiesToTake},
 * {@link winChance}, {@link guaranteedKills} — starts from this, so they always agree.
 */
export function expectedKills(n: number, ratePct: number): number {
  return (n * ratePct) / 100;
}

/** {@link expectedKills} rounded half up: the kills of a luck-free straight-rounded round. */
export function straightKills(n: number, ratePct: number): number {
  return Math.round(expectedKills(n, ratePct));
}

/**
 * A commander fights as this many armies, attacking and defending (the client bundle's
 * `Commander`: attack and defence power `a + 7`). It is never partially damaged — it dies
 * only to 7 damage left over after the armies with it are all killed (armies take damage
 * first; its combat order is last) — so a stack of `d` armies plus a commander falls to
 * exactly the attack that takes `d + 7` armies.
 */
export const COMMANDER_STRENGTH = 7;

/**
 * The armies the special units on a territory fight as: {@link COMMANDER_STRENGTH} per
 * commander, and for a mod's custom unit the largest of its powers and the damage that kills it, so
 * neither its attack nor the attack it takes is put too low. Bosses, and a custom unit with no
 * plain strength, are not counted.
 */
export function specialUnitStrength(units: readonly CountedUnit[] | undefined): number {
  return (units ?? []).reduce(
    (n, u) => n + (u.kind === 'commander' ? COMMANDER_STRENGTH : u.combat ? Math.max(u.combat.attack, u.combat.defence, u.combat.toughness) : 0),
    0,
  );
}

type CountedUnit = { kind: string; combat?: UnitCombat };

/** {@link specialUnitStrength} of units that only hold their ground: a custom unit counts the damage that kills it. */
export const holdingStrength = (units: readonly CountedUnit[] | undefined): number =>
  (units ?? []).reduce((n, u) => n + (u.kind === 'commander' ? COMMANDER_STRENGTH : (u.combat?.toughness ?? 0)), 0);

// ---- the exact model (S2) ----
//
// The rule, from the client bundle's shared combat code (`docs/WARAPP-API.md`, "Combat"):
// n armies at kill rate r (a fraction) and luck L kill
//   x = (1 − L)·n·r + L·G,   G ~ Binomial(n, r)   (each army kills with probability r)
// rounded: straight rounding takes round-half-up(x); weighted-random rounding takes
// floor(x) + 1 with probability frac(x), else floor(x). Attackers and defenders fight at
// once; the attack captures when the attackers kill every defender and at least one
// attacker survives the defenders' kills.

export type RoundingMode = 'StraightRound' | 'WeightedRandom';

export interface CombatSettings extends KillRates {
  /** Luck modifier: a fraction (0.16) or a percent (16). Default 0. */
  luck?: number;
  /** Default `StraightRound`; anything other than `WeightedRandom` is straight. */
  rounding?: RoundingMode | string;
}

/** A luck modifier as a fraction in [0, 0.95] (a value above 1 is read as a percent). */
export function luckFraction(v: number | undefined): number {
  if (!v || v <= 0) return 0;
  const f = v > 1 ? v / 100 : v;
  return Math.min(f, 0.95);
}

const weighted = (rounding: string | undefined) => rounding === 'WeightedRandom';

/** ln(k!) for k = 0..n, memoised. */
const logFact: number[] = [0];
function lnFact(k: number): number {
  for (let i = logFact.length; i <= k; i++) logFact.push(logFact[i - 1]! + Math.log(i));
  return logFact[k]!;
}

function binomial(n: number, k: number, p: number): number {
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  return Math.exp(lnFact(n) - lnFact(k) - lnFact(n - k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

/**
 * The probability that `n` armies at `ratePct`% kill at least `k` (`atLeast`) or at most `k`
 * (`!atLeast`). Summed over the binomial outcomes as 1 − (the failing mass), so a certain
 * outcome is exactly 1 and an impossible one exactly 0.
 */
function killProbability(n: number, ratePct: number, luck: number, rounding: string | undefined, k: number, atLeast: boolean): number {
  const r = ratePct / 100;
  const f = expectedKills(n, ratePct);
  /** P(the kills meet the bound | the expected-plus-random share is x). */
  const meets = (x: number): number => {
    if (weighted(rounding)) {
      const lo = Math.floor(x);
      const frac = x - lo;
      // biome-ignore lint/complexity/useMathMinMax: a NaN fraction must give 0, which Math.max would not.
      const pUp = frac > 0 ? frac : 0;
      // kills = lo + 1 with pUp, else lo.
      const okLo = atLeast ? lo >= k : lo <= k;
      const okHi = atLeast ? lo + 1 >= k : lo + 1 <= k;
      return (okLo ? 1 - pUp : 0) + (okHi ? pUp : 0);
    }
    const kills = Math.round(x);
    return (atLeast ? kills >= k : kills <= k) ? 1 : 0;
  };
  if (luck === 0) return meets(f);
  let fail = 0;
  let pass = 0;
  for (let g = 0; g <= n; g++) {
    const m = meets(f + (g - f) * luck);
    const p = binomial(n, g, r);
    if (m < 1) fail += p * (1 - m);
    if (m > 0) pass += p * m;
  }
  if (fail === 0) return 1;
  if (pass === 0) return 0;
  return Math.min(1, Math.max(0, 1 - fail));
}

/**
 * The exact probability that `attackers` armies capture a territory held by `defenders`:
 * every defender dies and at least one attacker survives. Summed over the binomial
 * distributions — no simulation, no randomness. Exactly 1 when the capture is certain
 * (0% luck under straight rounding is always 0 or 1).
 */
export function winChance(attackers: number, defenders: number, settings: CombatSettings = {}): number {
  if (attackers <= 0) return 0;
  if (defenders <= 0) return 1;
  const off = settings.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const def = settings.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE;
  if (off <= 0) return 0;
  const luck = luckFraction(settings.luck);
  const kill = killProbability(attackers, off, luck, settings.rounding, defenders, true);
  if (kill === 0) return 0;
  const survive = killProbability(defenders, def, luck, settings.rounding, attackers - 1, false);
  return kill * survive;
}

/**
 * The kills `n` armies at `ratePct`% make whatever the dice: the expected share
 * `(1 − luck)·n·rate` alone, rounded half up (straight) or down (weighted-random, which only
 * guarantees the floor).
 */
export function guaranteedKills(n: number, ratePct: number, luck = 0, rounding: RoundingMode | string = 'StraightRound'): number {
  if (n <= 0 || ratePct <= 0) return 0;
  const x = (1 - luckFraction(luck)) * expectedKills(n, ratePct);
  return weighted(rounding) ? Math.floor(x) : Math.round(x);
}

/**
 * The smallest attack larger than `n` that guarantees one more kill at `ratePct`%;
 * `null` when no size ever kills (a zero rate).
 */
export function nextBreakpoint(n: number, ratePct: number, luck = 0, rounding: RoundingMode | string = 'StraightRound'): number | null {
  if (ratePct <= 0 || luckFraction(luck) >= 1) return null;
  const now = guaranteedKills(Math.max(0, n), ratePct, luck, rounding);
  let m = Math.max(0, n) + 1;
  while (guaranteedKills(m, ratePct, luck, rounding) <= now) m++;
  return m;
}

/**
 * The efficient attack sizes up to `upTo`: each size that guarantees one more kill than the
 * size below it (e.g. 1, 3, 5, 6, 8, 10, 11, 13 at 60%). Any size between two of them kills
 * no more than the smaller one.
 */
export function killBreakpoints(ratePct: number, upTo: number, luck = 0, rounding: RoundingMode | string = 'StraightRound'): number[] {
  const out: number[] = [];
  for (let m = 1; m <= upTo; m++)
    if (guaranteedKills(m, ratePct, luck, rounding) > guaranteedKills(m - 1, ratePct, luck, rounding)) out.push(m);
  return out;
}

/**
 * #271: the fewest attackers that can have killed `kills` defenders, at the most every attacker may
 * kill: the offensive rate plus luck's share of the rest (luck L lets each army kill with
 * probability r on top of the (1 − L)·r it always kills, so at most r + L·(1 − r) of a defender
 * each). Straight rounding rounds the share half up; weighted-random rounding may round any
 * fraction up. A lower bound on an attack seen only by what it killed; `null` when attackers
 * cannot kill at all.
 */
export function fewestAttackersToKill(kills: number, rates: KillRates = {}, luck = 0, rounding: RoundingMode | string = 'StraightRound'): number | null {
  if (kills <= 0) return 0;
  const off = rates.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const best = off + luckFraction(luck) * (100 - off);
  if (best <= 0) return null;
  // round(a·best/100) ≥ k  ⇔  a·best ≥ 100k − 50; weighted: a·best/100 > k − 1.
  return weighted(rounding) ? Math.floor((100 * (kills - 1)) / best) + 1 : Math.ceil((100 * kills - 50) / best);
}

/**
 * #271: the fewest attackers that can have taken a territory held by `defenders`: enough to kill
 * every defender ({@link fewestAttackersToKill}) and one more than the defenders surely kill
 * ({@link guaranteedKills}), so one survives to move in. {@link armiesToTake} when luck is off under
 * straight rounding; `null` when attackers cannot kill at all.
 */
export function fewestAttackersToTake(defenders: number, rates: KillRates = {}, luck = 0, rounding: RoundingMode | string = 'StraightRound'): number | null {
  if (defenders <= 0) return 1;
  const kill = fewestAttackersToKill(defenders, rates, luck, rounding);
  if (kill === null) return null;
  return Math.max(kill, guaranteedKills(defenders, rates.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE, luck, rounding) + 1);
}

/**
 * The fewest attackers whose {@link winChance} reaches `minChance` against `defenders`;
 * `null` when attackers cannot kill at all.
 */
export function armiesForChance(defenders: number, minChance: number, settings: CombatSettings = {}): number | null {
  if (defenders <= 0) return 1;
  if ((settings.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE) <= 0) return null;
  const ok = (n: number) => winChance(n, defenders, settings) >= minChance;
  // winChance is monotone in the attackers: double, then bisect.
  let hi = Math.max(1, defenders);
  while (!ok(hi)) {
    hi *= 2;
    if (hi > 1_000_000) return null;
  }
  let lo = 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * What a Bomb leaves of `armies`: half, rounded down — the client bundle's GameOrderPlayCardBombResult,
 * round(armies / 2) with a half rounded down. One rule for the turn simulator, the Bomb plan and the card advice.
 */
export const bombLeaves = (armies: number): number => Math.floor(armies / 2);

/** One side of a battle: its armies, a commander with them and the custom units. */
export interface BattleSide<U extends UnitCombat = UnitCombat> {
  armies: number;
  commander: boolean;
  units?: readonly U[];
}

/** The armies a side fights as. */
export const battlePower = (s: BattleSide, as: 'attack' | 'defence'): number =>
  s.armies + (s.commander ? COMMANDER_STRENGTH : 0) + (s.units ?? []).reduce((n, u) => n + u[as], 0);

/**
 * What `damage` leaves of a side: the units that take damage first, the armies, the other units, then the commander. A
 * unit the damage left cannot kill takes the rest of it: worn down when it has health, unharmed otherwise.
 */
export function takeDamage<U extends UnitCombat>(s: BattleSide<U>, damage: number): { armies: number; units: U[]; commander: boolean } {
  let left = damage;
  const units: U[] = [];
  const hit = (u: U): void => {
    if (left < u.toughness) units.push(u.wears && left > 0 ? { ...u, toughness: u.toughness - left } : u);
    left = Math.max(0, left - u.toughness);
  };
  for (const u of s.units ?? []) if (u.first) hit(u);
  const killed = Math.min(s.armies, left);
  left -= killed;
  for (const u of s.units ?? []) if (!u.first) hit(u);
  return { armies: s.armies - killed, units, commander: s.commander && left < COMMANDER_STRENGTH };
}

/** Whether anything of a side is left. */
export const standing = (s: { armies: number; commander: boolean; units?: readonly unknown[] }): boolean =>
  s.armies > 0 || s.commander || (s.units?.length ?? 0) > 0;

/** What a ward does to an attack, in words for a warning: `holds a fort (…)`. */
export function wardText(w: TerritoryWards | undefined): string | undefined {
  if (!w) return undefined;
  if (w.noDamage) return 'a shield (an attack on it does nothing)';
  if (w.noCapture) return 'a monolith (an attack can kill its armies, not take it)';
  if (w.forts) return `${w.forts === 1 ? 'a fort (it stops' : `${w.forts} forts (each stops`} one attack outright)`;
  return undefined;
}
