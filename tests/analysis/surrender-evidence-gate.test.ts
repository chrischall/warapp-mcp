import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import {
  gameOutlook,
  loggedThin,
  SURRENDER_EVIDENCE_COVERAGE,
  SURRENDER_TURNS,
  surrenderRun,
  surrenderStreak,
  thinLineRead,
  type LoggedIncomeTurn,
} from '../../src/analysis/outlook.js';
import { coalitionAdvice, type CoalitionInput } from '../../src/analysis/coalition.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

// Owner decision 2026-12-06 ("gate on evidence"): the surrender line counts a turn below it only when the figure it
// judges against is backed by evidence — the side's tracked or visible income, or its frontier coverage at
// SURRENDER_EVIDENCE_COVERAGE (0.4) or more. On a thin read (an estimate lifted by calibration or the plan's own,
// under 0.4 of the frontier read, the tracked figure alone not putting me under the line) the turn is "thin read, not
// judged": not counted, and a running streak is held, not reset. The live case: a free-for-all, my income 90, the
// strongest opponent tracked at ~112 with ~20% of its frontier read, the plan's estimate ~300, the line at 200; the
// line read below for 2 of 3 turns on a close game. Synthetic, scaled down: mine 5, tracked 7, the plan's 20.

const ME = 10;
const FOE = 20;
const OTHER = 30;

/**
 * Me on T1–T2 (West, T1–T2, +`west`); T3 neutral between; the foe's hub T4 (Middle, +`middle`) beside six fogged
 * territories T5–T10 (East = T5–T7, +15), so its frontier is mostly hidden; a third player on T11 beside T1.
 */
function star(middle: number, west = 0): GameMap {
  const links: Record<number, number[]> = {
    1: [2, 11],
    2: [1, 3],
    3: [2, 4],
    4: [3, 5, 6, 7, 8, 9, 10],
    5: [4],
    6: [4],
    7: [4],
    8: [4],
    9: [4],
    10: [4],
    11: [1],
  };
  return {
    id: 1,
    name: 'Star',
    territories: Object.entries(links).map(([id, connectedTo]) => ({ id: Number(id), name: `T${id}`, connectedTo })),
    bonuses: [
      ...(west ? [{ id: 1, name: 'West', value: west, territoryIds: [1, 2], bonusIds: [] }] : []),
      { id: 2, name: 'East', value: 15, territoryIds: [5, 6, 7], bonusIds: [] },
      { id: 3, name: 'Middle', value: middle, territoryIds: [4], bonusIds: [] },
    ],
    distributionModes: [],
  };
}
const foe = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: FOE }, armies });
const other = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: OTHER }, armies });
const game = { players: [{ id: ME }, { id: FOE }, { id: OTHER }] };
const hidden = [5, 6, 7, 8, 9, 10].map(fogged);
/** Me on T1–T2 (both: West held), or on T1 alone (T2 neutral). */
const both = () => board([mine(1, 1), mine(2, 1), neutral(3, 2), foe(4, 30), ...hidden, other(11, 1)]);
const one = () => board([mine(1, 1), neutral(2, 2), neutral(3, 2), foe(4, 30), ...hidden, other(11, 1)]);
const turns = (from: number, boards: ReturnType<typeof board>[]): TurnBoard[] => boards.map((b, i) => ({ turn: from + i, board: b }));
const plans = (figure: number, ts: number[]) => new Map(ts.map((t) => [t, new Map([[FOE, figure]])]));

describe('the surrender line gates on evidence (owner decision 2026-12-06)', () => {
  it('the live case: an estimate the plan lifts over a thin frontier read is not judged, every turn', () => {
    const o = gameOutlook({ graph: buildGraph(star(2)), me: ME, boards: turns(4, [both(), both(), both()]), game, planIncomes: plans(20, [4, 5, 6]) });
    // The rest of the outlook's maths is unchanged: the estimate is the plan's, the lean behind.
    const inc = o.turns.at(-1)!.income!;
    expect(inc).toMatchObject({ mine: 5, theirs: { playerId: FOE, low: 7, estimate: 20 }, planned: true, lean: 'behind' });
    for (const t of o.turns) {
      expect(t.surrenderThin).toMatchObject({ players: [FOE], reason: 'plan-estimate', tracked: 7 });
      expect(t.surrenderThin!.coverage === null || t.surrenderThin!.coverage < SURRENDER_EVIDENCE_COVERAGE).toBe(true);
    }
    const line = o.surrenderLine!;
    expect(line).toMatchObject({ crossed: false, turnsBelow: 0, line: 13.33, thin: { players: [FOE], reason: 'plan-estimate', tracked: 7 } });
    expect(line.opponents).toBeUndefined();
    expect(line.advice).toMatch(/^Thin read, not judged/);
    expect(line.advice).toMatch(/No surrender advice on a thin read/);
    expect(o.basis).toMatch(/Thin read, not judged/);
    expect(o.basis).not.toMatch(/Surrender line crossed/);
  });

  it('judges a thin read the tracked figure alone puts under the line', () => {
    // Middle +10: the foe visibly earns 15, and my 5 is under two-thirds of that whatever the estimate.
    const o = gameOutlook({ graph: buildGraph(star(10)), me: ME, boards: turns(4, [both(), both(), both()]), game, planIncomes: plans(40, [4, 5, 6]) });
    expect(o.turns.every((t) => !t.surrenderThin)).toBe(true);
    expect(o.surrenderLine).toMatchObject({ crossed: true, turnsBelow: SURRENDER_TURNS });
    expect(o.surrenderLine!.thin).toBeUndefined();
  });

  it('a thin turn holds the streak, and the outlook log carries it past the window', () => {
    // West +3: on both T1–T2 my income is 8, under the plan's line (13.33) and the tracked 9 but not two-thirds of 9
    // (6): thin. On T1 alone it is 5: under two-thirds of the tracked 9, so judged below on the evidence alone.
    const g = buildGraph(star(4, 3));
    const boards = turns(5, [both(), one(), one()]);
    const planIncomes = plans(20, [5, 6, 7]);
    const o = gameOutlook({ graph: g, me: ME, boards, game, planIncomes });
    expect(o.turns.map((t) => !!t.surrenderThin)).toEqual([true, false, false]);
    expect(o.surrenderLine).toMatchObject({ crossed: false, turnsBelow: 2 });
    // Turns 3 and 4 logged below: the thin turn 5 holds the streak, so it runs 4 turns and crosses.
    const below: LoggedIncomeTurn = { income: { mine: 5, low: 9, estimate: 20, playerId: FOE } };
    const withLog = gameOutlook({ graph: g, me: ME, boards, game, planIncomes, surrenderLog: { '3': below, '4': below } });
    expect(withLog.surrenderLine).toMatchObject({ crossed: true, turnsBelow: 4 });
    // A logged turn without the mark but with its evidence is told thin from it (skipped, the streak held).
    const thinLogged: LoggedIncomeTurn = { ...below, income: { ...below.income!, mine: 8 }, evidence: { opponents: [{ playerId: FOE, coverage: 0.1 }] } };
    const derived = gameOutlook({ graph: g, me: ME, boards, game, planIncomes, surrenderLog: { '3': below, '4': thinLogged } });
    expect(derived.surrenderLine).toMatchObject({ crossed: true, turnsBelow: 3 });
    // Without a thin turn in the window the log is not read: the window alone counts, as before.
    const plain = gameOutlook({ graph: g, me: ME, boards: turns(5, [one(), one()]), game, planIncomes, surrenderLog: { '3': below, '4': below } });
    expect(plain.surrenderLine).toMatchObject({ crossed: false, turnsBelow: 2 });
  });

  it('the outlook log keeps the mark and the coalition reads the same streak', () => {
    const o = gameOutlook({ graph: buildGraph(star(4, 3)), me: ME, boards: turns(5, [both(), one(), one()]), game, planIncomes: plans(20, [5, 6, 7]) });
    expect(o.turns[0]!.surrenderThin).toBeDefined();
    const log: Record<string, LoggedIncomeTurn> = {
      '4': { income: { mine: 5, low: 9, estimate: 20, playerId: FOE } },
      '5': { income: { mine: 8, low: 9, estimate: 20, playerId: FOE }, surrenderThin: true },
      '6': { income: { mine: 5, low: 9, estimate: 20, playerId: FOE } },
      '7': { income: { mine: 5, low: 9, estimate: 20, playerId: FOE } },
    };
    const s = surrenderStreak(log, 7);
    expect(s.turns).toBe(3);
    expect([...s.leads.keys()]).toEqual([7, 6, 4]);
  });
});

describe('thinLineRead and surrenderRun (pure)', () => {
  it('a thin read needs a lifted estimate, coverage under 0.4 and the tracked figure alone not under the line', () => {
    // The live case: 90 against a tracked 112 and an estimate of 300 (line 200), 20% of the frontier read.
    expect(thinLineRead(90, { low: 112, estimate: 300 }, 0.2)).toBe(true);
    expect(thinLineRead(90, { low: 112, estimate: 300 }, null)).toBe(true);
    expect(thinLineRead(90, { low: 112, estimate: 300 }, 0.4)).toBe(false);
    // Not lifted: the tracked figure is the figure.
    expect(thinLineRead(60, { low: 100, estimate: 100 }, 0.1)).toBe(false);
    // The tracked figure alone puts me under: 60 < ⅔ × 112.
    expect(thinLineRead(60, { low: 112, estimate: 300 }, 0.1)).toBe(false);
    // Not under the line at all.
    expect(thinLineRead(250, { low: 112, estimate: 300 }, 0.1)).toBe(false);
  });

  it('skips thin turns, ends at the first turn neither below nor thin or a gap, and says whether it ran to the start', () => {
    const t = (turn: number, s: 'b' | 't' | 'n') => ({ turn, s });
    const run = (xs: ReturnType<typeof t>[]) => surrenderRun(xs, (x) => x.s === 'b', (x) => x.s === 't');
    expect(run([t(4, 'b'), t(5, 't'), t(6, 'b')])).toEqual({ counted: 2, open: true });
    expect(run([t(4, 'b'), t(5, 'b'), t(6, 't')])).toEqual({ counted: 2, open: true });
    expect(run([t(4, 'n'), t(5, 't'), t(6, 'b')])).toEqual({ counted: 1, open: false });
    expect(run([t(4, 'b'), t(6, 'b')])).toEqual({ counted: 1, open: false });
    expect(run([t(4, 't')])).toEqual({ counted: 0, open: true });
  });

  it('loggedThin: marked, told from the evidence when it can be, else judged', () => {
    const x: LoggedIncomeTurn = { income: { mine: 90, low: 112, estimate: 300, playerId: FOE } };
    expect(loggedThin(x)).toBe(false);
    expect(loggedThin({ ...x, surrenderThin: true })).toBe(true);
    expect(loggedThin({ ...x, evidence: { opponents: [{ playerId: FOE, coverage: 0.2 }] } })).toBe(true);
    expect(loggedThin({ ...x, evidence: { opponents: [{ playerId: FOE, coverage: 0.6 }] } })).toBe(false);
    expect(loggedThin({ ...x, evidence: { opponents: [{ playerId: OTHER, coverage: 0.2 }] } })).toBe(false);
    // A team side, or the strongest anywhere with no evidence row: cannot tell, judged.
    expect(loggedThin({ income: { ...x.income!, team: 1 }, evidence: { opponents: [{ playerId: FOE, coverage: 0.2 }] } })).toBe(false);
    expect(loggedThin({ ...x, surrender: { low: 112, estimate: 300, playerId: OTHER }, evidence: { opponents: [{ playerId: FOE, coverage: 0.2 }] } })).toBe(false);
  });
});

describe('the coalition counts its grace from the counted turns (owner decision 2026-12-06)', () => {
  const base = (over: Partial<CoalitionInput>): CoalitionInput => ({
    me: ME,
    myIncome: 12,
    leader: { playerId: FOE, estimate: 30 },
    opponents: [
      { playerId: FOE, low: 30, estimate: 30, calibrated: true },
      { playerId: OTHER, low: 25, estimate: 25, calibrated: true },
    ],
    playersLeft: 3,
    bordersLeader: new Set([OTHER]),
    turnsBelow: SURRENDER_TURNS,
    turn: 9,
    ...over,
  });

  it('a thin turn skipped in the streak is no turn of the count: the crossing is the third counted turn', () => {
    // Counted 3, 4, 6, 8 (5 and 7 thin): crossed on turn 6 with a lead of 15; now 18, so the lead grew. (Counted
    // back from the turn, as before, the crossing read turn 7, which has no lead: not growing, wrongly in force.)
    const r = coalitionAdvice(base({ turnsBelow: 4, turn: 8, leads: new Map([[8, 18], [6, 15], [4, 10], [3, 10]]) }))!;
    expect(r.lead).toEqual({ atCrossing: 15, now: 18, growing: true });
    expect(r.inForce).toBe(false);
  });
});
