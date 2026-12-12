// #1066 review: a plan pool job can fail for a reason of its own (the worker ran out of memory, or exited) where the
// same work on the main thread, before #1065, could not. A caller whose check is advice degrades as it did before the
// move — the check is left out with a warning naming why — instead of losing the whole answer. A stop (the job's
// signal, or the call's own) is rethrown, never read as a failure.
import { PlanStopped } from '../plan-checkpoint.js';
import { runPlanJob, type PlanJobInput, type PlanJobKind, type PlanJobResult } from '../plan-jobs.js';
import { planPool } from '../plan-pool.js';
import type { CommanderCheck, CommanderCheckInput } from './commander-check.js';

/** The longest failure reason a warning repeats (the pool's own messages are well under it). */
const MAX_REASON = 200;

export type OffThread<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Why a job failed, in one short line (the pool's own messages: out of memory, the worker exited). */
export function failureReason(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const line = raw.replace(/\s+/g, ' ').trim() || 'unknown error';
  return line.length > MAX_REASON ? `${line.slice(0, MAX_REASON - 1)}…` : line;
}

/** Run one plan pool job; a failure other than a stop comes back as `{ ok: false, reason }`. */
export async function runOffThread<K extends PlanJobKind>(kind: K, input: PlanJobInput<K>): Promise<OffThread<PlanJobResult<K>>> {
  try {
    return { ok: true, value: await planPool().run(kind, input) };
  } catch (e) {
    if (e instanceof PlanStopped) throw e;
    return { ok: false, reason: failureReason(e) };
  }
}

/**
 * Run one plan pool job whose answer may not be lost (the finished-game pass, done once per game, #1065): the call's
 * cancel does not stop it, and when the worker fails it is worked out on this thread, as before it moved. Throws what
 * the work itself throws, and a stop (the pool closed).
 */
export async function runOnceOffThread<K extends PlanJobKind>(kind: K, input: PlanJobInput<K>): Promise<PlanJobResult<K>> {
  try {
    return await planPool().run(kind, input, { outlivesCall: true });
  } catch (e) {
    if (e instanceof PlanStopped) throw e;
    return runPlanJob(kind, input) as PlanJobResult<K>;
  }
}

/** The commander check could not be worked out (the plan worker failed): never read as safe. */
export interface CommanderUnchecked {
  unchecked: string;
}

export function isCommanderUnchecked(c: CommanderCheck | CommanderUnchecked | undefined): c is CommanderUnchecked {
  return c !== undefined && 'unchecked' in c;
}

/** The commander check (#274) in the plan pool; a worker failure is `{ unchecked: reason }`. */
export async function commanderCheckOffThread(input: CommanderCheckInput): Promise<CommanderCheck | CommanderUnchecked | undefined> {
  const r = await runOffThread('commanderCheck', input);
  return r.ok ? r.value : { unchecked: r.reason };
}

/** The warning for a commander check that could not run. */
export function commanderUncheckedLine(u: CommanderUnchecked): string {
  return `Your commander was not checked: the plan worker failed (${u.unchecked}). Whether one deploy takes it is unknown; check again, or play it safe.`;
}

/** The warning for a headroom table that could not be made. */
export function headroomUncheckedLine(reason: string): string {
  return `Headroom not checked: the plan worker failed (${reason}). The borders a single deploy below your income takes are unknown this time.`;
}

/** The warning for the submit preview's second table (every partner's land neutral), not made: the rows stay unfiltered. */
export function partnerHeadroomUncheckedLine(reason: string): string {
  return `Headroom with partners' land neutral not checked: the plan worker failed (${reason}). The borders below are listed even where a truce or pact partner is the only threat.`;
}

/** The warning for plan_turn's `strategy: true` view, left out. */
export function strategyUncheckedLine(reason: string): string {
  return `The strategy view (strategy: true) was left out: the plan worker failed (${reason}). The plan above stands; ask again for the options.`;
}
