// #790: the game's private-messaging setting, said one way wherever a private message is drafted or advised.
import { describe, expect, it } from 'vitest';
import {
  PRIVATE_MESSAGING_OFF,
  PUBLIC_TRUCE_ONLY,
  privateMessagingOf,
  privateMessagingOffFields,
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

  it('gives the structured field and the one line only when off', () => {
    expect(privateMessagingOffFields(false)).toEqual({ privateMessaging: false, messagingNote: PRIVATE_MESSAGING_OFF });
    expect(privateMessagingOffFields(true)).toEqual({});
    expect(privateMessagingOffFields(null)).toEqual({});
    expect(PRIVATE_MESSAGING_OFF).toMatch(/private messages are off in this game: only public chat reaches them, and every player reads it/i);
  });
});
