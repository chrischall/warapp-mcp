// #790: a game's private-messaging setting, said the same way wherever a private message is drafted or advised.
//
// GameFeed's `PrivateMessaging` (`settings.privateMessaging`): when false, war.app refuses a private message (error
// 202) and warapp_send_chat refuses `to` before sending, so a private draft offered there is one the owner may approve
// and that can never go out. Every view that drafts or advises a message reads the setting through
// `privateMessagingOf`, and when it is off says so with the one line below (`PRIVATE_MESSAGING_OFF`) and offers no
// private draft. Not read (`null`: the feed did not say, #808): the views still draft, but say the setting was not read
// (`PRIVATE_MESSAGING_UNREAD`) and mark each private draft `privateMessaging: 'unknown'`. Absent (`undefined`: the
// caller passed nothing) keeps the views as before. Pure.

/** The one line every view gives when a game turns private messages off. */
export const PRIVATE_MESSAGING_OFF =
  'Private messages are off in this game: only public chat reaches them, and every player reads it.';

/** #808: the one line every view gives when the game's private-messaging setting was not read. */
export const PRIVATE_MESSAGING_UNREAD =
  'Whether this game allows private messages was not read: a private draft may be refused (war.app refuses it when they are off).';

/** Why a coalition against the leader gets no draft when private messages are off. */
export const NO_PUBLIC_COALITION_DRAFT =
  'An alliance against the leader posted publicly is read by the leader, so no draft fits.';

/** A truce between two players may still be proposed in public chat: what to say beside a `propose` verdict. */
export const PUBLIC_TRUCE_ONLY = 'A proposal can go only to public chat, where every player reads it, the leader included.';

/** The game's private-messaging setting: `true`/`false` as the feed says, `null` when it did not say. */
export function privateMessagingOf(game: { settings?: { privateMessaging?: boolean } | undefined } | undefined): boolean | null {
  const v = game?.settings?.privateMessaging;
  return typeof v === 'boolean' ? v : null;
}

/** A truce verdict's reasons, with {@link PUBLIC_TRUCE_ONLY} added when private messages are off and it is not `no`. */
export function withPublicTruceOnly(setting: boolean | null | undefined, verdict: string, reasons: readonly string[]): string[] {
  return setting === false && verdict !== 'no' ? [...reasons, PUBLIC_TRUCE_ONLY] : [...reasons];
}

/**
 * `{ privateMessaging: false, messagingNote }` when the game turns private messages off; `{ privateMessaging: 'unknown',
 * messagingNote }` when the setting was not read (`null`, #808); `{}` when on or not passed.
 */
export function privateMessagingFields(setting: boolean | null | undefined): { privateMessaging?: false | 'unknown'; messagingNote?: string } {
  if (setting === false) return { privateMessaging: false, messagingNote: PRIVATE_MESSAGING_OFF };
  if (setting === null) return { privateMessaging: 'unknown', messagingNote: PRIVATE_MESSAGING_UNREAD };
  return {};
}
