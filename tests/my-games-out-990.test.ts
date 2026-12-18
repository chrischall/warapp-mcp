// #990: a game my seat has left (surrendered, booted, eliminated) is marked `out` in warapp_my_games, listed last in the
// compact view and left out of triage unless `include_out`, where its stored plan is `stale` and its surrender line gone.
// Synthetic games, ids and names only; nothing reaches war.app.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { outlookLogPath } from '../src/outlook-log.js';
import { liveHarness, payload, type Harness } from './helpers.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const ME = { token: '4412345677', inGame: 123456 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.token}</p>` };
const PLAYING = 3;
const P_PLAYING = 2;
const P_SURRENDERED = 7;
const P_BOOTED = 8;
const me = (state: number, committed = true) => ({ id: ME.inGame, name: 'Ann', state, committed });
const other = (id: number) => ({ id, name: `P${id}`, state: P_PLAYING, committed: true });

const GAMES: SyntheticGame[] = [
  { id: 4001, name: 'Left early', lastTurn: 27, state: PLAYING, players: [me(P_SURRENDERED), other(700001), other(700002)] },
  { id: 4002, name: 'Still in', lastTurn: 5, state: PLAYING, players: [me(P_PLAYING), other(700003)] },
  { id: 4003, name: 'Booted', lastTurn: 9, state: PLAYING, players: [me(P_BOOTED), other(700004), other(700005)] },
];

async function harness(dataDir?: string) {
  h = await liveHarness({
    pages: SIGNED_IN,
    ...(dataDir ? { dataDir } : {}),
    warapp: (req) => {
      if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, GAMES) };
      if (req.method === Method.GameRefresh) return { error: { code: 17, message: 'no' } };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

function writeOutlook(dir: string, gameId: number, turn: number) {
  mkdirSync(join(dir, 'outlook'), { recursive: true });
  writeFileSync(
    outlookLogPath(dir, gameId),
    JSON.stringify({
      gameId,
      playerId: Number(ME.token),
      turns: { [turn]: { mine: 40, low: 50, high: 90, ratio: { low: 0.4, high: 0.8 }, state: 'behind', income: { mine: 5, low: 18, high: 30, estimate: 24, lean: 'behind', calibrated: true, playerId: 9970000199 } } },
      latest: { turn, state: 'behind', heldTurns: 2, basis: 'words', surrenderLine: { crossed: true, turnsBelow: 3, line: 'x' } },
    }),
  );
}

const rows = (p: Record<string, unknown>) => p.games as Array<Record<string, unknown>>;

describe('warapp_my_games: games my seat has left (#990)', () => {
  it('compact: marks them `out` with my seat state and lists them after every game I still play', async () => {
    await harness();
    const p = payload(await h!.call('warapp_my_games', {}));
    expect(rows(p).map((g) => [g.id, g.out])).toEqual([
      [4002, undefined],
      [4001, 'SurrenderAccepted'],
      [4003, 'Booted'],
    ]);
    expect(p.outGames).toBe(2);
  });

  it('triage: leaves them out by default and counts them in outLeftOut', async () => {
    await harness();
    const p = payload(await h!.call('warapp_my_games', { view: 'triage' }));
    expect(rows(p).map((g) => g.id)).toEqual([4002]);
    expect(p.outLeftOut).toBe(2);
  });

  it('triage include_out: listed last, the stored plan marked stale and the surrender line dropped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-990-'));
    writeOutlook(dir, 4001, 5);
    writeOutlook(dir, 4002, 5);
    await harness(dir);
    const p = payload(await h!.call('warapp_my_games', { view: 'triage', include_out: true }));
    expect(rows(p).map((g) => g.id)).toEqual([4002, 4001, 4003]);
    const left = rows(p)[1]!;
    expect(left).toMatchObject({ out: 'SurrenderAccepted', plan: { turn: 5, stale: true } });
    expect(left).not.toHaveProperty('surrenderLine');
    expect(left).not.toHaveProperty('surrenderBecomes');
    const live = rows(p)[0]!;
    expect(live).not.toHaveProperty('out');
    expect(live).toHaveProperty('surrenderLine');
    expect((live.plan as Record<string, unknown>).stale).toBeUndefined();
    expect(p).not.toHaveProperty('outLeftOut');
  });
});
