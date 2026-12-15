import { defineMod, MOD_PLUGIN_API_VERSION, numField, type ModTable } from '../mod-sdk.js';

/** The tax on `gold` left unspent. */
function taxOn(settings: ModTable, gold: number, income: number): number {
  const free = income * numField(settings, 'TaxStartAmount', 0);
  return gold <= free ? 0 : Math.round(Math.max(1, Math.round(gold - free)) * numField(settings, 'TaxRate', 0.1));
}

/** Read 2026-12-15 from the published source krinid/Warzone, folder `Commerce Carryover Tax`; that mod 1061 runs it is UNVERIFIED. */
export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 1061,
  name: 'Commerce Carryover Tax',
  turnRules: true,
  short: 'gold you do not spend is taxed each turn',
  note:
    'This game runs Commerce Carryover Tax (mod 1061): at the end of each turn, gold you did not spend is taxed at `TaxRate` ' +
    '(0.25 is 25%). Only the part above `TaxStartAmount` × your income is taxed (0: all of it). Saving for a big purchase ' +
    'costs that share every turn, so spend what you can now.',
  keepsOf: (settings, gold, income) => gold - taxOn(settings, gold, income),
  check: ({ settings, goldLeft, income }) => {
    if (!goldLeft || income === undefined) return [];
    const tax = taxOn(settings, goldLeft, income);
    return tax > 0 ? [`These orders leave ${goldLeft} gold unspent, and about ${tax} of it goes to the carryover tax at the end of the turn (mod 1061).`] : [];
  },
});
