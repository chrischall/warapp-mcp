// #970 (gameplay session 2026-12-06): a strike on an opponent read from a thin share of its frontier is sized for what
// the fog can hide, not for its visible armies alone. Live, a 3-player FFA opponent tracked at ~17 income from about a
// third of its frontier really earned 80+; a 65-army strike on its visible 24 met a hidden stack and killed only ~34.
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
// on top, never below its estimate. No cap from the armies it received less those seen: the planner keeps no income
// history beside the track, so that bound is not drawn.
//
// The planner (planPass, after the #226 margins) tops an attack up to that size from idle armies at its source. Short
// of it, a strike the plan counts on landing whatever its owner deploys first (sized for that deploy: a break, a lead
// strike, a finishing blow, #120's size-up, #240's repulsed size — `worstCase`) is dropped and the turn planned again
// with it no target (`PlanInput.thinSkip`); an attack sized only for what is seen (already warned as assuming no
// reinforcement: a gamble the plan does not count on) is kept and flagged with the same line, as is one later orders
// go on from (Multi-Attack). A commander strike (rule 1s) is left alone. The sure strikes (#813) never go below the
// size. warapp_check_plan says the same line for each given attack on such a territory. `PlanOptions.thinStrikes: false` or
// `experiments: ['legacy-thin-strikes']` turns it off (byte-identical to before).
import type { BoardState, TerritoryState } from '../../board.js';
import { armiesForChance, specialUnitStrength } from '../combat.js';
import { type MapGraph, neighborsOf } from '../graph.js';
import { type BriefSettings, captureChance, combatOf } from '../turn-brief.js';
import type { EnemyDeployEstimate, PlanOptions } from './shared.js';

/** The frontier coverage under which an opponent's read is thin (= `SURRENDER_EVIDENCE_COVERAGE`; a test pins it). */
export const THIN_READ_COVERAGE = 0.4;

/** `PlanOptions.experiments` entry that sizes strikes as before #970 (research: the arena's paired runs). */
export const LEGACY_THIN_STRIKES = 'legacy-thin-strikes';

/** At most this many replans carrying the dropped strikes (`PlanInput.thinSkip`). */
export const THIN_PASSES = 2;

/** Whether #970 runs on a plan with these options. */
export const thinStrikesOn = (opts: Pick<PlanOptions, 'thinStrikes' | 'experiments' | 'enemyDeploy'> | undefined): boolean =>
  opts?.thinStrikes !== false && opts?.experiments?.includes(LEGACY_THIN_STRIKES) !== true && opts?.enemyDeploy === undefined;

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
