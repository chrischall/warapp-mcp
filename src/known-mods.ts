// War.app mods whose published source has been read, and what each changes (#165's mods warning made
// mod-aware). A mod listed here with `turnRules: false` changes no rule the planner models while turns are
// played, so a plan in a game running only such mods does not say its rules may not hold. Every other mod
// id keeps the general warning; a listed mod with `turnRules: true` keeps it too, and its note says what changes
// (#860). Entries are data only: how to add one is in src/tools/CLAUDE.md ("Adding a mod"). Pure.

/** The Local Deployment Helper mod's id (game 45736172's settings: `Mods[].ModID` "336"). */
export const LOCAL_DEPLOYMENT_HELPER = 336;
/** Meteor Strike 2's id (#860: a game of the owner's settings, `Mods[].ModID` "677"). */
export const METEOR_STRIKE_2 = 677;

export interface KnownMod {
  id: number;
  name: string;
  /** Whether it changes a rule while turns are played (combat, income, orders, cards). */
  turnRules: boolean;
  /** What it does, in our words, for a plan's warnings. */
  note: string;
  /** The note in one short clause, for warapp_plan_turn's default answer (`mods`). */
  short: string;
}

/**
 * Read 2026-11-23 from the published source (JustMe003/WarzoneMods, `Local_Deployment_Helper` and
 * `LDHelper2`, ModVersion 3.0): it has no server turn hook (no `Server_AdvanceTurn_*`), only
 * `Server_Created` (at game creation: turns Local Deployment on, optionally "attack by percentage", and —
 * its default "bonus overrider" — sets to 0 every bonus on a territory that is in more than one non-zero
 * bonus except the one with fewest territories, so Local Deployment's pools never overlap; those values
 * reach us as the game's `OverriddenBonuses`, which the model applies), `Server_GameCustomMessage` (saves a
 * player's helper inputs) and web-client hooks: at a new turn, with the order list empty, its default
 * `AutoDeploy` adds last turn's orders and updated deploys to the client's list (only in the web client; a
 * `warapp_submit_turn` send replaces the whole list), and a marker custom order `[LDH_V3]` it removes again
 * before a commit.
 */
const MODS: KnownMod[] = [
  {
    id: LOCAL_DEPLOYMENT_HELPER,
    name: 'Local Deployment Helper',
    turnRules: false,
    short: 'no turn rule changes; overlapping bonuses were zeroed at creation (the plan applies them)',
    note:
      'This game runs the Local Deployment Helper (mod 336), which changes no rule during a turn (its published ' +
      'source has no turn hook). At creation it turned Local Deployment on and set to 0 every bonus but the ' +
      'smallest on a territory in more than one bonus — those are the game\'s overridden bonuses, which this plan ' +
      'applies: a 0-value bonus has no deploy pool, so only the free income (the base income — MinimumArmyBonus, or ' +
      'territories ÷ BonusArmyPer when larger — and card armies) lands on its territories. In the web client it may add last ' +
      "turn's orders to an empty order list when the game is opened there; a warapp_submit_turn send replaces the " +
      'whole list. Read from its source version 3.0; a later version may differ.',
  },
  /**
   * #860, read 2026-12-04 from the published source JustMe003/WarzoneMods, folder `Meteor Strike Plus` (its
   * ModDescription says "Meteor Strike 2"; that the mod running as 677 is that source is UNVERIFIED). Its only turn
   * hook is `Server_AdvanceTurn_End`, after every order of the turn: aliens move, then meteors land. Storms are the
   * host's settings (`Mod.Settings`: normal storms each turn or in a window with a chance, "doomsday" storms on fixed or
   * random turns; meteor counts and damage, alien options), shown with the mod in warapp_get_game and the plan. Its
   * public data keeps only which storms fired last; rolled doomsday turns are private. Data only: the planner models
   * none of it (owner, 2026-12-04: no code path branches on a mod id).
   */
  {
    id: METEOR_STRIKE_2,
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
  },
];

export const KNOWN_MODS: ReadonlyMap<number, KnownMod> = new Map(MODS.map((m) => [m.id, m]));
