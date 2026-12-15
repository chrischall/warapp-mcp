import { defineMod, MOD_PLUGIN_API_VERSION } from '../mod-sdk.js';

/** Read 2026-12-15 from its published source (hangfire, `ReadGameSettings`); that mod 631 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 631,
  name: 'Read Game Settings',
  turnRules: false,
  short: "shows the host's message about the game's settings; it changes no rule",
  note:
    "This game runs Read Game Settings (mod 631): it only shows each player the host's message (`Message` in the settings " +
    'here) when they open the game. It changes no rule; the message may hold house rules the host expects you to follow.',
});
