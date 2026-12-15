import { defineMod, MOD_PLUGIN_API_VERSION, numField, payloadNumbers, type ModTable } from '../mod-sdk.js';

const PREFIX = 'Behemoth|Purchase|';

/** The power `gold` buys, as the mod computes it from the host's three gold levels. */
export function behemothPower(gold: number, settings: ModTable): number {
  const [a, b, c] = [numField(settings, 'BehemothGoldLevel1', 1000), numField(settings, 'BehemothGoldLevel2', 2000), numField(settings, 'BehemothGoldLevel3', 5000)];
  const over = (level: number) => Math.max(0, gold - level);
  return Math.floor(Math.min((gold / a) * gold, a) + over(a) * 1.5 + over(b) + Math.max(0, over(c) ** 1.2 - (c - b) * 0.5));
}

/** Read 2026-12-15 from the published source krinid/Warzone, folder `Behemoth`; that mod 1025 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 1025,
  name: 'Behemoth',
  turnRules: true,
  short: 'Behemoths, units bought for any amount of gold; their power grows faster than the price',
  note:
    'This game runs Behemoth (mod 1025): you buy a Behemoth for as much gold as you like, on a territory of yours. Its attack ' +
    'and its health are its power, its defence a quarter of that. Below the first gold level (1000 by default) it is a bad ' +
    'buy: power is gold × gold ÷ 1000, so 100 gold gives 10 and 500 gives 250; at the level it equals the gold, and above ' +
    'it grows faster than the gold. By default neutrals cannot hurt it and it does extra damage to them, so it clears ' +
    'neutral land well; it is weak when attacked. It appears after every order of the turn, and only if the territory is ' +
    'still yours. The host limits how many you may have. The plan and the checks count a Behemoth as it stands on the board, but ' +
    'not its extra damage to neutrals; the plan buys none (`modAdvice`).',
  advise: ({ settings, gold, armiesFor, sites, units }) => {
    const max = numField(settings, 'BehemothMaxSimultaneousPerPlayer', 5);
    if (!gold || (max >= 0 && units('Behemoth') >= max)) return [];
    const power = behemothPower(gold, settings);
    if (power < armiesFor(gold)) return [];
    const site = sites.filter((s) => !s.interior && !s.falls).sort((a, b) => b.armies - a.armies || a.id - b.id)[0];
    return site ? [{ action: 'buy-behemoth', target: site.id, gold, why: `${gold} gold buys a Behemoth of power ${power}, at least as much as the ${armiesFor(gold)} armies it would buy; it is weak when attacked` }] : [];
  },
  actions: [
    {
      name: 'buy-behemoth',
      description: 'Buy a Behemoth on a territory of yours with `gold`, which sets its power (under the first gold level, less power than gold). It appears at the end of the turn.',
      target: 'mine',
      takesGold: true,
      build: ({ settings, target, gold = 0 }) => {
        if (behemothPower(gold, settings) < 1) return `${gold} gold gives it no power at all.`;
        const max = numField(settings, 'BehemothMaxSimultaneousPerPlayer', 5);
        return {
          message: `Buy Behemoth for ${gold} gold, spawn to ${target.name}`,
          payload: `${PREFIX}${target.id}|${gold}`,
          gold,
          unit: { name: 'Behemoth', ...(max >= 0 ? { max } : {}) },
        };
      },
      parse: (payload) => {
        const n = payloadNumbers(payload, PREFIX, 2);
        return n && { target: n[0]!, gold: n[1]! };
      },
    },
  ],
});
