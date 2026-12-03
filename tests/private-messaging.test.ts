// #790: the game's private-messaging setting, said one way wherever a private message is drafted or advised.
import { describe, expect, it } from 'vitest';
import {
  PRIVATE_MESSAGING_OFF,
  PRIVATE_MESSAGING_UNREAD,
  PUBLIC_TRUCE_ONLY,
  privateMessagingOf,
  privateMessagingFields,
  withPublicTruceOnly,
} from '../src/private-messaging.js';

describe('privateMessagingOf (#790)', () => {
  it('reads the setting, null when the feed did not say', () => {
    expect(privateMessagingOf({ settings: { privateMessaging: false } })).toBe(false);
    expect(privateMessagingOf({ settings: { privateMessaging: true } })).toBe(true);
    expect(privateMessagingOf({ settings: {} })).toBeNull();
    expect(privateMessagingOf({})).toBeNull();
    expect(privateMessagingOf(undefined)).toBeNull();
  });

  it('adds the public-only line to a truce verdict worth proposing, only when off', () => {
    expect(withPublicTruceOnly(false, 'propose', ['a'])).toEqual(['a', PUBLIC_TRUCE_ONLY]);
    expect(withPublicTruceOnly(false, 'accept-if-offered', [])).toEqual([PUBLIC_TRUCE_ONLY]);
    expect(withPublicTruceOnly(false, 'no', ['a'])).toEqual(['a']);
    expect(withPublicTruceOnly(true, 'propose', ['a'])).toEqual(['a']);
    expect(withPublicTruceOnly(null, 'propose', ['a'])).toEqual(['a']);
  });

  it('gives the structured field and the one line when off, and says when the setting was not read (#808)', () => {
    expect(privateMessagingFields(false)).toEqual({ privateMessaging: false, messagingNote: PRIVATE_MESSAGING_OFF });
    expect(privateMessagingFields(true)).toEqual({});
    expect(privateMessagingFields(undefined)).toEqual({});
    expect(privateMessagingFields(null)).toEqual({ privateMessaging: 'unknown', messagingNote: PRIVATE_MESSAGING_UNREAD });
    expect(PRIVATE_MESSAGING_UNREAD).toMatch(/not read/);
    expect(PRIVATE_MESSAGING_UNREAD.split('\n')).toHaveLength(1);
    expect(PRIVATE_MESSAGING_OFF).toMatch(/private messages are off in this game: only public chat reaches them, and every player reads it/i);
  });
});
