// #969 (filed from the gameplay session 2026-12-06, a follow-up of the #966 review): in a 3-player free-for-all an
// opponent took 10 of my 1–2-army captures in one turn, each beside a large stack of his: the armies were free kills
// and the income never arrived. A capture that brings no bonus progress and breaks no bonus (plain expansion: pass 3,
// rule 5b, and #953's sure captures) is now ranked after every such capture that no enemy stack can take back next
// turn. "Can take it back": an enemy stack in view beside it, its movable armies (less its guard, a commander as 7;
// threats.ts `forceAt` with no deploy, no trend and only what is in view, its owner's team together) exceed the
// survivors the capture leaves there. Ranked last, never skipped: the armies still take it when nothing safer is left.
// Exempt (keep their rank): bonus progress — a member of a bonus worth completing (rule 4's economic bonuses, net
// above 0 and paying back) or a focused territory —, a capture breaking its owner's positive bonus, and a #281 denial
// (land a static seat left, which the stack beside it takes either way). A step into a bonus too costly to finish is
// no progress here: on a map whose every territory is in a bonus, #953's wider "progress" exempted every neutral (the
// arena never changed a plan), and the live case's captures were such steps.
// Off under No-Split: the whole stack attacks, so what a capture leaves is not its sized cost's survivors (and the
// golden corpus showed the reorder only costing No-Split plans a capture: the safe one took the source's one order).
// `PlanOptions.exposedLast: false` or `experiments: ['legacy-exposed']` restores the old order (byte-identical).
import { neighborsOf } from '../graph.js';
import type { PlanCtx, PlanState } from './state.js';
import type { Targets } from './targets.js';
import type { Threats } from './threats.js';

/** `PlanOptions.experiments` entry that restores the capture order before #969 (research: the arena's paired runs). */
export const LEGACY_EXPOSED = 'legacy-exposed';

/** Research only (#969's measurement): skip an exposed plain capture instead of ranking it last. */
export const EXPOSED_SKIP = 'exposed-skip';

/** Whether #969's order runs on this plan. */
export const exposedLastOn = (pc: Pick<PlanCtx, 'opts' | 'noSplit'>): boolean =>
  !pc.noSplit && pc.opts.exposedLast !== false && pc.opts.experiments?.includes(LEGACY_EXPOSED) !== true;

/** #969 research: whether an exposed plain capture is skipped rather than ranked last. */
export const exposedSkip = (pc: Pick<PlanCtx, 'opts' | 'noSplit'>): boolean => exposedLastOn(pc) && pc.opts.experiments?.includes(EXPOSED_SKIP) === true;

/** #969's bonus progress: `t` is a member of a bonus worth completing (rule 4's economic bonuses) or focused. */
export const bonusProgress = (pc: Pick<PlanCtx, 'inFocus'>, tgt: Pick<Targets, 'economicMember'>, t: number): boolean =>
  tgt.economicMember.has(t) || pc.inFocus(t);

/** `t` is a player's, and taking it breaks a bonus worth more than 0 that player holds in full. */
export const breaksBonus = (pc: Pick<PlanCtx, 'g' | 'bonusesWith' | 'bonusTs' | 'territories'>, t: number): boolean => {
  const o = pc.territories.get(t)?.owner;
  if (o?.kind !== 'player') return false;
  return (pc.bonusesWith.get(t) ?? []).some(
    (id) =>
      pc.g.bonusById.get(id)!.value > 0 &&
      pc.bonusTs.get(id)!.every((x) => {
        const y = pc.territories.get(x)?.owner;
        return y?.kind === 'player' && y.playerId === o.playerId;
      }),
  );
};

/**
 * #969: whether an enemy stack beside `t` can take it back next turn once captured with `survivors` left there: the
 * strongest force of stacks in view beside it (no deploy, no trend; `gone`, the territories this plan takes, stand no
 * stack) has more movable armies than the survivors.
 */
export function retakeable(threats: Pick<Threats, 'forceAt'>, t: number, survivors: number, gone: (n: number) => boolean): boolean {
  const f = threats.forceAt(t, gone, { trend: false, allPlayers: false, nextTurn: true, deployCap: 0, seenOnly: true });
  return f !== null && f.threat > survivors;
}

/**
 * #969: of `ids`, the plain captures (no bonus progress, no break, no #281 denial) an enemy stack can take back next
 * turn ({@link retakeable}), each judged on `survivorsOf`. Empty when the rule is off.
 */
export function exposedPlain(
  pc: PlanCtx,
  ps: Pick<PlanState, 'captured'>,
  threats: Pick<Threats, 'forceAt'>,
  tgt: Pick<Targets, 'denials' | 'economicMember'>,
  ids: Iterable<number>,
  survivorsOf: (t: number) => number,
): Set<number> {
  const out = new Set<number>();
  if (!exposedLastOn(pc)) return out;
  const gone = (n: number) => ps.captured.has(n);
  for (const t of ids) {
    if (tgt.denials.has(t) || bonusProgress(pc, tgt, t) || breaksBonus(pc, t)) continue;
    if (retakeable(threats, t, survivorsOf(t), gone)) out.add(t);
  }
  return out;
}

/** #969: the passes whose captures {@link PlanState.rideOrder} ranks (each its own list). */
export const RIDE_PLAIN = 0;
export const RIDE_SURE = 1;

/**
 * #969: records where each of `ranked` (a pass's candidates by its key without the exposure, best first) stood, when
 * the pass ranked any exposed capture last; nothing otherwise (the order is then the same).
 */
export function keepRide(ps: Pick<PlanState, 'rideOrder'>, pass: number, ranked: readonly number[], exposed: ReadonlySet<number>): void {
  if (!exposed.size) return;
  ranked.forEach((t, i) => ps.rideOrder.set(t, [pass, i]));
}

/**
 * #969 / #288: the attack whose source is the leftover's expansion stack, given no bonus pass set one (`ps.anchor`):
 * the first attack in `attacks` (the order the captures were made in), except that among the captures of the pass
 * that made it, the one ranked first without the exposure key. Ranking an exposed capture last decides which
 * capture the armies pay for first, never which stack the leftover rides with: the stack it rode with before still
 * takes it (golden suite input 3655: the 7 rode the exposed capture, landing 9 against a retake of 5).
 */
export function rideFirst<M extends { readonly to: number }>(ps: Pick<PlanState, 'rideOrder'>, attacks: readonly M[]): M | undefined {
  const first = attacks[0];
  const r = first && ps.rideOrder.get(first.to);
  if (!r) return first;
  let best = first;
  let rank = r[1];
  for (const m of attacks) {
    const o = ps.rideOrder.get(m.to);
    if (o && o[0] === r[0] && o[1] < rank) {
      best = m;
      rank = o[1];
    }
  }
  return best;
}

/** `PlanOptions.experiments` entry that restores #969's rank-last-only behaviour, before #978's skip (research). */
export const LEGACY_EXPOSED_SKIP = 'legacy-exposed-skip';

/** Whether #978's skip runs on this plan: only where #969's rank does, and not under `expand` (which ignores defence, as R3 does). */
export const freeSkipOn = (pc: Pick<PlanCtx, 'opts' | 'noSplit' | 'goal'>): boolean =>
  exposedLastOn(pc) &&
  pc.goal !== 'expand' &&
  pc.opts.exposedSkip !== false &&
  pc.opts.experiments?.includes(LEGACY_EXPOSED_SKIP) !== true;

/**
 * #978: a territory of mine whose armies would idle this turn were they not sent: not my commander's, not a member of
 * a positive bonus I hold in full at the start (a held bonus's border or garrison), and beside no territory of another
 * player and none whose owner the board hides (no border whose hold they would stand on).
 */
export function idleSource(
  pc: Pick<PlanCtx, 'g' | 'myCommanders' | 'territories' | 'mineSet' | 'bonusesWith' | 'bonusTs' | 'heldAtStart'>,
  captured: ReadonlySet<number>,
  x: number,
): boolean {
  if (pc.myCommanders.has(x)) return false;
  const held = (id: number) => pc.g.bonusById.get(id)!.value > 0 && pc.bonusTs.get(id)!.every((y) => pc.heldAtStart.has(y));
  if ((pc.bonusesWith.get(x) ?? []).some(held)) return false;
  return neighborsOf(pc.g, x).every((n) => pc.mineSet.has(n) || captured.has(n) || pc.territories.get(n)?.owner.kind === 'neutral');
}

/**
 * #978, on the finished plan: the exposed captures (#969, `ps.exposedRanked`) it keeps that both (a) the stacks beside
 * them retake for free — their movable armies alone (no deploy; the force #969 reads) win against what stands there
 * after every order of mine (the survivors, the leftover's #288 ride included) with chance 1 at the game's kill rates,
 * luck and rounding (`chanceOf`) — and (b) are paid with armies that would otherwise idle: the capture took no deploy
 * of its own (`ps.expandSpent`; a deploy left unspent goes to the leftover's holds and margins; the leftover's #288
 * ride is the leftover #288 itself says would idle there) and every source is an {@link idleSource}, so its armies
 * stand on no hold, held bonus's border or garrison, and no other capture was refused them (every capture none can
 * retake ranked ahead). Each with its line; planTurn plans again without them (`PlanInput.freeSkip`).
 */
export function freeSkipsOf(
  pc: PlanCtx,
  ps: Pick<PlanState, 'captured' | 'moves' | 'survivorsAt' | 'exposedRanked' | 'expandSpent'>,
  threats: Pick<Threats, 'forceAt'>,
): Map<number, string> {
  const out = new Map<number, string>();
  if (!freeSkipOn(pc)) return out;
  for (const t of [...ps.exposedRanked].sort((a, b) => a - b)) {
    if (!ps.captured.has(t) || ps.expandSpent.get(t) !== 0) continue;
    const sent = ps.moves.filter((m) => m.kind === 'attack' && m.to === t);
    if (!sent.length || !sent.every((m) => idleSource(pc, ps.captured, m.from))) continue;
    const survivors = ps.survivorsAt.get(t);
    if (survivors === undefined) continue;
    const f = threats.forceAt(t, (n) => n !== t && ps.captured.has(n), { trend: false, allPlayers: false, nextTurn: true, deployCap: 0, seenOnly: true });
    if (f === null || pc.chanceOf(f.threat, survivors) < 1) continue;
    const from = [...new Set(sent.map((m) => pc.label(m.from)))].join(', ');
    out.set(
      t,
      `Do not take ${pc.label(t)}: player ${f.player}'s stacks beside it retake it for free next turn (${f.threat} movable against the ${survivors} that would stand there: a sure win with no deploy), and the armies from ${from} would otherwise idle, so they stay (#978).`,
    );
  }
  return out;
}

/** #978: whether a pass leaves `t` out (an earlier plan of this turn found it retaken for free); says why once. */
export function freeSkipped(tgt: Pick<Targets, 'freeSkips'>, rationale: string[], t: number): boolean {
  const line = tgt.freeSkips.get(t);
  if (line === undefined) return false;
  if (!rationale.includes(line)) rationale.push(line);
  return true;
}
