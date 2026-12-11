// warapp_boot_player (#632): boot a player who has run past the game's direct-boot time with the web
// client's BootPlayer (72), gated on the user's confirmation. The encoder is read from the client bundle
// and golden-pinned, UNVERIFIED live (docs/WEB-PROTOCOL.md "Booting a player").
//
// The plan refuses until the boot time has passed: GameFeed's `DirectBoot` minutes against how long the
// turn has run (`lastTurnTime`, read as the turn's start — UNVERIFIED — as `leavers` reads it). The client
// adds the player's banked boot time, and a vacation can hold it off; GameFeed carries neither per player,
// so war.app may still refuse (error 38), which changes nothing. A player who has committed, an AI, a
// player out of the game and my own seat are refused too. The outcome is read back from GameFeed.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { inGameOf } from '../live.js';
import { leavers, parseFeedTime } from '../normalize.js';
import { Method, writeBootPlayerParams } from '../protocol/methods.js';
import { gameIdArg, isoAfter, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { gameInPlay } from './end-game-common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { resolvePlayer } from './resolve.js';
import { noBrowserNote } from './session.js';
import { defineGatedWrite, refuse, sendAndVerify, worded } from './write-kit.js';
import { readDetailsSeats } from './surrender-pending.js';

/** A boot time this long or longer is the game having none (GameFeed may send the TimeSpan maximum). */
export { NO_BOOT_MINUTES } from './leaver-clocks.js';
import { leaverClocks, NO_BOOT_MINUTES } from './leaver-clocks.js';

/** The client's message for 445: the player was booted and turned into an AI — a boot, read back as one. */
const BOOTED_INTO_AI = 445;

/** The BootPlayer refusals, worded from the client's own messages (read from the bundle, UNVERIFIED live). */
const BOOT_ERRORS: Readonly<Record<number, string>> = {
  4: 'Cannot boot because the game is over.',
  7: 'Cannot boot because either you or that player are no longer active in the game.',
  230: 'Cannot boot because you are no longer active in the game.',
  38: 'This player cannot be booted yet (its banked time or a vacation may still hold it, or the turn just advanced).',
  39: 'This player just took their turn, so they cannot be booted.',
};

interface BootState {
  gameId: number;
  me: number;
  player: number;
  inGameId: number;
}

/** Why the boot is not open yet, or `undefined` when the direct-boot time has passed (as GameFeed reads it). */
export function directBootBlock(directBootMinutes: number | undefined, leftMinutes: number | undefined): string | undefined {
  if (directBootMinutes === undefined) return 'the game\'s DirectBoot setting could not be read';
  if (!(directBootMinutes > 0) || directBootMinutes >= NO_BOOT_MINUTES) return 'direct booting is off in this game';
  if (leftMinutes === undefined) return 'how long this turn has run could not be read (no lastTurnTime)';
  if (leftMinutes > 0) return `the direct-boot time has not passed: ${leftMinutes} minute(s) to go`;
  return undefined;
}

export function registerBootPlayerTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Boot a stalled player from a war.app game',
      _meta: mintMeta('change', ['boot player', 'kick stalled player warzone', 'boot slow player']),
    },
    {
      name: 'warapp_boot_player',
      description:
        'Boot a player who has run past the game\'s direct-boot time in a war.app (Warzone) game, as the signed-in account ' +
        "(the client's Boot button): they are kicked out of the game at once and their seat becomes an AI or neutral land " +
        '(the game\'s BootedPlayersTurnIntoAIs). Refused until the boot time has passed — the player\'s own turn start plus ' +
        'the DirectBoot minutes and its banked time, read from the game details as the client\'s Clock dialog (`basis: clock`, ' +
        'unverified live), else GameFeed\'s lastTurnTime with the bank not counted (`basis: lastTurnTime`, `clockUnread`) — and ' +
        'for a player who has committed, an AI, a player out of the game, yourself, finished games and games you are not playing. ' +
        'Vacations can still hold a boot off and are not read, so war.app may refuse (nothing changes). ' +
        'warapp_get_game says when a player can be booted (`leavers`, `canBootNow`). The outcome is read back from GameFeed ' +
        '(`booted`; `unconfirmed`, `unknown`). The encoding is read from the client bundle, UNVERIFIED live.' +
        `${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Boot a stalled player from a war.app game',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: z.union([z.number(), z.string()]).describe('The player to boot, by name or GameFeed id.'),
      }),
      async plan({ game_id, player }) {
        const { gameId, me, game, seat } = await gameInPlay(ctx, game_id, 'a boot', { picking: false });
        const target = resolvePlayer(game.players, player);
        const who = `player ${target.id}`;
        if (target.id === me) refuse('You cannot boot yourself; nothing was sent.', 'Name another player.');
        if ((target.state ?? 'Playing') !== 'Playing') refuse(`${who} is no longer playing in game ${gameId} (state: ${target.state}); nothing was sent.`, 'Check warapp_get_game.');
        if (target.isAI || target.humanTurnedIntoAI) refuse(`${who} is played by an AI in game ${gameId}, so there is no one to boot; nothing was sent.`, 'Check warapp_get_game.');
        if (target.hasCommittedOrders) refuse(`${who} has committed this turn in game ${gameId}, so it cannot be booted; nothing was sent.`, 'Check warapp_get_game.');
        const inGameId = inGameOf(target);
        if (inGameId === undefined) refuse(`${who}'s in-game id could not be read, so nothing was sent.`, 'Check warapp_get_game.');
        const now = Date.now();
        const rules = game.endRules ?? {};
        // #1011: Bob's own clock (turn start + boot + bank) from the game details, as warapp_get_game's leavers; else lastTurnTime.
        const clocks = await leaverClocks(game, (g) => readDetailsSeats(ctx, g.id));
        const entry = leavers(game, now, clocks.clockOf ? { clockOf: clocks.clockOf } : {}).players.find((l) => l.playerId === target.id);
        const clock = entry?.clock;
        const block = directBootBlock(rules.directBootMinutes, entry?.directBootInMinutes);
        if (block) refuse(`${who} cannot be booted from game ${gameId} yet: ${block}. Nothing was sent.`, 'warapp_get_game shows each player\'s time to a boot (`leavers`).');
        const becomes = rules.bootedTurnIntoAI === undefined ? null : rules.bootedTurnIntoAI ? 'AI' : 'neutral';
        const start = parseFeedTime(game.lastTurnTime);
        return {
          gate: {
            action: 'warapp.boot_player',
            summary: `Boot ${who} from war.app game ${gameId}`,
            account: writeAccount(me),
            target: gameId,
            payload: { method: 'BootPlayer', gameId, playerId: inGameId },
            willSend: { game: gameId, player: target.id, inGameId },
            preview: {
              warning:
                `This BOOTS ${who} from game ${gameId}: they are kicked out at once and cannot take this seat back as themselves; ` +
                `their seat becomes ${becomes === 'AI' ? 'an AI' : becomes === 'neutral' ? 'neutral land' : 'an AI or neutral land (the setting was not read)'}.`,
              account: shownAccount(seat.name, me),
              game: { id: gameId, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
              player: { player: target.id, inGameId, name: untrustedText(target.name) },
              // Absolute times only: the preview is hashed into the confirmation, and minutes counted from the
              // clock (the wait so far) would change it within a minute, refusing the confirm as DRAFT_CHANGED.
              // #1011: from the player's own clock when the details read (`basis: clock`, the bank counted), else lastTurnTime.
              basis: clock ? 'clock' : 'lastTurnTime',
              turnStartedAt: clock ? clock.turnStartedAt : isoAfter(start, 0),
              directBootMinutes: rules.directBootMinutes ?? null,
              ...(clock ? { bankMinutes: clock.bankMinutes } : {}),
              directBootAt: clock?.directBootAt ?? isoAfter(start, rules.directBootMinutes),
              ...(clocks.unread ? { clockUnread: clocks.unread } : {}),
              becomes,
              unverified: clock
                ? "BootPlayer is read from the client bundle and not yet verified live. The boot is the player's own turn start plus the " +
                  "direct-boot time and its banked time, read from the game details as the client's Clock dialog (UNVERIFIED live); " +
                  'vacations are not counted, so war.app may still refuse. The outcome is read back from GameFeed.'
                : 'BootPlayer is read from the client bundle and not yet verified live. The wait is read from lastTurnTime (unverified as the ' +
                  "turn's start); banked boot time and vacations are not counted, so war.app may still refuse. The outcome is read back from GameFeed.",
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { gameId, me, player: target.id, inGameId } satisfies BootState,
        };
      },
      async execute({ gameId, me, player, inGameId }: BootState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const game = { id: gameId };
        const who = { player, inGameId };
        const words = worded(BOOT_ERRORS);
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('BootPlayer', Method.BootPlayer, (w) => writeBootPlayerParams(w, { gameId, playerId: inGameId }));
          },
          // 445: the client's "This player was just booted and turned into an AI": a boot, read back as one.
          refused: (e) => (e.code === BOOTED_INTO_AI ? 'ignore' : words(e)),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            game,
            ...who,
            warning: `war.app did not confirm the boot (${failure}), so it may already have gone through. Check warapp_get_game before doing anything else.`,
          }),
          readBack: () => ctx.client.getGame(gameId, { map: false }),
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            game,
            ...who,
            warning: `war.app took the request, but GameFeed could not be read back (${failure}). Check warapp_get_game.`,
          }),
          classify: (after) => {
            const theirs = after.players.find((p) => p.id === player);
            const state = { theirState: theirs?.state ?? null, gameState: after.state };
            if (theirs?.state === 'Booted' || theirs?.humanTurnedIntoAI === true) {
              return { status: 'booted' as const, outcome: 'confirmed' as const, game, ...who, ...state };
            }
            return {
              status: 'unconfirmed' as const,
              outcome: 'unconfirmed' as const,
              game,
              ...who,
              ...state,
              warning: 'war.app took the request, but GameFeed does not show the player booted yet. Check warapp_get_game shortly; do not send it again blindly.',
            };
          },
        });
      },
    },
  );
}
