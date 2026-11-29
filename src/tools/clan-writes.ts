// The clan writes (#639), each confirm-gated: warapp_answer_clan_invite (AcceptClanInvite 216 / RejectClanInvite
// 217), warapp_join_open_clan (JoinOpenClan 227) and warapp_leave_clan (RemoveFromClan 219 with my own id: the
// client's Leave button). Read from the 6.09 client bundle, UNVERIFIED live (docs/WEB-PROTOCOL.md, "Clans").
//
// Each plan reads the clan's page (GetClan) and the signed-in account, and refuses what the client would not offer:
// an invite I do not hold, a clan I am already in, a closed clan, leaving a clan I am not in. The preview names the
// clan and the account by id (the clan's name goes delimited in a labelled field). Joining or accepting moves the
// account out of any clan it is in (the client warns so). The outcome is read back from the clan's page: my id among
// its members (accepted, joined), off its invited list (declined), off its members (left) → `confirmed`; else
// `unconfirmed`; no answer is `unknown`, never resent. No text reaches another player: not a chat send.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ClanDetail } from '../clans.js';
import { Method, writeClanIdParams, writeRemoveFromClanParams } from '../protocol/methods.js';
import { CLANS_UNVERIFIED, fetchClan, myClanStanding } from './clans.js';
import { shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';
import { defineGatedWrite, refuse, requireMe, sendAndVerify, worded } from './write-kit.js';

/** The clan refusals the client handles, worded from the client's own messages (read from the bundle, UNVERIFIED live). */
const CLAN_ERRORS: Readonly<Record<number, string>> = {
  440: 'The invite to this clan was revoked, so war.app refused: you did not join.',
  688: 'This clan is full (50 members), so war.app refused: you did not join.',
  690: 'This clan is now full or no longer open, so war.app refused: you did not join.',
  227: "The clan's creator has blocked you, so war.app refused: you did not join.",
  442: "You are the clan's only manager, so war.app will not let you leave (the clan would be left with none): promote another member to manager first.",
};

const clanIdArg = z.number().int().positive().describe('The clan id (the number after ID= in war.app/Clans/?ID=<n>).');

interface ClanWriteState {
  clanId: number;
  me: number;
  inGameId: number;
}

// Idempotent in effect: a repeat finds the change made and is refused before anything is sent.
const annotations = (title: string, destructive: boolean) =>
  toolAnnotations({ title, readOnly: false, destructive, idempotent: true, openWorld: true });

/** The clan's page and where I stand in it, refused when the account or the clan cannot be read. */
async function clanAndMe(ctx: LiveContext, clanId: number) {
  const me = await requireMe(ctx);
  const clan = await fetchClan(ctx, clanId);
  if (clan === null) refuse(`war.app has no clan ${clanId}, so nothing was sent.`, 'Check the id with warapp_list_clans.');
  const standing = myClanStanding(clan, me);
  if (standing.inGameId === null) refuse('The signed-in account id is not a war.app player id, so nothing was sent.', 'Check warapp_session_status.');
  return { me, clan, standing: { ...standing, inGameId: standing.inGameId } };
}

const shownClan = (clan: ClanDetail) => ({ id: clan.clanId, name: clan.name === null ? null : untrustedText(clan.name), members: clan.members.length });

/** The read-back: the clan's page again, judged by `done`. */
function readBack(ctx: LiveContext, s: ClanWriteState, done: (clan: ClanDetail | null) => boolean, ok: string, notYet: string) {
  const base = { clan: { id: s.clanId }, account: s.me };
  return {
    unanswered: (failure: string) => ({
      status: 'unknown' as const,
      outcome: 'unknown' as const,
      ...base,
      warning: `war.app did not confirm it (${failure}), so it may have gone through. Read the clan with warapp_get_clan before trying again.`,
    }),
    readBack: () => fetchClan(ctx, s.clanId),
    unreadable: (failure: string) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: `It was sent, but the clan could not be read back (${failure}).` }),
    classify: (after: ClanDetail | null) =>
      done(after)
        ? { status: ok, outcome: 'confirmed' as const, ...base }
        : { status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: notYet },
  };
}

const isMember = (clan: ClanDetail | null, id: number) => clan?.members.some((m) => m.playerId === id) === true;

export function registerClanWriteTools(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    { title: 'Accept or decline a war.app clan invite', _meta: mintMeta('change', ['accept clan invite', 'decline clan invite', 'join clan']) },
    {
      name: 'warapp_answer_clan_invite',
      description:
        "Accept (`accept: true`) or decline (`accept: false`) the signed-in account's invite to a war.app (Warzone) clan " +
        "(war.app's AcceptClanInvite / RejectClanInvite, by the clan's id). Refuses when the clan's page (warapp_get_clan) " +
        'shows no invite for you, or you are already a member. Accepting moves you out of any clan you are in. war.app ' +
        "refuses a revoked invite (said plainly) and a full clan. Read back from the clan's page: `accepted` (you are a " +
        'member) or `declined` (the invite is gone), both `confirmed`; else `unconfirmed`; no answer is `unknown` — never ' +
        `resend blindly. ${CLANS_UNVERIFIED} ${BRIDGE_NOTE} ${CONFIRM_INJECTION_RULE}`,
      annotations: annotations('Answer a war.app clan invite', false),
      inputSchema: z.object({
        clan_id: clanIdArg,
        accept: z.boolean().describe('true to join the clan, false to decline the invite.'),
      }),
      async plan({ clan_id, accept }) {
        const { me, clan, standing } = await clanAndMe(ctx, clan_id);
        if (standing.member) refuse(`You are already a member of clan ${clan_id}, so nothing was sent.`, 'Read the clan with warapp_get_clan.');
        if (!standing.invited) refuse(`Clan ${clan_id} shows no invite for you, so nothing was sent.`, 'The invite may have been revoked; read the clan with warapp_get_clan.');
        const verb = accept ? 'Accept' : 'Decline';
        return {
          gate: {
            action: accept ? 'warapp.accept_clan_invite' : 'warapp.reject_clan_invite',
            summary: `${verb} the invite to war.app clan ${clan_id}`,
            account: writeAccount(me),
            target: `clan:${clan_id}`,
            payload: { method: accept ? 'AcceptClanInvite' : 'RejectClanInvite', clanId: clan_id },
            willSend: { clan: clan_id, accept },
            preview: {
              warning: accept
                ? `This joins clan ${clan_id} as account ${me}; it moves you out of any clan you are in now.`
                : `This declines account ${me}'s invite to clan ${clan_id}; only the clan can invite you again.`,
              account: shownAccount(undefined, me),
              clan: shownClan(clan),
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { clanId: clan_id, me, inGameId: standing.inGameId, accept } satisfies ClanWriteState & { accept: boolean },
        };
      },
      async execute(s: ClanWriteState & { accept: boolean }) {
        await requireApprovedAccount(ctx, writeAccount(s.me));
        const back = s.accept
          ? readBack(ctx, s, (c) => isMember(c, s.inGameId), 'accepted', 'The clan does not list you as a member yet.')
          : readBack(ctx, s, (c) => c !== null && !c.invited.includes(s.inGameId), 'declined', 'The clan still lists your invite.');
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call(s.accept ? 'AcceptClanInvite' : 'RejectClanInvite', s.accept ? Method.AcceptClanInvite : Method.RejectClanInvite, (w) =>
              writeClanIdParams(w, s.clanId),
            );
          },
          // The client takes a revoked invite (440) as declined already: read back, not refused.
          refused: (e) => (!s.accept && e.code === 440 ? 'ignore' : worded(CLAN_ERRORS)(e)),
          ...back,
        });
      },
    },
  );

  defineGatedWrite(
    server,
    { title: 'Join an open war.app clan', _meta: mintMeta('change', ['join open clan', 'join a clan']) },
    {
      name: 'warapp_join_open_clan',
      description:
        "Join a war.app (Warzone) clan that is open to anyone (war.app's JoinOpenClan; warapp_list_clans with " +
        '`open: true` lists them). Refuses a clan whose page shows it closed, or one you are already in. Joining moves you ' +
        "out of any clan you are in. war.app refuses a full or closed clan and one whose creator has blocked you (said " +
        "plainly). Read back from the clan's page: `joined` (`confirmed`) once you are a member; else `unconfirmed`; no " +
        `answer is \`unknown\` — never resend blindly. ${CLANS_UNVERIFIED} ${BRIDGE_NOTE} ${CONFIRM_INJECTION_RULE}`,
      annotations: annotations('Join an open war.app clan', false),
      inputSchema: z.object({ clan_id: clanIdArg }),
      async plan({ clan_id }) {
        const { me, clan, standing } = await clanAndMe(ctx, clan_id);
        if (standing.member) refuse(`You are already a member of clan ${clan_id}, so nothing was sent.`, 'Read the clan with warapp_get_clan.');
        if (clan.openUntil === null) {
          refuse(
            `Clan ${clan_id} is not open to join, so nothing was sent.`,
            standing.invited ? 'It has invited you: answer with warapp_answer_clan_invite.' : 'A closed clan takes members by invite only.',
          );
        }
        return {
          gate: {
            action: 'warapp.join_open_clan',
            summary: `Join war.app clan ${clan_id}`,
            account: writeAccount(me),
            target: `clan:${clan_id}`,
            payload: { method: 'JoinOpenClan', clanId: clan_id },
            willSend: { clan: clan_id },
            preview: {
              warning: `This joins clan ${clan_id} as account ${me}; it moves you out of any clan you are in now.`,
              account: shownAccount(undefined, me),
              clan: { ...shownClan(clan), openUntil: clan.openUntil },
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { clanId: clan_id, me, inGameId: standing.inGameId } satisfies ClanWriteState,
        };
      },
      async execute(s: ClanWriteState) {
        await requireApprovedAccount(ctx, writeAccount(s.me));
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('JoinOpenClan', Method.JoinOpenClan, (w) => writeClanIdParams(w, s.clanId));
          },
          refused: worded(CLAN_ERRORS),
          ...readBack(ctx, s, (c) => isMember(c, s.inGameId), 'joined', 'The clan does not list you as a member yet.'),
        });
      },
    },
  );

  defineGatedWrite(
    server,
    { title: 'Leave a war.app clan', _meta: mintMeta('change', ['leave clan', 'quit clan']) },
    {
      name: 'warapp_leave_clan',
      description:
        "Leave the war.app (Warzone) clan the signed-in account is in (war.app's RemoveFromClan with your own id: the " +
        "clan page's Leave button). Destructive: only the clan (or, for an open clan, joining again) can take you back, " +
        "and any title or manager role is lost. Refuses when the clan's page does not list you. war.app refuses its only " +
        "manager (said plainly). Read back from the clan's page: `left` (`confirmed`) once you are not a member; else " +
        `\`unconfirmed\`; no answer is \`unknown\` — never resend blindly. ${CLANS_UNVERIFIED} ${BRIDGE_NOTE} ${CONFIRM_INJECTION_RULE}`,
      annotations: annotations('Leave a war.app clan', true),
      inputSchema: z.object({ clan_id: clanIdArg }),
      async plan({ clan_id }) {
        const { me, clan, standing } = await clanAndMe(ctx, clan_id);
        if (!standing.member) refuse(`Clan ${clan_id} does not list you as a member, so nothing was sent.`, 'Read the clan with warapp_get_clan.');
        const soleManager = standing.manager && clan.managers.length === 1;
        return {
          gate: {
            action: 'warapp.leave_clan',
            summary: `Leave war.app clan ${clan_id}`,
            account: writeAccount(me),
            target: `clan:${clan_id}`,
            payload: { method: 'RemoveFromClan', clanId: clan_id, playerId: standing.inGameId },
            willSend: { clan: clan_id, player: standing.inGameId },
            preview: {
              warning: `This takes account ${me} out of clan ${clan_id}. Only the clan can take you back (or you rejoin, if it is open).`,
              account: shownAccount(undefined, me),
              clan: shownClan(clan),
              ...(standing.manager ? { manager: true } : {}),
              ...(soleManager ? { soleManagerNote: 'You are its only manager: war.app refuses to let the only manager leave.' } : {}),
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { clanId: clan_id, me, inGameId: standing.inGameId } satisfies ClanWriteState,
        };
      },
      async execute(s: ClanWriteState) {
        await requireApprovedAccount(ctx, writeAccount(s.me));
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('RemoveFromClan', Method.RemoveFromClan, (w) => writeRemoveFromClanParams(w, s.inGameId));
          },
          // 443 is the client's "not in the clan": already left, so read back rather than refuse.
          refused: (e) => (e.code === 443 ? 'ignore' : worded(CLAN_ERRORS)(e)),
          ...readBack(ctx, s, (c) => !isMember(c, s.inGameId), 'left', 'The clan still lists you as a member.'),
        });
      },
    },
  );
}
