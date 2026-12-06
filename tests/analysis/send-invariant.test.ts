// The planner's send invariant (live-play finding 7b), property-style over the golden corpus's inputs: no attack or
// transfer in a plan sends more armies than its source holds at that point in the list — its armies on the board,
// plus its deploys, plus (under Multi-Attack) the armies moved in earlier in the list, less what earlier moves sent
// out, less the guard where the game has one. The rule is warapp_submit_turn's own (`sendCheck`, the walk
// `validateTurn` runs), so a plan that passes here is never refused by the submit for over-sending.
//
// The inputs: every DEFAULT_STRIDE-th synthetic board and every input the suite makes (the golden test's default
// set, a few seconds). A plan that throws is the golden test's business, not this one's.
//
// Found (2026-12-05, every one of the 2000 synthetic boards and all suite inputs run once): no move that sends armies
// over-sends. The one case the submit's walk flags is a move of NO armies: suite input 1180, #274's commander walk
// `{ from: 3, to: 2, armies: 0, commander: true }` off territory 3, which holds the commander and 0 armies — the walk
// reads it as "sends 0, can send -1" (0 armies less the guard), so warapp_submit_turn would refuse the planner's own
// commander-alone move there. Whether war.app moves a commander off a territory with no army to guard it is not
// verified, so neither side is changed here: the armies invariant leaves out moves of no armies, and the
// commander-alone case is pinned below with `it.fails` until the submit or the planner is settled.
import { describe, expect, it } from 'vitest';
import type { BoardState } from '../../src/board.js';
import { planTurn, type PlanInput, type TurnPlan } from '../../src/analysis/planner.js';
import { sendCheck, type OverSend } from '../../src/analysis/send-check.js';
import { DEFAULT_STRIDE, SYNTHETIC_COUNT, suiteInputs, syntheticInput } from './golden/corpus.js';

/** The submit's check on one plan: the first move that over-sends, or none. */
function overSend(
  input: PlanInput,
  plan: Pick<TurnPlan, 'deploys' | 'moves'>,
  opts: { withEmptyMoves?: boolean } = {},
): OverSend | undefined {
  const board: BoardState = input.board;
  const byId = new Map(board.territories.map((t) => [t.territoryId, t]));
  const deployed = new Map<number, number>();
  for (const d of plan.deploys) deployed.set(d.territoryId, (deployed.get(d.territoryId) ?? 0) + d.armies);
  const mine = (id: number) => {
    const t = byId.get(id);
    return t !== undefined && t.armies !== null && t.owner.kind === 'player' && t.owner.playerId === input.me;
  };
  return sendCheck({
    // A move of no armies (the commander alone) sends no armies, so it cannot over-send them; left out unless asked.
    // Leaving it out changes nothing else in the walk: it adds no arrival and no inflow.
    moves: plan.moves.filter((m) => opts.withEmptyMoves || m.armies > 0).map((m) => ({ from: m.from, to: m.to, armies: m.armies })),
    mine,
    atMoves: (id) => (byId.get(id)?.armies ?? 0) + (deployed.get(id) ?? 0),
    guard: input.settings?.oneArmyStandsGuard !== false,
    ...(input.settings?.multiAttack ? { multiAttack: true } : {}),
  }).over;
}

interface Violation {
  input: string;
  territory: number;
  sent: number;
  available: number;
}

function violations(inputs: Iterable<[string, PlanInput]>, opts: { withEmptyMoves?: boolean } = {}): { checked: number; found: Violation[] } {
  let checked = 0;
  const found: Violation[] = [];
  for (const [label, input] of inputs) {
    let plan: TurnPlan;
    try {
      plan = planTurn(input);
    } catch {
      continue;
    }
    checked++;
    const over = overSend(input, plan, opts);
    if (over) found.push({ input: label, territory: over.from, sent: over.armies, available: over.max });
  }
  return { checked, found };
}

function* synthetic(): Generator<[string, PlanInput]> {
  for (let i = 0; i < SYNTHETIC_COUNT; i += DEFAULT_STRIDE) yield [`synthetic ${i}`, syntheticInput(i)];
}

function* suite(): Generator<[string, PlanInput]> {
  let i = 0;
  for (const input of suiteInputs()) yield [`suite ${i++}`, input];
}

const show = (v: readonly Violation[]) => v.map((x) => `${x.input}: territory ${x.territory} sends ${x.sent}, can send ${x.available}`).join('; ');

describe('the planner never over-sends (7b: the rule warapp_submit_turn refuses on)', () => {
  it('the check itself: a source holds its armies plus deploys less the guard, earlier sends counted', () => {
    const input = {
      me: 1,
      board: {
        territories: [
          { territoryId: 1, owner: { kind: 'player', playerId: 1 }, armies: 3 },
          { territoryId: 2, owner: { kind: 'neutral' }, armies: 2 },
          { territoryId: 3, owner: { kind: 'neutral' }, armies: 2 },
        ],
      },
    } as unknown as PlanInput;
    const deploys = [{ territoryId: 1, armies: 2 }];
    // 3 + 2 − the guard = 4.
    expect(overSend(input, { deploys, moves: [{ from: 1, to: 2, armies: 4, kind: 'attack', reason: '' }] })).toBeUndefined();
    expect(
      overSend(input, {
        deploys,
        moves: [
          { from: 1, to: 2, armies: 3, kind: 'attack', reason: '' },
          { from: 1, to: 3, armies: 2, kind: 'attack', reason: '' },
        ],
      }),
    ).toEqual({ index: 1, from: 1, armies: 5, max: 4, arrivalGuard: false });
    // With the guard off, all 5 may go.
    expect(
      overSend({ ...input, settings: { oneArmyStandsGuard: false } } as PlanInput, {
        deploys,
        moves: [{ from: 1, to: 2, armies: 5, kind: 'attack', reason: '' }],
      }),
    ).toBeUndefined();
  });

  it('synthetic boards (every DEFAULT_STRIDE-th)', () => {
    const { checked, found } = violations(synthetic());
    expect(checked).toBeGreaterThan(SYNTHETIC_COUNT / DEFAULT_STRIDE / 2);
    expect(found, show(found)).toEqual([]);
  }, 60_000);

  it('the inputs the test suite makes', () => {
    const { checked, found } = violations(suite());
    expect(checked).toBeGreaterThan(1000);
    expect(found, show(found)).toEqual([]);
  }, 60_000);

  // Known case (see the header): the submit's walk refuses #274's commander-alone move off a territory of 0 armies
  // (suite input 1180, territory 3: sends 0, can send -1). `it.fails` until the submit or the planner is settled.
  it.fails('commander-alone moves of no armies pass the submit\'s walk too (known: suite input 1180, territory 3)', () => {
    const { found } = violations(suite(), { withEmptyMoves: true });
    expect(found, show(found)).toEqual([]);
  }, 60_000);
});
