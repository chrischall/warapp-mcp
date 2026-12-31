# War.app web-client protocol (reverse-engineered)

The official API (`/API/GameFeed`) returns **no board for an in-progress game** — not
standings, not the pick-phase map — and has no way to submit orders. The web client
talks to its server over a private binary RPC protocol instead. This document records
that protocol as read from the client bundle (`warappcdn.com/js/Release/ujs.js`), first from
client `v6.07.0.1` / protocol 242 and checked against captured traffic, since #340 for client
`v6.08.0.2` / protocol 243 ([Protocol 243](#protocol-243-client-608)), since #626 for client `v6.09.0` /
protocol 244 ([Protocol 244](#protocol-244-client-609)), since 2026-12-15 for client `v6.10.0.2` /
protocol 245 ([Protocol 245](#protocol-245-client-610)), and since 2026-12-31 for client `v6.11.0.1` /
**protocol 246** (what changed is in [Protocol 246](#protocol-246-client-611)). How war.app releases new clients, and how to move
this document and the decoder to one, is in [CLIENT-RELEASES.md](CLIENT-RELEASES.md).

**Status (2026-11-12):** request framing fully decoded — 7/7 captured requests rebuilt
byte-identical from decoded fields; reply payloads decode generically (every byte consumed on
all captured replies); `SendOrders` layout read from the client's serializers, awaiting a
live capture — now verified (below); picks verified end to end through the bridge. Nothing here
is a captured value; no captures are committed.

## Transport

- `POST https://war.app/Services?m=<MethodName>&js=1`, body = the frame **hex-encoded**
  (uppercase), sent by jQuery `ajax` from the signed-in page. The reply body is hex too.
- When a live connection exists the client may use a socket channel instead; the HTTP
  path is the fallback and is what this project uses.
- **Authentication is the browser's cookies.** The request body carries the account
  email (below) but no token, so a frame is only honoured from a signed-in session —
  build frames anywhere, but send them from the signed-in tab.
- **The `AuthToken` cookie alone authenticates — verified 2026-11-12.** The signed-in
  session is carried by a durable `AuthToken` cookie, and that single cookie is enough to
  authenticate both the server-rendered pages (InviteToken, Profile, CommonGames, MultiPlayer)
  and a `/Services` POST, with no browser involved: a plain HTTPS `POST /Services?m=GetLatestGameInfo&js=1`
  carrying only `Cookie: AuthToken=…` returned a valid reply frame. So a frame can be sent from a
  server-side request too, as long as it carries that cookie — this is the "direct" transport
  (`src/direct/`). `AuthToken` is a full-account credential: it is stored locally only (file mode
  `0600`), never logged, and never returned. Direct mode is a local-runtime option; hosting keeps
  the browser bridge and stores no token.
- The `m=` query parameter is derived from the method id at byte 10 (`fb.WBb`); it is
  informational.

## Primitives (C# `BinaryWriter` style, little-endian)

| Type | Encoding |
|---|---|
| bool | 1 byte, `00`/`01` (anything else is corrupt) |
| int16 / int32 / int64 | little-endian |
| string | bool *present*, then 7-bit-varint byte length, then UTF-8 |
| datetime | float64 **milliseconds since 2000-01-01T00:00Z**; "no date" = `-3.4028235e+54` |
| dict&lt;int,string&gt; | bool *present*, int32 count, then (int32 key, string value)… |
| int list | int32 count, then int32… |

## Frame

```
int16   version | flags     243 (0xF3); bit 15 set = reply  →  F3 00 request, F3 80 reply
int32   preamble            1514664249  (39 F1 47 5A) — anything else is rejected
int32   messageNumber       per-session counter; a reply echoes the request's
int32   methodId            see table
--- request only ---
MessageExtrasUp             (below)
[auth]                      only for methods that take one (GetMapDetails has none)
params                      per method
```

Every reader (the bundle's and `methods.ts`) reads protocol 246's layout, so `WarappRpc` refuses a
reply whose header names another version rather than decode it into wrong values (#131). war.app
answers in the protocol a request declares, and the method ids are that protocol's (see below).

### MessageExtrasUp (`warlight.shared.MessageExtrasUp`)

```
dict<int,string>  (present, here empty)
string   clientVersion        "v6.11.0.1"
int32    serverInfoVersionA   echoed from the last reply (348 observed)
int32    serverInfoVersionB   echoed from the last reply (88732 observed)
datetime fDb                  "no date" observed
datetime kFa                  last-notification time the server sent back; changes over a session
int32    platform             15 = website
```

None of these are secret. They must be plausible; the server-info versions and `kFa`
should be taken from the most recent reply rather than invented.

### Auth (`XP`)

```
bool   present (01)
byte   tag 04
string email                  the signed-in account's email
```

## Methods (from `warlight.shared.messages.MessageType`)

Ids are protocol 246's. The 242 id each had is in brackets, with its 243 id after a `243:` where the row gives one.
Every bump so far inserted methods and renumbered everything after each, so a method id is only meaningful with its
protocol (a 242 id sent as 243 asks for another method). By their ids at the time: 243 inserted six
(ChangeCommitConfirmation 26, TeamSurrender 70, TournamentGroup 94, UploadSharedImage 129, ChatRoomReactionsChanged 247,
SetReaction 285), 244 two (AddPlayersToPrivateDiscussion 192, GetFreeModGameStatus 266), 245 two (SetLanguage 27,
MarkPrivateDiscussionUnread 195) and 246 four (GetPopularTemplates 140, GetPopularTemplateDetails 141,
SetPopularTemplateHidden 142, SetModFavorite 267), so in 246 a 245 id from 140 to 263 moved by three and one from 264 on by
four. A number
beside a method's name elsewhere in this document may be an older protocol's: this table is the one to use.

| Id | Name | Notes |
|---|---|---|
| 0 [0] | **GetFriends** | params: none after the auth block; reply `GetFriendsReturn` — see [Friends and blocks](#friends-and-blocks) (read from the bundle, UNVERIFIED live) |
| 8 [8] | **Nudge** | params: int32 in-game player id, int32 gameId, int32 preset reminder (0..3); no result — see [Nudging a player](#nudging-a-player) (read from the bundle, UNVERIFIED live) |
| 10 [10] | GetOpenGames | exists, but the web client never calls it — the open games list comes from a page payload (see [Open games](#open-games)); do not use |
| 27 (new in 245) | SetLanguage | the account's language for the Unity client (6.10: German); not used |
| 34 | **CreateGame** | #635: params: present list of present PlayerInvite (string invite, optional int32 slot, int32 team), int32 AtStartDivideIntoTeamsOf, present GameStartSettings; reply CreateGameReturn — read from the bundle, UNVERIFIED live; see [Templates and creating games](#templates-and-creating-games-635) |
| 40 [38] | GetGameDetails | |
| 41 [39] | **GameRefresh** | params: int32 gameId, bool chat, bool nonChat, string "-1", string "-1", bool lobby, optional dict (absent), optional dict (the group chat views: int32 group id → the highest message id seen there, as text), and since 243 an optional last value (the reactions version the client last received, written as text; #1041: the chat read sends 0); reply `GameDetailsAndChat` — see [Chat](#chat) (the chat-only read of public messages VERIFIED live 2026-11-14; the rest UNVERIFIED) |
| 42 [40] | GetLatestGameInfo | params: int32 gameId; reply class `NE` — expected to carry the board |
| 45 [43] | **RegisterChatView** | params: int32 gameId, string public mark, string team mark, optional dict private counterpart → mark, optional dict game group → mark; no result — marks a game's chat read, see [Notifications and read marks](#notifications-and-read-marks) (VERIFIED live 2026-11-16, direct transport) |
| 46 [44] | **RetrieveChat** | params: int32 gameId, string public "older than" marker, string team marker (the lowest message id received; `999900000000000000`, the client's 9999E14, when none); reply: result flag, list of optional `GameMessage` — see [Chat](#chat) (VERIFIED live 2026-11-19: returned a team message GameRefresh left out) |
| 47 [45] | **RetrievePrivateMessageHistory** | params: int32 gameId, string "older than" marker (as RetrieveChat's), int32 counterpart (in-game id); reply as RetrieveChat's — see [Chat](#chat) (UNVERIFIED live: answered in a team game and in a free-for-all with private messaging on, 2026-11-19, neither with a private message to compare) |
| 50 [48] | GetGameSettings | #860: no auth block, the int32 game id; reply: present `GameSettings` (the mods' settings) — UNVERIFIED live |
| 62 [60] | **AcceptGame** | accept an invitation (#633): params int32 gameId, optional GameColor, bool modHook; reply one bool ("vacation ended") — see [Invitations and invite codes](#invitations-and-invite-codes) (read from the bundle, UNVERIFIED live) |
| 63 [61] | **AcceptOpenSeat** | take an open seat — see [Open games](#open-games) |
| 64 [62] | AcceptOpenAutoGame | not used |
| 65 [63] | GetOpenAutoGame | not used |
| 66 [64] | **DeclineGame** | params: int32 gameId, bool modHook — read from the bundle, **verified live 2026-11-14** (open-seat lobby); see [DeclineGame](#declinegame-leaving-a-lobby) |
| 69 [67] | **Surrender** | params: int32 gameId, bool surrender, bool false — see [Surrender](#surrender) |
| 51 [50] | **GameCustomMessage** | params: int32 gameId, int32 modId, bool modHook (true), string payload (mod-table XML) — VERIFIED live 2026-12-15 (a Diplomacy 2 accept); sent by `warapp_mod_diplomacy` and `warapp_mod_gift_gold`; reply: an optional string, the table the mod returned; see [Mods](#mods-settings-stored-data-events-and-custom-units-860) |
| 70 [68] | **AcceptSurrender** | params: int32 gameId, int32 in-game player id, bool accept, bool modHook — read from the bundle, UNVERIFIED live; sent by `warapp_accept_surrender` (accept only); see [Accepting a surrender](#accepting-a-surrender) |
| 71 [new in 243] | **TeamSurrender** | params: int32 gameId, byte action (0 propose, 1 accept, 2 decline, 3 withdraw) — read from the bundle, UNVERIFIED live; sent by `warapp_team_surrender`; see [Team surrender, votes to end, boots](#team-surrender-votes-to-end-boots) |
| 72 [69] | **VoteToEndGame** | params: int32 gameId, bool vote (false takes it back) — read from the bundle, UNVERIFIED live; sent by `warapp_vote_to_end`; see [Team surrender, votes to end, boots](#team-surrender-votes-to-end-boots) |
| 73 [70] | **BootPlayer** | params: int32 gameId, int32 in-game player id, bool modHook — read from the bundle, UNVERIFIED live; sent by `warapp_boot_player`; see [Team surrender, votes to end, boots](#team-surrender-votes-to-end-boots) |
| 75 [72] | CheckAutoBoot | not used (the client's automatic boot check) |
| 76 [73] | GetMapDetails | no auth; params: int32 mapId — read by `warapp_get_map`'s full view for the distribution modes' territories, and by `warapp_locate_opponents` for the start candidates of a game dealt automatically from a map mode, see [Map details](#map-details-distribution-modes) |
| 77 [74] | **SendOrders** | the turn commit — not yet captured |
| 78 [75] | SendInProgressOrders | draft save of orders |
| 79 [76] | SendTerritoryPicks | params: int32 gameId, bool present, int list territoryIds (priority order), bool, bool |
| 80 [77] | SendInProgressPicks | as 76 without the two trailing bools (draft save) |
| 81 [78] | **BeginFirstTurn** | params: int32 gameId — read from the bundle, not verified live; see [Begin first turn](#begin-first-turn) |
| 82 [79] | GetTerritoryPicks | params: int32 gameId, int32 in-game player id; verified for my own id. `warapp_get_team` also asks it with a teammate's id while picking (UNVERIFIED, V6); a refusal reads as unknown |
| 83 [80] | **UnCommit** | params: int32 gameId — see [UnCommit](#uncommit) |
| 84 [81] | **GetTurns** | params: int32 gameId, optional list of int32 turn indexes (0-based), bool (the client: true); reply `GetTurnsReturn`: the starting `GameStanding`(s), then each `GameTurn` — the history slider; see [My fogged view of every turn](#my-fogged-view-of-every-turn-568) (VERIFIED live 2026-12-01) |
| 140, 141, 142 (new in 246) | GetPopularTemplates, GetPopularTemplateDetails, SetPopularTemplateHidden | the client's popular-templates list; not used |
| 164 | **JoinLadder** | params: int32 ladder (`LadderEnum`), int32 games at once; result one bool (joining ended a vacation) — see [Ladders](#ladders) (read from the bundle, UNVERIFIED live) |
| 165 | **LeaveLadder** | params: int32 ladder; no result — see [Ladders](#ladders) (UNVERIFIED live) |
| 166 | **GetLadderSeasons** | **no auth**; no params; reply `GetLadderSeasonsReturn` (UNVERIFIED live) |
| 167 | **GetLadderSeason** | params: int32 season id; reply `GetLadderSeasonReturn` (UNVERIFIED live) |
| 168 | **GetLadderPlayers** | **no auth**; params: int32 season id, int32 start, int32 page size (50); reply `GetLadderPlayersReturn` (UNVERIFIED live) |
| 169 | **GetLadderGames** | **no auth**; params: int32 season id, optional int32 player id, int32 start, int32 page size (50); reply `GetLadderGamesReturn` (UNVERIFIED live) |
| 170 | **GetLadderPlayer** | params: int32 season id, int32 in-game player id, bool true; reply `GetLadderPlayerReturn` (UNVERIFIED live) |
| 193 | **GetForums** | auth only; reply: optional list of optional `PublicForum` — see [Forums](#forums) (UNVERIFIED live) |
| 194 | **CreateForumThread** | params: int32 forum id, string subject, string body, optional list of image strings (absent); reply: one int32, the new thread id (UNVERIFIED live) |
| 91 | **GetMyTournaments** | params: a present MyTournamentsFilter (int32 filter type, int32 count, int32 sort), then int32 start index; reply `MyTournamentsReturn` — see [Tournaments](#tournaments) (read from the bundle, UNVERIFIED live) |
| 93 | OpenTournamentsStatus | **no auth**; params: one bool; reply one int32 — the create-tournament screen's check, not used |
| 96 | **GetOpenTournaments** | params: none after the auth block; reply: optional list of optional `TournamentInfo` (UNVERIFIED live) |
| 98 | **JoinTournament** | params: int32 tournament id, int32 team (-1 alone), bool mod hook (sent false); no result (UNVERIFIED live) |
| 100 | **GetTournamentChat** | params: int32 tournament id, string message id after which to read (decimal), int32 count; reply: optional list of optional `GameMessage` (UNVERIFIED live) |
| 101 | **DeclineTournament** | params: int32 tournament id; no result (UNVERIFIED live) |
| 105 | **GetTournamentDetails** | params: int32 tournament id, an optional nullable sent absent (one bool false); reply `GetTournamentDetailsReturn` (UNVERIFIED live) |
| 195 | **CreatePrivateDiscussion** | params: string subject, present list of int32 recipient ids, string body, optional list of image strings (absent), bool allow additions (6.09); reply: one int32, the new thread id — see [Private mail](#private-mail) (UNVERIFIED live) |
| 196 (new in 244) | **AddPlayersToPrivateDiscussion** | params: int32 thread id, present list of int32 player ids; no result (UNVERIFIED live) |
| 197 | **DeletePrivateDiscussion** | params: int32 thread id, bool restore on reply; no result (UNVERIFIED live) |
| 198 (new in 245) | **MarkPrivateDiscussionUnread** | params: int32 thread id; no result — the mail thread's "Mark as Unread" (UNVERIFIED live) |
| 199 | **SearchPrivateDiscussions** | params: int32 player id; reply: optional list of optional `DiscussionInfo` (UNVERIFIED live) |
| 201 | **CreatePost** | params: int32 thread id, string text, optional list of image strings (absent); no result — a mail reply (UNVERIFIED live) |
| 203 | **GetDiscussion** | params: int32 thread id, int32 first post, int32 count, bool (header only); reply `DiscussionForClient` (UNVERIFIED live) |
| 204 | **GetForumThreads** | params: optional int32 forum id (absent: every forum), int32 first thread, int32 count (the client sends 50); reply `DiscussionInfos` (UNVERIFIED live) |
| 206 | **SearchForum** | params: optional int32 forum id, string query, int32 first thread, int32 count (50); reply `DiscussionInfos` (UNVERIFIED live) |
| 207 | GetPrivateMessages | in the method table, but the 6.09 web client never calls it (no request writer): not sent |
| 213 | **GetClans** | **no auth**, no params; reply: optional list of optional `Clan` — see [Clans](#clans) (read from the bundle, UNVERIFIED live) |
| 216 | **GetClan** | params: int32 clan id; reply `ClanForClient` (UNVERIFIED live) |
| 217 | GetClanInvites | in the method table, but the 6.09 web client never calls it (no request writer): not sent; an invite is read from the clan's `GetClan` instead |
| 221 | **AcceptClanInvite** | params: int32 clan id; no result (UNVERIFIED live) |
| 222 | **RejectClanInvite** | params: int32 clan id; no result (UNVERIFIED live) |
| 224 | **RemoveFromClan** | params: int32 in-game player id; no result — with my own id, the Leave button (UNVERIFIED live) |
| 231 | **GetOpenClans** | **no auth**, no params; reply: optional list of optional `ClanInfo` (UNVERIFIED live) |
| 232 | **JoinOpenClan** | params: int32 clan id; no result (UNVERIFIED live) |
| 319 | **GetClanWar** | params: optional int32 war id (absent: the current war); reply `GetClanWarReturn` (UNVERIFIED live) |
| 322 | **GetClanWarGames** | params: int32 war id, optional int32 clan id, int32 offset, int32 count; reply `GetClanWarGamesReturn` (UNVERIFIED live) |
| 330 | **GetClanWars** | **no auth**, no params; reply: optional list of optional `ClanWarInfo` (UNVERIFIED live) |
| 274 | **GetQuickmatchSettings** | params: none after the auth block; reply `GetQuickmatchSettingsReturn` — see [Quickmatch](#quickmatch) (read from the bundle, UNVERIFIED live) |
| 275 | **SetQuickmatchSettings** | params: int32 multi-day game count, int32 min coins, int32 max coins, optional dict template id → setting byte, bool new templates on by default, byte speed; no result (UNVERIFIED live) |
| 276 | CheckQuickmatchMD | in the method table, but the 6.09 web client never calls it (no request writer): not sent — see [Quickmatch](#quickmatch) |
| 277 | **GetQuickmatchTemplates** | params: bool (the voting screen sends false); reply `GetQuickmatchTemplatesReturn` (UNVERIFIED live) |
| 278 | **GetQuickmatchTemplateVotes** | params: int32 template id; reply `GetQuickmatchTemplateVotesReturn` (UNVERIFIED live) |
| 280 | **SetQuickmatchTemplateVotes** | params: int32 template id, int32 votes (0..3); no result (UNVERIFIED live) |
| 267 (new in 246) | SetModFavorite | the account's favourite mods; not used |
| 281, 284, 285 | QuickmatchRTRequest, QuickmatchRTStillWaiting, QuickmatchRTCancel | the real-time queue: not used (multi-day only) |
| 282 | **GetTemplateLengths** | **no auth**; params: optional int list of template ids; reply: optional dict template id → float64 minutes (UNVERIFIED live) |
| 286 | **GetQuickmatchLeaderboards** | **no auth**; params: string category, int32 start index, int32 count (the client sends 50); reply `QuickmatchLeaderboard` (UNVERIFIED live) |
| 209 | **ForumVote** | params: int32 thread id, int32 post id, int32 `DiscussionVote` (0 none, 1 up, 2 down); no result (UNVERIFIED live) |
| 331 [317; 243: 323] | **GetInAppNotifications** | params: int32 start index, int32 page size (the client sends 30); reply `GetInAppNotificationsReturn` — see [Notifications and read marks](#notifications-and-read-marks) (VERIFIED live 2026-11-16, direct transport) |
| 332 [318; 243: 324] | **DeleteInAppNotification** | params: string notification id (decimal text); no result (VERIFIED live 2026-11-16, direct transport) |
| 333 [319; 243: 325] | **AcknowledgeInAppNotifications** | params: optional list of string notification ids (decimal text); no result — marks them read (VERIFIED live 2026-11-16, direct transport) |
| 293 [—] | **SetReaction** | params: byte target (0 a game message), string message id, int32 0, byte reaction kind, bool add; reply: present flag, list of optional `MessageReaction` — see [Chat reactions and shared images](#chat-reactions-and-shared-images) (read from the bundle; add and remove VERIFIED live 2026-12-11) |
| 130 [—] | UploadSharedImage | params: optional byte array (the image), optional int32; reply: string (the image key SendChat's last list carries) — not used, see [Chat reactions and shared images](#chat-reactions-and-shared-images) |
| 339 | **GetLadderStats** | params: none after the auth block; reply an optional list of optional `LadderStat` — see [Ladders](#ladders) (UNVERIFIED live) |
| 301 [243: 293] | **GetGameByInviteCode** | params: nullable string code; reply: result flag, then `GameInviteCode` — see [Invitations and invite codes](#invitations-and-invite-codes) (read from the bundle, UNVERIFIED live) |
| 135 | **GetTemplates** | #635: params: byte GetTemplatesType (2: my templates); reply: present list of optional GameTemplateInfo — UNVERIFIED live |
| 136 | **GetTemplatesByID** | #635: params: present list of int32 template ids; reply as GetTemplates' — UNVERIFIED live |
| 139 | **GetTemplate** | #635: **no auth**; params: int32 template id, bool level (false); reply: present GameTemplate — UNVERIFIED live |
| 272 | **GetFreeModGameStatus** | #635, new in 244: no params; reply: present FreeModGameStatus — UNVERIFIED live |
| 300 | **CreateGameInviteCode** | #635: params: optional int32; reply: present GameInviteCode — UNVERIFIED live |
| 334 | **WatchForumThread** | params: int32 thread id, bool watch; no result (UNVERIFIED live) |
| 360 | **GetGroupForumThreads** | params: int32 group id, int32 first thread, int32 count (50); reply `DiscussionInfos` (UNVERIFIED live) |
| 362 | **CreateGameGroup** | params: int32 gameId, string name, int32 colour, present list of int32 member ids (not the creator); reply: one `GameMessage` whose game-group field is the new group — see [Chat](#chat) (UNVERIFIED live) |
| 363 | LeaveGameGroup | in the method table; not sent |
| 364 | AddToGameGroup | in the method table; not sent |
| 337 | **GetFavoriteTournaments** | params: none after the auth block; reply `GetFavoriteTournamentsReturn` (UNVERIFIED live) |
| 338 | **SetFavoriteTournament** | params: int32 tournament id, bool favourite; no result (UNVERIFIED live) |
| 248 [238; 243: 242] | Subscribe | push channel only, **no auth**; params: bool true, list of topic strings, string null; reply dict topic→int32 error |
| 251 [241; 243: 245] | GameUpdated | server push, **no auth**; msgNum `0x80000000`, 61 bytes: the game id, then bools `chat` and `nonChat` (named by the client's own log line; UNVERIFIED live) and an optional dict — re-read GameFeed |

Server error codes seen in the client: 11 = deployed armies ≠ income, 208 = game already
advanced to the next turn, 88 = game deleted, 483 = game started without you.

## Replies

```
frame header (flags F2 80)
byte    1 → MessageExtrasDown follows (warlight.shared.MessageExtrasDown)
        MessageExtrasDown carries ServerInfo { serverInfoVersionA, serverInfoVersionB, … } —
        the values the next request's MessageExtrasUp should echo
byte    5 → ServerException { code, message } follows instead of a result
        anything else → bool present, then the method's result class
```

Result classes are the client's generated readers (`<Class>.Ha` in the bundle). Rather than
transcribe each one, they are decoded by **interpreting the bundle's own reader functions**
against the bytes (a ~250-line evaluator over the small JS subset those readers use: primitive
reads, present-flag ternaries, lists/dicts of nested classes, version checks, `switch` on a
type tag). Verified on captured replies, every byte consumed:

| Method | Result class | Bytes |
|---|---|---|
| GetMapDetails | `warlight.shared.MapDetails` (27 bonuses, 129 territories, map 79472) | 14869/14869 |
| GameRefresh | `warlight.shared.GameDetailsAndChat` → `GameWL` summary | 358/358, 362/362 |

Reader primitives (`P.*`): `Ya` int32 · `wc` string · `Yc` bool · `uq` byte · `Z5` uint16 ·
`Ao` float32 · `ak`/`uy` float64 (8 bytes the client reassembles as a double — kill rates, luck, TimeSpans in ms; not an int64) · `Td` datetime · `tL` GUID (16 bytes, .NET order:
3,2,1,0,5,4,7,6,8…15) · `sL` int32-length bytes · `Sd`/`ms`/`uL` int32-count list (-1 = null) ·
`ef` int32-count dict (-1 = null).

**Checked against the bundle at load (#131, #148).** These primitives are built in (`DEFAULT_DIALECT`,
pinned to one client release) and shadow the bundle's own definitions, while the bundle itself
floats. So loading a bundle runs `verifyDialect`: each `P.*` static above is evaluated from the
bundle's own definition on a few probe byte strings and must read the same value, call its item
readers in the same order at the same positions, and read the same number of bytes as the
built-in; a mismatch refuses the bundle (`dialect-mismatch`). Every definition of a name counts:
`P.x=function…`, an alias `P.x=Q.y` (checked as `Q.y`'s definition) and a property of an object
literal assigned to `P` (`P={x:function…}`, or one aliasing a static); all of them must agree.
What that check covers:

- **verified:** a `P.*` static whose bundle definition the interpreter evaluates on the probes and
  that reads alike on at least one probe that shows its reads — for a helper taking item readers
  (a list or dictionary), one on which it read items; a `-1 → null` answer alone does not count.
  A dictionary or collection that builds a client object (`new Je`) is compared by its item reads
  and the bytes consumed, so one that reads the value before the key, or an item twice, is
  **mismatched**.
- **unverified (reported, with a reason):** a definition the interpreter cannot evaluate, one
  assigned in a form the check cannot follow (anything but a function, an alias of a static's
  function, or an object-literal property), and a builder never seen reading an item. On the
  client cached on 2026-11-13: `P.Td` (datetime) and `P.tL` (GUID) cannot be evaluated, and
  `P.ef` and `P.uL` build client collections through methods the interpreter does not run (11
  verified, none mismatched). `P.ef` is how every standing is read, so a swap of its key and value
  reads is caught (it differs on its first item read) but nothing more is proven about it.
- **refused when unverified:** `P.Ya`, `P.Yc` and `P.uq` (`REQUIRED_HELPERS`) read every army
  count, fog flag and unit count; a bundle whose definition of one of them cannot be verified is
  refused (`dialect-unverified`) and, like a mismatch, remembered for five minutes. So is a bundle
  that references one of them (`P.Ya`, `P["Ya"]`) but defines it in a form the scan does not find
  at all (`P["Ya"]=…`, `Object.assign(P,{…})`): for these three, absent from the check is not
  verified.
- **not checked:** the reader methods called on the reader itself (`a.Og()`, `a.Ua()` and the
  rest, the dialect's `readerMethods`), and any other helper given to `P` some other way
  (`Object.assign`, a computed key). A client release that renames or repurposes one of these
  decodes through the old read without an error; suspect them first when a new client misreads a
  reply.
- **refused outright:** a bundle that names a dialect class or member (the Serializer, a helper, a
  reader method, a wrapper) `constructor`, `__proto__` or `prototype`: the derived tables are
  keyed by those names (null-prototype tables, and the name refused besides), so such a bundle is
  hostile, not a new client (`dialect-mismatch`). A load that runs past its deadline
  (`maxLoadMillis`, 15 s from construction across the derivation and this check; the live client
  takes about half a second) is refused as `dialect-unverified`. Each definition is parsed from its
  own site on (acorn otherwise scans the whole one-line bundle before every parse), and at most
  `MAX_HELPER_SITES` (64) definitions of one helper are followed: past that it is unverified.

The result is shown (#148): `warapp_session_status` reports the loaded bundle (`decoder`: version,
whether a cached stand-in is decoding, the helpers verified and the unverified ones with why;
absent after a load that failed or was refused, so an earlier bundle is never shown as decoding),
and `warapp_get_live_board` carries the same `decoder` on its full view (on compact only when a
cached stand-in decoded the board).

The project does not redistribute the bundle: the decoder loads it from War.app's CDN at
runtime, so class layouts track the live client. Field names in the bundle are minified and
change between releases; semantic mapping is by class name (`W["warlight.shared.*"]`, stable)
and field read order.

## Orders (`SendOrders`, method 74) — verified against a live turn commit

```
params: auth, int32 gameId,
        bool present, int32 count, then per order: bool present + order,
        int32 turnNumber, bool, bool
GameOrder base (after each order's own fields):
        int32 playerId (in-game id), bool hasResult (00), bool hasStandingUpdates (00)
Deploy          byte 02, int32 territoryId, bool flag, int32 armies, base
AttackTransfer  byte 01, bool attackTeammates, byte mode (1 Attack, 2 Transfer,
                3 AttackTransfer), bool byPercent, int32 from,
                Armies { bool fogged, int32 count, byte specialUnitCount, units… },
                int32 to, base
PlayCard*       byte <card tag> (5 Reinforcement, 10 Order Priority, 11 Order Delay,
                18 Blockade, 12 Airlift, 14 Diplomacy, 13 Gift, 15 Sanctions; UNVERIFIED live:
                6 Spy, 16 Reconnaissance, 17 Surveillance, 20 Bomb,
                8 Emergency Blockade), card fields,
                GUID cardInstanceId, base
Discard         byte 09, GUID cardInstanceId, base
```

**Order options — from the client bundle, UNVERIFIED live (#165).** The bundle's
`GameOrderAttackTransfer` writer is the layout above; `warapp_submit_turn` sets its options when a
move asks: `mode` 2 (Transfer Only) or 1 (Attack Only), `byPercent` (the count is then the
percentage, 1–100), `attackTeammates`, and the commander as one special unit in `Armies`
(`byte 1` count, then `byte 1` Commander tag, `GUID unitId`, `int32 ownerId` — the GUID and owner as
the live board reads them; a commander alone sends count 0). The server's validator (bundle,
`GameValidateOrders`) refuses byPercent unless `AllowPercentageAttacks` (error 360
`CannotDoPercentageAttackWhenDisabled`), mode 2 unless `AllowTransferOnly` (361), mode 1 unless
`AllowAttackOnly` (362). Golden tests pin the bytes; no commit with an option set has been sent.

**Verified 2026-11-12** against a real turn-1 commit (1 deploy + 4 attacks): the captured
frame parses with 0 bytes left over, and the encoder's parameter bytes for the same orders
are byte-identical (132/132). Observed values: `mode` 3 (AttackTransfer) is what the client
sends for an ordinary attack; `turnNumber` is the turn being submitted (GameFeed
`numberOfTurns` + 1 — it was 0 before turn 1); the trailing two bools were `false`; the
client also sends `SendInProgressOrders` (75) drafts as orders are built, which a tool does
not need.

**Sent from code, 2026-11-12:** a turn built entirely by this project's encoder (3 deploys +
3 attacks, `turnNumber` 2) and delivered through the bridge was accepted, resolved the turn
(GameFeed `numberOfTurns` 1 → 2) and every planned capture happened. The reply's result bool
was `false` even though the commit advanced the game, so it is **not** a success signal:
confirm a commit from game state (turn count, the committed flag in `GetMyGames`, the board).
A controlled check with the real client (opponent already committed, so the commit resolved
the turn) also got `false`. The client's commit callback uses that value only to show "This
action has ended your vacation" — it is a **vacation-ended flag**, `false` in normal play.

Server checks seen in the client: error 11 (deployments ≠ income) and 208 (turn already
advanced).

**The guard is one of the territory's own armies — verified for a transfer arrival (live play 2026-12-06)** (One
Army Must Stand Guard on, no Multi-Attack). A territory held 3 of its own armies and received 1 more by a transfer
ordered earlier in the list; an attack of 3 from it then sent 2 (its own 3 less the guard) and failed. War.app
accepted the orders and trimmed the attack silently; it did not refuse them. So an army transferred in earlier in
the turn never stands guard: what an AttackTransfer can send is the territory's own armies plus this turn's deploys,
less one, and the arrived army cannot move again. Airlift arrivals and a failed attack's survivors follow by the
same rule, inferred, not verified. #292 had assumed the arrival could be the guard.
`warapp_submit_turn` refuses orders that rely on it, to stop the silent shortfall (`sendCheck`, `src/analysis/send-check.ts`), and the turn
simulator sends what has not moved, less the guard (`src/analysis/turn-sim.ts`).

**Card plays and turn phases (verified live 2026-11-12).** Orders must be sent in
`warlight.shared.TurnPhase` order or the server refuses the turn with error 10
`OrdersInIncorrectOrder`. The card tags and phases this project encodes:

| Card play | Order tag | Phase |
|---|---|---|
| Discard | 9 | 10 — from the bundle (`GameOrderDiscard`'s writer: tag 9, GUID, base; its phase is 10); **not yet live-verified** |
| Order Priority | 10 | 12 — played live again 2026-11-16 (card by name, no target, a strike as the first move): committed and resolved; whether my first move ran first cannot be told from the result, so that effect stays UNVERIFIED |
| Reinforcement | 5 | 20 |
| (deploys) | 2 | 25 |
| (attacks/transfers) | 1 | 50 |
| Order Delay | 11 | **50** — placed in phase 12 (with Order Priority) it was refused with error 10 |
| Blockade | 18 | 60 — verified live 2026-11-16 (card by name, target territory by id): the territory turned neutral at the end of the turn at its armies × the game's multiplier |
| Spy, Surveillance | 6, 17 | 15 — bundle, **UNVERIFIED live** |
| Reconnaissance | 16 | 15 — bundle; a turn with the play committed live 2026-11-20 with no error and was then withdrawn, so the reveal itself is not yet seen (#443) |
| Airlift | 12 | 43 — bundle, verified live 2026-11-16 (card by name, `from`, `to`, `armies`): the source lost the armies, the target gained them, the card left the hand |
| Gift | 13 | 47 — bundle, verified live 2026-11-23 (card by GUID, `target`, `player`: a teammate): played through `warapp_submit_turn`; after the turn resolved the territory was the teammate's and the card had left the team hand (#435) |
| Diplomacy | 14 | 75 — bundle, verified live 2026-11-18 (card by name, `players`): played through `warapp_submit_turn`, it was in force on the later boards (the planner's cards in effect read it) until the turn expected |
| Sanctions | 15 | 80 — bundle, verified live (the play session's report of 2026-12-10, #997): played through `warapp_submit_turn`, it took effect |

Within one phase the encoder writes card plays after the other orders (an Order Delay after
every AttackTransfer): the shape of the 2026-11-12 commit that verified phase 50, and still the
default.

**Order Delay placed among the moves (#186) — accepted live (2026-11-13), ordering effect UNVERIFIED.** A live 1v1 commit with the card `before: 1` was accepted (no error 10), the card left the hand at resolution, and every order ran; whether the later moves waited for the opponent's was not observable (no opponent order touched them, and no tool reads a resolved turn's order list yet). `warapp_submit_turn` takes
`before: <move>` on an Order Delay card order (1-based, counting the moves of the given list in
order; one past the last move, or no `before`, is the default above). The encoder
(`sendOrderSequence`, `beforeMove` 0-based) then writes the card just above that move — after
every deploy, still in phase 50 — e.g. `[deploy, attack, OrderDelay, transfer]`; golden tests pin
the bytes. `warapp_plan_turn` emits it in `orders` (and in `cards.advice.orderDelay` with `before` and the
ready card order) whenever it advises the card. The preview
of a placed card says UNVERIFIED. **Reading the result back** after the first live commit that
uses it: (1) a refusal with error 10 `OrdersInIncorrectOrder` means card plays must close the
phase — nothing is committed, and the tool says to resend without `before`; (2) accepted, the card
leaves the hand (the next turn's `cards.hand`), and in the resolved turn's order list (the game's
replay, the `GameTurn` in `LatestGameInfo`) my moves from the placed one on run after the
opponents' phase-50 orders instead of alternating with them. Then mark this verified and let
`warapp_plan_turn` emit the card.

How the client places it (bundle, read 2026-11-13): `GameOrderPlayCardOrderDelay` writes tag 11,
the card GUID and the order base — **no position or index field** — and `Vd()` (its phase) is 50, the
moves' phase. So the card's place in the order list is its position. The turn executor runs each
phase from per-player queues: a player whose next order is an Order Delay waits while the others'
orders of that phase run, and the Delay cards are taken off only when every player still holding
orders in the phase is at one (or out). So an Order Delay above move *k* holds moves *k*… until the
opponents' attacks/transfers have run; at the end of the list it holds nothing.

The client's own card guides (bundle `Guide_OrderPriorityCard` / `Guide_OrderDelayCard`, read 2026-12-03, not live)
say the same (paraphrased): Order Priority changes that turn's order only, moving every player who plays one to the
front, the drawn order kept among them and among the rest, more cards going before fewer; an Order Delay acts like
endless filler moves above the orders below it, and when several players play one their held-back orders then run
interleaved as they would have without the cards. `warapp_move_order` (#791) applies these, marked approximate.

What the client bundle says (read 2026-11-13, not live): a new order is inserted after the last
order of its phase or an earlier one, so a freshly played Order Delay lands after every move; the
order list's move-up / move-down buttons swap an order only with a neighbour of the **same** phase,
so a player can raise an Order Delay among the moves but never above the deploys; and
`GameValidateOrders` answers error 10 only when an order's phase is lower than an earlier order's
(orders of one phase may come in any order). So the bundle expects `[deploy, OrderDelay, attack]`
to be accepted — consistent with the 2026-11-12 refusal, which put the card in phase 12 ahead of
the deploys — but no such commit has been sent, so the position stays unverified on the wire.

**Targeted card plays (PLAN-TEAMS part D) — from the client bundle; the Airlift play verified live 2026-11-16 and the Diplomacy play 2026-11-18, the rest UNVERIFIED live (V9).** Each
layout is read from its `warlight.shared.GameOrderPlayCard<X>` class: the writer puts the tag, the
card's own fields, then the base play-card part (the card GUID, then the order base); the class's
phase method gives the phase. Golden tests pin the bytes. An Airlift (card by name, `from`, `to`,
`armies`) was committed live 2026-11-16 and resolved as the layout says: on the next board the source
had lost the armies, the target had gained them, and the card had left the hand. A Diplomacy (card by name,
`players`) was committed live 2026-11-18 and was in force on the later boards — the planner's cards in effect
read it — until the turn expected (#369). A Sanctions was committed once (2026-11-18); its play was reported verified live by the play session on 2026-12-10 (#997). A Reconnaissance was accepted live 2026-11-20 (committed with no error, then withdrawn; #443). A Gift to a teammate
was committed live 2026-11-23 through `warapp_submit_turn` and resolved: the territory became the teammate's and the
card left the team hand (#435). No commit carrying any other card in this table (Spy,
Surveillance, Bomb, Emergency Blockade) has been sent: those stay UNVERIFIED live.

| Card (class) | Tag | Fields after the tag, in write order | Phase |
|---|---|---|---|
| Spy (`…Spy`) | 6 | int32 target player (in-game id; 0 the neutral) | 15 |
| Reconnaissance (`…Reconnaissance`) | 16 | int32 target territory | 15 |
| Surveillance (`…Surveillance`) | 17 | int32 target bonus | 15 |
| Airlift (`…Airlift`) | 12 | bool present + `Armies` (bool fogged, int32 count, byte special-unit count, units — as in an AttackTransfer), int32 from, int32 a legacy count the client leaves 0, int32 to | 43 |
| Gift (`…Gift`) | 13 | int32 recipient player, int32 territory | 47 |
| Diplomacy (`…Diplomacy`) | 14 | int32 player one, int32 player two | 75 |
| Sanctions (`…Sanctions`) | 15 | int32 sanctioned player | 80 |
| Bomb (`…Bomb`) | 20 | int32 target territory | 30 |
| Emergency Blockade (`…Abandon`) | 8 | int32 target territory | 37 |

The bundle's `GameValidateOrders` refuses, and `warapp_submit_turn` refuses up front: Spy on myself or a
teammate (80), a player not playing (79), or the neutral (target 0) unless the game's Spy card has
`CanSpyOnNeutral` (`CardGameSpy`, GameFeed `SpyCard.CanSpyOnNeutral`; 225 otherwise; -1 and -2 are 81); a Gift of a territory
not mine (212), to myself (211), of one territory twice (213), to a player not playing (210), or of a
territory carrying a commander or other special unit (536 — a special unit's "can be gifted" is false for
a commander and the bosses); an Airlift to its own source (184), from a territory not mine (182), to one
neither mine nor a teammate's (183), or carrying a commander or boss to a teammate's territory (537) — the
validator does not check the army count, so an Airlift of the commander alone sends 0 armies (`armies: 0`
with `commander`; 0 without it is ours to refuse); a Diplomacy naming one player twice or two teammates
(214) or a player not playing (381, checked for the first named player and then the second, so either one
out is refused); Sanctions on a
player not playing (219); Surveillance on a bonus worth 0 (224); Reconnaissance on a territory not on the
map (41); a Bomb on a territory whose owner is me or a teammate (526 `CannotBombTeammates`) or none of
whose neighbours (the map's list for the target) is mine (527 `CannotBombNonAdjacent`) — a neutral target
passes; an Emergency Blockade on a territory not mine (95 `AbandonCardMustTargetYourTerritory`) or on one
territory twice (96). Ours, not the validator's: an Emergency Blockade on my commander's territory (it
would be lost with it), or on a territory an Airlift of the same orders leaves or lands on (the wall, phase
37, comes first); Sanctions on myself or a teammate (on an opponent instead when the
game's `SanctionsCard.Percentage` is negative, a boost), more armies airlifted than stand on the source
after the deploys, and a card the game's settings do not put in play. The executor runs an Airlift after
the deploys, so `warapp_submit_turn` takes what it sends off its source's later moves (the armies it lands cannot move again that turn, per the wiki); a Gift runs before
the moves, so a move from the gifted territory does not run (a preview warning); a Gift to an opponent
(not me, not a teammate) gets its own preview line naming the recipient by id as an opponent. The preview warns that
the encoding is unverified, and the result carries `cardPlayCheck`: after the first live commit of each,
read back that the card left the hand and did what it should, then mark it verified here and drop it from
the code's list of unverified plays, `UNVERIFIED_CARD_PLAYS` in `src/protocol/methods.ts` (the targeted plays
are `TARGETED_CARD_PLAYS`). Airlift (#296) and Diplomacy (#369) have left that list: their previews carry no
encoding warning.

**The hold limit (#20).** A play or discard is required only when the hand holds **more** whole
cards than `MaxCardsHold`: live, a commit with no card was accepted at 4/4 and refused with error
51 at 5/4. The bundle's `GameValidateOrders` agrees: it removes every played and discarded
instance from a copy of the hand, then answers 51 while `remaining > MaxCardsHold` — so each card
over the limit needs its own play or discard.

**A team's hand (V8, #310; verified 2026-11-19).** The standing's card dict holds one `PlayerCards`
(`PlayerID`, `Pieces`, `WholeCards` by GUID) per player, keyed by the player's in-game id: a live 2v2
board read two cards under me and three under my teammate, no GUID under both. The bundle's team hand
(`hJ` in the client's game class) is every teammate's entry merged — pieces summed, whole cards by GUID —
and `MaxCardsHold` is "the most a player or team can hold" (the settings' own text). `GameValidateOrders`
starts from that merged hand, takes out each **committed** teammate's entered plays and discards (728 when
one is missing), then mine: a play names any card of the team hand (a card a committed teammate already
used is swapped for another of its type, else 50). Over the limit it answers 51 only when no teammate still
`Playing` has yet to commit — the last of the team to commit must bring the hand to the limit; before that
the orders are taken. `teamCardLimit` (`src/team-cards.ts`) applies this in `warapp_submit_turn` (a refusal
only when every committed teammate's orders were read; else a warning). No such refusal has been drawn live.

**The hand is the current `GameStanding`'s.** `LatestGameInfo` holds the pending orders, the
current `GameStanding`, the last `GameTurn` and the previous `GameStanding`, and card instances
appear in all of them. Only the current standing's cards are playable: an instance that survives
only in the previous standing or the turn's receive/play orders was already played, and playing
it is refused with error 50 `CardInstanceUnavailable`.

**The last turn's orders (#427) — VERIFIED live 2026-11-22.** `LatestGameInfo` carries one
`warlight.shared.GameTurn`: the turn just resolved, as this player may see it — { a null (the turn's optional
`MoveOrder`, a list of int32 in-game ids in move order, by the bundle's reader: null on every live read of a Cycle or
Random game so far, SENT in two No-luck Cycle games read 2026-12-01; kept when sent, #693), the order list, int32
turn number **0-based** (one less than GameFeed's `numberOfTurns`; the info's own int is the turns completed), a
date string }. Read with GetLatestGameInfo (read-only) on three games in progress whose settings had
`CardPlayingsFogged` false: the list held every player's visible deploys and moves (each with its
`…Result`), `ActiveCardWoreOff`, my `GameOrderReceiveCard`, and card plays — Surveillance, Diplomacy,
Order Priority and `GameOrderPlayCardReinforcement` — each { the card's own fields, the card GUID, the player's
in-game id, its result (whose first field points back at the order: the decoded object is cyclic), a null }. A
Reinforcement play has no own field and carries no armies. One opponent's Reinforcement play showed though none
of its deploys was in view. Whether a game with card plays fogged hides others' plays was not seen (the one such
game read showed no play that turn); the planner reads the plays only when the setting is false
(`readTurnReinforcementPlays`, src/cards.ts). My pending orders are the info's own order list, never the turn's.

**The cards in effect (PLAN-TEAMS D3) — from the client bundle, UNVERIFIED live.** The current
`GameStanding` also carries `ActiveCards`: a list of `warlight.shared.ActiveCard { Card, ExpiresAfterTurn }`,
`Card` being the `GameOrderPlayCard<X>` play order that started it (Diplomacy: two int32 player ids;
Sanctions: the int32 target; then the base's card GUID and player). ExpiresAfterTurn = the card's
duration + the turn number processed + 1, and an `EndOfTurn` card (Diplomacy, Sanctions) is removed at
the end of the turn that reaches it, so a card in the current standing binds the whole turn being
ordered. `readActiveCards` (`src/cards.ts`) reads them; `src/analysis/cards-in-effect.ts` decides which
the planner may rely on (docs/WARAPP-API.md). A Diplomacy played live 2026-11-18 was read in effect on the
later boards until the turn expected (#369), so the Diplomacy entry has been seen decoding; the decoder as a
whole (Sanctions and the rest) is still marked unverified in `cardsInEffect` until each is checked against the game.
The owner confirmed one Diplomacy card against the game's card panel (#997); the other fields (who played it, Sanctions'
target and expiry) are not yet checked there. A Sanctions played through `warapp_submit_turn` was read in effect on its
target the next turn (2026-12-11, the play session: 60%, the target's estimate cut accordingly), so the Sanctions entry
has been seen decoding too; its expiry is not yet checked. #997: `activeCardsView` (`src/tools/card-effects.ts`) lists every card the
decoder reads, sure or not, in warapp_get_game, warapp_plan_turn and the turn queue; a synthetic test pins the decoder
(`tests/cards.test.ts`, "readActiveCards"), and the tool tests go through the encoder and the interpreter.

**Teammates' entered orders and picks (C1) — from the client bundle, UNVERIFIED live (V5).** After the
standings, `LatestGameInfo` carries a dict in-game player id → `warlight.shared.TeammateOrders`
`{ int32 stamp, list<GameOrder> orders (a turn), list<int32> picks (while distributing) }`, each list
behind its present flag. The client renders a teammate's picks from the int list when present, else
its orders, and counts the `GameOrderPlayCard*` and `GameOrderDiscard` orders in it against the team's
hand. My own orders and picks are separate fields of `LatestGameInfo` (below). `src/team-orders.ts`
finds the dict by the type name of its values (the reader fills it through a closure, which
`fieldsReadAs` does not follow) and reads each order by its class and read order: `GameOrderDeploy`
(territory, free flag, armies), `GameOrderAttackTransfer` (attack-teammates flag, mode byte, by-percent
flag, from, `Armies`, to), a card play (its own fields, the card GUID; the card from the class name,
`Abandon` being the Emergency Blockade card), `GameOrderDiscard` (the GUID), each then the base
(player, optional result, optional standing updates). An order it cannot read is listed as unread; no
dict, or no entry for a teammate, is unknown — not "nothing entered". Whether war.app fills it before
the teammate commits is the open question (V5). `warapp_get_team` reports it; the planner does not
use it yet.

**My own orders this turn — VERIFIED live 2026-11-22 for committed turns.** `LatestGameInfo`'s reader
(6.08.0.2) reads, in order: `list<GameOrder>` my active orders, `list<int32>` my picks, the current
`GameStanding`, the last `GameTurn`, the previous `GameStanding`, `list<GameMessage>`, the
`TeammateOrders` dict, `Toasts`, `int32` turn number (0-based) — each but the last behind a present flag.
The server builds the first two from the game's `ActiveTurnOrders` / `ActiveTerritoryPicks` entry for the
asking player only (the orders while the game is played, state 3; the picks while distributing, state 5);
the client writes the same list on a commit ("EndCommit Wrote N active orders") and shows it again in its
ShowCommittedTurn state, which is the web client's "Modify orders". `src/my-orders.ts` finds the list by
its values (the one field of the info that is a non-empty list of `GameOrder` records; the reader fills it
through a closure, which `fieldsReadAs` does not follow — an empty list or none is unknown), decodes each
order with the teammate reader's `decodeOrder` and projects it into `warapp_submit_turn`'s input: a card
play's own fields are read by class in the writer's order (Gift: recipient, territory; Diplomacy: two
players; Spy, Sanctions: the player; Surveillance: the bonus; Blockade, Emergency Blockade, Bomb,
Reconnaissance: the territory; Airlift: `Armies`, from, a legacy 0, to), players mapped to GameFeed ids, an
Order Delay given `before` from its place among the moves. Checked live 2026-11-22 (direct transport,
read-only): a 2v2 turn committed by hand read back exactly — two deploys, a Gift card play (recipient the
teammate, the territory) and six moves, in the order deploys, card, moves — and five other committed games
read their deploys, moves and an Order Priority play; a game still distributing sent the picks list (200
ids) and no orders. Still UNVERIFIED: what the list holds while my orders are entered but not committed
(teammates' entered orders do appear in `ActiveTurnOrders` before they commit, V5), and the picks list
(not read by this server; `warapp_get_my_picks` asks `GetTerritoryPicks`). `warapp_get_my_orders` reports
it, and `warapp_uncommit_turn` carries it in its preview and result (`withdrawnOrders`).

**An unreadable hand (#130) — unverified.** The hand sits under a per-player entry keyed by the
in-game id. When cards are in play and the current standing has no entry for my id,
`handReadable` is false: `warapp_plan_turn` reports `cards.handReadable: false` with a warning, and
`warapp_submit_turn` warns in its preview, instead of treating the hand as empty. The entry appears
to be absent until a player has pieces: live turn-1 games carried no entry for me (seen live; to
confirm against the first capture). So a missing entry reads as an empty hand when the game's own
card rules say no whole card can exist yet (`handEmptyByRule`, `src/card-state.ts`): the standing
decoded, no mods, every card in play with its `NumPieces`, on turn 1 every card's `InitialPieces`
short of a whole one (a team's summed over its hand owners, since a team's pieces may pool), on a
later turn (never a team's) the pieces per turn known and the turn before every card's fastest
first playable turn, and no player's entry showing a whole card or more pieces than the clock
allows. Plan and submit judge it over the same owners (the team's on a team game). Then no warning
is given (the plan's full view says `handBasis: 'none-earned-yet'`); otherwise the hand stays
unreadable as above. The card state then shows the starting pieces with `piecesInferred: true`:
inferred from the settings, not read from war.app.

## Verified end to end through the browser bridge

Frames built outside the browser (by this project's encoder) and sent through the
fetchproxy bridge, so the request runs inside the signed-in tab:

| Call | Result |
|---|---|
| `GetMapDetails` (no auth) | full 14869-byte `MapDetails`, our message number echoed |
| `GetLatestGameInfo` (auth) | `LatestGameInfo` → `GameStanding` with one `TerritoryStanding` per territory (129), every byte consumed |
| `SendTerritoryPicks` (auth, write) | accepted; result bool `false` (also what the real client got) — not a success signal |
| `SendOrders` (auth, write) | accepted, turn resolved, captures happened — see Orders |
| `GetTerritoryPicks` (auth) | read back exactly the submitted ids in priority order |

**Unverified: the whole-body rule (#131).** `readLatestGameInfo` refuses a `GetLatestGameInfo` reply
with any bytes left after the `LatestGameInfo` (`LiveBoardFormatError`), on the strength of the
capture above, which was consumed to the last byte. No live reply has been read since the rule
went in: if war.app ever appends trailing bytes to that reply, every live board read fails with
"bytes left unread after the LatestGameInfo". The owner confirms it on the next live board read.

`TerritoryStanding`: territory id, owner, `Armies { count, fogged, specialUnits }`, fog level.
Owner `0` = neutral, `-2` = available to pick, otherwise an in-game player id.
Fog level (`StandingFogLevel`, from the bundle): 1 You, 2 Visible, 3 OwnerOnly, 4 Fogged. The client
refuses a deploy on 3 or 4 as "fogged"; a fully fogged standing is fog level 4, owner `-1`,
`Armies(0, fogged)`. The reader keeps an owner-only territory's owner but not its army count (#69). Whether the owner
shows is read from the fog level alone: a Light Fog owner-only standing carries a real owner under
`Armies(…, fogged)` (#131, seen in a live board's raw standing).

**The army count cannot be misread quietly (#148).** The count is the `Armies` record's one number
(fogged flag, count, units — the client's constructor assigns exactly one, checked on the bundle
cached 2026-11-13). A record carrying two numbers is refused (`LiveBoardFormatError`): nothing
says which is the count. And a board on which every territory of mine (fog level You) reads 0
armies is refused as a misread count; one empty territory of mine among others is a board (a
commander standing alone, or a game without "one army stands guard").

**The current standing, never last turn's (#131, #148).** `LatestGameInfo` carries the current
`GameStanding` and the previous turn's; the current one is the first field its reader fills from
`GameStanding` (`fieldsReadAs`, read from the reader's source). When the reader's source does not
show it (the standings read in another class, through a local closure or an own-class helper the
check does not follow), the board is refused rather than taking the first standing present.

**Special units (from the bundle, #61; the commander layout matches a live standing decoded
for the issue).** `Armies` is read as `bool fogged, int32 count`, then — protocol ≥ 107 — a
`byte` unit count and that many `SpecialUnit`s (count 0 = none); the reader builds it through
its constructor (`new Armies(count, units, fogged)`), so the decoded fields are fogged, count,
units. Each `SpecialUnit` is a `byte` tag, the subclass's own fields, then the shared base
fields `GUID id, int32 ownerId` (in-game id):

| Tag | Class | Own fields before the base |
|---|---|---|
| 1 | `Commander` | none |
| 2 | `Boss1` | int32 health (400 at creation) |
| 3 | `Boss2` | int32 |
| 4 | `Boss3` | int32 |
| 5 | `Boss4` | int32 health |
| 6 | `CustomSpecialUnit` | bool present + int32 health, string metadata (JSON: Name, ModID, …) |

Any other tag makes the client throw "Unexpected token". The board reader takes the kind from
the class name and the GUID and owner from the last two fields; a fogged territory's units
are not reported.

**Commander combat (from the bundle, #61; not verified in a live battle).** The `Commander`
class reports attack power and defence power both as `armies + 7`, a combat order of 10000
(it takes damage after every army: "armies protect the commander"), and absorbs damage only
in a whole 7 — less than 7 left over after the armies with it are dead does nothing (the
in-game guide: "Commanders are worth 7 armies … cannot be partially damaged"; losing one
turns its owner's territories neutral and eliminates them). So `d` armies plus a commander
defend exactly as `d + 7` armies, which is what the planner uses
(`COMMANDER_STRENGTH`, `src/analysis/combat.ts`). The planner never carries the commander; a
move sent with `commander: true` (#165) writes it into the order's `Armies` (see Orders).

**Player ids.** GameFeed and the invite token give a player's id wrapped in two leading
and two trailing check digits; the in-game id is the middle: `id[2:-2]` (e.g. a token
`AB1234567CD` → `1234567`). The digits vary per player — do not assume a fixed `64…16`.
`GetTerritoryPicks` and `GetFullProfile` take the in-game id; `GameStanding` keys players by
it but lists only players the viewer can see (an opponent hidden by fog is absent).

**Gotcha.** A war.app tab that is blocked (e.g. waiting on a browser permission prompt) makes
bridged POSTs time out while GETs still work; reloading the tab clears it.

## My games and profiles (verified through the bridge)

- `GetMyGames` (50): auth, bool present + `MyGamesFilters { byte filterType, int32 count,
  byte sort }` — **required**: absent filters make the server throw a NullPointerException
  (`ServerError … MyGamesFilters.Filter()`); the client's default is `{4, 10, 2}` — then
  bool, int32 0, bool, bool. Reply `warlight.shared.MyGamesReturn`: one entry per game with
  id, name, map id and state codes.
  **The default is the dashboard's short list (#260, live):** with `{4, 10, 2}` an account in 41
  games (15 running, 7 lobbies) got 10: 7 finished, 2 playing, 1 distributing. From the bundle:
  `warlight.shared.MyGamesFilterType` is `ActiveGames` 0, `ActiveNotEliminated` 1, `YourTurn` 2,
  `All` 3, `Default` 4, `YourTurnOrPendingChat` 5, `ActiveGameOrPendingChat` 7, `Finished` 8 (6
  unused; the client's own labels: "Active games", "All Games", "Finished Games", …), written as a
  byte (`EnumSerialization_MyGamesFilterType`); the count is an int32 (the "most games" — the one
  other client list asks `Finished` with 100 and says "one of the last 100 games you played"); the
  sort is a byte (`EnumSerialization_MyGamesSort`, values unnamed; the default 2, that list 3).
  `MyGamesFilters.get_Default` is `{4, 10, 2}`. The client's GetMyGames writer sends the four
  values after the filters as constants (bool false, int32 0, bool false, bool false): **the
  client never pages GetMyGames**, so there is no start index to send. This server therefore asks
  `{All (3), 100, 2}` and, while a reply fills its count, again with 400 and then 1600
  (`MY_GAMES_WINDOWS`, `src/tools/my-games.ts`); a reply that fills 1600, or a wider read that
  fails, is reported as possibly partial. Golden-pinned (`01 03 64000000 02 00 00000000 00 00`)
  but **UNVERIFIED live**: that `All` lists lobbies and finished games together and that a count
  above 10 is honoured. `MyGamesReturn` also carries an int32 after a bool behind the list (the
  `MyTournamentsReturn` analogue is a total used for paging); it is not read.
- `GetFullProfile` (188): auth, int32 in-game player id. Reply
  `warlight.shared.FullProfileData`: name, level, member-since, per-format records
  (`{Wins, Games, NumTeams, TeamSize}`) and many counters. It also carries the player's
  self-reported location — a scouting tool must not surface it.
- Server errors arrive as envelope kind 5: `{ int32 code, string message }`; the message can
  be a long server stack trace — log the code, show a short message.

## Map details: distribution modes

GameFeed's map names a map's distribution modes (id, name, type) but not the territories each lets a
player start on; the client's map preview (`SinglePlayer?PreviewMap=<id>`) reads them from
`GetMapDetails` (73: no auth block, params int32 map id; reply `warlight.shared.MapDetails`). Traced in
the browser on 2026-11-16 (#328): the preview makes that one call, and the CDN `.map` file it also loads
is drawing data with no mode names.

`MapDetails` reads its modes fourth (of fourteen fields, in read order): an int32-count dict of mode id →
`warlight.shared.DistributionMode` (bool present, then the mode). The mode is read by a byte tag:

- 0 → `NormalDistribution`: bool present + an int32-count list of int32 territory ids, then the base
  fields: a description string, the int32 mode id, the name string.
- 1 → `ScenarioDistribution`: bool present + a dict of uint16 slot → slot name, bool present + a dict of
  int32 territory id → uint16 slot, then the same base fields. Its territories are that dict's keys.

So a normal mode's bytes read: int32 mode id (the dict key), `01 00 01` (present, tag 0, present), int32
count, that many int32 territory ids, `00` (a null description), int32 mode id again, the name — as #328
read them by hand. The client's built-in modes (0 full, -1 random warlords, -2 random cities, -3 custom
scenario) are not in the dict.

`src/map-details.ts` decodes it with the bundle's own readers by type name (`MapDetails`,
`NormalDistribution`, `ScenarioDistribution`; field counts checked, and each mode's own id must equal its
key), and checks every id against the map's territories (one it lacks is dropped, with a warning).
`warapp_get_map` (view `full`, no bonus filter) and `warapp_locate_opponents` (a game whose settings say
`AutomaticTerritoryDistribution` "Automatic" with a `DistributionMode` of the map, and no pickable territories
kept: the mode's territories are its start candidates) ask only when a mode of the map has no territories yet,
at most once per map per process; the territories are kept with the map in the store
(`distributionModes[].territories`, `src/map-store.ts`) and age out with it (carried onto a fresh download
of the same map, they keep the stored copy's `storedAt`; a mode whose stored ids the fresh map does not all
have is not carried, and is read again). A failed read, a mode the
reply lists none for, or one whose every id is dropped, is unknown (`null`), never empty (an empty list is
never kept, and a stored one reads as not read yet). **Verified live 2026-11-16** (normal modes): through the bundle's
readers on a 761-territory map, all seven modes' counts matched the hand-read trace in #328 (79, 32, 24, 80,
12, 18, 63), mode 1's ids exactly, the three starts dealt to the account among them, no id dropped; and
`warapp_locate_opponents` took mode 1's territories less mine as every opponent's start candidates. The
scenario mode (`ScenarioDistribution`) is UNVERIFIED live.

## Chat

Everything below was read from the client bundle. **The chat-only `GameRefresh` read of public
messages is VERIFIED LIVE 2026-11-14** (the owner's play session, at main 5832977, check V4 in
`docs/PLAN-TEAMS.md`): in two games with public chat, `warapp_get_chat`'s web source matched GameFeed
`GetChat=true` message for message — the count, the time (to the second), the turn (field 9 absent
→ `null`, `0` → 0, a later turn as sent), the sender (field 1 is the in-game id: the GameFeed id
`fromId` maps it to, stripped of two digits each end, is GameFeed chat's `playerID`) and channel
public (`-1`); six games with no chat read a count of 0. **Still UNVERIFIED live:** team and
private channels (fields 2, 6 with a team, 7; a team message VERIFIED live 2026-11-19 through RetrieveChat, below), `mark_seen` and the cursor, `warapp_plan_turn`'s
`chat.unread`, `chatActivity` on a push, and sending (checks V2, V3 and V10).

- **Read (web client):** `GameRefresh` (39): auth, int32 gameId, bool chat, bool nonChat, the public
  and team "last seen" markers as decimal text (a client that has seen nothing sends `"-1"`; the
  client writes `"null"` for none), bool lobby (true while the game waits for players), then two
  optional int32→string dicts (game-group chat views; sent absent). `warapp_get_chat` asks for the
  chat only (`chat` true, `nonChat` false). Reply: bool present, then
  **`warlight.shared.GameDetailsAndChat`**, whose first field is the chat: an optional list of
  optional **`warlight.shared.GameMessage`** (then the game details `GameWL`, a dict, the players,
  the game groups — all optional, absent when `nonChat` is false). `src/chat.ts` reads both by
  type name through the interpreter and takes the message fields by read order:

  | # | Field | Read as |
  |---|---|---|
  | 0 | date | datetime |
  | 1 | sender | optional int32: the in-game player id; absent on a system line |
  | 2 | game group | optional int32: a game-group message (no channel of ours: `unknown`) |
  | 3 | (unknown) | optional int32 |
  | 4 | message id | string, parsed by the client as a long |
  | 5 | text | string |
  | 6 | channel | int32: `-1` public, else the team |
  | 7 | private counterpart | optional int32: the recipient's in-game id; set means a private message |
  | 8 | (unknown) | optional int32 |
  | 9 | turn | optional int32 |

  The client sorts a message into its tabs the same way: a private counterpart first, then a game
  group, then the channel. The bundle's registration of `GameMessage` has a line break right after
  its `=`, so the interpreter's registration scan allows whitespace there.
- **Read (GameFeed):** `GetChat=true` adds a `chat` list of `{ playerID, date, turn, message }`.
  `playerID` there is the **in-game id**, not the check-digit-wrapped id GameFeed uses for players.
  It names no channel or recipient, and whether it returns team or private messages is unknown: a
  message there is `unknown` unless it carries a channel or recipient field. `warapp_get_chat`
  uses it when GameRefresh cannot be read (no signed-in account readable, a refusal, a reply it
  does not understand), and beside it when GameRefresh returns fewer messages (#313: on one finished
  game ended by surrender GameRefresh returned none while GameFeed held the surrender line; why is not
  known — GameRefresh may not carry a finished game's or a surrender turn's messages): GameFeed's list
  stands in when the web read is empty, else its messages no web message matches (sender, time within a
  second) are added as `unknown` (the result's `source` stays `web`, flagged `filledFromGamefeed`, #321); `warapp_plan_turn` counts unread chat from it (the game read carries it).
- **Send:** `SendChat` (42): auth, int32 gameId, string text, int32 channel (`-1` = public,
  otherwise the sender's team: the client sends its own player's team), optional int32 private
  recipient (the client then sends channel `-1`; server error 201 is "cannot specify team in a
  private message"), optional int32 game-group id (a message to a game group: the client sends channel `-1` and no
  recipient), two marker strings (the last message seen on
  each channel, `-1` for none: war.app parses them as numbers, and null markers are refused with
  server error 1, `ParseLongSafe(null)`, seen live 2026-11-19), two optional "last seen"
  dicts. With `-1` markers a team-channel send was verified live on 2026-11-19: the message shows in
  the game's Team tab in the official app. The channel value (my team, read from GameFeed) is right.
  The same game's `GameRefresh` read, during territory picks, returned no messages at all, so that
  read missed it. Reply: bool present, then the updated message list straight after it (no second flag),
  each a present flag and a `GameMessage`. `warapp_send_chat` reads it back: `confirmed` when my
  newest message on that channel has the text sent, `unconfirmed` when it is another, `accepted`
  when the reply cannot be read. Server errors the client names: 36 rate-limited, 33 too long,
  88 game deleted, 333 game archived, 17 not in the game, 202 private messaging disabled. A send
  reaches other people, so it is always confirm-gated, and a refusal is never retried.
- **Marking chat read:** 43 RegisterChatView — see [Notifications and read marks](#notifications-and-read-marks).
- **Older messages (#363, #387): `RetrieveChat` (46) and `RetrievePrivateMessageHistory` (47).**
  GameRefresh sent `-1` markers — what the client itself sends on a first load: its markers are the highest id
  *shown* (`HighestPublicChatIDSeen` / `HighestTeamChatIDSeen`), `-1` until a tab has shown one — leaves out
  messages war.app counts as seen: live on 2026-11-19 an own team message was missing from it (count 0) and showed
  in the official app only after "Show older messages". That button sends RetrieveChat: int32 gameId, then per
  channel (public, team) the **lowest** message id the client has received, as decimal text, or
  `999900000000000000` (the client's initial 9999E14) when it has received none; the reply is a result flag and
  a list of optional `GameMessage`, as SendChat's. A private conversation's history button sends
  RetrievePrivateMessageHistory: int32 gameId, the lowest id received in that conversation (same convention),
  int32 counterpart. `warapp_get_chat` (and so `warapp_chat_inbox` and `warapp_mark_chat_read`) asks each once
  after GameRefresh: RetrieveChat with the oldest public and team ids GameRefresh returned, and, unless the game
  turns private messaging off, the private history per other human seat with an in-game id (at most 8, by id),
  merged by message id. A history read that fails or does not decode adds nothing and is named in `olderUnread`
  (`public`/`team`, `private`). VERIFIED live 2026-11-19 (direct transport) on the team game of #363: the team
  message GameRefresh left out came back on the team channel; the private history answered (no private message
  there to compare). **Private messages are still UNVERIFIED live (#387):** on 2026-11-19 five live free-for-alls
  were read the same way; four turn private messaging off (no history asked), and in the one that allows it every
  seat's history answered (`olderUnread` empty) and the read returned public messages only — so there was no
  private message on war.app to decode, or its diplomacy went elsewhere. The decode is from the bundle and the
  synthetic tests until a game with a private message is read. Whether one RetrieveChat page holds every older message is not known (the client asks again
  on each press): one page is read. A private message addressed to me carries `toMe: true`, and an inbox entry
  counts them in `toMe`.
- **Game groups (UNVERIFIED live).** A game group is a private conversation of several players in one game (the
  client's "Game Groups": "the creator of the group specifies which players are included"). `GameDetailsAndChat`'s
  last field (6, after the reactions dict) is an optional list of optional **`warlight.shared.GameGroup`**: int32
  colour, int32 creator (in-game id), int32 (the moderator; the creator on a new group), int32 gameId, int32 group id,
  string metadata (`{}` on a new group), string name, string members (a JSON array of in-game ids, the creator
  included). The client applies the list on every GameRefresh; which read carries it is not known (live 2026-11-30 a
  details-only read carried none), so `warapp_send_chat` asks the chat read first, then the details read.
  **`CreateGameGroup` (362):** auth, int32 gameId,
  string name (the client refuses an empty one), int32 colour (the client's default "Normal" is 13811880), then a
  present, counted list of the members' int32 in-game ids without the creator. Reply: a present flag, then one
  `GameMessage`, whose game-group field (2) is read as the new group's id. Errors the client words: 227 a member has
  blocked you; 751 `CannotCreateGameGroupForThisGame`, 752 `NotInGameGroup`, 753 `NotGameGroupModerator` and
  `GameGroupNotFound` are named in its error table. A message to the group is SendChat with its id (above). **Live
  2026-11-30:** a group created and sent to in one call was refused with 752, most likely because the id read from that
  reply was wrong; SendChat to the group's id as the chat read showed it (warapp_get_chat's `group`) then worked. So
  after creating, `warapp_send_chat` reads the chat GameRefresh (chat only) and takes the id from there — the newest
  group of the game with exactly those members and that name when the groups list is present, else the newest line in a
  group with no sender whose text names it (the creation line) — and uses the reply's id only when the chat shows
  neither. The client has no way to rename or delete a group (only Create 358, Leave 359, Add 360).
- **Group history (#697): `RetrieveGameGroupMessageHistory` (48)**, read from the client bundle's writer: int32 gameId,
  the lowest message id received in the group (decimal text; 9999E14 when none), int32 group id — the shape of 46. Reply
  as RetrieveChat's. Live 2026-12-01 a group message the client showed was missing from GameRefresh (no line carried a
  group), as seen messages are on the other channels, so `warapp_get_chat` asks this per group (see `src/tools/CLAUDE.md`).
  The client's own GameRefresh sends its group chat views (group id → highest id seen; only groups with one seen) in the
  second dict. This server's chat read sends it absent: a view is a "seen up to here" mark, like the public and team
  markers it sends as `-1`, and whether war.app then counts the group read is UNVERIFIED, so only `debug_reactions`
  (#1041, opt-in) sends one (per group the highest id read). Live 2026-12-11 a game whose chat was all in groups
  answered GameRefresh with no message at all (chat only and with the details): its group messages came only from
  the group histories, so never assume GameRefresh lists a group's messages.
- **Other chat methods** (not used): 359 LeaveGameGroup, 360 AddToGameGroup. Push 249
  `ChatRoomNewMessage` is the site's chat rooms, not a game's chat.
- **Push:** `GameUpdated` (251 in 246, 248 in 245, 246 in 244, 245 in 243, 241 in 242) carries, after the game id, two bools the client's handler logs as
  `chat=` and `nonChat=`. `src/push/socketio.ts` reads the first when present: a push with it set is
  chat activity (`warapp_wait_for_turn` reports `chatActivity: true` for the game, no text), and
  the game is re-read as for any push.

## Chat reactions and shared images

**Read from the client bundle (client `v6.09.0`, protocol 244, 2026-11-28, issue #634).** `SetReaction` is VERIFIED live
2026-12-11 (a thumbs-up added on a group message showed in the app; removing it, the reply read no reactions); reading
reactions back is not (below). Since 243
a `GameMessage` has 12 fields (the table above is 242's 10): the shared images (5) and the reactions (7) sit
either side of the text.

- **Shared images (`GameMessage` field 5):** an optional list of strings, each an image key. The client shows the
  image from `<base>sharedimage/<key>.jpg` (a `_t` before `.jpg` for the thumbnail), the base coming from a server
  setting the client receives, so this server reports the keys only (`images`, each through `untrustedText`: the
  sender chose them), never a URL. A message carries at most 10.
- **Reactions (`GameMessage` field 7):** an optional list of optional `warlight.shared.MessageReaction`, 3 fields:
  the reactor's id (int32; the client compares it with the signed-in account's id and builds a profile link from
  it — the in-game id), the reactor's name (string, their own words) and the kind
  (`EnumSerialization_ReactionType`, one byte: 0 thumbs up, 1 thumbs down, 2 heart, 3 laugh, 4 angry — the client's
  menu lists exactly those five; it draws any other value as angry, this server reports it as `unknown` with its
  code). A reactor can hold several kinds on one message.
- **`GameDetailsAndChat`** (7 fields in 243/244): the messages, the game, a string the client parses as a number
  (the reactions version: it keeps the highest it has seen and sends it back as GameRefresh's last value), my mod data,
  a list, **a dict of message id (decimal text) → that message's reactions**, then the game groups. The client shows a
  message's reactions from that dict when it holds the message's id, else from the message's own field; this server
  applies the dict to the messages the history reads return too. Live 2026-12-11 (#1041, the `debug_reactions` read): a
  reaction set on a group message came back in no read this server then asked — GameRefresh, chat only or with the
  details, carried no dict, and the group's history no field 7 and nothing after its list. Those GameRefresh reads sent
  the reactions version and the group views absent, where the client always sends its version and the groups it shows
  (read from the bundle's GameRefresh caller and writer). So the chat read now sends the version 0 (a fresh client's;
  a server error answering it is asked again without it, while a reply that does not decode falls back to GameFeed as
  any such reply does); the group views it does not send (above). That the version alone brings the dict is UNVERIFIED
  live: `debug_reactions` reports the version alone and with the group views, so one live read settles which is needed
  and whether a view marks the group read. A reaction list or dict in another shape leaves
  that message's reactions out (`reactionsUnread`), never the chat.
- **`SetReaction` (293)**, `POST /Services?m=SetReaction&js=1`. After the auth block: the target
  (`EnumSerialization_ReactionTarget`, one byte: the game chat sends 0, a chat room 1, a forum post 2), the target id
  as a string (the message id as decimal text; the client writes `"null"` for none), an int32 (0 from the game chat;
  a forum post sends its thread there), the kind (one byte), and a bool (true adds that reaction of mine, false
  removes it). Reply: a present flag, then the message's reactions after the change (a list of optional
  `MessageReaction`). VERIFIED live 2026-12-11 for add and remove of all five kinds; one player held laugh and angry
  on one message at once, and removing one left the other. The client words error 639 as "You can't react while you're timed out." and 773, 774, 17,
  333, 5, 421, 430, 425, 443, 424 and 428 as "You can't react to this message."
- **How this server uses them:** `warapp_get_chat` and `warapp_chat_inbox` show `images` and `reactions` per message
  (`type`, `from` delimited, `fromId` the GameFeed id when the reactor is in the game, `mine`).
  `warapp_react_to_message` (confirm-gated) sends 287 for one message found in the web chat read, refuses a
  reaction already set or one to remove that a read showing the message's reactions lacks, and reads the effect from the reply (`confirmed` when it shows
  mine as asked, `unconfirmed` when not, `accepted` when unreadable, `unknown` without an answer, never resent).
- **Sending an image is not built.** `UploadSharedImage` (130): after the auth block an optional byte array (int32
  length, then the bytes) and an optional int32, written into a 9 MB request buffer (other calls start at 512 bytes); the reply is the image key,
  which then goes in SendChat's last list. This server's upload path (`warapp_upload_slots`) is hosted only and
  mints a slot for one thing, a state bundle that `warapp_import_state` reads back and deletes; an image would need a
  second slot kind, a check of what war.app accepts (the format the client sends is not read here), and a
  multi-megabyte body relayed through the browser bridge, none of it verifiable offline. It is left out.

## Notifications and read marks

**Read from the client bundle (cached client `v6.07.0.1`, 2026-11-16, issue #311); UNVERIFIED live.**
Nothing here has been sent to war.app yet. Each method goes through `WarappRpc` like every other one,
with the auth block first; field orders are the client writers' and readers' read order.

### In-app notifications (the client's "In App Notifications" screen)

- **List: `GetInAppNotifications` (331)**, `POST /Services?m=GetInAppNotifications&js=1`. After the auth
  block:
  1. `int32` start index — the paging offset (the first page is 0);
  2. `int32` page size — the client always sends 30.

  Reply: a present flag, then **`warlight.shared.GetInAppNotificationsReturn`**:
  1. an optional list (present flag, int32 count) of optional **`warlight.shared.InAppNotification`**
     (each a present flag, then the record);
  2. `int32` the total number of notifications (the client's pager uses it with the page size).

  `InAppNotification`, 7 fields in read order (0-based):

  | # | Field | Read as |
  |---|---|---|
  | 0 | sent | datetime (the screen shows it as "Sent …") |
  | 1 | data | string: a JSON object the client parses for the detail view — `Body`, a `Url` with `UrlText`, or `Urls` (each `Url`, `Label`, `Color`, `Icon`), and sometimes a `NotificationQuestion` (a group invite or a poll) |
  | 2 | id | string the client parses as a number (a long; the client holds it as a double) — the id the delete and acknowledge calls send back |
  | 3 | (unknown) | int32 — the client never reads it |
  | 4 | (unknown) | string — the client never reads it |
  | 5 | title | string: the one line the list shows per notification |
  | 6 | unread | bool: the list highlights the row while it is set |

  The client orders the page by the sent date. The `data` JSON is third-party-shaped
  text: anything a tool shows from it must go through `untrustedText`/`untrustedBody`, and a
  `NotificationQuestion` answer (method 335, `NotificationQuestionResponse`) or a group join is out of scope.
- **Mark read: `AcknowledgeInAppNotifications` (333)**, `POST /Services?m=AcknowledgeInAppNotifications&js=1`.
  After the auth block: an optional list — present flag, `int32` count, then each id as a string
  (present flag + decimal text; the client writes `"null"` for none). The client sends it when a
  notification whose unread flag is set is opened, with a one-element list. **No result payload**,
  so success can only be read back from a later `GetInAppNotifications` (the unread flag cleared).
  The client throws on any error.
- **Delete: `DeleteInAppNotification` (332)**, `POST /Services?m=DeleteInAppNotification&js=1`. After
  the auth block: one string, the id as decimal text. **No result payload.** The client treats
  server error **699** `InAppNotificationKeyNotFound` as already deleted and throws on any other.
  Deleting is not marking read: marking read needs only 319.
- **How this server uses them (#311, VERIFIED live 2026-11-16, direct transport):** `warapp_get_notifications` sends 317 (start index, 30)
  and decodes the reply by type name (`src/notifications.ts`: the record must have its 7 fields; the interpreter
  hands the id back as the decimal text it parsed). It reports ids, the sent time and the unread flag, a `gameId`
  taken from a war.app link (`Url`, else the first of `Urls`, with `GameID=`) in the data JSON, and a kind:
  `game-ended` only when the title has the client's own wording, `Game "<name>" has ended. You can now view its
  history` (from an owner's screenshot, 2026-11-16; matched on that structure, anchored at `Game "` and
  `" has ended.`), else `other`. Field 4, a string the client never reads, is unverified free text: it is neither
  reported nor used to classify. The title and the body are never passed on. `warapp_dismiss_notification` sends
  319 with the unread ids the list holds and reads the effect back by listing again (at most 5 pages): an id read
  back read, or seen gone (the pages cover the whole list, or reach past where it stood by as many as the list
  grew), confirms it; an id not found otherwise is "not seen in the pages read", `unconfirmed`.
  `warapp_delete_notification` sends 318 once per listed id, in order, never retried: 699 counts as already gone,
  any other refusal stops the rest (an error when nothing was deleted yet), no answer stops too (`unknown`, not
  read back). It reads the effect back by the same listing: deleted once seen gone, else `unconfirmed`.
- **The unread badge** comes with every reply: `warlight.shared.MessageExtrasDown`'s last optional
  field is **`warlight.shared.UnreadMailCheckResults`** — `bool`, `datetime`, `bool` (`src/protocol/codec.ts`
  already decodes it as `unreadMail`). The datetime is what the next request echoes as
  `MessageExtrasUp`'s last-notification time (`kFa`). The client keeps both bools (which one is mail and
  which is notifications is not named in the bundle) and, when it opens the notifications screen,
  clears both locally if either is set; that clearing sends nothing.

### Territory and bonus links in chat

**Territory and bonus links VERIFIED live** (owner, 2026-11-23): territory links by a sent message read back through
GameRefresh; bonus links by a private message carrying `<a t=1>` and `<a b=1>`, confirmed sent through
`warapp_send_chat` and read back through GameRefresh as `links` [territory 1, bonus 1] with the text rendered by name.

- The editor shows a link as `<span class="ujsChatLink" contenteditable="false" data-link="t_<id>">Name</span>`
  (`b_<id>` for a bonus; `data-link` must match `^[tb]_[0-9]+$` when pasted HTML is rebuilt). The client inserts
  one when a territory or bonus is clicked with the link button down (`ChatTab`: `"t_" + id` with the territory's
  name, `"b_" + bonus.id` with the bonus's name).
- Serializing the editor (`TMP_InputField`'s walk of the contenteditable) writes a link span as
  `<a t_<id>>Name</a>`. Before posting, `ChatTab`'s send rewrites every `<a X>…</a>` whose `X` splits on `_` into two
  parts to `<a X0=X1>` and **drops the name and `</a>`**. The SendChat text therefore carries only the bare token:
  `<a t=<territoryId>>` or `<a b=<bonusId>>`, inline with the rest of the text.
- Receiving (`warlight.shared.vm.ChatChunk`'s parser): at each `<a `, `t=` or `b=` must follow, then the id runs to
  the next `>`, 1 to 10 characters (parsed as an integer) — a `ChatChunkTerritory` / `ChatChunkBonus`; anything
  else stays text. `ChatMessage` renders a territory chunk as the map's territory name (a link that centres the
  map on it), `(???)` when the map lacks the id.
- This server: `src/chat-links.ts`. `warapp_send_chat` turns `[[t:<id or name>]]` / `[[b:<id or name>]]` (and,
  by default since #995, every whole-word territory and bonus name) into the token; `warapp_get_chat` /
  `warapp_chat_inbox` decode `<a ([tb])=(\d{1,10})>` into the name and `links: [{kind, id, name}]`, keeping the raw
  token for an id the map lacks.

### Marking a game's chat read

- **`RegisterChatView` (43)**, `POST /Services?m=RegisterChatView&js=1`. After the auth block:
  1. `int32` game id;
  2. string — the **public** mark: the highest public message id seen, as decimal text (present
     flag + text);
  3. string — the **team** mark, the same for the team channel;
  4. an optional dict (present flag, `int32` count, then `int32` key, string value…): per private
     conversation, the counterpart's in-game id → the highest private message id seen;
  5. an optional dict, the same per game group: game-group id → the highest message id seen.

  **No result payload.** A mark is a `GameMessage` message id (field 4 of [Chat](#chat)'s table).
  The client keeps, per channel, the highest id it has received and the highest it has shown while
  that tab was open (its `HighestPublicChatIDSeen` / `HighestTeamChatIDSeen`), and sends 43 whenever a
  shown mark passes the one it last registered — only while the account is a player in the game.
  When it marks only a private conversation or a game group it sends `-1` for both channel marks,
  which suggests `-1` leaves a channel's mark alone (UNVERIFIED). These are the same markers
  `GameRefresh` (39) takes as its "last seen" strings. So marking a channel read is: read the chat,
  take the newest message id on that channel, send it as that channel's mark (others `-1` or
  absent), then read back.
- **Where the read state shows: `GetMyGames` (50)**, per game in `warlight.shared.GameInfo` (28 fields since protocol 246,
  0-based read positions, the same numbering as `src/my-games.ts`), four bools the dashboard prints as
  "Unread … messages":

  | # | Flag |
  |---|---|
  | 9 | unread group (game-group) messages |
  | 18 | unread private messages |
  | 19 | unread public chat messages |
  | 24 | unread team chat messages |

  The open-games payload carries the same record, and a `GameInfo` the client builds for itself
  sets all four false. They are the read-back for `RegisterChatView`: after a mark, the game's
  flag for that channel should read false (UNVERIFIED live). `MyGamesFilterType` 5
  (`YourTurnOrPendingChat`) and 7 (`ActiveGameOrPendingChat`) presumably filter on the same state.
- **How this server uses them (#311, VERIFIED live 2026-11-16, direct transport):** `warapp_mark_chat_read` (confirm-gated) sends 43
  (`writeRegisterChatViewParams`, golden-pinned) for one game, only from a web read (GameFeed gives no message ids)
  with the signed-in account known: per channel marked, the
  highest message id among the messages read, mine included (`chatViewMarks`); a private conversation is keyed by
  its counterpart (the recipient of a message I sent, else its sender — field 7 of `GameMessage` is the
  recipient); a game group (this server's `unknown` channel from the web read) by its group id; a channel not
  marked goes as `-1`, an empty dict as absent. The effect is read back from `GetMyGames` (the four flags above,
  `RawMyGame.unreadChat`): `read` (`confirmed`) when every marked channel's flag is clear, else `unconfirmed`; no
  answer is `unknown` and is never resent; a refusal is an error (nothing changed). It refuses a game its list
  already shows read. It reaches no other player and posts nothing. **Limit (#313):** when GameRefresh answers with
  no message while GameFeed's chat holds some (seen on a finished game ended by surrender), there is no message id
  to send — GameFeed's messages carry none — so the tool refuses, saying the web read returned no messages and how
  many GameFeed holds; a retry from a fresh tab reads the same. Whether war.app's own client can clear such a
  game's unread flags is unknown. `mark_seen: true` on `warapp_get_chat` and
  `warapp_chat_inbox` marks only this machine's cursor and sends nothing to war.app. The inbox lists a finished game
  when one of its flags is set, or when its flags do not read as booleans (a misread position must not hide its
  chat; the answer's `finishedUnflagged` counts those, read unjudged).

## Private mail

**Read from the 6.09 client bundle (protocol 244, 2026-11-28, issue #629); UNVERIFIED live.** War.app's mail is its
"Discussions" of type `PrivateDiscussion` (`warlight.shared.discussions.DiscussionType` 1). Every call takes the auth
block first; player ids are in-game ids (the id space of the client's own account id, a GameFeed id less its check
digits), thread ids war.app's discussion ids. Field orders below are the readers' read orders (0-based).

- **Requests** (writers as read; golden-pinned in `tests/protocol/mail-methods.test.ts`):
  - `CreatePrivateDiscussion` (195): string subject; a present flag and an int32-counted list of the recipients' int32
    ids; string body; an optional list of shared-image strings (sent absent); bool, new in 6.09: the thread's players may
    add others. The reply is one int32 with no present flag, which the client reads as the result.
  - `AddPlayersToPrivateDiscussion` (196, new in 244): int32 thread id, then a present, counted list of int32 ids.
    No result. The client refuses it locally unless the thread allows additions and has fewer than 21 players.
  - `DeletePrivateDiscussion` (197): int32 thread id, then a bool: true is the client's "Yes, I want to see replies"
    (a later reply restores the thread to the inbox), false "permanently remove me from this discussion". No result.
  - `MarkPrivateDiscussionUnread` (198, new in 245): int32 thread id. No result. The client offers "Mark as Unread" on
    private mail to a player in the thread who has not deleted it, then closes the thread.
  - `SearchPrivateDiscussions` (199): one int32, the other player's id (the client's "Search Private Mail"). Reply: a
    present flag, an int32 count, then each a present flag and a `DiscussionInfo`.
  - `CreatePost` (201): int32 thread id, string text, an optional list of image strings. No result. The client offers
    it only on a thread that is not locked and whose last post is under 30 days old.
  - `GetDiscussion` (203): int32 thread id, int32 first post, int32 count, bool. The thread view sends (id, start, 20,
    false); the add-players screen, which reads only the players and settings, sends (id, 0, 1, true).
  - `GetPrivateMessages` (207) has no request writer in the web client, so its parameters are unknown: not sent. The
    web client has no inbox screen of its own.
- **Replies:**
  - `DiscussionForClient`, 8 fields: 0 the `Discussion`; 1 an optional int; 2 an optional `PublicForum` (absent for
    mail); 3 an optional dict of player id → optional `PlayerInfo2` (the names the posts are shown with); 4 a string;
    5–7 optional ints.
  - `Discussion`, 25 fields: 0 optional bool, allow additions (6.09); 2 the author's id; 3 created; 11 the thread id;
    13 locked; 15 the last post's time; 16 the post count; 17 an optional list of optional `DiscussionPost` (the page
    asked for); 18 an optional list of the players' ids; 20 the subject; 21 the `DiscussionType`; the rest optional ids,
    dates and lists this server does not read.
  - `DiscussionPost`, 12 fields: 0 an optional list of ids (a "… added … to this thread" post: the players it
    added); 2 the poster's id; 3 posted; 4 optional edited time; 5 the rendered text; 6 the post id; 7 the optional shared images'
    keys (as a chat message's, below; shown as `images`. read VERIFIED live on forum posts 2026-12-16, not
    on mail. In mail the client hides a non-member's pictures until asked); 8 optional reactions; 9 the text; 10 its visibility; 11 an optional dict of votes.
  - `DiscussionInfo`, 18 fields: 0 the author's id; 1 optional `PlayerInfo2`; 2 created; 4 the thread id; 8 locked;
    9 the last poster's id; 10 optional `PlayerInfo2`; 11 the last post's time; 13 the post count; 14 the subject.
  - `PlayerInfo2`, 8 fields: two optional nested records (never read here), a bool, an int, 4 the name, three ints.
    Only the name is read.
- **The unread signal:** `MessageExtrasDown`'s `UnreadMailCheckResults` (bool, datetime, bool; see Notifications). The
  client copies both bools and clears both when its notifications screen opens; which is mail is not named. Mail
  also arrives as an in-app notification ("Someone sent you War.app mail", the `NewMail` setting); its link is
  expected to be the client's mail link, `Discussion/?ID=<thread>` (UNVERIFIED: none seen).
- **Refusals the client names:** 33 too long, 421 locked, 424 not in the thread, 426 yourself, 427 more than 21
  players, 428 not found, 431 a blocklister, 642 level too low for mail, 777 already in the thread, 778 additions
  not allowed.
- **How this server uses them:** `warapp_mail_inbox` (one notifications page, plus 199 with a player),
  `warapp_get_mail_thread` (203, the newest page), and the confirm-gated `warapp_reply_mail` (201),
  `warapp_create_mail` (195), `warapp_add_mail_players` (196) and `warapp_delete_mail` (197), each read back with 203,
  and `warapp_mark_mail_unread` (198), never read back: reading a thread may mark it read again.

## Forums

**Read from the 6.09 client bundle (protocol 244, 2026-11-28, issue #640); UNVERIFIED live.** A forum thread is a
Discussion like a mail thread, of `DiscussionType` 0 (public forum), 3 (clan forum) or 5 (group forum): it is read
with `GetDiscussion` (203) and replied to with `CreatePost` (201), as in [Private mail](#private-mail). Every call takes
the auth block first (the thread lists send it when signed in, absent otherwise). Field orders are 0-based read orders.

- **Requests** (writers as read; golden-pinned in `tests/protocol/forum-methods.test.ts`):
  - `GetForums` (193): nothing after the auth block. Reply: a present flag, an int32-counted list (-1 none), each a
    present flag and a `PublicForum`.
  - `GetForumThreads` (204): an optional int32 forum id (a present flag, then the id; absent is the client's "All
    Forums"), int32 first thread, int32 count — the client always sends 50 and pages by 50.
  - `SearchForum` (206): the optional forum id as above, the string search text, int32 first thread, int32 count (50).
  - `GetGroupForumThreads` (360): int32 group id, int32 first thread, int32 count (50).
  - `CreateForumThread` (194): int32 forum id, string subject, string body, an optional list of image strings (sent
    absent). The reply is one int32, the new thread id, read like CreatePrivateDiscussion's.
  - `ForumVote` (209): int32 thread id, int32 post id, then the vote, an int32 `DiscussionVote`. The post's up button
    sends 1 (0 when it is already the vote), the down button 2 (0 likewise). No result.
  - `WatchForumThread` (334): int32 thread id, bool (the thread's Watch toggle). No result.
- **Replies:**
  - `PublicForum`, 8 fields: 0 a string; 1 an optional int, the permission posting needs (0 a high enough level, 1
    ladder play, by the client's own refusal text); 2–5 strings the client does not show; 6 the forum id; 7 the name.
    Only 1, 6 and 7 are read.
  - `DiscussionInfos`, 2 fields: 0 an optional list of optional `DiscussionInfo`, 1 the int32 total (the pager's).
  - `DiscussionInfo` (see Private mail) adds, for forums: 3 a `DiscussionVote`; 5 an optional feature-request status;
    6 the forum id; 7 a bool; 12 the feature-request vote count; 15 a bool, the row's unread highlight; 16 the
    `DiscussionVisibility` (2: the client hides the thread "due to downvotes"); 17 an optional int (my feature-request
    votes).
  - In `DiscussionForClient`, field 2 is the thread's `PublicForum` and field 4 the watchers, a JSON list of player
    ids that the client searches for my id (no text: nobody). In `Discussion`, field 9 is the optional forum id.
  - `DiscussionPost` field 11 is a dict of player id → `DiscussionVote`.
- **The client's rules:** the vote buttons and Reply show on a thread that is not locked, of type 0, 3 or 5, whose
  last post is under 30 days old — except the Feature Requests forum (12), which never ages. Watching shows for the
  same types.
- **Refusals the client names:** 33 too long, 152 forum not found ("Sorry, that forum has been deleted"), 153 thread
  not found, 154 post not found, 424 a private discussion you are not part of, 425 not allowed to post to this forum,
  430 too old to bump.
- **Left out:** clan forums (233 GetClanForumThreads, 234 CreateClanForumThread), group-forum threads
  (359 CreateGroupForumThread), editing a post (202 EditPost) and the Feature Requests votes (210 FQVote, 206
  GetFQVotes). A group id has no reader here yet (GetMyGroups 351 is not sent): `group_id` is the id war.app's group
  pages show.
- **How this server uses them:** `warapp_list_forums` (193), `warapp_forum_threads` (204, 206 with a query, 360 with a
  group), `warapp_get_forum_thread` (203), and the confirm-gated `warapp_create_forum_thread` (194),
  `warapp_reply_forum_thread` (201), `warapp_vote_forum_post` (209) and `warapp_watch_forum_thread` (334), each read
  back with 203.

## Open games

**The list is a page payload, not a `/Services` call** (verified live 2026-11-12). A signed-in
`GET https://war.app/MultiPlayer/OpenGames` — the direct transport's cookie or the bridge's page
fetch, so no browser is needed once a session is linked — returns HTML holding
`<script type="text/plain" id="AllOpenGamesData">…</script>`: the payload as **uppercase hex**
(~68 KB for ~75 games). The client hex-decodes it into a reader and reads an **int32 count**, then
that many **`warlight.shared.GameInfo`** records, each with the bundle's registered reader for that
type (no present flag before each record). `src/open-games.ts` does the same through the
interpreter (`ClassReader.readClass`). `GetOpenGames` (10) exists in the method table but the web
client never calls it.

`GameInfo` fields are minified, so they are identified by read order and checked by type, never by
name: random-teams size, entry fee and prize (coins), boot time (a float64 TimeSpan in ms), game id,
map id, the mega-game player cap, name, the open seats, the players
(`warlight.shared.GameInfoPlayer`: an optional `GameColor` first, the in-game player id 7th, the
player state 8th and the team 9th), a real-time flag, and a
`warlight.shared.GameInfoSettings` record (distribution — custom scenario included — commanders,
commerce, kill rates, local deployments, luck, wastelands, army cap, ranked, the move order, and a
settings string whose fields carry the card ids and a mods marker). The move order is the 17th field
(a `MoveOrderEnum` byte: 0 Random, 1 Cycle, 2 NoLuckCycle — read from the bundle, where the record is
built from the game settings' move order, not verified live, #132); `NoLuckCycle` is listed as a
speed first turn in `rules` and `plannerGaps`. The record carries no fog level and no neutral
sizes: `warapp_join_game` reads those from the lobby's GameFeed settings for its screen. The plan expected the open seats as
`warlight.shared.GameOpenSeat` records; inside `GameInfo` they read as a plain int32 list with one
**team per open seat** (`-1` = no team), and that team is what a join sends. With open seats on several
teams the client asks which team to join and sends the chosen one in the same int32 (`warapp_join_game`'s
`team`, C4 of docs/PLAN-TEAMS.md: read from the bundle 2026-11-15, UNVERIFIED live). `GameInfoPlayer`'s 5th
field is the client's IsAI (the record is built from `GamePlayer.get_IsAI` there; read from the bundle, not
verified live): the join preview names each seat on the chosen team `human` or `ai`. Anything the reader
cannot place is omitted, never guessed. Each `GameInfo`, `GameInfoPlayer` and `GameInfoSettings`
must have exactly the client's field count (27, 10 and 24, read from the bundle 2026-11-14; GetMyGames
checks the same counts): a field inserted or dropped would shift every position, so it fails with a
typed `OpenGamesFormatError` (`MyGamesFormatError` for GetMyGames), never a silently wrong list (#133).
A record whose positions do not hold their types is skipped and a payload that stops decoding keeps
what was read. A missing tag or bad hex is an empty list with a note.

**Team games** (verified from the bundle; the live "…-Teams V4" lobby that read as no-team is not
yet explained). The client's own "Team Game" test, the one behind its settings icon, uses exactly
these signals of `GameInfo`: the random-teams size (second field) or, since protocol 246, the number of random teams
(first field: "N random teams", which the client offers instead of a size) above zero, **any** player record
carrying a team other than `-1` (whatever its state — declined and removed players count), or any
open seat carrying one. There is no other team field: neither `GameInfo` nor `GameInfoSettings`
has a teams-per-game or team-size field besides those two. A random-teams lobby's seats
carry `-1` until the game starts, so the random-teams size or number is what marks it. `src/open-games.ts`
applies the same test (it used to skip declined players' teams).

**Already joined.** `warapp_list_open_games` marks `joined: true` on a lobby where the signed-in
account (its invite token, minus the check digits — as every live tool finds "me") holds a seat
(a player record with its in-game id that is not invited, declined or removed — the one test in
`src/player-states.ts`, shared with the join read-back and the game profile); `warapp_join_game`
refuses such a lobby up front. A seat kept for an invited player is no player yet but counts in the
lobby's `seats`.

The page hides games the account fails the prerequisites for and says so in its text
("N games are being hidden due to prerequisites"); that count is reported when present.

**Joining is `AcceptOpenSeat` (61)**, `POST /Services?m=AcceptOpenSeat&js=1` through `WarappRpc`
like every other method. Parameters after the auth block, in the client writer's order:

1. `int32` game id;
2. the colour: a present flag, then a `warlight.shared.GameColor` record — **required**: sent
   absent, war.app refuses the join with server error 1, `AssertFailedException: color is null`
   (**verified live**, 2026-11-12). The record is a single `int32` colour index (the writer writes one
   `int32`; the 436-colour range, 0–435, comes from the bundle's colour-count getter); 0–23 are the standard colours, the rest need an unlock;
3. `int32` team — the open seat's team from the `GameInfo` record (`-1` in a no-team game);
4. an optional `int32` start slot (present flag + value) — sent **absent**; custom-scenario games
   need one, so they are refused;
5. a `bool` the client sets when one of the game's mods hooks the join — sent `false`, so mod
   games are refused.

The reply is `warlight.shared.AcceptOpenSeatReturn`: a present flag, a "vacation ended" bool and an
optional `int32` game id (what war.app means by that id is unverified). The reply is not proof of
the join: `warapp_join_game` reports `joined` only when GameFeed (or `GetMyGames`) then lists the
account in the game. Error codes the client handles on a join, with its wording: **254** your slot
was assigned to someone else by the game creator, **473** not enough coins, **750** the slot you
joined is no longer available (these three are in the RPC error table); also 4 already begun,
7 removed by the host, 15 full, 120 seat no longer available, 227 on the creator's block list,
239 prerequisites not met, and **121** already in the game (the client treats it as joined).
The encoder is pinned by a golden test built from synthetic ids. The client also handles 8, 75 and
390 ("That color is not available. Please pick a different color"), and 88 (the game was deleted).
Error 1 with "color is null" is named as a missing colour.

**Which colour** (verified from the bundle). Before joining, the web client resolves a colour: the
account's **preferred** colour if no player record in the lobby has it, else its **secondary**
colour on the same condition, else it asks the player to pick from the colours still free (the
standard colours 0–23 that no lobby player holds, plus unlocked ones). `warapp_join_game` does the
same without the prompt: preferred, else secondary, else the lowest standard colour no lobby
player holds — or the `color` index the caller passes (refused when a lobby player holds it). The
lobby players' colours are the `GameColor` of each `GameInfoPlayer` in the open-games payload.

**Where the account's colours come from** (verified from the bundle; not yet seen in a live
page). Every page that runs the client starts it with its startup parameters,
`warlight.shared.InitParameters`, passed to the client's init function as one string of two
characters per byte: each character minus 62 (`>`) is a nibble, the first carrying the byte's
even bits (0, 2, 4, 6) and the second its odd bits (1, 3, 5, 7). Among the parameters is the
signed-in `warlight.shared.Player` record, whose two `GameColor` fields are the colours: the 19th
field in read order is the **secondary** colour, the 33rd the **preferred** (each optional). The
parameters also carry the session's auth string, so only those two fields are read out.
`src/join-color.ts` scans the OpenGames page (already fetched for the list) for runs of that
alphabet, decodes them with the bundle's InitParameters reader, and falls back to a free standard
colour when none reads (the client, or the page, changed). The same Player record is what the
client's `SignIn` (66) refresh returns; that method is not used.

## Surrender

**Verified live 2026-11-12 (issue #30).** Surrendering — and taking back a pending surrender — is
`Surrender` (67), `POST /Services?m=Surrender&js=1` through `WarappRpc` like every other method.
Parameters after the auth block, in the client writer's order:

1. `int32` game id;
2. `bool` surrender — `true` surrenders, `false` takes back a pending surrender;
3. the per-method trailing `bool`, the same "ends vacation" flag `AcceptOpenSeat` sends — sent
   `false`.

There is **no result payload** on success, so the reply proves nothing about the account's state:
`warapp_surrender` re-reads GameFeed afterwards and reports what the feed shows (surrendered,
pending, still playing after an undo — GameFeed has no pending-surrender state, so a take-back is never confirmed — or unchanged). A transport failure after the send is reported as unknown — the
surrender may already have gone through — and is never retried. Error codes, with the client's
meaning: **4** the game is over; **7** and **230** you are no longer in the game.

**In a game of more than two players a surrender is not immediate.** It waits for the others to
accept it (the client marks it as pending; accepting is `AcceptSurrender`, 68: see [Accepting a surrender](#accepting-a-surrender)): the player stays
`Playing` in GameFeed until then, so the tool reports `pending`, not surrendered, and a pending
surrender is what `surrender = false` takes back. With two players a surrender ends the game at once
(GameFeed shows `SurrenderAccepted`), so there is nothing to take back. The encoder is pinned by a
golden test built from synthetic ids.

## Accepting a surrender

**Read from the client bundle, UNVERIFIED live (#317).** Where a pending surrender lives, how the
client decides that my acceptance is owed, and how it sends one. Nothing here has been checked
against a live game yet.

**Where a pending surrender is represented.** Only in the game details: `warlight.shared.GameWL`
(the second field of GameRefresh's `GameDetailsAndChat` reply, and the whole reply of
`GetGameDetails`, 38). Its eighth field, in read order (index 7), is the players: an optional dict
of int32 → `warlight.shared.GamePlayer`. A `GamePlayer` record has 36 fields; the ones that matter
here, by read-order index:

| Index | Type | Meaning (the client's own names) |
|---|---|---|
| 0 | optional int32 | the AI id; present means the seat is an AI (`IsAI`) |
| 14 | bool | `HumanTurnedIntoAI` |
| 20 | optional int32 | the in-game player id (`ID`; when absent, the AI id stands in) |
| 21 | optional dict int32 → date | `PlayersAcceptedMySurrender`: the in-game ids that accepted this player's surrender, each with the time it did |
| 28 | GamePlayerState | the seat's state (2 `Playing`, 7 `SurrenderAccepted`, …) |
| 29 | bool | `Surrendered`: the player has asked to surrender and it is still pending |
| 30 | int32 | the team |

Neither `GetMyGames`' `GameInfoPlayer` nor `GetLatestGameInfo`'s `LatestGameInfo` carries any
surrender field, and GameFeed keeps the player `Playing` with no pending state, so the game details
are the only source. (In the client's writer `GetGameDetails` sends no auth block, just the int32
game id; this server does not call it — GameRefresh, already used for chat, carries the same record.)

**How this server reads it (#317).** GameRefresh with `chat = false`, `nonChat = true` (one request per
game; the chat is not asked). `GameWL` has 14 fields in read order. The client's `GamePlayer` reader, when
called inside a game, first sets a link back to the game being built, so the decoded record carries that
game as an extra first value: it is dropped before the 36 fields are counted. Any count or type that does
not match reads as unknown (`null` in the tools), never as "no surrender pending". Checked offline only: a
synthetic frame in this layout decodes through the cached real bundle's readers; no live reply has been
read. `warapp_wait_for_turn` reads it at every check; once one read fails in a wait (a frozen tab times
out every bridged POST) it is not asked again in that wait.

**When my acceptance is owed.** The client asks whether to accept that player's surrender when all of
these hold: the game is not `InstantSurrender`; my seat is `Playing` and not turned into an AI; the
other player's seat is `Playing` with `Surrendered` set; and my in-game id is not in that player's
`PlayersAcceptedMySurrender`. (Dismissing that question is remembered in the browser only, per game and
player.) Each such player also gets an accept button, which becomes a take-back button once my id is in
the dict; the client asks for confirmation either way.

**When the server grants it.** The pending surrender goes through once every other seat that is
`Playing` and neither an AI nor a human turned into an AI has accepted it (with `InstantSurrender`
it goes through at once). The seat then becomes `SurrenderAccepted` (7) — or, when the game's
`SurrenderedPlayersTurnIntoAIs` is on and the player is not already an AI, it is handed to an AI.

**The send.** `AcceptSurrender` (68), `POST /Services?m=AcceptSurrender&js=1` through `WarappRpc`.
Parameters after the auth block, in the client writer's order:

1. `int32` game id;
2. `int32` the in-game id of the player whose surrender is accepted;
3. `bool` accept — `true` accepts, `false` takes back an acceptance (the take-back button);
4. the per-method `bool` the client sets when one of the game's mods hooks this method — sent
   `false`.

There is **no result payload** on success: the outcome must be read back from the game details
(my id in the dict, or the seat no longer `Playing`), never from the reply. Error codes, by what
each means (our wording): **4** the game has ended; **186** (`CannotAcceptSurrenderOfPlayerNotSurrendered`)
that player has withdrawn its surrender; **7** one of the two seats has left the game; **230** my own
seat is no longer taking part. The encoder (`writeAcceptSurrenderParams`) is pinned by a golden
test built from synthetic ids.

**How this server sends it (#317).** `warapp_accept_surrender`, confirm-gated, sends accept = `true` only
(it never takes an acceptance back). Before sending it reads the game details and refuses unless that
player's surrender is pending and my acceptance is owed by the test above. After sending it reads GameFeed
(the seat `SurrenderAccepted`, handed to an AI, or the game over: `accepted`) and the game details again (my
id in `PlayersAcceptedMySurrender` with the surrender still pending: `pending`, others still owe theirs);
anything else is `unconfirmed`, and no answer is `unknown`. Nothing is resent.

## Team surrender, votes to end, boots

**Read from the client bundle (protocol 244), UNVERIFIED live (#630, #631, #632).** Nothing here has been
checked against a live game yet; the encoders are pinned by golden tests built from synthetic ids.

**Where the votes are.** Only in the game details (`GameWL`, as for a pending surrender above):

| Where | Type | Meaning (the client's own use) |
|---|---|---|
| `GamePlayer` index 30 | int32 | the team (-1: none) |
| `GamePlayer` index 31 | int32 | the team-surrender vote: 0 none, 1 proposed (the proposer), 2 yes, 3 no (new in 243) |
| `GameWL` index 13 (last) | optional dict int32 → date | the votes to end the game: the in-game ids that voted, each with the time it did |

The client offers a team surrender when the player's team (same team, seats `Playing`, neither an AI nor
turned into one) has two or more seats including theirs. A proposal is open while one seat's vote is 1;
"voted yes so far" is the seats at 1 or 2; one vote of 3 ends it ("voted no ... your team is staying in").
If every teammate accepts, all of them surrender. The votes to end list who voted; the client lists as not
yet voted every seat `Playing` and not an AI. When every player still playing has voted, the game ends by
vote (each seat `EndedByVote`, GamePlayerState 9), with no winner; the client disables Vote to End in
tournament games.

**TeamSurrender (71).** After the auth block: the int32 game id, then the action as a one-byte enum
(`TeamSurrenderAction`: 0 propose, 1 accept, 2 decline, 3 withdraw), nothing after it. No result payload.
Refusals the client words: **758** `TeamSurrenderNotAvailable`, **759** `TeamSurrenderAlreadyProposed`,
**760** `NoTeamSurrenderProposal` (withdrawn meanwhile), **761** `OnlyProposerCanRevokeTeamSurrender`,
and 4, 7, 230 as "not available right now".

**VoteToEndGame (72).** After the auth block: the int32 game id, then the vote flag (true votes, false
takes the vote back), nothing after it. No result payload. Refusals: **4** game over, **7**/**230** no
longer in the game, **88** deleted.

**BootPlayer (73).** After the auth block: the int32 game id, the int32 in-game id of the player booted,
then the per-method "a mod hooks this method" bool (sent false). No result payload. The client offers it
to a seat `Playing` (not turned into an AI) for another `Playing` seat that has not committed, once the
turn has run longer than the game's direct-boot time plus that player's banked boot time (extended by a
vacation when vacations are allowed); direct booting off is the TimeSpan maximum. Refusals: **38** not
bootable yet, **39** the player just took their turn, **4**, **7**, **230**; **445** means the player was
just booted and turned into an AI (a boot, read back as one). `CheckAutoBoot` (75) is the automatic boot
check; this server does not call it.

**How this server sends them.** `warapp_team_surrender`, `warapp_vote_to_end` and `warapp_boot_player`,
each confirm-gated. The first two read the game details first (one GameRefresh, as for a pending
surrender) and refuse what the client would not offer; the boot is gated on GameFeed alone: its
`DirectBoot` minutes against how long the turn has run since `lastTurnTime` (read as the turn's start,
unverified). GameFeed carries no banked time or vacation per player, so war.app may still refuse a boot
the tool lets through (38), which changes nothing. Each outcome is read back from GameFeed and (the votes)
the details again; no answer is `unknown`, never resent.

## Begin first turn

**Read from the client bundle, not verified live (issue #44).** In a game whose move order is
`NoLuckCycle` ("No-luck cycle") the first turn is a speed race: "the players who enter orders for
the first turn the fastest will move first in the move cycle" (with manual distribution: the
players who pick fastest get their picks in a conflict). war.app withholds the player's standing
— `GetLatestGameInfo` carries none — until they press **Begin**, and Begin starts their turn
timer. The client shows Begin whenever a `Playing` seat has no standing; GameFeed names the
setting as `MoveOrder` (`Random`, `Cycle` or `NoLuckCycle`).

Begin is `BeginFirstTurn` (78), `POST /Services?m=BeginFirstTurn&js=1` through `WarappRpc`.
Parameters after the auth block, in the client writer's order:

1. `int32` game id — and nothing else (no trailing bools).

The reply is a present flag then the player's `GameStanding` (the client installs it as the
latest standing). The client ignores server error **4** and refreshes as on success; any other
error is thrown. `warapp_begin_turn` (confirm-gated) refuses games past turn 1, games whose move
order is known and not `NoLuckCycle`, seats not `Playing`, and games whose board is already
visible; after the send it reads the board back with `GetLatestGameInfo` and reports `begun` only
when a standing arrives (`unconfirmed` otherwise; after an error 4 with the board read back and
still hidden, `not_begun` — what error 4 means is unverified, so the board alone decides; a read-back
that fails stays `unconfirmed`, since nothing was read; a transport failure is `unknown` and never
retried). The encoder is pinned by a golden test built from synthetic ids; the owner verifies it
live.

## UnCommit

**Read from the client bundle's writer; not yet verified live.** Withdrawing committed orders for
the current turn (the client's "Modify orders") is `UnCommit` (80),
`POST /Services?m=UnCommit&js=1` through `WarappRpc`. After the auth block the writer sends only:

1. `int32` game id.

No trailing bools (unlike `Surrender`), and **no result payload** on success: the client keeps the
orders it had and re-opens them for editing itself, so nothing about the account's state comes back.
`warapp_uncommit_turn` refuses outside a turn phase and when GameFeed's `hasCommittedOrders` is false,
then re-reads GameFeed after sending and reports `uncommitted` (the flag cleared on the same turn) or
`unconfirmed` (still committed, the turn already resolved, or the feed could not be read). A transport
failure is `unknown` — the withdrawal may have gone through — and is never retried. The client warns
that modifying orders close to the boot timer risks a boot, since the game waits on the player again.
Error codes, with the client's meaning: **99** the other players committed first and the turn is
advancing; **4** the game is over; **7** and **230** you are no longer active in the game. The
encoder is pinned by a golden test built from synthetic ids.

## DeclineGame (leaving a lobby)

**Verified live 2026-11-14** (read from the client bundle's writer): `warapp_leave_game` left a 36-seat lobby joined through an open seat — `{status: left, outcome: confirmed}`, and GameFeed then answered that game id with "This API can only be used for games you are in…" (which the tool takes as confirmation). Not yet checked: a seat taken by invitation, and a hosted (bridge) run. The lobby's Decline button (`LobbyVM`)
sends `DeclineGame` (66), `POST /Services?m=DeclineGame&js=1` through `WarappRpc`. It is enabled for
a seat that is `Invited` or `Playing` in a game still `WaitingForPlayers` (not for ladder or
tournament games), so it is both "decline an invitation" and "leave a game I joined". After the
auth block the writer sends:

1. `int32` game id.
2. `bool` — set when one of the game's mods hooks this method (the same per-method flag as
   `AcceptOpenSeat`'s last bool); sent `false`, and mod games are refused.

The reply is **one bool** (no present flag): when true the client says "Since you left the game, all
chat messages that you sent to this game were removed." It is not a success signal.
`warapp_leave_game` refuses a game that is not `WaitingForPlayers` (a started game is surrendered),
a seat the account does not hold (absent or declined) and a game whose GameFeed settings
name mods; after sending it reports `left` only once GameFeed shows the account without a seat
(declined, or no longer listed) — else, when GameFeed cannot be read, once `GetMyGames` lists the
game with the account's seat given up (a game missing from that list proves nothing: it may be partial) — and
`unconfirmed` otherwise. A transport failure is `unknown` and is never retried. In a team game the
client first warns that declining leaves the teammates a player short; the preview says so.
**Declining an invitation (#652; read from the 6.09 bundle, UNVERIFIED live):** the 6.09 client has one call site for
this writer, the lobby's Decline, enabled for a seat in state 1 (`Invited`) or 2 (`Playing`), and it sends the same
two parameters for both — so an invitation is declined with exactly the request above. `warapp_leave_game` takes an
`Invited` seat too: its preview says it declines the invitation (only the host can invite again), and it reports
`declined` (`confirmed`) once `GetMyGames` shows the seat no longer `Invited` (declined, or gone), or the whole list
(not partial) no longer carries the game; `unconfirmed` otherwise. An invited seat holds no seat, so GameFeed's
"no seat" is not evidence here.
Error codes, with the client's handling: **191** `CannotDeclineYourOwnOpenGame` (delete it
instead); **88** the game was deleted; **17** `NotInGame`, **4** and **7** `InvalidPlayerState` are
swallowed by the client. The tool reads back after 17, 4 and 7 (the seat may already be gone) rather than guessing a
wording for them. The encoder is pinned by a golden test built from synthetic ids.

## Invitations and invite codes

**Read from the client bundle (6.09, protocol 244), UNVERIFIED live** (#633).

**Accepting an invitation is `AcceptGame` (62)**, `POST /Services?m=AcceptGame&js=1` through `WarappRpc`. The
lobby (`LobbyVM`) sends it from its Join button when the account is already a player of the game (an invited
seat); a player not in the game takes an open seat with `AcceptOpenSeat` instead. After the auth block the writer
sends:

1. `int32` game id.
2. an optional `GameColor` — a present flag, then the colour index (`int32`). The client sends it **absent** when
   my seat's colour is locked in by the host (GameInfoPlayer's second field, the client's `ColorLockedIn`);
   otherwise my preferred colour, else my secondary, when no player in the game has it, else it asks.
3. `bool` — set when one of the game's mods hooks this method; sent `false`, and mod games are refused.

The reply is **one bool** (no present flag), the client's "This action has ended your vacation". It is not a
success signal: `warapp_accept_invite` reads the seat back from GameFeed, else `GetMyGames`. The client words the
same refusals as for an open seat (4 begun, 8/75/390 colour, 15 full, 7 removed, 88 deleted, 227 blocked, 239
prerequisites, 254, 473, 750); 121 (already in the game) is a success. The invited game is read from `GetMyGames`,
whose `GameInfo` is the record the open-games page carries, so the tool shows it and checks the joining policy
the way the open-games list and `warapp_join_game` do.

**Reading a code is `GetGameByInviteCode` (301)**, the client's "Game Invite Code" screen. After the auth block one
nullable string, the code as typed. Server error **651** (`GameInviteCodeKeyNotFound`) is the client's "Invalid
code!". The reply is a present flag, then `warlight.shared.GameInviteCode`, five fields in read order:

| # | Field |
|---|---|
| 0 | the code (nullable string) |
| 1 | a datetime (meaning not known; not reported) |
| 2 | the game made with the code: an optional `int32`, absent while the code's creator has not made it — the client then shows a waiting screen and asks again every few seconds |
| 3 | `int32` — the most players a game made with the code may have (the create screen shows it as "Max players") |
| 4 | `int32` — not shown by the client (not reported) |

With a game id the client opens the game's lobby. A player not in a game made with a code joins it from that lobby
with `AcceptOpenSeat` and team -1 (the lobby sends -1 when the game carries a code and has no open seat), after
choosing a colour from the lobby's players and, for a custom scenario, a slot. This server does not build that
join: it needs the lobby's players and settings, which the code's reply does not carry, and this server has no
read of a lobby it is not in.

## Push channel (socket.io)

Turn notifications arrive on war.app's **socket.io v0.9** channel. Two transports are advertised
and both are used: **xhr-polling** (plain HTTP, so it rides the browser bridge —
`src/push/socketio.ts`) and **websocket** (chrome-less, with the linked `AuthToken` cookie —
`src/push/websocket.ts`, used while the direct leg is active). Both verified live.

**Handshake.** `GET https://war.app/socket.io/1/?t=<ms>` → a colon-joined
`sid:heartbeat:close:transports` (heartbeat/close in seconds; `15`/`10` observed). Then open a
long poll `GET …/socket.io/1/xhr-polling/<sid>?t=<ms>`. **The first poll of a session must return
the connect packet `1::` before anything is POSTed** — a POST before the connect is answered is
HTTP 400.

**Packets.** A poll body is a single packet, or several framed as `�<len>�<packet>` (delimiter
U+FFFD; `<len>` is the packet's character length). Types: `0` disconnect, `1` / `1::` connect,
`2::` heartbeat (answered with a POST of `2::`), `3:::<data>` message, `8` noop. A message
packet's `<data>` is a web-client frame (the same framing as `/Services`) as **uppercase hex**.

**Send.** `POST …/socket.io/1/xhr-polling/<sid>?t=<ms>`, content-type
`text/plain;charset=UTF-8`, body `3:::<UPPERCASE HEX FRAME>`.

**Subscribe (method 238).** A message frame with the usual `MessageExtrasUp` but **no auth block**
(the poll is already authenticated by the browser session). Params: `bool true`, a list of topic
strings, then a trailing `string null`. A game's topic is `Game.<gameId>`. The reply is a frame
(method 238) whose body is `bool present` then a dict `topic → int32 error`; an absent or empty
dict means every topic was accepted.

**GameUpdated (method 241).** The server push: a request-shaped frame (carries `MessageExtrasUp`,
no auth) with message number `0x80000000`, 61 bytes, that **starts with the game id**; the bools
after it are the chat and non-chat flags (see [Chat](#chat), UNVERIFIED live). On receipt, re-read the game from GameFeed — it arrives within ~1 s of the turn
resolving. `src/push/listener.ts` holds one socket per process, (re)subscribes to every watched
`Game.<id>` on each connect, answers heartbeats, and reconnects with backoff. A Subscribe that fails
(not sent, or answered with a server error) is retried on the same session; when the retry goes
through, consumers are told to re-read GameFeed too, since a turn that resolved before it sent no
push. A game is watched only while a wait holds it and only after the wait has checked the account
plays in it; no Unsubscribe is sent, so a released game stays subscribed until the session ends but
is not re-subscribed, and a push for it (or for any game no wait watches) is ignored, not recorded
(#148). When the retries on a session run out (five) with games still unsubscribed, the listener
starts a new session itself rather than leave them unwatched until war.app drops the socket (#148).
Two waits on one game: the second's `watch` waits for a Subscribe the first has in flight, or sees
one that went through after it started reading (`mark`), and re-reads (#148). Over xhr-polling, a
poll answered at once with nothing to say — an empty body, a noop, a heartbeat — is paced (doubling
from the initial backoff, capped at 5 s), so a push is at most a few seconds late.

### WebSocket transport (verified live 2026-11-12, GitHub issue #32)

**Handshake.** The same `GET https://war.app/socket.io/1/?t=<ms>`, sent with the
`Cookie: AuthToken=<token>` header instead of through the browser → `sid:heartbeat:close:transports`,
whose transports include `websocket`.

**Socket.** `wss://war.app/socket.io/1/websocket/<sid>` with the same `Cookie` header (Node's
built-in `WebSocket` accepts a `headers` option). The server opens with `1::`.

**Subscribe / heartbeat / push.** `3:::<UPPERCASE HEX Subscribe frame>` — the same method-238 frame
as over xhr-polling — is acknowledged with a 238 reply. `2::` heartbeats must be answered with
`2::`. Pushes arrive as `3:::<hex>`, method **241 `GameUpdated`** with the game id, within ~1 s.

**Reconnect.** The server once closed a healthy socket after ~60 s; a reconnect (new handshake,
new sid, re-subscribe) restored it. **Pushes sent during the gap are lost**, so after any
reconnect a consumer must re-read GameFeed — `warapp_wait_for_turn` re-checks every watched game.
The client treats a close, an error or a missed heartbeat (the handshake's heartbeat timeout) as a
disconnect. If the handshake or upgrade fails (no session linked, signed out, `websocket` not
offered) it falls back to xhr-polling over the bridge.

## Friends and blocks

**Read from client 6.09 (bundle 639313901457980872), UNVERIFIED live (#641).**

`GetFriends` (0), `POST /Services?m=GetFriends&js=1`, sends the auth block and nothing else. Its result
(after the present flag) is `warlight.shared.GetFriendsReturn`, two fields in read order: an optional list
of optional `warlight.shared.PlayerInfo`, then a date. A `PlayerInfo` has 16 fields; by read-order index:

| Index | Type | Meaning |
|---|---|---|
| 0, 1 | int32 | average turn speeds (multi-day, real-time), in seconds |
| 2 | optional `ClanPlayerInfo` | the clan |
| 3 | optional `GameColor` | the colour |
| 4 | optional int32 | ladder and tournament flags (a bitfield) |
| 5, 6 | bool | two flags |
| 7 | optional date | when last online |
| 8 | int32 | the level |
| 9 | string | the name |
| 10 | date | |
| 11 | int32 | the player id (what the client compares with the signed-in Player's id) |
| 12–15 | int32 | further counts, one the games played together |

This server keeps only 9 and 11 (`src/friends.ts`); every other field is dropped in the parser.

**The block list is not in that reply.** The client keeps it in `warlight.shared.InitParameters`, the
startup parameters every page that runs the client carries (decoded as in [Open games](#open-games)): its
first field is an optional `Product`, its second an optional list of int32, the ids of the players the
signed-in account has blocked (the client's "on your block list" test reads it). No names come with them.
This server reads it from `https://war.app/MultiPlayer` and only when the parameters carry a signed-in
`Player`. Adding and removing blocks (`AddToBlackList` 59, `RemoveFromBlackList` 60) and asking whether a
player has blocked me (`HasBlacklistedMe` 61) exist in the method table; none is used.

## Nudging a player

**Read from client 6.09 (bundle 639313901457980872), UNVERIFIED live (#641).**

`Nudge` (8), `POST /Services?m=Nudge&js=1`. Parameters after the auth block, in the client writer's order:

1. `int32` the in-game id of the player nudged;
2. `int32` game id;
3. `int32` which preset reminder to send: 0..3, four fixed lines (it is your turn; a blunt hurry-up; a polite
   please-take-your-turn; you are holding the game up). The client's in-game nudge dialog offers all four;
   its lobby nudge always sends 2. war.app writes the text, so no text of ours is sent.

There is **no result payload**, and nothing in the game state this server reads records a nudge (the
client notes the time on its own copy of the player), so a nudge war.app accepts is reported as accepted,
never read back. Error codes the client handles, by meaning (our wording): **30** (`CannotNudge`) another
player just nudged that player or the turn just advanced; **4** the game has ended; **7** either player is
no longer in the game; **227** (`Blocklisted`) that player has blocked you. **77** (`InvalidNudgeMessage`)
exists for a reminder index the server does not know.

**When the client offers a nudge** (in-game): not for an AI seat, the player myself, or once the game is
over; I must be in the game and playing, the player must be playing and not have committed orders, and
24 hours must have passed since that player was last nudged. A multi-day game also waits until the turn
has run a while (real-time games have their own timing test). The server enforces its own
rules (error 30). `warapp_nudge_player` refuses what GameFeed shows (game state, seat states, AI seats,
`hasCommittedOrders`) and leaves the timing to war.app. The encoder (`writeNudgeParams`) is pinned by a
golden test built from synthetic ids.

## Ladders

Read from the 6.09 client bundle (#637), **UNVERIFIED live**. Every call is a `/Services` POST like any other;
`GetLadderSeasons` (166), `GetLadderPlayers` (168) and `GetLadderGames` (169) carry **no auth block** (the client
sends them signed out too); the rest send the usual one. Records are decoded by the client's readers by type name;
positions below are read order (0-based).

- **The ladders.** `LadderEnum`: 0 = 1v1, 1 = 2v2, 2 = Seasonal, 4 = 3v3. The three standing ladders have one season
  each, whose id is the ladder's own (0, 1, 4); the seasonal ladder has one per season, listed by `GetLadderSeasons`.
  The client offers 3–5 games at once on 1v1 and 2–5 on 2v2 and 3v3 (the lowest preselected), and no choice on the
  seasonal ladder (it always sends 1: one game every 3 days up to the season's game count). Team ladders join "by
  myself" or by a team proposal (not used here).
- **`LadderSeason`** (6): 0 season id, 1 ladder (int32), 2 a metadata JSON string (`StartDate`, `LengthInDays`,
  `NumberOfGamesInSeason`, `Rewards`), 3 the season number, 4 state (int32: 1 not begun, 2 in progress, 3 finished,
  4 finishing), 5 template id.
- **`LadderPlayer`** (15): 0 best league (byte `LadderLeague`: 0 none … 7 diamond), 1 best rank, 2 best rating
  (double), 3 previous rank, 4 league, 5 rank (2000000000 = not ranked), 6 rating (double), 7 an optional date, 8 the
  date joined (the client calls a rank unofficial for a week after it), 9 games at once (0 = not taking part), 10
  season id, 11 a metadata JSON string (`TrueSkillMean`, `TrueSkillStandardDeviation`), 12 player id, 13 a bool, 14
  an optional int. Only the allowlisted fields are read out (src/ladders.ts).
- **`PlayerInfo2`** dicts (player id → record) name the players; of a record only its name (field 4) is read.
- **`GetLadderSeasonsReturn`** (4): players dict, list of `LadderSeason`, dict template id → name, dict season id →
  winner ids.
- **`GetLadderSeasonReturn`** (10): 0 the players ranked around me, 1 the top players, 2 players dict, 3 the ladder
  players the games name, 4 player count, 5 recent `LadderGameInfo`, 6 the `LadderSeason`, 7 a date (the server's
  time), 8 the template name, 9 my `LadderPlayer` (absent when I have none). The client shows Join when 9 is absent or
  its games at once is 0, else Leave.
- **`GetLadderPlayersReturn`** (3): players dict, list of `LadderPlayer`, total. **`GetLadderGamesReturn`** (4): list
  of `LadderGameInfo`, players dict, list of `LadderPlayer`, total.
- **`LadderGameInfo`** (2): `LadderGame` (3: optional finish date, game id, season id) and a list of
  `LadderGamePlayer` (5: an int, a metadata string never read, player id, team, optional bool won).
- **`GetLadderPlayerReturn`** (9): 0 rating history (`LadderHistoryReturnItem` 3: an ordering int, rank, rating), 1 a
  date, 2 `LadderPlayer` list (the player and teammates), 3 notable wins (`GetLadderPlayerNotableWin` 3: date, game
  id, the opponent's `LadderPlayer`), 4 players dict, 5 games, 6 the season, 7 a date, 8 teammate ids.
- **`GetLadderStats`** (339): an optional list of optional `LadderStat` (3: ladder, optional `LadderPlayer`, season
  number) — the account's standing per ladder played.
- **Join and leave.** `JoinLadder` (164) returns one bool, no present flag: whether joining ended a vacation (the
  client then warns the player becomes bootable in an hour). `LeaveLadder` (165) has no result; the client ignores
  error 287 (`CannotLeaveLadderNotIn`). Errors the client names: 280 `LadderKeyNotFound`, 281
  `LadderPlayerKeyNotFound`, 289 `CannotJoinLadderIfNotSignedUp`, 295 `JoiningThisLadderLocked`, 340
  `LadderSeasonKeyNotFound`, 570 `CannotJoinLadderWhileTeammateOnVacation`. **Leaving is not a loss:** the client's
  own help text says leaving keeps every ladder game already running (the rating still updates from them) and only
  stops new ones; a player who leaves and rejoins misses that week's rank reward. Ladder games cannot be declined
  (error `CannotDeclineTournamentOrLadderGame`). `SetLadderShowOnProfile` (340) is not used.

## Clans

**Read from client 6.09 (bundle 639313901457980872), UNVERIFIED live (#639).**

`GetClans` (213), `GetOpenClans` (231) and `GetClanWars` (330) carry **no auth block**: the client writes nothing
after the frame header. Every other clan method sends the auth block first. Each reply below starts with the
usual result-present flag; lists are the usual optional lists of optional records. Fields are by read-order index.

`warlight.shared.Clan` (11 fields): 0 int32 (a sort key), 1 int32 the creator's player id, 2 date created, 3 int32
the icon id, 4 int32 **the clan id**, 5 bool, 6 optional int32, 7 string **the name**, 8 optional date **open to
join until** (absent: closed), 9 int32 (a second sort key), 10 string (clan-war rating data, JSON).
`ClanInfo` (GetOpenClans' items, 2 fields): an optional `Clan`, then int32 its member count (the client shows it
out of 50).

`ClanForClient` (GetClan, 6 fields): 0 optional `Clan`; 1 optional `ClanData`; 2 optional dict int32 → int32, the
clan's final rank per clan-war season; 3 optional list of int32, **the players invited** and not yet answered (the
client shows Accept / Decline when it holds my id); 4 optional list of int32, **the members**; 5 optional dict int32
→ optional `PlayerMetadataForClan`, per member. `ClanData` (7): 0 string the bio, 1 int32 the clan id, 2 int32 the
image id, 3 string the link, 4 optional list of int32 the managers, 5 optional dict int32 → string the members'
titles, 6 string the tagline. `PlayerMetadataForClan` (7): 0 bool, 1 TimeSpan since last seen, 2 bool (membership),
3 int32 **the level**, 4 string **the name**, 5 and 6 int32 (colour and tag). This server keeps the member's id
(the dict key), name, level, title, whether a manager and whether online (field 1 under 5 minutes, the client's green dot since
6.10), and never the time itself or the rest (`src/clans.ts`); the invited list is
read only to say whether the signed-in account is on it.

**Writes.** `AcceptClanInvite` (221) and `RejectClanInvite` (222) take the **clan id** (the client has no invite
id); `JoinOpenClan` (232) the clan id; `RemoveFromClan` (224) a player id, and the client's Leave button sends the
signed-in account's own. None has a result. The client's error handling, by meaning (our wording): **440** the
invite was revoked (a decline ignores it); **688** the clan is full; **690** (join) full or no longer open;
**227** (join) the clan's creator has blocked you; **442** (leave) you are the only manager; **443** (leave) you are
not in the clan (ignored). Accepting or joining moves the account out of its current clan (the client asks first).
The other clan methods (create, update, invite others, titles, managers, images, remove others, history, forum
threads, open/close) are clan management and are not sent.

**Clan wars.** `ClanWarInfo` (GetClanWars' items, 6): 0 date, 1 int32 (thumbnail), 2 int32 **the war id** (the
client shows "Season <id>"), 3 optional int32 the winner's icon, 4 string the winner's name (absent: in progress),
5 optional int32 the winner's clan id. `GetClanWarReturn` (8): 0 an optional timeslot record, 1 optional list of
optional `ClanWarClan` (the standings), 2 optional list of optional `Clan`, 3 and 4 dates, 5 and 6 optional lists
(my rank and unclaimed rewards), 7 optional `ClanWar`. `ClanWar` (8): 0 date, 1 int32, 2 optional date **ended**,
3 int32 the war id, 4 date, 5 string (settings JSON), 6 bool, 7 int32. `ClanWarClan` (12): 0 int32 the clan id, 1
int32 the war id, 2 optional colour, 3 int32, 4 int32 participants today, 5 float64 estimated points today, 6 int32
wins today, 7 float64 win strength today, 8 optional int32 **the final rank**, 9 optional int32, 10 string, 11
float64 points from the previous days; the client's total is 11 + 5 and ranks by final rank when both clans have
one, else by total. `GetClanWarGamesReturn` (5): 0 optional list of `ClanWarDay`, 1 optional list of optional
`ClanWarGame`, 2 optional dict int32 → optional `PlayerInfo2` (the players named; only the name is read), 3
optional dict int32 → string (template names), 4 int32 the total count. `ClanWarGame` (8): 0 optional int32 the
war.app game id (absent: a free win), 1 int32 its id, 2 string JSON (clan id → `{ Players: [ids], Num }`), 3
optional int32 the day, 4 int32, 5 int32 the template id, 6 int32, 7 optional int32 the winning clan.

## Quickmatch

**Read from client 6.09 (bundle 639313901457980872), UNVERIFIED live (#638).** Replies are decoded by the bundle's
own readers by type name (`warlight.shared.quickmatch.*`), fields by read order; `src/quickmatch.ts` keeps an
allowlist of them. The real-time queue (281, 284, 285) is not used.

**Settings.** `GetQuickmatchSettings` (274, auth only) answers `GetQuickmatchSettingsReturn`, 3 fields: a bool (show
the introduction dialog), the optional `QuickmatchPlayerSettings`, and an optional list of the templates I have
unlocked (`GameTemplateInfo`, 14 fields: the id at 4, the map id at 6, the name at 8). `QuickmatchPlayerSettings` has
15 fields, by position: 0 quickmatch wins; 1 a date; 2 the maximum coin wager; 3 **the multi-day game count** (the
Quickmatch page's "Invite me to games" box and its number: 0 is off, the client caps it at 10 and offers 1 when the
box is ticked); 4 the minimum coin wager; 5 "new templates on by default" (shown once 10 templates are unlocked); 6 my
player id; 7 an optional int; 8 my ratings as JSON text (category → `{r, d, m}`: rating, deviation and a third
number; categories `Global`, `RT`, `MD`, `1v1`, `Team`, `FFA`, `Template <id>` and `Country <name>` — the last says
where a player is, so it is never reported); 9 a string; 10 the real-time speed (a byte: 0 normal, 1 blitz, 2 any); 11
the template rank (templates unlocked); 12 the templates I play as JSON text (template id → setting, a number, or
`true`/`false` for on/off); 13 a string; 14 the votes unlocked. A template setting
(`QuickmatchPlayerTemplateSetting`) is 1 on, 2 off, 3 real-time only, 4 multi-day only; a template the dict does not
list is off.

`SetQuickmatchSettings` (275) sends, after the auth block: int32 multi-day game count, int32 minimum coins, int32
maximum coins (the client raises it to the minimum first), the template dict (present flag, int32 count, then an
int32 id and the setting as one byte each; the client leaves off templates out), bool new templates on by default,
byte speed. No result. The client saves only when at least one template is on, at least one plays real-time and at
least one plays multi-day; `warapp_set_quickmatch_settings` refuses the same and re-sends every field it does not
change as read. With a game count above 0 war.app starts multi-day quickmatch games for the player on its own (the
client's introduction dialog tells a player who opts in that a first multi-day game follows soon); how it spaces them is war.app's, unread here.

**CheckQuickmatchMD (276).** It is in the method table, but the 6.09 client has no request writer for it and no
code that sends it: nothing in the client calls it. By its name it checks the multi-day quickmatch, most likely the
server's own pass that pairs players into multi-day games, so it is not something a player's client asks. No read
is built on it.

**Templates and votes.** `GetQuickmatchTemplates` (277: auth, a bool — the voting screen sends false, the
create-game and tournament template pickers true) answers `GetQuickmatchTemplatesReturn`, 4 fields: a list of
`GameTemplateInfo` (names and maps), a list of `QuickmatchTemplate`, my optional `QuickmatchPlayerSettings`, and a
list of my `QuickmatchTemplateVote`s. `QuickmatchTemplate` has 11 fields: 0 votes; 1 an int; 2 a date (created); 3
and 4 optional dates; 5 a bool; 6 an int; 7 the optional rank; 8 whether the rank is fixed (war.app puts one
template from ranks 41–60 at rank 41 each week; the client offers no vote on a fixed one); 9 an optional date (that
award); 10 the template id. `QuickmatchTemplateVote` is votes, player id, template id. My available votes are the
votes unlocked less the votes I have placed. `GetQuickmatchTemplateVotes` (278: auth, int32 template id) answers a
dict player id → `PlayerInfo2` (only the name is read) and the list of votes on it. `SetQuickmatchTemplateVotes`
(276: auth, int32 template id, int32 votes) sets my votes on one template; the client offers 0 to 3, and war.app
answers **614** (`NotEnoughQuickmatchVotes`) when I have too few available. No result.

**Lengths and leaderboards (no auth block).** `GetTemplateLengths` (282) takes an optional int list of template
ids and answers an optional dict template id → float64, the average game length in minutes (the client shows
"Average game length"). `GetQuickmatchLeaderboards` (286) takes a nullable string category (as the ratings' keys),
an int32 start index and an int32 count (the client sends 50); it answers `QuickmatchLeaderboard`: int32 the rank
before the first row (the client numbers rows from it + 1), a list of `QuickmatchLeaderboardPlayer` (an optional
`PlayerInfo2`, the player id, a float64 rating) and int32 the board's player count.

Error codes the client names: 603 no settings yet, 606 vote not found, 607 template not found, 608 template locked or
invalid, 611/612/613 template proposal rules, 614 not enough votes. Every encoder is pinned by a golden test built
from synthetic values.

## Tournaments

Read from client `v6.09.0` (protocol 244) on 2026-11-28 (#636): the request writers by method id, the replies by
registered type name and read order. **Everything here is UNVERIFIED live.** An offline check decoded the synthetic
layouts below with the cached real bundle's own readers, every byte consumed; no real reply has been seen. Every call
takes the auth block. Reply bodies sit at the result-present flag, as usual.

- **GetMyTournaments (91).** A present `MyTournamentsFilter` — three int32s: the filter type (the client's list: 0 all,
  1 not begun, 2 in progress, 3 finished, 4 awaiting my answer, 5 unread chat, 6 either of the last two, 7 not
  declined, 8 active and not declined), the count, the sort (0 age, 1 name, 2 default) — then an int32 start index.
  The Tournaments screen asks 8, the int32 maximum, 2, 0. `MyTournamentsReturn`: an int32 total, an optional list of
  optional `TournamentInfo` (open tournaments shown beside mine), a date, the optional list of mine.
- **GetOpenTournaments (96).** Auth only; an optional list of optional `TournamentInfo`.
- **`TournamentInfo` (22 fields).** 0 auto boot (TimeSpan), 1 unread public chat, 2 an optional
  `TournamentCoinStructure` (creation cost, entry fee, an optional int, an optional dict place → prize, an optional
  version), 3 an optional int, 4 the creator (optional `PlayerInfo2`, name at 4), 5 direct boot (TimeSpan; GameInfo's
  boot field), 6 fog (byte), 7 a bool, 8 map id, 9 map version, 10 name, 11 players joined, 12 teams per game, 13 my
  state (optional int: `TournamentPlayerState` 0 invited, 1 joined, 2 declined, 3 removed), 14 real time, 15 start
  date (optional), 16 an optional `GameInfoSettings` (the open-games settings record), 17 state (byte: 0 not started,
  1 in progress, 2 finished, 3 cancelled), 18 team size, 19 rounds (optional int), 20 id, 21 type (byte: 0 single
  elimination, 1 double, 2 round robin, 3 cup). The client's bracket size for 0 and 1 is teams-per-game ^ rounds ×
  team size.
- **GetTournamentDetails (105).** The int32 id, then a nullable the client always sends absent (one bool false). The
  return record: an optional list of optional `GameMessage`, an optional `Toasts`, the optional `Tournament` (24
  fields: 1 the cancel reason, 4 the games (optional list of optional `TournamentGame`), 5 the cup's group count, 7 id,
  9 an open-tournament enum (byte), 10 teams per game (round robin: teams in all; cup: per group), 11 the players
  (optional dict account id → optional `TournamentPlayer`), 15 the server's time, 16 the optional
  `TournamentSettings`, 17 the start date (optional), 18 state, 19 team size, 20 rounds (optional), 21 type).
  `TournamentPlayer` (12): the player (optional `PlayerInfo2`) at 4, the account id at 5, the state (int32) at 8, the
  team at 9. `TournamentGame` (8): a bye (optional int) at 0, the war.app game id (optional) at 1, a
  `TournamentGameInfo` (a dict account id → player-state byte, then the game state) at 2, its own id at 3.
- **`TournamentSettings`.** The settings base's type tag (4), then seven fields of its own (a date, the host's account
  id, since protocol 246 the number of random teams, a string, the creator, the template id (optional), the template name), then the 59 fields of
  `GameSettingsBase` in its reader's order — so the base's positions are offset by seven: auto boot 13, banking boot
  times 15, cards 20 (a dict card id → record), entry fee 22, commanders 23, direct boot 28, local deployments 39,
  luck 40, map id 41, mods 44 (a dict mod id → record), multi-attack 46, name 47, the host's message 56, private
  messaging 57, ranked 59, real time 60. These names come from the client's own settings-to-JSON table.
- **GetTournamentChat (100).** The int32 id, a present string holding a message id in decimal (the messages after
  it; the client opens with its last-read id or 0), an int32 count (21 on opening, 2,000,000,000 for all). The reply
  reads as SendChat's: an optional list of optional `GameMessage`.
- **JoinTournament (98).** The int32 id, the int32 team (-1 when not a team tournament; the client's team picker
  chooses otherwise) and a bool set when a mod hooks the join. Refusals the client handles: 412 not unlocked, 150 not
  invited, 35/142 team full, 129/518 full or started, 239 prerequisites, 227 the host blocks me, 135 deleted, 473
  coins.
- **DeclineTournament (101).** The int32 id. The client reads 129 (already started) back as if accepted; 135 deleted.
- **GetFavoriteTournaments (337) / SetFavoriteTournament (338).** The past tournaments my profile may show: an
  optional dict id → name, an optional set of the favourite ids, an optional dict id → my placing. Set takes the
  int32 id and a bool; 701 is too many favourites.
- **OpenTournamentsStatus (93)** takes no auth and one bool and returns an int32; it is the create screen's check and
  is not sent. Creating, hosting, starting and inviting (93, 94, 96, 101–103) and sending tournament chat (98) are
  not used.

## Protocol 243 (client 6.08)

Read from client `v6.08.0.2` (bundle 639304508939095333) against `v6.07.0.1` (protocol 242) on
2026-11-17 (#340): every class's reader and writer compared after renaming every minified name to its order of
appearance, so only real layout changes show.

- **Header:** version 243 (`F3 00` / `F3 80`). `MessageExtrasUp` and `MessageExtrasDown` are unchanged; the
  client string is `v6.08.0.2`.
- **Method ids:** renumbered (the [Methods](#methods-from-warlightsharedmessagesmessagetype) table).
- **Requests:** `GameRefresh` gained a last optional value (a nullable number written as text) and `SendChat`
  a last optional list of strings (the shared images a message carries); this server sends both absent.
  Every other request this server sends (orders and every card play, picks, RegisterChatView, the
  notification calls, join and leave, surrender and accept, begin, uncommit, GetMyGames' filters, Subscribe)
  is written exactly as in 242.
- **Replies:** `GameMessage` has 12 fields: date, sender, game group, an optional int, the id, **the shared
  images (optional list of strings)**, the text, **the reactions (optional list of `MessageReaction`: an
  id, a reaction name, a nested value)**, the channel, the private counterpart, an optional int, the turn.
  `GameDetailsAndChat` gained a string after the game and a dict of reactions after its list;
  `GamePlayer` has 37 fields (an int32 inserted at 31; the fields read for surrenders, 0, 14, 20, 21, 28
  and 29, did not move). The board (`LatestGameInfo`, `GameStanding`, territories, armies, special units,
  cards), `GameInfo`/`GameInfoPlayer`, `InAppNotification`, `MapDetails` and `GameWL` read as in 242.
- **Pushes:** `GameUpdated` is 245 and reads as in 242; Subscribe is 242.
- **Live, read-only (2026-11-17, direct transport):** boards decoded on 243 matched the 242 decode of the same
  turn territory for territory (131 and 2,770 territories); my games, the game details' surrender read, the
  notifications and the chat inbox read; the push socket connected and subscribed. Not seen live on 243: a
  web chat message (none of the games read had one on the channels GameRefresh returns), a push, and every
  write.

## Protocol 244 (client 6.09)

Read from client `v6.09.0` (bundle 639313901457980872) against `v6.08.1` (bundle 639306194258107789, protocol
243) on 2026-11-28 (#626), the same way as 243: every `warlight.shared.*` class's statics and prototype methods
compared in canonical form, with every minified name collapsed and the protocol number set aside, and every
request writer this server uses compared by method name.

- **Header:** version 244 (`F4 00` / `F4 80`). `MessageExtrasUp` and `MessageExtrasDown` are unchanged; the
  client string is `v6.09.0`.
- **Method ids:** 244 inserted AddPlayersToPrivateDiscussion (192) and GetFreeModGameStatus (266). Of the methods
  this server uses, Subscribe (242 → 243), GameUpdated (245 → 246) and the three notification calls
  (323–325 → 325–327) moved. Every other id is unchanged.
- **Requests:** every request this server sends is written exactly as in 243, Subscribe included.
- **Replies:** no class this server reads changed: the board (`LatestGameInfo`, `GameStanding`, territories,
  orders and their results, cards), `GameMessage`, `GameDetailsAndChat`, `GamePlayer`, `GameInfo`,
  `InAppNotification`, `MapDetails` and `GameWL` read as in 243. The changes are elsewhere:
  - new classes `FreeModGameStatus` and `FreeModGameState`, and `FeatureRequestSort`;
  - `Discussion` and `DiscussionPost` (mail threads that allow added players);
  - `GameSettings` dropped one static helper;
  - the push handler's method numbers;
  - the message pump's send timeout;
  - `SharedUtility.PadNumber` gained a width argument.
- **Pushes:** `GameUpdated` is 246 and reads as in 243; Subscribe is 243.
- **Live, read-only (2026-11-28, local server, direct transport):**
  - the 6.09 build loads with no stand-in;
  - a 1v1 board decoded on 244 matched the 243 stand-in's decode of the same turn territory for territory (129);
  - my games (34), the notifications, the chat inbox and the game details' surrender read all worked;
  - the push socket connected over WebSocket and subscribed.

  Not seen live on 244: a push arriving, and every write.

## Protocol 245 (client 6.10)

Read from client `v6.10.0.2` (bundle 639328884270996375) against `v6.09.0` (bundle 639313901457980872, protocol 244) on
2026-12-15: every registered class's reader in canonical form, every request writer by method name, and the same
synthetic bytes read by both builds through this server's interpreter, class by class.

- **The bundle itself:** the minifier renamed two names every earlier build shared and the decoder had assumed: the
  class table (`W["<type>"] = <var>;`, now `X[…]`) and each class's reader static (`<Cls>.Ha`, now `<Cls>.Ka`). Both are
  now found in the bundle (`parseBundle`, `bundleReader`).
- **Header:** version 245 (`F5 00` / `F5 80`); the client string is `v6.10.0.2`. `MessageExtrasUp` and
  `MessageExtrasDown` are unchanged.
- **Method ids:** 245 inserted SetLanguage (27) and MarkPrivateDiscussionUnread (195): an old id from 27 to 193 moved by
  one, an old id from 194 on by two.
- **Requests:** every request this server sends is written exactly as in 244, but for its id.
- **Replies:** three readers changed, none at a field this server reads by position: `ChatRoomMessage` gained a bool
  (the raffle winner's icon), `mods.Mod` a bool before its last one, and `Player` a string at about field 50
  (`src/join-color.ts` reads fields 18 and 32). The board, its orders, cards and special units, `GameMessage`,
  `GameInfo`, `GamePlayer`, `GameSettings`, `MapDetails`, `Clan` and the Discussion records read as in 244.
- **Live, read-only (2026-12-15, direct transport):** 245 was answered for the games list, boards, chat, notifications,
  mail inbox, open games, forums, ladders, tournaments, quickmatch settings, templates, friends and clans, and the push
  socket connected (no push arrived while watching). Four boards (two read in part) matched the 244 decode of the same
  game field by field, and so did the other reads but two: the block list, which the 244 build can no longer read from
  6.10's page, and one notification, the 6.10 blog notice, which war.app sends only to a 245 client. No write has been
  sent in 245, so every write, `MarkPrivateDiscussionUnread` included, is UNVERIFIED live.

## Protocol 246 (client 6.11)

Read from client `v6.11.0.1` (bundle 639337824281277863) against `v6.10.0.2` (bundle 639328884270996375, protocol 245) on
2026-12-31, by two independent offline checks that agree: every registered class's reader and every request writer in
canonical form, and the same seeded values read by both builds through this server's interpreter, class by class. The
244 → 245 pair was run through both as a control and gave exactly the three readers known to have changed.

- **The bundle itself:** each class's reader static is now `<Cls>.La`, the class table `W[…]` again. Both are found, not
  assumed, and every reader helper derives and verifies, so nothing in the interpreter changed.
- **Header:** version 246 (`F6 00` / `F6 80`); the client string is `v6.11.0.1`. `MessageExtrasUp` and
  `MessageExtrasDown` are unchanged.
- **Method ids:** 246 inserted GetPopularTemplates (140), GetPopularTemplateDetails (141), SetPopularTemplateHidden (142)
  and SetModFavorite (267), and removed none: a 245 id from 140 to 263 moved by three, one from 264 on by four.
- **The new wire field, `AtStartDivideIntoNumTeams`** (int32): deal the players into this many random teams, which the
  client offers instead of a team size (AtStartDivideIntoTeamsOf). It was inserted near the front of four records:
  - `GameInfo` (28 fields, was 27): first, so every other position moved by one;
  - `GameTemplate`: second of its own fields (19, were 18), before AtStartDivideIntoTeamsOf;
  - `GameStartSettings`: first of its own (5, were 4), and so inside `GameSettings` (81 fields, were 80; the mods at 59)
    and `TournamentSettings` (66, were 65; every position from the third on moved by one).
- **Requests:** every request this server sends is written exactly as in 245 but for its id, except `CreateGame`, whose
  `GameStartSettings` starts with the new int32. Its separate AtStartDivideIntoTeamsOf argument is unchanged.
- **Replies not used here:** `mods.ModInfo` gained an optional bool (a favourite mod) and `FullProfileData` changed.
- **Unchanged:** the board (`LatestGameInfo`, `GameStanding`, territories, armies), every order, card and special-unit
  type, `GameMessage`, `GameDetailsAndChat`, `GameWL`, `GamePlayer`, `GameInfoPlayer`, `GameInfoSettings`,
  `InAppNotification`, `MapDetails`, `Player`, `Clan`, the ladder and the Discussion records.
- **UNVERIFIED live:** everything. No request has been sent to war.app in 246.

## Templates and creating games (#635)

Read from the client bundle (protocol 244, client 6.09), **UNVERIFIED live**: no request below has been sent to
war.app. The encoders are golden-pinned (`tests/protocol/templates-methods.test.ts`); the template layout was checked
offline against the 6.09 bundle's own readers (synthetic bytes, no reply captured).

**Reads.** `GetTemplates` (135) sends, after the auth block, one byte: the `GetTemplatesType`, always 2 from the client
(the account's own saved templates, its "My Templates" list). `GetTemplatesByID` (136) sends a present list of int32
template ids. Both answer a present list of optional `GameTemplateInfo` (14 fields: a category byte, the description,
a fog byte, a bool, the id, a bool, the map id, an int32, the name, then five optional values: the owner's id, the
owner's `PlayerInfo2`, an int32, a record and a state byte). `GetTemplate` (139) takes **no auth block**: the int32
template id, then a bool the client sets only when it asks for a single-player level (sent false). It answers a
present `GameTemplate`; 264 and 540 mean the template does not exist (the client: "It may have been deleted by the
template creator").

**`GameSettingsBase`.** A `GameTemplate`, a `GameStartSettings` and a `GameSettings` are all one: a type byte (1
settings, 2 start settings, 3 a template, 4 another), the subclass's own fields, then the base's 59 settings fields.
The client writes and reads those 59 in the same order, sorted by their names (AIsSurrenderWhenOneHumanRemains,
AllowAttackOnly, … Name at 40 … WastelandSize); `SETTINGS_FIELDS` in `src/templates.ts` lists them with their kinds.
Nested records among them are the cards (a dict of card type id → a `CardGame`, itself a type byte and that card's
own fields), the custom scenario, the mods (id → `ModGame`: the id and its settings text), the open-seat rules and the
overridden bonuses (id → value). A template's own fields, before the settings, are 19: a bool, AtStartDivideIntoNumTeams
(an int32, new in protocol 246: how many random teams, 0 for none; the client offers it instead of a team size),
AtStartDivideIntoTeamsOf, a bool, a string, a date, the id, the invited players (a list of `PlayerInvite`), a date, two int32s, a date, the number
of fixed teams, the single-player level data, the category byte, the description, the template name, the owner's id
and the owner's `PlayerInfo2`.

**`CreateGame` (34)** sends, after the auth block: a present list of present `PlayerInvite` records (the invite as a
string, an optional int32 start slot, the int32 team), the int32 AtStartDivideIntoTeamsOf, then a present
`GameStartSettings`: the type byte 2, since protocol 246 the template's AtStartDivideIntoNumTeams (int32, copied as the client copies it), the
invite code (a string, null for none), the creator's `PlayerInfo2` (absent, as
the client sends it), the template id (present), the template name (null, as the client sends it), then the 59
settings. An invite is a player's id as decimal text — the id the client's own signed-in player record and a game's players
carry, which this server takes to be the **in-game id** (the GameFeed id less its check digits; UNVERIFIED) — or the markers `OpenSeat@warlight.net` and `AI@warlight.net`; the creator is one of the invites. With an invite
code the client sends no invites at all. The reply is a present `CreateGameReturn`: the int32 game id and a bool (the
creation ended the account's vacation).

**`CreateGameInviteCode` (300)** sends an optional int32 (the client passes a template's invite count from its
template page, and nothing from its create-game screen) and answers a present `GameInviteCode`: the code (a string),
a date, an optional game id and two int32s the client does not show. The code goes into the start settings, after
the number of random teams.

**How the server creates a game.** The settings a template carries are the bytes a `CreateGame` sends, so
`warapp_create_game` never re-encodes a setting: it walks the template field by field (every nested record read by
the bundle's own reader, so it knows where each setting starts), checks the walk against the bundle's own
`GameTemplate` reader, copies the settings run as it is with only the `Name` string replaced, and decodes the built
`GameStartSettings` again with the bundle's own reader (every byte read, every setting equal, the new name). Any
mismatch refuses before anything is sent. No other setting can be changed: each would need its own writer. Templates
with a custom scenario (start slots), a coin entry fee or prize, or a single-player level are refused.

**`GetFreeModGameStatus` (272, new in 244)** takes nothing after the auth block and answers a present
`FreeModGameStatus`: an optional date (when the free game comes back), the int32 coins per invited player, an optional
int32 game id, that game's name and the int32 `FreeModGameState` (1 `Available`, 2 `Reserved`: held by a game that has
not started, 3 `Used`). It is a member's perk: one mod game a week that non-members join free; any other costs its creator
the coins per player invited. Since 6.10 the next one comes a week after the game was **created**, not started, so a
waiting lobby no longer holds it for good; a held one comes back sooner when its game is deleted or starts with only
members. The read is VERIFIED live 2026-12-16 (`Available`, no game, no date; the other states not seen).

**Not used:** `AddToInviteList` (57) and `RemoveFromInviteList` (58). The web client never sends them, so there is no
writer to read; beside `AddToBlackList` / `RemoveFromBlackList` they are the account's own invite list, not a game's
invitations.

## Commerce games (#332)

In a commerce game players earn **gold**, not armies, and spend it on armies and (where the game allows) cities.
Everything here was read from the client bundle (client 6.08.0.2, by stable type name; nothing quoted, nothing
run) and, where marked, checked live on two commerce games on 2026-11-17 (direct transport).

**Settings (VERIFIED live).** GameFeed's `settings.Commerce` object, `{}` in every plain game:

| Key | Meaning |
|---|---|
| `ArmyCostMultiplier` | the army price (below); `0` = one gold per army |
| `CityBaseCost` | the first city's cost; absent when the game allows no cities |
| `TerritoryCityCostIncrease` | added per city already on that territory |
| `GlobalCityCostIncrease` | added per city I already own anywhere, and per earlier city in the same order |
| `CityIncome` | gold each city pays per turn |

One game sent only `{ ArmyCostMultiplier: 0 }`; one with cities sent all five (`0, 5, 1, 0, 1`).

**The army price (from the bundle; the multiplier-0 case VERIFIED live).** `GameSettings` holds both directions:
with multiplier `m = 0` an army costs 1 gold. With `m > 0` armies are bought in batches of `m` each turn, the first
batch at 1 gold each, the next at 2 each, and so on: gold → armies walks the batches while the gold lasts; armies →
gold is `Σ price × min(m, rest)`. The client's own guide text says the same ("the first army you purchase each turn
costs 1 gold, and then the next … 2 gold" for `m = 1`). A turn-1 deploy of 25 armies with 25 gold and `m = 0`
committed live.

**A deploy is the purchase.** "Armies are automatically purchased as you deploy." `GameOrderDeploy`'s bool is the
**Free** flag: a deploy that is not free costs `cost(already deployed this turn + n) − cost(already deployed)` gold;
this server always sends `false` (paid), which is what a commerce game needs (VERIFIED live: the turn above).
Server refusals the client names: 593 `ExpectedCostInaccurate`, 596 `DeploymentsCannotBeFree`, 597
`InsufficientGold`; `warapp_submit_turn` refuses a deploy the gold cannot pay for before sending (597) and allows a
smaller one, since unspent gold carries over (carry-over is the standing's gold being more than the turn's income:
read from the bundle's resource store, not yet seen live).

**Gold on the board (VERIFIED live).** `GameStanding`'s 7th field (`Resources`) is a dict player (in-game id) →
dict resource type → amount; `ResourceType.Gold = 1`. Live it held only my own entry (`[[me, [[1, 25]]]]` and
`[[me, [[1, 8]]]]`, each the turn's income with nothing carried), so another player's gold is not visible.
`standingGold` (`src/live.ts`) reads it by shape (the one field of that shape; two refuse).

**Cities (from the bundle; the empty case VERIFIED live).** `TerritoryStanding`'s last field is an optional dict
structure type (a string) → count; a City is `"1"` (`StructureType2`). No territory on either live board carried
one, so a non-empty dict is UNVERIFIED live. The purchase order is `GameOrderPurchase`: tag **24**, an optional dict
int32 territory → int32 cities, then the order base; its turn phase is 0 (before every other order); one per turn
(599). Its cost, per city, is `CityBaseCost + (cities already on that territory) × TerritoryCityCostIncrease +
(cities I already own everywhere, then each earlier city in this order) × GlobalCityCostIncrease` — the global
count starts at 0 only when `GlobalCityCostIncrease` is 0. Refusals: 600 (not my territory), 601 (negative), 602
(no cities in this game). Each city pays `CityIncome` gold a turn, added to the income like a bonus (before the army
cap). `warapp_submit_turn`'s `cities` sends it (encoder golden-pinned to the bundle's writer: `18 01
<count> (<territory> <cities>)… <player> 00 00`, little-endian int32s); no purchase has been sent live yet.

## Data handling

Request frames contain the account email in plaintext. Treat captures as personal data:
keep them out of the repository, logs and tool output. Test fixtures are built from
synthetic values with the encoder.

## My fogged view of every turn (#568)

**`GetTurns` (84), VERIFIED live 2026-12-01 (read-only).** The client's history slider asks it for turns 0..n−1 (at most
1,000 a request). For a game **in play** it answers my fogged view: the starting `GameStanding` (`TerritoryStanding` per
territory, read order: fog level — 1 mine, 2 visible, 3 owner only, 4 fogged —, territory id, `Armies` (a hidden flag,
the count, special units), owner (in-game id; 0 neutral; negative hidden), an optional dict), then each `GameTurn`
(MoveOrder, my visible orders, the 0-based turn, a date). Every order the client cannot replay alone carries its
standing updates (the base order's last field: a list of `TerritoryStanding`, absolute after the order). Three kinds
carry none and the client applies them itself: a **deploy** (its armies added), an **Airlift** (its result's armies moved
from one territory to another), a **Blockade / Emergency Blockade** (neutral at armies × the card's `MultiplyAmount`,
rounded half down) and a **Bomb** (halved). Replaying them so (`src/fog-history.ts`) gave war.app's live board exactly, every
visible territory's owner and armies, on 4 games in play (63, 176, 149 and 141 visible territories; one with Airlifts and
a Blockade). For a **finished** game war.app lifts the fog: every territory reads `Visible`, so the view can only be kept
while the game is played. `GetGameStandings` (85) refuses a list of turns (server error 126 `StandingNonStandard`); the
client asks it only for the distribution standing (`[-1]`).

## Mods: settings, stored data, events and custom units (#860)

**Read from the client bundle (protocol 244), decoded offline through the cached real bundle, UNVERIFIED live.**

- **Settings (`Mod.Settings`).** The client builds a mod's `Mod.Settings` by parsing its `ModGame.SettingsSerialized`
  from the game's settings (`GameSettings.Mods`, a dict of mod id → `warlight.shared.mods.ModGame`: the int32 mod id,
  then the settings text). The text is the mod-table XML of the stored data (written under `m`; `<Root/>`, the client's
  default, when the host saved none). The game details (GameRefresh) do not carry the settings; `GetGameSettings` (50)
  does: no auth block, the int32 game id; reply: the present flag, then a `GameSettings` — a type byte (1), then 80
  fields (its own 17, the start settings' 4, then the 59 shared settings fields), the mods at 58.
- **Stored data.** Unchanged ("Accepting a surrender" and the mod-191 reader): `GameWL` field 8 is every mod's public
  data, `GameDetailsAndChat` field 3 my player data.
- **Events.** A mod posts `warlight.shared.GameOrderEvent` orders (tag 22) into a turn; they arrive among the last
  turn's orders (`GameTurn`). Its fields in read order: an optional dict, an optional list, the message, its metadata
  (text), the posting mod's id (optional), an optional list of unit GUIDs, an optional dict, the territory modifications
  (an optional list of `TerritoryModification`: AddArmies, units added, a dict, units removed, SetArmiesTo, SetOwner,
  a dict, then the territory id), an optional list of who sees it, then the order base (player, result, updates).
- **Custom units.** `warlight.shared.CustomSpecialUnit` (unit tag 6): the unit's optional health (an int32; the
  client's mod API answers `Health` from it), a JSON metadata string (`Name`, `AttackPower`, `DefensePower`, `ModID` —
  the mod that made it —, …), then the unit base (GUID, owner). Read from the bundle 2026-12-04 (#860; #861 had taken
  the int for the mod id); UNVERIFIED live. Its combat numbers are metadata too, with the client's defaults when absent
  (6.10 bundle, 2026-12-15): `AttackPower` and `DefensePower` 10, `AttackPowerPercentage` and `DefensePowerPercentage` 1
  (a multiplier on its side's power), `DamageToKill` 10 (a unit with health dies when that runs out instead),
  `DamageAbsorbedWhenAttacked` 10, `CombatOrder` 3000 (after the armies). 6.10's Starting Tank is such a unit. They are
  shown (`combat` on the full live board and on `customUnits`); the plan and the checks count such a unit by them, save one with a percentage other than 1. A move carries
  one in its army block as it arrived, tag and metadata included (read from the bundle's writer, UNVERIFIED live).
- **Custom messages and orders.** A mod's client code talks to its server code with `GameCustomMessage` (51): the payload is
  a table in the same XML. Its order is `GameOrderCustom` (tag 23): the cost (a bool, then a dict of
  resource type → int32; gold is 1), the message shown (string), its metadata (`{"ModID":n}`), the phase (a bool, then the
  phase's byte), the payload (string), then the order base. It runs in the phase it names; without one it sorts after every
  built-in phase. Diplomacy 2 (191) takes `{Message: Propose, TargetPlayerID}`, `{Message: AcceptProposal | DeclineProposal,
  ProposalID}` and the order `Diplomacy2_BreakAlliance_<in-game id>`. Read from the bundle and the mod's source; `AcceptProposal`
  VERIFIED live 2026-12-15 (read back as an alliance), the rest UNVERIFIED live.
- **Custom cards.** A mod's cards are in the game's settings as `warlight.shared.CardGameCustom`: the int32 active duration, the
  description, an int32 expire behaviour, the image, the int32 mod id, the name, then the card base (the int32 card id, from
  1,000,001, three counts, a float weight). A hand holds them as any card, by that id. A play is
  `GameOrderPlayCardCustom` (tag 25): the int32 card id, the line shown, its metadata (a string or none), the payload, the
  phase's byte (always there), the card's GUID, then the order base. Read from the bundle; VERIFIED live 2026-12-15 (a Shield and
  a Fort Card, committed and read back; their effect in the turn not looked at).
- **Custom structures.** A territory standing's structures dict (string → int32) keys a mod's structure `c|<mod id>|<name>`; `1`
  is a city. Read from the bundle, UNVERIFIED live.
- **The previous standing.** `LatestGameInfo` fills two `GameStanding` fields, the current one first (#20); the other is
  taken as the previous turn's (the start of the turn just resolved) and read only when the bundle names the current
  field. UNVERIFIED live which turn it shows.

