import { annotationProblems, type ListedTool } from '@chrischall/mcp-utils/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { harnessFor, type Harness } from './helpers.js';

/**
 * Fleet annotation meta-test, read off the wire (tools/list). Every tool reads
 * war.app except the confirm-gated writes that reach other people
 * (submitting territory picks, submitting a turn's orders, sending chat,
 * joining a game, surrendering one, accepting another player's surrender, withdrawing committed orders) and
 * two LOCAL writes that reach no one but this machine — linking the
 * direct-transport session (confirm-gated: it stores a cookie locally) and
 * recording an agreement in the local ledger (not confirm-gated) — and writes
 * to war.app that change only the account's own state: marking notifications
 * read and marking a game's chat read (#311; no confirm step since #791 item 10,
 * their annotations unchanged) — and one that
 * destroys only the account's own data: deleting notifications (#311).
 */
const WRITES = [
  'warapp_accept_invite',
  'warapp_accept_surrender',
  'warapp_add_mail_players',
  'warapp_create_mail',
  'warapp_reply_mail',
  'warapp_create_forum_thread',
  'warapp_reply_forum_thread',
  'warapp_vote_forum_post',
  'warapp_begin_turn',
  'warapp_boot_player',
  // Confirms whichever write it is given the token of (#efficiency plan): annotated as the writes are.
  'warapp_confirm',
  'warapp_team_surrender',
  'warapp_vote_to_end',
  'warapp_create_game',
  'warapp_decline_tournament',
  'warapp_join_game',
  'warapp_join_ladder',
  'warapp_join_tournament',
  'warapp_leave_game',
  'warapp_mod_diplomacy',
  'warapp_mod_gift_gold',
  'warapp_nudge_player',
  'warapp_send_chat',
  'warapp_set_quickmatch_settings',
  'warapp_submit_picks',
  'warapp_submit_turn',
  'warapp_surrender',
  'warapp_uncommit_turn',
];
/** warapp_cancel_job (#1048) only stops this server's own background work. */
const LOCAL_WRITES = ['warapp_backfill_history', 'warapp_cancel_job', 'warapp_link_session', 'warapp_record_agreement', 'warapp_record_intel', 'warapp_set_game_note'];
/** Writes to war.app that change only the account's own state (marking notifications and chat read, #311). */
/** #876: warapp_chat_inbox's `mark_read` writes war.app's read marks (the account's own unread state). */
const ACCOUNT_WRITES = ['warapp_chat_inbox', 'warapp_close_finished_game', 'warapp_dismiss_notification', 'warapp_leave_ladder', 'warapp_mark_chat_read', 'warapp_mark_mail_unread', 'warapp_vote_quickmatch_template', 'warapp_watch_forum_thread', 'warapp_set_favorite_tournament'];
/** Writes to war.app that destroy only the account's own data (deleting notifications, #311). */
const ACCOUNT_DELETES = ['warapp_delete_mail', 'warapp_delete_notification'];
/** A write other players see that destroys nothing and is safe to repeat: a reaction on a chat message (#634). */
const REACTIONS = ['warapp_react_to_message'];
/** #639: joining a clan (answering an invite, an open clan) and leaving one (destructive): the account's own membership. */
const CLAN_WRITES = ['warapp_answer_clan_invite', 'warapp_join_open_clan'];
const CLAN_LEAVE = ['warapp_leave_clan'];

interface Ann {
  readOnlyHint?: unknown;
  idempotentHint?: unknown;
  destructiveHint?: unknown;
  openWorldHint?: unknown;
}

let h: Harness;
let ann: Record<string, Ann | undefined>;
let listed: ListedTool[];

beforeAll(async () => {
  h = await harnessFor();
  listed = (await h.harness.client.listTools()).tools as unknown as ListedTool[];
  ann = Object.fromEntries(listed.map((t) => [t.name, t.annotations as Ann | undefined]));
});
afterAll(async () => {
  await h?.harness.close();
});

describe('tool annotations', () => {
  it('meets the fleet annotation rules (mcp-utils kit: every hint set and boolean, no destructive read)', () => {
    expect(annotationProblems(listed)).toEqual([]);
  });

  it('covers the full surface (guards against a registrar being dropped)', () => {
    expect(Object.keys(ann).sort()).toEqual([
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
      'warapp_cancel_job',
      'warapp_chat_inbox',
      'warapp_check_plan',
      'warapp_client_builds',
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
      'warapp_job_status',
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
      'warapp_mark_mail_unread',
      'warapp_mod_diplomacy',
  'warapp_mod_gift_gold',
      'warapp_move_order',
      'warapp_my_games',
      'warapp_nudge_player',
      'warapp_plan_picks',
      'warapp_plan_route',
      'warapp_plan_turn',
      'warapp_player_notes',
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
  });

  it('marks every tool but the writes read-only, never destructive', () => {
    const reads = Object.entries(ann).filter(([n]) => !WRITES.includes(n) && !LOCAL_WRITES.includes(n) && !ACCOUNT_WRITES.includes(n) && !ACCOUNT_DELETES.includes(n) && !REACTIONS.includes(n) && !CLAN_WRITES.includes(n) && !CLAN_LEAVE.includes(n));
    expect(reads.filter(([, a]) => a?.readOnlyHint !== true).map(([n]) => n)).toEqual([]);
    expect(reads.filter(([, a]) => a?.destructiveHint === true).map(([n]) => n)).toEqual([]);
  });

  it('marks the writes as writes that reach other people', () => {
    for (const n of WRITES) {
      expect(ann[n], n).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    }
    expect(ann.warapp_submit_picks?.idempotentHint).toBe(true);
    expect(ann.warapp_send_chat?.idempotentHint).toBe(false);
    expect(ann.warapp_submit_turn?.idempotentHint).toBe(false);
    expect(ann.warapp_join_game?.idempotentHint).toBe(false);
    expect(ann.warapp_create_game?.idempotentHint).toBe(false);
    expect(ann.warapp_leave_game?.idempotentHint).toBe(false);
    expect(ann.warapp_surrender?.idempotentHint).toBe(false);
    expect(ann.warapp_accept_surrender?.idempotentHint).toBe(false);
    expect(ann.warapp_accept_invite?.idempotentHint).toBe(false);
    expect(ann.warapp_begin_turn?.idempotentHint).toBe(false);
    expect(ann.warapp_uncommit_turn?.idempotentHint).toBe(false);
    expect(ann.warapp_reply_mail?.idempotentHint).toBe(false);
    expect(ann.warapp_create_mail?.idempotentHint).toBe(false);
    expect(ann.warapp_add_mail_players?.idempotentHint).toBe(true);
    expect(ann.warapp_set_quickmatch_settings?.idempotentHint).toBe(true);
    expect(ann.warapp_create_forum_thread?.idempotentHint).toBe(false);
    expect(ann.warapp_reply_forum_thread?.idempotentHint).toBe(false);
    expect(ann.warapp_vote_forum_post?.idempotentHint).toBe(true);
  });

  it('marks a reaction a write other players see, not destructive and idempotent (#634)', () => {
    for (const n of REACTIONS) {
      expect(ann[n], n).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    }
  });

  it('marks linking the session a write, but a local one that reaches no other people', () => {
    expect(ann.warapp_link_session).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it('marks marking notifications read a write that reaches war.app but no other people, and destroys nothing', () => {
    for (const n of ACCOUNT_WRITES) {
      expect(ann[n], n).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    }
  });

  it('marks the clan writes as idempotent writes to war.app, leaving one destructive (#639)', () => {
    for (const n of CLAN_WRITES) {
      expect(ann[n], n).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    }
    for (const n of CLAN_LEAVE) {
      expect(ann[n], n).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true });
    }
  });

  it('marks deleting notifications a destructive write that reaches war.app but no other people', () => {
    for (const n of ACCOUNT_DELETES) {
      expect(ann[n], n).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true });
    }
  });

  it('marks recording an agreement a write to the local ledger only', () => {
    expect(ann.warapp_record_agreement).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it('marks the game note an idempotent write to this server\'s own data, open-world since it reads GameFeed (#791 item 8, #808)', () => {
    expect(ann.warapp_set_game_note).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  });

  it('marks every game tool open-world (all reach war.app)', () => {
    // warapp_calibration reads only this server's own state (#569): never war.app.
    const game = Object.entries(ann).filter(([n]) => !['warapp_healthcheck', 'warapp_calibration', 'warapp_client_builds', 'warapp_job_status', 'warapp_cancel_job'].includes(n));
    expect(game.filter(([, a]) => a?.openWorldHint !== true).map(([n]) => n)).toEqual([]);
    expect(ann.warapp_calibration?.openWorldHint).toBe(false);
  });
});
