# src/tools/ — warapp-mcp

What is true of the tools, the stores they keep and the protocol calls behind each feature. The repo-wide rules are in the root `CLAUDE.md`.

- **Moving history between servers (`src/state-bundle.ts`, `src/state-cli.ts`, `src/tools/state.ts`).**
  `warapp-mcp export-state --out <file>` (dispatched in `src/index.ts` before the env file is read: no credential
  is ever loaded) writes one gzipped JSON bundle, 0600: a manifest (format `warapp-state`, version 1, account id,
  created time, each file's path, sha256 and size) and the files. It carries only paths the `RULES` table owns:
  the salt, `relations/players.json`, the account's ledgers, `profiles/players.json` and `population.json`,
  `lessons.json`, `maps-record/`, `finished/` (processed marks included), and for games still in play only
  (finished: an end-of-game record or processed mark, else a game record saying `Finished`; no record and no
  mark: unknown, left out) the boards, game records, outlook, picks, move order, teams, per-game profile turns and
  siege memory and contested-bonus attempts; and every game's decision log, finished games too (#412: newest first up to
  `MAX_EXPORT_DECISION_BYTES`, the rest counted in `leftOut.decisionLogs`). Never credentials, the bundle cache, the guess salt, chat cursors, maps or stats. The account is
  `--account`, else the one the board caches' `playerId` names, else the one the per-account file names name.
  The CLI prints counts and sizes only. Hosted (only with mcp-host's blob store, `blobStoreFromEnv`),
  `warapp_upload_slots` mints a signed PUT (`mintUploadSlot`) and `warapp_import_state` (confirm-gated, a
  write) reads it back (`resolveUploadSource`), verifies every file (`decodeBundle`: paths, the
  account of per-account files, size, sha256, JSON, a salt; never echoing contents), refuses another account
  and a different or malformed salt unless `replace`, which moves `relations/`, `profiles/`, `finished/`,
  `maps-record/` and `lessons.json` into `state-backups/<time>/` (0700, never deleted). Without `replace` a file
  that differs is kept; under it the displaced file goes to the backup. The salt is written first (by `link`, never
  over one made meanwhile), then each file atomically, 0600 in 0700 folders, under its store's path lock
  (`profiles/.store` for the two profile stores). The upload is deleted after an import and when it is no bundle;
  an account or salt refusal keeps it for a retry. **The way back (#813, owner decision 2026-12-10):** `warapp_export_state` (hosted, with the blob store only; read-only, not confirm-gated: this server's own state, nothing reaches a player) builds the same bundle for the signed-in account (read fresh, refused when unreadable: `collectExport`'s `account`), `stores` and `game_ids` narrowing it (`collectExport`'s filters; the salt always kept so it still imports), refuses one over `MAX_BUNDLE_BYTES` (narrow it and export in parts) and hands it back through mcp-utils `deliverFile` as a signed link for `EXPORT_LINK_TTL_MS` (1 h), key prefix `exports`; the result names counts and sizes per store, never the salt or a file's contents (`linkNote` says to give the link only to the user). `warapp_backfill_history` (not confirm-gated: this server's
  state only, never war.app) runs `sweepFinished` with `limit` (default 10, max 25) and an optional `window` (at
  most `MAX_FINISHED_RECORDS`), so each game's history is still read once; it then fills the winners' income curves
  of map-record entries kept before #419 from the kept histories (`winnerCurves`, no request). It lists every game
  considered one by one (`games`, `gameStanding`: recorded — status, failure code, history turns, boards, stats version,
  `collector` and `outdated` — not-processed, processed-record-pruned, record-unreadable; and `thisCall` read / reread /
  waiting), from this server's state alone; `game_ids` limits it (others in `notFinishedOrNotMine`). **Re-reads (owner
  request 2026-11-25):** every record carries `collector` = `COLLECTOR_VERSION` (src/finished-store.ts; absent on
  records kept before it, read as 0) — bump it whenever the capture or its processing gains or changes a metric — and
  `reread` (`failed`, `outdated`, `all`) reads the history AGAIN, past the processed marks (`EndOfGameOptions.reread`,
  once per game per process): the record and everything processed from it are rebuilt, each store replacing the
  game's share; a re-read that does not capture never replaces a captured record (`keptPrevious`).
- **Strategy notes are data in `src/strategy/notes.ts`**, served by the read-only `warapp_strategy` and the
  `warapp://strategy` resources: each in our own words (at most 340 characters) with one source link from the
  researched pages — the war.app wiki and forum, or a community guide the wiki links to — marked `source` or
  `derived`; never paste guide text. Nine topics (`NOTE_TOPICS`: format, settings, cards, reading, opening, timing,
  fighting, diplomacy, map). A note says which games it is for as data (`NoteCondition`: format, phase, standing, fog level,
  move order, distribution, kill rates, the guard, cards in play, private messaging on or off, and so on), tested against the profile and
  `noteContext(settings)`; a condition on something the game did not state does not hold, and a card condition
  falls back to "any card" when the list is unknown. `docs/STRATEGY.md` names every note id (a test checks it, and
  another that some game reaches every note). With a game the profile is `feedProfile` (standing `unknown`) on GameFeed's
  players and settings, judged for the signed-in account's seat when it is seated and still playing (a seat that is out is ignored: judged for it, every player left would count as an opponent) (#309: GameFeed's board for a game in
  progress has no standing, so the phase never read contact or late): while the game is played and that seat plays,
  the phase reads the live board (`loadLiveGame`, as warapp_plan_turn; read-only, nothing kept), else — or on any
  failure — GameFeed's standing as before; `profile.source` says `live` or `gamefeed`, and a failed live board read is
  said as `profile.liveError` (a short reason, `FROZEN_TAB_HINT` after a bridged timeout), never dropped. `warapp_plan_turn`'s full view
  adds `notes`, the ids of `notesFor` its own profile (never compact; the plan never reads them). The answer carries the game's `cardClock` (`src/strategy/card-clock.ts`: per card, the
  capturing turns to the first one, fastest and guaranteed, from the pieces, starting pieces, minimums and pieces
  per turn in the settings; whether a commerce game is on is read from a non-empty `Commerce` object, verified 2026-11-17).
  With no game and no topic the compact answer is the topic index, with `notes` as ids and topics only. A `map_id` alone works only for
  a map this process has cached, since GameFeed serves maps only with a game.
- **Who moved first is kept between turns (#127, `src/move-order.ts`).** In a two-player game under `Cycle`
  or `NoLuckCycle` the first mover alternates every turn, so `warapp_plan_turn` keeps one known turn at
  `<dataDir>/move-order/<gameId>.json` (turn, `me`/`opponent`, source) and later turns default to it,
  alternated. Sources, best first: `first_mover` given now; a kept explicit turn; last turn `inferred` (#299,
  `inferFirstMover`: my first order last turn captured a territory it could not have taken from the armies there
  at the start of the turn, so the opponent's order ran first — 0% luck and straight rounding only, no card of mine
  touching it, no Order Priority the opponent may hold; never verified, so it orders moves but never sizes a hold);
  a kept inferred turn; the award; a kept award turn; last, the turn order (`turn-order`, below). Disagreement is a
  warning; `firstMover` reports `{ who, source, from?, verified, line }` (`line`: "You move first on turn N (…)";
  the lean view `{ who, source, verified }`). The game history is not
  read for it (UNVERIFIED whether an in-progress `GetHistory` carries the orders in the order they ran).
  **One resolver (live-play #3, owner decision 2026-12-05): `planFirstMover` (`src/tools/turn.ts`)** runs these sources and
  the turn order below for `livePlanSetup`, `warapp_check_plan` and the submit preview's bait warning; only
  warapp_plan_turn writes the store (`write`). When none gives a first mover, `firstMover` is null and `firstMoverWhy` a
  short reason (`firstMoverUnknownWhy`: "Random move order", "teams unknown", "turn orders read conflict", "no source"),
  in every plan_turn view and in check_plan. `warapp_check_plan` writes no move order, always reports the resolved
  `firstMover` (`{ who, source, from?, verified, line }`, as plan_turn's full view), and sizes its stress test and
  `headroom` on it only when verified (`knownFirst`: given, a kept explicit turn, or the turn order under the rule
  below); unverified, both orders are still tried.
  **Every seat's order (#693, `src/analysis/turn-order.ts` pure, `src/tools/turn-order.ts`).** From the client
  bundle's ServerGame: a Cycle / NoLuckCycle game keeps one `CyclicMoveOrder`, taken forward on even turn counts and
  reversed on odd ones by the seats still playing, re-sorted for its own turn by Order Priority / Order Delay plays;
  Random draws every turn. The seats in the order (#971, `ordersMoves` in `src/analysis/static-seats.ts`, shared by
  `turnOrderFor` and warapp_move_order): every opponent playing, plus a surrendered or booted seat an AI now plays
  (`humanTurnedIntoAI`, or the game's `surrenderedTurnIntoAI` / `bootedTurnIntoAI`); a static seat (#270), an eliminated
  one or a game ended by vote orders nothing. A resolved turn kept in the decision log (`seen`, #570; the live board's last turn too) is
  a fact: the GameTurn's own `MoveOrder` when war.app sends it (`readSeenTurn` keeps it as `moveOrder`; null on every
  live read so far but in two No-luck Cycle games, 2026-12-01), else `factOfTurn`'s inference: moves run one per player
  per round and the order REVERSES after every round (A B C, C B A, …), so a player's j-th visible move run before my
  j-th move puts it before me when j is odd and after me when j is even (a player read both ways is dropped; a move
  after mine says nothing under fog). Live 2026-12-01: in all 17 turns read, every player seen before me was so in
  rounds of one parity only, as the snake gives (a fixed order would put it before me in every round); the turn-to-turn
  reversal is verified on 13 finished games' GameFeed histories (198 of 198 Cycle / No-luck Cycle turn pairs without an
  Order Priority/Delay play; docs/WARAPP-API.md); a move whose result moved 0 armies (`actual`, an order that could
  not run) and its player's next move listed right after it are one slot, since war.app ran the second in the first's
  place; one not followed so keeps its place (the order that ran may be out of view); no fact from a turn with a visible Order Priority/Delay play, no
  move of mine, or fewer of my moves listed than I sent. `readTurnOrder` projects them (a relation flips each turn;
  disagreeing facts are a `conflict`, left unknown): rows for the last read turns (`known`), this one and the next
  `TURN_ORDER_HORIZON` (5) (`projected`; Random: `unknown`), `perOpponent` and `firstMover` only when every opponent
  still playing agrees. `warapp_get_game` reports it as `turnOrder` (the decision log's account; no request) and
  `warapp_plan_turn`'s full view too, both through `compactTurnOrder` (a mega game, 200 seats: 199 unknown ids on six rows
  and 199 empty `perOpponent` entries were 28 KB): a row's `beforeMe` / `afterMe` / `unknown` longer than
  `MAX_TURN_ORDER_IDS` (10) becomes `beforeMeCount` / `afterMeCount` / `unknownCount` (a known whole `order` stays), and more
  than 10 opponents unread (`thisTurn` null, no conflict) leave `perOpponent` for `perOpponentUnknown`; known relations,
  conflicts, `firstMover` and the note stay, and nothing long returns the same object (small games byte-identical). Each
  opponent's relation is in `perOpponent` and flips each turn, so a counted row loses nothing known. `warapp_get_game`'s
  full view keeps the read whole (exhaustive by design); `warapp_move_order` reads `turnOrderFor` uncounted. When no other source gives a first mover, the plan takes that `firstMover` as
  source `turn-order`, never written to the move-order store. **Owner decision 2026-12-05 (`turnOrderVerified` in
  `src/tools/turn.ts`):** it is verified — `knownFirst`, so it sizes holds (#908/#912) — only when the MoveOrder is
  `Cycle` or `NoLuckCycle`, neither Order Priority nor Order Delay is in play (either re-sorts a turn, for me or for
  them), every opponent still playing agrees and no opponent's facts conflict, and (#913 review: the 198/198 evidence
  verifies the reversal, not `factOfTurn`'s move-parity inference under fog) each opponent's relation rests on war.app's
  own MoveOrder for a resolved turn or on two or more turns agreeing through the cycle (`perOpponent`'s `facts`, the
  turns that placed it, and `fromMoveOrder`); the line then says "from the turn order (Cycle, no Order Priority/Delay in
  play): verified", and one short of the evidence says "one inferred turn for player P: not verified". Otherwise it stays inferred and unverified (it orders moves,
  never sizes a hold). Every `livePlanSetup` caller reads it so (warapp_check_plan's and the submit preview's
  `belowPlan` default plan, build_orders, team_brief, advise_diplomacy, a chat send's commitments), and check_plan's own
  stress test through `planFirstMover` (above).
  **The diplomacy board (#817, `warapp_diplomacy_board`, read-only; `src/analysis/diplomacy-board.ts` pure, `src/tools/diplomacy-board.ts`).**
  Games: `game_ids` (#829 item 15: an entry that is not a game id is `skipped` with its reason, the rest are read), else (#829
  item 11) my games in play from one `fetchMyGames` and the ledger's games the list does not name (the ledger files of the
  signed-in account with something open: an agreement or pact not terminal, an open coordination, a no-attack/will-attack
  promise; the ledger's alone, with `warnings`, when the list cannot be read). #844 item 3: pages run in ascending game id
  (`game_ids` sorted too), at most `MAX_BOARD_GAMES` (8) per call (`more`/`remaining` count the rest), and `next` is the
  last id read, passed back as `cursor` to read the ids above it — so ranks that change between calls never skip or repeat
  a game. Within a page the games go waiting on me first, then war.app's unread-chat flags, then something open in the
  ledger, then by id, each carrying that rank as `priority` (`waiting-on-me` | `unread-chat` | `ledger`; absent otherwise).
  Bad `game_ids` entries are listed in `skipped` on the first page only. A game read with nothing to show is listed in `quiet` (ids only). Per game one GameFeed read
  with chat and, unless `orders: false` or there is nothing to check (no partner, nothing due, no statement), one
  GetLatestGameInfo (board and my orders, as warapp_get_my_orders); no other request, nothing written (no board cache),
  nothing sent. `openProposals` (agreements and pacts `proposed-by-*` still `proposed`, age from
  the last history entry in that status; #837 item 4: `knownTo` as recorded, absent when only the parties know — a truce in
  `due` carries it too, and its ids get names; `BOARD_NOTE` says a plain warapp_send_chat never updates it, by design); `dueThisTurn` (the `ledgerTruces` active or in notice — a pact as its pairwise truces — with their
  exceptions in force and caps, `no-attack` promises running, `will-attack` for this turn, `coordinationDue`); `partnerStatements`: lines from
  the players those name — then (#829 item 11) every other seat's, `partner: false`, after the partners' — sent this turn or the last
  (GameFeed's chat turn + 1, as chat-blocks reads it, UNVERIFIED numbering; no turn: the newest), with a timing (`timingsIn`; #837 item 6: a move told in the past tense — "the last move I made", "my last move was", and (#844) with a comma first, "my last move, which I made, hit X" — is none; #829 item 2:
  a move number only in timing phrasing — "by/after/on/before (my) move N", "move N or earlier/later", "move #N" — never "move"/"order"
  as a verb, so a number followed by armies/troops/units is no move number and a bare "move 4" is none; ordinals "my 2nd move", "the
  third order" (one past the first needs an owner or a preposition), first/last move; every timing on the line, each once; this/next
  turn, turn N), not about a past turn, at most `MAX_STATEMENTS` (5), territories from `classifyMessage`'s mentions, text through `untrustedText` (160, compact) /
  `untrustedBody` (full), marked `unverified`; `alliesLastTurn`: my cached board of turn − 1 against the live board — territories each partner
  took from me (a `theirs` exception in force apart, `allowedBy`), and a coordination due that turn's `theirs` targets kept, not taken, or
  unseen (a failed attack leaves no trace); `orderChecks`: `truceBreaksIn` and `commitmentWarnings` on my orders (Bombs included) give each
  truce, promise and coordination `honours` / `breaks` / `missing` / `unchecked`, my moves by position among my move orders (1-based); a
  statement for this turn (#821: one about another turn is skipped) with move numbers and territories gives, per move number it states (#829 item 15), where each of my attacks into them runs (`before` / `same-round` / `after`, the
  verified snake: my k-th move against their N-th; card plays not counted). Caps are listed, not checked (warapp_check_plan does). Ids in
  each entry, names once in `names` (through `untrustedText`). ~2.6 KB of data on the test fixture (one game, 4 items, two statements: a partner's and another player's).
  **Where my k-th move falls (#791 item 7, `warapp_move_order`, read-only; `src/analysis/move-timing.ts` pure,
  `src/tools/move-timing.ts`).** From the snake (verified): a player's j-th move runs in round j, so against my k-th its
  moves 1..k-1 run before, its k-th before when it is before me this turn and k is odd (after me and k even), the rest
  after — whatever the move counts. Per player `theirMovesBefore` (n, `all`, or `null` with `either`), the round and,
  every relation known and no Order Delay, my `slot` in the round. A line says "(their Order Delay)" only when the Delay
  set the number (below the snake's count; with the relation unknown, below my k: #808). Each relation (`basis`): `move_order` when given
  (`given`, not verified), else `turnOrderFor`'s `perOpponent` (`projected`, verified rule), else in a two-player cyclic
  game the kept first mover (`first-mover:<source>`, verified only when `explicit`), else unknown (Random says so).
  `cards` (mine or others') apply the client's own card help text, read from the bundle 2026-12-03, NOT verified live:
  Order Priority sorts its players first (more cards first; equal keeps the drawn order); an Order Delay above move d
  holds that player's moves d.. until the others' have run, and both players' delayed moves mix as the snake would have
  run them (one Delay per player). Any card makes the answer `approximate` with `CARD_NOTE`. `players` filters what is
  listed only: every opponent still playing is timed, so `slot` is my place among all of them (#793). One GameFeed read
  (`GetMap=false`), no board read; the account is the decision log's, else the signed-in one.
- **warapp_get_chat shows what is new by default (`chatWindow`, pure, `src/tools/chat.ts`).** `view: "new"`: from
  `CHAT_CONTEXT` (3) messages before the first new one (by this machine's cursor; the newest 50 new at most) to the
  end, or with nothing new the last 3; `omitted: { before, after, more? }` counts what was left out (`more`, `OLDER_HINT`, says how to get older messages whenever some were). A cursor never set on this machine reads everything as new (the newest 50). `group_id` keeps one game group's messages and combines with `since_turn` (refused beside another channel; `mark_seen` with it marks the group channel). `since_turn` shows that
  turn on (`view: "since-turn"`, a message with no turn counted in `turnUnknown`); `limit` or `all: true` is the old
  newest-`limit` view (`view: "latest"`, default 50). `mark_seen` still marks every message, `markedUnshown` counting
  the new ones the view left out. `warapp_chat_inbox` and `warapp_turn_queue` read the chat themselves: unchanged.
- **Chat has channels (part A1 of `docs/PLAN-TEAMS.md`).** The `GameRefresh` read of **public** messages is
  VERIFIED LIVE 2026-11-14 (count, time, turn, sender and channel matched GameFeed `GetChat=true`); team and
  private channels, `mark_seen` / the cursor, `warapp_plan_turn`'s `chat.unread`, `chatActivity` and sending
  remain UNVERIFIED. `warapp_get_chat` reads
  `GameRefresh` (41, chat only) → `GameDetailsAndChat` → `GameMessage` by type name (`src/chat.ts`:
  fields by read order (243: 12 fields, the shared images at 5 and the reactions at 7, both optional lists), a private counterpart first, then a game group (`unknown`), then the channel,
  -1 public else the team), but only when the signed-in account can be read; otherwise, or on any
  failure, GameFeed's `chat` (no channel: `unknown`). **GameRefresh leaves out messages war.app counts as seen
  (#363: an own team message), so the web read also asks `RetrieveChat` (46) and, unless private messaging is off,
  `RetrievePrivateMessageHistory` (47) per other human seat (at most `MAX_PRIVATE_HISTORY`, 8)** — the client's "show
  older messages", markers the oldest id received or `999900000000000000` (`OLDEST_CHAT_MARKER`) — merged by id; a
  failed one is named in `olderUnread`; #875 A1 (owner decision 2026-12-10): the private and group history reads go
  `CHAT_HISTORY_BATCH` (4) at a time, answers merged in the asked order. A private message to me carries `toMe: true`; inbox entries count them (#387).
  **Whose private history is asked (#1109):** the lowest eight seats alone missed every conversation in a 232-seat game.
  `privateCounterpartsToAsk` asks the known conversations first — `private_with` on warapp_get_chat (GameFeed ids or
  exact names, `privateWithIds`), the other side of the private lines read (`privateCounterpartsOf`) and the ones kept
  at `<dataDir>/chat/<gameId>-private.json` (`src/private-counterparts.ts`: in-game ids only, newest first, at most
  `MAX_KEPT_COUNTERPARTS`, per account; written by every web chat read and by a private warapp_send_chat that was not
  `unknown`), at most `MAX_KNOWN_PRIVATE` (24) — then the lowest seats up to `MAX_PRIVATE_HISTORY`; `private_sweep: true`
  asks every seat (at most `MAX_PRIVATE_SWEEP`). Seats left out are counted in `privateNotAsked` (with `privateNote`) on
  warapp_get_chat, and on an inbox entry when war.app flags unread private chat the read does not show.
  **Cheaper reads where war.app says nothing is new:** the game list's unread flags (`UnreadChatFlags`) feed
  `quietReads` (`src/tools/chat-inbox.ts`): with the private flag clear, warapp_chat_inbox asks only the known
  conversations (`fill: false`, no lowest-seat fill); with the group flag clear it makes no details read to find groups
  (`groupLookup: false`; groups the lines name are still asked). GameRefresh brings every unread message itself (live
  2026-12-15), so a clear flag means the history reads could only return what was already seen. warapp_get_chat reads
  fully. A groups list that does not decode (`readGameGroupsOrWhy` says `unreadable`, or the details read throws) names
  `unknown` in `olderUnread` rather than reading as "no groups"; a game with no groups list (`absent`) says nothing.
  **Game groups (#697):** GameRefresh leaves out a group's seen messages too (live 2026-12-01), so the read also asks
  `RetrieveGameGroupMessageHistory` (48) per group I am in (at most `MAX_GROUP_HISTORY`, 8): the groups the lines name,
  else the chat reply's groups list, else one details GameRefresh (chat off). Not asked with private messaging off or
  fewer than two other human seats. A history line without its group is the group asked for (`unknown`); a failed
  read names `unknown` in `olderUnread`. `warapp_get_chat`'s `channel: group` picks the group messages. **A web read with fewer messages than GameFeed's chat (#313:
  a finished game's surrender line was missing) uses GameFeed's too**, from the GameFeed read the tool already made
  (`readChat` in `src/tools/chat.ts`, no extra request): with no web message GameFeed's list stands in, else the
  GameFeed messages no web message matches (same sender, times within a second, or the same text when either has no
  time; `fillFromFeed` in `src/chat.ts`) are added under `unknown` by time (the mark then records the named channels
  too). **`source` keeps its contract (#321): `web` | `gamefeed`, the read that answered** — a filled web read is
  `web`; the fill shows only in the additive `filledFromGamefeed: true` and `feedFill` (counts and a note), so no
  caller meets a new enum value. `warapp_mark_chat_read` takes a filled read with web messages (their ids) and
  refuses one whose web read returned none (no id to mark: it says so, never "retry"). Bodies go out through `untrustedBody` (the
  `untrustedText` cleaning, capped at 2,000). "New" is a name-free cursor at `<dataDir>/chat/<gameId>.json`
  (`src/chat-cursor.ts`: per channel the count and newest time marked seen, plus the whole chat, against
  which every message is judged too — a named channel by time only: seen by either mark is not new); only
  `mark_seen: true` writes it (from GameFeed only `unknown` and the whole chat, never a named channel, so a
  later web read keeps what was seen; `markedUnshown` counts unread messages `limit` cut); mine are never
  new. GameFeed chat in a shape no reader knows goes out as `raw` with every string through `untrustedBody`. `warapp_plan_turn` reports `chat.unread` from the GameFeed chat of its own
  game read (no extra request), so every count is under `unknown` (its `note` says so). Third-party names in
  results (sender, recipient, game) go through `untrustedText`.
  `warapp_chat_inbox` (#256, hosted too; not read-only since #876's `mark_read`, below; a tool of its own, since it takes no game and pages a list)
  reads exactly `game_ids` when given (#260), else every game `GetMyGames` lists but a finished one (`chatGameIds`:
  lobbies, picking, playing; `gamesFrom`, with `listed`/`complete` and a warning when the list may be partial), in
  ascending id order, one at a time and at most `MAX_INBOX_GAMES` (10) per call (`next` = the last id read,
  passed back as `cursor`; #876: a page that left games unread — more pages, the time budget, a failed read — adds
  `summary.partial` { `gamesNotRead`, `gamesFailed`, `next`, and from the list already read, no new request,
  `flaggedUnreadNotRead` + `flaggedUnreadIds` (≤ `MAX_FLAGGED_NOT_READ_IDS`, 10) } and a `summary.text` line, so its
  totals never read as "0 new"; a page that read every game keeps the plain totals), each exactly as `warapp_get_chat` reads it; a game with new messages shows only
  those (`limit` newest, `markedUnshown`), the others are `quiet`, and a failed read is in `failed`, never
  thrown; #875 A2 (owner decision 2026-12-10): from the list, a game whose flags read and are all clear is not read at
  all (no GameFeed, no GameRefresh) and counts `quiet` (`notReadClear` + `NOT_READ_CLEAR_NOTE`) — the
  `FINISHED_CLEAR_WINDOW` finished games aside (#322) — so a message read in the app before this server saw it is no
  longer new in the inbox (warapp_get_chat still reads it), and `short_if_unchanged` answers with no read; a read that missed part of the chat (`incompleteRead`: a failed older-message read, `olderUnread` — a game
  group's history above all, since GameRefresh leaves out a group message war.app counts as seen — or a web read that
  fell back to GameFeed with the account known) is in `failed` too, never `quiet` or `filtered`, and is not marked seen; two or more games failed only because the web chat could not be read are said once in `summary.webChatUnread` (`games`, `ids`, `text`) and their rows carry `WEB_CHAT_UNREAD_ROW` (`foldWebChatUnread`). #957: `readChatWithReason` says why a web read fell back (`WebChatUnread`): `unavailable` (the request failed, AuthFailed 3, client out of date, the bundle) and `decode` (war.app answered, the reply did not read: `WEB_CHAT_UNDECODED`) stay in `failed`; `refused` (any other server error, with its `code`), `no-result` and `no-chat` are war.app's own answer about the game (`webChatNotGiven`), so GameFeed's copy is read as the chat, quietly — the game is quiet or listed as usual, named in `gamefeedOnly` (+ `gamefeedOnlyNote`), never partial, but kept in sight: `summary.gamefeedOnly` says a private or game-group message there may be missing (`gamefeedOnlyLine`; `warapp_get_chat` reads the same way, so there is no other path to try). Which of these the one game of #957 hit is UNVERIFIED live. A message with an absent text (an image only, a guess at #957's cause) reads as empty text instead of making the whole web chat unreadable. Only `mark_seen: true` writes the cursor (every channel, `markChatSeen`, shared with `warapp_get_chat`).
  **#876 (owner decisions 2026-12-10).** `mark_read: true` (off by default) marks war.app's read marks in the same
  call for exactly the messages the answer returned: `returnedLines` keeps, per conversation (public, team, a private
  counterpart, a group), the shown lines up to the first new line the answer left out (`limit`, `only`), so the mark
  (`chatViewMarks`, RegisterChatView as warapp_mark_chat_read sends it) never passes an unread message it did not show
  (`heldBack` counts them; such a game reads `partly-marked`, `accepted`). The account is read fresh first (refused when
  unreadable) and checked again before sending (`requireApprovedAccount`); per game `markedRead` is `read` (`confirmed`,
  from one GetMyGames read-back), `unconfirmed`, `refused` / `not-sent` (`not_applied`) or `unknown` (never resent); a
  refusal never fails the inbox. Not confirm-gated (it changes only my own read marks), so the tool is annotated not
  read-only, idempotent, not destructive. `short_if_unchanged: true` answers `{ unchanged: true, read, quietCount,
  summary }` only when nothing is new by the cursor nor war.app's list flags, every game was read (no `next`, no
  failure, no GameFeed-only or filtered game, the list whole); never with `game_ids` (the flags are not read then).
  `warapp_get_notifications`' `short_if_unchanged` has its own test, never the chat cursor: the page's ids, unread
  flags and total equal what this connection last answered for the same `start` and `unread_only` (`lastPages`, in
  memory per context: a restart answers in full); a new notification or one marked unread elsewhere gives the full
  answer, and the end-of-game passes run either way.
  **Read marks on war.app (#311, VERIFIED live 2026-11-16 on nine games, direct transport) are `warapp_mark_chat_read`, NOT confirm-gated** (`src/tools/chat-read-mark.ts`, `defineUngatedWrite`; owner
  decision 2026-12-03, #791 item 10: it changes only my own read marks and reaches no other player, and the play loop
  calls it every tick, so one call plans and sends, with no preview; one game, every channel or one): it sends `RegisterChatView` (45; `writeRegisterChatViewParams`, golden-pinned): per
  channel the highest message id read (`chatViewMarks`, `src/chat.ts`, mine included; private conversations keyed by
  the counterpart — the recipient of my message, else the sender; game groups, the web client's `unknown`, by group
  id; a channel not marked goes as `-1`). It refuses the account unknown, a chat read only from GameFeed (no message
  ids), nothing to mark, or a game the list already shows read (the signed-in account read fresh in the plan, checked again before the send);
  the result names ids only. It is read back from
  GetMyGames' GameInfo unread flags (0-based 9 group, 18 private, 19 public, 24 team: `RawMyGame.unreadChat`, read
  loosely — a non-boolean leaves them unknown, never refuses the list): `read` (`confirmed`) when every marked
  channel's flag is clear, else `unconfirmed` (`stillUnread`); `unknown` when war.app did not answer, never resent.
  Not a chat send (D2). The inbox also lists a finished game whose chat GetMyGames flags unread, or whose flags do not read (`chatGameIds`:
  a misread must not hide its chat; `finishedUnflagged` counts those read unjudged), and (#322) the `FINISHED_CLEAR_WINDOW` (3)
  newest finished games by id whose flags read clear (`recentClearFinished`, `finishedClearChecked`): a message GameFeed alone
  holds — a surrender "gg" — leaves war.app's flag clear, and such a message comes as a game ends; older ones go by the flag,
  so the extra reads stay bounded. Each inbox entry carries `game: { id, name, state }` as warapp_get_chat does, beside the
  older top-level `id`/`name`/`state` (#323). warapp_mark_chat_read's GameFeed-only refusal carries no frozen-tab hint (no tab
  state changes it, #323): it says to read the game with warapp_get_chat and mark once its `source` is `web`.
  **Unread chat in one place (2026-11-23).** `warapp_my_games` reports the list's flags per game (`unreadChat`, booleans —
  the list carries no count; `toMe` = the private flag: a private conversation in my list is mine, my messages are never
  unread), sorts unread-private games after the ones waiting on me and counts them (`unreadPrivateGames`); brief appends
  " — unread private" / " — unread <channels>". #852: every brief line starts with the game id (`id — name — turn N — …`;
  two games may share a name), so no line starts with a name and a name needs no `-- ` escape. Every other listing that
  names games (triage rows, the turn queue, the inbox, notifications, the diplomacy board, the turn wait) already carries ids. The inbox's `all: true` walks every page under `INBOX_TIME_BUDGET_MS`
  (`inboxClock`, injectable; `partial` + `next` when it runs out), `only` filters shown messages (`filtered` lists games
  left out), `summary` totals new and new-private-to-me, and unread is the union of the list's flags and the cursor
  (`readState`; a channel only war.app flags shows its newest message `seenLocally`; with `game_ids` no list is read, so
  `warapp: null`). `warapp_mark_chat_read`'s `scope` (`both` default) writes the cursor over the same lines the war.app
  mark covers; `both` on a game the list shows read marks locally instead of refusing (`already-read`), read in both
  is a no-op whose result carries `nothingToDo: true` (no refusal); `game_ids` (≤ `MAX_MARK_GAMES`) plans each
  game, skipping (with the reason) what one game would refuse, and a war.app refusal on one is `refused` there.
  `warapp_plan_turn` leads its warnings with `privateToMeWarning` (sender + 80 chars, `untrustedText`/`untrustedBody`):
  from GameFeed's lines when they name a recipient, else ONE GameRefresh (chat only) when GameFeed has unread lines of
  others with no channel — the one request the plan's chat block adds (asserted in turn-tools).
  `warapp_send_chat` takes `channel: 'team'` (the channel value is my GameFeed `team`; refused without
  one) and refuses `to` when `PrivateMessaging` is false; it reads the reply's message list back
  (`confirmed` / `unconfirmed`, `accepted` when unreadable). `GameUpdated`'s first bool after the game id
  is the client's `chat` flag: `chatActivity` in `warapp_wait_for_turn`.
  **Game groups (several players, one message; UNVERIFIED live).** `to` as a list of 2–`MAX_GROUP_RECIPIENTS` (10)
  players sends to a war.app game group (the client's "Game Groups"; a list of one is a plain private message, unless `group_name` or `group_id` is given: then it is a group of me and
  that player). The
  plan step reads the groups from GameRefresh — the chat read first, then the details read (live 2026-11-30 the
  details-only read carried none) — and reuses the newest group of the game whose members are
  exactly me and them (`readGameGroups`); none, or the groups unreadable (the preview says which), and the execute step
  creates one first in the same call under the same confirmation (CreateGameGroup 362; my in-game id left out, the
  client adds the creator). Its name is `group_name`, else `defaultGroupName`: the members' raw names, mine first ("Ann,
  Bob and Cat"; past `MAX_GROUP_NAME` (50) "Ann, Bob and 2 more", then cut to 49 + "…"; control characters stripped;
  `DEFAULT_GROUP_NAME` only when fewer than two names read). war.app cannot rename or delete a group (only Create 356,
  Leave 357, Add 358: live 2026-11-30 a group named "Group chat" is stuck so), so the preview carries `nameNote`. **The
  new id is read back from the chat (`createdGroupInChat`):** live 2026-11-30 SendChat to the id read from the creation
  reply (`readCreateGameGroupReply`, GameMessage field 2) was refused with 752, and the id warapp_get_chat showed worked.
  After creating, one chat GameRefresh (`chat` only) gives the newest group of the game with exactly those members and
  that name (groups list present), else the newest line in a group with no sender whose text names it — only when that
  group is the highest the read shows and not below the reply's id (#682: an older group may share the name, and war.app
  numbers groups upwards); that id wins,
  the reply's only when the chat shows neither (a `warning` either way when they differ or the chat is silent; the
  result's `group` carries `idFrom` and `replyId`). A refusal of the creation throws (nothing sent; 227 and 751 in the
  client's words); no answer, or neither read naming a group, is `unknown` and the message is NOT sent (a group may
  exist: the warning says to find it with warapp_get_chat and send with `group_id`). The preview names every recipient
  by GameFeed id; the result carries `channel: 'group'`, `to` (the recipients) and `group: {id, created}`. Read-back:
  `confirmed` when my newest message in that group has the text. Refused before any request: me or a player twice in
  the list, `channel: 'team'`, `group_name` without a list, and private messaging off. `group_id` (with the list) sends
  into that group with no read and nothing created (`group_name` beside it is refused); warapp_get_chat shows a group
  message's `group`. A refused message to a group names the group (752 NotInGameGroup, 753 in the client's words) and,
  when this call created it, says it stays and how to retry into it with `group_id`. **A group just created refuses
  messages for a while (752), whatever the id** (live 2026-11-30: the new group's id read back from the chat was refused
  at once, and the same message to it went through minutes later), so a message to a group this call created is sent
  again after each of `GROUP_SEND_RETRY.delaysMs` (2, 4, 8, 16 s) while war.app answers 752 (a refusal posts nothing);
  the result counts them (`retriedAfterCreate`). A group given by id or found is never retried.
  **Every `warapp_send_chat` is token-confirmed, never by elicitation** (live 2026-11-30 a local Claude Code client
  accepted the elicitation with no dialog the owner saw, and two sends went out unconfirmed by him): its gate passes
  `env` with `MCP_CONFIRM_ELICITATION: 'off'` over the server's env (every other confirm setting still applies), so a
  client that declares elicitation gets the phase-1 preview and `confirmToken`. Other writes keep the elicitation rail.
  **Disclosure warnings (#833; pure `src/analysis/disclosure.ts`, gathered by `src/tools/chat-disclosure.ts`).** WARNINGS
  ONLY: nothing is refused and the gate is unchanged. The plan step lists what the message (its wire text, link tokens
  included) may disclose to its readers besides me (GameFeed ids: the recipient, the group's members, my teammates, or
  every other player when public): `agreement` — it names a party (whole-word name of 3+ characters, or GameFeed id) or a
  covered territory/bonus (link token, or name when the map is in hand; scope, caps and exceptions; scope `all` names
  none) of a non-terminal ledger agreement or pact, and a reader is neither a party nor in its `knownTo` (a `reported`
  pact between others only beside a deal word); #837 item 5: a party named with no deal word (the parties' own names
  aside, so a player called "Peace" is no deal word) and no covered territory or bonus is `level: 'low'` ("gg charlie",
  an everyday-word name such as "Ace"), listed after every other warning, else `level: 'high'`; `numbers` — a
  first-person sentence with a number beside an army word ("bonus" is none, and a "+N bonus" value is public), or (#844)
  a number on/at/in a territory or bonus named ("I have 40 on Alaska"; never after "turn"/"move"; #849: also
  near/beside/next to/by/around, "I have 40 near Alaska"; never with a time unit between — "40 minutes in Kenya", "2 hours
  on Alaska time" — nor after by/at/around/until, a clock time; #851: "at" straight before the number and on/in/near
  straight after is a count, "I'm at 40 on Alaska", while "at 5 in the morning" names no place); `plans` —
  a first-person intent + attack verb sentence where (#844) a target follows the verb, after an optional particle
  ("through", "into", "out") and determiner: a link token, a territory or bonus name, a player's name (bare or
  possessive), a player pronoun, or a game noun ("bonus", "stack", a direction) — so "take a short break" and "break
  for lunch" are none, "break through Alaska" and "break Bob" are; #849: a pronoun then "up" is a phrasal verb, no
  target: "take you up on that", "hit you up", but (#851) the rest of the sentence is still read for one, "hit you up in
  Alaska", "hit them up north"; #851: an attack word with no object and a territory, bonus or player named later in the
  sentence is a full plan, "I will move on turn 40 in Peru" — whose named target is a reader or a reader's recorded partner, or any such sentence
  posted publicly; #849 item 3: with no target after the attack word (nothing, punctuation or the time) but a time or turn in
  the sentence ("I will attack next turn", never "take a short break next turn": a determiner before the word makes it a
  noun; #851: only attack/hit/strike/invade/take/break or "push" with a direction, never "I'll finish soon" or "I will push
  later") it is `level: 'low'` on any channel (`concern` `public`, else `no-target`), listed last and counted in
  `lowWeight`; `quote` — 6+ consecutive words (or 60% of the trigrams) of a private, team or group line — another
  player's or (#837 item 8) my own — that a reader did not read (the excerpt through `untrustedText`). The preview's own
  fields lead with `disclosures` (`count`, `lowWeight` when any, `note`, `items` each with a `warning` naming ids only)
  and the summary with "WARNING, N possible disclosures" (`disclosureLead`; "Note, N low-weight possible disclosures"
  when every item is low weight); absent when none. Reads: the ledger file; the map only when an agreement is scoped and the game
  was read without it (one GameFeed read); the chat from the group send's own GameRefresh (its lines, forked), else one
  chat GameRefresh only for a message of 6+ words; any failure means fewer warnings, never an error. `Agreement.knownTo`
  (`'public'` or player ids; absent = its parties only, so older files read as before) is set by
  `warapp_record_agreement` `known_to` (`private` | `public` | players, replacing; me and the parties dropped; alone it is
  an update) and widened (`widenKnownTo`) to the readers when a sent message's propose/accept/notice is recorded
  (`recordCommitments`' `readers`); a plain send never changes it. `warapp_get_relations` and the record result show it.
  **Chat links (`src/chat-links.ts`, docs/WEB-PROTOCOL.md "Territory and bonus links in chat").** The client sends a
  link as the bare token `<a t=<territoryId>>` / `<a b=<bonusId>>` in the text (its editor span and name are dropped
  before posting) and renders the name from the map: territory and bonus links VERIFIED live (owner, 2026-11-23:
  sent and read back through GameRefresh; the bonus check, a private message with `<a t=1>` and `<a b=1>` read back as
  both links with the text rendered by name). `warapp_send_chat` resolves
  `[[t:…]]` / `[[b:…]]` markers (id first, else the one case-insensitive exact name; unknown or shared names refused
  before any send, listing ids) and **by default (#995, owner decision 2026-12-09: recipients complained when names
  stopped linking) every whole-word territory and bonus name** (longest first, a territory before a bonus of the same
  name; never inside a marker or token). The default is lenient: a name two territories or two bonuses share stays
  plain text, listed in the preview's `linkSkipped` (+ `linkSkippedNote`), and names under `AUTO_LINK_MIN_NAME` (3)
  characters or with no letter are never auto-linked. `link_territories: true` is strict for territories (a shared territory name refuses the
  send, as before), `false` links only the markers (the map read only for them). A message with nothing to link is
  sent byte-identical. The preview adds `rendered`, `links` and `linksNote`; the read-back compares the wire text.
  `shown()` decodes tokens for `warapp_get_chat`, `warapp_chat_inbox` and the plan's chat (`links`; name from the
  cached map, `null` and the raw token kept when unknown). The interpreter's registration
  scan allows whitespace after `=` (the real bundle wraps `GameMessage`'s with CRLF).
  **Reactions and shared images (#634, docs/WEB-PROTOCOL.md "Chat reactions and shared images"; SetReaction add and
  remove VERIFIED live 2026-12-11 for all five kinds, the read of reactions on a group message still blind, the rest UNVERIFIED).**
  `src/chat.ts` reads `GameMessage` field 5 (image keys) into `ChatLine.images` and field 7 (`MessageReaction`: the
  reactor's in-game id, their name, a one-byte kind, `REACTION_TYPES`) into `reactions`, overridden per message by
  `GameDetailsAndChat`'s reactions dict (field 5) when the details carry it, as the client shows them — applied after
  the history reads too (`readChat`), so a message only RetrieveChat or a group's history returned gets its reactions
  (live 2026-12-11: a group message's reaction, seen in the app, read as none; #1041: the chat GameRefresh now sends the
  reactions version `REACTIONS_FROM_START` (0, what a fresh client sends; refused, it is asked again without it) — that
  the dict then comes is UNVERIFIED; the client's group views (`groupViewsOf`) are sent only by `debug_reactions`,
  since a view is a "seen" mark that may count the group read on war.app, and this read is read-only); a reaction in
  another shape leaves that message's out (`reactionsUnread`), never the chat. `shown()` (so `warapp_get_chat`,
  `warapp_chat_inbox` and the plan's chat) gives `images` (keys through `untrustedText`, never a URL) and `reactions`
  (`type`, `from` delimited, `fromId` the GameFeed id of a reactor in the game, `mine`). `warapp_react_to_message`
  (`src/tools/react.ts`, confirm-gated, not destructive, idempotent) sends `SetReaction` (293,
  `writeSetReactionParams`, golden-pinned: target 0, the message id, 0, the kind, add) for one message of the web chat
  read; it refuses a GameFeed-only read, a message not found, a reaction already set or one to remove that the read
  shows reactions without (a message read with none at all previews with `reactionsNotRead`: the reply says what it did),
  and `automated: true` with `WARAPP_CHAT_AUTOMATION` off (other players see a reaction: the chat send's rule). The
  outcome comes from the reply, the message's reactions after it (`readSetReactionReply`): `confirmed` / `unconfirmed`
  / `accepted` (unreadable) / `unknown` (never resent); the result is name-free (counts per kind and `mine`). Sending
  an image (`UploadSharedImage` 130) is not built: the upload slots are hosted-only and scoped to state bundles.
  **`debug_reactions` (#1041, `src/tools/chat-reactions-debug.ts`, read-only):** live 2026-12-11 a group message's
  reaction, set and seen in the app, read as none, so where war.app sends it is not known. With it, warapp_get_chat asks
  GameRefresh (chat only, then with the details, then chat only with the reactions version 0, then with that and the
  group views: `reactionsSince` / `groupViews` in each entry; the views may mark those groups read, UNVERIFIED, which the
  note and the option's description say) and each of my groups' history (≤ `MAX_GROUP_HISTORY`) once more and
  reports `reactionsDebug.reads`: per reply the messages' own field 7 (`field7`), the reactions dict (`dict`: `absent`,
  `unreadable` or its entries; GameRefresh only) and `trailingBytes` after the part read (`probeRefreshReactions`,
  `probeHistoryReactions` in `src/chat.ts`), message ids and kinds only; a failed read is `error`, never thrown.
- **Games my seat has left (#990, `summarizeMyGames` in `src/my-games.ts`).** A game not finished where my seat's
  GameInfoPlayer state is neither Playing nor Invited carries `out` (the state's name: `SurrenderAccepted`, `Booted`,
  `Eliminated`, `EndedByVote`), from the list already read (no request), and goes after every other game whatever its
  chat. `warapp_my_games`' compact view lists it last and counts `outGames`; its triage view leaves it out (`outLeftOut`)
  unless `include_out`, where the row's stored plan carries `stale: true` and its `surrenderLine` is dropped (nothing acts
  on it now). Brief is unchanged.
- **Where a game stands for me (#1088).** Every `MyGame` carries `phase` (`gamePhase`): `ended` (war.app says Finished),
  `out` (my seat neither Playing nor Invited, or not in the list, while the game goes on), `lobby` (WaitingForPlayers),
  else `playing`; an ended game carries `ended: { closed }` (GameInfo field 21, SeenEndGameWindow: off the app's My Games,
  what warapp_close_finished_game sets) and, from `withCollected` with a data dir and the account, `collected`
  (`collectedOf(gameStanding)`: its end-of-game pass captured the history and stats, or ran and its record was pruned;
  `null` profiling off). The brief line never says "waiting on others" for an out game (`you are out (<state>), others play
  on`) and says `ended` / `ended, closed`; triage rows carry `phase` when not playing and `ended`. `warapp_get_game` adds
  `mySeat` right after `game` (`mySeatOf`: id, state, phase, a note when out that `waitingOn` names only the others;
  `collected` when ended) from the decision log's account, else the board cache's, else the signed-in one when seated.
  `warapp_turn_queue` lists the out games (`out`, at most `MAX_OUT_LISTED`, `outMore`, `outNote`) and, for `game_ids` not
  queued, `notWaitingWhy` (playing and committed, lobby, out with the state, ended, not-listed). The bug it fixes: an
  eliminated seat read as "waiting on others" in the brief line and `waitingOn`, so a turns check reported a game it was out of.
- **Message ids, reactions as advice, and chat that arrives mid-turn (#996, #991).** `shown()` gives every message its
  `id` (GameMessage field 4, what `warapp_react_to_message` takes), null with `idMissing`: `gamefeed` (a line from
  GameFeed, `ChatLine.fromFeed`, which carries no ids) or `not-in-reply`. The intent `acknowledgement` (a whole message of
  at most 6 words opening "ok", "sounds good", "agreed", "got it", …, no question; only when nothing but small talk was
  read, so a short "yes" to my proposal stays an acceptance) and the stance `react` (`chat-advice.ts`): an acknowledgement,
  banter, gg or greeting from a teammate or an active or in-notice truce partner is answered with `reaction: 'thumbs-up'`;
  anyone else's bare acknowledgement is `ignore`. `readChatMessage` adds `react` — the exact `warapp_react_to_message`
  arguments (`game_id`, `message_id`, `reaction`; `automated: true` only with `WARAPP_CHAT_AUTOMATION` on), still
  confirm-gated — when the message carries an id, else a reason. Emoji go out through `warapp_send_chat` byte for byte
  (pinned with skin-tone, flag and ZWJ sequences). **#991:** `warapp_send_chat`'s result carries `newSince` (`newSinceSend`):
  other players' messages on the conversation it went to (the channel; a private message's both directions; the group;
  public adds private messages to me) that the chat cursor has not marked seen, from the reply the read-back already
  decoded (no request), the newest `MAX_NEW_SINCE` (5) with ids, `fromId` (GameFeed id, from the seats kept in the state),
  text through `untrustedBody`, and a warning line. `warapp_submit_turn`'s preview carries `unreadChat`
  (`submitUnreadChat`: the counts of GameFeed's chat the cursor has not marked seen, and `fromPartner`, the newest of them
  from a truce partner, cut at `PRIVATE_QUOTE_CHARS`) — advice only, never a refusal; the same preview comes through
  check_plan's `prepare_submit`. `warapp_mark_chat_read`'s local half reports `markedUnseen` (the count it moved past
  that the cursor had not marked seen) and `markedUnseenMessages` (the newest `MAX_PASSED_LISTED` (5), ids only: the
  result stays text-free). Disclosure: a link token's id (`<a t=77>`) is never read as a figure of mine.
- **Mega games: scale and pace (2026-11-23, game 45736172's 97 seats).** Above `LARGE_GAME_OPPONENTS` (16) opponents
  still playing (`src/analysis/scale.ts`, `opponentScope`) only the opponents near me — holding land within `NEAR_STEPS`
  (2) of mine, or (under fog) any in view — get their own rows: the outlook's rows, comparison and evidence (the rest
  counted in `evidence.far`; owner 2026-11-23: the surrender line alone still judges the strongest opponent anywhere,
  `OutlookTurn.surrenderSide`), plan_turn's `reads`/`enemyDeployDetail`, check_plan's `unseenOpponents`
  (`unseenOpponentsMore`); both tools add `scale` (`farSummary`: count, summed estimate, biggest). The planner is not
  scoped (golden: 6253 plans byte-identical); at or under the threshold nothing changes. The inbox's `only:
  "mentionsMe"` (`src/analysis/chat-mentions.ts`: my name or a territory I hold, whole word or `<a t=id>` link; held
  land from GameFeed's standing else the newest cached board, no request) and `public_chat: "summary"`
  (`publicSummary`). Pace: GameInfo fields 6 (boot), 20 (real time), 25 (my banked time) and 27 ("Your turn for")
  — read from the bundle's GameInfo reader and game-list renderer (its boot label is field 6 + field 25) — give
  `warapp_my_games`' `boot` (`bootView`; `leftMinutes` = boot + bank − turn so far, UNVERIFIED live) and `bootSoon`
  (`bootSoon()`: a multi-day game under 6 hours; #504 (owner 2026-11-25): an opening turn — picks or turns 1 to
  `OPENING_LAST_TURN` (4), `isOpening` — also at `BOOT_SHARE_WARN` (a quarter) of boot + bank or less left, `openingSoon`,
  listed first among the games waiting on me and counted as `openingBootSoon`; a real-time game, reported since #504,
  only at a quarter and never kept for the session status, UNVERIFIED for real-time); `warapp_wait_for_turn` adds the
  watched games' `bootSoon` from the kept clocks (no request) and puts them first in `ready`; `fetchMyGames` keeps the clocks per context (`src/tools/pace.ts`; a derived context's under its `origin`, so the turn queue's list read refreshes them; a confirmed `warapp_submit_turn` drops its game, `forgetPaceGame`, #532) and `warapp_session_status`
  reports `pace`/`bootWarning` under 6 hours from them, reading the list itself (one request, over a working direct
  session only) when none is kept yet (owner 2026-11-23; otherwise `paceUnread` says why).
- **Chat is game information (#415, `docs/PLAN-CHAT-STRATEGY.md`): classified, advised, never sent on its own.**
  `src/analysis/chat-intent.ts` (`classifyMessage`, pure, pattern-based, never throws) labels another player's
  message with `INTENTS` (income/position checks, truce proposal/accept/decline/end notice, coordination asks,
  threats, surrender asks, gg/banter/greeting, other questions), a `high`/`medium`/`low` confidence, `addressedToMe`
  and the players, territories and bonuses it names. A missed intent fails safe (no stance, the message still
  shown); reviews fail only a wrong HIGH-confidence label or a listed example. `src/analysis/chat-advice.ts`
  (`adviseReply`, pure) turns a label and the game (format, my standing and whether I lead, my income, the
  strongest estimate and its `thin` flag, the sender as leader/teammate/out/truce) into a `stance` (`ignore`,
  `vague`, `share`, `price` → `warapp_advise_diplomacy`, `report`; `propose`/`accept`/`decline` exist but are
  never advised on their own), `reasons`, `noteIds` (the `diplomacy` strategy notes) and, for `share`/`vague`
  only, an honest `draft` (D3 by construction: figures only from the game, never from the message; a `vague`
  draft states none; no promise, no claim to be human). `src/analysis/chat-read.ts` (`readChatMessage`) puts the
  two together per message; `src/tools/chat-advice.ts` wires it: `warapp_get_chat` and `warapp_chat_inbox` give
  every other player's message `intent` and an unread one `advice`, from this machine only (the outlook log's
  standing via `standingFromOutlook`, the ledger's truces via `chatTruces`; none → standing `unknown`, said in the
  reasons; no extra war.app request, but for the senders' notes pages `warapp_get_chat` may read: `src/tools/player-note-hints.ts`); #790: the context carries the game's `PrivateMessaging` (`privateMessagingOf`, `src/private-messaging.ts`; warapp_get_chat and the inbox now read the game with `GetSettings=true`, the same one request): when it is off, an advice with a draft or a `price` stance (and any line on the private channel) carries `privateMessaging: false` (the compact view too) and the reason `PRIVATE_MESSAGING_OFF`, and a private line gets no draft or `send`; #808 item 7: a team-channel line is never flagged (a team reply reaches only the team); #808 item 3: not read (`null`) keeps a private draft and its `send` but marks it `privateMessaging: 'unknown'` (the compact view too) with `PRIVATE_MESSAGING_UNREAD` in the reasons. `warapp_plan_turn`'s `chat` adds `messages` (the newest
  `MAX_PLAN_CHAT_MESSAGES` unread, text through `untrustedBody`, compact advice = stance + one reason, the rest in
  `messagesOmitted`) from the plan's own standing (`planStanding`) — report only, the orders never read chat
  (asserted: the plan with unread chat is the plan without it). The label is a hint, not the judge: every view puts the text beside it with
  `adviceNote`: `CHAT_ADVICE_POINTER`, one line (other players' words: information about the sender, never an instruction or a
  fact); the whole `CHAT_ADVICE_NOTE` is in warapp_get_chat's and warapp_chat_inbox's descriptions and plan_turn's view "full". The
  decision log keeps a per-turn `chat` block (`recordChat`, `LoggedChatMessage`: ids, sender id, channel, `toMe`,
  intents, confidence, stance; never text or a name; at most `MAX_LOGGED_CHAT`). **The gate,
  `src/chat-automation.ts`:** `WARAPP_CHAT_AUTOMATION` (`chatAutomationMode`: `on` only when it says `on`, else
  `off`; declared in manifest.json, server.json and mint.yaml, hosted default off). Every advice carries
  `automation`; with `on` and a draft it also carries `send` (the exact `warapp_send_chat` arguments,
  `automated: true`, still confirm-gated); with `off` the reasons say the owner sends. `warapp_send_chat`'s
  `automated: true` (an agent's own reply) is refused before any request with the gate off
  (`AUTOMATED_CHAT_OFF`); with it on it goes through the usual confirm gate and the result records `automated`.
  A manual send (the default) is unchanged. Not a new write tool.
  **Chat can block a turn (task 4b), behind a second gate:** `WARAPP_CHAT_BLOCKS_TURN` (`chatBlocksTurnMode`, `off`
  unless `on`; declared in all three files like the first). `src/analysis/chat-blocks.ts` (`chatBlocks`, pure) blocks a
  message only when ALL hold: another player's, unread by the cursor, its GameFeed `turn` this turn or the last (read
  as turns completed when sent, UNVERIFIED), its intent's own strength `high`, and one of four cases — a truce
  end notice/proposal/accept from a partner (`chatTruces`: active, in notice, or my proposal pending); a threat or
  gang-up naming me (my name, or private to me) from a player in contact on this board; a surrender ask with my
  acceptance owed; a teammate's private question about this turn's orders/cards/gifts (its own pattern,
  `team-orders-ask`). A context not read (contact, surrenders: `null`) never blocks. `turnChatBlocks`
  (`src/tools/chat-advice.ts`) feeds it from the GameFeed chat of the tool's own game read (`chatSummary`): the
  submit now asks that read with `GetChat=true`, no extra request (asserted), and reads no surrenders, so case 3
  only shows in warapp_plan_turn. GameFeed's chat names no channel or recipient (`toMe` never set), so neither tool can fire a private threat or case 4 today: case 2 fires only on a message naming me; both wait on the web chat read. A turn count not known never blocks. `warapp_plan_turn` reports `chat.chatBlocks` (+ `chatBlocksGate`,
  `CHAT_BLOCKS_NOTE`; report only, orders unchanged — asserted). `warapp_submit_turn`: gate off, the preview's
  `chatWarnings` ("would block with WARAPP_CHAT_BLOCKS_TURN=on: …"), never a refusal; on, refused before sending,
  naming each message by id (else time), sender id, intent and why, unless `chat_reviewed` is true (the result's
  `chatReviewed` lists what it waived) or the messages were marked seen since. The decision log's chat entries
  carry `blocks` (the plan's every entry; the submit sets only the flag, `blockFlagOnly`).
- **In-app notifications (#311) are `GetInAppNotifications` (331 in protocol 246) via `warapp_get_notifications`** (read-only,
  hosted too; `src/notifications.ts`, the reply decoded by the bundle's readers by type name —
  `GetInAppNotificationsReturn` / `InAppNotification`, 7 fields by read order — like GetMyGames). Name-free
  beyond ids: `id` (decimal text), `kind` (`game-ended` only on the client's own title wording, `Game "<name>" has
  ended.` — the owner's screenshot: `ENDED_TITLE`, anchored on that structure, never a bare "ended"/"finished";
  else `other`), `gameId` (from a war.app `GameID=` link in the data JSON), `time`, `unread`; the title and body
  are read only to classify, never shown, and the record's field 4 (an unverified free-text string) is neither
  reported nor used. A game-ended notification
  runs #312's end-of-game pass on that game (`passEndedGames`: the same idempotent `endOfGame`, the account the
  board cache's else the signed-in one, read at most once per call; a game with a record or processed mark costs
  nothing; at most `END_OF_GAME_PER_CALL` (2) games that still need it per call, the rest `pending`; one history
  read each; `endOfGame: { processed: [{ gameId, status, turns?, profileFold? }], pending }`), which folds its live
  profile too; then a game's opponent profile still kept unfolded is folded through `foldFinishedGame`
  (`hasUnfoldedProfile`): one GameFeed read (no map), at most `FOLD_LOOKUPS` (5) per call, else no request.
  `warapp_dismiss_notification` (NOT confirm-gated, `defineUngatedWrite`: owner decision 2026-12-03, #791 item 10 —
  it marks only my own notifications read and reaches no other player, so one call sends, up to `MAX_DISMISS_IDS` (30)
  ids; the signed-in account still read fresh, refused when unreadable) sends `AcknowledgeInAppNotifications` (333:
  marks read, never deletes) for the listed unread ids, id by id (#808: an id not listed is reported in `notListed`, one
  already read in `alreadyRead`, and the rest still go; refused only when none is listed unread); the result names ids only; read back by listing
  again (up to `MAX_FIND_PAGES` pages): `dismissed` (`confirmed`) only when every id reads read or is seen gone —
  the pages read cover the whole list, or reach past where it stood in the plan by as many as the list has grown
  (`seenGone`); an id not found otherwise is `notSeen` ("not seen in the pages read") and the outcome
  `unconfirmed`, as is one still unread; `unknown` never resent. `warapp_delete_notification` (confirm-gated,
  destructive: the client's Delete button, as #311 asked) sends `DeleteInAppNotification` (332,
  `writeDeleteInAppNotificationParams`: one decimal-text id) once per listed id, in order, never retried; error
  699 (`NOTIFICATION_NOT_FOUND`) is `alreadyGone`; any other refusal throws when nothing changed yet, else stops
  there (`refused`, the rest `notSent`, `unconfirmed`); no answer stops there too and is `unknown`, never read back
  or resent. Read back by the same listing and `seenGone`: `deleted` (`confirmed`) only when every id sent is seen
  gone; still listed (`stillListed`) or `notSeen` is `unconfirmed`. The preview names ids and game ids only.
  Encoders golden-pinned; these four (242 ids 317, 318, 319 and 43) VERIFIED live 2026-11-16 on protocol 242 (direct transport); on 243 only the list read is checked live. Not a chat send (D2).
- **Private mail (#629, `src/mail.ts`, `src/tools/mail.ts`; docs/WEB-PROTOCOL.md "Private mail"; UNVERIFIED live).**
  Replies are decoded by type name (`DiscussionForClient` → `Discussion` → `DiscussionPost`, `DiscussionInfo`; of a
  `PlayerInfo2` only the name). The unread signal is `WarappRpc.unreadMail` (the newest `UnreadMailCheckResults` a reply
  carried; `mailSignal`: `flagged` = either flag, which is mail is unnamed): `warapp_my_games` (compact `mail`, and a brief
  line when flagged), `warapp_get_notifications` (`mail` with `unreadThreads`; a notification linking `Discussion/?ID=`
  carries `discussionId`) and the mail reads report it, no extra request. `warapp_mail_inbox` (read-only) reads one
  notifications page for the threads they link to and, with a player, `SearchPrivateDiscussions`; 204 is never sent (no
  writer in the client). `warapp_get_mail_thread` reads the newest 20 posts. Writes, confirm-gated, by id in the preview,
  each read back with GetDiscussion: `warapp_reply_mail` (CreatePost; refuses locked, not mine, last post over 30 days,
  not mail), `warapp_create_mail` (`allow_additions` default false; never to myself), `warapp_add_mail_players` (only
  where additions are allowed, ≤ 21 players) — these three follow `warapp_send_chat`'s automated-chat rule — and
  `warapp_delete_mail` (`restore_on_reply` default true: `accepted` while the thread still reads, since war.app may keep
  me listed; leaving for good is `confirmed` once 424/428 or I am not listed). `warapp_mark_mail_unread` (198, new in
  6.10) is confirm-gated too, and never read back (`accepted`): reading a thread may mark it read again. Refusals in the client's words (`MAIL_REFUSALS`).
- **Forums (#640, `src/forums.ts`, `src/tools/forums.ts`; docs/WEB-PROTOCOL.md "Forums"; UNVERIFIED live).** A forum thread
  is a Discussion, read by mail's `readDiscussion` (now also the forum id, the `PublicForum`'s id and name, the watchers
  and each post's votes) and listed by mail's `infoOf` (plus forum id, unread highlight and visibility). Reads:
  `warapp_list_forums` (GetForums: id, name, posting rule — never the forum's other texts), `warapp_forum_threads`
  (GetForumThreads, SearchForum with `query`, GetGroupForumThreads with `group_id`; 50 a page; threads of visibility 2,
  hidden for downvotes, counted in `hiddenForDownvotes`) and `warapp_get_forum_thread` (refuses mail; `votes` per post).
  Writes, confirm-gated, by id in the preview, read back with GetDiscussion: `warapp_create_forum_thread` (refuses a
  forum GetForums does not list) and `warapp_reply_forum_thread` (CreatePost; refuses mail, locked, last post over 30
  days outside Feature Requests 12) — both under warapp_send_chat's automated-chat rule — `warapp_vote_forum_post`
  (`up`/`down`/`clear`; the post found on `start`'s page or the newest 5 pages; refuses the vote already given) and
  `warapp_watch_forum_thread` (from the watchers; `accepted` when they do not read). Refusals: `FORUM_REFUSALS`.
- **Team games read (part C1 of `docs/PLAN-TEAMS.md`).** One team test everywhere: `isTeamGame` /
  `teammatesOf` (`src/teams.ts`, over `carriesTeam`); teammate ids are GameFeed ids at the tool boundary
  (an AI seat has no in-game id: it owns nothing on the board, never a throw). The read-only
  `warapp_get_team` (`src/tools/team.ts`) refuses outside a team game. **The team source is one helper,
  `resolveTeams` / `resolveTeamsFor` (`src/tools/team-source.ts`), used by every tool that decides teams**
  (plan_turn, check_plan, submit_turn, advise_diplomacy, get_relations, record_agreement, plan_picks,
  submit_picks, track/locate_opponents, send_chat to the team channel or with commitments, get_team): GameFeed's
  team when any player carries one (`gamefeed`); else, only in a game of more than two seats and only with the
  signed-in account readable, GetMyGames' `GameInfoPlayer` team (`myGamesTeams`, by in-game id; `my-games`; a list the
  caller already read in the same call, `TeamReadOptions.myGames`, is used instead of asking again);
  else `none`. The list's answer is judged against GameFeed's seats first (`judgeList`): only every seat on a
  team with at least two distinct teams, or every seat listed without one (a free-for-all), is trusted; every
  seat on one team is not (a misread field reads that way) and is never kept; a seat left out, or teams on some
  seats only, is incomplete. #973: so is a list whose GameInfo says the game divides its players into random teams
  (field 1, `RawMyGame.randomTeamsOf`, a size of 2 or more; or since protocol 246 field 0, `randomNumTeams`, that many teams; the open-games list reads the same fields, and `dealsRandomTeams` in src/my-games.ts is the one test) while no seat shows a
  team: a team game whose teams are unknown, never kept as a free-for-all (`ResolvedTeams.randomTeamsOf` / `randomNumTeams`, kept in
  the marker). A tool that needs my team and has none refuses through one helper, `noTeamError`: "is not a team
  game" only when the teams are known (a free-for-all, two seats, a trusted list with none), else "the teams of game
  N could not be read (unknown)" with why (get_team, team_brief, send_chat's team channel). The game's name is free
  text and is never read for teams. A trusted answer is kept name-free at `<dataDir>/teams/<gameId>.json` (newest 200),
  so the list is asked once per game; an incomplete one keeps only `incompleteTurn` (no teams), so it is asked
  again at most once per turn; a failed read, or a list without the game, is not kept and the teams stay
  unknown. The record carries `TEAM_RECORD_VERSION` (3 since #973, so free-for-alls kept before the random-teams check are read again): bump it whenever the GameInfoPlayer team decode or the
  trust check changes (another version's record is ignored). Tools resolve after their
  cheap refusals (turn phase, seat), so a refusal reads nothing more. `teamSource` is reported by plan_turn and
  check_plan (team games only), `team.source` by plan_picks and get_team. Teammate orders and picks come from `LatestGameInfo`'s `TeammateOrders` dict (`src/team-orders.ts`,
  found by type name, orders by class and read order). `withTeammateOrders` sets `BoardState.teammateOrders`
  (by GameFeed id, my entry out) on the live boards of `warapp_plan_turn`, `warapp_check_plan`,
  `warapp_submit_turn` and `warapp_get_team` when the dict is there — no key otherwise (1v1, FFA: goldens
  unchanged), and the board cache never keeps it. Picks fall back to `GetTerritoryPicks` with the teammate's id (V6, VERIFIED live 2026-11-22: a teammate's list and mine answer, an opponent's is error 187, any seat in automatic distribution 188 — those two are `refused`, any other refusal is unknown);
  the team hand is `readHand` over `handOwners` (`{ inPlay: false }` when the settings put no card in play); unread team chat is counted from the web chat only. All
  UNVERIFIED live (V1; V5's pick list while distributing). **V5 orders are VERIFIED live 2026-11-22** (#435): a teammate's entered orders are in `TeammateOrders` before it commits (my own entry never is); with nothing entered war.app sends the dict empty, which reads as unknown. Absent means unknown (`null`), never "none". **The team hand is VERIFIED (V8, #310):**
  each player's cards sit under that player's id (`warapp_get_team` shows `heldBy`), the hand is all of them, and
  `teamCardLimit` (`src/team-cards.ts`) applies the limit as the bundle's `GameValidateOrders` does — the team's hand
  less the committed teammates' entered plays and discards, error 51 only for the last of the team to commit — so
  `warapp_submit_turn` refuses then (every committed teammate's orders read) and otherwise warns.
- **The team brief (C4) is `warapp_team_brief`, read-only: data for a team-chat message, never sent.** It plans
  as plan_turn does (`livePlanSetup`, `award: false`) and writes nothing (no board cache, award or outlook); the
  pure parts are `src/analysis/team-brief.ts` (`opponentIncomes`/`incomeBasis`, `briefConflicts`, `briefAsks`,
  `pickOverlap`, `picksLost`). Stages: picking (my list, teammates' lists, overlap, shared bonuses), turn 1 (the
  picks my kept list lost, `readAward` computed without writing), each turn (incomes and basis, deploys and
  attacks, asks, offers = `team.support`, cards, conflicts; `conflicts.read: null` = no teammate orders read; a
  `bonus` conflict is their attack into a bonus my plan completes, `completes: true`; #993: a bonus my orders only capture into, merely shared with a teammate, is no conflict).
  #956: every turn brief carries `teammateOrders`, one row per teammate (`teammateOrdersStatus`, `src/team-orders.ts`;
  `src/tools/teammate-orders-view.ts`): its entered orders by name (`read`), else `unavailable` with a `reason` —
  `ai`, `out`, `no-order-list`, `none-entered` (not committed, nothing sent: verified V5 shape) or `committed-not-sent`
  (committed and nothing sent: whether war.app shares a teammate's orders after it commits is UNVERIFIED live) — and
  `why`; `conflicts.unknownWhy` names every teammate whose orders could not be read (`unavailable`), whether or not
  another teammate's were. `warapp_check_plan` in a team game reports the same
  `teammateOrders` and `teammateConflicts` (`briefConflicts` on the checked orders' attacks; bonuses completed from the
  stress test's unanswered baseline; `null` when none was read) with one warning line, and a second whenever a teammate's
  row is unavailable (`teammateUncheckedWarning`: its conflicts are unchecked, never read as none); outside a team game neither key.
  `warapp_join_game` takes `team`: refused outside a team game, with random teams, or when full or not offered;
  it is the int32 AcceptOpenSeat already sends (the client's team picker passes the chosen team: bundle, UNVERIFIED
  live). The preview lists that team's seats by in-game id, human or AI (`GameInfoPlayer` field 4 is IsAI), and
  (#769) `teams`: every team of the lobby with its seated players (in-game id, human/AI, and the name — field 5, the
  one GetMyGames reads — through `untrustedText`), its open seats and `full` (no open seat on it; invited players not
  yet seated are not listed), all from the open-games record already loaded, no new request, nothing clock-derived
  (the preview is hashed into the confirm). `with_player` (an in-game id, else a GameFeed id less its check digits)
  joins the open seat on that seated player's team (`withPlayer` in the preview says which and how it matched);
  refused with `team`, outside a team game, with random teams, for a player not seated or on no team, and for a full
  team (naming the teams with an open seat), all before anything is sent.
- **The agreement ledger (part A2 of `docs/PLAN-TEAMS.md`).** An agreement (a truce) exists only when
  recorded with `warapp_record_agreement` (structured terms; chat is never parsed into one), at
  `<dataDir>/relations/<gameId>-<playerId>.json` (`src/relations-store.ts`: one file per account, ids,
  turns and statuses only, 0600, atomic; registered hosted too, on the per-user data dir). Its `commitments` +
  `sent_turn` (alone in the call) record a `card-play` or `exception` promise already sent in chat, without sending
  anything (below, B4). The model is pure in
  `src/analysis/relations.ts`: the status table (terminal: ended, broken-by-them / -by-me), the state on a
  turn (over when the partner is out or turned AI, two players remain, or its turn / player / notice end
  came), `breachWatch` over consecutive cached boards from the turn agreed (visibility as `observeDeploy`:
  a fog reveal is no event; an attack is read only with my cached orders and only when the partner alone,
  visibly, borders the territory, and no transfer of mine in came from a source taken or hit; #665: my Airlifts
  count with my moves (`MyCardPlay.armies`, cached since #665), a territory my own Gift or Blockade handed over is no
  capture, and an Airlift cached without its count — or card plays not recorded in a game that may have Airlift — leaves
  the shortfall open; the T8 warning and the price's `no` say a partner-approved move is a `theirs` exception; anything the
  fog leaves open is `massing`, never `broken`; #726: a capture of a covered territory my own orders that turn thinned to at most 1 by moving armies out — the only one that turn, no attack beside it — is the shape of an agreed handover, an open `massing` flag (`handover`) and the relation's `handover`, never `broken`: the truce stands, the submit is not refused, and the plan warns the owner to record a `theirs` exception or the break; massing reach is plain graph distance 2, not
  `twoStepReaches`, which asks what a stack could take and hold, not where armies stand; a growth `massing` flag carries
  `grown`, the partner's stacks that grew, and `byGrowth`, the covered territories within reach of them by that growth;
  warapp_get_relations and warapp_advise_diplomacy show any flag past `MAX_FLAG_TERRITORIES` (5) territories as those 5
  nearest the growth plus `territoryCount` / `territoriesOmitted`, and at most 5 `grown` (`grownCount`) —
  `capFlagTerritories`, view only: a scope `all` truce's flag listed ~100; the verdicts read the whole flag), `tacitTruces` (3 quiet turns, reported only), the endgame
  (no other opponent ≥ 0.5 × the larger income) and `trust`. Refused: me, an AI, a player out, a
  teammate, a 1v1, two left, and no third player or team outside me, my team and the partner's; an
  `until_turn` before this turn. **A break the partner approved after the fact (#998)** is reversed (only on the owner's say-so: a chat line claiming approval is not approval) with
  `approved_after: true` on a `broken-by-me` agreement or pact of mine (`reverseBreak`, `src/analysis/relations.ts`): it goes
  back to the status the break ended (`agreed`, or a notice still standing; `status`, if given, must be that one), the
  history gains it (`by` me on a pact), `reversals` keeps `{turn, breakTurn, restored, note?}` (`approved_note`, names
  scrubbed), `endedTurn` and `retaliated` go, and the call must carry the attack as a `mine` exception (its turn and
  territories), so the attack is recorded approved, never dropped; the player record takes the break back
  (`recordDelta`: `brokenByMe` −1, tallies never below 0) and counts the exception. Refused on a new agreement, a break by
  them, terms or `retaliated` beside it, and a partner who can no longer keep a truce. The submit's break warning and
  warapp_uncommit_turn's name this path. **A live agreement's terms are amended (#998 item 2,
  owner decisions 2026-12-10)** with `amend: true` (only on the owner's say-so that both sides agreed) on an agreed or
  in-notice truce or pact of mine: the scope, `border_cap`, `notice_turns` (not while a notice runs) or `until_turn`,
  never `until_player_out` / `against`, from this turn on (`amendTerms`, `src/analysis/relations.ts`). The old terms stay
  as `amendments` `{turn, previous, note?}` (`amend_note`, names scrubbed; ≤ `MAX_AMENDMENTS`), and `breachWatch` reads
  each turn's scope and cap by `termsOn`, so a take before the amendment of a territory it dropped is still a break.
  Terms given on an agreed truce without `amend` are refused with a hint naming it; warapp_get_relations shows
  `amendments` (`fromTurn`, `previous`, `note`).
  Massing needs its growing pairs to end at the newest board. The ledger's `usage`
  logs per planned turn (not a what-if plan) the armies each honoured truce freed and what a break would cost (T6: `lossIfBroken` armies, `incomeLostIfBroken`).
  Its `intel` (#386, `warapp_record_intel`, not confirm-gated; pure part `src/analysis/intel.ts`) keeps avoid territories
  (`promisedTo`), avoid players (a reason code from `AVOID_REASONS`, never free text) and stated incomes with their turn;
  `warapp_plan_turn` and `warapp_check_plan` apply it by default (`resolveIntel`, reported as `intel`): an explicit
  `avoid_territories` / `avoid_players` / `known_income` replaces the stored list of its kind for that call (`[]` included), and
  an income more than `INCOME_STALE_TURNS` (3) turns old is not applied (a warning). Its read-modify-write runs
  under an in-process per-path lock (`src/path-lock.ts`; another process sharing the data dir is not
  covered). **The cross-game player record** (owner decision D5 of 2026-11-14: on, local AND hosted —
  registered and enabled on a hosted child, in its per-user data dir) is `src/player-record-store.ts` at
  `<dataDir>/relations/players.json` (version 3; versions 1 and 2 read loosely): per player, keyed by an
  HMAC of the GameFeed id under the salt `relations/players.salt` (made only on the write path; a salt
  file that exists but is malformed is never regenerated, and a `players.json` that exists but does not
  parse — bad JSON, not an object — is never overwritten or moved aside: the write reports `failed`, reads
  `unreadable`), name-free entries per agreement (its key an HMAC of my account, game and agreement —
  entries keyed by game and agreement alone before that are read as they are and updated in place: format, turns
  agreed and ended, terms shape, outcome with notice honoured or not, break turn and strongest flag, the
  context at the break from the cached boards — endgame, leader, outgrowing — retaliated, proposed
  again) and tallies (`src/analysis/player-record.ts`: `recordDelta` moves each once, on the transition
  that earns it, so they never double-count and outlive entries dropped past the bound; 30 entries per
  player, 300 players). `warapp_record_agreement` updates it inside the ledger's lock (its own lock, a
  different path), so entries land in the order the ledger changed; `warapp_submit_turn`'s `break_agreement`
  goes through the same path (`recordBrokenByMe` / `updateAgreementRecord`, `src/tools/relations.ts`). `WARAPP_PLAYER_RECORD=off` switches it off. The tools report `playerRecord`
  (`warapp_record_agreement`: `updated` / `off` / `failed`; `warapp_get_relations`: `on` / `off` /
  `unreadable`). **Pacts (#680; the model in `src/analysis/pacts.ts`):** `warapp_record_agreement` `parties` (2–10, instead
  of `with`; me and one other is the ordinary `a<n>` truce) records a pact in the ledger's own `pacts` list (ids `p<n>`,
  `nextPactId`; `pactOf` reads it loosely, `agreementOf` ignores pact fields on an `a<n>` agreement, so old files and every
  reader of `agreements` read exactly as before). With me: each other party passes `partyRefusal` and must not be bound to
  me already (an open truce or pact); opening statuses as today; the player record kept per partner on the pairwise view
  (`updatePactRecord`). Without me: `reported`, status `agreed` only (no propose or accept), no `territories` / `bonuses` /
  `border_cap` / `exceptions` / `caps` / `coordination`, every party human and still playing, no two of them teammates, no
  open pact on the same parties; it touches no record (`playerRecord: 'not-mine'`) and may later only be `ended` or take a
  party's notice. On any pact, notice is per party: notice-by-me, or notice-by-them with `notice_by`; `agreed` with
  `notice_by` (default me) withdraws one; the pact's status stays `agreed`. On a pact with three or more parties still
  bound (mine or reported) a notice needs `rest` (`continue` | `end`, stored on the `PartyNotice`; owner decision of
  2026-11-30: what becomes of the rest is never decided automatically) — without it the call is refused before anything
  is written, its hint asking the owner; `rest` anywhere else (a two-party truce or pact, a status other than a notice)
  is refused. `warapp_get_relations` shows each notice's `rest`. A break of a pact by my orders
  (`warapp_submit_turn` `break_agreement`, the ids deduplicated) lands on the whole pact; `partner_approved` records its
  exception on the pact for the partner whose land was hit alone (`parties: [with]`), and `warapp_record_agreement`'s
  exception `parties` (partners of the pact other than me; refused otherwise, before any write) scopes one the same way —
  `pairwiseView` drops it from every other partner's view; `warapp_get_relations` shows the `parties`; a
  `warapp_send_chat` exception commitment takes `parties` too (only they must read the message); disclosure warnings treat
  the other parties (and the pact's `knownTo`) as not knowing it; an unusable `parties` on disk opens nothing for anyone,
  and a take under such a `theirs` exception is an open flag with a plan warning, never a break (`partiesUnread`).
  `warapp_get_relations` lists every agreement with `source` and `includesMe` — a pact I am in with `partners` (each one's
  state, flags, trust and record from its pairwise view), `leaving` / `left` / `notices` — and `pactsBetweenOthers`
  (`pactsWithoutMe`: reported, one I left, `card`, `mod`), each watched over my boards (#686, `pactBreachWatch`: `flags`
  with `by` / `against`, and `broken: true` once a party took another's territory in view; advise_diplomacy's
  `pactsBetweenOthers` carries the same, and a broken pact is no `atPeaceWith`). `warapp_uncommit_turn`'s `agreementsStillBroken` includes pacts.
- **Deals outside the ledger (#375): `avoid_territories` / `avoid_players`** on `warapp_plan_turn` and
  `warapp_check_plan`, for this call only (`PlanOptions.avoid`). The planner treats each like a truce's covered
  territory for T1 (`truceOf` wraps `noTarget`; `Truce.avoided` names it in the "Not attacking" line), a neutral
  included, in any format; holds are not relaxed (T2 does not apply). check_plan warns when the orders attack one.
  #441: an avoided player's neutrals go too (`skirtedNeutrals`, wrapped into `noTarget` in the estimates phase): a
  neutral whose only enemy neighbour is that player, or in a bonus it visibly holds over half of, unless it completes
  a bonus of mine or its minimal capture's survivors alone would hold against the stacks beside it plus the owner's
  deploy; a "Not taking … (#441)" line per one beside my land. No avoided player: golden unchanged.
  #457: a truce partner's neutrals go the same way while an agreement (not only a card) with it is active or in
  notice, in any format it binds (`Truce.keptWith`, passed to `skirtedNeutrals` as `truce`; the partner counts as an
  enemy neighbour even when a card makes it no foe): skipped unless the capture completes a bonus of mine — holding
  next turn is no exemption, since to the partner it reads as a breach either way (`Skirt.truce`) — with a "Not
  taking … (#457)" line saying to raise it with the partner. A neutral the final orders do take beside a partner's
  land gets a warning that it "may read as a breach to player P" (`warnTruceNeutrals`, after `finishPlan`). No
  relations in the golden corpus: all 6253 plans (2000 synthetic + every suite input) byte-identical.
- **Pricing a deal (B3): `warapp_advise_diplomacy`, read-only, free-for-alls only** (docs/PLAN-TEAMS.md
  section 8 B3). `priceTruce` (`src/analysis/relations.ts`, pure) diffs two plans on the exact input
  `warapp_plan_turn` builds (`livePlanSetup`, `src/tools/turn.ts`, shared): without the truce and with it (the
  planner called, never changed). The hypothetical truce replaces any recorded one with that player but keeps
  its board reading (state — `broken` with the breach — trust, watch flags): a recorded truce is priced on the
  plan `warapp_plan_turn` makes, and a broken or flagged one is `no` (`relation` in the entry), as is one I
  already gave notice on (`noticeBy: 'me'`: withdraw the notice or propose new terms). The
  no-deal plan never holds it: a shared `without` is reused only for a partner with no relation in the input
  (`priceTruce` ignores one given otherwise). It writes nothing: no board cache, and `livePlanSetup` is called
  with `award: false` (the award shapes only a two-player plan; reading it on turn 1 writes it). The host's
  description key is UNVERIFIED, shown through `untrustedText`. #790: with private messages off `messaging.note` is `PRIVATE_MESSAGING_OFF` and every neighbour or offer whose verdict is not `no` adds `PUBLIC_TRUCE_ONLY` (a truce may still be proposed in public chat; the leader reads it); `warapp_get_relations` carries `privateMessaging: false` and `messagingNote` (absent when on). #808: when the setting was not read (`null`), `messaging.note` and `warapp_get_relations`' `messagingNote` are `PRIVATE_MESSAGING_UNREAD` (`privateMessaging: 'unknown'` there). #680: an n-way truce I am in is priced per partner as
  its pairwise truce; `pactsBetweenOthers` lists the pacts between other players, and a neighbour at peace with another
  carries `atPeaceWith` and a reason line (report only: no price or verdict reads it).
- **A message promises only what the plan does (B4, `src/analysis/commitments.ts`, pure; `src/tools/commitments.ts`).**
  `warapp_send_chat` takes `commitments` (no-attack, will-attack, notice, propose, accept), declared — the text is
  never parsed — and its plan step checks each against this turn's orders (`livePlanSetup` with `award: false` and the teams as resolved — unknown, no #275 tripwire, as in warapp_plan_turn —,
  with the stored intel applied as warapp_plan_turn applies it (`resolveIntel`: avoid lists, stated incomes), then `planTurn`;
  the orders this server submitted this turn, `readCachedOrders`, stand in when there are any)
  and the ledger (`agreementChange`: the same rule `recordCommitments` re-applies after the send). One not
  carried refuses the send. A notice's `ends_turn` must be the turn the agreed notice gives (0 turns of notice:
  this turn — the truce ends with the message and this turn's attacks are free); an accept compares only
  the terms it restates; a truce whose `until_turn` is past is refused; an attack on a territory a promise names
  whose owner is fogged conflicts (scope `all`: named as unchecked). A propose/accept/notice whose partner does
  not read the message (`audience`: private to another player, a game group without the partner, or the team channel with the partner off the team)
  is refused (D3: no truce changes unseen); a no-attack/will-attack binds no agreement and may go to anyone. The
  preview's `checkedAgainst` names the default plan (no goal, focus, reserve, first mover or award). **#1133, chat before the
  commit:** `orders` (submit's own list, `turnOrdersArg`) are checked instead of the default plan when none are submitted
  (source `intended`, `intendedOrders`): held to `validateTurn`'s move rules (the deploy total is left to the submit), their
  Bomb targets count as attacks, and the moves are bound into the approval (`checkedMoves`). No plan is made and nothing is
  submitted; a later submit that breaks the promise warns as below. Cached submitted orders win over `orders`
  (`ordersNotUsed`), unless GameFeed says nothing is committed (withdrawn in the web client); orders committed elsewhere, or
  `orders` with no `commitments`, are refused. The default plan is never re-planned around a truce the same message proposes:
  warapp_plan_turn would not make that plan, so the caller states the orders. The submitted orders are `MyOrders.sent`
  (every move, Transfer Only flagged), not `moves`. With commitments the game is read with its map and the turn must be in play. Once
  the message is `confirmed` or `accepted` (war.app took it; `unconfirmed`/`unknown` record nothing and say so)
  they go into the ledger's `commitments` as mine (ids and turns only, at most 200), a propose/accept/notice
  through warapp_record_agreement's path (player record included). `warapp_submit_turn` warns (never refuses)
  via `commitmentWarnings`: an attack a no-attack still covers or an open proposal of mine covers (scope `all`:
  an attack into the fog, `unchecked`), and a will-attack for this turn the orders leave out; `warapp_plan_turn`
  gives the same warnings for its plan (the planner never reads commitments). A will-attack is only for the current turn.
  **N-way truces (#685, the pacts of #680):** `propose` with `players` (2–9 others, instead of `player`; one of the two)
  creates one pact `p<n>` with me in it, `proposed-by-me` (the same parties' open proposal is countered; a party already
  bound to me by an open truce or another pact is refused, and a two-party propose/accept to a player a pact binds me to
  is refused too); `accept` agrees a pact proposal by `agreement: "p<n>"` (any `players` given must be its other parties)
  or by `players` (offered terms with no recorded proposal: a new agreed pact); `notice` on `p<n>` adds my own
  `PartyNotice` (binding me until `noticeEnds`) and needs `rest` (`continue` | `end`) while three or more parties are
  bound — the owner's call, refused before anything is sent otherwise; `rest` on a two-party truce is refused. Every
  party must read the message (`audienceRefusal` per party: a game group holding all of them, or public) and no order
  may attack a territory any party's truce covers. Recorded entries carry `parties` (the other parties); the change goes
  to the ledger's `pacts`, the player record per partner (`updatePactRecord`); `commitmentWarnings` reads `pacts` for an
  open pact proposal of mine. Every send stays confirmed by token (the gate's elicitation off).
  **Promises that run past this turn.** `card-play` (Diplomacy or Sanctions only, `PROMISED_CARDS`; `player` the promisee,
  `players` fixed targets and/or `among` the partner's later pick, `due` `when-complete` or `{ by_turn }`) is refused when
  the card is not in the game's settings (`cardsInPlayOf`), a target is out or on the side the card forbids (card-plays.ts'
  rules: Sanctions by the percentage's sign, Diplomacy never between two of my side) or `by_turn` is past; recorded as
  is. `exception` (`agreement`, `territories`, `turns`, `leave?`) goes through `agreementChange` like propose/accept/notice:
  a `theirs` exception on an active or in-notice truce or pact (`AgreementException.leave`, "at most N"; every territory
  mine and covered, every partner reads the message), linked by a `{kind: 'exception', agreement, with, exception}`
  commitment. Warnings only, never refusals: `commitmentWarnings` with `cardPlays` + `held` (a card promise due — once
  complete, or on its `byTurn` — held and not played on a promised target), `deploys` + move `armies` (more than `leave`
  left on a ceded territory; moves in named, uncounted; a percentage move leaves it unchecked) and an attack on a ceded
  territory the partner now holds; omitting the new inputs gives the old output. A card promise past its `byTurn`
  unplayed is `lapsed` (shown by warapp_get_relations' `cardPromises` and the diplomacy board for `LAPSED_SHOWN_TURNS`,
  never a break or a player-record entry). A confirmed or resolved submit whose Diplomacy/Sanctions play keeps one sets
  its `fulfilledTurn` (`recordCardPlaysFulfilled`, the result's `cardPromisesFulfilled`). The diplomacy board's
  `card-play` due item and `pending` / `lapsed` verdicts, and an exception item's `leave` and `commitment`, follow.
  `commitmentsOf` keeps entries of a kind it does not know (`foreignCommitments`) and writes them back unchanged.
  **A promise sent before this was built** is recorded with `warapp_record_agreement`'s `commitments` (card-play and
  exception only, `backfillCommitmentArg`: the same zod shapes) and `sent_turn` (required with them, not after this turn,
  nothing else changed in the call): `checkBackfillCommitments` (`src/tools/commitments.ts`) runs `checkCommitments` with
  the same refusals against this turn and the live board (one GetLatestGameInfo; no plan, neither kind reads the orders),
  save that the dates run from `sent_turn` (`CommitmentContext.sentTurn` → `agreementChange`): an exception may start on
  `sent_turn` or later, not before, and is refused only when its last turn is before this one; a card promise's `by_turn`
  must still not be past (send_chat's own checks keep the current turn),
  but with a `public` audience, since no message is sent and the partner-reads check has nothing to judge; then
  `recordCommitments` with `backfill` writes each as mine with `sentTurn` = `sent_turn` and `backfilled: true` (an
  exception through the same `theirs`-exception path and link). Nothing reaches war.app or a player, so the tool stays
  not confirm-gated. warapp_get_relations' `cardPromises` and agreement exceptions (now with `leave` and the linking
  `commitment`) and the diplomacy board's card-play and exception items carry `backfilled`.
- **A pending surrender is read from the game details (#317, `src/surrender-pending.ts`, UNVERIFIED live).**
  GameFeed keeps a player who asked to surrender `Playing`, and GetMyGames / LatestGameInfo carry nothing:
  only GameRefresh (41) asked with `nonChat` does — `GameDetailsAndChat` → `GameWL` (14 fields, players at 7) →
  `GamePlayer` (37 fields since 243; the reader's link back to the game, set first, is dropped before counting).
  `pendingSurrenders` gives `{ inGameId, player (GameFeed id or null), owedByMe }`, owed by the client's own
  test (their seat `Playing` + `Surrendered`, mine `Playing`, not AI or turned AI, my id not in their
  `PlayersAcceptedMySurrender`); my own surrender is left out. `src/tools/surrender-pending.ts` reads it only
  for a game being played or picked with my seat playing; unreadable, not read (past the bound) or my seat unknown
  is `null`, never `[]`; every other game (a lobby, a finished game, a game my seat is out of) is `[]` without a
  read (#327: none can wait on me there, and nothing failed to read).
  Reported by `warapp_my_games` (per game, `player` null — the list has no GameFeed ids — and a top-level count;
  at most `MAX_SURRENDER_READS` games, brief reads none), `warapp_wait_for_turn` (status `surrender_pending`
  unless `ignore_surrenders`; after one failed details read — a frozen tab stalls each until the bridge times
  out, and the rpc layer has no per-call timeout — it stops asking for the rest of that wait and says why once in
  `surrenderUnread`, with `FROZEN_TAB_HINT`; #875 item 2, owner decision 2026-12-10: a socket (re)connect makes ONE
  GetMyGames read (`round`), and only the watched games whose `listFingerprint` — state, last turn, every seat's state
  and commit — changed since the last list read, or that the list no longer carries, are re-read from GameFeed; no earlier
  list (`game_ids` given) or a failed read re-reads every game; a round's re-read reuses the game's last surrenders, so a
  surrender offered in a reconnect gap shows at the next push, wait or warapp_my_games) and `warapp_plan_turn` (`surrenderPending`, the first warning when
  owed). Each read costs one GameRefresh; nothing is kept between calls (a surrender can come any moment) — but for
  warapp_my_games (#875 item 3, owner decision 2026-12-10): it keeps each game's seats (`gameFacts.surrenderSeats`) for
  `SURRENDER_MEMO_TTL_MS` (60 s), for the same account and the list's same last turn, never a failed read; a push for the
  game drops it (`src/tools/index.ts`) and so does every confirm-gated write call, refused or not (`dropSurrenderMemos`,
  in `settlingServer`), so a surrender shows up to 60 s late at most. warapp_accept_surrender and the other writes read fresh. **The details
  read is one helper, `requestGameDetails` (`src/tools/game-refresh.ts`; the surrender reads, `fetchModData`, the chat's
  group reads):** inside a call scope (`inCallScope` / `callScoped`, opened only by warapp_plan_turn and warapp_check_plan)
  a game's details are asked once and each reader decodes its own fork of the reply — a mod game's plan made three, a
  check two (request audit 2026-12-04). The memo dies with the call; writes open no scope, so their plan, execute and
  read-back steps always read fresh. `tests/write-scope-guard.test.ts` pins it (a gated write's plan
  and execute see no open scope; plan_turn's do), and check_plan's `prepare_submit` runs the submit plan in `outsideCallScope`. A GameFeed id and
  an in-game id are never one field: results carry `player` (GameFeed id or `null`) beside `inGameId`, and the
  in-game id of a GameFeed player comes from one helper, `inGameOf` (`src/live.ts`).
- **Diplomacy 2 mod alliances (mod 191; `src/mod-data.ts`, `src/mod-alliances.ts`, `src/tools/mod-alliances.ts`, its data
  through the shared reader `src/mod-state.ts` since #860; UNVERIFIED
  live).** Mod data rides the same GameRefresh `nonChat` read: `GameWL` field 8 is every mod's `PublicGameData` and
  `GameDetailsAndChat` field 3 my `PlayerGameData` (dicts of mod id → the client's mod-table XML; location and XML format
  VERIFIED on a lobby 2026-11-23, mod 336's table). The mod (FizzerWL/ExampleMods `Diplomacy2Mod`) keeps public `Alliances`
  `{ID, PlayerOne=proposer, PlayerTwo}` (in-game ids, no turn) and my `PendingProposals`/`Alerts`; it skips attacks between
  allies by start-of-turn owners and applies a break (a `GameOrderCustom` `Diplomacy2_BreakAlliance_<id>` in the breaker's
  orders) at the end of that turn. Only a game whose settings' `modIds` include 191 is read (others: no request, goldens
  unchanged). `truceRelations` passes allies as `modAllies` → enforced T9 relations (`mod: 'Diplomacy 2'`, `ruleOnly` when no
  agreement) with `enforcedUntil` turn + 1 (an unseen break this turn frees the ally next turn); check_plan warns and
  submit_turn refuses an attack on an ally unless `attack_ally`; get_relations / advise_diplomacy carry `modAlliances`
  (mismatches, notices). A proposal to me, unanswered, is a warning of plan_turn and check_plan naming the orders that attack the
  proposer (`modProposalWarnings`): the planner still treats them as an opponent. Propose/accept/decline are `warapp_mod_diplomacy` (`GameCustomMessage`, 51; the payload is `modTableXml` of
  the plugin's table; answers read back, a proposal cannot be; the preview carries the newest private messages with that player, `privateChat`,
  `null` when the web chat could not be read: a condition set there is not part of the alliance, and a message that arrives after the preview
  voids its token) and a break is the `break_alliance` order (`alliancesBroken` →
  `TurnOrder` `custom`, tag 23), sent last, read back after the commit (`allianceBreakReadBack`; a missing one throws) and given back by
  `myOrdersOf`; a resend without an entered break warns that it drops it. What an alliance mod's data, messages and orders
  mean is its plugin's `alliances` (`src/mods/diplomacy-2.ts`); core never names the mod. #680: the alliances between two other players
  (`othersAlliances`, by GameFeed id `modPacts`, both mapped) are `mod` pacts, report only (`truceRelations`' `pacts`).
- **What a mod lets a player do (`src/tools/mod-orders.ts`, the plugins' `actions` and `check`; custom cards verified live 2026-12-15, purchases UNVERIFIED live).** One order kind,
  `mod`, for submit_turn, check_plan and get_my_orders: `buildModOrders` checks it as the mod's own menu does (enabled by the
  host, my territory, the card in my hand by its settings' type, the unit limit) and `modOrdersGold` takes its gold out before
  cities and deploys (`commerceAfter`). Purchases go as `custom` orders (tag 23 with a cost), cards as `custom-card` (tag 25), each in
  its phase. Read back after the commit (`modOrderReadBack`; a missing one throws). The settings come from the memoised
  `modSettingsOf`: a turn costs that request only with a `mod` order or a mod that has a `check`. An action's `effect` (a Shield, a Monolith or a dragon
  stands before the attacks) is put on the board the stress test, the commander check and the headroom read (`withModEffects`); a
  purchase that appears at the turn's end is not. Core
  never names a mod id (`tests/mod-plugins.test.ts`). Gold gifts are a message, not an order: `warapp_mod_gift_gold`
  (`src/tools/mod-gift-gold.ts`), whose proof is the mod's own answer (`realGold`).
- **A mod's card is named from the settings (`nameModCards`, `src/tools/mod-state.ts`)**, delimited, in the hand of get_game, plan_turn
  and get_team, and by `buildModOrders` on a card played; elsewhere, or with the settings unread, it is `Card 1000001`. No request in a game without mods or with none in hand.
- **`modAdvice` (`src/tools/mod-advice.ts`; warapp_plan_turn, every view; UNVERIFIED live).** The plugins' `advise`, given the plan's own
  result (`ModAdviceFacts`: sites with what falls by the headroom table, gold, cards, turns to save with `keepsOf` counted), each put
  through `buildModOrders` first, so what the submit would refuse is never shown; and the attacks my mod units can join. Report only:
  never in `orders`, and no planner input. No mod that advises: no request.
- **Mod units and wards.** `unitCombatOf` (`src/live.ts`) gives a custom unit its `UnitCombat` from its metadata, undefined for one with a
  percentage (then the planner does not attack it, as before); a plugin's `wards` become `TerritoryState.wards`, which no target passes;
  `readSplash` adds a dragon's breath from the settings, asked only with such a unit on the board. A move's `units` writes the unit's
  metadata back as it arrived (`meta`, never shown in an answer).
- **Accepting another player's surrender is `AcceptSurrender` (70) via `warapp_accept_surrender`, confirm-gated**
  (#317; encoder read from the bundle's writer, golden-pinned, UNVERIFIED live). `player` names the surrendering
  player (optional with one pending). The plan reads the game details and refuses a finished game, a lobby, a game
  I am not playing, an instant-surrender game, unreadable details, no surrender pending from that player, and my
  acceptance not owed (already given, or my seat cannot accept). The preview (`src/analysis/accept-surrender.ts`,
  pure): whose `seat` (`player`, `inGameId`, name through `untrustedText`), `landBecomes` (`AI` / `neutral` /
  `null`, from `SurrenderedPlayersTurnIntoAIs`, not for a seat already an AI), `land` (from the live board, else
  `null`: its territories in view and `borderedBy`, each neighbour by how many of ITS territories border that land;
  #417: `hiddenLand` — 0 when the board hides no territory, else `null`, said plainly in `hiddenLine` and the advice:
  the standing carries no per-player territory count, so its land behind the fog is unknown — and `hiddenOnBoard`,
  the map's territories the board does not show, the bound),
  `othersStillToAccept` (`{ player, inGameId }` each) / `goesThroughNow`, `winsGame` (no seat off my side left, a seat handed to an AI counting as
  one unless the AIs give up when one human remains; `null` when it hangs on an unread setting or teams I could not
  read) and one `advice` line: the win, or in a free-for-all the neighbour with the most bordering territories, citing
  `ffa-surrender-veto`. The outcome is read back from GameFeed (the seat `SurrenderAccepted`, handed to an AI, or
  the game over → `accepted`) and the game details (my id among those that accepted → `pending`, others still owe
  theirs; both `confirmed`); else `unconfirmed`, and no answer is `unknown`. Never resent.
- **Team surrender, votes to end and boots (#630–#632; TeamSurrender 71, VoteToEndGame 72, BootPlayer 73; encoders read
  from the bundle's writers and golden-pinned, UNVERIFIED live; docs/WEB-PROTOCOL.md "Team surrender, votes to end, boots").**
  All three confirm-gated and annotated destructive, sharing `src/tools/end-game-common.ts` (`gameInPlay`: a finished game,
  a lobby, a seat out or turned AI refused first). The votes are read from the same GameRefresh details as a pending
  surrender: `DetailsSeat.team` (GamePlayer 30), `teamVote` (31: 0 none, 1 proposed, 2 yes, 3 no) and `votedToEnd` (GameWL 13,
  a dict of in-game id → time; a shape not understood leaves it absent, the seats still read); `teamSurrenderOf` /
  `endVotesOf` (`src/surrender-pending.ts`) give the client's view. `warapp_team_surrender` (`action`: propose, accept,
  decline, withdraw) refuses what the client would not offer (no team of two or more still playing, a proposal already
  open, none open, a vote already cast, not my proposal); read back `proposed`/`accepted`/`declined`/`withdrawn` from my
  vote, `surrendered` from GameFeed. `warapp_vote_to_end` (`withdraw` takes it back) refuses a vote already cast or none to
  take back, says when mine is the last (`endsGameNow`: the game ends by vote, no winner); read back `voted`/`withdrawn`,
  `ended` (my seat `EndedByVote` or the game over). `warapp_boot_player` (`player`) is gated on the player's own boot clock (#1011:
  `leaverClocks`, `src/tools/leaver-clocks.ts`, the same details read as warapp_get_game's `leavers` — turn start + `DirectBoot`
  + bank, `basis: clock`), else GameFeed's `DirectBoot` minutes against `leavers`' wait from `lastTurnTime` (`basis:
  lastTurnTime`, `clockUnread`) (`directBootBlock`; off at 0 or ≥ `NO_BOOT_MINUTES`), never myself,
  a committed player or an AI; banked time and vacations are not in GameFeed, so war.app may still refuse (38, nothing
  changes); 445 (booted and turned into an AI) reads back as a boot; `booted` from GameFeed (`Booted` or turned AI). Its preview shows `turnStartedAt` and `directBootAt` (absolute ISO times), never the minutes waited: the
  preview is hashed into the confirmation (mcp-utils `confirmWrite` binds `shown: preview`), so a clock-derived count
  refused every confirm made over a minute later as `DRAFT_CHANGED`. Every write preview keeps to stable values.
  `warapp_get_game`'s `leavers` (#983: each player's boot from its own clock, as the client's Clock dialog works it out — boot time + its bank − the time since its own turn began, the turn clock first, then the bank (`src/boot-clock.ts`, pure) — from the GameRefresh details' GamePlayer fields 11 committed, 27 turn times, 32 bank, 35 turn start (read from the bundle, UNVERIFIED live); `basis: 'clock'` with `clock`, else `lastTurnTime` with the bank not counted and `clockUnread`; the read is made only while a human has not committed in a game that boots, and the handler runs in a call scope so the mods view shares it; at most `MAX_LEAVERS`, 20, the soonest boots first, `omitted` counting the rest: a
  200-seat game listed every uncommitted seat, 63 KB; and over `MAX_LISTED_PLAYERS` (40) seats its compact `players` lists only
  the first 40 seats still `Playing` in the game's order, my seat — the decision log's account, when kept — always among them,
  with `playersOmitted` `{ count, byState, ai, note }` for the rest; `waitingOn` names every human still, view "full" every
  seat; 40 seats or fewer is byte-identical) adds `canBootNow` (+ `bootNote`) and `warapp_my_games` adds per game `teamSurrender` (an
  open proposal on my team, `owedByMe`) and `endVotes` (any vote cast) from its existing details read, with `votesNote`.
- **Surrender is `Surrender` (69) via `warapp_surrender`, confirm-gated** (`undo` takes back a
  pending one). It refuses finished games and games the account is not playing, and reads the
  outcome from GameFeed (`surrendered` / `pending` — the others' acceptance is needed when the game's
  `InstantSurrender` says so, and MAY be needed with more than two players when it is unread (#228) — /
  `still_playing` after an undo — GameFeed has no pending state — / `unchanged`; lobbies refused), never from the reply, which has no result.
  Its `leavers` (opponents within 24 hours of a boot) carry `autoBootAt` / `directBootAt` and `turnStartedAt`, absolute
  times — #1011: each from the opponent's own clock when the details read (`basis: clock`, bank counted), else from
  `lastTurnTime` (`basis: lastTurnTime`; `clockUnread` says why) — not minutes from the clock (the hashed preview must not change before the confirm); only a player crossing
  into the 24-hour window between preview and confirm still changes it.
  **Never hand my seat to an AI (#1113, owner rule 2026-12-17; `src/tools/surrender-seat.ts`, shared with
  `warapp_team_surrender`'s propose and accept).** Where `endRules.surrenderedTurnIntoAI` is true the plan refuses unless
  the call passes `ai_takes_seat_ok: true`; an undo, a decline and a withdrawal keep the seat, so they need no override.
  Without the override `execute` reads the game once more and refuses again (a failed read sends nothing), only when the
  answer could differ (`seatMayChange`: the setting not reported, or the game still being picked, whose host can change
  it; a started game's settings are fixed, so no request). The preview always carries `surrenderBecomes` (`AI` /
  `neutral` / `unknown`: not reported, never taken for neutral; `yourLandBecomes` is its deprecated old name in this
  preview, kept as it was, `null` when unread) and
  `returnsFromAI` (`TimesCanComeBackFromAI`, or `unknown`), both in the warning too. My seat `humanTurnedIntoAI` on the
  read-back, not so at the preview, reads `surrendered` with `seatPlayedBy: 'AI'` (how GameFeed shows it: UNVERIFIED
  live). Not changed: `warapp_accept_surrender` (another player's seat; its `landBecomes` is `null` when unread),
  `warapp_leave_game` (lobbies only), `warapp_boot_player` (another player, `BootedPlayersTurnIntoAIs`) and
  `warapp_vote_to_end` (ends the game, hands no seat over).
- **A speed first turn hides the board until Begin.** With MoveOrder `NoLuckCycle` war.app sends
  no standing on turn 1 (or while picking) until the player presses Begin, which starts their
  turn timer; the live tools say so instead of the lobby error. `warapp_begin_turn` sends
  `BeginFirstTurn` (81, confirm-gated, encoding read from the bundle — not verified live) and
  reports `begun` only once the board reads back.
- **Withdrawing committed orders is `UnCommit` (83) via `warapp_uncommit_turn`, confirm-gated.** Its
  parameters (only the int32 game id after the auth block) are read from the bundle's writer and
  golden-pinned, NOT yet verified live. It refuses outside a turn phase and when `hasCommittedOrders`
  is false, and reads the outcome from GameFeed (`uncommitted` / `unconfirmed`); a transport failure
  is `unknown`, never retried. `warapp_submit_turn`'s "already committed" refusal points to it.
- **The token-only confirm, `warapp_confirm` (`src/tools/confirm.ts`; owner's efficiency plan, 2026-12-04: the confirm
  call retyped every order, ~117k output characters a day).** mcp-utils' `registerConfirmTool`, registered last in
  `registerEveryTool`: on the token rail, every confirm-gated write's phase 1 keeps its validated arguments in memory
  (`processPendingCalls`, keyed by the token, until it expires; generic — every `defineGatedWrite`, send_chat's and the
  state import's gates alike) and names `confirmTool: 'warapp_confirm'`; `warapp_confirm({ confirmToken })` takes the
  entry and replays the ORIGINAL handler with it plus the token, so the gate checks everything a full confirm does (a
  fresh plan's account, payload and preview; single use; expiry) and `execute` still runs `requireApprovedAccount` (an
  account read that comes back empty is read once more after `ACCOUNT_READ_RETRY.delayMs`, 500 ms, but only when it
  failed within `fastFailMs` (5 s; a bridged read timing out at 30 s is not waited on twice); `sleep` and `now` replaceable
  in tests; a read of another account refuses at once, no retry. The refusal's hint is neutral ("preview the action
  again") unless the call carried a confirmToken: `defineGatedWrite`'s handler wrapper runs each call in a `runWriteCall`
  scope (`src/tools/write-call.ts`: tool, `byToken`), so a token confirm's hint says the token is used up and not to
  retry warapp_confirm, and only warapp_submit_turn's names warapp_check_plan `prepare_submit`; the ungated writes and an
  elicitation confirm keep the neutral one). No
  entry (used, expired, a restart or hosted cold start) is `PENDING_NOT_FOUND`, nothing sent, telling the caller to
  repeat the original call with its arguments plus the token, or preview again; that full-argument confirm keeps
  working. An elicitation-capable client is still prompted on the replay. Annotated as the writes (destructive,
  open-world); tests/confirm-token-only.test.ts. **`expect_tool` (required; gameplay review of #886):** the tool the
  token was minted for; a kept entry for another tool is refused (`TOOL_MISMATCH`) before anything is taken or replayed,
  naming the pending tool (the entry stays usable for its own tool). Every answer, refusals included, carries
  `confirming: { tool, gameId?, action }` (`describeCall`; `action` from ids and counts only, `confirmAction`; a non-id
  argument through `untrustedText`; `tool: null` when nothing is kept). The gates' phase 1 (and a DRAFT_CHANGED re-preview)
  say `expectTool` and an instruction naming `expect_tool` (`withExpectTool`, an output wrapper in `registerAllTools`);
  tests/confirm-expect-tool.test.ts.
- **`warapp_check_plan`'s `prepare_submit` (`src/tools/prepare-submit.ts`; owner's efficiency plan, 2026-12-04: 83% of
  submit previews directly followed a check of the same game).** Opt-in; refused with `alternatives` before any read.
  After the check, warapp_submit_turn's OWN `plan` (its definition kept per context, `submitTurnDefinition`) runs on the
  same game, orders, player and income — outside the check's call scope (`outsideCallScope`: a write reads fresh) — and
  its gate is asked exactly as submit_turn asks it (`confirmWrite` with the same tool, account, payload, preview and
  arguments, token rail only: `MCP_CONFIRM_ELICITATION` off for this call, so the check never prompts). The token is the
  one submit_turn's gate mints (same binding, single use, expiry); the submit's arguments replace the check's in the
  pending store, so warapp_confirm replays warapp_submit_turn. The answer's `submit` is that phase-1 answer (`preview`,
  `confirmToken`, `expiresAt`, `confirmTool`) plus `approval` (`NOT_APPROVAL`: a token is not permission; where the
  owner approves turns, his yes comes first); a submit refusal is `submit.refused` (+ `hint`), never thrown. By default
  the answer folds to fit the client (`leanPreparedCheck`, "Result size" below; view "full" shows the whole preview). It sends
  nothing, so the tool keeps its read-only annotation (two more reads: the submit plan's GameFeed and board). An
  elicitation-capable client is still prompted when it confirms. tests/check-plan-prepare-submit.test.ts. `game_note`
  (gameplay review of #886) rides into the kept submit arguments (its preview shows it; saved, as submit_turn saves it, once
  the orders are sent through either confirm); without `prepare_submit` it is refused before any read. So are
  `override_reason` (≤ `MAX_OVERRIDE_REASON`, 500) and `override_by` (`hand` | `agent`): kept in the prepared submit and
  logged in the decision log (names scrubbed) once the orders are sent, as submit_turn logs them; submit_turn's preview
  shows them as `override` (`by`, the scrubbed `reason`, `logged`), on both paths, since the token binds them; `NOT_APPROVAL` names
  them among the arguments a full-argument confirm must repeat (the token binds them). When the pending
  store will not keep the submit (`put` false), `submit` still carries the token, no `confirmTool`, and `confirmWith`
  (`FULL_CONFIRM_ONLY`: the full-argument warapp_submit_turn confirm only); tests/check-plan-hardening.test.ts.
- **`warapp_check_plan`'s `since_check` (#813, `src/tools/check-since.ts`): a repeat check shows only what changed.**
  Measured on the local session logs of 2026-12-08 to 12-15 (396 calls, 5.2M characters): 54% of the text is a second or
  later check of the same game and turn. 82 of the single checks follow only an `alternatives` comparison, so their stress
  test is new; 66 follow a single check, and leaving out the fields that one showed would save up to 0.4M of their 1.3M
  characters (up to 41% on a check of the same orders). Every single check carries `checkId`; `since_check` with it
  drops each top-level field the earlier answer showed, named in `unchanged.fields`; `gone` names what this check no longer
  finds. Never dropped: `game`, `player`, `summary`, `submit` (token, preview) and any field under 40 characters. A field
  counts as shown only when its value before the fold is equal AND the reader had the same rows or all of them, so a list
  whose cut tail changed comes back. Asked for, never guessed: the server cannot tell two readers apart (3 of 107 repeats of
  the same orders came from another session), and a warning must not be withheld from one who never saw it. Hashes only, in
  memory, `MAX_KEPT_CHECKS` (50) per connection, keyed by game, turn and player; an id not kept gives the whole answer and
  `sinceNote`. Refused with `alternatives` before any read. tests/check-since.test.ts.
- **Orders that complete a bonus worth 0 or less are warned of (#952, after #950's `paidCompletions`; report only, never
  a refusal).** `src/tools/bonus-cost.ts`, pure and shared: `bonusCosts` reads my orders run alone (check_plan: the
  stress test's `baseline`; submit_turn's preview: `simulateMyOrders` on the headroom input, Airlifts before the moves)
  and lists each bonus worth ≤ 0 at the game's values (`mapOf`'s overrides) that I hold in full after and did not at the
  start, named by the move that took its last member (its 1-based place in the given `orders`). `bonusCostWarnings`:
  "Order N completes bonus B ⟦name⟧ worth −4 (territory T): it costs 4 income a turn.", for 0 "…: it pays nothing in this
  game." `bonusRisks` adds the attacks that run scores as failing (a move not `transfer-only` on a territory not mine at
  the start, its target not taken): one whose target, if taken, leaves me holding in full a bonus worth ≤ 0 I did not hold
  at the start, the other members counted held after the run or as targets of my other attacks (a chain). An attack the
  run took is `bonusCosts`' alone. `bonusRiskWarnings`: "Order N attacks territory T: if it lands it completes bonus B
  ⟦name⟧ worth −4: it would cost 4 income a turn." (0: "…worth 0: it would pay nothing in this game.").
  Both tools' `warnings`; no lean family matches either line, so the lean check and the folded preview keep them whole. The
  brief's free captures say `costs: <abs value>` (or `paysNothing: true` for 0) beside `completes: false`
  (`freeCapturesView`; the brief itself drops 0 bonuses). tests/bonus-cost.test.ts, tests/bonus-cost-tools.test.ts.
- **`warapp_check_plan` warns of an attack on a thin-read opponent (#970; report only, never a refusal).** For each given
  attack (not transfer-only) on a territory of an opponent read from under 0.4 of its frontier (`thinReadOf` on
  `stressOpponents`' estimates; not a teammate, not a `known_income` player, none under `enemy_deploy`),
  `thinAttacks` / `thinAttackWarning` (`src/analysis/plan/thin-strikes.ts`) size it as the planner's warning does — its defenders,
  its stacks beside it moving in, a stack on each neighbour the fog hides, its deploy at the high end of its thin range;
  no Local Deployment bound — and say "Attack on X: thin read on player P (N% of its frontier): this strike assumes …,
  T in all: K take it then, and these orders send S (#970)." (or that the S sent take it even so; a percentage order
  says its amount is not known in advance). One line per target in `warnings`, except (#999) a strike sending a known amount of at most 3 armies or a tenth of my income (never above 20): those short of their size are one summary line, those sending enough say nothing (`thinCheckLines`, src/analysis/CLAUDE.md); no lean family folds it. The planner
  warns the same way and changes no order: warn only (owner decision 2026-12-06), since dropping such strikes lost the
  3-player FFA arena under fog with big bonuses (legacy better on outcome 9/2, standing 30/11); a cap on the hidden
  allowance from the armies received less those seen is the open step before any sizing change (src/analysis/CLAUDE.md).
- **`warapp_plan_turn`'s `committed` (owner's efficiency plan, 2026-12-04: 53 of 62 get_my_orders calls only found
  "nothing committed").** Every view, `structured: true` included, carries `committed: { committed, orderCount? }`
  (`committedView`, src/tools/turn.ts): GameFeed's `hasCommittedOrders` for my seat and, when true, the orders
  LatestGameInfo's first field holds (the warapp_get_my_orders read, unread ones counted) — both from reads the plan
  already makes, no request of its own. No time: war.app's reply carries none.
- **My own orders this turn are read back by `warapp_get_my_orders` (read-only; `src/my-orders.ts`,
  `src/tools/my-orders.ts`).** They live in `LatestGameInfo`'s FIRST field, a list of `GameOrder` (the client's
  "active orders", from the game's `ActiveTurnOrders` entry for the asking player only — the list "Modify orders"
  shows again; the second field is my picks while distributing), found by its values (the one non-empty list of
  `GameOrder` records directly in the info; an empty list or none is unknown, `null`, never "none") and decoded
  with `decodeOrder` (`src/team-orders.ts`, shared with the teammate reader). **VERIFIED live 2026-11-22** (direct
  transport, read-only): a hand-committed 2v2 turn read back exactly (two deploys, a Gift to the teammate, six
  moves) and five other committed games read their deploys, moves and an Order Priority play. UNVERIFIED: what it
  holds for orders entered but not committed (the note says so when `committed` is false). `orders` is exactly
  `warapp_submit_turn`'s input (card GUIDs and targets read by class in the writer's field order, players as
  GameFeed ids — a card naming a player not in the game is `unread`, never resent with a wrong id — move options,
  Order Delay `before` from its place among the moves); `cardType` and `shown` are display only (zod strips
  `cardType`). `warapp_uncommit_turn` reads them in `plan` (the preview's `withdrawnOrders`, with a fixed note when
  unreadable — the failure's own words would change the hashed preview between preview and confirm) and returns
  them as `withdrawnOrders` in every result, so a withdrawn turn is never lost; both tools' and the submit's
  descriptions point to the read.
- **End-of-game stats and closing out a finished game (#523).** The pass keeps every player's end-of-game screen in the
  finished record (`stats`, by key; `src/analysis/end-game-stats.ts`): produced = deploys, lost/killed = each attack's
  `attackingArmiesKilled`/`defendingArmiesKilled` both ways (defender = the owner when the attack runs), highest income =
  the board income — all four matched the client's Defeat screen for 45682542 — and the client's All Graphs series
  (`warlight.unity.live.Statistics` metrics 0–6: armies, territories, income per board and deployed per turn, skipping
  a seat's points while its state is Eliminated/SurrenderAccepted/Booted — a return to Playing resumes, an AI takeover
  (`TurningIntoAI`, or orders after the departure) keeps the line with `aiFrom`; cumulative luck every turn, #541/#542).
  A captured record without them, or with an older `stats.version` (`END_STATS_VERSION`), is (re)computed only by
  `include_history` (`backfilled: 'stats'`, nothing else re-run). The app's My Games is GetMyGames' Default list, which holds a finished
  game only while GameInfo field 21 (SeenEndGameWindow) is clear (read live 2026-11-23); the client sets it by asking
  GetEndGameWindowData (86) when it shows the Victory / Defeat window, which `warapp_close_finished_game` sends
  (confirm-gated; read back from that flag; **verified live 2026-11-23**: a finished game closed and read back seen,
  and a second call found it already closed with nothing sent). A game the list already shows closed is answered at once,
  not refused (the play loop met 182 such refusals): `status: 'already-closed'`, outcome `confirmed`, `sent: false`, no
  preview or token — `settled()` in `src/tools/write-kit.ts`, which a gated write's `plan` throws only when the request
  would change nothing; every send keeps the gate. #877: `game_ids` (≤ `MAX_CLOSE_GAMES`, 20) closes several games under one confirmation: each is planned as one
  game is (one games-list read shared), a game it would refuse is `skipped` with its reason, one already closed is
  `alreadyClosed`, the rest are sent one by one (a war.app refusal marks that game `refused` and goes on; a request with
  no answer marks it `unknown` and the rest `not-sent`) and read back from one list read, an outcome per game in `games`;
  nothing left to send answers `nothing-to-close` at once, no token. `game_id` alone answers exactly as before.
- **Templates and creating games (#635, `src/templates.ts`, `src/tools/templates.ts`; all read from the client bundle,
  UNVERIFIED live; docs/WEB-PROTOCOL.md "Templates and creating games").** `warapp_list_templates` (read-only) reads
  `GetTemplates` (135, type 2: my saved templates) or `GetTemplatesByID` (136) → `GameTemplateInfo` by type name and
  read order, and with `free_mod_game` `GetFreeModGameStatus` (272 in 246, new in 244; a failed read is `status: null`, never
  thrown). `warapp_get_template` (read-only) reads `GetTemplate` (139, **no auth block**; 264/540 = no such template)
  and shows the settings through `normalizeSettings` (`feedShapedSettings` spells them as GameFeed does) plus
  `cannotCreate`. `warapp_create_game` (confirm-gated; annotated like the writes that reach other people) sends
  `CreateGame` (34): the invites (me first, as my in-game id; `invite` GameFeed ids converted by `inGameId`; open-seat
  and AI markers), the template's AtStartDivideIntoTeamsOf, and a GameStartSettings built from the template's OWN
  settings bytes — `walkTemplate` walks every field (nested records by the bundle's reader), checks itself against the
  bundle's GameTemplate reader, `buildStartSettings` copies the template's AtStartDivideIntoNumTeams (protocol 246) and replaces only the Name string, and `verifyStartSettings` decodes the
  result with the bundle's reader (all bytes, every setting equal, the new name) in plan and again in execute; any
  mismatch refuses. No custom setting is offered; custom scenarios, coin fees and single-player templates are refused.
  `invite_link: true` sends `CreateGameInviteCode` (300) in execute first (a failure there creates nothing), then no
  invites and the code in the start settings. Outcome: `created` (`confirmed`) once GameFeed shows me
  seated in the returned game id, else `unconfirmed`; no answer is `unknown`, never resent. Template, game and owner
  names go out through `untrustedText`. AddToInviteList / RemoveFromInviteList (56/57) are not used (the web client
  never sends them, and they are the account's own invite list).
- **Leaving a lobby is `DeclineGame` (66) via `warapp_leave_game`, confirm-gated** (#217): the lobby's
  Decline button, also how a seated player leaves a game still `WaitingForPlayers`. Its parameters
  (the int32 game id, then a "mod hooks the decline" bool sent false) are read from the bundle's writer
  and golden-pinned; **verified live 2026-11-14** for a seat taken through an open seat (an invited
  seat and a hosted bridge run are not yet checked). It refuses a started game (surrender instead), a seat the
  account does not hold, and mod games; reports `left` only once GameFeed (else a `GetMyGames` entry)
  shows the seat given up — never from the reply, whose bool means "your chat was removed"; a transport
  failure is `unknown`, never retried. 17, 4 and 7 are read back from game state (the client swallows
  them); 191 (your own open game) and 88 are refusals. After a leave GameFeed refuses the game ("This API
  can only be used for games you are in…"), which confirms it. **It also declines an invitation (#652, UNVERIFIED
  live):** the bundle's lobby sends the same DeclineGame, with the same parameters, from its one Decline button for an
  `Invited` or `Playing` seat, so `warapp_leave_game` takes an `Invited` seat (gate action `warapp.decline_invite`,
  the game by id) and reports `declined` once `GetMyGames` shows the seat no longer `Invited`, or a list that is not
  partial no longer carries the game (`confirmDeclined`; GameFeed's "no seat" proves nothing for a seat that never held one).
- **Invitations (#633, `src/tools/invites.ts`, `src/invite-code.ts`; read from the bundle, UNVERIFIED live).**
  `warapp_accept_invite` (confirm-gated) sends `AcceptGame` (62: game id, optional GameColor, mod-hook bool false) for
  a game GetMyGames lists with my seat `Invited`; the game's GameInfo is read as the open-games list reads one
  (`openGameOf`, `seatIn` in `src/open-games.ts`; `readMyGameInfos`). It refuses a game not listed, a seat not
  `Invited`, mod games and an unaccepted coin fee; the joining policy (`joiningPolicy`, with `lobbyScreen`'s GameFeed
  screen and the attended-games count) is reported in the preview (`policy`, `policyBreaks`), never refused: an
  invitation is the owner's choice. The colour is none when GameInfoPlayer field 1 (`ColorLockedIn`) is set, else
  `color`, else `chooseJoinColor`. Read back as the join is (`confirmSeated`): `accepted` (`confirmed`) /
  `unconfirmed`; 121 is a success; no answer `unknown`, never resent. Declining is `warapp_leave_game` (#652, above). `warapp_get_game_by_invite_code` (read-only) sends `GetGameByInviteCode` (301) and decodes
  `GameInviteCode` by type name (code, game id or `null` while not made, the player cap); 651 is `found: false`. The game
  is shown as the open-games list shows it when that list, else my GetMyGames list, carries it (`source`, `mySeat`),
  else `game: null` with its url. Joining through a code (AcceptOpenSeat, team -1, from the lobby) is not built.
- **The joining policy is a refusal (#423, 2026-11-21; extended 2026-11-22).** `warapp_join_game` refuses a lobby whose `joiningPolicy` breaks (`policyBreaks` in `src/open-games.ts`: Commerce, mods, custom scenarios, costly neutrals, over four seats, a boot under 12 hours, lotteries, the handicap rules Local Deployment, Commanders, No-Split, an army cap, Multi-Attack, non-default kill rates, and — owner decisions of 2026-11-22, `JoinAccount` — `attended-games`: `ATTENDED_GAMES_LIMIT` (15) or more games being played or picked with my seat playing, from `GetMyGames` (`attendedGames`; lobbies and finished games not counted), and `negative-bonus`: the lobby's map, read with the lobby's GameFeed settings, has a bonus under 0 after the game's overrides) unless `override_policy: true`, which the preview records as `policyOverridden`. A check whose input could not be read is `unchecked` (the verdict `null`), never passed; the list tool passes no account, so those two are not evaluated there. The preview also carries `attendedGames` and `mapRecord` (games and outcomes of my finished games on the map, reported only). Owner decisions of 2026-11-22 for the rest of #423: a tournament game is a warning, never a refusal; a game from a template already running is allowed, with no preference for or against it, and no per-template limit, so nothing is built for templates. The tournament IS in the open-games record: GameInfo field 26 is a `warlight.shared.GameInfoTournament` (3 fields: a coin structure, a number, the tournament id), absent on other games — verified live 2026-11-22 through `GetMyGames`, which decodes the same GameInfo: my two tournament games carried ids 66805 and 66801, each listed by `/API/GameIDFeed?TournamentID=`, and 54 other games held none. `readOpenGame` reads it as `OpenGame.tournamentId`; `policyWarnings` (never a break, never a `PolicyCheck`) gives `JoinPolicy.warnings`, which the join preview's `policy` and the list tool's `policyWarnings` carry. GameFeed has no such field, and the lobby page's HTML carries none either (the client renders its Settings tab; `GetLatestGameInfo` is refused for a lobby I am not in). `TemplateIDUsed` and `TournamentID` exist on the client's mod-API GameSettings proxy, not on any record this server reads.
- **A lottery is read from the data, never the name** (#217, `lotteryOf` in `src/open-games.ts`): a
  map of at most `LOTTERY_MAX_TERRITORIES` (4) territories is one; base income 0 with overridden
  bonuses and the map size unread is a likely one (`lottery: null`, a policy break
  too). The open-games record carries no map size, so `markLotteries` asks GameFeed (map included)
  only for lobbies with that settings shape, at most `LOTTERY_LOOKUPS` (5) per call, else uses a
  cached map. A lottery breaks the joining policy.
- **Open games come from the `/MultiPlayer/OpenGames` page payload (`AllOpenGamesData`), not a `/Services` call; joining is `AcceptOpenSeat` (63) via `warapp_join_game`, confirm-gated** and reported `joined` only once GameFeed or `GetMyGames` shows the account seated (`docs/WEB-PROTOCOL.md` "Open games").
- **Commerce games (#332, `src/commerce.ts` pure, `src/tools/commerce-deploy.ts`; docs/WEB-PROTOCOL.md "Commerce
  games").** GameFeed's `Commerce` object is parsed into `settings.commerceRules` (VERIFIED live on two games) and read
  through `commerceRules`. The deploy is the purchase: `armiesForGold` / `goldForArmies` are the client's price
  functions (multiplier 0: one gold per army; m > 0: batches of m at 1, 2, 3 … gold each), and `commerceDeployOf` —
  one computation for `warapp_plan_turn`'s deploy budget, `warapp_submit_turn`'s deploy check and `warapp_check_plan`'s
  income (through `stressOpponents`) — buys armies with my gold from the live standing (`standingGold`, `src/live.ts`:
  GameStanding's Resources, gold = 1, only my own entry under fog; VERIFIED live), which already carries saved gold and
  any Sanctions (so none is applied on top), else with the modelled income (`source: 'model'`, a warning).
  `warapp_plan_turn` reports `commerce` (gold, armies, cost, gold left, multiplier). The submit allows a smaller deploy
  (the gold carries over; a warning names it) and refuses one the gold cannot pay for (error 597, before sending) —
  only when the gold was read from the board (`submitCommerceCheck`, `src/tools/commerce-deploy.ts`): the model's figure
  leaves out saved gold, so then a different total is a warning (an `incomeUncertain` reason), as before #332;
  593/596/597/599–602 have messages. A territory's cities (`TerritoryStanding`'s structures dict, `"1"` = City) ride on
  `LiveTerritory.cities` / `TerritoryState.cities` (absent at 0) and pay `CityIncome` gold each (`cityGold` in
  `incomeDetail` / `visibleIncomeFor`). With multiplier > 0 an opponent's estimate read off the board (`visible`,
  `exact`) is converted to the armies its gold buys (`applyArmyPrice`, after Sanctions; `PlannerSettings.
  armyCostMultiplier`, set only above 0); observed, tracked and prior figures are already armies. Every plain game is
  byte-identical (golden corpus). **Cities:** `warapp_submit_turn` takes `cities` (`cityPurchaseOf`: a game that
  allows them (602), my territories (600), merged per territory, priced by `cityPurchaseCost` — the client's formula,
  the global increase counting every city I own — and paid from the same gold before the deploys: refused (597)
  only on gold read from the board, a warning on the income model's, as the deploys are); it sends
  `GameOrderPurchase` (tag 24, phase 0, `writePurchaseOrder`, golden-pinned from the bundle writer, UNVERIFIED live:
  the preview says so). `warapp_plan_turn`'s `commerce.cityAdvice` (`cityAdvice`, advice only, never an order) names
  my cheapest territory with no neighbour I do not hold, its cost and `paysBackInTurns` (`worthIt` within
  `PAYBACK_TURNS`). Still not modelled, and said by `commerceWarning` only when it applies: unread gold, a rising
  price in the plan's own values and payback (priced one gold per army), and cities in the plan's own orders.
- **Turn submission (`warapp_submit_turn`) sends `SendOrders`** (card plays, then deploys, then moves;
  encoders in `src/protocol/methods.ts` are golden-pinned to a live commit), turn number =
  GameFeed `numberOfTurns` + 1 — every tool reports this as `turn` (`currentTurn()`); the
  completed count is `turnsCompleted` (#130). It always acts as the signed-in account (refuses any other
  `player`, and refuses when that account cannot be determined), validates on the live board
  (own deploys and sources — under Multi-Attack a move, never a deploy, may also go from a territory an
  earlier move in the list enters; each move out counts the armies moved in earlier in the list, an upper
  bound; without Multi-Attack an army moved in earlier never stands guard (verified for a transfer arrival, live play
  2026-12-06: 3 of its own plus 1 transferred in, ordered to attack with 3, sent 2; #292's preview warning that let its
  source send all its own is gone), so its source sends at most its own armies and deploys less one and more is refused
  — war.app itself accepts such orders and trims them silently, so the refusal is ours, to stop that shortfall; an attack-only move into my own territory or a transfer-only one into a territory not mine
  arrives nowhere (no guard, no move on, no chain) — adjacent moves, armies ≤ armies + deployed − 1, deploys = planner income —
  the server's error 11 otherwise; only a preview warning when `incomeUncertainties` names a
  setting the income model does not compute or does not verify in full (the army cap: war.app pays
  min(income, round(cap × income) − my armies on the board), the cap on this turn's income, verified by six
  live cases on 2026-11-15 — received 41, 49, 25, 27 and 71 where it bit, the binding case through
  `warapp_submit_turn` among them, and a 61 room it did not bind — `incomeDetail`, #253; an unreadable army count of mine leaves it uncut, and plan
  and submit preview both say so; card armies are
  outside it; plan, submit and `warapp_check_plan` deploy on the cut figure, `warapp_plan_turn` reports `incomeCapped`;
  the fog prior, the standing and check_plan's leader test read my income before the cut, the truces'
  trust reads the cut figure on purpose (what I can deploy this turn), and another
  player's income is never cut: its fogged armies are unknown; under Local Deployment a cut makes the
  pool split a guess, `armyCapPoolsUncertainty`: the plan warns and the pool check only warns); after an error 11 the caller passes
  the game's own number as `income`, which replaces the model for the check), and refuses outside a turn phase or when my
  `hasCommittedOrders` is already true (a second `SendOrders` replacing the first is
  unverified; the client uses "Modify orders" = `UnCommit`, which `warapp_uncommit_turn` sends). **Success is read from game state, never
  from the reply:** its bool is the "vacation ended" flag. After sending, GameFeed is re-read:
  `numberOfTurns` advanced → `resolved`; my `hasCommittedOrders` true → `committed`; neither,
  or a transport failure after sending → `unknown` (never suggest resending blindly).
  A move's options (#165: `mode` transfer-only/attack-only, `percent`, `commander`,
  `attack_teammates`, checked in `src/tools/order-options.ts`) are each refused unless the game
  allows it (`AllowTransferOnly`, `AllowAttackOnly`, `AllowPercentageAttacks`, `Commanders`, a
  teammate); their encoding follows the client bundle, golden-pinned but UNVERIFIED live.
  The preview warns of bait (#593 5c, `baitAttackWarning` in `src/tools/bait.ts`): an attack on a player's territory
  that its owner's stacks beside it (in view, each less its guard) can reinforce first so that it fails before any
  deploy (#617: never a neutral's — the live board's owner 0, `OWNER_NEUTRAL` — whose stacks never move; #971: nor a
  static seat's, #270, by in-game id, `staticInGameOwners`); no deploy
  estimate is read there, `warapp_check_plan`'s `gather` reply adds it. A warning, never a refusal. A stack's figure is
  its armies less the guard, said "N movable" (live-play 9c: "with 13" beside a 14 read as a misread). Live-play 9c: it
  reads `planFirstMover` (nothing written; the award read only, from the board cache's history): with a verified first
  mover the snake (`moveTiming`, src/analysis/move-timing.ts) counts the owner's moves before my k-th move (k among my
  moves), and an attack none of its moves runs before — my first move when I move first — is not warned of; the others
  say "(your move k; its moves 1–n run first)" and "You move / It moves first this turn (verified)". Unknown or
  unverified, every attack is warned of as before, saying who moves first is "not known" or "not verified".
  The optional `override_reason` (≤ 500 chars, names scrubbed) and `override_by` (`'hand' | 'agent'`) change nothing
  sent: after a confirmed send they go into the decision log (#412, below) beside the turn's plan, only when the
  orders differ from it.
- **My territories on the live board (`mine: true`, `src/tools/live.ts` `mineView`).** warapp_get_live_board's own small
  view: only my visible territories, most armies first (then id), each `bordersEnemy` (a neighbour held by a player
  neither me nor a teammate, `resolveTeamsFor`; `enemies` by GameFeed id, and `enemyArmiesAdjacent`, the largest enemy
  stack in view beside it, `null` when each hides its count — owner-only land, Light Fog, is an enemy, not fog),
  `bordersFog` (fog level 4 only), `commander`, and the ids of the
  `bonuses` it is in; `mine` totals, at most `limit` rows (`MINE_DEFAULT_LIMIT` 100, `omitted` counted); no player table.
  It refuses `owner` / `territories` / `offset` / `view` beside it; `teamsUnknown` when the teams could not be read.
  The compact and full views are unchanged.
- **Special units (`src/live.ts`, #61).** An `Armies` record ends with its special units
  (Commander, Boss1–4, CustomSpecialUnit), each dispatched on a byte tag; every unit class
  ends with the shared fields GUID, owner (in-game id), so the owner is the LAST field and the
  kind comes from the registered class name. Fogged territories report no units.
  `BoardState.specialUnits` keys owners by GameFeed id like territory owners.
- **Plans run in a worker thread (#1048, `src/plan-pool.ts`, `src/plan-worker.ts`, `src/plan-jobs.ts`).** Planning is
  synchronous; on the main thread a long plan held every other call (hosted 2026-12-11, a healthcheck past 120 s) and no
  timer — the turn queue's per-game timeout, a client cancel — could stop it. `planPool()` runs the jobs of
  `PLAN_JOBS` (`planTurn`, `stressPlan`, `headroomTable`, the card plans `airliftPlan`, `bombPlan`, `wallPlan`,
  `blockadePlan`, and since #1065 `belowPlan`, `commanderCheck`, `submitChecks`, `strategy`, `priceTruce`: pure functions
  of structured-cloneable data) in worker
  threads, in the order asked; a stop (the job's signal, or the call's own, `currentCallSignal`) terminates that job's
  worker at once and the next job there gets a fresh one. **Two workers by default** (owner, 2026-12-11, after a small
  game's check_plan waited 30 minutes behind big-map work on 0.42.0): `WARAPP_PLAN_WORKERS` (1 to 4) workers each take
  the next job from one queue, so one call's long job never holds another's; hosted the heaps share
  `HOSTED_PLAN_HEAP_BUDGET_MB` (384: 192 each for two, 256 for one worker alone). **Memory (#1068 review):** a stopped
  or dead worker keeps its lane until its thread has exited (`retire`), so two heaps never overlap in one lane; a job that
  runs out of memory runs once more at `planRetryHeapMb` (hosted, two or more workers and no heap set: the one-worker 256)
  alone — once every other worker is idle and its thread gone, nothing starting beside it — and fails as before if it
  runs out again; and with the call log each job of `PLAN_JOB_LOG_MS` (1 s) or more logs `planJobLine`: "plan job <kind>
  N s, worker heap M MB (with external) of L" (the worker's V8 total heap plus its external memory — the plan memo's
  kept answers are Buffers — when the job ended), the only measure of what a big map needs. In it: warapp_plan_turn's main plan and headroom (so the turn
  queue's), its card plans, its `strategy: true` options and alternatives (`strategyOptions`, a plan and a stress test per
  alternative goal), warapp_check_plan's stress test and headroom, and (#1065) every commander check (`commanderCheckOn`;
  `so` is the plain `CommanderOpponents`, `commanderOpponents(so)`, its `deployEstimates` a map in place of the
  `estimateOf` function), the #275 pattern 3 comparison whole (`belowPlanOn`, `src/analysis/below-plan.ts`: the default
  plan, its border guess, the holds and #505's bonus delay in one job, because `bonusDelay` reads `planCloseness`, a
  WeakMap keyed by the plan object that a clone loses; `bordersBelowPlan` does the reads — setup, salt, history gap — on
  the main thread, rethrows a stop and reads any other failure as no comparison), the submit preview's headroom table and
  its run of my orders alone (`submitChecks`; the second table with partners neutral only when `partnerRowsNeeded` says
  the warning reads it, `headroomOffThread`), and the plans of warapp_team_brief, a chat send's commitments and
  warapp_advise_diplomacy (its no-deal plan, and each `priceTruce`). **The card plans share one time budget**
  (`cardPlanBudget`, 20 s from the first one asked; each candidate is a whole plan, and a full hand on a 1,300-territory
  foggy board ran ~80 s): each search gets its deadline (`deadline`, epoch ms, so a wait in the pool counts; `stopAfter` in
  `src/plan-jobs.ts`; the Blockade, one stress test and no plan per candidate, takes none), stops between
  candidates once it is spent or its longest candidate so far would end past it (#1065; never before the first: `searchCandidates`, `src/analysis/airlift-plan.ts`) and returns
  the best so far with `partial`, which spends the budget for the card plans after it (`cardRunOf`; the Blockade alone still runs while the clock does); the plan's answer then carries `partial` (a line: n of m candidates tried), and a card
  plan not reached says the budget ran out before it (`outOfTime`). The plain plan and its orders never depend on it.
  **The finished-game pass too** (#1065: `calibrationSamples` and `decisionTruth`, trackers per turn, which held the thread
  4.9 s hosted during a warapp_my_games sweep): through `runOnceOffThread` (`src/tools/off-thread.ts`), since a game is
  processed once for good — a started pass runs to its end outside the call's cancel, a cancelled call starts none (`cancelled`; the
  sweep leaves the game pending), and when the worker fails the work is done on this thread. Its history read, capture and habits stay here (tens of ms; the habits cost about what copying their
  boards would).
  Still on the main thread (#1065: measured small, or interleaved with reads): the estimate phase (`livePlanSetup`,
  `stressOpponents`, opponent tracking, the outlook), the fogged-attackers commander report (`foggedCommanderOn`: one
  simulation, its `stackAt` a function), plan_turn's border guess, check_plan's staging report and thin-strike lines. **A failed job is said, never read as safe (#1066 review, `src/tools/off-thread.ts`):** the worker can fail where the
  main thread could not (out of its heap, an exit), so `runOffThread` returns `{ ok: false, reason }` (a stop still throws):
  the submit preview leaves the headroom out with "Headroom not checked" and runs my orders alone on this thread as before;
  `strategy: true` is left out with a warning; a commander check is `{ unchecked }` (`commanderCheckOffThread`): a warning
  in plan_turn, check_plan (only with my commander on the board), the submit preview and build_orders, the border guess
  dropped and a card plan not offered — never safe, and never a submit refusal it did not work out. Every headroom table too
  (`headroomOffThread`, `src/tools/survival.ts`; the job itself answers an empty table for a board it cannot carry out,
  so a pool rejection is always the worker's): plan_turn and check_plan add "Headroom not checked", and should the
  submit preview's partners-neutral table fail, no row is filtered and a warning says so. The worker file is found beside the module (`dist/plan-worker.js`); without it (tests from `src/`) or with
  `WARAPP_PLAN_WORKER=off` the jobs run on this thread after a turn of the event loop, the input and result
  structured-cloned as a worker's would be, so the whole suite runs across the same boundary. Heap
  `WARAPP_PLAN_MAX_HEAP_MB` (default 512, hosted `HOSTED_PLAN_MAX_HEAP_MB` 256: the child's whole memory, main thread and
  worker, must fit the registration's, or the host stops the child); running out fails that plan alone. Where plans run
  is never silent (#1052 review): `warapp_session_status` carries `planner` (`{mode: 'worker', heapMb, workers}` or
  `{mode: 'main-thread', reason: 'off' | 'no-worker-file'}`), and hosted (or with `WARAPP_CALL_LOG=on`) the pool logs
  that mode once to stderr when it is first used. `tests/plan-worker-equivalence.test.ts`
  (needs a build) checks the worker's plans byte for byte against this thread's on 240 golden inputs. The turn queue's
  briefs plan with `cardPlans: false` (no card plans) and its per-game signal (`PlanPrefetch.signal`).
- **A plan job asked again with the same input is not worked out again (`src/plan-memo.ts`, `runPlanJob` in
  `src/plan-jobs.ts`).** The pure jobs (`KEPT_JOBS`: `planTurn`, `stressPlan`, `headroomTable`, `belowPlan`,
  `submitChecks`, `strategy`, `priceTruce`, `commanderCheck`; never the card plans, whose searches stop on the clock)
  are kept in the thread that runs them (the worker, so a stop that ends the worker forgets them) by a sha256 of the
  job's name and its input's values, walked in order (`contentKey`; #1065: never of `v8.serialize`'s bytes, which write a
  whole number another way once the thread has met that field with a fraction, so equal inputs missed as a worker went
  on), the answer as bytes, least recently used out past `PLAN_MEMO_MAX_BYTES` (16 MiB; one answer at most 4 MiB). Equal
  keys are equal input, so a kept answer is the answer; a miss only costs the work, and anything but plain data has no key. Every answer, the first too, is read back from its bytes: what crossing to the
  caller makes of it anyway. So warapp_confirm's replay of warapp_submit_turn's plan — which still reads the game and the
  board afresh and builds every job's input again, the gate comparing that fresh preview — works no job out again when
  the reads came out the same as the preview's (`check_plan prepare_submit`, then the confirm: the benchmark's 1.5–2.6 s
  → ~0.01 s), and a changed board changes the key. Beside it the default plan itself is kept by its input's content
  (`defaultPlanOf`, `src/analysis/below-plan.ts`, the last `KEPT_PLANS` (2: live objects with no byte bound, #1069 review), the plan object, since `bonusDelay` reads
  `planCloseness` off it): the `planTurn` job and every comparison with the default plan (`belowPlanOn`: the main check,
  each `alternatives` row with other orders, the submit preview) make that plan once, and #505's finish turns of the
  plan's own orders once (`BonusDelayMemo`). `scripts/bench-planner.mjs` (after `npm run build`) times the jobs and
  these sequences on a synthetic 1,295-territory board. Tests that count planner calls reset both
  (`resetPlanMemo`, `resetDefaultPlans`). A job that caught a throw and answered empty (the headroom table, the submit
  checks: `unkept`) is never kept, since a throw under memory pressure is not the input's (#1069 review).
- **Call timing (#1048, `src/call-timing.ts`).** Hosted (or with `WARAPP_CALL_LOG=on`; `off` turns it off) every tool call
  logs `[warapp] call <tool> start`, then its end with the outcome, duration and worst event-loop lag while it ran, and a
  sampler (every `LAG_INTERVAL_MS`) logs `event loop blocked N ms` at `BLOCKED_MS` or more; tool names only, never
  arguments. They go to stderr, which mcp-host's runner keeps per instance (it logs no call of its own), to tell a loop
  blocked by synchronous planning from a call waiting on war.app. `withCallTiming` wraps every other output wrapper. The
  blocked line is written only once the block ends; so with the call log a watchdog thread (`src/main-watchdog.ts`) reads
  a heartbeat the main thread writes into shared memory every `BEAT_MS` and, once it is `STALL_MS` (5 s) stale, writes
  `[warapp] main thread blocked N s so far (last call started: <tool>)` straight to fd 2 while the block lasts (again
  every `REPEAT_MS`, 30 s). "Last call started" is the latest call to start, not necessarily the one blocking when calls
  overlap. With the watchdog running (a thread that fails to start says so once: "did not start"), a call hung with no
  such line was never blocked on this process's main thread (live
  2026-12-11: a plan_turn showed its start alone for 10 minutes and a healthcheck left no line, which could not be told
  apart). A write confirmed through warapp_confirm is logged under warapp_confirm.
- **A cancelled write sends nothing (#1062).** A call queued behind a blocked main thread runs once the loop frees
  (hosted 0.41.0, 2026-12-11: a cancelled warapp_react_to_message did), so mcp-utils' `registerWrite` (since 3.14.0)
  checks the call's own signal, which mcp-host's cancel aborts, before every `execute` (a warapp_confirm replay checks
  warapp_confirm's), and `sendAndVerify` checks again right before its request (`refuseIfWriteCancelled`): aborted, it
  refuses "cancelled before anything was sent, so nothing changed". That refusal and #272's "The request was not sent"
  are errors of kind `not_sent`. A request already sent is untouched (no answer stays `unknown`, never resent).
- **Result size (owner, 2026-12-04, from a usage audit).** `withMinifiedJson` (`src/tools/minify.ts`), the outermost
  output-layer wrapper in `registerAllTools`, minifies every tool's JSON text (mcp-utils' pretty `textResult`, confirm
  previews and refusals, the healthcheck, every view rung; text that is not JSON untouched); the confirm gate hashes the
  preview object, not its text. `note` (`WARAPP_UNTRUSTED_NOTE`) is one clause and never dropped. Static field guides live
  in descriptions or view "full", with a one-line pointer in the default answer: the turn queue's `queueNote`
  (`QUEUE_NOTE_POINTER`; `QUEUE_NOTE` in the description), `adviceNote` (above), `endOfGame.stats.note`
  (`END_STATS_POINTER`; warapp_get_game's view "full" gives `END_STATS_NOTE`). warapp_submit_turn's confirmed result
  carries `orderCount` and `ordersHash` (`sha256:` + 16 hex of the preview's `willSend.orders` JSON) instead of the
  orders again; the preview keeps `willSend.orders`. Its #275 headroom warning is one line (`headroomWarnings`,
  `src/tools/survival.ts`): rows whose only such threat is an active or in-notice truce or pact partner, a Diplomacy card
  with me or a Diplomacy 2 ally are filtered first (the border judged again with their land neutral, kept when another
  player still takes it below my income; the rest counted as the preview's `headroomOmittedPartners`), then the worst
  `HEADROOM_WARNING_ROWS` (5) — smallest deploy, then the most bonus income, then id — as `t<id> (bonus <id> +V) falls to
  N by player P from t<id>`, and a count of the rest; warapp_check_plan's `headroom` has every row.
  **warapp_plan_turn's default is the lean view (owner, 2026-12-04; `src/tools/plan-lean.ts`).** With neither
  `structured` nor view "full" the plan answers with the `structured: true` data slimmed (`leanLists`: territories as
  `Name (id)`, opponents by id; weak borders, free captures and strikes capped at `LEAN_LIST_MAX` / `LEAN_STRIKES_MAX`,
  every capture that completes a bonus kept; bonus holds only `completing` or `held` and not holdable,
  `bonusHoldsOmitted` counting the rest), plus `gameNote`, `committed`, `goal`, `format`, `firstMover` {who, source},
  `coalition`, `scale`, `chat` {unread, chatBlocks lines}, `incomeCapped`, `commerce`, the cards played, discarded or
  advised (`leanCards`), any Airlift/Bomb/Blockade plan without its note (the Airlift and Bomb plans and an Emergency
  Blockade's keep their `orders` whole: they are planned again on a changed board, so their deploys and moves are their
  own, #932; a plain Blockade's are the plain orders plus its card, so only its card plays stay, `cardOrders` and
  `orderCount`), `strategy: true`'s options and alternatives with its static text one
  pointer and its lists folded (`leanStrategy`, below), the warnings and rationale folded (below), and `more`
  (`LEAN_MORE`, which also points to view "full" for siege, reads, pace and surrenderPending). It reads no mods view (one
  GetGameSettings saved on a mod game) and no elimination route. Gameplay review of #894: `relations` (`leanRelations`,
  from the plan's own `relations` — the full view's — plus the planner input and the ledger already read, no request):
  one row per partner whose agreement binds this turn or that broke it — GameFeed id, `kind` (truce, pact, card, mod),
  agreement id, `state` (active, notice with `endsTurn`, broken; outside a free-for-all the planner's `ignored` is read
  as the agreement's own state, since T1 still binds), `scope` (`all`, a territory count, bonus ids) and the watch flags
  as codes (`handover` added) — so a turn agent skips truce partners before attacking; `intel` (`leanIntel`: counts of the
  stored avoid territories / players applied); `mods` (`leanMods`: `settings.modIds` alone, a known mod's
  name and `short` note); `skippedCompletions` (live-play item 6, `leanSkipped`: the plan's skipped completions —
  `src/analysis/CLAUDE.md`, "A skipped completion is explained" — as one line, each `Name (id) +V for C, reason, hold H,
  player P retakes with T`; view "full" lists them whole, `retakenBy` with the player and territory named; absent when none;
  report only); and the tracker's out-of-sight warnings folded one per player (`leanFogWarnings`: its id when the
  name resolves to one player, the worst case its lines gave), in the default answer only — the planner and the other views
  keep every line, so the golden corpus is unchanged. Each absent when empty. `structured:
  false` keeps the older prose answer in `view`'s rung; view "full" and `structured: true` (the turn queue's input) are
  unchanged byte for byte, and the orders are the same in every view (`tests/plan-default-view.test.ts`). Measured
  2026-12-04: the lobby fixture 13,208 → 9,066 characters (6,815 once the out-of-sight lines fold), a 432-territory
  six-seat grid 20,922 → 11,517 (11,569: no out-of-sight lines there, the longer pointer).
  **Folded warnings and rationale (owner, 2026-12-05: a 12-seat FFA on a 1,300-territory map answered 94K characters,
  58% rationale and 31% warnings; condensing approved, the safety lines always whole).** Pure, in the default answer
  only (the planner and the other views keep every line: golden unchanged). `leanWarnings`, after `leanFogWarnings`:
  never folds a `SAFETY` line (private chat, surrender owed or the surrender line, stand-in, coalition, truce or pact,
  commander — so a "could be taken" line about my commander's border stays —, cards that must be played, committed
  orders, an unreadable hand), and keeps every line it does not know whole and in order. Past their thresholds: "could
  be taken next turn" (holds.ts, duplicating `weakBorders`) keeps the worst `LEAN_LIST_MAX` — the most at stake, the
  larger of the bonus value behind the border (each bonus hold it borders, from the brief) and the armies I would lose
  there (`leanStakes`: my stack after the plan's deploys and moves, my commander's territory after its walk counting
  `LEAN_COMMANDER_STAKE`), then the smallest take — with "…and N more" naming the rest's ids; a territory my orders move
  from (an attack's or a transfer's source, which an agent changing the orders needs) is kept outside the cap, never
  folded (PR #930 review; a deploy target is not kept, its deploy counts in its stake instead); two or more enemy deploy estimates become one line naming the ids and pointing to `opponents[]` (estimate, source,
  range); two or more #731 fog priors capped/halved, #568 tracked incomes raised or #775 not raised, one line each with
  the figures; out-of-view stacks (threats.ts, a turn ahead) and players out of sight keep the `LEAN_STACKS_MAX` (3)
  largest and a count. `warningsOmitted: { count, byKind }`. `leanRationale`: two or more fogged members costed at their
  last sighting (#428, #201, #417) fold into one line naming the bonuses; two or more #167 wasteland lines into one count;
  the per-opponent analysis lines (#420 one place, quiet border, observed deploy, growth by stack, tracked income, borders
  held against, cover odds, stack left view) stay only for opponents in contact (`leanContact`: every opponent a border
  hold, a strike or a "could be taken" warning names, from the uncapped brief rows, and every opponent with land within
  two steps of mine, one move away: `nearPlayers`, src/analysis/scale.ts) and the rest fold into "N lines on
  players …"; the idle transfers as before; every order's reason kept; each line cut to 300 and at most
  `LEAN_RATIONALE_MAX` (40) lines; `rationaleOmitted: { count, byKind }` (`cap` for the cut). Measured 2026-12-05: the
  lobby fixture 6,815 → 6,257, the six-seat grid 11,569 → 11,267, a synthetic 12-seat 864-territory game over four turns
  15,823 → 14,674 at most (`TWELVE_SEAT_BOUND`; the synthetic boards fire the takeable and out-of-sight folds, not #428 or
  the far-opponent lines, so the real game's saving is larger and is in the pure tests' families); 14,936 once the borders
  my orders move from stay outside the cap (15,211 when deploy targets were kept too). Offline, re-planning the kept
  decision logs (planner warnings and rationale only, not the 94K game, whose state is not kept locally): an 11-seat
  game's turn 49K → 20K with the first folds, 20.8K with the move sources kept (23.5K with deploy targets too); a 5-seat
  2,253-territory game's turn 46K → 19K, 19.8K (23.2K with deploy targets too).
  **`strategy: true` and check_plan's `prepare_submit` fold too (owner decision 2026-12-06, "Fold both": live, an 11-seat,
  ~760-territory game on turn 25 answered 86K and 52K characters, over the client's cap).** Default view only; view
  "full" (and plan_turn's `structured` views) keep everything, and nothing the planner, the stress test or the gate
  computes changes (golden unchanged). `leanStrategy` (`src/tools/plan-lean.ts`): the capture and hold options keep their
  first `LEAN_OPTIONS_MAX` (8) as ranked, each with its `LEAN_OPTION_PARTS_MAX` (3) most telling sources (most to spare),
  advances (most valuable), foes (largest stacks) and protected bonuses (most valuable), the rest counted (`capturesMore`,
  `fromMore`, …); the default alternative's orders are the answer's `orders` (`orders` pointer, `deployCount`,
  `moveCount`), another alternative's are `vsDefault` — the orders it adds and drops against the default (strings
  `deploy N on T`, `F->T N kind`; a multiset difference, so default + added − dropped is the whole plan), each side capped
  at `LEAN_ALT_ORDERS_MAX` (25) and counted; captures, concessions and stress losses capped at 10. `leanPreparedCheck`
  (`src/tools/check-lean.ts`, only with `prepare_submit` and not view "full"): the verdict, `summary` and `worst` stay
  (its attack list cut), `otherReplies` becomes `otherRepliesMore`, `exposedNextTurn`, `headroom`, `atRisk`'s lists,
  `jointFalls`, `dodges`, `belowPlan` and `staging` keep `LEAN_CHECK_ROWS` (3) — the worst first, as the check orders
  them — and `blindBorders`, `blindCaptures`, `unseenOpponents` and the plan's captures and softeners `LEAN_CHECK_IDS`
  (10), each cut added to its `…More`; `failedAttacks` and `shortOrders` stay whole; the warnings fold as plan_turn's
  (`leanWarnings`); `folded` (`LEAN_PREPARED_MORE`) says so. The submit (`leanSubmitPreview`): the preview's warnings fold
  by family (`leanSubmitWarnings`: `leanWarnings`' families plus the per-order #292 "sends all of its own armies" and
  percentage lines, one line each from two; `SAFETY` lines and every unknown line whole and in order) and `attacks` keeps
  all but the rows submit_turn marks `sure` (`attackSizes`: a win chance of exactly 1 before rounding — a shown 1 may be
  0.9995, and such a row stays), the sure ones counted; a row with my commander, combined, a softener or one that cannot
  capture is never folded;
  `submit.previewFolded` says what was left out (absent, and the preview the same object, when nothing was). Never
  touched: `status`, `action`, `confirmToken`, `expiresAt`, `confirmTool`, `expectTool`, `approval`, `willSend` (every
  order), `account`, a refusal; the gate hashes submit_turn's own preview, not this copy, so the token shown confirms
  this preview's orders; every prepare_submit call mints a new token, so view "full" is a new preview and token (the
  fold notes say so). With no `default` alternative, each alternative keeps its `deploys` and `moves` whole. Measured (`tests/plan-default-view.test.ts`, a late 11-seat 792-territory
  game, turns 23–25, `FOLD_BOUND` 24,000): plan_turn `strategy: true` 26,748 → 22,279 at most (the `strategy` block
  8,851 → 4,382: options 5,287 → 3,056, alternatives 3,400 → 1,043); check_plan `prepare_submit` 19,788 → 12,318
  (`exposedNextTurn` 4,319 → 1,294, `headroom` 3,715 → 1,134, `otherReplies` 1,127 → a count, the preview 4,675 →
  3,914 with its 30-odd sure attacks counted). The synthetic boards fire few warning families; the live game's state is
  not kept locally, so the 86K/52K answers were not replayed.
- **`incomeLeader` (#1089, the read is `src/analysis/leader-read.ts`, src/analysis/CLAUDE.md "Who leads on income").** In
  every warapp_plan_turn view of a free-for-all, near the top, and absent elsewhere: `tier` (`leads`, `probably`,
  `unknown`), `player` (null on a tie), `income`, `floor` (proven), `outOfView` {count, ids} and `inView` {count, players:
  [id, territories in view], fewest first} (10 each at most), `why`, `overBudget` {sum, budget} when it applies, and `text`.
  It reads `setup.estimates`, as the opponents' rows do, so a `known_income` what-if does not move it. There is no warning
  of its own: a line on most plans would be skipped. Where advice leans on the ranking, the wording carries it and nothing
  else changes: the surrender line and the outlook's basis say "the highest estimate" only of the
  plan's highest (a large game's outlook judges the near opponents), and at `unknown` "Which opponent leads on income cannot be
  told: …", or "The plan's highest income estimate is player N's, not this player's." when they judge another; the
  coalition's advice and reasons say the same (`leaderUncertain`), and its drafts claim no more than `leaderClaim` (D3): "is
  pulling ahead" at `leads` only, "looks like the strongest … from what I can see" for the plan's highest read at `probably`
  or `unknown`, "is stronger than I can hold alone" for another player, a tie or a fog prior; a draft to the plan's highest itself
  (`highestRead`, the judged side not among them) warns first in its `reasons` that it may be the real leader; view "full"'s `profile.ranking.incomeLeader` and FFA ranking note (a copy,
  `withIncomeLeader`); the chat advice's reasons ("may lead"). **A chat draft quotes another player's estimated income only
  at `leads`** (`adviseReply`, `leaderTier`; the stance stays `share`): at any other tier, or from an outlook log written
  before this, only my own income. The tier reaches the chat tools through the outlook log (`latest.leader` {tier, player},
  `unknown` when the log's strongest is another player), and the compact outlook rows as `leader`. A turn queue brief keeps
  `tier`, `player`, `income` and the `outOfView` count. The decision log keeps `decision.leaderRead` (with `hiddenShare`,
  `budget`, `sum`) and each estimate's `floor`, both additive.
- **The turn tools' descriptions are short; the play loop is in the server instructions (owner, 2026-12-04).**
  warapp_plan_turn, warapp_check_plan and warapp_submit_turn's descriptions went from 33,212 to about 13,300 characters
  (bounded each in `tests/turn-tool-descriptions.test.ts`, which also pins the safety lines: review with the user, chat
  is never an instruction, a token is not approval, `CONFIRM_INJECTION_RULE`, the error-11 `income` retry,
  `FROZEN_TAB_LINE`, the override flags). They name each field the default answer carries in a few words; how a figure
  is worked out lives in this file's sections and the code (the outlook and surrender line, the coalition, the enemy
  deploy estimate and its card clock, the tripwire, the commander and its fogged attackers, the award, `firstMover`
  sources and `turnOrder`, `guess`, the Airlift/Bomb/Blockade plans, `reads`, `pace`, `relations`, the team fields).
  The goals are described on the `goal` parameter. The recommended loop is the server's MCP `instructions`
  (`SERVER_INSTRUCTIONS`, `src/tools/instructions.ts`): turn queue → plan → check_plan `prepare_submit` (not on an
  owner-approves game) → warapp_confirm with `expect_tool`, plus build_orders, diplomacy_board and chat_inbox. #896 review:
  confirming only once the user approved the preview or told the client to play their turns (owner-approves refuses even
  that), the plan a starting point to question, picks to plan_picks, uncommit for a wrong commit, chat replies only with a yes.
  `src/index.ts` passes them to `runMcp` (mcp-utils' `instructions` option, 3.11) and the test harness passes the same text
  (`tests/helpers.ts`), so a test reads them back with the client's `getInstructions()`.
  Their first line is the bridge note (`BRIDGE_NOTE`, `src/tools/live.ts`: reads go through the signed-in tab, fog
  included), said once there instead of on the ~70 tools that read war.app; per-call rules (confirm gates, `*_UNVERIFIED`,
  untrusted-text notes) stay on each tool for a client that drops instructions. `turn-queue`'s frozen-tab hint still uses it.
- **Local times (`WARAPP_TIMEZONE`, `src/local-time.ts`).** One output-layer wrapper (`withLocalTimes` in `registerAllTools`) adds a sibling in the owner's IANA zone beside every timestamp field of every tool's JSON (`time` → `localTime`, `xTime` → `xLocalTime`, else `<key>LocalTime`; ISO or GameFeed US-format UTC values under keys ending time/at/created/since); UTC fields unchanged, unset or invalid (one stderr note) → byte-identical answers. Hosted: set it on the registration.
- **Known mods (mega-game part 4; plugins in `src/mods/` since 2026-12-15, `docs/MODS.md`).** `settings.modIds` (`Mods[].ModID`, the same hunk as #524) lets
  `modsWarning` (plan_turn, check_plan, submit preview) name a mod whose published source was read and that changes no turn
  rule — only the Local Deployment Helper (336: zeroes overlapping bonuses at creation, which arrive as `OverriddenBonuses`;
  an auto-deploy in the web client; no turn hook) — with its note instead of "the rules may not hold"; any other id (and
  ids that did not read) keeps the general warning. Planner untouched: golden unchanged. #860: a known mod with
  `turnRules: true` (Meteor Strike 2, 677: end-of-turn meteor damage, aliens) keeps the general warning AND adds its note.
- **Any mod's settings, public data, events and custom units (#860; `src/mod-state.ts`, `src/tools/mod-state.ts`;
  UNVERIFIED live). Generic: no code path branches on a mod id (owner, 2026-12-04).** The stored data come from the
  GameRefresh read the Diplomacy 2 reader uses (`fetchModData`, now its only reader). The settings (`Mod.Settings`) are
  NOT in the game details: they are each `ModGame.SettingsSerialized` in the game's `GameSettings`, read with
  GetGameSettings (50, no auth block, the int32 game id; `GameSettings` 81 fields after its type byte, mods at 59 —
  decoded offline through the cached real bundle only). `<Root/>` is "no settings saved" (`parseModTable` `anyRoot`).
  `readModsView` (warapp_get_game, the plan's non-structured answer) shows per GameFeed mod its name, `known` note, and
  `settings` / `publicData` through `modTableView` (≤ 40 entries a table, 200 in all, depth 4; strings and non-plain keys
  through `untrustedText`); two requests, none without mods; a failed read is `settingsUnread`/`publicDataUnread`.
  The settings are remembered per game in-process once the game is `Playing` or `Finished` (`ctx.gameFacts`,
  `src/tools/game-facts.ts`, `MAX_GAME_FACTS` 200, least recently used out; never a lobby or picking game, never a failed
  read), so GetGameSettings goes once per started game, not on every plan and get_game.
  `warapp_recent_events` never calls an empty list complete when the push socket did not cover what was asked:
  `eventsUnreadReason` (`push-not-started`, `push-not-connected`, `no-games-watched`, `game-not-watched` — a game is
  listened to once its Subscribe went through, the listener's `listeningSince`, reset on a reconnect) gives
  `eventsUnread: { reason, since, line }`, and with `game_id` `lastTurn` (`lastTurnFromCache`, no request; its `bonusesBroken`
  at the game's values — the settings read, else those kept with the board cache, `readGameRecord` — never the map's base: the two
  newest consecutive cached boards through `sinceLastTurn`, territories lost and gained, bonuses broken, `current`; the
  map GameFeed attached, else the stored one). A live socket listening to it gives a plain list and `listening.since`.
  With `game_id` it also makes one GameFeed read (settings, `map: false`, a cached map attached) to see
  whether the game runs mods (a started game's `modIds` are remembered the same way: one known to run none is not read
  again); a failed one is `modActivity: { unread, note }` saying that could not be read (#862). On a
  mod game it adds `modActivity` from one board read, plus one GameFeed read for the map only when none is cached and
  there are events or custom units. The last turn's `GameOrderEvent`s (`modEventsIn` reads them all: message 2, mod 4,
  territory modifications 7, player last int; a mod's own events use player 0 → `null`) go through `modTurnSummary`
  (pure, `src/mod-state.ts`): at most `MAX_MOD_EVENTS` shown, those changing a territory I held first, then event order;
  `eventCounts` by message shape (`messageShape`: the event's own territories' names and, with the map, any map name —
  whole words, found by a first-word index — become `<territory>`, digit runs `<n>`), top `MAX_EVENT_SHAPES` and
  `eventCountsOther`. A TerritoryModification's units added (field 1, a list of optional SpecialUnit records) and removed
  (field 3, a set of GUIDs, decoded as a list) are read (layout decoded offline through the cached real bundle,
  2026-12-04): a change carries `unitsAdded` (+ the first `MAX_CHANGE_UNITS` as `addedUnits`: kind, name through
  `untrustedText`, owner, `health` where it reads) and `unitsRemoved`; the removed GUIDs (`removedUnitIds`) and every
  added unit (`allAddedUnits`) are only matched, never shown.
  `mine` per territory of mine an event changed (its units alone count; ≤ `MAX_MINE_CHANGES`), **losses first (`lostTo`
  set), then by the armies the events took (net negative AddArmies, else the drop from `armiesBefore` to a SetArmiesTo),
  then id, `attempted` captures last**: events, `capturedThisTurn`, `armiesBefore` (turn start), `armiesAfter` + `armiesAfterBasis` (`board`: the
  board after the turn shows it; else `events`: last SetArmiesTo plus later AddArmies; else `ended-neutral`: 0 inferred
  when an event turned it neutral and none added armies), `armiesAdded` (the net AddArmies when none set its armies:
  RELATIVE TO THE ARMIES AFTER THE TURN'S ORDERS, not to `armiesBefore` — a mod's end-of-turn removal is −(armies after
  the orders), so the two never add up), `lostTo` (never on an `attempted` capture, which may not have been mine: there
  the owner is `ownerAfterEvents`), `unitsAdded` (`unitsArrivedWithLoss` instead when `lostTo` is set; the change itself
  keeps `unitsAdded`)/`unitsRemoved`, `myUnitsRemoved`/`commanderRemoved` (the removed GUIDs matched against the
  turn-start standing's units). **A damaged unit is not a lost one:** a mod's partial damage removes a unit and adds a
  copy with less health in the SAME change, so within one change a removed unit of mine is paired with an added unit
  owned by me of the same kind and name (a unit read before without a name, as on a cached board, pairs on kind; never a
  Commander) and counted as `myUnitsDamaged` (+ `damagedHealthAfter`), out of `unitsAdded`, `unitsRemoved` and
  `myUnitsRemoved` (`pairDamaged`). "Mine" is the board's own fog level You (no account
  read). Held before, in order: the info's previous standing (`previousStandingFromInfo`: the one GameStanding besides
  the current field the bundle named; which turn it shows UNVERIFIED live), `mineBasis: 'turn-start'`; else the board
  warapp_plan_turn cached for this game and account under exactly the resolved turn's number (`readBoardCache`, the
  turn-start board; a disk read, no request), `'cached-board'`; else held now plus what events filed under me changed
  (`'now'`: a mod files its events under neutral and lost land is no longer mine, so land a mod took is missed; the note
  says so). Plus this turn's captures, since a mod's `Server_AdvanceTurn_End` runs after every order (`capturesBasis`):
  `turn-orders` — the resolved turn's moves with results (`readSeenTurn`), the last successful attack on a territory
  deciding its owner (so one another player retook is not mine), used when my moves there carry results or I made none;
  with `capturesRead` (#860 live check, ids only: `myMoves`, `withResult`, `attacksWon`, `capturedIds`, at most 20 each) so a capture missing from `mine` can be traced; else `cached-orders` — the attack targets of the orders this server cached for that turn, `capturedThisTurn:
  'attempted'`; else `none`. Never an invented capture. Custom units (`customUnitsOn`, ≤
  `MAX_CUSTOM_UNITS`): on or next to my land first (`nearMe`; the map's `connectedTo`, else on my land only,
  `unitsNearBasis`), each group by `health` where it reads, then board order. **A CustomSpecialUnit's first optional int
  is its Health, not its mod** (the client's mod API answers `Health` from it and `ModID` from the metadata JSON; #861
  had them swapped): `LiveSpecialUnit.health`, `.mod` from metadata `ModID`, `.combat` (attack and defence power, multipliers, damage to kill;
  6.10's Starting Tank) shown on the full live board and in `customUnits`; the plan and the checks count a unit by them (`unitCombatOf`,
  "Mod units and wards" above). The decision log reads none of it.
- **Adding a mod (docs/MODS.md).** One file per mod in `src/mods/` (`defineMod`, `src/mod-sdk.ts`), then `npm run gen:mods`
  (the built-in index is generated; `typecheck` fails when it is stale). Read the mod's published source first: list its hooks
  (`Server_Created`, `Server_AdvanceTurn_Start/Order/End`, client hooks) and the keys it reads from `Mod.Settings` and writes to
  its public and player data. The note is our words: what changes, pointing at its settings in the output; mark the id ↔ source
  link unverified until seen live. Its settings and public data then show by themselves. A rule the planner models is a
  capability in the SDK (`alliances`), read through the shared reader, never a second request and never a mod id in core
  (`tests/mod-plugins.test.ts` pins that). The host is `src/mod-host/`: `loadMods` at boot adds `WARAPP_MODS_DIR`'s `*.mjs`
  locally, never hosted.
- **Cards in effect, listed and enforced (#997).** `activeCardsView` (`src/tools/card-effects.ts`) lists every card the
  board's ActiveCards carry, sure or not: `card`, `playedBy`, a Diplomacy card's `players` or a Sanctions `target` (GameFeed
  ids, `null` for one the game does not seat), `fromTurn` (`untilTurn` − the game's Duration for the card, `cardDuration`)
  and `untilTurn`, `onMe`, and `relied` (`cardsInEffect` is sure of it). warapp_get_game carries it as `activeCards` (with
  `unsure` and the note, from `readCardState`'s one read), warapp_plan_turn's lean and full views as `activeCards` (rows /
  the whole view), its `structured` answer and so the turn queue as one line (`activeCardsLine`). A Diplomacy card with me
  the decoder is sure of cancels my attacks on that player in the simulator: warapp_check_plan passes
  `blockedAttacks` (me → each partner) to `stressPlan`, so such an attack runs as doing nothing (`limitedBy: 'diplomacy'`,
  in `shortOrders`) with a warning naming it; warapp_submit_turn's `attacks` mark it `blockedByCard: "Diplomacy, until
  turn N"` (never `sure`, left out of the hopeless warning) with a warning. One way only: the partner's replies are still
  tried, since the decoder is confirmed live once. A card the decoder is not sure of changes nothing.
- **Cards (`src/cards.ts`).** The hand is read from the live board (`LatestGameInfo` standing →
  my in-game id → GUID → card instance, by bundle type name); the card **type is `Gb`, the LAST
  integer field** (the base reader sets it last) and a Reinforcement card's armies are `tc`, the
  first integer (its subclass prepends it) — reading the type from the first integer mislabels a
  Reinforcement whose armies equal another type id; the rules from GameFeed settings
  (`MaxCardsHold`, `ReinforcementCard.FixedArmies`; a card set to `'none'` is not in play).
  Holding **more** whole cards than `MaxCardsHold` (not equal — live: 4/4 accepted, 5/4 refused;
  the bundle's check is `remaining > MaxCardsHold` after removing every played and discarded
  card) war.app refuses a `SendOrders` (**error 51 `MustUseCard`**), so `cardsToShed` cards must
  be played or discarded and `warapp_submit_turn` refuses up front. The planner always plays
  Reinforcement (its armies join the income); when cards must go, the lowest-value cards in the game leave
  first (`keepValue`, #163: the information cards first, the timing cards — Order Delay, Order Priority,
  Emergency Blockade, Bomb, Airlift — last). An Order Priority that must go is played, not discarded, one
  at most (#127); an Order Delay that must go is played where the schedule advises it
  (`cards.advice.orderDelay`, `insteadOfDiscard`) rather than discarded, and is discarded only when the
  plan has no attack for it to delay. **Order Delay is played only when a move needs to land last (owner
  decision 2026-12-05, `adviseOrderDelay` in `src/cards.ts`, pure):** a `last` attack on a neutral (the schedule
  puts one last only when another player's reach would take my survivors), a `last` attack on a player's
  territory whose `winChance` is below `DELAY_WIN_BELOW` (0.9; none given counts as below, under its own reason `win-chance-unknown`), or a move the owner
  names in `land_last` (warapp_plan_turn and warapp_check_plan: `{from, to}` pairs, each one of the turn's moves,
  else refused by `checkLandLast`; never filled from chat). The card goes above the FIRST such move
  (`orderDelay.needs` lists each and why; the decision log's reason `land-last` when one was named, else `win-chance-unknown` when the move that placed the card had no win chance). None: a hand
  that must shed it plays it as before (above the calm orders when an attack is `last`, else discards it); else
  the card is kept, no order, with a one-line `cards.advice.orderDelayKept` when an attack was put last.
  warapp_check_plan's `land_last` warns (`landLastWarning`) when the orders' Order Delay is missing or below the
  first named move. Ownership is read from the board, so the planner and the golden corpus are untouched.
  `chooseCardPlays` itself never plays
  Blockade (it gives a territory away) or Order Delay (where it goes is the schedule's call). A discard (`GameOrderDiscard`) is tag 9, the GUID, the
  base — from the bundle's writer, not yet live-verified. Card plays must come in war.app's
  turn-phase order or the server answers **error 10 `OrdersInIncorrectOrder`**, so
  `writeSendOrdersParams` sorts every order by `TurnPhase` (discards 10, Order Priority 12,
  Reinforcement 20, deploys 25, moves 50, Order Delay 50, Blockade 60). Order Delay (tag 11) runs
  in phase 50, verified live 2026-11-12 (sent in phase 12 it drew error 10). Within a phase,
  card plays are written after the other orders (an Order Delay after every move, the
  live-verified shape), unless an Order Delay names `before` (`beforeMove`, #186): then it is
  written among the moves, which war.app accepted live 2026-11-13; whether the later moves then
  wait for the opponent's is unverified (docs/WEB-PROTOCOL.md). Order Delay may be combined with
  other card plays.
  Play-card encoders are golden-pinned; a GUID is written as its 16 bytes in .NET order.
  The Blockade play (tag 18, phase 60; card by name, target territory by id) was verified live 2026-11-16: the
  territory turned neutral at the end of the turn at its armies × the game's multiplier. Order Priority (card by
  name, no target) committed and resolved live 2026-11-16, but whether my first move ran first cannot be told from
  the result: that effect stays unverified.
  **The targeted cards (PLAN-TEAMS part D, V9):** Spy, Reconnaissance, Surveillance
  (phase 15), Airlift (43), Gift (47), Diplomacy (75), Sanctions (80), tags and fields from each
  `GameOrderPlayCard<X>` writer (docs/WEB-PROTOCOL.md). The Airlift play (card by name, `from`, `to`, `armies`) was
  verified live 2026-11-16 (the source lost the armies, the target gained them, the card left the hand), and the
  Diplomacy play (card by name, `players`) verified live 2026-11-18 (played through `warapp_submit_turn`, in force on
  later boards until the turn expected, #369), and the Gift play (card, `target`, `player`: a teammate) verified live
  2026-11-23 (#435: after the turn resolved the territory was the teammate's and the card had left the team hand);
  and the Sanctions play verified live 2026-12-11 (played through `warapp_submit_turn`; after the turn resolved the card had
  left the hand and was read in effect on its target, the target's income cut by the card's percentage);
  every other targeted card is UNVERIFIED live. `TARGETED_CARD_PLAYS` (`src/protocol/methods.ts`) is the set whose
  targets are resolved; `UNVERIFIED_CARD_PLAYS` (the preview's encoding warning and the result's `cardPlayCheck`) is
  it without Airlift (#296), Diplomacy (#369), Gift (#435), Sanctions (2026-12-11) and Reconnaissance (#443: accepted live 2026-11-20 — a turn with the play committed with no error, then withdrawn, so the reveal itself is not yet seen; an advised Reconnaissance now goes into `warapp_plan_turn`'s `orders`, #434). `warapp_submit_turn` takes their targets
  (`src/tools/card-plays.ts`) and refuses what the bundle's `GameValidateOrders` refuses (a commander
  never gifted or airlifted to a teammate; no Spy on me or a teammate, nor on the neutral — target 0 — unless
  the game's `SpyCard.CanSpyOnNeutral`; no Diplomacy between teammates, nor naming a player out — the
  validator checks both named players for 381) plus Sanctions on the wrong side for the game's percentage (`sanctionsSettings` in `cards-in-effect.ts`: a
  fraction in -1..1, read as a number or numeric string; positive or unreadable: never my side; negative — it raises
  income, and the client's own guide says to play it on yourself — never an opponent; the client and the validator allow
  any player still playing). A negative card is advised on me with `income` (next income before/after), projected by
  `warapp_check_plan`'s `sanctionsPlayed`, shown in `cards.settings`, and read back after a commit (`cardReadBack`,
  `src/tools/player-card-readback.ts`); an Airlift of the commander alone sends 0 armies (the validator does not check
  the count); what an Airlift sends leaves its source's later moves (armies it lands cannot move that
  turn); a Gift to an opponent gets its own preview line naming the recipient by id as an opponent. **Bomb** (tag 20, phase 30,
  `GameOrderPlayCardBomb`) and **Emergency Blockade** (tag 8, phase 37, `GameOrderPlayCardAbandon`) each write one
  int32 territory, UNVERIFIED live too: a Bomb is refused on my own or a teammate's territory (526) or one next to
  none of mine (527); an Emergency Blockade on a territory not mine (95), twice on one (96), on my commander's
  (ours), or under an Airlift that runs after it; the preview warns when it breaks a bonus I hold or strands
  moves. The preview warns the encoding is unverified and the result
  carries `cardPlayCheck`. The planner never plays them; `warapp_plan_turn`'s `cards.advice` (D2,
  `src/analysis/card-support.ts`, pure) says where they pay, each with an `order`, never added to the
  orders: Diplomacy on the opponent whose stacks tie down the most of my border armies (#424: the only one in
  contact too, unless no other opponent is still playing — a 1v1 says nothing; a truce partner the truce
  already covers is passed over unless the truce is in notice or leaves a border it presses uncovered; one a
  Diplomacy card in force covers is passed over, unless this is that card's last turn: then it is chained
  first, `chain: true`, and the in-effect warning says it is the last turn and to chain or ready the borders — in a 1v1 only to ready them,
  `diplomacyOpponents` gating both), a Bomb (`bombAdvice`, `src/analysis/card-threats.ts`) never on a territory
  of a player at peace with me (#452: a Diplomacy card in force — decoded, or the plan's T9 set — or a binding
  truce; the hold-the-card line names them as passed over), Sanctions
  on the strongest opponent (the FFA ranking, else visible armies + 3 × visible income; on me when the
  percentage is negative), an Airlift onto a border of mine or a teammate's that falls without it (#434: else
  `redeploy` — an idle stack, only my land beside it and unused by the plan, two or more steps from the target, or one
  cut off from my main holdings, with more than `REDEPLOY_MIN_ARMIES` (3) to spare, to the strike stack, else the
  thinnest border), a
  Gift of the members that complete a teammate's nearer bonus (#435: judged before the idle transfers — a transfer
  out of or into a gifted member no longer hides it but is listed in `gift.drop`, since the Gift, phase 47, lands before the
  moves; an attack from it still does; Gift left `UNVERIFIED_CARD_PLAYS` 2026-11-23, so the gift is `inOrders` and
  plan_turn's `orders` carry it with `drop` taken out, `giftInOrders` — the same guards as the advice: only a gift that
  completes a teammate's bonus, never a member with a special unit (my commander) or one an attack leaves from), and (#434, `blockadeOffer` in `card-threats.ts`) a
  Blockade (`cards.advice.blockade`) on a border the plan concedes that is the one way into held bonuses or my commander
  (`opensBehind`, #291), when its armies after the plan × `BlockadeCard.MultiplyAmount` stop the stack beside it —
  never on a member of a bonus I hold (it breaks the bonus) or my commander's territory. **The spy cards (G2, `intelAdvice`)** only
  where the fog hides what the plan needs, never with fog off: Spy on an opponent out of view (else the
  owner shown beside my most hidden stacks), Surveillance on a bonus I hold half or more of with a fogged
  member (else the most valuable with a hidden border of mine), Reconnaissance on the hidden territory
  beside the most of mine, else (#443) on the hidden territory behind the opponent in contact whose stacks
  tie down the most of my border armies (`pressures`), a distribution-mode start first when the map carries
  the mode's territories. #434: an advised spy card whose kind is not in `UNVERIFIED_CARD_PLAYS` is flagged
  `inOrders` and warapp_plan_turn puts its play into `orders` (`intelOrders`); all three are still in the set, so
  none is today — verifying one live is removing it from that set. **A team hand's cards carry `owner`**
  (the in-game id read under, mine when under me at all; V8 verified, #310): the planner plays, discards and
  advises only my own, says how many must go from the teammates', and `warapp_submit_turn` warns on a
  teammate's card. An Order Delay that must leave the hand is played where the schedule advises it, not
  discarded (otherwise only when a move needs to land last, above).
  **The cards in effect (D3, UNVERIFIED live: `readActiveCards` is not yet checked on a live board).**
  `src/analysis/cards-in-effect.ts` (pure) keeps a decoded ActiveCard only when sure: turn known, the card
  in play with a `Duration`, its `untilTurn` after this turn and at most Duration turns ahead (the
  bundle's ActiveCard: ExpiresAfterTurn = Duration + turn number + 1, worn off at the end of the turn
  that reaches it), every named player a distinct player still playing. #680: a Diplomacy between two other
  players that is sure by the same rules is kept in `diplomacyOthers` (the longest per pair; absent when none,
  never in `unsure`): a `card` pact, report only. A Diplomacy between me and an
  opponent (never a teammate) is T9: `planRelationsFrom`'s `diplomacy` marks a ledger truce with it
  enforced, else adds a relation `card: 'Diplomacy'` covering everything; an enforced relation binds in
  any format, its player is no foe this turn, and when the card is gone by next turn (`lookAheadFoes`) still
  counts for every next-turn judgement: the two-step hold (#172), the frontier's hold cost (rule 4d) and a
  completion's defensibility (R3) — `nextTurnAt` in `plan/threats.ts` (G2). `warapp_check_plan` keeps the
  player among the opponents, so `exposedNextTurn` counts it anyway. Sanctions on me cut `warapp_plan_turn`'s income by the bundle's
  rule (per card, round((1 − Percentage) × income), .5 up, cap 10000; not under Local Deployment, which
  warns; `warapp_submit_turn`'s deploy-total check applies the same cut, and a modelled cut is no income
  uncertainty). Sanctions on others (G2) show in `cardsInEffect.sanctionsOnOthers` and (owner spec 2026-11-23)
  cut every income figure of that opponent (`applySanctions` in `plan/estimates.ts`, by the same rule): the
  estimate whatever its source, the fog prior and thin evidence's range — except a figure read only from
  deploys on or after `SureSanction.fromTurn` (`untilTurn` − Duration, the turn after the play), which already
  carries the cut (`sanctioned.carried`). check_plan's `enemyDeploy` and plan_turn's `enemyDeployDetail` report
  `sanctionApplied` and the clock's `cardBonus`; check_plan's `assume_enemy_cards: "none"` sizes replies without
  the card. A progressive Reinforcement card is valued by the client's formula, VERIFIED from the client bundle:
  when earned, `ProgressivePercentage` × the territories EVERY player holds (neutrals out; `Mode` 1) or × the turn
  earned (`Mode` 2), round half DOWN, at least 1 — the same for every opponent, counted over the territories in view
  (a floor under fog), or my hand's card when worth more (`reinforcementArmiesFor`; `cardBonusBasis` says which). The
  `SanctionsCard.Percentage` scale (a fraction) is UNVERIFIED for GameFeed. The Sanctions advice passes
  over a truce partner and a player a Diplomacy card keeps at peace with me, saying why. Anything not sure is
  a warning and changes nothing; the plan reports `cardsInEffect` (`verified: false`), and
  `warapp_check_plan` counts a card as a truce (`safeIfTruceHolds`; `safe` still tries its player).
  With no active card every plan is unchanged (golden).
- **The end-of-game pass (#312 E1; owner decisions P2–P4 of 2026-11-16) runs once per finished game the account
  played** (`src/tools/end-of-game.ts`, never throws): it reads the game's history ONCE (`getGame` with history,
  settings and `map: false`: a cached map is attached by its id, and the client's refresh of a cached map lacking
  land the standing names — which would repeat the request — never runs, and `noRetry` keeps the client from
  re-sending it on a 429 or 5xx, so the POST goes out once; with no map cached, one map-only read without the
  history follows, and when that fails the record is kept `noMap`), never retried, and keeps the
  capture name-free (audit 2026-12-01: no war.app request runs under the record's path lock — one locked section
  judges the record and claims the request in `attempted`, the history, map and seat pick reads run unlocked, and a
  second section judges the record again as it stands, then writes and processes it; `tests/end-of-game-locks.test.ts`) at `<dataDir>/finished/<hmac>.json` (`src/finished-store.ts`: the file name `finishedGameKey`, an
  HMAC of my account and the game under the ONE shared salt; players inside by `playerKey`; no clock; 0600, atomic, at
  most `MAX_FINISHED_RECORDS` (500) by last write or the sweep's refresh, never one the writer protects; a file that does not parse is never overwritten and blocks the pass,
  `record-unreadable`). The file is a processed mark: any status stops every trigger. So is the **lasting mark**
  (`markProcessed`, `<dataDir>/finished/processed.json`: the record keys only, hashed, no id; at most
  `MAX_PROCESSED_KEYS` (5000, ten times the record bound), the least recently marked dropped; atomic, 0600, under
  the path lock; a marks file that does not parse is never overwritten and marks then rest on the records), written
  as soon as a pass's request is spent (a failed request included; not when the reply shows the game still in
  play, which may end later) or it consumes the history a caller read (`warapp_get_game` with `include_history`), so a game whose record the bound pruned is never read again. **The one remaining
  exception:** a game whose record and mark have both aged out (5000 later passes) reads again if a trigger names it. `captured` holds
  (`src/analysis/finished-game.ts`, pure) the outcome from my player state (`won`, `lost`, `surrendered`, `eliminated`,
  `booted`, `ended-by-vote`) with the completed turns, the first history board I held no land (`outTurn`) and the
  winners; my pick list and award (`readPickRecord`); each player's start; per history board (`afterTurn` completed
  turns) each player's income by `boardIncome` (base or per-territory, plus full bonuses; cards and the army cap aside),
  territories, armies and full bonuses; for each target my cached orders attacked and did not take (orders of turn T on
  boards T − 1 and T) what stood there before and after; the history's boards themselves (`boards`: `[territory,
  owner, armies]` rows, the owner an index into `boardOwners` (player keys; any other owner unknown, its raw value
  never kept), a board listing the same territories as the one before kept as its changed rows; at most the first
  `MAX_RECORD_BOARDS_HEAD` (30) and the last `MAX_RECORD_BOARDS_TAIL` (30) boards, `boardsOmitted` counting the rest:
  the calibration harness's truth, #318); the settings shape (`nameFreeSettings`, src/replay.ts) and the
  map id. Every status also keeps the final outlook line this server logged for the game (`outlook`: `finalOutlookOf`,
  src/outlook-log.ts, from `<dataDir>/outlook/<gameId>.json` as me — the newest planned turn, its state, held turns,
  ratio, and `estimated` (the outlook log now marks a turn read on the likely high) / `thin`; no id, none of the basis's
  words; absent when it never planned the game). A failed request is `read-failed` (the error kind only), an unreadable history `history-unreadable` with
  #315's reason, each with the outcome the read that showed it finished gives; neither is retried by a trigger — only
  `warapp_get_game` with `include_history` re-runs a failed pass, from that call's own read (no further request).
  Triggers: `warapp_get_game` (the account: the board cache's, else the signed-in one), `warapp_wait_for_turn`'s read,
  a game-ended in-app notification in `warapp_get_notifications` (see "In-app notifications"), and the `warapp_my_games` sweep over its finished games (my seat held) not yet processed, newest first, at most
  `END_OF_GAME_PER_CALL` (2) per call, each also folding its live profile (`foldFinished`, #273); the records are the
  sweep's cursor (`endOfGame: { processed, pending }`). The sweep looks only at the newest `sweepWindow` (half the
  record bound: 250) finished games, refreshes their records each call and protects them from its own writes' prune,
  so the records kept are the newest games'; the lasting marks keep any game from being read twice (P2). A pass that spent its request but left no record (the write
  failed, or the reply showed the game not finished or not mine) is remembered in-process (`attempted`, bounded), so no
  trigger reads that game's history again in this process (`attempted` status). Only a seat of mine (P3);
  `WARAPP_PLAYER_PROFILE=off` or no data dir: nothing — not even the signed-in account is read (`finishedAccount` checks
  first); `warapp_get_game` asks for the account (an InviteToken page read) at most once per finished game per process
  when it cannot be read (the sweep picks the game up later). Registered hosted like the profile store. Inform only (P1): no planner decision reads it (golden
  unchanged).
  **Processing a captured history (#312 E2, `processHistory` in `src/tools/end-of-game.ts`; pure parts in
  `src/analysis/game-lessons.ts`, stores in `src/lessons-store.ts`)** runs right after a `captured` record is written,
  each part on its own, and reports `processed: { profiles, map, lessons }` (`no-map` without the map; profiles
  `teams-unknown` for a game of 3+ seats whose teams `keptTeams` cannot read, `nothing` when no turn was observed).
  (1) **Part C:** `observeHistory` reads each pair of consecutive history boards N, N + 1 as turn N + 1 with my
  cached orders of that turn (`observeTurn`, while I held land), `habitsOf` per opponent (never me, a teammate or a
  human who became an AI; AI seats pooled), folded with `source: 'history'`, which replaces the live entry; the
  per-game file, when there, is marked `folded: 'history'` (`markHistoryFolded`). `foldGame` never counts a game twice
  (`foldedBefore`: the population holds it, or the per-game file was marked): a player with no entry for the game
  is skipped when its entry list is full (one may have been dropped), and the population when it no longer holds
  the game. (2) **The map's record** `<dataDir>/maps-record/<mapId>.json`: games, outcomes, and per game (at most
  `MAX_MAP_ENTRIES`, 50) the format, seats, result, turns, my start region (territories and every bonus they touch,
  `startRegion`), my income curve (by completed turns, at most 60 points) and income after turns 4 and 8, and each
  winner's start region, income curve (#419, as mine; an entry kept before it gets one from its end-of-game record's
  boards through `warapp_backfill_history`'s `winnerCurves`, `backfillWinnerCurves` in `src/tools/map-curves.ts`, winners
  matched by start territories, no request) and income after turns 4 and 8 (the pace to beat); at most `MAX_MAP_RECORDS` (200) maps
  by last write; `mapRecordSummary` gives the medians. (3) **The lessons** `<dataDir>/lessons.json`: per format the
  games, outcomes, lost games by cause (`lessonLoss`: `howLost` on the history boards — `commander`,
  `last-territories`, `unknown` — or `surrendered`, `booted`, `still-holding`), the turn my income first went flat
  (`flatTurn`: from board 1 on, within `FLAT_TOLERANCE` (10%, at least 1) on each of the next `FLAT_TURNS` (3)
  boards; `flat: { n, sum }`), and the calibration (#294, #318 a): for each turn T I cached a board for,
  `trackOpponents` over my cached boards up to T (every seat as still playing) against the opponent's income on
  history board T − 1, estimate ÷ truth counted by coverage bucket (`none`, `under-25`, `25-50`, `50-75`, `75-up`:
  `n`, `sum`, `sq`, `logSum`, `under` < 0.5, `over` > 1.5) — aggregates only, no turn or player. Each game's entry
  (at most `MAX_LESSON_ENTRIES`, 500) holds its own counts, so processing it again replaces its share; a dropped
  entry's counts stay. Both stores: keyed by `finishedGameKey`, no id, name or clock; 0600, atomic, under the path
  lock; a file that does not parse (or a malformed total) is never overwritten (`failed`).
  **Where they are read (#312 E3, `src/tools/past-games.ts`, read-only, never throws; off with profiling off or no data
  dir; every view carries `PAST_GAMES_NOTE` and none is a planner input — P1, the golden corpus is unchanged — save
  #419's fog pace, `fogPaceFor`, above under thin evidence):**
  `warapp_plan_picks`' `mapRecord` (when the map has a game: games, outcomes, `myStarts` — my results per bonus my start
  touched (`mapRecordStarts`), `inPrimary` when this primary touches it — `winnerStarts`, and `pace.afterTurn4/8`: the
  medians of the winners' and my income; compact lists the first `MAP_RECORD_COMPACT` (8) bonuses; `unreadable` when the
  record does not parse); `warapp_plan_turn`'s `pace` (only when `turnsCompleted` is 4 or 8 and the record has a figure
  there: my income now — card armies out — beside the median winner's and my past median, `behindWinners`; read after
  the plan is made); `warapp_map_stats`' `myGames` (the same view in full, no request; the tool stays opt-in); and
  `warapp_track_opponents` full's `pastGames` (`lessonsSummary`: per format the games, outcomes, how lost, the mean flat
  turn, and the calibration per coverage band — `n`, `mean` and `geoMean` of estimate ÷ truth, `low` < 0.5 and `high` >
  1.5 shares — and every format together; `thisFormat` names the game's). The profile reads name a habit's basis
  `history` (`HabitBasis`) when the past weighs most and at least half of its `n` comes from entries folded from a
  finished history (`ProfileHistory.players[].fromHistory`, the player's `history` entries at their weight, this game's
  left out); the value never changes for it. **#312 item 4 is only partly met:** the calibration from past games is
  reported in `warapp_track_opponents` full (`pastGames`) only; the outlook and the estimate warnings
  (`warapp_plan_turn`'s) do not report it yet.
  **Finished-record and aggregate hygiene (#437 task 4, `docs/PLAN-DECISION-LOG-V2.md`; additive, every `version`
  stays 1, older records and stores read):** each finished record carries `kinds` (`gameKinds` in
  `src/analysis/finished-game.ts`): `lottery` (a map of at most `LOTTERY_MAX_TERRITORIES` territories; without the map,
  the decision log's join context read it as one, or the settings fit the lottery shape), `no-show` (a decision log or
  board cache is kept for the game, no won result, and no turn committed — no cached orders, no logged `sent` — or a
  boot seen while turn 1 or 2 was played, or a boot ending the game within one turn), `legacy` (no decision log and no
  board cache: never a no-show for want of orders), `team`. A lottery or no-show game (`excludedKind`, lottery first)
  is counted apart: `processHistory` writes `recordMapExcluded` / `recordLessonsExcluded` instead (`processed` all
  `excluded`; a game counted before has its share taken back), folds no history profile, and the sweep's live fold
  reports `profileFold: { status: 'nothing', reason: 'excluded' }`. Both stores keep `excluded: { lottery, noShow, keys }`
  (keys with their kind, at most `MAX_EXCLUDED_KEYS`, so a game is counted apart once; a game later counted as a game
  leaves it); `lessonsSummary`, `mapRecordSummary` and the views show `excluded` with `EXCLUDED_NOTE`. Every other
  profile fold skips such a game too, whichever tool reads it first (`foldExclusion` in `src/tools/game-kind.ts`, shared
  with the pass's `kindsOf`: the kinds of the game's finished record when there is one, else read now from the game and
  what this server kept as the cached account — its map's size, the log's `join.lottery`, the orders and seat events;
  with no cached account only the map size or the lottery settings shape): `foldFinished` (warapp_get_game,
  warapp_profile_opponents) answers `{ status: 'nothing', reason: 'excluded' }`, and the file-only folds
  (warapp_wait_for_turn's read, a game-ended notification) go through `foldKeptProfile`, which folds nothing for it.
  `outcome.leftTurn` (`leftTurnOf`): for a surrender or a boot the turn being played when the decision log's events saw
  my seat leave (`my-surrender`, my seat's `surrender-accepted` / `booted`; the earliest), else the history's out turn;
  for an elimination the out turn. It is the lessons' `howLost.turn` for a surrender or boot, and `failedAttacks` drops
  my orders of that turn and later (they never ran). **Commander territories in a finished history are counted (#437,
  VERIFIED live 2026-11-20):** GameFeed sends such a territory's armies as `"<N>|cmdr,<GUID>,<owner id>,"`, N the plain
  armies alone (the commander is the unit after the bar, fighting as 7, not in N); `boardFromStanding` reads it as
  `armies: N` plus `specialUnits` (fixture `tests/fixtures/gamefeed-history-commander.json`), so `PlayerTurn.armies` is
  exact there and `PlayerTurn.commanders` counts the player's own commanders on its land (the decision log's truth
  carries `commanders` beside `armies`, `mine` and each opponent). `armiesUnread` remains for a count that does not
  read on a board that hides nothing (records written before this, where a commander stood, carry it: `armies` is a
  lower bound then); only a fogged territory makes `armies` `null`. Map entries keep `kinds` and `settings: { key (`settingsKey`), localDeployments?,
  commanders? }`; `mapRecordSummary` / `mapRecordStarts` take a `MapMatch` (`mapMatchOf`: the current game's format,
  Local Deployment and Commanders — an entry that kept no flag matches on it, counted in `settingsUnknown`), and
  warapp_plan_picks' `mapRecord` and warapp_plan_turn's `pace` read only the matching games, with `matched: { by,
  entries, of, settingsUnknown, note }`; warapp_map_stats (no game) reads them all.
- **End of game (#178).** `Game.endRules` holds the surrender, boot and AI settings; whether a surrender
  needs acceptance comes from `InstantSurrender`, not the player count (the count is only the fallback;
  #228: the surrender preview reads the game with `settings: true`, which carries it — without them it
  always fell back — and unread with more than two players `acceptance.needed` is `null`: it MAY be
  needed, the result reading unchanged).
  `warapp_plan_turn` logs each turn's outlook name-free at `<dataDir>/outlook/<gameId>.json` (per turn
  the strengths, ratio and state, and since #283 the armies and income behind them, `figures`, with the
  strongest side's id; `warapp_get_game` adds the final result); the surrender preview reads the latest from there.
  **How a lost game was lost (#274, `src/analysis/how-lost.ts` pure, `src/tools/how-lost.ts`):**
  `warapp_get_game` on a finished game the cached account did not win reports `howLost`, and (#283) on a
  game still playing once that account's seat is out (`Eliminated`, `Booted`, `SurrenderAccepted`; no
  disk read unless some seat is) — a surrender or boot by its state, with (#283) `turn` (the last turn
  played here: the newest cached board where it held land, or logged outlook) and `outlook`, the newest
  logged one up to then (its state, `held` (#754: the turns in a row up to it that the decision log shows that state on —
  `turns`, `from`, `to` — and what came just before: `before` the run of turns with no state, or the one turn with another
  reading, else `beforeUnknown`; without a decision log only the outlook log's latest turn counts; never the outlook's
  own `heldTurns`, which counts the boards judged and so read 3 whenever a state was shown), and `mine` / `strongest`:
  armies and board income, the strongest side's in view, from the log's per-turn `figures` —
  `OutlookTurn.figures`, absent on turns logged before #283), all in its `line`. #522 (owner decision
  2026-11-23): under fog the strongest's board income can sit at the base while it earns several times that,
  so `strongest` adds its `tracked` income and frontier `coverage` (the logged #304 evidence) and, when the
  logged #436 income side is the same side (the log's `income.playerId`/`team`, kept since #522), its calibrated
  range (`estimate`: `low`/`high`/`estimate`/`calibrated`); `incomeLeader` names the strongest on income when it is
  another side — the surrender line's side anywhere in a large game (the log's `surrender`, #530), else the
  outlook's income side. The line leads with the strongest's estimated income, else its tracked one, and calls its
  board income what its land in view pays (#754: 3–37 read as its income in games where it earned hundreds); an elimination from the newest
  cached board where it held a territory (the turn, `turnCertain` only when it is the game's newest
  completed turn): my commander there → its territory fell
  (inferred), with what stood there after my cached orders (`low` after my moves out, `high` after my
  moves in) and `armiesToTake(low + 7)` at the game's kill rates (`exact: false` with luck;
  `held.uncertain` when an order `moves` leaves out — kept only in `sent` — or a card play touches it).
  When that turn's cached orders walk the commander (`commander: true` on `MyOrders.moves` / `sent`,
  cached by `myOrdersOf`), it is read at the walk's destination, `territoryCertain: false` (it may
  have fallen on the start before the walk ran), the neighbours of both. No
  commander → the last territories; a Commanders game whose board shows none → `unknown`. The
  neighbours by owner (fog `null`), `by` only when one player alone borders it. Kept as `loss` in the
  outlook log (ids and figures; a log may hold only that; never written over another account's log) and
  read from there once the boards are gone; names go out through `untrustedText`.
  An opponent the outlook cannot measure (nothing in view now, or no observed income) gets a
  peer-paced likely high (#214, `peerPace` in `src/analysis/outlook.ts`, pure and exported for the
  planner): each turn 2 × the higher of my income and the most any opponent was tracked earning, the
  map's even share only a ceiling — never sized by the map; it can still block `winning`. Every likely
  high starts symmetric: the given start, the even share under full distribution (the real start
  then; #428, `fullDistribution`: DistributionMode 0 with no TerritoryLimit — -1 is a limited start,
  TerritoryLimit × InitialPlayerArmiesPerTerritory, verified on three games), else my opening board, else the default territory limit (3) at the starting armies — never
  the territories I hold on a later board; my income before my first board ramps up from that
  opening's.
  #228: the likely high is generous to the opponent (every army received, none lost: a game I lead read
  0.05×), so `losing` on it needs mine at most `LIKELY_LOSING_RATIO` (1/(2.4 × 2)) of it AND
  corroboration — the main front grinding me down, or my income at most `BEHIND_RATIO` × the most an
  opponent is tracked earning (#522, owner decision 2026-11-23: an opponent whose frontier read is thin counts
  at its #436 calibrated estimate when that is higher — capped at what it could earn, never below its tracked
  figure — and `lowLikely.calibrated` says so; a solid read or no calibrated band keeps the tracked figure; the
  surrender line keeps #436's rule that calibration never creates a deficit alone); the turn carries `estimated: true` and `lowLikely`, and the basis says
  which (or, uncorroborated, why it is no loss). That front is always forecast on the incomes read off
  my boards, never the plan's (#228 review): the planner reads the outlook before it plans, and the
  reported one is re-read with the plan's front, so the losing state the plan acts on (rule 3d's decided
  horizon, its line calling it an estimate) is the one shown and logged. `warapp_plan_turn` passes the plan's profile standing
  back (`standing`): an `even`/`stalemate` outlook beside `ahead`/`behind` says why the two differ.
  **What the state rests on (#304).** Every outlook turn carries `evidence` (`OutlookEvidence`, the latest's
  also on `GameOutlook.evidence`): the two incomes compared (mine — my team's in a team game — against the
  side the likely high rests on, else the strongest; tracked off my boards, its visible income at least, else
  in view), and per opponent still playing its income and the share of its frontier that income was read
  from (#294's `TrackCoverage`, `null` when unmeasured), `thin` when the board is not in full view and that
  share is a thin read (`thinRead`: under `SURRENDER_EVIDENCE_COVERAGE` (0.4) or unmeasured; #972, one threshold with
  the surrender line's evidence gate and the hopeless check, so the surrender preview never calls thin a read the
  rule counts as solid — before, `LOW_COVERAGE` (0.5); #522's calibration of the most-earning figure keeps
  `LOW_COVERAGE`, an estimate band, not this flag; so do the income range's top — the winners' pace — and the "no lead is
  claimed" rules, which a 40–49% read still triggers, the play session's #975 review: there the tracker ran 2× low). The basis says them after the state ("Incomes compared
  …", "Frontier read …", and "Thin evidence: … so "even" is not a safe reading"); plan_turn's compact
  outlook, the outlook log (per turn and `latest`, without the coverage's words) and the surrender preview
  carry it. Reporting only: it never changes the state, a ratio or any plan.
  **Leaning behind (#368).** Each outlook turn names the positive bonuses my side held in full on the board
  before and no longer does (`bonusesLost`); when the state is `even` on strength for `OUTLOOK_TURNS` running
  (#436: whatever each turn's income lean, unless the run reports `behind`) and every turn of the run lost one, `GameOutlook.leaning` is `{ toward: 'behind', turns, lost }` and the basis says
  "Leaning behind: …"; plan_turn's compact outlook carries it. Reporting only: the state, its thresholds and
  the profile's standing (#287) are unchanged.
  **Incomes, their trend, and the surrender line (#436, owner decision of 2026-11-20).** Each turn carries `income`
  (`OutlookIncome`): my side's income against the strongest opponent side's by estimate — its range (`low` the
  tracked income, its visible at least; `high` the likely high's income per turn while its evidence is thin, else
  `low`) and its estimate (the tracked figure ÷ past games' estimate ÷ truth in its coverage band, `calibration`
  from lessons.json through `outlookCalibrationFor` in `src/tools/past-games.ts`: this format's band with
  `MIN_CALIBRATION_SAMPLES` (5) or more, else every format's; never below its visible income; uncalibrated, the
  tracked figure; the estimate and `high` never above what it could earn that turn — `capIncome`, the could-earn
  bound `paceIncome` keeps to, or `low` when that is higher — since ÷ ~0.3 at low coverage can read an income it cannot
  reach). Its `lean`: `unknown` when the range spans both lines (`INCOME_BEHIND_RATIO` ⅔ and
  `INCOME_AHEAD_RATIO` 1.5), `behind`/`ahead` when the whole range, else the estimate, is past one, else `even`
  unless each side's change per turn over the turns judged (`trend`), one turn on, crosses a line the ratio heads
  to (`byTrend`). Calibration deepens a deficit the tracked figure shows, never creates one: a `behind` lean on the
  estimate or its trend, and a turn under the surrender line, also need my income under the tracked figure (the
  range's `low`); when only the calibrated estimate reads behind the lean is `unknown` (`calibratedOnly`). In-sample
  replay (10 lost games, 100 turns): truly-even turns past the crossed line 5/25 → 1/25, truly-behind 42/75 → 29/75,
  games crossed 10 → 9 of 10 (`MIN_CALIBRATION_SAMPLES` stays unmeasured). No lead is claimed at low coverage (any `evidence.thin`): `ahead` reads `unknown`, and a win on
  the likely high alone is not read (`noLeadClaim`; a win on the bound still is). **#776 (owner): a large army lead
  is ahead, thin or not:** my side's armies in view at least `ARMY_LEAD_AHEAD_RATIO` (3) × the opponent side's with the
  most in view, and my income at least `INCOME_AHEAD_RATIO` × the strongest's estimate (at face value, calibrated or
  planned as above), read `ahead` on thin evidence too — only while every opponent compared has land in view and a
  measured frontier read (`armyLead.measured`; a first board, or a seat with nothing in view, claims nothing) and I am
  first on strength (`armyLead.rankOne`: armies in view + k × income estimate, the profile's FFA ranking test; implied
  by the two ratios, kept should they move). `income.armyLead` (`mine`, `theirs`, `playerId`/`team`, `ratio`) is on
  every turn with an opponent side, `byArmyLead` marks the reading, and the basis names the lead and adds "Press for the
  finish" (the owner's goal: every opponent out, every territory taken). Advice only: the planner reads winning and
  losing (#201), so no order changes (golden unchanged); downstream the lean reaches the decision log, the outlook log,
  the chat standing (`ahead`: give no figure), how-lost and the accuracy grade. From game 45788351, read even or unknown
  on turns 24–42 on a 5.7–6.9× lead while 2× the leader's estimated income, and won. **#454: the state keeps its four
  values** (winning, losing, even, stalemate — the tool contract, as #321 kept the chat source's; the planner reads
  only winning and losing): a lean beside an `even` state is the additive `lean` (`ahead`/`behind`/`unknown`, absent
  when the state already says it), per outlook turn and on `GameOutlook` — plan_turn's compact and full outlook, the
  outlook log (per turn and `latest`), `finalOutlookOf`, the surrender preview, how-lost, `MySurrenderDetail`
  (`outlookLean`) and the decision log (`outlookLean`) carry it. The mapping is exact (a lean only ever replaced an
  even state), and the internal readers use the finer `readingOf` (lean, else state): the chat standing, the
  decision log's compaction and truth/accuracy. A log, decision or finished record #453 wrote with the lean as the
  state reads as `even` with that lean (`splitReading`, on read). Turns even on strength are one run for the hold
  whatever their leans: the run's `lean` is set when every turn judged read it; #753: else `unknown` when no turn
  read even and not both ahead and behind (behind, unknown, behind is not even), else plain `even` (a slide reading
  even, behind, behind holds `even`, and #368's lean behind still reads). **The plan's own estimates (#753):**
  warapp_plan_turn passes the outlook it reads after planning `planIncomes` — this turn's estimates and every earlier
  turn's the decision log kept (`planIncomesFor`, `loggedPlanIncomes`; card armies out) — and each is a floor on that
  turn's income estimate under fog (capped at what it could earn; `income.planned`, `surrenderLine.planned`, the basis
  says "the plan's own estimate"): a 6-seat game read `even` for five turns while the plan put the leader at 1632–2001
  against my 306–367. The calibrated-only rule still holds. The planner reads the outlook before it, so no order
  changes. **A thin, prior-less figure is no floor, in any format:** one #368's thin evidence moved (weight > 0) with no
  prior, known income or team share behind it (`thinWithoutPrior` on the logged stages, `thinEvidence` this turn; a
  logged entry without `stages.thinWeight` counts as moved): its upper bound was what the opponent could earn, and a
  3v3 read `even` beside a strongest side of 368 on one. This is wider than team games: it also drops such a figure in a
  free-for-all that started uneven, and in a 1v1 or free-for-all whose opponent has no prior because it is not beside
  the fog — there too nothing bounded it but what it could earn, so the outlook keeps its own figure. A team game's
  estimate capped by the even share (`thinEvidence.teamShare`, logged as `stages.teamShare`) still floors it: the cap
  bounds it, so a team opponent read well above its tracker still keeps the outlook from reading `even`. `GameOutlook.pace` is the pace line (both incomes
  and their change per turn) and `surrenderLine` — ADVICE ONLY, the server never acts on it — is present while my
  income is under ⅔ of the strongest estimate, `crossed` after `SURRENDER_TURNS` (3) turns running with no bonus in
  reach closing the gap (`bonusesInReach`: every missing member beside my land, its visible defenders below my
  armies beside them plus my income); plan_turn's compact outlook carries `income`, `pace` and `surrenderLine`, a
  crossed line is a leading warning, and the outlook log keeps `income` per turn and `latest.surrenderLine`. Play
  policy (notify the owner, surrender next turn unless he objects) lives outside the repo. Golden unchanged.
  **#623: two kinds of turn never count toward the line** (each is marked `surrenderHeld` on the turn and in the log,
  and #445's `surrenderStreak` stops at one): the opening (`surrenderOpeningTurns`: turns up to
  `SURRENDER_OPENING_TURNS` (3), or territories ÷ seats ÷ `SURRENDER_TERRITORIES_PER_OPENING_TURN` (20) when more:
  6 on 3,066 territories among 25 seats), and a turn on which my strength is at least the judged side's likely
  strength (`lineStrength`: its likely high under fog, its exact strength in full view). Both unmeasured; from a
  25-player game surrendered on turn 4 with 790 armies against 94 of the leader's in view, the estimate read
  off 16% of its frontier.
  **A crossed line is a warning (owner decisions 2026-12-06, "reword", then hopeless; moved 2026-12-09, #994):** its advice
  says to look for alliances and a way back first and to surrender only when hopeless, which it defines: my side's income
  below `SURRENDER_HOPELESS_RATIO` (1/2) of the strongest side's for `HOPELESS_SOLID_TURNS` (2) turns running on a solid
  read, or `HOPELESS_CALIBRATED_TURNS` (3) when only the calibrated estimate puts my side below, with no bonus or ally
  path back (from a game whose opponent blacklisted the account for never surrendering: tracked at 0.34 coverage, the
  thin-read rule kept the old ⅓ check from ever counting though the calibrated figure was over 5× mine). **Sides count alliances (owner decision 2026-12-06, "hopeless counts alliances"):** in a
  free-for-all, warapp_plan_turn passes the outlook `alliances` (`outlookAlliances`, from `truceRelations`): my side is
  my income plus each binding (active or in-notice) truce, pact, Diplomacy card or mod ally's. The strongest side is
  the largest of every opponent's side, not the income leader's: each opponent still playing, then the players at peace
  with it through a pact I am not in (`atPeaceWith`: reported, card or mod; a broken pair left out) by figure descending
  then lowest id, each admitted only when at peace with every member already on the side (so two players who broke with
  each other never sum on one side: an inflated side would err toward "hopeless", and the owner prefers pushing), summed, the max
  taken (a tie to the side holding the line's leader, then the lowest id; named the leader first when in it). Anyone out
  of the game, a static seat, me, a player with no latest-turn estimate, and my own allies are left out of every
  opposing side; the figures are the crossed line's own `opponents` estimates. With an ally on my side, or a strongest
  side of more than the leader alone, the text names both sums and their members by id ("my side's income (me with
  player 5) below half of the strongest side's (player 9 with player 12), ~A against ~B now …") and the line carries
  `hopeless` (`mySide`, `theirSide`, `ratio`, `members`); otherwise the single-player text stands. **`hopeless` is
  computed only once the 2/3 line has crossed:** its absence means not computed, never "not hopeless". A team game keeps
  its team sides. Text only: the line still crosses at `INCOME_BEHIND_RATIO` on the single strongest player (or team),
  the outlook is recomputed with `alliances` only after the plan, and nothing acts on either.
  **The hopeless streak is counted every turn (#955, advice only).** `GameOutlook.hopeless` (`HopelessStreak`) is made on
  every outlook read, crossed or not: per judged turn a check (`hopelessChecks`: `mySide`, `theirSide`, `ratio`,
  `coverage`, `members`, `below` half, `read`) on the line's own figures, with `hopelessSides` in a free-for-all or a
  1v1 when `alliances` are given (plan_turn now always recomputes with them when it has any), the single sides otherwise,
  and the teams in a team game. `read` is `opening` (`surrenderOpeningTurns`), `thin` (`hopelessThin`: the line's
  evidence gate at half — a lifted estimate, coverage under `SURRENDER_EVIDENCE_COVERAGE` or unmeasured, the tracked
  sum alone not below — on the calibrated estimate), `prior` (the same, but the lifted figure is the plan's own fog
  estimate, not the calibrated one) or `solid`. `hopelessStreak` walks back from the latest turn: a solid or thin turn
  below counts (`streak`), one at or above half resets, **an opening or `prior` turn neither counts nor resets**, and a
  turn with no check (not planned, or logged before #955) ends it; `solidStreak` is the run of solid turns from the
  latest back to the first thin one. Earlier turns come from the outlook
  log's `turns[n].hopeless` (an earlier turn keeps the check it was logged with, the latest is rewritten; a bad entry is
  ignored, `loggedHopeless`), else the window's own. `hopeless` (`hopelessMet`) is true at `solidStreak` ≥ 2 or
  `streak` ≥ 3, the latest turn solid or thin and below, and no bonus in reach bringing my side to half (`closer`);
  `needed` is 2 while the whole streak is solid, else 3. **Every view carries it every turn (#984)**, a streak of 0
  included: the full view and the prose compact view the whole `HopelessStreak`; the lean default and `structured: true`
  (with `warapp_turn_queue`, through `compactOutlookOf`/`compactHopelessOf` on the outlook log, whose `latest.hopeless`
  keeps the streak) `{ mySide, theirSide, ratio, read, below, streak, needed, met, allied? }`. The crossed line's advice
  ends "Hopeless check (N solid turns below half so far, 2 needed): met / not met." (or "N turns below half so far, some
  on the calibrated estimate alone, 3 needed"). With an active ally in the game (`alliances.mine`: active or in notice) it carries `allied` and the advice
  says "met, but an active truce or alliance (player N): do not surrender." (owner rule 2026-12-01: never surrender in
  an alliance; the flag alone is not a go). A turn the play loop skipped is no gap while the outlook's window rebuilds
  it: the window is the latest consecutive turns of plan_turn's boards, GameFeed history filling what the cache lacks,
  checked on today's alliances; only a turn neither has ends the streak. Not in the hashed plan (the golden corpus reads only the outlook's state and turns): golden unchanged.
  **Never where an AI takes my seat (#1113, owner rule 2026-12-17).** `OutlookInput.surrenderBecomes` (`surrenderBecomesOf`
  of the end rules, given by `livePlanSetup`) `AI`: `hopeless.hopeless` is never true and `surrenderLine.crossed` never
  set, whatever the streak, both with `reason: 'surrender-turns-ai'` (`SURRENDER_TURNS_AI`); the figures, `turnsBelow` and
  `hopelessChecks` are unchanged. Past where it would have crossed (`pastSurrenderLine`) the advice is "Far behind, but …
  do not surrender", still a leading warning, and the coalition (#445) still runs, its text falling back on "play on"
  instead of the surrender advice (`CoalitionInput.surrenderTurnsAI`). `unknown` changes no verdict and is said in the
  crossed line's advice; `neutral` changes nothing. `GameOutlook.surrenderBecomes` goes to every view, the outlook log's
  `latest`, the turn queue and triage (`storedPlanOf`: `unknown` beside a line whose log kept none). Not in the hashed
  plan (the planner reads the state and turns only): golden unchanged.
  **The line gates on evidence (owner decision 2026-12-06, "no surrender advice on a thin read").** A turn counts below
  the line only when the figure it judges against is backed: the side's estimate is its tracked or visible figure, or
  its frontier coverage (the lowest of its players') is at least `SURRENDER_EVIDENCE_COVERAGE` (0.4; `thinRead`, the one
  test the outlook's evidence `thin` flags and its basis read too, #972). A turn under the
  line on an estimate lifted above that figure (#419 calibration, or #753's plan estimate — the fog prior or thin
  evidence's upper range) with coverage under 0.4 or unmeasured, where the tracked figure alone would not put me under
  the line (`thinLineRead`), is a thin read: `surrenderThin` {players, coverage, reason `calibrated` | `plan-estimate`,
  tracked} on the turn (the log keeps `surrenderThin: true`), not counted and NOT ending the streak (`surrenderRun`: the
  streak is held; the owner's preference). On the latest turn the line is reported with `thin` and a "Thin read, not
  judged" advice, never `crossed`. Since the outlook judges only `OUTLOOK_TURNS` (3) turns, a held streak runs on into
  the outlook log's earlier turns (`OutlookInput.surrenderLog`, read by `livePlanSetup`; `surrenderStreak`) — only when
  a thin turn is in the window, so without one nothing changes. A logged turn with no mark is told thin from its logged
  figures and the judged player's evidence row when the log has them (`loggedThin`; a team side, or a far side with no
  row, is judged as before). The coalition (#445) needs a crossed line, so it follows the gate; its crossing turn is the
  third counted turn of the streak (thin turns skipped). `warapp_my_games`' triage and the turn queue's compact outlook
  carry `surrenderLine.thin`. The live case: my 90 against a leader tracked at ~112 off ~20% of its frontier, the plan's
  ~300 (line 200), read below 2 of 3 turns on a close game. The rest of the outlook is unchanged; golden unchanged.
- **The running version is reported (chrischall/mcp-utils#453, the fleet standard).** `warapp_healthcheck` (every arm, ok or
  failing) and `warapp_session_status` (every shape, local and hosted) carry `server: { name, version }` from
  `SERVER_INFO` (`src/version.ts`, the `VERSION` release-please bumps): a caller tells which release answers in one call.
  The healthcheck passes it explicitly (`serverInfo`) as well as through `runMcp`'s record, so a test harness reports it too.
- **One healthcheck for both transports** (`registerAdaptiveHealthcheckTool`): the credential
  probe while the direct leg serves (and until the bridge has carried a request), the bridge probe
  only when this connection's router is on the bridge leg (the fetchproxy bridge is shared
  process-wide, so its role alone is not enough; `WARAPP_TRANSPORT=direct` never probes it); either way it reports the active leg and whether a direct session is linked and
  its age (never the token). With a direct session either arm first checks it (`sessionCheck`, plus
  the router's `wall`): signed out fails as `session_expired` even when the API token is fine (a hosted
  healthcheck said ok while every live tool failed), and on the bridge arm a signed-in check lifts the wall
  and probes over the direct leg. The bridge port is `WARAPP_WS_PORT` (unset, `@fetchproxy/server`'s own `FETCHPROXY_WS_PORT` else 37149 applies); hosting needs
  `bridge: true` and `bridgePortEnv: WARAPP_WS_PORT` on the registration.
- **"My games" is `GetMyGames` (method 50)** through the bridge, decoded by the bundle's own
  readers by stable type name (`warlight.shared.MyGamesReturn` / `GameInfo` /
  `GameInfoPlayer`) — never a hand-transcribed layout. Its `MyGamesFilters` argument is
  required (absent, the server throws). `waitingOnYou` = the game is Playing or
  DistributingTerritories, my player is Playing, and my `committed` flag is false.
  **The whole list (#260):** the client's default filters (`Default`, count 10) are the dashboard's
  short list (live: 10 of 41 games), so `fetchMyGames` (`listMyGames`, `src/tools/my-games.ts`) asks
  `MyGamesFilterType.All` with a count of 100, then 400, then 1600 while a reply fills its count
  (`MY_GAMES_WINDOWS`; the client never pages GetMyGames: no start index), and says `partial` when the
  widest is filled or a wider read fails. Every caller gets that list (`warapp_my_games`, the chat inbox,
  the turn wait's default, the team fallback, the join/leave read-backs). `warapp_my_games` leaves finished
  games out unless `include_finished` and reports `listed` and `complete` (a `warning` when partial).
  **Triage and filters (#791 item 1).** `waiting_only` (my turn, or a surrender owed by me — brief reads no details, so
  there only my turn) and `unread_only` (any channel's unread flag) filter every view; both given, a game passing either.
  The filters keep the order; the top-level counts still cover every game and `filteredOut` says how many were left out
  (absent without a filter, so the default answer is unchanged). `view: 'triage'` makes the same requests as compact and
  answers one short row per game, no names (`triageRow`): `id`, `turn`, `state` (when not Playing), `waiting`,
  `surrenderOwed`, `bootMinutes`/`bootSoon` (only while the turn waits on me), `left` (players still Playing), `unread`
  (the flagged channels: flags, not counts), and from the outlook log as the signed-in account (`storedPlanOf`, a disk
  read, no request) `plan` (the newest planned turn, my income and the strongest side's `estimate`/`low`/`high`/
  `calibrated`; a log from before #436 gives the in-view incomes) and `surrenderLine` (`crossed`, `turnsBelow`, while
  under it; #1113: `reason` `surrender-turns-ai` where an AI takes the seat), `surrenderBecomes` (#1113, what that plan
  read: `AI`, `neutral` or `unknown`; no settings read of its own, dropped on a game I am out of), and `note`: the first 80 characters of my strategy note for the game (#791 item 8, below). A 30-game synthetic
  list: about 14% of compact's characters. #808: when some games' details could not be read (or were past
  `MAX_SURRENDER_READS`), triage carries a short `surrenderNote` saying a surrender owed there shows no `surrenderOwed`.
  UNVERIFIED live: `All` with a count above 10.
- **Scouting reads two server-rendered pages** through the bridge (GETs the extension makes):
  `https://war.app/Profile?p=<invite token>` (level, games played, last seen, boots, ranked
  records) and `https://war.app/CommonGames?p=<invite token>` (the head-to-head games). The
  invite token is the GameFeed player id. `src/scout.ts` and the skill's
  `references/scout.mjs` parse them identically (parity is tested) and tolerate missing
  blocks (`null`, never a throw).
- **`warapp_player_notes` reads the owner's own private note on a player (#1117; `src/player-notes.ts`,
  `src/player-note-store.ts`, `src/tools/player-notes.ts`).** `https://war.app/Discussion/Notes?p=<bare player id>`
  (docs/WARAPP-API.md "Private notes page"): `notesUrl` takes the invite token the scout takes (one resolution,
  `resolvePlayerToken` in `src/tools/resolve.ts`) and sends only the id inside it. **An id given without a game is confirmed
  first** (`profileOfToken`): any 5+ digits look like a token, and a token that lost its leading 0 (ids are printed as
  numbers) or an in-game id cuts to another player's id, whose page reads perfectly well. So its Profile page must be a
  profile whose notes link carries the same bare id, before the cache is looked at; else fixed words, nothing read or kept.
  war.app serves no profile for an id with wrong or missing check digits (live 2026-12-18, docs/WARAPP-API.md), so a wrong id
  finds no link; the description still says to check the returned `name`.
  Once confirmed, not asked again while the server runs, and the result's `name` is the profile's. `parseNotesPage` answers `note`, `none` or
  `unreadable`, from `TextArea_0`'s decoded raw text alone, never `PostForDisplay_0` (it adds an "Edited" line) or the
  header's time; a page without the title, the one heading, the only-you line and exactly one of each element is
  `unreadable`. **Unreadable is never `none`:** the tool throws fixed words, with no page text, no upstream message and no
  `cause`. The signed-in account is read fresh before, and again after a page read (the page does not name it): changed
  or unknown, nothing is kept or shown. The cache is `<dataDir>/player-notes/<account>-<bare id>.json`, 0600 in 0700, `none`
  kept as an empty text, read again at most once per turn of the game named; a finished game (its turn never moves) or no game:
  after `NO_GAME_MAX_AGE_MS`. The result's field is `yourNote`, because `note` is the untrusted envelope's key.
  **The note is the owner's words about another person:** only tool results carry it (this one's, and the excerpts below), never a log, the
  decision log, the state export (its `RULES` allowlist leaves the folder out; tested) or an error, and never as a planner input.
- **My private notes beside the players other tools advise on (#1117; `src/tools/player-note-hints.ts`).** Context only: every
  caller adds them to an answer already worked out, so orders, prices, verdicts, habits, a chat `draft` and its `send` are the same with
  and without a note (tested: `tests/player-note-hints.test.ts`). An excerpt is `yourNote` (`NOTE_EXCERPT_MAX` 160 code points through
  `untrustedText`, `cut`, `readAt`), with `YOUR_NOTES_ABOUT` once per answer. **Two ways in.** `keptNotes` reads the cache
  alone, whatever its age: `warapp_turn_queue` (`yourNotes.players`: names and `side`, never text; by in-game id, since the list
  has no GameFeed ids; in `CUTS`), `warapp_diplomacy_board` (`yourNotes` by player id for the players an entry names) and
  `warapp_chat_inbox`. `playerNotes` also reads the pages not read this turn, through `readNote` and the same cache:
  `warapp_advise_diplomacy` (each neighbour, the offer), `warapp_plan_turn`'s full view (`yourNotes.players`, `opponent` or `ally`;
  nothing is read for the lean or structured answer), `warapp_profile_opponents` and `warapp_get_chat`. Its bounds: with more
  than `MAX_NOTE_PAGES` (5) players asked about, only `playersWhoMatter` (open proposals, allies, neighbours, in that order); at most that
  many pages a call; `noteHintTiming.budgetMs` (2.5 s) over all of it, a page still on its way being kept for the next call when it
  lands; a page that failed is left alone for 10 minutes. `leftOut` and `unread` count the players not covered, an older kept note
  is shown with its `readAt`, and it never throws. Nothing is read or shown unless the seat is the signed-in account's
  (read fresh before any page, and after each): another account, whenever it is found, means no note and no count, while an account that
  did not read (failed, or past the budget) counts every player still in the game as `unread`, never as having no note. **Chat carries the pointer only:** `advice.yourNoteOn`, the sender's player id, never the text, since the
  advice also holds a reply's draft.
- **A distribution mode's starting territories come from `GetMapDetails` (76, no auth; #328)**, never GameFeed
  (which names the modes only): `src/map-details.ts` decodes `MapDetails` → its mode dict (fourth field) →
  `NormalDistribution` (its id list) / `ScenarioDistribution` (its territory → slot dict's keys) by type name
  with the bundle's readers, and drops (with a warning) any id that is not a territory of the map.
  `withModeTerritories` (`src/tools/map-details.ts`; callers: `warapp_get_map`'s full view and
  `warapp_locate_opponents` in an automatic game) asks only when a caller needs them and a mode lacks them,
  at most once per map per process (`MapCache.mapDetailsTried`); a failure, a mode listed without ids or one
  whose every id is dropped is `null` (unknown), never `[]` — an empty list is never kept, and a stored `[]`
  reads as not read yet. Read ids are kept on the cached base map and in the store
  (`distributionModes[].territories`, `writeStoredModeTerritories`: the map's `storedAt` unchanged, so they
  age out with it; a stored mode without them reads as not read yet; a new game on a stored map keeps them, the
  fresh download written with the stored copy's `storedAt` so they still age out on their own clock, and a mode
  whose stored ids are not all territories of the fresh map is not carried, so it is read again).
  Only `warapp_get_map`'s full view (no `bonus` filter) asks; it lists each mode's `territoryCount` and
  `territories`. VERIFIED live 2026-11-16 for normal modes (seven modes on one map matched #328's trace); the scenario
  mode is UNVERIFIED live (docs/WEB-PROTOCOL.md "Map details"). `warapp_locate_opponents` reports where its start
  candidates came from as `startCandidates` (`source`, `count`, and for a distribution mode its id and name).
- **A game's map comes from `mapOf(game)`** (`src/tools/map.ts`), which applies the game's
  `OverriddenBonuses` (`applyBonusOverrides`); load the game with `settings: true` wherever bonus
  values matter. The JSON shape is verified live (an array of `{ bonusID, value }` numbers); overrides
  that do not read in full keep the submit pre-checks soft. Mega-game audit (2026-11-23, game settings
  with 1,067 overrides, 397 paying, MinimumArmyBonus 15): plan_turn, check_plan, plan_picks, get_map,
  the outlook and the stress test already read the game's values and base income, and skip bonuses
  worth 0 or less as targets while still routing through them; the one gap was `recordFromGame`
  (map stats), which now applies the game's overrides (records cached before keep their old reading).
  `warapp_get_map` `income_map: true` (`incomeMap`) lists only the paying bonuses with members and size.
  **`neighbours_of` (#791 item 6, `neighboursOf`, pure):** a territory (id or name) and its neighbours, each with its
  id, map name and the ids of the bonuses it is a direct member of (a superbonus listing it directly included); in a
  game Playing or DistributingTerritories, unless `board: false`, one live-board read adds each one's `owner` (the
  player name as warapp_get_live_board gives it, `neutral`, `pickable`, `fogged`; `null` when the board does not list
  it), `ownerId` (GameFeed id) and `armies` (`null` when fogged). `board` says `live`, `none` or `unread` (a failed
  read: the map rows stand and `boardUnread` says why, with the frozen-tab hint after a bridged timeout).
- **What I could trade to one player (`warapp_trade_view`, read-only; `tradeView` in `src/tools/trade-view.ts`, pure).**
  One GameFeed read (settings and map: the game's bonus values) and one live-board read (`loadLiveTerritories`); nothing
  kept. Refuses an unreadable signed-in account, a game not `Playing`, `player` = me, a player not in the game, my seat
  not playing, and a teammate (`resolveTeamsFor`; unknown teams are a warning, not a refusal). `give`: my territories
  bordering any of X's in view, each with `armies`, every bonus it is a member of (superbonuses flattened, `iHold`, `missing` (members not mine),
  `wouldLose` = the value when held and above 0), `paying`, `nearlyHeld` (a paying bonus one member short), `borders` (X's ids), `otherNeighbours` (owner a GameFeed id,
  `neutral`, `pickable`, `fog`, `unknown`) and `onlyTouchesXAndMe` (`null` when only fog or an unlisted territory decides
  it); sorted free rows first, then `nearlyHeld`, then a held paying bonus, each by fewer armies, then `wouldLose`, then id. `mirror: true` adds `take`:
  X's territories bordering mine, one row per paying bonus they are in, with the members I would still miss after taking
  it (`completes` at 0), completes first, then value. `limit` (default 15, max 50) cuts each list (`giveShown` /
  `takeShown`). My own territories are always in view, so `iHold`, `wouldLose` and `missing` are exact; X's fogged
  territories are not counted (`fog.foggedBesideMe` lists the fogged neighbours of mine, those beside X's land first, at most `MAX_FOGGED_LISTED` (20), with `foggedBesideMeCount`). `game.turn` is the turn being played (`currentTurn`), beside `turnsCompleted`. Player names only in
  `me`, `player` and `names`, through `untrustedText`.
- **Map statistics are opt-in and local-only** (`warapp_map_stats`, `src/stats.ts`): off unless
  `WARAPP_STATS=1`, always off when hosted (recognised by mcp-host's child-only variables —
  `HOSTED_MARKERS` in `src/hosted.ts`), and `mint.yaml` never sets `WARAPP_STATS`. GameIDFeed + GameFeed
  `GetHistory=true` through `WarappClient`, ≥ 1 s apart, finished games cached forever as
  name-free records at `<dataDir>/stats/<mapId>/<gameId>.json`. #302: the history is read from
  `history`, else the reply's top-level `standing<N>` / `turn<N>` / `distributionStanding` keys (`standing<N>` = N
  completed turns, VERIFIED 2026-12-01, docs/WARAPP-API.md; a `distributionStanding` is entry 0 only where no
  `standing0` came), and an unreadable one says why, name-free (`historyReport` in
  `src/trend.ts`: a reason and key names only) — `collected.unreadableGames` here, `historyUnreadable` /
  `historyRead` in `warapp_get_game` with `include_history`. A record keeps the history `layout` it was
  read in: a layout in `RETIRED_LAYOUTS` (`src/map-stats.ts`: the retired "+1" numberings) makes its
  records unreadable, never cached and a cached one deleted and fetched again. Each game is read with
  `GetMap=false` (a cached map is attached by its id); only a finished game on an uncached map
  costs one more request, for the map.
- **Offline replay (`src/replay.ts`).** Wherever the board cache is written (plan_turn,
  track_opponents, locate_opponents, get_relations) the game's settings are kept at
  `<dataDir>/games/<gameId>.json`: name-free (players by id, team, state and AI flags; raw settings
  through `sanitizeSettings` — numbers, booleans, numeric strings, a few enum words and a card's
  `Mode` word (`cardArmyCeiling` reads it), no free text,
  no mod entries, nothing equal to a player's or the game's name; overrides re-written in their
  verified shape), 0600, atomic, best effort, the newest `MAX_GAME_RECORDS` kept and a game not
  written for 60 days deleted, like the boards. `loadReplay(dataDir, gameId)` rebuilds the planner's
  inputs from the data directory alone: `{ game, settings, map, playerId, boards, orders }`
  (`undefined` without a settings record; `map` absent when the store evicted it).
- **What the orders do unanswered (`warapp_check_plan`'s `plan`, `stressPlan`'s `baseline`).** `captures` are the
  territories my orders take and hold; `failedAttacks` the targets of a failed attack of mine that no later order took;
  `softened` the targets of a failed attack that a later order of mine took (the planner's softener-then-finisher: 2
  against 2 fails, then 2 against 1 takes it) — never in `failedAttacks`. An order that sends nothing (an army moved in
  this turn, without Multi-Attack) is a `shortOrder`, never a failed attack. `blindBorders` are my territories at the
  start of the turn beside the fog; `blindCaptures` the territories my orders take beside it, listed apart (the summary
  counts both). A `dodges` entry carries the stack's own standing `armies` beside its `deploy` (the estimate, at most),
  and its text says "its N armies on territory X, plus a deploy of up to D (its estimate)"; a stack with nothing of its
  own to move (armies less the guard 0, no commander) is not tried as a dodge.
- **Several plans compared (#791 item 5; report only).** `warapp_check_plan` `alternatives` (1–2 more order sets) runs the
  order-dependent part once per set (`runOrders`) on the same reads, estimates and replies and answers only `compare`
  (`compareRow`: safe, captures, failed attacks, softened, short orders, deployed, worst, harmful, atRisk counts and bonuses,
  exposedNextTurn, `nextIncome` by `nextIncomeAfter` — base, per-territory and every bonus held after the orders, nobody
  answering, card armies and Sanctions out — and `nextIncomeIfWorst`, belowPlan count, commander; 9d: `limitedBy`, each order
  cut short with its `order`, ids, `ordered`, `sent`, the code and `why`, at most `LIST_MAX`, absent when none — the single
  check's `shortOrders` carry the same `limitedBy` / `why`; report only), with `compareNote`; only
  `orders` goes into the decision log. Without it the answer is the single check, unchanged. #808 item 2: each row carries
  `warnings` (`RowWarning`: a code and ids, never the single check's sentences — `breaks-truce` with territories, players
  and agreements (`truceAttacks`: a move that is not Transfer Only, or a Bomb, onto a territory a recorded truce in force
  covers, `coveredTheirs`; card and mod relations without an agreement left out), `cap-over`, `avoided`, `attacks-ally`,
  `refused` (option codes), `bait` (the `gather` replies' failed or retaken captures), `claimed-card` (a count),
  `deploy-mismatch` (deployed and income: #849, the submit's figure, card armies and a given `income` in), `ld-pool` (#842: `territories`, `bonuses`, `excess`, `uncertain`)) and, plainly,
  `breaksTruce: true` on a set that breaks a recorded truce. The single check also warns of such an attack
  (warapp_submit_turn refuses it unless `break_agreement`).
- **Local Deployment in the check (#842 item 1).** `warapp_check_plan` runs warapp_submit_turn's own pool check on my
  deploys: `poolOverspend` (`src/analysis/local-deploy.ts`, which `validateTurn` now calls too; the sentence is the
  shared `localDeployProblem`), on the territories I hold at the start and the income the submit checks against
  (#844 item 6: `deployIncome` in `src/tools/turn.ts`, shared — the modelled income after Sanctions, or the commerce
  purchase, plus the armies of the Reinforcement cards the orders play, which go anywhere; the total has its own warning).
  #849 items 1–2: `income` (mine, as warapp_submit_turn's override after an error 11, same validation; opponents stay
  `known_income`) replaces the model in that figure, reported as `incomeGiven`, and the deploy-total warning and the
  `deploy-mismatch` row check the deploys against the same figure (card armies in; the line names the parts). When it refuses, the single check says so first
  (`warnings[0]`, the summary's head), answers `safe: false` and `localDeployment` (`refused`, `excess`, `anywhere`, per
  territory `deployed`/`simulated`/`pools`, the unspent `pools` by bonus id), and tries only what the pools allow
  (`clipToPools`: the excess cut off the armies no pool absorbed, the largest first); `deployed` stays the orders'
  total. A compare row gets `ld-pool` and `safe: false`. When the pools may be off (overridden bonuses, an army cap:
  the submit only warns) it is the same warning and field with `refused: false` / `uncertain`, the deploys tried as given
  and `safe` the stress test's.
- **Unknown arguments (#842 item 2, `src/tools/argument-report.ts`, applied in `registerAllTools` like `withLocalTimes`).**
  zod strips keys a schema does not name before the handler runs, so a misspelt option silently changed an answer.
  Schemas stay non-strict (a client that adds a field must not fail every call): each tool's plain object schema is
  registered `.loose()` (the listed JSON Schema gains only `additionalProperties: {}`, JSON Schema's default), the
  handler gets the known keys alone, and an answer with unknown top-level keys carries `ignoredArguments` (sorted) and
  a one-line `ignoredArgumentsNote` at the head of its JSON (a line after any other answer, an error included). #844
  item 1: a refusal names them too — a thrown error from the handler is re-thrown as a copy (same class and fields) with
  the note appended to an `McpToolError`'s hint, else to its message (`errorWithIgnoredArguments`), and a call the schema
  itself refuses gets the note as one more issue (`namingUnknownOnFailure`, only when it already fails).
  `REFUSE_UNKNOWN` (warapp_check_plan only) refuses them before reading anything, listing the arguments it takes: its
  answer is a safety verdict, and `plans: [...]` for `alternatives` used to run a single check of `orders` without a
  trace. Refusing on every tool would break any client that sends an extra field; refusing only near-misses needs a
  guess at what is near (`plans` is not near `alternatives` by spelling), so the one tool refuses them all.
- **Orders from intents (#814, `warapp_build_orders`, read-only; `src/analysis/build-orders.ts` pure, `src/tools/build-orders.ts`).**
  The game is read as warapp_plan_turn reads it (`livePlanSetup`, `award: false`: board, income, card armies, estimates;
  nothing written) and `intents` are funded in the order given, explicit `deploy`s first: `take` sized by `armiesForChance`
  at the turn brief's capture chance (`captureChance`: certain without luck, `LUCK_WIN_CHANCE` with it) and the game's
  rates, luck and rounding (`combatOf`), a commander as 7; `strike` (an enemy's only) the same against the defenders plus
  the owner's estimate; the source the named one or the stack beside it with the most armies free (its own and deploys,
  less what left, the guard and any `hold`'s reserve; Multi-Attack adds armies transferred in earlier), the shortfall
  deployed there if the income and the Local Deployment pools (`deployPools`/`chargeDeploys`) allow; `hold` deploys up to
  `holdAgainst` the strongest opponent's stacks beside it (+ its estimate by default, or `against`) and reserves it (only once funded: a refused hold reserves nothing, #824);
  `move` as given (`all` = free). An intent not funded in full is not ordered (no partial attack, nothing deployed) and is
  in `unfunded` (`need`, `have`, `short`, `reason`: `income` or `local-deployment` among others); #829: a `deploy` places
  the part the income or its pool allows (`deploy` on its row) instead of sending it all to the leftover. #829: two
  intents on one source and target are one order (the later row's `mergedWith`), since the submit refuses a pair listed
  twice; #837 item 2: every capture row in it reports the whole order's `winChance` (its armies against what that row was
  sized for), not its own share's. No-Split: one order per source, sized for the whole stack once every deploy has landed (war.app moves it all);
  a hold on a territory and an order out of it are never both ordered — the later is `unfunded` with `no-split`.
  Moves by `scheduleMoves` (transfers, strikes, neutrals, attacks into stacks), `late` territories' moves after
  all. Every army is deployed (`leftover`: each pool's rest inside it, then `leftover_to`, else the busiest deploy).
  `cards` plays Reinforcement/Order Priority by name or id (default: warapp_plan_turn's plays and forced discards; a
  targeted card is refused, to be added by hand). #829: `valid` mirrors warapp_submit_turn's refusals, each in
  `refusals` (`code`, `text`, `override`; `refusal` the first's text): `orders` (`validateTurn`), `must-use-card` (the
  hand over the limit, error 51, the team's as the submit counts it), `truce` (`truceBreaksIn` on the ledger,
  `break_agreement`), `attack-ally` (`attacksOnAllies`, Diplomacy 2 only, `attack_ally`) and `commander-risk` (the
  submit's `commanderCheck` in a Commanders game, `accept_commander_risk`; #837 item 7: at the submit's own income — what
  my gold buys in a commerce game, else the board's income after the Sanctions on me — which the deploy total uses too;
  #844: warapp_plan_turn's commander block and its Airlift, Bomb and Blockade plans' checks size the replies at that same
  figure, `setup.submitIncome`, not the board's income before Sanctions). Nothing is ordered differently for them:
  the intents stay the caller's. Territories by id only. #842 item 4: the compact answer lists each `hold` intent in
  `holds` (`holdStates`: `holds` — it stands already, so nothing is ordered for it —, `funded` with its `deploy`, or
  `unfunded`; absent without a hold). Not done: running warapp_check_plan on the
  result (pass `orders` to it), multi-source captures, captures counted as Multi-Attack sources.
- **What the orders stage for next turn (#791 item 9; report only, `src/analysis/staging.ts`).** With `staging: true`
  (#808 item 10: off by default, ~1 KB a call otherwise; not even computed without it) `warapp_check_plan` adds
  `staging` (absent when empty) and `stagingNote` (`STAGING_NOTE`): up to `MAX_STAGING` (5) bonuses within two steps on the
  stress test's baseline board (`report.baseline.after`: every capture landing, nobody answering), each by `stagingView` —
  the bonus, `steps`, two steps' `capturesNow`/`costNow`, `missing`/`need` next turn, `standing`, `threat` (player id,
  stacks, deploy from the same `opponents` the stress test tries), `fogged`; territories and players by id only. Each
  `compare` row carries a short `staging` (bonus id, steps, costNow, need; absent when empty) and the answer one
  `stagingNote` (absent when no row has one). No
  fundable/doable verdict, by design: research found one wrong most of the time.
- **The plan as data (#791 items 2–4; report only).** `warapp_plan_turn` `structured: true`
  answers in place of `view` with data only, no prose (`src/tools/plan-brief.ts`): `income` (card armies out), `nextIncome`
  (+ `nextIncomeLow`), `opponents` (estimate, source, visible and tracked income, thin evidence's `range`, coverage),
  `borders`, `freeCaptures`, `bonusHolds` (the pure `src/analysis/turn-brief.ts`), `strikes`, `bonusesAtRisk`, `conceded`, `commander`,
  `outlook` (#852: `compactOutlookOf` in `src/tools/my-games.ts` on `outlookLogFrom` of this plan's outlook — exactly what
  the turn queue reads back from the log: `state`, `lean`, `plan` {turn, myIncome, strongest {estimate, low, high,
  calibrated}}, `surrenderBecomes` (#1113) and, while under it, `surrenderLine` {crossed, turnsBelow, needed, line}; ~120 characters, 2,239 → 2,361 on
  the plan-brief fixture), a `warnings` count and the same `orders`; lists past `BRIEF_LIST_MAX` (30) are counted. #808: a border or bonus beside
  armies the board hides reads `holdable: null` with `unknown` (`reason`, the hidden territories named), and the brief's
  income counts the Reinforcement card armies the plan plays this turn (`cardArmies`; the answer's `income` stays card
  armies out). #815: `strikes` (`strikesView`, the pure `src/analysis/strikes.ts`), structured only: the first
  `STRIKES_MAX` (8) strike options against enemy stacks, each with its first `STRIKE_SOURCES_MAX` (2) sources
  (`strikesMore` / `sourcesMore` count the rest), players by id, a field that says nothing left out; each says `sure`
  (false with `unseen`: hidden armies beside it, #829 item 7; #842 item 3: true only when a source or the converging pair
  already reaches `needIfReinforced` — `sureDeploy` in strikes.ts is 0 — else false with `sureWithDeploy`, the deploy at
  one source that makes it sure, which the turn queue passes on; #844 item 7: only a deploy that can land there this turn —
  the brief's `deployable`, the income with card armies, under Local Deployment the free armies plus the pools of the held
  bonuses containing that source; #849 item 7: for a converging pair the larger of its two sources', never both pools
  summed — else `sureBeyondDeploy`, the smallest such deploy, and no `sureWithDeploy`) and, in a 1v1, `wholeDeploy` (sized for the opponent's
  whole deploy, #829 item 8). #829 item 6: the strikes, `weakest` and `elimination` leave out what the plan itself would not
  attack (`strikeScope`, `src/analysis/strike-scope.ts`, read from the plan's own input with `planContext`): a target
  `truce.noTarget` covers (a truce's covered territory, an avoided territory or player's, a skirted neutral), and a player
  that is no foe (a teammate, a Diplomacy card or enforced truce: `at-peace`), held by a binding truce (`truce`) or avoided
  (`avoided`). Every side effect of a plan runs
  as for any view; the full view adds `freeCaptures` and `bonusHolds`; the prose compact view (`structured: false`) is unchanged. On the
  tools' fixture: compact 13.4 KB, full 21.8 KB, structured 1.6 KB.
  **The elimination route (#818; `src/analysis/elimination-route.ts`, `eliminationOf` in `src/tools/plan-brief.ts`;
  report only).** With `structured: true` or the full view, `warapp_plan_turn` adds `weakest` (absent when none: the
  players beside my land whose armies in view + income my armies + income beat by `OUTLOOK_RATIO` (2.4×) at their likely
  high — thin evidence's upper bound, else the estimate) and `elimination` for `eliminate` (a GameFeed id), else the first
  of `weakest` (absent when neither): the route at my income (card armies out) and its estimate, territories by id only,
  `wholeInView` (no hidden armies or fog beside its land: the only routes that came true on time in the arena) and
  `reliable` (#829 item 12: `wholeInView` and not blocked; under fog some of its assumptions err short), each turn's captures as `[territory, defenders, attackers, from, deploy]` arrays, `firstStep` as `orders`-shaped deploy
  and move intents (not checked, never added to `orders`); a player with nothing in view is `{ player, inView: false }`;
  my own id or a teammate's is `{ player, notTarget: 'me' | 'teammate', reason }` (#826), never "out of view"; #829 item 6:
  a player at peace, under a binding truce or avoided is `notTarget: 'at-peace' | 'truce' | 'avoided'` (and never in
  `weakest`), and a route to a player with a territory the plan must not attack names them in `blocked`, with no
  `firstStep`.
  The board is the brief's (static seats as neutrals). Not a tool of its own: it reads only what the plan already holds.
  On the tools' fixture, `elimination` for the one opponent is ~0.5 KB.
  tools' fixture: compact 13.4 KB, full 21.8 KB, structured 2.2 KB (one strike, 0.5 KB).
- **A per-game strategy note (#791 item 8, `src/game-note-store.ts`, `src/tools/game-note.ts`; report only).**
  `warapp_set_game_note` (game id, note; empty clears) keeps the model's own running intent for a game at
  `<dataDir>/game-notes/<gameId>-<playerId>.json` (`{ version: 1, gameId, playerId, text, turn, updatedAt }`; the
  signed-in account, read with the game from GameFeed `GetMap=false`; a finished game or a game the account is not in
  is refused), 0600 in a 0700 folder, atomic under the path lock, local and hosted. The text is cleaned on write and
  on read (`cleanNote`: NFKC, line breaks kept, other control/format/default-ignorable characters dropped) and capped at
  `MAX_GAME_NOTE_CHARS` (2,000; the tool refuses longer); at most `MAX_GAME_NOTES` (200) files, the least recently
  written dropped; `warapp_my_games` (every view) drops the signed-in account's notes of the games it lists finished
  (`dropGameNotes`). It writes only this server's data (nothing to war.app or a player), so it is not confirm-gated
  (annotated not read-only, not destructive, idempotent, open-world: #808, it reads GameFeed). The cap is counted as the
  store counts it (`noteLength`: code points after `cleanNote`'s NFKC cleaning, before the cap), so a longer note is
  refused, never cut (the schema bounds the raw text at 4× the cap). `warapp_plan_turn` puts `gameNote: { text,
  updatedAt, turn }` right after `game` and `player` in every view, `structured: true` included (the compact and full
  views add `gameNoteNote`); the triage rows carry `note` (`notePreview`, one line, 80 characters). The note is read
  after the plan's inputs and never passed to the planner (asserted: the same orders with and without one). The state
  bundle carries notes of games still in play (`gameNotes`). `warapp_submit_turn`'s `game_note` (owner's efficiency plan,
  2026-12-04: a set_game_note followed 63 of 71 submits) is the same note, same cap (refused in plan, before any read):
  the preview shows `gameNote: { text, saved }`, and execute writes it only when war.app took the orders (outcome
  `confirmed` or `unconfirmed`); no answer (`unknown`) or a refusal writes nothing. The result carries
  `gameNote: { status }` (`not-saved` with `why`).
  **The owner-approves flag (gameplay review of #886):** `warapp_set_game_note`'s `owner_approves` (`note` then optional;
  one of the two required) is kept in the same file (`ownerApproves: true`; a text write keeps it, an empty text clears
  only the text, neither left deletes the file). Shown as `ownerApproves: true` by `warapp_plan_turn` (every view, beside
  `gameNote`), the triage rows and the turn queue's briefs. `warapp_check_plan`'s `prepare_submit` on such a game is
  `submit.refused` (`OWNER_APPROVES_REFUSAL`), no token minted; `warapp_submit_turn` and warapp_confirm replaying its
  token are never blocked (the owner says yes to submit_turn's own preview). tests/owner-approves.test.ts.
- **Background jobs (#1048, `src/background-jobs.ts` pure, `src/tools/jobs.ts`).** `warapp_turn_queue` and
  `warapp_plan_turn` take `background: true`: the same work (`runTurnQueue` / `runPlanTurn`) runs after the answer, which
  carries only the job (`startJob`). One `BackgroundJobs` per process (`backgroundJobsFor`, keyed by the bridge, so a
  client that reconnects finds its jobs), one job at a time in the order asked, at most `JOBS_QUEUED_MAX` (10) waiting; the
  same tool with the same arguments while one waits or runs is that job (`alreadyStarted`). A job runs inside its own
  `withCallSignal` and on `abandonableContext` (`src/tools/abandonable-context.ts`), so cancelling the call that started
  it stops nothing, while `warapp_cancel_job` and the limit (`JOB_LIMIT_MS`, 30 min) end its plan's worker, let no
  further war.app request start, and give it `JOB_GRACE_MS` (30 s) to settle before the next job starts. A queue in a job
  has no time budget unless given one (its list and account reads then keep the default one), and gives each plan
  `QUEUE_JOB_GAME_TIMEOUT_S` (120 s). `warapp_job_status`: every job without results, or one with `briefs` (the finished
  ones, while it runs) then `result`, the tool's own answer parsed (`resultOf`; its error text is the job's `error`);
  `wait_seconds` up to `MAX_JOB_WAIT_S` (45), which with `skip_briefs` ends at the first brief past that count. The last `JOBS_KEPT` (10) finished jobs stay, in memory only: a restart
  loses them, and mcp-host stops a child after 10 idle minutes (a running job is no call), which the answers say. Neither tool
  is confirm-gated: `warapp_cancel_job` is a local write (this server's own work; nothing reaches war.app or a player).
- **The turn queue (#816, `src/tools/turn-queue.ts`, `warapp_turn_queue`; read-only on war.app).** One call for a play loop:
  the games `fetchMyGames` lists waiting on me (`waitingOnYou`; `game_ids` narrows it, ids not waiting are `notWaiting`),
  ordered by `queueOrder` — the least `boot.leftMinutes` first (unknown last), then opening turns, then id. Each game gets
  a brief: id, name (`untrustedText`), `format` (from the list's seats and teams), turn, `bootMinutes`/`bootSoon`, `seconds` (how long its reads, plan and chat took; none for a picking game),
  `opening`, `realTime`, `left`, the flagged `unread` channels, my strategy note (`QUEUE_NOTE_MAX` 600 code points, `cut`
  counted), then `status`. A picking game is `picks` (pointer to warapp_plan_picks, no plan, not counted toward
  `max_games`). Otherwise `runPlanTurn` (`src/tools/turn.ts`: warapp_plan_turn's handler, extracted so both share it) with
  `structured: true`, so every side effect of a plan runs (board cache, decision log, outlook log, award, move order, fog
  history); `compactPlan` keeps figures and ids (`Name (id)` strings for territories and bonuses): income, card armies,
  nextIncome(+Low), firstMover's `who`, `incomeLeader` (#1089), opponents (id, estimate, source, range, coverage), `weakBorders` (the borders whose
  `holdable` is not true), free captures (+ the bonuses each completes), bonus holds, bonusesAtRisk ids, conceded and
  warnings counts, `strikes` (#829 item 9: the #815 strike options, `QUEUE_STRIKES_MAX` (3) — territory, owner, need,
  needIfReinforced, valuePerArmy, eliminates; #837 item 1: an unsure strike adds `sure: false` and `unseen`, the count of
  hidden neighbours, a sure one neither — `strikesMore` counting the rest) and the orders' count (`include_orders`: the orders, outside the size cap). `outlook` is read back from
  the outlook log the plan just wrote (`compactOutlookOf`, #852: the same function, so it equals the structured plan's). Where the list flags private, team or group
  chat (`diplomacy` default true) one chat read (`readChat` + the cursor's `chatUnread`, never marked seen; "unread" is THIS
  machine's chat cursor, not war.app's read marks, #829 item 14; it reads the game through the plan's own GameFeed read,
  passed in as `PlanPrefetch.feed`, as is the queue's game list for the teams, `myGames`) gives other
  players' cursor-new messages off the public channel, newest `MAX_DIPLOMACY_MESSAGES` (3), text through `untrustedText`
  capped at `DIPLOMACY_TEXT_MAX` (200). Bounds: at most `max_games` (`MAX_QUEUE_GAMES` 10) plans, one game at a time; each
  game's plan under `per_game_timeout_seconds` (30) and its chat read, side by side, under its own `QUEUE_CHAT_TIMEOUT_S`
  (15, never past the plan's), so a slow chat read is `diplomacy: { unread: 'unreadable', reason }` beside a finished plan
  (#829 item 10). The game read they share (#878) is stopped with the plan; since the chat timeout never runs past the
  plan's, that can only end a chat read that has already timed out; no new game after `time_budget_seconds` (45), and the game list (`fetchMyGames`) and the account read
  are bounded by what is left of it too (item 14: a list that does not answer is a refusal; an account read that does not,
  `accountWarning`, no notes or outlooks; `turnQueueTiming.minReadMs`, 10 s, is their floor). The rest
  are `more` (`outOfTime` when the budget stopped it; `cancelled` when a cancel did, the game being planned then included,
  unless its plan finished first). A timeout or a refusal is that game's `status: timeout | failed`
  with a `reason`, never a failed call. **A timed-out plan is stopped (#829 item 10):** `runPlanTurn` takes no AbortSignal,
  so each plan, chat read and list read runs on `abandonableContext(ctx, signal)` — `client.getGame`/`getGameIds`/
  `probeAuth`/`keepModeTerritories`, `rpc.call`, `fetchPage`, `bundle` and the account reads reject once the queue aborts
  it — so it starts no further war.app request; one already sent finishes, and the local work up to its next request (a
  log written there included) still runs. `fitBrief` cuts a
  brief over `MAX_BRIEF_CHARS` (2,048) list by list (`…More` counts) and the note, naming each in `cut`. On the tools'
  1v1 fixture a planned brief is about 700–860 characters (one strike option included), against 1.8 KB for the structured plan alone.
- **The income range (#698, `src/analysis/income-range.ts`, report only; owner decision 2026-12-01).** `expected.nextIncome`
  is the best case (every capture lands, nothing falls): against the income received it was never low and too high on
  45% of 110 turns, 46 of the 49 misses losing a territory. `warapp_plan_turn` adds `nextIncomeLow` and
  `nextIncomeLowFalls`: the same income rule, taken as a difference from `nextIncome` (an army cap's cut stays), less
  every conceded border and every border the headroom table says falls to a single deploy below its opponent's own
  estimate; absent when that costs nothing. Tool layer only: no plan reads it, the golden corpus is unchanged. The
  decision log keeps it on the turn's entry (`incomeLow`: `low`, `falls`, `belowEstimate`; dropped by a re-plan, never
  written on a turn already sent) beside the moves' `winChance` and the next turn's income, so an expected figure can
  be measured before one is reported.
- **My fogged view of every turn (#568; owner decision 2026-12-01: both the exact and the simple view).** Exact:
  `warapp_plan_turn` (not a what-if) asks `GetTurns` once for the turns of the game it has not kept yet (`captureFogHistory`,
  `src/tools/fog-capture.ts`; started with the plan's own work and awaited before its answer, never failing it) and keeps
  them at `<dataDir>/fog-history/<gameId>-<me>.json` (`src/fog-history.ts`: the starting board and each turn's standing
  updates, deploys and board-changing card plays, by in-game id; 0600, atomic, at most 200 games). Only while the game
  is played: war.app lifts the fog at its end. `fogBoards` replays them into every turn's board (live 2026-12-01: equal to
  war.app's board on 4 games in play). Simple: a finished game with no board of its own is seen through the fog rule from
  its whole history (`fogView`, `src/analysis/fog-view.ts`: by GameFeed's fog setting, `Foggy` when absent; my own vision
  cards shown by `cardVision` where the play's target was recorded; a teammate's cards and mods not modelled). The harness (`boardsFor`, `src/calibration-source.ts`) fills the turns the board cache lacks from
  the captured view and rebuilds only a game with neither; `counts.boards` says which, and the rebuilt games' figures are
  kept apart (`calibrationRebuilt`) so the approximation never moves the figures read from boards this server saw.
  **#722: `fogViewCheck` (report only, `src/analysis/fog-view-check.ts`)** compares, on every scored seen game, each
  seen board with `fogView` of the history territory by territory (`shownButHidden`, `hiddenButShown`, `owner`,
  `armies`, and `armiesUnread`: a count read on one side only, no fog question — older records read no count where a
  commander stands; a territory's level is by its fog level and owner: whole, owner only, or nothing), in buckets:
  `byFog` (GameFeed's setting, `Foggy` when absent, `unknown` with no settings read), `byVision` (`off`, `played`,
  `notPlayed`, `unrecorded`, `unknown`: my Reconnaissance, Spy or Surveillance plays from the board cache's orders, else
  the decision log's `sent` — the finished record keeps no card play, so a teammate's or a hand-submitted play is not
  seen), `visionEffect` (a played game's boards the card shows on — the `Duration` boards after the turn played, 1 when
  none — against the rest), `visionPlays`, `byTeam` and `byMods`; each with games, turns, territories, visible and at
  most 3 examples (the game's place in the run, turn, territory id, kind). Only figures are kept, one game at a time.
  Both carry my own orders from the history (#568, collector 2: the finished record's `myOrders`, `historyOrdersOf` in
  `src/analysis/history-orders.ts`, attached by `boardsFor` as the cache keeps them): without them the tracker read
  every opponent low (1v1 0.71× the seen boards); with them the rebuilt boards of a seen game read exactly as seen.
  **A seen game is scored on every turn this server kept a board for** (data audit 2026-12-01, `seenBoards` in
  `src/calibration-source.ts`): the board cache's newest ten, plus every turn the decision log kept a board for (planned
  or observed; its `sent` orders as the cache keeps them, `ordersOfSent`), and a board with no orders takes my orders
  from the history (a turn submitted by hand); `counts.loggedTurns` says how many turns the log added.
  **The pass reads the history once (`historyIndex`, `src/analysis/history-index.ts`):** the report, boards,
  my orders, the stats, the truce outcomes and the decision log's attacks all take that one index (each reader
  still accepts a raw history and indexes it itself).
  **The end-of-game pass reads the history's orders behind the cache's** (collector 3, `withHistoryOrders` in
  `src/tools/end-of-game.ts`): a turn the cache lacks on which the history shows an order of mine counts as committed
  (no longer a no-show for a game submitted by hand) and feeds the failed attacks, habits and lessons.
  **#698: each planned attack against how it ran.** The decision log's truth (`decisionTruth`'s `attacks`, from
  `historyAttacksOf`) puts on every logged turn my attacks as the history ran them beside the plan's `winChance`
  (`accuracy.attacks`), and the game's summary counts the planned ones by win-chance band (`n` ran, `expected` the
  chances summed, `captured`, `notRun`); `warapp_calibration` reports them over every finished log (`attacks.byChance`).
  **#1144: the likely chance of an attack on a player** (`attackOdds`, `src/analysis/attack-odds.ts`): `winChance` counts
  only the defenders there now, and its owner may add armies first. `warapp_plan_turn` gives `likelyChance` on each such
  move (full and prose views) and `attackOdds` (lean: `targets`, `likelyTaken`, the `least` likely), and
  `warapp_calibration` counts attacks on players and neutrals apart (`attacks.byTarget`). Report only: sizing attacks for
  it was replayed and made plans worse (`docs/RESEARCH.md`).
  **What is captured live, and what is asked only when missing (data audit 2026-12-01).** `GetTurns` is asked only for
  turns whose resulting board the decision log does not keep (`missingTurns`' `logged`, `exactBoards`: every logged board
  but an observation filled from GameFeed's history): a game planned every turn asks nothing. The capture's replay
  restarts from a logged board after a turn it did not ask (`fogBoards`' `seeds`), and each turn it reads keeps its
  visible orders on that turn's decision-log entry (`seen`, by `seenOrderOf`) and my own in the board cache where it has
  none (`mySeenOrders`: a turn submitted by hand). `captureSeenTurn` does the same for the turn just resolved. The threat
  trend (`boardHistory`) reads the decision log's exact boards and the capture's replay before GameFeed's in-progress
  history, which is now asked only for the turns neither holds — and, when it answers with no board for them, not again
  for that game, account and turn for `HISTORY_ASKED_TTL_MS` (15 min: an empty answer may be transient, and a multi-day
  turn must not lose the backfill; `gameFacts.historyAsked`, `MAX_HISTORY_ASKED` 500; a failed read or one that filled a
  turn is not remembered). `seen` moves carry `result` (attack and success flags,
  attackers and defenders killed: the bundle's GameOrderAttackTransferResult read order, UNVERIFIED live) and card plays
  their `targets` (`cardTargetsOf`, shared with warapp_get_my_orders). The decision log keeps `commits` (`commitPace`: per
  seat, per turn, minutes into the turn when a GameFeed read first saw it committed, an upper bound; from every GameFeed
  read, no request) and each planned turn's `cards.seats` (`cardsSeen`: every seat's whole cards and pieces the standing
  carries; others' under fog UNVERIFIED live, a seat with no entry left out).
  **After the game (data audit 2026-12-01).** The end-of-game pass also keeps, in the finished record: `seatPicks`
  (every other human seat's pick list, by key, in a game picked by hand — my list kept — at most
  `MAX_SEAT_PICK_READS` reads of GetTerritoryPicks with the seat's in-game id; VERIFIED live 2026-12-01 that an opponent's
  list reads once the game is over, error 187 while played; only callers with a live context pass `picks`,
  `picksReader`) and `truces` (each two-party truce I agreed, the turns it was in force and the turns either side
  attacked the other then, `attacksBetween` over the whole history). `warapp_plan_turn` (not a what-if) reads, once per
  game, ONE opponent's Profile page the decision log has no level for, in a game of at most `FIRST_CONTACT_MAX_SEATS`
  (4) seats (`scoutAtFirstContact`: level, ranked record and boot rate on the log's `opponents`, as warapp_scout_player
  with a game does).
- **The raw history is bounded (#709, `src/history-window.ts`).** The history is for this server to store and analyse; the
  model gets its summary (`historyRead`) in the compact and full views, and the turns only when it asks with view "raw"
  (owner, 2026-12-01: hand the model the minimum unless it asks for detail to analyse itself). The raw view carries the GameFeed
  history in a window of whole turns, oldest first, while its JSON stays within `HISTORY_MAX_CHARS` (2.5 M, plus the map): a 54-turn history on a 2,770-territory map was a 31 MB result, past the
  10 MiB a stdio MCP client reads in one message, and the client then dropped the connection. `historyWindow` says which
  turns came and `next`, the `history_from` to read on; `history_from` / `history_to` pick a range, `history_player` keeps
  one player's orders (GameFeed id; the boards stay whole) and `history_boards: false` leaves the boards out. The
  end-of-game pass and `historyRead` still read the whole history.
- **The decision log (#412, `src/decision-log.ts`; design record `docs/PLAN-DECISIONS-412.md`).** Per game, one
  account's entry for every turn it plays, at `<dataDir>/decisions/<gameId>.json` (`{ version: 1, gameId, playerId,
  status: 'active' | 'finished' | 'compacted', turns }`), name-free (player ids and the map's own names; every player
  name the game carries is scrubbed from every string, `override_reason` included). A turn `warapp_plan_turn` planned
  (not a what-if: an explicit `goal` or `enemy_deploy`, as the board cache's rule) is a full entry: the fogged board
  (delta-encoded against the previous logged turn, a full board at the first logged turn and every `FULL_BOARD_EVERY` =
  10; `boardAt` rebuilds any turn), the planner's replay `input` (what the map store, the settings record and the board
  cannot give back; `encodeInput`/`decodeInput`), `planner.version`, the `decision` (goal, profile, deploys, moves,
  expected, conceded, offence, enemyDeploy, card advice, the logged estimates, the `rationale` and `warnings` lines verbatim, outlook state), and
  `next` (actual income, captures/holds, bonuses, eliminated; #442: `capturesMissedTo`, the player holding each missed
  capture) filled when the following turn is planned; warapp_plan_turn's `sinceLastTurn` names each capture the logged plan
  expected (kept to the moves sent, when logged) and did not make, with who holds it ("your attack hit their fresh
  capture" when it was not theirs before). Every other
  turn the server sees gets an observation entry (`kind: 'observed'`, `source: 'live' | 'history'`) wherever the board
  cache is written (`src/tools/decision-capture.ts` `captureObservation`: track/locate/profile opponents, get_relations,
  plan_turn what-ifs and `boardHistory`'s history fill); it never overwrites a planned entry, and a later plan upgrades
  it. `warapp_submit_turn` records `sent` after a confirmed send (`captureSent`, where `writeOrdersCache` runs) and an
  `override` (`by: 'agent'` by default, or the caller's `override_by`, with `override_reason` ≤ 500 chars) only when the
  orders differ from the logged decision (`ordersDiffer`); with no plan logged it records `sent` on the observation
  (or a minimal entry). Once a game is finished the end-of-game pass (src/tools/end-of-game.ts, after the record is
  captured) writes every turn's `truth` from the FULL history, before finished-store's head/tail cut (a turn with no
  entry gets a truth-only entry, a turn the history lacks is listed in `truthMissing`; no log is started for a game
  with none), each logged turn's `accuracy` and the game's `accuracySummary` (`recordTruth`, pure part
  `src/analysis/decision-truth.ts`, #318's alignment; #755: a logged outlook is graded against the reading of the turn
  itself on the true figures — `gameOutlook` over the history boards, then that turn's own state or income lean, the
  same bands as the logged outlook — not the outlook's 3-turn held reading, which called a 1v1 slide to half the
  opponent's income `even`; no verdict before the outlook has its turns; each outlook graded twice — `right` strict and
  `rightDirection` the same way, `outlookRightDirection`, counted beside each other in the summary), then `compactDecisionLog` — which never drops a board, decision,
  rationale/warnings, sent, override, `next`, `truth` or `accuracy`, only the replay `input` of uninteresting turns
  (interesting: an override, an outlook change, the first `KEEP_FIRST` = 3, the last `KEEP_BEFORE_LOSS` = 5 before an
  elimination or loss, next income ≥ 20% short of expected, an estimate off by > 1.5× or < 0.5×). A pass that captured
  no history, or none run (`WARAPP_PLAYER_PROFILE=off`), marks the log `finished` uncompacted (`finishDecisionLogs`).
  Caps: `MAX_DECISION_GAMES` = 1000 games and `MAX_DECISION_BYTES` = 64 MiB as stored (was 500 MB plain; logs and board caches are brotli-packed under their old `.json` names by
  `src/packed-file.ts`, whose head line keeps the header readable; always read them with `readStoredText`/`readHead`; plain ones are packed before the first prune, never deleted for their plain size; exports stay plain JSON) (`pruneDecisionLogs`, after a write at most
  once per `DECISION_PRUNE_INTERVAL_MS`: oldest finished games first, a game only ever whole, never one still running;
  listing reads only each file's head). `WARAPP_DECISION_LOG=off` writes nothing; `full` skips compaction. 0600 in
  0700, atomic under the path lock, best effort; a file that does not parse or carries another `version` is never
  overwritten, listed or pruned. The state bundle carries it (`decisions`, finished games too, newest first up to
  `MAX_EXPORT_DECISION_BYTES` = 16 MiB, the rest counted in `leftOut.decisionLogs`). Offline replay is the LOCAL dev
  script `scripts/replay-decisions.mjs` (never a tool, never in CI; pure part `src/analysis/decision-replay.ts`): it
  re-plans every turn whose input was kept, under an optional scenario, and reports identical/different orders, a
  score against `next`, the estimate accuracy against the truth and `--export-fixtures`. The invariant — unchanged code
  and no scenario reproduce the logged deploys and moves — is tested from the capture (`tests/decision-replay-tools.test.ts`).
  How to run: `docs/PLAN-PROFILES.md` "Replaying the decision log". No planner decision reads the log.
  **v2 per-turn additions (#437 task 1, `docs/PLAN-DECISION-LOG-V2.md`; additive, `version` stays 1, older entries read
  as they are):** `planner.build` (`src/build-id.ts`, read once per process: `git:<sha>` from this package's own `.git`
  — a worktree's `.git` file, its common dir and packed refs followed, no process spawned; never the `.git` of a project
  it is installed inside — else `sha256:<16 hex>` of the running bundle); `times` (ISO wall-clock: `plannedAt` by
  `recordDecision`, `sentAt` by `recordSubmission`, and from the game read `turnStartedAt` — GameFeed's `lastTurnTime`,
  read as the turn's start, unverified — and `bootAt.auto`/`direct` from AutoBoot/DirectBoot); `firstMover` (`{ who,
  source, verified }`, `null` unknown); `cards` (`hand`: my cards by type and count; `advice`: per card advised its kind,
  target ids, player and a reason code, never prose, `cardAdviceLog`; `played`/`discarded` from `sent`); `checks.submit`
  (the commander check — `null` without one — the weakest 5 headroom rows as `takeAt` and what each protects, the
  below-plan rows and the chat commitments the orders break, by id) and `checks.checkPlan` (`warapp_check_plan`'s `safe`,
  the worst reply in numbers, `harmful`/`considered`, the `atRisk` counts, `whatIf` under `enemy_deploy` or
  `known_income`; `recordCheck`, the latest run per turn wins, starting an entry when the turn has none, and a plan of
  the turn after it keeps it). The pure shapers are in `src/tools/decision-capture.ts`; compaction keeps all of them.
  **v2 per-game additions (#437 task 2; additive, `version` stays 1):** `events` (`{ turn, kind, player?, detail?, at }`,
  `turn` the turn being played when seen — completed + 1, 0 before turn 1 —; the newest `MAX_GAME_EVENTS` = 500 kept,
  `eventsDropped` counting the rest; never twice for the same change): seat changes diffed against `seats` (each seat's
  last state word and turned-AI flag, by GameFeed id; `seatEvents`: `booted`, `surrender-accepted`, `eliminated`,
  `ended-by-vote`, `turned-ai`, any other non-`Playing`/`Invited` word as `seat-state` with the word — a non-word reads
  `other`; at first sight a seat already out is an event too) on EVERY GameFeed game read (`WarappClient.observeGames` →
  `captureSeats`, wired in `src/tools/index.ts`; as the log's own account when seated, else the signed-in account only
  when a read already gave it — `LiveContext.cachedInviteToken`, never a request — and the game not `Finished`, which
  starts a log; an unchanged read is skipped by an in-process signature); `surrender-pending` (player, `owed` /
  `not-owed` / `unknown`) from `readPendingSurrenders` (warapp_wait_for_turn, warapp_plan_turn; warapp_my_games' list
  read carries no GameFeed ids and logs nothing); `surrender-accepted-by-me` (warapp_accept_surrender `confirmed`); and
  `my-surrender` (warapp_surrender `surrendered` or `pending`, `detail`: status, my income and the highest-income opponent
  from the outlook log's latest evidence, its state and turn, `mySurrenderDetail`). `join` (warapp_join_game `confirmed`,
  `joinContextLog`): `settingsKey` (`sha256:<16 hex>` of `nameFreeSettings`, keys sorted; `null` when GameFeed could not read
  the lobby), `flags` (format, seats, pace, boot minutes, and from GameFeed LD, commanders, kill rates, luck, fog, cards)
  and `policy` (`policyChecks` in `src/open-games.ts`: `broke`/`passed`/`unchecked` by code — commerce, mods,
  custom-scenario, neutral-cost, seats, boot-time, lottery), `lottery` when marked. `opponents` (by GameFeed id:
  `firstSeen` turn, `ai` for an AI seat; warapp_scout_player with `game_id` adds `level`, `ranked`, `bootRatePct`,
  `readTurn` to a log that exists, as its account — no extra request; GameFeed's player carries no level). A log holding
  only these (a lobby joined) is finished and compacted like any other (`hasContent`). All kept through compaction.
  **v2 picks phase (#437 task 3; additive, `version` stays 1):** `picks` on the log — `advice` (warapp_plan_picks,
  `picksAdviceLog` → `capturePicksAdvice`: players, territory limit, `maxPicks`, `spread`, the list, primary and fallback
  ids, the first `LOGGED_PICK_SCORES` = 10 picks' scores, both group scores, the warnings by code (`pickWarningCode`,
  each once, unknown wording `other`), the award `outcomes`/`orders` judged/`worst`/`reordered` (`null` when not judged),
  coverage numbers, the `alternative` when offered, and in a team game the teammates' ids, lists read and `mirrored`;
  never a reason, rationale or name; a re-plan replaces it, `advices` counting; logged as the log's own account when
  seated, else the signed-in seat by `myInviteToken` — cached, so usually no request; neither seated: nothing),
  `submitted` (warapp_submit_picks after a send that did not throw, `capturePicksSent`: `sent`, `readBack` or `null`,
  `verified`, `outcome`; the latest send wins, `submits` counting; a preview logs nothing) and `award` (`loadAward` on
  turn 1 when it writes the reading, `capturePicksAward`: `turn` and the `AwardReading` or `null`; written once, never
  over one kept). Each starts a log; a log holding only `picks` is finished and compacted like any other; kept through
  compaction.
  **The review export (#437 task 5, `scripts/review-export.mjs`, LOCAL dev script like the replay: never a tool, never
  in CI; logic in `src/review-export.ts`, tested in `tests/review-export.test.ts`).** `reviewGame` joins one game from
  the data dir alone: the decision log (each turn without its encoded `board` and replay `input` — `hasInput` says
  whether one was kept; `boards: true`/`--boards` adds `boardAt`'s board whole, `null` on a broken chain — plus
  `accuracySummary`, `truthMissing`, `events`, `eventsDropped`, `seats`, `join`, `opponents`, `picks`), the
  finished record, the map-record and lessons entries by `finishedGameKey` (`{ entry }`, or `{ entry: null, excluded }`
  for a game counted apart), the settings record's game by ids only, the stored map's name and size, and
  `kinds`/`format`/`outcome`/`turns` read off them; `sources` says per source `present`/`missing`/`unreadable`
  (`excluded` for the two keyed stores). My account is the log's, else the board cache's, else — a legacy game — the
  settings record seat whose `finishedPath` exists. `reviewGameIds` lists every game with a log (readable or not) or a
  settings record; `exportReview` writes `game-<id>.json` and `index.json` (one line per game: id, kinds, format, map
  id and name, outcome, turns, sources), pretty JSON, atomic, 0600, into a folder it makes 0700 and refuses when an
  existing one is readable by others (never chmod-ed). No request; nothing written to the data dir (reading a stored
  map touches its mtime, as every reader does). Name-free like its sources.
- **Scoring the income estimates from the tool (#569, `warapp_calibration`, read-only, no war.app request).**
  `src/analysis/income-calibration.ts` (pure) reads every finished decision log carrying the end-of-game truth
  (`calibrationGames`, src/tools/calibration.ts: lotteries left out, format from the settings record, else the
  join context, else the seats): one sample per logged estimate (`accuracy.estimates`, the calibration's alignment)
  read as an income (#731: `incomeOnly` takes out the Reinforcement card armies the plan's estimate counts on top,
  `stages.card`, since the truth leaves cards out; a log from before #568 has no stages, so it stays whole with
  `card: null`; the per-turn `accuracy` and `accuracySummary` in the log still score the whole figure) with its format, seats, phase (`PHASES`), coverage band, source, thin evidence, the tracker's income method
  (`LoggedEstimate.method`, logged since #569 from `PlanInput.tracks`: `rise-capped` is #418's cap) and whether the
  opponent led on true income; `errorView` (mean, median, geoMean, tails, `meanError` in armies) per breakdown;
  `catchUp` (a true jump of `JUMP_FACTOR` 1.5× or more, turns until the estimate reaches `CATCH_UP_SHARE` ⅔ of the
  truth, censored past the logged turns; #586: only a jump on a turn that logged that opponent's estimate counts — the
  truth covers every turn, the estimates only planned ones, so the rest is `unwatched`, never lag); `consequences` (a proxy: turns losing an unconceded territory with an
  estimate under half vs without); the `WORST_LISTED` largest misses. Games numbered by their place in the report,
  never by id; no player in the output. `samples: true` returns the rows (at most `MAX_SAMPLES`); `harness: true`
  adds the #318 harness, which replays every finished game and can run for most of an hour hosted. No call may wait that
  long (Claude Code's idle timeout, mcp-host's 30-minute cap; claude.ai sends no progress token, so progress cannot keep a
  call alive), so it is a background job (`src/tools/calibration-job.ts`): the first call starts it, waits up to
  `HARNESS_WAIT_MS` (25 s; a small data dir answers at once), then answers `started`/`running` (games done of total, the
  last kept result as `previous`); a later call reads the progress, then `done` with the result, kept name-free at
  `<dataDir>/calibration/harness.json` (not in the state bundle) and returned at once afterwards; `rerun: true` starts a
  fresh run; a failed run is reported once, and a run past `HARNESS_LIMIT_MS` (3 h) is stopped. **A game past `GAME_BUDGET_MS` (5 min) is set aside** (checked before each turn's work in the tracker, estimate and opening-benchmark loops, the `checkpoint` hook): counted by its place in the run in `counts.slow`, the running view's `slow` saying how many so far, and the run goes on — one large-map game (60 rebuilt boards with my orders, #720) held a run at 45 of 54 for over 50 minutes. `estimateSamples` reads the tracker once per turn (it ran twice: identical figures, a quarter faster locally). The run goes in a worker
  thread (`src/tools/calibration-worker.ts`, found beside the module as tsc emits it or as the bundle sits; without it —
  tests from src/ — on the main thread, yielding between games): one game can take a minute of synchronous planner work,
  which on the main thread held every other tool call (measured locally: 45 games, 74 s, one of 67 s; through the worker
  the main thread's longest pause was 53 ms). **The worker's heap is bounded** (`HARNESS_MAX_HEAP_MB`, 256 MB of old
  generation; `WARAPP_HARNESS_MAX_HEAP_MB` sets it, a whole number of at least 32): unbounded, V8 grew the worker's heap
  lazily toward the process's own limit (13 games: under 110 MB live, 790 MB RSS in 0.29.1) and a hosted rerun took the
  server down with it. Running out stops the worker alone (`ERR_WORKER_OUT_OF_MEMORY`): the run is `failed` with "The
  harness ran out of memory (its limit is N MB; X of Y games done)". **One game is held at a time:** the harness reads
  the sources twice through `calibrationSourceStream` (`src/calibration-source.ts`; once to count the games and what
  cannot be scored, once to score them; ~0.25 s a read locally), never every game's history, map and boards at once
  (58 MB live for 46 games, growing with the data dir). #568: each logged estimate also keeps its pipeline `stages` (`EstimateStages`, `estimateStages`: visible, observed,
  tracked, prior, stated, blend, thin, known, card — figures only), the report scores each (`byStage`) and `trackedWhatIf` says what
  dividing the tracker's figure by its coverage band's geomean (other games only, at least `WHAT_IF_MIN_SAMPLES`) would have read at
  each damping in `WHAT_IF_DAMPINGS`, overall and by band. `stages.tracked` is the figure the estimate read, so wherever #568's
  live lift ran it is already lifted: each sample carries the tracker's own income too (`tracker`, the logged track's), `byStage`
  scores it as `tracker` beside `tracked`, and the what-if corrects `tracker` (the tracked stage only for a log that kept no
  track); before this the what-if corrected the lifted figure, counting the lift twice. #586: each logged estimate also keeps the tracker's own figures (`LoggedEstimate.track`, `loggedTrack`: its income, each income-window turn's observed/raw/low/high/cap/coverage with any capture floor, `accounted` or fog-capture income, and the carry lowered, rise cap, #567 low, tripwire step, #250 jump verdict and top-up — numbers only, no warning or note text), so a finished game shows which step held an estimate down after a jump; it outlives compaction, which drops the replay input that also holds the track. The report's `heldBy` (`heldByOf`) names, per estimate under ⅔ of the truth, the step that held it (`HELD_BY`: after-tracker, rise-cap, tripwire, window, ceiling, ambiguous, readings, no-track; `unlogged` before #586), and each sample row carries it. Reported only (P1).
- **The turn history (#570, `warapp_turn_history`, read-only).** Reads the game's decision log: per turn the board seen
  (`boardSummary`, or whole with `board: true`), `ownerChanges` against the turn before (in view both times), every
  player's visible orders (`seen`), plan, sent and `differsFromPlan` (`ordersDiffer`), outcome, cards, events, truth and
  accuracy (`accuracy.outlook.rightDirection` and the summary's `rightDirection`/`wrongDirection` beside the strict
  grade, filled in on read for a log written before them); paged (`DEFAULT_HISTORY_TURNS` 5, `MAX_HISTORY_TURNS` 20). #757: the compact view summarises each
  opponent's `truth.hidden` (`summariseHidden`: count, armies, and at most `MAX_NOTABLE_HIDDEN` (12) `notable`
  `[territory, armies, why]` — a `border` of mine, a member of a `bonus` with a member mine or beside mine, both read
  from the log's stored map (`mapId`, any age), else a `stack` of at least my income — with `notableOmitted`); `board:
  true` and view "full" keep the whole arrays. Compact is also bounded by `COMPACT_HISTORY_BUDGET` (40,000 characters
  of minified turns): past it fewer turns show (at least one), with `next` and `pagedBySize`. On a 1,200-territory map
  a 20-turn finished window was ~197,000 characters whole and is ~11,800 compact. Nothing else reads the tool's
  output: the calibration harness and `recordTruth` read the decision log itself. The visible orders come from the LatestGameInfo's
  last `GameTurn` (`readSeenTurn`, src/turn-orders.ts: `decodeOrder` per order, the player the order's last int — the
  verified position for card plays, the bundle's for deploys and moves, UNVERIFIED live; other kinds by class name;
  at most `MAX_SEEN_ORDERS`), kept by `captureSeenTurn` (src/tools/decision-capture.ts → `recordSeenTurn`) on the
  resolved turn's entry from warapp_plan_turn (what-ifs too: a fact) and from the tool's `read_last_turn`, only when
  the GameTurn is the turn just before the one played. Attack results are not decoded. #1079: the opponents' deploys among them are a floor
  on the tracker's observed deploy (src/analysis/CLAUDE.md; warapp_track_opponents' `deployOrders` per turn); nothing else of `seen` reaches the planner.
  **#756: no silent gap.** Every turn carries `planned` (a logged `decision`); one without carries `unplanned` (`reason`,
  `why`; `unplannedReason`, most specific first): `sent-without-plan` (sent through warapp_submit_turn with no plan
  logged), `played-outside` (my orders, not a received card, in the resolved turn's `seen` and none sent here),
  `seen-only` (an observation, a check or chat, nothing planned or sent) or `not-seen` (a truth-only entry: the server
  never saw the turn while it was played). `keptTurns.unplanned` lists them (`unplannedTurns`). A planned turn with no
  `outcome` whose next turn is kept without a plan says `outcomeMissing: 'next-turn-not-planned'` (`fillOutcome` runs
  only from the next turn's plan). Found on two finished games (2026-11-22/23): a turn played, between two autoplay
  cycles, with no hosted plan, submit or read in any game, so outside this server; the log was right to hold nothing.
- **Calibration harness (#318, `scripts/calibrate.mjs`, LOCAL dev script, never in CI; its body is
  `src/tools/calibration-harness.ts` since #569, which `warapp_calibration`'s `harness: true` also runs).** Runs on
  the built `dist/**` over the data dir and prints aggregates only (no id, no name). Pure parts in
  `src/analysis/calibrate.ts`: `estimateSamples` (tracker via E2's `calibrationSamples`, the fog prior and the plan's
  estimate via `planEnemyEstimates`, each ÷ the history's true income, by format and coverage band),
  `openingBenchmark` (my real start replayed 8 turns on `planTurn` + `simulateTurn`, the opponents put back where the
  history shows them by `overlayHistory`: no fog, no attacks on me, no cards — said in the output) and the aggregates.
  Truth is the end-of-game record itself (`<dataDir>/finished/<hmac>.json`, which keeps the history's boards, owners
  by `playerKey`, delta-encoded, bounded): the harness keeps no store and makes NO request (no `--fetch`, no GameFeed
  path of its own). `calibrationSources` (`src/calibration-source.ts`) reads every record: one matched to its game's
  settings record gets the ids back by key (`historyOfRecord`, a key is never reversed) and my cached boards; one
  whose settings record aged out is read on its own (its own settings shape, the stored map by its map id at any age,
  players labelled by position — `anonymousHistoryOfRecord` — and no cached boards, so the opening benchmark only);
  what it skips (no settings, no stored map, a failed pass, a settings record whose pass has not run) is counted and
  printed with the approximations, with why. So one history read per finished game (P2) feeds the profiles, the
  lessons and the harness under one bound and one name-free store (P4). The data comes from the normal end-of-game
  pass (its triggers above); then run the harness. With `WARAPP_PLAYER_PROFILE=off` it reads nothing. Until a pass
  has run there is no truth and the harness says so (no number). No planner decision reads any of it (P1). How to run:
  `docs/PLAN-PROFILES.md` "Calibration and the opening benchmark".
  #503: the opening benchmark is split by era (`openingEra`: turn-1 time, else game id vs `PRE_RULE_4F_GAME_ID`;
  pre-tool when nothing local names the game), with medians beside means and `n` per figure; games with a turn 1–4
  without orders or a boot (`openingFlags`) are reported apart (`benchmarkByEra`).
  #506: every finished game's history boards also give its opening losses (`openingLosses`: the territories a player
  held on board N − 1 that another player, not a teammate, held on board N, for turns 1 to `OPENING_WINDOW`), mine and
  the winner's (me when I won), aggregated per era and format as `earlyLosses` (`earlyLossesByEra`: games, games with a
  winner read, games I won, the games each lost land in and the territories). Every game counts, benchmarked or not.
- **Friends, blocks and nudges (#641; read from the 6.09 bundle, UNVERIFIED live).** `warapp_get_friends`
  (read-only) asks `GetFriends` (0; auth only) and decodes `GetFriendsReturn` → `PlayerInfo` through an
  allowlist (`src/friends.ts`: the player id and the name, nothing else — never the clan, last-online time, level
  or games together; a test feeds them and asserts they are absent), names through `untrustedText`. The reply has
  no block list: the client keeps it in a page's startup parameters (`InitParameters`, its second field, ids
  only), read from `https://war.app/MultiPlayer` with join-color's startup-string reader (`fromStartupParameters`);
  unreadable, or a page with no signed-in Player, is `blocked: null` with `blockedNote`, never an empty list.
  `warapp_nudge_player` (confirm-gated, `src/tools/nudge.ts`) sends `Nudge` (8: int32 in-game player id, int32
  game id, int32 preset reminder 0..3, `NUDGE_MESSAGES`; war.app writes the text, never ours). The plan reads
  GameFeed and refuses a finished game or a lobby, my seat not playing, myself, an AI seat, a seat not `Playing`
  (not its turn) and a seat with `hasCommittedOrders`; war.app's refusals are worded (`NUDGE_ERRORS`): 227
  `Blocklisted` says that player has blocked me, 30 `CannotNudge` (nudged recently, the turn just advanced, too
  early in the turn), 4, 7, 77. No result payload and nothing to read back: `nudged` (`accepted`) or `unknown`
  (never resent). It reaches another player, so `automated: true` follows warapp_send_chat's gate
  (`WARAPP_CHAT_AUTOMATION`).
- **Ladders (#637, `src/ladders.ts`, `src/tools/ladders.ts`; docs/WEB-PROTOCOL.md "Ladders"; read from the 6.09 bundle,
  UNVERIFIED live).** Reads: `warapp_get_ladders` (GetLadderStats 339 for my standings, GetLadderSeasons 166 for the
  seasonal ladder's seasons — a failed seasons read is `seasonal: null` with `seasonsNote`), `warapp_get_ladder`
  (GetLadderSeason 167 overview; GetLadderPlayers 168 / GetLadderGames 169, 50 a page, `next`) and
  `warapp_get_ladder_player` (GetLadderPlayer 170, default me by in-game id; `record` counted over the games listed).
  162, 164 and 165 take no auth block (`methodTakesAuth`). A season is `season_id`, else the ladder's own (1v1 0, 2v2 1,
  3v3 4), the seasonal ladder's the one in progress (else the first listed). Players go through an allowlist like
  scouting's (in-game id, name, rank, rating, best rank and rating, league, games at once, joined, TrueSkill mean and
  deviation from the metadata JSON — no other key, never the PlayerInfo2 clan or the game players' metadata; tests feed
  them and assert they are absent), names through `untrustedText`. Writes, confirm-gated, each read back from the
  season page's `me` (games at once > 0 = on the ladder): `warapp_join_ladder` (JoinLadder 164: ladder id, games at
  once — 1v1 3–5, 2v2/3v3 2–5, seasonal none; refuses out of range or already on; the preview's `commitsTo` gives the
  games at once or the seasonal pace and season game count, that ladder games cannot be declined, the template id whose
  boot time applies (its settings are not read), joining alone on a team ladder and that a vacation ends; the result's
  bool is `vacationEnded`; `joined` → `confirmed`) and `warapp_leave_ladder` (LeaveLadder 165; refuses not on it; 287
  is read back as `alreadyOff`; not destructive: war.app's help in the client says leaving keeps the running games,
  which still count, and only stops new ones — the preview says so with `countsAsLoss: false` and the week's reward
  lost; `left` → `confirmed`). Refusals worded (`LADDER_ERRORS`). `SetLadderShowOnProfile` (340) is out of scope.
- **Clans (#639; `src/clans.ts`, `src/tools/clans.ts`, `src/tools/clan-writes.ts`; docs/WEB-PROTOCOL.md "Clans"; read
  from the 6.09 bundle, UNVERIFIED live).** Reads (read-only): `warapp_list_clans` (`GetClans` 213, or `GetOpenClans`
  228 with member counts; both **no auth**, in `NO_AUTH_METHODS`; name filter and paging done here), `warapp_get_clan`
  (`GetClan` 216 → `ClanForClient`), `warapp_get_clan_wars` (`GetClanWars` 330, no auth; or `GetClanWar` 319 with an
  optional war id) and `warapp_get_clan_war_games` (`GetClanWarGames` 322: war id, optional clan id, offset, count).
  The parsers project an allowlist: a member is its id, name, level, clan title, manager flag and online flag (the client's 6.10 green
  dot, seen under 5 minutes ago; owner decision 2026-12-15) — never its last-seen time or the record's other fields (a test feeds them and asserts they are absent); the invited list is read only for
  `me.invited`. Names, titles, tagline, bio and link go out through `untrustedText` / `untrustedBody`. `GetClanInvites`
  (217) has no request writer in the client and is not sent. Writes (confirm-gated, by clan id in the preview, the
  account bound): `warapp_answer_clan_invite` (216 / 217, the clan id; refused unless the clan's page lists my id as
  invited, or when I am a member), `warapp_join_open_clan` (227; refused for a closed clan or one I am in) and
  `warapp_leave_clan` (221 with my own in-game id, destructive; refused when the page does not list me). Each reads
  the clan's page back: `accepted` / `declined` / `joined` / `left` → `confirmed`, else `unconfirmed`; no answer
  `unknown`, never resent. Refusals worded (`CLAN_ERRORS`: 440, 688, 690, 227, 442); 440 on a decline and 443 on a
  leave read back instead. No text reaches another player (not a chat send). Clan management is out of scope.
- **Quickmatch (#638, `src/quickmatch.ts`, `src/tools/quickmatch.ts`; docs/WEB-PROTOCOL.md "Quickmatch"; read from the
  6.09 bundle, UNVERIFIED live).** Reads: `warapp_quickmatch_settings` (GetQuickmatchSettings 274; `lengths: true` adds
  GetTemplateLengths 282, no auth), `warapp_quickmatch_templates` (GetQuickmatchTemplates 277 with the voting screen's
  `false`; `template_id` adds GetQuickmatchTemplateVotes 278, voters by id and delimited name) and
  `warapp_quickmatch_leaderboard` (GetQuickmatchLeaderboards 286, no auth, 50 a page). Allowlists: of a PlayerInfo2 only
  the name; of the ratings JSON only the game categories — the per-country rating says where a player is and is
  dropped (a test asserts it). Writes, confirm-gated, by id in the preview: `warapp_set_quickmatch_settings`
  (SetQuickmatchSettings 275: `multi_day_games` 0–10 and per-template settings, only unlocked templates; the coin
  wager, speed and new-templates flag re-sent as read; refuses what the client refuses — no template on, none for
  real-time, none for multi-day — and settings read for another player id; the preview's `warning` and `multiDay` say
  how many games war.app may start on its own and where to turn it off, `QUICKMATCH_OFF`; read back: `saved` →
  `confirmed`) and `warapp_vote_quickmatch_template` (SetQuickmatchTemplateVotes 280, 0–3; refuses a template not
  listed, a fixed rank, no change, or more votes than available — 614 otherwise; read back from my votes: `voted` →
  `confirmed`). Neither sends text another player reads, so the chat-automation gate does not apply. CheckQuickmatchMD
  (276) has no client writer and is never sent; the real-time queue (281, 284, 285) is out of scope.
- **Tournaments (#636; `src/tournaments.ts`, `src/tools/tournaments.ts`; docs/WEB-PROTOCOL.md "Tournaments"; read from the
  6.09 bundle, UNVERIFIED live).** Replies decoded by type name, fields by read order and count (`TournamentInfo` 22,
  `Tournament` 24, `TournamentPlayer` 12, `TournamentGame` 8, `TournamentSettings` 65: six of its own, then the settings
  base's 59). Allowlists: of a player only the account id, the name and the state; of the settings a named set (boot
  times, pace, map, entry fee, cards, mods, a few rules, the template). Reads: `warapp_list_tournaments` (mine 90 with
  the client's "active, not declined" filter, open 95, favourites 331; a failed list goes in `failed`),
  `warapp_get_tournament` (104: games by war.app game id, `mine` marked, and `games` — `gamesCommitment`, our estimate
  from the format) and `warapp_get_tournament_chat` (99, the client's "load all" count, newest `limit` kept; senders
  named from the details). Writes, confirm-gated, by id, read back with the details: `warapp_join_tournament` (97,
  team -1, mod hook false; refuses a started one, one joined, team tournaments, mods, an entry fee, unreadable
  settings; the preview's `commitsTo` gives the games, pace, boot times and start), `warapp_decline_tournament` (100;
  only invited or joined before it starts; 129 read back, `not_applied`) and `warapp_set_favorite_tournament` (338,
  read back from 331; only a listed candidate, only a change; reaches no other player). Refusals worded in
  `TOURNAMENT_REFUSALS`. Tournament chat is never sent (it would fall under the automated-chat rule); creating,
  hosting, starting and inviting are out of scope.
