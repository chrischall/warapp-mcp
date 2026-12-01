// LEGACY (src at a1330966, before the history index), kept only for tests/history-index.test.ts's
// differential test of the new readers against the old. Never imported by src.
//
// #568: my own orders on each turn, read from a finished game's GameFeed history (`turn<N>`: `{ date, orders }`, the
// orders of turn N + 1 played, between `standing<N>` and `standing<N+1>`), in the shape the board cache keeps beside
// each board (`TurnBoard.orders`). The tracker measures opponents' deploys with them (#119: the defenders my failed
// attacks met, the attacks on my holds); without them a rebuilt or captured view read every opponent low — on the
// games this server saw, the boards rebuilt from the history read 0.71× the seen boards' income in 1v1, and the
// same boards with the cached orders read exactly as seen. Field names VERIFIED live 2026-12-01 on a finished
// game's history: a deploy `{ playerID, armies, deployOn }`, a move `{ playerID, from, to, attackTransfer,
// byPercent, numArmies, result }`, playerID the in-game id. As the cache (`myOrdersOf`, src/tools/turn.ts), `moves`
// leaves out a percentage order (its count is no army count) and a Transfer Only or Attack Only one (it may not
// run). Card plays are left out (`cardPlays` absent: unknown, as in caches written before it). Pure; never throws.
import type { Player } from '../../src/normalize.js';
import { playersByInGameId } from '../../src/live.js';
import type { MyOrders } from '../../src/analysis/opponents.js';
import type { BoardState } from '../../src/board.js';

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN;
  return Number.isInteger(n) ? n : undefined;
};
const yes = (v: unknown): boolean => v === true || (typeof v === 'string' && v.toLowerCase() === 'true');

/** My orders by the turn played (`turn<N>` → N + 1); a turn whose orders read but hold none of mine is `{ deploys: [], moves: [] }`. */
export function historyOrdersOf(history: unknown, players: readonly Pick<Player, 'id'>[], me: number): Map<number, MyOrders> {
  const out = new Map<number, MyOrders>();
  try {
    if (!isRec(history)) return out;
    const h = ['history', 'History'].map((k) => history[k]).find(isRec) ?? history;
    const myInGame = [...playersByInGameId(players as Player[])].find(([, p]) => p.id === me)?.[0];
    const mine = (raw: unknown) => {
      const n = int(raw);
      return n !== undefined && (n === me || n === myInGame);
    };
    for (const key of Object.keys(h)) {
      const m = /^turn_?(\d+)$/i.exec(key);
      if (!m) continue;
      const t = h[key];
      const orders = isRec(t) ? t.orders : Array.isArray(t) ? t : undefined;
      if (!Array.isArray(orders)) continue;
      const deploys: { territoryId: number; armies: number }[] = [];
      const moves: { from: number; to: number; armies: number }[] = [];
      for (const o of orders) {
        if (!isRec(o) || !mine(o.playerID)) continue;
        if (o.type === 'GameOrderDeploy') {
          const territoryId = int(o.deployOn);
          const armies = int(o.armies);
          if (territoryId !== undefined && armies !== undefined) deploys.push({ territoryId, armies });
        } else if (o.type === 'GameOrderAttackTransfer') {
          if (yes(o.byPercent)) continue;
          if (o.attackTransfer !== undefined && o.attackTransfer !== 'AttackTransfer') continue;
          const from = int(o.from);
          const to = int(o.to);
          const armies = int(o.numArmies ?? o.armies);
          if (from !== undefined && to !== undefined && armies !== undefined) moves.push({ from, to, armies });
        }
      }
      out.set(Number(m[1]) + 1, { deploys, moves });
    }
  } catch {
    // never throws: what read so far stands
  }
  return new Map([...out].sort((a, b) => a[0] - b[0]));
}

/** One attack/transfer of mine as it ran (#698): what was sent, what moved, and whether it captured. */
export interface HistoryAttack {
  from: number;
  to: number;
  /** Armies sent (`numArmies`). */
  armies: number;
  /** Armies that moved (`result.armies`): 0 when the order could not run (no armies left on its source). */
  actual: number;
  /** The target was not mine when it ran (`result.isAttack`). */
  attack: boolean;
  /** An attack that captured, a transfer that ran (`result.isSuccessful`). */
  success: boolean;
}

/** My attack/transfer orders by the turn played, with their results (every order, percentage and modes included). Pure; never throws. */
export function historyAttacksOf(history: unknown, players: readonly Pick<Player, 'id'>[], me: number): Map<number, HistoryAttack[]> {
  const out = new Map<number, HistoryAttack[]>();
  try {
    if (!isRec(history)) return out;
    const h = ['history', 'History'].map((k) => history[k]).find(isRec) ?? history;
    const myInGame = [...playersByInGameId(players as Player[])].find(([, p]) => p.id === me)?.[0];
    for (const key of Object.keys(h)) {
      const m = /^turn_?(\d+)$/i.exec(key);
      if (!m) continue;
      const t = h[key];
      const orders = isRec(t) ? t.orders : Array.isArray(t) ? t : undefined;
      if (!Array.isArray(orders)) continue;
      const list: HistoryAttack[] = [];
      for (const o of orders) {
        if (!isRec(o) || o.type !== 'GameOrderAttackTransfer') continue;
        const p = int(o.playerID);
        if (p === undefined || (p !== me && p !== myInGame)) continue;
        const r = isRec(o.result) ? o.result : undefined;
        const from = int(o.from);
        const to = int(o.to);
        const armies = int(o.numArmies ?? o.armies);
        const actual = r ? int(r.armies) : undefined;
        if (from === undefined || to === undefined || armies === undefined || actual === undefined || !r) continue;
        list.push({ from, to, armies, actual, attack: yes(r.isAttack), success: yes(r.isSuccessful) });
      }
      out.set(Number(m[1]) + 1, list);
    }
  } catch {
    // never throws
  }
  return new Map([...out].sort((a, b) => a[0] - b[0]));
}

/** Each turn's attacks between two players: the turns on which `a` attacked a territory `b` held at the turn's start, and the reverse. */
export interface AttacksBetween {
  aOnB: number[];
  bOnA: number[];
}

/**
 * Data audit 2026-12-01 (truce outcomes): every attack between `a` and `b` on turns `from`..`to` (turns played), from the
 * finished history's orders (the whole truth, fog lifted), a target's holder read from the board the turn was played on
 * (`boards`, by completed turns: turn T on board T − 1; a capture earlier in the same turn is not followed). Pure; never throws.
 */
export function attacksBetween(
  history: unknown,
  players: readonly Pick<Player, 'id'>[],
  boards: ReadonlyMap<number, BoardState>,
  a: number,
  b: number,
  from: number,
  to: number,
): AttacksBetween {
  const out: AttacksBetween = { aOnB: [], bOnA: [] };
  try {
    if (!isRec(history)) return out;
    const h = ['history', 'History'].map((k) => history[k]).find(isRec) ?? history;
    const byInGame = playersByInGameId(players as Player[]);
    const feedOf = (raw: unknown) => {
      const n = int(raw);
      if (n === undefined) return undefined;
      return players.some((p) => p.id === n) ? n : byInGame.get(n)?.id;
    };
    for (const key of Object.keys(h)) {
      const m = /^turn_?(\d+)$/i.exec(key);
      if (!m) continue;
      const turn = Number(m[1]) + 1;
      if (turn < from || turn > to) continue;
      const board = boards.get(turn - 1);
      const t = h[key];
      const orders = isRec(t) ? t.orders : Array.isArray(t) ? t : undefined;
      if (!board || !Array.isArray(orders)) continue;
      const holder = new Map(board.territories.map((x) => [x.territoryId, x.owner.kind === 'player' ? x.owner.playerId : undefined]));
      for (const o of orders) {
        if (!isRec(o) || o.type !== 'GameOrderAttackTransfer' || !isRec(o.result) || !yes(o.result.isAttack)) continue;
        const by = feedOf(o.playerID);
        const target = holder.get(int(o.to) ?? -1);
        if (by === a && target === b && !out.aOnB.includes(turn)) out.aOnB.push(turn);
        if (by === b && target === a && !out.bOnA.includes(turn)) out.bOnA.push(turn);
      }
    }
  } catch {
    // what read so far
  }
  out.aOnB.sort((x, y) => x - y);
  out.bOnA.sort((x, y) => x - y);
  return out;
}
