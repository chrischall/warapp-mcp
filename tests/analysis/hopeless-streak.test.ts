import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import {
  gameOutlook,
  hopelessStreak,
  hopelessThin,
  loggedHopeless,
  HOPELESS_CALIBRATED_TURNS,
  HOPELESS_SOLID_TURNS,
  hopelessMet,
  pastSurrenderLine,
  SURRENDER_HOPELESS_RATIO,
  type HopelessCheck,
  type LoggedIncomeTurn,
} from '../../src/analysis/outlook.js';
import { atPeaceWith, type KnownPact } from '../../src/analysis/pacts.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import type { GameMap } from '../../src/normalize.js';
import { outlookLogPath, readOutlookLog, recordOutlook } from '../../src/outlook-log.js';
import { compactHopelessOf, compactOutlookOf, storedPlanOf } from '../../src/tools/my-games.js';
import { board, fogged, mine, neutral } from './helpers.js';

// #955 (owner rule 2026-12-06), #994 (moved 2026-12-09): a game is hopeless when my side's income (mine plus my active
// allies') stays below HALF of the strongest side's for 2 turns running on solid reads, or 3 when some of them are below
// only on the calibrated estimate (a `thin` read), never in the opening, with no bonus or ally path back. The check is
// made every turn the outlook is read, kept per turn in the outlook log, and its streak counted: an opening turn, or one
// below only on the plan's own fog estimate (`prior`), neither counts nor resets it. Advice only: nothing acts on it.

const ME = 1;

const p = (territoryId: number, playerId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });

/** T1–T10 in a line: me on T1 (5); players 2 and 3 on bonuses worth 10 (15 apiece); player 4 on one worth 15 (20). */
const wide: GameMap = {
  id: 2,
  name: 'Wide',
  territories: Array.from({ length: 10 }, (_, i) => i + 1).map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 10),
  })),
  bonuses: [
    { id: 1, name: 'Two', value: 10, territoryIds: [3, 4], bonusIds: [] },
    { id: 2, name: 'Three', value: 10, territoryIds: [6, 7], bonusIds: [] },
    { id: 3, name: 'Four', value: 15, territoryIds: [9, 10], bonusIds: [] },
  ],
  distributionModes: [],
};
const wb = () => board([mine(1, 10, ME), neutral(2, 2), p(3, 2, 5), p(4, 2, 5), neutral(5, 2), p(6, 3, 5), p(7, 3, 5), neutral(8, 2), p(9, 4, 5), p(10, 4, 5)]);
const turnsFrom = (from: number, n: number, b: () => ReturnType<typeof board>): TurnBoard[] => Array.from({ length: n }, (_, i) => ({ turn: from + i, board: b() }));
const wideGame = { players: [{ id: ME }, { id: 2 }, { id: 3 }, { id: 4 }] };
const wideOutlook = (extra: Partial<Parameters<typeof gameOutlook>[0]> = {}, boards = turnsFrom(4, 3, wb)) =>
  gameOutlook({ graph: buildGraph(wide), me: ME, boards, game: wideGame, ...extra });

const check = (read: HopelessCheck['read'], below: boolean): HopelessCheck => ({
  mySide: below ? 5 : 10,
  theirSide: 20,
  ratio: below ? 0.25 : 0.5,
  coverage: 1,
  read,
  below,
  members: { mine: [ME], theirs: [4] },
});
const logged = (c: HopelessCheck): LoggedIncomeTurn => ({ hopeless: c });

describe('the hopeless streak (#955, owner rule 2026-12-06)', () => {
  it('the owner\'s line (2026-12-09): half, 2 solid turns, 3 calibrated', () => {
    expect(SURRENDER_HOPELESS_RATIO).toBe(1 / 2);
    expect(HOPELESS_SOLID_TURNS).toBe(2);
    expect(HOPELESS_CALIBRATED_TURNS).toBe(3);
  });

  it('two solid turns below half: hopeless, counted every turn, not only once the 2/3 line crossed', () => {
    expect(wideOutlook({}, turnsFrom(5, 2, wb)).hopeless).toMatchObject({ streak: 2, solidStreak: 2, needed: 2, hopeless: true });
    const o = wideOutlook();
    expect(o.hopeless).toMatchObject({
      turn: 6,
      streak: 3,
      solidStreak: 3,
      needed: HOPELESS_SOLID_TURNS,
      mySide: 5,
      theirSide: 20,
      ratio: 0.25,
      members: { mine: [ME], theirs: [4] },
      read: 'solid',
      solid: true,
      below: true,
      hopeless: true,
    });
    // One check per turn of the window, oldest first.
    expect(o.hopelessChecks?.map((c) => [c.turn, c.read, c.below])).toEqual([
      [4, 'solid', true],
      [5, 'solid', true],
      [6, 'solid', true],
    ]);
    // The crossed line's advice cites the streak.
    expect(o.surrenderLine!.advice).toContain('Hopeless check (3 solid turns below half so far, 2 needed): met.');
  });

  it('is computed below the 2/3 line too, and is false while the streak is short', () => {
    const o = wideOutlook({}, turnsFrom(6, 1, wb));
    expect(o.surrenderLine?.crossed).toBe(false);
    expect(o.hopeless).toMatchObject({ streak: 1, hopeless: false, solid: true });
  });

  it('a thin (calibrated-only) turn counts toward the 3-turn streak and ends the solid run (#994)', () => {
    // thin, solid: 2 turns, only 1 solid running: 3 needed, not met.
    const one = { '5': logged(check('thin', true)) };
    expect(wideOutlook({ surrenderLog: one }, turnsFrom(6, 1, wb)).hopeless).toMatchObject({ streak: 2, solidStreak: 1, needed: 3, hopeless: false });
    // thin, thin, solid: 3 turns running, met on the calibrated count.
    const two = { '4': logged(check('thin', true)), '5': logged(check('thin', true)) };
    const o = wideOutlook({ surrenderLog: two }, turnsFrom(6, 1, wb));
    expect(o.hopeless).toMatchObject({ streak: 3, solidStreak: 1, needed: 3, hopeless: true });
    // solid, thin, solid, solid: the last two are solid, met at 2.
    const mixed = { '3': logged(check('solid', true)), '4': logged(check('thin', true)), '5': logged(check('solid', true)) };
    expect(wideOutlook({ surrenderLog: mixed }, turnsFrom(6, 1, wb)).hopeless).toMatchObject({ streak: 4, solidStreak: 2, hopeless: true });
    // An opening turn, or one below only on the plan's fog estimate (prior), is skipped: neither counted nor ending it.
    for (const skipped of ['opening', 'prior'] as const) {
      const log = { '4': logged(check('solid', true)), '5': logged(check(skipped, true)) };
      expect(wideOutlook({ surrenderLog: log }, turnsFrom(6, 1, wb)).hopeless).toMatchObject({ streak: 2, solidStreak: 2, hopeless: true });
    }
  });

  it('a solid turn at or above a third resets the streak', () => {
    const log = { '3': logged(check('solid', true)), '4': logged(check('solid', true)), '5': logged(check('solid', false)) };
    expect(wideOutlook({ surrenderLog: log }, turnsFrom(6, 1, wb)).hopeless).toMatchObject({ streak: 1, hopeless: false });
  });

  it('a logged check wins over the window\'s own for that turn (it was made with that turn\'s alliances)', () => {
    const log = { '5': logged(check('solid', false)) };
    expect(wideOutlook({ surrenderLog: log }).hopeless).toMatchObject({ streak: 1, hopeless: false });
  });

  it('an alliance on my side lifts me out', () => {
    const o = wideOutlook({ alliances: { mine: [2], peersOf: () => [] } });
    expect(o.hopeless).toMatchObject({ mySide: 20, theirSide: 20, ratio: 1, members: { mine: [ME, 2], theirs: [4] }, below: false, streak: 0, hopeless: false });
  });

  it('met with an active ally on my side: flagged, and the advice says not to surrender (owner rule 2026-12-01)', () => {
    // Player 4's bonus is worth 30 (35 a turn); player 2 holds T3 alone (5). Me 5 + ally 5 = 10, under a third of 35.
    const big: GameMap = { ...wide, bonuses: wide.bonuses.map((b) => (b.id === 3 ? { ...b, value: 30 } : b)) };
    const nb = () => board([mine(1, 10, ME), neutral(2, 2), p(3, 2, 5), neutral(4, 2), neutral(5, 2), p(6, 3, 5), p(7, 3, 5), neutral(8, 2), p(9, 4, 5), p(10, 4, 5)]);
    const o = gameOutlook({ graph: buildGraph(big), me: ME, boards: turnsFrom(4, 3, nb), game: wideGame, alliances: { mine: [2], peersOf: () => [] } });
    expect(o.hopeless).toMatchObject({ members: { mine: [ME, 2] }, below: true, hopeless: true, allied: [2] });
    expect(o.surrenderLine!.advice).toMatch(/met, but an active truce or alliance \(player 2\): do not surrender\.$/);
    // Without the alliance the flag is absent and the advice ends at "met".
    const alone = gameOutlook({ graph: buildGraph(big), me: ME, boards: turnsFrom(4, 3, nb), game: wideGame });
    expect(alone.hopeless?.allied).toBeUndefined();
    expect(alone.surrenderLine!.advice).toMatch(/: met\.$/);
  });

  it("a pact partner of the leader counts on the leader's side", () => {
    /** T1–T8, bonus East T6–T8 (+5): me 5, players 3 and 4 at 5 each, the leader 2 at 10: 5 is half of 10. */
    const line: GameMap = {
      id: 1,
      name: 'Line',
      territories: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, name: `T${id}`, connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 8) })),
      bonuses: [{ id: 2, name: 'East', value: 5, territoryIds: [6, 7, 8], bonusIds: [] }],
      distributionModes: [],
    };
    const lb = () => board([mine(1, 10, ME), p(2, 4, 5), neutral(3, 2), p(4, 3, 5), neutral(5, 2), p(6, 2, 10), p(7, 2, 10), p(8, 2, 10)]);
    const game = { players: [{ id: ME }, { id: 2 }, { id: 3 }, { id: 4 }] };
    const out = (alliances?: Parameters<typeof gameOutlook>[0]['alliances']) =>
      gameOutlook({ graph: buildGraph(line), me: ME, boards: turnsFrom(4, 3, lb), game, ...(alliances ? { alliances } : {}) });
    expect(out().hopeless).toMatchObject({ mySide: 5, theirSide: 10, below: false, streak: 0, hopeless: false });
    const pacts: KnownPact[] = [{ parties: [2, 3, 4], source: 'reported', agreement: 'p1' }];
    expect(out({ mine: [], peersOf: (id) => atPeaceWith(pacts, id) }).hopeless).toMatchObject({
      mySide: 5,
      theirSide: 20,
      ratio: 0.25,
      members: { mine: [ME], theirs: [2, 3, 4] },
      streak: 3,
      hopeless: true,
    });
  });

  it('a 1v1 is counted', () => {
    const duel: GameMap = { ...wide, territories: wide.territories.slice(0, 10) };
    const db = () => board([mine(1, 10, ME), neutral(2, 2), neutral(3, 2), neutral(4, 2), neutral(5, 2), neutral(6, 2), neutral(7, 2), neutral(8, 2), p(9, 4, 5), p(10, 4, 5)]);
    const o = gameOutlook({ graph: buildGraph(duel), me: ME, boards: turnsFrom(4, 3, db), game: { players: [{ id: ME }, { id: 4 }] } });
    expect(o.hopeless).toMatchObject({ mySide: 5, theirSide: 20, members: { mine: [ME], theirs: [4] }, streak: 3, hopeless: true });
  });

  it('a team game: the sides are the teams', () => {
    const teams = { players: [{ id: ME, team: 0 }, { id: 2, team: 0 }, { id: 3, team: 1 }, { id: 4, team: 1 }] };
    const o = wideOutlook({ game: teams });
    expect(o.hopeless).toMatchObject({ mySide: 20, theirSide: 35, members: { mine: [ME, 2], theirs: [3, 4] }, below: false, hopeless: false });
  });

  it('a latest turn below half only on the plan\'s lifted estimate over a thin frontier read is `prior`: not counted, not hopeless', () => {
    // Me on T1 (5); the foe's hub T2 beside four fogged territories, tracked at ~7, the plan's estimate 20.
    const star: GameMap = {
      id: 3,
      name: 'Star',
      territories: [
        { id: 1, name: 'T1', connectedTo: [2] },
        { id: 2, name: 'T2', connectedTo: [1, 3, 4, 5, 6] },
        ...[3, 4, 5, 6].map((id) => ({ id, name: `T${id}`, connectedTo: [2] })),
      ],
      bonuses: [
        { id: 1, name: 'Hub', value: 2, territoryIds: [2], bonusIds: [] },
        { id: 2, name: 'East', value: 15, territoryIds: [3, 4, 5], bonusIds: [] },
      ],
      distributionModes: [],
    };
    const sb = () => board([mine(1, 1, ME), p(2, 9, 30), ...[3, 4, 5, 6].map(fogged)]);
    const planIncomes = new Map([4, 5, 6].map((t) => [t, new Map([[9, 20]])]));
    const o = gameOutlook({ graph: buildGraph(star), me: ME, boards: turnsFrom(4, 3, sb), game: { players: [{ id: ME }, { id: 9 }] }, planIncomes });
    expect(o.hopeless).toMatchObject({ mySide: 5, theirSide: 20, below: true, read: 'prior', solid: false, streak: 0, hopeless: false });
  });

  it('an opening turn is read `opening`, and a bonus in reach that closes the gap keeps it from hopeless', () => {
    expect(wideOutlook({}, turnsFrom(1, 3, wb)).hopeless).toMatchObject({ read: 'opening', solid: false, streak: 0, hopeless: false });
    // T2 is a +5 bonus beside me, defended by 2 neutrals: 5 + 5 reaches half of 20.
    const near: GameMap = { ...wide, bonuses: [...wide.bonuses, { id: 9, name: 'Near', value: 5, territoryIds: [2], bonusIds: [] }] };
    const o = gameOutlook({ graph: buildGraph(near), me: ME, boards: turnsFrom(4, 3, wb), game: wideGame });
    expect(o.hopeless).toMatchObject({ streak: 3, hopeless: false, closer: { bonus: 9, value: 5 } });
  });
});

describe('hopelessThin, loggedHopeless and hopelessStreak (pure)', () => {
  it('a thin read: below half on a lifted estimate, coverage under 0.4, the tracked figure alone not below', () => {
    expect(hopelessThin(5, { low: 7, estimate: 20 }, 0.2)).toBe(true);
    expect(hopelessThin(5, { low: 7, estimate: 20 }, null)).toBe(true);
    expect(hopelessThin(5, { low: 7, estimate: 20 }, 0.4)).toBe(false);
    expect(hopelessThin(5, { low: 20, estimate: 20 }, 0.1)).toBe(false);
    expect(hopelessThin(5, { low: 12, estimate: 30 }, 0.1)).toBe(false);
    expect(hopelessThin(11, { low: 7, estimate: 20 }, 0.1)).toBe(false);
  });

  it('a bad logged check is ignored', () => {
    expect(loggedHopeless(undefined)).toBeUndefined();
    expect(loggedHopeless('solid')).toBeUndefined();
    expect(loggedHopeless({ read: 'maybe', below: true })).toBeUndefined();
    expect(loggedHopeless({ read: 'solid', below: 'yes' })).toBeUndefined();
    expect(loggedHopeless({ read: 'thin', below: false })).toEqual({ read: 'thin', below: false });
    expect(loggedHopeless({ read: 'prior', below: true })).toEqual({ read: 'prior', below: true });
  });

  it('a played 1v1 read 0.61, 0.52, 0.48, 0.39 (solid reads): met on the fourth turn, two below half', () => {
    const ratios = [0.61, 0.52, 0.48, 0.39];
    const at = new Map(ratios.map((r, i) => [i + 1, { read: 'solid' as const, below: r < SURRENDER_HOPELESS_RATIO }]));
    expect(hopelessStreak((t) => at.get(t), 3)).toEqual({ streak: 1, solid: 1 });
    expect(hopelessMet(hopelessStreak((t) => at.get(t), 3))).toBe(false);
    expect(hopelessStreak((t) => at.get(t), 4)).toEqual({ streak: 2, solid: 2 });
    expect(hopelessMet(hopelessStreak((t) => at.get(t), 4))).toBe(true);
  });

  it('the blacklisting game (#994): calibrated-only turns below half are met at three', () => {
    // Tracked under half's reach, calibrated far over it, coverage 0.34: thin every turn.
    const at = new Map([16, 17, 18].map((t) => [t, { read: 'thin' as const, below: true }]));
    expect(hopelessStreak((t) => at.get(t), 17)).toEqual({ streak: 2, solid: 0 });
    expect(hopelessMet(hopelessStreak((t) => at.get(t), 17))).toBe(false);
    expect(hopelessMet(hopelessStreak((t) => at.get(t), 18))).toBe(true);
  });

  it('a gap ends the streak', () => {
    const at = new Map([
      [3, { read: 'solid' as const, below: true }],
      [5, { read: 'solid' as const, below: true }],
      [6, { read: 'thin' as const, below: true }],
    ]);
    expect(hopelessStreak((t) => at.get(t), 6)).toEqual({ streak: 2, solid: 0 });
  });
});

describe('the hopeless check is kept in the outlook log (#955)', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('survives a reload of the log, and a later turn counts on from it', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hopeless-'));
    await recordOutlook(dir, 77, ME, wideOutlook({}, turnsFrom(4, 2, wb)));
    const log = (await readOutlookLog(dir, 77, ME))!;
    expect(log.turns['4']!.hopeless).toMatchObject({ read: 'solid', below: true, mySide: 5, theirSide: 20, ratio: 0.25 });
    expect(log.turns['5']!.hopeless).toMatchObject({ read: 'solid', below: true });
    // Turn 6 alone, the log read back: the streak runs on from turns 4 and 5.
    const next = wideOutlook({ surrenderLog: log.turns }, turnsFrom(6, 1, wb));
    expect(next.hopeless).toMatchObject({ streak: 3, hopeless: true });
    await recordOutlook(dir, 77, ME, next);
    const again = (await readOutlookLog(dir, 77, ME))!;
    expect(again.turns['6']!.hopeless).toMatchObject({ read: 'solid', below: true });
  });

  it("re-recording a window keeps an earlier turn's logged check, and the latest turn's is replaced", async () => {
    dir = await mkdtemp(join(tmpdir(), 'hopeless-'));
    await recordOutlook(dir, 78, ME, wideOutlook({ alliances: { mine: [2], peersOf: () => [] } }, turnsFrom(4, 1, wb)));
    expect((await readOutlookLog(dir, 78, ME))!.turns['4']!.hopeless).toMatchObject({ below: false, mySide: 20 });
    // Turn 5 without the alliance: turn 4 keeps the check it was logged with.
    await recordOutlook(dir, 78, ME, wideOutlook({}, turnsFrom(4, 2, wb)));
    const log = (await readOutlookLog(dir, 78, ME))!;
    expect(log.turns['4']!.hopeless).toMatchObject({ below: false, mySide: 20 });
    expect(log.turns['5']!.hopeless).toMatchObject({ below: true, mySide: 5 });
  });

  it('the compact outlook (turn queue, lean and structured plan) carries the check and streak every turn (#984)', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hopeless-'));
    // One turn below half: not met yet, and still shown (before #984 nothing showed until the 2/3 line crossed).
    await recordOutlook(dir, 80, ME, wideOutlook({}, turnsFrom(5, 1, wb)));
    expect(compactOutlookOf(await readOutlookLog(dir, 80, ME))!.hopeless).toEqual({
      mySide: 5,
      theirSide: 20,
      ratio: 0.25,
      read: 'solid',
      below: true,
      streak: 1,
      needed: 2,
      met: false,
    });
    await recordOutlook(dir, 80, ME, wideOutlook({ alliances: { mine: [2], peersOf: () => [] } }, turnsFrom(6, 1, wb)));
    // An ally lifts my side to 20 of 20: not below, streak 0, the ally named by id.
    expect(compactOutlookOf(await readOutlookLog(dir, 80, ME))!.hopeless).toMatchObject({ mySide: 20, below: false, streak: 0, met: false, allied: [2] });
  });

  it('compactHopelessOf leaves a bad entry out, and a check logged before the streak was kept shows without one', () => {
    expect(compactHopelessOf(undefined, undefined)).toBeUndefined();
    expect(compactHopelessOf({ read: 'solid', below: true, mySide: 'x', theirSide: 2 }, undefined)).toBeUndefined();
    expect(compactHopelessOf({ ...check('solid', true) }, undefined)).toEqual({ mySide: 5, theirSide: 20, ratio: 0.25, read: 'solid', below: true });
    expect(compactHopelessOf({ ...check('thin', true) }, { streak: 3, needed: 3, hopeless: true, allied: ['x', 4] })).toMatchObject({ streak: 3, needed: 3, met: true, allied: [4] });
  });

  it('a corrupt log file is ignored: no streak from it, and the next record replaces it', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hopeless-'));
    await mkdir(join(dir, 'outlook'), { recursive: true });
    await writeFile(outlookLogPath(dir, 79), '{ not json');
    expect(await readOutlookLog(dir, 79, ME)).toBeUndefined();
    await recordOutlook(dir, 79, ME, wideOutlook({}, turnsFrom(6, 1, wb)));
    const log = (await readOutlookLog(dir, 79, ME))!;
    expect(log.turns['6']!.hopeless).toMatchObject({ read: 'solid', below: true });
    // A well-formed file whose check is garbage: the entry is ignored, the streak stops there.
    const raw = JSON.parse(await readFile(outlookLogPath(dir, 79), 'utf8'));
    raw.turns['5'] = { mine: 0, low: null, high: null, ratio: { low: 0, high: null }, state: 'even', hopeless: { read: 'solid', below: 'yes' } };
    await writeFile(outlookLogPath(dir, 79), JSON.stringify(raw));
    const read = (await readOutlookLog(dir, 79, ME))!;
    expect(wideOutlook({ surrenderLog: read.turns }, turnsFrom(7, 1, wb)).hopeless).toMatchObject({ streak: 2 });
  });
});

// #1113 (owner rule 2026-12-17): never surrender when it is known an AI will take my place.
describe('a surrendered seat that goes to an AI (#1113)', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('hopeless on the incomes, but never hopeless and never past the surrender line: the reason says why', () => {
    const o = wideOutlook({ surrenderBecomes: 'AI' });
    expect(o.surrenderBecomes).toBe('AI');
    // The figures stay: the streak is met, the call is not.
    expect(o.hopeless).toMatchObject({ below: true, streak: 3, solidStreak: 3, needed: 2, hopeless: false, reason: 'surrender-turns-ai' });
    expect(o.surrenderLine).toMatchObject({ crossed: false, turnsBelow: 3, needed: 3, reason: 'surrender-turns-ai' });
    expect(pastSurrenderLine(o.surrenderLine)).toBe(true);
    expect(o.surrenderLine!.advice).toMatch(/hands this seat to an AI.*do not surrender/);
    expect(o.surrenderLine!.advice).not.toMatch(/surrender only when|Surrender line crossed/);
    expect(o.basis).not.toMatch(/surrender only when/);
    // The coalition check still has every opponent's estimate.
    expect(o.surrenderLine!.opponents).toHaveLength(3);
  });

  it('the same game with the land turning neutral is still hopeless, word for word as before', () => {
    const before = wideOutlook();
    const o = wideOutlook({ surrenderBecomes: 'neutral' });
    expect(o.hopeless).toEqual(before.hopeless);
    expect(o.hopeless!.hopeless).toBe(true);
    expect(o.hopeless).not.toHaveProperty('reason');
    expect(o.surrenderLine).toEqual(before.surrenderLine);
    expect(o.basis).toBe(before.basis);
    expect(o.surrenderBecomes).toBe('neutral');
  });

  it('a setting not reported is said to be unknown, never neutral, and changes no verdict', () => {
    const o = wideOutlook({ surrenderBecomes: 'unknown' });
    expect(o.hopeless!.hopeless).toBe(true);
    expect(o.surrenderLine!.crossed).toBe(true);
    expect(o.surrenderLine!.advice).toMatch(/unknown.*AI or neutral/);
  });

  it('short of the line, the reason and the words are there too', () => {
    const o = wideOutlook({ surrenderBecomes: 'AI' }, turnsFrom(6, 1, wb));
    expect(o.hopeless).toMatchObject({ hopeless: false, reason: 'surrender-turns-ai' });
    expect(pastSurrenderLine(o.surrenderLine)).toBe(false);
    expect(o.surrenderLine!.advice).toMatch(/Under the surrender line for 1 of the 3.*do not surrender/);
  });

  it('the log, the turn queue and the triage row carry it, and an older log reads unknown', async () => {
    dir = await mkdtemp(join(tmpdir(), 'hopeless-'));
    await recordOutlook(dir, 90, ME, wideOutlook({ surrenderBecomes: 'AI' }));
    const log = (await readOutlookLog(dir, 90, ME))!;
    expect(compactOutlookOf(log)).toMatchObject({
      surrenderBecomes: 'AI',
      surrenderLine: { crossed: false, turnsBelow: 3, reason: 'surrender-turns-ai' },
      hopeless: { streak: 3, needed: 2, met: false, reason: 'surrender-turns-ai' },
    });
    expect(storedPlanOf(log)).toMatchObject({ surrenderBecomes: 'AI', surrenderLine: { crossed: false, turnsBelow: 3, reason: 'surrender-turns-ai' } });
    await recordOutlook(dir, 91, ME, wideOutlook());
    expect(storedPlanOf(await readOutlookLog(dir, 91, ME))).toMatchObject({ surrenderBecomes: 'unknown', surrenderLine: { crossed: true } });
    await recordOutlook(dir, 92, ME, wideOutlook({ surrenderBecomes: 'neutral' }));
    expect(storedPlanOf(await readOutlookLog(dir, 92, ME))).toMatchObject({ surrenderBecomes: 'neutral', surrenderLine: { crossed: true } });
  });
});
