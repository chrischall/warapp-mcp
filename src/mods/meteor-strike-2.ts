import { defineMod, MOD_PLUGIN_API_VERSION } from '../mod-sdk.js';

/**
 * #860, read 2026-12-04 from the published source JustMe003/WarzoneMods, folder `Meteor Strike Plus` (its
 * ModDescription says "Meteor Strike 2"; that the mod running as 677 is that source is UNVERIFIED). Its only turn
 * hook is `Server_AdvanceTurn_End`, after every order of the turn: aliens move, then meteors land. Storms are the
 * host's settings (`Mod.Settings`: normal storms each turn or in a window with a chance, "doomsday" storms on fixed or
 * random turns; meteor counts and damage, alien options), shown with the mod in warapp_get_game and the plan. Its
 * public data keeps only which storms fired last; rolled doomsday turns are private. Data only: the planner models
 * none of it (owner, 2026-12-04: no code path branches on a mod id).
 */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 677,
  name: 'Meteor Strike 2',
  turnRules: true,
  short: 'after every order, aliens move and meteors hit random territories (mine too); the plan does not model them',
  note:
    'This game runs Meteor Strike 2 (mod 677): at the end of each turn, after every order, aliens move and then meteors ' +
    'hit random territories (any owner, mine included; each at most once a turn unless the host allows repeats), taking ' +
    'armies first. A territory turns neutral only when the damage is more than its armies plus its special units\' ' +
    'health; at damage equal to that or less it stays its owner\'s with what is left (0 at exactly equal). Optional ' +
    'neutral alien units spawn where a meteor hit a neutral territory or just made one neutral. Each turn end an alien ' +
    'picks a random neighbour: a neutral one it moves into (merging with an alien there); a player\'s one it hits for ' +
    'its health, taking no damage itself, and moves in only when that clears it (which turns it neutral). A meteor\'s ' +
    'damage goes to the armies first: an alien is destroyed only when the damage left after the armies is at least its ' +
    'health (a smaller remainder leaves it whole), and otherwise it loses health only when a player attacks it. An ' +
    'alien merges (adds its health) only with an alien that has already arrived or spawned on that territory this turn; ' +
    'one that has not moved yet does not merge, so two can briefly share a territory. How many meteors fall, how often and their damage are the host\'s ' +
    'settings: see this mod\'s settings in this output. The plan does not model the meteors or aliens — size garrisons ' +
    'on what you cannot lose above the damage. Read from its published source ' +
    '(Meteor Strike Plus); that mod 677 runs that source is unverified.',
});
