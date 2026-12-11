// #844 items 2, 4 and 5: an attack word is a plan only with a target after it, and an army count stated on a
// territory is my numbers. Warnings only. Every id and name is made up.
import { describe, expect, it } from 'vitest';
import { detectDisclosures, type DisclosureInput } from '../../src/analysis/disclosure.js';

const ME = 1001;
const ANN = 2002;
const BOB = 3003;
const players = [
  { id: ME, name: 'Mememe' },
  { id: ANN, name: 'Annabel' },
  { id: BOB, name: 'Bob' },
];
const territories = new Map([
  [77, 'Alaska'],
  [78, 'New Guinea'],
]);
const bonuses = new Map([[9, { name: 'Iron Coast', territories: [77] }]]);
const base = (o: Partial<DisclosureInput>): DisclosureInput => ({
  text: 'hello',
  me: ME,
  readers: 'public',
  players,
  agreements: [],
  territories,
  bonuses,
  ...o,
});
const kinds = (text: string, o: Partial<DisclosureInput> = {}) => detectDisclosures(base({ text, ...o })).map((d) => d.kind);

describe('plans: an attack word needs a target after it (#844 item 2)', () => {
  it('"I will take a short break" is no attack plan', () => {
    expect(kinds('I will take a short break')).toEqual([]);
    expect(kinds('I will take a nap first')).toEqual([]);
    expect(kinds("I'm going to take my time with this one")).toEqual([]);
    expect(kinds('I will hit the sack soon')).toEqual([]);
    expect(kinds('I will push back my reply until tonight')).toEqual([]);
    expect(kinds("I'll finish my coffee and play")).toEqual([]);
    expect(kinds('I will take your advice')).toEqual([]);
  });
  it('still a plan with a territory, bonus, link token, player, "bonus", a pronoun or a direction after it', () => {
    expect(kinds('I will take Alaska next turn')).toEqual(['plans']);
    expect(kinds('I will take New Guinea next turn')).toEqual(['plans']);
    expect(kinds('I will take the Iron Coast')).toEqual(['plans']);
    expect(kinds('I will take <a t=77> next turn')).toEqual(['plans']);
    expect(kinds('I will attack Bob next turn')).toEqual(['plans']);
    expect(kinds("I will take Bob's bonus")).toEqual(['plans']);
    expect(kinds('I will take their bonus')).toEqual(['plans']);
    expect(kinds('I will hit his stack')).toEqual(['plans']);
    expect(kinds('I will take out Bob')).toEqual(['plans']);
    expect(kinds('I will finish him off')).toEqual(['plans']);
    expect(kinds('I will finish her off')).toEqual(['plans']);
    expect(kinds('I will take her advice')).toEqual([]);
    expect(kinds('Next turn I will attack in the east.')).toEqual(['plans']);
    expect(kinds("I'm attacking Annabel")).toEqual(['plans']);
  });
});

describe('plans: "break" with a territory or a player after it (#844 item 5)', () => {
  it('"I will break through Alaska" and "I will break Bob" warn', () => {
    expect(kinds('I will break through Alaska')).toEqual(['plans']);
    expect(kinds('I will break into Alaska next turn')).toEqual(['plans']);
    expect(kinds('I will break Bob')).toEqual(['plans']);
    expect(detectDisclosures(base({ text: 'I will break Bob', readers: [BOB] }))).toEqual([
      expect.objectContaining({ kind: 'plans', targets: [BOB], concern: 'reader' }),
    ]);
  });
  it('not a break with no target', () => {
    expect(kinds('I will break for lunch')).toEqual([]);
    expect(kinds('I will break through eventually')).toEqual([]);
    expect(kinds('I need a break, I will be back')).toEqual([]);
  });
});

describe('numbers: an army count on a territory (#844 item 4)', () => {
  it('"I have 40 on Alaska" states my numbers', () => {
    expect(kinds('I have 40 on Alaska')).toEqual(['numbers']);
    expect(kinds('I have 40 on <a t=77>')).toEqual(['numbers']);
    expect(kinds('I have 12 in New Guinea and 3 at the Iron Coast')).toEqual(['numbers']);
    expect(kinds("I've got 25 sitting on Alaska")).toEqual(['numbers']);
  });
  it("not a turn, a bonus value, someone else's count, or an unknown place", () => {
    expect(kinds('see you on turn 5')).toEqual([]);
    expect(kinds('I will see you on turn 5 at Alaska')).toEqual([]);
    expect(kinds('I want that +5 bonus on Alaska')).toEqual([]);
    expect(kinds('You have 40 on Alaska')).toEqual([]);
    expect(kinds('I have 40 on my mind')).toEqual([]);
    expect(kinds('I was 5 in line at the shop')).toEqual([]);
  });
});

describe('a link token is no figure (#996/#991 review)', () => {
  it('a sentence with no number of its own is not my numbers, whatever ids its links carry', () => {
    expect(kinds('I keep my stack at <a t=77> for now')).not.toContain('numbers');
    expect(kinds('my armies stay near <a b=9>')).not.toContain('numbers');
    expect(kinds('I hold <a t=78> with my troops')).not.toContain('numbers');
  });
  it('a real figure beside a link still is', () => {
    expect(kinds('I have 40 armies on <a t=77>')).toContain('numbers');
    expect(kinds('I have 40 on <a t=77>')).toContain('numbers');
  });
});
