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
import type { Player } from '../normalize.js';
import { playersByInGameId } from '../live.js';
import type { MyOrders } from './opponents.js';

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
