#!/usr/bin/env node
// warapp-mcp entrypoint.
//
// war.app (Warzone) exposes a per-player GameFeed API authenticated by the
// player's email + API token. Credentials come from the host env, or from an
// optional dotenv file (WARAPP_ENV_FILE, default ~/.config/warapp-mcp/.env)
// whose values never override the host's.
//
// Deferred config: the server boots and answers tools/list with no
// credentials; a missing credential surfaces on the first call that needs it.
//
// The live-game tools also speak the web-client protocol, relayed through the
// user's signed-in war.app tab by the fetchproxy bridge (src/transport-bridge.ts).
// One bridge per process, started at boot; start() only loads the identity —
// the port binds on the first request.
//
// `warapp-mcp export-state --out <file>` (src/state-cli.ts) writes this install's history for
// warapp_import_state instead of serving; it is dispatched before the env file is read, so it never
// loads a credential.
import { loadDotenvSafely, runMcp } from '@chrischall/mcp-utils';
import { callLogEnabled, startLagMonitor } from './call-timing.js';
import { envFilePath } from './config.js';
import { loadMods } from './mod-host/loader.js';
import { activateMods } from './mod-host/registry.js';
import { startMainWatchdog } from './main-watchdog.js';
import { runExportCli } from './state-cli.js';
import { registerAllTools } from './tools/index.js';
import { SERVER_INSTRUCTIONS } from './tools/instructions.js';
import { createWarappBridge } from './transport-bridge.js';
import { SERVER_NAME, VERSION } from './version.js';

if (process.argv[2] === 'export-state') {
  process.exit(await runExportCli(process.argv.slice(3)));
}

await loadDotenvSafely({ path: envFilePath() });
// The mods this server knows: the built-ins and, locally, the mods folder's (docs/MODS.md).
activateMods(await loadMods());

const bridge = createWarappBridge();
// A failed start (e.g. an unwritable identity dir) is not a boot failure: the
// lazy transport forgets it, and the first bridged call retries and reports it.
bridge.ready().catch(() => undefined);

// #1048: hosted (or WARAPP_CALL_LOG=on), each call's timing and any blocked event loop go to stderr (src/call-timing.ts).
const logLine = (line: string) => {
  process.stderr.write(`${line}\n`);
};
// #1048: with the call log, a watchdog thread says the main thread is blocked while the block lasts.
const watchdog = callLogEnabled() ? startMainWatchdog() : undefined;
const callTiming = watchdog
  ? { log: logLine, now: () => performance.now(), monitor: startLagMonitor(logLine), noteCall: (name: string) => watchdog.noteCall(name) }
  : undefined;

await runMcp({
  name: SERVER_NAME,
  version: VERSION,
  tools: [(server) => registerAllTools(server, { bridge, ...(callTiming ? { callTiming } : {}) })],
  // The play loop (src/tools/instructions.ts), sent to the client at initialize.
  instructions: SERVER_INSTRUCTIONS,
  shutdown: { onSignal: () => bridge.transport().close() },
  banner:
    `[warapp-mcp] v${VERSION} — war.app (Warzone) advisor; creating, joining, leaving or surrendering a game, accepting invitations, closing out a finished game, accepting a surrender, a team surrender, a vote to end, booting a stalled player, Begin, picks, turn orders, withdrawing them, chat, nudging a player, proposing or answering a mod alliance, giving gold through a mod, joining or leaving a ladder, answering a clan invite, joining or leaving a clan, changing quickmatch settings, voting on quickmatch templates, joining or declining a tournament, showing a tournament among your favourites, mail (new threads, replies, adding players, marking a thread unread, deleting threads), forum posts (new threads, replies, votes, watching a thread), chat reactions, deleting notifications, importing local history and linking a session are confirm-gated; marking notifications and chat read is not (your own read marks only). Set WARAPP_EMAIL and WARAPP_API_TOKEN. ` +
    'This project was developed and is maintained by AI (Claude). Use at your own discretion.',
});
