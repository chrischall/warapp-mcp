// #849 items 3–6: fewer disclosure misses and false alarms. Warnings only. Every id and name is made up.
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
  [78, 'Kenya'],
]);
const base = (o: Partial<DisclosureInput>): DisclosureInput => ({
  text: 'hello',
  me: ME,
  readers: 'public',
  players,
  agreements: [],
  territories,
  ...o,
});
const found = (text: string, o: Partial<DisclosureInput> = {}) => detectDisclosures(base({ text, ...o }));
const kinds = (text: string, o: Partial<DisclosureInput> = {}) => found(text, o).map((d) => d.kind);

describe('item 3: an attack with a time or turn but no target warns at low weight', () => {
  it('"I will attack next turn" warns, low weight, in public', () => {
    expect(found('I will attack next turn')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low', concern: 'public', targets: [] })]);
    expect(found("I'm attacking next turn")).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('Next turn I will attack.')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('I will strike on turn 6')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('we are going to attack in 2 turns')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
  });
  it('warns in private too (no target named), at low weight', () => {
    expect(found('I will attack next turn', { readers: [BOB] })).toEqual([
      expect.objectContaining({ kind: 'plans', level: 'low', concern: 'no-target' }),
    ]);
  });
  it('a low-weight plan is listed after full-weight warnings', () => {
    expect(kinds('I have 40 on Alaska. I will attack next turn.')).toEqual(['numbers', 'plans']);
  });
  it('no time or turn word, or an ordinary object: silent', () => {
    expect(kinds('I will attack')).toEqual([]);
    expect(kinds('I will take a short break')).toEqual([]);
    expect(kinds('I will take a short break next turn')).toEqual([]);
    expect(kinds('I will take my turn soon')).toEqual([]);
    expect(kinds('I will hit the sack tonight')).toEqual([]);
    expect(kinds('you will attack next turn')).toEqual([]);
  });
  it('a target still makes a full-weight plan, never a second one', () => {
    const d = found('I will attack Alaska next turn');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'plans', concern: 'public' });
    expect(d[0]).not.toHaveProperty('level');
  });
});

describe('item 4: a time unit between the number and the place is no army count', () => {
  it('the issue sentences are silent', () => {
    expect(kinds('I need 40 minutes in Kenya')).toEqual([]);
    expect(kinds('I have 2 hours on Alaska time')).toEqual([]);
    expect(kinds('I spent 3 days in Kenya')).toEqual([]);
    expect(kinds('I waited 30 seconds at Alaska')).toEqual([]);
    expect(kinds('I have 2 turns in Kenya')).toEqual([]);
    expect(kinds('I was 2 weeks in Kenya')).toEqual([]);
    expect(kinds('I have 40 mins on Alaska')).toEqual([]);
  });
  it('a count still warns', () => {
    expect(kinds('I have 40 in Kenya')).toEqual(['numbers']);
    expect(kinds('I have 40 armies in Kenya')).toEqual(['numbers']);
    expect(kinds('I have 40 sitting on Alaska')).toEqual(['numbers']);
  });
});

describe('item 5: phrasal "take you up on", "hit you up" are no targets', () => {
  it('silent', () => {
    expect(kinds('I will take you up on that')).toEqual([]);
    expect(kinds('I will take them up on the offer')).toEqual([]);
    expect(kinds('I will hit you up later')).toEqual([]);
    expect(kinds("I'll take u up on it next turn")).toEqual([]);
  });
  it('a pronoun target still warns', () => {
    expect(kinds('I will finish him off')).toEqual(['plans']);
    expect(kinds('I will hit you next turn')).toEqual(['plans']);
    expect(kinds('I will take them out')).toEqual(['plans']);
  });
});

describe('item 6: near, beside, next to, by, around count like on/at/in', () => {
  it('a count beside a place warns', () => {
    expect(kinds('I have 40 near Alaska')).toEqual(['numbers']);
    expect(kinds('I have 40 beside Alaska')).toEqual(['numbers']);
    expect(kinds('I have 40 next to Alaska')).toEqual(['numbers']);
    expect(kinds('I have 40 by Kenya')).toEqual(['numbers']);
    expect(kinds('I keep 25 around <a t=77>')).toEqual(['numbers']);
    expect(kinds('I have 40 sitting near Alaska')).toEqual(['numbers']);
  });
  it('with the same exclusions', () => {
    expect(kinds('I need 40 minutes near Kenya')).toEqual([]);
    expect(kinds('I was 2 hours by Alaska')).toEqual([]);
    expect(kinds('You have 40 near Alaska')).toEqual([]);
    expect(kinds('I will see you on turn 5 near Alaska')).toEqual([]);
    expect(kinds('I have 40 near my house')).toEqual([]);
    expect(kinds("I'll be back by 5 around Alaska")).toEqual([]);
  });
});

it('ids only in every warning (no names)', () => {
  for (const d of found('I will attack next turn. I have 40 near Alaska.', { readers: [ANN] })) {
    expect(d.warning).not.toMatch(/Annabel|Alaska/);
  }
});
