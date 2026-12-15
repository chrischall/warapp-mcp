# Mod plugins

war.app games can run mods. Each mod this server knows is one plugin: a file saying what the mod changes, what a player can
do with it, and, for a mod that keeps alliances, how to read them and what to send. The server does the rest: fetching the
mod's settings and data, checking and confirming writes, and honouring alliances in a plan.

A game whose mod has no plugin still works. The plan warns that its rules may not hold, and `warapp_get_game` shows the mod's
settings and public data as they are.

## Built-in plugins

They live in `src/mods/`. `src/mod-host/builtins.generated.ts` lists them, written by `npm run gen:mods` (`build` runs it;
`typecheck` fails when it is stale).

| Mod | What the plugin gives |
|---|---|
| 191 Diplomacy 2 | alliances: read, propose, answer, break |
| 336 Local Deployment Helper | a note (it changes no rule) |
| 566 Gift Gold Ultra 3 | gold gifts, once or every turn (`warapp_mod_gift_gold`); shared accounts stay in the web client |
| 594 Dragons | `buy-dragon` |
| 631 Read Game Settings | a note (it changes no rule) |
| 639 ConstructionWorker Unit | `buy-worker` |
| 677 Meteor Strike 2 | a note |
| 683 Where Am I? | a note (it changes no rule) |
| 999 CardPack - Disasters | `play-quicksand`, `play-tornado`, `play-earthquake`, `play-wildfire` |
| 1001 CardPack-Utility | `play-shield`, `play-monolith`, `play-phantom`, `play-neutralize`, `play-deneutralize`; warns of an attack on a Shield or Monolith |
| 1025 Behemoth | `buy-behemoth` |
| 1061 Commerce Carryover Tax | warns of the tax on gold left unspent |
| 1071 Fort Card | `play-fort`; warns of an attack on a fort |
| 1097 Beacon | `play-beacon` |

Each was written from the mod's published source, named in its file. The orders' bytes decode through war.app's own client code
(offline). Tried live on 2026-12-15: accepting a Diplomacy 2 alliance (read back as allied), and `play-shield` and `play-fort`
(war.app took both in a turn and read both back; what they did in the turn was not looked at). The rest has not been tried, and
that the mod on war.app runs that source is an assumption.

What the plan and the checks do with them:

- **Fights** count a mod's unit by its attack, defence and health, and a dragon's breath. One that multiplies its side's power
  is not counted, and the plan does not attack it.
- **Forts, Shields and Monoliths** stop the plan from attacking a territory, and `warapp_check_plan` resolves them. It also counts
  a Shield, a Monolith or a dragon among this turn's own orders, since they stand before the attacks.
- **`modAdvice`** in `warapp_plan_turn` names the purchases and cards worth it, each with its ready order, and the attacks your
  units can join. The plan's own `orders` never hold them.
- **`units`** on a move order takes your mods' units along.

## Your own plugins (local install only)

Put a `.mjs` file in `<data dir>/mods/` (default `~/.config/warapp-mcp/mods/`, or the folder in `WARAPP_MODS_DIR`) and
restart. Start from [`mods/example.mjs`](mods/example.mjs). One for a built-in's mod id replaces the built-in. A file that
does not load or validate is skipped with a line on stderr.

**A plugin is code that runs with this server's rights.** Add only files you trust. A hosted server never reads the folder.

## Writing one

The interface is `src/mod-sdk.ts`; the default export is a plugin object, or a function `(sdk) => plugin`.

| Field | Meaning |
|---|---|
| `apiVersion` | `1`. A plugin for another version is skipped. |
| `id`, `name` | The mod's war.app id and name. |
| `turnRules` | It changes a rule while turns are played (combat, income, orders, cards). |
| `modelled` | The plan applies those rules, so it gives no general warning. |
| `short`, `note` | What it does, in one clause and in full, for a plan's warnings. |
| `actions` | What a player can do in a turn's orders: see below. |
| `check` | Warnings about a turn's orders. It gets the settings, the gold left, the income and what stands on each territory attacked; it names territories by id. |
| `wards` | What its structures and units, by name, stop on the territory they stand on: `stops-one-attack`, `no-damage` or `no-capture`. |
| `splash` | The armies each territory next to the target loses to one of its units. |
| `advise` | What is worth doing with the mod this turn; each is checked as an order before it is shown. |
| `homeUnits` | Units no advice moves, by the start of their name. |
| `keepsOf` | What is left of gold kept to the next turn. |
| `gifts` | Only for a mod whose menu sends gold to another player at once. |
| `alliances` | Only for a mod under which players ally: see below. |

Read the mod's published source first: its hooks, the keys it reads from `Mod.Settings`, and what it stores.

**`actions`** are purchases and card plays. Each is sent as one `{ kind: 'mod', mod, action, target }` order. `build` returns the
order the mod's own menu would send (its message, payload, gold, phase), or a sentence saying why it cannot;
`parse` reads that payload back, so `warapp_get_my_orders` can show it and the submit can check it arrived. The server
checks the rest: the host enabled it, the territory is yours (`target: 'mine'`), the gold is there, the unit is under its
limit, and for an action with a `card` that you hold that card, by the name the mod gave it. `cardAction` writes the
common kind: a card on one place whose payload is a prefix and an id. `src/mods/dragons.ts` and
`src/mods/fort-card.ts` are the worked examples.

**`gifts`** builds the messages of a gold gift; `src/mods/gift-gold-ultra-3.ts` is the worked example.

**`alliances`** claims that the mod works as Diplomacy 2 does: the game skips every attack between players allied at the
start of the turn, and a break is an order in the breaker's own turn that applies at its end. The planner relies on both, so a
mod with other rules must not set it. With it, `warapp_get_mod_alliances`, `warapp_mod_diplomacy` and the `break_alliance`
order work for the mod. `read` returns `undefined`, never an empty list, for a table it does not understand.
`src/mods/diplomacy-2.ts` is the worked example.
