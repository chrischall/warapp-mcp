// #813: warapp_export_state hands this hosted server's own state back as a bundle behind a signed, expiring
// link (owner decision 2026-12-10). A fake in-memory blob store and a synthetic data dir only.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBlobStore, type BlobStore } from '@chrischall/mcp-utils/export';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeBundle } from '../src/state-bundle.js';
import { liveHarness, payload, textOf, type Harness } from './helpers.js';

const ANN = 4412345677;
const BOB = 7176543229;
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN}</p>` };
const SALT = 'c'.repeat(32);
const SECRET = 'AuthToken-secret-marker-0123456789';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

function put(dir: string, rel: string, body: unknown): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body));
}

function memoryStore(): { store: BlobStore; objects: Map<string, Uint8Array> } {
  const real = createBlobStore({ baseUrl: 'https://host.example/b/reg_test', signingKey: 'a2V5' });
  const objects = new Map<string, Uint8Array>();
  const store: BlobStore = {
    baseUrl: real.baseUrl,
    prefix: real.prefix,
    signGetUrl: (k, o) => real.signGetUrl(k, o),
    signPutUrl: (k, t, o) => real.signPutUrl(k, t, o),
    signDeleteUrl: (k, o) => real.signDeleteUrl(k, o),
    put: async (key, body) => {
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
      objects.set(key, bytes);
      return { key, bytes: bytes.length };
    },
    get: async (key) => {
      const bytes = objects.get(key);
      if (!bytes) throw Object.assign(new Error('not found'), { status: 404 });
      return { key, bytes, contentType: 'application/gzip' };
    },
    delete: async (key) => {
      objects.delete(key);
    },
    consume: async () => {
      throw new Error('not used');
    },
  };
  return { store, objects };
}

function seed(dir: string): void {
  put(dir, 'relations/players.salt', SALT);
  put(dir, 'relations/players.json', { version: 3, players: {} });
  put(dir, 'session.json', { authToken: SECRET });
  put(dir, '.env', `WARAPP_API_TOKEN=${SECRET}`);
  for (const g of [101, 102]) {
    put(dir, `games/${g}.json`, { state: 'Playing' });
    put(dir, `boards/${g}.json`, { gameId: g, playerId: ANN, turns: {} });
    put(dir, `decisions/${g}.json`, { version: 1, gameId: g, playerId: ANN, status: 'active', turns: {} });
  }
  put(dir, `decisions/103.json`, { version: 1, gameId: 103, playerId: BOB, status: 'active', turns: {} });
}

async function hosted(pages: Record<string, string> = SIGNED_IN) {
  const dir = mkdtempSync(join(tmpdir(), 'warapp-export-'));
  seed(dir);
  const blob = memoryStore();
  h = await liveHarness({ dataDir: dir, pages, blobStore: blob.store });
  return { dir, blob };
}

const paths = (bytes: Uint8Array) => decodeBundle(bytes).manifest.files.map((f) => f.path).sort();

describe('warapp_export_state (#813)', () => {
  it('puts the signed-in account own state behind a signed link, never a credential, and shows no salt', async () => {
    const { blob } = await hosted();
    const res = await h!.call('warapp_export_state', {});
    const p = payload(res);
    expect(p).toMatchObject({ status: 'exported', account: ANN, via: 'link' });
    expect(p.url).toMatch(/^https:\/\/host\.example\/b\/reg_test\//);
    expect(p.expiresAt).toEqual(expect.any(String));
    expect(blob.objects.size).toBe(1);
    const bytes = [...blob.objects.values()][0]!;
    const files = paths(bytes);
    expect(files).toEqual(
      expect.arrayContaining(['relations/players.salt', 'boards/101.json', 'boards/102.json', 'decisions/101.json', 'decisions/102.json']),
    );
    expect(files).not.toContain('decisions/103.json');
    expect(files.some((f) => /session|\.env/.test(f))).toBe(false);
    expect(Buffer.from(JSON.stringify(decodeBundle(bytes))).toString()).not.toContain(SECRET);
    const text = textOf(res);
    expect(text).not.toContain(SALT);
    expect(text).not.toContain(SECRET);
    expect((p.stores as Record<string, { files: number }>).decisions?.files).toBe(2);
  });

  it('narrows to the stores and games asked for, the salt always kept so the bundle still imports', async () => {
    const { blob } = await hosted();
    payload(await h!.call('warapp_export_state', { stores: ['decisions', 'boards'], game_ids: [102] }));
    expect(paths([...blob.objects.values()][0]!)).toEqual(['boards/102.json', 'decisions/102.json', 'relations/players.salt']);
  });

  it('refuses when the signed-in account cannot be read, and puts nothing in the store', async () => {
    const { blob } = await hosted({});
    const res = await h!.call('warapp_export_state', {});
    expect(res.isError).toBe(true);
    expect(blob.objects.size).toBe(0);
  });

  it('is offered only with a blob store', async () => {
    h = await liveHarness();
    const names = (await h.harness.client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('warapp_export_state');
  });
});
