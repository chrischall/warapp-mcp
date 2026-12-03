// #829 item 6: who and what warapp_plan_turn's strike options, weakest neighbours and elimination route may name — the
// planner's own reading (`planContext` on the plan's input), so a report never offers what the plan itself refuses:
// a teammate or a player a Diplomacy card / enforced truce keeps at peace (`foe`), a player a binding truce holds
// (`truce.partners`), an avoided player (`avoid.players`), and every territory the plan must not attack
// (`truce.noTarget`: a truce's covered territory, an avoided territory or player's, a skirted neutral). Pure.

import { planContext } from './plan/estimates.js';
import { planningInput, type PlanInput } from './planner.js';

/** Why a player is no target of a strike or an elimination route. */
export type NotTargetWhy = 'teammate' | 'at-peace' | 'truce' | 'avoided';

export interface StrikeScope {
  /** Players no report may target, and why. */
  excluded: ReadonlyMap<number, NotTargetWhy>;
  /** A territory the plan must not attack. */
  noTarget: (territory: number) => boolean;
  /** The game is a 1v1 as the planner reads it: the opponent's whole deploy can land on one stack. */
  oneOpponent: boolean;
}

export function strikeScope(input: PlanInput): StrikeScope {
  const pin = planningInput(input);
  const pc = planContext(pin);
  const players = new Set<number>([
    ...(pin.game?.players ?? []).map((p) => p.id),
    ...pin.board.territories.flatMap((t) => (t.owner.kind === 'player' ? [t.owner.playerId] : [])),
  ]);
  const avoided = new Set(pin.options?.avoid?.players ?? []);
  const excluded = new Map<number, NotTargetWhy>();
  for (const p of [...players].sort((a, b) => a - b)) {
    if (p === pin.me) continue;
    if (!pc.foe(p)) excluded.set(p, pc.truce.enforced.has(p) ? 'at-peace' : 'teammate');
    else if (avoided.has(p)) excluded.set(p, 'avoided');
    else if (pc.truce.partners.has(p)) excluded.set(p, 'truce');
  }
  return { excluded, noTarget: (t) => pc.truce.noTarget(t), oneOpponent: pc.profile.format === '1v1' };
}
