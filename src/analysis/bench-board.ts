// A synthetic large game for the planner benchmark (scripts/bench-planner.mjs) and the checks' golden test
// (tests/analysis/checks-golden.test.ts): the shape of the slow live case (a 12-player free-for-all on a
// 1,300-territory foggy map, me holding a third of the owned land beside eight or nine opponents), built from
// `arenaMap`'s grid. Pure and deterministic per options; never a real board, id or name. No tool reads it.
import type { BoardState } from '../board.js';
import { arenaMap, ArenaRng, viewOf } from './arena.js';
import { buildGraph, neighborsOf, type MapGraph } from './graph.js';
import { trackOpponents, type TurnBoard } from './opponents.js';
import type { PlanInput, PlannerSettings } from './planner.js';
import type { SimTerritory } from './turn-sim.js';

export interface BenchOptions {
  /** The grid (default 37 × 35 = 1,295 territories). */
  w?: number;
  h?: number;
  /** Seats (default 12); seat 1 (id 101) is me, nearest the middle. */
  players?: number;
  seed?: number;
  /** The share of the map the seats hold (default 0.92); the rest is neutral. */
  fill?: number;
  /** The share of the owned land that is mine (default 0.3). */
  share?: number;
  /** The turn planned (default 20): stacks on a front grow with it. */
  turn?: number;
  /** Fog (default on): territories neither mine nor beside mine are hidden. */
  fog?: boolean;
  /** A commander per seat (default off), on a territory of its own facing nobody. */
  commanders?: boolean;
  /** One Army Must Stand Guard (default off, as the slow live game had it). */
  guard?: boolean;
  /** The luck modifier (default 0). */
  luck?: number;
}

export interface BenchGame {
  graph: MapGraph;
  /** The board seat 1 sees on `turn`. */
  board: BoardState;
  me: number;
  seats: number[];
  settings: PlannerSettings;
  /** The boards seat 1 saw, oldest first, ending on `board`. */
  history: TurnBoard[];
  /** The planner's input, as warapp_plan_turn makes one: adapting, with the tracks and the game around the board. */
  input: PlanInput;
}

/** The synthetic game for `o` (see the header). */
export function benchGame(o: BenchOptions = {}): BenchGame {
  const w = o.w ?? 37;
  const h = o.h ?? 35;
  const count = o.players ?? 12;
  const seed = o.seed ?? 7;
  const fill = o.fill ?? 0.92;
  const share = o.share ?? 0.3;
  const turn = o.turn ?? 20;
  const fog = o.fog ?? true;
  const r = new ArenaRng(seed);
  const { map, wastelands } = arenaMap(seed, w, h);
  // A superbonus over every run of 6 bonuses (ids past the bonuses': as on real maps, they overlap territory ids).
  const plain = map.bonuses.length;
  for (let i = 0, id = plain + 1; i + 6 <= plain; i += 6, id++)
    map.bonuses.push({ id, name: `Super${id}`, value: 4, territoryIds: [], bonusIds: map.bonuses.slice(i, i + 6).map((b) => b.id) });
  const graph = buildGraph(map);
  const ids = [...graph.territoryById.keys()].sort((a, b) => a - b);
  const seats = Array.from({ length: count }, (_, i) => 101 * (i + 1));
  const me = seats[0]!;
  // Seeds spread over the grid, seat 1's nearest the middle (it borders the most seats); then each seat grows a
  // contiguous region, seat 1 first until it holds its share.
  const cols = Math.ceil(Math.sqrt(count));
  const spots = Array.from({ length: count }, (_, i) => ({
    x: Math.min(w - 1, Math.floor(((i % cols) + 0.5) * (w / cols))),
    y: Math.min(h - 1, Math.floor((Math.floor(i / cols) + 0.5) * (h / Math.ceil(count / cols)))),
  })).sort((a, b) => Math.hypot(a.x - w / 2, a.y - h / 2) - Math.hypot(b.x - w / 2, b.y - h / 2) || a.y - b.y || a.x - b.x);
  const owner = new Map<number, number>();
  const frontier: [number, number][] = [];
  for (const [i, p] of seats.entries()) {
    const t = 1 + spots[i]!.y * w + spots[i]!.x;
    owner.set(t, p);
    frontier.push([t, p]);
  }
  const target = Math.round(ids.length * fill);
  let mineCount = 1;
  while (owner.size < target && frontier.length) {
    const full = mineCount >= share * target;
    const own = full ? [] : frontier.flatMap((f, k) => (f[1] === me ? [k] : []));
    const k = own.length && r.next() < 0.6 ? r.pick(own) : r.int(0, frontier.length - 1);
    const [t, p] = frontier[k]!;
    const open = full && p === me ? [] : neighborsOf(graph, t).filter((n) => !owner.has(n));
    if (!open.length) {
      frontier.splice(k, 1);
      continue;
    }
    const n = r.pick(open);
    owner.set(n, p);
    if (p === me) mineCount++;
    frontier.push([n, p]);
  }
  const waste = new Set(wastelands);
  const cellsAt = (at: number, own: ReadonlyMap<number, number>): Map<number, SimTerritory> => {
    const cells = new Map<number, SimTerritory>();
    const placed = new Set<number>();
    for (const t of ids) {
      const p = own.get(t);
      if (p === undefined) {
        cells.set(t, { owner: 'neutral', armies: waste.has(t) ? 10 : 2 });
        continue;
      }
      const front = neighborsOf(graph, t).some((n) => own.get(n) !== p);
      const c: SimTerritory = { owner: p, armies: front ? r.int(2, 4 + at * 2) : r.int(1, 3) };
      if (o.commanders && !placed.has(p) && !front) {
        placed.add(p);
        c.commander = p;
      }
      cells.set(t, c);
    }
    return cells;
  };
  const boardOf = (cells: ReadonlyMap<number, SimTerritory>): BoardState => {
    const b = viewOf(graph, cells, me, fog);
    // viewOf knows no special units: each commander in view is put back.
    for (const t of b.territories) {
      const c = cells.get(t.territoryId);
      if (c?.commander !== undefined && t.owner.kind === 'player') t.specialUnits = [{ kind: 'commander', id: `cmd-${c.commander}`, playerId: c.commander }];
    }
    return b;
  };
  // Earlier boards: each a turn back, a few front territories not yet taken.
  const owners = [owner];
  for (let i = 0; i < 3; i++) {
    const prev = new Map(owners[0]);
    for (const t of ids) if (prev.has(t) && r.next() < 0.06 && neighborsOf(graph, t).some((n) => prev.get(n) !== prev.get(t))) prev.delete(t);
    owners.unshift(prev);
  }
  const history: TurnBoard[] = owners.map((own, i) => {
    const at = turn - (owners.length - 1 - i);
    return { turn: at, board: boardOf(cellsAt(at, own)) };
  });
  const board = history[history.length - 1]!.board;
  const settings: PlannerSettings = {
    offensiveKillRate: 60,
    defensiveKillRate: 70,
    luckModifier: o.luck ?? 0,
    roundingMode: 'StraightRound',
    oneArmyStandsGuard: o.guard ?? false,
    baseIncome: 5,
  };
  const players = seats.map((id) => ({ id }));
  const held = new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === me ? [t.territoryId] : [])));
  const income = 5 + map.bonuses.filter((b) => b.territoryIds.length > 0 && b.territoryIds.every((t) => held.has(t))).reduce((n, b) => n + b.value, 0);
  const input: PlanInput = {
    graph,
    board,
    me,
    income,
    previousBoard: history[history.length - 2]!.board,
    turn,
    tracks: trackOpponents(graph, history, me, settings, { players }),
    settings,
    options: { adapt: true },
    game: { players, turn, fog: fog ? 'Foggy' : 'NoFog', commanders: o.commanders === true, symmetricStart: true },
  };
  return { graph, board, me, seats, settings, history, input };
}
