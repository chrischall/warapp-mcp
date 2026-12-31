# Changelog

## [0.50.0](https://github.com/chrischall/warapp-mcp/compare/v0.49.0...v0.50.0) (2026-12-31)


### Features

* keep every war.app client build in storage that outlives the data directory ([#1136](https://github.com/chrischall/warapp-mcp/issues/1136)) ([13a03ef](https://github.com/chrischall/warapp-mcp/commit/13a03eff78603ee0eae135a45fc976184716d3af))
* **plan:** show how likely each attack on a player is once they may add armies ([#1145](https://github.com/chrischall/warapp-mcp/issues/1145)) ([a85461d](https://github.com/chrischall/warapp-mcp/commit/a85461d0490c09bc0f17286af12eb471a9e63ba6))


### Bug Fixes

* **calibration:** show what my Recon and Spy cards revealed when rebuilding a finished game's view ([#1143](https://github.com/chrischall/warapp-mcp/issues/1143)) ([3d65105](https://github.com/chrischall/warapp-mcp/commit/3d651052597bea23e6e651b13e6f7e7898e24419))
* keep cached client builds compressed, and archive stand-in builds too ([#1142](https://github.com/chrischall/warapp-mcp/issues/1142)) ([9c3cf43](https://github.com/chrischall/warapp-mcp/commit/9c3cf434ff219e2c086f53c1ceea8d8d593fe3f6))
* store decision logs and board caches packed, so the hosted server's data is saved again ([#1139](https://github.com/chrischall/warapp-mcp/issues/1139)) ([2246e0d](https://github.com/chrischall/warapp-mcp/commit/2246e0d394af2498dfb6ceb6a081d34a8a6346c7))

## [0.49.0](https://github.com/chrischall/warapp-mcp/compare/v0.48.0...v0.49.0) (2026-12-31)


### Features

* speak war.app's 6.11 client (protocol 246) ([#1135](https://github.com/chrischall/warapp-mcp/issues/1135)) ([c3d1eca](https://github.com/chrischall/warapp-mcp/commit/c3d1eca5ab78bdc133aa8747cc992c58ae3925b8))

## [0.48.0](https://github.com/chrischall/warapp-mcp/compare/v0.47.1...v0.48.0) (2026-12-30)


### Features

* **chat:** check a promise against the orders you mean to submit, before the turn is committed ([#1133](https://github.com/chrischall/warapp-mcp/issues/1133)) ([3d305df](https://github.com/chrischall/warapp-mcp/commit/3d305df750aa3d813a7bbff3e43a181bcdf05311))


### Bug Fixes

* **deps:** Bump @fetchproxy/server from 3.9.0 to 3.10.0 in the production-dependencies group ([#1131](https://github.com/chrischall/warapp-mcp/issues/1131)) ([cdacc3c](https://github.com/chrischall/warapp-mcp/commit/cdacc3cf723666c4f6c76ed67cf060ab6bb838b7))

## [0.47.1](https://github.com/chrischall/warapp-mcp/compare/v0.47.0...v0.47.1) (2026-12-23)


### Bug Fixes

* **calibration:** score an opponent's estimated income without its card armies ([#1127](https://github.com/chrischall/warapp-mcp/issues/1127)) ([d1d1377](https://github.com/chrischall/warapp-mcp/commit/d1d1377fbc1b124e353dd25a490752d4a5fadfe7))
* **deps:** bump @chrischall/mcp-utils to 3.17.1 ([#1125](https://github.com/chrischall/warapp-mcp/issues/1125)) ([f1e345b](https://github.com/chrischall/warapp-mcp/commit/f1e345b6f9859bb52d226d28bd18242b056ff4fb))
* **deps:** bump the MCP SDK to 2.6.0 ([#1128](https://github.com/chrischall/warapp-mcp/issues/1128)) ([ff56988](https://github.com/chrischall/warapp-mcp/commit/ff5698868adaf1a459d220afb3ed5cda6d7dfb20))
* **tracker:** armies that marched out of a territory I then took no longer read as an opponent's income ([#1129](https://github.com/chrischall/warapp-mcp/issues/1129)) ([577bddb](https://github.com/chrischall/warapp-mcp/commit/577bddb72db915746d06ab2b3afd12ae49adda18))

## [0.47.0](https://github.com/chrischall/warapp-mcp/compare/v0.46.3...v0.47.0) (2026-12-18)


### Features

* **notes:** read your private player notes and show them beside the advice ([#1123](https://github.com/chrischall/warapp-mcp/issues/1123)) ([e022593](https://github.com/chrischall/warapp-mcp/commit/e02259328ece6ed1c458fd947205bcfee6d43bd2))
* **surrender:** never suggest or send a surrender that hands my seat to an AI ([#1120](https://github.com/chrischall/warapp-mcp/issues/1120)) ([fceb7b2](https://github.com/chrischall/warapp-mcp/commit/fceb7b22bb06d6092682d579cf7a9c662644e88e))


### Bug Fixes

* **deps:** Bump the production-dependencies group with 2 updates ([#1115](https://github.com/chrischall/warapp-mcp/issues/1115)) ([c365a34](https://github.com/chrischall/warapp-mcp/commit/c365a34148d3e09ef1799beca62ae8d55efe89d0))
* **surrender:** keep the old yourLandBecomes field in the surrender preview ([#1122](https://github.com/chrischall/warapp-mcp/issues/1122)) ([90fb78a](https://github.com/chrischall/warapp-mcp/commit/90fb78a52ee367797a0c122542fbb5b5669f4d98))

## [0.46.3](https://github.com/chrischall/warapp-mcp/compare/v0.46.2...v0.46.3) (2026-12-16)


### Bug Fixes

* **scout:** scout players again, with every ranked format; show pictures in mail and forums, and a ladder's mods ([#1111](https://github.com/chrischall/warapp-mcp/issues/1111)) ([531e9cc](https://github.com/chrischall/warapp-mcp/commit/531e9cc98f0310fe3673dde4be16fdf17561966f))

## [0.46.2](https://github.com/chrischall/warapp-mcp/compare/v0.46.1...v0.46.2) (2026-12-15)


### Bug Fixes

* **chat:** read the private conversations I have, not the eight lowest seats, in a big game ([#1109](https://github.com/chrischall/warapp-mcp/issues/1109)) ([64f8c22](https://github.com/chrischall/warapp-mcp/commit/64f8c22627c5cd99839083fdc5d967851fd72048))

## [0.46.1](https://github.com/chrischall/warapp-mcp/compare/v0.46.0...v0.46.1) (2026-12-15)


### Bug Fixes

* **mods:** show your chat before you answer an alliance, warn of waiting proposals, and name mod cards ([#1107](https://github.com/chrischall/warapp-mcp/issues/1107)) ([d1c98c9](https://github.com/chrischall/warapp-mcp/commit/d1c98c9ae1dc631585e52be9e8165018b23ee0d2))

## [0.46.0](https://github.com/chrischall/warapp-mcp/compare/v0.45.0...v0.46.0) (2026-12-15)


### Features

* **check:** return only what changed when a plan is checked again in the same turn ([#1106](https://github.com/chrischall/warapp-mcp/issues/1106)) ([af94457](https://github.com/chrischall/warapp-mcp/commit/af94457b253404392f82a78db8c45ec3c95b2fd8))
* **mods:** support war.app mods through plugins, in orders, checks and the plan ([#1102](https://github.com/chrischall/warapp-mcp/issues/1102)) ([793dadd](https://github.com/chrischall/warapp-mcp/commit/793daddfb8b1fd1b03843ad7192a3cf7af52867f))
* **planner:** go on the offensive from any army lead in a free-for-all, not only at 3x ([#1105](https://github.com/chrischall/warapp-mcp/issues/1105)) ([e120401](https://github.com/chrischall/warapp-mcp/commit/e120401685aaa35d9fd3ce368fd88d75707285aa))


### Bug Fixes

* **mods:** read which attacks won, so recent events count the land I captured ([#1104](https://github.com/chrischall/warapp-mcp/issues/1104)) ([e19ede2](https://github.com/chrischall/warapp-mcp/commit/e19ede2c171f967cc5982ccd01bb1b2671df5962))

## [0.45.0](https://github.com/chrischall/warapp-mcp/compare/v0.44.0...v0.45.0) (2026-12-15)


### Features

* **board:** show what a mod's custom unit fights as, like 6.10's Starting Tank ([#1099](https://github.com/chrischall/warapp-mcp/issues/1099)) ([2c0bb80](https://github.com/chrischall/warapp-mcp/commit/2c0bb80d663c5777de33df4b1f3efa50a6077fac))
* speak war.app's 6.10 client, mark mail unread, and show who is online in a clan ([#1097](https://github.com/chrischall/warapp-mcp/issues/1097)) ([447887e](https://github.com/chrischall/warapp-mcp/commit/447887e84a8a136b97c36c610aaa135593d63b6c))


### Bug Fixes

* **bundle:** a client that fails the content check is stood in for by the last build that worked ([#1095](https://github.com/chrischall/warapp-mcp/issues/1095)) ([524739b](https://github.com/chrischall/warapp-mcp/commit/524739b7d827ec73fd8af325c167e4a4fd7118ae))
* **deps:** take mcp-utils 3.14.0, so an action that never reached war.app says so plainly ([#1100](https://github.com/chrischall/warapp-mcp/issues/1100)) ([535dcbd](https://github.com/chrischall/warapp-mcp/commit/535dcbdb386277c381781068de89664491748dd1))

## [0.44.0](https://github.com/chrischall/warapp-mcp/compare/v0.43.1...v0.44.0) (2026-12-14)


### Features

* a free-for-all plan says which opponent leads on income and how sure it is ([#1091](https://github.com/chrischall/warapp-mcp/issues/1091)) ([f649ae9](https://github.com/chrischall/warapp-mcp/commit/f649ae96f9c59e23680a742f685a8b7c9596595a))


### Bug Fixes

* a background turn queue's progress counts the brief a waiting warapp_job_status has just been given ([#1086](https://github.com/chrischall/warapp-mcp/issues/1086)) ([2ed799f](https://github.com/chrischall/warapp-mcp/commit/2ed799fc53ba4d7b52a0e8fd466f899bb7a1d7c0))
* **chat:** a truce draft to the player who may really be leading warns before you send it ([#1094](https://github.com/chrischall/warapp-mcp/issues/1094)) ([65e5c7d](https://github.com/chrischall/warapp-mcp/commit/65e5c7d1f805e673a944adb4f0370e1bb7d8cacd))
* **estimates:** armies lost taking a hold of mine no longer read as the attacker's income ([#1090](https://github.com/chrischall/warapp-mcp/issues/1090)) ([a970aef](https://github.com/chrischall/warapp-mcp/commit/a970aef2e43e77cc89e59d58b8c0f6a26ee8e393))
* **my-games:** a game my seat has left never reads as waiting on others; every game says where it stands ([#1088](https://github.com/chrischall/warapp-mcp/issues/1088)) ([64ecdd2](https://github.com/chrischall/warapp-mcp/commit/64ecdd2ce9f0c1d0c57fae479285bdabbe5c7531))

## [0.43.1](https://github.com/chrischall/warapp-mcp/compare/v0.43.0...v0.43.1) (2026-12-13)


### Bug Fixes

* a cancelled turn queue lists the game it was planning in `more`, and each brief says how long it took ([#1082](https://github.com/chrischall/warapp-mcp/issues/1082)) ([f5b2b75](https://github.com/chrischall/warapp-mcp/commit/f5b2b757efee31ba0d997007290658f3f9081fdd))
* a turn queue's game list read refreshes the boot warnings in warapp_session_status ([#1084](https://github.com/chrischall/warapp-mcp/issues/1084)) ([106f74e](https://github.com/chrischall/warapp-mcp/commit/106f74e6cafab7cfd3611a876f51e20dd2ea45b3))

## [0.43.0](https://github.com/chrischall/warapp-mcp/compare/v0.42.3...v0.43.0) (2026-12-13)


### Features

* run a turn queue or turn plan as a background job, with status and cancel tools ([#1081](https://github.com/chrischall/warapp-mcp/issues/1081)) ([47f6af9](https://github.com/chrischall/warapp-mcp/commit/47f6af9d17eea2b8238bd149f91388df53411bea))


### Bug Fixes

* **tracker:** an opponent's deploy orders in view now count as the least it deployed that turn ([#1080](https://github.com/chrischall/warapp-mcp/issues/1080)) ([76858ab](https://github.com/chrischall/warapp-mcp/commit/76858ab3dad77559a7a1d6c6754c192974651941))


### Refactor

* **planner:** give no memo key to an array with holes, even beside extra keys ([#1077](https://github.com/chrischall/warapp-mcp/issues/1077)) ([661e1fb](https://github.com/chrischall/warapp-mcp/commit/661e1fb3bd646a5c190a9731e7bd82c34c1bd7ad))

## [0.42.3](https://github.com/chrischall/warapp-mcp/compare/v0.42.2...v0.42.3) (2026-12-12)


### Bug Fixes

* **hosted:** check_plan compares each order set with one plan instead of making the plan again ([#1075](https://github.com/chrischall/warapp-mcp/issues/1075)) ([ad2b90c](https://github.com/chrischall/warapp-mcp/commit/ad2b90c41b3fca0e11b0b80a7d6d4c0d8e997447))

## [0.42.2](https://github.com/chrischall/warapp-mcp/compare/v0.42.1...v0.42.2) (2026-12-12)


### Bug Fixes

* **hosted:** check_plan reuses the plan plan_turn just made, and the card plans keep to their 20 s budget ([#1071](https://github.com/chrischall/warapp-mcp/issues/1071)) ([5bd1e02](https://github.com/chrischall/warapp-mcp/commit/5bd1e029d98dfff5d1bf705578af6f761f532f7a))
* **hosted:** processing a finished game no longer blocks the server (my_games held it up to 5 s) ([#1074](https://github.com/chrischall/warapp-mcp/issues/1074)) ([d67937d](https://github.com/chrischall/warapp-mcp/commit/d67937dd8f688ff2cb4a07a217b6314c0b6b28e9))
* **planner:** still try the Blockade plan when another card search was cut short ([#1073](https://github.com/chrischall/warapp-mcp/issues/1073)) ([9080319](https://github.com/chrischall/warapp-mcp/commit/908031990acd9c4cfa66745535c76d9357c62f54))

## [0.42.1](https://github.com/chrischall/warapp-mcp/compare/v0.42.0...v0.42.1) (2026-12-11)


### Bug Fixes

* **hosted:** never keep an empty headroom answer from a caught failure, and log plan workers' memory in full ([#1070](https://github.com/chrischall/warapp-mcp/issues/1070)) ([88ab66e](https://github.com/chrischall/warapp-mcp/commit/88ab66e9b99fd3c0ae9259cba37b3e73a8c56abc))
* **hosted:** plan and check big boards 2-7x faster, with the same answers ([#1069](https://github.com/chrischall/warapp-mcp/issues/1069)) ([8fbf5b0](https://github.com/chrischall/warapp-mcp/commit/8fbf5b0d80c241c9c6e9591cce1c6c56accb7dce))
* **hosted:** run check_plan's comparison, commander checks and submit checks in the plan worker ([#1066](https://github.com/chrischall/warapp-mcp/issues/1066)) ([dc201b5](https://github.com/chrischall/warapp-mcp/commit/dc201b5bec8e3ef25de268f26fd807ef778420ea))
* **hosted:** run plans in two worker threads, so one game's plan never waits behind another's ([#1068](https://github.com/chrischall/warapp-mcp/issues/1068)) ([3cb4cd5](https://github.com/chrischall/warapp-mcp/commit/3cb4cd5d4552b8f56feeb989a32fa18e225cda9a))
* **hosted:** say when a headroom table could not be made, never read it as no border falling ([#1067](https://github.com/chrischall/warapp-mcp/issues/1067)) ([ff4f682](https://github.com/chrischall/warapp-mcp/commit/ff4f6827cef25216eafdb433550b3473950d834e))
* **writes:** refuse a write whose call was cancelled before anything is sent ([#1063](https://github.com/chrischall/warapp-mcp/issues/1063)) ([ea2daa1](https://github.com/chrischall/warapp-mcp/commit/ea2daa1b5cf3583518ca808485baf14a232e9256))

## [0.42.0](https://github.com/chrischall/warapp-mcp/compare/v0.41.0...v0.42.0) (2026-12-11)


### Features

* **hosted:** log a blocked main thread while the block lasts, naming the call that started it ([#1060](https://github.com/chrischall/warapp-mcp/issues/1060)) ([3ee78e8](https://github.com/chrischall/warapp-mcp/commit/3ee78e86680e5773ef81a6e9128d80577c13653a))
* **planner:** plan the Airlift, Bomb and Blockade cards in the worker thread, within a 20 s budget ([#1055](https://github.com/chrischall/warapp-mcp/issues/1055)) ([199fa0d](https://github.com/chrischall/warapp-mcp/commit/199fa0d84e846ee0af857b4d1f78b5ecb6e3ec52))


### Bug Fixes

* **planner:** plan big foggy turns faster: skip the bonus scan for a capture that completes no bonus ([#1054](https://github.com/chrischall/warapp-mcp/issues/1054)) ([2792b7c](https://github.com/chrischall/warapp-mcp/commit/2792b7c9920878ef6618a6162439500fee3cd66d))
* **planner:** say an Airlift plan is partial when the time budget skips its two-card pairing ([#1059](https://github.com/chrischall/warapp-mcp/issues/1059)) ([dd9adbf](https://github.com/chrischall/warapp-mcp/commit/dd9adbfd482b04c5491a5e69311acacc65b0cdb9))


### Performance

* **planner:** cap the finish-off pressure sizings at 256 combinations, not 1024, so big foggy turns plan 2-4x faster ([#1061](https://github.com/chrischall/warapp-mcp/issues/1061)) ([29af63a](https://github.com/chrischall/warapp-mcp/commit/29af63a61f9517940b9a07e790cafe0086b86a5f))
* **planner:** work out the headroom table's move-order slots directly, not by walking every round ([#1058](https://github.com/chrischall/warapp-mcp/issues/1058)) ([010fabf](https://github.com/chrischall/warapp-mcp/commit/010fabfc0d5387abea7ac5a2945c95480d12a438))

## [0.41.0](https://github.com/chrischall/warapp-mcp/compare/v0.40.0...v0.41.0) (2026-12-11)


### Features

* **hosted:** log each tool call's duration and any blocked event loop, to find where hosted calls hang ([#1049](https://github.com/chrischall/warapp-mcp/issues/1049)) ([80a8209](https://github.com/chrischall/warapp-mcp/commit/80a8209a47a2b394baa7429b145e41dc0355f2a0))
* **planner:** plan in a worker thread, so a long plan never holds other calls and a timeout or cancel stops it ([#1052](https://github.com/chrischall/warapp-mcp/issues/1052)) ([2425832](https://github.com/chrischall/warapp-mcp/commit/242583208ea3938025d55d136843b7fb5495fa9a))


### Bug Fixes

* **chat:** send the reactions version the client sends on the chat read, so reactions on group messages can come back ([#1046](https://github.com/chrischall/warapp-mcp/issues/1046)) ([44bfe75](https://github.com/chrischall/warapp-mcp/commit/44bfe75a830304592691a4b1bccde0215d06a218))
* **turn-queue:** let a long turn queue yield and stop, so other calls are answered while it plans ([#1050](https://github.com/chrischall/warapp-mcp/issues/1050)) ([7ab032d](https://github.com/chrischall/warapp-mcp/commit/7ab032deced418e0bed7bd8e0e5e668a86902728))

## [0.40.0](https://github.com/chrischall/warapp-mcp/compare/v0.39.1...v0.40.0) (2026-12-11)


### Features

* **chat:** add a debug_reactions option to warapp_get_chat that shows where war.app sends a message's reactions ([#1044](https://github.com/chrischall/warapp-mcp/issues/1044)) ([484615e](https://github.com/chrischall/warapp-mcp/commit/484615e47fca77b222df3210e3d7f91962dcc2ac))


### Bug Fixes

* **chat:** stop warning that reactions are unverified, now that adding and removing one is verified live ([#1042](https://github.com/chrischall/warapp-mcp/issues/1042)) ([1bb62f3](https://github.com/chrischall/warapp-mcp/commit/1bb62f30c5b4ef8bf1af63c0d3e508807a7f2ccd))

## [0.39.1](https://github.com/chrischall/warapp-mcp/compare/v0.39.0...v0.39.1) (2026-12-11)


### Bug Fixes

* **cards:** stop warning that a Sanctions play is unverified, now that it is verified live ([#1037](https://github.com/chrischall/warapp-mcp/issues/1037)) ([f4ad6af](https://github.com/chrischall/warapp-mcp/commit/f4ad6afe177a6988ee55c76417dc5d3352dab1f6))
* **chat:** say when the inbox's unchanged answer skipped games war.app shows read ([#1034](https://github.com/chrischall/warapp-mcp/issues/1034)) ([15160e1](https://github.com/chrischall/warapp-mcp/commit/15160e145185435922e04de6ad38e48204f5794c))
* **chat:** show reactions on messages the history reads bring back, and let a removal through when the read shows none ([#1035](https://github.com/chrischall/warapp-mcp/issues/1035)) ([238da2e](https://github.com/chrischall/warapp-mcp/commit/238da2e81250128faa4fe1978d630621019364d9))
* **planner:** read an opponent with no bonus at the game's own base income, not at least 5 ([#1040](https://github.com/chrischall/warapp-mcp/issues/1040)) ([2a0be55](https://github.com/chrischall/warapp-mcp/commit/2a0be5590fbd00eeb288ad953ac8588d3655323d))


### Documentation

* **teams:** say team vision is verified live, and that a teammate's vision card reveals to the team ([#1038](https://github.com/chrischall/warapp-mcp/issues/1038)) ([063f101](https://github.com/chrischall/warapp-mcp/commit/063f1019a07beaebed302cfc5eacfd47c33b22ad))

## [0.39.0](https://github.com/chrischall/warapp-mcp/compare/v0.38.0...v0.39.0) (2026-12-11)


### Features

* **cards:** list every card in effect and cancel attacks a Diplomacy card blocks ([#1016](https://github.com/chrischall/warapp-mcp/issues/1016)) ([f30d41b](https://github.com/chrischall/warapp-mcp/commit/f30d41bcdc539fa6c72938454f6393f2a34d869a))
* **chat:** give each message its id, advise a reaction, and flag chat that arrives mid-turn ([#1017](https://github.com/chrischall/warapp-mcp/issues/1017)) ([0121aca](https://github.com/chrischall/warapp-mcp/commit/0121acaa662a1c4e7d10b22b412c341b16e18794))
* **chat:** link territory and bonus names by default ([#1004](https://github.com/chrischall/warapp-mcp/issues/1004)) ([986ab01](https://github.com/chrischall/warapp-mcp/commit/986ab0163423515ca8a1cde8cbea7dd4aaa52d83))
* **chat:** mark read what the inbox returned, and answer short when nothing changed ([#1023](https://github.com/chrischall/warapp-mcp/issues/1023)) ([f737ab3](https://github.com/chrischall/warapp-mcp/commit/f737ab34f7c2c4ec3913a19ad912d422e82e59c4))
* **close-game:** close several finished games in one call ([#1021](https://github.com/chrischall/warapp-mcp/issues/1021)) ([c74b452](https://github.com/chrischall/warapp-mcp/commit/c74b45282568e12725385256a18a54fd61d0922b))
* **my-games:** mark games my seat has left and keep their stale plans out of triage ([#1018](https://github.com/chrischall/warapp-mcp/issues/1018)) ([0c79810](https://github.com/chrischall/warapp-mcp/commit/0c79810bb9682d10bdc2950227883c42d4a3467a))
* **outlook:** hopeless at half the strongest side, after 2 solid turns or 3 calibrated, shown every turn ([#1003](https://github.com/chrischall/warapp-mcp/issues/1003)) ([284dfaf](https://github.com/chrischall/warapp-mcp/commit/284dfafc6c38e99617921173b0f46850146b5a8a))
* **plan:** name a big border deploy that rests on a fog-prior guess ([#1013](https://github.com/chrischall/warapp-mcp/issues/1013)) ([f9e4423](https://github.com/chrischall/warapp-mcp/commit/f9e44231421b6480a3cc0c57c74288b6aedbf48d))
* **plan:** scale the thin-read strike warning by the armies at risk ([#1012](https://github.com/chrischall/warapp-mcp/issues/1012)) ([3668e36](https://github.com/chrischall/warapp-mcp/commit/3668e3665c0e4e96a3d1dbeebcb7c78907b9fdb9))
* **relations:** amend a live truce's terms from this turn on, keeping earlier turns judged by the old terms ([#998](https://github.com/chrischall/warapp-mcp/issues/998)) ([#1033](https://github.com/chrischall/warapp-mcp/issues/1033)) ([aab4d67](https://github.com/chrischall/warapp-mcp/commit/aab4d67a2e2c04c915bb83f49bf2ccb595eb5d4a))
* **relations:** reverse a truce break the partner approved after the fact ([#1014](https://github.com/chrischall/warapp-mcp/issues/1014)) ([4aefd15](https://github.com/chrischall/warapp-mcp/commit/4aefd15734954438955f9b5ded19cc55b4973d7e))
* **state:** download this hosted server's own state as a bundle behind a signed link ([#813](https://github.com/chrischall/warapp-mcp/issues/813)) ([#1026](https://github.com/chrischall/warapp-mcp/issues/1026)) ([8907458](https://github.com/chrischall/warapp-mcp/commit/89074582832058f90036472a6dca0995c34ff0ef))


### Bug Fixes

* **boot:** count each player's banked time when gating a boot and listing leavers before a surrender ([#1011](https://github.com/chrischall/warapp-mcp/issues/1011)) ([#1032](https://github.com/chrischall/warapp-mcp/issues/1032)) ([0285a39](https://github.com/chrischall/warapp-mcp/commit/0285a390c3f27bb1068a6f659a321bf623acc109))
* **deps:** Bump the production-dependencies group with 3 updates ([#1001](https://github.com/chrischall/warapp-mcp/issues/1001)) ([537ccfc](https://github.com/chrischall/warapp-mcp/commit/537ccfc0e3a8ec0659f73c13a3a67cd9ada102fe))
* **game:** read each player's boot clock (turn clock + bank) from the game details ([#1010](https://github.com/chrischall/warapp-mcp/issues/1010)) ([b73247e](https://github.com/chrischall/warapp-mcp/commit/b73247e2896d82e913aa382fa06e7529529db38d))
* **mods:** show what the turn's orders gave when reading this turn's captures ([#860](https://github.com/chrischall/warapp-mcp/issues/860)) ([#1027](https://github.com/chrischall/warapp-mcp/issues/1027)) ([37c9a1d](https://github.com/chrischall/warapp-mcp/commit/37c9a1d4b3c15b9cd40bf70c1b1c487b6df50e71))
* **plan:** judge a bonus completion through an opponent's territory on the armies it loses ([#1015](https://github.com/chrischall/warapp-mcp/issues/1015)) ([dc78eba](https://github.com/chrischall/warapp-mcp/commit/dc78ebab8aa3be9c217153e203856d8ab9fbb10a))
* **planner:** a losing read the surrender line calls thin no longer shortens payback ([#1008](https://github.com/chrischall/warapp-mcp/issues/1008)) ([3f428c5](https://github.com/chrischall/warapp-mcp/commit/3f428c5d83e70d159366b2a1d5a8d161890103e7))
* **planner:** an opponent that took my land is not a quiet border ([#1007](https://github.com/chrischall/warapp-mcp/issues/1007)) ([0708100](https://github.com/chrischall/warapp-mcp/commit/07081004087228167d27bda248aa5e4a89923602))
* **plan:** say how each opponent's income estimate was calibrated ([#1009](https://github.com/chrischall/warapp-mcp/issues/1009)) ([1e518f2](https://github.com/chrischall/warapp-mcp/commit/1e518f24802a12050ce7499b2e99a8dcb71e1023))
* **plan:** structured: true carries the facts and strategy blocks asked for ([#1005](https://github.com/chrischall/warapp-mcp/issues/1005)) ([5df7312](https://github.com/chrischall/warapp-mcp/commit/5df731241b5fc91f5b9e458f48b890e414ba9f97))
* **team:** a bonus merely shared with a teammate is no longer a teammate conflict ([#1006](https://github.com/chrischall/warapp-mcp/issues/1006)) ([fdff7e4](https://github.com/chrischall/warapp-mcp/commit/fdff7e416d57f2259f902c6c0485d47f4e59c572))
* **turn-order:** count a surrendered or booted seat an AI now plays among the players who move ([#1020](https://github.com/chrischall/warapp-mcp/issues/1020)) ([a7de467](https://github.com/chrischall/warapp-mcp/commit/a7de46744ddb35329ddbe601068f7bd3842f66f7))


### Performance

* **chat:** read chat history 4 at a time, and only the games war.app flags unread in the inbox ([#875](https://github.com/chrischall/warapp-mcp/issues/875)) ([#1028](https://github.com/chrischall/warapp-mcp/issues/1028)) ([9f16fe8](https://github.com/chrischall/warapp-mcp/commit/9f16fe8ecebb405e4de59867f1c4c33ef50b0526))
* **my-games:** keep each game's pending surrenders for 60 seconds between calls ([#875](https://github.com/chrischall/warapp-mcp/issues/875)) ([#1030](https://github.com/chrischall/warapp-mcp/issues/1030)) ([94cbb52](https://github.com/chrischall/warapp-mcp/commit/94cbb522e280e035decfb1bd68bc90ec00a9a746))
* **wait:** re-read only the games the game list shows changed when the push socket reconnects ([#875](https://github.com/chrischall/warapp-mcp/issues/875)) ([#1029](https://github.com/chrischall/warapp-mcp/issues/1029)) ([b56e981](https://github.com/chrischall/warapp-mcp/commit/b56e981df79150dec039c52040a21be5f90e916a))

## [0.38.0](https://github.com/chrischall/warapp-mcp/compare/v0.37.1...v0.38.0) (2026-12-07)


### Features

* **check:** warn when an attack would complete a bonus worth 0 or less if it lands ([#965](https://github.com/chrischall/warapp-mcp/issues/965)) ([44fbcf8](https://github.com/chrischall/warapp-mcp/commit/44fbcf87c7c165f410709b351e7f35bfa9c82820))
* **check:** warn when orders complete a bonus worth 0 or less ([#960](https://github.com/chrischall/warapp-mcp/issues/960)) ([d86636d](https://github.com/chrischall/warapp-mcp/commit/d86636dcbf03b8fb1a3331614a09464c618120fc))
* **diplomacy:** a pact's territory exception can name which partners it covers ([#926](https://github.com/chrischall/warapp-mcp/issues/926)) ([9d73d53](https://github.com/chrischall/warapp-mcp/commit/9d73d53a07fa3a83c123aee8124e765f6d506fcd))
* **outlook:** count the hopeless streak every turn, on solid reads, with alliance sides ([#961](https://github.com/chrischall/warapp-mcp/issues/961)) ([0d1e5b4](https://github.com/chrischall/warapp-mcp/commit/0d1e5b4001d6390d58cd37287d2441f3e173f0f3))
* **planner:** leftover armies go to sure captures, not idle or doomed stacks ([#966](https://github.com/chrischall/warapp-mcp/issues/966)) ([49b19aa](https://github.com/chrischall/warapp-mcp/commit/49b19aa7b7b9886f70936810880f2f7b7470fa85))
* **planner:** rank thin captures an enemy stack can retake after safer ones ([#977](https://github.com/chrischall/warapp-mcp/issues/977)) ([26512c7](https://github.com/chrischall/warapp-mcp/commit/26512c7df31361d21f53d878544814fec876191f))
* **planner:** skip a thin neutral capture an enemy stack retakes for free ([#980](https://github.com/chrischall/warapp-mcp/issues/980)) ([50f972a](https://github.com/chrischall/warapp-mcp/commit/50f972a662a5b1d9b1b61652acc38ff7243fcad2))
* **planner:** take cheap bonus completions; no bonus progress from bonuses that pay nothing ([#967](https://github.com/chrischall/warapp-mcp/issues/967)) ([12b29af](https://github.com/chrischall/warapp-mcp/commit/12b29af1b71b24b65d057068cb7734de6d05b828))
* **planner:** the leftover's sure captures take an opponent's territory left on 0 or 1 army ([#968](https://github.com/chrischall/warapp-mcp/issues/968)) ([13e058f](https://github.com/chrischall/warapp-mcp/commit/13e058f784639c9d9e7ce05c5a5dd946275ccd6a))
* **planner:** warn when a strike on a thin-read opponent is short of what the fog can hide ([#982](https://github.com/chrischall/warapp-mcp/issues/982)) ([17b4ad5](https://github.com/chrischall/warapp-mcp/commit/17b4ad5661f58f6885a340bfedd98052b814525f))
* **plan:** say why a listed bonus completion was skipped ([#942](https://github.com/chrischall/warapp-mcp/issues/942)) ([c7277e3](https://github.com/chrischall/warapp-mcp/commit/c7277e35c092d3ad2d34ba0bb562d748e05b5bba))
* **plan:** the default view folds repeated warning and reasoning lines, keeping safety lines whole ([#930](https://github.com/chrischall/warapp-mcp/issues/930)) ([3f6911a](https://github.com/chrischall/warapp-mcp/commit/3f6911a9cb8ebed678a562b1bd44117d7e4d7db9))
* **team:** show each teammate's entered orders in the team brief, and check_plan flags conflicts with them ([#962](https://github.com/chrischall/warapp-mcp/issues/962)) ([6b3f009](https://github.com/chrischall/warapp-mcp/commit/6b3f0096529aec3ace714cd2190123295c70b7c8))


### Bug Fixes

* **chat:** the chat inbox reads a game war.app gives no web chat for from GameFeed, without calling the inbox partial ([#963](https://github.com/chrischall/warapp-mcp/issues/963)) ([58e47fb](https://github.com/chrischall/warapp-mcp/commit/58e47fb7136465f77a4b280d4d6a847f921f4c52))
* **check-plan:** alternatives say what limited them ([#943](https://github.com/chrischall/warapp-mcp/issues/943)) ([238b5fd](https://github.com/chrischall/warapp-mcp/commit/238b5fdbc7ed220235c43ec5943ffffeb5a5871a))
* **check-plan:** resolve and report who moves first, and the bait warning reads it ([#940](https://github.com/chrischall/warapp-mcp/issues/940)) ([10b1906](https://github.com/chrischall/warapp-mcp/commit/10b1906f1d1385d22ff07e7d4199ee5926d7716a))
* **check-plan:** the leader test and the estimate env follow warapp_plan_turn's ([#924](https://github.com/chrischall/warapp-mcp/issues/924)) ([288edce](https://github.com/chrischall/warapp-mcp/commit/288edce33b9b884bd1ead38159b9b7bdd5ce44c8))
* **diplomacy:** a handover whose partners cannot be read is never read as a break ([#937](https://github.com/chrischall/warapp-mcp/issues/937)) ([f0e7274](https://github.com/chrischall/warapp-mcp/commit/f0e7274cd7eb7b8ae19aec45f6d62bb990657e36))
* **diplomacy:** disclosure warnings and chat exceptions respect an exception's partners ([#933](https://github.com/chrischall/warapp-mcp/issues/933)) ([50bf6d4](https://github.com/chrischall/warapp-mcp/commit/50bf6d483bf53c39f2c55a569467229f5984d588))
* **game:** a surrendered player with no AI on its seat no longer reads as bait in the submit preview, and get_game flags its seat static ([#974](https://github.com/chrischall/warapp-mcp/issues/974)) ([d762223](https://github.com/chrischall/warapp-mcp/commit/d762223b8d741de82c2cef2c6b2f9a5d6ad809f0))
* **outlook:** a crossed surrender line is a warning, and hopeless is a third of the leader's income ([#951](https://github.com/chrischall/warapp-mcp/issues/951)) ([761d9c4](https://github.com/chrischall/warapp-mcp/commit/761d9c467a64c7c0d497fe71f6e952b1a85eef9b))
* **outlook:** one 'thin read' threshold for the surrender preview and the hopeless check ([#975](https://github.com/chrischall/warapp-mcp/issues/975)) ([788bff2](https://github.com/chrischall/warapp-mcp/commit/788bff2e4ef9d9ba38f3d34d26bd168403b7821d))
* **outlook:** the surrender line never counts a turn judged on a thin read ([#946](https://github.com/chrischall/warapp-mcp/issues/946)) ([1ef0f98](https://github.com/chrischall/warapp-mcp/commit/1ef0f98bc071adda9b3c9d826751f76ef18a2d64))
* **plan:** a bonus worth 0 or less is never reported as a completion ([#950](https://github.com/chrischall/warapp-mcp/issues/950)) ([2a493b1](https://github.com/chrischall/warapp-mcp/commit/2a493b109a0b7d4df66c6007cd8a05a7c382d9b7))
* **plan:** a team opponent's thin-evidence upper bound is an even share among the enemy seats ([#928](https://github.com/chrischall/warapp-mcp/issues/928)) ([d148e79](https://github.com/chrischall/warapp-mcp/commit/d148e79e6f8699b50113afc8ad4edb1320379765))
* **planner:** a card-piece capture may take a step [#978](https://github.com/chrischall/warapp-mcp/issues/978) skipped when nothing else is captured ([#981](https://github.com/chrischall/warapp-mcp/issues/981)) ([8111567](https://github.com/chrischall/warapp-mcp/commit/8111567f962267e229f58e3d7f1f0437a0858633))
* **planner:** a conceded border keeps its armies when the expected attack cannot take it ([#929](https://github.com/chrischall/warapp-mcp/issues/929)) ([ab1b93f](https://github.com/chrischall/warapp-mcp/commit/ab1b93fc6a11d8a7369d636c45004a2e1520ac51))
* **planner:** a kept border must hold against the enemy team combined ([#938](https://github.com/chrischall/warapp-mcp/issues/938)) ([df39e24](https://github.com/chrischall/warapp-mcp/commit/df39e244596fa2c061d39ddf989147d06c13b9e0))
* **planner:** a kept border must hold against the opponent's whole deploy ([#935](https://github.com/chrischall/warapp-mcp/issues/935)) ([90a9089](https://github.com/chrischall/warapp-mcp/commit/90a90892c10ab1e5b4cd57da105217ccbfc7f625))
* **planner:** my commander walks only when the territory it leaves keeps its guard ([#945](https://github.com/chrischall/warapp-mcp/issues/945)) ([f872a8d](https://github.com/chrischall/warapp-mcp/commit/f872a8d3846a1cc8bd26b4389fb5b3f2bca560c8))
* **plan:** the lean view pins only the borders my orders move from, and card plays keep their orders ([#936](https://github.com/chrischall/warapp-mcp/issues/936)) ([a6eb006](https://github.com/chrischall/warapp-mcp/commit/a6eb006e80c1a007b37529936b4332027916df30))
* **plan:** the strategy view and check_plan's prepared submit fold to fit the client ([#947](https://github.com/chrischall/warapp-mcp/issues/947)) ([5fd2aff](https://github.com/chrischall/warapp-mcp/commit/5fd2aff3354afb159257d3094dda3fd223eb1f33))
* **team:** a team game whose teams cannot be read says so, never "not a team game" ([#976](https://github.com/chrischall/warapp-mcp/issues/976)) ([6708586](https://github.com/chrischall/warapp-mcp/commit/6708586d7af39fb2272f1e5fb0839a454beb82a6))
* **turn:** an army that moved in earlier in the turn never stands guard ([#949](https://github.com/chrischall/warapp-mcp/issues/949)) ([c6b43b2](https://github.com/chrischall/warapp-mcp/commit/c6b43b27341a88aba50268ba9f50a2cd7e2436e6))
* **turn:** the bonus-delay check counts every bonus whose finish moves and names the right cause ([#934](https://github.com/chrischall/warapp-mcp/issues/934)) ([5d1bf4c](https://github.com/chrischall/warapp-mcp/commit/5d1bf4cb5d767458e7012d896d39baff73e40118))
* **turn:** the bonus-delay warning ignores shifts past the horizon that cost nothing ([#939](https://github.com/chrischall/warapp-mcp/issues/939)) ([e670847](https://github.com/chrischall/warapp-mcp/commit/e6708475957247211b7d39ac923e77cbebe00b41))
* **turn:** the bonus-delay warning weighs every bonus the orders finish, not only the nearest ([#927](https://github.com/chrischall/warapp-mcp/issues/927)) ([d619ca3](https://github.com/chrischall/warapp-mcp/commit/d619ca333715f0e6f9c448e111568840bdb07a44))
* **turn:** the submit preview shows the override reason, and the account retry skips slow reads ([#925](https://github.com/chrischall/warapp-mcp/issues/925)) ([7e2e17a](https://github.com/chrischall/warapp-mcp/commit/7e2e17a5b30ad98820c26a65b3480ee8b6525764))


### Documentation

* **team:** unknownWhy names every unread teammate, not only when none was read ([#979](https://github.com/chrischall/warapp-mcp/issues/979)) ([03e3880](https://github.com/chrischall/warapp-mcp/commit/03e3880e183716cb4e69fccb3ee20e0cbd5e3289))

## [0.37.1](https://github.com/chrischall/warapp-mcp/compare/v0.37.0...v0.37.1) (2026-12-06)


### Bug Fixes

* **cards:** a hand with no cards earned yet reads as empty on turn 1, not unreadable ([#917](https://github.com/chrischall/warapp-mcp/issues/917)) ([5995ac7](https://github.com/chrischall/warapp-mcp/commit/5995ac74ac047f1c27559b4603af81f057d64799))
* **cards:** team hands read as empty on turn 1 too, and starting pieces are marked inferred ([#923](https://github.com/chrischall/warapp-mcp/issues/923)) ([f8f9a70](https://github.com/chrischall/warapp-mcp/commit/f8f9a7015b4658f69d667afc6bc74e8b49765d24))
* **check-plan:** a territory taken by a later order is no longer listed as a failed attack ([#919](https://github.com/chrischall/warapp-mcp/issues/919)) ([568d1ff](https://github.com/chrischall/warapp-mcp/commit/568d1ff19bb69c9e140bc78ee58ba01cc6c50a8d))
* **check-plan:** enemy deploy estimates match warapp_plan_turn's on the same board ([#918](https://github.com/chrischall/warapp-mcp/issues/918)) ([cac4ccc](https://github.com/chrischall/warapp-mcp/commit/cac4ccca8fb48298430ffe6926546922bdec0ff9))
* **check-plan:** prepare_submit carries override_reason and override_by to the decision log ([#920](https://github.com/chrischall/warapp-mcp/issues/920)) ([5db59ab](https://github.com/chrischall/warapp-mcp/commit/5db59ab808c230ebd268a5747d960e93fa13ed3f))
* **turn:** restore the isTeamGame import the submit's hand check uses ([#922](https://github.com/chrischall/warapp-mcp/issues/922)) ([5c16b41](https://github.com/chrischall/warapp-mcp/commit/5c16b41af2f59287e63ad3b3890ad30733596aa4))

## [0.37.0](https://github.com/chrischall/warapp-mcp/compare/v0.36.1...v0.37.0) (2026-12-05)


### Features

* **cards:** play Order Delay only when a move needs to land last ([#907](https://github.com/chrischall/warapp-mcp/issues/907)) ([08f6105](https://github.com/chrischall/warapp-mcp/commit/08f6105b3f680998d92f40b883b5b20a55a9b798))
* **cards:** show the capturing turns to each next card from the pieces held ([#901](https://github.com/chrischall/warapp-mcp/issues/901)) ([a14b3e7](https://github.com/chrischall/warapp-mcp/commit/a14b3e79624404275e09656550c214bd3f8600bc))
* **cards:** show the chance each next card completes within 1, 2 and 3 capturing turns ([#911](https://github.com/chrischall/warapp-mcp/issues/911)) ([6faa48c](https://github.com/chrischall/warapp-mcp/commit/6faa48c194359c5ea4841ea478771234604c91ca))
* **diplomacy:** record card-play and territory-exception promises that run past this turn ([#909](https://github.com/chrischall/warapp-mcp/issues/909)) ([d4f0900](https://github.com/chrischall/warapp-mcp/commit/d4f090061c895fdf12b9b8cafe66f2fbe7808fdc))
* **diplomacy:** warapp_trade_view shows what you could trade to a player in one call ([#905](https://github.com/chrischall/warapp-mcp/issues/905)) ([10aa334](https://github.com/chrischall/warapp-mcp/commit/10aa334bd5dcbad4f58dac5d7e4b656134f0fc73))
* **map:** neighbours_of takes a list of up to 20 territories and suggests close names on a miss ([#903](https://github.com/chrischall/warapp-mcp/issues/903)) ([562c77b](https://github.com/chrischall/warapp-mcp/commit/562c77b6524ee3cb29ac69793cf887c56cfd80ca))
* **planner:** a first mover read from the turn order counts as known in Cycle games with no Order Priority or Order Delay ([#913](https://github.com/chrischall/warapp-mcp/issues/913)) ([744dc3b](https://github.com/chrischall/warapp-mcp/commit/744dc3b39a3b3d771e770278338e8578642cc17e))


### Bug Fixes

* adopt mcp-utils 3.13 shared kit (brief view, mint hints, bridge port) ([#902](https://github.com/chrischall/warapp-mcp/issues/902)) ([dad3dbc](https://github.com/chrischall/warapp-mcp/commit/dad3dbcf499062ead66dcac4a0855090bc337625))
* **chat:** the chat inbox no longer calls a game quiet when it could not read all of its chat ([#904](https://github.com/chrischall/warapp-mcp/issues/904)) ([2c1b9c9](https://github.com/chrischall/warapp-mcp/commit/2c1b9c93f3a453d40cc7e1fb40212e92c6fde337))
* **diplomacy:** retaking a ceded territory from a third player no longer warns as a broken promise ([#916](https://github.com/chrischall/warapp-mcp/issues/916)) ([159221c](https://github.com/chrischall/warapp-mcp/commit/159221c1ea5c880b1305422e37781db8980ffb29))
* **planner:** a border held by withdrawals counts only those that land before the opponent's first attack ([#908](https://github.com/chrischall/warapp-mcp/issues/908)) ([f62e90d](https://github.com/chrischall/warapp-mcp/commit/f62e90d7c7efb89c65b56f74ecf9574c5c76ba79))
* **planner:** under a known first move, size a border that holds only through late transfers before reviving a conceded one ([#912](https://github.com/chrischall/warapp-mcp/issues/912)) ([3d1d3f2](https://github.com/chrischall/warapp-mcp/commit/3d1d3f2db210979279ebf65a167241e70c772b68))

## [0.36.1](https://github.com/chrischall/warapp-mcp/compare/v0.36.0...v0.36.1) (2026-12-04)


### Bug Fixes

* **turn:** the submit preview's bait warning names the opponent by its GameFeed id ([#899](https://github.com/chrischall/warapp-mcp/issues/899)) ([147dc90](https://github.com/chrischall/warapp-mcp/commit/147dc90700b17a5e0204535dc6d6aa0b71dffd19))

## [0.36.0](https://github.com/chrischall/warapp-mcp/compare/v0.35.1...v0.36.0) (2026-12-04)


### Features

* **board:** a small "my territories" view on warapp_get_live_board ([#883](https://github.com/chrischall/warapp-mcp/issues/883)) ([6bdcc53](https://github.com/chrischall/warapp-mcp/commit/6bdcc5352f8ce214aa0993d43c82ef36fbff673d))
* **chat:** warapp_get_chat shows what is new by default, with since_turn ([#890](https://github.com/chrischall/warapp-mcp/issues/890)) ([dedd73c](https://github.com/chrischall/warapp-mcp/commit/dedd73cb42b192a9106177a29dd6b0d6f90c7ac1))
* **plan:** warapp_plan_turn answers with the compact structured view by default ([#894](https://github.com/chrischall/warapp-mcp/issues/894)) ([c1c658e](https://github.com/chrischall/warapp-mcp/commit/c1c658e0509ced4aedb44446c50e32c63493b51c))
* report the server's name and version in warapp_healthcheck and warapp_session_status ([#871](https://github.com/chrischall/warapp-mcp/issues/871)) ([976f0e1](https://github.com/chrischall/warapp-mcp/commit/976f0e149cbfb1d13662447979e07e28b9eba7e9))
* **server:** say the bridge note once in the server instructions, not on 70 tool descriptions ([#898](https://github.com/chrischall/warapp-mcp/issues/898)) ([0ec8916](https://github.com/chrischall/warapp-mcp/commit/0ec8916ad5306a1d4f661c5f7714d6a9e9c44064))
* **server:** the play loop in the server instructions, and shorter turn-tool descriptions ([#896](https://github.com/chrischall/warapp-mcp/issues/896)) ([3608cdf](https://github.com/chrischall/warapp-mcp/commit/3608cdf5ce1f0f7b13124565df144cf9780aa274))
* **turn:** play a turn in three calls: game note on submit, committed state in the plan, token-only confirm, and check_plan prepare_submit ([#886](https://github.com/chrischall/warapp-mcp/issues/886)) ([db851bf](https://github.com/chrischall/warapp-mcp/commit/db851bf7504bd9459e86607e55f31f379ae55c18))
* **turn:** warapp_confirm names the tool it confirms, and an owner-approves flag guards prepare_submit ([#892](https://github.com/chrischall/warapp-mcp/issues/892)) ([075cb0a](https://github.com/chrischall/warapp-mcp/commit/075cb0ac89c9f4bb918fd10e495a2944d66fefac))


### Bug Fixes

* **chat:** the chat inbox says when games were not read, never a bare "0 new" ([#882](https://github.com/chrischall/warapp-mcp/issues/882)) ([091eef5](https://github.com/chrischall/warapp-mcp/commit/091eef589f0910009beae248484c508b00e40214))
* **close:** answer a game already closed out as done, not an error ([#884](https://github.com/chrischall/warapp-mcp/issues/884)) ([79761a5](https://github.com/chrischall/warapp-mcp/commit/79761a5305d90c7005b7926ed8bdc1b1b71a1a6a))
* **events:** say when recent events are unknown, not "nothing happened" ([#887](https://github.com/chrischall/warapp-mcp/issues/887)) ([b5deedd](https://github.com/chrischall/warapp-mcp/commit/b5deedd6488ede36aa8679852b2c2a3019a80f6d))
* **relations:** show a truce's massing flag as a count and the few territories nearest the growth ([#888](https://github.com/chrischall/warapp-mcp/issues/888)) ([287ae18](https://github.com/chrischall/warapp-mcp/commit/287ae18f05ac44d938a21a6a4474400949f05f3f))
* **server:** send the play loop through mcp-utils 3.11's instructions option, not a private SDK field ([#897](https://github.com/chrischall/warapp-mcp/issues/897)) ([8cc1c9d](https://github.com/chrischall/warapp-mcp/commit/8cc1c9dedc82c321c3413a63c649e1b03bc75b08))


### Performance

* **requests:** remember an empty history read for 15 minutes, not the whole turn ([#879](https://github.com/chrischall/warapp-mcp/issues/879)) ([5c34372](https://github.com/chrischall/warapp-mcp/commit/5c34372bba79952b1b319c0fbefcebe7dabb4b67))
* **requests:** share repeated war.app reads within a call and remember static game facts ([#878](https://github.com/chrischall/warapp-mcp/issues/878)) ([5c6b3d1](https://github.com/chrischall/warapp-mcp/commit/5c6b3d169fa6075d238c5dace0e75c368b2bcdcb))
* **results:** minify every JSON result and trim repeated notes and submit echoes ([#880](https://github.com/chrischall/warapp-mcp/issues/880)) ([f8b0598](https://github.com/chrischall/warapp-mcp/commit/f8b059806fb4d61ff067e173dc51c2c8be13392f))

## [0.35.1](https://github.com/chrischall/warapp-mcp/compare/v0.35.0...v0.35.1) (2026-12-04)


### Bug Fixes

* **game:** keep warapp_get_game small in a mega game: count unknown turn order and seats out of play ([#866](https://github.com/chrischall/warapp-mcp/issues/866)) ([6d75157](https://github.com/chrischall/warapp-mcp/commit/6d75157e9b5224ee1f3fde609bace3e7db4ccab9))
* **game:** list at most 20 leavers in warapp_get_game, the soonest boots first ([#865](https://github.com/chrischall/warapp-mcp/issues/865)) ([90fdc1a](https://github.com/chrischall/warapp-mcp/commit/90fdc1a139d0a8f77a7575af1c122877c8b43b88))
* **mods:** count land and units a mod took at the end of the turn, captures included, with army figures that add up ([#867](https://github.com/chrischall/warapp-mcp/issues/867)) ([3d0388f](https://github.com/chrischall/warapp-mcp/commit/3d0388f2e6ca7e8f7e2385ba132d1c89aa79abac))
* **mods:** put my territories' mod events and nearby units first, count events by kind, and say what recent events reads ([#863](https://github.com/chrischall/warapp-mcp/issues/863)) ([09359ba](https://github.com/chrischall/warapp-mcp/commit/09359bac3a7698fc1f454056b747f54b357f22ce))

## [0.35.0](https://github.com/chrischall/warapp-mcp/compare/v0.34.3...v0.35.0) (2026-12-04)


### Features

* **mods:** read any mod's settings and stored data, and report mod events and special units ([#861](https://github.com/chrischall/warapp-mcp/issues/861)) ([782cd13](https://github.com/chrischall/warapp-mcp/commit/782cd13662c7d940de3a9c1a758d36d49c069c37))


### Bug Fixes

* **estimates:** cap the fog prior on an FFA opponent far above the evidence in 7+ seat games ([#858](https://github.com/chrischall/warapp-mcp/issues/858)) ([320c67e](https://github.com/chrischall/warapp-mcp/commit/320c67e9e5166365bf5bbb45330ad2e636678b7f))

## [0.34.3](https://github.com/chrischall/warapp-mcp/compare/v0.34.2...v0.34.3) (2026-12-03)


### Bug Fixes

* **chat:** keep reading past a phrasal verb for a target, and catch counts stated after "at" ([#853](https://github.com/chrischall/warapp-mcp/issues/853)) ([4b101fc](https://github.com/chrischall/warapp-mcp/commit/4b101fc4114058e262da032f0cf8a5b446e1ecea))
* **tools:** name the game id on every brief line, and carry the outlook in the structured plan ([#854](https://github.com/chrischall/warapp-mcp/issues/854)) ([05f26c5](https://github.com/chrischall/warapp-mcp/commit/05f26c521b0ccf2d57d3645cc9096208ca3793b4))

## [0.34.2](https://github.com/chrischall/warapp-mcp/compare/v0.34.1...v0.34.2) (2026-12-03)


### Bug Fixes

* **chat:** read attack plans only with a target, and catch army counts stated on a territory ([#845](https://github.com/chrischall/warapp-mcp/issues/845)) ([0994c1a](https://github.com/chrischall/warapp-mcp/commit/0994c1a45ed22264c3fab116e9694e405498e9f3))
* **check-plan:** take my own income and card armies into the deploy check, and tune disclosure warnings ([#850](https://github.com/chrischall/warapp-mcp/issues/850)) ([00e3027](https://github.com/chrischall/warapp-mcp/commit/00e30272f697ef5e4026143adef778a249b2ac2d))
* **tools:** keep the ignored-arguments note on refusals, page the diplomacy board by game id, and use submit's income in check_plan and the commander check ([#846](https://github.com/chrischall/warapp-mcp/issues/846)) ([0683508](https://github.com/chrischall/warapp-mcp/commit/0683508f566a8354d62b9c70adf486d2f8ba76e8))

## [0.34.1](https://github.com/chrischall/warapp-mcp/compare/v0.34.0...v0.34.1) (2026-12-03)


### Bug Fixes

* **chat:** fewer false disclosure warnings, page the diplomacy board past 8 games and show who knows each agreement ([#839](https://github.com/chrischall/warapp-mcp/issues/839)) ([d392dd8](https://github.com/chrischall/warapp-mcp/commit/d392dd8a1b677ee39cac9b124473c65f7861bd54))
* **check-plan:** enforce Local Deployment pools, report ignored arguments, and keep strike certainty honest ([#843](https://github.com/chrischall/warapp-mcp/issues/843)) ([b60f3d8](https://github.com/chrischall/warapp-mcp/commit/b60f3d826e19fdd69ce8abd0d2055dd387e957a6))
* **tools:** keep strike certainty in the turn queue, and report merged orders' win chance and submit's income in build_orders ([#838](https://github.com/chrischall/warapp-mcp/issues/838)) ([5f00848](https://github.com/chrischall/warapp-mcp/commit/5f008485452834a3588908a8dc937541bf008914))
* **transport:** log a missing war.app session once, and a repeated wall only when it changes ([#840](https://github.com/chrischall/warapp-mcp/issues/840)) ([9d5b14a](https://github.com/chrischall/warapp-mcp/commit/9d5b14ac5c5b510b9d02b376ec0bf3bdac330b5c))

## [0.34.0](https://github.com/chrischall/warapp-mcp/compare/v0.33.0...v0.34.0) (2026-12-03)


### Features

* **chat:** warn in the send preview when a message would disclose a private agreement, our plans, or another channel's words ([#835](https://github.com/chrischall/warapp-mcp/issues/835)) ([0155c5f](https://github.com/chrischall/warapp-mcp/commit/0155c5ff0ab3ffd9efb7b60b0ef100c15ece2e8f))
* **diplomacy:** a cross-game diplomacy board: open proposals, partner promises due this turn, and allies' recent moves ([#820](https://github.com/chrischall/warapp-mcp/issues/820)) ([aece9b1](https://github.com/chrischall/warapp-mcp/commit/aece9b1d7ab1ec8f84095019437435c320427e66))
* **plan:** a multi-turn elimination route: how many turns and armies to knock out a weak player, and the first step now ([#825](https://github.com/chrischall/warapp-mcp/issues/825)) ([3af4f76](https://github.com/chrischall/warapp-mcp/commit/3af4f7662d6f0e834302642fe9856948057a860e))
* **planner:** strike enemy stacks the plan can beat for sure, even if the owner reinforces ([#828](https://github.com/chrischall/warapp-mcp/issues/828)) ([aeac011](https://github.com/chrischall/warapp-mcp/commit/aeac0115a2918a9683eeb382639993e937f3683f))
* **plan:** strike options against enemy stacks: certain-win sizes, what each kills or breaks, and the counter-risk ([#819](https://github.com/chrischall/warapp-mcp/issues/819)) ([c596654](https://github.com/chrischall/warapp-mcp/commit/c596654e99f0bca325b951d4bb9ed2a2bc7930b9))
* **tools:** build valid orders from intents (take / hold / strike / move), so a model-made plan never trips submit's rules ([#822](https://github.com/chrischall/warapp-mcp/issues/822)) ([50dd9dc](https://github.com/chrischall/warapp-mcp/commit/50dd9dc73e5cb6c52d4d01480bc6d3bf97db19bb))
* **tools:** one call that returns a compact brief for every game waiting on me, boot-soonest first ([#823](https://github.com/chrischall/warapp-mcp/issues/823)) ([1d758ed](https://github.com/chrischall/warapp-mcp/commit/1d758edb6253f7527cbd52e4b38d95be79191731))


### Bug Fixes

* **build-orders:** never emit an order pair submit refuses, and check truces, commander safety and No-Split like submit does ([#830](https://github.com/chrischall/warapp-mcp/issues/830)) ([976a438](https://github.com/chrischall/warapp-mcp/commit/976a438a0fb8dddb28bca1605446642434c525df))
* **diplomacy-board:** read only real move timings, cover all my games, and keep the turn queue's plans and chat on separate timeouts ([#831](https://github.com/chrischall/warapp-mcp/issues/831)) ([e63ba8e](https://github.com/chrischall/warapp-mcp/commit/e63ba8e6f7529a99d033b3161511f3052e62a36c))
* **planner:** keep a struck stack's threat in the rest of the plan, and filter truce partners and fog out of strike reports ([#834](https://github.com/chrischall/warapp-mcp/issues/834)) ([221a897](https://github.com/chrischall/warapp-mcp/commit/221a897b51fa511573ec2ff6af9aa0c32ba8ec6c))
* **turn-queue:** name the time the game-list read actually waited when it times out ([#836](https://github.com/chrischall/warapp-mcp/issues/836)) ([dcec597](https://github.com/chrischall/warapp-mcp/commit/dcec597adde073e6122b85990a4abac145533922))

## [0.33.0](https://github.com/chrischall/warapp-mcp/compare/v0.32.0...v0.33.0) (2026-12-03)


### Features

* **check-plan:** compare two or three order sets side by side in one call ([#798](https://github.com/chrischall/warapp-mcp/issues/798)) ([2f7a2bc](https://github.com/chrischall/warapp-mcp/commit/2f7a2bcc914d436200844be04aad8c5dc1cf5dc8))
* **check-plan:** report which bonuses the checked orders stage for next turn, and what each still needs ([#807](https://github.com/chrischall/warapp-mcp/issues/807)) ([89baca1](https://github.com/chrischall/warapp-mcp/commit/89baca1d95d12003410ad85b31a385852df9bdc1))
* **plan:** a compact structured plan view with free captures and hold feasibility ([#794](https://github.com/chrischall/warapp-mcp/issues/794)) ([6cc2369](https://github.com/chrischall/warapp-mcp/commit/6cc23697546080a6a6d203b159bcbe67fb0d89a2))
* **tools:** a compact, filterable my-games triage view and a territory neighbours query ([#795](https://github.com/chrischall/warapp-mcp/issues/795)) ([cae2fb6](https://github.com/chrischall/warapp-mcp/commit/cae2fb6e973095c91092f8e17c8f4dba3de1c9dc))
* **tools:** keep a per-game strategy note and show it at the top of the plan ([#803](https://github.com/chrischall/warapp-mcp/issues/803)) ([ea91351](https://github.com/chrischall/warapp-mcp/commit/ea91351591ab86aa9eb6dc5b0a2bf71856d5451b))
* **tools:** mark chat read and dismiss notifications without a confirm step, several at once ([#796](https://github.com/chrischall/warapp-mcp/issues/796)) ([302d877](https://github.com/chrischall/warapp-mcp/commit/302d87781731314e612f3d9836597091ba373550))
* **tools:** say where each of my orders falls in the turn's move order ([#792](https://github.com/chrischall/warapp-mcp/issues/792)) ([d38115e](https://github.com/chrischall/warapp-mcp/commit/d38115e9137ec1c7cb03a5252422ad2a2f15877b))


### Bug Fixes

* **deps:** bump undici from 8.13.1 to 8.14.0 in the production-dependencies group ([#806](https://github.com/chrischall/warapp-mcp/issues/806)) ([154f42d](https://github.com/chrischall/warapp-mcp/commit/154f42d91f5239be4fe1ee4d25af9b17be7cc36e))
* **diplomacy:** say when a game turns private messages off, and stop drafting private proposals there ([#799](https://github.com/chrischall/warapp-mcp/issues/799)) ([3edfe42](https://github.com/chrischall/warapp-mcp/commit/3edfe42ad52245571ed496d0c3f294533b82b6be))
* **planner:** in a 1v1 in contact, stop paying for holds that can't stop one deploy and expand into open neutrals instead ([#801](https://github.com/chrischall/warapp-mcp/issues/801)) ([dbc86c5](https://github.com/chrischall/warapp-mcp/commit/dbc86c572bed5be433fd36c294c0abf988366c03))
* **plan:** say holdable is unknown under fog, and stop marking bonuses unholdable after the plan paid to hold them ([#809](https://github.com/chrischall/warapp-mcp/issues/809)) ([bf553ff](https://github.com/chrischall/warapp-mcp/commit/bf553ffa6fbc2ef0b2c02e773bfb43d46ee16fa1))
* **tools:** warn per plan in check_plan's compare, make staging opt-in, and say when private messaging is unread ([#810](https://github.com/chrischall/warapp-mcp/issues/810)) ([db20c6e](https://github.com/chrischall/warapp-mcp/commit/db20c6e874ec358457ca9ddffdeeed622b6e7963))

## [0.32.0](https://github.com/chrischall/warapp-mcp/compare/v0.31.0...v0.32.0) (2026-12-02)


### Features

* **outlook:** read ahead on a 3× army lead with a 1.5× income lead ([#778](https://github.com/chrischall/warapp-mcp/issues/778)) ([944f028](https://github.com/chrischall/warapp-mcp/commit/944f02802d60610e2702bf98e753df29b5780e08))
* **tools:** show every team's players in a team lobby's join preview, and join a player's team with with_player ([#770](https://github.com/chrischall/warapp-mcp/issues/770)) ([3fed41b](https://github.com/chrischall/warapp-mcp/commit/3fed41b28c6fc13b6025f407eb8ba216a505f5a5))


### Bug Fixes

* **calibration:** score the tracker's own figure, not the already-lifted one, in the tracked what-if ([#784](https://github.com/chrischall/warapp-mcp/issues/784)) ([1721cd0](https://github.com/chrischall/warapp-mcp/commit/1721cd05070ada52d118d032bbe675dc832b7619))
* **estimates:** halve the fog prior on a well-read FFA opponent it reads far above the evidence ([#783](https://github.com/chrischall/warapp-mcp/issues/783)) ([82dff6d](https://github.com/chrischall/warapp-mcp/commit/82dff6d79e64ecc2979ee876b9fcaeb547565395))
* **estimates:** stop lifting a well-seen FFA opponent's income when I out-earn it two to one ([#779](https://github.com/chrischall/warapp-mcp/issues/779)) ([a5cd60d](https://github.com/chrischall/warapp-mcp/commit/a5cd60d5d4e3d06b7536b9b81599bf24a8033ee0))
* **planner:** a siege short of its trigger attacks its target instead of only the other players ([#786](https://github.com/chrischall/warapp-mcp/issues/786)) ([5016ebe](https://github.com/chrischall/warapp-mcp/commit/5016ebefcdcc8d1518074719e31f6073e75a1f1d))
* **planner:** in a free-for-all, hold each border against a share of an opponent's deploy instead of its stacks alone ([#785](https://github.com/chrischall/warapp-mcp/issues/785)) ([c9350df](https://github.com/chrischall/warapp-mcp/commit/c9350dfdf5803acbd1e912e6ce795303b25aacf9))
* **planner:** with a big FFA lead, size attacks for a shared opponent deploy instead of a full deploy on every target ([#780](https://github.com/chrischall/warapp-mcp/issues/780)) ([928758b](https://github.com/chrischall/warapp-mcp/commit/928758b4ab0588c9234358cbbc231122acb49697))


### Documentation

* **planner:** put the lead-share comment on leadShareText ([#781](https://github.com/chrischall/warapp-mcp/issues/781)) ([#782](https://github.com/chrischall/warapp-mcp/issues/782)) ([78232f5](https://github.com/chrischall/warapp-mcp/commit/78232f551635ba3eb3ac98b7e4f898f0c3bce45e))

## [0.31.0](https://github.com/chrischall/warapp-mcp/compare/v0.30.1...v0.31.0) (2026-12-02)


### Features

* **accuracy:** count outlooks that point the right way beside the strict grade ([#768](https://github.com/chrischall/warapp-mcp/issues/768)) ([95c2aad](https://github.com/chrischall/warapp-mcp/commit/95c2aad76faee6da555cb2ef89ae6ed5bd6fbbe3))
* **plan:** the 1v1 opening's two-army border guard yields to a bonus completion and names any border left on one army ([#767](https://github.com/chrischall/warapp-mcp/issues/767)) ([1b5c130](https://github.com/chrischall/warapp-mcp/commit/1b5c130598ce51e9cc69f03c385306c7fd806571))


### Bug Fixes

* **how-lost:** count the outlook's hold from the turns logged, and label the opponent's in-view income ([#761](https://github.com/chrischall/warapp-mcp/issues/761)) ([bcc4dd9](https://github.com/chrischall/warapp-mcp/commit/bcc4dd9ff8373aaa34ea1ba07a73f93c2e8867ac))
* **outlook:** read the plan's own income estimates, so a leader at several times my income no longer reads even ([#763](https://github.com/chrischall/warapp-mcp/issues/763)) ([49fe59a](https://github.com/chrischall/warapp-mcp/commit/49fe59aafd8c4a8fbbb148306c40fd0cb2f984e2))
* **turn-history:** keep compact results readable on large maps by summarising hidden territories and paging by size ([#758](https://github.com/chrischall/warapp-mcp/issues/758)) ([99125ac](https://github.com/chrischall/warapp-mcp/commit/99125ac2e18e148e3c08ed8c8a0a186661dfef23))
* **turn-history:** say why a turn has no plan instead of leaving a silent gap ([#766](https://github.com/chrischall/warapp-mcp/issues/766)) ([ef2b968](https://github.com/chrischall/warapp-mcp/commit/ef2b96808b846f3c69ca61de87c04ea79ca0fbee))

## [0.30.1](https://github.com/chrischall/warapp-mcp/compare/v0.30.0...v0.30.1) (2026-12-02)


### Bug Fixes

* **protocol:** measure the bundle check's deadlines in CPU time, so a busy host cannot refuse a good bundle ([#749](https://github.com/chrischall/warapp-mcp/issues/749)) ([ff19681](https://github.com/chrischall/warapp-mcp/commit/ff1968134e9a0ac2d3dcf5d280e1df87b71680a2))


### Documentation

* **analysis:** income calibration report and a regression fixture for the estimators ([#568](https://github.com/chrischall/warapp-mcp/issues/568)) ([#751](https://github.com/chrischall/warapp-mcp/issues/751)) ([39720bb](https://github.com/chrischall/warapp-mcp/commit/39720bbe97a17b148f50da9d04eb8c05aa31e039))

## [0.30.0](https://github.com/chrischall/warapp-mcp/compare/v0.29.2...v0.30.0) (2026-12-02)


### Features

* **calibration:** check the rebuilt fogged view against the boards seen, by fog setting, vision card and team ([#722](https://github.com/chrischall/warapp-mcp/issues/722)) ([#747](https://github.com/chrischall/warapp-mcp/issues/747)) ([162a58d](https://github.com/chrischall/warapp-mcp/commit/162a58d35a567f8146ffbfc9306fa6a6a8e5d640))


### Refactor

* **plan:** keep the end-of-game pass's requests outside its store lock, move plannerSettings to the analysis layer, and split the largest tool registrations ([#746](https://github.com/chrischall/warapp-mcp/issues/746)) ([9b000f1](https://github.com/chrischall/warapp-mcp/commit/9b000f1b88a43683f630d2101a8338f2a1f15afe))

## [0.29.2](https://github.com/chrischall/warapp-mcp/compare/v0.29.1...v0.29.2) (2026-12-02)


### Bug Fixes

* **calibration:** bound the harness worker's memory and hold one game's sources at a time ([#743](https://github.com/chrischall/warapp-mcp/issues/743)) ([d64cd1d](https://github.com/chrischall/warapp-mcp/commit/d64cd1d4a8a034007d70172fc939cadce17a843b))

## [0.29.1](https://github.com/chrischall/warapp-mcp/compare/v0.29.0...v0.29.1) (2026-12-02)


### Bug Fixes

* **protocol:** refuse prototype keys in the bundle's dialect tables and bound the bundle load ([#739](https://github.com/chrischall/warapp-mcp/issues/739)) ([5f9c4ad](https://github.com/chrischall/warapp-mcp/commit/5f9c4adf3df645df7ad3af3b06dc7ae220792619))
* **security:** strip invisible characters from untrusted text, sanitise war.app error text, and scrub nested error causes ([#734](https://github.com/chrischall/warapp-mcp/issues/734)) ([2389826](https://github.com/chrischall/warapp-mcp/commit/23898260fdd7e36e51a2d254b5916d094db0f82a))
* **stores:** read-modify-write every JSON store under its path lock with a unique temp file ([#736](https://github.com/chrischall/warapp-mcp/issues/736)) ([5630d12](https://github.com/chrischall/warapp-mcp/commit/5630d12a03e391ea0bb938c35f1731e69d0ae6dd))
* **writes:** keep clock-derived minutes out of the boot and surrender confirmation previews ([#733](https://github.com/chrischall/warapp-mcp/issues/733)) ([df88236](https://github.com/chrischall/warapp-mcp/commit/df88236af6c481a2db326cb5e7a0d47db7b31bb5))


### Performance

* **plan:** compute opensBehind's map search once per plan and read the decision log once per plan ([#741](https://github.com/chrischall/warapp-mcp/issues/741)) ([4d18365](https://github.com/chrischall/warapp-mcp/commit/4d1836523c605a2eb29be1ac94234cd8c93df3cc))
* **tracker:** compute each turn pair's deploy estimates once and track board series incrementally ([#740](https://github.com/chrischall/warapp-mcp/issues/740)) ([01506ac](https://github.com/chrischall/warapp-mcp/commit/01506ac51fa226ce8b817d263fb88513fa558716))


### Refactor

* **history:** read a finished game's history once into one index ([#737](https://github.com/chrischall/warapp-mcp/issues/737)) ([fece1ef](https://github.com/chrischall/warapp-mcp/commit/fece1efd3bec77dcd15abdf645d83bd743f64be0))
* **scalars:** one definition of each scalar helper and one locked JSON writer for every store ([#742](https://github.com/chrischall/warapp-mcp/issues/742)) ([71fc33b](https://github.com/chrischall/warapp-mcp/commit/71fc33b3ac5d78b34466992d98399891b331e4c3))

## [0.29.0](https://github.com/chrischall/warapp-mcp/compare/v0.28.1...v0.29.0) (2026-12-01)


### Features

* **calibration:** score every kept board, read the history's orders in the end-of-game pass, and grade planned attacks ([#723](https://github.com/chrischall/warapp-mcp/issues/723)) ([36525bf](https://github.com/chrischall/warapp-mcp/commit/36525bff9a9c90a8ebec8393603d6ef1414cc0f9))
* **calibration:** set aside a game past its time budget so one slow game never holds the harness ([#729](https://github.com/chrischall/warapp-mcp/issues/729)) ([10ca915](https://github.com/chrischall/warapp-mcp/commit/10ca91591a02fc4c81d646191aa5e847ca53ff90))
* **capture:** ask GetTurns only for turns the decision log lacks, and keep what each read already carries ([#725](https://github.com/chrischall/warapp-mcp/issues/725)) ([442cca0](https://github.com/chrischall/warapp-mcp/commit/442cca0ddd2914afe4aff2704597830fb187504c))
* **end-of-game:** keep every seat's picks and each truce's outcome, and read opponents' levels at first contact ([#730](https://github.com/chrischall/warapp-mcp/issues/730)) ([7d18dc4](https://github.com/chrischall/warapp-mcp/commit/7d18dc4a10ebbbf5ddd955b476ea12a9c4592b12))


### Bug Fixes

* **relations:** read a capture shaped like an agreed handover as open, not as the ally breaking the truce ([#728](https://github.com/chrischall/warapp-mcp/issues/728)) ([fe4e95b](https://github.com/chrischall/warapp-mcp/commit/fe4e95bbfa1252d0f667497f5fc019cd005b5940))

## [0.28.1](https://github.com/chrischall/warapp-mcp/compare/v0.28.0...v0.28.1) (2026-12-01)


### Bug Fixes

* **calibration:** give rebuilt and captured boards my own orders from the history ([#720](https://github.com/chrischall/warapp-mcp/issues/720)) ([18e0cb2](https://github.com/chrischall/warapp-mcp/commit/18e0cb2474fb799702f8e1c7eaa5692eea25cf54))

## [0.28.0](https://github.com/chrischall/warapp-mcp/compare/v0.27.0...v0.28.0) (2026-12-01)


### Features

* **calibration:** measure how far the rebuilt fogged view moves an estimate ([#716](https://github.com/chrischall/warapp-mcp/issues/716)) ([2fe4f55](https://github.com/chrischall/warapp-mcp/commit/2fe4f556c0ed25728e484d47f07947efd12e1f63))
* **planner:** in a 1v1 opening, keep two armies on every border beside the opponent ([#718](https://github.com/chrischall/warapp-mcp/issues/718)) ([8b6b61b](https://github.com/chrischall/warapp-mcp/commit/8b6b61baa1368b27e16e961c91c7193df3936a9e))

## [0.27.0](https://github.com/chrischall/warapp-mcp/compare/v0.26.0...v0.27.0) (2026-12-01)


### Features

* **calibration:** keep my fogged view of every turn while a game is played, and rebuild it for older games ([#712](https://github.com/chrischall/warapp-mcp/issues/712)) ([fc1e279](https://github.com/chrischall/warapp-mcp/commit/fc1e27942c6b22787fa3033beca03f6b6c386ee0))


### Bug Fixes

* **deps:** bump cross-spawn from 7.0.6 to 7.1.2 in the security group across 1 directory ([#706](https://github.com/chrischall/warapp-mcp/issues/706)) ([13952d2](https://github.com/chrischall/warapp-mcp/commit/13952d2c66c7b32aab8a76f8e11f0c002953505d))
* **game:** page a large game's raw history by turns, and keep it out of the full view ([#710](https://github.com/chrischall/warapp-mcp/issues/710)) ([7d668eb](https://github.com/chrischall/warapp-mcp/commit/7d668eba62799e7e323d0cb4acfa742277de388b))


### Documentation

* **research:** GetTurns, the past-games list and the own-income backfill as data sources ([#708](https://github.com/chrischall/warapp-mcp/issues/708)) ([5d50eaf](https://github.com/chrischall/warapp-mcp/commit/5d50eafcc476f6e52d4cdbfc92b9004bf8d8a7a2))

## [0.26.0](https://github.com/chrischall/warapp-mcp/compare/v0.25.0...v0.26.0) (2026-12-01)


### Features

* **plan:** report the low end of next income beside the best case ([#700](https://github.com/chrischall/warapp-mcp/issues/700)) ([02ea3cf](https://github.com/chrischall/warapp-mcp/commit/02ea3cfe139bffd03174743fa46ba4581ef3bc98))
* **relations:** watch Diplomacy-card and mod pacts for breaches, and end only the broken pair in an n-way pact ([#705](https://github.com/chrischall/warapp-mcp/issues/705)) ([9f96c06](https://github.com/chrischall/warapp-mcp/commit/9f96c06d98f98c33f8539d8c3710a3ca2015ca6d))
* **turn-order:** show who moves before me this turn and the next five, in any game size ([#694](https://github.com/chrischall/warapp-mcp/issues/694)) ([19487e6](https://github.com/chrischall/warapp-mcp/commit/19487e6b35d5adb6fc91744dcfb3e0bb4235a2ab))


### Bug Fixes

* **chat:** show game-group messages war.app already counts as seen ([#699](https://github.com/chrischall/warapp-mcp/issues/699)) ([37985ba](https://github.com/chrischall/warapp-mcp/commit/37985ba0208c3c2136216d5960aef6ad555d83d0))
* **turn-order:** count a move that could not run and the move that ran in its place as one slot ([#704](https://github.com/chrischall/warapp-mcp/issues/704)) ([ef67c4e](https://github.com/chrischall/warapp-mcp/commit/ef67c4e6664a68c34a31e7447ae1faa1586e7715))
* **turn-order:** read the order right when an opponent is seen moving before me in an even round ([#696](https://github.com/chrischall/warapp-mcp/issues/696)) ([9067fcb](https://github.com/chrischall/warapp-mcp/commit/9067fcb7badc286be1d9638d329a305c263d1f66))


### Documentation

* a research guide — data sources, the local harness and what has been verified ([#703](https://github.com/chrischall/warapp-mcp/issues/703)) ([8e21c32](https://github.com/chrischall/warapp-mcp/commit/8e21c327a3a1a5493ea21e334379af429892ab34))
* **turn-order:** record the turn-to-turn reversal verified on finished games' histories ([#701](https://github.com/chrischall/warapp-mcp/issues/701)) ([e1700fe](https://github.com/chrischall/warapp-mcp/commit/e1700fe885dcebdf9a08b0fdae805e5a4d0dc56f))

## [0.25.0](https://github.com/chrischall/warapp-mcp/compare/v0.24.0...v0.25.0) (2026-11-30)


### Features

* **chat:** propose, accept and give notice on n-way truces in a chat message ([#689](https://github.com/chrischall/warapp-mcp/issues/689)) ([dd36c23](https://github.com/chrischall/warapp-mcp/commit/dd36c23a7226efdd2f0fe016ef0d5ee13fc59550))
* **relations:** record n-way truces, with me and between other players ([#683](https://github.com/chrischall/warapp-mcp/issues/683)) ([e18a226](https://github.com/chrischall/warapp-mcp/commit/e18a2267032b3026d042cea5540d9bd62ec60cb7))
* **relations:** watch pacts between other players for breaches ([#691](https://github.com/chrischall/warapp-mcp/issues/691)) ([f148939](https://github.com/chrischall/warapp-mcp/commit/f148939fdf3d7c030263b5373285e04e1c1788c1))


### Bug Fixes

* **chat:** confirm every chat send by preview, name new groups from their members, and retry a new group's first message ([#681](https://github.com/chrischall/warapp-mcp/issues/681)) ([3deb471](https://github.com/chrischall/warapp-mcp/commit/3deb4716b0d3ecd2563bc833411380e216a96208))
* **chat:** never take an older same-named group's creation line for a new group's ([#684](https://github.com/chrischall/warapp-mcp/issues/684)) ([af4bd89](https://github.com/chrischall/warapp-mcp/commit/af4bd89b5ae7525e96927b8eb911ee7ec5480fa2))
* **chat:** send into an existing game group by id, and name the group when war.app refuses a message to it ([#678](https://github.com/chrischall/warapp-mcp/issues/678)) ([9dad994](https://github.com/chrischall/warapp-mcp/commit/9dad9948b84e708fe42e95c80c81dfd8f9037fff))
* **relations:** ask the owner what becomes of an n-way truce when one party gives notice ([#687](https://github.com/chrischall/warapp-mcp/issues/687)) ([090c138](https://github.com/chrischall/warapp-mcp/commit/090c1382a9c17352eb4419077d89ac048ffc5efd))

## [0.24.0](https://github.com/chrischall/warapp-mcp/compare/v0.23.2...v0.24.0) (2026-11-30)


### Features

* **calibration:** count land lost in the opening, mine against the winner's, in the harness ([#674](https://github.com/chrischall/warapp-mcp/issues/674)) ([27333e9](https://github.com/chrischall/warapp-mcp/commit/27333e925a1260691997923024c9efadc3e79ef0))
* **chat:** send one message to several players through a war.app game group ([#676](https://github.com/chrischall/warapp-mcp/issues/676)) ([165309c](https://github.com/chrischall/warapp-mcp/commit/165309cbd9c2bbf0f5c4b81d51ecaa015be2b932))


### Bug Fixes

* **chat:** say no commitments were recorded when a game group could not be made ([#677](https://github.com/chrischall/warapp-mcp/issues/677)) ([a99f050](https://github.com/chrischall/warapp-mcp/commit/a99f050a73411888245afab54bf3f29e324d274d))

## [0.23.2](https://github.com/chrischall/warapp-mcp/compare/v0.23.1...v0.23.2) (2026-11-30)


### Bug Fixes

* **calibration:** run the harness in the background so a long run is never cut off ([#672](https://github.com/chrischall/warapp-mcp/issues/672)) ([a30af7f](https://github.com/chrischall/warapp-mcp/commit/a30af7f5750b22d264301211e310c43a46c917d5))
* **planner:** raise a free-for-all opponent's tracked income further toward past games' truth ([#670](https://github.com/chrischall/warapp-mcp/issues/670)) ([ee12dc3](https://github.com/chrischall/warapp-mcp/commit/ee12dc39aaa095c82f5af7c2a8161acd57e8cc14))

## [0.23.1](https://github.com/chrischall/warapp-mcp/compare/v0.23.0...v0.23.1) (2026-11-29)


### Bug Fixes

* **calibration:** keep a long harness run alive with progress after each game ([#669](https://github.com/chrischall/warapp-mcp/issues/669)) ([6b3ee6b](https://github.com/chrischall/warapp-mcp/commit/6b3ee6b28e040126fc75ece7529713497b3fda37))
* **planner:** value a count-based district by every bonus its completion triggers ([#668](https://github.com/chrischall/warapp-mcp/issues/668)) ([6af035c](https://github.com/chrischall/warapp-mcp/commit/6af035c7c3e330c941d378df111485456de2b94a))
* **relations:** stop reading my own Airlift as a truce partner's attack ([#666](https://github.com/chrischall/warapp-mcp/issues/666)) ([a612896](https://github.com/chrischall/warapp-mcp/commit/a61289672d5e85dfac9a2feaad863d7cf4c230c1))

## [0.23.0](https://github.com/chrischall/warapp-mcp/compare/v0.22.1...v0.23.0) (2026-11-29)


### Features

* **chat:** show reactions and shared images, and react to a message ([#646](https://github.com/chrischall/warapp-mcp/issues/646)) ([31c0834](https://github.com/chrischall/warapp-mcp/commit/31c083449871a93a46c3e5f888402895ff133d26))
* invitations, game creation from templates, tournaments, Quickmatch, clans and forums (6.09) ([#659](https://github.com/chrischall/warapp-mcp/issues/659)) ([dd5c946](https://github.com/chrischall/warapp-mcp/commit/dd5c94695f2f03838d817852969eaafb593d8dc8))
* **ladders:** read war.app ladders, standings and ladder players, and join or leave a ladder ([#654](https://github.com/chrischall/warapp-mcp/issues/654)) ([6776d8f](https://github.com/chrischall/warapp-mcp/commit/6776d8f1c176d69ce6f6a22df23dee65f7547058))
* **mail:** read war.app private mail, flag unread mail, and reply, send, add players and delete (6.09) ([#648](https://github.com/chrischall/warapp-mcp/issues/648)) ([c02923b](https://github.com/chrischall/warapp-mcp/commit/c02923b501e277b03bdf94e52e237780150bb0fc))
* **social:** read my friends and block list, and nudge a player holding a game up ([#643](https://github.com/chrischall/warapp-mcp/issues/643)) ([83d4925](https://github.com/chrischall/warapp-mcp/commit/83d49251036832c7b73ce08194d68fb6b41f022e))
* **surrender:** team surrender, vote to end and boot a stalled player ([#644](https://github.com/chrischall/warapp-mcp/issues/644)) ([c854c66](https://github.com/chrischall/warapp-mcp/commit/c854c66105b8ebefd47f02c988f7f4c4e7d6c77b))


### Bug Fixes

* **outlook:** the surrender line skips the opening and turns where I am as strong ([#623](https://github.com/chrischall/warapp-mcp/issues/623)) ([#624](https://github.com/chrischall/warapp-mcp/issues/624)) ([1a9f385](https://github.com/chrischall/warapp-mcp/commit/1a9f385628f7b5a7ae4cd360a0e4dbc9f7166623))
* **planner:** retake a cheap lost member of my bonus even when behind ([#662](https://github.com/chrischall/warapp-mcp/issues/662)) ([52ef5e0](https://github.com/chrischall/warapp-mcp/commit/52ef5e059ab105be344b36e0d81defb02d79512d))
* **protocol:** speak war.app's 6.09 client protocol (244), so boards decode with the current client again ([#627](https://github.com/chrischall/warapp-mcp/issues/627)) ([d68f7f4](https://github.com/chrischall/warapp-mcp/commit/d68f7f4173803b00c4d71a654177a479437eb048))
* **writes:** confirm only a new mail or forum reply, read declines and take-backs right, and decline invitations ([#663](https://github.com/chrischall/warapp-mcp/issues/663)) ([20a04a0](https://github.com/chrischall/warapp-mcp/commit/20a04a0a7b680f0f43279d58caaa23b002342ddd))


### Documentation

* **mint:** say once that every war.app change waits for a confirmation, instead of naming each write in the 300-character summary ([#651](https://github.com/chrischall/warapp-mcp/issues/651)) ([81d6865](https://github.com/chrischall/warapp-mcp/commit/81d6865a7366e771a13391bac40a5a2dcdeb5479))
* **tools:** name the notification methods by their protocol 244 ids ([#642](https://github.com/chrischall/warapp-mcp/issues/642)) ([3a88e2b](https://github.com/chrischall/warapp-mcp/commit/3a88e2b7e9a1be3d78701865604197a71be71003))

## [0.22.1](https://github.com/chrischall/warapp-mcp/compare/v0.22.0...v0.22.1) (2026-11-28)


### Bug Fixes

* **check-plan:** the headroom table and the empty-border warning count my Airlifts ([#618](https://github.com/chrischall/warapp-mcp/issues/618)) ([#621](https://github.com/chrischall/warapp-mcp/issues/621)) ([4b71411](https://github.com/chrischall/warapp-mcp/commit/4b714113da40526e4b40c0f3dc8a2aaa8d8a4390))
* **estimates:** no track calibration in a 1v1, and only a format's own bands elsewhere ([#616](https://github.com/chrischall/warapp-mcp/issues/616)) ([9cf91e9](https://github.com/chrischall/warapp-mcp/commit/9cf91e9bf94cd3c41c577d1b9ebcd4199ba29b71))
* **planner:** in a 1v1 in contact a floored home bonus takes the leftover before far advances ([#615](https://github.com/chrischall/warapp-mcp/issues/615)) ([084d446](https://github.com/chrischall/warapp-mcp/commit/084d4464704dd304370f6d840094f44872ce0421))
* **submit:** the bait warning skips neutral targets ([#617](https://github.com/chrischall/warapp-mcp/issues/617)) ([#620](https://github.com/chrischall/warapp-mcp/issues/620)) ([92ec3d7](https://github.com/chrischall/warapp-mcp/commit/92ec3d705b8539e7f09d79ebc0556748ef550bc9))

## [0.22.0](https://github.com/chrischall/warapp-mcp/compare/v0.21.0...v0.22.0) (2026-11-27)


### Features

* **check-plan:** warn of bait, an attack the target's neighbouring stacks can reinforce first ([#593](https://github.com/chrischall/warapp-mcp/issues/593)) ([#614](https://github.com/chrischall/warapp-mcp/issues/614)) ([513c1da](https://github.com/chrischall/warapp-mcp/commit/513c1daf64e08ca97619a95f60d5dc789e1530a1))
* **planner:** a break may attack out of a conceded border, funded by the deploy ([#593](https://github.com/chrischall/warapp-mcp/issues/593)) ([#611](https://github.com/chrischall/warapp-mcp/issues/611)) ([a97bee7](https://github.com/chrischall/warapp-mcp/commit/a97bee7345b94f4615f3f44b2e2d0f8b7c34bac7))


### Bug Fixes

* **planner:** a floored hub-only hold no longer holds back completions ([#602](https://github.com/chrischall/warapp-mcp/issues/602)) ([#610](https://github.com/chrischall/warapp-mcp/issues/610)) ([f70af98](https://github.com/chrischall/warapp-mcp/commit/f70af988c4988b4c7ff20259d44a57342cc7e7e9))


### Documentation

* split CLAUDE.md into folder-scoped files ([#612](https://github.com/chrischall/warapp-mcp/issues/612)) ([d893b9d](https://github.com/chrischall/warapp-mcp/commit/d893b9dd1f79f11c20c3f371ec631d4655db217a))

## [0.21.0](https://github.com/chrischall/warapp-mcp/compare/v0.20.0...v0.21.0) (2026-11-27)


### Features

* **planner:** ranked options, alternative plans and facts on request for the calling model ([#606](https://github.com/chrischall/warapp-mcp/issues/606)) ([#607](https://github.com/chrischall/warapp-mcp/issues/607)) ([24c1dfb](https://github.com/chrischall/warapp-mcp/commit/24c1dfb36a267d0bc211b2d67cdf639e667be589))

## [0.20.0](https://github.com/chrischall/warapp-mcp/compare/v0.19.0...v0.20.0) (2026-11-27)


### Features

* **planner:** streamlined defence, stacks-alone border sizing, self-play arena ([#603](https://github.com/chrischall/warapp-mcp/issues/603)) ([8566787](https://github.com/chrischall/warapp-mcp/commit/85667872c6ce5e2b5e7e7673d2ccb230bec377ff))

## [0.19.0](https://github.com/chrischall/warapp-mcp/compare/v0.18.0...v0.19.0) (2026-11-27)


### Features

* **estimates:** calibrate the tracked income by past games' coverage band ([#568](https://github.com/chrischall/warapp-mcp/issues/568)) ([#581](https://github.com/chrischall/warapp-mcp/issues/581)) ([c0d6bd3](https://github.com/chrischall/warapp-mcp/commit/c0d6bd3aca355366486d0a98ed6cbe43fb891566))
* **planner:** break an opponent's partly fogged bonus in a 1v1, sized for a partial deploy ([#593](https://github.com/chrischall/warapp-mcp/issues/593)) ([#597](https://github.com/chrischall/warapp-mcp/issues/597)) ([88f0570](https://github.com/chrischall/warapp-mcp/commit/88f05704cf7f33f2e88dbb11f78c3794db0880eb))


### Bug Fixes

* **deps:** bump undici from 8.12.4 to 8.13.1 in the production-dependencies group ([#595](https://github.com/chrischall/warapp-mcp/issues/595)) ([4aed6f7](https://github.com/chrischall/warapp-mcp/commit/4aed6f75b276db1fc9563c3b8d3bb7a0c7ad7a4e))
* **planner:** never advance a bonus the same plan concedes a member of ([#593](https://github.com/chrischall/warapp-mcp/issues/593)) ([#598](https://github.com/chrischall/warapp-mcp/issues/598)) ([9fafdf5](https://github.com/chrischall/warapp-mcp/commit/9fafdf5492f0d1ea67731de203a34ce797541207))
* **planner:** value a held bonus's hub member for the members its fall takes ([#593](https://github.com/chrischall/warapp-mcp/issues/593)) ([#600](https://github.com/chrischall/warapp-mcp/issues/600)) ([22690ac](https://github.com/chrischall/warapp-mcp/commit/22690acd5da98e73dd08290728021f6d65ec8749))

## [0.18.0](https://github.com/chrischall/warapp-mcp/compare/v0.17.0...v0.18.0) (2026-11-25)


### Features

* **calibration:** name the tracker step that held each low estimate ([#586](https://github.com/chrischall/warapp-mcp/issues/586)) ([#592](https://github.com/chrischall/warapp-mcp/issues/592)) ([0495300](https://github.com/chrischall/warapp-mcp/commit/0495300f01372d601625a0b47db11e8d575bf5dc))
* **pace:** flag an opening turn close to its boot ([#504](https://github.com/chrischall/warapp-mcp/issues/504)) ([#589](https://github.com/chrischall/warapp-mcp/issues/589)) ([44bc32e](https://github.com/chrischall/warapp-mcp/commit/44bc32ec5715a8951c9ecdd5974b8e2bf77a00ee))


### Bug Fixes

* **calibration:** count a catch-up only from a jump on a planned turn ([#586](https://github.com/chrischall/warapp-mcp/issues/586)) ([#591](https://github.com/chrischall/warapp-mcp/issues/591)) ([a2b9459](https://github.com/chrischall/warapp-mcp/commit/a2b9459905ba0733bb176f9e1e6819b1de981802))

## [0.17.0](https://github.com/chrischall/warapp-mcp/compare/v0.16.0...v0.17.0) (2026-11-25)


### Features

* **decision-log:** log the tracker's internals and keep logged games' maps ([#586](https://github.com/chrischall/warapp-mcp/issues/586)) ([#587](https://github.com/chrischall/warapp-mcp/issues/587)) ([2d7c7bd](https://github.com/chrischall/warapp-mcp/commit/2d7c7bd1ddf93c0a50e89b2195653e844886ac26))

## [0.16.0](https://github.com/chrischall/warapp-mcp/compare/v0.15.0...v0.16.0) (2026-11-25)


### Features

* **backfill:** list each finished game one by one, and re-read older games ([#583](https://github.com/chrischall/warapp-mcp/issues/583)) ([#584](https://github.com/chrischall/warapp-mcp/issues/584)) ([f148dae](https://github.com/chrischall/warapp-mcp/commit/f148dae52fa127bdf335213f31e524dc6769fdb0))

## [0.15.0](https://github.com/chrischall/warapp-mcp/compare/v0.14.0...v0.15.0) (2026-11-25)


### ⚠ BREAKING CHANGES

* **estimates:** a `known_income` entry given to `warapp_plan_turn` or `warapp_check_plan` without a `source` now defaults to `"board"` and no longer scales the other opponents' fog prior ([#444](https://github.com/chrischall/warapp-mcp/issues/444)). Pass `source: "chat"` for a stated income to keep that. Incomes kept by `warapp_record_intel` still count as chat. The output contract is unchanged: `stated.ratio` is still mean ÷ mine, and the new `stated.scale` holds the factor applied.

### Features

* **calibration:** log each estimate stage and score it against the truth ([#568](https://github.com/chrischall/warapp-mcp/issues/568)) ([#582](https://github.com/chrischall/warapp-mcp/issues/582)) ([845013a](https://github.com/chrischall/warapp-mcp/commit/845013aa2e19a27768ad3345fc3eab9725ae7309))
* **estimates:** let a well-read turn's low end lift the 1.3x rise cap ([#576](https://github.com/chrischall/warapp-mcp/issues/576)) ([1c82012](https://github.com/chrischall/warapp-mcp/commit/1c82012c9ab1700ff7d2936c5025db8be2fff865))
* **estimates:** only chat-stated incomes from two players rescale the other opponents ([#574](https://github.com/chrischall/warapp-mcp/issues/574)) ([8f3b1eb](https://github.com/chrischall/warapp-mcp/commit/8f3b1ebdc61ba63cf781d2fd178c8f02cf4faf62))
* **estimates:** show the uncapped observed income and when a known income rescaled others ([#572](https://github.com/chrischall/warapp-mcp/issues/572)) ([6469951](https://github.com/chrischall/warapp-mcp/commit/64699512b29e0427fb1fc6ecdd8eb4501cb6dce4))
* warapp_calibration and warapp_turn_history ([#569](https://github.com/chrischall/warapp-mcp/issues/569), [#570](https://github.com/chrischall/warapp-mcp/issues/570)) ([#571](https://github.com/chrischall/warapp-mcp/issues/571)) ([a167dba](https://github.com/chrischall/warapp-mcp/commit/a167dba262545d478945e9764d3e16c6903a2329))


### Bug Fixes

* **check-plan:** name players in the [#567](https://github.com/chrischall/warapp-mcp/issues/567) warnings by name and id ([#577](https://github.com/chrischall/warapp-mcp/issues/577)) ([2c5b887](https://github.com/chrischall/warapp-mcp/commit/2c5b88783a0a019a276fdd3b35e433bd15da4fdc))


### Documentation

* **#567:** drop the DRAFT wording now the owner has approved the rule ([#580](https://github.com/chrischall/warapp-mcp/issues/580)) ([4943e64](https://github.com/chrischall/warapp-mcp/commit/4943e642b408a4dc940db321401b4eeaefc9a0db))

## [0.14.0](https://github.com/chrischall/warapp-mcp/compare/v0.13.1...v0.14.0) (2026-11-24)


### Features

* **cards:** offer an Airlift plan beside the plain plan in warapp_plan_turn ([#557](https://github.com/chrischall/warapp-mcp/issues/557)) ([2c6b77f](https://github.com/chrischall/warapp-mcp/commit/2c6b77f5faa39a46d6f917da45d3ca988496dddf))
* **cards:** play Emergency Blockade and Blockade through the Airlift pipeline ([#561](https://github.com/chrischall/warapp-mcp/issues/561)) ([ed51344](https://github.com/chrischall/warapp-mcp/commit/ed5134409472dd9ce57df148ce1242b7b863443b))
* **cards:** play the Bomb through the Airlift pipeline ([#560](https://github.com/chrischall/warapp-mcp/issues/560)) ([815b583](https://github.com/chrischall/warapp-mcp/commit/815b5839a448c2f568f7a1b649d13c2ce883f83d))
* **cards:** show my hand, simulate Airlifts exactly and verify them after submit ([#555](https://github.com/chrischall/warapp-mcp/issues/555)) ([5c77da3](https://github.com/chrischall/warapp-mcp/commit/5c77da3c582729cd05be18decee8b9727051b05a))
* **cards:** stage an Airlift for next turn's capture in the Airlift plan ([#559](https://github.com/chrischall/warapp-mcp/issues/559)) ([577ba15](https://github.com/chrischall/warapp-mcp/commit/577ba15e881c5b94c4f5ac006b2773883d64e611))
* **output:** show times in your timezone with WARAPP_TIMEZONE ([#549](https://github.com/chrischall/warapp-mcp/issues/549)) ([05f4350](https://github.com/chrischall/warapp-mcp/commit/05f4350620309f229ef3d0348152d82d6ad3ebef))
* **relations:** per-territory caps on an active truce ([#550](https://github.com/chrischall/warapp-mcp/issues/550)) ([3a6f1f9](https://github.com/chrischall/warapp-mcp/commit/3a6f1f95a870f58e7dc64b3ec86fdc9b14e4033c))
* **relations:** record a coordinated attack with a partner (report only) ([#552](https://github.com/chrischall/warapp-mcp/issues/552)) ([727e28d](https://github.com/chrischall/warapp-mcp/commit/727e28d8431ea0e48af158dbbf780ee5550bbb67))


### Documentation

* **cards:** describe the wall plan as built and owner-approved ([#565](https://github.com/chrischall/warapp-mcp/issues/565)) ([913f4a9](https://github.com/chrischall/warapp-mcp/commit/913f4a95b3617cfc9c0e452484b33fa501598542))
* **check-plan:** add the missing space before the Sanctions sentence ([#566](https://github.com/chrischall/warapp-mcp/issues/566)) ([9dea4b7](https://github.com/chrischall/warapp-mcp/commit/9dea4b7ac5197ae1f3fcb1cb57f9c4ba9678d677))
* **relations:** keep breachWatch's doc comment above breachWatch ([#554](https://github.com/chrischall/warapp-mcp/issues/554)) ([a51077e](https://github.com/chrischall/warapp-mcp/commit/a51077e69d44f61b5e70c1c3b6a270ab1cd0447c))

## [0.13.1](https://github.com/chrischall/warapp-mcp/compare/v0.13.0...v0.13.1) (2026-11-24)


### Bug Fixes

* **end-of-game:** keep the winner's last board, mark surrender-into-AI seats, and show the stats version ([#547](https://github.com/chrischall/warapp-mcp/issues/547)) ([1d58b91](https://github.com/chrischall/warapp-mcp/commit/1d58b91a8204cc7d578c3e510fd8c3b95dd48199))

## [0.13.0](https://github.com/chrischall/warapp-mcp/compare/v0.12.1...v0.13.0) (2026-11-24)


### Features

* **outlook:** advise a coalition with the trailing players before surrendering a free-for-all ([#544](https://github.com/chrischall/warapp-mcp/issues/544)) ([16a6ac6](https://github.com/chrischall/warapp-mcp/commit/16a6ac60bb766a4566abf0682ad1a4151ea52ea0))


### Bug Fixes

* **end-of-game:** stop and resume seat lines as the client does; AI-taken seats ([#543](https://github.com/chrischall/warapp-mcp/issues/543)) ([6372900](https://github.com/chrischall/warapp-mcp/commit/6372900c16a873b5ee9854d529dbd073aeca0a1c))

## [0.12.1](https://github.com/chrischall/warapp-mcp/compare/v0.12.0...v0.12.1) (2026-11-23)


### Bug Fixes

* **get-game:** keep the raw history out of the compact view ([#538](https://github.com/chrischall/warapp-mcp/issues/538)) ([de62294](https://github.com/chrischall/warapp-mcp/commit/de62294f21a39d76d1788ac2902c2516d6f5e1de))

## [0.12.0](https://github.com/chrischall/warapp-mcp/compare/v0.11.0...v0.12.0) (2026-11-23)


### Features

* **cards:** Gift verified live; a completing gift goes into the orders ([#435](https://github.com/chrischall/warapp-mcp/issues/435)) ([#534](https://github.com/chrischall/warapp-mcp/issues/534)) ([549301e](https://github.com/chrischall/warapp-mcp/commit/549301ec345c0a0d2689a78b84608f5ce98e0b76))
* **cards:** model Sanctions on every income and a card clock that resets on seen plays ([#516](https://github.com/chrischall/warapp-mcp/issues/516)) ([27ab81a](https://github.com/chrischall/warapp-mcp/commit/27ab81addbe5400055403ffe12da06f3e0c8f2ac))
* **commander:** keep a one-territory commander safe against fogged neighbours ([#529](https://github.com/chrischall/warapp-mcp/issues/529)) ([2568f11](https://github.com/chrischall/warapp-mcp/commit/2568f11b35eb2ba1f91954b041772f0ade7d1963))
* **deploy:** Local Deployment limits for zero-value bonuses and the helper mod ([#527](https://github.com/chrischall/warapp-mcp/issues/527)) ([9d2dbae](https://github.com/chrischall/warapp-mcp/commit/9d2dbae678428be41a6cb681eeca8b3f125e33b7))
* **end-of-game:** per-player stats and closing out a finished game ([#528](https://github.com/chrischall/warapp-mcp/issues/528)) ([55edbee](https://github.com/chrischall/warapp-mcp/commit/55edbeeb2231ab6d434b39fa07991deaab729daa))
* **picks:** rank single-pick starts on huge maps ([#525](https://github.com/chrischall/warapp-mcp/issues/525)) ([113fcb9](https://github.com/chrischall/warapp-mcp/commit/113fcb9d151eb3770a3cc9847c0bb85f4015f41c))
* **relations:** Diplomacy 2 mod alliances as enforced truces ([#524](https://github.com/chrischall/warapp-mcp/issues/524)) ([7af7953](https://github.com/chrischall/warapp-mcp/commit/7af79536e4a8cb75936689893a30e248b7bb385f))
* **scale:** ~100-opponent games, mention-aware chat and boot-time pace ([#530](https://github.com/chrischall/warapp-mcp/issues/530)) ([7d8ca32](https://github.com/chrischall/warapp-mcp/commit/7d8ca326c6d6fe7379864f23deb00e18acbe867c))


### Bug Fixes

* address auto-review follow-ups for [#529](https://github.com/chrischall/warapp-mcp/issues/529) and [#530](https://github.com/chrischall/warapp-mcp/issues/530) ([#535](https://github.com/chrischall/warapp-mcp/issues/535)) ([219af5e](https://github.com/chrischall/warapp-mcp/commit/219af5eb805c8d79993044e36ef8561ed20848ce))
* **bonuses:** use the game's overridden bonus values and minimum army bonus everywhere ([#518](https://github.com/chrischall/warapp-mcp/issues/518)) ([89a78ca](https://github.com/chrischall/warapp-mcp/commit/89a78ca906716fdea473595f36484ba09c1c4af3))
* **cards:** value opponents' progressive Reinforcement cards correctly and drop a stale Sanctions warning ([#521](https://github.com/chrischall/warapp-mcp/issues/521)) ([9173722](https://github.com/chrischall/warapp-mcp/commit/917372294c904779fb29741edee91d3ff0b38537))
* **commander:** count only likely starts as fogged attackers ([#533](https://github.com/chrischall/warapp-mcp/issues/533)) ([62fe11e](https://github.com/chrischall/warapp-mcp/commit/62fe11e5f90fb1d5744af6cd7480c543e6448720))
* **outlook:** use calibrated income for fogged leaders in howLost and the surrender check ([#537](https://github.com/chrischall/warapp-mcp/issues/537)) ([d30d2c9](https://github.com/chrischall/warapp-mcp/commit/d30d2c9a7e46fa2dc322bcf08d751d736a271100))


### Documentation

* **end-of-game:** warapp_close_finished_game verified live ([#536](https://github.com/chrischall/warapp-mcp/issues/536)) ([e7aa390](https://github.com/chrischall/warapp-mcp/commit/e7aa39073d059b46216457618ef3fee57b44e3d6))

## [0.11.0](https://github.com/chrischall/warapp-mcp/compare/v0.10.0...v0.11.0) (2026-11-23)


### Features

* **chat:** territory and bonus links in chat ([#514](https://github.com/chrischall/warapp-mcp/issues/514)) ([e031143](https://github.com/chrischall/warapp-mcp/commit/e031143e8f9a5886e30fe52ee63c0da46c62c7a9))
* **relations:** partner-approved truce exceptions that are not breaks ([#512](https://github.com/chrischall/warapp-mcp/issues/512)) ([863804f](https://github.com/chrischall/warapp-mcp/commit/863804f0349391a748fae480f69b61a5b6ab9b2d))


### Bug Fixes

* **chat:** never mark a game seen that the inbox filter leaves out ([#515](https://github.com/chrischall/warapp-mcp/issues/515)) ([2abf9b2](https://github.com/chrischall/warapp-mcp/commit/2abf9b2796fafa57bd56d6da5bcee29b4b7628df))

## [0.10.0](https://github.com/chrischall/warapp-mcp/compare/v0.9.0...v0.10.0) (2026-11-23)


### Features

* **calibrate:** split the opening benchmark by era, with medians and missed turns apart ([#507](https://github.com/chrischall/warapp-mcp/issues/507)) ([6e4542f](https://github.com/chrischall/warapp-mcp/commit/6e4542fdc92fa3e2245f4a7afeb0a928f0dcb816))
* **chat:** unread chat in the game list and inbox, one-step mark read ([#510](https://github.com/chrischall/warapp-mcp/issues/510)) ([69f5ef6](https://github.com/chrischall/warapp-mcp/commit/69f5ef676126e0fc0cce01bb1dfbf14c37c28137))
* **turn:** warn when the orders delay the nearest bonus ([#508](https://github.com/chrischall/warapp-mcp/issues/508)) ([9ffcabf](https://github.com/chrischall/warapp-mcp/commit/9ffcabf4c29c7d8692ee955d260f2a84696e731a))

## [0.9.0](https://github.com/chrischall/warapp-mcp/compare/v0.8.0...v0.9.0) (2026-11-23)


### Features

* **cards:** read opponents' unfogged Reinforcement plays from the history ([#427](https://github.com/chrischall/warapp-mcp/issues/427)) ([#499](https://github.com/chrischall/warapp-mcp/issues/499)) ([0091646](https://github.com/chrischall/warapp-mcp/commit/009164661b84fc85f4728a3b45b8cf673edfbd36))
* **planner:** the nearest bonus's steps are funded first while [#319](https://github.com/chrischall/warapp-mcp/issues/319) fires ([#416](https://github.com/chrischall/warapp-mcp/issues/416)) ([#502](https://github.com/chrischall/warapp-mcp/issues/502)) ([81fdcc8](https://github.com/chrischall/warapp-mcp/commit/81fdcc88b7a6298937aae71ed8189a4d783ad984))
* **turn:** read back my committed orders (warapp_get_my_orders) ([#501](https://github.com/chrischall/warapp-mcp/issues/501)) ([698acd0](https://github.com/chrischall/warapp-mcp/commit/698acd005b96b04741718298ec12a63f4b09a14b))


### Bug Fixes

* **teams:** verify teammate order and pick reads live ([#435](https://github.com/chrischall/warapp-mcp/issues/435)) ([#498](https://github.com/chrischall/warapp-mcp/issues/498)) ([0793336](https://github.com/chrischall/warapp-mcp/commit/0793336fae469a03c70bbc6023c6287e68a1a30f))

## [0.8.0](https://github.com/chrischall/warapp-mcp/compare/v0.7.0...v0.8.0) (2026-11-23)


### Features

* **cards:** count an opponent's Reinforcement card once and run its clock at the expected rate ([#427](https://github.com/chrischall/warapp-mcp/issues/427)) ([#491](https://github.com/chrischall/warapp-mcp/issues/491)) ([e84520b](https://github.com/chrischall/warapp-mcp/commit/e84520b75adabe243e3e6b97fb06cdc752c56204))
* **join:** the joining policy is a refusal, with the handicap rules added ([#423](https://github.com/chrischall/warapp-mcp/issues/423)) ([#471](https://github.com/chrischall/warapp-mcp/issues/471)) ([c1760d0](https://github.com/chrischall/warapp-mcp/commit/c1760d0e1216a8a8d4a66f350e9fa9b0c7498524))
* **join:** warn before joining a tournament game ([#423](https://github.com/chrischall/warapp-mcp/issues/423)) ([#481](https://github.com/chrischall/warapp-mcp/issues/481)) ([59558ad](https://github.com/chrischall/warapp-mcp/commit/59558adbf3dc8eed3538375150df87fd7fff6001))
* **outlook:** advise a coalition against the leader before the surrender line ([#445](https://github.com/chrischall/warapp-mcp/issues/445)) ([#473](https://github.com/chrischall/warapp-mcp/issues/473)) ([8101535](https://github.com/chrischall/warapp-mcp/commit/8101535ff52521439d7a83171f132f595be0f3b4))
* **picks:** replace a 1v1 primary pick that only pays beside the pick above it ([#429](https://github.com/chrischall/warapp-mcp/issues/429)) ([#487](https://github.com/chrischall/warapp-mcp/issues/487)) ([9a8f29c](https://github.com/chrischall/warapp-mcp/commit/9a8f29cf78d786953d16dd3dd76d14ef56d45ba5))
* **planner:** a doomed conceded stack attacks out or merges instead of standing ([#431](https://github.com/chrischall/warapp-mcp/issues/431)) ([#490](https://github.com/chrischall/warapp-mcp/issues/490)) ([c111426](https://github.com/chrischall/warapp-mcp/commit/c111426898bfdc644270751e574d7f31cf52f87d))
* **planner:** a lone foothold carries its building share, not the whole bonus ([#425](https://github.com/chrischall/warapp-mcp/issues/425)) ([#483](https://github.com/chrischall/warapp-mcp/issues/483)) ([c1a0ca1](https://github.com/chrischall/warapp-mcp/commit/c1a0ca14d9e0ebbaa064578a34ae34463bbb477d))
* **planner:** complete a bonus that repays its losses in one turn ([#422](https://github.com/chrischall/warapp-mcp/issues/422)) ([#486](https://github.com/chrischall/warapp-mcp/issues/486)) ([288bc65](https://github.com/chrischall/warapp-mcp/commit/288bc65fcaaca6ed4770c4ec76e9c5f4772764a9))
* **planner:** count only the income Local Deployment lets reach the gates in the 1v1 gate budget ([#433](https://github.com/chrischall/warapp-mcp/issues/433)) ([#493](https://github.com/chrischall/warapp-mcp/issues/493)) ([7daf87c](https://github.com/chrischall/warapp-mcp/commit/7daf87c6556335dae69c29d2e1bf9e3754e08ad6))
* **planner:** finish the nearest bonus first: count armies beside it, ignore +1 bonuses ([#416](https://github.com/chrischall/warapp-mcp/issues/416)) ([#484](https://github.com/chrischall/warapp-mcp/issues/484)) ([ef4805e](https://github.com/chrischall/warapp-mcp/commit/ef4805ed13418cf38a071956d22a1330d5e06259))
* **planner:** retake a lost held-bonus member in every format ([#430](https://github.com/chrischall/warapp-mcp/issues/430)) ([#488](https://github.com/chrischall/warapp-mcp/issues/488)) ([2366430](https://github.com/chrischall/warapp-mcp/commit/2366430b684d8b58a712c84df080cafcc101e576))
* **planner:** shorter capture payback and no wastelands while a 1v1's gates are short ([#432](https://github.com/chrischall/warapp-mcp/issues/432)) ([#489](https://github.com/chrischall/warapp-mcp/issues/489)) ([4ed1d2f](https://github.com/chrischall/warapp-mcp/commit/4ed1d2fec6e60f7c6124a6ef107170ac39506bca))
* **planner:** take free no-loss neutral captures and warn about idle stacks beside them ([#426](https://github.com/chrischall/warapp-mcp/issues/426)) ([#485](https://github.com/chrischall/warapp-mcp/issues/485)) ([f86b54c](https://github.com/chrischall/warapp-mcp/commit/f86b54c2fd6ce626922cad481cce314c275ea5d4))
* **teams:** the nearer teammate works a shared bonus when Gift is in play; team-game fixes ([#435](https://github.com/chrischall/warapp-mcp/issues/435)) ([#492](https://github.com/chrischall/warapp-mcp/issues/492)) ([7dfda54](https://github.com/chrischall/warapp-mcp/commit/7dfda541adca070db8f799f92eb56ca6e665c3c8))


### Bug Fixes

* **picks:** document the team-game teammate-list refusal; sweep auto-review follow-ups ([#496](https://github.com/chrischall/warapp-mcp/issues/496)) ([9bb203d](https://github.com/chrischall/warapp-mcp/commit/9bb203d0a29c3f1ef3172eca47a6f45b0435d436))
* **picks:** rank a very large map from its best bonuses, with a time budget and a bounded compact view ([#474](https://github.com/chrischall/warapp-mcp/issues/474)) ([85f1bcf](https://github.com/chrischall/warapp-mcp/commit/85f1bcf756345b4a44b4683579d3cabd1b41deaf))
* **picks:** rank by score alone when every territory is dealt ([#476](https://github.com/chrischall/warapp-mcp/issues/476)) ([#494](https://github.com/chrischall/warapp-mcp/issues/494)) ([dd4eb85](https://github.com/chrischall/warapp-mcp/commit/dd4eb857529ca2d4c405be1d60c857203f22e174))
* **picks:** rank very large maps by each territory's own opening, within the budget ([#476](https://github.com/chrischall/warapp-mcp/issues/476)) ([#482](https://github.com/chrischall/warapp-mcp/issues/482)) ([18116fc](https://github.com/chrischall/warapp-mcp/commit/18116fc15ff089c18185ad703e20eaeeb82bcb2b))
* **planner:** idle stacks walk up behind conceded borders when no front is reachable ([#497](https://github.com/chrischall/warapp-mcp/issues/497)) ([ee12355](https://github.com/chrischall/warapp-mcp/commit/ee123554f2da868a10bdb681d870983759be8dff))


### Refactor

* one gameBaseIncome accessor; GOLDEN_DUMP for reviewing golden updates ([#433](https://github.com/chrischall/warapp-mcp/issues/433)) ([#466](https://github.com/chrischall/warapp-mcp/issues/466)) ([33d57e9](https://github.com/chrischall/warapp-mcp/commit/33d57e9121a6921de6522cfdfcc80e1bde47c83f))
* split the deploy-estimate and income helpers out of plan/shared.ts ([#469](https://github.com/chrischall/warapp-mcp/issues/469)) ([d1ce252](https://github.com/chrischall/warapp-mcp/commit/d1ce252ecd54b1ae14481faa000c3589b653269f))
* split the opponent-observation block out of plan/shared.ts ([#467](https://github.com/chrischall/warapp-mcp/issues/467)) ([971ab6c](https://github.com/chrischall/warapp-mcp/commit/971ab6cb88095f5acb71f3cb69570238c14c7d98))
* split withdrawals out of plan/holds.ts and the strike stack out of plan/strike.ts ([#470](https://github.com/chrischall/warapp-mcp/issues/470)) ([12a2f0d](https://github.com/chrischall/warapp-mcp/commit/12a2f0d4c491e32db77bb426790de8f67a745551))


### Documentation

* Reconnaissance is accepted live ([#463](https://github.com/chrischall/warapp-mcp/issues/463)) ([#464](https://github.com/chrischall/warapp-mcp/issues/464)) ([336be79](https://github.com/chrischall/warapp-mcp/commit/336be792b3bef260ba54b84c7c996d167f03add6))

## [0.7.0](https://github.com/chrischall/warapp-mcp/compare/v0.6.0...v0.7.0) (2026-11-20)


### Features

* **cards:** mark the Reconnaissance play verified live, so an advised play goes into the plan's orders ([#443](https://github.com/chrischall/warapp-mcp/issues/443)) ([#462](https://github.com/chrischall/warapp-mcp/issues/462)) ([901a3e4](https://github.com/chrischall/warapp-mcp/commit/901a3e4f921fb17235df41be4f1cc4c9148df519))
* **chat:** classify other players' chat, advise a reply, show it to the model, and gate automated replies and turn blocks (both off) ([#447](https://github.com/chrischall/warapp-mcp/issues/447)) ([e46ff34](https://github.com/chrischall/warapp-mcp/commit/e46ff34ea62fbf9c065d71407b5a1f1075e8b8c2))
* **decisions:** log every turn's view, decision and outcome with end-of-game truth, and replay it offline ([#413](https://github.com/chrischall/warapp-mcp/issues/413)) ([d5e0c3a](https://github.com/chrischall/warapp-mcp/commit/d5e0c3aceedc0a3f6f74185316892c219db40dc4))
* **decisions:** log timing, checks, cards, seat events, joins and picks, tag game kinds, and export games for review ([#446](https://github.com/chrischall/warapp-mcp/issues/446)) ([5e97507](https://github.com/chrischall/warapp-mcp/commit/5e97507ec7c67787d5014b80a4feb06e6b2774f1))
* **planner:** race for vacated land with a breach force, size one full-deploy border per opponent, cap holds, and spend a stockpile ([#455](https://github.com/chrischall/warapp-mcp/issues/455)) ([7d968e1](https://github.com/chrischall/warapp-mcp/commit/7d968e178bd6740f17a693780e434d9ea3a67435))
* **planner:** race for vacated land, stop the fog ratchet while leading, rank prior-only holds after captures, and spend a stockpile ([#450](https://github.com/chrischall/warapp-mcp/issues/450)) ([35562e4](https://github.com/chrischall/warapp-mcp/commit/35562e4a931ba36d5a0b8f8d8ff6259f3df6d2c7))
* **planner:** raise estimates from proof and lower them gradually, cap the fog at the map winners' pace, and a clearer outlook with surrender-line advice ([#453](https://github.com/chrischall/warapp-mcp/issues/453)) ([8739262](https://github.com/chrischall/warapp-mcp/commit/87392622f39beada351b4a33e64d75da4ab38acc))
* **planner:** value cities by income per army, stage toward them, guard the top earner, and sharper chat, card and since-last advice ([#448](https://github.com/chrischall/warapp-mcp/issues/448)) ([cb51650](https://github.com/chrischall/warapp-mcp/commit/cb51650d26e71cbea62b1a54f37ae96e3d2d6c17))


### Bug Fixes

* **cards:** Blockade and Airlift advice, spy plays once verified, commander armies in finished records, and read a counter-offer as a truce reply ([#461](https://github.com/chrischall/warapp-mcp/issues/461)) ([8fbbd98](https://github.com/chrischall/warapp-mcp/commit/8fbbd98531fba77b21e19a56fc1e44f8980d2f61))
* **planner:** keep off a truce partner's neutrals, no Bomb advice on a player at peace, and keep the outlook state contract ([#458](https://github.com/chrischall/warapp-mcp/issues/458)) ([31a3860](https://github.com/chrischall/warapp-mcp/commit/31a386049136fd2cede97433d120d36137d256f2))
* **planner:** read DistributionMode -1 as a limited start, full distribution without a limit, and price fogged members from what is known ([#451](https://github.com/chrischall/warapp-mcp/issues/451)) ([e44099f](https://github.com/chrischall/warapp-mcp/commit/e44099f51ad1277cd3c7e2cbb2a65faaa9e798a8))

## [0.6.0](https://github.com/chrischall/warapp-mcp/compare/v0.5.0...v0.6.0) (2026-11-20)


### Features

* **advisor:** picks fallback ranking, headroom table ranking, opening spread warning, and jab and top-up profile habits ([#403](https://github.com/chrischall/warapp-mcp/issues/403)) ([fb29b88](https://github.com/chrischall/warapp-mcp/commit/fb29b88629811967855ac977a371cb19e6ca7651))
* **cards:** advise when to play my own Emergency Blockade, and record Diplomacy as verified live ([#371](https://github.com/chrischall/warapp-mcp/issues/371)) ([bb71462](https://github.com/chrischall/warapp-mcp/commit/bb71462697c1eb31ceebe28d6e8c925d22ff40cc))
* **commerce:** buy cities with warapp_submit_turn, and say where a city pays back ([#356](https://github.com/chrischall/warapp-mcp/issues/356)) ([76efefb](https://github.com/chrischall/warapp-mcp/commit/76efefbd37e4f4e43374a7f274046c7a860d6b8e))
* **commerce:** plan Commerce games with your gold, the game's army price and the cities on the board ([#353](https://github.com/chrischall/warapp-mcp/issues/353)) ([bd83afb](https://github.com/chrischall/warapp-mcp/commit/bd83afb2ddca894c2864e805994de338f76821ca))
* **planner:** a siege goal that breaks an opponent's cheapest bonuses and holds the assault until he is weakened ([#384](https://github.com/chrischall/warapp-mcp/issues/384)) ([12b8a52](https://github.com/chrischall/warapp-mcp/commit/12b8a528a8dc8d1aafe69eb7cfaf745885f4495b))
* **planner:** avoid_territories and avoid_players on plan_turn and check_plan ([#381](https://github.com/chrischall/warapp-mcp/issues/381)) ([9abbbfa](https://github.com/chrischall/warapp-mcp/commit/9abbbfab410fdcb3955f2fce8938870878d44ebc))
* **planner:** credit a gate for what its loss opens, and keep the gate behind a conceded border ([#357](https://github.com/chrischall/warapp-mcp/issues/357)) ([5b3390b](https://github.com/chrischall/warapp-mcp/commit/5b3390b088b5adbc40139b0cf453b7da157ddacf))
* **planner:** infer who moved first from my own first-order capture ([#377](https://github.com/chrischall/warapp-mcp/issues/377)) ([c9452a2](https://github.com/chrischall/warapp-mcp/commit/c9452a249b9414f5b60c8bd322fb2240c9966dd9))
* **planner:** report my income trend, and save toward a reachable bonus when it is flat ([#360](https://github.com/chrischall/warapp-mcp/issues/360)) ([8696346](https://github.com/chrischall/warapp-mcp/commit/869634666599516ef1ceb9d22bdcff576d3bd957))
* **planner:** report the 1v1 gate budget, and stop opening a gate the income cannot hold ([#358](https://github.com/chrischall/warapp-mcp/issues/358)) ([b8a5f52](https://github.com/chrischall/warapp-mcp/commit/b8a5f526e98432e89fc3d36b90550b66fc20c22d))
* **planner:** siege memory across turns: start income, turns, income trend and re-broken bonuses ([#389](https://github.com/chrischall/warapp-mcp/issues/389)) ([40bbebb](https://github.com/chrischall/warapp-mcp/commit/40bbebb5c870fc79c845decf29f3a3ec7246b664))
* **planner:** single-army jabs at 0% luck and straight rounding, on under a siege ([#397](https://github.com/chrischall/warapp-mcp/issues/397)) ([5bc0f3f](https://github.com/chrischall/warapp-mcp/commit/5bc0f3f4fc0e60a0344255a23ef71b80da369845))
* **planner:** the profile picks the siege whenever bonus attrition fits ([#399](https://github.com/chrischall/warapp-mcp/issues/399)) ([99a7d61](https://github.com/chrischall/warapp-mcp/commit/99a7d61ecff82141402fe603d887c935cf05cbd9))
* **relations:** remember avoid targets and stated incomes so every plan applies them ([#392](https://github.com/chrischall/warapp-mcp/issues/392)) ([379f954](https://github.com/chrischall/warapp-mcp/commit/379f954dac7b0797b770de7e7626c8a0b867e30b))
* **state:** export local history and import it into the hosted server, and backfill finished games faster ([#409](https://github.com/chrischall/warapp-mcp/issues/409)) ([30f0927](https://github.com/chrischall/warapp-mcp/commit/30f09276c940374e8975caf6ce7a5b74cfe3f5b3))


### Bug Fixes

* **cards:** count a team's hand against the team's limit as war.app does (V8) ([#401](https://github.com/chrischall/warapp-mcp/issues/401)) ([a7bcb13](https://github.com/chrischall/warapp-mcp/commit/a7bcb1320ea50fea8a4a0e30981355b1061b4be5))
* **chat:** read the team and private messages GameRefresh leaves out ([#395](https://github.com/chrischall/warapp-mcp/issues/395)) ([acc4ae4](https://github.com/chrischall/warapp-mcp/commit/acc4ae47f78b3a478d9feec576ecf546f6e61b7e))
* **chat:** send chat with the 'seen nothing' markers war.app expects, so warapp_send_chat is no longer refused ([#362](https://github.com/chrischall/warapp-mcp/issues/362)) ([32115ca](https://github.com/chrischall/warapp-mcp/commit/32115cab023f0e0cb80a1ccdf83c2d5b5e1892b0))
* **check-plan:** rank truce-breaking replies and exposures after the real threats ([#379](https://github.com/chrischall/warapp-mcp/issues/379)) ([b71d9c0](https://github.com/chrischall/warapp-mcp/commit/b71d9c08bf4c75bd0ff3db0473eb35adf64657a9))
* **check-plan:** report the income left after Sanctions on me ([#380](https://github.com/chrischall/warapp-mcp/issues/380)) ([1a9eec2](https://github.com/chrischall/warapp-mcp/commit/1a9eec2ed1b0d3d4cd4a6399045457a575c1e31f))
* **deps:** bump @chrischall/mcp-utils from 3.8.1 to 3.9.0 in the production-dependencies group ([#365](https://github.com/chrischall/warapp-mcp/issues/365)) ([1bba571](https://github.com/chrischall/warapp-mcp/commit/1bba5717169beb5efde57cb2484e8f25237b4dff))
* **deps:** bump undici from 7.30.2 to 8.12.4 in the production-majors group ([#366](https://github.com/chrischall/warapp-mcp/issues/366)) ([045ed23](https://github.com/chrischall/warapp-mcp/commit/045ed23c279d7625e7faca593261a9933c4ed822))
* **planner:** a border kept for a bonus completed this turn keeps its garrison ([#388](https://github.com/chrischall/warapp-mcp/issues/388)) ([82cfa76](https://github.com/chrischall/warapp-mcp/commit/82cfa762773504c32cbdd70f51cec21e4f023193))
* **planner:** capture the one stack a held bonus faces when that costs less than holding against it ([#394](https://github.com/chrischall/warapp-mcp/issues/394)) ([5f45ab1](https://github.com/chrischall/warapp-mcp/commit/5f45ab1357a950c2f6cff196b4fc1de5b011c474))
* **planner:** fund a held bonus before a second attack sized for the same deploy ([#396](https://github.com/chrischall/warapp-mcp/issues/396)) ([1da7687](https://github.com/chrischall/warapp-mcp/commit/1da7687c9d5f3adaca607c24d82b19dbd0db1047))
* **planner:** fund borders beside a grown enemy stack before the leftover spread ([#383](https://github.com/chrischall/warapp-mcp/issues/383)) ([c5354e7](https://github.com/chrischall/warapp-mcp/commit/c5354e770d0a104ac3b4f2cf34332c1c1940feb2))
* **planner:** garrison the members of my bonus an enemy stack roaming inside it can reach ([#391](https://github.com/chrischall/warapp-mcp/issues/391)) ([b0cbd66](https://github.com/chrischall/warapp-mcp/commit/b0cbd660d008656e24d56e7a344066c0ac112db3))
* **planner:** move idle stacks steadily toward the front instead of back and forth between turns ([#370](https://github.com/chrischall/warapp-mcp/issues/370)) ([20de450](https://github.com/chrischall/warapp-mcp/commit/20de450bf98d8379864b0bab9e90d1b00a1e8e07))
* **planner:** name the siege goal in its own warning, and warn when siege_target is given without it ([#398](https://github.com/chrischall/warapp-mcp/issues/398)) ([2368509](https://github.com/chrischall/warapp-mcp/commit/2368509bb221d6386451e57d9af3bdbf5ae9de36))
* **planner:** push a contested bonus all-in once after two failed completions, else drop it for three turns ([#405](https://github.com/chrischall/warapp-mcp/issues/405)) ([7969d95](https://github.com/chrischall/warapp-mcp/commit/7969d9561a2743884c2dfcdb2b7a55dc398944cd))
* **planner:** push or drop a bonus only while another player still holds one of its missing members ([#408](https://github.com/chrischall/warapp-mcp/issues/408)) ([0ca92e4](https://github.com/chrischall/warapp-mcp/commit/0ca92e409e52ddefe87e56d326aa2ff8e9ba71f1))
* **planner:** send the leftover with the captures when its stack has nothing left to attack, and document the auto-picked siege ([#402](https://github.com/chrischall/warapp-mcp/issues/402)) ([4b50712](https://github.com/chrischall/warapp-mcp/commit/4b507126e329fbf6ed0163dfd196301c6c8ab07d))
* **planner:** size the leftover that rides a capture to its next step, and offer the rest to another capture first ([#407](https://github.com/chrischall/warapp-mcp/issues/407)) ([0b25755](https://github.com/chrischall/warapp-mcp/commit/0b2575528f322b3edc0db5e4644efe82c7d65c60))
* **planner:** stop underestimating opponents under fog, keep the fog prior after a boot, and accept a known income ([#372](https://github.com/chrischall/warapp-mcp/issues/372)) ([896046b](https://github.com/chrischall/warapp-mcp/commit/896046b53c5401d6487b089e8f2194189cf7b326))
* **planner:** warn when a held stack survives only by a handful ([#378](https://github.com/chrischall/warapp-mcp/issues/378)) ([dfcb97d](https://github.com/chrischall/warapp-mcp/commit/dfcb97d41482b18157c3f82a1a5c18ac7b35bb15))
* **profile:** read the standing as behind in a 1v1 when the opponent's armies in view are 1.25x mine ([#404](https://github.com/chrischall/warapp-mcp/issues/404)) ([efbbba7](https://github.com/chrischall/warapp-mcp/commit/efbbba78718a8ce99947ee1b5a7ef0ad77ddc51e))
* **state:** carry an active game's contested-bonus attempt memory in the state export ([#411](https://github.com/chrischall/warapp-mcp/issues/411)) ([e437b42](https://github.com/chrischall/warapp-mcp/commit/e437b424eb7ad570a168e94b520e87a70a08a98a))


### Documentation

* put the [#368](https://github.com/chrischall/warapp-mcp/issues/368) doc comments back on the declarations they describe ([#374](https://github.com/chrischall/warapp-mcp/issues/374)) ([13896b4](https://github.com/chrischall/warapp-mcp/commit/13896b44c1d6c659eeb0fc6f033104e7c3929850))

## [0.5.0](https://github.com/chrischall/warapp-mcp/compare/v0.4.0...v0.5.0) (2026-11-17)


### Features

* **protocol:** speak war.app's current client protocol (243) and read every client build's renamed internals ([#347](https://github.com/chrischall/warapp-mcp/issues/347)) ([4414516](https://github.com/chrischall/warapp-mcp/commit/4414516a6e5b653c70c2eabcdc9e5b3f65c52616))


### Bug Fixes

* **chat:** the inbox reads recently finished games whose only chat is GameFeed's, and its entries name the game as warapp_get_chat does ([#352](https://github.com/chrischall/warapp-mcp/issues/352)) ([69d0d20](https://github.com/chrischall/warapp-mcp/commit/69d0d200b762578888c36b2e688a4ad967ab2166))
* **my-games:** stop reporting lobbies and games you are out of as unreadable pending surrenders ([#350](https://github.com/chrischall/warapp-mcp/issues/350)) ([0a4c3d8](https://github.com/chrischall/warapp-mcp/commit/0a4c3d86599d786a0294bebd3f771246714c03b6))
* **protocol:** say plainly when war.app retires the protocol this server speaks (error 48) ([#349](https://github.com/chrischall/warapp-mcp/issues/349)) ([e7a2f8e](https://github.com/chrischall/warapp-mcp/commit/e7a2f8e826e778b85c9a996e0db6e70a682eb0fa))


### Documentation

* how war.app ships new clients, how long it accepts old ones, and how to update ([#345](https://github.com/chrischall/warapp-mcp/issues/345)) ([cff04d8](https://github.com/chrischall/warapp-mcp/commit/cff04d8bbad91d1a9d0875f8150d0418f8ea0bc0))

## [0.4.0](https://github.com/chrischall/warapp-mcp/compare/v0.3.1...v0.4.0) (2026-11-17)


### Features

* **protocol:** fall back to the last client build that worked when war.app ships one this server can't read ([#344](https://github.com/chrischall/warapp-mcp/issues/344)) ([b7c3199](https://github.com/chrischall/warapp-mcp/commit/b7c3199adf0371ca2345f3d11dae45f9b731a8f2))


### Bug Fixes

* **hosted:** confirm a war.app sign-out before dropping the session, and retry it after a backoff ([#342](https://github.com/chrischall/warapp-mcp/issues/342)) ([cd1a1b6](https://github.com/chrischall/warapp-mcp/commit/cd1a1b6c8200f704d63f63a70e518126874ecc80))
* **protocol:** keep decoding boards when war.app ships a client this server cannot read ([#341](https://github.com/chrischall/warapp-mcp/issues/341)) ([59d0b3f](https://github.com/chrischall/warapp-mcp/commit/59d0b3fb64ab071424bd92a7eaa8fbdd75829d9e))

## [0.3.1](https://github.com/chrischall/warapp-mcp/compare/v0.3.0...v0.3.1) (2026-11-16)


### Bug Fixes

* **hosted:** send the war.app sign-in and the direct leg through mcp-host's egress proxy ([#338](https://github.com/chrischall/warapp-mcp/issues/338)) ([fc28e89](https://github.com/chrischall/warapp-mcp/commit/fc28e890a9fcff0467c886a48c457ebcb1fd2143))

## [0.3.0](https://github.com/chrischall/warapp-mcp/compare/v0.2.0...v0.3.0) (2026-11-16)


### Features

* **hosted:** sign in to war.app once with the password and run the hosted connector without the browser bridge ([#334](https://github.com/chrischall/warapp-mcp/issues/334)) ([0fe525d](https://github.com/chrischall/warapp-mcp/commit/0fe525d64cb7b72d6dd0c47acf181aa7aa719ae1))


### Bug Fixes

* **hosted:** keep the session status linked field a boolean and say who linked it in linkedBy ([#337](https://github.com/chrischall/warapp-mcp/issues/337)) ([f488aae](https://github.com/chrischall/warapp-mcp/commit/f488aaea639c9d14ec34847342b7867d5883c650))

## [0.2.0](https://github.com/chrischall/warapp-mcp/compare/v0.1.0...v0.2.0) (2026-11-16)


### Features

* **map:** read each distribution mode's territories from war.app's map details, and use them as the start candidates of an automatically dealt game ([#330](https://github.com/chrischall/warapp-mcp/issues/330)) ([6f1785b](https://github.com/chrischall/warapp-mcp/commit/6f1785b31c29859c1e6fdeed8441cb6aaf4804af))
* **notifications:** list, acknowledge and delete war.app's in-app notifications, mark a game's chat read on war.app, and read finished games' chat in the inbox ([#320](https://github.com/chrischall/warapp-mcp/issues/320)) ([b0878db](https://github.com/chrischall/warapp-mcp/commit/b0878db9acf6990196922c2f606eb130d49feeca))
* **profiles:** capture and process every finished game once — history, outcome, incomes, per-map record and lessons — and add a local calibration harness ([#329](https://github.com/chrischall/warapp-mcp/issues/329)) ([72b72a3](https://github.com/chrischall/warapp-mcp/commit/72b72a34c10559c08ff98c4e07dfe443afc1ef71))
* **skill:** the lessons from the lost 1v1s in the skill and strategy notes, an arrived army as the guard, and Airlift and Blockade verified live ([#307](https://github.com/chrischall/warapp-mcp/issues/307)) ([cdb1d56](https://github.com/chrischall/warapp-mcp/commit/cdb1d5679b67560dad94d45a2a6b0204b1ca4313))
* **surrender:** see a pending surrender, say when it waits on me, and accept it with warapp_accept_surrender ([#325](https://github.com/chrischall/warapp-mcp/issues/325)) ([6c478a2](https://github.com/chrischall/warapp-mcp/commit/6c478a21a28dd866cd297070dd96865a5066bb46))


### Bug Fixes

* **chat:** keep the chat source field to web or gamefeed, report a partly sent delete truthfully, and mark the notification and chat read calls verified live ([#324](https://github.com/chrischall/warapp-mcp/issues/324)) ([9ef74fa](https://github.com/chrischall/warapp-mcp/commit/9ef74fa37641cfd599fbe7d4c8f0a83e379386cc))
* **locate:** name the distribution mode the start candidates came from, and mark the map details decode verified live ([#331](https://github.com/chrischall/warapp-mcp/issues/331)) ([9168c62](https://github.com/chrischall/warapp-mcp/commit/9168c62cb647b043c36e47f3fca7c62b4b6af320))
* **planner:** say how much of an opponent's frontier its income was read from, show the outlook's evidence, and size Local Deployment borders on what can land there ([#316](https://github.com/chrischall/warapp-mcp/issues/316)) ([0b572c5](https://github.com/chrischall/warapp-mcp/commit/0b572c5586965c6bef75852df768847d368f5763))
* **strategy:** read the game's phase from the live board so contact and late notes are served, and say why a finished game's history does not read ([#315](https://github.com/chrischall/warapp-mcp/issues/315)) ([b61fd8a](https://github.com/chrischall/warapp-mcp/commit/b61fd8a52321918813ec516f2dd83d853d5f4644))

## 0.1.0 (2026-11-16)


### Features

* **cache:** keep maps and each planned game's settings on disk, so cached boards replay offline ([#233](https://github.com/chrischall/warapp-mcp/issues/233)) ([6d23c43](https://github.com/chrischall/warapp-mcp/commit/6d23c433349bf0101707fad757207a19667d5c35))
* **cards:** discard a card, and require a play only above the hand limit ([#49](https://github.com/chrischall/warapp-mcp/issues/49)) ([1c77ad7](https://github.com/chrischall/warapp-mcp/commit/1c77ad7649412112d265b7ec99fae0b8b37f2a95))
* **cards:** play Bomb and Emergency Blockade, advise the spy cards, and close the card and team gaps from parts C and D ([#261](https://github.com/chrischall/warapp-mcp/issues/261)) ([64383df](https://github.com/chrischall/warapp-mcp/commit/64383dff4f286e35e4aec16f08093ae170b580ff))
* **cards:** play Gift, Airlift, Diplomacy, Sanctions and the Spy cards, advise them, and honour a Diplomacy card in effect ([#249](https://github.com/chrischall/warapp-mcp/issues/249)) ([a274bbe](https://github.com/chrischall/warapp-mcp/commit/a274bbeb3064d3ca2b7ae0e36db6be5cb7e23744))
* **chat:** read chat by channel with unread counts, and send to your team ([#229](https://github.com/chrischall/warapp-mcp/issues/229)) ([5832977](https://github.com/chrischall/warapp-mcp/commit/58329776a78fbc190f9f55977742441bef028941))
* **check-plan:** try a stack that moves away, two opponents together, Multi-Attack chains and Local Deployment pools ([#200](https://github.com/chrischall/warapp-mcp/issues/200)) ([91ef5c6](https://github.com/chrischall/warapp-mcp/commit/91ef5c663e63da976a5977c8029e230a018ce5bd))
* chrome-less direct transport via the AuthToken cookie (local-only) ([#22](https://github.com/chrischall/warapp-mcp/issues/22)) ([7c27296](https://github.com/chrischall/warapp-mcp/commit/7c27296d9caf6909bf30fb1e97e0584f42fa486b))
* **commander:** refuse a submit that leaves my commander takeable, walk it out of reach, hold it for the worst case, and say how a game was lost ([#282](https://github.com/chrischall/warapp-mcp/issues/282)) ([fca7760](https://github.com/chrischall/warapp-mcp/commit/fca7760c832acfb66fe985be473da3118ac251fe))
* **diplomacy:** price a truce with warapp_advise_diplomacy, and let a chat message promise only what the plan does ([#239](https://github.com/chrischall/warapp-mcp/issues/239)) ([b0fc41f](https://github.com/chrischall/warapp-mcp/commit/b0fc41fd76925279e7f876ded94babe3e02fadf5))
* game, map, board-analysis and route tools ([e4a0098](https://github.com/chrischall/warapp-mcp/commit/e4a0098195a87bc72eee08e46748f2dafe61fa8e))
* GameFeed API client with normalized games, map cache and loose board parser ([c368a22](https://github.com/chrischall/warapp-mcp/commit/c368a22ee94b5d3e1ab15e4aca1daaa4d71a99c7))
* **games:** list and join open games without the browser ([#34](https://github.com/chrischall/warapp-mcp/issues/34)) ([e5431ed](https://github.com/chrischall/warapp-mcp/commit/e5431edda38d3946f65ee7caecf1f53f375a283b))
* **games:** surrender a game (or take it back) without the browser ([#39](https://github.com/chrischall/warapp-mcp/issues/39)) ([c065ee8](https://github.com/chrischall/warapp-mcp/commit/c065ee8835e478b6e66ee3cd9a3c85d585159658))
* **join:** leave a lobby with warapp_leave_game, and mark lotteries from the game data ([#219](https://github.com/chrischall/warapp-mcp/issues/219)) ([79a43cb](https://github.com/chrischall/warapp-mcp/commit/79a43cb0f269a26f56254b4158b9da3ae93716bc))
* **join:** say when a lobby breaks the joining policy, and the skill's supervision checks from lost games ([#195](https://github.com/chrischall/warapp-mcp/issues/195)) ([8909fd9](https://github.com/chrischall/warapp-mcp/commit/8909fd97de53c78b363a1bfbd709be32b364ae26))
* list your games and scout opponents ([#10](https://github.com/chrischall/warapp-mcp/issues/10)) ([90f2680](https://github.com/chrischall/warapp-mcp/commit/90f268017ff6746802a42795283defd87355dc7c))
* live board, territory picks and chat through the war.app web client ([#6](https://github.com/chrischall/warapp-mcp/issues/6)) ([7079ff7](https://github.com/chrischall/warapp-mcp/commit/7079ff7d897cc21a71f5aa35b818da74f305aa2b))
* **live-board:** show commanders and other special units on the live board ([#66](https://github.com/chrischall/warapp-mcp/issues/66)) ([2402c64](https://github.com/chrischall/warapp-mcp/commit/2402c64bde5f48f1397645b5f6983d269c592068))
* **live:** start a speed game's first turn with warapp_begin_turn ([#50](https://github.com/chrischall/warapp-mcp/issues/50)) ([36cd63e](https://github.com/chrischall/warapp-mcp/commit/36cd63edcf22bd7d20bacc05b9031999c334fcda))
* opt-in per-map statistics from finished ladder games (warapp_map_stats) ([#80](https://github.com/chrischall/warapp-mcp/issues/80)) ([3b3014b](https://github.com/chrischall/warapp-mcp/commit/3b3014bb8f3a8f438376fbf3eeac76877db2cbec))
* **picks:** a pick advisor for manual-distribution games ([#46](https://github.com/chrischall/warapp-mcp/issues/46)) ([5bc0cf5](https://github.com/chrischall/warapp-mcp/commit/5bc0cf525787c4b6d556c5b0ddd57017b1696893))
* **picks:** offer a coverage-first alternative pick list beside the compact primary ([#191](https://github.com/chrischall/warapp-mcp/issues/191)) ([f4f8f8e](https://github.com/chrischall/warapp-mcp/commit/f4f8f8e0f4c0fa30f95039330a8dc45e10c81d5a))
* **picks:** read what the award of picks reveals: the opponent's starts, who moves first and where its commander began ([#174](https://github.com/chrischall/warapp-mcp/issues/174)) ([9cdef5c](https://github.com/chrischall/warapp-mcp/commit/9cdef5ceb12255d45c5444d626d81d0f27021d92))
* **picks:** weigh double borders, credit a bonus by who can reach it, take a neutral in two orders, and pick 1v1 fallbacks that answer the loss ([#177](https://github.com/chrischall/warapp-mcp/issues/177)) ([61996f2](https://github.com/chrischall/warapp-mcp/commit/61996f250178f2246edd157f68a85f8f2f42ab98))
* plan and submit a war.app turn, confirmed from game state ([#9](https://github.com/chrischall/warapp-mcp/issues/9)) ([d69d95a](https://github.com/chrischall/warapp-mcp/commit/d69d95af14b6130e74d4ad99fe434cd79c0c6d77))
* **planner:** a since-last-turn line, Multi-Attack chains as a threat, holds sized by standing, FFA absorb and leader holds ([#206](https://github.com/chrischall/warapp-mcp/issues/206)) ([922085d](https://github.com/chrischall/warapp-mcp/commit/922085d190d44d3006250f27167022fc7d5721ce))
* **planner:** adapt plans to the game (1v1, FFA, teams, phase, standing) and report exact win chances under luck ([#79](https://github.com/chrischall/warapp-mcp/issues/79)) ([91a46bc](https://github.com/chrischall/warapp-mcp/commit/91a46bc963781d1a4ea6878ab90ceb190f559e18))
* **planner:** commanders matter, and withdraw committed orders with warapp_uncommit_turn ([#67](https://github.com/chrischall/warapp-mcp/issues/67)) ([796b7af](https://github.com/chrischall/warapp-mcp/commit/796b7af322570ed53499de3860b20c1ed5251023))
* **planner:** defensibility-aware turn planner (realistic enemy income, holdable bonuses, combined attacks) ([#33](https://github.com/chrischall/warapp-mcp/issues/33)) ([88c84a0](https://github.com/chrischall/warapp-mcp/commit/88c84a0fbc187d7714a8c29981d875c33332b01d))
* **planner:** estimate the opponent's opening income from the starts the award of picks proved ([#190](https://github.com/chrischall/warapp-mcp/issues/190)) ([1f567be](https://github.com/chrischall/warapp-mcp/commit/1f567be6c385309516d8d2ef42e440fe9b044925))
* **planner:** every capture pays for the frontier it adds, with a frontier budget ([#90](https://github.com/chrischall/warapp-mcp/issues/90)) ([9b40c19](https://github.com/chrischall/warapp-mcp/commit/9b40c194424af0d73713b7ea92ac8d178ac18f69))
* **planner:** exchanges and FFA targets, finishing a player, won/lost/stuck, bomb-sized holds, guard-off play, card pieces and the fogged threat model ([#202](https://github.com/chrischall/warapp-mcp/issues/202)) ([ebc378f](https://github.com/chrischall/warapp-mcp/commit/ebc378fdc23c25b74d76831695ce6f076b4bcc98))
* **planner:** finish off or cut down a weak opponent instead of conceding to it ([#52](https://github.com/chrischall/warapp-mcp/issues/52)) ([f246269](https://github.com/chrischall/warapp-mcp/commit/f2462697d2d461115f987ad02cc094c8fb271cc6))
* **planner:** go on offence — break inferred bonuses, size breaks to land, strike when behind in a 1v1 ([#91](https://github.com/chrischall/warapp-mcp/issues/91)) ([252c6e5](https://github.com/chrischall/warapp-mcp/commit/252c6e52e9c453dbf7da5c604c322180da7e3b61))
* **planner:** handle One Army Must Stand Guard on and off: a second line, raids and retakes with the guard off, named in the profile, the open games list and the strategy notes ([#279](https://github.com/chrischall/warapp-mcp/issues/279)) ([eaa3878](https://github.com/chrischall/warapp-mcp/commit/eaa3878d27e49f146ba9040acffa85de3081b1c7))
* **planner:** honour a recorded truce in a free-for-all, report what a break would cost, and refuse an attack that breaks one unless meant ([#236](https://github.com/chrischall/warapp-mcp/issues/236)) ([7a7c1f0](https://github.com/chrischall/warapp-mcp/commit/7a7c1f06cd3e587972231cc0bbd1753c18636a6c))
* **planner:** obey the game's kill rates, Local Deployment and No-Split ([#42](https://github.com/chrischall/warapp-mcp/issues/42)) ([143a7be](https://github.com/chrischall/warapp-mcp/commit/143a7be64208431964f70932b922b6838a383c2e))
* **planner:** report each border's headroom, mark an opponent whose estimate broke untrusted, price a guard-off breach, and compare hand-edited orders with the plan's holds ([#301](https://github.com/chrischall/warapp-mcp/issues/301)) ([230f38e](https://github.com/chrischall/warapp-mcp/commit/230f38e2a2244eac0f41be8633b55851b008adb6))
* **planner:** take land a player who is out vacated, and empty enemy territory on the same front, even past the frontier rule; say how a seat was lost while the game plays on ([#284](https://github.com/chrischall/warapp-mcp/issues/284)) ([c9e2939](https://github.com/chrischall/warapp-mcp/commit/c9e2939faf657f54263071747b90d4d1bc0e9926))
* **plan:** offer a randomized deploy split (guess) at a border no fixed split holds ([#204](https://github.com/chrischall/warapp-mcp/issues/204)) ([a7e8a3a](https://github.com/chrischall/warapp-mcp/commit/a7e8a3aa8d5ec83b849acb8c02854d1c597f839a))
* **plan:** put an advised Order Delay in the orders, placed above its move ([#197](https://github.com/chrischall/warapp-mcp/issues/197)) ([8cc2a0e](https://github.com/chrischall/warapp-mcp/commit/8cc2a0ec45b0a217ce41eddc64c8092cff54dba9))
* play cards, wait for your turn, and plan against bigger enemy deploys ([#12](https://github.com/chrischall/warapp-mcp/issues/12)) ([7a74000](https://github.com/chrischall/warapp-mcp/commit/7a74000927ebec759e7958b84b671cefed30c869))
* **profiles:** count each opponent's habits across games and report them, inform-only ([#263](https://github.com/chrischall/warapp-mcp/issues/263)) ([71cd263](https://github.com/chrischall/warapp-mcp/commit/71cd2635626080a6bb497a14cfb1be1ea3ada5ce))
* pure map and board analysis core ([f6ae786](https://github.com/chrischall/warapp-mcp/commit/f6ae78679ebfb952e2ddf3f0bade26629be6364a))
* **push:** turn notifications over a direct WebSocket, no browser needed ([#40](https://github.com/chrischall/warapp-mcp/issues/40)) ([d5a1049](https://github.com/chrischall/warapp-mcp/commit/d5a1049b9dd0ba0a3d8ba31ab1cbb20b6711de06))
* **relations:** record truces in an agreement ledger, watch the board for breaches, and keep a hashed record of how players keep deals ([#231](https://github.com/chrischall/warapp-mcp/issues/231)) ([4597665](https://github.com/chrischall/warapp-mcp/commit/45976652b961c3e3476a86a69a84eb96d7ebf9b8))
* smarter turn planner — balanced goal, value-aware defence, threat trends ([#13](https://github.com/chrischall/warapp-mcp/issues/13)) ([ea7bc60](https://github.com/chrischall/warapp-mcp/commit/ea7bc60866c2dddf2a7763407bdba30e90f97c47))
* strategy notes for a game or a map (warapp_strategy) ([#84](https://github.com/chrischall/warapp-mcp/issues/84)) ([c77562a](https://github.com/chrischall/warapp-mcp/commit/c77562ace3cb822d236ba95664eda5845552a49e))
* **strategy:** 79 new notes offered only in games where they apply, a card clock, and corrections from a second research pass ([#162](https://github.com/chrischall/warapp-mcp/issues/162)) ([d3702d9](https://github.com/chrischall/warapp-mcp/commit/d3702d9dd3bd53abf3fbdabbe9e6727c88f93852))
* **strategy:** a chat and diplomacy playbook in the skill, and notes on truces and deals in a free-for-all ([#241](https://github.com/chrischall/warapp-mcp/issues/241)) ([dbe8ef9](https://github.com/chrischall/warapp-mcp/commit/dbe8ef9ef2789f16d7a53dcb148818d34fcfb5c1))
* **strategy:** end-game notes — finishing a won game, playing from behind, stand-offs, commanders, free-for-all and team endings ([#187](https://github.com/chrischall/warapp-mcp/issues/187)) ([ce17ebf](https://github.com/chrischall/warapp-mcp/commit/ce17ebf62895681c2284d50ec9b36347ae78996f))
* **strategy:** notes checked against the wiki, a standing that obeys the armies in view, truer chokepoints ([#116](https://github.com/chrischall/warapp-mcp/issues/116)) ([f944c96](https://github.com/chrischall/warapp-mcp/commit/f944c9642303bb388a165c2166c3964410c2b1c0))
* **submit:** place an Order Delay above a chosen move, and remember who moved first ([#196](https://github.com/chrischall/warapp-mcp/issues/196)) ([72ebb1d](https://github.com/chrischall/warapp-mcp/commit/72ebb1de3cfb34f406576be1a70c1faadf332ca4))
* **submit:** send Transfer Only, Attack Only, percentage, commander and attack-teammates orders ([#185](https://github.com/chrischall/warapp-mcp/issues/185)) ([6f1adea](https://github.com/chrischall/warapp-mcp/commit/6f1adea0e92fdc2d6a6d52b0136331a77b635b11))
* **teams:** coordinate picks with a teammate, advise focus, support and joint captures, brief the team, and choose a team on join ([#248](https://github.com/chrischall/warapp-mcp/issues/248)) ([13d65af](https://github.com/chrischall/warapp-mcp/commit/13d65af2aa16ef5e759266da6ecdf88d5a3ce39c))
* **teams:** every tool that decides teams falls back on the game list when GameFeed sends none, asked once per game ([#245](https://github.com/chrischall/warapp-mcp/issues/245)) ([69889e2](https://github.com/chrischall/warapp-mcp/commit/69889e22d54efc0ff1e2dc3d02c44a16f9a38c6b))
* **teams:** read my team and its entered orders, make picks and the planner team-aware ([#243](https://github.com/chrischall/warapp-mcp/issues/243)) ([4dca9a7](https://github.com/chrischall/warapp-mcp/commit/4dca9a7215e3af2afdcb2ca85bcb2f6815afee7c))
* **tools:** warapp_check_plan looks one turn ahead for territories a stack two steps away can reach ([#160](https://github.com/chrischall/warapp-mcp/issues/160)) ([6e6af5c](https://github.com/chrischall/warapp-mcp/commit/6e6af5cce3564ad1ad7f7d1f3bf8d4802750b49c))
* **tools:** warapp_check_plan, a stress test for a planned turn ([#153](https://github.com/chrischall/warapp-mcp/issues/153)) ([f48104e](https://github.com/chrischall/warapp-mcp/commit/f48104ec39503717b861d8bbecfca4f9f95c1e15))
* **tools:** warapp_locate_opponents — where each opponent probably is, what it is doing, and what to prepare for ([#183](https://github.com/chrischall/warapp-mcp/issues/183)) ([b28620f](https://github.com/chrischall/warapp-mcp/commit/b28620f312f349a2a22154c3c140855595e48f6e))
* track opponents out of sight and warn what they could be banking ([#95](https://github.com/chrischall/warapp-mcp/issues/95)) ([6e88b5b](https://github.com/chrischall/warapp-mcp/commit/6e88b5baced6071a2e760cc07fe67111959d68e7))
* track opponents over the board history with warapp_track_opponents ([#81](https://github.com/chrischall/warapp-mcp/issues/81)) ([b827e12](https://github.com/chrischall/warapp-mcp/commit/b827e120f3123468a72b068bcaee58ce5f1c901d))
* turn planner for deploys and captures ([#5](https://github.com/chrischall/warapp-mcp/issues/5)) ([a392696](https://github.com/chrischall/warapp-mcp/commit/a392696cc1a92aedee7c5846359bdd5f58e5186b))
* warapp-mcp and warapp-api skills with a bash/zsh GameFeed helper ([592e7e2](https://github.com/chrischall/warapp-mcp/commit/592e7e250890bfa85c3c1210368cc257fc0d99a3))


### Bug Fixes

* **advisors:** FFA contact means a real threat, map statistics skip unreadable games, current plannerGaps ([#135](https://github.com/chrischall/warapp-mcp/issues/135)) ([8037219](https://github.com/chrischall/warapp-mcp/commit/80372197f2239a1932f8aed5c68a69ff705809fb))
* **bundle:** never prune another live process's partial download ([#141](https://github.com/chrischall/warapp-mcp/issues/141)) ([3631ff5](https://github.com/chrischall/warapp-mcp/commit/3631ff5f78a0e3c3c721f97b784e0359b1084eab))
* **cards:** keep the timing cards, advise Order Delay, hold Reinforcement for a team, and warn of Bomb, Emergency Blockade and cards in effect ([#181](https://github.com/chrischall/warapp-mcp/issues/181)) ([9899f80](https://github.com/chrischall/warapp-mcp/commit/9899f809154c90a028dfc840f0bcbdff2e4fa5ba))
* **cards:** read the card type from Gb (last int), not the first integer ([#21](https://github.com/chrischall/warapp-mcp/issues/21)) ([cd2c78b](https://github.com/chrischall/warapp-mcp/commit/cd2c78b5e6b64e028051b293ea90d1a058d374b2))
* **cards:** read the real hand and play Order Delay in its turn phase ([#25](https://github.com/chrischall/warapp-mcp/issues/25)) ([4093f3c](https://github.com/chrischall/warapp-mcp/commit/4093f3c456a7b378f1fc12f4d9f0c908318c4a40))
* **chat:** read a GameFeed chat date with no zone as UTC, so seen messages stop reading as new ([#244](https://github.com/chrischall/warapp-mcp/issues/244)) ([21fed69](https://github.com/chrischall/warapp-mcp/commit/21fed69b4e8f4d0ddf5d4d621ef8277f3b64dcaf))
* **direct:** never resend a write after a 5xx or signed-out reply ([#26](https://github.com/chrischall/warapp-mcp/issues/26)) ([bd839a8](https://github.com/chrischall/warapp-mcp/commit/bd839a834c665cd196d51f8bbb1798e61c2073da))
* **games:** join open games with a colour, and mark lobbies already joined ([#41](https://github.com/chrischall/warapp-mcp/issues/41)) ([07f8792](https://github.com/chrischall/warapp-mcp/commit/07f87928fb8e0472ba66e275e7dc9f688e7eda53))
* **income:** apply the army cap to the plan and the deploy check, and spend idle armies when the cap would waste income ([#262](https://github.com/chrischall/warapp-mcp/issues/262)) ([26b7a6c](https://github.com/chrischall/warapp-mcp/commit/26b7a6c6ce8cca465affd31489b39a752d77b974))
* **income:** apply the game's overridden bonus values everywhere ([#63](https://github.com/chrischall/warapp-mcp/issues/63)) ([22ae068](https://github.com/chrischall/warapp-mcp/commit/22ae06800f25cfe5d43506a5717a32d5945048e5))
* **income:** one income rule for plan, submit, analysis and next income; name the card armies ([#88](https://github.com/chrischall/warapp-mcp/issues/88)) ([92f637b](https://github.com/chrischall/warapp-mcp/commit/92f637be3a17e0f569da927e08237b8692f630f7))
* **income:** territory armies replace the base income instead of adding to it ([#48](https://github.com/chrischall/warapp-mcp/issues/48)) ([d0058cc](https://github.com/chrischall/warapp-mcp/commit/d0058cc26e5cb5d3cf367d822c1594dfa3e91019))
* **interp:** evaluate the client's runtime type checks (casts, instanceof, interface checks) ([#173](https://github.com/chrischall/warapp-mcp/issues/173)) ([2482899](https://github.com/chrischall/warapp-mcp/commit/2482899bb707760703ffd24c4c5e6ba6544a51d7))
* **interp:** support typeof, which the client's runtime type checks use ([#159](https://github.com/chrischall/warapp-mcp/issues/159)) ([f9a0c70](https://github.com/chrischall/warapp-mcp/commit/f9a0c70f92b8dd5ef7dd41e5a70b96bb54272ebd))
* **join:** a likely lottery breaks the joining policy, a 12-hour boot passes, and leaving a lobby is verified live ([#223](https://github.com/chrischall/warapp-mcp/issues/223)) ([85a3ca4](https://github.com/chrischall/warapp-mcp/commit/85a3ca4188a6d8837bd9b850dbfe76522b980226))
* **live:** a wrong board can no longer read as verified, fewer map downloads, and the remaining push gaps ([#155](https://github.com/chrischall/warapp-mcp/issues/155)) ([5667ab6](https://github.com/chrischall/warapp-mcp/commit/5667ab61dfa92fee1f52771bdc825ace8f2c707d))
* **live:** refuse malformed boards, keep Light Fog owners, catch the first turn notification, pace the push loop ([#139](https://github.com/chrischall/warapp-mcp/issues/139)) ([0a64f34](https://github.com/chrischall/warapp-mcp/commit/0a64f34eb79521154c9c5783734bca47c2d81a22))
* **locate:** the full view keeps every hidden territory the compact view shows ([#193](https://github.com/chrischall/warapp-mcp/issues/193)) ([0ede078](https://github.com/chrischall/warapp-mcp/commit/0ede078003306b3844259641f3c2f22eefbbc421))
* make CI pass — zsh-optional helper tests and declared env vars ([#3](https://github.com/chrischall/warapp-mcp/issues/3)) ([46e64f5](https://github.com/chrischall/warapp-mcp/commit/46e64f5d9ef3105adbad88754433dc5ad129c3e4))
* **map-stats:** point the assumptions at the per-call unreadable count ([#137](https://github.com/chrischall/warapp-mcp/issues/137)) ([1b9b151](https://github.com/chrischall/warapp-mcp/commit/1b9b15164dabfa80b042b758a5ae14daaf0eeea7))
* **my-games:** read every game instead of the dashboard's ten, let the chat inbox take game ids, and step idle stacks toward the enemy front ([#267](https://github.com/chrischall/warapp-mcp/issues/267)) ([4df1889](https://github.com/chrischall/warapp-mcp/commit/4df18898493c04f64abfb662a8765e2635aa9958))
* **picks:** best compact primary, a fallback scored with the primary taken, negative bonuses and the award order ([#142](https://github.com/chrischall/warapp-mcp/issues/142)) ([d5a5b56](https://github.com/chrischall/warapp-mcp/commit/d5a5b562f40d97114643f2a0b455ead3ea383ba4))
* **picks:** keep 1v1 picks compact; the fallback list covers a counter-pick ([#76](https://github.com/chrischall/warapp-mcp/issues/76)) ([e4baffb](https://github.com/chrischall/warapp-mcp/commit/e4baffb3dd456533fb55d72fcd830a8a20f9615e))
* **picks:** realistic completion turns and honestly compact pick groups ([#53](https://github.com/chrischall/warapp-mcp/issues/53)) ([9fb47a5](https://github.com/chrischall/warapp-mcp/commit/9fb47a521286b84c9e9cc2c101123ecd06578e23))
* **picks:** try every seed before relaxing the hop limit ([#144](https://github.com/chrischall/warapp-mcp/issues/144)) ([a6bce33](https://github.com/chrischall/warapp-mcp/commit/a6bce3358f969a91c8044bffd50e453894800b6f))
* **planner:** a border that cannot hold attacks out instead of pinning its armies, and holds are sized for the worse move order ([#227](https://github.com/chrischall/warapp-mcp/issues/227)) ([17b9a9d](https://github.com/chrischall/warapp-mcp/commit/17b9a9d943759fbb5a68d7ceac8951694b18474b))
* **planner:** a capture that completes a bonus is never ranked last for opening a second front, and a twice-repulsed target is attacked only at a size that lands ([#242](https://github.com/chrischall/warapp-mcp/issues/242)) ([67a7a26](https://github.com/chrischall/warapp-mcp/commit/67a7a26a5799088597253eeee2c22955dd0faf44))
* **planner:** a closest-bonus lead step can be funded on a conceded source, and an unseen opponent's likely high is a modest labelled prior ([#216](https://github.com/chrischall/warapp-mcp/issues/216)) ([ba54ccb](https://github.com/chrischall/warapp-mcp/commit/ba54ccb0f4ce34b353e75584918d554e903c1431))
* **planner:** a lead step toward the closest bonus can leave a held border, and the outlook can call a fogged win on a labelled estimate ([#213](https://github.com/chrischall/warapp-mcp/issues/213)) ([cdd68fb](https://github.com/chrischall/warapp-mcp/commit/cdd68fb1172a325171359ac10d80941430c16a36))
* **planner:** a lead step toward the closest bonus takes this turn's deploy, and a fogged opponent's armies are bounded in the outlook ([#207](https://github.com/chrischall/warapp-mcp/issues/207)) ([b2a53b0](https://github.com/chrischall/warapp-mcp/commit/b2a53b0fd261322f4a51f8d344223e1481b987d3))
* **planner:** a stack that captures out of the fog is a threat, not enemy income ([#87](https://github.com/chrischall/warapp-mcp/issues/87)) ([22863f3](https://github.com/chrischall/warapp-mcp/commit/22863f35c3af0a338b24e18aeff4cef2da4e1e21))
* **planner:** commit to the closest bonus, never stand still, defend local bonuses and spend the strike stack ([#105](https://github.com/chrischall/warapp-mcp/issues/105)) ([e03a925](https://github.com/chrischall/warapp-mcp/commit/e03a925e03f081cbc4252510cb22c7f81d75ea4c))
* **planner:** defend a held bonus before expansion that completes nothing ([#56](https://github.com/chrischall/warapp-mcp/issues/56)) ([4b3878d](https://github.com/chrischall/warapp-mcp/commit/4b3878d2ff863928e7a91512d262702291d28f59))
* **planner:** even-start FFAs get a fog prior that yields to evidence, a leader's border is held against one opponent at a time, and the leftover takes what it pays for ([#237](https://github.com/chrischall/warapp-mcp/issues/237)) ([4b928bf](https://github.com/chrischall/warapp-mcp/commit/4b928bf93b16fbf0eb00cabcebd2719c0f08aef5))
* **planner:** fund closest-bonus steps at their bare cost, pace unseen and FFA opponents on real incomes, give strikes a margin, and stage the leftover ([#234](https://github.com/chrischall/warapp-mcp/issues/234)) ([c95883e](https://github.com/chrischall/warapp-mcp/commit/c95883e191be65ab354c74f1bed74159a1166998))
* **planner:** hold a weak member of a bonus completed this turn before any margin, and fold games finished before profiling ([#269](https://github.com/chrischall/warapp-mcp/issues/269)) ([18783be](https://github.com/chrischall/warapp-mcp/commit/18783bea7d1935f478a9835a3c2cb6f4aa07aa5f))
* **planner:** keep a held bonus's hold against a stack two steps away ([#188](https://github.com/chrischall/warapp-mcp/issues/188)) ([ad7a7cf](https://github.com/chrischall/warapp-mcp/commit/ad7a7cfea25c2df500c73ba0f390de4c86276f28))
* **planner:** move an idle stack into a conceded border it makes hold, echo the game's own Transfer Only, lead the income-jump line with its verdict, and add warapp_chat_inbox ([#258](https://github.com/chrischall/warapp-mcp/issues/258)) ([8cefbb7](https://github.com/chrischall/warapp-mcp/commit/8cefbb7e77f74e6f18cd25548c2ec8b2ee9d3b80))
* **planner:** never stand still by emptying a border that holds ([#115](https://github.com/chrischall/warapp-mcp/issues/115)) ([6b636a8](https://github.com/chrischall/warapp-mcp/commit/6b636a8c467eccc9f7b6ec0296d0736f0f4e8831))
* **planner:** never stand still in an FFA opening or in contact ([#111](https://github.com/chrischall/warapp-mcp/issues/111)) ([dcb9e1a](https://github.com/chrischall/warapp-mcp/commit/dcb9e1a586be6bfce638d2054e4f161160c5a95e))
* **planner:** No-Split moves whole stacks, held bonuses keep a floor, borders stay manned, attacks sized for the owner's deploy ([#138](https://github.com/chrischall/warapp-mcp/issues/138)) ([0a92579](https://github.com/chrischall/warapp-mcp/commit/0a92579e1d00a64d3627ed155857c6b9cf373a00))
* **planner:** read enemy income from growth, keep near-miss garrisons, pressure despite fog ([#65](https://github.com/chrischall/warapp-mcp/issues/65)) ([0f93aca](https://github.com/chrischall/warapp-mcp/commit/0f93aca95f97a485eb89e680ca03c940bbf0328b))
* **planner:** report attacks from the strike stack as kind strike-attack ([#108](https://github.com/chrischall/warapp-mcp/issues/108)) ([fc29c0f](https://github.com/chrischall/warapp-mcp/commit/fc29c0fbe1298da29b511af55931f17b6a940eec))
* **planner:** report the next income a plan's concessions put at risk ([#110](https://github.com/chrischall/warapp-mcp/issues/110)) ([7964d04](https://github.com/chrischall/warapp-mcp/commit/7964d04c2fc5645668aeb13b4511162522f7624e))
* **planner:** spread leftover armies so the smallest deploy that breaks any border facing one opponent is as large as possible ([#278](https://github.com/chrischall/warapp-mcp/issues/278)) ([a09de88](https://github.com/chrischall/warapp-mcp/commit/a09de881448ad0234feee97f4d49fce579a4b394))
* **planner:** stacks revealed from the fog no longer count as enemy income ([#77](https://github.com/chrischall/warapp-mcp/issues/77)) ([e5f44c8](https://github.com/chrischall/warapp-mcp/commit/e5f44c8b352953bddea51eb9bf8be5fa7740f268))
* **planner:** stop taking negative bonuses that lower income; score bonus clusters by net worth ([#89](https://github.com/chrischall/warapp-mcp/issues/89)) ([fdf0ec5](https://github.com/chrischall/warapp-mcp/commit/fdf0ec5221c4f2eafe93de10c9a456d6da0a61d9))
* **planner:** the contact fallback counts the frontier as armies at risk, not a veto ([#117](https://github.com/chrischall/warapp-mcp/issues/117)) ([d9a8d9c](https://github.com/chrischall/warapp-mcp/commit/d9a8d9cb91ef38c2a92b5c49c65c29adbe62d86a))
* **planner:** the contact fallback takes the capture that loses the fewest armies ([#113](https://github.com/chrischall/warapp-mcp/issues/113)) ([c94c17a](https://github.com/chrischall/warapp-mcp/commit/c94c17a8e199b3fbe54606d92ad4c3b62e06cb8c))
* **planner:** treat a surrendered player as static land, read deploy evidence the tracker missed, and close four planner gaps ([#280](https://github.com/chrischall/warapp-mcp/issues/280)) ([06e7495](https://github.com/chrischall/warapp-mcp/commit/06e7495df468f20c5bfcc5c4c3fa819d8ef75e32))
* **planner:** truer opponent income, an economy test on armies lost, exact sizing under luck, moves in turn order, and the threat-model gaps ([#175](https://github.com/chrischall/warapp-mcp/issues/175)) ([96ed177](https://github.com/chrischall/warapp-mcp/commit/96ed1773eb60d9fb25679a449e633644a5249a39))
* **planner:** under fog, a 1v1 standing comes from tracked income ([#98](https://github.com/chrischall/warapp-mcp/issues/98)) ([fd26259](https://github.com/chrischall/warapp-mcp/commit/fd2625975dde8cf4bd1c0557fcb89eb2c9d72ae3))
* **relations:** never count a teammate as an opponent or a tacit truce partner, and cover the team fallback in four more tools ([#247](https://github.com/chrischall/warapp-mcp/issues/247)) ([b056d9a](https://github.com/chrischall/warapp-mcp/commit/b056d9a37c94e6fc9af55940be1af31b22486af4))
* **scout:** report the player id as the exact token string ([#15](https://github.com/chrischall/warapp-mcp/issues/15)) ([cbcd6a0](https://github.com/chrischall/warapp-mcp/commit/cbcd6a03c3157a0cedde0511e22b2a8f7afce8f9))
* **security:** a direct transport player text cannot steer, a session bound to this machine and account, and writes that act as the account approved ([#150](https://github.com/chrischall/warapp-mcp/issues/150)) ([ddebc74](https://github.com/chrischall/warapp-mcp/commit/ddebc747d5640fa78e839fcfe14c67bf6192d4f5))
* **security:** a scouting parser players cannot steer, a pinned shell helper, and other players' names kept out of instructions ([#147](https://github.com/chrischall/warapp-mcp/issues/147)) ([63de490](https://github.com/chrischall/warapp-mcp/commit/63de490f1eefd62b93542cb7de81ae94336b6e6e))
* **security:** the client bundle is interpreted as hostile code, within fixed bounds, and loaded from cache only when its bytes verify ([#152](https://github.com/chrischall/warapp-mcp/issues/152)) ([7391eb7](https://github.com/chrischall/warapp-mcp/commit/7391eb7404c20229ade70e05fed14ced2b081748))
* **session:** say the decoder is not checked yet instead of leaving it out ([#157](https://github.com/chrischall/warapp-mcp/issues/157)) ([1f5fb63](https://github.com/chrischall/warapp-mcp/commit/1f5fb639a48d5f5df4e4ea19d5a0f5d8653228d2))
* **strategy:** keep a notes field in the topic index, as ids and topics ([#170](https://github.com/chrischall/warapp-mcp/issues/170)) ([e61b286](https://github.com/chrischall/warapp-mcp/commit/e61b286c83a80d4ba1f75f2a1d3401e4b05983d2))
* submit picks only as the signed-in war.app account ([#8](https://github.com/chrischall/warapp-mcp/issues/8)) ([6256203](https://github.com/chrischall/warapp-mcp/commit/62562030c55cb93a0d52dfd475fc230648b33ee3))
* **submit:** commit an empty turn when there is nothing to deploy ([#210](https://github.com/chrischall/warapp-mcp/issues/210)) ([6d33eda](https://github.com/chrischall/warapp-mcp/commit/6d33eda68523c1da3c2e8e65cbafccd42f07d67e))
* **submit:** judge attacks on one target in order so a planned combined capture is not called impossible, and say why a one-turn income jump is believed ([#251](https://github.com/chrischall/warapp-mcp/issues/251)) ([fb2644a](https://github.com/chrischall/warapp-mcp/commit/fb2644a6a527de4e3ae1a8b457dbb822a65d3abe))
* **submit:** refuse a Blockade on the territory holding my commander ([#169](https://github.com/chrischall/warapp-mcp/issues/169)) ([393d655](https://github.com/chrischall/warapp-mcp/commit/393d655c6279de3c1223358bbc07c6f6d77faafe))
* **tools:** one meaning of turn, an income override after error 11, terminal waits, and clearer previews ([#145](https://github.com/chrischall/warapp-mcp/issues/145)) ([713d254](https://github.com/chrischall/warapp-mcp/commit/713d254e38a9575749bf57c572271e930054e254))
* **tools:** one write kit for every write, stricter checks and a linter, and docs that match the code ([#209](https://github.com/chrischall/warapp-mcp/issues/209)) ([abce430](https://github.com/chrischall/warapp-mcp/commit/abce4304d401ba51693d13f9a7bd71e42a386ab0))
* **tracker:** estimate opponent income from the highest observed deploy, not the median ([#100](https://github.com/chrischall/warapp-mcp/issues/100)) ([a635da3](https://github.com/chrischall/warapp-mcp/commit/a635da3e71346262e8db14a809a7f2dac43ea1c6))


### Refactor

* **planner:** split planTurn into phase modules, pinned by a golden corpus of 6,253 plans ([#211](https://github.com/chrischall/warapp-mcp/issues/211)) ([137d7b3](https://github.com/chrischall/warapp-mcp/commit/137d7b39d5d4123535696258a45aac088bf931b4))


### Documentation

* **chat:** automated chat is off until the owner enables it ([#252](https://github.com/chrischall/warapp-mcp/issues/252)) ([fbb7d38](https://github.com/chrischall/warapp-mcp/commit/fbb7d38adfabb043af7282bc801b29c3bc3e834e))
* document the war.app web-client protocol ([#2](https://github.com/chrischall/warapp-mcp/issues/2)) ([1a7d80b](https://github.com/chrischall/warapp-mcp/commit/1a7d80ba2a845b2be8a3d311acb322d16d3ffad4))
* **leave:** the error table's comment says error 4 is read back ([#221](https://github.com/chrischall/warapp-mcp/issues/221)) ([ec1e742](https://github.com/chrischall/warapp-mcp/commit/ec1e7426f5b7aae09833ecd3d1bd90fc232db254))
* **live-board:** fog levels are war.app's names: You, Visible, OwnerOnly (armies hidden), Fogged ([#82](https://github.com/chrischall/warapp-mcp/issues/82)) ([a2446b2](https://github.com/chrischall/warapp-mcp/commit/a2446b23557b7ac67e2dc843c8354602b4065d37))
* **mint:** declare the player-record and player-profile switches for the hosted registration ([#266](https://github.com/chrischall/warapp-mcp/issues/266)) ([916d061](https://github.com/chrischall/warapp-mcp/commit/916d061ccbff39f5b9290a2d0e27db79118137f2))
* **normalize:** OverriddenBonuses comments say the shape is verified live ([#68](https://github.com/chrischall/warapp-mcp/issues/68)) ([1061afb](https://github.com/chrischall/warapp-mcp/commit/1061afb2f84d74db96cead28c03e11f757a8ee81))
* plan_turn's goal text matches the shared-deploy finish-off model ([#58](https://github.com/chrischall/warapp-mcp/issues/58)) ([0826779](https://github.com/chrischall/warapp-mcp/commit/0826779ee094a5678abfd6d8536272cc39904bbd))
* **skill:** add a checklist for supervising the planner ([#75](https://github.com/chrischall/warapp-mcp/issues/75)) ([3cbfda1](https://github.com/chrischall/warapp-mcp/commit/3cbfda1321109d64a1b20ff5e55505f06182c448))
* **skill:** trim the planner checklist to the gaps that remain ([#92](https://github.com/chrischall/warapp-mcp/issues/92)) ([1b99996](https://github.com/chrischall/warapp-mcp/commit/1b999964eb230e596eea62c7ee2f111142c0547c))
* **web-protocol:** document the socket.io push channel ([#24](https://github.com/chrischall/warapp-mcp/issues/24)) ([ca13074](https://github.com/chrischall/warapp-mcp/commit/ca130742f1b01d6ebe08cf9f57769128d7788970))
