// #970 (gameplay session 2026-12-06): a strike on an opponent read from a thin share of its frontier is warned of when
// it is short of what the fog can hide. Live, a 3-player FFA opponent tracked at ~17 income from about a third of its
// frontier really earned 80+; a 65-army strike on its visible 24 met a hidden stack and killed only ~34.
//
// WARN ONLY (owner decision 2026-12-06): a first version dropped, topped up and replanned such strikes; the 3-player FFA
// arena under fog with big bonuses went against it (the legacy seat better on outcome 9/2 and standing 30/11), so no
// order changes. Before any sizing change the open step is a cap on the hidden allowance from the armies the opponent
// received less those seen, which the planner cannot draw yet (it keeps no income history beside the track).
//
// "Thin": its tracked frontier coverage (`EnemyDeployEstimate.coverage.share`, #294) is measured and under
// THIN_READ_COVERAGE (0.4, the surrender line's `SURRENDER_EVIDENCE_COVERAGE`, src/analysis/outlook.ts: one thin
// label). An unmeasured coverage (no usable track) is not thin here: every opening turn would be. A known income (#368)
// or a caller's `enemyDeploy` replaces the estimate, so neither is thin either.
//
// The size, on its territory `t`: the defenders shown, plus its stacks beside `t` that can move in first (#593's
// gather, each less its guard, a commander as 7), plus for each neighbour of `t` whose owner the fog hides, or that is
// its own with its armies hidden, its largest movable stack in view (a stack it could hold there), plus its deploy at
// the high end of #368's thin-evidence range (`thinEvidence.upper`: the fog prior whole, or #419's pace) with its card
// on top, never below its estimate.
//
// The planner (planPass, before #277) and the sure strikes (#813) add one warning per attack short of that size
// (`thinShortWarning`); warapp_check_plan says the same for each given attack on such a territory (`thinAttacks`).
// `experiments: ['legacy-thin-strikes']` turns the planner's warning off (the golden proof that orders are unchanged).
import type { BoardState, TerritoryState } from '../../board.js';
import { armiesForChance, specialUnitStrength } from '../combat.js';
import { type MapGraph, neighborsOf } from '../graph.js';
import { type BriefSettings, captureChance, combatOf } from '../turn-brief.js';
import type { EnemyDeployEstimate, PlanOptions } from './shared.js';

/** The frontier coverage under which an opponent's read is thin (= `SURRENDER_EVIDENCE_COVERAGE`; a test pins it). */
export const THIN_READ_COVERAGE = 0.4;

/** `PlanOptions.experiments` entry that leaves #970's warning out (byte-identical to before: the golden proof). */
export const LEGACY_THIN_STRIKES = 'legacy-thin-strikes';

/** Whether the planner warns of #970 on a plan with these options. */
export const thinStrikesOn = (opts: Pick<PlanOptions, 'experiments' | 'enemyDeploy'> | undefined): boolean =>
  opts?.experiments?.includes(LEGACY_THIN_STRIKES) !== true && opts?.enemyDeploy === undefined;

/** A thin read: the coverage, #368's range and the deploy at its high end (card included). */
export interface ThinRead {
  player: number;
  coverage: number;
  lower: number;
  upper: number;
  /** Its deploy at the high end of the range: its estimate less its income plus `upper`, never below the estimate. */
  deploy: number;
}

/** Whether `e`'s read is thin, and what it may deploy then; `undefined` when it is not (or is known). */
export function thinReadOf(e: EnemyDeployEstimate | undefined): ThinRead | undefined {
  if (!e || e.known) return undefined;
  const coverage = e.coverage?.share;
  if (coverage === undefined || coverage === null || !(coverage < THIN_READ_COVERAGE)) return undefined;
  const z = e.thinEvidence;
  const card = e.card?.armies ?? 0;
  const income = Math.max(0, e.estimate - card);
  const upper = Math.max(z?.upper ?? income, income);
  const lower = z?.lower ?? income;
  return { player: e.playerId, coverage, lower, upper, deploy: Math.max(e.estimate, e.estimate - income + upper) };
}

/** A strike's size on a thin-read opponent's territory. */
export interface ThinSizing extends ThinRead {
  territory: number;
  defenders: number;
  /** Its stacks beside the territory, movable armies (less the guard, units counted), moving in first. */
  gather: number;
  gatherFrom: number[];
  /** The neighbours whose owner the fog hides, or its own with hidden armies. */
  hidden: number[];
  /** The allowance per hidden neighbour: its largest movable stack in view. */
  perHidden: number;
  /** The deploy that reaches the territory (Local Deployment may bound it). */
  deployHere: number;
  /** defenders + gather + hidden × perHidden + deployHere. */
  total: number;
}

export interface ThinSizingInput {
  graph: MapGraph;
  territories: ReadonlyMap<number, TerritoryState>;
  isMine: (id: number) => boolean;
  guard: number;
  t: number;
  /** The defence of `t` as the caller counts it (a commander as 7). */
  defenders: number;
  read: ThinRead;
  /** What of a deploy `figure` can land on `t` (Local Deployment); the figure itself by default. */
  deployAt?: (figure: number) => number;
}

/** {@link ThinSizing} for the attack on `t`. */
export function thinSizing(o: ThinSizingInput): ThinSizing {
  const { graph, territories, isMine, guard, t, read } = o;
  const p = read.player;
  const movable = (x: TerritoryState) => Math.max(0, (x.armies ?? 0) - guard) + specialUnitStrength(x.specialUnits);
  let perHidden = 0;
  for (const x of territories.values())
    if (x.owner.kind === 'player' && x.owner.playerId === p && x.armies !== null) perHidden = Math.max(perHidden, movable(x));
  let gather = 0;
  const gatherFrom: number[] = [];
  const hidden: number[] = [];
  for (const n of [...neighborsOf(graph, t)].sort((a, b) => a - b)) {
    if (isMine(n)) continue;
    const x = territories.get(n);
    if (!x || x.owner.kind === 'unknown') {
      hidden.push(n);
      continue;
    }
    if (x.owner.kind !== 'player' || x.owner.playerId !== p) continue;
    if (x.armies === null) {
      hidden.push(n);
      continue;
    }
    const m = movable(x);
    if (m > 0) {
      gather += m;
      gatherFrom.push(n);
    }
  }
  const deployHere = Math.min(read.deploy, Math.max(0, o.deployAt ? o.deployAt(read.deploy) : read.deploy));
  const total = o.defenders + gather + hidden.length * perHidden + deployHere;
  return { ...read, territory: t, defenders: o.defenders, gather, gatherFrom, hidden, perHidden, deployHere, total };
}

/** "thin read on player P (N% of its frontier): this strike assumes …" (no trailing full stop). */
export function thinLine(s: ThinSizing): string {
  const parts = [`${s.defenders} defender${s.defenders === 1 ? '' : 's'}`];
  if (s.gather > 0) parts.push(`${s.gather} moved in from its stacks beside it`);
  if (s.hidden.length)
    parts.push(
      `${s.hidden.length * s.perHidden} from the ${s.hidden.length} neighbour${s.hidden.length === 1 ? '' : 's'} the fog hides (~${s.perHidden} each, its largest stack in view)`,
    );
  const range = s.lower < s.upper ? `the high end of its ~${s.lower}–${s.upper} range` : `its ~${s.upper} income`;
  parts.push(
    s.deployHere < s.deploy
      ? `its ~${s.deployHere} deploy that can land there (Local Deployment: of ~${s.deploy}, ${range})`
      : `its ~${s.deployHere} deploy (${range})`,
  );
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]!;
  return `thin read on player ${s.player} (${Math.round(s.coverage * 100)}% of its frontier): this strike assumes ${list}, ${s.total} in all`;
}

/** One attack of given orders on a thin-read opponent's territory (warapp_check_plan). */
export interface ThinAttack {
  territory: number;
  player: number;
  /** What these orders send there (a percentage order counts nothing: `percent`). */
  sent: number;
  percent: boolean;
  /** The fewest that take its {@link ThinSizing.total} at the planner's win chance; `null` when none do. */
  need: number | null;
  sizing: ThinSizing;
}

/**
 * #970 for warapp_check_plan: each attack of `moves` on a territory of an opponent whose read is thin, sized as the
 * planner sizes it (no Local Deployment bound: the whole high deploy), by territory id.
 */
export function thinAttacks(o: {
  graph: MapGraph;
  board: BoardState;
  mine: ReadonlySet<number>;
  moves: readonly { from: number; to: number; armies: number; mode?: string; byPercent?: boolean }[];
  estimates: readonly EnemyDeployEstimate[];
  settings: BriefSettings;
  /** A teammate or me: never thin-checked. */
  friend: (player: number) => boolean;
}): ThinAttack[] {
  const territories = new Map(o.board.territories.map((t) => [t.territoryId, t]));
  const byPlayer = new Map(o.estimates.map((e) => [e.playerId, e]));
  const guard = o.settings.oneArmyStandsGuard === false ? 0 : 1;
  const out: ThinAttack[] = [];
  for (const t of [...new Set(o.moves.map((m) => m.to))].sort((a, b) => a - b)) {
    const st = territories.get(t);
    if (o.mine.has(t) || st?.owner.kind !== 'player' || o.friend(st.owner.playerId) || st.armies === null) continue;
    const read = thinReadOf(byPlayer.get(st.owner.playerId));
    if (!read) continue;
    const at = o.moves.filter((m) => m.to === t && m.mode !== 'transfer-only');
    if (!at.length) continue;
    const sizing = thinSizing({
      graph: o.graph,
      territories,
      isMine: (x) => o.mine.has(x),
      guard,
      t,
      defenders: st.armies + specialUnitStrength(st.specialUnits),
      read,
    });
    out.push({
      territory: t,
      player: read.player,
      sent: at.reduce((n, m) => n + (m.byPercent ? 0 : m.armies), 0),
      percent: at.some((m) => m.byPercent === true),
      need: armiesForChance(sizing.total, captureChance(o.settings), combatOf(o.settings)),
      sizing,
    });
  }
  return out;
}

/** warapp_check_plan's line for one {@link ThinAttack}; `name` names a territory ("Name (#id)"). */
export function thinAttackWarning(a: ThinAttack, name: (t: number) => string): string {
  const head = `Attack on ${name(a.territory)}: ${thinLine(a.sizing)}`;
  if (a.need === null) return `${head}: no attack takes it then (#970).`;
  if (a.percent) return `${head}: ${a.need} take it then, and a percentage order sends an amount not known in advance (#970).`;
  return a.sent >= a.need
    ? `${head}; the ${a.sent} these orders send take it even so (#970).`
    : `${head}: ${a.need} take it then, and these orders send ${a.sent} (#970).`;
}

/**
 * The planner's warning for an attack of `sent` on a thin-read opponent's territory (`name`, "Name (#id)") that `need`
 * (the fewest that take {@link ThinSizing.total}; `null`: none do) is above; `undefined` when it sends enough.
 */
export function thinShortWarning(name: string, s: ThinSizing, need: number | null, sent: number): string | undefined {
  if (need !== null && sent >= need) return undefined;
  const taken = need === null ? 'no attack takes it then' : `${need} take it then`;
  return `Attack on ${name}: ${thinLine(s)}: ${taken}, and it sends ${sent} (#970).`;
}

// #999 (gameplay session 2026-12-10): on a big map, with a third of a 1v1 opponent's frontier in view, the warning above
// fired on nearly every attack — 1–3-army grabs of 0–1-army territories included — and turn agents learned to skip it.
// A strike that sends little loses little if the fog holds more than it shows, so the warning scales with the stakes:
// one sending at most `thinSmallBound(income)` armies (a known amount: never a percentage order) gets no line of its own;
// those still short are counted in one summary line, and those sending enough say nothing. The rest warn as before.

/** A strike sending at most this many armies is small whatever my income (#999). */
export const THIN_SMALL_ARMIES = 3;
/** …or at most this share of my income, rounded down (#999: a tenth is not yet material). */
export const THIN_SMALL_INCOME_SHARE = 0.1;
/** …but never more than this many armies: a big income's tenth is no small strike (#999 review: 124 on 1,247). */
export const THIN_SMALL_MAX = 20;
/** The summary names at most this many small strikes; the rest are counted. */
export const THIN_SMALL_LISTED = 8;

/** The most a strike may send and still be small (#999). */
export const thinSmallBound = (income: number): number =>
  Math.max(THIN_SMALL_ARMIES, Math.min(THIN_SMALL_MAX, Math.floor(THIN_SMALL_INCOME_SHARE * Math.max(0, income))));

/** Whether a strike sending `sent` (a known amount) is small on an income of `income` (#999). */
export const isSmallThinStrike = (sent: number, income: number, percent = false): boolean => !percent && sent <= thinSmallBound(income);

/** One small strike short of its thin size, for {@link thinSmallSummary}. */
export interface SmallThinStrike {
  territory: number;
  player: number;
  sent: number;
}

/**
 * The one line for the small strikes short of their thin size (#999); `undefined` with none. `name` names a territory
 * ("Name (#id)").
 */
export function thinSmallSummary(small: readonly SmallThinStrike[], income: number, name: (t: number) => string): string | undefined {
  if (!small.length) return undefined;
  const sorted = [...small].sort((a, b) => a.territory - b.territory);
  const total = sorted.reduce((n, s) => n + s.sent, 0);
  const players = [...new Set(sorted.map((s) => s.player))].sort((a, b) => a - b);
  const listed = sorted.slice(0, THIN_SMALL_LISTED).map((s) => `${name(s.territory)} ${s.sent}`);
  const more = sorted.length > THIN_SMALL_LISTED ? `, and ${sorted.length - THIN_SMALL_LISTED} more` : '';
  const n = sorted.length;
  return (
    `${n} small strike${n === 1 ? '' : 's'} on a thin read (player${players.length === 1 ? '' : 's'} ${players.join(', ')}), ` +
    `${total} arm${total === 1 ? 'y' : 'ies'} at risk in all: ${listed.join(', ')}${more}. Each sends at most ${thinSmallBound(income)} ` +
    `(${THIN_SMALL_ARMIES} armies or a tenth of my income, at most ${THIN_SMALL_MAX}) and is short of what the fog may hide, but loses little if it fails (#970, #999).`
  );
}

/**
 * warapp_check_plan's #970 lines for its {@link ThinAttack}s (#999): a line each for the strikes that are not small, then
 * one summary line for the small ones short of their thin size; a small one sending enough says nothing.
 */
export function thinCheckLines(hits: readonly ThinAttack[], income: number, name: (t: number) => string): string[] {
  const small = hits.filter((a) => isSmallThinStrike(a.sent, income, a.percent));
  const summary = thinSmallSummary(
    small.filter((a) => a.need === null || a.sent < a.need),
    income,
    name,
  );
  return [...hits.filter((a) => !small.includes(a)).map((a) => thinAttackWarning(a, name)), ...(summary ? [summary] : [])];
}
