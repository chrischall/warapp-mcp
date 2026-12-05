// Boot smoke test: spawn the REAL bundled artifact (dist/bundle.js) in a temp
// dir with NO node_modules — the exact `.mcpb` runtime — and run the MCP
// `initialize` + `tools/list` handshake. Catches an eager import of an
// externalized dep crashing the bundle at load, and a wrong bin/outfile path.
//
// Runs WITHOUT credentials (deferred-config pattern: the server must still
// boot and answer tools/list) and with WARAPP_ENV_FILE pointed at a file that
// does not exist, so the developer's real ~/.config/warapp-mcp/.env is never
// read. The fetchproxy identity the bridge loads at boot goes in the temp dir.
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = join(ROOT, 'dist', 'bundle.js');

function rpc(id: number, method: string, params: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

describe('server boot (bundled artifact, no node_modules)', () => {
  // Always bundle the current source first (#133): a dist/bundle.js left from an
  // older checkout would otherwise fail, or pass, for the wrong reason. Only the
  // esbuild step runs here (well under a second); `npm test` typechecks first.
  beforeAll(() => {
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'bundle.mjs')], { cwd: ROOT, stdio: 'ignore' });
  });

  it('answers initialize + tools/list without credentials, keeping stdout pure JSON-RPC', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'warapp-mcp-boot-'));
    const bundleCopy = join(dir, 'bundle.js');
    copyFileSync(BUNDLE, bundleCopy);

    // The bridge starts at boot and loads (or creates) its fetchproxy identity:
    // keep that inside the temp dir, never the developer's ~/.fetchproxy.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WARAPP_ENV_FILE: join(dir, 'absent.env'),
      FETCHPROXY_IDENTITY_DIR: join(dir, 'identity'),
    };
    delete env.WARAPP_EMAIL;
    delete env.WARAPP_API_TOKEN;
    const child = spawn(process.execPath, [bundleCopy], { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });

    const nonJson: string[] = [];
    const tools = await new Promise<string[]>((resolve, reject) => {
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
          let msg: { id?: number; result?: { tools?: { name: string }[] } };
          try {
            msg = JSON.parse(line);
          } catch {
            nonJson.push(line);
            continue;
          }
          if (msg.id === 2 && msg.result?.tools) {
            clearTimeout(timer);
            child.kill();
            resolve(msg.result.tools.map((t) => t.name).sort());
          }
        }
      });
      child.on('error', reject);

      child.stdin.write(
        rpc(1, 'initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'boot-test', version: '0' },
        }),
      );
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      child.stdin.write(rpc(2, 'tools/list', {}));
    });

    expect(tools).toEqual([
      'warapp_accept_invite',
      'warapp_accept_surrender',
      'warapp_add_mail_players',
      'warapp_advise_diplomacy',
      'warapp_analyze_board',
      'warapp_answer_clan_invite',
      'warapp_backfill_history',
      'warapp_begin_turn',
      'warapp_boot_player',
      'warapp_build_orders',
      'warapp_calibration',
      'warapp_chat_inbox',
      'warapp_check_plan',
      'warapp_close_finished_game',
      'warapp_confirm',
      'warapp_create_forum_thread',
      'warapp_create_game',
      'warapp_create_mail',
      'warapp_decline_tournament',
      'warapp_delete_mail',
      'warapp_delete_notification',
      'warapp_diplomacy_board',
      'warapp_dismiss_notification',
      'warapp_forum_threads',
      'warapp_get_chat',
      'warapp_get_clan',
      'warapp_get_clan_war_games',
      'warapp_get_clan_wars',
      'warapp_get_forum_thread',
      'warapp_get_friends',
      'warapp_get_game',
      'warapp_get_game_by_invite_code',
      'warapp_get_ladder',
      'warapp_get_ladder_player',
      'warapp_get_ladders',
      'warapp_get_live_board',
      'warapp_get_mail_thread',
      'warapp_get_map',
      'warapp_get_mod_alliances',
      'warapp_get_my_orders',
      'warapp_get_my_picks',
      'warapp_get_notifications',
      'warapp_get_relations',
      'warapp_get_team',
      'warapp_get_template',
      'warapp_get_tournament',
      'warapp_get_tournament_chat',
      'warapp_healthcheck',
      'warapp_join_game',
      'warapp_join_ladder',
      'warapp_join_open_clan',
      'warapp_join_tournament',
      'warapp_leave_clan',
      'warapp_leave_game',
      'warapp_leave_ladder',
      'warapp_link_session',
      'warapp_list_clans',
      'warapp_list_forums',
      'warapp_list_open_games',
      'warapp_list_templates',
      'warapp_list_tournaments',
      'warapp_locate_opponents',
      'warapp_mail_inbox',
      'warapp_map_stats',
      'warapp_mark_chat_read',
      'warapp_move_order',
      'warapp_my_games',
      'warapp_nudge_player',
      'warapp_plan_picks',
      'warapp_plan_route',
      'warapp_plan_turn',
      'warapp_profile_opponents',
      'warapp_quickmatch_leaderboard',
      'warapp_quickmatch_settings',
      'warapp_quickmatch_templates',
      'warapp_react_to_message',
      'warapp_recent_events',
      'warapp_record_agreement',
      'warapp_record_intel',
      'warapp_reply_forum_thread',
      'warapp_reply_mail',
      'warapp_scout_player',
      'warapp_send_chat',
      'warapp_session_status',
      'warapp_set_favorite_tournament',
      'warapp_set_game_note',
      'warapp_set_quickmatch_settings',
      'warapp_strategy',
      'warapp_submit_picks',
      'warapp_submit_turn',
      'warapp_surrender',
      'warapp_team_brief',
      'warapp_team_surrender',
      'warapp_track_opponents',
      'warapp_trade_view',
      'warapp_turn_history',
      'warapp_turn_queue',
      'warapp_uncommit_turn',
      'warapp_vote_forum_post',
      'warapp_vote_quickmatch_template',
      'warapp_vote_to_end',
      'warapp_wait_for_turn',
      'warapp_watch_forum_thread',
    ]);
    expect(nonJson).toEqual([]);
  });
});
