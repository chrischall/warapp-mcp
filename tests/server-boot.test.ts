// Boot smoke test (mcp-utils' fleet boot suite): the npm bin (dist/bundle.js)
// boots, and the bundle copied alone into a temp dir with NO node_modules — the
// exact `.mcpb` runtime — answers `initialize` + `tools/list`. Catches an eager
// import of an externalized dep crashing the bundle at load, and a wrong
// bin/outfile path.
//
// Runs WITHOUT credentials (deferred-config pattern: the server must still boot
// and answer tools/list) and with WARAPP_ENV_FILE pointed at a file that does
// not exist, so the developer's real ~/.config/warapp-mcp/.env is never read.
// The fetchproxy identity the bridge loads at boot goes in a temp dir.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';
import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const BUNDLE = join(ROOT, 'dist', 'bundle.js');
const STATE = mkdtempSync(join(tmpdir(), 'warapp-mcp-boot-'));
const ENV = {
  WARAPP_ENV_FILE: join(STATE, 'absent.env'),
  FETCHPROXY_IDENTITY_DIR: join(STATE, 'identity'),
};
const BLANK = ['WARAPP_EMAIL', 'WARAPP_API_TOKEN'];

// Always bundle the current source first (#133): a dist/bundle.js left from an
// older checkout would otherwise fail, or pass, for the wrong reason. Only the
// esbuild step runs here (well under a second); `npm test` typechecks first.
// A root-level hook, so it runs before the boot suite's build-if-missing check.
beforeAll(() => {
  execFileSync('npm', ['run', '--silent', 'bundle'], { cwd: ROOT, stdio: 'ignore' });
});

defineServerBootSuite({
  root: ROOT,
  bin: 'dist/bundle.js',
  minTools: 100,
  mustInclude: [
    'warapp_healthcheck',
    'warapp_confirm',
    'warapp_my_games',
    'warapp_turn_queue',
    'warapp_plan_turn',
    'warapp_check_plan',
    'warapp_submit_turn',
    'warapp_mark_chat_read',
    'warapp_dismiss_notification',
  ],
  blankEnv: BLANK,
  env: ENV,
});

describe('bundle stdout', () => {
  it('carries nothing but JSON-RPC through initialize + tools/list', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-stdout-'));
    const copy = join(dir, 'bundle.js');
    copyFileSync(BUNDLE, copy);
    const env: NodeJS.ProcessEnv = { ...process.env, ...ENV };
    for (const key of BLANK) delete env[key];
    const child = spawn(process.execPath, [copy], { cwd: dir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const nonJson: string[] = [];
    await new Promise<void>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('timed out waiting for tools/list'));
      }, 15_000);
      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString();
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let msg: { id?: number };
          try {
            msg = JSON.parse(line);
          } catch {
            nonJson.push(line);
            continue;
          }
          if (msg.id === 2) {
            clearTimeout(timer);
            child.kill();
            resolve();
          }
        }
      });
      child.on('error', reject);
      const send = (o: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'boot-test', version: '0' } } });
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list', params: {} });
    });
    expect(nonJson).toEqual([]);
  });
});
