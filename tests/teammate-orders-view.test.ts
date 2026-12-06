// #956: the teammate-orders rows and conflict lines warapp_team_brief and warapp_check_plan share. Synthetic ids.
import { describe, expect, it } from 'vitest';
import type { BriefConflict } from '../src/analysis/team-brief.js';
import {
  anyTeammateRead,
  conflictsView,
  teammateConflictWarning,
  teammateOrdersUnknownWhy,
  teammateOrdersView,
} from '../src/tools/teammate-orders-view.js';
import type { TeammateOrdersStatus } from '../src/team-orders.js';

const name = (id: number) => ({ id, name: `T${id}` });
const playerRef = (id: number) => ({ id, name: `P${id}` });
const bonusRef = (id: number) => ({ id, name: `B${id}`, value: 2 });

const READ: TeammateOrdersStatus = {
  player: 7,
  committed: false,
  status: 'read',
  orders: {
    deploys: [],
    moves: [{ from: 1, to: 2, armies: 50, mode: 'attack', percent: true, attackTeammates: true, commander: true }],
    cards: [{ cardId: 'abc', type: 1, name: 'Reinforcement' }, { type: null, name: 'Mystery' }],
    discards: [{}],
    unread: ['GameOrderCustom'],
  },
};
const OUT: TeammateOrdersStatus = { player: 8, committed: true, status: 'unavailable', reason: 'committed-not-sent', why: 'w' };

describe('teammate orders view (#956)', () => {
  it('names every part of a read entry and keeps an unavailable one with its reason', () => {
    expect(teammateOrdersView([READ, OUT], name, playerRef)).toEqual([
      {
        teammate: { id: 7, name: 'P7' },
        committed: false,
        status: 'read',
        deploys: [],
        moves: [{ from: name(1), to: name(2), armies: 50, mode: 'attack', percent: true, attackTeammates: true, commander: true }],
        cards: [{ type: 'Reinforcement', id: 'abc' }, { type: 'Mystery' }],
        discards: 1,
        unread: ['GameOrderCustom'],
      },
      { teammate: { id: 8, name: 'P8' }, committed: true, status: 'unavailable', reason: 'committed-not-sent', why: 'w' },
    ]);
    expect(anyTeammateRead([OUT])).toBe(false);
    expect(anyTeammateRead([READ, OUT])).toBe(true);
    expect(teammateOrdersUnknownWhy([READ])).toBeUndefined();
    expect(teammateOrdersUnknownWhy([READ, OUT])).toMatch(/player 8: committed-not-sent/);
  });

  it('names each conflict kind and says them in one warning line', () => {
    const cs: BriefConflict[] = [
      { kind: 'same-target', territory: 3, teammate: 7, mine: 4, theirs: 5, joint: true },
      { kind: 'bonus', bonus: 9, territory: 4, teammate: 7, completes: false },
      { kind: 'attacks-me', from: 5, to: 6, teammate: 7, armies: 2 },
      { kind: 'onto-mine', from: 5, to: 1, teammate: 7, armies: 3 },
    ];
    expect(conflictsView(cs, name, bonusRef, playerRef).map((c) => c.kind)).toEqual(['same-target', 'bonus', 'attacks-me', 'onto-mine']);
    expect(conflictsView(cs, name, bonusRef, playerRef)[1]).toMatchObject({ bonus: bonusRef(9), territory: name(4), completes: false });
    const line = teammateConflictWarning(cs)!;
    expect(line).toMatch(/you both attack 3 \(yours 4, player 7's 5\), a joint capture/);
    expect(line).toMatch(/attacks 4 in bonus 9, which your orders capture into/);
    expect(line).toMatch(/player 7 attacks your 6 from 5 with 2/);
    expect(line).toMatch(/player 7 moves onto your 1 from 5 with 3/);
    expect(teammateConflictWarning([{ kind: 'bonus', bonus: 9, territory: 4, teammate: 7, completes: true }])).toMatch(/complete\b/);
    expect(teammateConflictWarning([])).toBeUndefined();
  });
});
