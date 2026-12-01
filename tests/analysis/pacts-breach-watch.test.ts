// #686: pacts between other players watched for breaches over my boards — read as my own truces are: a fog reveal is
// no event, anything the fog leaves open is `massing`, never `broken`. Report only. Ids are made up.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import { atPeaceWith, pactBreachWatch, pactJointThreats, pactPairs, pactsWithoutMe, type KnownPact } from '../../src/analysis/pacts.js';
import { newAgreement, type Agreement, type RelationPlayer } from '../../src/analysis/relations.js';
import { board, fogged, mine, tinyMap } from './helpers.js';

// tinyMap: 1─2, 1─3, 2─3, 3─4─5─6─7. Me 10 on 1–3; X 20 on 4–5; Y 30 on 6–7; Z 40 holds nothing seen.
const graph = buildGraph(tinyMap());
const ME = 10;
const X = 20;
const Y = 30;
const Z = 40;
const players: RelationPlayer[] = [ME, X, Y, Z].map((id) => ({ id, state: 'Playing', isAI: false, humanTurnedIntoAI: false }));
const reported = (parties: number[], over: Partial<Agreement> = {}): Agreement => ({
  ...newAgreement('p1', parties[0]!, 'agreed', 2, { scope: 'all', noticeTurns: 1 }),
  parties: [...parties].sort((a, b) => a - b),
  source: 'reported',
  ...over,
});
const mineAll = [mine(1, 3), mine(2, 3), mine(3, 3)];
const at = (turn: number, ...rest: Parameters<typeof board>[0]): TurnBoard => ({ turn, board: board([...mineAll, ...rest]) });
const before = at(3, mine(4, 3, X), mine(5, 5, X), mine(6, 2, Y), mine(7, 2, Y));
const NO_CARDS: string[] = [];

describe('pactBreachWatch', () => {
  it('a party taking, in view, a territory another party held is `broken`, naming who broke it against whom', () => {
    const after = at(4, mine(4, 3, X), mine(5, 1, X), mine(6, 3, X), mine(7, 2, Y));
    expect(pactBreachWatch(reported([X, Y]), { graph, boards: [before, after], me: ME, turn: 5, players, cards: NO_CARDS })).toEqual([
      { kind: 'broken', by: X, against: Y, turn: 3, territories: [6], evidence: `player ${X} took territories 6 from player ${Y} on turn 3` },
    ]);
  });

  it('lost into the fog beside the other party is `massing` (ambiguous), never `broken`', () => {
    const after = at(4, mine(4, 3, X), mine(5, 1, X), fogged(6), mine(7, 2, Y));
    const flags = pactBreachWatch(reported([X, Y]), { graph, boards: [before, after], me: ME, turn: 5, players, cards: NO_CARDS });
    expect(flags.map((f) => [f.kind, f.by, f.against, f.territories, f.ambiguous])).toEqual([['massing', X, Y, [6], true]]);
  });

  it('a fog reveal is no event: a territory fogged before and seen as the other party\'s after', () => {
    const fogBefore = at(3, mine(4, 3, X), mine(5, 5, X), fogged(6), mine(7, 2, Y));
    const after = at(4, mine(4, 3, X), mine(5, 1, X), mine(6, 3, X), mine(7, 2, Y));
    expect(pactBreachWatch(reported([X, Y]), { graph, boards: [fogBefore, after], me: ME, turn: 5, players, cards: NO_CARDS })).toEqual([]);
  });

  it('with Gift possibly in play (or the cards unknown) a take may be a gift: `massing`, not `broken`', () => {
    const after = at(4, mine(4, 3, X), mine(5, 1, X), mine(6, 3, X), mine(7, 2, Y));
    for (const cards of [['Gift'], undefined]) {
      const flags = pactBreachWatch(reported([X, Y]), { graph, boards: [before, after], me: ME, turn: 5, players, cards });
      expect(flags.map((f) => [f.kind, f.ambiguous])).toEqual([['massing', true]]);
    }
  });

  it('only while the pact binds: a take before it was agreed, or after it ended, is nothing', () => {
    const after = at(4, mine(4, 3, X), mine(5, 1, X), mine(6, 3, X), mine(7, 2, Y));
    const o = { graph, boards: [before, after], me: ME, turn: 5, players, cards: NO_CARDS };
    expect(pactBreachWatch(reported([X, Y], { agreedTurn: 4, createdTurn: 4 }), o)).toEqual([]);
    expect(pactBreachWatch(reported([X, Y], { status: 'ended', endedTurn: 3 }), o)).toEqual([]);
    // A party's notice that has run frees it: its take after that is no breach.
    expect(pactBreachWatch(reported([X, Y, Z], { notices: [{ player: X, turn: 2, rest: 'continue' }] }), o)).toEqual([]);
  });

  it('never watches me: a pact I left is watched only between the others', () => {
    const left = reported([ME, X, Y], { source: 'ledger', notices: [{ player: ME, turn: 2, rest: 'continue' }] });
    const after = at(4, mine(4, 3, X), mine(5, 1, X), mine(6, 3, X), mine(7, 2, Y), mine(3, 4, X));
    const flags = pactBreachWatch(left, { graph, boards: [before, after], me: ME, turn: 5, players, cards: NO_CARDS });
    expect(flags.map((f) => [f.by, f.against])).toEqual([[X, Y]]);
  });
});

describe('pactsWithoutMe with the watch, and a broken pact no longer counted', () => {
  const after = at(4, mine(4, 3, X), mine(5, 1, X), mine(6, 3, X), mine(7, 2, Y));

  it('marks a ledger pact broken; a mod alliance is watched over the turn just resolved only', () => {
    const known = pactsWithoutMe({
      pacts: [reported([X, Y])],
      me: ME,
      turn: 5,
      players,
      mod: [[X, Y]],
      watch: { graph, boards: [before, after], cards: NO_CARDS },
    });
    expect(known.map((k) => [k.source, k.broken ?? false])).toEqual([
      ['mod', false],
      ['reported', true],
    ]);
    expect(known.find((k) => k.source === 'reported')!.flags).toEqual([expect.objectContaining({ kind: 'broken', by: X, against: Y })]);
  });

  it('a broken pact is no peace for the coalition, no pair for the joint attack, and no joint threat', () => {
    const broken: KnownPact = { parties: [X, Y], source: 'reported', agreement: 'p1', broken: true, flags: [] };
    expect(atPeaceWith([broken], X)).toEqual([]);
    expect(pactPairs([broken])).toEqual([]);
    const b = board([mine(4, 3), mine(3, 3, X), mine(5, 3, Y)]);
    expect(pactJointThreats(graph, b, ME, [broken])).toEqual([]);
    expect(pactJointThreats(graph, b, ME, [{ ...broken, broken: false }])).toHaveLength(1);
  });

  // Owner decisions of 2026-12-01 (#686 follow-up).
  it('watches a game-enforced pact too: a Diplomacy card from the turn it binds, a mod alliance over the last turn', () => {
    const watch = { graph, boards: [before, after], cards: NO_CARDS };
    const card = (fromTurn: number) =>
      pactsWithoutMe({ me: ME, turn: 5, players, diplomacy: [{ players: [X, Y], untilTurn: 7, fromTurn }], watch })[0]!;
    // The take ran on turn 3's orders: a card binding from turn 3 saw it; one binding from turn 4 did not.
    expect(card(3)).toMatchObject({ source: 'card', broken: true, brokenPairs: [[X, Y]] });
    expect(card(4).broken).toBeUndefined();
    // The mod's alliance has no start turn read: only the turn just resolved (turn 3's orders, read on turn 4).
    expect(pactsWithoutMe({ me: ME, turn: 4, players, mod: [[X, Y]], watch })[0]).toMatchObject({ source: 'mod', broken: true });
    expect(pactsWithoutMe({ me: ME, turn: 5, players, mod: [[X, Y]], watch })[0]!.broken).toBeUndefined();
  });

  it('in a pact of three, a break between two parties ends peace between those two only', () => {
    const known = pactsWithoutMe({ pacts: [reported([X, Y, Z])], me: ME, turn: 5, players, watch: { graph, boards: [before, after], cards: NO_CARDS } });
    expect(known[0]).toMatchObject({ parties: [X, Y, Z], brokenPairs: [[X, Y]] });
    expect(known[0]!.broken).toBeUndefined();
    expect(atPeaceWith(known, X)).toEqual([Z]);
    expect(atPeaceWith(known, Z)).toEqual([X, Y]);
    expect(pactPairs(known)).toEqual([
      [X, Z],
      [Y, Z],
    ]);
    // X and Y beside my territory 4 no longer strike together; X and Z still may.
    const pact: KnownPact = { parties: [X, Y, Z], source: 'reported', agreement: 'p1', brokenPairs: [[X, Y]], flags: [] };
    expect(pactJointThreats(graph, board([mine(4, 3), mine(3, 3, X), mine(5, 3, Y)]), ME, [pact])).toEqual([]);
    expect(pactJointThreats(graph, board([mine(4, 3), mine(3, 3, X), mine(5, 3, Z)]), ME, [pact])).toHaveLength(1);
  });
});
