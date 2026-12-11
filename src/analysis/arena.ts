// The arena: two bots play a whole 1v1 on a synthetic map, each turn resolved by the turn simulator
// (`simulateTurn`), so a planner change can be judged by games won rather than by plans that differ.
// Research tooling (scripts/arena.mjs runs tournaments); nothing in the server calls it.
//
// The game it plays is the one most of our 1v1s are: no luck, straight rounding, 60/70 kill rates, the
// guard on, base income 5, neutrals of 2 with a few wastelands of 10, three starts of 4 armies each, no
// cards, and (optionally) fog: a player sees its own territories and their neighbours. Move order cycles
// (the first mover alternates every turn). A game ends when a player holds nothing, or at `maxTurns`,
// where the player with the larger income (then armies, then territories) is the winner on points.
//
// Pure and deterministic: the map, the starts and every bot decision come from the seed.
import type { BoardState, TerritoryState } from '../board.js';
import type { Bonus, GameMap, Territory } from '../normalize.js';
import { armiesToTake } from './combat.js';
import { bfsDistances, buildGraph, neighborsOf, type MapGraph } from './graph.js';
import { trackOpponents, type MyOrders, type TurnBoard } from './opponents.js';
import { boardIncome } from './player.js';
import { planTurn, type PlanOptions, type PlannerSettings, type TurnPlan } from './planner.js';
import { simulateTurn, type SimOrder, type SimTerritory } from './turn-sim.js';

/** The rules every arena game is played under. */
export const ARENA_SETTINGS: Readonly<PlannerSettings> = {
  offensiveKillRate: 60,
  defensiveKillRate: 70,
  luckModifier: 0,
  roundingMode: 'StraightRound',
  oneArmyStandsGuard: true,
  baseIncome: 5,
};
const BASE_INCOME = 5;
const NEUTRAL = 2;
const WASTELAND = 10;
const STARTS = 3;
const START_ARMIES = 4;

/** A small deterministic PRNG (mulberry32). */
export class ArenaRng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.next() * xs.length)]!;
  }
}

/**
 * A world-like map: a `w` × `h` grid of territories, each linked to its four neighbours and, at random,
 * a diagonal one, a few links cut (never disconnecting it); bonuses grown as contiguous regions of 2 to 6
 * territories worth their size less one (at least 1); `wastelands` territories start at 10. `bigBonuses` (#978,
 * research) grows regions of 6 to 14 worth a quarter of their size (at least 1): bonuses too costly to finish, the
 * live shape the exposed-capture rules act on; the draws are the same, so a seed keeps its grid.
 */
export function arenaMap(seed: number, w = 11, h = 10, bigBonuses = false): { map: GameMap; wastelands: number[] } {
  const r = new ArenaRng(seed);
  const id = (x: number, y: number) => 1 + y * w + x;
  const links = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    links.get(a)!.add(b);
    links.get(b)!.add(a);
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) links.set(id(x, y), new Set());
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x + 1 < w) link(id(x, y), id(x + 1, y));
      if (y + 1 < h) link(id(x, y), id(x, y + 1));
      if (x + 1 < w && y + 1 < h && r.next() < 0.35) link(id(x, y), r.next() < 0.5 ? id(x + 1, y + 1) : id(x + 1, y));
      if (x > 0 && y + 1 < h && r.next() < 0.2) link(id(x, y), id(x - 1, y + 1));
    }
  // Cut some links where both ends keep three or more (the grid stays connected: checked below).
  for (const a of [...links.keys()])
    for (const b of [...links.get(a)!])
      if (a < b && r.next() < 0.12 && links.get(a)!.size > 3 && links.get(b)!.size > 3) {
        links.get(a)!.delete(b);
        links.get(b)!.delete(a);
        if (!connected(links)) link(a, b);
      }
  const ids = [...links.keys()].sort((a, b) => a - b);
  const territories: Territory[] = ids.map((t) => ({ id: t, name: `T${t}`, connectedTo: [...links.get(t)!].sort((a, b) => a - b) }));
  // Bonuses: regions grown from random seeds over unassigned territories.
  const owner = new Map<number, number>();
  const bonuses: Bonus[] = [];
  let bid = 1;
  for (const seedT of shuffle(r, ids)) {
    if (owner.has(seedT)) continue;
    const drawn = r.int(2, 6);
    const size = bigBonuses ? 2 * drawn + 2 : drawn;
    const members = [seedT];
    owner.set(seedT, bid);
    while (members.length < size) {
      const open = members.flatMap((m) => [...links.get(m)!]).filter((n) => !owner.has(n));
      if (!open.length) break;
      const n = r.pick(open.sort((a, b) => a - b));
      owner.set(n, bid);
      members.push(n);
    }
    const value = bigBonuses ? Math.max(1, Math.floor(members.length / 4)) : Math.max(1, members.length - 1);
    bonuses.push({ id: bid, name: `B${bid}`, value, territoryIds: members.sort((a, b) => a - b), bonusIds: [] });
    bid++;
  }
  const wastelands = shuffle(r, ids).slice(0, Math.max(1, Math.round(ids.length / 18)));
  return { map: { id: 990000 + (seed % 1000), name: `Arena ${seed}`, territories, bonuses, distributionModes: [] }, wastelands };
}

function connected(links: Map<number, Set<number>>): boolean {
  const ids = [...links.keys()];
  const seen = new Set([ids[0]!]);
  const queue = [ids[0]!];
  while (queue.length)
    for (const n of links.get(queue.shift()!)!)
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
  return seen.size === ids.length;
}

function shuffle<T>(r: ArenaRng, xs: readonly T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r.next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** What a bot sees and knows on its turn. */
export interface BotView {
  graph: MapGraph;
  /** Its view of the board (fogged when the game is). */
  board: BoardState;
  me: number;
  /** Its income this turn (base plus the bonuses it holds in full). */
  income: number;
  /** The turn being played, from 1. */
  turn: number;
  /** Its earlier views, oldest first, each with the orders it sent that turn. */
  history: readonly TurnBoard[];
  /** Its income on every earlier turn. */
  incomes: readonly { turn: number; income: number }[];
  /** Both players' ids. */
  players: readonly number[];
  fog: boolean;
}

export interface BotOrders {
  deploys: { territoryId: number; armies: number }[];
  moves: SimOrder[];
}

export interface ArenaBot {
  name: string;
  orders(view: BotView): BotOrders;
}

/** The planner as warapp_plan_turn calls it (adapting, its tracks and income history), with `options` on top. */
export function plannerBot(name: string, options: PlanOptions = {}, onPlan?: (plan: TurnPlan, view: BotView) => void): ArenaBot {
  return {
    name,
    orders(v) {
      const boards = v.history.map((h) => h);
      const tracks = boards.length ? trackOpponents(v.graph, [...boards, { turn: v.turn, board: v.board }], v.me, ARENA_SETTINGS) : undefined;
      const plan = planTurn({
        graph: v.graph,
        board: v.board,
        me: v.me,
        income: v.income,
        turn: v.turn,
        ...(boards.length ? { previousBoard: boards[boards.length - 1]!.board, previousOrders: boards[boards.length - 1]!.orders! } : {}),
        ...(tracks ? { tracks } : {}),
        incomeHistory: v.incomes,
        settings: ARENA_SETTINGS,
        game: {
          players: v.players.map((id) => ({ id })),
          turn: v.turn,
          fog: v.fog ? 'Foggy' : 'NoFog',
          symmetricStart: true,
          cards: false,
        },
        options: { adapt: true, ...options },
      });
      onPlan?.(plan, v);
      return {
        deploys: plan.deploys.map((d) => ({ territoryId: d.territoryId, armies: d.armies })),
        moves: plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies })),
      };
    },
  };
}

/**
 * A plain greedy expander, the play our 1v1 opponents showed: every turn it takes as many cheap
 * territories as it can, nearest-to-complete bonus first, with exactly what each needs; it attacks an
 * enemy territory only when the armies beside it are twice what defends it; leftover income goes to the
 * border facing the largest enemy stack, and idle interior armies walk toward the nearest border.
 */
export function spreaderBot(name = 'spreader'): ArenaBot {
  return {
    name,
    orders(v) {
      const { graph: g, me } = v;
      const st = new Map(v.board.territories.map((t) => [t.territoryId, t]));
      const mine = (t: number) => {
        const x = st.get(t);
        return x?.owner.kind === 'player' && x.owner.playerId === me;
      };
      const armies = new Map<number, number>();
      for (const t of v.board.territories) if (mine(t.territoryId)) armies.set(t.territoryId, t.armies ?? 0);
      const held = new Set(armies.keys());
      const spare = new Map([...armies].map(([t, a]) => [t, Math.max(0, a - 1)]));
      let budget = v.income;
      const deploys = new Map<number, number>();
      const moves: SimOrder[] = [];
      const taken = new Set<number>();
      const need = (t: number) => {
        const x = st.get(t);
        const def = x?.armies ?? (x?.owner.kind === 'unknown' ? NEUTRAL : NEUTRAL);
        return armiesToTake(def, ARENA_SETTINGS) ?? def * 2 + 1;
      };
      // Each bonus's members still missing (for the "nearest to complete" order).
      const missing = new Map<number, number>();
      for (const b of g.map.bonuses) missing.set(b.id, b.territoryIds.filter((t) => !held.has(t)).length);
      const bonusOf = new Map<number, number[]>();
      for (const b of g.map.bonuses) for (const t of b.territoryIds) bonusOf.set(t, [...(bonusOf.get(t) ?? []), b.id]);
      const rank = (t: number) => Math.min(...(bonusOf.get(t) ?? []).map((b) => missing.get(b)!), 99);
      const candidates = [...new Set([...held].flatMap((t) => neighborsOf(g, t)))]
        .filter((t) => !held.has(t))
        .filter((t) => {
          const x = st.get(t);
          return x !== undefined && x.owner.kind !== 'unknown';
        })
        .sort((a, b) => rank(a) - rank(b) || need(a) - need(b) || a - b);
      for (const t of candidates) {
        const x = st.get(t)!;
        const enemy = x.owner.kind === 'player';
        const cost = enemy ? Math.max(need(t), 2 * (x.armies ?? 0)) : need(t);
        const sources = neighborsOf(g, t).filter((n) => held.has(n)).sort((a, b) => (spare.get(b) ?? 0) - (spare.get(a) ?? 0) || a - b);
        const src = sources[0];
        if (src === undefined) continue;
        const have = spare.get(src) ?? 0;
        const add = Math.max(0, cost - have);
        if (add > budget) continue;
        if (enemy && have < cost / 2) continue;
        budget -= add;
        if (add) deploys.set(src, (deploys.get(src) ?? 0) + add);
        spare.set(src, have + add - cost);
        moves.push({ from: src, to: t, armies: cost });
        taken.add(t);
      }
      // Leftover: the border facing the largest enemy stack, else the territory with the most spare.
      if (budget > 0) {
        let best: number | undefined;
        let bestThreat = -1;
        for (const t of [...held].sort((a, b) => a - b)) {
          const threat = Math.max(0, ...neighborsOf(g, t).map((n) => {
            const x = st.get(n);
            return x?.owner.kind === 'player' && x.owner.playerId !== me ? (x.armies ?? 0) : 0;
          }));
          if (threat > bestThreat) {
            best = t;
            bestThreat = threat;
          }
        }
        if (best !== undefined) deploys.set(best, (deploys.get(best) ?? 0) + budget);
      }
      // Idle interior armies walk one step toward the nearest territory not mine.
      const outside = [...st.keys()].filter((t) => !held.has(t));
      const dist = bfsDistances(g, outside);
      for (const t of [...held].sort((a, b) => a - b)) {
        const left = spare.get(t) ?? 0;
        if (left <= 0 || neighborsOf(g, t).some((n) => !held.has(n))) continue;
        const step = neighborsOf(g, t)
          .filter((n) => held.has(n))
          .sort((a, b) => (dist.get(a) ?? 99) - (dist.get(b) ?? 99) || a - b)[0];
        if (step !== undefined) moves.push({ from: t, to: step, armies: left });
      }
      return { deploys: [...deploys].map(([territoryId, a]) => ({ territoryId, armies: a })), moves };
    },
  };
}

export interface ArenaOptions {
  seed: number;
  /** The two bots: the first plays player 1, the second player 2. */
  bots: readonly [ArenaBot, ArenaBot];
  maxTurns?: number;
  fog?: boolean;
  /** Map size (default 11 × 10). */
  width?: number;
  height?: number;
  /** #978 (research): bonuses too costly to finish (`arenaMap`'s `bigBonuses`). */
  bigBonuses?: boolean;
}

export interface ArenaResult {
  /** The winning bot's index (0 or 1), or `null` for a draw at the turn limit. */
  winner: 0 | 1 | null;
  /** `eliminated` (the loser held nothing) or `points` (decided at the turn limit). */
  by: 'eliminated' | 'points' | 'draw';
  turns: number;
  /** Each bot's income at the start of every turn played. */
  incomes: [number[], number[]];
  /** Each bot's territories at the start of every turn played. */
  territories: [number[], number[]];
}

const PLAYERS = [101, 202] as const;

/** Play one game. */
export function playArena(o: ArenaOptions): ArenaResult {
  const { map, wastelands } = arenaMap(o.seed, o.width, o.height, o.bigBonuses);
  const g = buildGraph(map);
  const r = new ArenaRng(o.seed ^ 0x51ed);
  const maxTurns = o.maxTurns ?? 40;
  const cells = new Map<number, SimTerritory>();
  const waste = new Set(wastelands);
  for (const t of map.territories) cells.set(t.id, { owner: 'neutral', armies: waste.has(t.id) ? WASTELAND : NEUTRAL });
  // Starts: alternately, the free territory farthest from every start taken (ties at random), never a wasteland.
  const starts: number[] = [];
  const pool = map.territories.map((t) => t.id).filter((t) => !waste.has(t));
  for (let k = 0; k < STARTS * 2; k++) {
    const player = PLAYERS[k % 2]!;
    let choice: number;
    if (!starts.length) choice = r.pick(pool);
    else {
      const d = bfsDistances(g, starts);
      const far = Math.max(...pool.filter((t) => !starts.includes(t)).map((t) => d.get(t) ?? 0));
      // Spread, not maximal: anything at least half the farthest distance.
      choice = r.pick(pool.filter((t) => !starts.includes(t) && (d.get(t) ?? 0) >= Math.max(2, Math.floor(far / 2))));
    }
    starts.push(choice);
    cells.set(choice, { owner: player, armies: START_ARMIES });
  }
  const history: [TurnBoard[], TurnBoard[]] = [[], []];
  const incomeLog: [{ turn: number; income: number }[], { turn: number; income: number }[]] = [[], []];
  const result: ArenaResult = { winner: null, by: 'draw', turns: 0, incomes: [[], []], territories: [[], []] };
  for (let turn = 1; turn <= maxTurns; turn++) {
    const held = PLAYERS.map((p) => new Set([...cells].filter(([, c]) => c.owner === p).map(([t]) => t)));
    const alive = held.map((h) => h.size > 0);
    if (!alive[0] || !alive[1]) {
      result.winner = alive[0] ? 0 : 1;
      result.by = 'eliminated';
      return result;
    }
    result.turns = turn;
    const incomes = held.map((h) => boardIncome(g, h, { base: BASE_INCOME, per: 0 }).total);
    const orders = PLAYERS.map((p, i) => {
      result.incomes[i as 0 | 1].push(incomes[i]!);
      result.territories[i as 0 | 1].push(held[i]!.size);
      const board = viewOf(g, cells, p, o.fog === true);
      const view: BotView = {
        graph: g,
        board,
        me: p,
        income: incomes[i]!,
        turn,
        history: history[i as 0 | 1],
        incomes: incomeLog[i as 0 | 1],
        players: PLAYERS,
        fog: o.fog === true,
      };
      const out = legal(o.bots[i]!.orders(view), p, held[i]!, incomes[i]!);
      history[i as 0 | 1].push({ turn, board, orders: myOrders(out) });
      incomeLog[i as 0 | 1].push({ turn, income: incomes[i]! });
      return out;
    });
    const full: BoardState = { source: 'browser', verified: true, territories: boardOf(cells) };
    const sim = simulateTurn({
      graph: g,
      board: full,
      deploys: orders.flatMap((x, i) => x.deploys.map((d) => ({ player: PLAYERS[i]!, ...d }))),
      orders: orders.map((x, i) => ({ player: PLAYERS[i]!, orders: x.moves })),
      moveOrder: turn % 2 === 1 ? [PLAYERS[0], PLAYERS[1]] : [PLAYERS[1], PLAYERS[0]],
      settings: ARENA_SETTINGS,
    });
    cells.clear();
    for (const [t, c] of sim.territories) cells.set(t, { owner: c.owner, armies: c.armies });
  }
  // Decided on points: income, then armies, then territories.
  const score = PLAYERS.map((p) => {
    const h = new Set([...cells].filter(([, c]) => c.owner === p).map(([t]) => t));
    const armies = [...cells].filter(([, c]) => c.owner === p).reduce((n, [, c]) => n + c.armies, 0);
    return [boardIncome(g, h, { base: BASE_INCOME, per: 0 }).total, armies, h.size];
  });
  const cmp = score[0]![0]! - score[1]![0]! || score[0]![1]! - score[1]![1]! || score[0]![2]! - score[1]![2]!;
  if (cmp !== 0) {
    result.winner = cmp > 0 ? 0 : 1;
    result.by = 'points';
  }
  return result;
}

/** The board as `player` sees it: with fog, territories neither its own nor beside its own are hidden. */
export function viewOf(g: MapGraph, cells: ReadonlyMap<number, SimTerritory>, player: number, fog: boolean): BoardState {
  const own = new Set([...cells].filter(([, c]) => c.owner === player).map(([t]) => t));
  const seen = new Set(own);
  for (const t of own) for (const n of neighborsOf(g, t)) seen.add(n);
  const territories: TerritoryState[] = [];
  for (const [t, c] of [...cells].sort((a, b) => a[0] - b[0])) {
    if (fog && !seen.has(t)) territories.push({ territoryId: t, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' });
    else territories.push(stateOf(t, c));
  }
  return { source: 'browser', verified: true, territories };
}

function boardOf(cells: ReadonlyMap<number, SimTerritory>): TerritoryState[] {
  return [...cells].sort((a, b) => a[0] - b[0]).map(([t, c]) => stateOf(t, c));
}

function stateOf(t: number, c: SimTerritory): TerritoryState {
  return {
    territoryId: t,
    owner: typeof c.owner === 'number' ? { kind: 'player', playerId: c.owner } : { kind: 'neutral' },
    armies: c.armies,
  };
}

/** A bot's orders cut to what war.app would take: deploys on its own territories, within its income. */
export function legal(out: BotOrders, player: number, held: ReadonlySet<number>, income: number): BotOrders {
  let left = income;
  const deploys: BotOrders['deploys'] = [];
  for (const d of out.deploys) {
    if (!held.has(d.territoryId) || d.armies <= 0) continue;
    const a = Math.min(d.armies, left);
    if (a <= 0) continue;
    left -= a;
    deploys.push({ territoryId: d.territoryId, armies: a });
  }
  void player;
  return { deploys, moves: out.moves.filter((m) => held.has(m.from) && m.armies > 0) };
}

function myOrders(o: BotOrders): MyOrders {
  return { deploys: o.deploys, moves: o.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies })), sent: o.moves.map((m) => ({ from: m.from, to: m.to })), cards: [] };
}

/** #870: a free-for-all of three or more bots (research). */
export interface FfaArenaOptions {
  seed: number;
  /** One bot per seat: seat `i` plays player `FFA_PLAYERS[i]`. */
  bots: readonly ArenaBot[];
  maxTurns?: number;
  fog?: boolean;
  /** Map size (default: grows with the seats, about 50 territories each). */
  width?: number;
  height?: number;
  /** #978 (research): bonuses too costly to finish (`arenaMap`'s `bigBonuses`). */
  bigBonuses?: boolean;
  /** #777 (research): a lead position — this seat's income is multiplied by `factor` every turn (rounded). */
  boost?: { seat: number; factor: number };
}

export interface FfaSeatResult {
  /** The first turn it started with nothing (it fell during the turn before), `null` while alive. */
  eliminatedOn: number | null;
  /** The seat that took the most of its last territories on that turn, `null` when alive or when no seat took one. */
  eliminatedBy: number | null;
  /** Players this seat eliminated (each counted once, by `eliminatedBy`). */
  eliminations: number;
  /** At the end: income, armies, territories (0s once out). */
  income: number;
  armies: number;
  territories: number;
}

export interface FfaArenaResult {
  /** The winning seat: the last standing, else the best score at the turn limit; `null` when tied. */
  winner: number | null;
  by: 'eliminated' | 'points' | 'draw';
  turns: number;
  seats: FfaSeatResult[];
}

/** The players of an FFA arena game, by seat. */
export const FFA_PLAYERS = [101, 202, 303, 404, 505, 606] as const;

/**
 * #870: play one free-for-all of `bots.length` seats (3 to 6) on an arena map, each turn resolved by
 * `simulateTurn`, the move order rotating by one seat each turn. Starts as `playArena`'s (three of 4
 * armies each, spread, never a wasteland). A seat holding nothing is out; it is credited to the seat
 * that took the most of its territories on the turn it fell. Ends when one seat stands or at `maxTurns`
 * on points (income, then armies, then territories). Pure and deterministic.
 */
export function playArenaFfa(o: FfaArenaOptions): FfaArenaResult {
  const n = o.bots.length;
  if (n < 3 || n > FFA_PLAYERS.length) throw new Error(`an FFA arena game takes 3 to ${FFA_PLAYERS.length} bots`);
  const players: readonly number[] = FFA_PLAYERS.slice(0, n);
  const side = Math.ceil(Math.sqrt(n * 50));
  const { map, wastelands } = arenaMap(o.seed, o.width ?? side + 1, o.height ?? side, o.bigBonuses);
  const g = buildGraph(map);
  const r = new ArenaRng(o.seed ^ 0x51ed);
  const maxTurns = o.maxTurns ?? 40;
  const cells = new Map<number, SimTerritory>();
  const waste = new Set(wastelands);
  for (const t of map.territories) cells.set(t.id, { owner: 'neutral', armies: waste.has(t.id) ? WASTELAND : NEUTRAL });
  const starts: number[] = [];
  const pool = map.territories.map((t) => t.id).filter((t) => !waste.has(t));
  for (let k = 0; k < STARTS * n; k++) {
    const player = players[k % n]!;
    let choice: number;
    if (!starts.length) choice = r.pick(pool);
    else {
      const d = bfsDistances(g, starts);
      const far = Math.max(...pool.filter((t) => !starts.includes(t)).map((t) => d.get(t) ?? 0));
      choice = r.pick(pool.filter((t) => !starts.includes(t) && (d.get(t) ?? 0) >= Math.max(2, Math.floor(far / 2))));
    }
    starts.push(choice);
    cells.set(choice, { owner: player, armies: START_ARMIES });
  }
  const history: TurnBoard[][] = players.map(() => []);
  const incomeLog: { turn: number; income: number }[][] = players.map(() => []);
  const seats: FfaSeatResult[] = players.map(() => ({ eliminatedOn: null, eliminatedBy: null, eliminations: 0, income: 0, armies: 0, territories: 0 }));
  const result: FfaArenaResult = { winner: null, by: 'draw', turns: 0, seats };
  const heldBy = (p: number) => new Set([...cells].filter(([, c]) => c.owner === p).map(([t]) => t));
  for (let turn = 1; turn <= maxTurns; turn++) {
    const held = players.map(heldBy);
    const alive = held.map((h) => h.size > 0);
    if (alive.filter(Boolean).length <= 1) break;
    result.turns = turn;
    const incomes = held.map((h, i) => {
      const plain = boardIncome(g, h, { base: BASE_INCOME, per: 0 }).total;
      return o.boost?.seat === i ? Math.round(plain * o.boost.factor) : plain;
    });
    const living = players.filter((_, j) => alive[j]);
    const orders = players.map((p, i): BotOrders => {
      if (!alive[i]) return { deploys: [], moves: [] };
      const board = viewOf(g, cells, p, o.fog === true);
      const view: BotView = {
        graph: g,
        board,
        me: p,
        income: incomes[i]!,
        turn,
        history: history[i]!,
        incomes: incomeLog[i]!,
        players: living,
        fog: o.fog === true,
      };
      const out = legal(o.bots[i]!.orders(view), p, held[i]!, incomes[i]!);
      history[i]!.push({ turn, board, orders: myOrders(out) });
      incomeLog[i]!.push({ turn, income: incomes[i]! });
      return out;
    });
    const shift = (turn - 1) % n;
    const full: BoardState = { source: 'browser', verified: true, territories: boardOf(cells) };
    const sim = simulateTurn({
      graph: g,
      board: full,
      deploys: orders.flatMap((x, i) => x.deploys.map((d) => ({ player: players[i]!, ...d }))),
      orders: orders.map((x, i) => ({ player: players[i]!, orders: x.moves })),
      moveOrder: [...players.slice(shift), ...players.slice(0, shift)],
      settings: ARENA_SETTINGS,
    });
    cells.clear();
    for (const [t, c] of sim.territories) cells.set(t, { owner: c.owner, armies: c.armies });
    players.forEach((p, i) => {
      if (!alive[i] || heldBy(p).size > 0) return;
      // Out this turn: credited to the seat that took the most of what it held (ties: the lower player id).
      const takers = new Map<number, number>();
      for (const t of held[i]!) {
        const now = cells.get(t)!.owner;
        if (typeof now === 'number') takers.set(now, (takers.get(now) ?? 0) + 1);
      }
      const best = [...takers].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      seats[i]!.eliminatedOn = turn + 1;
      if (best) {
        const by = players.indexOf(best[0]);
        seats[i]!.eliminatedBy = by;
        seats[by]!.eliminations++;
      }
    });
  }
  const score = players.map((p) => {
    const h = heldBy(p);
    const armies = [...cells].filter(([, c]) => c.owner === p).reduce((s, [, c]) => s + c.armies, 0);
    return [h.size ? boardIncome(g, h, { base: BASE_INCOME, per: 0 }).total : 0, armies, h.size] as const;
  });
  players.forEach((_, i) => {
    seats[i]!.income = score[i]![0];
    seats[i]!.armies = score[i]![1];
    seats[i]!.territories = score[i]![2];
  });
  const living = players.map((_, i) => i).filter((i) => score[i]![2] > 0);
  if (living.length === 1) {
    result.winner = living[0]!;
    result.by = 'eliminated';
  } else if (living.length > 1) {
    const cmp = (a: number, b: number) => score[b]![0] - score[a]![0] || score[b]![1] - score[a]![1] || score[b]![2] - score[a]![2];
    const ranked = [...living].sort(cmp);
    if (cmp(ranked[0]!, ranked[1]!) !== 0) {
      result.winner = ranked[0]!;
      result.by = 'points';
    }
  }
  return result;
}

/** One line of `scripts/arena-ffa.mjs`' output: a game, the variant on `seat` (-1: the baseline, every seat today's planner). */
export interface FfaArenaLine {
  players: number;
  seed: number;
  seat: number;
  config: string;
  /** The turn limit and fog the game ran with (lines written before these were recorded have neither). */
  turns?: number;
  fog?: boolean;
  result: FfaArenaResult;
}

/** Better / worse / same counts of paired games, with a two-sided sign-test p over better + worse. */
export interface PairedCounts {
  better: number;
  worse: number;
  same: number;
  p: number;
}

export interface FfaPairedSummary {
  config: string;
  players: number;
  /** Variant games with their baseline (same players, seed, turn limit and fog). */
  pairs: number;
  /** Variant games with no baseline line, left out. */
  unpaired: number;
  outcome: PairedCounts;
  standing: PairedCounts;
  definitions: { outcome: string; standing: string; p: string };
}

const FFA_SUMMARY_DEFINITIONS = {
  outcome: 'outcome: the variant seat against the same seat of the baseline game, compared on won, then alive, then others eliminated',
  standing: 'standing: won > alive > out, then final income (#870 follow-up: most games end on points at the turn limit)',
  p: 'p: two-sided sign test over the better and worse games (same ones dropped)',
};

/**
 * Two-sided sign test: P(|X - n/2| >= |k - n/2|) for X ~ Binomial(n, 1/2), summed in log space so large counts stay
 * finite (2^n and the binomial terms overflow past n ≈ 1000).
 */
export function signTestP(better: number, worse: number): number {
  const n = better + worse;
  if (n === 0) return 1;
  const k = Math.min(better, worse);
  const logs: number[] = [];
  let logC = 0; // log C(n, 0)
  for (let i = 0; i <= k; i++) {
    logs.push(logC);
    logC += Math.log(n - i) - Math.log(i + 1);
  }
  const top = Math.max(...logs);
  const logTail = top + Math.log(logs.reduce((sum, l) => sum + Math.exp(l - top), 0));
  return Math.min(1, Math.exp(Math.log(2) + logTail - n * Math.log(2)));
}

const cmpTuple = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < a.length; i++) if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  return 0;
};

/**
 * #870 follow-up: the paired summary of `scripts/arena-ffa.mjs` lines, per config and player count. Each variant game
 * (one seat the variant) is compared with the baseline game of the same seed on that same seat.
 */
export function ffaPairedSummary(lines: readonly FfaArenaLine[]): FfaPairedSummary[] {
  const base = new Map<string, FfaArenaResult>();
  const keyOf = (l: FfaArenaLine) => `${l.players}:${l.seed}:${l.turns ?? ''}:${l.fog ?? ''}`;
  for (const l of lines) if (l.seat < 0) base.set(keyOf(l), l.result);
  const groups = new Map<string, FfaArenaLine[]>();
  for (const l of lines) {
    if (l.seat < 0) continue;
    const k = `${l.config}|${l.players}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(l);
  }
  const won = (r: FfaArenaResult, s: number) => (r.winner === s ? 1 : 0);
  const alive = (r: FfaArenaResult, s: number) => (r.seats[s]!.eliminatedOn === null ? 1 : 0);
  const out: FfaPairedSummary[] = [];
  for (const [k, ls] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const [config, players] = k.split('|') as [string, string];
    const o = { better: 0, worse: 0, same: 0 };
    const st = { better: 0, worse: 0, same: 0 };
    let pairs = 0;
    let unpaired = 0;
    for (const l of ls) {
      const b = base.get(keyOf(l));
      if (!b) {
        unpaired++;
        continue;
      }
      pairs++;
      const s = l.seat;
      const v = l.result;
      const tally = (into: typeof o, c: number) => (c > 0 ? into.better++ : c < 0 ? into.worse++ : into.same++);
      tally(o, cmpTuple([won(v, s), alive(v, s), v.seats[s]!.eliminations], [won(b, s), alive(b, s), b.seats[s]!.eliminations]));
      const rank = (r: FfaArenaResult) => (won(r, s) ? 2 : alive(r, s));
      tally(st, cmpTuple([rank(v), v.seats[s]!.income], [rank(b), b.seats[s]!.income]));
    }
    out.push({
      config,
      players: Number(players),
      pairs,
      unpaired,
      outcome: { ...o, p: signTestP(o.better, o.worse) },
      standing: { ...st, p: signTestP(st.better, st.worse) },
      definitions: FFA_SUMMARY_DEFINITIONS,
    });
  }
  return out;
}
