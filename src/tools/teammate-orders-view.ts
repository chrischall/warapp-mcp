// #956: my teammates' entered orders, as warapp_team_brief and warapp_check_plan show them: each teammate's
// orders by name, or `unavailable` with the reason (`teammateOrdersStatus`, src/team-orders.ts), and the
// conflicts between my orders and theirs (`briefConflicts`, src/analysis/team-brief.ts) named. Ids and map
// names only; a teammate's name goes through the caller's `playerRef` (untrustedText).
import type { BriefConflict } from '../analysis/team-brief.js';
import type { TeammateOrdersStatus } from '../team-orders.js';

type Named = { id: number; name: string };
type PlayerRef = (id: number) => { id: number; name: string | null };
type BonusRef = (id: number) => { id: number; name: string; value: number | null };

/** Each teammate's row: its orders by name when read, else `unavailable` with the reason code and why. */
export function teammateOrdersView(rows: readonly TeammateOrdersStatus[], name: (id: number) => Named, playerRef: PlayerRef) {
  return rows.map((r) => {
    const head = { teammate: playerRef(r.player), committed: r.committed };
    if (r.status === 'unavailable') return { ...head, status: r.status, reason: r.reason, why: r.why };
    const o = r.orders;
    return {
      ...head,
      status: r.status,
      deploys: o.deploys.map((d) => ({ territory: name(d.territoryId), armies: d.armies })),
      moves: o.moves.map((m) => ({
        from: name(m.from),
        to: name(m.to),
        armies: m.armies,
        mode: m.mode,
        ...(m.percent ? { percent: true as const } : {}),
        ...(m.attackTeammates ? { attackTeammates: true as const } : {}),
        ...(m.commander ? { commander: true as const } : {}),
      })),
      ...(o.cards.length ? { cards: o.cards.map((c) => ({ type: c.name, ...(c.cardId !== undefined ? { id: c.cardId } : {}) })) } : {}),
      ...(o.discards.length ? { discards: o.discards.length } : {}),
      ...(o.unread.length ? { unread: o.unread } : {}),
    };
  });
}

/** Whether any teammate's orders were read: else every conflict is unknown, never "none". */
export const anyTeammateRead = (rows: readonly TeammateOrdersStatus[]): boolean => rows.some((r) => r.status === 'read');

/** One line saying why the unread teammates' orders are unknown (`player P: reason`); `undefined` when every one was read. */
export function teammateOrdersUnknownWhy(rows: readonly TeammateOrdersStatus[]): string | undefined {
  const out = rows.flatMap((r) => (r.status === 'unavailable' ? [`player ${r.player}: ${r.reason}`] : []));
  return out.length ? `Not read — ${out.join('; ')} (teammateOrders gives why).` : undefined;
}

/** The conflicts, named. */
export function conflictsView(conflicts: readonly BriefConflict[], name: (id: number) => Named, bonusRef: BonusRef, playerRef: PlayerRef) {
  return conflicts.map((c) =>
    c.kind === 'same-target'
      ? { kind: c.kind, territory: name(c.territory), teammate: playerRef(c.teammate), mine: c.mine, theirs: c.theirs, joint: c.joint }
      : c.kind === 'bonus'
        ? { kind: c.kind, bonus: bonusRef(c.bonus), territory: name(c.territory), teammate: playerRef(c.teammate), completes: c.completes }
        : { kind: c.kind, from: name(c.from), to: name(c.to), teammate: playerRef(c.teammate), armies: c.armies },
  );
}

/** One warning line for the conflicts (ids only), `undefined` when there are none. */
export function teammateConflictWarning(conflicts: readonly BriefConflict[]): string | undefined {
  if (!conflicts.length) return undefined;
  const parts = conflicts.map((c) =>
    c.kind === 'same-target'
      ? `you both attack ${c.territory} (yours ${c.mine}, player ${c.teammate}'s ${c.theirs})${c.joint ? ', a joint capture' : ''}`
      : c.kind === 'bonus'
        ? `player ${c.teammate} attacks ${c.territory} in bonus ${c.bonus}, which your orders ${c.completes ? 'complete' : 'capture into'}`
        : `player ${c.teammate} ${c.kind === 'attacks-me' ? 'attacks' : 'moves onto'} your ${c.to} from ${c.from} with ${c.armies}`,
  );
  return `These orders conflict with your teammate's entered orders: ${parts.join('; ')} (teammateConflicts; agree who does what in team chat).`;
}

/**
 * One warning line for the teammates whose orders were not read (`player P: reason`), so an empty conflict list never
 * reads as "no conflicts"; `undefined` when every one was read.
 */
export function teammateUncheckedWarning(rows: readonly TeammateOrdersStatus[]): string | undefined {
  const out = rows.flatMap((r) => (r.status === 'unavailable' ? [`player ${r.player}: ${r.reason}`] : []));
  return out.length
    ? `Teammate's orders not read (${out.join('; ')}): conflicts with them are unchecked, not absent (teammateOrders gives why).`
    : undefined;
}
