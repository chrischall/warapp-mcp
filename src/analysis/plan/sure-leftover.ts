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
import { exposedPlain, exposedSkip, freeSkipped, keepRide, RIDE_SURE } from './exposed.js';
import type { DeployBook } from './orders.js';
import { PLAIN_EXPANSION_LOSS } from './shared.js';
import type { PlanCtx, PlanState } from './state.js';
import type { Targets } from './targets.js';
import type { Threats } from './threats.js';

/** `PlanOptions.experiments` entry that restores the leftover before #953 (research: the arena's paired runs). */
export const LEGACY_LEFTOVER = 'legacy-leftover';

/** `PlanOptions.experiments` entry that restores #953's neutral-only sure captures (research: the arena's paired runs). */
export const LEGACY_SURE_ENEMIES = 'legacy-sure-enemies';

/** #953 follow-up: an opponent's territory beside mine on at most this many armies is a sure-capture candidate. */
export const SURE_ENEMY_MAX_ARMIES = 1;

/** Whether #953's sure captures may take an opponent's thin territory on this plan. */
export const sureEnemiesOn = (pc: Pick<PlanCtx, 'opts'>): boolean =>
  pc.opts.sureEnemies !== false && pc.opts.experiments?.includes(LEGACY_SURE_ENEMIES) !== true;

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
  caps: Pick<Captures, 'tryExpand' | 'snapshot' | 'stopped' | 'notCompleted' | 'worstCase'>,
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
  const neutrals = [...targets.values()]
    .filter((tg) => {
      const st = state.get(tg.id);
      if (st?.owner.kind !== 'neutral' || st.armies === null || captured.has(tg.id) || ps.spared.has(tg.id)) return false;
      if (tgt.negativeMember.has(tg.id) || chanceOf(tg.cost, defenceAt(tg.id)) < 1) return false;
      return tg.sources.some((x) => mineSet.has(x) && !skip.has(x));
    })
    .map((tg): Candidate => ({ tg, progress: progress(tg.id), breaks: [] }));
  const pool = [...neutrals, ...thinEnemies(pc, ps, threats, tgt, skip)];
  // #969: a capture breaking no bonus and in no bonus worth completing (a step into one too costly to finish is no
  // progress here) that an enemy stack beside it can take back next turn ranks last.
  const sized = new Map(pool.map((c) => [c.tg.id, c.tg.cost]));
  const exposed = exposedPlain(
    pc,
    ps,
    threats,
    tgt,
    pool.filter((c) => !c.breaks.length).map((c) => c.tg.id),
    (t) => sized.get(t)! - Math.round((defenceAt(t) * pc.rates.defensiveKillRate) / 100),
  );
  const rankOf = (c: Candidate) => (c.breaks.length ? 0 : c.progress ? 1 : 2);
  const key = (a: Candidate, b: Candidate) =>
    Number(b.enemy !== undefined) - Number(a.enemy !== undefined) || a.tg.cost - b.tg.cost || a.tg.id - b.tg.id;
  // The leftover's expansion stack follows the order without the exposure key (rideFirst).
  keepRide(ps, RIDE_SURE, [...pool].sort((a, b) => rankOf(a) - rankOf(b) || key(a, b)).map((c) => c.tg.id), exposed);
  for (const t of exposed) ps.exposedRanked.add(t);
  const candidates = pool
    .filter((c) => !(exposedSkip(pc) && exposed.has(c.tg.id)))
    .map((c) => ({ ...c, rank: exposed.has(c.tg.id) ? 3 : rankOf(c) }))
    .sort((a, b) => a.rank - b.rank || key(a, b));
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
    for (const { tg, progress: p, enemy, breaks } of candidates) {
      const t = tg.id;
      if (captured.has(t)) continue;
      // #978: an earlier plan of this turn found it retaken for free (a no-progress step lost next turn for sure).
      if (freeSkipped(tgt, ps.rationale, t)) continue;
      const gain = gainWith([t]);
      if (gain < 0) continue;
      // Pass 3's own test, or a cheap step into a positive bonus (it loses at most PLAIN_EXPANSION_LOSS): a bonus too
      // costly to finish still gets the step the leftover pays for, never a costly one. An opponent's thin territory
      // is sized to land whatever its owner deploys there: it needs neither.
      if (enemy === undefined) {
        const plain = plainEligible(pc, tgt, t, false) && !plainEconomy(pc, tgt, t, gain);
        if (!plain && !(p && straightKills(defenceAt(t), pc.rates.defensiveKillRate) <= PLAIN_EXPANSION_LOSS)) continue;
      }
      const bonus = p
        ? (bonusesWith.get(t) ?? [])
            .filter((id) => g.bonusById.get(id)!.value > 0)
            .map((id) => `${pc.bonusName(id)} (+${g.bonusById.get(id)!.value})`)
            .join(', ')
        : '';
      const step = bonus ? `: a step into bonus ${bonus}` : '';
      const reason =
        enemy === undefined
          ? `a sure capture the leftover pays for before it idles (#953)${step}`
          : `a sure capture the leftover pays for before it idles: player ${enemy.player} left it on ${enemy.defenders}, sized to land even if ${enemy.gather ? `its stacks beside it move ${enemy.gather} in and ` : ''}it deploys its ~${enemy.extra - enemy.gather} there first${
              breaks.length ? `, and it breaks player ${enemy.player}'s bonus ${breaks.map((id) => `${pc.bonusName(id)} (+${g.bonusById.get(id)!.value})`).join(', ')}` : ''
            } (#953)${step}`;
      const restore = caps.snapshot();
      const stops = caps.stopped.length;
      const refusedBefore = new Set(caps.notCompleted.keys());
      /** A refused try leaves no line (as rule 5b): rule 4e or the frontier report already says why. */
      const undo = () => {
        restore();
        caps.stopped.length = stops;
        for (const id of [...caps.notCompleted.keys()]) if (!refusedBefore.has(id)) caps.notCompleted.delete(id);
      };
      // An opponent's thin territory is a target only while it is tried, at its sure size (its owner's deploy there first).
      const before = targets.get(t);
      if (enemy !== undefined) {
        targets.set(t, tg);
        caps.worstCase.set(t, enemy.defenders + enemy.extra);
      }
      ps.sureTarget = { t, not };
      const ok = caps.tryExpand(t, reason);
      ps.sureTarget = undefined;
      if (!ok || !sure(t)) {
        undo();
        if (enemy !== undefined) {
          caps.worstCase.delete(t);
          if (before) targets.set(t, before);
          else targets.delete(t);
        }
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

interface ThinEnemy {
  player: number;
  /** The armies there now. */
  defenders: number;
  /** What its owner may add there before my attack lands: `gather`, plus its whole deploy or (a free-for-all) its share. */
  extra: number;
  /** What its stacks beside it may move in first (#593's bait). */
  gather: number;
}

interface Candidate {
  tg: Targets['targets'] extends Map<number, infer T> ? T : never;
  progress: boolean;
  /** The owner's positive bonuses, held in full, that the capture breaks. */
  breaks: number[];
  enemy?: ThinEnemy;
}

/**
 * #953 follow-up (#966 review): an opponent's territory beside mine on at most SURE_ENEMY_MAX_ARMIES armies, with no
 * special unit, is a sure capture when sized for its owner's deploy there first: its whole deploy (#120's worst case)
 * in a 1v1 or a team game, where one opponent can put all of it on the territory struck (as #829 sizes a sure strike),
 * and in a free-for-all its share over its territories beside mine (#773/#774's model: it deploys once). Never a
 * teammate's, a truce's covered or an avoided territory (T1, #375), a member of a negative bonus or of one #298 dropped,
 * a second front in an FFA (rule 0p.2: its owner cannot attack me now, the capture breaks none of its bonuses and it is
 * not the clear leader), or one whose armies or owner the board hides. Bonus progress and a broken
 * bonus are counted for the ranking. Its cost is the sure size, at which it must win with chance 1; a territory my attacks failed on while its owner
 * reinforced it (#240) is never sized below #240's sure size.
 */
function thinEnemies(pc: PlanCtx, ps: PlanState, threats: Threats, tgt: Targets, skip: ReadonlySet<number>): Candidate[] {
  // Only under `balanced`: no other goal attacks a player's territory outside a rule that calls for it. With the FFA
  // army lead's lever on, its lead strikes (#167/#774, after the leftover) take these at their own size.
  if (!sureEnemiesOn(pc) || !pc.balanced || pc.leadLever) return [];
  const { g, territories: state, mineSet, foe, allies, commanderOn, unitsAt, uncounted, costAt, chanceOf, defenceAt, bonusTs, bonusesWith, guard } = pc;
  const { captured } = ps;
  const ffa = pc.profile.format === 'ffa';
  const fronts = new Map<number, number>();
  const frontsOf = (owner: number) => {
    if (!fronts.has(owner)) {
      let k = 0;
      for (const [id, st] of state)
        if (st.owner.kind === 'player' && st.owner.playerId === owner && neighborsOf(g, id).some((n) => mineSet.has(n))) k++;
      fronts.set(owner, Math.max(1, k));
    }
    return fronts.get(owner)!;
  };
  /**
   * Rule 0p.2 (no second front in an FFA): player `p` can attack me now — its stacks beside a territory of mine plus
   * max(its deploy, its fastest growth there) take it (rule 4e's test, plan/stand-still.ts).
   */
  const reaches = (p: number) =>
    [...mineSet].some((x) => {
      let movable = 0;
      let growth = 0;
      let next = false;
      for (const n of neighborsOf(g, x)) {
        const st = state.get(n);
        if (st?.owner.kind !== 'player' || st.owner.playerId !== p || st.armies === null) continue;
        next = true;
        movable += Math.max(0, st.armies - guard) + unitsAt(n);
        growth = Math.max(growth, threats.growthOf.get(n)?.growth ?? 0);
      }
      const take = pc.toTake(defenceAt(x));
      return next && take !== null && take <= movable + Math.max(pc.deployOf(p), growth);
    });
  const ffaFronts = ffa && pc.profile.opponents >= 2;
  const out: Candidate[] = [];
  for (const [t, st] of [...state].sort((a, b) => a[0] - b[0])) {
    if (st.owner.kind !== 'player' || st.armies === null || st.armies > SURE_ENEMY_MAX_ARMIES) continue;
    const player = st.owner.playerId;
    if (!foe(player) || allies.has(player) || captured.has(t) || ps.spared.has(t)) continue;
    if (st.specialUnits?.length || commanderOn(t) || uncounted(t) || pc.truce.noTarget(t)) continue;
    // #298: never a member of a bonus dropped after its all-in failed.
    // #203: a lead step is the lead lever's own, at its own size.
    if (tgt.negativeMember.has(t) || tgt.droppedMembers.has(t) || tgt.leadSteps.has(t)) continue;
    const sources = neighborsOf(g, t).filter((x) => mineSet.has(x));
    if (!sources.some((x) => !skip.has(x))) continue;
    // #593 bait: its owner's stacks beside it may move in before my attack lands (each less its guard); a neighbour
    // whose owner or armies the board hides may hold one (#829 item 7): then it is no sure capture.
    const near = neighborsOf(g, t).filter((n) => !mineSet.has(n));
    const hidden = (n: number) => {
      const x = state.get(n);
      return !x || x.owner.kind === 'unknown' || x.armies === null;
    };
    if (near.some(hidden)) continue;
    const gather = near.reduce((sum, n) => {
      const x = state.get(n)!;
      return x.owner.kind === 'player' && x.owner.playerId === player ? sum + Math.max(0, x.armies! - guard) : sum;
    }, 0);
    const defenders = defenceAt(t);
    const full = threats.reinforcementAt(t);
    // #240: never below the size a territory my attacks failed on while its owner reinforced it is sent at.
    const rep = tgt.repulsed.get(t);
    const extra = Math.max(gather + (ffa ? Math.ceil(full / frontsOf(player)) : full), rep ? rep.defenders + rep.extra - defenders : 0);
    const cost = costAt(t, defenders + extra);
    if (cost === null || chanceOf(cost, defenders + extra) < 1) continue;
    const ids = bonusesWith.get(t) ?? [];
    const positive = ids.filter((id) => g.bonusById.get(id)!.value > 0);
    const breaks = positive.filter((id) =>
      bonusTs.get(id)!.every((x) => {
        const o = state.get(x)?.owner;
        return o?.kind === 'player' && o.playerId === player;
      }),
    );
    // Rule 0p.2: no second front against a player that cannot attack me now, unless the capture breaks its bonus or it
    // is the clear leader.
    if (ffaFronts && !breaks.length && player !== pc.clearLeader && !reaches(player)) continue;
    // A positive bonus it is in is one I do not hold in full (it is not mine): any is progress.
    out.push({ tg: { id: t, cost, enemy: true, sources }, progress: positive.length > 0, breaks, enemy: { player, defenders: st.armies, extra, gather } });
  }
  return out;
}
