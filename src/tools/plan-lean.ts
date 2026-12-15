// warapp_plan_turn's default answer (owner, 2026-12-04, from a usage audit: the play loop reads a handful of fields
// and the old compact answer had a median of 29 KB). Built from the `structured: true` answer (src/tools/plan-brief.ts),
// so the figures are the same ones, slimmed: ids and `Name (id)` strings, the lists capped with what was left out
// counted. Pure; report only (the plan and its orders are the same in every view). Owner, 2026-12-05 (a 12-seat FFA's
// default answer was 94K characters, 89% of it warnings and rationale): repeated warning and reasoning lines fold by
// family, counted in `warningsOmitted` / `rationaleOmitted`; the safety lines (`SAFETY`) are never folded.
import type { IntelReport } from '../analysis/intel.js';
import type { PlanRelation, PlanRelationView, SkippedCompletion } from '../analysis/plan/shared.js';
import type { AgreementScope } from '../analysis/relations.js';
import { modPlugin } from '../mod-host/registry.js';
import { isRecord, numOrZero as num } from '../scalars.js';

type Rec = Record<string, unknown>;
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRecord) : []);
/** A `{ id, name }` as `Name (id)`; null when it has no id. */
const ref = (v: unknown): string | null => (isRecord(v) && typeof v.id === 'number' ? `${String(v.name ?? v.id)} (${v.id})` : null);


/** The most rows the default answer keeps of the weak borders and the free captures (the rest counted). */
export const LEAN_LIST_MAX = 8;
/** The most strike options the default answer keeps (the rest counted). */
export const LEAN_STRIKES_MAX = 5;
/** The most bonus holds the default answer keeps of those that need a decision (the rest counted). */
export const LEAN_HOLDS_MAX = 8;

/** The default answer's one pointer to the rest. */
export const LEAN_MORE =
  'view "full": every field (reasons, profile, headroom, offence, settings, siege, reads, pace, surrenderPending, mod settings); structured: false: the older prose answer; structured: true: the data brief warapp_turn_queue reads.';

/** A planner line that only restates a transfer the orders already carry. */
const IDLE_TRANSFER = /^Transfer \d+ from .+: moves idle interior armies toward the front\.$/;

/** The most characters the default answer keeps of one rationale line (the whole line is in the other views). */
export const LEAN_RATIONALE_LINE_MAX = 300;

const cutLine = (l: string): string => {
  const cps = [...l];
  return cps.length > LEAN_RATIONALE_LINE_MAX ? `${cps.slice(0, LEAN_RATIONALE_LINE_MAX).join('')}…` : l;
};

/** The most rationale lines the default answer keeps once the repeated ones are folded (the rest counted). */
export const LEAN_RATIONALE_MAX = 40;
/** The most out-of-view stacks, and players out of sight, the default answer's warnings keep (the largest; the rest counted). */
export const LEAN_STACKS_MAX = 3;
/** The most ids a fold's summary line names before it counts the rest. */
const FOLD_IDS_MAX = 20;

/** What the default answer left out of a list of lines: how many, by family (owner, 2026-12-05). */
export interface LeanOmitted {
  count: number;
  byKind: Record<string, number>;
}

/** Lines with what was folded or cut away counted; `omitted` absent when every line is kept whole. */
export interface LeanLines {
  lines: string[];
  omitted?: LeanOmitted;
}

/**
 * One family's fold: the indices of its lines left out, the summary line and the index after whose line (or in whose
 * place, when that line is left out too) the summary goes.
 */
interface Fold {
  kind: string;
  drop: readonly number[];
  summary: string;
  anchor: number;
}

/** The lines with each fold applied (every other line whole and in order), and the count of what was left out. */
function applyFolds(lines: readonly string[], folds: readonly Fold[]): LeanLines {
  const live = folds.filter((f) => f.drop.length);
  if (!live.length) return { lines: [...lines] };
  const dropped = new Set(live.flatMap((f) => f.drop));
  const out: string[] = [];
  lines.forEach((l, i) => {
    if (!dropped.has(i)) out.push(l);
    for (const f of live) if (f.anchor === i) out.push(f.summary);
  });
  const byKind: Record<string, number> = {};
  for (const f of live) byKind[f.kind] = (byKind[f.kind] ?? 0) + f.drop.length;
  return { lines: out, omitted: { count: dropped.size, byKind } };
}

/** Two counts of what was left out, added by family. */
function addOmitted(a: LeanOmitted | undefined, b: LeanOmitted | undefined): LeanOmitted | undefined {
  if (!a || !b) return a ?? b;
  const byKind = { ...a.byKind };
  for (const [k, n] of Object.entries(b.byKind)) byKind[k] = (byKind[k] ?? 0) + n;
  return { count: a.count + b.count, byKind };
}

/** Up to {@link FOLD_IDS_MAX} of `ids`, then how many more. */
const idList = (ids: readonly (string | number)[]): string =>
  ids.length > FOLD_IDS_MAX ? `${ids.slice(0, FOLD_IDS_MAX).join(', ')} and ${ids.length - FOLD_IDS_MAX} more` : ids.join(', ');
const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

/** Each line's match of `re`, with its index (lines that do not match left out). */
function matching(lines: readonly string[], re: RegExp, skip?: (l: string) => boolean): { i: number; m: RegExpExecArray }[] {
  const out: { i: number; m: RegExpExecArray }[] = [];
  lines.forEach((l, i) => {
    if (skip?.(l)) return;
    const m = re.exec(l);
    if (m) out.push({ i, m });
  });
  return out;
}

/** A family folded whole into one summary at its first line's place, when it has two lines or more. */
function foldAll(kind: string, hits: readonly { i: number; m: RegExpExecArray }[], summary: (ms: RegExpExecArray[]) => string): Fold | undefined {
  if (hits.length < 2) return undefined;
  return { kind, drop: hits.map((h) => h.i), summary: summary(hits.map((h) => h.m)), anchor: hits[0]!.i };
}

/**
 * A family cut to its `max` most important lines (by `rank`, lower first; ties in the planner's order), kept in the
 * planner's order, with the summary after the last one kept. None when it has `max` lines or fewer.
 */
function keepTop(
  kind: string,
  hits: readonly { i: number; m: RegExpExecArray }[],
  max: number,
  rank: (m: RegExpExecArray) => readonly number[],
  summary: (rest: RegExpExecArray[]) => string,
): Fold | undefined {
  if (hits.length <= max) return undefined;
  const order = [...hits].sort((a, b) => {
    const [ra, rb] = [rank(a.m), rank(b.m)];
    for (let k = 0; k < ra.length; k++) if (ra[k] !== rb[k]) return ra[k]! - rb[k]!;
    return a.i - b.i;
  });
  const kept = new Set(order.slice(0, max).map((h) => h.i));
  const rest = hits.filter((h) => !kept.has(h.i));
  return { kind, drop: rest.map((h) => h.i), summary: summary(rest.map((h) => h.m)), anchor: Math.max(...kept) };
}

/**
 * The warnings the default answer never folds (owner, 2026-12-05): an unread private message, a surrender (owed, the
 * surrender line), a stand-in, the coalition, a truce or pact, my commander, cards that must be played, orders already
 * committed and an unreadable hand. A line of a folded family that reads as one of these stays whole, in its place.
 */
const SAFETY = /private message|surrender|stand-in|stand in|coalition|truce|\bpacts?\b|commander|must be played|committed|could not be read|unreadable/i;

/** holds.ts's "could be taken next turn" line: the territory, the player and the armies that would take it. */
const TAKEABLE = /^.+? \(#(\d+)\) \(\d+ armies[^)]*\) could be taken next turn: player (\d+) .*?, and (\d+) would do/;
/** threats.ts's enemy deploy estimate, one per opponent. */
const ENEMY_DEPLOY = /^Enemy deploy estimate for player (\d+): /;
/** threats.ts's #731 fog prior cut. */
const FOG_PRIOR = /^Player (\d+)'s fog prior ~(\d+) is (?:capped|halved) to ~(\d+)/;
/** threats.ts's #568 tracked income raised. */
const TRACK_RAISED = /^Player (\d+)'s tracked income ~(\d+) is raised to ~(\d+)/;
/** threats.ts's #775 tracked income held back. */
const TRACK_NOT_RAISED = /^Player (\d+)'s tracked income ~(\d+) is not raised to ~(\d+)/;
/** threats.ts's stack out of view a turn ahead. */
const STACK_OUT_OF_VIEW = /^Player (\d+)'s stack of (\d+) armies last seen on .+ is out of view and can stand on /;
/** The tracker's out-of-sight line, once {@link leanFogWarnings} folded it one per player. */
const PLAYER_OUT_OF_SIGHT = /^Player (.+?) has been out of sight .+? and has received at least (\d+) armies: /;

/**
 * The default answer's warnings (owner, 2026-12-05, from a 12-seat game whose warnings were 29K characters), each
 * family folded only past its threshold, every other line whole and in order, and never a {@link SAFETY} line:
 * - "could be taken next turn" past {@link LEAN_LIST_MAX}: the worst {@link LEAN_LIST_MAX} — the most at stake, the
 *   larger of the bonus value behind the border (`bonusValueOf`) and the armies I would lose there (`stakeOf`, my
 *   commander {@link LEAN_COMMANDER_STAKE}), then the smallest take — and "…and N more" naming the rest's territory ids
 *   (`weakBorders` lists them too); a territory my orders move from (`pinned`) is never folded nor counted toward the cap;
 * - two or more enemy deploy estimates: one line naming the players and pointing to `opponents[]` (estimate, source,
 *   range), where each one's figures already are;
 * - two or more fog priors capped or halved (#731), tracked incomes raised (#568) or not raised (#775): one line each,
 *   with each player's figures;
 * - stacks out of view (#428's a turn ahead) and players out of sight past {@link LEAN_STACKS_MAX}: the largest, and
 *   "…and N more" naming the players.
 * `omitted` counts the lines left out by family. Pure; the other views keep every line.
 */
export function leanWarnings(
  lines: readonly string[],
  opts: { bonusValueOf?: (territory: number) => number; stakeOf?: (territory: number) => number; pinned?: ReadonlySet<number> } = {},
): LeanLines {
  const safe = (l: string) => SAFETY.test(l);
  const bonusValueOf = opts.bonusValueOf ?? (() => 0);
  const stakeOf = opts.stakeOf ?? (() => 0);
  const pinned = opts.pinned ?? new Set<number>();
  const worth = (t: number) => Math.max(bonusValueOf(t), stakeOf(t));
  const folds = [
    keepTop(
      'takeable',
      matching(lines, TAKEABLE, safe).filter((h) => !pinned.has(Number(h.m[1]))),
      LEAN_LIST_MAX,
      (m) => [-worth(Number(m[1])), Number(m[3])],
      (rest) =>
        `…and ${rest.length} more borders could be taken next turn (${idList(rest.map((m) => `#${m[1]}`))}; players ${idList(uniq(rest.map((m) => m[2]!)))}); view "full" has each line.`,
    ),
    foldAll(
      'enemyDeploy',
      matching(lines, ENEMY_DEPLOY, safe),
      (ms) =>
        `Enemy deploy estimates for players ${idList(uniq(ms.map((m) => m[1]!)))}: each one's figure is opponents[].estimate, its basis opponents[].source and its spread opponents[].range; view "full" has each line.`,
    ),
    foldAll(
      'fogPrior',
      matching(lines, FOG_PRIOR, safe),
      (ms) => `Fog priors capped or halved (#731) for players ${idList(ms.map((m) => `${m[1]} ~${m[2]}→~${m[3]}`))}; view "full" says why for each.`,
    ),
    foldAll(
      'trackRaised',
      matching(lines, TRACK_RAISED, safe),
      (ms) => `Tracked incomes raised by past games' calibration (#568, draft) for players ${idList(ms.map((m) => `${m[1]} ~${m[2]}→~${m[3]}`))}; view "full" says why for each.`,
    ),
    foldAll(
      'trackNotRaised',
      matching(lines, TRACK_NOT_RAISED, safe),
      (ms) => `Tracked incomes not raised (#775) for players ${idList(ms.map((m) => `${m[1]} ~${m[2]}`))}; view "full" says why for each.`,
    ),
    keepTop(
      'stacksOutOfView',
      matching(lines, STACK_OUT_OF_VIEW, safe),
      LEAN_STACKS_MAX,
      (m) => [-Number(m[2])],
      (rest) =>
        `…and ${rest.length} more stacks out of view could stand beside my borders by next turn (players ${idList(uniq(rest.map((m) => m[1]!)))}); view "full" has each line.`,
    ),
    keepTop(
      'outOfSight',
      matching(lines, PLAYER_OUT_OF_SIGHT, safe),
      LEAN_STACKS_MAX,
      (m) => [-Number(m[2])],
      (rest) =>
        `…and ${rest.length} more players out of sight could be banking stacks (players ${idList(uniq(rest.map((m) => m[1]!)))}); view "full" has each line.`,
    ),
  ].filter((f): f is Fold => f !== undefined);
  return applyFolds(lines, folds);
}

/** validateTurn's #292 line: a source that sends all its own armies, relying on an army moved in standing guard. */
const SENDS_ALL_OWN = /^Territory (\d+) sends all \d+ of its own armies: /;
/** order-options' percentage line, one per percentage order. */
const PERCENT_ORDER = /^(.+?) sends (\d+)% of the armies .+ can move when it runs: about (\d+) now /;

/**
 * warapp_submit_turn's preview warnings as warapp_check_plan's `prepare_submit` shows them by default (owner,
 * 2026-12-06): {@link leanWarnings}' families, then two of the submit's own that repeat once per order — the #292
 * "sends all of its own armies" line and the percentage-order line — one line each when two or more. Never a
 * {@link SAFETY} line; every other line whole and in order. Pure; view "full" shows submit_turn's whole preview.
 */
export function leanSubmitWarnings(lines: readonly string[]): LeanLines {
  const safe = (l: string) => SAFETY.test(l);
  const first = leanWarnings(lines);
  const folds = [
    foldAll(
      'sendsAllOwn',
      matching(first.lines, SENDS_ALL_OWN, safe),
      (ms) =>
        `${ms.length} territories send all of their own armies, relying on an army moved in earlier in the list standing guard (unverified live; war.app may refuse the orders or send one fewer): territories ${idList(ms.map((m) => m[1]!))}.`,
    ),
    foldAll(
      'percentOrders',
      matching(first.lines, PERCENT_ORDER, safe),
      (ms) =>
        `${ms.length} percentage orders send a share of what their source can move when each runs (worked out then): ${idList(ms.map((m) => `${m[1]} ${m[2]}% (~${m[3]} now)`))}.`,
    ),
  ].filter((f): f is Fold => f !== undefined);
  const second = applyFolds(first.lines, folds);
  const omitted = addOmitted(first.omitted, second.omitted);
  return { lines: second.lines, ...(omitted ? { omitted } : {}) };
}

/** targets.ts's fogged bonus members costed at what was last seen of them (#428, #201 picking board, #417 vacated land). */
const FOGGED_MEMBER = /^(.+?): .+? \(#\d+\), fogged now, .+\(#(?:428|201|417)\)[.:]/;
/** targets.ts's #167 wasteland surcharge per bonus. */
const WASTELAND = /^.+? \(#\d+\): its \d+ fogged members? may be (?:a wasteland|wastelands) \(.+\): \+(\d+) armies expected\.$/;
/** The planner's per-opponent analysis lines (threats.ts, report.ts), each naming one player by GameFeed id. */
const OPPONENT_LINES: readonly RegExp[] = [
  /^Player (\d+) deploys its ~\d+ in one place \(#420\)/,
  /^Player (\d+) has put at most /,
  /^Observed deploy for player (\d+),/,
  /^Player (\d+)'s growth by stack,/,
  /^Tracked income for player (\d+):/,
  /^Each of the \d+ borders held against player (\d+) /,
  /^Cover odds against player (\d+) /,
  /^Player (\d+)'s stack of \d+ armies last seen on .+ left view: /,
];
const opponentOf = (l: string): number | undefined => {
  for (const re of OPPONENT_LINES) {
    const m = re.exec(l);
    if (m) return Number(m[1]);
  }
  return undefined;
};

/** What my commander counts for when ranking the borders that could be taken: more than any stack, so never cut. */
export const LEAN_COMMANDER_STAKE = 1_000_000;

/**
 * The armies at stake on each territory of mine after the plan (its armies on `board`, a hidden count as 0, plus its
 * deploys and the armies moved in by transfers, less the armies moved out), my commander's territory after its walk
 * counting {@link LEAN_COMMANDER_STAKE}; and the territories my orders move from (`pinned`: an attack's or a transfer's
 * source, which an agent changing the orders needs; a deploy target is not pinned, its deploy counts in its stake).
 * For {@link leanWarnings}. Pure.
 */
export function leanStakes(
  board: { territories: readonly { territoryId: number; owner: { kind: string; playerId?: number }; armies: number | null; specialUnits?: readonly { kind: string; playerId: number }[] }[] },
  me: number,
  deploys: readonly { territoryId: number; armies: number }[],
  moves: readonly { from: number; to: number; armies: number; kind: 'attack' | 'transfer'; commander?: true }[],
): { stakeOf: (territory: number) => number; pinned: Set<number> } {
  const armies = new Map<number, number>();
  const commanders = new Set<number>();
  for (const t of board.territories) {
    if (t.owner.kind !== 'player' || t.owner.playerId !== me) continue;
    armies.set(t.territoryId, t.armies ?? 0);
    if (t.specialUnits?.some((u) => u.kind === 'commander' && u.playerId === me)) commanders.add(t.territoryId);
  }
  const add = (t: number, n: number) => {
    if (armies.has(t)) armies.set(t, armies.get(t)! + n);
  };
  const pinned = new Set<number>();
  for (const d of deploys) {
    if (d.armies <= 0) continue;
    add(d.territoryId, d.armies);
  }
  for (const m of moves) {
    pinned.add(m.from);
    add(m.from, -m.armies);
    if (m.kind === 'transfer') add(m.to, m.armies);
    if (m.commander && commanders.delete(m.from)) commanders.add(m.to);
  }
  const stakeOf = (t: number) => (commanders.has(t) ? LEAN_COMMANDER_STAKE : Math.max(0, armies.get(t) ?? 0));
  return { stakeOf, pinned };
}

/**
 * The opponents in contact this turn, by GameFeed id: those the border holds and the strikes name (the `structured:
 * true` answer's `borders` and `strikes`, before the lean caps), those a "could be taken next turn" warning names, and
 * those `near` holds — the caller passes `nearPlayers` (src/analysis/scale.ts): land within two steps of mine, one
 * move away. Pure.
 */
export function leanContact(s: Rec, warnings: readonly string[], near: Iterable<number> = []): Set<number> {
  const out = new Set<number>(near);
  for (const b of arr(s.borders)) if (typeof b.opponent === 'number') out.add(b.opponent);
  for (const r of arr(s.strikes)) if (typeof r.owner === 'number') out.add(r.owner);
  for (const { m } of matching(warnings, TAKEABLE)) out.add(Number(m[2]));
  return out;
}

/**
 * The default answer's rationale (owner, 2026-12-05, from a 12-seat game whose rationale was 55K characters):
 * - the idle-interior transfer lines (each one an order) folded into one count;
 * - two or more fogged bonus members costed at what was last seen of them (#428) into one line naming the bonuses;
 * - two or more #167 wasteland lines into one count;
 * - with `contact`, the per-opponent analysis lines kept only for opponents in it, the rest folded into one line naming
 *   the players (without it, all kept);
 * - every order's reason kept; each line cut to {@link LEAN_RATIONALE_LINE_MAX} characters, and at most
 *   {@link LEAN_RATIONALE_MAX} lines, the rest counted (`cap`).
 * `omitted` counts the lines left out by family. Pure; the other views keep every line.
 */
export function leanRationale(lines: readonly string[], opts: { contact?: ReadonlySet<number> } = {}): LeanLines {
  const idle = matching(lines, IDLE_TRANSFER);
  const fogged = matching(lines, FOGGED_MEMBER);
  const waste = matching(lines, WASTELAND);
  const far = opts.contact
    ? lines.flatMap((l, i) => {
        const p = opponentOf(l);
        return p !== undefined && !opts.contact!.has(p) ? [{ i, p }] : [];
      })
    : [];
  const bonusesOf = (ms: RegExpExecArray[]) => {
    const all = uniq(ms.flatMap((m) => m[1]!.match(/[^,]+? \(#\d+\)/g) ?? []).map((b) => b.trim()));
    return all.length > 6 ? `${all.slice(0, 6).join(', ')} and ${all.length - 6} more bonuses` : all.join(', ');
  };
  const folds = [
    foldAll('idleTransfers', idle, (ms) => `${ms.length} transfers move idle interior armies toward the front (each is in the orders).`),
    foldAll(
      'foggedMembers',
      fogged,
      (ms) => `${ms.length} fogged bonus members are costed at what was last seen of them (#428), in ${bonusesOf(ms)}; view "full" names each.`,
    ),
    foldAll(
      'wastelands',
      waste,
      (ms) =>
        `${ms.length} bonuses have fogged members that may be wastelands (#167): +${ms.reduce((n, m) => n + Number(m[1]), 0)} armies expected in all; view "full" has each.`,
    ),
    far.length
      ? {
          kind: 'opponentsNotInContact',
          drop: far.map((f) => f.i),
          summary: `${far.length} lines on players ${idList(uniq(far.map((f) => f.p)))} (not in contact this turn; view "full").`,
          anchor: far[0]!.i,
        }
      : undefined,
  ].filter((f): f is Fold => f !== undefined);
  const folded = applyFolds(lines, folds);
  const cut = folded.lines.map(cutLine);
  if (cut.length <= LEAN_RATIONALE_MAX) return { lines: cut, ...(folded.omitted ? { omitted: folded.omitted } : {}) };
  const over = cut.length - LEAN_RATIONALE_MAX;
  return { lines: cut.slice(0, LEAN_RATIONALE_MAX), omitted: addOmitted(folded.omitted, { count: over, byKind: { cap: over } })! };
}

/** The default answer's pointer for what `strategy: true`'s static text and folded lists say (view "full" keeps them). */
export const LEAN_STRATEGY_MORE =
  "The options past the first few, each option's every source, advance, foe and bonus, each alternative's orders in full, " +
  'the parts `facts` can name, the steps to build your own plan and the note on these options: view "full" with strategy: true.';

/** The most capture and hold options `strategy: true`'s default answer keeps of each kind (the rest counted; owner, 2026-12-06). */
export const LEAN_OPTIONS_MAX = 8;
/** The most sources, advances, foes faced or bonuses protected one option keeps (the most telling first, the rest counted). */
export const LEAN_OPTION_PARTS_MAX = 3;
/** The most orders an alternative plan's difference from the default lists on each side (added, dropped; the rest counted). */
export const LEAN_ALT_ORDERS_MAX = 25;
/** The most ids an alternative's captures, concessions or stress losses list (the rest counted). */
const LEAN_ALT_IDS_MAX = 10;

/** `rows` sorted by `key` (largest first, ties kept in order) and cut to `max`, with `<name>More` when any were cut. */
function topParts(rows: unknown, name: string, max: number, key: (r: Rec) => number): Rec {
  if (!Array.isArray(rows)) return {};
  const all = arr(rows);
  const sorted = all
    .map((r, i) => ({ r, i }))
    .sort((a, b) => key(b.r) - key(a.r) || a.i - b.i)
    .map((x) => x.r);
  return { [name]: sorted.slice(0, max), ...(all.length > max ? { [`${name}More`]: all.length - max } : {}) };
}

/** A list cut to `max`, with `<name>More` when any were cut. */
function capList(v: unknown, name: string, max = LEAN_ALT_IDS_MAX): Rec {
  if (!Array.isArray(v)) return v === undefined ? {} : { [name]: v };
  return { [name]: v.slice(0, max), ...(v.length > max ? { [`${name}More`]: v.length - max } : {}) };
}

/** One capture option of `strategy: true`, its sources (most to spare first) and advances (most valuable first) cut. */
const leanCaptureOption = (c: Rec): Rec => ({
  ...c,
  ...topParts(c.from, 'from', LEAN_OPTION_PARTS_MAX, (f) => num(f.spare)),
  ...topParts(c.advances, 'advances', LEAN_OPTION_PARTS_MAX, (a) => num(a.value)),
});
/** One hold option, the foes it faces (largest stacks first) and the bonuses it protects (most valuable first) cut. */
const leanHoldOption = (h: Rec): Rec => ({
  ...h,
  ...topParts(h.facing, 'facing', LEAN_OPTION_PARTS_MAX, (f) => num(f.stacks)),
  ...topParts(h.protects, 'protects', LEAN_OPTION_PARTS_MAX, (p) => num(p.value)),
});

/** An alternative plan's orders, one string each (`deploy N on T`, `F->T N kind`), deploys first. */
function orderStrings(a: Rec): string[] {
  return [
    ...arr(a.deploys).map((d) => `deploy ${String(d.armies)} on ${String(d.territoryId)}`),
    ...arr(a.moves).map((m) => `${String(m.from)}->${String(m.to)} ${String(m.armies)} ${String(m.kind)}`),
  ];
}

/** What is in `a` and not in `b`, counted as a multiset, in `a`'s order. */
function minus(a: readonly string[], b: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const x of b) left.set(x, (left.get(x) ?? 0) + 1);
  return a.filter((x) => {
    const n = left.get(x) ?? 0;
    if (n > 0) left.set(x, n - 1);
    return n === 0;
  });
}

/**
 * One alternative plan of `strategy: true`, folded: the default plan's orders are the answer's `orders` (counted here,
 * not repeated); another plan's are its difference from the default's (`vsDefault`: the orders it adds and drops, each
 * side capped at {@link LEAN_ALT_ORDERS_MAX} and counted); its captures, concessions and stress losses capped.
 */
function leanAlternative(a: Rec, base: readonly string[] | undefined): Rec {
  const { deploys, moves, expected, conceded, stress, ...rest } = a;
  const side = (xs: string[], name: string): Rec => ({
    [name]: xs.slice(0, LEAN_ALT_ORDERS_MAX),
    ...(xs.length > LEAN_ALT_ORDERS_MAX ? { [`${name}More`]: xs.length - LEAN_ALT_ORDERS_MAX } : {}),
  });
  const mine = orderStrings(a);
  // With no default alternative to point at or diff against, the plan's own orders stay whole.
  const orders =
    a.name === 'default'
      ? { orders: "the plan's `orders`" }
      : base === undefined
        ? { deploys, moves }
        : { vsDefault: { ...side(minus(mine, base), 'added'), ...side(minus(base, mine), 'dropped') } };
  const worst = isRecord(stress) && isRecord(stress.worst) ? stress.worst : undefined;
  return {
    ...rest,
    ...orders,
    deployCount: arr(a.deploys).length,
    moveCount: arr(a.moves).length,
    ...(isRecord(expected) ? { expected: { ...expected, ...capList(expected.captures, 'captures'), ...capList(expected.bonusesCompleted, 'bonusesCompleted') } } : {}),
    ...capList(conceded, 'conceded'),
    ...(isRecord(stress)
      ? { stress: { ...stress, ...(worst ? { worst: { ...worst, ...capList(worst.lost, 'lost'), ...capList(worst.capturesFailed, 'capturesFailed') } } : {}) } }
      : {}),
  };
}

/** A ranked option list cut to {@link LEAN_OPTIONS_MAX}, each option slimmed, with `<name>More` when any were cut. */
function leanOptionList(v: unknown, name: string, one: (r: Rec) => Rec): Rec {
  if (!Array.isArray(v)) return v === undefined ? {} : { [name]: v };
  const all = arr(v);
  return { [name]: all.slice(0, LEAN_OPTIONS_MAX).map(one), ...(all.length > LEAN_OPTIONS_MAX ? { [`${name}More`]: all.length - LEAN_OPTIONS_MAX } : {}) };
}

/**
 * `strategy: true`'s block in the default answer (owner, 2026-12-05: the static menu text one pointer; 2026-12-06,
 * "Fold both": a big game's answer was 86K characters). The capture and hold options keep their first
 * {@link LEAN_OPTIONS_MAX} (as ranked), each with its {@link LEAN_OPTION_PARTS_MAX} most telling sources, advances, foes
 * and bonuses; the alternatives keep their expectations and stress, the default's orders pointing to `orders` and
 * another's told as its difference from them. Every cut is counted (`…More`). Pure; view "full" keeps it whole.
 */
export function leanStrategy(v: Rec): Rec {
  const { available: _a, steps: _s, note: _n, options, alternatives, ...rest } = v;
  const opts = isRecord(options)
    ? (() => {
        const { captures, holds, ...other } = options;
        return { ...other, ...leanOptionList(captures, 'captures', leanCaptureOption), ...leanOptionList(holds, 'holds', leanHoldOption) };
      })()
    : options;
  const alts = arr(alternatives);
  const def = alts.find((a) => a.name === 'default');
  const base = def ? orderStrings(def) : undefined;
  return {
    ...rest,
    ...(options !== undefined ? { options: opts } : {}),
    ...(alternatives !== undefined ? { alternatives: Array.isArray(alternatives) ? alts.map((a) => leanAlternative(a, base)) : alternatives } : {}),
    more: LEAN_STRATEGY_MORE,
  };
}

/**
 * The lists and figures of the default answer, from the `structured: true` answer `s`: income and next income,
 * opponents (estimate, source, range, coverage), the weak borders (not holdable against the whole deploy, or not
 * judged), free captures (with the bonuses each completes), the bonus holds that need a decision (completing this turn,
 * or held and not holdable), strikes (need, needIfReinforced, eliminates, sure), bonuses at risk, conceded borders,
 * the commander, the outlook and the orders.
 */
export function leanLists(s: Rec): Rec {
  const opponents = arr(s.opponents).map((o) => ({
    player: isRecord(o.player) ? o.player.id : null,
    estimate: o.estimate,
    source: o.source,
    ...(isRecord(o.range) ? { range: [o.range.low, o.range.high] } : {}),
    ...(o.coverage !== undefined ? { coverage: o.coverage } : {}),
    ...(o.cardBonus !== undefined ? { cardBonus: o.cardBonus } : {}),
    ...(isRecord(o.calibration) ? { calibration: o.calibration } : {}),
  }));
  const weak = arr(s.borders)
    .filter((b) => b.holdable !== true)
    .map((b) => ({
      territory: ref(b.territory),
      armies: b.armies,
      opponent: b.opponent,
      short: b.shortVsDeploy,
      holdable: b.holdable,
    }));
  const captures = arr(s.freeCaptures).map((c) => {
    const completes = arr(c.bonuses)
      .filter((b) => b.completes === true)
      .map((b) => ref(b));
    return {
      territory: ref(c.territory),
      attackers: c.attackers,
      from: ref(c.from),
      ...(num(c.deploy) > 0 ? { deploy: c.deploy } : {}),
      ...(completes.length ? { completes } : {}),
    };
  });
  // Every capture that completes a bonus is kept; the others fill up to the cap, in the brief's order.
  let others = 0;
  const keptCaptures = captures.filter((c) => {
    if (c.completes) return true;
    others++;
    return others <= LEAN_LIST_MAX;
  });
  const capturesMore = captures.length - keptCaptures.length + num(s.freeCapturesMore);
  const decide = arr(s.bonusHolds).filter((b) => b.status === 'completing' || (b.status === 'held' && b.holdable === false));
  const holds = decide.slice(0, LEAN_HOLDS_MAX).map((b) => ({
    bonus: ref(b.bonus),
    value: b.value,
    status: b.status,
    holdable: b.holdable,
    ...(b.cost !== undefined && b.cost !== null ? { cost: b.cost } : {}),
  }));
  const holdsOmitted = arr(s.bonusHolds).length - holds.length;
  const strikes = arr(s.strikes).map((r) => ({
    territory: ref(r.territory),
    owner: r.owner,
    ...(arr(r.sources)[0] ? { from: ref(arr(r.sources)[0]!.from) } : {}),
    need: r.need,
    needIfReinforced: r.needIfReinforced,
    ...(r.eliminates !== undefined ? { eliminates: r.eliminates } : {}),
    sure: r.sure,
    ...(typeof r.sureWithDeploy === 'number' ? { sureWithDeploy: r.sureWithDeploy } : {}),
    ...(Array.isArray(r.unseen) && r.unseen.length ? { unseen: r.unseen.length } : {}),
    valuePerArmy: r.valuePerArmy,
  }));
  const strikesMore = Math.max(0, strikes.length - LEAN_STRIKES_MAX) + num(s.strikesMore);
  return {
    income: s.income,
    ...(s.cardArmies !== undefined ? { cardArmies: s.cardArmies } : {}),
    nextIncome: s.nextIncome,
    ...(s.nextIncomeLow !== undefined ? { nextIncomeLow: s.nextIncomeLow } : {}),
    opponents,
    weakBorders: weak.slice(0, LEAN_LIST_MAX),
    ...(weak.length > LEAN_LIST_MAX ? { weakBordersMore: weak.length - LEAN_LIST_MAX } : {}),
    ...(typeof s.bordersMore === 'number' ? { bordersUnlisted: s.bordersMore } : {}),
    freeCaptures: keptCaptures,
    ...(capturesMore ? { freeCapturesMore: capturesMore } : {}),
    bonusHolds: holds,
    ...(holdsOmitted ? { bonusHoldsOmitted: holdsOmitted } : {}),
    strikes: strikes.slice(0, LEAN_STRIKES_MAX),
    ...(strikesMore ? { strikesMore } : {}),
    bonusesAtRisk: arr(s.bonusesAtRisk).map((b) => b.id),
    conceded: Array.isArray(s.conceded) ? s.conceded : [],
    ...(isRecord(s.commander) ? { commander: s.commander } : {}),
    ...(isRecord(s.outlook) ? { outlook: s.outlook } : {}),
    orders: Array.isArray(s.orders) ? s.orders : [],
  };
}

/**
 * Live-play item 6: the plan's skipped completions folded into one line for the default answer (each bonus by name
 * and id, its value and cost, the reason code, a hold cost above 0, and who retakes it with what); the rationale keeps
 * each one's full line. Absent with none.
 */
export function leanSkipped(skipped: readonly SkippedCompletion[] | undefined): string | undefined {
  if (!skipped?.length) return undefined;
  const one = (e: SkippedCompletion) =>
    [
      `${e.name} (${e.bonus}) +${e.value} for ${e.cost}`,
      e.reason,
      ...(e.holdCost > 0 ? [`hold ${e.holdCost}`] : []),
      ...(e.retakenBy ? [`player ${e.retakenBy.player} retakes with ${e.retakenBy.take}`] : []),
    ].join(', ');
  return `${skipped.length} completion${skipped.length === 1 ? '' : 's'} within reach not made (the rationale says why): ${skipped.map(one).join('; ')}.`;
}

/** The card part of the default answer: only what the plan plays, discards or advises; absent when none. */
export function leanCards(c: { plays: unknown[]; discards: unknown[]; playRequired: boolean; advice?: unknown; handReadable?: false }): Rec | undefined {
  const advice = isRecord(c.advice) && Object.keys(c.advice).length ? c.advice : undefined;
  if (!c.plays.length && !c.discards.length && !advice && !c.playRequired && c.handReadable !== false) return undefined;
  return {
    ...(c.plays.length ? { plays: c.plays } : {}),
    ...(c.discards.length ? { discards: c.discards } : {}),
    ...(c.playRequired ? { playRequired: true } : {}),
    ...(c.handReadable === false ? { handReadable: false } : {}),
    ...(advice ? { advice } : {}),
  };
}

/**
 * A card plan beside the plain one (`airliftPlan`, `bombPlan`, `blockadePlan`) without its static note; none when it
 * found none. The Airlift and Bomb plans, and an Emergency Blockade's, are planned again on a changed board, so their
 * deploys and moves are their own: their `orders` stay whole (#932). Only a plain Blockade's `orders` are the plain
 * plan's plus its card play (owner, 2026-12-05): there only the card plays stay, as `cardOrders`, with `orderCount` the
 * orders it would send in all (view "full" has them).
 */
export function leanCardPlans(plans: readonly (Rec | undefined)[]): Rec {
  const out: Rec = {};
  for (const p of plans) {
    if (!p) continue;
    for (const [k, v] of Object.entries(p)) {
      if (!k.endsWith('Plan') || !isRecord(v)) continue;
      const { note: _note, orders, ...rest } = v;
      const repeatsPlain = k === 'blockadePlan' && v.card === 'Blockade' && Array.isArray(orders);
      out[k] = repeatsPlain
        ? { ...rest, cardOrders: arr(orders).filter((o) => o.kind === 'card'), orderCount: (orders as unknown[]).length }
        : { ...rest, ...(orders !== undefined ? { orders } : {}) };
    }
  }
  return out;
}

/** One relation as the planner reported it (`plan.relations`, the full view's), the fields the default answer reads. */
type RelationViewIn = Pick<PlanRelationView, 'player' | 'agreement' | 'state' | 'card' | 'mod' | 'endsTurn' | 'enforcedUntil' | 'flags'>;
/** One relation as the planner was given it (`PlanInput.relations`): its own state under `ignored`, the handover, the cover. */
type RelationIn = Pick<PlanRelation, 'player' | 'agreement' | 'card' | 'mod' | 'state' | 'endsTurn' | 'handover' | 'coveredMine' | 'coveredTheirs'>;

const sameRelation = (v: RelationViewIn, r: RelationIn) => v.player === r.player && v.agreement === r.agreement && v.card === r.card && v.mod === r.mod;

/**
 * The default answer's `relations`: one row per partner whose agreement binds this turn, or that broke it, from the
 * plan's own relations (the full view's): the partner's GameFeed id, `kind` (`truce`; `pact`, an n-way truce read
 * pairwise; `card`, a Diplomacy card; `mod`, a Diplomacy 2 alliance), the agreement id, `state` (`active`, `notice` with
 * `endsTurn` — the first turn it no longer binds — or `broken`), `scope` (`all`, the number of territories, the bonus
 * ids; the covered counts when the ledger's terms are not at hand) and the watch flags as codes (`handover` added for
 * #726's). Outside a free-for-all the planner reports `ignored`, but the agreement still binds (T1): its own state is
 * read from the input. Over and teammates are left out. Absent when none. Pure.
 */
export function leanRelations(
  views: readonly RelationViewIn[] | undefined,
  inputs: readonly RelationIn[],
  scopeOf: (agreement: string) => AgreementScope | undefined,
  turn?: number | null,
): Rec[] | undefined {
  const rows: Rec[] = [];
  for (const v of views ?? []) {
    const input = inputs.find((r) => sameRelation(v, r));
    let state: 'active' | 'notice' | 'broken';
    let endsTurn = v.endsTurn;
    if (v.state === 'active' || v.state === 'notice' || v.state === 'broken') state = v.state;
    else if (v.state === 'ignored' && input) {
      if (input.state === 'notice' && input.endsTurn !== undefined && turn != null && turn >= input.endsTurn) continue;
      state = input.state;
      endsTurn = input.endsTurn;
    } else continue;
    const kind = v.agreement ? (v.agreement.startsWith('p') ? 'pact' : 'truce') : v.card ? 'card' : 'mod';
    const terms = v.agreement ? scopeOf(v.agreement) : 'all';
    const scope =
      terms === 'all'
        ? 'all'
        : terms && 'territories' in terms
          ? { territories: terms.territories.length }
          : terms
            ? { bonuses: terms.bonuses }
            : input
              ? { covered: { mine: input.coveredMine.length, theirs: input.coveredTheirs.length } }
              : null;
    const flags = [...v.flags, ...(input?.handover ? ['handover'] : [])];
    rows.push({
      player: v.player,
      kind,
      ...(v.agreement ? { agreement: v.agreement } : {}),
      state,
      ...(state === 'notice' && endsTurn !== undefined ? { endsTurn } : {}),
      ...(v.enforcedUntil !== undefined ? { enforcedUntil: v.enforcedUntil } : {}),
      scope,
      ...(flags.length ? { flags } : {}),
    });
  }
  return rows.length ? rows : undefined;
}

/** The default answer's `intel`: how many stored avoid promises the plan applied; absent when none. Pure. */
export function leanIntel(report: IntelReport | undefined): Rec | undefined {
  if (!report) return undefined;
  const t = report.applied.avoidTerritories.length;
  const p = report.applied.avoidPlayers.length;
  return t || p ? { ...(t ? { avoidTerritories: t } : {}), ...(p ? { avoidPlayers: p } : {}) } : undefined;
}

/** The default answer's `mods`, from the settings' mod ids alone (no request): a known mod's name and short note. Pure. */
export function leanMods(modIds: readonly number[] | undefined): Rec[] | undefined {
  if (!modIds?.length) return undefined;
  return modIds.map((id) => {
    const k = modPlugin(id);
    return k ? { id, name: k.name, note: k.short } : { id };
  });
}

/** The tracker's out-of-sight lines (src/analysis/opponents.ts), one per case. */
const OUT_OF_SIGHT =
  /^Player (.+) has been (out of sight .+?) and has received at least (\d+) armies since the game started \(.*\); it could be banking (a stack larger than your largest|more than your total visible armies) \((\d+)\)\.$/;

/**
 * The tracker's out-of-sight warnings folded into one line per player: its GameFeed id (`idOf`, from the name the line
 * carries; the name when it does not resolve), how long it has been out of sight, what it has received, and the worst
 * case the separate lines gave (more than my total visible armies over a stack larger than my largest). At the first
 * one's place; every other line unchanged. The default answer only: the other views keep the tracker's lines. Pure.
 */
export function leanFogWarnings(lines: readonly string[], idOf: (name: string) => number | undefined): string[] {
  const groups = new Map<string, { who: string; sight: string; received: string; worst: string; figure: string }>();
  const keys = lines.map((l) => {
    const m = OUT_OF_SIGHT.exec(l);
    if (!m) return undefined;
    const [, name, sight, received, worst, figure] = m as unknown as [string, string, string, string, string, string];
    const key = `${name}\u0000${sight}\u0000${received}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { who: String(idOf(name) ?? name), sight, received, worst, figure });
    else if (worst.startsWith('more')) Object.assign(g, { worst, figure });
    return key;
  });
  const said = new Set<string>();
  const out: string[] = [];
  lines.forEach((l, i) => {
    const key = keys[i];
    if (key === undefined) {
      out.push(l);
      return;
    }
    if (said.has(key)) return;
    said.add(key);
    const g = groups.get(key)!;
    out.push(`Player ${g.who} has been ${g.sight} and has received at least ${g.received} armies: it could be banking ${g.worst} (${g.figure}).`);
  });
  return out;
}
