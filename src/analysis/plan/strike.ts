// The strikes of a planning pass (#133): finishing off or pressuring an opponent (rule 1e, #45),
// striking an enemy commander (rule 1s, #61) and the borders those relieve, a guard-off break
// (#165), the 1v1 strike stack (rule 0p.3c, #72, #102, #120) and the FFA lead strikes (#167).
// planPass runs them where they ran before: the commander strikes and finishing off right after
// the capture passes are defined, the strike stack's choice before the leftover deploy and its
// attacks after it, the lead strikes after No-Split's whole-stack orders.
import { COMMANDER_STRENGTH, straightKills } from '../combat.js';
import { neighborsOf } from '../graph.js';
import { guardOffExposure } from '../guard-off.js';
import {
  captureCost,
  CONCEDE_FACTOR,
  guaranteedFallsReaching,

  SECOND_FRONT_LEAD,



} from './shared.js';
import type { Captures } from './captures.js';
import type { Holds } from './holds.js';
import type { DeployBook } from './orders.js';
import type { PlanCtx, PlanState } from './state.js';
import { leadShareText, unshared, type Targets } from './targets.js';
import type { Threats } from './threats.js';
import { commanderStaysLine, commanderTransit } from './commander.js';
import { byNum, } from './util.js';


/** The strike stack rule 0p.3c built this turn (#72), and the leftover it got. */
export interface StrikeStack {
  id: number;
  player: number;
  income: number;
  source: string;
  deployed: number;
  /** #421: who the stack faces and why, when not the strongest opponent or the siege target. */
  facing?: string;
}

export { STOCKPILE_LEAD, STOCKPILE_TURNS } from './stockpile.js';

/** Who a strike stack faces, for the rationale: the siege target, a stockpile's (#421) or the strongest opponent. */
export function stackFacing(pc: PlanCtx, s: Pick<StrikeStack, 'player' | 'facing'>) {
  return pc.siege?.target === s.player ? 'the siege target' : (s.facing ?? 'the strongest opponent');
}

export type Strikes = ReturnType<typeof strikesPhase>;

/** The graded sizings' cap on combinations (#1048: 1024 made the search 60-90% of a late foggy plan). */
export const GRADED_SIZINGS_LIMIT = 256;
/** Full-or-skip keeps the cap it always had (review of #1061): a finish-off on 9 or 10 targets may still leave one out. */
export const FULL_OR_SKIP_LIMIT = 1024;

/**
 * How many sizings each of `targets` pressured targets gets in the finish-off search, its reachable deploy share
 * `deployP` + 2 at most: shares evenly spaced down to 0 plus not attacking it (2 = full or skip, 1 = full only).
 * Graded levels (3 or more) while their combinations stay within {@link GRADED_SIZINGS_LIMIT}; full-or-skip within
 * {@link FULL_OR_SKIP_LIMIT}; else full only. Pure.
 */
export function sizingLevels(deployP: number, targets: number): number {
  let levels = deployP + 2;
  while (levels > 2 && levels ** targets > GRADED_SIZINGS_LIMIT) levels--;
  if (levels === 2 && 2 ** targets > FULL_OR_SKIP_LIMIT) levels = 1;
  return levels;
}

/**
 * The strikes that run before triage, in the order planPass ran them: rule 1e's finishing off is
 * defined, the commander strikes (rule 1s) are made, then finishing off and pressure (rule 1e),
 * the strikes not made are warned about, the relieved borders re-judged and triaged, and the
 * guard-off breaks (#165) made.
 */
export function strikesPhase(pc: PlanCtx, ps: PlanState, book: DeployBook, threats: Threats, hd: Holds, tgt: Targets, cap: Captures) {
  const { finishOff } = finishOffHelper(pc, ps, book, threats, hd, tgt, cap);
  const { struck, unstruck } = commanderStrikes(pc, ps, book, threats, hd, tgt, cap);
  finishOffPass(pc, ps, book, threats, tgt, cap, finishOff, struck);
  relieveCaptured(pc, ps, threats, hd, unstruck, book);
  guardOffBreaks(pc, ps, book, hd, tgt);
  return { struck };
}

/** Rule 1e (#45): finishing off an opponent, defined before the commander strikes; run by finishOffPass. */
export function finishOffHelper(pc: PlanCtx, ps: PlanState, book: DeployBook, threats: Threats, hd: Holds, tgt: Targets, cap: Captures) {
  const {
    g, s, opts, income, foe, profile, marginFor, deployOf, paybackTurns, label, mine, mineSet, incomeGain, armiesOf,
    unitsAt, defenceAt, guard, bombOn, rates, noSplit, myCommanders,
  } = pc;
  const {
    warnings, rationale, deployed, avail, coverKeep, spared, captured, combined, moves, incoming, survivorsAt,
    captureOrder, staged,
  } = ps;
  const { guardAt, deploy, roomAt, valueOf, stakeAt } = book;
  const { ownedBy, ownerOf, fogAnywhere, deployReaching, holdArmies, bombSized, borderAt } = threats;
  const { stayAt } = hd;
  const { targets, frontierDelta, repulsed } = tgt;
  const { notCompleted, worstCase, finishedOff, tryCapture } = cap;
  // ---- 1e. finish off an opponent (#45) ----
  // Before any border is conceded: for each visible opponent whose every territory is
  // visible (none borders the fog) and borders mine — any such opponent, however strong,
  // fewest territories first — search the attack sizes on its territories against its best
  // response (its deploy estimate is one budget, spread to save as many as it can; see
  // `guaranteedFalls`). Kept when every territory falls (elimination), or when the falls it
  // cannot prevent leave it one territory or take at least half, no attacking border faces
  // a territory left unattacked, and every hold worth paying for against those is funded.
  // The opponents in view (ownedBy, fogEdge, inReach, the weak ones) are read with the threats
  // (plan/threats.ts, visibleOpponents): the holds ask who took a border from a weak opponent.
  /** The most defenders `armies` attackers take for certain (`captureCost` at chance 1). */
  const takesUpTo = (armies: number) => {
    let y = 0;
    while ((captureCost(y + 1, s) ?? Infinity) <= armies) y++;
    return y;
  };
  /** Everything a finish-off attempt may change, to restore it. */
  const checkpoint = (ts: readonly number[]) => ({
    budget: ps.budget,
    deployed: new Map(deployed),
    avail: new Map(avail),
    incoming: new Map(incoming),
    captured: new Set(captured),
    combined: new Set(combined),
    survivorsAt: new Map(survivorsAt),
    worstCase: new Map(worstCase),
    targets: new Map(ts.map((t) => [t, targets.get(t)] as const)),
    notCompleted: new Map(notCompleted),
    staged: new Map(staged),
    captureOrder: captureOrder.length,
    moves: moves.length,
    rationale: rationale.length,
    warnings: warnings.length,
  });
  const restore = (c: ReturnType<typeof checkpoint>) => {
    ps.budget = c.budget;
    deployed.clear();
    for (const [k, v] of c.deployed) deployed.set(k, v);
    for (const [k, v] of c.avail) avail.set(k, v);
    incoming.clear();
    for (const [k, v] of c.incoming) incoming.set(k, v);
    captured.clear();
    for (const t of c.captured) captured.add(t);
    combined.clear();
    for (const t of c.combined) combined.add(t);
    survivorsAt.clear();
    for (const [k, v] of c.survivorsAt) survivorsAt.set(k, v);
    worstCase.clear();
    for (const [k, v] of c.worstCase) worstCase.set(k, v);
    for (const [t, tg] of c.targets) {
      if (tg) targets.set(t, tg);
      else targets.delete(t);
    }
    notCompleted.clear();
    for (const [k, v] of c.notCompleted) notCompleted.set(k, v);
    staged.clear();
    for (const [k, v] of c.staged) staged.set(k, v);
    captureOrder.length = c.captureOrder;
    moves.length = c.moves;
    rationale.length = c.rationale;
    warnings.length = c.warnings;
  };
  /** One sizing of the attacks: per target, the share of the deploy it is sized for, or SKIP. */
  const SKIP = -1;
  interface Attempt {
    sizes: number[];
    attacked: number[];
    /** Deploys player `p` must place on each attacked target to save it. */
    saveCost: number[];
    falls: number;
    all: boolean;
    armies: number;
    deploys: number;
    /** Success before the hold checks: eliminates, or leaves it one territory, or takes half. */
    enough: boolean;
    freed: boolean;
    unfunded: boolean;
    left: number[];
  }
  /**
   * Positive when `a` beats `b`: an elimination, then more sure falls, then fewer attacking
   * armies, then a dearer cheapest save (the opponent must commit more to save any one), then
   * fewer deploys. A tie keeps the first found (shares are tried from the full deploy down,
   * lowest territory id first), so the plan is deterministic.
   */
  const better = (a: Attempt, b: Attempt) =>
    Number(a.all) - Number(b.all) ||
    a.falls - b.falls ||
    b.armies - a.armies ||
    Math.min(...a.saveCost) - Math.min(...b.saveCost) ||
    b.deploys - a.deploys;
  /**
   * Plan the captures of player `p`'s territories against its best response. Committed
   * (true) when it eliminates `p`, or cuts it to one territory or takes at least half of it
   * with no attacking border facing what is left unattacked and every hold worth paying for
   * against that funded; otherwise rolled back. `probe`: always rolled back, true when an
   * elimination is affordable.
   */
  const finishOff = (p: number, probe: boolean, fogged: readonly number[] = []): boolean => {
    const ts = ownedBy.get(p)!;
    /** Next to the fog (#60): only taking every visible territory for sure counts, as pressure. */
    const pressure = fogged.length > 0;
    /** Its estimated deploy; under pressure, sized for with a margin over it (#60). */
    const estimateP = deployOf(p);
    const marginP = pressure ? marginFor(estimateP) : 0;
    const deployP = estimateP + marginP;
    const deployText = marginP ? `~${estimateP} deploy plus a margin of ${marginP}` : `~${deployP} deploy`;
    /**
     * #179: what it may deploy on `t` — under Local Deployment its bonus pools pay only into their
     * own territories (`deployReaching`), so a territory outside them faces less; else all of it.
     */
    const reachOn = new Map(ts.map((t) => [t, Math.min(deployP, deployReaching(p, [t]) + marginP)] as const));
    const reachText = (t: number) =>
      reachOn.get(t)! < deployP ? `the ~${reachOn.get(t)!} of its deploy that can reach it (Local Deployment)` : `its full ${deployText}`;
    const start = checkpoint(ts);
    if (ts.some((t) => captureCost(defenceAt(t), s) === null)) return false;
    /** My territories beside any of `ts`, in `mine`'s order: the only ones an attempt's leftover targets can face. */
    const besideTs = mine.filter((x) => neighborsOf(g, x).some((n) => ts.includes(n)));
    /**
     * Reserve the holds for an attempt that leaves `stay` unattacked. Holds against other
     * players (and against `stay`) worth paying for (rule 1a's CONCEDE_FACTOR test) come
     * first. A source keeps what holds it there. On a border that attacks nothing, each such
     * hold — best worth per army first, and only if it fits what is left — is deployed there
     * while the captures are sized, so neither the captures nor a Local Deployment pool can
     * spend that room; one that does not fit is left to triage.
     */
    const reserve = (stay: ReadonlySet<number>, cover = false) => {
      const tried = ts.filter((t) => !stay.has(t));
      const sources = new Set(tried.flatMap((t) => neighborsOf(g, t).filter((n) => mineSet.has(n))));
      const keepAt = new Map<number, number>();
      const elsewhere: { x: number; cost: number; worth: number }[] = [];
      /** A hold's cost on my `x` against the threats left once `gone` fall, or null when not worth paying. */
      const holdCostAt = (x: number, gone: (n: number) => boolean) => {
        const rest = borderAt(x, gone);
        if (!rest) return null;
        // Armies that must stay: the hold less what my special units there fight as.
        const need = Math.max(0, holdArmies(rest.threat) - unitsAt(x));
        const cost = Math.max(0, need - armiesOf(x));
        const worth = valueOf(x) + (armiesOf(x) + stakeAt(x)) / paybackTurns;
        // My commander's border is always worth holding (rule 1k).
        return cost > CONCEDE_FACTOR * worth && !myCommanders.has(x) ? null : { need, cost, worth };
      };
      for (const x of mine) {
        const h = holdCostAt(x, (n) => ownerOf(n) === p && !stay.has(n));
        if (!h) continue;
        const { need, cost, worth } = h;
        if (sources.has(x)) {
          // No-Split (#124): nothing is kept back, the whole stack moves; a source that must hold
          // against what is left issues no order instead (tryCapture asks `mustHold`).
          if (noSplit) continue;
          const keep = Math.max(0, need - guardAt(x));
          keepAt.set(x, keep);
          avail.set(x, avail.get(x)! - keep);
        } else if (cost > 0) elsewhere.push({ x, cost, worth });
      }
      /** The holds reserved, by border. */
      const funded = new Map<number, number>();
      elsewhere.sort((a, b) => b.worth / b.cost - a.worth / a.cost || a.cost - b.cost || a.x - b.x);
      for (const h of elsewhere) {
        if (h.cost > roomAt(h.x)) continue;
        deploy(h.x, h.cost);
        funded.set(h.x, h.cost);
      }
      // #179: cover its exits onto my land. Unless I move first, its stacks may attack before my
      // attacks land, so each of my territories next to it holds against its stacks there plus the
      // deploy that can reach them: a source keeps that (and what the attack would lose defending,
      // so the attack still goes out whole), a border that attacks nothing is deployed to. These
      // stay after the commit (the territory is locked), unlike the holds above.
      const covers = new Set<number>();
      /** What each covered territory keeps, in `avail` terms. */
      const coverAt = new Map<number, number>();
      let uncoverable = false;
      if (cover)
        for (const x of mine) {
          const adj = ts.filter((t) => neighborsOf(g, x).includes(t));
          if (!adj.length) continue;
          const threat = deployReaching(p, adj) + adj.reduce((n, t) => n + Math.max(0, armiesOf(t) - guard) + unitsAt(t), 0);
          // #163: held as if a Bomb halved it first, as every other hold is.
          const need = Math.max(0, holdArmies(bombSized(x, threat)) - unitsAt(x));
          covers.add(x);
          coverAt.set(x, Math.max(0, need - guardAt(x)));
          if (sources.has(x)) {
            if (noSplit) {
              uncoverable = true;
              break;
            }
            const keep = Math.max(need - guardAt(x), straightKills(threat, rates.offensiveKillRate));
            // It keeps the loss buffer too through the later passes, not only the hold.
            coverAt.set(x, keep);
            const extra = keep - (keepAt.get(x) ?? 0);
            if (extra > 0) {
              keepAt.set(x, keep);
              avail.set(x, avail.get(x)! - extra);
            }
          } else {
            const cost = Math.max(0, need - armiesOf(x)) - (funded.get(x) ?? 0);
            if (cost > roomAt(x)) {
              uncoverable = true;
              break;
            }
            if (cost > 0) {
              deploy(x, cost);
              funded.set(x, (funded.get(x) ?? 0) + cost);
            }
          }
        }
      const reserved = checkpoint(ts);
      const fullReason = (t: number) => `takes player ${p}'s territory, sized for ${reachText(t)} landing there`;
      /**
       * #240 review: a territory my attacks failed on repeatedly, its owner reinforcing it, is
       * attacked only at its sure size (its defenders plus `repulsed`'s deploy, when that is more
       * than this pass's own reach), never pressed with a share of the deploy.
       */
      const sureShare = (t: number) => Math.max(reachOn.get(t)!, repulsed.get(t)?.extra ?? 0);
      const reasonFor = (t: number, e: number) =>
        e > reachOn.get(t)!
          ? `takes player ${p}'s territory, sized for its ~${e} deploy there (my attacks on it failed before, its owner reinforcing it: #240)`
          : e >= reachOn.get(t)!
            ? fullReason(t)
            : `presses player ${p}: sized for ${e} of its ~${reachOn.get(t)!} deploy landing there`;
      /** Size and plan the attacks for `sizes` (from `reserved`), and judge the result. */
      const attempt = (sizes: number[]): Attempt => {
        tried.forEach((t, i) => {
          const e = sizes[i]!;
          if (e === SKIP) return;
          worstCase.set(t, defenceAt(t) + e);
          targets.set(t, {
            id: t,
            cost: captureCost(defenceAt(t) + e, s)!,
            enemy: true,
            sources: neighborsOf(g, t).filter((n) => mineSet.has(n)),
          });
        });
        const order = tried
          .map((t, i) => ({ t, e: sizes[i]! }))
          .filter((x) => x.e !== SKIP)
          .sort((a, b) => targets.get(a.t)!.cost - targets.get(b.t)!.cost || a.t - b.t);
        // No-Split (#124): a source must hold only against what stays; each target sized for the
        // full deploy is taken for sure, so it threatens nothing once attacked.
        const sure = new Set(order.filter((x) => x.e >= reachOn.get(x.t)!).map((x) => x.t));
        ps.assumeGone = (n) => sure.has(n);
        const attacked = order
          .filter(({ t, e }) =>
            tryCapture(t, reasonFor(t, e)),
          )
          .map((x) => x.t)
          .sort(byNum);
        ps.assumeGone = () => false;
        const ours = moves.slice(reserved.moves).filter((m) => m.kind === 'attack');
        // #179: a covered territory that attacks nothing gets the deploys its kept hold still lacks.
        let uncovered = false;
        for (const x of [...covers].sort(byNum)) {
          const short = -avail.get(x)!;
          if (short <= 0 || ours.some((m) => m.from === x)) continue;
          if (short > roomAt(x)) uncovered = true;
          else deploy(x, short);
        }
        const saveCost = attacked.map((t) => {
          const at = ours.filter((m) => m.to === t);
          const finisher = at[at.length - 1]!;
          const kills = at
            .slice(0, -1)
            .reduce((n, m) => n + straightKills(m.armies, rates.offensiveKillRate), 0);
          return Math.max(0, kills + takesUpTo(finisher.armies) - defenceAt(t) + 1);
        });
        const falls = guaranteedFallsReaching(
          saveCost,
          attacked.map((t) => reachOn.get(t)!),
          deployP,
        );
        const all = falls === ts.length;
        const left = ts.filter((t) => !attacked.includes(t));
        const attackers = new Set(ours.map((m) => m.from));
        const freed = [...attackers].every((x) => !neighborsOf(g, x).some((n) => left.includes(n)));
        // What stays unattacked: a border that attacks nothing but faces it must still have its
        // hold funded, or the captures cost a border worth holding.
        // (`left` is part of `ts`, so only `besideTs` can face it: every sizing asked all of my land before.)
        const unfunded = ours.length
          ? besideTs.some((x) => {
              if (attackers.has(x) || !neighborsOf(g, x).some((n) => left.includes(n))) return false;
              const h = holdCostAt(x, (n) => captured.has(n));
              return h !== null && h.cost > (funded.get(x) ?? 0);
            })
          : false;
        return {
          sizes,
          attacked,
          saveCost,
          falls,
          all,
          armies: ours.reduce((n, m) => n + m.armies, 0),
          deploys: reserved.budget - ps.budget,
          enough: falls > 0 && !uncovered && (all || ts.length - falls <= 1 || falls * 2 >= ts.length),
          freed,
          unfunded,
          left,
        };
      };
      // Every sizing, each target sized for 0..its full deploy share (or not attacked): exact
      // while there are few; otherwise evenly spaced shares, always including the full one.
      const levels = sizingLevels(deployP, tried.length);
      /** Each target's sizings: its reachable deploy (#179) evenly spaced down to 0, or not attacked. */
      const sharesOf = tried.map((t) => {
        // B2 T1: a territory a truce covers is never attacked, so it is never sized either.
        if (pc.truce.noTarget(t)) return [SKIP];
        const r = reachOn.get(t)!;
        // #240 review: a repulsed territory at its sure size, or (as any target may be) not attacked.
        if (repulsed.has(t)) return levels >= 2 ? [sureShare(t), SKIP] : [sureShare(t)];
        const spaced = Array.from({ length: Math.max(1, levels - 1) }, (_, i) =>
          Math.round(r - (i * r) / Math.max(1, levels - 2)),
        );
        return levels >= 2 ? [...new Set(spaced), SKIP] : [r];
      });
      /** Every sizing tried; the state is left as reserved. */
      const search = () => {
        let best: Attempt | null = null;
        let bestUnfunded: Attempt | null = null;
        let canEliminate = false;
        if (uncoverable) return { best, bestUnfunded, canEliminate };
        const sizes = tried.map(() => 0);
        // An attempt is `enough` only when at least `need` targets fall (or all, under pressure), and a target
        // falls only when attacked: sizings that attack fewer are never tried (nothing they could yield is used).
        const need = pressure ? ts.length : Math.max(1, Math.min(ts.length - 1, Math.ceil(ts.length / 2)));
        let attacking = 0;
        const visit = (i: number) => {
          if (attacking + tried.length - i < need) return;
          if (i === tried.length) {
            const a = attempt([...sizes]);
            restore(reserved);
            if (a.all) canEliminate = true;
            if (!a.enough || !a.freed || (pressure && !a.all)) return;
            if (a.unfunded) {
              if (!bestUnfunded || better(a, bestUnfunded) > 0) bestUnfunded = a;
            } else if (!best || better(a, best) > 0) best = a;
            return;
          }
          for (const e of sharesOf[i]!) {
            sizes[i] = e;
            if (e !== SKIP) attacking++;
            visit(i + 1);
            if (e !== SKIP) attacking--;
          }
        };
        if (tried.length) visit(0);
        return { best: best as Attempt | null, bestUnfunded: bestUnfunded as Attempt | null, canEliminate };
      };
      /** Plan `chosen`, then release the reservations: the triage (or the greedy step) deploys the holds. */
      const commit = (chosen: Attempt) => {
        attempt(chosen.sizes);
        // #179: a covered exit keeps its hold: every later keep honours it.
        for (const [x, k] of coverAt) coverKeep.set(x, Math.max(coverKeep.get(x) ?? 0, k));
        for (const [x, k] of keepAt) avail.set(x, avail.get(x)! + k);
        for (const [x, k] of funded) {
          if (covers.has(x)) continue;
          const d = deployed.get(x)! - k;
          if (d) deployed.set(x, d);
          else deployed.delete(x);
          avail.set(x, avail.get(x)! - k);
          ps.budget += k;
        }
      };
      return { search, commit, covers };
    };
    const found = reserve(new Set()).search();
    restore(start);
    if (probe) return found.canEliminate;
    let chosen = found.best;
    let stay: ReadonlySet<number> = new Set();
    /** #179: the elimination covers its exits onto my land (not known to move first). */
    let cover = false;
    if (chosen?.all && !pressure && opts.movesFirst !== true) {
      const c = reserve(new Set(), true).search();
      restore(start);
      if (c.best?.all) {
        chosen = c.best;
        cover = true;
      }
    }
    // A better attempt that left a hold facing what it left unattacked unfunded: once more,
    // with those holds reserved first and those territories left alone.
    const retry = found.bestUnfunded;
    if (!cover && retry && (!chosen || better(retry, chosen) > 0)) {
      const again = reserve(new Set(retry.left)).search();
      restore(start);
      if (again.best && (!chosen || better(again.best, chosen) > 0)) {
        chosen = again.best;
        stay = new Set(retry.left);
      }
    }
    if (!chosen) return false;
    const coverBefore = new Map(coverKeep);
    const committed = reserve(stay, cover);
    committed.commit(chosen);
    // #179: in an FFA, price the elimination before it stands: the players its land would make me
    // border, and the frontier cost before and after (each border's hold need next turn, the
    // victim's threat gone). A buffer whose removal costs more than a turn of my income, and more
    // than the income its land adds pays back in PAYBACK_TURNS turns, is left standing.
    if (chosen.all && !pressure && profile.format === 'ffa' && profile.opponents >= 2) {
      const next = [...new Set(ts.flatMap((t) => neighborsOf(g, t)))].sort(byNum);
      const exposed = next.filter((n) => {
        const o = ownerOf(n);
        return o !== undefined && o !== p && foe(o) && !neighborsOf(g, n).some((x) => mineSet.has(x));
      });
      if (exposed.length) {
        const after = new Set([...mineSet, ...ts]);
        const delta = frontierDelta(mineSet, ts, (x) => (mineSet.has(x) ? stayAt(x) : (survivorsAt.get(x) ?? 0))).armies;
        const gain = Math.max(0, incomeGain(after));
        const limit = Math.max(paybackTurns * gain, income);
        const who = [...new Set(exposed.map((n) => ownerOf(n)!))].sort(byNum);
        const exposure = `taking ${ts.map(label).join(', ')} makes me border ${who
          .map((q) => `player ${q}'s ${exposed.filter((n) => ownerOf(n) === q).map(label).join(', ')}`)
          .join(' and ')}`;
        const shown = Math.round(delta);
        const cost = `the frontier's hold cost changes by ${shown >= 0 ? '+' : ''}${shown} armies (its own threat gone)`;
        if (delta > limit) {
          restore(start);
          coverKeep.clear();
          for (const [k, v] of coverBefore) coverKeep.set(k, v);
          for (const t of ts) spared.add(t);
          rationale.push(
            `Not finishing off player ${p} (#179): it is a buffer: ${exposure}, and ${cost}, more than a turn of my income (${income}) and more than the +${gain} its land adds pays back in ${paybackTurns} turns.`,
          );
          return false;
        }
        rationale.push(`Elimination price (#179): ${exposure}; ${cost}, within ${limit} (a turn of my income, or ${paybackTurns} turns of the +${gain} its land adds).`);
      }
    }
    const { attacked, falls, left } = chosen;
    const local = attacked.filter((t) => reachOn.get(t)! < deployP);
    /** How each attack is sized: for the full deploy, or (Local Deployment, #179) what can reach it. */
    const sizedFor = local.length ? `the part of its ${deployText} that can reach it (Local Deployment)` : `its full ${deployText}`;
    if (local.length)
      rationale.push(
        `Local Deployment (#179): player ${p}'s bonus pools pay only into their own territories, so ${local.map((t) => `${label(t)} can be reinforced with ~${reachOn.get(t)!}`).join(', ')} at most, and ${local.length === 1 ? 'its attack is' : 'their attacks are'} sized for that.`,
      );
    // The territories left unattacked stay ordinary (non-worst-case) targets.
    for (const t of left) {
      worstCase.delete(t);
      const tg = start.targets.get(t);
      if (tg) targets.set(t, tg);
      else targets.delete(t);
    }
    const names = attacked.map(label).join(', ');
    const rest = left.length
      ? `; ${left.map(label).join(', ')} stay${left.length === 1 ? 's' : ''} unattacked, and no attacking border faces ${left.length === 1 ? 'it' : 'them'}`
      : '';
    if (chosen.all && pressure) {
      const edge = fogged.map(label).join(', ');
      rationale.push(
        `Pressure player ${p}: take all ${ts.length} of its visible territories (${names}) this turn, each sized for ${sizedFor} landing there; it may hold more in the fog (next to ${edge}), so this is not an elimination.`,
      );
      warnings.push(
        `Pressuring player ${p} assumes it deploys at most ~${deployP} (its ~${estimateP} estimate ${marginP ? `plus a margin of ${marginP}` : 'with no margin: behind, attacks are sized at the minimum'}); more income than that (unseen bonuses, cards) could still save a territory.`,
        `player ${p} may hold more territories in the fog (next to ${edge}): taking its ${ts.length} visible territories is pressure, not an elimination.`,
      );
      return true;
    }
    if (chosen.all) {
      finishedOff.add(p);
      rationale.push(
        `Finish off player ${p}: attack all ${ts.length} of its territories (${names}) this turn, each sized for ${sizedFor} landing there, so it is eliminated ${fogAnywhere ? 'if it holds nothing in the fog, ' : ''}even if it reinforces; the borders facing it need no holding${cover ? ' once my attacks land' : ''}.`,
      );
      if (cover && committed.covers.size)
        rationale.push(
          `Cover player ${p}'s exits (#179): I am not known to move first, so its stacks may attack before my attacks land; ${[...committed.covers].sort(byNum).map(label).join(', ')} keep${committed.covers.size === 1 ? 's' : ''} what holds against its stacks next to ${committed.covers.size === 1 ? 'it' : 'them'} plus its deploy${bombOn ? ', as if halved by a Bomb first' : ''}, so it cannot break out onto my land.`,
        );
      warnings.push(
        `Eliminating player ${p} assumes it deploys at most ~${deployP} (its estimate); more income than that (unseen bonuses, cards) could still save one of its territories.`,
      );
      if (fogAnywhere)
        warnings.push(
          `player ${p} could still hold territories in the fog that border none of its visible ones: taking all ${ts.length} visible ones may not eliminate it.`,
        );
      return true;
    }
    const kept = ts.length - falls;
    const outcome = kept <= 1 ? 'cutting it to one territory' : `taking ${falls} of its ${ts.length}`;
    if (falls === attacked.length)
      rationale.push(
        `Pressure player ${p}: take ${falls} of its ${ts.length} territories (${names}) this turn, each sized for ${sizedFor} landing there, ${outcome}${rest}.`,
      );
    else {
      const saved = attacked.length - falls;
      rationale.push(
        `Pressure player ${p}: attack ${attacked.length === ts.length ? 'all' : attacked.length} ${attacked.length === ts.length ? `${ts.length} of its` : `of its ${ts.length}`} territories (${names}) this turn: its ~${deployP} deploy can save at most ${saved} of them, so at least ${falls} fall${falls === 1 ? 's' : ''}, ${outcome}${rest}.`,
      );
      warnings.push(
        `player ${p} chooses which of ${names} to save (up to ${saved}): what it deploys there survives my attack, next to the borders that attacked it.`,
      );
    }
    warnings.push(
      `Pressuring player ${p} assumes it deploys at most ~${deployP} (its estimate); more income than that (unseen bonuses, cards) could still save a territory.`,
    );
    return true;
  };
  return { finishOff };
}

/** Rule 1s (#61): strike each visible enemy commander next to me, before anything else spends the income. */
export function commanderStrikes(pc: PlanCtx, ps: PlanState, book: DeployBook, threats: Threats, hd: Holds, tgt: Targets, cap: Captures) {
  const {
    g, s, foe, profile, reserve, deployOf, territories: state, label, mineSet, armiesOf, unitsAt, uncounted, defenceAt,
    noSplit, myCommanders,
  } = pc;
  const { warnings, rationale, deployed, avail, captured } = ps;
  const { orderOf, describeOrder, local, roomAt, spareAt } = book;
  const { ownedBy, ownerOf, deployReaching, holdArmies, borderAt } = threats;
  const { stayAt, keepFor } = hd;
  const { targets } = tgt;
  const { mustHold, strikes, worstCase, tryCapture } = cap;
  // ---- 1s. strike an enemy commander (#61) ----
  // Killing a player's commander eliminates it, so a visible enemy commander next to a
  // territory I held at the start of the turn is attacked before anything else spends the
  // income (finishing off, pressure, holds, expansion), under every goal, sized for its
  // armies, the commander's COMMANDER_STRENGTH and its owner's full deploy estimate landing
  // there. Nothing is conceded yet, so a thin border next to it may strike. The owner's other
  // stacks still threaten this turn (attacks interleave). My commander's hold is reserved
  // first; each source keeps what holds it (`keepFor`; nothing when it cannot hold anyway,
  // unless it is my commander's).
  /** Players whose commander is struck this turn: finishing them off is moot. */
  const struck = new Set<number>();
  /** Strikes not made, warned about only when nothing else (finishing off) takes the territory. */
  const unstruck: { t: number; text: string }[] = [];
  for (const t of [...state.keys()].sort(byNum)) {
    const st = state.get(t)!;
    if (mineSet.has(t) || captured.has(t) || st.armies === null || st.owner.kind !== 'player' || !foe(st.owner.playerId) || uncounted(t)) continue;
    // B2 (T1): never a truce's covered territory.
    if (pc.truce.noTarget(t)) continue;
    if (!(st.specialUnits ?? []).some((u) => u.kind === 'commander' && foe(u.playerId))) continue;
    const adjacent = neighborsOf(g, t).filter((n) => mineSet.has(n));
    if (!adjacent.length) continue;
    const p = st.owner.playerId;
    // #179: under Local Deployment only what can reach the commander's territory (its pools pay elsewhere).
    const deployP = deployReaching(p, [t]);
    const pooled = deployP < deployOf(p);
    const defenders = defenceAt(t) + deployP;
    const cost = captureCost(defenders, s);
    const at = `Player ${p}'s commander on ${label(t)}`;
    const sizing = `its ${armiesOf(t)} armies + the commander's ${COMMANDER_STRENGTH} + ${pooled ? `the ~${deployP} deploy that can reach it (Local Deployment)` : `its owner's full ~${deployP} deploy`}`;
    if (cost === null) continue;
    // Only the struck territory stops threatening (once taken). war.app interleaves both
    // players' attacks, so the owner's other stacks still attack this turn: elimination
    // changes next turn's picture, not this one's.
    const gone = (x: number) => x === t;
    // My commander's must-hold reserve is funded first (rule 1k): what its territory needs
    // against every threat but the struck one; when that does not fit, all that may be
    // deployed there (rule 1k deploys it all there anyway). It is held as a deploy on my
    // commander's territory while the strike is tried, so under Local Deployment it is charged
    // to the pools that can reach it (`roomAt`/`spareAt` see it), not just taken off the budget.
    const held = new Map<number, number>();
    const hold = (on: boolean) => {
      for (const [c, n] of held) {
        const d = (deployed.get(c) ?? 0) + (on ? n : -n);
        if (d > 0) deployed.set(c, d);
        else deployed.delete(c);
        ps.budget += on ? -n : n;
      }
    };
    for (const c of [...myCommanders].sort(byNum)) {
      const b = borderAt(c, (x) => captured.has(x) || gone(x));
      const n = b ? Math.min(roomAt(c), Math.max(0, holdArmies(b.threat) - unitsAt(c) - stayAt(c))) : 0;
      if (n <= 0) continue;
      held.set(c, n);
      deployed.set(c, (deployed.get(c) ?? 0) + n);
      ps.budget -= n;
    }
    hold(false);
    const reserved = [...held.values()].reduce((a, n) => a + n, 0);
    // A source that issues no order yet (No-Split: it may already strike another commander)
    // may strike. Strikes run before triage and every other pass, so no source is conceded or
    // locked yet: those cannot hold a strike back.
    const blocked = (x: number) => orderOf(x) !== undefined;
    const order = adjacent
      .filter((x) => !blocked(x))
      .map((x) => ({ x, keep: keepFor(x, gone, ps.budget - reserved - reserve) }))
      .sort((a, b) => avail.get(b.x)! - b.keep - (avail.get(a.x)! - a.keep) || a.x - b.x);
    const prev = targets.get(t);
    targets.set(t, { id: t, cost, enemy: true, sources: adjacent });
    worstCase.set(t, defenders);
    strikes.add(t);
    const reason = `kills player ${p}'s commander, which eliminates it (sized for ${sizing})`;
    // Every source's most, with no keep and no reserve: what the strike could ever be sent.
    const most = new Map(order.map(({ x }) => [x, Math.max(0, avail.get(x)!) + Math.max(0, spareAt(x))]));
    hold(true);
    const done = order.some(({ x, keep }) => tryCapture(t, reason, { from: x, keep }));
    /** What may still be deployed on each source with the reserve held back (pools included). */
    const roomLeft = new Map(order.map(({ x }) => [x, Math.max(0, spareAt(x))]));
    hold(false);
    if (done) {
      struck.add(p);
      // #179: a commander kill turns its owner's land neutral where it stands: nothing comes to
      // me directly, and whoever borders it collects. Priced in an FFA, never gated.
      if (profile.format === 'ffa' && profile.opponents >= 2) {
        const land = (ownedBy.get(p) ?? []).filter((x) => x !== t);
        const by = new Map<number, number[]>();
        for (const x of land)
          for (const n of neighborsOf(g, x)) {
            const o = ownerOf(n);
            if (o === undefined || o === p || !foe(o)) continue;
            if (!(by.get(o) ?? []).includes(x)) by.set(o, [...(by.get(o) ?? []), x]);
          }
        const collectors = [...by].sort((a, b) => a[0] - b[0]).map(([q, xs]) => `player ${q} borders ${[...xs].sort(byNum).map(label).join(', ')}`);
        if (land.length)
          rationale.push(
            `Commander kill (#179): player ${p}'s land turns neutral where it stands; ${collectors.length ? collectors.join(', ') : 'no other player in view borders it'}, so ${collectors.length ? 'they may collect it' : 'it is mine to take'} (struck all the same: it removes a player).`,
          );
      }
      warnings.push(
        `Killing player ${p}'s commander on ${label(t)} assumes it deploys at most ~${deployP} (its estimate); more than that (unseen bonuses, cards) could save it.`,
      );
      continue;
    }
    strikes.delete(t);
    worstCase.delete(t);
    if (prev) targets.set(t, prev);
    else targets.delete(t);
    // Say what actually held it back, so a manual strike can be judged; said only if finishing
    // off does not take it. A keep is named only for a source that could send enough without
    // it and the reserve; the reserve only when it binds (a source could send enough, keep
    // kept, but for it, or dropping that keep alone would not do). With no source able to
    // send enough at all, the strike is unaffordable.
    const could = order.filter(({ x }) => most.get(x)! >= cost);
    /** What `x` could send with no keep but the reserve held back (a guard owed is paid first). */
    const unkept = (x: number) => Math.max(0, avail.get(x)! + roomLeft.get(x)!);
    const limits = [
      ...adjacent.filter(blocked).map((x) => `No-Split: ${label(x)} already ${describeOrder(orderOf(x)!)}`),
      // The reserve only where it binds: a source could send enough, keep kept, but for it; or
      // dropping the keep alone would not do either (both stand in the way).
      ...(reserved && could.some(({ x, keep }) => most.get(x)! - keep >= cost || unkept(x) < cost)
        ? [`${reserved} of the income is held back for my commander's territory`]
        : []),
      ...could
        .filter(({ keep }) => !noSplit && keep > 0)
        .map(({ x, keep }) => `${label(x)} keeps ${keep} to hold ${myCommanders.has(x) ? 'my commander' : 'its other borders'}`),
      // No-Split (#124): the whole stack would go, so a source that must hold sends nothing.
      ...could.flatMap(({ x }) => {
        const h = mustHold(x, t, most.get(x)!);
        return h ? [`No-Split: ${label(x)} must hold its border and would send its whole stack`] : [];
      }),
      ...(order.length && !could.length
        ? [`unaffordable: at most ${Math.max(...most.values())} attackers from any one territory (every movable army and every deploy)`]
        : []),
    ];
    // Nothing above binds, yet no source could: name what each could actually send (under
    // Local Deployment, its pool room is what stops it).
    if (!limits.length)
      for (const { x } of could)
        limits.push(
          `${label(x)} can send at most ${unkept(x)}${local ? ` (Local Deployment: only ${roomLeft.get(x)} may be deployed there)` : ''}`,
        );
    // #274 review 2: under No-Split my commander's walk is its territory's one order; a kill that
    // territory alone could make is named, never silently dropped (a 1v1 ends with it).
    const walk = adjacent.find((x) => x === pc.commanderAt?.retreat?.from && orderOf(x)?.commander === true);
    if (walk !== undefined && !could.length && Math.max(0, avail.get(walk)!) + Math.max(0, spareAt(walk)) >= cost) {
      unstruck.push({
        t,
        text: `${at} is in reach: ${label(walk)} could send the ${cost} attackers killing it needs (${sizing}), but under No-Split my commander's walk is ${label(walk)}'s one order (#274): not attacked. ${
          profile.format === '1v1' ? 'Killing it ends the game (a 1v1)' : `Killing it eliminates player ${p}`
        }: to strike instead, send ${label(walk)} → ${label(t)} by hand, and my commander stays on ${label(walk)}.`,
      });
      continue;
    }
    unstruck.push({
      t,
      text: `${at} is in reach, but killing it needs ${cost} attackers (${sizing}), more than my territories next to it can send this turn${limits.length ? ` (${limits.join('; ')})` : ''}: not attacked.`,
    });
  }
  return { struck, unstruck };
}

/** Rule 1e (#45, #60, #201): finish off or pressure each opponent in reach, fewest territories first. */
export function finishOffPass(
  pc: PlanCtx,
  ps: PlanState,
  book: DeployBook,
  threats: Threats,
  tgt: Targets,
  cap: Captures,
  finishOff: (p: number, probe: boolean, fogged?: readonly number[]) => boolean,
  struck: ReadonlySet<number>,
) {
  const {
    g, me, s, income, profile, auto, pressureFactor, marginFor, guarded, deployOf, label, mineSet, armiesOf, uncounted,
    noSplit,
  } = pc;
  const { warnings, rationale, locked, spared, unabsorbed, absorbLines } = ps;
  const { orderOf } = book;
  const { ownedBy, fogEdge, inReach } = threats;
  const { movableFor } = cap;
  const { targets } = tgt;
  if (guarded) {
    const candidates = [...ownedBy.keys()]
      .filter((p) => inReach(p) && !struck.has(p) && !ownedBy.get(p)!.some(uncounted))
      .sort(
        (a, b) =>
          ownedBy.get(a)!.length - ownedBy.get(b)!.length ||
          ownedBy.get(a)!.reduce((n, t) => n + armiesOf(t), 0) - ownedBy.get(b)!.reduce((n, t) => n + armiesOf(t), 0) ||
          a - b,
      );
    // A typical expansion capture: the median cost of the visible neutrals next to me.
    const neutralCosts = [...targets.values()].filter((tg) => !tg.enemy).map((tg) => tg.cost).sort(byNum);
    const expansionCost = neutralCosts.length ? neutralCosts[(neutralCosts.length - 1) >> 1]! : null;
    /**
     * Each of `p`'s visible territories, sized for its full deploy plus the pressure margin,
     * costs at most PRESSURE_FACTOR typical expansions (AHEAD_PRESSURE_FACTOR ahead in a 1v1 under
     * the profile, rule 0p.3; with no visible neutral next to me,
     * nothing to compare with: no limit). All or nothing.
     */
    /**
     * #201 (adapting, an FFA with two or more opponents, a leader on strength that is not me):
     * finishing off or pressing a player smaller than me, not the leader, absorbs its income — worth
     * it only when its income added to mine matches the leader's; else the armies are better spent
     * with the others against the leader. A rationale line says which.
     */
    const absorbs = (p: number): boolean => {
      const r = profile.ranking;
      if (!auto || profile.format !== 'ffa' || profile.opponents < 2 || !r || r.commonThreat === null || p === r.commonThreat) return true;
      const row = (q: number) => r.players.find((x) => x.playerId === q);
      const mineRow = row(me);
      const theirs = row(p);
      const lead = row(r.commonThreat);
      if (!mineRow || !theirs || !lead || theirs.strength >= mineRow.strength) return true;
      const with_ = income + theirs.income;
      if (with_ >= lead.income) {
        // Said once, and kept only when an attack on player `p` is made (checked once the orders are final).
        if (!absorbLines.has(p)) {
          const line = `Absorb player ${p} (#201): its ~${theirs.income} income brings mine from ${income} to ${with_}, matching leader player ${lead.playerId}'s ~${lead.income}.`;
          absorbLines.set(p, line);
          rationale.push(line);
        }
        return true;
      }
      unabsorbed.add(p);
      for (const t of ownedBy.get(p) ?? []) spared.add(t);
      rationale.push(
        `Not finishing off player ${p} (#201): player ${lead.playerId} leads the free-for-all on ~${lead.income} income; absorbing player ${p}'s ~${theirs.income} brings mine from ${income} to ${with_}, short of it — the others are better spent against the leader.`,
      );
      return false;
    };
    const pressureAffordable = (p: number): { t: number; from: number; cost: number }[] | null => {
      const d = deployOf(p);
      if (expansionCost === null) return [];
      // #120: a capture over the limit displaces no expansion when the armies already on one source
      // beyond what holds it pay for all of it (no deploys): it is waived, each source paying once
      // (never under No-Split, where it takes that source's one order).
      const idle = new Map<number, number>();
      const waived: { t: number; from: number; cost: number }[] = [];
      for (const t of [...ownedBy.get(p)!].sort(byNum)) {
        const cost = captureCost(armiesOf(t) + d + marginFor(d), s) ?? Infinity;
        if (cost <= pressureFactor * expansionCost) continue;
        // Under No-Split the source's one order is what the capture displaces: no waiver.
        if (noSplit) return null;
        const from = neighborsOf(g, t)
          .filter((x) => mineSet.has(x) && !locked.has(x) && !orderOf(x))
          .map((x) => ({ x, left: idle.get(x) ?? Math.max(0, movableFor(x, t)) }))
          .filter(({ left }) => left >= cost)
          .sort((a, b) => b.left - a.left || a.x - b.x)[0];
        if (!from) return null;
        idle.set(from.x, from.left - cost);
        waived.push({ t, from: from.x, cost });
      }
      return waived;
    };
    // #201: a smaller player holding a unit the board gives no strength for cannot be finished off
    // (no finishing-off candidate), but absorbing it is judged the same way: its counted territories are
    // spared when that would not catch the leader.
    for (const p of [...ownedBy.keys()].sort(byNum))
      if (inReach(p) && !struck.has(p) && ownedBy.get(p)!.some(uncounted)) absorbs(p);
    for (const p of candidates) {
      if (!absorbs(p)) continue;
      const edge = fogEdge(p);
      if (edge.length) {
        // Fog is a reason not to claim elimination, not to skip a cheap capture (#60).
        const waived = pressureAffordable(p);
        if (waived && finishOff(p, false, edge)) {
          if (waived.length)
            rationale.push(
              `Pressure on player ${p} is not priced against expansion (${pressureFactor}× a typical neutral capture, ${pressureFactor * expansionCost!}): ${waived
                .map((w) => `${label(w.t)} (${w.cost}) is paid from idle armies on ${label(w.from)}`)
                .join(', ')}, so it displaces no expansion.`,
            );
          continue;
        }
        if (finishOff(p, true))
          warnings.push(
            `player ${p} may hold more territories in the fog (next to ${edge.map(label).join(', ')}): finishing it off is not attempted, though its ${ownedBy.get(p)!.length} visible territories could all be taken this turn.`,
          );
        continue;
      }
      finishOff(p, false);
    }
  }
}

/** The strikes not made, the borders the strikes and finishing off relieve, and triage on what is left. */
export function relieveCaptured(
  pc: PlanCtx,
  ps: PlanState,
  threats: Threats,
  hd: Holds,
  unstruck: readonly { t: number; text: string }[],
  book: Pick<DeployBook, 'deploy' | 'roomAt' | 'guardAt'>,
) {
  const { g, label, myCommanders } = pc;
  const { warnings, rationale, captured } = ps;
  const { borders, borderAt } = threats;
  const { assessThreats, triage } = hd;
  for (const { t, text } of unstruck) if (!captured.has(t)) warnings.push(text);
  // The borders those captures (a strike, finishing off) relieve: re-judged without the
  // territories taken. A struck player's other stacks still threaten: attacks interleave, so
  // its elimination changes next turn, not this one.
  const fallen = (n: number) => captured.has(n);
  if (captured.size)
    for (const id of [...borders.keys()]) {
      if (!neighborsOf(g, id).some(fallen)) continue;
      const b = borderAt(id, fallen);
      if (b) borders.set(id, b);
      else borders.delete(id);
    }
  // #274: the territory my commander walks from holds it until my first order runs: after the
  // strikes (a struck stack threatens nothing there), before triage (plan/commander.ts).
  commanderTransit(pc, ps, book, threats, fallen);
  assessThreats();
  triage();

  // #274: a commander that walks says so in its order and the first warning; one that stays says why.
  if (pc.commanderAt && !pc.commanderAt.retreat) rationale.push(commanderStaysLine(pc.commanderAt, label));
  else if (!pc.commanderAt && myCommanders.size)
    rationale.push(`My commander stays on ${[...myCommanders].map(label).join(', ')}: with more than one commander of mine, none is walked to safety.`);
}

/** #165: with the guard off, one army breaks a bonus on an empty enemy territory next to mine. */
export function guardOffBreaks(pc: PlanCtx, ps: PlanState, book: DeployBook, hd: Holds, tgt: Targets) {
  const { g, board, me, allies, reserve, label, bonusName, mineSet, commanderOn, uncounted, guard, chanceOf, noSplit } = pc;
  const { rationale, avail, spared, captured, moves, survivorsAt, captureOrder, captureUndo } = ps;
  const { coverOf, gainWith, deploy, roomAt } = book;
  const { conceded, keepFor, twoStepKeep } = hd;
  const { targets, repulsed } = tgt;
  // ---- #165: guard off — an empty enemy territory that breaks a bonus ----
  // With One Army Must Stand Guard off, an enemy territory next to mine standing at 0 armies (no
  // special unit) falls to one army; when its owner holds a positive bonus it is in, that one army
  // breaks the bonus. Every goal, after the holds and before any other capture: one army from the
  // neighbour with the most to spare beyond what holds it once the target falls (a conceded border's
  // armies are lost anyway), else one deployed on a neighbour that is not conceded. Never one that
  // lowers income, nor under No-Split (an order sends the whole stack). It is sized for the board as
  // it stands: if the owner deploys there first, the one army is lost.
  if (!guard && !noSplit) {
    const empties = guardOffExposure({ graph: g, board, me, friends: allies, deploys: [], moves: [] }).breaks;
    for (const e of empties) {
      const n = e.territoryId;
      if (captured.has(n) || spared.has(n) || uncounted(n) || commanderOn(n) || gainWith([n]) < 0) continue;
      // B2 (T1): never a truce's covered territory.
      if (pc.truce.noTarget(n)) continue;
      // #240 review: one army is the attack a territory my attacks failed on, its owner reinforcing
      // it, is never sent: it is a target only at its sure size (rule 2), or not attacked.
      if (repulsed.has(n)) {
        rationale.push(
          `One Army Must Stand Guard is off and ${label(n)} stands at 0, but my attacks on it failed before, its owner reinforcing it: no one-army attack there (#240).`,
        );
        continue;
      }
      const near = neighborsOf(g, n).filter((x) => mineSet.has(x));
      const spareOf = (x: number) =>
        Math.max(0, avail.get(x)! - Math.max(keepFor(x, (y) => y === n), twoStepKeep(x, (y) => y === n), coverOf(x)));
      let src = near.map((x) => ({ x, spare: spareOf(x) })).filter((o) => o.spare >= 1).sort((a, b) => b.spare - a.spare || a.x - b.x)[0]?.x;
      let bought = 0;
      if (src === undefined && ps.budget - reserve >= 1) {
        src = near.filter((x) => !conceded.has(x) && avail.get(x)! >= 0 && roomAt(x) >= 1).sort((a, b) => avail.get(b)! - avail.get(a)! || a - b)[0];
        if (src !== undefined) {
          deploy(src, 1);
          bought = 1;
        }
      }
      if (src === undefined) continue;
      const from = src;
      avail.set(from, avail.get(from)! - 1);
      captured.add(n);
      survivorsAt.set(n, 1);
      captureOrder.push(n);
      captureUndo.set(n, () => avail.set(from, avail.get(from)! + 1));
      if (!targets.has(n)) targets.set(n, { id: n, cost: 1, enemy: true, sources: near });
      const reason = `One Army Must Stand Guard is off and ${label(n)} stands at 0: an attack breaks player ${e.playerId}'s bonus ${bonusName(e.bonusId)} (+${e.value}) unless it deploys there first`;
      moves.push({ from, to: n, armies: 1, kind: 'attack', reason, winChance: chanceOf(1, 0) });
      rationale.push(`Attack ${label(n)} from ${label(from)} with 1${bought ? ' (deploy 1 there)' : ''}: ${reason}.`);
    }
  }
}

/** #167: adapting in an FFA with a clear army lead, idle stacks take the weak enemy territories beside them. */
export function leadStrikes(
  pc: PlanCtx,
  ps: PlanState,
  book: DeployBook,
  threats: Threats,
  hd: Holds,
  tgt: Targets,
  cap: Captures,
  holdLocked: ReadonlySet<number>,
  strikeStack: StrikeStack | undefined,
) {
  const {
    g, foe, profile, auto, balanced, territories: state, label, bonusName, mine, mineSet, commanderOn, uncounted, defenceAt,
    bonusTs, rates, chanceOf, costAt, noSplit, armyLead, leadLever, leadText, myCommanders,
  } = pc;
  const { rationale, avail, spared, captured, moves, survivorsAt, captureOrder, captureUndo } = ps;
  const { gainWith } = book;
  const { reinforcementAt, leadDeployAt } = threats;
  const { conceded, keepFor, twoStepKeep } = hd;
  const { breakable, targets } = tgt;
  const { worstCase } = cap;
  // ---- #167: lead strikes ----
  // Adapting in a free-for-all with two or more opponents, under `balanced`, when my visible armies
  // are more than SECOND_FRONT_LEAD × the largest opponent's in view: rule 0p.2 is off, and every
  // enemy territory next to mine (no special unit on it, never one whose capture lowers income) is
  // attacked from the territory of mine beside it with the most to spare — armies beyond what holds
  // it once the target falls (rule 1's arithmetic, #172's two-step keep too; never a hold, a conceded
  // border, my commander's territory or the strike stack; no deploys: the leftover has spent the
  // income, and a positive bonus's enemy member was already a step in the bonus passes, #203) — when
  // that covers an attack sized for its defenders plus what its owner may deploy there first (rule
  // 3's #120 sizing, so it lands for sure). Breaks first, then a step into a positive bonus, then
  // cheapest, then id. Not under No-Split (an order carries the whole stack).
  /** A lead strike's source: armies on `x` beyond what holds it once `n` falls (also named by the "Not attacking" line). */
  const leadSpareFor = (x: number, n: number) => {
    if (!mineSet.has(x) || holdLocked.has(x) || conceded.has(x) || myCommanders.has(x) || x === strikeStack?.id) return 0;
    const gone = (m: number) => m === n;
    return Math.max(0, avail.get(x)! - Math.max(keepFor(x, gone), twoStepKeep(x, gone)));
  };
  if ((auto || pc.siege) && balanced && profile.format === 'ffa' && profile.opponents >= 2) {
    if (leadLever)
      rationale.push(
        `FFA army lead: my ${armyLead.my} armies in view are ${Number.isFinite(armyLead.ratio) ? `${leadText()} player ${armyLead.rival}'s ${armyLead.theirs}, the most of any opponent` : `against no opposing army in view`} (more than ${SECOND_FRONT_LEAD}×): no second-front rule — idle stacks beside weak enemy territories attack them, a lever, not a risk.`,
      );
    if (leadLever && !noSplit) {
      const candidates = [...new Set(mine.flatMap((x) => neighborsOf(g, x)))]
        .filter((n) => {
          const st = state.get(n);
          return (
            !mineSet.has(n) &&
            !captured.has(n) &&
            // #179: a buffer left standing is taken by no pass this turn.
            !spared.has(n) &&
            st?.owner.kind === 'player' &&
            foe(st.owner.playerId) &&
            // B2 (T1): never a truce's covered territory.
            !pc.truce.noTarget(n) &&
            st.armies !== null &&
            !uncounted(n) &&
            !commanderOn(n)
          );
        })
        .map((n) => {
          const p = (state.get(n)!.owner as { playerId: number }).playerId;
          const d = defenceAt(n);
          // #774: its owner deploys once: sized for its share over its territories beside mine.
          // Not a territory my attacks failed on (#240) or an all-in member (#298): their sure size stands.
          const share = tgt.repulsed.has(n) ? unshared(reinforcementAt(n)) : leadDeployAt(n);
          const extra = share.extra;
          const breaks = breakable.find((b) => b.player === p && bonusTs.get(b.bonusId)!.includes(n));
          const step = g.map.bonuses.find((b) => b.value > 0 && bonusTs.get(b.id)!.includes(n) && !breaks);
          return { n, p, d, extra, share, cost: costAt(n, d + extra), breaks, step };
        })
        .filter((c) => c.cost !== null)
        .sort(
          (a, b) =>
            Number(a.p !== pc.siege?.target) - Number(b.p !== pc.siege?.target) ||
            Number(!a.breaks) - Number(!b.breaks) ||
            Number(!a.step) - Number(!b.step) ||
            a.cost! - b.cost! ||
            a.n - b.n,
        );
      for (const c of candidates) {
        if (captured.has(c.n) || gainWith([c.n]) < 0) continue;
        const cost = c.cost!;
        const src = neighborsOf(g, c.n)
          .filter((x) => mineSet.has(x))
          .map((x) => ({ x, spare: leadSpareFor(x, c.n) }))
          .filter((o) => o.spare >= cost)
          .sort((a, b) => b.spare - a.spare || a.x - b.x)[0];
        if (!src) continue;
        avail.set(src.x, avail.get(src.x)! - cost);
        captured.add(c.n);
        worstCase.set(c.n, c.d + c.extra);
        survivorsAt.set(c.n, cost - straightKills(c.d + c.extra, rates.defensiveKillRate));
        captureOrder.push(c.n);
        ps.leadStruck.set(c.n, c.extra);
        captureUndo.set(c.n, () => avail.set(src.x, avail.get(src.x)! + cost));
        if (!targets.has(c.n)) targets.set(c.n, { id: c.n, cost, enemy: true, sources: neighborsOf(g, c.n).filter((x) => mineSet.has(x)) });
        const effect = c.breaks
          ? `breaks ${c.breaks.probable ? 'probable ' : ''}enemy bonus ${bonusName(c.breaks.bonusId)} (+${c.breaks.value} from player ${c.p})`
          : c.step
            ? `a step into bonus ${bonusName(c.step.id)} (+${c.step.value})`
            : `takes a territory of player ${c.p}`;
        const reason = `army lead: ${effect}, sure even if player ${c.p} deploys ${leadShareText(c.share)} there first (${c.d} + ${c.extra} defenders), with armies ${label(src.x)} does not need to hold`;
        moves.push({ from: src.x, to: c.n, armies: cost, kind: 'attack', reason, winChance: chanceOf(cost, c.d) });
        rationale.push(`Attack ${label(c.n)} from ${label(src.x)} with ${cost}: ${reason}.`);
      }
    }
  }
  return { leadSpareFor };
}

export * from './strike-stack.js';
