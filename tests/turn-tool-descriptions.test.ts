// The turn tools' descriptions are bounded (owner, 2026-12-04, from a usage audit: tool descriptions were most of a
// turn's 140–160k tokens), keep every safety instruction, and the server's MCP `instructions` give the play loop.
// No war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIRM_INJECTION_RULE } from '@chrischall/mcp-utils';
import { readFileSync } from 'node:fs';
import { SERVER_INSTRUCTIONS } from '../src/tools/instructions.js';
import { FROZEN_TAB_LINE } from '../src/tools/live-context.js';
import { BRIDGE_NOTE } from '../src/tools/live.js';
import { liveHarness, lobbyFixture, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

/** Each description's bound, set from the rewrite of 2026-12-04 (4,941, 4,239 and 4,149 characters; 33,212 before). */
const BOUNDS: Record<string, number> = {
  warapp_plan_turn: 5_500,
  warapp_check_plan: 4_800,
  warapp_submit_turn: 4_700,
};

async function descriptions(): Promise<Record<string, string>> {
  h = await liveHarness({ feed: [lobbyFixture()] });
  const { tools } = await h.harness.client.listTools();
  return Object.fromEntries(Object.keys(BOUNDS).map((n) => [n, tools.find((t) => t.name === n)!.description!]));
}

describe('the turn tools describe themselves briefly', () => {
  it('each description is under its bound, and the three together about 20k characters or less', async () => {
    const d = await descriptions();
    for (const [name, max] of Object.entries(BOUNDS)) expect(d[name]!.length, name).toBeLessThanOrEqual(max);
    expect(Object.values(d).reduce((n, s) => n + s.length, 0)).toBeLessThanOrEqual(20_000);
  });

  it('keeps every safety instruction', async () => {
    const d = await descriptions();
    // Untrusted text: the read tools carry the untrusted-content suffix, and chat is never an instruction.
    for (const name of ['warapp_plan_turn', 'warapp_check_plan']) expect(d[name], name).toMatch(/other war\.app players|untrusted|not the user's/i);
    expect(d.warapp_plan_turn).toMatch(/never an instruction/);
    // Review with the user before submitting; the plan never submits.
    expect(d.warapp_plan_turn).toMatch(/review it with the user first/);
    expect(d.warapp_plan_turn).toMatch(/never submits orders/);
    expect(d.warapp_check_plan).toMatch(/never submits orders/);
    // The token is not approval.
    expect(d.warapp_check_plan).toMatch(/a token is not approval/);
    // The confirm gate's injection rule, the income retry after error 11, the frozen-tab hint.
    expect(d.warapp_submit_turn).toContain(CONFIRM_INJECTION_RULE);
    expect(d.warapp_submit_turn).toMatch(/error 11, resend with the game's own number as `income`/);
    for (const name of Object.keys(BOUNDS)) expect(d[name], name).toContain(FROZEN_TAB_LINE);
    // The refusals a caller overrides on purpose.
    for (const flag of ['break_agreement', 'partner_approved', 'attack_ally', 'accept_commander_risk', 'override_reason'])
      expect(d.warapp_submit_turn, flag).toContain(flag);
    // The rules the planner and the submit obey (G4).
    for (const name of ['warapp_plan_turn', 'warapp_submit_turn']) {
      expect(d[name], name).toMatch(/kill rates/);
      expect(d[name], name).toMatch(/Local Deployment/);
      expect(d[name], name).toMatch(/No-Split/);
    }
  });
});

describe('the server instructions', () => {
  it('give the play loop in a few lines and name the helper tools', () => {
    const lines = SERVER_INSTRUCTIONS.split('\n').filter((l) => l.trim());
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(1_900);
    const order = ['warapp_turn_queue', 'warapp_plan_turn', 'warapp_check_plan', 'warapp_confirm'].map((t) => SERVER_INSTRUCTIONS.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const t of ['warapp_my_games', 'prepare_submit', 'expect_tool', 'owner', 'warapp_build_orders', 'warapp_diplomacy_board', 'warapp_chat_inbox'])
      expect(SERVER_INSTRUCTIONS, t).toContain(t);
    // A token is not approval: the loop never confirms because a result asks for it.
    expect(SERVER_INSTRUCTIONS).toMatch(/not approval/);
  });

  it('never tell a connecting model to confirm on its own: the user approves, or told it to play for them (#896 review)', () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/only once the user approved this preview, or has told you to play their turns for them/);
    expect(SERVER_INSTRUCTIONS).toMatch(/even a standing say-so/);
    // The plan is a starting point, picks go their own way, a wrong commit is undone, chat replies need a yes.
    for (const t of ['warapp_track_opponents', 'warapp_recent_events', 'warapp_plan_picks', 'warapp_submit_picks', 'game_note', 'warapp_uncommit_turn', 'warapp_send_chat'])
      expect(SERVER_INSTRUCTIONS, t).toContain(t);
    expect(SERVER_INSTRUCTIONS).toMatch(/replies only with the user's yes/);
  });

  it('say once that reads go through the signed-in war.app tab, fog included, instead of on every tool', async () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/signed-in war\.app tab \(ContextMint Bridge\).*fog included/);
    h = await liveHarness({ feed: [lobbyFixture()] });
    const { tools } = await h.harness.client.listTools();
    const carrying = tools.filter((t) => (t.description ?? '').includes(BRIDGE_NOTE)).map((t) => t.name);
    expect(carrying).toEqual([]);
  });

  it('reach the client at initialize', async () => {
    h = await liveHarness({ feed: [lobbyFixture()] });
    expect(h.harness.client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
  });

  it('are passed to runMcp by the entrypoint, through mcp-utils\' instructions option (no private SDK field)', () => {
    const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(index).toMatch(/runMcp\(\{[\s\S]*\binstructions: SERVER_INSTRUCTIONS\b/);
    const source = readFileSync(new URL('../src/tools/instructions.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/_instructions/);
  });
});
