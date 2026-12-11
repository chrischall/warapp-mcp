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

import type { BoardState } from '../board.js';
import {
  COMMANDER_STRENGTH,
  DEFAULT_DEFENSIVE_KILL_RATE,
  DEFAULT_OFFENSIVE_KILL_RATE,
  luckFraction,
  straightKills,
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
    out.set(t.territoryId, {
      owner,
      armies: owner === 'unknown' ? 0 : (t.armies ?? 0),
      ...(commander && owner !== 'unknown' ? { commander: commander.playerId } : {}),
    });
  }
  return out;
}

/** The turn's slots: 1 2 … n, n … 2 1, 1 2 … n, for as long as anyone has orders left. */
function* zigzag(players: readonly number[]): Generator<number> {
  for (let round = 0; ; round++) {
    const row = round % 2 === 0 ? players : [...players].reverse();
    for (const p of row) yield p;
  }
}

export function simulateTurn(input: SimInput): SimResult {
  const s = input.settings ?? {};
  const off = s.offensiveKillRate ?? DEFAULT_OFFENSIVE_KILL_RATE;
  const def = s.defensiveKillRate ?? DEFAULT_DEFENSIVE_KILL_RATE;
  const guard = s.oneArmyStandsGuard === false ? 0 : 1;
  const exact = luckFraction(s.luckModifier) === 0 && s.roundingMode !== 'WeightedRandom';
  const teams = input.teams;
  const friendly = (owner: SimOwner, player: number): boolean =>
    owner === player ||
    (typeof owner === 'number' && teams !== undefined && teams.get(owner) !== undefined && teams.get(owner) === teams.get(player));

  const cells = new Map<number, Cell>();
  const ownerAtStart = new Map<number, SimOwner>();
  for (const [id, t] of input.start ?? simTerritories(input.board)) {
    cells.set(id, { ...t, moved: 0, out: 0, lost: 0, attacked: 0 });
    ownerAtStart.set(id, t.owner);
  }
  const assumptions = new Set<string>();
  const eliminated: number[] = [];
  const log: SimEvent[] = [];

  for (const d of input.deploys) {
    const c = cells.get(d.territoryId);
    if (c && c.owner === d.player && d.armies > 0) c.armies += d.armies;
  }

  // Phase 30: the Bombs. The target keeps round-half-down(armies / 2), i.e. half rounded down.
  for (const b of input.bombs ?? []) {
    const c = cells.get(b.target);
    if (!c || c.owner === 'unknown' || c.owner === b.player) continue;
    c.armies = Math.floor(c.armies / 2);
    c.moved = Math.min(c.moved, c.armies);
  }

  /** A wall: the territory neutral at its armies × the multiplier (a half rounded down), its special units lost. */
  const wall = (c: Cell, m: number): void => {
    c.owner = 'neutral';
    c.armies = roundHalfDown(c.armies * m);
    c.moved = 0;
    delete c.commander;
    delete c.commanderMoved;
  };
  // Phase 37: the Emergency Blockades.
  for (const w of input.abandons ?? []) {
    const c = cells.get(w.target);
    if (c && c.owner !== 'unknown') wall(c, w.multiplier);
  }

  // Phase 43: the Airlifts, after every deploy. What lands cannot move again this turn.
  for (const a of input.airlifts ?? []) {
    const src = cells.get(a.from);
    const dst = cells.get(a.to);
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
    for (const c of cells.values()) {
      if (c.owner === player) {
        c.owner = 'neutral';
        c.moved = 0;
      }
      if (c.commander === player) delete c.commander;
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
    const src = cells.get(o.from);
    const dst = cells.get(o.to);
    if (!src || src.owner !== player) {
      if (src && ownerAtStart.get(o.from) === player) assumptions.add(ASSUME_SOURCE_LOST);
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
    if (sent <= 0 && !takesCommander) return skip('no-armies', limitedBy);

    if (dst.owner === 'unknown') {
      // Its defenders are hidden: the armies leave, and what becomes of them is not known.
      src.armies -= sent;
      src.out += sent;
      if (takesCommander) delete src.commander;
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
      log.push({ ...base, sent, kind: 'transfer', result: 'transferred', targetOwner: dst.owner, ...lim });
      return true;
    }

    const targetOwner = dst.owner;
    const defCommander = dst.commander;
    const attackPower = sent + (takesCommander ? COMMANDER_STRENGTH : 0);
    const defencePower = dst.armies + (defCommander !== undefined ? COMMANDER_STRENGTH : 0);
    const damageToDefence = straightKills(attackPower, off);
    const damageToAttack = straightKills(defencePower, def);

    const defendersKilled = Math.min(dst.armies, damageToDefence);
    const defCommanderDies = defCommander !== undefined && damageToDefence - dst.armies >= COMMANDER_STRENGTH;
    const defenceGone = defendersKilled === dst.armies && (defCommander === undefined || defCommanderDies);

    const attackersKilled = Math.min(sent, damageToAttack);
    const attCommanderDies = takesCommander && damageToAttack - sent >= COMMANDER_STRENGTH;
    const survivors = sent - attackersKilled;
    const attackLives = survivors > 0 || (takesCommander && !attCommanderDies);

    const event: SimEvent = { ...base, sent, kind: 'attack', result: 'failed', defendersKilled, attackersKilled, survivors, targetOwner, ...lim };
    src.armies -= sent;
    src.out += sent;
    if (takesCommander) delete src.commander;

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
  const takeSlot = (player: number): void => {
    const q = queues.get(player);
    if (!q || eliminated.includes(player)) return;
    while (q.next < q.orders.length) {
      const index = q.next++;
      if (execute(player, index, q.orders[index]!)) return;
      if (eliminated.includes(player)) return;
    }
  };
  const pending = (): boolean => players.some((p) => !eliminated.includes(p) && queues.get(p)!.next < queues.get(p)!.orders.length);

  if (players.length) {
    for (const p of zigzag(players)) {
      if (!pending()) break;
      takeSlot(p);
    }
  }

  // Phase 60: the Blockades, after every move, only while their player still holds the territory.
  for (const w of input.blockades ?? []) {
    const c = cells.get(w.target);
    if (c && c.owner === w.player) wall(c, w.multiplier);
  }

  const territories = new Map<number, SimTerritory>();
  for (const [id, c] of cells) {
    territories.set(id, { owner: c.owner, armies: c.armies, ...(c.commander !== undefined ? { commander: c.commander } : {}) });
  }
  return { territories, log, exact, assumptions: [...assumptions], eliminated };
}
