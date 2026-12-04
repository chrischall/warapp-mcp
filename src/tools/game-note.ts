// #791 item 8: warapp_set_game_note — the model's own running strategy note per game, kept in this server's data
// (src/game-note-store.ts) and returned at the top of warapp_plan_turn and on warapp_my_games' triage rows. It writes
// only this server's own data (nothing reaches war.app or a player), so, like warapp_record_agreement, it is not
// confirm-gated. Never a planner input.
import { McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { MAX_GAME_NOTE_CHARS, noteLength, readGameNote, writeGameNote, type GameNote } from '../game-note-store.js';
import { currentTurn, gameIdArg, respond, untrustedDescription } from './common.js';
import { mintMeta } from './hints.js';
import type { LiveContext } from './live-context.js';
import { accountUnknown } from './write-kit.js';

/** What every answer carrying a note says of it. */
export const GAME_NOTE_NOTE =
  "gameNote is your own strategy note for this game (warapp_set_game_note), kept by this server: your earlier intent, " +
  'not a fact read from war.app and not a planner input. Update it when the intent changes; an empty note clears it.';

/** The note as a tool answer carries it. */
export const gameNoteView = (n: GameNote) => ({ text: n.text, updatedAt: n.updatedAt, turn: n.turn });

/**
 * The note kept for `gameId` as `playerId`, as an answer's `gameNote` (when it has text) and `ownerApproves: true` (when
 * the owner approves this game's turns); `{}` without a data dir or a note.
 */
export async function gameNoteField(
  dataDir: string | undefined,
  gameId: number,
  playerId: number,
): Promise<{ gameNote?: ReturnType<typeof gameNoteView>; ownerApproves?: true }> {
  if (!dataDir) return {};
  const n = await readGameNote(dataDir, gameId, playerId);
  return { ...(n?.text ? { gameNote: gameNoteView(n) } : {}), ...(n?.ownerApproves ? { ownerApproves: true as const } : {}) };
}

/** Whether the owner approves this game's turns himself (the flag kept with the note). Never throws. */
export async function ownerApproves(dataDir: string | undefined, gameId: number, playerId: number): Promise<boolean> {
  if (!dataDir) return false;
  return (await readGameNote(dataDir, gameId, playerId))?.ownerApproves === true;
}

export function registerGameNoteTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_set_game_note',
    {
      title: 'Keep a strategy note for a war.app game',
      _meta: mintMeta('change', ['remember my plan for this game', 'game strategy note', 'note my intent', 'clear the game note']),
      description: untrustedDescription(
        'Keep your own running strategy note for a war.app (Warzone) game — the intent a later turn should start from ' +
          '("the south written off; expand via the east", "truce with player X until turn 9; owner chose an all-out push") — ' +
          "in this server's data, for the signed-in account. warapp_plan_turn returns it at the top of every view " +
          '(`gameNote`: text, updatedAt, turn) and warapp_my_games\' triage rows show its first 80 characters, so another ' +
          'call or session starts from it instead of re-deriving it. One note per game: writing again replaces it, an empty ' +
          `note clears it. At most ${MAX_GAME_NOTE_CHARS} characters, counted as kept (after Unicode NFKC: a character that ` +
          'expands counts each of its parts); longer is refused, never cut. Control characters are stripped. A game that has ' +
          'finished is refused, and its note is dropped once warapp_my_games lists it finished. The note is never a planner ' +
          'input: it changes no plan. `owner_approves: true` marks a game whose turns the owner approves himself (kept with ' +
          'the note, shown as `ownerApproves`; warapp_check_plan then refuses `prepare_submit`); a note alone keeps it. Nothing is sent to war.app or to any player, so there is no confirmation step; it ' +
          'reads the game (GameFeed) and the signed-in account to key the note.',
      ),
      // #808: open-world, since it reads the game from GameFeed and the signed-in account; it writes only this server's data.
      annotations: toolAnnotations({ title: 'Set a war.app game note', readOnly: false, destructive: false, idempotent: true, openWorld: true }),
      inputSchema: z.object({
        game_id: gameIdArg,
        note: z
          .string()
          // A bound on the raw text only; the cap is counted as the store counts it (below).
          .max(MAX_GAME_NOTE_CHARS * 4)
          .optional()
          .describe(`The note, at most ${MAX_GAME_NOTE_CHARS} characters; replaces the one kept. Empty (or blank) clears it. Left out: the text kept stays.`),
        owner_approves: z
          .boolean()
          .optional()
          .describe("true: the owner approves this game's turns himself (warapp_check_plan refuses prepare_submit); false clears it. Left out: kept as it is."),
      }),
    },
    async ({ game_id, note, owner_approves }) => {
      if (note === undefined && owner_approves === undefined) {
        throw new McpToolError('Give `note`, `owner_approves`, or both: nothing was written.', { hint: 'An empty note clears the text; owner_approves: false clears the flag.' });
      }
      // #808: the store counts NFKC code points, so the cap is checked that way here: a note is refused, never cut.
      const length = note === undefined ? 0 : noteLength(note);
      if (length > MAX_GAME_NOTE_CHARS) {
        throw new McpToolError(
          `The note is ${length.toLocaleString('en-US')} characters as kept (after Unicode NFKC), over the cap of ${MAX_GAME_NOTE_CHARS.toLocaleString('en-US')}: nothing was written.`,
          { hint: 'Shorten it; a character that expands under NFKC (a ligature, a wide form) counts each of its parts.' },
        );
      }
      if (!ctx.dataDir) {
        throw new McpToolError('This server has no data directory, so there is nowhere to keep the note: nothing was written.', {
          hint: 'Set MCP_DATA_DIR, or run with a writable home directory.',
        });
      }
      const dir = ctx.dataDir;
      const feed = await ctx.client.getGame(game_id, { map: false });
      if (feed.state === 'Finished') {
        throw new McpToolError(`Game ${feed.id} is Finished: notes are kept only for games not yet over, so nothing was written.`, {
          hint: 'Keep notes for games still being played (or picked, or waiting for players).',
        });
      }
      const token = await ctx.myInviteToken();
      if (token === undefined) throw accountUnknown(ctx, 'nothing was written');
      const me = feed.players.find((p) => p.id === token);
      if (!me) {
        throw new McpToolError(`The signed-in account is not a player in game ${feed.id}: nothing was written.`, {
          hint: 'Keep notes for your own games (warapp_my_games lists them).',
        });
      }
      const turn = currentTurn(feed);
      const status = await writeGameNote(dir, feed.id, me.id, {
        ...(note !== undefined ? { text: note } : {}),
        ...(owner_approves !== undefined ? { ownerApproves: owner_approves } : {}),
        turn,
      });
      if (status === 'failed') {
        throw new McpToolError(`The note for game ${feed.id} could not be written to this server's data directory: nothing changed.`, {
          hint: 'Check that the data directory (game-notes/) is writable, then try again.',
        });
      }
      const kept = status === 'written' ? await gameNoteField(dir, feed.id, me.id) : {};
      return respond(undefined, ['compact'], () => ({
        game: { id: feed.id, turn },
        player: { id: me.id },
        status,
        ...kept,
        written: "Kept in this server's data only (game-notes/); nothing was sent to war.app or to any player.",
        ...(kept.gameNote ? { gameNoteNote: GAME_NOTE_NOTE } : {}),
      }));
    },
  );
}
