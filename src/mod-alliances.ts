// Alliances kept by a mod the game runs (Diplomacy 2 and any other whose plugin sets `alliances`, src/mod-sdk.ts):
// what the tools ask of them, whichever mod it is. The plugin reads the mod's tables and says what to send; which mods
// there are is src/mod-host/registry.ts. Nothing here names a mod.
//
// Where the data lives: every mod's public data and my own, read by the shared reader (src/mod-state.ts,
// `readModData`; the location VERIFIED live 2026-11-23 on a lobby, with another mod's table in it). The XML is the
// client's mod-table format (src/mod-data.ts). A live game's alliances and a proposal were read 2026-12-15 (VERIFIED).
//
// Pure. Never throws: a shape this server does not understand is `undefined` (unknown).

import { fields, isObj } from './protocol/decoded.js';
import { parseModTable, type ModTable } from './mod-data.js';
import { breakTargetOf, type AllianceMod } from './mod-host/registry.js';
import type { ModAlert, ModAllianceState } from './mod-sdk.js';
import type { ModDataRead } from './mod-state.js';

export { readModData, type ModDataRead } from './mod-state.js';

const tableOrEmpty = (xml: string | undefined): ModTable | undefined => (xml === undefined ? new Map() : parseModTable(xml));

/**
 * The mod's alliances from one read (`undefined`: a table the plugin does not understand, or a plugin that threw). No
 * data for the mod means it stored nothing yet: no alliance, proposal or alert.
 */
export function allianceStateOf(mod: AllianceMod, read: ModDataRead): ModAllianceState | undefined {
  const pub = tableOrEmpty(read.public.get(mod.id));
  const mine = tableOrEmpty(read.mine.get(mod.id));
  if (!pub || !mine) return undefined;
  try {
    return mod.alliances.read({ public: pub, mine });
  } catch {
    return undefined;
  }
}

/** Whose alliance one decoded order of mine breaks (an in-game id): a `GameOrderCustom` whose payload a mod reads so. */
export function breakOfOrder(o: unknown): number | undefined {
  if (!isObj(o) || typeof o.$type !== 'string' || !o.$type.endsWith('GameOrderCustom')) return undefined;
  // Its field layout is not relied on: the payload is whichever string a plugin recognises.
  for (const v of fields(o)) {
    const id = typeof v === 'string' ? breakTargetOf(v) : undefined;
    if (id !== undefined) return id;
  }
  return undefined;
}

/** The players my orders this turn break an alliance with (in-game ids), ascending; `[]` for none. */
export const breaksInOrders = (orders: readonly unknown[]): number[] =>
  [...new Set(orders.map(breakOfOrder).filter((x): x is number => x !== undefined))].sort((x, y) => x - y);

/** One pair as `warapp_get_mod_alliances` reports it (in-game ids). */
export interface ModPair {
  players: [number, number];
  /**
   * `allied`: in force (attacks between them are skipped this turn); `breaking`: in force this turn, my break
   * order is entered and it is gone from `endsTurn`; `pending`: a proposal to me, not yet answered.
   */
  state: 'allied' | 'breaking' | 'pending';
  proposer: number;
  /** The mod's counter (alliances and proposals share it): the order they were made in. No turn is kept. */
  id: number;
  /** `breaking`: the first turn either side can attack. */
  endsTurn?: number;
}

/** Every pair, alliances first (by id), then proposals to me. `turn`: this turn; `breaksByMe`: in-game ids. */
export function modPairs(state: ModAllianceState, me: number | undefined, turn: number | null, breaksByMe: readonly number[] = []): ModPair[] {
  const out: ModPair[] = [];
  for (const a of [...state.alliances].sort((x, y) => x.id - y.id)) {
    const other = a.proposer === me ? a.accepter : a.accepter === me ? a.proposer : undefined;
    const breaking = other !== undefined && breaksByMe.includes(other) && turn !== null;
    out.push({
      players: [a.proposer, a.accepter],
      state: breaking ? 'breaking' : 'allied',
      proposer: a.proposer,
      id: a.id,
      ...(breaking ? { endsTurn: turn! + 1 } : {}),
    });
  }
  for (const p of [...state.proposalsToMe].sort((x, y) => x.id - y.id)) {
    if (me === undefined) continue;
    out.push({ players: [p.from, me], state: 'pending', proposer: p.from, id: p.id });
  }
  return out;
}

/** My allies (in-game ids), ascending. */
export function myAllies(state: ModAllianceState, me: number): number[] {
  const out = new Set<number>();
  for (const a of state.alliances) {
    if (a.proposer === me && a.accepter !== me) out.add(a.accepter);
    else if (a.accepter === me && a.proposer !== me) out.add(a.proposer);
  }
  return [...out].sort((x, y) => x - y);
}

/**
 * #680: the alliances between two other players (in-game ids, each pair ascending, once), by pair — a pact
 * between them, report only. Never a pair with `me` in it, nor a player with itself.
 */
export function othersAlliances(state: ModAllianceState, me: number | undefined): [number, number][] {
  const out = new Map<string, [number, number]>();
  for (const a of state.alliances) {
    if (a.proposer === a.accepter || a.proposer === me || a.accepter === me) continue;
    const pair = [a.proposer, a.accepter].sort((x, y) => x - y) as [number, number];
    out.set(pair.join(','), pair);
  }
  return [...out.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

/** The alerts that report a break of an alliance with me (the mod's own wording). */
export const breakAlerts = (mod: AllianceMod, state: ModAllianceState): ModAlert[] => state.alerts.filter((a) => mod.alliances.isBreakAlert(a.message));

/** One attack of mine on an ally (the game skips it). */
export interface AllyAttack {
  /** The move's index in the list given. */
  index: number;
  from: number;
  to: number;
  /** The ally (whatever id space the caller's owners use). */
  ally: number;
}

/**
 * The moves that attack a territory an ally holds at the start of the turn (`ownerAt`: the owner on this
 * turn's board, `undefined` when hidden or not a player). A transfer-only move attacks nothing. Pure.
 */
export function allyAttacksIn(
  moves: readonly { from: number; to: number; mode?: string }[],
  allies: ReadonlySet<number>,
  ownerAt: (territory: number) => number | undefined,
): AllyAttack[] {
  if (!allies.size) return [];
  return moves.flatMap((m, index) => {
    if (m.mode === 'transfer-only') return [];
    const owner = ownerAt(m.to);
    return owner !== undefined && allies.has(owner) ? [{ index, from: m.from, to: m.to, ally: owner }] : [];
  });
}

/** A difference between the mod's alliances and the agreement ledger (GameFeed ids). */
export interface AllianceMismatch {
  player: number;
  /** `mod-only`: allied in the mod, no live agreement recorded; `ledger-only`: a live agreement, no mod alliance. */
  kind: 'mod-only' | 'ledger-only';
  /** The ledger's agreement (`ledger-only`). */
  agreement?: string;
}

/**
 * Where the mod and the ledger disagree: an ally with no agreement active or in notice, and an agreement active
 * or in notice with a player the mod does not ally me with. By player, then kind. Pure.
 */
export function allianceMismatches(
  allies: readonly number[],
  live: readonly { id: string; with: number }[],
): AllianceMismatch[] {
  const allied = new Set(allies);
  const recorded = new Set(live.map((a) => a.with));
  const out: AllianceMismatch[] = [
    ...[...allied].filter((p) => !recorded.has(p)).map((player) => ({ player, kind: 'mod-only' as const })),
    ...live.filter((a) => !allied.has(a.with)).map((a) => ({ player: a.with, kind: 'ledger-only' as const, agreement: a.id })),
  ];
  return out.sort((x, y) => x.player - y.player || x.kind.localeCompare(y.kind));
}
