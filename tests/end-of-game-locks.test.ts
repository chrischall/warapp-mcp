// Audit 2026-12-01: the end-of-game pass never holds its record's path lock across a war.app request. A
// request held open (a slow GameFeed history read, a slow seat pick read) must not stop another writer of the
// same record from finishing. Synthetic GameFeed answers only; no war.app traffic.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MapCache, WarappClient } from '../src/client.js';
import { finishedPath, readFinishedRecord, readFinishedState } from '../src/finished-store.js';
import { withPathLock } from '../src/path-lock.js';
import { writePickList } from '../src/pick-list.js';
import { playerRecordSalt } from '../src/player-record-store.js';
import { endOfGame } from '../src/tools/end-of-game.js';
import { CREDS, stubFetch } from './helpers.js';

const GAME = 22345681;
const ME = 4412345677;
const FOE = 7176543229;

const terr = (id: number, owner: number, armies: number) => ({ terrID: String(id), ownedBy: String(owner), armies: String(armies), fogLevel: 'Visible' });
const body = {
  id: String(GAME),
  state: 'Finished',
  name: 'Named Game',
  numberOfTurns: '2',
  players: [
    { id: String(ME), name: 'Alpha', isAI: 'False', humanTurnedIntoAI: 'False', hasCommittedOrders: 'False', state: 'Eliminated' },
    { id: String(FOE), name: 'Beta', isAI: 'False', humanTurnedIntoAI: 'False', hasCommittedOrders: 'False', state: 'Won' },
  ],
  settings: { Map: '78', MinimumArmyBonus: '5' },
  map: {
    id: '78',
    name: 'Line',
    territories: [1, 2, 3, 4].map((id) => ({ id: String(id), name: `T${id}`, connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 4) })),
    bonuses: [{ id: '100', name: 'West', value: '3', territoryIDs: [1, 2] }],
  },
  standing0: [terr(1, ME, 5), terr(2, ME, 5), terr(3, FOE, 5), terr(4, FOE, 5)],
  standing1: [terr(1, ME, 5), terr(2, ME, 5), terr(3, FOE, 9), terr(4, FOE, 5)],
  standing2: [terr(1, FOE, 5), terr(2, FOE, 5), terr(3, FOE, 9), terr(4, FOE, 5)],
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Whether a section on `path` runs within `ms` (`'blocked'` when the lock is held all that time). */
async function lockFree(path: string, ms = 300): Promise<'ran' | 'blocked'> {
  const other = withPathLock(path, async () => 'ran' as const);
  return Promise.race([other, new Promise<'blocked'>((r) => setTimeout(() => r('blocked'), ms))]);
}

describe('the end-of-game pass keeps its requests outside its record lock', () => {
  it('another writer of the record finishes while the history request is still out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-eog-lock-'));
    const { fetchImpl } = stubFetch(body);
    const client = new WarappClient({ env: CREDS, fetchImpl, sleep: async () => undefined, mapCache: new MapCache() });
    const gate = deferred();
    const started = deferred();
    let historyReads = 0;
    const slow = Object.create(client) as WarappClient;
    slow.getGame = (async (id: number, o?: { history?: boolean }) => {
      if (o?.history) {
        historyReads++;
        started.resolve();
        await gate.promise;
      }
      return client.getGame(id, o as never);
    }) as WarappClient['getGame'];
    const pass = endOfGame({ client: slow, dataDir: dir, env: {} }, GAME, ME, undefined);
    await started.promise;
    const path = finishedPath(dir, (await playerRecordSalt(dir))!, ME, GAME);
    expect(await lockFree(path)).toBe('ran');
    // A second trigger meanwhile spends no second request (the in-process memory), and does not wait on the first.
    expect((await endOfGame({ client: slow, dataDir: dir, env: {} }, GAME, ME, undefined)).status).toBe('attempted');
    gate.resolve();
    expect((await pass).status).toBe('captured');
    expect(historyReads).toBe(1);
    expect(await readFinishedState(path)).toMatchObject({ status: 'captured' });
  });

  it("another writer of the record finishes while a seat's pick list read is still out", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-eog-lock-'));
    await writePickList(dir, GAME, ME, [1, 2]);
    const { fetchImpl } = stubFetch(body);
    const client = new WarappClient({ env: CREDS, fetchImpl, sleep: async () => undefined, mapCache: new MapCache() });
    const read = await client.getGame(GAME, { history: true, settings: true });
    const gate = deferred();
    const started = deferred();
    const picks = async () => {
      started.resolve();
      await gate.promise;
      return [3, 4];
    };
    const pass = endOfGame({ client, dataDir: dir, env: {}, picks }, GAME, ME, read, { history: read, retry: true });
    await started.promise;
    const path = finishedPath(dir, (await playerRecordSalt(dir))!, ME, GAME);
    expect(await lockFree(path)).toBe('ran');
    gate.resolve();
    expect((await pass).status).toBe('captured');
    const rec = await readFinishedRecord(path);
    expect(rec).toMatchObject({ status: 'captured' });
    expect(Object.values((rec as { seatPicks?: Record<string, number[]> }).seatPicks ?? {})).toEqual([[3, 4]]);
  });

  it('a record written by another caller while the request was out is not overwritten', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-eog-lock-'));
    const { fetchImpl } = stubFetch(body);
    const client = new WarappClient({ env: CREDS, fetchImpl, sleep: async () => undefined, mapCache: new MapCache() });
    const gate = deferred();
    const started = deferred();
    const slow = Object.create(client) as WarappClient;
    slow.getGame = (async (id: number, o?: { history?: boolean }) => {
      if (o?.history) {
        started.resolve();
        await gate.promise;
      }
      return client.getGame(id, o as never);
    }) as WarappClient['getGame'];
    const pass = endOfGame({ client: slow, dataDir: dir, env: {} }, GAME, ME, undefined);
    await started.promise;
    // The caller's own history read (warapp_get_game include_history) captures the game meanwhile.
    const read = await client.getGame(GAME, { history: true, settings: true });
    expect((await endOfGame({ client, dataDir: dir, env: {} }, GAME, ME, read, { history: read })).status).toBe('captured');
    gate.resolve();
    expect((await pass).status).toBe('already-processed');
  });
});
