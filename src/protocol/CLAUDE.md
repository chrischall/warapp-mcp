# src/protocol/ — warapp-mcp

What is true of the client protocol, the bundle reader and its dialect. The repo-wide rules are in the root `CLAUDE.md`.

- **The decoder speaks protocol 246 (client v6.11.0.1) and derives the client's names (#340).** Every build renames
  the reader's methods and helpers, so `src/protocol/dialect.ts` derives them from the bundle (classes by registered
  type name, the haxe Input and BinaryReader methods by what they read, the Serializer/SharedUtility/MessagePump/
  Enumerable helpers by canonical form; never runs bundle code); `BundleInterpreter` uses the derived names, falling
  back to the built-in v6.07 ones when any role is missing, and `verifyDialect` still probes the derived helpers
  (`helperClass`, `requiredHelpers` by role). Two more names are found, not assumed, since 6.10 renamed both: the class table
  (`parseBundle`: the one registering the most dotted type names; `W`, `X` in 6.10, `W` again in 6.11) and every class's reader static
  (`bundleReader`: `Ha`, `Ka` in 6.10, `La` in 6.11). A build whose board reader cannot be found is refused at load, so a recorded build
  stands in. A class's constructor is the last `function Cls(` before its registration (`definitions`): the client's bundled
  libraries reuse some 250 of its minified names ahead of it. The derivation's tables are keyed by the bundle's names: they
  are null-prototype, and a bundle naming a dialect class or member `constructor`/`__proto__`/`prototype` is refused
  (`DialectError` → `InterpError` 'forbidden' → `dialect-mismatch`). The derivation and `verifyDialect` share one load
  deadline (`maxLoadMillis`, default 15 s of this thread's CPU time, `interpreterClock`, so a busy host does not count; past it `InterpError` 'budget' → `dialect-unverified`); every definition is
  parsed with `parseExpressionIn` (its own slice of the source, never acorn at an offset of the whole one-line bundle,
  which scans back to the line start on every parse); each read is also capped in what it allocates
  (`maxAllocations`, `DEFAULT_MAX_ALLOCATIONS`). Every hand-written encoder, the `Method` table (every bump renumbered it) and
  the positional readers are 246's (246 put the number of random teams near the front of `GameInfo`, `GameTemplate` and the start, game and tournament settings; 244 and 245 changed no layout this server reads, only method ids); a bundle whose readers default to another protocol (`bundleProtocol`) is refused
  at load (`protocol-mismatch`, a stand-in refusal like a dialect one), since war.app answers in the protocol a
  request declares. The pin (`KNOWN_GOOD_BUNDLE`) is 639337824281277863. war.app's CDN serves a build by version only
  while Cloudflare still caches its exact URL (the origin ignores `?v=`: `docs/CLIENT-RELEASES.md`).
  **The last build that worked stands in first (the owner, 2026-11-17: fall back gracefully).** A bundle is recorded in
  `<dataDir>/bundle/known-good.json` (version, digest, `verifiedAt`; newest first, `MAX_KNOWN_GOOD` (3); 0600, atomic,
  path-locked; a file that does not parse is never overwritten) once a live board decodes with it, every byte read and the
  standing read (`readLatestBoard` in `src/tools/live-context.ts` → `markDecoded`, once per loaded bundle). A refused current
  client is stood in for by the recorded builds, newest first, then the pin — each only with its digest, from the cache or
  downloaded by version; every recorded build's copy is kept on disk. A current client that fails the content check
  (`registersClasses`: no `<table>["<dotted type>"] = <var>;` registration, whitespace allowed as the interpreter's scan allows it) is
  refused the same way (2026-12-15: a new build failed it and every live tool failed with it), but never cached, so it is
  downloaded and checked again when the stand-in's window ends. The window is `<dataDir>/bundle/stand-in.json`
  (`refusedVersion`, `since`: when that client was first refused here; a newer refused client restarts it, a client that loads
  closes it) and `report().standIn` (`version`, `refusedVersion`, `since`, `reason`): `warapp_session_status` and
  `warapp_healthcheck` report it, and `warapp_plan_turn`, `warapp_check_plan` and the `warapp_submit_turn` preview lead their
  warnings with `standInLine`. While one stands in, a reply that does not decode with it (bytes left over, a frame or layout
  error) or comes in another protocol version (`ProtocolVersionError`) is `StandInClosedError` (war.app no longer answers the
  old build; #340), never a board. Hosted, `MCP_DATA_DIR` holds both files like the cache.
  **The archive (2026-12-31, `bundle-archive.ts`).** mcp-host saves a hosted data directory as one snapshot and refuses it over
  256 MiB; the child can then go back to an old one, its builds gone, and the CDN never serves an old build. So every build seen,
  refused ones and ones that fail the content check included (not an HTML page), is saved in the background (a stand-in too, unless it came from the archive), gzip, as
  `client-builds/<version>.<sha256>.js.gz`: hosted in mcp-host's blob store (written `retain=permanent`, signed here because
  mcp-utils' `put` expires after 30 days and cannot list), locally in the data directory; a host with no blob store keeps none.
  A `.decoded` marker says a live board decoded with it. There is no index file: the listing is the index. Kept: the current
  build, the pin and the last `KEEP_DECODED_BUILDS` (3) that decoded, then the newest up to `MAX_ARCHIVED_BUILDS` (8) and
  `MAX_ARCHIVE_BYTES` (48 MiB). Stand-in order: recorded builds, the pin, any other verified copy on disk, then the archive
  (decoded first); the archive also serves when the page or the CDN cannot be read. Every copy is loaded only when it hashes to its digest.
  A read waits at most `ARCHIVE_TIMEOUT_MS` (20 s) and the first failure ends the archive's part in that load; a failed save is one stderr
  line and is tried again by the next load. The blob store is shared by the registration's users: a build is public, and names no account.
  How and when war.app ships clients, which protocols it still accepts (223–243 on 2026-11-17; older get error 48
  `ClientOutOfDate`, which `WarappRpc` throws as `ClientOutOfDateError`, as it does 49 `ClientVersionTooHigh`) and the checklist for a protocol bump are in `docs/CLIENT-RELEASES.md`; what each changed is
  in `docs/WEB-PROTOCOL.md` "Protocol 243" to "Protocol 246".
