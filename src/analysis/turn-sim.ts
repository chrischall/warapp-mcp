// One turn of war.app, resolved from every player's orders. Pure and deterministic: no I/O,
// no randomness, and the board it is given is never changed.
//
// The rules are the wiki's (docs/STRATEGY.md "Turn resolution" links each page):
//   - Deployments come before every attack and transfer, and deployed armies may move that turn.
//   - Bombs (card phase 30, after every deploy, before the Airlifts and the moves): the target keeps half its
//     armies, rounded down — the client bundle's GameOrderPlayCardBombResult: round(armies / 2) with a half rounded
//     down — its special units untouched; a Bomb on the bomber's own territory, or one whose armies are hidden,
//     does nothing.
//   - An Emergency Blockade (card phase 37, after the Bombs, before the Airlifts and moves) and a Blockade (phase 60,
//     after every move) turn their territory neutral with its armies × the card's multiplier, rounded with a half
//     down (the bundle's GameOrderPlayCardAbandonResult / …BlockadeResult); special units on it are lost. A Blockade
//     acts only while its player still holds the territory (one taken during the turn stays taken); the Emergency
//     Blockade does not check (the validator already refused a territory not mine).
//   - Airlifts (card phase 43) run after every deploy and before every attack and transfer: the armies
//     leave their source and land on the destination (the player's own, or a teammate's), where they
//     cannot move again that turn (the wiki's Airlift Card). A commander goes along only to its owner's
//     own territory and has then used its move. An Airlift sends what stands on its source when it runs.
//   - Attack and transfer orders run interleaved in a zigzag over the turn's move order
//     (1 2 … n, n … 2 1, 1 2 … n), each player's next order in each slot. An order that moves
//     no armies takes no slot. An Order Priority card makes its player the first mover for the
//     turn (its first order runs before the others' first, and nothing more); two cancel.
//   - An order is an attack or a transfer by who holds the target WHEN IT RUNS: mine or a
//     teammate's is a transfer, anything else an attack. Attack-only does nothing on a friendly
//     target, transfer-only nothing on any other.
//   - A battle is simultaneous: the attackers kill `offensive kill rate` × their number, the
//     defenders `defensive kill rate` × theirs, each rounded to nearest. The territory is taken
//     when every defender dies and an attacker lives, and all survivors move in; otherwise the
//     survivors stay where they started. When both sides are wiped out the attack fails and one
//     defender stands again.
//   - One army stands guard on every territory unless the game turns that off. It is one of the
//     armies that have not moved: an army that arrived this turn is never the guard — verified
//     for a transfer arrival (live play 2026-12-06: 3 of its own plus 1 transferred in, ordered
//     to attack with 3, sent 2); Airlift arrivals and a failed attack's survivors follow by the
//     same rule, inferred, not verified — and a commander cannot be (the developer's
//     2022 update note: to attack out of a commander's territory with no armies, deploy two).
//   - Each army moves once a turn: armies that arrived (by a transfer, by a capture, or back from
//     a failed attack) cannot be ordered on. Under Multi-Attack armies may attack any number of
//     times, but one that transferred is done.
//   - A commander fights as 7 armies, takes damage only after the armies with it, and dies only
//     to 7 damage left over in one battle; its owner is then out and all it held turns neutral.
//     It moves only when an order takes it along, and never onto a teammate's territory.
//   - A mod's custom unit fights with its own attack and defence power and dies to its own damage, before the armies
//     or after them (`UnitCombat`); one with a splash also kills armies on every territory next to its target that is
//     not the attacker's. It moves only when an order takes it along (`withUnits`), once a turn.
//   - What a mod put on a territory (`TerritoryWards`): a fort stops one attack (no defender dies) and is gone, a shield
//     stops all damage to both sides (a Bomb's too), a monolith keeps the territory whatever its armies lose.
//
// What the wiki does not state is ASSUMED, and named in `assumptions` whenever a turn relies on
// it: an order sends what its territory can still move when that is fewer than ordered; an order
// from a territory captured earlier in the turn does nothing; losses on a defending territory
// fall first on the armies that could still move; and with the guard off, two sides wiped out
// in one battle still leave one defender; a percentage order (#165) takes its share of what can
// still move, guard excluded. Not modelled: the Limited Attacks mod.
//
// With luck or weighted-random rounding a battle is not determined: each one is resolved at its
// luck-free, straight-rounded expectation and `exact` is false.

import type { BoardState, TerritoryWards, UnitCombat } from '../board.js';
import {
  battlePower,
  COMMANDER_STRENGTH,
  DEFAULT_DEFENSIVE_KILL_RATE,
  DEFAULT_OFFENSIVE_KILL_RATE,
  luckFraction,
  standing,
  straightKills,
  takeDamage,
} from './combat.js';
import type { MapGraph } from './graph.js';
import { neighborsOf } from './graph.js';

export interface SimSettings {
  offensiveKillRate?: number;
  defensiveKillRate?: number;
  /** Fraction (0.16) or percent (16). Anything above 0 makes the result inexact. */
  luckModifier?: number;
  roundingMode?: string;
  /** Default `true`. */
  oneArmyStandsGuard?: boolean;
  multiAttack?: boolean;
}

type SimOwner = number | 'neutral' | 'unknown';

export interface SimTerritory {
  owner: SimOwner;
  /** Ordinary armies; 0 for a territory whose armies are hidden. */
  armies: number;
  /** The owner of the commander standing here, when one does. */
  commander?: number;
  /** The mods' units standing here whose strength is known. */
  units?: readonly SimUnit[];
  /** What a mod put here that changes an attack on it. */
  wards?: TerritoryWards;
}

export interface SimUnit extends UnitCombat {
  id: string;
  owner: number;
}

export interface SimDeploy {
  player: number;
  territoryId: number;
  armies: number;
}

export interface SimOrder {
  from: number;
  to: number;
  armies: number;
  /** Default: attack or transfer, by who holds the target when the order runs. */
  mode?: 'attack-only' | 'transfer-only';
  /** Take the commander on `from` along (default: it stays). */
  withCommander?: boolean;
  /** Take the player's custom units on `from` along: all that can still move, or the ones named by id (default: they stay). */
  withUnits?: boolean | readonly string[];
  /**
   * `armies` is a percentage (1–100) of what `from` can still move when the order runs (#165;
   * the client rounds it to nearest, a half down, and never sends more than can move).
   */
  byPercent?: boolean;
  /** A teammate's territory is attacked, not transferred into (#165). */
  attackTeammates?: boolean;
}

/** A Bomb card play: `player` bombs `target` (phase 30). */
export interface SimBomb {
  player: number;
  target: number;
}

/** An Emergency Blockade (phase 37) or a Blockade (phase 60): `target` turns neutral at its armies × `multiplier`. */
export interface SimWall {
  player: number;
  target: number;
  multiplier: number;
}

/** An Airlift card play: `armies` (and the commander, with `commander`) from `from` to `to`, after the deploys. */
export interface SimAirlift {
  player: number;
  from: number;
  to: number;
  armies: number;
  commander?: boolean;
}

export interface SimInput {
  graph: MapGraph;
  board: BoardState;
  /** Start from these territories in place of the board: the end of an earlier simulated turn. */
  start?: ReadonlyMap<number, SimTerritory>;
  deploys: readonly SimDeploy[];
  /** Bomb card plays (phase 30): after every deploy, before the Airlifts and the moves (default none). */
  bombs?: readonly SimBomb[];
  /** Emergency Blockades (phase 37): after the Bombs, before the Airlifts and moves (default none). */
  abandons?: readonly SimWall[];
  /** Blockades (phase 60): after every move (default none). */
  blockades?: readonly SimWall[];
  /** Airlift card plays, run in this order after every deploy and before every move (default none). */
  airlifts?: readonly SimAirlift[];
  /** Each player's attack and transfer orders, in the order that player listed them. */
  orders: readonly { player: number; orders: readonly SimOrder[] }[];
  /** This turn's move order, first mover first. Players with orders but not named go last, by id. */
  moveOrder: readonly number[];
  settings?: SimSettings;
  /** Player → team, for games with teams: a teammate's territory is a friendly target. */
  teams?: ReadonlyMap<number, number>;
  /** Players who play an Order Priority card: they move first this turn, in their drawn order. */
  orderPriority?: readonly number[];
  /**
   * #997: attacks the game cancels — a Diplomacy card in effect: `player`'s attack on a territory `against` holds when
   * it runs is skipped (`limitedBy: 'diplomacy'`). One way only; the caller lists each direction it is sure of.
   */
  blockedAttacks?: readonly { player: number; against: number }[];
}

type SimSkipReason = 'source-lost' | 'no-armies' | 'not-adjacent' | 'attack-only' | 'transfer-only' | 'diplomacy';

/**
 * 9d: what cut an order short — it sent fewer armies than asked, or none (a percentage order only when it sent none).
 * Report only: the orders are never changed. `source-lost`, `not-adjacent`, `attack-only` and `transfer-only` are the
 * skips of the same name; the rest say why a territory could move fewer than asked when the order ran:
 *   - `fewer-armies`: it never held that many (its armies, deploys and arrivals, less the guard);
 *   - `guard`: it held them, but one stays as its guard;
 *   - `emptied`: earlier orders had already moved armies out of it;
 *   - `attacked`: it lost armies defending earlier in the turn;
 *   - `arrived`: armies that arrived this turn (a transfer, an Airlift) cannot move again;
 *   - `multi-attack-off`: armies that attacked into it or back onto it this turn cannot move again without Multi-Attack.
 */
export type SimLimit =
  | 'source-lost'
  | 'not-adjacent'
  | 'attack-only'
  | 'transfer-only'
  | 'diplomacy'
  | 'fewer-armies'
  | 'guard'
  | 'emptied'
  | 'attacked'
  | 'arrived'
  | 'multi-attack-off';

export interface SimEvent {
  player: number;
  /** The order's place in that player's list (0-based). */
  index: number;
  from: number;
  to: number;
  ordered: number;
  /** Armies that actually left (0 for a skipped order). */
  sent: number;
  kind: 'attack' | 'transfer' | 'none';
  result: 'captured' | 'failed' | 'transferred' | 'skipped' | 'unknown';
  reason?: SimSkipReason;
  /** 9d: why it sent fewer than asked, or nothing (absent when nothing limited it); {@link limitLine} says it in words. */
  limitedBy?: SimLimit;
  /** Attacks: ordinary armies killed on each side, and the attacking armies left alive. */
  defendersKilled?: number;
  attackersKilled?: number;
  survivors?: number;
  /** Who held the target when the order ran. */
  targetOwner?: SimOwner;
}

export interface SimResult {
  territories: Map<number, SimTerritory>;
  /** Every order in the order it was reached (skipped ones included). */
  log: SimEvent[];
  /** `false` when luck or weighted rounding leaves the battles undetermined (expectations used). */
  exact: boolean;
  /** The unstated rules this turn's outcome rested on. */
  assumptions: string[];
  /** Players whose commander died this turn, in the order they fell. */
  eliminated: number[];
}

const ASSUME_FEWER = 'An order sent what its territory could still move when that was fewer than ordered (the wiki does not say).';
const ASSUME_LOSSES =
  'Losses on a territory that was attacked fell first on the armies that could still move (the wiki does not say which die).';

const ASSUME_SOURCE_LOST = 'An order from a territory that was captured first did nothing (the wiki does not say).';
const ASSUME_WIPE =
  'With the guard off, an attack that wiped out both sides failed and left one defender (the wiki states this rule under the guard setting).';

const ASSUME_PERCENT =
  'A percentage order took its share of the armies its territory could still move, the guard left out (the client rounds the share; what it counts is not stated).';

/** `x` rounded to the nearest whole number, a half rounded down (the client's `O.Bg(x, false, true)`). */
export function roundHalfDown(x: number): number {
  const whole = Math.floor(x);
  return x - whole > 0.5 ? whole + 1 : whole;
}

/** `pct`% of `n`, rounded to nearest with a half rounded down, as the client works out a percentage order. */
export function percentOf(pct: number, n: number): number {
  const x = (pct / 100) * n;
  const whole = Math.floor(x);
  return x - whole > 0.5 ? whole + 1 : whole;
}

interface Cell extends SimTerritory {
  /** Ids of the units here that have used their move. */
  unitsMoved?: ReadonlySet<string>;
  /** Armies here that have used their move this turn. */
  moved: number;
  /** The commander here has used its move. */
  commanderMoved?: boolean;
  /** 9d: armies sent out of here earlier this turn. */
  out: number;
  /** 9d: armies lost here defending earlier this turn. */
  lost: number;
  /** 9d: armies here whose move an attack used (a capture's survivors, a failed attack's back home); 0 under Multi-Attack. */
  attacked: number;
}

/**
 * 9d: why a territory could move fewer than `want` armies when an order ran. The binding limit is the armies that
 * have not moved, less the guard (one of them; an arrival never stands guard): the arrivals' doing when fewer than
 * `want` have not moved but the territory held `want` (some arrived, or attacked under no Multi-Attack); the guard's
 * when `want` had not moved; else armies sent out, lost defending, or never there.
 */
function limitOf(c: Cell, want: number, unmoved: number, guard: number): SimLimit {
  if (c.moved > 0 && unmoved < want && c.armies >= want) return c.attacked > 0 ? 'multi-attack-off' : 'arrived';
  if (c.armies >= want) return guard > 0 ? 'guard' : 'fewer-armies';
  if (c.out > 0) return 'emptied';
  if (c.lost > 0) return 'attacked';
  return 'fewer-armies';
}

/** 9d: an order's {@link SimEvent.limitedBy} in one line, by territory id (undefined when nothing limited it). */
export function limitLine(e: SimEvent): string | undefined {
  if (!e.limitedBy) return undefined;
  const head = `Order ${e.index + 1} (territory ${e.from} → ${e.to}) ${e.sent > 0 ? `sent ${e.sent} of ${e.ordered}` : 'did nothing'}: `;
  const why: Record<SimLimit, string> = {
    'source-lost': `territory ${e.from} was no longer mine when it ran.`,
    'not-adjacent': `territory ${e.to} does not border territory ${e.from}.`,
    'attack-only': `it is attack-only and territory ${e.to} was friendly when it ran.`,
    'transfer-only': `it is transfer-only and territory ${e.to} was not friendly when it ran.`,
    diplomacy: `a Diplomacy card in effect stops player ${e.player} attacking player ${e.targetOwner ?? '?'}.`,
    'fewer-armies': `territory ${e.from} never held that many (its armies, deploys and arrivals, less the guard).`,
    guard: `one army stays on territory ${e.from} as its guard.`,
    emptied: `earlier orders had already moved armies out of territory ${e.from}.`,
    attacked: `territory ${e.from} lost armies defending earlier in the turn.`,
    arrived: `armies that arrived on territory ${e.from} this turn cannot move again.`,
    'multi-attack-off': `Multi-Attack is off, so armies that attacked into or back onto territory ${e.from} this turn cannot move again.`,
  };
  return head + why[e.limitedBy];
}

/** The board as the resolver sees it: hidden territories are `unknown` with no armies. */
export function simTerritories(board: BoardState): Map<number, SimTerritory> {
  const out = new Map<number, SimTerritory>();
  for (const t of board.territories) {
    // Hidden armies make a territory unknown whoever is shown to hold it: it is never a stack of none.
    const owner: SimOwner = t.owner.kind === 'unknown' || t.armies === null ? 'unknown' : t.owner.kind === 'player' ? t.owner.playerId : 'neutral';
    const commander = t.specialUnits?.find((u) => u.kind === 'commander');
    const units = t.specialUnits?.flatMap((u) => (u.combat ? [{ ...u.combat, id: u.id, owner: u.playerId }] : []));
    out.set(t.territoryId, {
      owner,
      armies: owner === 'unknown' ? 0 : (t.armies ?? 0),
      ...(commander && owner !== 'unknown' ? { commander: commander.playerId } : {}),
      ...(units?.length && owner !== 'unknown' ? { units } : {}),
      ...(t.wards ? { wards: t.wards } : {}),
    });
  }
  return out;
}

/**
 * What stands on `t` beside its armies, as armies: `player`'s commander and units, by their attack when `attacking`, else
 * by what it takes to kill them.
 */
export const unitsWorth = (t: SimTerritory | undefined, player: number, attacking: boolean): number =>
  (t?.commander === player ? COMMANDER_STRENGTH : 0) +
  (t?.units ?? []).reduce((n, u) => n + (u.owner === player ? (attacking ? u.attack : u.toughness) : 0), 0);

/** The turn's slots: 1 2 … n, n … 2 1, 1 2 … n, for as long as anyone has orders left. */
function* zigzag(players: readonly number[]): Generator<number> {
  for (let round = 0; ; round++) {
    const row = round % 2 === 0 ? players : [...players].reverse();
    for (const p of row) yield p;
  }
}

/**
 * One player's orders that are only counted, not run again: the orders outside `cone` cannot meet anything the other
 * players do this turn, so each takes its slot (or none) as it did when that player's orders ran alone (`moved`).
 */
interface Replay {
  player: number;
  /** The orders that are run, ascending; `runs` is the same set. */
  cone: readonly number[];
  runs: (index: number) => boolean;
  moved: readonly boolean[];
  /** That player's deploys, summed per territory: they are not in the input's `deploys`. */
  deployed: ReadonlyMap<number, number>;
  /** Territories added to the board for this run (looked up before the board's). */
  extra?: ReadonlyMap<number, SimTerritory>;
}

/** A board to start from, read one territory at a time. */
interface StartBoard {
  get(id: number): SimTerritory | undefined;
  keys(): Iterable<number>;
}

interface Resolved {
  /** Every territory an order, a deploy or a card play reached; the rest ended as they started. */
  cells: Map<number, Cell>;
  log: SimEvent[];
  exact: boolean;
  assumptions: string[];
  eliminated: number[];
}

const plain = (c: SimTerritory): SimTerritory => ({ owner: c.owner, armies: c.armies, ...(c.commander !== undefined ? { commander: c.commander } : {}), ...(c.units?.length ? { units: c.units } : {}), ...(c.wards ? { wards: c.wards } : {}) });

export function simulateTurn(input: SimInput): SimResult {
  const start = input.start ?? simTerritories(input.board);
  const r = resolve(input, start);
  const territories = new Map<number, SimTerritory>();
  for (const [id, t] of start) territories.set(id, plain(r.cells.get(id) ?? t));
  return { territories, log: r.log, exact: r.exact, assumptions: r.assumptions, eliminated: r.eliminated };
}

/**
 * The turn itself, on `start` (the input's own `start` and `board` are not read). `record`, when given, is filled per
 * order of the first player listed with whether it moved armies; `replay` runs only part of one player's orders (see
 * {@link Replay}).
 */
function resolve(input: SimInput, start: StartBoard, record?: boolean[], replay?: Replay): Resolved {
  const s = input.settings ?? {};
  const off = s.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const def = s.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE;
  const guard = s.oneArmyStandsGuard === false ? 0 : 1;
  const exact = luckFraction(s.luckModifier) === 0 && s.roundingMode !== 'WeightedRandom';
  const teams = input.teams;
  const friendly = (owner: SimOwner, player: number): boolean =>
    owner === player ||
    (typeof owner === 'number' && teams !== undefined && teams.get(owner) !== undefined && teams.get(owner) === teams.get(player));

  const extra = replay?.extra;
  const startOf = (id: number): SimTerritory | undefined => extra?.get(id) ?? start.get(id);
  // A territory's cell is made when something first reaches it: most of a large board is never touched.
  const cells = new Map<number, Cell>();
  const cellOf = (id: number): Cell | undefined => {
    let c = cells.get(id);
    if (c === undefined) {
      const t = startOf(id);
      if (t === undefined) return undefined;
      c = { ...t, moved: 0, out: 0, lost: 0, attacked: 0 };
      if (replay) c.armies += replay.deployed.get(id) ?? 0;
      cells.set(id, c);
    }
    return c;
  };
  const assumptions = new Set<string>();
  const eliminated: number[] = [];
  const log: SimEvent[] = [];

  for (const d of input.deploys) {
    const c = cellOf(d.territoryId);
    if (c && c.owner === d.player && d.armies > 0) c.armies += d.armies;
  }

  // Phase 30: the Bombs. The target keeps round-half-down(armies / 2), i.e. half rounded down.
  for (const b of input.bombs ?? []) {
    const c = cellOf(b.target);
    if (!c || c.owner === 'unknown' || c.owner === b.player || c.wards?.noDamage) continue;
    c.armies = Math.floor(c.armies / 2);
    c.moved = Math.min(c.moved, c.armies);
  }

  /** The wards left on a territory: none when nothing of them is. */
  const setWards = (c: Cell, w: TerritoryWards): void => {
    const { forts, ...rest } = w;
    const left: TerritoryWards = { ...rest, ...(forts ? { forts } : {}) };
    if (Object.keys(left).length) c.wards = left;
    else delete c.wards;
  };
  /** `units` join a territory, their move used when `moved`. */
  const arrive = (c: Cell, units: readonly SimUnit[], moved: boolean): void => {
    if (!units.length) return;
    c.units = [...(c.units ?? []), ...units];
    if (moved) c.unitsMoved = new Set([...(c.unitsMoved ?? []), ...units.map((u) => u.id)]);
  };
  const leave = (c: Cell, units: readonly SimUnit[]): void => {
    if (units.length) c.units = c.units!.filter((u) => !units.includes(u));
  };

  /** A wall: the territory neutral at its armies × the multiplier (a half rounded down), its special units lost. */
  const wall = (c: Cell, m: number): void => {
    c.owner = 'neutral';
    c.armies = roundHalfDown(c.armies * m);
    c.moved = 0;
    delete c.commander;
    delete c.commanderMoved;
    delete c.units;
    if (c.wards) setWards(c, { forts: c.wards.forts ?? 0 });
  };
  // Phase 37: the Emergency Blockades.
  for (const w of input.abandons ?? []) {
    const c = cellOf(w.target);
    if (c && c.owner !== 'unknown') wall(c, w.multiplier);
  }

  // Phase 43: the Airlifts, after every deploy. What lands cannot move again this turn.
  for (const a of input.airlifts ?? []) {
    const src = cellOf(a.from);
    const dst = cellOf(a.to);
    if (!src || !dst || a.from === a.to || src.owner !== a.player || !friendly(dst.owner, a.player)) continue;
    const sent = Math.max(0, Math.min(Math.floor(a.armies), src.armies));
    src.armies -= sent;
    src.out += sent;
    dst.armies += sent;
    dst.moved += sent;
    if (a.commander && src.commander === a.player && dst.owner === a.player) {
      delete src.commander;
      dst.commander = a.player;
      dst.commanderMoved = true;
    }
  }

  /** A player whose commander died: everything it holds turns neutral, and its orders stop. */
  const eliminate = (player: number): void => {
    if (eliminated.includes(player)) return;
    eliminated.push(player);
    for (const id of start.keys()) cellOf(id);
    for (const c of cells.values()) {
      if (c.owner === player) {
        c.owner = 'neutral';
        c.moved = 0;
      }
      if (c.commander === player) delete c.commander;
      if (c.units) c.units = c.units.filter((u) => u.owner !== player);
    }
  };

  const blockedSet = new Set((input.blockedAttacks ?? []).map((b) => `${b.player}>${b.against}`));
  const blocked = (p: number, q: number): boolean => blockedSet.has(`${p}>${q}`);

  /** Carry out one order; `true` when armies (or a commander) actually moved. */
  const execute = (player: number, index: number, o: SimOrder): boolean => {
    const base = { player, index, from: o.from, to: o.to, ordered: o.armies };
    // A skip reason is its own limit, except `no-armies`: that one is limited only by what the caller found (an order
    // asking for 0 armies was cut short by nothing, #943 review).
    const skip = (reason: SimSkipReason, limitedBy?: SimLimit): boolean => {
      const limit = limitedBy ?? (reason === 'no-armies' ? undefined : reason);
      log.push({ ...base, sent: 0, kind: 'none', result: 'skipped', reason, ...(limit ? { limitedBy: limit } : {}) });
      return false;
    };
    const src = cellOf(o.from);
    const dst = cellOf(o.to);
    if (!src || src.owner !== player) {
      if (src && startOf(o.from)?.owner === player) assumptions.add(ASSUME_SOURCE_LOST);
      return skip('source-lost');
    }
    if (!dst || !neighborsOf(input.graph, o.from).includes(o.to)) return skip('not-adjacent');
    const isTransfer = o.attackTeammates ? dst.owner === player : friendly(dst.owner, player);
    if (isTransfer && o.mode === 'attack-only') return skip('attack-only');
    if (!isTransfer && o.mode === 'transfer-only') return skip('transfer-only');
    // #997: a Diplomacy card in effect cancels the attack; the armies stay.
    if (!isTransfer && typeof dst.owner === 'number' && blocked(player, dst.owner)) {
      log.push({ ...base, sent: 0, kind: 'none', result: 'skipped', reason: 'diplomacy', limitedBy: 'diplomacy', targetOwner: dst.owner });
      return false;
    }
    // A commander goes along only when asked, has not moved, and is not headed for a teammate's land.
    const takesCommander =
      o.withCommander === true && src.commander === player && !src.commanderMoved && !(isTransfer && dst.owner !== player);
    const takes = o.withUnits;
    const units = takes ? (src.units ?? []).filter((u) => u.owner === player && !src.unitsMoved?.has(u.id) && (takes === true || takes.includes(u.id))) : [];
    // The armies that have not moved, less the guard — one of them: an army that arrived never stands guard.
    const unmoved = Math.max(0, src.armies - src.moved);
    const movable = Math.max(0, unmoved - guard);
    const asked = Number.isFinite(o.armies) ? Math.max(0, Math.floor(o.armies)) : 0;
    const want = o.byPercent ? percentOf(Math.min(asked, 100), movable) : asked;
    if (o.byPercent) assumptions.add(ASSUME_PERCENT);
    const sent = Math.min(want, movable);
    if (sent < want && sent > 0) assumptions.add(ASSUME_FEWER);
    // 9d: what held it back, when it sent fewer than asked (a percentage order: when it sent none).
    const limited = o.byPercent ? sent === 0 && asked > 0 : sent < asked;
    const limitedBy = limited ? limitOf(src, Math.max(o.byPercent ? 1 : want, sent + 1), unmoved, guard) : undefined;
    const lim = limitedBy ? { limitedBy } : {};
    if (sent <= 0 && !takesCommander && !units.length) return skip('no-armies', limitedBy);

    if (dst.owner === 'unknown') {
      // Its defenders are hidden: the armies leave, and what becomes of them is not known.
      src.armies -= sent;
      src.out += sent;
      if (takesCommander) delete src.commander;
      leave(src, units);
      log.push({ ...base, sent, kind: 'attack', result: 'unknown', targetOwner: 'unknown', ...lim });
      return true;
    }

    if (isTransfer) {
      src.armies -= sent;
      src.out += sent;
      dst.armies += sent;
      dst.moved += sent;
      if (takesCommander) {
        delete src.commander;
        dst.commander = player;
        dst.commanderMoved = true;
      }
      leave(src, units);
      arrive(dst, units, true);
      log.push({ ...base, sent, kind: 'transfer', result: 'transferred', targetOwner: dst.owner, ...lim });
      return true;
    }

    const targetOwner = dst.owner;
    const defCommander = dst.commander;
    const attack = { armies: sent, commander: takesCommander, units };
    const defence = { armies: dst.armies, commander: defCommander !== undefined, units: dst.units ?? [] };
    const damageToDefence = straightKills(battlePower(attack, 'attack'), off);
    const damageToAttack = straightKills(battlePower(defence, 'defence'), def);
    const wards = dst.wards;
    const defenceLeft = takeDamage(defence, wards?.noDamage || wards?.forts ? 0 : damageToDefence);
    const attackLeft = takeDamage(attack, wards?.noDamage ? 0 : damageToAttack);
    if (wards?.forts && !wards.noDamage) setWards(dst, { ...wards, forts: wards.forts - 1 });

    const defendersKilled = dst.armies - defenceLeft.armies;
    const defCommanderDies = defCommander !== undefined && !defenceLeft.commander;
    const held = wards?.noDamage === true || wards?.noCapture === true || (wards?.forts ?? 0) > 0;
    const defenceGone = !standing(defenceLeft) && !held;

    const survivors = attackLeft.armies;
    const attackersKilled = sent - survivors;
    const attCommanderDies = takesCommander && !attackLeft.commander;
    const attackLives = standing(attackLeft);

    const event: SimEvent = { ...base, sent, kind: 'attack', result: 'failed', defendersKilled, attackersKilled, survivors, targetOwner, ...lim };
    src.armies -= sent;
    src.out += sent;
    if (takesCommander) delete src.commander;
    leave(src, units);

    if (defenceGone && attackLives) {
      event.result = 'captured';
      dst.owner = player;
      dst.armies = survivors;
      dst.moved = s.multiAttack ? 0 : survivors;
      dst.out = 0;
      dst.lost = 0;
      dst.attacked = s.multiAttack ? 0 : survivors;
      delete dst.commander;
      delete dst.commanderMoved;
      delete dst.units;
      delete dst.unitsMoved;
      arrive(dst, attackLeft.units, !s.multiAttack);
      if (takesCommander && !attCommanderDies) {
        dst.commander = player;
        dst.commanderMoved = !s.multiAttack;
      }
    } else {
      // The attack failed: the survivors are back where they started, their move used
      // (under Multi-Attack they may attack again).
      src.armies += survivors;
      src.moved += s.multiAttack ? 0 : survivors;
      src.attacked += s.multiAttack ? 0 : survivors;
      if (takesCommander && !attCommanderDies) {
        src.commander = player;
        src.commanderMoved = !s.multiAttack;
      }
      arrive(src, attackLeft.units, !s.multiAttack);
      if (dst.units) dst.units = defenceLeft.units;
      if (defenceGone) {
        // Both sides wiped out: one defender stands again and the territory is kept.
        if (guard === 0) assumptions.add(ASSUME_WIPE);
        dst.lost += dst.armies;
        dst.armies = 1;
        dst.moved = Math.min(dst.moved, 1);
      } else {
        if (dst.moved > 0 && defendersKilled > 0) assumptions.add(ASSUME_LOSSES);
        dst.armies -= defendersKilled;
        dst.lost += defendersKilled;
        dst.moved = Math.min(dst.moved, dst.armies);
      }
    }
    log.push(event);
    const splash = units.reduce((n, u) => n + (u.splash ?? 0), 0);
    if (splash > 0) {
      for (const n of neighborsOf(input.graph, o.to)) {
        const c = cellOf(n);
        if (!c || c.owner === player || c.owner === 'unknown' || c.wards?.noDamage) continue;
        const lost = Math.min(c.armies, splash);
        c.armies -= lost;
        c.lost += lost;
        c.moved = Math.min(c.moved, c.armies);
      }
    }
    if (defCommanderDies && defCommander !== undefined) eliminate(defCommander);
    if (attCommanderDies) eliminate(player);
    return true;
  };

  const queues = new Map<number, { orders: readonly SimOrder[]; next: number }>();
  for (const p of input.orders) if (p.orders.length) queues.set(p.player, { orders: p.orders, next: 0 });
  const unnamed = [...queues.keys()].filter((p) => !input.moveOrder.includes(p)).sort((a, b) => a - b);
  const drawn = [...input.moveOrder.filter((p) => queues.has(p)), ...unnamed];
  // Order Priority: its players move first this turn, in their drawn order (all playing one cancels).
  const priority = new Set(input.orderPriority ?? []);
  const players = [...drawn.filter((p) => priority.has(p)), ...drawn.filter((p) => !priority.has(p))];

  /** Run that player's next order that moves armies (orders that move none take no slot). */
  const recorded = record ? input.orders[0]?.player : undefined;
  const takeSlot = (player: number): void => {
    const q = queues.get(player);
    if (!q || eliminated.includes(player)) return;
    while (q.next < q.orders.length) {
      const index = q.next++;
      const moved = replay && player === replay.player && !replay.runs(index) ? replay.moved[index] === true : execute(player, index, q.orders[index]!);
      if (record && player === recorded) record[index] = moved;
      if (moved) return;
      if (eliminated.includes(player)) return;
    }
  };
  const pending = (): boolean => players.some((p) => !eliminated.includes(p) && queues.get(p)!.next < queues.get(p)!.orders.length);
  const replayed = replay ? queues.get(replay.player) : undefined;
  const othersLeft = (): boolean => players.some((p) => p !== replay?.player && queues.get(p)!.next < queues.get(p)!.orders.length);

  if (players.length) {
    for (const p of zigzag(players)) {
      if (!pending()) break;
      if (replay && replayed && !othersLeft()) {
        // Only the replayed player's orders are left, so nothing interleaves any more: those that are run go in turn.
        for (const index of replay.cone) if (index >= replayed.next) execute(replay.player, index, replayed.orders[index]!);
        replayed.next = replayed.orders.length;
        break;
      }
      takeSlot(p);
    }
  }

  // Phase 60: the Blockades, after every move, only while their player still holds the territory.
  for (const w of input.blockades ?? []) {
    const c = cellOf(w.target);
    if (c && c.owner === w.player) wall(c, w.multiplier);
  }

  return { cells, log, exact, assumptions: [...assumptions], eliminated };
}

/**
 * One player's turn resolved with nobody else moving ({@link prepareTurn}), kept so that the same turn with other
 * players' orders added ({@link withOthers}) is resolved by running again only the orders theirs can meet.
 */
export interface PreparedTurn {
  readonly player: number;
  /** The turn with that player's orders alone: `simulateTurn` on them. */
  readonly result: SimResult;
  /** @internal */
  readonly input: SimInput;
  /** @internal */
  readonly start: ReadonlyMap<number, SimTerritory>;
  /** @internal Present when the turn can be replayed in part (no commander on the board, no card play). */
  readonly replay?: {
    moved: readonly boolean[];
    deployed: ReadonlyMap<number, number>;
    /** Territory → the group of that player's orders it is linked to, by any chain of orders sharing a territory. */
    groupOf: ReadonlyMap<number, number>;
    /** Each order's group, and each group's orders ascending. */
    groupOfOrder: readonly number[];
    orders: readonly (readonly number[])[];
  };
}

/** The same turn with other players' orders added: what {@link withOthers} answers. */
export interface TurnPatch {
  /** A territory at the end of the turn. */
  at(id: number): SimTerritory | undefined;
  /** The territories that may have ended otherwise than with the player's orders alone; every other one ended as there. */
  touched: readonly number[];
  /**
   * The other players' orders, and those of the prepared player's that were run again, in the order the turn reached
   * them. Its other orders went as they did alone (the prepared `result.log`); when `whole`, they are all here.
   */
  log: SimEvent[];
  /** The unstated rules those orders rested on (the prepared result's hold for the rest). */
  assumptions: string[];
  eliminated: number[];
  /** The turn was resolved whole (a commander on the board, or a card play): nothing was replayed. */
  whole: boolean;
  /** @internal Every territory, when the turn was resolved whole. */
  territories?: Map<number, SimTerritory>;
}

let replayOn = true;
/** Test seam: `false` makes every prepared turn resolve whole, as `simulateTurn` would. */
export function setTurnReplay(on: boolean): void {
  replayOn = on;
}

export function prepareTurn(a: Omit<SimInput, 'orders' | 'moveOrder'> & { player: number; orders: readonly SimOrder[] }): PreparedTurn {
  const { player, orders, ...rest } = a;
  const start = a.start ?? simTerritories(a.board);
  const input: SimInput = { ...rest, start, orders: [{ player, orders }], moveOrder: [player] };
  const moved: boolean[] = orders.map(() => false);
  const r = resolve(input, start, moved);
  const territories = new Map<number, SimTerritory>();
  for (const [id, t] of start) territories.set(id, plain(r.cells.get(id) ?? t));
  const result: SimResult = { territories, log: r.log, exact: r.exact, assumptions: r.assumptions, eliminated: r.eliminated };
  const cards = (a.bombs?.length ?? 0) + (a.abandons?.length ?? 0) + (a.blockades?.length ?? 0) + (a.airlifts?.length ?? 0);
  if (!replayOn || cards > 0 || [...start.values()].some((t) => t.commander !== undefined || t.units?.some((u) => u.splash))) return { player, result, input, start };

  // The groups of orders that can affect one another: orders that share a territory, through any chain of them.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (parent.get(x) !== root) {
      const next = parent.get(x)!;
      parent.set(x, root);
      x = next;
    }
    return root;
  };
  for (const o of orders) {
    for (const t of [o.from, o.to]) if (!parent.has(t)) parent.set(t, t);
    parent.set(find(o.from), find(o.to));
  }
  const ids = new Map<number, number>();
  const groupOf = new Map<number, number>();
  const groups: number[][] = [];
  for (const t of parent.keys()) {
    const root = find(t);
    let g = ids.get(root);
    if (g === undefined) {
      g = groups.length;
      ids.set(root, g);
      groups.push([]);
    }
    groupOf.set(t, g);
  }
  const groupOfOrder = orders.map((o) => groupOf.get(o.from)!);
  for (const [i, g] of groupOfOrder.entries()) groups[g]!.push(i);
  const deployed = new Map<number, number>();
  for (const d of a.deploys) {
    if (start.get(d.territoryId)?.owner === d.player && d.armies > 0) deployed.set(d.territoryId, (deployed.get(d.territoryId) ?? 0) + d.armies);
  }
  return { player, result, input, start, replay: { moved, deployed, groupOf, groupOfOrder, orders: groups } };
}

/**
 * The prepared turn with other players' deploys and orders added, exactly as `simulateTurn` resolves all of it
 * (`moveOrder` names every player). `graph` and `start` add territories to the board for this run (the headroom
 * table's filler orders run between two territories off the map); `start`'s must hold no commander.
 */
export function withOthers(
  p: PreparedTurn,
  others: {
    deploys: readonly SimDeploy[];
    orders: readonly { player: number; orders: readonly SimOrder[] }[];
    moveOrder: readonly number[];
    graph?: MapGraph;
    start?: ReadonlyMap<number, SimTerritory>;
  },
): TurnPatch {
  const mine = p.input.orders[0]!;
  const orders = [mine, ...others.orders];
  const rp = p.replay;
  if (!rp || others.orders.some((o) => o.player === p.player)) {
    const full = simulateTurn({
      ...p.input,
      ...(others.graph ? { graph: others.graph } : {}),
      ...(others.start ? { start: new Map([...p.start, ...others.start]) } : {}),
      deploys: [...p.input.deploys, ...others.deploys],
      orders,
      moveOrder: others.moveOrder,
    });
    return {
      at: (id) => full.territories.get(id),
      touched: [...full.territories.keys()],
      log: full.log,
      assumptions: full.assumptions,
      eliminated: full.eliminated,
      whole: true,
      territories: full.territories,
    };
  }
  // What the other players' orders and deploys reach, and with it every order of mine linked to that.
  const groups = new Set<number>();
  const seed = (t: number): void => {
    const g = rp.groupOf.get(t);
    if (g !== undefined) groups.add(g);
  };
  for (const d of others.deploys) seed(d.territoryId);
  for (const side of others.orders) {
    for (const o of side.orders) {
      seed(o.from);
      seed(o.to);
    }
  }
  const cone = groups.size === 1 ? rp.orders[[...groups][0]!]! : [...groups].flatMap((g) => rp.orders[g]!).sort((x, y) => x - y);
  const r = resolve(
    { ...p.input, ...(others.graph ? { graph: others.graph } : {}), deploys: others.deploys, orders, moveOrder: others.moveOrder },
    p.start,
    undefined,
    { player: p.player, cone, runs: (i) => groups.has(rp.groupOfOrder[i]!), moved: rp.moved, deployed: rp.deployed, ...(others.start ? { extra: others.start } : {}) },
  );
  const after = new Map<number, SimTerritory>();
  for (const [id, c] of r.cells) after.set(id, plain(c));
  return {
    at: (id) => after.get(id) ?? p.result.territories.get(id) ?? others.start?.get(id),
    touched: [...after.keys()],
    log: r.log,
    assumptions: r.assumptions,
    eliminated: r.eliminated,
    whole: false,
  };
}

/**
 * The next turn on the board a patch leaves: exactly `simulateTurn` with that board as its `start` and the prepared
 * turn's graph, settings and teams (no card play, no Order Priority), read only where the orders reach.
 */
export function turnAfter(
  p: PreparedTurn,
  patch: TurnPatch,
  next: { deploys: readonly SimDeploy[]; orders: readonly { player: number; orders: readonly SimOrder[] }[]; moveOrder: readonly number[] },
): TurnPatch {
  const input: SimInput = {
    graph: p.input.graph,
    board: p.input.board,
    deploys: next.deploys,
    orders: next.orders,
    moveOrder: next.moveOrder,
    ...(p.input.settings ? { settings: p.input.settings } : {}),
    ...(p.input.teams ? { teams: p.input.teams } : {}),
  };
  if (patch.territories) {
    const full = simulateTurn({ ...input, start: patch.territories });
    return {
      at: (id) => full.territories.get(id),
      touched: [...full.territories.keys()],
      log: full.log,
      assumptions: full.assumptions,
      eliminated: full.eliminated,
      whole: true,
      territories: full.territories,
    };
  }
  const r = resolve(input, { get: patch.at, keys: () => p.start.keys() });
  const after = new Map<number, SimTerritory>();
  for (const [id, c] of r.cells) after.set(id, plain(c));
  return {
    at: (id) => after.get(id) ?? patch.at(id),
    touched: [...new Set([...patch.touched, ...after.keys()])],
    log: r.log,
    assumptions: r.assumptions,
    eliminated: r.eliminated,
    whole: false,
  };
}
