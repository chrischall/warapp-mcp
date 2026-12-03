import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@chrischall/mcp-utils/test';
import { registerAllTools } from '../src/tools/index.js';
import { PRESSURE_FACTOR } from '../src/analysis/planner.js';
import { MAX_DECISION_GAMES } from '../src/decision-log.js';
import { claudeMd } from './helpers/claude-md.js';

/**
 * Things that otherwise fail only once a tag exists: provenance needs
 * `repository.url`; a scoped name needs `publishConfig.access: public`; `files`
 * must ship the skills and mint.yaml (an npm-sourced mcp-host registration
 * reads the TARBALL); manifest.json's tool roster must match what the server
 * registers, or an mcpb host never shows the missing tool; every version file
 * release-please bumps must be registered in extra-files.
 */
const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const pkg = read('../package.json') as {
  name: string;
  version: string;
  mcpName: string;
  repository: { url: string };
  publishConfig?: { access?: string };
  files: string[];
  bin: Record<string, string>;
  allowScripts?: Record<string, boolean>;
};

let registered: Array<{ name: string; description?: string }>;
let harness: TestHarness;
beforeAll(async () => {
  harness = await createTestHarness((s) => registerAllTools(s, { env: {} }));
  registered = (await harness.client.listTools()).tools;
});
afterAll(async () => {
  await harness?.close();
});

describe('packaging', () => {
  it('declares the repository for npm provenance', () => {
    expect(pkg.repository.url).toBe('git+https://github.com/chrischall/warapp-mcp.git');
  });

  it('is published under the @chrischall scope, publicly', () => {
    expect(pkg.name).toBe('@chrischall/warapp-mcp');
    expect(pkg.publishConfig?.access).toBe('public');
    expect(pkg.mcpName).toBe('io.github.chrischall/warapp-mcp');
  });

  it('ships the skills and mint.yaml in the npm tarball', () => {
    expect(pkg.files).toEqual(
      expect.arrayContaining(['dist', 'skills', 'mint.yaml', 'server.json', 'manifest.json', '.claude-plugin', '.mcp.json']),
    );
  });

  it('has a single bin pointing at the bundle', () => {
    expect(pkg.bin).toEqual({ 'warapp-mcp': 'dist/bundle.js' });
  });

  it('blocks install scripts it does not need', () => {
    expect(pkg.allowScripts).toEqual({ esbuild: false, fsevents: false });
  });

  it('manifest.json lists exactly the registered tools, each with a description', () => {
    const manifest = read('../manifest.json') as { tools: Array<{ name: string; description: string }> };
    expect(manifest.tools.map((t) => t.name).sort()).toEqual(registered.map((t) => t.name).sort());
    expect(manifest.tools.filter((t) => !t.description.trim())).toEqual([]);
  });

  it('every registered tool has a description and the warapp_ prefix', () => {
    expect(registered.filter((t) => !t.description?.trim()).map((t) => t.name)).toEqual([]);
    expect(registered.filter((t) => !t.name.startsWith('warapp_')).map((t) => t.name)).toEqual([]);
  });

  it('server.json description fits the registry limit and names the scoped package', () => {
    const server = read('../server.json') as {
      name: string;
      description: string;
      packages: Array<{ identifier: string; version: string }>;
    };
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.name).toBe(pkg.mcpName);
    expect(server.packages.map((p) => p.identifier)).toEqual([pkg.name]);
  });

  it('every version file agrees with package.json', () => {
    const manifest = read('../manifest.json') as { version: string };
    const server = read('../server.json') as { version: string; packages: Array<{ version: string }> };
    const plugin = read('../.claude-plugin/plugin.json') as { version: string };
    const market = read('../.claude-plugin/marketplace.json') as {
      metadata: { version: string };
      plugins: Array<{ version: string }>;
    };
    const rpManifest = read('../.release-please-manifest.json') as Record<string, string>;
    const versions = [
      manifest.version,
      server.version,
      ...server.packages.map((p) => p.version),
      plugin.version,
      market.metadata.version,
      ...market.plugins.map((p) => p.version),
      rpManifest['.'],
    ];
    expect(new Set(versions)).toEqual(new Set([pkg.version]));
  });

  it('release-please bumps every version file', () => {
    const cfg = read('../release-please-config.json') as {
      packages: Record<
        string,
        {
          'package-name': string;
          'initial-version': string;
          'bump-minor-pre-major': boolean;
          'extra-files': Array<string | { path: string; jsonpath: string }>;
        }
      >;
    };
    const root = cfg.packages['.']!;
    expect(root['package-name']).toBe(pkg.name);
    expect(root['initial-version']).toBe('0.1.0');
    expect(root['bump-minor-pre-major']).toBe(true);
    const keys = root['extra-files'].map((f) => (typeof f === 'string' ? f : `${f.path}#${f.jsonpath}`));
    expect(keys).toEqual(
      expect.arrayContaining([
        'manifest.json#$.version',
        'server.json#$.version',
        'server.json#$.packages[*].version',
        '.claude-plugin/plugin.json#$.version',
        '.claude-plugin/marketplace.json#$.plugins[*].version',
        '.claude-plugin/marketplace.json#$.metadata.version',
        'src/version.ts',
      ]),
    );
  });

  it('.mcp.json launches the scoped package', () => {
    const mcp = read('../.mcp.json') as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(mcp.mcpServers.warapp).toEqual({ command: 'npx', args: ['-y', '@chrischall/warapp-mcp'] });
  });

  it('mint.yaml collects both credentials per user and allows only war.app egress', () => {
    const text = readFileSync(new URL('../mint.yaml', import.meta.url), 'utf8');
    expect(text).toMatch(/perUserChild: true/);
    expect(text).toMatch(/name: WARAPP_EMAIL/);
    expect(text).toMatch(/name: WARAPP_API_TOKEN/);
    const egress = text.slice(text.indexOf('\negress:'));
    const hosts = [...egress.matchAll(/^\s+-\s+([a-z0-9.-]+)\s*$/gm)].map((m) => m[1]);
    // war.app (GameFeed, and /Services through the user's tab) plus the CDN the
    // client bundle is downloaded from by Node itself (src/tools/live-context.ts).
    expect(hosts).toEqual(['war.app', 'warappcdn.com']);
  });
});

describe('packaging for the browser bridge (phase 2)', () => {
  const mint = readFileSync(new URL('../mint.yaml', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const claude = claudeMd();
  const WRITES = [
    'warapp_submit_picks',
    'warapp_submit_turn',
    'warapp_send_chat',
    'warapp_join_game',
    'warapp_leave_game',
    'warapp_surrender',
    'warapp_accept_surrender',
    'warapp_team_surrender',
    'warapp_vote_to_end',
    'warapp_boot_player',
    'warapp_begin_turn',
    'warapp_uncommit_turn',
  ];
  const skill = readFileSync(new URL('../skills/warapp-mcp/SKILL.md', import.meta.url), 'utf8');

  it('mint.yaml persists a data dir and says why (bridge identity + bundle cache)', () => {
    const state = mint.slice(mint.indexOf('\nstate:'), mint.indexOf('\negress:'));
    expect(state).toMatch(/^\s+dataDir: true$/m);
    expect(state).toMatch(/reason:/);
    expect(state).toMatch(/fetchproxy/i);
    expect(state).toMatch(/bundle/i);
  });

  it('mint.yaml notes the registration fields hosting needs and declares the port env', () => {
    expect(mint).toMatch(/bridge: true/);
    expect(mint).toMatch(/bridgePortEnv: WARAPP_WS_PORT/);
    expect(mint).toMatch(/^\s+- name: WARAPP_WS_PORT$/m);
  });

  it.each(['WARAPP_CHAT_AUTOMATION', 'WARAPP_CHAT_BLOCKS_TURN'])('%s is declared everywhere, optional and off by default (#415)', (name) => {
    const manifest = read('../manifest.json') as {
      server: { mcp_config: { env: Record<string, string> } };
      user_config: Record<string, { required?: boolean; description?: string }>;
    };
    const ref = manifest.server.mcp_config.env[name];
    expect(ref).toMatch(/^\$\{user_config\.(\w+)\}$/);
    const key = /user_config\.(\w+)/.exec(ref!)![1]!;
    expect(manifest.user_config[key]?.required).toBe(false);
    expect(manifest.user_config[key]?.description).toMatch(/off by default/i);
    const server = read('../server.json') as {
      packages: Array<{ environmentVariables: Array<{ name: string; isRequired: boolean; description: string }> }>;
    };
    const v = server.packages[0]!.environmentVariables.find((e) => e.name === name);
    expect(v?.isRequired).toBe(false);
    expect(v?.description).toMatch(/off by default/i);
    const entry = mint.slice(mint.indexOf(`- name: ${name}\n`));
    expect(entry).toMatch(new RegExp(`^- name: ${name}\\n\\s+required: false\\n\\s+help: >-[\\s\\S]*?off by default`, 'i'));
  });

  it('manifest.json and server.json expose WARAPP_WS_PORT as optional', () => {
    const manifest = read('../manifest.json') as {
      server: { mcp_config: { env: Record<string, string> } };
      user_config: Record<string, { required?: boolean }>;
    };
    const ref = manifest.server.mcp_config.env.WARAPP_WS_PORT;
    expect(ref).toMatch(/^\$\{user_config\.(\w+)\}$/);
    const key = /user_config\.(\w+)/.exec(ref!)![1]!;
    expect(manifest.user_config[key]?.required).toBe(false);

    const server = read('../server.json') as {
      packages: Array<{ environmentVariables: Array<{ name: string; isRequired: boolean }> }>;
    };
    const port = server.packages[0]!.environmentVariables.find((v) => v.name === 'WARAPP_WS_PORT');
    expect(port?.isRequired).toBe(false);
  });

  it('no packaging text still calls the server read-only', () => {
    const manifest = read('../manifest.json') as { description: string };
    const server = read('../server.json') as { description: string };
    for (const [file, text] of [
      ['manifest.json', manifest.description],
      ['server.json', server.description],
      ['package.json', (read('../package.json') as { description: string }).description],
      ['.claude-plugin/plugin.json', JSON.stringify(read('../.claude-plugin/plugin.json'))],
      ['.claude-plugin/marketplace.json', JSON.stringify(read('../.claude-plugin/marketplace.json'))],
      ['mint.yaml', mint],
      ['README.md', readme],
      ['CLAUDE.md', claude],
    ] as const) {
      expect(text, file).not.toMatch(/read-only (war\.app|advisor|mcp server)/i);
    }
  });

  it('README names every tool, the bridge requirement and how to pair', () => {
    expect(registered.map((t) => t.name).filter((n) => !readme.includes(n))).toEqual([]);
    expect(readme).toMatch(/ContextMint Bridge/);
    expect(readme).toMatch(/pair/i);
    expect(readme).toMatch(/WARAPP_WS_PORT/);
  });

  it('no doc still says turn orders cannot be submitted', () => {
    const NOT_SUPPORTED = /(never submits (turn )?orders|nothing submits orders|turn orders[^.]*not supported|only two tools write|(?<![\w-])(two|three) tools write)/i;
    for (const [file, text] of [
      ['README.md', readme],
      ['CLAUDE.md', claude],
      ['skills/warapp-mcp/SKILL.md', skill],
      ['mint.yaml', mint],
    ] as const) {
      expect(text, file).not.toMatch(NOT_SUPPORTED);
    }
  });

  it('the store-facing descriptions mention turn submission and the confirmation gate', () => {
    const manifest = read('../manifest.json') as { description: string };
    expect(manifest.description).toMatch(/turn/i);
    expect(manifest.description).toMatch(/confirm/i);
    const summary = mint.slice(mint.indexOf('\nsummary:'), mint.indexOf('\nexamples:'));
    expect(summary).toMatch(/turn/i);
    expect(summary).toMatch(/confirm/i);
  });

  it('README and the skill describe the plan → review → submit flow', () => {
    for (const [file, text] of [['README.md', readme], ['skills/warapp-mcp/SKILL.md', skill]] as const) {
      expect(text.indexOf('warapp_plan_turn'), file).toBeGreaterThan(-1);
      expect(text, file).toMatch(/review/i);
      for (const s of ['resolved', 'committed', 'unknown']) expect(text, file).toContain(s);
    }
  });

  it('CLAUDE.md says how a turn commit is confirmed (game state, never the reply bool)', () => {
    expect(claude).toMatch(/SendOrders/);
    expect(claude).toMatch(/numberOfTurns/);
    expect(claude).toMatch(/hasCommittedOrders/);
    expect(claude).toMatch(/vacation ended/i);
  });

  it('CLAUDE.md names the write tools and the bundle / capture rules', () => {
    for (const w of WRITES) expect(claude).toContain(w);
    expect(claude).toMatch(/confirm/i);
    expect(claude).toMatch(/ujs\.js/);
    expect(claude).toMatch(/captur/i);
  });
});

describe('packaging for my games and scouting (phase 4)', () => {
  const mint = readFileSync(new URL('../mint.yaml', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const claude = claudeMd();
  const skill = readFileSync(new URL('../skills/warapp-mcp/SKILL.md', import.meta.url), 'utf8');
  const BRIDGED = ['warapp_my_games', 'warapp_scout_player'];

  it('CLAUDE.md names GetMyGames, the two scouting pages, the plan and the no-personal-fields rule', () => {
    expect(claude).toMatch(/GetMyGames/);
    expect(claude).toMatch(/\/Profile\?p=/);
    expect(claude).toMatch(/\/CommonGames\?p=/);
    expect(claude).toContain('docs/PLAN-SCOUT.md');
    expect(claude).toMatch(/location/i);
    expect(claude).toMatch(/allowlist/i);
  });

  it('README lists my games and scouting among the bridged tools, and the scout privacy rule', () => {
    const bridge = readme.slice(readme.indexOf('## The browser bridge'), readme.indexOf('### Pairing'));
    for (const t of BRIDGED) expect(bridge, t).toContain(t);
    expect(readme).toMatch(/never returns? (the player's )?location/i);
    const skills = readme.slice(readme.indexOf('## Skills'), readme.indexOf('## Development'));
    expect(skills).toMatch(/scout/i);
    expect(skills).toMatch(/fpx/);
  });

  it('the skill triggers on "which games need me" and scouting', () => {
    const description = skill.slice(0, skill.indexOf('\n---', 4));
    expect(description).toMatch(/which games need me/i);
    expect(description).toMatch(/scout/i);
  });

  it('the store-facing descriptions mention your games and scouting', () => {
    const manifest = read('../manifest.json') as { description: string };
    const summary = mint.slice(mint.indexOf('\nsummary:'), mint.indexOf('\nexamples:'));
    for (const [file, text] of [['manifest.json', manifest.description], ['mint.yaml summary', summary]] as const) {
      expect(text, file).toMatch(/scout/i);
      expect(text, file).toMatch(/waiting on you/i);
    }
  });

  it('mint.yaml keeps within the host\'s 5 examples and leads with the games waiting on you', () => {
    const examples = mint.slice(mint.indexOf('\nexamples:'), mint.indexOf('\nidentity:'));
    const prompts = [...examples.matchAll(/^ {2}- prompt: (.+)$/gm)].map((m) => m[1]!);
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.length).toBeLessThanOrEqual(5);
    expect(prompts[0]).toMatch(/waiting on me/i);
    expect(prompts.some((p) => /scout/i.test(p))).toBe(true);
    expect(examples).not.toMatch(/note: .*location/i);
  });
});

describe('packaging for the smarter planner (phase 6)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const readme = doc('../README.md');
  const claude = claudeMd();
  const skill = doc('../skills/warapp-mcp/SKILL.md');
  const api = doc('../docs/WARAPP-API.md');

  it('README and the skill explain the balanced plan, concessions, card advice and the trend', () => {
    for (const [file, text] of [['README.md', readme], ['skills/warapp-mcp/SKILL.md', skill]] as const) {
      for (const s of ['balanced', 'conceded', 'cardAdvice', 'trendSource', 'Order Priority']) expect(text, file).toContain(s);
    }
    // The skill says when to pick defend over the default.
    expect(skill).toMatch(/pick `?defend`? when/i);
  });

  it('CLAUDE.md summarizes the planner rules, concede/withdraw and the trend', () => {
    expect(claude).toMatch(/PLAN-PLANNER-2\.md/);
    for (const s of ['protected value', 'CONCEDE_FACTOR', 'withdraw', 'Order Priority', 'MIN_EXPANSION_SHARE', 'BREAK_WEIGHT', 'previousBoard'])
      expect(claude).toContain(s);
  });

  it('README states the fog pressure gate from PRESSURE_FACTOR, its margin and that it is all or nothing (#60)', () => {
    const flat = readme.replace(/\s+/g, ' ');
    expect(flat).toContain(`at most ${PRESSURE_FACTOR}× a typical neutral capture`);
    expect(flat).toMatch(/full estimated deploy plus a margin/);
    expect(flat).toMatch(/one visible territory too costly blocks the pressure on all of them/);
  });

  it('WARAPP-API.md marks GetHistory for a game in progress as unverified', () => {
    expect(api).toMatch(/GetHistory` for a game in progress — UNVERIFIED/);
  });
});

describe('packaging for open games (phase 10)', () => {
  const claude = claudeMd();
  const protocol = readFileSync(new URL('../docs/WEB-PROTOCOL.md', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

  it('CLAUDE.md says open games come from the page payload and joining is AcceptOpenSeat, confirm-gated', () => {
    const line = claude.split('\n').find((l) => l.includes('AllOpenGamesData')) ?? '';
    expect(line).toMatch(/\/MultiPlayer\/OpenGames/);
    expect(claude).toMatch(/AcceptOpenSeat/);
    expect(claude).toMatch(/warapp_join_game[^\n]*confirm|confirm[^\n]*warapp_join_game/i);
  });

  it('WEB-PROTOCOL.md documents the open-games payload and AcceptOpenSeat', () => {
    const section = protocol.slice(protocol.indexOf('## Open games'));
    expect(protocol.indexOf('## Open games')).toBeGreaterThan(-1);
    for (const s of ['AllOpenGamesData', 'warlight.shared.GameInfo', 'GameOpenSeat', 'AcceptOpenSeatReturn', 'prerequisites']) {
      expect(section, s).toContain(s);
    }
    for (const code of ['254', '473', '750']) expect(section, code).toContain(code);
    const methods = protocol.slice(protocol.indexOf('## Methods'), protocol.indexOf('## Replies'));
    for (const m of ['GetOpenGames', 'AcceptGame', 'AcceptOpenSeat', 'AcceptOpenAutoGame', 'GetOpenAutoGame', 'DeclineGame', 'GetGameSettings']) {
      expect(methods, m).toContain(m);
    }
  });

  it('README counts warapp_join_game among the confirm-gated writes', () => {
    expect(readme).toMatch(/confirmation-gated/);
    const gated = readme.slice(readme.indexOf('## Confirming writes'), readme.indexOf('confirmation-gated'));
    expect(gated).toContain('warapp_join_game');
  });
});

describe('packaging for surrender (phase 11)', () => {
  const claude = claudeMd();
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const skill = readFileSync(new URL('../skills/warapp-mcp/SKILL.md', import.meta.url), 'utf8');
  const protocol = readFileSync(new URL('../docs/WEB-PROTOCOL.md', import.meta.url), 'utf8');

  it('CLAUDE.md lists warapp_surrender among the confirm-gated write tools', () => {
    const bullet = claude.slice(claude.indexOf('tools write'), claude.indexOf('\n- **', claude.indexOf('tools write')));
    expect(bullet).toMatch(/confirm-gated/);
    expect(bullet).toContain('warapp_surrender');
  });

  it('README counts warapp_surrender among the confirm-gated writes and only-reads exceptions', () => {
    const gated = readme.slice(readme.indexOf('## Confirming writes'), readme.indexOf('confirmation-gated'));
    expect(gated).toContain('warapp_surrender');
    const reads = readme.slice(readme.indexOf('Everything except'), readme.indexOf('only reads'));
    expect(reads).toContain('warapp_surrender');
  });

  it('the skill names warapp_surrender as a confirm-gated write in the change group', () => {
    const head = skill.slice(skill.indexOf('tools write'), skill.indexOf('\n\n', skill.indexOf('tools write')));
    expect(head).toContain('warapp_surrender');
    expect(skill).toMatch(/warapp_surrender[^\n]*\*\*change\*\*|\*\*change\*\*[^.]*warapp_surrender/s);
  });

  it('WEB-PROTOCOL.md documents AcceptSurrender (68): where a pending surrender lives, when mine is owed, the params (#317)', () => {
    const start = protocol.indexOf('## Accepting a surrender');
    expect(start).toBeGreaterThan(-1);
    const section = protocol.slice(start, protocol.indexOf('\n## ', start + 1));
    expect(section).toContain('UNVERIFIED live');
    expect(section).toContain('m=AcceptSurrender&js=1');
    for (const s of ['warlight.shared.GamePlayer', 'GameWL', 'Surrendered', 'PlayersAcceptedMySurrender', 'InstantSurrender'])
      expect(section, s).toContain(s);
    expect(section).toMatch(/int32[^\n]*game id/);
    expect(section).toMatch(/int32[^\n]*in-game id/);
    for (const code of ['**4**', '**7**', '**186**', '**230**']) expect(section, code).toContain(code);
    expect(section).toMatch(/no result payload/);
  });

  it('WEB-PROTOCOL.md documents Surrender (67): parameters, errors and the multi-player pending rule', () => {
    const methods = protocol.slice(protocol.indexOf('## Methods'), protocol.indexOf('## Replies'));
    expect(methods).toMatch(/\| 68 \[67\] \| \*\*Surrender\*\*/);
    expect(methods).toMatch(/\| 69 \[68\] \| \*\*AcceptSurrender\*\*/);
    const start = protocol.indexOf('## Surrender');
    expect(start).toBeGreaterThan(-1);
    const section = protocol.slice(start, protocol.indexOf('\n## ', start + 1));
    expect(section).toMatch(/verified/i);
    expect(section).toContain('m=Surrender&js=1');
    expect(section).toMatch(/int32[^\n]*game id/);
    for (const s of ['bool', 'vacation', 'false', 'AcceptSurrender', 'GameFeed']) expect(section, s).toContain(s);
    for (const code of ['**4**', '**7**', '**230**']) expect(section, code).toContain(code);
    expect(section).toMatch(/pending/i);
    expect(section).toMatch(/more than two players/);
  });
});

describe('packaging for the pick advisor (#36)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const readme = doc('../README.md');
  const claude = claudeMd();
  const skill = doc('../skills/warapp-mcp/SKILL.md');

  it('docs/STRATEGY.md cites the community picking guides by URL and marks what is encoded', () => {
    const strategy = doc('../docs/STRATEGY.md');
    for (const url of [
      'https://war.app/Forum/434535-1v1-ladder-strategic-picking-guide',
      'https://war.app/Forum/811395-general-strategy-guidelines',
      'https://war.app/Forum/99097-good-1v1-strategies',
      'https://war.app/Forum/621189-ffa-strategy',
      'https://war.app/wiki/Combat_Basics',
      'https://war.app/wiki/Luck_Modifier',
    ])
      expect(strategy, url).toContain(url);
    expect(strategy).toMatch(/encoded/i);
    expect(strategy).toMatch(/not encoded/i);
    expect(strategy).toContain('src/analysis/picks.ts');
  });

  it('CLAUDE.md, README and the skill describe warapp_plan_picks as read-only, feeding warapp_submit_picks', () => {
    const bullet = claude.split('\n').find((l) => l.includes('warapp_plan_picks')) ?? '';
    expect(bullet).toMatch(/read-only/i);
    expect(claude).toContain('docs/STRATEGY.md');
    const row = readme.split('\n').find((l) => l.startsWith('| `warapp_plan_picks`')) ?? '';
    expect(row).toMatch(/Read-only/);
    expect(row).toContain('warapp_submit_picks');
    expect(skill).toMatch(/warapp_plan_picks[^\n]*warapp_submit_picks/);
  });
});

describe('packaging for the speed first turn (#44)', () => {
  const claude = claudeMd();
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const skill = readFileSync(new URL('../skills/warapp-mcp/SKILL.md', import.meta.url), 'utf8');
  const protocol = readFileSync(new URL('../docs/WEB-PROTOCOL.md', import.meta.url), 'utf8');

  it('README and CLAUDE.md count warapp_begin_turn among the confirm-gated writes', () => {
    const gated = readme.slice(readme.indexOf('## Confirming writes'), readme.indexOf('are confirmation-gated'));
    expect(gated).toContain('warapp_begin_turn');
    const reads = readme.slice(readme.indexOf('Everything except'), readme.indexOf('only reads'));
    expect(reads).toContain('warapp_begin_turn');
    const bullet = claude.slice(claude.indexOf('tools write'), claude.indexOf('\n- **', claude.indexOf('tools write')));
    expect(bullet).toContain('warapp_begin_turn');
  });

  it('the skill names warapp_begin_turn in the change group and warns that Begin starts the timer', () => {
    const head = skill.slice(skill.indexOf('tools write'), skill.indexOf('\n\n', skill.indexOf('tools write')));
    expect(head).toContain('warapp_begin_turn');
    expect(skill).toMatch(/warapp_begin_turn[^\n]*\*\*change\*\*|\*\*change\*\*[^.]*warapp_begin_turn/s);
    expect(skill).toMatch(/Begin[^\n]*timer/);
  });

  it('WEB-PROTOCOL.md documents BeginFirstTurn (78) as read from the bundle, not verified live', () => {
    const methods = protocol.slice(protocol.indexOf('## Methods'), protocol.indexOf('## Replies'));
    expect(methods).toMatch(/\| 80 \[78\] \| \*\*BeginFirstTurn\*\*/);
    const start = protocol.indexOf('## Begin first turn');
    expect(start).toBeGreaterThan(-1);
    const section = protocol.slice(start, protocol.indexOf('\n## ', start + 1));
    expect(section).toMatch(/not verified live/i);
    expect(section).toContain('m=BeginFirstTurn&js=1');
    expect(section).toMatch(/int32[^\n]*game id/);
    expect(section).toContain('NoLuckCycle');
    expect(section).toMatch(/timer/);
  });
});

describe('packaging for uncommit (#61)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const claude = claudeMd();
  const readme = doc('../README.md');
  const skill = doc('../skills/warapp-mcp/SKILL.md');
  const protocol = doc('../docs/WEB-PROTOCOL.md');

  it('CLAUDE.md lists warapp_uncommit_turn among the confirm-gated write tools', () => {
    const bullet = claude.slice(claude.indexOf('tools write'), claude.indexOf('\n- **', claude.indexOf('tools write')));
    expect(bullet).toMatch(/confirm-gated/);
    expect(bullet).toContain('warapp_uncommit_turn');
  });

  it('README counts warapp_uncommit_turn among the confirm-gated writes and only-reads exceptions', () => {
    const gated = readme.slice(readme.indexOf('## Confirming writes'), readme.indexOf('are confirmation-gated'));
    expect(gated).toContain('warapp_uncommit_turn');
    const reads = readme.slice(readme.indexOf('Everything except'), readme.indexOf('only reads'));
    expect(reads).toContain('warapp_uncommit_turn');
  });

  it('the skill names warapp_uncommit_turn as a confirm-gated write in the change group', () => {
    const head = skill.slice(skill.indexOf('tools write'), skill.indexOf('\n\n', skill.indexOf('tools write')));
    expect(head).toContain('warapp_uncommit_turn');
    expect(skill).toMatch(/warapp_uncommit_turn[^\n]*\*\*change\*\*|\*\*change\*\*[^.]*warapp_uncommit_turn/s);
  });

  it('WEB-PROTOCOL.md documents UnCommit (80) as verified from the bundle, not live', () => {
    const methods = protocol.slice(protocol.indexOf('## Methods'), protocol.indexOf('## Replies'));
    expect(methods).toMatch(/\| 82 \[80\] \| \*\*UnCommit\*\*/);
    const start = protocol.indexOf('## UnCommit');
    expect(start).toBeGreaterThan(-1);
    const section = protocol.slice(start, protocol.indexOf('\n## ', start + 1));
    expect(section).toContain('m=UnCommit&js=1');
    expect(section).toMatch(/int32[^\n]*game id/);
    expect(section).toMatch(/bundle/i);
    expect(section).toMatch(/not (yet )?(verified|captured) live/i);
    for (const code of ['**99**', '**4**', '**7**', '**230**']) expect(section, code).toContain(code);
    expect(section).toMatch(/hasCommittedOrders/);
  });
});

describe('packaging for leaving a lobby (#217)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const protocol = doc('../docs/WEB-PROTOCOL.md');

  it('WEB-PROTOCOL.md documents DeclineGame (64) as read from the bundle and verified live (open-seat lobby)', () => {
    const methods = protocol.slice(protocol.indexOf('## Methods'), protocol.indexOf('## Replies'));
    expect(methods).toMatch(/\| 65 \[64\] \| \*\*DeclineGame\*\*/);
    const start = protocol.indexOf('## DeclineGame');
    expect(start).toBeGreaterThan(-1);
    const section = protocol.slice(start, protocol.indexOf('\n## ', start + 1));
    expect(section).toContain('m=DeclineGame&js=1');
    expect(section).toMatch(/Verified live 2026-11-14/);
    expect(section).toMatch(/invitation/);
    expect(section).toMatch(/int32[^\n]*game id/);
    expect(section).toContain('WaitingForPlayers');
    for (const code of ['**191**', '**88**', '**17**', '**4**', '**7**']) expect(section, code).toContain(code);
  });

  it('CLAUDE.md and the skill say how a leave is confirmed', () => {
    expect(claudeMd()).toMatch(/DeclineGame` \(65\) via `warapp_leave_game`/);
    expect(doc('../skills/warapp-mcp/SKILL.md')).toMatch(/`warapp_leave_game` with `game_id`/);
  });
});

describe('packaging for map statistics (S6)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

  it('mint.yaml never turns map statistics on (they stay off when hosted)', () => {
    expect(doc('../mint.yaml')).not.toMatch(/WARAPP_STATS/);
  });

  it('README documents WARAPP_STATS as opt-in and local-only', () => {
    const row = doc('../README.md').split('\n').find((l) => l.startsWith('| `WARAPP_STATS`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/local/i);
    expect(row).toMatch(/hosted/i);
  });

  it('WARAPP-API.md marks the game-ID feed unverified', () => {
    const api = doc('../docs/WARAPP-API.md');
    const start = api.indexOf('## Game-ID feed');
    expect(start).toBeGreaterThan(-1);
    const end = api.indexOf('\n## ', start + 1);
    const section = api.slice(start, end === -1 ? undefined : end);
    expect(section).toContain('/API/GameIDFeed');
    expect(section).toMatch(/UNVERIFIED/);
  });
});

describe('docs agree on the confirm-gated writes (#133)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  // The writes, counted from the code: every tool registered through `defineGatedWrite`.
  const toolsDir = new URL('../src/tools/', import.meta.url);
  const gated = readdirSync(toolsDir)
    .filter((f) => f.endsWith('.ts') && f !== 'write-kit.ts')
    .flatMap((f) => {
      const src = readFileSync(new URL(f, toolsDir), 'utf8');
      return [...src.matchAll(/defineGatedWrite\([\s\S]*?name: '(warapp_\w+)'/g)].map((m) => m[1]!);
    })
    .sort();
  // #791 item 10 (owner decision 2026-12-03): the writes registered through `defineUngatedWrite`, which run without
  // the confirm step because they reach no other player and the play loop calls them every tick.
  const ungated = readdirSync(toolsDir)
    .filter((f) => f.endsWith('.ts') && f !== 'write-kit.ts')
    .flatMap((f) => {
      const src = readFileSync(new URL(f, toolsDir), 'utf8');
      return [...src.matchAll(/defineUngatedWrite\([\s\S]*?name: '(warapp_\w+)'/g)].map((m) => m[1]!);
    })
    .sort();
  const words = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty', 'Twenty-one', 'Twenty-two', 'Twenty-three', 'Twenty-four', 'Twenty-five', 'Twenty-six', 'Twenty-seven', 'Twenty-eight', 'Twenty-nine', 'Thirty', 'Thirty-one', 'Thirty-two', 'Thirty-three', 'Thirty-four', 'Thirty-five', 'Thirty-six', 'Thirty-seven', 'Thirty-eight', 'Thirty-nine', 'Forty', 'Forty-one', 'Forty-two', 'Forty-three', 'Forty-four', 'Forty-five', 'Forty-six', 'Forty-seven', 'Forty-eight', 'Forty-nine', 'Fifty'];
  // How the store-facing prose names each write.
  const plain: Record<string, RegExp> = {
    warapp_accept_invite: /\binvitations?\b/i,
    warapp_accept_surrender: /\baccept/i,
    warapp_add_mail_players: /\badd(s|ing)?\b/i,
    warapp_answer_clan_invite: /\bclan invite/i,
    warapp_join_open_clan: /\bjoin(ing)?( or leav(e|ing))? (an open |a )?clan/i,
    warapp_leave_clan: /\bleav(e|ing) (a |your )?clan/i,
    warapp_create_mail: /\bmail\b/i,
    warapp_delete_mail: /\bdelet/i,
    warapp_reply_mail: /\brepl(y|ies|ying)\b/i,
    warapp_create_forum_thread: /\bforum\b/i,
    warapp_reply_forum_thread: /\bforum (posts|replies)\b/i,
    warapp_vote_forum_post: /\bvot(e|es|ing)\b/i,
    warapp_watch_forum_thread: /\bwatch/i,
    warapp_begin_turn: /\bbegin/i,
    warapp_boot_player: /\bboot/i,
    warapp_close_finished_game: /\bclos(e|ing)\b/i,
    warapp_create_game: /\bcreat/i,
    warapp_decline_tournament: /\bdeclin/i,
    warapp_delete_notification: /\bdelet/i,
    warapp_import_state: /\bimport/i,
    warapp_join_game: /\bjoin/i,
    warapp_join_ladder: /\bladders?\b/i,
    warapp_join_tournament: /\btournament/i,
    warapp_leave_game: /\bleav/i,
    warapp_leave_ladder: /\bladders?\b/i,
    warapp_link_session: /\blink/i,
    warapp_react_to_message: /\breact/i,
    warapp_nudge_player: /\bnudg/i,
    warapp_send_chat: /\bchat/i,
    warapp_set_quickmatch_settings: /\bquickmatch settings\b/i,
    warapp_vote_quickmatch_template: /\bvot(e|es|ing) on quickmatch\b/i,
    warapp_set_favorite_tournament: /\bfavou?rite/i,
    warapp_submit_picks: /\bpicks\b/i,
    warapp_submit_turn: /\bturn orders\b/i,
    warapp_surrender: /\bsurrender/i,
    warapp_team_surrender: /\bteam surrender/i,
    warapp_uncommit_turn: /\bwithdraw/i,
    warapp_vote_to_end: /\bvote to end/i,
  };
  const sentenceWith = (text: string, re: RegExp) => text.split(/(?<=[.:])\s+/).find((s) => re.test(s)) ?? '';

  it('finds the writes in the code, each with a plain-words name', () => {
    expect(gated.length).toBeGreaterThan(0);
    expect(Object.keys(plain).sort()).toEqual(gated);
  });

  it('only marking chat read and dismissing notifications skip the confirm step (#791 item 10)', () => {
    // Widening this list is the owner's call: every other write stays confirm-gated.
    expect(ungated).toEqual(['warapp_dismiss_notification', 'warapp_mark_chat_read']);
    for (const tool of ungated) expect(gated).not.toContain(tool);
    const claude = claudeMd();
    const at = claude.indexOf('tools write, all confirm-gated');
    const list = claude.slice(at, claude.indexOf('\n\n', at));
    for (const tool of ungated) expect(list, tool).toMatch(new RegExp(`\`${tool}\`[\\s\\S]{0,200}not confirm-gated`));
  });

  it('CLAUDE.md and the skill give the count and name every write', () => {
    for (const [name, text] of [
      ['CLAUDE.md', claudeMd()],
      ['SKILL.md', doc('../skills/warapp-mcp/SKILL.md')],
    ] as const) {
      const at = text.indexOf(`${words[gated.length]} tools write, all confirm-gated`);
      expect(at, name).toBeGreaterThan(-1);
      // The list runs to the end of its paragraph (a fixed window broke as writes were added).
      const list = text.slice(at, text.indexOf('\n\n', at));
      for (const tool of gated) expect(list, `${name}: ${tool}`).toContain(`\`${tool}\``);
    }
  });

  it('README lists every write as the only non-reads and as confirmation-gated', () => {
    const readme = doc('../README.md');
    const reads = readme.slice(readme.indexOf('Everything except'), readme.indexOf('only reads'));
    const gate = readme.slice(readme.indexOf('## Confirming writes'), readme.indexOf('are confirmation-gated'));
    for (const tool of gated) {
      expect(reads, tool).toContain(`\`${tool}\``);
      expect(gate, tool).toContain(`\`${tool}\``);
    }
  });

  it('the manifest, the marketplace entry and the server banner name every write as confirm-gated', () => {
    const manifest = (read('../manifest.json') as { description: string }).description;
    const market = (read('../.claude-plugin/marketplace.json') as { metadata: { description: string } }).metadata
      .description;
    const index = doc('../src/index.ts');
    const banner = index.slice(index.indexOf('banner:'), index.indexOf('});', index.indexOf('banner:')));
    for (const [name, text] of [
      ['manifest.json', manifest],
      ['marketplace.json', market],
      ['banner', banner],
    ] as const) {
      const sentence = sentenceWith(text, /confirm-gated/);
      for (const tool of gated) expect(sentence, `${name}: ${tool}`).toMatch(plain[tool]!);
    }
  });

  // The summary is capped at 300 characters (below), too few to name every write once there are dozens, so it says
  // that every write waits for a confirmation; the manifest, the marketplace entry, the banner and the docs name each.
  it('mint.yaml says every change it makes on war.app waits for your confirmation', () => {
    const mint = doc('../mint.yaml');
    const summary = mint.slice(mint.indexOf('\nsummary:'), mint.indexOf('\nexamples:')).replace(/\s+/g, ' ');
    const sentence = sentenceWith(summary, /after you confirm/);
    expect(sentence).toMatch(/\bevery\b/i);
    for (const word of [/\bturn orders\b/i, /\bchat\b/i, /\bjoin/i, /\bsurrender/i]) expect(sentence).toMatch(word);
  });

  it("mint.yaml's summary fits mcp-host's 300-character limit (#311)", () => {
    const mint = doc('../mint.yaml');
    const summary = mint.slice(mint.indexOf('\nsummary: >-') + '\nsummary: >-'.length, mint.indexOf('\nexamples:')).replace(/\s+/g, ' ').trim();
    expect(summary.length).toBeGreaterThan(0);
    expect(summary.length).toBeLessThanOrEqual(300);
  });

  it('no doc still says the tracked income is a median (#100: the maximum)', () => {
    for (const p of ['CLAUDE.md', '../skills/warapp-mcp/SKILL.md', '../README.md', '../docs/PLAN-STRATEGY.md']) {
      expect(p === 'CLAUDE.md' ? claudeMd() : doc(p), p).not.toMatch(/income estimate \(median/i);
    }
  });
});

describe('card plays verified live (#296)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const claude = claudeMd();
  const protocol = doc('../docs/WEB-PROTOCOL.md');
  const teams = doc('../docs/PLAN-TEAMS.md');
  const row = (card: string) => protocol.split('\n').find((l) => l.startsWith(`| ${card} |`)) ?? '';

  it('WEB-PROTOCOL.md marks the Airlift and Blockade plays verified live 2026-11-16 (Diplomacy 2026-11-18, Gift 2026-11-23), the other targeted cards not', () => {
    expect(row('Airlift')).toMatch(/verified live 2026-11-16/);
    expect(row('Airlift')).not.toMatch(/UNVERIFIED/);
    expect(row('Blockade')).toMatch(/verified live 2026-11-16/);
    // #369: Diplomacy played live 2026-11-18 and read in force on later boards.
    expect(row('Diplomacy')).toMatch(/verified live 2026-11-18/);
    expect(row('Diplomacy')).not.toMatch(/UNVERIFIED/);
    // #435: Gift played live 2026-11-23 to a teammate; the territory changed hands and the card left the hand.
    expect(row('Gift')).toMatch(/verified live 2026-11-23/);
    expect(row('Gift')).not.toMatch(/UNVERIFIED/);
    for (const card of ['Spy, Surveillance', 'Sanctions']) {
      expect(row(card), card).toMatch(/UNVERIFIED live/);
    }
    const layout = protocol.slice(protocol.indexOf('PlayCard*'), protocol.indexOf('Discard         byte 09'));
    expect(layout).toMatch(/12 Airlift[^;]*;\s*UNVERIFIED live:/);
    expect(layout.slice(layout.indexOf('UNVERIFIED live:'))).not.toContain('Airlift');
    expect(layout.slice(layout.indexOf('UNVERIFIED live:'))).not.toContain('Gift');
    const targeted = protocol.slice(protocol.indexOf('**Targeted card plays'), protocol.indexOf('**The hold limit'));
    expect(targeted).toMatch(/Airlift[^.]*verified live 2026-11-16/);
    expect(targeted).toMatch(/Bomb[^.]*Emergency Blockade[^.]*UNVERIFIED/);
    expect(protocol).toMatch(/Order Priority[^.]*ran first[^.]*UNVERIFIED/i);
  });

  it('CLAUDE.md and the V9 row say the same', () => {
    expect(claude).toMatch(/Airlift[^.]*verified live 2026-11-16/);
    expect(claude).toMatch(/Blockade[^.]*verified live 2026-11-16/);
    expect(claude).toMatch(/Order Priority[^.]*ran first[^.]*unverified/i);
    const v9 = teams.split('\n').find((l) => l.startsWith('| V9 |')) ?? '';
    expect(v9).toMatch(/Airlift[^|]*verified live 2026-11-16/);
    expect(claude).toMatch(/Diplomacy[^.]*verified live 2026-11-18/);
    expect(v9).toMatch(/Diplomacy[^|]*verified live 2026-11-18/);
    expect(v9).toMatch(/Sanctions[^|]*not yet checked/);
  });
});

describe('packaging for in-app notifications and read marks (#311, N1)', () => {
  const protocol = readFileSync(new URL('../docs/WEB-PROTOCOL.md', import.meta.url), 'utf8');
  const start = protocol.indexOf('## Notifications and read marks');
  const section = start === -1 ? '' : protocol.slice(start, protocol.indexOf('\n## ', start + 1));

  it('lists the notification methods and RegisterChatView in the method table', () => {
    const methods = protocol.slice(protocol.indexOf('## Methods'), protocol.indexOf('## Replies'));
    expect(methods).toMatch(/\| 44 \[43\] \| \*\*RegisterChatView\*\*/);
    expect(methods).toMatch(/\| 325 \[317; 243: 323\] \| \*\*GetInAppNotifications\*\*/);
    expect(methods).toMatch(/\| 326 \[318; 243: 324\] \| \*\*DeleteInAppNotification\*\*/);
    expect(methods).toMatch(/\| 327 \[319; 243: 325\] \| \*\*AcknowledgeInAppNotifications\*\*/);
  });

  it('documents each method from the bundle, UNVERIFIED live, with its field order', () => {
    expect(start).toBeGreaterThan(-1);
    expect(section).toMatch(/UNVERIFIED live/);
    for (const m of ['GetInAppNotifications', 'DeleteInAppNotification', 'AcknowledgeInAppNotifications', 'RegisterChatView']) {
      expect(section, m).toContain(`m=${m}&js=1`);
    }
    expect(section).toContain('warlight.shared.GetInAppNotificationsReturn');
    expect(section).toContain('warlight.shared.InAppNotification');
    expect(section).toContain('warlight.shared.UnreadMailCheckResults');
    expect(section).toContain('**699**');
  });

  it('names the GetMyGames GameInfo unread-chat flags by read position', () => {
    for (const flag of ['unread group', 'unread private', 'unread public', 'unread team']) {
      expect(section.toLowerCase(), flag).toContain(flag);
    }
    expect(section).toMatch(/0-based/);
  });
});

describe('packaging for the decision log (#412)', () => {
  const claude = claudeMd();
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = (() => {
    const start = readme.indexOf('## Decision log');
    return start === -1 ? '' : readme.slice(start, readme.indexOf('\n## ', start + 1));
  })();

  it('README has a Decision log section: what is kept, the env switch, the caps and the replay script', () => {
    expect(section).not.toBe('');
    expect(section).toContain('WARAPP_DECISION_LOG');
    expect(section).toContain('WARAPP_DECISION_LOG=off');
    expect(section).toContain('WARAPP_DECISION_LOG=full');
    expect(section).toContain(String(MAX_DECISION_GAMES));
    expect(section).toContain('500 MB');
    expect(section).toContain('scripts/replay-decisions.mjs');
    expect(section).toContain('decisions/<gameId>.json');
  });

  it('README lists WARAPP_DECISION_LOG among the variables and the new warapp_submit_turn inputs', () => {
    const vars = readme.slice(readme.indexOf('| Variable |'), readme.indexOf('The server starts without credentials'));
    expect(vars).toContain('`WARAPP_DECISION_LOG`');
    const row = readme.split('\n').find((l) => l.startsWith('| `warapp_submit_turn` |')) ?? '';
    expect(row).toContain('override_reason');
    expect(row).toContain('override_by');
  });

  it('CLAUDE.md has a decision log bullet and names the new submit inputs', () => {
    const start = claude.indexOf('- **The decision log (#412');
    expect(start).toBeGreaterThan(-1);
    const bullet = claude.slice(start, claude.indexOf('\n- **', start + 1));
    for (const s of ['src/decision-log.ts', 'WARAPP_DECISION_LOG', 'compactDecisionLog', 'MAX_DECISION_GAMES', 'scripts/replay-decisions.mjs', 'warapp_submit_turn']) {
      expect(bullet, s).toContain(s);
    }
    const submit = claude.slice(claude.indexOf('- **Turn submission (`warapp_submit_turn`)'), claude.indexOf('- **Turn submission (`warapp_submit_turn`)') + 6000);
    expect(submit).toContain('override_reason');
  });
});

describe('packaging for chat as game information (#415)', () => {
  const doc = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const readme = doc('../README.md');
  const claude = claudeMd();
  const skill = doc('../skills/warapp-mcp/SKILL.md');
  const flat = (s: string) => s.replace(/\s+/g, ' ');

  it('README lists WARAPP_CHAT_AUTOMATION among the variables, off by default', () => {
    const vars = readme.slice(readme.indexOf('| Variable |'), readme.indexOf('The server starts without credentials'));
    const row = vars.split('\n').find((l) => l.startsWith('| `WARAPP_CHAT_AUTOMATION` |')) ?? '';
    expect(row).not.toBe('');
    expect(row).toMatch(/off/);
    expect(row).toMatch(/confirm/);
  });

  it('README names the intent and advice fields on the chat tools and the plan, and the automated send', () => {
    const rowOf = (tool: string) => readme.split('\n').find((l) => l.startsWith(`| \`${tool}\` |`)) ?? '';
    for (const tool of ['warapp_get_chat', 'warapp_chat_inbox', 'warapp_plan_turn']) {
      const row = rowOf(tool);
      expect(row, tool).toContain('`intent`');
      expect(row, tool).toContain('`advice`');
    }
    const send = rowOf('warapp_send_chat');
    expect(send).toContain('`automated`');
    expect(send).toContain('WARAPP_CHAT_AUTOMATION');
    const all = flat(readme);
    for (const s of ['`stance`', '`reasons`', '`draft`', '`priceWith`', '`noteIds`', '`automation`', '`send`']) expect(all, s).toContain(s);
  });

  it('the skill says to read the advice every turn, as information about the sender, with the stances and the gate', () => {
    const start = skill.indexOf('## Chat and diplomacy');
    const section = flat(skill.slice(start, skill.indexOf('\n## ', start + 1)));
    expect(section).toMatch(/`advice` every turn/);
    expect(section).toMatch(/reveals about the sender/);
    for (const s of ['`ignore`', '`vague`', '`share`', '`price`', '`report`']) expect(section, s).toContain(s);
    expect(section).toContain('WARAPP_CHAT_AUTOMATION');
    expect(section).toMatch(/off by default/i);
  });

  it('CLAUDE.md: D2 is off unless WARAPP_CHAT_AUTOMATION=on, the classifier and advice are described, the write count is unchanged', () => {
    const all = flat(claude);
    expect(all).toContain('D2 automated chat is off unless `WARAPP_CHAT_AUTOMATION=on`');
    for (const s of ['src/analysis/chat-intent.ts', 'src/analysis/chat-advice.ts', 'src/analysis/chat-read.ts', 'src/chat-automation.ts']) expect(all, s).toContain(s);
    expect(all).toMatch(/\*\*[A-Z][a-z]+(-[a-z]+)? tools write, all confirm-gated:\*\*/);
  });

  it('the chat turn block (task 4b): README, the skill and CLAUDE.md name WARAPP_CHAT_BLOCKS_TURN, off by default, and chat_reviewed', () => {
    const vars = readme.slice(readme.indexOf('| Variable |'), readme.indexOf('The server starts without credentials'));
    const row = vars.split('\n').find((l) => l.startsWith('| `WARAPP_CHAT_BLOCKS_TURN` |')) ?? '';
    expect(row).toMatch(/off/);
    expect(row).toContain('chat_reviewed');
    const start = skill.indexOf('## Chat and diplomacy');
    const section = flat(skill.slice(start, skill.indexOf('\n## ', start + 1)));
    for (const s of ['WARAPP_CHAT_BLOCKS_TURN', '`chatBlocks`', '`chat_reviewed: true`']) expect(section, s).toContain(s);
    const all = flat(claude);
    for (const s of ['src/analysis/chat-blocks.ts', 'WARAPP_CHAT_BLOCKS_TURN', '`chat_reviewed`', '`chatWarnings`', '`chatBlocks`']) expect(all, s).toContain(s);
  });
});

describe('packaging for the decision log v2 (#437)', () => {
  const claude = claudeMd();
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const plan412 = readFileSync(new URL('../docs/PLAN-DECISIONS-412.md', import.meta.url), 'utf8');
  const section = (() => {
    const start = readme.indexOf('## Decision log');
    return start === -1 ? '' : readme.slice(start, readme.indexOf('\n## ', start + 1));
  })();

  it('README names the v2 fields, the kind tags and the review export', () => {
    for (const s of ['scripts/review-export.mjs', '--boards', 'index.json', 'lottery', 'no-show', 'legacy', 'events', 'picks', 'join', 'checks', 'firstMover']) {
      expect(section, s).toContain(s);
    }
  });

  it('CLAUDE.md documents the review export beside the decision log', () => {
    const start = claude.indexOf('- **The decision log (#412');
    const bullet = claude.slice(start, claude.indexOf('\n- **', start + 1));
    for (const s of ['scripts/review-export.mjs', 'src/review-export.ts', 'reviewGame', 'exportReview']) expect(bullet, s).toContain(s);
  });

  it('the #412 design record says v2 extends it', () => {
    expect(plan412).toContain('docs/PLAN-DECISION-LOG-V2.md');
  });
});
