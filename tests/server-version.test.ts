// The running server's name and version in the healthcheck and the session status (the fleet standard,
// chrischall/mcp-utils#453): a caller can tell which release answers without inferring it from a reply's shape.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestHarness, parseToolResult, type TestHarness } from '@chrischall/mcp-utils/test';
import { registerAllTools } from '../src/tools/index.js';
import { HOSTED_MARKERS } from '../src/hosted.js';
import { SERVER_NAME, VERSION } from '../src/version.js';

let harness: TestHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const SERVER = { name: SERVER_NAME, version: VERSION };
const session = () => ({ WARAPP_SESSION_FILE: join(mkdtempSync(join(tmpdir(), 'warapp-ver-')), 'none.json') });

async function call(name: string, env: Record<string, string>, fetchImpl?: typeof fetch) {
  harness = await createTestHarness((s) =>
    registerAllTools(s, { env, ...(fetchImpl ? { fetchImpl } : {}), sleep: async () => {} }),
  );
  return parseToolResult<Record<string, unknown>>((await harness.client.callTool({ name, arguments: {} })) as never);
}

describe('the server version', () => {
  it('is in warapp_healthcheck when the credential is missing', async () => {
    const body = await call('warapp_healthcheck', session());
    expect(body.ok).toBe(false);
    expect(body.server).toEqual(SERVER);
  });

  it('is in warapp_healthcheck when the probe succeeds', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: 'ServerGameKeyNotFound' }), { status: 200 })) as unknown as typeof fetch;
    const body = await call('warapp_healthcheck', { ...session(), WARAPP_EMAIL: 'test@example.com', WARAPP_API_TOKEN: 'tok-123456' }, fetchImpl);
    expect(body.ok).toBe(true);
    expect(body.server).toEqual(SERVER);
  });

  it('is in warapp_session_status locally', async () => {
    const body = await call('warapp_session_status', session());
    expect(body.server).toEqual(SERVER);
  });

  it('is in warapp_session_status hosted, with and without a captured session', async () => {
    const marker = HOSTED_MARKERS[0]!;
    expect((await call('warapp_session_status', { [marker]: 'x' })).server).toEqual(SERVER);
    await harness?.close();
    harness = undefined;
    const withToken = await call('warapp_session_status', { [marker]: 'x', WARAPP_AUTH_TOKEN: 'AuthToken-abcdef0123456789' });
    expect(withToken.linkedBy).toBe('host');
    expect(withToken.server).toEqual(SERVER);
  });
});
