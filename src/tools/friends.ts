// warapp_get_friends (#641): the signed-in account's friends (war.app's GetFriends, method 0) and the
// players it has blocked (the block list in the startup parameters of a war.app page). Read-only; read
// from the client bundle, UNVERIFIED live (docs/WEB-PROTOCOL.md, Friends and blocks).
//
// Ids and names only: the parser's allowlist (src/friends.ts) drops every other field a friend's
// record carries (clan, last online, level, games together, …). The block list holds ids only.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { readBlockedIds, readFriends } from '../friends.js';
import { Method } from '../protocol/methods.js';
import { readAnnotations, respond, untrustedDescription, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { failureText, type LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';

/** The page whose startup parameters carry the block list (it runs the client, as the bundle discovery's does). */
export const BLOCK_LIST_PAGE = 'https://war.app/MultiPlayer';

/** Every answer says so: nothing here has been checked against a real reply. */
export const FRIENDS_UNVERIFIED =
  "Read from war.app's client code, UNVERIFIED live: the friends list (GetFriends) and the block list (the page's " +
  'startup parameters) have not been checked against a real reply yet.';

export function registerFriendsTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_get_friends',
    {
      title: 'List my war.app friends and blocked players',
      description: untrustedDescription(
        "Your war.app (Warzone) friends list (war.app's GetFriends) and the players you have blocked. Each friend is " +
          '`playerId` (war.app\'s player id: the in-game id, a GameFeed id without its check digits) and `name` (delimited); ' +
          'nothing else about them is read out. `blocked` is the blocked players\' ids (`playerIds`; war.app keeps no names ' +
          'with them), read from the startup parameters of a war.app page; `null`, with `blockedNote`, when that page ' +
          `could not be read as your signed-in account's. ${BRIDGE_NOTE} Read-only. ${FRIENDS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['my friends', 'war.app friends list', 'who did i block', 'block list']),
      annotations: readAnnotations('List war.app friends and blocked players'),
      inputSchema: z.object({}),
    },
    async () => {
      const env = await ctx.rpc.call('GetFriends', Method.GetFriends);
      const friends = readFriends(await ctx.bundle(), env.body).map((f) => ({
        playerId: f.playerId,
        name: f.name === null ? null : untrustedText(f.name),
      }));
      let blocked: { playerIds: number[]; count: number } | null = null;
      let blockedNote: string | undefined;
      try {
        const ids = readBlockedIds(await ctx.fetchPage(BLOCK_LIST_PAGE), await ctx.bundle());
        if (ids) blocked = { playerIds: ids, count: ids.length };
        else blockedNote = 'The block list could not be read: the war.app page carried no startup parameters of a signed-in account.';
      } catch (e) {
        blockedNote = `The block list could not be read (${failureText(e)}).`;
      }
      return respond(undefined, ['compact'], () => ({
        friends,
        count: friends.length,
        blocked,
        ...(blockedNote ? { blockedNote } : {}),
        unverified: FRIENDS_UNVERIFIED,
      }));
    },
  );
}
