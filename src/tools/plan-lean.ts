// warapp_plan_turn's default answer (owner, 2026-12-04, from a usage audit: the play loop reads a handful of fields
// and the old compact answer had a median of 29 KB). Built from the `structured: true` answer (src/tools/plan-brief.ts),
// so the figures are the same ones, slimmed: ids and `Name (id)` strings, the lists capped with what was left out
// counted. Pure; report only (the plan and its orders are the same in every view).
import type { IntelReport } from '../analysis/intel.js';
import type { PlanRelation, PlanRelationView } from '../analysis/plan/shared.js';
import type { AgreementScope } from '../analysis/relations.js';
import { KNOWN_MODS } from '../known-mods.js';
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

/**
 * The rationale with the idle-interior transfer lines (each one an order) folded into one count, and each line cut to
 * {@link LEAN_RATIONALE_LINE_MAX} characters. Warnings are never cut.
 */
export function leanRationale(lines: readonly string[]): string[] {
  const idle = lines.filter((l) => IDLE_TRANSFER.test(l)).length;
  const out: string[] = [];
  let said = false;
  for (const l of lines) {
    if (idle < 2 || !IDLE_TRANSFER.test(l)) out.push(cutLine(l));
    else if (!said) {
      out.push(`${idle} transfers move idle interior armies toward the front (each is in the orders).`);
      said = true;
    }
  }
  return out;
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

/** A card plan beside the plain one (`airliftPlan`, `bombPlan`, `blockadePlan`) without its static note; none when it found none. */
export function leanCardPlans(plans: readonly (Rec | undefined)[]): Rec {
  const out: Rec = {};
  for (const p of plans) {
    if (!p) continue;
    for (const [k, v] of Object.entries(p)) {
      if (!k.endsWith('Plan') || !isRecord(v)) continue;
      const { note: _note, ...rest } = v;
      out[k] = rest;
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
    const k = KNOWN_MODS.get(id);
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
