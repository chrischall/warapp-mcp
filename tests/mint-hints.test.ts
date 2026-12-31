import { expectMintHintContract, type ListedTool, mintHintReport } from '@chrischall/mcp-utils/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harnessFor, type Harness } from './helpers.js';

/**
 * Context-group hints (`_meta.mint`, mcp-host's mintHintSchema), read off the
 * served tools/list — what a host sees. Every warapp tool is in the `work`
 * group: reads are lookups, submitting picks or a turn a change, chat a send.
 * One tool is canonical: `warapp_my_games` answers what's new (which games need
 * me), and like every canonical read it accepts `view: 'brief'`.
 */
const EXPECTED_INTENT: Record<string, string> = {
  warapp_my_games: 'whats-new',
  warapp_get_game: 'lookup',
  warapp_get_ladders: 'lookup',
  warapp_get_ladder: 'lookup',
  warapp_get_ladder_player: 'lookup',
  warapp_get_map: 'lookup',
  warapp_get_mod_alliances: 'lookup',
  warapp_map_stats: 'lookup',
  warapp_analyze_board: 'lookup',
  warapp_plan_route: 'lookup',
  warapp_move_order: 'lookup',
  warapp_get_live_board: 'lookup',
  warapp_get_my_picks: 'lookup',
  warapp_get_my_orders: 'lookup',
  warapp_calibration: 'lookup',
  warapp_client_builds: 'lookup',
  warapp_turn_history: 'lookup',
  warapp_turn_queue: 'whats-new',
  warapp_job_status: 'lookup',
  warapp_cancel_job: 'change',
  warapp_plan_turn: 'lookup',
  warapp_check_plan: 'lookup',
  warapp_build_orders: 'lookup',
  warapp_plan_picks: 'lookup',
  warapp_track_opponents: 'lookup',
  warapp_locate_opponents: 'lookup',
  warapp_profile_opponents: 'lookup',
  warapp_get_chat: 'lookup',
  warapp_get_friends: 'lookup',
  warapp_list_clans: 'lookup',
  warapp_get_clan: 'lookup',
  warapp_get_clan_wars: 'lookup',
  warapp_get_clan_war_games: 'lookup',
  warapp_answer_clan_invite: 'change',
  warapp_join_open_clan: 'change',
  warapp_leave_clan: 'change',
  warapp_quickmatch_settings: 'lookup',
  warapp_quickmatch_templates: 'lookup',
  warapp_quickmatch_leaderboard: 'lookup',
  warapp_list_tournaments: 'lookup',
  warapp_get_tournament: 'lookup',
  warapp_get_tournament_chat: 'lookup',
  warapp_join_tournament: 'change',
  warapp_decline_tournament: 'change',
  warapp_set_favorite_tournament: 'change',
  warapp_chat_inbox: 'whats-new',
  warapp_get_notifications: 'whats-new',
  warapp_delete_notification: 'change',
  warapp_dismiss_notification: 'change',
  warapp_mark_chat_read: 'change',
  warapp_get_team: 'lookup',
  warapp_team_brief: 'lookup',
  warapp_trade_view: 'lookup',
  warapp_get_relations: 'lookup',
  warapp_advise_diplomacy: 'lookup',
  warapp_diplomacy_board: 'lookup',
  warapp_record_agreement: 'change',
  warapp_record_intel: 'change',
  warapp_set_game_note: 'change',
  warapp_confirm: 'change',
  warapp_backfill_history: 'change',
  warapp_scout_player: 'lookup',
  warapp_player_notes: 'lookup',
  warapp_list_open_games: 'lookup',
  warapp_get_game_by_invite_code: 'lookup',
  warapp_accept_invite: 'change',
  warapp_strategy: 'lookup',
  warapp_submit_picks: 'change',
  warapp_submit_turn: 'change',
  warapp_join_game: 'change',
  warapp_leave_game: 'change',
  warapp_join_ladder: 'change',
  warapp_leave_ladder: 'change',
  warapp_close_finished_game: 'change',
  warapp_create_game: 'change',
  warapp_list_templates: 'lookup',
  warapp_get_template: 'lookup',
  warapp_surrender: 'change',
  warapp_accept_surrender: 'change',
  warapp_team_surrender: 'change',
  warapp_vote_to_end: 'change',
  warapp_boot_player: 'change',
  warapp_begin_turn: 'change',
  warapp_uncommit_turn: 'change',
  warapp_send_chat: 'send',
  warapp_react_to_message: 'send',
  warapp_mod_diplomacy: 'change',
  warapp_mod_gift_gold: 'change',
  warapp_nudge_player: 'send',
  warapp_set_quickmatch_settings: 'change',
  warapp_vote_quickmatch_template: 'change',
  warapp_mail_inbox: 'whats-new',
  warapp_get_mail_thread: 'lookup',
  warapp_reply_mail: 'send',
  warapp_create_mail: 'send',
  warapp_add_mail_players: 'send',
  warapp_delete_mail: 'change',
  warapp_mark_mail_unread: 'change',
  warapp_list_forums: 'lookup',
  warapp_forum_threads: 'lookup',
  warapp_get_forum_thread: 'lookup',
  warapp_create_forum_thread: 'send',
  warapp_reply_forum_thread: 'send',
  warapp_vote_forum_post: 'change',
  warapp_watch_forum_thread: 'change',
  warapp_wait_for_turn: 'whats-new',
  warapp_recent_events: 'lookup',
  warapp_session_status: 'lookup',
  warapp_link_session: 'change',
};

interface Tool {
  name: string;
  _meta?: Record<string, unknown>;
}
type Mint = Record<string, unknown>;

let h: Harness;
let tools: Tool[];
const mintOf = (t: Tool) => t._meta?.mint as Mint | undefined;

beforeAll(async () => {
  h = await harnessFor();
  tools = (await h.harness.client.listTools()).tools as unknown as Tool[];
});
afterAll(async () => {
  await h?.harness.close();
});

describe('_meta.mint on tools/list', () => {
  it('hints every served tool except the healthcheck, and names each one here', () => {
    expect(tools.filter((t) => mintOf(t)).map((t) => t.name).sort()).toEqual(Object.keys(EXPECTED_INTENT).sort());
    expect(tools.filter((t) => !mintOf(t)).map((t) => t.name)).toEqual(['warapp_healthcheck']);
  });

  it.each(Object.entries(EXPECTED_INTENT))('%s is in the work group with intent %s', (name, intent) => {
    const mint = mintOf(tools.find((t) => t.name === name)!);
    expect(mint?.domain).toBe('work');
    expect(mint?.intent).toBe(intent);
  });

  it('every hint meets the host contract (mcp-utils kit: shape, domain, prefix, canonical reads)', () => {
    expectMintHintContract(tools as unknown as ListedTool[], { prefix: 'warapp', domain: 'work' });
  });

  it('groups the tools by intent exactly as the table above', () => {
    const expected: Record<string, string[]> = {};
    for (const [name, intent] of Object.entries(EXPECTED_INTENT)) (expected[intent] ??= []).push(name);
    const { byIntent } = mintHintReport(tools as unknown as ListedTool[], { prefix: 'warapp' });
    const sorted = (r: Record<string, string[]>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted(byIntent)).toEqual(sorted(expected));
  });

  it('marks warapp_my_games as THE canonical whats-new tool', () => {
    const canonical = tools.filter((t) => mintOf(t)?.canonical === true);
    expect(canonical.map((t) => [t.name, mintOf(t)!.intent])).toEqual([['warapp_my_games', 'whats-new']]);
    expect(mintOf(canonical[0]!)).toMatchObject({ domain: 'work', intent: 'whats-new', canonical: true });
    // Standing: it answers with the games as they are now, whatever days were asked about.
    expect(mintOf(canonical[0]!)).not.toHaveProperty('when');
  });

  it('every canonical read accepts view: "brief"', () => {
    for (const t of tools.filter((x) => mintOf(x)?.canonical === true)) {
      const props = (t as unknown as { inputSchema: { properties?: Record<string, { enum?: string[] }> } }).inputSchema
        .properties;
      expect(props?.view?.enum, t.name).toContain('brief');
    }
  });
});
