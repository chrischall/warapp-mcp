// #813: sure strikes — the planner takes #815's strike options (src/analysis/strikes.ts, reused, not re-derived)
// that win for sure at the reinforced size: against the defenders, its owner's stacks beside the target moving in
// first (#593's gather) and its owner's deploy share there (#774's model), at the planner's own win chance (certain
// without luck, LUCK_WIN_CHANCE with it), kill rates and rounding.
//
// Precedence (owner approval 2026-12-03, "build, measure, ship"): my commander's hold and my held bonuses' holds
// first, then the strikes, then everything else the plan funds (completions, expansion, other holds). The strikes are
// paid from the income less what the plan without them deploys on my commander's territory (and its step) and on
// the members of the positive bonuses I hold in full at the start (`protectedDeploy`); the rest of the plan is then
// made by the unchanged planner on the board the strikes leave (each source on what it keeps, the targets avoided
// and read as empty neutrals, the income less the strikes' deploys, which still count as earned: `committed`),
// and a strike set whose plan concedes a held bonus the plan without it holds, or deploys less on my commander, is
// cut from its last strike until it does not (the strikes' own breaks and an elimination aside: see `yields`).
//
// Each strike comes from one source (the most movable stack beside the target whose deploy fits; no converging pair):
// never my commander's territory, never a territory with special units, never twice. The counter-risk: a source the
// opponent beside it then takes with at most its deploy estimate (strikes.ts's `counter.headroom`), when that costs
// a bonus I hold in full (`counter.falls`), is not used unless the strike eliminates a player or breaks more income
// than the source's bonuses are worth. Never a target the plan must not attack (a truce's covered territory, an
// avoided territory or player: `truce.noTarget`), a teammate's or an at-peace player's (`friends`), nor, in a team
// game, a target another opponent's stack borders (strikes.ts does not model a teammate of its owner moving in).
//
// Only when adapting (`adapt`, as warapp_plan_turn and the arena plan); `sureStrikes: false` turns it off (tests of
// other rules). Never a capture that lowers my income, nor a target a teammate's entered orders attack (C3.6).
// Not in a free-for-all under fog (`sureStrikesFit`: the arena measured more eliminations of mine there).
// Not tried (strikes.ts does not model them): Local Deployment (its deploy bound), No-Split (a source keeps a second
// order), a possible Bomb (it halves a source before it attacks). An opponent's Reinforcement card is in the deploy
// estimate the share is cut from (`deployOf`, as every hold reads it). `experiments: ['legacy-no-sure-strikes']`
// turns the rule off (research).

import type { BoardState, TerritoryState } from '../../board.js';
import { winChance } from '../combat.js';
import { neighborsOf } from '../graph.js';
import { strikeOptions, type StrikeOption, type StrikeSource } from '../strikes.js';
import { combatOf } from '../turn-brief.js';
import type { MoveSlotName, PlanInput, PlannedMove, TurnPlan } from './shared.js';
import type { PlanCtx } from './state.js';

/** The research switch that turns the rule off. */
export const NO_SURE_STRIKES = 'legacy-no-sure-strikes';

export interface SureStrike {
  option: StrikeOption;
  source: StrikeSource;
  /** Deployed on the source for it. */
  deploy: number;
  /** Sent: the reinforced size. */
  armies: number;
  /** Armies the source keeps. */
  left: number;
}

/** Whether the rule is tried at all this turn. */
export function sureStrikesOn(input: PlanInput): boolean {
  const s = input.settings ?? {};
  const o = input.options ?? {};
  if (o.adapt !== true || o.sureStrikes === false || o.experiments?.includes(NO_SURE_STRIKES)) return false;
  return s.localDeployments !== true && s.noSplit !== true && o.opponentsMayHoldBomb !== true;
}

/**
 * Whether the game's format lets the rule run: not in a free-for-all under fog (the board hides land, or the game is
 * not `NoFog`). There the self-play arena measured more eliminations of mine (28 → 39 of 180 games, both halves of
 * the seeds) for 8 more wins — a third player the fog hides is in no counter-risk.
 */
export function sureStrikesFit(input: PlanInput, pc: PlanCtx): boolean {
  if (pc.profile.format !== 'ffa') return true;
  const fogged = input.board.territories.some((t) => t.owner.kind === 'unknown') || (input.game?.fog !== undefined && input.game.fog !== 'NoFog');
  return !fogged;
}

/** The positive bonuses I hold in full at the start, by id, with their values. */
export function heldAtStart(pc: PlanCtx): Map<number, number> {
  const out = new Map<number, number>();
  for (const b of pc.g.map.bonuses) {
    if (b.value <= 0) continue;
    const ts = pc.bonusTs.get(b.id) ?? [];
    if (ts.length && ts.every((t) => pc.mineAtStart.has(t))) out.set(b.id, b.value);
  }
  return out;
}

/** My commander's territory and its step this turn (the territories its hold is on). */
const commanderSpots = (pc: PlanCtx): Set<number> => {
  const at = pc.commanderAt;
  if (!at) return new Set();
  return new Set([at.territory, ...(at.retreat ? [at.retreat.to] : [])]);
};

/** The armies `plan` deploys on my commander's territory (and step) and on the members of `held`. */
export function protectedDeploy(pc: PlanCtx, plan: TurnPlan, held: ReadonlyMap<number, number>): { commander: number; bonus: number } {
  const cmd = commanderSpots(pc);
  const members = new Set([...held.keys()].flatMap((id) => pc.bonusTs.get(id) ?? []));
  let commander = 0;
  let bonus = 0;
  for (const d of plan.deploys) {
    if (cmd.has(d.territoryId)) commander += d.armies;
    else if (members.has(d.territoryId)) bonus += d.armies;
  }
  return { commander, bonus };
}

/**
 * The sure strikes within `budget`, the best first (strikes.ts's ranking). A target `planned` (the plan without the
 * rule) already attacks with at least the reinforced size stays that plan's.
 */
export function chooseSureStrikes(input: PlanInput, pc: PlanCtx, budget: number, planned: readonly PlannedMove[] = []): SureStrike[] {
  if (budget < 0) return [];
  const at = new Map(input.board.territories.map((t) => [t.territoryId, t]));
  const ownerOf = (t: TerritoryState | undefined) => (t?.owner.kind === 'player' ? t.owner.playerId : undefined);
  const players = new Set(input.board.territories.flatMap((t) => (t.owner.kind === 'player' ? [t.owner.playerId] : [])));
  const friends = new Set([...players].filter((p) => p !== input.me && !pc.foe(p)));
  const teams = (input.game?.players ?? []).some((p) => p.team !== undefined && p.team >= 0);
  const cmd = commanderSpots(pc);
  const rows = strikeOptions({
    graph: input.graph,
    board: input.board,
    me: input.me,
    friends,
    income: budget,
    estimateOf: (p) => pc.deployOf(p),
    ...(input.settings ? { settings: input.settings } : {}),
  });
  // A target a teammate's entered orders attack is left to the team's joint capture (C3.6): strikes.ts does not model it.
  const mateTargets = new Set(
    (input.board.teammateOrders ?? [])
      .filter((e) => friends.has(e.playerId))
      .flatMap((e) => (e.orders?.moves ?? []).filter((m) => m.mode !== 'transfer').map((m) => m.to)),
  );
  const used = new Set<number>();
  const out: SureStrike[] = [];
  let left = budget;
  for (const r of rows) {
    if (r.needIfReinforced === null || pc.truce.noTarget(r.territory) || mateTargets.has(r.territory)) continue;
    if (planned.filter((m) => m.kind === 'attack' && m.to === r.territory).reduce((n, m) => n + m.armies, 0) >= r.needIfReinforced) continue;
    // Never a capture that lowers my income (a negative bonus's member).
    if (pc.incomeAfter(new Set([...pc.mineAtStart, r.territory])) < pc.incomeAfter(pc.mineAtStart)) continue;
    if (teams && neighborsOf(input.graph, r.territory).some((n) => {
      const p = ownerOf(at.get(n));
      return p !== undefined && p !== r.owner && pc.foe(p);
    })) continue;
    const fallsValue = (s: StrikeSource) =>
      (s.counter?.falls ?? []).reduce((n, id) => n + Math.max(0, input.graph.bonusById.get(id)?.value ?? 0), 0);
    const risky = (s: StrikeSource) =>
      s.counter !== undefined &&
      s.counter.falls.length > 0 &&
      s.counter.headroom <= pc.deployOf(s.counter.opponent) &&
      r.eliminates !== true &&
      r.incomeDenied <= fallsValue(s);
    const source = r.sources.find((s) => {
      const t = at.get(s.from);
      return (
        !used.has(s.from) &&
        !cmd.has(s.from) &&
        !(t?.specialUnits?.length) &&
        s.shortIfReinforced !== null &&
        s.shortIfReinforced <= left &&
        !risky(s)
      );
    });
    if (!source) continue;
    const deploy = source.shortIfReinforced!;
    const armies = r.needIfReinforced;
    used.add(source.from);
    left -= deploy;
    out.push({ option: r, source, deploy, armies, left: (at.get(source.from)?.armies ?? 0) + deploy - armies });
  }
  return out;
}

/**
 * The input the rest of the plan is made on: the sources on what they keep, the deploys spent, the targets avoided
 * and read as empty neutrals (each is taken for sure, so it threatens nothing and holds no bonus of its owner's; an
 * order cannot leave it this turn).
 */
export function restInput(input: PlanInput, strikes: readonly SureStrike[]): PlanInput {
  const keep = new Map(strikes.map((s) => [s.source.from, s.left]));
  const taken = new Set(strikes.map((s) => s.option.territory));
  const board: BoardState = {
    ...input.board,
    territories: input.board.territories.map((t): TerritoryState => {
      if (taken.has(t.territoryId)) return { territoryId: t.territoryId, owner: { kind: 'neutral' }, armies: 0 };
      return keep.has(t.territoryId) ? { ...t, armies: keep.get(t.territoryId)! } : t;
    }),
  };
  const spent = strikes.reduce((n, s) => n + s.deploy, 0);
  const avoid = input.options?.avoid ?? {};
  return {
    ...input,
    board,
    income: input.income - spent,
    committed: (input.committed ?? 0) + spent,
    options: {
      ...input.options,
      avoid: { ...avoid, territories: [...(avoid.territories ?? []), ...strikes.map((s) => s.option.territory)] },
    },
  };
}

/**
 * Whether `rest` (the plan made around the strikes) gives up what comes first: a held bonus the plan without them
 * keeps (one of its members conceded there and not in `base`) — unless the strikes eliminate a player or break more
 * income than those bonuses are worth — or armies `base` deploys on my commander.
 */
export function yields(pc: PlanCtx, base: TurnPlan, rest: TurnPlan, strikes: readonly SureStrike[], held: ReadonlyMap<number, number>): boolean {
  const lostIn = (p: TurnPlan) => {
    const conceded = new Set(p.conceded);
    return new Set([...held.keys()].filter((id) => (pc.bonusTs.get(id) ?? []).some((t) => conceded.has(t))));
  };
  const was = lostIn(base);
  const lost = [...lostIn(rest)].filter((id) => !was.has(id));
  const lostValue = lost.reduce((n, id) => n + held.get(id)!, 0);
  const denied = strikes.reduce((n, s) => n + s.option.incomeDenied, 0);
  const ends = strikes.some((s) => s.option.eliminates === true);
  if (lost.length && !ends && denied <= lostValue) return true;
  return protectedDeploy(pc, rest, held).commander < protectedDeploy(pc, base, held).commander;
}

/** `rest` with the strikes merged in (changed in place, so the plan's side tables stay with it). */
export function withStrikes(input: PlanInput, pc: PlanCtx, rest: TurnPlan, strikes: readonly SureStrike[]): TurnPlan {
  const combat = combatOf(input.settings);
  const deploys = new Map<number, number>();
  for (const s of strikes) deploys.set(s.source.from, (deploys.get(s.source.from) ?? 0) + s.deploy);
  for (const d of rest.deploys) deploys.set(d.territoryId, (deploys.get(d.territoryId) ?? 0) + d.armies);
  rest.deploys = [...deploys]
    .filter(([, a]) => a > 0)
    .sort((a, b) => a[0] - b[0])
    .map(([territoryId, armies]) => ({ territoryId, armies }));
  const moves: PlannedMove[] = strikes.map((s) => ({
    from: s.source.from,
    to: s.option.territory,
    armies: s.armies,
    kind: 'attack',
    reason: strikeReason(pc, s),
    winChance: winChance(s.armies, s.option.defenders, combat),
  }));
  // After the protected and early orders, as sure attacks.
  const slots = rest.moveSlots;
  let k = 0;
  if (slots) while (k < slots.length && (slots[k] === 'protected' || slots[k] === 'early')) k++;
  rest.moves = [...rest.moves.slice(0, k), ...moves, ...rest.moves.slice(k)];
  if (slots) rest.moveSlots = [...slots.slice(0, k), ...moves.map((): MoveSlotName => 'sure'), ...slots.slice(k)];
  // What the captures add to next turn's income, over what the rest of the plan holds after its own captures.
  const after = new Set([...pc.mineAtStart, ...rest.expected.captures]);
  const targets = strikes.map((s) => s.option.territory);
  const withT = new Set([...after, ...targets]);
  // The rest's next income already counts the strikes' deploys as earned (`committed`).
  const gain = pc.incomeAfter(withT) - pc.incomeAfter(after);
  const completed = new Set(pc.completedBy(after));
  const fresh = pc.completedBy(withT).filter((id) => !completed.has(id));
  rest.expected = {
    ...rest.expected,
    captures: [...rest.expected.captures, ...targets],
    bonusesCompleted: [...rest.expected.bonusesCompleted, ...fresh].sort((a, b) => a - b),
    nextIncome: rest.expected.nextIncome + gain,
    ...(rest.expected.nextIncomeIfConcededFall !== undefined ? { nextIncomeIfConcededFall: rest.expected.nextIncomeIfConcededFall + gain } : {}),
  };
  rest.rationale.push(...strikes.map((s) => strikeLine(pc, s)));
  return rest;
}

function strikeReason(pc: PlanCtx, s: SureStrike): string {
  const o = s.option;
  return `Sure strike on ${pc.label(o.territory)}: ${s.armies} win even if player ${o.owner} moves ${o.gather} in and deploys ${o.share} there first (#813)`;
}

function strikeLine(pc: PlanCtx, s: SureStrike): string {
  const o = s.option;
  const what = [
    `kills ${o.killed}`,
    ...(o.breaks.length ? [`breaks ${o.breaks.map((b) => `${pc.bonusName(b.bonus)} (+${b.value})`).join(', ')}`] : []),
    ...(o.commander ? ['kills its commander'] : []),
    ...(o.eliminates === true ? [`eliminates player ${o.owner}`] : []),
  ].join(', ');
  return (
    `Sure strike (#813): ${pc.label(o.territory)} (player ${o.owner}, ${o.defenders}) from ${pc.label(s.source.from)} with ${s.armies}` +
    `${s.deploy ? ` (deploying ${s.deploy} there)` : ''} — it wins even if its stacks beside it move ${o.gather} in and it deploys its share of ${o.share} there first; ${what}. ` +
    `Struck before expansion, after my commander's and held bonuses' holds; ${pc.label(s.source.from)} keeps ${s.left}.`
  );
}
