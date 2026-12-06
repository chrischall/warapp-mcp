// #953 (owner request 2026-12-06): the leftover goes to sure captures before it idles. Turn agents overrode the
// planner three times on 2026-12-06: 18 spare armies deployed on a dead corner of an FFA with no enemy in reach
// (the agent took 22 captures to the plan's 16, the worst case unchanged); a 1v1's whole income of 9 put on a
// border stack that could not hold against stack + deploy either way (the agent took two sure neutrals); and 9
// left idle on an interior territory beside a stack that was going to fall (the agent took 6 sure neutrals from it).
//
// So rule 5 (plan/leftover.ts), once the holds it funds are paid (a conceded border held after all, #265's completed
// members, #215's worse-order holds, the borders short before the strike stack) and with the comfortable margin of my
// commander's territory, my held bonuses' borders and rule 1c's kept members kept back, first spends what is left on
// neutral captures that are sure: the planner's sizing wins with chance 1. Bonus progress first (a member of a bonus
// worth more than 0, by the game's values, that I do not hold in full), then the cheapest, then id. Never a member of
// a bonus worth less than 0, never one lowering income. Eligible: what pass 3 would take (#125's eligibility and
// economy) or a cheap step into a bonus worth more than 0 (it loses at most PLAIN_EXPANSION_LOSS armies) — the armies
// would otherwise idle. Each goes through pass 3's capture (`tryExpand`: R3, rule 4d, #593, the truce's covered
// territory, #319's bind), so a source keeps what holds it.
//
// A conceded border that no spend makes hold (what stays there, the whole leftover and the idle armies beside it
// still fall to its threat) attacks out to sure captures, its own movable armies and the leftover together (the deploy
// leaves with the attack; nothing is spent on its hold), instead of the leftover idling elsewhere. Never a source: my
// commander's territory or the one it walks from (#282), a border of a bonus I hold in full at the start (rule 1h), one
// facing an untrusted opponent (#275), rule 1c's kept members, the strike stack (rule 0p.3c). The 1v1 opening guard
// (#506) stays: it is outside `avail`. Truces as before: a covered territory is never a target (T1, in tryCapture), and
// a source's keep is pass 3's (T2's relaxed sizing). `PlanOptions.sureLeftover: false` turns it off (tests of other
// rules); `experiments: ['legacy-leftover']` too (the arena; every plan byte-identical to before).
import { neighborsOf } from '../graph.js';
import type { Captures } from './captures.js';
import type { Holds } from './holds.js';
import { commanderTransitFrom } from './vacated.js';
import { straightKills } from '../combat.js';
import { plainEconomy, plainEligible } from './after-leftover.js';
import type { DeployBook } from './orders.js';
import { PLAIN_EXPANSION_LOSS } from './shared.js';
import type { PlanCtx, PlanState } from './state.js';
import type { Targets } from './targets.js';
import type { Threats } from './threats.js';

/** `PlanOptions.experiments` entry that restores the leftover before #953 (research: the arena's paired runs). */
export const LEGACY_LEFTOVER = 'legacy-leftover';

/** #953: `x` is a member of a bonus worth more than 0 that I hold in full at the start (rule 1h's units). */
export const heldBorder = (pc: Pick<PlanCtx, 'g' | 'bonusesWith' | 'bonusTs' | 'heldAtStart'>, x: number): boolean =>
  (pc.bonusesWith.get(x) ?? []).some((id) => pc.g.bonusById.get(id)!.value > 0 && pc.bonusTs.get(id)!.every((y) => pc.heldAtStart.has(y)));

/** Whether #953's sure captures run on this plan. */
export const sureLeftoverOn = (pc: Pick<PlanCtx, 'opts' | 'noSplit' | 'goal'>): boolean =>
  pc.opts.sureLeftover !== false && pc.opts.experiments?.includes(LEGACY_LEFTOVER) !== true && !pc.noSplit && pc.goal !== 'complete-bonus';

/**
 * #953: the sure captures the leftover pays for. `stays`: planPass's view of what stays on a territory; `skip`: the
 * territories that never attack here (the strike stack); `whole`: the leftover before the margins kept back. Returns
 * the targets taken.
 */
export function sureLeftoverCaptures(
  pc: PlanCtx,
  ps: PlanState,
  book: DeployBook,
  threats: Threats,
  hd: Pick<Holds, 'conceded' | 'kept'>,
  tgt: Targets,
  caps: Pick<Captures, 'tryExpand' | 'snapshot' | 'stopped' | 'notCompleted'>,
  stays: (id: number) => number,
  skip: ReadonlySet<number>,
  whole: number,
): number[] {
  if (!sureLeftoverOn(pc)) return [];
  const { g, territories: state, mineSet, chanceOf, defenceAt, bonusTs, bonusesWith } = pc;
  const { captured, moves, locked } = ps;
  const { gainWith } = book;
  const { borders } = threats;
  const { targets } = tgt;
  /** A bonus worth more than 0 (the game's values) that `t` is a member of and I do not hold in full. */
  const progress = (t: number) =>
    (bonusesWith.get(t) ?? []).some((id) => g.bonusById.get(id)!.value > 0 && !bonusTs.get(id)!.every((x) => mineSet.has(x)));
  const heldMember = (x: number) => heldBorder(pc, x);
  const sure = (t: number) => moves.every((m) => m.kind !== 'attack' || m.to !== t || (m.winChance ?? 1) >= 1);
  const candidates = [...targets.values()]
    .filter((tg) => {
      const st = state.get(tg.id);
      if (st?.owner.kind !== 'neutral' || st.armies === null || captured.has(tg.id) || ps.spared.has(tg.id)) return false;
      if (tgt.negativeMember.has(tg.id) || chanceOf(tg.cost, defenceAt(tg.id)) < 1) return false;
      return tg.sources.some((x) => mineSet.has(x) && !skip.has(x));
    })
    .map((tg) => ({ tg, progress: progress(tg.id) }))
    .sort((a, b) => Number(b.progress) - Number(a.progress) || a.tg.cost - b.tg.cost || a.tg.id - b.tg.id);
  const taken: number[] = [];
  // The skipped territories attack nothing here, nor does a border of a bonus I hold in full at the start (rule 1h
  // decides what stays there, a garrison it concedes included) or one facing an untrusted opponent (#275): locked
  // while this runs (tryCapture leaves a locked source alone, a conceded one included).
  const gate = (x: number) => {
    const b = borders.get(x);
    return b !== undefined && (heldMember(x) || pc.untrustedAt(b.player, x) > 0);
  };
  /**
   * A conceded border no spend makes hold: what stays there, the whole leftover (`whole`, the margins kept back
   * included) and the movable armies of my territories beside it that face no enemy (what rule 6 could walk in) still
   * fall to the threat it was conceded on. Only such a stack attacks out here; one that could still be held after all
   * (rule 5's revival, rule 6's #257) is left to those.
   */
  const doomed = (x: number) => {
    const b = borders.get(x);
    if (!b) return true;
    const idle = neighborsOf(g, x)
      .filter((n) => mineSet.has(n) && !borders.has(n) && !hd.conceded.has(n))
      .reduce((sum, n) => sum + Math.max(0, ps.avail.get(n) ?? 0), 0);
    const take = pc.toTake(stays(x) + Math.min(whole, book.roomAt(x) + (whole - ps.budget)) + idle + pc.unitsAt(x));
    return take !== null && take <= b.threat;
  };
  // #282: what stands where my commander walks from is its transit hold; rule 1c's kept members keep their armies.
  const transit = commanderTransitFrom(pc);
  const not = new Set([
    ...skip,
    ...(transit === undefined ? [] : [transit]),
    ...[...mineSet].filter((x) => pc.myCommanders.has(x) || gate(x) || hd.kept.has(x) || (hd.conceded.has(x) && !doomed(x))),
  ]);
  const lockedHere = [...not].filter((x) => !locked.has(x));
  for (const x of lockedHere) locked.add(x);
  try {
    for (const { tg, progress: p } of candidates) {
      const t = tg.id;
      if (captured.has(t)) continue;
      const gain = gainWith([t]);
      if (gain < 0) continue;
      // Pass 3's own test, or a cheap step into a positive bonus (it loses at most PLAIN_EXPANSION_LOSS): a bonus too
      // costly to finish still gets the step the leftover pays for, never a costly one.
      const plain = plainEligible(pc, tgt, t, false) && !plainEconomy(pc, tgt, t, gain);
      if (!plain && !(p && straightKills(defenceAt(t), pc.rates.defensiveKillRate) <= PLAIN_EXPANSION_LOSS)) continue;
      const bonus = p
        ? (bonusesWith.get(t) ?? [])
            .filter((id) => g.bonusById.get(id)!.value > 0)
            .map((id) => `${pc.bonusName(id)} (+${g.bonusById.get(id)!.value})`)
            .join(', ')
        : '';
      const reason = `a sure capture the leftover pays for before it idles (#953)${bonus ? `: a step into bonus ${bonus}` : ''}`;
      const restore = caps.snapshot();
      const stops = caps.stopped.length;
      const refusedBefore = new Set(caps.notCompleted.keys());
      /** A refused try leaves no line (as rule 5b): rule 4e or the frontier report already says why. */
      const undo = () => {
        restore();
        caps.stopped.length = stops;
        for (const id of [...caps.notCompleted.keys()]) if (!refusedBefore.has(id)) caps.notCompleted.delete(id);
      };
      ps.sureTarget = { t, not };
      const ok = caps.tryExpand(t, reason);
      ps.sureTarget = undefined;
      if (!ok || !sure(t)) {
        undo();
        continue;
      }
      taken.push(t);
    }
  } finally {
    ps.sureTarget = undefined;
    for (const x of lockedHere) locked.delete(x);
  }
  // A capture is planned now: the stand-still warning (rule 4e) no longer holds.
  if (taken.length)
    for (let i = ps.warnings.length - 1; i >= 0; i--) if (ps.warnings[i]!.startsWith('Standing still: no capture is planned')) ps.warnings.splice(i, 1);
  return taken;
}
