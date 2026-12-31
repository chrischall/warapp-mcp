// #757: warapp_turn_history's compact view on a large map. The end-of-game truth lists, per turn and per opponent,
// every territory my board hid (`truth.opponents[].hidden`): on a 1,200-territory map a 20-turn window ran to hundreds
// of thousands of characters. Compact summarises them (counts, armies, the hidden territories that matter) and pages
// by size; `board: true` or view "full" keeps the whole arrays.
import { storedText } from './stored-text.js';
import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardState } from '../src/board.js';
import { decisionLogPath, recordObservations } from '../src/decision-log.js';
import { writeStoredMap } from '../src/map-store.js';
import type { GameMap } from '../src/normalize.js';
import { COMPACT_HISTORY_BUDGET, MAX_NOTABLE_HIDDEN, summariseHidden } from '../src/tools/turn-history.js';
import { liveHarness, payload, textOf, type Harness } from './helpers.js';

const ME = 4412345677;
const OPP = [7176543229, 5512121299];
const GAME = 4568;
const MAP_ID = 99001;
const N = 1200; // territories, in a line: t borders t − 1 and t + 1; bonuses of 4
const TURNS = 20;
const MINE = 40; // I hold 1..40 every turn: 41 is my only hidden border

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const map: GameMap = {
  id: MAP_ID,
  name: 'Test line',
  territories: Array.from({ length: N }, (_, i) => ({
    id: i + 1,
    name: `T${i + 1}`,
    connectedTo: [i, i + 2].filter((x) => x >= 1 && x <= N),
  })),
  bonuses: Array.from({ length: N / 4 }, (_, b) => ({
    id: 5000 + b,
    name: `B${b}`,
    value: 2,
    territoryIds: [4 * b + 1, 4 * b + 2, 4 * b + 3, 4 * b + 4],
    bonusIds: [],
  })),
  distributionModes: [],
};

const boardOf = (turn: number): BoardState => ({
  source: 'browser',
  verified: true,
  territories: Array.from({ length: N }, (_, i) => {
    const id = i + 1;
    return id <= MINE
      ? { territoryId: id, owner: { kind: 'player' as const, playerId: ME }, armies: 3 + turn }
      : { territoryId: id, owner: { kind: 'unknown' as const }, armies: null };
  }),
});

/** A finished log of 20 turns on the 1,200-territory map, each turn's truth hiding ~1,160 territories over two opponents. */
async function seed(dir: string, withMap: boolean): Promise<void> {
  await recordObservations(
    dir,
    GAME,
    ME,
    Array.from({ length: TURNS }, (_, i) => ({ turn: i + 1, board: boardOf(i + 1), source: 'live' as const })),
  );
  const path = decisionLogPath(dir, GAME);
  const log = JSON.parse(storedText(path));
  log.status = 'finished';
  if (withMap) {
    log.mapId = MAP_ID;
    expect(await writeStoredMap(dir, map)).toBe(true);
  }
  for (let turn = 1; turn <= TURNS; turn++) {
    const hidden = (p: number): [number, number][] => {
      const out: [number, number][] = [];
      for (let t = MINE + 1; t <= N; t++) if (t % 2 === p) out.push([t, t === 600 ? 50 : 1 + ((t * 7 + turn) % 9)]);
      return out;
    };
    log.turns[String(turn)].truth = {
      board: turn - 1,
      mine: { income: 12, armies: 200, territories: MINE },
      opponents: OPP.map((player, p) => ({ player, income: 20, armies: 3000, territories: 580, bonuses: [], hidden: hidden(p) })),
    };
  }
  writeFileSync(path, JSON.stringify(log));
}

type Turn = { turn: number; truth?: { opponents: { player: number; hidden: unknown }[] } };

describe('warapp_turn_history on a large map (#757)', () => {
  it('keeps a 20-turn compact window under the budget, paging by size, and the whole arrays behind view "full"', async () => {
    h = await liveHarness();
    await seed(h.dataDir, true);
    const full = await h.call('warapp_turn_history', { game_id: GAME, from_turn: 1, to_turn: TURNS, view: 'full' });
    expect(full.isError, textOf(full)).toBeFalsy();
    const before = textOf(full).length;
    const fullTurns = payload<{ turns: Turn[] }>(full).turns;
    expect(fullTurns).toHaveLength(TURNS);
    expect(fullTurns[0]!.truth!.opponents[0]!.hidden).toHaveLength(580);

    const compact = await h.call('warapp_turn_history', { game_id: GAME, from_turn: 1, to_turn: TURNS });
    expect(compact.isError, textOf(compact)).toBeFalsy();
    const after = textOf(compact).length;
    const r = payload<{ turns: Turn[]; next?: { from_turn: number; to_turn: number } }>(compact);
    // Measured: ~197,000 characters with the whole arrays (view "full"), ~11,800 compact.
    console.log(`#757 sizes: view "full" ${before} chars, compact ${after} chars (${r.turns.length} turns)`);
    expect(before).toBeGreaterThan(150_000);
    expect(after).toBeLessThan(COMPACT_HISTORY_BUDGET);
    expect(r.turns).toHaveLength(TURNS);
    expect(r.next).toBeUndefined();
    const opp = r.turns[0]!.truth!.opponents[0]!.hidden as { territories: number; armies: number; notable: [number, number, string][] };
    expect(opp.territories).toBe(580);
    expect(opp.notable.length).toBeLessThanOrEqual(MAX_NOTABLE_HIDDEN);
    // board: true keeps the whole arrays too.
    const boards = payload<{ turns: Turn[] }>(await h.call('warapp_turn_history', { game_id: GAME, from_turn: 1, to_turn: 1, board: true }));
    expect(boards.turns[0]!.truth!.opponents[0]!.hidden).toHaveLength(580);
  });

  it('pages a compact window that would pass the budget, with next', async () => {
    h = await liveHarness();
    await seed(h.dataDir, true);
    const path = decisionLogPath(h.dataDir, GAME);
    const log = JSON.parse(storedText(path));
    // Bulky per-turn content compact keeps whole: 400 owner changes a turn would pass the budget over 20 turns.
    for (let turn = 1; turn <= TURNS; turn++)
      log.turns[String(turn)].next = { income: 12, gained: Array.from({ length: 400 }, (_, i) => 100000 + i), lost: [], capturesMade: [], capturesMissed: [], bonusesHeld: [], eliminated: false };
    writeFileSync(path, JSON.stringify(log));
    const res = await h.call('warapp_turn_history', { game_id: GAME, from_turn: 1, to_turn: TURNS });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(textOf(res).length).toBeLessThan(COMPACT_HISTORY_BUDGET);
    const r = payload<{ turns: Turn[]; next?: { from_turn: number; to_turn: number }; pagedBySize?: unknown }>(res);
    expect(r.turns.length).toBeGreaterThan(0);
    expect(r.turns.length).toBeLessThan(TURNS);
    expect(r.next).toEqual({ from_turn: r.turns.at(-1)!.turn + 1, to_turn: TURNS });
    expect(r.pagedBySize).toBeDefined();
    // The next page picks up where this one stopped.
    const r2 = payload<{ turns: Turn[] }>(await h.call('warapp_turn_history', { game_id: GAME, ...r.next }));
    expect(r2.turns[0]!.turn).toBe(r.next!.from_turn);
  });
});

describe('summariseHidden (#757)', () => {
  const graph = (m: GameMap) => ({
    neighbours: new Map(m.territories.map((t) => [t.id, t.connectedTo])),
    bonusesOf: new Map<number, number[][]>(m.territories.map((t) => [t.id, m.bonuses.filter((b) => b.territoryIds.includes(t.id)).map((b) => b.territoryIds)])),
  });

  it('names my hidden borders first, then members of bonuses within a step of mine, then stacks of my income or more', () => {
    const mine = new Set(Array.from({ length: MINE }, (_, i) => i + 1));
    const hidden: [number, number][] = [[41, 2], [42, 3], [43, 1], [44, 1], [45, 30], [600, 50], [601, 3]];
    const s = summariseHidden(hidden, { mine, myIncome: 12, graph: graph(map) });
    expect(s.territories).toBe(7);
    expect(s.armies).toBe(90);
    // 41 borders 40; 42–44 share bonus 41–44 with it; 45 and 600 are stacks ≥ my income (largest first); 601 is none of these.
    expect(s.notable).toEqual([[41, 2, 'border'], [42, 3, 'bonus'], [43, 1, 'bonus'], [44, 1, 'bonus'], [600, 50, 'stack'], [45, 30, 'stack']]);
    expect(s.notableOmitted).toBeUndefined();
  });

  it('without a map names stacks of my income or more only, and caps the list', () => {
    const hidden: [number, number][] = Array.from({ length: 30 }, (_, i) => [i + 100, 20 + i] as [number, number]);
    const s = summariseHidden(hidden, { mine: new Set(), myIncome: 12 });
    expect(s.notable).toHaveLength(MAX_NOTABLE_HIDDEN);
    expect(s.notable[0]).toEqual([129, 49, 'stack']);
    expect(s.notableOmitted).toBe(30 - MAX_NOTABLE_HIDDEN);
  });
});
