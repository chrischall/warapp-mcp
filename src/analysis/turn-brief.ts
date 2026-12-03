// #791 items 2–4: the facts a model deciding its own turn needs, as data (no prose). Pure and deterministic
// (ties on ascending ids); report only — no planner decision reads any of it, so the golden corpus is unchanged.
//
// - `borderHolds`: each territory of mine beside an enemy stack in view, with the armies that hold it against that
//   opponent's stacks beside it alone and against those stacks plus its whole deploy estimate, and whether a deploy
//   within my income makes up the difference. One opponent at a time (its stacks beside the border attacking as one,
//   each less its guard; a commander as 7): two opponents together, chains and cards are not tried
//   (warapp_check_plan's stress test tries several). Judged on the start-of-turn board, before any order of mine.
// - `freeCaptures`: each neutral or enemy territory in view beside mine that one stack of mine beside it plus my
//   income can take this turn, with the fewest attackers that win it at this game's kill rates, luck and rounding
//   (`armiesForChance` at the planner's default win chance: certain with no luck, LUCK_WIN_CHANCE with luck on),
//   the bonuses it completes or advances, and the enemy territories it would newly border.
// - `bonusHolds`: per positive bonus I hold in full (on this turn's income, before my orders) or that the plan
//   completes (on the board after my orders unanswered, on next turn's income): the deploy its borders need against
//   one enemy deploy — each border sized for its strongest opponent's stacks plus that opponent's whole deploy, since
//   the opponent chooses where to land it — and `holdable: false` when that is more than the income. A fact for the
//   model (#789's owner-decided change is separate): the planner's orders do not read it.
//
// A hold is the fewest defenders on which the attack's win chance is at most 1 − the capture chance above (so with
// no luck, the fewest on which it fails for certain), searched by `holdAgainst`.

import type { BoardState, TerritoryState } from '../board.js';
import { bonusTerritories } from './bonuses.js';
import { armiesForChance, luckFraction, specialUnitStrength, winChance, type CombatSettings } from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';
import { LUCK_WIN_CHANCE } from './plan/shared.js';
import { simulateTurn, type SimOrder } from './turn-sim.js';

/** The rules the brief reads from the game (the planner's settings shape). */
export interface BriefSettings {
  offensiveKillRate?: number;
  defensiveKillRate?: number;
  luckModifier?: number;
  roundingMode?: string;
  oneArmyStandsGuard?: boolean;
  multiAttack?: boolean;
}

export interface BriefInput {
  graph: MapGraph;
  /** The start-of-turn board (a static seat's land already read as neutral by the caller). */
  board: BoardState;
  me: number;
  /** Teammates: never an enemy, never a capture. */
  friends?: ReadonlySet<number>;
  /** What I deploy this turn (card armies out). */
  income: number;
  /** Next turn's income if the plan's captures land (the plan's `expected.nextIncome`). */
  nextIncome?: number;
  /** Each opponent's deploy estimate (the planner's). */
  estimateOf: (player: number) => number | undefined;
  settings?: BriefSettings;
  /** The plan's orders, for the bonuses it completes: carried out unanswered to judge them next turn. */
  deploys?: readonly { territoryId: number; armies: number }[];
  moves?: readonly SimOrder[];
  /** The bonuses the plan completes this turn. */
  completing?: readonly number[];
}

/** #808 item 1: why a hold could not be judged — the neighbours whose armies the board hides (ascending). */
export interface HoldUnknown {
  reason: 'armies hidden';
  territories: number[];
}

export interface BorderHold {
  territory: number;
  /** Armies on it now (my commander not counted). */
  armies: number;
  /** The opponent whose stacks plus deploy need the most to hold against; `null`: only the fog is beside it. */
  opponent: number | null;
  /** Its stacks beside the border (ascending). */
  from: number[];
  /** What those stacks attack with together, each less its guard (a commander as 7). */
  attackers: number;
  /** Its deploy estimate. */
  deploy: number;
  /** Armies that hold against its stacks alone, and against the stacks plus its whole deploy; `null`: none hold. */
  vsStacks: number | null;
  vsDeploy: number | null;
  /** What a deploy here must add for each (0 when it already holds). */
  shortVsStacks: number | null;
  shortVsDeploy: number | null;
  /**
   * A deploy within my income holds it against the stacks plus the whole deploy; `null` (#808): what is seen fits, but
   * armies beside it are hidden (`unknown`), so the figures above are what is seen only.
   */
  holdable: boolean | null;
  unknown?: HoldUnknown;
}

export interface FreeCapture {
  territory: number;
  owner: number | 'neutral';
  defenders: number;
  /** The fewest attackers that win it at this game's rates (at the planner's default win chance). */
  attackers: number;
  /** My stack beside it with the most armies free to move, and those armies (less its guard). */
  from: number;
  movable: number;
  /** What a deploy on `from` must add (0: the stack alone takes it). */
  deploy: number;
  /** An enemy's territory: the attackers that win it if its owner deploys its whole estimate there first. */
  attackersIfReinforced?: number;
  /** Bonuses it is in (value not 0): the members still missing after it (0: it completes the bonus). */
  bonuses: { id: number; value: number; missingAfter: number }[];
  /** Enemy territories it borders that border none of mine now: what taking it newly exposes. */
  exposes: { territory: number; player: number }[];
  /** Its neighbours whose owner the fog hides (they may be anyone's). */
  foggedBeside: number;
}

export interface BonusHold {
  bonus: number;
  value: number;
  /** `held` now (judged on this turn's income), or `completing` this turn (judged after the orders on next turn's). */
  status: 'held' | 'completing';
  /** Its members beside an enemy stack in view or hidden armies, with what each needs added (what is seen only when `unknown`). */
  borders: { territory: number; opponent: number | null; short: number | null; unknown?: true }[];
  /** Its members beside the fog, where no enemy stack could be judged. */
  blind: number[];
  /** The deploy every border needs together, against the one deploy each opponent makes (null: some border holds against nothing). */
  cost: number | null;
  /** The income it is judged against. */
  income: number;
  /** `null` (#808): what is seen fits the income, but armies beside a member are hidden (`unknown`). */
  holdable: boolean | null;
  unknown?: HoldUnknown;
}

/** The win chance captures are sized for by default: the planner's (certain without luck). */
export const captureChance = (s: BriefSettings | undefined): number => (luckFraction(s?.luckModifier) > 0 ? LUCK_WIN_CHANCE : 1);

/** The combat settings the brief reads (kill rates, luck, rounding). */
export const combatOf = (s: BriefSettings | undefined): CombatSettings => ({
  ...(s?.offensiveKillRate !== undefined ? { offensiveKillRate: s.offensiveKillRate } : {}),
  ...(s?.defensiveKillRate !== undefined ? { defensiveKillRate: s.defensiveKillRate } : {}),
  ...(s?.luckModifier !== undefined ? { luck: s.luckModifier } : {}),
  ...(s?.roundingMode !== undefined ? { rounding: s.roundingMode } : {}),
});

const HOLD_SEARCH_MAX = 10_000_000;

/**
 * The fewest defenders (special units' strength included) on which `attackers` win at most 1 − `chance` of the
 * time; `null` when none up to a bound do (attackers that cannot lose). 0 against no attackers.
 */
export function holdAgainst(attackers: number, settings: BriefSettings | undefined, chance = captureChance(settings)): number | null {
  if (attackers <= 0) return 0;
  const combat = combatOf(settings);
  const holds = (d: number) => winChance(attackers, d, combat) <= 1 - chance + 1e-12;
  if (holds(0)) return 0;
  let hi = Math.max(1, attackers);
  while (!holds(hi)) {
    hi *= 2;
    if (hi > HOLD_SEARCH_MAX) return null;
  }
  let lo = 0;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (holds(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

const byNum = (a: number, b: number) => a - b;
/** The key of a border's row when only the fog is beside it (no opponent shown). */
const NO_OPPONENT = -1;

interface Ctx {
  input: BriefInput;
  at: Map<number, TerritoryState>;
  guard: number;
  isEnemy: (owner: TerritoryState['owner'] | undefined) => owner is { kind: 'player'; playerId: number };
}

function ctxOf(input: BriefInput, board: BoardState = input.board): Ctx {
  const at = new Map(board.territories.map((t) => [t.territoryId, t]));
  const guard = input.settings?.oneArmyStandsGuard === false ? 0 : 1;
  const isEnemy = (o: TerritoryState['owner'] | undefined): o is { kind: 'player'; playerId: number } =>
    o?.kind === 'player' && o.playerId !== input.me && !input.friends?.has(o.playerId);
  return { input, at, guard, isEnemy };
}

const isMine = (c: Ctx, t: TerritoryState | undefined) => t?.owner.kind === 'player' && t.owner.playerId === c.input.me;
/** What a stack attacks with: its armies less the guard, plus its special units' strength. */
const movableOf = (c: Ctx, t: TerritoryState) => Math.max(0, (t.armies ?? 0) - c.guard) + specialUnitStrength(t.specialUnits);

/**
 * #808 item 1: the neighbours of `id` whose armies an attack could come from but the board hides — an enemy's shown
 * without its armies, or a territory whose owner the fog hides (it may be anyone's).
 */
function hiddenBeside(c: Ctx, id: number): number[] {
  return neighborsOf(c.input.graph, id)
    .filter((n) => {
      const x = c.at.get(n);
      return x !== undefined && x.armies === null && (x.owner.kind === 'unknown' || c.isEnemy(x.owner));
    })
    .sort(byNum);
}

/**
 * One border's hold against each opponent beside it; the opponent needing the most first. A border beside hidden
 * armies (#808) is listed too, judged on what is seen and marked `unknown`: its `holdable` is `null` unless what is
 * seen already needs more than the income.
 */
function holdAt(c: Ctx, id: number, income: number): BorderHold | undefined {
  const t = c.at.get(id);
  if (!t || t.armies === null) return undefined;
  const byOpponent = new Map<number, number[]>();
  const hidden = hiddenBeside(c, id);
  for (const n of neighborsOf(c.input.graph, id)) {
    const x = c.at.get(n);
    if (!x || !c.isEnemy(x.owner)) continue;
    const list = byOpponent.get(x.owner.playerId) ?? [];
    // An owner-only enemy territory makes its owner an opponent here, its armies unknown (counted as none seen).
    if (x.armies !== null) list.push(n);
    byOpponent.set(x.owner.playerId, list);
  }
  if (!byOpponent.size && !hidden.length) return undefined;
  // Fog alone beside it: no opponent shown, nothing seen to hold against.
  if (!byOpponent.size) byOpponent.set(NO_OPPONENT, []);
  const own = specialUnitStrength(t.specialUnits);
  const unknown = hidden.length ? { unknown: { reason: 'armies hidden' as const, territories: hidden } } : {};
  const rows = [...byOpponent.entries()].map(([opponent, from]) => {
    const attackers = from.reduce((s, f) => s + movableOf(c, c.at.get(f)!), 0);
    const deploy = opponent === NO_OPPONENT ? 0 : Math.max(0, c.input.estimateOf(opponent) ?? 0);
    const need = (a: number) => {
      const d = holdAgainst(a, c.input.settings);
      return d === null ? null : Math.max(0, d - own);
    };
    const vsStacks = need(attackers);
    const vsDeploy = need(attackers + deploy);
    const short = (v: number | null) => (v === null ? null : Math.max(0, v - t.armies!));
    const shortVsDeploy = short(vsDeploy);
    const fits = shortVsDeploy !== null && shortVsDeploy <= income;
    return {
      territory: id,
      armies: t.armies!,
      opponent: opponent === NO_OPPONENT ? null : opponent,
      from: from.sort(byNum),
      attackers,
      deploy,
      vsStacks,
      vsDeploy,
      shortVsStacks: short(vsStacks),
      shortVsDeploy,
      // What is seen already too much is false whatever the fog hides; otherwise hidden armies leave it unknown.
      holdable: fits && hidden.length ? null : fits,
      ...unknown,
    } satisfies BorderHold;
  });
  // `null` (nothing holds) reads as the most.
  const most = (r: BorderHold) => r.vsDeploy ?? Infinity;
  rows.sort((a, b) => (most(a) === most(b) ? (a.opponent ?? NO_OPPONENT) - (b.opponent ?? NO_OPPONENT) : most(b) > most(a) ? 1 : -1));
  return rows[0];
}

/** Every border of mine beside an enemy stack in view, the largest shortfall against a full deploy first. */
export function borderHolds(input: BriefInput): BorderHold[] {
  const c = ctxOf(input);
  const out: BorderHold[] = [];
  for (const t of input.board.territories) {
    if (!isMine(c, t)) continue;
    const row = holdAt(c, t.territoryId, input.income);
    if (row) out.push(row);
  }
  const key = (r: BorderHold) => (r.shortVsDeploy === null ? Infinity : r.shortVsDeploy);
  return out.sort((a, b) => key(b) - key(a) || a.territory - b.territory);
}

/** Every neutral or enemy territory in view beside mine that one stack of mine plus my income takes this turn. */
export function freeCaptures(input: BriefInput): FreeCapture[] {
  const c = ctxOf(input);
  const { graph } = input;
  const combat = combatOf(input.settings);
  const chance = captureChance(input.settings);
  const mineIds = new Set(input.board.territories.filter((t) => isMine(c, t)).map((t) => t.territoryId));
  const besideMine = new Set([...mineIds].flatMap((m) => neighborsOf(graph, m)));
  const out: FreeCapture[] = [];
  for (const t of input.board.territories) {
    const id = t.territoryId;
    if (mineIds.has(id) || !besideMine.has(id) || t.armies === null) continue;
    const owner = t.owner.kind === 'neutral' ? ('neutral' as const) : c.isEnemy(t.owner) ? t.owner.playerId : undefined;
    if (owner === undefined) continue;
    const defenders = t.armies + specialUnitStrength(t.specialUnits);
    const attackers = armiesForChance(defenders, chance, combat);
    if (attackers === null) continue;
    let best: { from: number; movable: number } | undefined;
    for (const n of neighborsOf(graph, id)) {
      if (!mineIds.has(n)) continue;
      // #808 item 8: its special units count, as in borderHolds.
      const m = movableOf(c, c.at.get(n)!);
      if (!best || m > best.movable || (m === best.movable && n < best.from)) best = { from: n, movable: m };
    }
    if (!best) continue;
    const deploy = Math.max(0, attackers - best.movable);
    if (deploy > input.income) continue;
    const reinforced =
      owner === 'neutral' ? undefined : armiesForChance(defenders + Math.max(0, input.estimateOf(owner) ?? 0), chance, combat) ?? undefined;
    const bonuses = [...graph.bonusById.values()]
      .filter((b) => b.value !== 0 && bonusTerritories(graph, b.id).includes(id))
      .map((b) => ({ id: b.id, value: b.value, missingAfter: bonusTerritories(graph, b.id).filter((m) => m !== id && !mineIds.has(m)).length }))
      .sort((a, b) => a.id - b.id);
    const exposes: FreeCapture['exposes'] = [];
    let foggedBeside = 0;
    for (const n of neighborsOf(graph, id)) {
      const x = c.at.get(n);
      if (!x || mineIds.has(n)) continue;
      if (x.owner.kind === 'unknown') foggedBeside++;
      else if (c.isEnemy(x.owner) && !besideMine.has(n)) exposes.push({ territory: n, player: x.owner.playerId });
    }
    out.push({
      territory: id,
      owner,
      defenders,
      attackers,
      from: best.from,
      movable: best.movable,
      deploy,
      ...(reinforced !== undefined ? { attackersIfReinforced: reinforced } : {}),
      bonuses,
      exposes: exposes.sort((a, b) => a.territory - b.territory),
      foggedBeside,
    });
  }
  // A capture that completes a positive bonus first, then the fewest members left, then the cheapest deploy.
  const completes = (f: FreeCapture) => f.bonuses.some((b) => b.value > 0 && b.missingAfter === 0);
  const nearest = (f: FreeCapture) => Math.min(Infinity, ...f.bonuses.filter((b) => b.value > 0).map((b) => b.missingAfter));
  return out.sort(
    (a, b) => Number(completes(b)) - Number(completes(a)) || nearest(a) - nearest(b) || a.deploy - b.deploy || a.attackers - b.attackers || a.territory - b.territory,
  );
}

/** The board after my orders with nobody answering (the plan's deploys and moves). */
function afterOrders(input: BriefInput): BoardState {
  const sim = simulateTurn({
    graph: input.graph,
    board: input.board,
    deploys: (input.deploys ?? []).map((d) => ({ player: input.me, territoryId: d.territoryId, armies: d.armies })),
    orders: [{ player: input.me, orders: input.moves ?? [] }],
    moveOrder: [input.me],
    ...(input.settings ? { settings: input.settings } : {}),
  });
  return {
    ...input.board,
    territories: input.board.territories.map((t) => {
      const s = sim.territories.get(t.territoryId);
      if (!s || t.armies === null) return t;
      const owner = typeof s.owner === 'number' ? { kind: 'player' as const, playerId: s.owner } : s.owner === 'neutral' ? { kind: 'neutral' as const } : t.owner;
      const { specialUnits, ...rest } = t;
      const kept = owner.kind === 'player' && t.owner.kind === 'player' && owner.playerId === t.owner.playerId ? specialUnits : undefined;
      return { ...rest, owner, armies: s.armies, ...(kept ? { specialUnits: kept } : {}) };
    }),
  };
}

/** Each positive bonus I hold, or that the plan completes, with whether a deploy within the income holds it. */
export function bonusHolds(input: BriefInput): BonusHold[] {
  const { graph } = input;
  const now = ctxOf(input);
  const completing = new Set(input.completing ?? []);
  const after = completing.size ? ctxOf(input, afterOrders(input)) : undefined;
  const out: BonusHold[] = [];
  for (const b of [...graph.bonusById.values()].sort((x, y) => x.id - y.id)) {
    if (b.value <= 0) continue;
    const members = bonusTerritories(graph, b.id);
    if (!members.length) continue;
    const held = members.every((m) => isMine(now, now.at.get(m)));
    const status = held ? ('held' as const) : completing.has(b.id) && after ? ('completing' as const) : undefined;
    if (!status) continue;
    const c = status === 'held' ? now : after!;
    const income = status === 'held' ? input.income : (input.nextIncome ?? input.income);
    const borders: BonusHold['borders'] = [];
    const blind: number[] = [];
    const hidden = new Set<number>();
    for (const m of [...members].sort(byNum)) {
      if (!isMine(c, c.at.get(m))) continue;
      const row = holdAt(c, m, income);
      if (row) borders.push({ territory: m, opponent: row.opponent, short: row.shortVsDeploy, ...(row.unknown ? { unknown: true as const } : {}) });
      for (const h of row?.unknown?.territories ?? []) hidden.add(h);
      if (neighborsOf(graph, m).some((n) => c.at.get(n)?.owner.kind === 'unknown')) blind.push(m);
    }
    const cost = borders.some((x) => x.short === null) ? null : borders.reduce((s, x) => s + (x.short ?? 0), 0);
    // #808 item 1: what is seen fitting the income says nothing while armies beside a member are hidden.
    const fits = cost !== null && cost <= income;
    out.push({
      bonus: b.id,
      value: b.value,
      status,
      borders,
      blind,
      cost,
      income,
      holdable: fits && hidden.size ? null : fits,
      ...(hidden.size ? { unknown: { reason: 'armies hidden' as const, territories: [...hidden].sort(byNum) } } : {}),
    });
  }
  return out;
}
