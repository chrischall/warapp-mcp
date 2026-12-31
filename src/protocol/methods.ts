// war.app web-client method ids (the int32 in every frame header) and the
// parameter writers this server uses. The ids are protocol 246's (client 6.11): 246 inserted four methods
// (GetPopularTemplates 140, GetPopularTemplateDetails 141, SetPopularTemplateHidden 142, SetModFavorite 267), so an old id
// from 140 on moved by three, from 264 on by four. Earlier bumps moved them too (docs/WEB-PROTOCOL.md, "Protocol 243" to
// "Protocol 246"). The name is also the `m=`
// query value of https://war.app/Services?m=<name>&js=1.

import type { Reader, Writer } from './codec.js';

export const Method = {
  /** #641: the signed-in account's friends list (auth only; reply GetFriendsReturn). Bundle-read, UNVERIFIED live. */
  GetFriends: 0,
  /** #641: nudge a player who is holding a game up (`writeNudgeParams`). Bundle-read, UNVERIFIED live. */
  Nudge: 8,
  /** Exists in the client's method table, but the web client never calls it (open games come from a page). */
  GetOpenGames: 10,
  /** #635: create a game (the bundle's writer; UNVERIFIED live). */
  CreateGame: 34,
  GetGameDetails: 40,
  GameRefresh: 41,
  GetLatestGameInfo: 42,
  SendChat: 44,
  RegisterChatView: 45,
  RetrieveChat: 46,
  RetrievePrivateMessageHistory: 47,
  RetrieveGameGroupMessageHistory: 48,
  GetGameSettings: 50,
  /** A mod's own message to its server code (the client's SendGameCustomMessage). Bundle-read, UNVERIFIED live. */
  GameCustomMessage: 51,
  GetMyGames: 52,
  AcceptGame: 62,
  AcceptOpenSeat: 63,
  AcceptOpenAutoGame: 64,
  GetOpenAutoGame: 65,
  DeclineGame: 66,
  Surrender: 69,
  AcceptSurrender: 70,
  /** #630: propose, accept, decline or withdraw a team surrender (read from the bundle's writer, UNVERIFIED live). */
  TeamSurrender: 71,
  /** #631: vote to end the game, or take the vote back (read from the bundle's writer, UNVERIFIED live). */
  VoteToEndGame: 72,
  /** #632: boot a player who has run past the direct-boot time (read from the bundle's writer, UNVERIFIED live). */
  BootPlayer: 73,
  GetMapDetails: 76,
  SendOrders: 77,
  SendInProgressOrders: 78,
  SendTerritoryPicks: 79,
  SendInProgressPicks: 80,
  BeginFirstTurn: 81,
  GetTerritoryPicks: 82,
  UnCommit: 83,
  GetTurns: 84,
  /**
   * #523: the end-of-game window's data, which the client asks for when it shows that window (`EndGameWindowVM`) and
   * which sets my seat's SeenEndGameWindow — the flag the app's My Games (the Default list) drops a finished game on.
   * Parameters as UnCommit's (auth, int32 game id), read from the bundle's writer; UNVERIFIED live.
   */
  GetEndGameWindowData: 86,
  /**
   * #637, ladders: read from the 6.09 bundle's writers and readers, UNVERIFIED live. GetLadderSeasons, GetLadderPlayers
   * and GetLadderGames take no auth block (`methodTakesAuth`); the rest do.
   */
  JoinLadder: 164,
  LeaveLadder: 165,
  GetLadderSeasons: 166,
  GetLadderSeason: 167,
  GetLadderPlayers: 168,
  GetLadderGames: 169,
  GetLadderPlayer: 170,
  /** #636, tournaments: read from the 6.09 bundle's writers, UNVERIFIED live. */
  GetMyTournaments: 91,
  GetOpenTournaments: 96,
  JoinTournament: 98,
  GetTournamentChat: 100,
  DeclineTournament: 101,
  GetTournamentDetails: 105,
  /** #629, private mail (Discussions): read from the 6.09 bundle's writers, UNVERIFIED live. */
  CreatePrivateDiscussion: 195,
  AddPlayersToPrivateDiscussion: 196,
  DeletePrivateDiscussion: 197,
  /** New in protocol 245 (client 6.10): the mail thread's "Mark as Unread" (the bundle's writer; UNVERIFIED live). */
  MarkPrivateDiscussionUnread: 198,
  SearchPrivateDiscussions: 199,
  /** A post to a thread: a mail reply is one (the client's Reply button on a mail thread). */
  CreatePost: 201,
  GetDiscussion: 203,
  /** #635: the account's own saved templates (the bundle's writer; UNVERIFIED live). */
  GetTemplates: 135,
  /** #635: templates by id (the bundle's writer; UNVERIFIED live). */
  GetTemplatesByID: 136,
  /** #635: one template with its settings; takes no auth block (the bundle's writer; UNVERIFIED live). */
  GetTemplate: 139,
  /**
   * #639, clans: read from the 6.09 bundle's writers, UNVERIFIED live. GetClans and GetOpenClans take no auth
   * block (the client writes nothing after the header); the rest take auth, then the int32s `writeClanIdParams`
   * and `writeRemoveFromClanParams` write. RemoveFromClan with my own id is the client's Leave button.
   */
  GetClans: 213,
  GetClan: 216,
  AcceptClanInvite: 221,
  RejectClanInvite: 222,
  RemoveFromClan: 224,
  GetOpenClans: 231,
  JoinOpenClan: 232,
  /** #640, forums (Discussions of the forum types): read from the 6.09 bundle's writers, UNVERIFIED live. */
  GetForums: 193,
  CreateForumThread: 194,
  GetForumThreads: 204,
  SearchForum: 206,
  ForumVote: 209,
  WatchForumThread: 334,
  GetGroupForumThreads: 360,
  /** A game group: a private conversation of several players in one game (the bundle's writer; UNVERIFIED live). */
  CreateGameGroup: 362,
  Subscribe: 248,
  /** #633: the client's "Game Invite Code" screen (`GameInviteCode` reply); read from the bundle, UNVERIFIED live. */
  GetGameByInviteCode: 301,
  /** #635, new in protocol 244: the member free-mod-game status (the bundle's writer; UNVERIFIED live). */
  GetFreeModGameStatus: 272,
  /** #635: a code a game can be joined by (the bundle's writer; UNVERIFIED live). */
  CreateGameInviteCode: 300,
  GameUpdated: 251,
  /** #639, clan wars: GetClanWars takes no auth block; GetClanWar and GetClanWarGames do. UNVERIFIED live. */
  GetClanWar: 319,
  GetClanWarGames: 322,
  GetClanWars: 330,
  /**
   * #638, quickmatch: read from the 6.09 bundle's writers, UNVERIFIED live. 276 (CheckQuickmatchMD) has no writer
   * in the client and is never sent; the real-time queue (281, 284, 285) is out of scope.
   */
  GetQuickmatchSettings: 274,
  SetQuickmatchSettings: 275,
  GetQuickmatchTemplates: 277,
  GetQuickmatchTemplateVotes: 278,
  SetQuickmatchTemplateVotes: 280,
  /** No auth block: a list of template ids. */
  GetTemplateLengths: 282,
  /** No auth block: a category, a start index and a count. */
  GetQuickmatchLeaderboards: 286,
  GetInAppNotifications: 331,
  DeleteInAppNotification: 332,
  AcknowledgeInAppNotifications: 333,
  /** #634: add or remove my reaction on a message (the bundle's writer; UNVERIFIED live). */
  SetReaction: 293,
  /** #637: the signed-in account's standing on each ladder it has played (auth only; a list of LadderStat). */
  GetLadderStats: 339,
  /** #636: the tournaments I may show on my profile, and which I do (auth only). */
  GetFavoriteTournaments: 337,
  SetFavoriteTournament: 338,
} as const;

type MethodName = keyof typeof Method;

const NAMES = new Map<number, MethodName>(
  (Object.entries(Method) as Array<[MethodName, number]>).map(([name, id]) => [id, name]),
);

/** The method's name for a known id, or undefined. */
export function methodName(id: number): MethodName | undefined {
  return NAMES.get(id);
}

/** GetMapDetails(mapId) — takes no auth block. */
export function writeGetMapDetailsParams(w: Writer, mapId: number): void {
  w.int32(mapId);
}

/**
 * GetGameSettings(gameId) — #860. READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: no auth block, only the int32
 * game id. Reply: the present flag, then a `warlight.shared.GameSettings` (src/mod-state.ts, `readModSettings`).
 */
export function writeGetGameSettingsParams(w: Writer, gameId: number): void {
  w.int32(gameId);
}

/**
 * GetClan, AcceptClanInvite, RejectClanInvite and JoinOpenClan(auth, …) — #639. READ FROM THE CLIENT BUNDLE's
 * writers, NOT VERIFIED LIVE: after the auth block, the int32 clan id (an invite is answered by the inviting
 * clan's id; the client has no invite id).
 */
export function writeClanIdParams(w: Writer, clanId: number): void {
  w.int32(clanId);
}

/**
 * RemoveFromClan(auth, …) — #639, bundle-read, UNVERIFIED live: the int32 in-game id of the player removed. The
 * client's Leave button sends the signed-in account's own id; removing anyone else is clan management, which
 * this server does not do.
 */
export function writeRemoveFromClanParams(w: Writer, playerId: number): void {
  w.int32(playerId);
}

/**
 * GetClanWar(auth, …) — #639, bundle-read, UNVERIFIED live: an optional int32 war id (a present flag, then the
 * id); absent asks for the current war.
 */
export function writeGetClanWarParams(w: Writer, warId: number | undefined): void {
  if (warId === undefined) w.bool(false);
  else w.bool(true).int32(warId);
}

interface ClanWarGamesParams {
  warId: number;
  /** One clan's games only; absent for every clan's. */
  clanId?: number | undefined;
  /** The first game to return (0-based) and how many (the client pages by 25). */
  offset: number;
  count: number;
}

/**
 * GetClanWarGames(auth, …) — #639, bundle-read, UNVERIFIED live: the int32 war id, an optional int32 clan id
 * (present flag, then the id), the int32 offset of the first game, then the int32 page size.
 */
export function writeGetClanWarGamesParams(w: Writer, p: ClanWarGamesParams): void {
  w.int32(p.warId);
  if (p.clanId === undefined) w.bool(false);
  else w.bool(true).int32(p.clanId);
  w.int32(p.offset).int32(p.count);
}

/** GetTerritoryPicks(auth, gameId, playerId) — the parameters after the auth block. */
export function writeGetTerritoryPicksParams(w: Writer, gameId: number, playerId: number): void {
  w.int32(gameId).int32(playerId);
}

/**
 * `warlight.shared.MyGamesFilterType`, read from the client bundle (its enum names and the client's
 * own descriptions: "Active games", "All Games", "Finished Games", …; 6 is unused). The filter is
 * sent as one byte. #260: the client's default, `Default` with a count of 10, is the dashboard's
 * short list (live: 10 of an account's 41 games, 7 of them finished).
 */
export const MyGamesFilterType = {
  ActiveGames: 0,
  ActiveNotEliminated: 1,
  YourTurn: 2,
  All: 3,
  Default: 4,
  YourTurnOrPendingChat: 5,
  ActiveGameOrPendingChat: 7,
  Finished: 8,
} as const;

/**
 * GetMyGames filters (`warlight.shared.MyGamesFilters`; the server throws when they are absent):
 * the filter type (a byte), the most games to return (an int32), the sort (a byte,
 * `warlight.shared.EnumSerialization_MyGamesSort`, its values unnamed in the bundle).
 */
export interface MyGamesFilters {
  filterType: number;
  count: number;
  sort: number;
}

/** The client's sort for its game lists (`MyGamesFilters.get_Default`). */
export const MY_GAMES_DEFAULT_SORT = 2;

/** The web client's default filters (`MyGamesFilters.get_Default`), verified through the bridge. */
export const DEFAULT_MY_GAMES_FILTERS: Readonly<MyGamesFilters> = {
  filterType: MyGamesFilterType.Default,
  count: 10,
  sort: MY_GAMES_DEFAULT_SORT,
};

/**
 * GetMyGames(auth, …) — verified through the bridge with the default filters: present +
 * MyGamesFilters { byte filterType, int32 count, byte sort } (required), then bool false,
 * int32 0, bool false, bool false (the client's writer sends those four as constants).
 * Other filter values (#260) follow the same writer and are UNVERIFIED live.
 */
export function writeGetMyGamesParams(w: Writer, filters: Readonly<MyGamesFilters> = DEFAULT_MY_GAMES_FILTERS): void {
  w.bool(true).u8(filters.filterType).int32(filters.count).u8(filters.sort);
  w.bool(false).int32(0).bool(false).bool(false);
}

/** How many colours war.app's colour list has (`warlight.shared.GameColor` indices 0..435). */
export const GAME_COLOR_COUNT = 436;

interface AcceptOpenSeatParams {
  gameId: number;
  /**
   * The team of the open seat being taken, as its record carries it (-1: a no-team seat). In a game with open seats on
   * several teams it is the team chosen (C4): the client's team picker passes the chosen team here (read from the
   * bundle; UNVERIFIED live).
   */
  team: number;
  /** The colour to play as: a `warlight.shared.GameColor` index (0..435). */
  color: number;
}

/**
 * AcceptOpenSeat(auth, …) — read from the client's writer (docs/WEB-PROTOCOL.md,
 * open games): the game id, the colour (a present flag, then the GameColor
 * record — one int32 colour index; war.app refuses an absent colour, verified
 * live as server error 1 "color is null"), the open seat's team, an optional
 * custom-scenario start slot (absent — scenario games are refused), then a bool
 * the client sets when one of the game's mods hooks the join (false: mod games
 * are refused).
 */
export function writeAcceptOpenSeatParams(w: Writer, p: AcceptOpenSeatParams): void {
  if (!Number.isInteger(p.color) || p.color < 0 || p.color >= GAME_COLOR_COUNT) {
    throw new RangeError(`war.app colour index out of range: ${p.color} (0..${GAME_COLOR_COUNT - 1})`);
  }
  w.int32(p.gameId)
    .bool(true) // colour present
    .int32(p.color) // GameColor: the colour index
    .int32(p.team)
    .bool(false) // start slot
    .bool(false); // a mod hooks this join
}

/** A `warlight.shared.AcceptOpenSeatReturn`. */
interface AcceptOpenSeatResult {
  /** The join ended the account's vacation (the client says "Welcome back"). */
  vacationEnded: boolean;
  /**
   * A game id the client opens instead of reporting the join (UNVERIFIED:
   * what war.app means by it is not known).
   */
  otherGameId?: number;
}

/**
 * An AcceptOpenSeat result: the result-present flag, then a bool and an
 * optional int32. Absent is `undefined` (the client treats it as a plain join).
 */
export function readAcceptOpenSeatReturn(body: Reader): AcceptOpenSeatResult | undefined {
  if (!body.bool()) return undefined;
  const vacationEnded = body.bool();
  return body.bool() ? { vacationEnded, otherGameId: body.int32() } : { vacationEnded };
}

interface AcceptGameParams {
  gameId: number;
  /** The colour to play as (a GameColor index), or `null` when the host locked my colour in (the client sends none then). */
  color: number | null;
}

/**
 * AcceptGame(auth, …) — accept an invitation (#633), the lobby's Join button for an invited seat. READ FROM THE
 * CLIENT BUNDLE's writer, NOT VERIFIED LIVE: the int32 game id, an optional GameColor (a present flag, then the
 * colour index; the client sends it absent when my seat's colour is locked in), then the "a mod hooks this method"
 * bool, sent false (mod games are refused).
 */
export function writeAcceptGameParams(w: Writer, p: AcceptGameParams): void {
  if (p.color !== null && (!Number.isInteger(p.color) || p.color < 0 || p.color >= GAME_COLOR_COUNT)) {
    throw new RangeError(`war.app colour index out of range: ${p.color} (0..${GAME_COLOR_COUNT - 1})`);
  }
  w.int32(p.gameId);
  if (p.color === null) w.bool(false);
  else w.bool(true).int32(p.color);
  w.bool(false); // a mod hooks this join
}

/**
 * An AcceptGame reply: one bool (no present flag), the client's "this action has ended your vacation". `undefined`
 * when the reply carries nothing. Never a success signal: the accept is read back from game state.
 */
export function readAcceptGameReturn(body: Reader): boolean | undefined {
  return body.remaining > 0 ? body.bool() : undefined;
}

/** The longest invite code this server sends (war.app's codes are short; a bound on what a caller passes). */
export const MAX_INVITE_CODE_LENGTH = 64;

/**
 * GetGameByInviteCode(auth, code) — the client's "Game Invite Code" screen (#633). READ FROM THE CLIENT BUNDLE's
 * writer, NOT VERIFIED LIVE: after the auth block one nullable string, the code as typed. The reply is a present
 * flag, then a `warlight.shared.GameInviteCode` (src/invite-code.ts); server error 651 is "Invalid code!".
 */
export function writeGetGameByInviteCodeParams(w: Writer, code: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
  if (code.length === 0 || code.length > MAX_INVITE_CODE_LENGTH || /[\u0000-\u001f\u007f]/.test(code)) {
    throw new RangeError(`not an invite code: 1–${MAX_INVITE_CODE_LENGTH} characters, no control characters`);
  }
  w.string(code);
}

interface SurrenderParams {
  gameId: number;
  /** true: surrender; false: take back a pending surrender. */
  surrender: boolean;
}

/**
 * Surrender(auth, …) — VERIFIED live 2026-11-12 (issue #30): the game id, the
 * surrender flag (false takes back a pending surrender), then the per-method
 * trailing "ends vacation" bool the client sends as false. No result payload.
 */
export function writeSurrenderParams(w: Writer, p: SurrenderParams): void {
  w.int32(p.gameId).bool(p.surrender).bool(false);
}

interface AcceptSurrenderParams {
  gameId: number;
  /** The in-game id of the player whose pending surrender is accepted. */
  playerId: number;
  /** true: accept; false: take back an acceptance given earlier. */
  accept: boolean;
}

/**
 * AcceptSurrender(auth, …) — accept another player's pending surrender (#317). READ FROM THE CLIENT
 * BUNDLE's writer, NOT VERIFIED LIVE: after the auth block the int32 game id, the int32 in-game id of
 * the surrendering player, the accept flag (false takes an acceptance back), then the per-method
 * "a mod hooks this method" bool, sent false. No result payload: the outcome is read from game state.
 */
export function writeAcceptSurrenderParams(w: Writer, p: AcceptSurrenderParams): void {
  w.int32(p.gameId).int32(p.playerId).bool(p.accept).bool(false);
}

/** The client's `TeamSurrenderAction` enum (#630), sent as one byte. */
export const TeamSurrenderAction = { propose: 0, accept: 1, decline: 2, withdraw: 3 } as const;
export type TeamSurrenderActionName = keyof typeof TeamSurrenderAction;

/**
 * TeamSurrender(auth, …) — #630. READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the
 * auth block the int32 game id, then the action as a one-byte enum, and nothing after it. No result payload.
 */
export function writeTeamSurrenderParams(w: Writer, p: { gameId: number; action: TeamSurrenderActionName }): void {
  w.int32(p.gameId).u8(TeamSurrenderAction[p.action]);
}

/**
 * VoteToEndGame(auth, …) — #631. READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth
 * block the int32 game id, then the vote flag (false takes the vote back), and nothing after it. No result payload.
 */
export function writeVoteToEndGameParams(w: Writer, p: { gameId: number; vote: boolean }): void {
  w.int32(p.gameId).bool(p.vote);
}

/**
 * BootPlayer(auth, …) — #632. READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth block
 * the int32 game id, the int32 in-game id of the player booted, then the per-method "a mod hooks this
 * method" bool, sent false. No result payload.
 */
export function writeBootPlayerParams(w: Writer, p: { gameId: number; playerId: number }): void {
  w.int32(p.gameId).int32(p.playerId).bool(false);
}

/**
 * GameCustomMessage(auth, …) — what a mod's `SendGameCustomMessage` sends to its `Server_GameCustomMessage`. READ
 * FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth block the int32 game id, the int32 mod id, the
 * per-method "a mod hooks this method" bool (sent true: only a mod with that hook takes a message), then the payload, an
 * optional string holding the table's XML (`modTableXml`). The reply is an optional string, the table the mod
 * returned. war.app answers 594 in an archived game.
 */
export function writeGameCustomMessageParams(w: Writer, p: { gameId: number; modId: number; payload: string }): void {
  w.int32(p.gameId).int32(p.modId).bool(true).string(p.payload);
}

/**
 * The preset reminders a nudge carries, by the index Nudge sends (#641). war.app has four and sends the
 * text itself; the names are ours, describing each in our own words.
 */
export const NUDGE_MESSAGES = {
  /** Tells the player it is their turn. */
  turn: 0,
  /** A blunt hurry-up. */
  hurry: 1,
  /** Asks politely that they take their turn when they can (the one the client's lobby nudge sends). */
  polite: 2,
  /** Says they are holding the game up. */
  holding_up: 3,
} as const;

export type NudgeMessage = keyof typeof NUDGE_MESSAGES;

interface NudgeParams {
  /** The in-game id of the player nudged. */
  playerId: number;
  gameId: number;
  /** The preset reminder's index (0..3, {@link NUDGE_MESSAGES}). */
  message: number;
}

/**
 * Nudge(auth, …) — remind a player who is holding a game up (#641). READ FROM THE CLIENT BUNDLE's writer,
 * NOT VERIFIED LIVE: after the auth block the int32 in-game id of the player nudged, the int32 game id,
 * then the int32 index of the preset reminder. No result payload.
 */
export function writeNudgeParams(w: Writer, p: NudgeParams): void {
  if (!Number.isInteger(p.message) || p.message < 0 || p.message > 3) {
    throw new RangeError(`A nudge message index is 0..3, not ${p.message}.`);
  }
  w.int32(p.playerId).int32(p.gameId).int32(p.message);
}

/** The page size the client asks GetLadderPlayers and GetLadderGames for (#637). */
export const LADDER_PAGE = 50;

const ladderStart = (start: number): number => {
  if (!Number.isInteger(start) || start < 0) throw new RangeError(`A ladder page start is a whole number from 0, not ${start}.`);
  return start;
};

/**
 * JoinLadder(auth, …) — join a ladder (#637). READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth
 * block the int32 ladder (`LadderEnum`: 0 1v1, 1 2v2, 2 seasonal, 4 3v3), then the int32 number of ladder games to
 * hold at once. The result is one bool: whether joining ended the account's vacation.
 */
export function writeJoinLadderParams(w: Writer, p: { ladder: number; gamesAtOnce: number }): void {
  w.int32(p.ladder).int32(p.gamesAtOnce);
}

/** LeaveLadder(auth, ladder) — leave a ladder (#637; bundle-read, UNVERIFIED live): the int32 ladder. No result. */
export function writeLeaveLadderParams(w: Writer, p: { ladder: number }): void {
  w.int32(p.ladder);
}

/** GetLadderSeason(auth, seasonId) — one ladder season's page (#637; bundle-read, UNVERIFIED live). */
export function writeGetLadderSeasonParams(w: Writer, p: { seasonId: number }): void {
  w.int32(p.seasonId);
}

/** GetLadderPlayers(seasonId, start, 50) — a page of a season's standings, no auth (#637; bundle-read, UNVERIFIED live). */
export function writeGetLadderPlayersParams(w: Writer, p: { seasonId: number; start: number }): void {
  w.int32(p.seasonId).int32(ladderStart(p.start)).int32(LADDER_PAGE);
}

/**
 * GetLadderGames(seasonId, playerId?, start, 50) — a page of a season's games, optionally one player's, no auth (#637;
 * bundle-read, UNVERIFIED live): the int32 season, an optional int32 in-game player id (present flag, then the id),
 * the int32 start and the int32 page size.
 */
export function writeGetLadderGamesParams(w: Writer, p: { seasonId: number; playerId?: number; start: number }): void {
  w.int32(p.seasonId);
  if (p.playerId === undefined) w.bool(false);
  else w.bool(true).int32(p.playerId);
  w.int32(ladderStart(p.start)).int32(LADDER_PAGE);
}

/**
 * GetLadderPlayer(auth, seasonId, playerId, true) — one player's ladder page (#637; bundle-read, UNVERIFIED live): the
 * int32 season, the int32 in-game player id, then a bool the client always sends true.
 */
export function writeGetLadderPlayerParams(w: Writer, p: { seasonId: number; playerId: number }): void {
  w.int32(p.seasonId).int32(p.playerId).bool(true);
}

/**
 * BeginFirstTurn(auth, gameId) — the web client's Begin button in a game whose
 * first turn is a speed race (MoveOrder `NoLuckCycle`): war.app withholds the
 * board until it is pressed, and pressing it starts the player's first-turn
 * timer. READ FROM THE CLIENT'S WRITER, NOT VERIFIED LIVE: after the auth block
 * the client writes the game id alone (no trailing bools). The reply is a
 * present flag then the player's GameStanding (this server reads the board back
 * with GetLatestGameInfo instead of decoding it).
 */
export function writeBeginFirstTurnParams(w: Writer, gameId: number): void {
  w.int32(gameId);
}

/**
 * UnCommit(auth, gameId) — withdraws the account's committed orders for the
 * current turn ("Modify orders" in the client). VERIFIED FROM THE CLIENT
 * BUNDLE's writer, not yet against a live capture: after the auth block only
 * the int32 game id — no trailing bools — and no result payload.
 */
export function writeUnCommitParams(w: Writer, gameId: number): void {
  w.int32(gameId);
}

/** GetEndGameWindowData(auth, gameId) — the parameters after the auth block (#523; the bundle's writer, UNVERIFIED live). */
export function writeGetEndGameWindowDataParams(w: Writer, gameId: number): void {
  w.int32(gameId);
}

/** The page size the client always asks GetInAppNotifications for. */
export const NOTIFICATIONS_PAGE_SIZE = 30;

/**
 * GetInAppNotifications(auth, start, count) — the client's notifications screen (#311). READ FROM THE
 * CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth block the int32 start index (the paging
 * offset), then the int32 page size (the client always sends 30). Reply: GetInAppNotificationsReturn.
 */
export function writeGetInAppNotificationsParams(w: Writer, start: number, count: number = NOTIFICATIONS_PAGE_SIZE): void {
  w.int32(start).int32(count);
}

/** A notification id as war.app sends it back: decimal text. */
export const NOTIFICATION_ID = /^\d{1,20}$/;

/**
 * AcknowledgeInAppNotifications(auth, ids) — marks notifications read (#311). READ FROM THE CLIENT
 * BUNDLE's writer, NOT VERIFIED LIVE: after the auth block a present list (int32 count) of the ids, each
 * a string of decimal text. No result payload: the effect is read back from a later list.
 */
export function writeAcknowledgeInAppNotificationsParams(w: Writer, ids: readonly string[]): void {
  if (ids.length === 0) throw new RangeError('no notification ids');
  for (const id of ids) if (!NOTIFICATION_ID.test(id)) throw new RangeError(`not a notification id: ${JSON.stringify(id)}`);
  w.bool(true).list(ids, (ww, id) => ww.string(id));
}

/**
 * DeleteInAppNotification(auth, id) — deletes one notification (#311), the client's Delete button. READ
 * FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth block one string, the id as decimal
 * text. No result payload; the client treats server error 699 (`InAppNotificationKeyNotFound`) as already
 * deleted. The effect is read back from a later list.
 */
export function writeDeleteInAppNotificationParams(w: Writer, id: string): void {
  if (!NOTIFICATION_ID.test(id)) throw new RangeError(`not a notification id: ${JSON.stringify(id)}`);
  w.string(id);
}

/** The server error DeleteInAppNotification answers for an id it does not hold: already deleted. */
export const NOTIFICATION_NOT_FOUND = 699;

// ---------------------------------------------------------------------------
// Private mail (#629: war.app's "Discussions" of type PrivateDiscussion). Every writer below is READ FROM THE
// 6.09 CLIENT BUNDLE's request writers (protocol 244), NOT VERIFIED LIVE. Player ids are war.app's in-game ids
// (a GameFeed id less its two check digits each end), the id space the client's own account id is in.

/** The most players a mail thread holds (the client's own limit, "at most 21 players"). */
export const MAIL_MAX_PLAYERS = 21;
/** The page size the client's thread view asks GetDiscussion for. */
export const MAIL_PAGE_SIZE = 20;

function checkIds(ids: readonly number[], what: string): void {
  for (const id of ids) if (!Number.isInteger(id) || id <= 0 || id > 0x7fffffff) throw new RangeError(`not a ${what}: ${id}`);
}

function writeOptionalIntList(w: Writer, ids: readonly number[]): void {
  w.bool(true).list(ids, (ww, id) => ww.int32(id));
}

/** The colour a new game group gets: the client's default, "Normal". */
export const GAME_GROUP_COLOUR = 13811880;

/** What CreateGameGroup sends. */
export interface CreateGameGroupParams {
  gameId: number;
  /** The group's name, shown to its members (the client refuses an empty one). */
  name: string;
  /** The members' in-game ids other than me (the client adds the creator). */
  members: readonly number[];
}

/**
 * CreateGameGroup(auth, …) — the client's "Create Game Group": the int32 game id, the name (string), the int32 colour
 * ({@link GAME_GROUP_COLOUR}), then a present, counted list of the other members' int32 in-game ids. Reply: a present
 * flag and the group's first `GameMessage`, whose game-group field is the new group's id. Read from the bundle's
 * writer; UNVERIFIED live.
 */
export function writeCreateGameGroupParams(w: Writer, p: CreateGameGroupParams): void {
  if (p.members.length === 0) throw new RangeError('no members');
  checkIds(p.members, 'player id');
  if (p.name.trim() === '') throw new RangeError('a game group needs a name');
  w.int32(p.gameId).string(p.name).int32(GAME_GROUP_COLOUR);
  writeOptionalIntList(w, p.members);
}

/** What CreatePrivateDiscussion sends. */
export interface CreatePrivateDiscussionParams {
  subject: string;
  /** The recipients' in-game ids (never me). */
  recipients: readonly number[];
  body: string;
  /** 6.09: whether the thread's players may add others later. */
  allowAdditions: boolean;
}

/**
 * CreatePrivateDiscussion(auth, …) — the client's "Send mail": the subject (string), a present list (int32 count) of
 * the recipients' int32 ids, the body (string), an optional list of shared-image strings (sent absent), then the
 * 6.09 "allow adding players" bool. Reply: one int32 with no present flag (the new thread's id, as the client reads it).
 */
export function writeCreatePrivateDiscussionParams(w: Writer, p: CreatePrivateDiscussionParams): void {
  if (p.recipients.length === 0) throw new RangeError('no recipients');
  checkIds(p.recipients, 'player id');
  w.string(p.subject);
  writeOptionalIntList(w, p.recipients);
  w.string(p.body).bool(false).bool(p.allowAdditions);
}

/** A CreatePrivateDiscussion reply's int32 (the new thread's id), or undefined when the reply carries none. */
export function readCreatePrivateDiscussionReturn(body: Reader): number | undefined {
  return body.remaining >= 4 ? body.int32() : undefined;
}

/**
 * AddPlayersToPrivateDiscussion(auth, …) — new in 6.09: the int32 thread id, then a present list (int32 count) of the
 * players' int32 ids. No result payload.
 */
export function writeAddPlayersToPrivateDiscussionParams(w: Writer, discussionId: number, players: readonly number[]): void {
  if (players.length === 0) throw new RangeError('no players');
  checkIds([discussionId], 'thread id');
  checkIds(players, 'player id');
  w.int32(discussionId);
  writeOptionalIntList(w, players);
}

/**
 * DeletePrivateDiscussion(auth, …) — the int32 thread id, then one bool: true when a later reply should bring the
 * thread back to the inbox (the client's "Yes, I want to see replies"), false to leave it for good ("No, permanently
 * remove me from this discussion"). No result payload.
 */
export function writeDeletePrivateDiscussionParams(w: Writer, discussionId: number, restoreOnReply: boolean): void {
  checkIds([discussionId], 'thread id');
  w.int32(discussionId).bool(restoreOnReply);
}

/**
 * MarkPrivateDiscussionUnread(auth, …) — new in 6.10: the int32 thread id. No result payload. The client offers it on
 * private mail to a player in the thread, then closes the thread.
 */
export function writeMarkPrivateDiscussionUnreadParams(w: Writer, discussionId: number): void {
  checkIds([discussionId], 'thread id');
  w.int32(discussionId);
}

/**
 * SearchPrivateDiscussions(auth, …) — the client's "Search Private Mail" with one player: that player's int32 id.
 * Reply: a present flag, then a list (int32 count) of optional `DiscussionInfo`.
 */
export function writeSearchPrivateDiscussionsParams(w: Writer, playerId: number): void {
  checkIds([playerId], 'player id');
  w.int32(playerId);
}

/**
 * CreatePost(auth, …) — a reply to a thread: the int32 thread id, the text (string), an optional list of shared-image
 * strings (sent absent). No result payload: the reply is read back from the thread.
 */
export function writeCreatePostParams(w: Writer, discussionId: number, text: string): void {
  checkIds([discussionId], 'thread id');
  w.int32(discussionId).string(text).bool(false);
}

/** What GetDiscussion asks for. */
export interface GetDiscussionParams {
  discussionId: number;
  /** The index of the first post (0: the first). */
  start: number;
  /** How many posts (the thread view asks 20). */
  count: number;
  /**
   * The last bool: the thread view sends false; the add-players screen, which reads only the thread's players and
   * settings with a count of 1, sends true. What war.app does with it is not named in the bundle.
   */
  headerOnly: boolean;
}

/**
 * GetDiscussion(auth, …) — the int32 thread id, the int32 first post, the int32 count, one bool (see
 * {@link GetDiscussionParams.headerOnly}). Reply: a present flag, then `DiscussionForClient`.
 */
export function writeGetDiscussionParams(w: Writer, p: GetDiscussionParams): void {
  checkIds([p.discussionId], 'thread id');
  if (!Number.isInteger(p.start) || p.start < 0) throw new RangeError(`bad first post: ${p.start}`);
  if (!Number.isInteger(p.count) || p.count < 0 || p.count > 100) throw new RangeError(`bad post count: ${p.count}`);
  w.int32(p.discussionId).int32(p.start).int32(p.count).bool(p.headerOnly);
}

// ---------------------------------------------------------------------------
// Forums (#640: war.app's public, group and other forum "Discussions"). Every writer below is READ FROM THE 6.09
// CLIENT BUNDLE's request writers (protocol 244), NOT VERIFIED LIVE. A forum thread is a Discussion like a mail
// thread: it is read with GetDiscussion and replied to with CreatePost (both above).

/** The page size the client's thread lists ask for (GetForumThreads, SearchForum, GetGroupForumThreads). */
export const FORUM_THREAD_PAGE_SIZE = 50;

/** `DiscussionVote` as ForumVote sends it: the client's up and down buttons, and 0 to take a vote back. */
export const FORUM_VOTE = { clear: 0, up: 1, down: 2 } as const;
export type ForumVoteValue = (typeof FORUM_VOTE)[keyof typeof FORUM_VOTE];

function checkPage(start: number, count: number): void {
  if (!Number.isInteger(start) || start < 0) throw new RangeError(`bad first thread: ${start}`);
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new RangeError(`bad thread count: ${count}`);
}

function writeOptionalForum(w: Writer, forumId: number | null): void {
  if (forumId === null) w.bool(false);
  else {
    checkIds([forumId], 'forum id');
    w.bool(true).int32(forumId);
  }
}

/** What GetForumThreads asks for. */
export interface GetForumThreadsParams {
  /** The forum (GetForums' ids); null: every forum (the client's "All Forums"). */
  forumId: number | null;
  /** The index of the first thread (0: the newest). */
  start: number;
  /** How many (the client asks {@link FORUM_THREAD_PAGE_SIZE}). */
  count: number;
}

/**
 * GetForumThreads(auth, …) — an optional int32 forum id (present flag, then the id; absent for every forum), the int32
 * first thread, the int32 count. Reply: a present flag, then `DiscussionInfos` (a list of optional DiscussionInfo and
 * an int32 total).
 */
export function writeGetForumThreadsParams(w: Writer, p: GetForumThreadsParams): void {
  checkPage(p.start, p.count);
  writeOptionalForum(w, p.forumId);
  w.int32(p.start).int32(p.count);
}

/** What SearchForum asks for. */
export interface SearchForumParams extends GetForumThreadsParams {
  query: string;
}

/** SearchForum(auth, …) — as GetForumThreads with the search text (string) after the forum id. Reply as GetForumThreads'. */
export function writeSearchForumParams(w: Writer, p: SearchForumParams): void {
  checkPage(p.start, p.count);
  writeOptionalForum(w, p.forumId);
  w.string(p.query).int32(p.start).int32(p.count);
}

/** GetGroupForumThreads(auth, …) — the int32 group id, the int32 first thread, the int32 count. Reply as GetForumThreads'. */
export function writeGetGroupForumThreadsParams(w: Writer, p: { groupId: number; start: number; count: number }): void {
  checkIds([p.groupId], 'group id');
  checkPage(p.start, p.count);
  w.int32(p.groupId).int32(p.start).int32(p.count);
}

/**
 * CreateForumThread(auth, …) — the int32 forum id, the subject (string), the body (string), an optional list of
 * shared-image strings (sent absent). Reply: one int32, the new thread's id (read as CreatePrivateDiscussion's).
 */
export function writeCreateForumThreadParams(w: Writer, p: { forumId: number; subject: string; body: string }): void {
  checkIds([p.forumId], 'forum id');
  w.int32(p.forumId).string(p.subject).string(p.body).bool(false);
}

/** ForumVote(auth, …) — the int32 thread id, the int32 post id, the vote as an int32 ({@link FORUM_VOTE}). No result payload. */
export function writeForumVoteParams(w: Writer, discussionId: number, postId: number, vote: ForumVoteValue): void {
  checkIds([discussionId], 'thread id');
  checkIds([postId], 'post id');
  if (vote !== 0 && vote !== 1 && vote !== 2) throw new RangeError(`bad vote: ${vote}`);
  w.int32(discussionId).int32(postId).int32(vote);
}

/** WatchForumThread(auth, …) — the int32 thread id, then one bool: true to watch it, false to stop. No result payload. */
export function writeWatchForumThreadParams(w: Writer, discussionId: number, watch: boolean): void {
  checkIds([discussionId], 'thread id');
  w.int32(discussionId).bool(watch);
}

const checkTournamentId = (id: number): void => {
  if (!Number.isInteger(id) || id <= 0 || id > 0x7fffffff) throw new RangeError(`bad tournament id: ${id}`);
};

/**
 * GetMyTournaments' filter (`warlight.shared.MyTournamentsFilter`, three int32s: the filter type, the count, the sort)
 * and the int32 start index the call adds. Filter types are the client's list (8: active tournaments I did not decline;
 * 3: finished; 0: all); sorts 0 age, 1 name, 2 default.
 */
export interface MyTournamentsParams {
  filterType: number;
  count: number;
  sort: number;
  start: number;
}

/** What the client's Tournaments screen asks for "your tournaments": active, not declined, default sort, all of them. */
export const MY_TOURNAMENTS_ACTIVE: Readonly<MyTournamentsParams> = { filterType: 8, count: 0x7fffffff, sort: 2, start: 0 };

/**
 * GetMyTournaments(auth, …) — a present MyTournamentsFilter (int32 filter type, int32 count, int32 sort), then the int32
 * start index. Reply: a present flag, then `MyTournamentsReturn`. READ FROM THE CLIENT BUNDLE, NOT VERIFIED LIVE.
 */
export function writeGetMyTournamentsParams(w: Writer, p: MyTournamentsParams): void {
  for (const n of [p.filterType, p.count, p.sort, p.start]) {
    if (!Number.isInteger(n) || n < 0 || n > 0x7fffffff) throw new RangeError(`bad tournament filter value: ${n}`);
  }
  w.bool(true).int32(p.filterType).int32(p.count).int32(p.sort).int32(p.start);
}

/**
 * JoinTournament(auth, …) — the int32 tournament id, the int32 team (-1 when the tournament is not a team one), then a
 * bool the client sets when one of the tournament's mods hooks the join (sent false: tournaments with mods are refused).
 * No result payload. READ FROM THE CLIENT BUNDLE, NOT VERIFIED LIVE.
 */
export function writeJoinTournamentParams(w: Writer, p: { tournamentId: number; team: number; modHook: boolean }): void {
  checkTournamentId(p.tournamentId);
  if (!Number.isInteger(p.team) || p.team < -1) throw new RangeError(`bad tournament team: ${p.team}`);
  w.int32(p.tournamentId).int32(p.team).bool(p.modHook);
}

/**
 * GetTournamentChat(auth, …) — the int32 tournament id, a present string holding a message id in decimal (the messages
 * after it: the client sends its last-read id or 0), then the int32 most messages to return (the client asks 21 on
 * opening, 2,000,000,000 for all). Reply: a present flag, then a list of optional `GameMessage`. READ FROM THE CLIENT
 * BUNDLE, NOT VERIFIED LIVE.
 */
export function writeGetTournamentChatParams(w: Writer, p: { tournamentId: number; after: string; count: number }): void {
  checkTournamentId(p.tournamentId);
  if (!/^\d{1,20}$/.test(p.after)) throw new RangeError(`bad tournament chat marker: ${p.after}`);
  if (!Number.isInteger(p.count) || p.count <= 0 || p.count > 2_000_000_000) throw new RangeError(`bad tournament chat count: ${p.count}`);
  w.int32(p.tournamentId).string(p.after).int32(p.count);
}

/** DeclineTournament(auth, …) — the int32 tournament id. No result payload. READ FROM THE CLIENT BUNDLE, NOT VERIFIED LIVE. */
export function writeDeclineTournamentParams(w: Writer, tournamentId: number): void {
  checkTournamentId(tournamentId);
  w.int32(tournamentId);
}

/**
 * GetTournamentDetails(auth, …) — the int32 tournament id, then an optional value the client always sends absent (a
 * nullable written as a present flag and text). Reply: a present flag, then `GetTournamentDetailsReturn`. READ FROM THE
 * CLIENT BUNDLE, NOT VERIFIED LIVE.
 */
export function writeGetTournamentDetailsParams(w: Writer, tournamentId: number): void {
  checkTournamentId(tournamentId);
  w.int32(tournamentId).bool(false);
}

/**
 * SetFavoriteTournament(auth, …) — the int32 tournament id and a bool (true: show it among my favourites). No result
 * payload. READ FROM THE CLIENT BUNDLE, NOT VERIFIED LIVE.
 */
export function writeSetFavoriteTournamentParams(w: Writer, p: { tournamentId: number; favorite: boolean }): void {
  checkTournamentId(p.tournamentId);
  w.int32(p.tournamentId).bool(p.favorite);
}

/**
 * DeclineGame(auth, gameId, modHook) — the lobby's Decline button, which is also how a seated
 * player leaves a game still `WaitingForPlayers` (#217). READ FROM THE CLIENT BUNDLE's writer,
 * NOT VERIFIED LIVE: after the auth block the int32 game id, then one bool the client sets when
 * one of the game's mods hooks the decline (sent false: mod games are refused).
 */
export function writeDeclineGameParams(w: Writer, gameId: number): void {
  w.int32(gameId).bool(false);
}

/**
 * A DeclineGame reply: one bool (no present flag), which the client reads as "the chat messages
 * you sent to this game were removed". `undefined` when the reply carries nothing. Never a
 * success signal: the leave is read back from game state.
 */
export function readDeclineGameReturn(body: Reader): boolean | undefined {
  return body.remaining > 0 ? body.bool() : undefined;
}

/** GetLatestGameInfo(auth, gameId) — the parameters after the auth block. */
export function writeGetLatestGameInfoParams(w: Writer, gameId: number): void {
  w.int32(gameId);
}

/**
 * SendTerritoryPicks(auth, gameId, picks) — verified through the bridge: the
 * game id, a present int list of territory ids in priority order, then two
 * bools the client sends as false.
 */
export function writeSendTerritoryPicksParams(w: Writer, gameId: number, territoryIds: readonly number[]): void {
  w.int32(gameId)
    .bool(true)
    .list(territoryIds, (ww, id) => ww.int32(id))
    .bool(false)
    .bool(false);
}

/**
 * A GetTerritoryPicks result: the result-present flag, then an int32-count list
 * of territory ids in priority order. Absent or null is "no picks".
 */
export function readTerritoryPicks(body: Reader): number[] {
  if (!body.bool()) return [];
  return body.list((r) => r.int32()) ?? [];
}

/**
 * Subscribe(topics) — sent on the push socket, not through `/Services`, and
 * with NO auth block (verified live): a present list of topic strings
 * (`Game.<id>`), then a null string.
 */
export function writeSubscribeParams(w: Writer, topics: readonly string[]): void {
  w.bool(true)
    .list(topics, (ww, t) => ww.string(t))
    .string(null);
}

/** The push topic for a game's updates. */
export const gameTopic = (gameId: number): string => `Game.${gameId}`;

/**
 * A Subscribe result: present flag, then a dict topic → error code
 * (EnumSerialization_ErrorTypes, int32). Absent or null means every topic
 * was accepted; an entry is a refused topic.
 */
export function readSubscribeResult(body: Reader): Map<string, number> {
  if (!body.bool()) return new Map();
  const d = body.dict(
    (r) => r.string() ?? '',
    (r) => r.int32(),
  );
  return d ?? new Map();
}

/** SendChat channel for the whole game (any other value is a team channel: the sender's team). */
export const CHAT_CHANNEL_PUBLIC = -1;

/** The "last seen" chat marker a client that has seen nothing sends (`-1`, as text). */
export const NO_CHAT_MARKER = '-1';

interface GameRefreshParams {
  gameId: number;
  /** Ask for the chat. */
  chat: boolean;
  /** Ask for the rest of the game's details. */
  nonChat: boolean;
  /** The game is a lobby (waiting for players), not one being played. */
  lobby: boolean;
  /**
   * #1041: the client's group chat views, the second dict — per game group it shows, the highest message id it has seen
   * there (decimal text). Absent or empty: no dict.
   */
  groupViews?: ReadonlyMap<number, string>;
  /**
   * #1041: the reactions version, the last value — the highest `GameDetailsAndChat` field 2 the client has received,
   * which it always sends (as decimal text). Absent: sent absent.
   */
  reactionsSince?: string;
}

/**
 * GameRefresh(auth, …) per docs/WEB-PROTOCOL.md (read from the client's serializer; UNVERIFIED live):
 * game id, the chat and non-chat flags, the public and team "last seen" markers (decimal text; a
 * client that has seen nothing sends `-1`), the lobby flag, then two optional dicts of int32 → text (the first absent;
 * the second the game-group chat views, `groupViews`), then since 243 an optional last value, the reactions version
 * the client last received (`reactionsSince`, as text; #1041, read from the client's writer: it always sends it).
 * Reply: `GameDetailsAndChat`, the chat list first.
 */
export function writeGameRefreshParams(w: Writer, p: GameRefreshParams): void {
  if (p.reactionsSince !== undefined && !MESSAGE_ID_TEXT.test(p.reactionsSince)) {
    throw new RangeError(`not a reactions version: ${JSON.stringify(p.reactionsSince)}`);
  }
  for (const v of p.groupViews?.values() ?? []) if (!MESSAGE_ID_TEXT.test(v)) throw new RangeError(`not a message id: ${JSON.stringify(v)}`);
  w.int32(p.gameId).bool(p.chat).bool(p.nonChat).string(NO_CHAT_MARKER).string(NO_CHAT_MARKER).bool(p.lobby).bool(false);
  writeMarkDict(w, p.groupViews);
  if (p.reactionsSince === undefined) w.bool(false);
  else w.bool(true).string(p.reactionsSince);
}

/** A chat read mark: a message id as decimal text, or `-1` (the client's "no mark"). */
export const CHAT_MARK = /^(-1|\d{1,20})$/;

/** What RegisterChatView marks read: per channel, the highest message id seen (decimal text). */
export interface RegisterChatViewParams {
  gameId: number;
  /** The public channel's mark; `-1` (default) marks nothing there. */
  publicMark?: string;
  /** The team channel's mark; `-1` (default) marks nothing there. */
  teamMark?: string;
  /** Per private conversation: the counterpart's in-game id → its mark. Absent or empty: no dict. */
  privateMarks?: ReadonlyMap<number, string>;
  /** Per game group: the group id → its mark. Absent or empty: no dict. */
  groupMarks?: ReadonlyMap<number, string>;
}

function writeMarkDict(w: Writer, marks: ReadonlyMap<number, string> | undefined): void {
  if (!marks || marks.size === 0) {
    w.bool(false);
    return;
  }
  w.bool(true).dict(
    marks,
    (ww, k) => ww.int32(k),
    (ww, v) => ww.string(v),
  );
}

/**
 * RegisterChatView(auth, …) — marks a game's chat read (#311). READ FROM THE CLIENT BUNDLE's writer, NOT
 * VERIFIED LIVE: the int32 game id, the public and team marks (strings of decimal text: the highest message
 * id seen on that channel; the client sends `-1` for a channel it is not marking), then two optional dicts
 * (present flag, int32 count, int32 key, string mark): per private counterpart (in-game id), and per game
 * group. No result payload: the effect is read back from GetMyGames' unread flags.
 */
export function writeRegisterChatViewParams(w: Writer, p: RegisterChatViewParams): void {
  const marks = [p.publicMark, p.teamMark, ...(p.privateMarks?.values() ?? []), ...(p.groupMarks?.values() ?? [])];
  for (const m of marks) if (m !== undefined && !CHAT_MARK.test(m)) throw new RangeError(`not a chat mark: ${JSON.stringify(m)}`);
  w.int32(p.gameId)
    .string(p.publicMark ?? NO_CHAT_MARKER)
    .string(p.teamMark ?? NO_CHAT_MARKER);
  writeMarkDict(w, p.privateMarks);
  writeMarkDict(w, p.groupMarks);
}

/**
 * The "older than" marker of a chat history read when nothing has been received on that channel yet: the
 * client's 9999E14 (its initial lowest-id-received), written as text.
 */
export const OLDEST_CHAT_MARKER = '999900000000000000';

const MESSAGE_ID_TEXT = /^\d{1,20}$/;
function beforeMarker(m: string | undefined): string {
  if (m === undefined) return OLDEST_CHAT_MARKER;
  if (!MESSAGE_ID_TEXT.test(m)) throw new RangeError(`not a message id: ${JSON.stringify(m)}`);
  return m;
}

/** What RetrieveChat asks for: per channel, messages older than the oldest one received (decimal text). */
export interface RetrieveChatParams {
  gameId: number;
  /** The oldest public message id received; absent: none yet ({@link OLDEST_CHAT_MARKER}). */
  publicBefore?: string;
  /** The oldest team message id received; absent: none yet. */
  teamBefore?: string;
}

/**
 * RetrieveChat(auth, …) — the web client's "show older messages" for the public and team channels (#363). READ
 * FROM THE CLIENT BUNDLE's writer: the int32 game id, then per channel the lowest message id the client has
 * received (string; 9999E14 when none). Reply: a result flag, then a list of optional `GameMessage` (as the
 * SendChat reply). GameRefresh with `-1` markers leaves out messages war.app counts as seen (an own team
 * message, seen live 2026-11-19); this read returns them.
 */
export function writeRetrieveChatParams(w: Writer, p: RetrieveChatParams): void {
  w.int32(p.gameId).string(beforeMarker(p.publicBefore)).string(beforeMarker(p.teamBefore));
}

/** What RetrievePrivateMessageHistory asks for: one private conversation's messages older than `before`. */
export interface RetrievePrivateMessageHistoryParams {
  gameId: number;
  /** The oldest message id received in this conversation; absent: none yet. */
  before?: string;
  /** The counterpart's in-game id. */
  counterpart: number;
}

/**
 * RetrievePrivateMessageHistory(auth, …) — the client's history button of one private conversation (#387). READ
 * FROM THE CLIENT BUNDLE's writer: the int32 game id, the lowest message id received in it (string; 9999E14 when
 * none), the counterpart's in-game id (int32). Reply as RetrieveChat's.
 */
export function writeRetrievePrivateMessageHistoryParams(w: Writer, p: RetrievePrivateMessageHistoryParams): void {
  w.int32(p.gameId).string(beforeMarker(p.before)).int32(p.counterpart);
}

/**
 * GetTurns(auth, …) — the client's history slider (#568). READ FROM THE CLIENT BUNDLE's writer: the int32 game id, an
 * optional list of int32 turn indexes (0-based; the client asks 0..n−1, at most 1,000 at a time), then a bool (the client
 * sends true). Reply: a result flag, then `GetTurnsReturn` (the starting standing(s), then each turn's `GameTurn`).
 */
export function writeGetTurnsParams(w: Writer, p: { gameId: number; turns: readonly number[] }): void {
  w.int32(p.gameId).bool(true).list(p.turns, (x, t) => x.int32(t)).bool(true);
}

/** What RetrieveGameGroupMessageHistory asks for: one game group's messages older than `before`. */
export interface RetrieveGameGroupMessageHistoryParams {
  gameId: number;
  /** The oldest message id received in this group; absent: none yet. */
  before?: string;
  /** The group's id. */
  group: number;
}

/**
 * RetrieveGameGroupMessageHistory(auth, …) — the history button of a game group's chat (#697). READ FROM THE CLIENT
 * BUNDLE's writer, the same as RetrievePrivateMessageHistory's: the int32 game id, the lowest message id received in
 * the group (string; 9999E14 when none), the group's int32 id. Reply as RetrieveChat's.
 */
export function writeRetrieveGameGroupMessageHistoryParams(w: Writer, p: RetrieveGameGroupMessageHistoryParams): void {
  w.int32(p.gameId).string(beforeMarker(p.before)).int32(p.group);
}

interface SendChatParams {
  gameId: number;
  text: string;
  /** Team channel; default {@link CHAT_CHANNEL_PUBLIC}. */
  channel?: number;
  /** In-game player id of a private recipient. */
  recipient?: number;
  /** A game group's id (a message to several players; the client then sends channel -1 and no recipient). */
  group?: number;
}

/**
 * SendChat(auth, …) per docs/WEB-PROTOCOL.md (read from the client's
 * serializer; the owner verifies it live): game id, text, channel, optional
 * private recipient, optional game-group id, two marker strings
 * (`-1`: seen nothing), two optional "last seen" dicts (absent). An optional int32 is a
 * present flag then the value.
 */
export function writeSendChatParams(w: Writer, p: SendChatParams): void {
  if (p.group !== undefined && p.recipient !== undefined) throw new RangeError('a message cannot go both to a group and privately');
  w.int32(p.gameId).string(p.text).int32(p.channel ?? CHAT_CHANNEL_PUBLIC);
  if (p.recipient === undefined) w.bool(false);
  else w.bool(true).int32(p.recipient);
  if (p.group === undefined) w.bool(false);
  else {
    checkIds([p.group], 'game group id');
    w.bool(true).int32(p.group);
  }
  // The two chat markers are the last message seen on each channel: war.app parses them as numbers
  // (ParseLongSafe), so a null one is refused (server error 1); a client that has seen nothing sends `-1`.
  w.string(NO_CHAT_MARKER)
    .string(NO_CHAT_MARKER)
    .bool(false)
    .bool(false)
    // Protocol 243 added a last, optional list of strings (the shared images a message carries): absent.
    .bool(false);
}

/**
 * `warlight.shared.ReactionTarget`, one byte: what a SetReaction reacts to. The client sends 0 from a game's chat,
 * 1 from a chat room and 2 from a forum post (its three callers); only a game message is sent here.
 */
export const ReactionTarget = { GameMessage: 0 } as const;

/** The SetReaction refusals the client words (its reaction helper): 639 timed out, the rest "can't react". */
export const REACTION_TIMED_OUT = 639;
export const REACTION_REFUSED: readonly number[] = [773, 774, 17, 333, 5, 421, 430, 425, 443, 424, 428];

interface SetReactionParams {
  /** The message id (decimal text), as GameMessage carries it. */
  messageId: string;
  /** The reaction kind, a `warlight.shared.ReactionType` value (0 thumbs up … 4 angry). */
  type: number;
  /** true: add my reaction of this kind; false: remove it. */
  add: boolean;
}

/**
 * SetReaction(auth, …) — a game chat message's react menu (#634). READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED
 * LIVE: the target (a byte, {@link ReactionTarget}), the message id (a string of decimal text), an int32 the game chat
 * sends as 0 (a forum post sends its thread there), the reaction kind (a byte), then the add flag (false removes).
 * Reply: a present flag, then the message's reactions now (a list of optional `MessageReaction`).
 */
export function writeSetReactionParams(w: Writer, p: SetReactionParams): void {
  if (!MESSAGE_ID_TEXT.test(p.messageId)) throw new RangeError(`not a message id: ${JSON.stringify(p.messageId)}`);
  if (!Number.isInteger(p.type) || p.type < 0 || p.type > 4) throw new RangeError(`not a reaction kind: ${p.type}`);
  w.u8(ReactionTarget.GameMessage).string(p.messageId).int32(0).u8(p.type).bool(p.add);
}

// ---------------------------------------------------------------------------
// Orders (SendOrders, method 74).
//
// VERIFIED 2026-11-12: these layouts match a live client turn commit byte for byte
// (docs/WEB-PROTOCOL.md, Orders; pinned by golden tests in tests/protocol/methods.test.ts).
// writeSendOrdersParams assembles a whole turn commit from them.

/** AttackTransfer mode byte. */
export const AttackTransferMode = { Attack: 1, Transfer: 2, AttackTransfer: 3 } as const;
export type AttackTransferMode = (typeof AttackTransferMode)[keyof typeof AttackTransferMode];

const ORDER_TAG_ATTACK_TRANSFER = 1;
const ORDER_TAG_DEPLOY = 2;

function writeOrderBase(w: Writer, playerId: number): void {
  // playerId, no result, no standing updates
  w.int32(playerId).bool(false).bool(false);
}

interface DeployOrder {
  playerId: number;
  territoryId: number;
  armies: number;
  /** Unknown-purpose flag the client writes after the territory (false in observed use). */
  flag?: boolean;
}

/** Encode a Deploy order (layout verified against a live turn commit). */
export function writeDeployOrder(w: Writer, o: DeployOrder): void {
  w.u8(ORDER_TAG_DEPLOY)
    .int32(o.territoryId)
    .bool(o.flag ?? false)
    .int32(o.armies);
  writeOrderBase(w, o.playerId);
}

const ORDER_TAG_PURCHASE = 24;

/** #332: a purchase order — cities to build on my territories (one order per turn; war.app refuses a second, 599). */
interface PurchaseOrder {
  playerId: number;
  cities: ReadonlyArray<{ territoryId: number; count: number }>;
}

/**
 * Encode a Purchase order (`GameOrderPurchase`, client 6.08.0.2's writer; UNVERIFIED live): tag 24, a present bool,
 * an int32 count of territory → cities entries, each two int32s, then the order base.
 */
export function writePurchaseOrder(w: Writer, o: PurchaseOrder): void {
  w.u8(ORDER_TAG_PURCHASE).bool(true).int32(o.cities.length);
  for (const c of o.cities) w.int32(c.territoryId).int32(c.count);
  writeOrderBase(w, o.playerId);
}

const ORDER_TAG_CUSTOM = 23;
/** The client's caps on a custom order's message and payload (characters). */
const MAX_CUSTOM_MESSAGE = 512;
const MAX_CUSTOM_PAYLOAD = 1024;

/** An order only its mod understands: a line of text players see, and a payload the mod's turn hook reads. */
export interface CustomOrderFields {
  message: string;
  payload: string;
  /** The mod that reads it (the client names it in the order's metadata). */
  modId: number;
  /** The gold it costs; none for a free order. */
  gold?: number;
  /** The turn phase it runs in (a {@link TurnPhase} number); without one it is sent last. */
  phase?: number;
}

const RESOURCE_GOLD = 1;

/**
 * Encode a custom order (`GameOrderCustom`), as the client writes one a mod adds. READ FROM THE CLIENT BUNDLE's writer,
 * NOT VERIFIED LIVE: tag 23, the cost (bool false, or bool true and a dict of resource type → int32: gold is 1), the
 * optional strings message and metadata (`{"ModID":<id>}`), the turn phase (bool false, or bool true and its byte), the
 * optional string payload, then the order base.
 */
export function writeCustomOrder(w: Writer, o: CustomOrderFields & { playerId: number }): void {
  checkCustomText(o);
  w.u8(ORDER_TAG_CUSTOM).bool(o.gold !== undefined);
  if (o.gold !== undefined) w.int32(1).int32(RESOURCE_GOLD).int32(o.gold);
  w.string(o.message).string(JSON.stringify({ ModID: o.modId })).bool(o.phase !== undefined);
  if (o.phase !== undefined) w.u8(o.phase);
  w.string(o.payload);
  writeOrderBase(w, o.playerId);
}

function checkCustomText(o: { message: string; payload: string }): void {
  if (o.message.length > MAX_CUSTOM_MESSAGE) throw new RangeError(`a custom order's message holds at most ${MAX_CUSTOM_MESSAGE} characters`);
  if (o.payload.length > MAX_CUSTOM_PAYLOAD) throw new RangeError(`a custom order's payload holds at most ${MAX_CUSTOM_PAYLOAD} characters`);
}

const ORDER_TAG_PLAY_CUSTOM_CARD = 25;

/** A play of a card a mod added to the game. */
export interface CustomCardPlayFields {
  /** The card's GUID in my hand. */
  cardId: string;
  /** The card's type id in this game (1,000,000 or more). */
  cardType: number;
  message: string;
  payload: string;
  phase: number;
}

/**
 * Encode a play of a mod's card (`GameOrderPlayCardCustom`). READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: tag
 * 25, int32 card type, the optional strings description, metadata (none: the client keeps map annotations there) and
 * payload, the turn phase's byte, the card's GUID, then the order base.
 */
export function writePlayCustomCardOrder(w: Writer, o: CustomCardPlayFields & { playerId: number }): void {
  checkCustomText(o);
  w.u8(ORDER_TAG_PLAY_CUSTOM_CARD).int32(o.cardType).string(o.message).string(null).string(o.payload).u8(o.phase).guid(o.cardId);
  writeOrderBase(w, o.playerId);
}

/** A commander an order takes along: its GUID and its owner's in-game id, as the live board reads them. */
export interface OrderCommander {
  /** The unit's GUID (32 hex digits; dashes allowed). */
  id: string;
  /** In-game id of its owner. */
  owner: number;
}

/** A mod's custom unit an order takes along, written back as the live board reads it. */
export interface OrderUnit extends OrderCommander {
  meta: string;
  health?: number;
}

/** The special-unit tag of a CustomSpecialUnit: an optional int32 (its health), its metadata, then the GUID and owner. */
const SPECIAL_UNIT_CUSTOM = 6;

/** The special-unit tag of a Commander (`warlight.shared.Commander`, from the bundle; docs/WEB-PROTOCOL.md). */
const SPECIAL_UNIT_COMMANDER = 1;

interface AttackTransferOrder {
  playerId: number;
  from: number;
  to: number;
  /** Armies sent; with {@link byPercent} the percentage (1–100) of what can move when the order runs. */
  armies: number;
  /** 1 Attack Only, 2 Transfer Only, 3 AttackTransfer (default). */
  mode?: AttackTransferMode;
  byPercent?: boolean;
  /** Treat teammates' territories as enemies (attack them). */
  attackTeammates?: boolean;
  /** Take this commander along (the client writes it in the order's Armies as a special unit). */
  commander?: OrderCommander;
  /** Take these custom units along. */
  units?: readonly OrderUnit[];
}

/**
 * Encode an AttackTransfer order. The layout is verified against a live turn commit (mode 3, no
 * options); the option bytes (mode 1/2, byPercent, attackTeammates, a commander in the Armies)
 * follow the client bundle's writer and are UNVERIFIED live (#165).
 */
export function writeAttackTransferOrder(w: Writer, o: AttackTransferOrder): void {
  w.u8(ORDER_TAG_ATTACK_TRANSFER)
    .bool(o.attackTeammates ?? false)
    .u8(o.mode ?? AttackTransferMode.AttackTransfer)
    .bool(o.byPercent ?? false)
    .int32(o.from)
    // Armies: not fogged, count, then the special units (count byte; each a tag, a GUID, an owner)
    .bool(false)
    .int32(o.armies);
  const units = o.units ?? [];
  const count = units.length + (o.commander ? 1 : 0);
  if (count > 255) throw new Error('an order takes at most 255 special units along');
  w.u8(count);
  if (o.commander) w.u8(SPECIAL_UNIT_COMMANDER).guid(o.commander.id).int32(o.commander.owner);
  for (const u of units) {
    w.u8(SPECIAL_UNIT_CUSTOM).bool(u.health !== undefined);
    if (u.health !== undefined) w.int32(u.health);
    w.string(u.meta).guid(u.id).int32(u.owner);
  }
  w.int32(o.to);
  writeOrderBase(w, o.playerId);
}

/**
 * The card plays this server can encode, by order tag. VERIFIED 2026-11-12
 * (docs/PLAN-CARDS-PUSH.md): Reinforcement (5) live, golden-pinned; Order Priority, Order Delay
 * and Blockade follow the same layout with the fields read from the client. The targeted cards
 * (Spy 6, Airlift 12, Gift 13, Diplomacy 14, Sanctions 15, Reconnaissance 16, Surveillance 17;
 * PLAN-TEAMS part D) are read from the bundle's `GameOrderPlayCard<X>` writers and golden-pinned,
 * but UNVERIFIED live (V9): no commit carrying one has been sent. Bomb (20, `GameOrderPlayCardBomb`)
 * and Emergency Blockade (8, `GameOrderPlayCardAbandon`) likewise: each writes one int32 territory.
 */
const CardPlayTag = {
  EmergencyBlockade: 8,
  Reinforcement: 5,
  Spy: 6,
  OrderPriority: 10,
  OrderDelay: 11,
  Airlift: 12,
  Gift: 13,
  Diplomacy: 14,
  Sanctions: 15,
  Reconnaissance: 16,
  Surveillance: 17,
  Blockade: 18,
  Bomb: 20,
} as const;
export type CardPlayKind = keyof typeof CardPlayTag;

/** The card plays that take targets (PLAN-TEAMS part D): `warapp_submit_turn` resolves their fields. */
export const TARGETED_CARD_PLAYS: ReadonlySet<CardPlayKind> = new Set([
  'Spy',
  'Airlift',
  'Gift',
  'Diplomacy',
  'Sanctions',
  'Reconnaissance',
  'Surveillance',
  'Bomb',
  'EmergencyBlockade',
]);

/**
 * The card plays whose encoding is read from the bundle but not yet sent live (V9): the preview warns
 * and the result carries `cardPlayCheck`. Airlift left it once verified live 2026-11-16 (#296), Diplomacy
 * once verified live 2026-11-18 (#369: played through warapp_submit_turn, read in force on later boards),
 * Reconnaissance once war.app accepted it live 2026-11-20 (#443: a turn with the play committed, no error;
 * withdrawn before it resolved, so the reveal itself is not yet seen), and Gift once verified live 2026-11-23
 * (#435: played through warapp_submit_turn to a teammate; after the turn resolved the territory was the
 * teammate's and the card had left the team hand), and Sanctions once verified live 2026-12-11 (played through
 * warapp_submit_turn, the card read back; after the turn resolved it had left the hand and was read in effect on its
 * target, whose income the plan then cut by the card's percentage).
 */
const VERIFIED_CARD_PLAYS: ReadonlySet<CardPlayKind> = new Set<CardPlayKind>(['Airlift', 'Diplomacy', 'Reconnaissance', 'Gift', 'Sanctions']);
export const UNVERIFIED_CARD_PLAYS: ReadonlySet<CardPlayKind> = new Set(
  [...TARGETED_CARD_PLAYS].filter((kind) => !VERIFIED_CARD_PLAYS.has(kind)),
);

/** A card play's own fields (what each card needs is checked by {@link writeCardPlayOrder}). */
export interface CardPlayFields {
  /** Blockade, Emergency Blockade, Bomb, Reconnaissance and Gift: the territory. */
  target?: number;
  /** Spy, Sanctions: the target player; Gift: the recipient (in-game ids). */
  player?: number;
  /** Diplomacy: the two players who may not attack each other (in-game ids). */
  players?: readonly [number, number];
  /** Surveillance: the bonus. */
  bonus?: number;
  /** Airlift: the territory the armies leave, the one they land on, and how many. */
  from?: number;
  to?: number;
  armies?: number;
  /** Airlift: my commander goes too (written in the Armies as one special unit). */
  commander?: OrderCommander;
}

interface CardPlayOrder extends CardPlayFields {
  playerId: number;
  card: CardPlayKind;
  /** The card instance GUID (32 hex digits; dashes allowed). */
  cardId: string;
}

function need<T>(v: T | undefined, card: CardPlayKind, what: string): T {
  if (v === undefined) throw new Error(`A ${card} card play needs ${what}.`);
  return v;
}

/**
 * Encode a play-card order: the tag, the card's own fields in the order the bundle's writer puts
 * them, the card instance GUID in .NET byte order, then the player id and two false bools.
 * Blockade, Emergency Blockade, Bomb, Reconnaissance: the territory. Spy, Sanctions: the player. Surveillance: the bonus.
 * Gift: the recipient, then the territory. Diplomacy: the two players. Airlift: a present
 * `Armies` (not fogged, the count, the special units: none, or my commander — as an AttackTransfer
 * writes it), the from
 * territory, a legacy army count the client leaves 0, the to territory. Throws when a card's
 * fields are missing.
 */
export function writeCardPlayOrder(w: Writer, o: CardPlayOrder): void {
  w.u8(CardPlayTag[o.card]);
  switch (o.card) {
    case 'Blockade':
    case 'EmergencyBlockade':
    case 'Bomb':
    case 'Reconnaissance':
      w.int32(need(o.target, o.card, 'a target territory'));
      break;
    case 'Spy':
    case 'Sanctions':
      w.int32(need(o.player, o.card, 'a target player'));
      break;
    case 'Surveillance':
      w.int32(need(o.bonus, o.card, 'a target bonus'));
      break;
    case 'Gift': {
      const player = need(o.player, o.card, 'a recipient player');
      w.int32(player).int32(need(o.target, o.card, 'a territory'));
      break;
    }
    case 'Diplomacy': {
      const [a, b] = need(o.players, o.card, 'two players');
      w.int32(a).int32(b);
      break;
    }
    case 'Airlift':
      if (o.from === undefined || o.to === undefined || o.armies === undefined) {
        throw new Error('An Airlift card play needs from, to and armies.');
      }
      w.bool(true).bool(false).int32(o.armies);
      if (o.commander) w.u8(1).u8(SPECIAL_UNIT_COMMANDER).guid(o.commander.id).int32(o.commander.owner);
      else w.u8(0);
      w.int32(o.from).int32(0).int32(o.to);
      break;
    default:
      break;
  }
  w.guid(o.cardId);
  writeOrderBase(w, o.playerId);
}

const ORDER_TAG_DISCARD = 9;

interface DiscardOrder {
  playerId: number;
  /** The card instance GUID (32 hex digits; dashes allowed). */
  cardId: string;
}

/**
 * Encode a discard order (`GameOrderDiscard`): tag 9, the card instance GUID in
 * .NET byte order, then the order base. VERIFIED against the client bundle's
 * writer (the tag, the GUID, the order base), not yet against a live commit.
 */
export function writeDiscardOrder(w: Writer, o: DiscardOrder): void {
  w.u8(ORDER_TAG_DISCARD);
  w.guid(o.cardId);
  writeOrderBase(w, o.playerId);
}

/** One order of a turn, as a tool builds it (the player id is supplied per turn). */
export type TurnOrder =
  | { kind: 'deploy'; territoryId: number; armies: number }
  | {
      kind: 'move';
      from: number;
      to: number;
      armies: number;
      mode?: AttackTransferMode;
      byPercent?: boolean;
      attackTeammates?: boolean;
      commander?: OrderCommander;
      units?: readonly OrderUnit[];
    }
  | (CardPlayFields & {
      kind: 'card';
      card: CardPlayKind;
      cardId: string;
      /**
       * Order Delay only (#186): the move (0-based, among this turn's moves in their order) the card
       * is written above. The move count, or absent, writes it after every move — the only
       * live-verified position; a smaller index is UNVERIFIED live (docs/WEB-PROTOCOL.md).
       */
      beforeMove?: number;
    })
  | { kind: 'discard'; cardId: string }
  /** #332: cities to build (a commerce game that allows them). */
  | { kind: 'purchase'; cities: ReadonlyArray<{ territoryId: number; count: number }> }
  /** An order of a mod the game runs (a mod plugin builds it, src/mod-sdk.ts). */
  | (CustomOrderFields & { kind: 'custom' })
  | (CustomCardPlayFields & { kind: 'custom-card' });

/**
 * The `warlight.shared.TurnPhase` each order runs in. war.app refuses a turn
 * whose orders are out of phase order with error 10 `OrdersInIncorrectOrder`
 * (VERIFIED live 2026-11-12: `[OrderPriority, Reinforcement, deploys]` was
 * accepted, `[Reinforcement, OrderPriority, …]` refused). Order Delay runs in
 * the attack/transfer phase (50) — VERIFIED live 2026-11-12: placed with Order
 * Priority (phase 12) it was refused with error 10. Discards run first (phase 10,
 * from the bundle's `GameOrderDiscard.Vd`).
 */
export const TurnPhase = {
  /** #332, bundle (`GameOrderPurchase`), UNVERIFIED live: a commerce game's purchase, before every other order. */
  Purchases: 0,
  Discards: 10,
  OrderPriorityCards: 12,
  /** Spy, Reconnaissance and Surveillance (bundle, UNVERIFIED live). */
  SpyingCards: 15,
  ReinforcementCards: 20,
  Deploys: 25,
  /** Bundle (`GameOrderPlayCardBomb`), UNVERIFIED live: after the deploys, before every move. */
  BombCards: 30,
  /** Bundle (`GameOrderPlayCardAbandon`), UNVERIFIED live: the Emergency Blockade, before Airlift and the attacks. */
  EmergencyBlockadeCards: 37,
  /** Bundle, UNVERIFIED live: after the deploys, before the attacks. */
  AirliftCards: 43,
  /** Bundle, UNVERIFIED live. */
  GiftCards: 47,
  Attacks: 50,
  BlockadeCards: 60,
  /** Bundle, UNVERIFIED live. */
  DiplomacyCards: 75,
  /** Bundle, UNVERIFIED live. */
  SanctionsCards: 80,
  /**
   * Not a phase of war.app's: a custom order that names none, which the client's order check skips (bundle, UNVERIFIED
   * live). It sorts last here, where the client's append puts it.
   */
  CustomOrders: 1000,
} as const;

const CARD_PHASE: Readonly<Record<CardPlayKind, number>> = {
  OrderPriority: TurnPhase.OrderPriorityCards,
  OrderDelay: TurnPhase.Attacks,
  Reinforcement: TurnPhase.ReinforcementCards,
  Blockade: TurnPhase.BlockadeCards,
  Bomb: TurnPhase.BombCards,
  EmergencyBlockade: TurnPhase.EmergencyBlockadeCards,
  Spy: TurnPhase.SpyingCards,
  Reconnaissance: TurnPhase.SpyingCards,
  Surveillance: TurnPhase.SpyingCards,
  Airlift: TurnPhase.AirliftCards,
  Gift: TurnPhase.GiftCards,
  Diplomacy: TurnPhase.DiplomacyCards,
  Sanctions: TurnPhase.SanctionsCards,
};

/** The turn phase an order runs in. */
export function turnPhaseOf(o: TurnOrder): number {
  if (o.kind === 'deploy') return TurnPhase.Deploys;
  if (o.kind === 'move') return TurnPhase.Attacks;
  if (o.kind === 'discard') return TurnPhase.Discards;
  if (o.kind === 'purchase') return TurnPhase.Purchases;
  if (o.kind === 'custom') return o.phase ?? TurnPhase.CustomOrders;
  if (o.kind === 'custom-card') return o.phase;
  return CARD_PHASE[o.card];
}

/**
 * Turn-phase order, and within one phase the card plays after the other orders (so an Order
 * Delay, phase 50, follows every AttackTransfer: the shape of the 2026-11-12 live commit that
 * verified phase 50). The phase is VERIFIED; an Order Delay ahead of a move in phase 50 is
 * UNVERIFIED live (the client bundle lets a player raise it among the moves and its validator
 * refuses only a phase that goes down, but no such commit has been sent), so it is written there
 * only when its order asks (`beforeMove`, #186; docs/WEB-PROTOCOL.md).
 */
function compareTurnOrders(a: TurnOrder, b: TurnOrder): number {
  return turnPhaseOf(a) - turnPhaseOf(b) || Number(a.kind.endsWith('card')) - Number(b.kind.endsWith('card'));
}

/**
 * The orders in the sequence SendOrders writes them: turn-phase order ({@link compareTurnOrders}),
 * then each Order Delay that names a `beforeMove` short of the move count lifted out and written
 * just above that move (#186 — the bundle's Order Delay order carries no position field, so its
 * place in the list is its position; UNVERIFIED live). Several placed above one move keep their
 * given order. Throws on a `beforeMove` on any other card, or one outside 0..moves.
 */
function sendOrderSequence(orders: readonly TurnOrder[]): TurnOrder[] {
  const moveCount = orders.filter((o) => o.kind === 'move').length;
  const placed = new Map<TurnOrder, number>();
  for (const o of orders) {
    if (o.kind !== 'card' || o.beforeMove === undefined) continue;
    if (o.card !== 'OrderDelay') throw new Error(`Only an Order Delay takes a position among the moves, not ${o.card}.`);
    if (!Number.isInteger(o.beforeMove) || o.beforeMove < 0 || o.beforeMove > moveCount) {
      throw new Error(`Order Delay beforeMove ${o.beforeMove} is outside the turn's ${moveCount} moves (0–${moveCount}).`);
    }
    if (o.beforeMove < moveCount) placed.set(o, o.beforeMove);
  }
  const sorted = orders.filter((o) => !placed.has(o)).sort(compareTurnOrders);
  if (!placed.size) return sorted;
  const out: TurnOrder[] = [];
  let move = 0;
  for (const o of sorted) {
    if (o.kind === 'move') {
      for (const [card, at] of placed) if (at === move) out.push(card);
      move++;
    }
    out.push(o);
  }
  return out;
}

/**
 * SendOrders(auth, …) — verified against a live turn commit: the game id, a
 * present order list (int32 count, then per order a present flag and the
 * order), the turn number (GameFeed `numberOfTurns` + 1), then two bools the
 * client sends as false. Orders are written in turn-phase order (a stable
 * sort, so orders of one phase keep their given order, card plays after
 * the rest): discards, Order Priority and Reinforcement plays, then every deploy, then
 * the moves (AttackTransfers, mode 3 unless the move sets another) followed by any Order Delay
 * plays (or one written above a chosen move, `beforeMove`, UNVERIFIED live: {@link sendOrderSequence}),
 * then any Blockade plays. The targeted cards (UNVERIFIED live, V9) take the bundle's phases: Spy,
 * Reconnaissance and Surveillance with the early cards (15), Bomb (30), Emergency Blockade (37), Airlift
 * (43) and Gift (47) between the deploys and the moves, Diplomacy (75) and Sanctions (80) last. A mod's orders
 * run in the phase they name; those that name none follow everything.
 */
export function writeSendOrdersParams(
  w: Writer,
  gameId: number,
  playerId: number,
  orders: readonly TurnOrder[],
  turnNumber: number,
): void {
  const sorted = sendOrderSequence(orders);
  w.int32(gameId).bool(true).int32(sorted.length);
  for (const o of sorted) {
    w.bool(true);
    if (o.kind === 'card') {
      const { kind: _kind, beforeMove: _beforeMove, ...play } = o;
      writeCardPlayOrder(w, { playerId, ...play });
    } else if (o.kind === 'discard') {
      writeDiscardOrder(w, { playerId, cardId: o.cardId });
    } else if (o.kind === 'purchase') {
      writePurchaseOrder(w, { playerId, cities: o.cities });
    } else if (o.kind === 'custom') {
      writeCustomOrder(w, { playerId, ...o });
    } else if (o.kind === 'custom-card') {
      writePlayCustomCardOrder(w, { playerId, ...o });
    } else if (o.kind === 'deploy') {
      writeDeployOrder(w, { playerId, territoryId: o.territoryId, armies: o.armies });
    } else {
      const { kind: _kind, ...move } = o;
      writeAttackTransferOrder(w, { playerId, ...move });
    }
  }
  w.int32(turnNumber).bool(false).bool(false);
}

// ---------------------------------------------------------------------------
// Templates and creating games (#635). Every layout here is READ FROM THE CLIENT BUNDLE's writer (protocol 244,
// client 6.09), golden-pinned, UNVERIFIED live (docs/WEB-PROTOCOL.md "Templates and creating games").

/**
 * `warlight.shared.GetTemplatesType` as the client sends it: 2, the account's own saved templates (the client's
 * "My Templates" list and its template picker). The enum's other values are unnamed in the bundle and never sent.
 */
export const MY_TEMPLATES = 2;

/** GetTemplates(auth, type) — the type as one byte (the client always sends {@link MY_TEMPLATES}). */
export function writeGetTemplatesParams(w: Writer, type: number = MY_TEMPLATES): void {
  w.u8(type);
}

/** The most template ids one GetTemplatesByID asks for here. */
export const MAX_TEMPLATE_IDS = 50;

/** GetTemplatesByID(auth, ids) — a present list (int32 count) of int32 template ids. */
export function writeGetTemplatesByIdParams(w: Writer, ids: readonly number[]): void {
  if (ids.length === 0) throw new RangeError('no template ids');
  if (ids.length > MAX_TEMPLATE_IDS) throw new RangeError(`at most ${MAX_TEMPLATE_IDS} template ids`);
  for (const id of ids) if (!Number.isInteger(id) || id <= 0) throw new RangeError(`not a template id: ${id}`);
  w.bool(true).list(ids, (ww, id) => ww.int32(id));
}

/**
 * GetTemplate(templateId, level) — NO auth block: the int32 template id, then a bool the client sets when it asks
 * for a single-player level rather than a template (sent false). Reply: a present flag, then a GameTemplate.
 * war.app answers 264 or 540 for a template that does not exist (the client: "It may have been deleted").
 */
export function writeGetTemplateParams(w: Writer, templateId: number): void {
  if (!Number.isInteger(templateId) || templateId <= 0) throw new RangeError(`not a template id: ${templateId}`);
  w.int32(templateId).bool(false);
}

/** The server errors GetTemplate answers for a template that does not exist. */
export const TEMPLATE_NOT_FOUND: ReadonlySet<number> = new Set([264, 540]);

/** `warlight.shared.coins.FreeModGameState`, by value (the client's own names). */
export const FREE_MOD_GAME_STATE: Readonly<Record<number, string>> = { 1: 'Available', 2: 'Reserved', 3: 'Used' };

/** A `warlight.shared.coins.FreeModGameStatus`, as its reader reads it. */
export interface FreeModGameStatus {
  /** When the free game comes back (the client: "You get another …"), when war.app says. */
  availableAgain: Date | null;
  /** Coins a mod game costs per player invited without the free game. */
  coinsPerPlayer: number;
  /** The game holding (or that used) the free game. */
  gameId: number | null;
  /** That game's name (the account's own game: still free text). */
  gameName: string | null;
  /** The state: 1 Available, 2 Reserved (held by a game not started; given back if it is deleted or starts with only members), 3 Used. */
  state: number;
}

/**
 * GetFreeModGameStatus(auth) takes nothing after the auth block. Its result: the present flag, then an optional
 * date (a present flag, then the date), an int32 (coins per player), an optional int32 game id, a string (the
 * game's name) and the int32 state. Absent is `undefined`.
 */
export function readFreeModGameStatus(body: Reader): FreeModGameStatus | undefined {
  if (!body.bool()) return undefined;
  const availableAgain = body.bool() ? body.date() : null;
  const coinsPerPlayer = body.int32();
  const gameId = body.bool() ? body.int32() : null;
  const gameName = body.string();
  const state = body.int32();
  return { availableAgain, coinsPerPlayer, gameId, gameName, state };
}

/**
 * CreateGameInviteCode(auth, seats) — an optional int32 (a present flag, then the value): the client sends the
 * template's invite count when it creates a game from a template's "Invite a friend", and nothing from its
 * create-game screen. Reply: a present flag, then a GameInviteCode.
 */
export function writeCreateGameInviteCodeParams(w: Writer, seats?: number): void {
  if (seats === undefined) {
    w.bool(false);
    return;
  }
  if (!Number.isInteger(seats) || seats < 1 || seats > 1000) throw new RangeError(`not a seat count: ${seats}`);
  w.bool(true).int32(seats);
}

/** A `warlight.shared.GameInviteCode`, as its reader reads it. */
export interface GameInviteCode {
  /** The code (what a CreateGame's start settings carry). */
  code: string | null;
  /** A date war.app sends with it (its meaning is not named in the client: UNVERIFIED). */
  date: Date | null;
  /** A game id, when the code is already bound to one. */
  gameId: number | null;
  /** Two int32s the client does not show (UNVERIFIED). */
  n3: number;
  n4: number;
}

/** A CreateGameInviteCode result: the present flag, then a string, a date, an optional int32 and two int32s. */
export function readGameInviteCode(body: Reader): GameInviteCode | undefined {
  if (!body.bool()) return undefined;
  const code = body.string();
  const date = body.date();
  const gameId = body.bool() ? body.int32() : null;
  return { code, date, gameId, n3: body.int32(), n4: body.int32() };
}

/** An invite code as this server accepts one back: letters, digits, `-` and `_`, 4–64 characters. */
export const INVITE_CODE = /^[A-Za-z0-9_-]{4,64}$/;

/** One seat a CreateGame invites (`warlight.shared.PlayerInvite`). */
export interface PlayerInviteParam {
  /**
   * Who: a player's in-game id as decimal text, or the client's own markers `OpenSeat@warlight.net` (an open
   * seat) and `AI@warlight.net` (an AI).
   */
  invite: string;
  /** The team (-1: none). */
  team: number;
  /** A start slot (a custom scenario's); absent here. */
  slot?: number;
}

/** The client's marker for an open seat. */
export const OPEN_SEAT_INVITE = 'OpenSeat@warlight.net';
/** The client's marker for an AI seat. */
export const AI_INVITE = 'AI@warlight.net';

const INVITE_TEXT = /^(\d{1,12}|OpenSeat@warlight\.net|AI@warlight\.net)$/;

/** What CreateGame sends after the auth block. */
export interface CreateGameParams {
  players: readonly PlayerInviteParam[];
  /** The template's AtStartDivideIntoTeamsOf (0: no random teams), as the client sends it. */
  teamsOf: number;
  /** The GameStartSettings record (its type byte first), built by `buildStartSettings` (src/templates.ts). */
  settings: Uint8Array;
}

/**
 * CreateGame(auth, players, teamsOf, settings) — a present list (int32 count) of present `PlayerInvite` records
 * (the invite as a string, an optional int32 slot, the int32 team), the int32 AtStartDivideIntoTeamsOf, then a
 * present GameStartSettings record. Reply: a present flag, then CreateGameReturn.
 */
export function writeCreateGameParams(w: Writer, p: CreateGameParams): void {
  for (const pl of p.players) {
    if (!INVITE_TEXT.test(pl.invite)) throw new RangeError(`not an invite: ${JSON.stringify(pl.invite)}`);
    if (!Number.isInteger(pl.team) || pl.team < -1) throw new RangeError(`not a team: ${pl.team}`);
  }
  if (!Number.isInteger(p.teamsOf) || p.teamsOf < 0) throw new RangeError(`not a team size: ${p.teamsOf}`);
  if (p.settings[0] !== 2) throw new RangeError('the settings are not a GameStartSettings record');
  w.bool(true).list(p.players, (ww, pl) => {
    ww.bool(true).string(pl.invite);
    if (pl.slot === undefined) ww.bool(false);
    else ww.bool(true).int32(pl.slot);
    ww.int32(pl.team);
  });
  w.int32(p.teamsOf).bool(true).raw(p.settings);
}

/** A `warlight.shared.CreateGameReturn`: the new game's id, and whether creating it ended the account's vacation. */
export interface CreateGameReturn {
  gameId: number;
  vacationEnded: boolean;
}

/** A CreateGame result: the present flag, then an int32 game id and a bool. Absent is `undefined`. */
export function readCreateGameReturn(body: Reader): CreateGameReturn | undefined {
  if (!body.bool()) return undefined;
  return { gameId: body.int32(), vacationEnded: body.bool() };
}

/**
 * A quickmatch template's setting (`warlight.shared.quickmatch.QuickmatchPlayerTemplateSetting`, #638): which
 * kinds of quickmatch game it is played in. Read from the client bundle; the names are the client's.
 */
export const QUICKMATCH_TEMPLATE_SETTINGS = {
  on: 1,
  off: 2,
  real_time_only: 3,
  multi_day_only: 4,
} as const;

export type QuickmatchTemplateSetting = keyof typeof QUICKMATCH_TEMPLATE_SETTINGS;

/** Quickmatch settings as SetQuickmatchSettings sends them (#638). */
export interface QuickmatchSettingsParams {
  /** How many multi-day quickmatch games the client lets war.app start (0 = off; the client caps it at 10). */
  multiDayGames: number;
  /** The coin wager range (the client sends max ≥ min). */
  minCoins: number;
  maxCoins: number;
  /** Template id → setting (1, 3 or 4: the client leaves "off" templates out); `null` sends no dict. */
  templates: ReadonlyArray<readonly [number, number]> | null;
  /** The client's "new templates on by default" box. */
  newTemplatesOnByDefault: boolean;
  /** The real-time speed (0 normal, 1 blitz, 2 any; `QuickmatchSpeed`). */
  speed: number;
}

/**
 * SetQuickmatchSettings(auth, …) — #638. READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED LIVE: after the auth
 * block the int32 multi-day game count, the int32 minimum and maximum coin wager, the template dict (present flag,
 * int32 count, then per template an int32 id and its setting as one byte), the "new templates on by default"
 * bool, then the real-time speed as one byte. No result payload.
 */
export function writeSetQuickmatchSettingsParams(w: Writer, p: QuickmatchSettingsParams): void {
  w.int32(p.multiDayGames).int32(p.minCoins).int32(p.maxCoins);
  if (p.templates === null) w.bool(false);
  else {
    w.bool(true).int32(p.templates.length);
    for (const [id, setting] of p.templates) {
      if (![1, 2, 3, 4].includes(setting)) throw new RangeError(`A quickmatch template setting is 1..4, not ${setting}.`);
      w.int32(id).u8(setting);
    }
  }
  w.bool(p.newTemplatesOnByDefault).u8(p.speed);
}

/**
 * GetQuickmatchTemplates(auth, flag) — #638. The client's voting screen sends the flag false (its create-game and
 * tournament template pickers send true); this server sends what the voting screen sends.
 */
export function writeGetQuickmatchTemplatesParams(w: Writer): void {
  w.bool(false);
}

/** GetQuickmatchTemplateVotes(auth, templateId) — #638: who voted for one template. */
export function writeGetQuickmatchTemplateVotesParams(w: Writer, templateId: number): void {
  w.int32(templateId);
}

/**
 * SetQuickmatchTemplateVotes(auth, templateId, votes) — #638. READ FROM THE CLIENT BUNDLE's writer, NOT VERIFIED
 * LIVE: the int32 template id, then the int32 number of my votes on it (the client offers 0..3). No result payload.
 */
export function writeSetQuickmatchTemplateVotesParams(w: Writer, templateId: number, votes: number): void {
  if (!Number.isInteger(votes) || votes < 0 || votes > 3) throw new RangeError(`Quickmatch votes are 0..3, not ${votes}.`);
  w.int32(templateId).int32(votes);
}

/** GetTemplateLengths(templateIds) — #638, no auth block: the int list (present flag, int32 count, int32 ids). */
export function writeGetTemplateLengthsParams(w: Writer, templateIds: readonly number[]): void {
  w.bool(true).int32(templateIds.length);
  for (const id of templateIds) w.int32(id);
}

/** The page size the client asks a quickmatch leaderboard in. */
export const QUICKMATCH_LEADERBOARD_PAGE = 50;

/**
 * GetQuickmatchLeaderboards(category, start, count) — #638, no auth block: the category as a nullable string
 * ("Global", "MD", "RT", "1v1", "Team", "FFA" or "Template <id>"), the int32 start index, then the int32 count
 * (the client sends 50).
 */
export function writeGetQuickmatchLeaderboardsParams(w: Writer, category: string, start: number, count = QUICKMATCH_LEADERBOARD_PAGE): void {
  w.string(category).int32(start).int32(count);
}
