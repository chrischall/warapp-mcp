// Live-play item 6, "explain first" (owner decision 2026-12-05): a bonus completion within reach that the plan does
// not make is said in one line — its cost, its value, the reason, the hold cost against what it earns, and who could
// retake it with what — and kept as `TurnPlan.skippedCompletions`. Report only: no order reads it, and the orders of
// every plan are unchanged.
//
// Within reach: a positive bonus not completed by the plan, none of whose missing members is fogged or a teammate's,
// each missing member beside my land, and its captures' cost within this turn's income plus the movable armies on my
// territories beside them (a minimal capture available, as the brief's free captures read it). The reason is the
// first that applies: R3's refusal (`hold-cost`), #298's drop, a truce or avoid on a member, the economy test (not
// among the scored bonus plans), an enemy member the plan does not attack for a bonus, a bonus scored higher that took
// the armies first, the armies truly gone (`no-armies`: the deploys left plus the movable armies beside its members,
// after every order, short of its cost), else `armies-elsewhere` — the fallback, which never claims the armies ran
// out: it names what the plan spent them on.
import { bonusTerritories } from '../bonuses.js';
import { straightKills } from '../combat.js';
import { neighborsOf } from '../graph.js';
import type { Captures } from './captures.js';
import { SKIPPED_COMPLETIONS_MAX, type SkippedCompletion, type SkippedReason } from './shared.js';
import { teammateAt, type PlanCtx, type PlanState } from './state.js';
import type { Targets } from './targets.js';
import type { Threats } from './threats.js';

const REASON_TEXT: Record<SkippedReason, string> = {
  'hold-cost': 'hold cost',
  uneconomic: 'uneconomic',
  'enemy-member': 'enemy member',
  'truce-or-avoid': 'truce or avoid',
  dropped: 'dropped after failed attempts',
  'ranked-below': 'ranked below another bonus',
  'no-armies': 'no armies left',
  'armies-elsewhere': 'not chosen',
};

/** The rationale line for one skipped completion. `label` names a territory, `bonusName` a bonus. */
export function skippedCompletionLine(
  e: SkippedCompletion,
  label: (t: number) => string,
  bonusName: (id: number) => string,
): string {
  const why = ((): string => {
    switch (e.reason) {
      case 'hold-cost':
        return `holding it next turn needs ${e.holdCost} more armies, against the +${e.value} a turn it earns (next income ${e.nextIncome ?? '?'})`;
      case 'uneconomic':
        return `it loses more armies than it repays in income`;
      case 'enemy-member':
        return `a missing member is an enemy's, which the plan does not attack for a bonus this turn`;
      case 'truce-or-avoid':
        return `a missing member is covered by a truce, an avoid or a Diplomacy card`;
      case 'dropped':
        return `dropped after repeated failed attempts (#298)`;
      case 'ranked-below':
        return `bonus ${e.rankedBelow !== undefined ? bonusName(e.rankedBelow) : '?'} scored higher and took the armies first`;
      case 'no-armies':
        return `the armies went to holds and other orders`;
      case 'armies-elsewhere':
        return `no rule refused it; the plan spent its armies elsewhere${e.spent ? ` (deploys ${e.spent.deploys}, moves ${e.spent.moves} with ${e.spent.armies} armies)` : ''}`;
    }
  })();
  const hold =
    e.reason === 'hold-cost' ? '' : e.holdCost > 0 ? `; holding it next turn would need ${e.holdCost} more against +${e.value} a turn` : '; nothing in view could retake it next turn';
  const retake = e.retakenBy
    ? `; player ${e.retakenBy.player} could retake ${label(e.retakenBy.territory)} with ${e.retakenBy.take} of the ~${e.retakenBy.brings} it brings`
    : '';
  return `Skipped completion: bonus ${bonusName(e.bonus)} (+${e.value}) for ${e.cost} armies — ${REASON_TEXT[e.reason]}: ${why}${hold}${retake} (report only).`;
}

/**
 * Whether a completion no rule refused ran out of armies: `left` (the deploys still unplaced plus the movable armies
 * on my territories beside its missing members, after every order) short of its `cost`; else the plan chose to spend
 * them elsewhere.
 */
export function armiesReason(left: number, cost: number): 'no-armies' | 'armies-elsewhere' {
  return left < cost ? 'no-armies' : 'armies-elsewhere';
}

/** The completions within reach the plan does not make, with why, the most valuable first, at most {@link SKIPPED_COMPLETIONS_MAX}. */
export function skippedCompletions(
  pc: PlanCtx,
  ps: PlanState,
  threats: Threats,
  tgt: Targets,
  caps: Pick<Captures, 'notCompleted'>,
  completed: readonly number[],
): SkippedCompletion[] {
  const { g, mineSet, territories: state, armiesOf, guard, costAt, defenceAt, rates, income, truce } = pc;
  const { captured, avail, deployed, moves } = ps;
  const spent = {
    deploys: [...deployed.values()].reduce((n, x) => n + x, 0),
    moves: moves.length,
    armies: moves.reduce((n, m) => n + m.armies, 0),
  };
  const { targets, plans, finishCost, bonusDropped } = tgt;
  const done = new Set(completed);
  const out: SkippedCompletion[] = [];
  /** Plans scored ahead of `id` that this plan worked on (a member captured, or completed). */
  const workedAhead = (id: number): number | undefined => {
    for (const p of plans) {
      if (p.bonusId === id) return undefined;
      if (done.has(p.bonusId) || p.remaining.some((t) => captured.has(t))) return p.bonusId;
    }
    return undefined;
  };
  for (const b of g.map.bonuses) {
    if (b.value <= 0 || done.has(b.id)) continue;
    const ts = bonusTerritories(g, b.id);
    const remaining = ts.filter((t) => !mineSet.has(t));
    if (!remaining.length || !ts.some((t) => mineSet.has(t))) continue;
    // Every missing member in view, not a teammate's, beside my land.
    const seen = remaining.every((t) => {
      const st = state.get(t);
      return st !== undefined && st.owner.kind !== 'unknown' && st.armies !== null && !teammateAt(pc, t);
    });
    if (!seen) continue;
    const sources = new Set<number>();
    let reach = true;
    for (const t of remaining) {
      const mineNext = neighborsOf(g, t).filter((n) => mineSet.has(n));
      if (!mineNext.length) {
        reach = false;
        break;
      }
      for (const n of mineNext) sources.add(n);
    }
    if (!reach) continue;
    const costOf = (t: number) => targets.get(t)?.cost ?? costAt(t) ?? Infinity;
    const cost = finishCost.get(b.id)?.cost ?? remaining.reduce((n, t) => n + costOf(t), 0);
    const movable = [...sources].reduce((n, x) => n + Math.max(0, armiesOf(x) - guard), 0);
    if (!Number.isFinite(cost) || cost > income + movable) continue;
    // What holding it next turn needs, each missing member holding the survivors of its capture.
    const rem = new Set(remaining);
    const exposed = threats.exposure(ts, (n) => rem.has(n), (m) =>
      rem.has(m) ? Math.max(0, costOf(m) - straightKills(defenceAt(m), rates.defensiveKillRate)) : armiesOf(m),
    );
    const worstOf = (list: typeof exposed) => [...list].sort((x, y) => y.need - x.need || x.take - y.take || x.id - y.id)[0];
    const refused = caps.notCompleted.get(b.id);
    const plan = plans.find((p) => p.bonusId === b.id);
    const ahead = workedAhead(b.id);
    const reason: SkippedReason = refused
      ? 'hold-cost'
      : bonusDropped.has(b.id)
        ? 'dropped'
        : remaining.some((t) => truce.noTarget(t))
          ? 'truce-or-avoid'
          : !plan
            ? // #992: no plan because an opponent's member is no bonus target (the economy test passed) is not "uneconomic".
              remaining.some((t) => tgt.uneconomicMember.has(t) && !tgt.economicMember.has(t)) ||
              !remaining.some((t) => state.get(t)?.owner.kind === 'player')
              ? 'uneconomic'
              : 'enemy-member'
            : !plan.completable
              ? 'enemy-member'
              : ahead !== undefined
                ? 'ranked-below'
                : armiesReason(Math.max(0, ps.budget) + [...sources].reduce((n, x) => n + Math.max(0, avail.get(x) ?? 0), 0), cost);
    const worst = refused ? refused.worst : worstOf(exposed);
    out.push({
      bonus: b.id,
      name: b.name,
      value: b.value,
      cost,
      reason,
      holdCost: refused ? refused.holdCost : exposed.reduce((n, e) => n + Math.max(0, e.need), 0),
      ...(refused ? { nextIncome: refused.nextIncome } : {}),
      ...(reason === 'ranked-below' ? { rankedBelow: ahead! } : {}),
      ...(reason === 'armies-elsewhere' ? { spent } : {}),
      ...(worst ? { retakenBy: { player: worst.player, territory: worst.id, take: worst.take, brings: worst.threat } } : {}),
    });
  }
  return out.sort((x, y) => y.value - x.value || x.cost - y.cost || x.bonus - y.bonus).slice(0, SKIPPED_COMPLETIONS_MAX);
}
