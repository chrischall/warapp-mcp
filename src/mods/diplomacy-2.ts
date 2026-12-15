// Diplomacy 2 (mod 191). Read from its published source (FizzerWL/ExampleMods `Diplomacy2Mod`); that the mod running
// as 191 is that source is UNVERIFIED, and so is every message below but AcceptProposal (sent and read back live 2026-12-15).
//
// What it keeps:
//   - public `Alliances`: a Lua array of { ID, PlayerOne (the proposer), PlayerTwo (who accepted) }. No turn is kept:
//     `ID` (from the mod's one counter, shared with proposals and alerts) orders them.
//   - my `PendingProposals`: proposals TO me only ({ ID, PlayerOne = from, PlayerTwo = me }); a proposal I sent sits in
//     the other player's private data, which I cannot read. The mod does not stop a second one.
//   - my `Alerts`: { ID, Message }, "<name> has broken their alliance with you", until the web client shows them.
// Its rules: an attack (GameOrderAttackTransfer) between two allies is skipped by the game, both ways; a break is a
// custom order in the breaker's own orders, applied at the END of that turn, when the mod alerts the other player and
// posts it in the turn's events for everyone. Nobody but the breaker can see it before that. Bombs and other cards are
// not stopped by an alliance.
import { defineMod, intField, MOD_PLUGIN_API_VERSION, records, type ModAlert, type ModAlliance, type ModProposal, type ModTable } from '../mod-sdk.js';

/** The custom-order payload of a break, before the other player's in-game id. */
const BREAK_PAYLOAD = 'Diplomacy2_BreakAlliance_';

const message = (name: string, field?: [string, number]): ModTable => new Map<string | number, string | number>([['Message', name], ...(field ? [field] : [])]);

function read(tables: { public: ModTable; mine: ModTable }) {
  const a = records(tables.public, 'Alliances');
  const p = records(tables.mine, 'PendingProposals');
  const al = records(tables.mine, 'Alerts');
  if (!a || !p || !al) return undefined;
  const alliances: ModAlliance[] = [];
  for (const r of a) {
    const id = intField(r, 'ID');
    const proposer = intField(r, 'PlayerOne');
    const accepter = intField(r, 'PlayerTwo');
    if (id === undefined || proposer === undefined || accepter === undefined) return undefined;
    alliances.push({ id, proposer, accepter });
  }
  const proposalsToMe: ModProposal[] = [];
  for (const r of p) {
    const id = intField(r, 'ID');
    const from = intField(r, 'PlayerOne');
    if (id === undefined || from === undefined) return undefined;
    proposalsToMe.push({ id, from });
  }
  const alerts: ModAlert[] = [];
  for (const r of al) {
    const id = intField(r, 'ID');
    const text = r.get('Message');
    if (id === undefined || typeof text !== 'string') return undefined;
    alerts.push({ id, message: text });
  }
  return { alliances, proposalsToMe, alerts };
}

export default defineMod({
  apiVersion: MOD_PLUGIN_API_VERSION,
  id: 191,
  name: 'Diplomacy 2',
  turnRules: true,
  modelled: true,
  short: 'allied players cannot attack each other (the game skips it); the plan honours your alliances',
  note:
    'This game runs Diplomacy 2 (mod 191): two players can ally, and the game skips every attack between allies, both ways. ' +
    'This plan honours your alliances. A break is an order in the breaker\'s own turn and applies at its end, so an ally can ' +
    'attack from the next turn without warning; bombs and other cards are not stopped. Read from its published source; that ' +
    'mod 191 runs that source is unverified.',
  alliances: {
    read,
    propose: (player) => message('Propose', ['TargetPlayerID', player]),
    accept: (proposal) => message('AcceptProposal', ['ProposalID', proposal]),
    decline: (proposal) => message('DeclineProposal', ['ProposalID', proposal]),
    breakOrder: (other) => ({ message: `Breaking alliance with ${other.name}`, payload: `${BREAK_PAYLOAD}${other.id}` }),
    breakTarget: (payload) => {
      const id = /^\d+$/.exec(payload.startsWith(BREAK_PAYLOAD) ? payload.slice(BREAK_PAYLOAD.length) : '')?.[0];
      return id === undefined ? undefined : Number(id);
    },
    isBreakAlert: (text) => / has broken their alliance with you$/.test(text),
  },
});
