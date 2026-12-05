// warapp_check_plan's `prepare_submit` (owner's efficiency plan, 2026-12-04: 83% of submit previews directly followed a
// check of the same game, 67% of those with byte-identical orders). After the check, warapp_submit_turn's OWN plan step
// runs on the same orders (never a copy of it), and its gate is asked exactly as warapp_submit_turn asks it — the same
// tool name, account, target, payload, preview and arguments, so the token is the one submit_turn's gate would mint
// (same binding, single use, expiry) and either confirm path accepts it. Only the token rail is used (elicitation off
// for this call, as warapp_send_chat does), so the check never prompts; nothing is sent. The submit's arguments are
// kept for warapp_confirm under that token. A confirmation token is not approval: the answer says so.
import { confirmWrite, McpToolError, type WriteDefinition } from '@chrischall/mcp-utils';
import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import { CONFIRM_TOOL, pendingCalls } from './confirm.js';
import { outsideCallScope } from './game-refresh.js';

/** What the token-bearing answer says of approval (the gameplay agent's condition 3). */
const NOT_PERMISSION =
  'This is a confirmation token, not permission. A check that passes is not approval: where the owner approves turns ' +
  "(advice-only games), get the owner's yes to this preview before confirming.";
export const NOT_APPROVAL =
  `${NOT_PERMISSION} Confirm with warapp_confirm ` +
  '(confirmToken and expect_tool: "warapp_submit_turn") or warapp_submit_turn (the same game_id and orders, and player/income/game_note/override_reason/override_by if given here, plus confirmToken).';

/** When the pending store could not keep the submit's arguments: the one way left to confirm. */
export const FULL_CONFIRM_ONLY =
  'confirm with warapp_submit_turn and the full arguments plus this confirmToken; warapp_confirm cannot finish this one';

/** prepare_submit's refusal on a game whose turns the owner approves himself (the flag kept with the game note). */
export const OWNER_APPROVES_REFUSAL =
  "this game's turns are approved by the owner: check without prepare_submit, then show the owner submit_turn's preview";

/** The submit arguments a check prepares: the check's own game, orders and the two arguments the submit shares. */
export interface PrepareArgs {
  game_id: number | string;
  orders: unknown;
  player?: unknown;
  income?: number | undefined;
  /** The strategy note to keep once the orders are sent (warapp_submit_turn's `game_note`). */
  game_note?: string | undefined;
  /** Why the orders differ from the plan, logged once they are sent (warapp_submit_turn's `override_reason`). */
  override_reason?: string | undefined;
  /** Who chose orders that differ from the plan (warapp_submit_turn's `override_by`). */
  override_by?: 'hand' | 'agent' | undefined;
}

type Prepared = Record<string, unknown>;

const refusal = (e: unknown): Prepared => ({
  refused: e instanceof Error ? e.message : String(e),
  ...(e instanceof McpToolError && e.hint ? { hint: e.hint } : {}),
});

/** warapp_submit_turn's phase-1 answer for `args`, or `{ refused }`: never throws, never sends. */
export async function prepareSubmit(def: WriteDefinition, toolCtx: ServerContext, args: PrepareArgs): Promise<Prepared> {
  const submitArgs = def.inputSchema.safeParse({
    game_id: args.game_id,
    orders: args.orders,
    ...(args.player !== undefined ? { player: args.player } : {}),
    ...(args.income !== undefined ? { income: args.income } : {}),
    ...(args.game_note !== undefined ? { game_note: args.game_note } : {}),
    ...(args.override_reason !== undefined ? { override_reason: args.override_reason } : {}),
    ...(args.override_by !== undefined ? { override_by: args.override_by } : {}),
  });
  if (!submitArgs.success) return { refused: `These orders are not ones warapp_submit_turn takes: ${submitArgs.error.issues[0]?.message ?? 'invalid'}.` };
  // A write reads fresh: its plan runs outside the check's call scope (no shared game details).
  return outsideCallScope(async () => {
    let gate: Awaited<ReturnType<WriteDefinition['plan']>>['gate'];
    try {
      ({ gate } = await def.plan(submitArgs.data, toolCtx));
    } catch (e) {
      return refusal(e);
    }
    const phaseOne = (await confirmWrite(toolCtx, {
      ...gate,
      tool: def.name,
      confirmToken: undefined,
      args: submitArgs.data,
      env: { ...process.env, MCP_CONFIRM_ELICITATION: 'off' },
    })) as CallToolResult | undefined;
    const text = phaseOne?.content.find((c) => c.type === 'text')?.text;
    let body: Record<string, unknown> | undefined;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    } catch {
      body = undefined;
    }
    const token = body?.confirmToken;
    if (!body || phaseOne?.isError || body.status !== 'confirmation-required' || typeof token !== 'string') {
      return { refused: typeof body?.note === 'string' ? body.note : (text ?? 'No confirmation token was issued (MCP_CONFIRM_MODE).') };
    }
    // Phase 1 kept THIS check's arguments under the token; keep the submit's instead, so warapp_confirm replays it.
    const store = pendingCalls();
    const kept = store.put(token, { tool: def.name, args: submitArgs.data as Record<string, unknown>, scope: '', expiresAt: Date.parse(String(body.expiresAt)) });
    if (!kept) store.take(token);
    const { confirmTool: _tool, instruction: _instruction, ...rest } = body;
    // Not kept (the store refused it): the token is still good, but only the full-argument confirm can use it.
    return kept
      ? { ...rest, confirmTool: CONFIRM_TOOL, expectTool: def.name, approval: NOT_APPROVAL }
      : { ...rest, confirmWith: FULL_CONFIRM_ONLY, approval: NOT_PERMISSION };
  });
}
