import { defineMod, MOD_PLUGIN_API_VERSION } from '../mod-sdk.js';

/** Read 2026-12-15 from the published source JustMe003/WarzoneMods, folder `WhereAmI`; that mod 683 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 683,
  name: 'Where Am I?',
  turnRules: false,
  short: 'a window in the web client that finds territories on the map; it changes no rule',
  note: 'This game runs Where Am I? (mod 683): a window in the web client that helps find a territory on the map. It changes no rule.',
});
