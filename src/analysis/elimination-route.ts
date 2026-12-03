// #818: a multi-turn elimination route. Pure and deterministic (ties on ascending ids); report only — no planner
// decision reads it, so the golden corpus is unchanged.
//
// - `eliminationRoute`: for one opponent, turn by turn up to `ELIMINATION_HORIZON` turns, which of its territories in
//   view I can take with my income plus my stacks beside them, assuming it deploys its whole income each turn on its
//   biggest stack beside my land (deploys run before attacks). Each capture is sized as warapp_plan_turn's brief sizes a
//   free capture (`armiesForChance` at `captureChance`: certain without luck, LUCK_WIN_CHANCE with it, at the game's
//   kill rates, luck and rounding), the cheapest first; one attack comes from one stack of mine beside it (its armies
//   less the guard), a deploy on that stack making up the rest. The survivors (the attackers less the defenders'
//   expected kills) stand on the captured territory and attack from it the turn after. When something in reach could
//   not be paid for, the income left is deployed on the stack beside the cheapest such territory (staging, counted as
//   spent on the route); otherwise it is left for elsewhere. Its land the fog may hide beside its own is counted
//   (`mayHoldMore`), never taken — "eliminated" is of what is in view.
//   #829 item 12: the assumptions do not all err the same way. Erring long (the route slower than play): its income
//   is held at the estimate (its losses do not cut it), and my stacks not beside its land never join. Erring SHORT (the
//   route faster than play): its other stacks never gather onto a territory I attack, its stacks never strike back at
//   mine, and a territory of its whose armies the board hides (`fogged`) is sized at its mean visible stack, rounded up
//   (at 1 when none of its armies show). Either way: the other players never move. So only a route wholly in view
//   (`wholeInView`) is `reliable`: in the #818 arena 29 of 69 such routes came true on time, and 0 of 695 under fog.
// - `weakestNeighbours`: the players beside my land my strength (armies in view + income) beats by OUTLOOK_RATIO (2.4×)
//   or more even at their likely high (armies in view + the high end of their income range, else the estimate).

import type { BoardState, TerritoryState } from '../board.js';
import { armiesForChance, specialUnitStrength, straightKills, DEFAULT_DEFENSIVE_KILL_RATE } from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';
import { OUTLOOK_RATIO } from './outlook.js';
import { captureChance, combatOf, type BriefSettings } from './turn-brief.js';

/** The most turns a route is projected (this turn is 1). */
export const ELIMINATION_HORIZON = 4;

export interface EliminationInput {
  graph: MapGraph;
  /** The start-of-turn board. */
  board: BoardState;
  me: number;
  /** The player to eliminate (GameFeed id). */
  target: number;
  /** Teammates: never a target. */
  friends?: ReadonlySet<number>;
  /** What I deploy each turn. */
  income: number;
  /** Its income per turn (the planner's estimate), deployed whole each turn. */
  targetIncome: number;
  settings?: BriefSettings;
  horizon?: number;
}

export interface EliminationTake {
  territory: number;
  /** Its armies when attacked (its deploy that turn included; a commander as 7). */
  defenders: number;
  /** The fewest attackers that win it at the game's rates. */
  attackers: number;
  /** My stack the attack comes from. */
  from: number;
  /** What a deploy on `from` adds for it. */
  deploy: number;
}

export interface EliminationTurn {
  /** 1 = this turn. */
  turn: number;
  takes: EliminationTake[];
  /** My income spent on the route this turn (attack deploys plus staging). */
  deploy: number;
  /** Staging: the deploy on a stack beside a territory not paid for this turn (part of `deploy`). */
  staged?: { territory: number; armies: number };
  /** Its territories in view still standing after the turn. */
  left: number;
}

export interface EliminationRoute {
  target: number;
  /** Its territories in view, and the armies on those whose armies show. */
  territories: number;
  armies: number;
  /** Its territories whose armies the board hides (sized at its mean visible stack). */
  fogged: number[];
  /** Territories in the fog beside its land: it may hold more than is in view. */
  mayHoldMore: number;
  /**
   * No hidden armies and no fog beside its land: the route is to its whole land as far as the board can tell. In the
   * #818 arena every route that came true within its turns was one of these; under fog none was.
   */
  wholeInView: boolean;
  /**
   * #829 item 12: whether `eliminatedOn` may be trusted — only a route `wholeInView`. Under fog some assumptions err
   * short (hidden stacks sized at the mean, its stacks never gathering or striking back), and none came true on time.
   */
  reliable: boolean;
  income: { mine: number; theirs: number };
  turns: EliminationTurn[];
  /** The turn its last territory in view falls (1 = this turn), `null` when not within the horizon. */
  eliminatedOn: number | null;
  /** The attackers committed over the turns projected, and the income spent on the route. */
  attackers: number;
  incomeSpent: number;
  /** My income over those turns left for everything else. */
  incomeElsewhere: number;
  /** This turn's orders for the route (warapp_submit_turn's shape). */
  firstStep: { deploys: { territoryId: number; armies: number }[]; moves: { from: number; to: number; armies: number }[] };
}

const byNum = (a: number, b: number) => a - b;

interface Cell {
  owner: TerritoryState['owner'];
  armies: number | null;
  units: number;
}

/** The route to knock `target` out of view, or `undefined` when it is me, a teammate, or holds nothing in view. */
export function eliminationRoute(input: EliminationInput): EliminationRoute | undefined {
  const { graph, me, target } = input;
  if (target === me || input.friends?.has(target)) return undefined;
  const horizon = input.horizon ?? ELIMINATION_HORIZON;
  const guard = input.settings?.oneArmyStandsGuard === false ? 0 : 1;
  const chance = captureChance(input.settings);
  const combat = combatOf(input.settings);
  const defKill = input.settings?.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE;
  const cells = new Map<number, Cell>();
  for (const t of input.board.territories) cells.set(t.territoryId, { owner: t.owner, armies: t.armies, units: specialUnitStrength(t.specialUnits) });
  const isOwner = (c: Cell | undefined, p: number) => c?.owner.kind === 'player' && c.owner.playerId === p;
  const theirs = [...cells].filter(([, c]) => isOwner(c, target)).map(([id]) => id).sort(byNum);
  if (!theirs.length) return undefined;

  const visible = theirs.filter((id) => cells.get(id)!.armies !== null);
  const fogged = theirs.filter((id) => cells.get(id)!.armies === null);
  const armies = visible.reduce((s, id) => s + cells.get(id)!.armies!, 0);
  const standIn = visible.length ? Math.max(1, Math.ceil(armies / visible.length)) : 1;
  for (const id of fogged) cells.get(id)!.armies = standIn;
  const fogBeside = new Set<number>();
  for (const id of theirs) for (const n of neighborsOf(graph, id)) if (cells.get(n)?.owner.kind === 'unknown') fogBeside.add(n);

  const strength = (id: number) => (cells.get(id)!.armies ?? 0) + cells.get(id)!.units;
  const cost = (d: number) => armiesForChance(d, chance, combat);
  const mineBeside = (id: number) => neighborsOf(graph, id).filter((n) => isOwner(cells.get(n), me));

  const turns: EliminationTurn[] = [];
  let firstStep: EliminationRoute['firstStep'] = { deploys: [], moves: [] };
  let eliminatedOn: number | null = null;
  let attackersTotal = 0;
  for (let turn = 1; turn <= horizon; turn++) {
    const standing = theirs.filter((id) => isOwner(cells.get(id), target));
    if (!standing.length) break;
    // Its deploy, before any attack: on its biggest stack beside my land (else its biggest anywhere).
    const threatened = standing.filter((id) => mineBeside(id).length > 0);
    const pool = threatened.length ? threatened : standing;
    const landing = [...pool].sort((a, b) => strength(b) - strength(a) || a - b)[0]!;
    if (input.targetIncome > 0) cells.get(landing)!.armies! += input.targetIncome;

    // My stacks beside its land: what each attacks with this turn (the turn's captures add none until next turn).
    const movable = new Map<number, number>();
    for (const id of threatened) for (const s of mineBeside(id)) if (!movable.has(s)) movable.set(s, Math.max(0, (cells.get(s)!.armies ?? 0) - guard));
    let incomeLeft = input.income;
    const takes: EliminationTake[] = [];
    const unpaid: { territory: number; from: number; short: number }[] = [];
    const priced = threatened
      .map((id) => ({ id, defenders: strength(id), attackers: cost(strength(id)) }))
      .sort((a, b) => (a.attackers ?? Infinity) - (b.attackers ?? Infinity) || a.id - b.id);
    for (const t of priced) {
      const from = mineBeside(t.id).sort((a, b) => movable.get(b)! - movable.get(a)! || a - b)[0]!;
      if (t.attackers === null) continue;
      const have = movable.get(from)!;
      const deploy = Math.max(0, t.attackers - have);
      if (deploy > incomeLeft) {
        unpaid.push({ territory: t.id, from, short: deploy - incomeLeft });
        continue;
      }
      incomeLeft -= deploy;
      movable.set(from, have + deploy - t.attackers);
      takes.push({ territory: t.id, defenders: t.defenders, attackers: t.attackers, from, deploy });
    }
    // Apply: sources lose what they sent (their deploy added first), captures hold the survivors.
    for (const k of takes) {
      const src = cells.get(k.from)!;
      src.armies = (src.armies ?? 0) + k.deploy - k.attackers;
      const dst = cells.get(k.territory)!;
      dst.owner = { kind: 'player', playerId: me };
      dst.armies = Math.max(1, k.attackers - straightKills(k.defenders, defKill));
      dst.units = 0;
    }
    let staged: EliminationTurn['staged'];
    const first = unpaid[0];
    if (first && incomeLeft > 0) {
      cells.get(first.from)!.armies! += incomeLeft;
      staged = { territory: first.from, armies: incomeLeft };
      incomeLeft = 0;
    }
    const deploy = input.income - incomeLeft;
    attackersTotal += takes.reduce((s, k) => s + k.attackers, 0);
    const leftCount = theirs.filter((id) => isOwner(cells.get(id), target)).length;
    turns.push({ turn, takes, deploy, ...(staged ? { staged } : {}), left: leftCount });
    if (turn === 1) {
      const deploys = new Map<number, number>();
      for (const k of takes) if (k.deploy > 0) deploys.set(k.from, (deploys.get(k.from) ?? 0) + k.deploy);
      if (staged) deploys.set(staged.territory, (deploys.get(staged.territory) ?? 0) + staged.armies);
      firstStep = {
        deploys: [...deploys].sort((a, b) => a[0] - b[0]).map(([territoryId, a]) => ({ territoryId, armies: a })),
        moves: takes.map((k) => ({ from: k.from, to: k.territory, armies: k.attackers })),
      };
    }
    if (leftCount === 0) {
      eliminatedOn = turn;
      break;
    }
  }
  const incomeSpent = turns.reduce((s, t) => s + t.deploy, 0);
  const wholeInView = fogged.length === 0 && fogBeside.size === 0;
  return {
    target,
    territories: theirs.length,
    armies,
    fogged,
    mayHoldMore: fogBeside.size,
    wholeInView,
    reliable: wholeInView,
    income: { mine: input.income, theirs: input.targetIncome },
    turns,
    eliminatedOn,
    attackers: attackersTotal,
    incomeSpent,
    incomeElsewhere: input.income * turns.length - incomeSpent,
    firstStep,
  };
}

export interface WeakestInput {
  graph: MapGraph;
  board: BoardState;
  me: number;
  friends?: ReadonlySet<number>;
  income: number;
  /** Each opponent's income: the estimate, and the high end of its range when the evidence is thin. A player not listed is not judged. */
  incomes: ReadonlyMap<number, { estimate: number; high?: number }>;
}

export interface WeakNeighbour {
  player: number;
  /** My strength ÷ its strength at its likely high. */
  ratio: number;
  /** Its armies in view and the income its likely high reads. */
  armies: number;
  income: number;
}

/** The players beside my land my strength beats by OUTLOOK_RATIO or more at their likely high, weakest (highest ratio) first. */
export function weakestNeighbours(input: WeakestInput): WeakNeighbour[] {
  const { graph, me } = input;
  const at = new Map(input.board.territories.map((t) => [t.territoryId, t]));
  const ownerOf = (t: TerritoryState | undefined) => (t?.owner.kind === 'player' ? t.owner.playerId : undefined);
  let myArmies = 0;
  const armiesOf = new Map<number, number>();
  const beside = new Set<number>();
  for (const t of input.board.territories) {
    const p = ownerOf(t);
    if (p === undefined) continue;
    const a = (t.armies ?? 0) + specialUnitStrength(t.specialUnits);
    if (p === me) {
      myArmies += a;
      for (const n of neighborsOf(graph, t.territoryId)) {
        const q = ownerOf(at.get(n));
        if (q !== undefined && q !== me && !input.friends?.has(q)) beside.add(q);
      }
    } else armiesOf.set(p, (armiesOf.get(p) ?? 0) + a);
  }
  const mine = myArmies + input.income;
  const rows: WeakNeighbour[] = [];
  for (const p of [...beside].sort(byNum)) {
    const inc = input.incomes.get(p);
    if (!inc) continue;
    const income = Math.max(inc.estimate, inc.high ?? 0);
    const armies = armiesOf.get(p) ?? 0;
    const theirs = armies + income;
    const ratio = theirs > 0 ? mine / theirs : Infinity;
    if (ratio >= OUTLOOK_RATIO) rows.push({ player: p, ratio: Math.round(ratio * 100) / 100, armies, income });
  }
  return rows.sort((a, b) => b.ratio - a.ratio || a.player - b.player);
}
