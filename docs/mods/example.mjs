// A minimal mod plugin for warapp-mcp (docs/MODS.md). Copy it into the mods folder (`~/.config/warapp-mcp/mods/`, or
// WARAPP_MODS_DIR), put in the mod's id and what it does, and restart the server. The id here belongs to no mod.

export default (sdk) =>
  sdk.defineMod({
    apiVersion: 1,
    id: 999999999,
    name: 'My Mod',

    // Does it change combat, income, orders or cards while turns are played? If so, every plan says its rules may not hold.
    turnRules: true,

    // One clause for warapp_plan_turn's default answer, and the whole story for a plan's warnings.
    short: 'a territory with no armies turns neutral at the end of each turn; the plan does not model it',
    note:
      'This game runs My Mod (mod 999999999): at the end of each turn a territory with no armies turns neutral. The plan ' +
      'does not model it: leave one army everywhere.',

    // A mod that keeps alliances sets `alliances` too: src/mods/diplomacy-2.ts is the worked example.
  });
