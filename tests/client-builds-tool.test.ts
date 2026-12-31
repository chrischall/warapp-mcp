// warapp_client_builds: the saved war.app client builds and how to download one. Synthetic builds only.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { archiveFor, diskArchive, type BundleArchive } from '../src/protocol/bundle-archive.js';
import { liveHarness, payload, textOf, type Harness } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

async function serve(bundleArchive: BundleArchive | null) {
  h = await liveHarness({ dataDir: mkdtempSync(join(tmpdir(), 'warapp-builds-')), bundleArchive });
  return (args: Record<string, unknown> = {}) => h!.call('warapp_client_builds', args);
}

describe('warapp_client_builds', () => {
  it('lists the saved builds, and gives a file for the one asked for', async () => {
    const archive = diskArchive(mkdtempSync(join(tmpdir(), 'warapp-builds-')));
    await archive.put('100', sha('old build'), 'old build');
    await archive.put('200', sha('new build'), 'new build');
    await archive.markDecoded('100', sha('old build'));
    const call = await serve(archive);
    expect(payload(await call())).toMatchObject({
      storage: 'disk',
      builds: [
        { version: '200', sha256: sha('new build'), decodedALiveBoard: false },
        { version: '100', sha256: sha('old build'), decodedALiveBoard: true },
      ],
    });
    const got = payload<{ download: { path: string } }>(await call({ version: '200' }));
    expect(gunzipSync(readFileSync(got.download.path)).toString()).toBe('new build');
  });

  it('refuses a version that is not saved', async () => {
    const r = await (await serve(diskArchive(mkdtempSync(join(tmpdir(), 'warapp-builds-')))))({ version: '7' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/No client build 7 is saved/);
  });

  it('says so when this server has nowhere to save builds', async () => {
    const r = await (await serve(null))();
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/blob store/);
  });
});

describe('where builds are saved', () => {
  it('is the blob store when the host gives one, the data directory locally, and nowhere on a host without one', () => {
    expect(archiveFor({ MCP_BLOB_BASE_URL: 'https://host.example/b/reg_1', MCP_BLOB_SIGNING_KEY: 'k' }, '/d')?.kind).toBe('blob');
    expect(archiveFor({}, '/d')?.kind).toBe('disk');
    expect(archiveFor({ FLY_MACHINE_ID: 'm' }, '/d')).toBeUndefined();
  });
});
