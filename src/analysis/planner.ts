// Turn planner: deploys and moves for one turn, from one player's view of a
// board. Pure and deterministic (every choice tie-breaks on ascending id); no
// I/O. Advisory only — it never submits orders.
//
// Where each rule lives. `planPass` (below) runs the phases in order; each phase is a module
// under src/analysis/plan/ taking `(ctx, state)`:
//   constants, types, 3. capture cost (#126), fog, deploy estimates .. plan/shared.ts
//   estimates, the enemy estimates and the plan context ........ plan/estimates.ts
//   the deploy book (budget, guard, deploys, pools) ............. plan/orders.ts
//   1. defence, 1t. trend ....................................... plan/threats.ts
//   1a. triage, 1k. my commander, 1h, 1b, 1c, 1g / #122, #172 .. plan/holds.ts
//   2. targets, 4. bonus scoring, 4d. frontier cost, 4f / #101 .. plan/targets.ts
//   #430 retakes, #954 cheap completions (opponents' members) .. plan/targets.ts
//   R3 / 4b, No-Split, 3a. combined, 3b / #121, passes 1 and 2 .. plan/captures.ts
//   1e, 1s, #165, 0p.3c strike stack, #102 spend, #167 lead ..... plan/strike.ts
//   #276 guard off: second line, raids, free retakes ........... plan/guard-off.ts
//   4e. never stand still ...................................... plan/stand-still.ts
//   4h. the army cap prices idle armies (#253) .................. plan/cap-spend.ts
//   5. the leftover deploy, 3b's short borders (#121) ........... plan/leftover.ts
//   #953: the leftover's sure captures, before it idles ........ plan/sure-leftover.ts
//   5b. a neutral the leftover pays for (#218) ................. plan/after-leftover.ts
//   #319's bind (#416): other expansion waits for the nearest bonus .. plan/spread-bind.ts
//   6. transfers, #125 staging ................................. plan/transfers.ts
//   #277: a held bonus funded from a second sure sizing ......... plan/second-sizing.ts
//   7. move order, rule 1s's Order Priority ..................... plan/move-order.ts
//   1w. my commander walks, its transit hold (#274) ............. plan/commander.ts
//   7r. reports, the offence report, 1i (#109), the final plan .. plan/report.ts
//   T1–T9. truces (B2, `relations`): the rule logic .............. plan/relations.ts
//   PLAN-TEAMS C3.3–C3.6, `team`, the team focus (C3.4) ........ plan/team.ts
// #275 (b): `PlanInput.untrusted` — an opponent whose estimate the tripwire (tripwire.ts) broke is sized,
// at the borders of bonuses I hold in full at the start, for max(its deploy, the caller's figure), in
// threats.ts's forceAt (a rationale line names those borders); every other border, and an explicit
// enemyDeploy, are unchanged. Under Local Deployment that figure is not bounded by where the
// opponent's bonus pools can land (`deployReaching` bounds the estimate): such a border is
// over-sized, the conservative direction. A held bonus contested on that sizing (#118: its hold costs
// more than CONCEDE_FACTOR × its worth, or does not pay back) whose border faces the untrusted opponent
// is held whole before any capture when what is left covers it (`settleContested('untrusted')`, every
// goal), so no expansion goes ahead of the gate; one it cannot cover, or one triage conceded beside that
// opponent's stack, gets everything left to deploy before any capture and is not conceded
// (`fillUntrustedGates`: nothing that pays +1 goes ahead of it; a warning names what still takes it) — unless
// its stacks take it with no deploy whatever is left goes there: that one stays conceded. The game
// profile compares that opponent at its figure and is never `even` while the mark runs (profile.ts).
// Absent, the plan is byte-identical.
// Rule 1k's commander reserve is read by every phase that spends armies: captures, strike and
// stand-still keep what holds my commander's territory (#274: where it walks to, when it walks).
// `byNum` and `pct` live in plan/util.ts.
// plan/shared.ts is a leaf (it imports no phase and not planner.ts), and the phases import one
// another for types only, so the import graph has no cycle.
// Still inline in planPass (ordering dependencies on the shared state): rules 0p.1 / 0p.2 and
// 4a's `balanced` greedy, pass 3, 4g card pieces, rule 4c's guard, No-Split's whole-stack carry
// (#124), and S2's efficient sizes with their #120 warnings.
//
// Rules, in decision order:
//  0s. Static seats (#270, src/analysis/static-seats.ts): a player out of the game (SurrenderAccepted,
//     Booted, Eliminated, EndedByVote) whose seat no AI plays (not `humanTurnedIntoAI`, nor a surrender
//     or boot the game's end rules turn into an AI) deploys and attacks nothing. `planTurn` first reads
//     its territories as neutrals on the board and the previous board (`planningInput`; armies and
//     units kept) and drops its tracks, truces, Sanctions and opening: it is no opponent in any
//     estimate, threat, standing or strike, its land is priced like a wasteland, and no border beside
//     only it needs a hold. A rationale line names each such player holding land. Never me or a
//     teammate; an AI that replaced a player stays an opponent. #281: the territories it left are
//     kept (`PlanInput.vacated`, `BoardCtx.vacated`) for rule 4d and pass 3 (src/analysis/plan/vacated.ts;
//     rule 4d below, with the owner's extension to empty enemy territory with the guard off).
//  0p. Game profile (`gameProfile`, src/analysis/profile.ts), computed on every plan and
//     returned as `profile`: format (1v1 / ffa / teams), phase (opening / expansion /
//     contact / late; in an FFA, contact only when an enemy stack as it stands can take a
//     territory of mine or most of my borders face enemies, #132), standing (my income against the strongest opponent's estimate:
//     ahead ≥ AHEAD_RATIO×, behind ≤ BEHIND_RATIO× (#287: in a 1v1 also when the opponent's armies in
//     view are ≥ OUTNUMBERED_RATIO× mine), unknown when fog hides most of the
//     board) and the settings that shape strategy. #276: with One Army Must Stand Guard off it
//     names that case first (`guard`, `guardCase`: what it means for interior defence) and its note
//     leads `notes`; with the guard on it is absent, so a guard-on plan is unchanged
//     (`warapp_plan_turn` names both cases). Only with `options.adapt` and no `goal`
//     does it change the plan (each rule a rationale line when it fires):
//       1. 1v1 in contact: a break is weighted like a completion of equal value (weight 1),
//          and an advance (expansion that completes no bonus) ranks below every hold, unit,
//          break and completion, and never defers a hold for the expansion share. #215: a
//          contested held bonus (rule 1h, #118: its hold pays back within PAYBACK_TURNS but costs
//          more than CONCEDE_FACTOR × its worth, so the captures go first) is held whole before the
//          first advance when what is left covers it (best worth per army first, never weighed
//          against spreading: `settleContested(true)`); the rest stays contested as before.
//          #789: floored units none of which can be held whole, over whose borders spreading what is left
//          saves nothing against the opponent's one deploy, keep only their floors; the rest goes to
//          expansion, and idle armies on an uncontested front stay there (plan/holds.ts, plan/transfers.ts).
//          #417, the race for vacated land: while a static seat's land is untaken, its captures
//          costing at most VACATED_MAX_COST (`raceTargets`, the 2-defender price of its fogged land
//          included) rank ahead of that rule — after the held-bonus units and my commander's hold,
//          before every other candidate (`raceTier`); the contested units are settled before the first.
//       2. FFA with two or more opponents left: no second front — a break (also from a held
//          border, rule 4a) against a player that can take no member of a bonus I hold next
//          turn and loses nothing to this turn's strike / finishing off is skipped when a
//          neutral bonus capture scores at least SECOND_FRONT_SIMILAR × its score per army.
//          Finishing off (rule 1e) and strikes (rule 1s) are untouched.
//          #167, scaled by my army lead (my visible armies and special units over the largest
//          opponent's in view): the neutral needs SECOND_FRONT_SIMILAR × the lead (at least 1×, at
//          most SECOND_FRONT_LEAD×) of the break's score; above SECOND_FRONT_LEAD× the rule is off,
//          here and in rule 4e. Visible armies only, so the lead counts only when I also lead the
//          profile's FFA ranking on strength (fog can hide a strong player behind one small stack).
//          A clear leader that is not me (the profile's FFA ranking: strength = armies +
//          STRENGTH_INCOME_TURNS × income, at least AHEAD_RATIO × the next player's) is never
//          a second front: the others combine against it. Lead strikes: above the lead, under
//          `balanced`, every enemy territory next to mine (no special unit, never one lowering income)
//          is attacked after the leftover deploy from the neighbour with the most armies beyond what
//          holds it once the target falls (#172's two-step keep too; never a hold, a conceded border,
//          my commander's territory or the strike stack; not under No-Split), when that covers an
//          attack sized for its defenders plus its owner's deploy there (rule 3's #120 sizing):
//          breaks first, then a step into a positive bonus, then cheapest, then id ("army lead: …").
//          #203: before that, such a territory in a positive bonus is a step into the bonus in the
//          bonus passes (rules 4, 4a, 4f) with the same sure sizing, funded from this turn's deploy
//          in rule 4f's order — the closest bonus's enemy member gets the deploy before a farther
//          bonus does ("… player P's member, taken on my army lead", whichever pass takes it). #212:
//          its source may be a border held under `balanced` (never my commander's territory): the
//          border keeps what holds it once the step is taken, the deploy covers the attack and the
//          hold together, and the hold is then funded ("T keeps N to hold its border …"). #214: or a
//          conceded border (never my commander's territory): this turn's deploy funds the attack
//          alone and its hold stays conceded unless rule 1c keeps it for a bonus completed this
//          turn ("T is conceded, but the deploy there leaves with the attack …"). Pass 2 takes such
//          a step alone only when the bonus cannot be completed whole with it last: taken first, it
//          could make rule 1c's guard refuse its sibling's completion (or leave the sibling to rule
//          4d), sinking the deploy into a conceded border for half a bonus. When it cannot, the step
//          is taken before or after the bonus's other steps, whichever plans more captures (a tie:
//          whichever leaves more of the deploy; a tie again: after), so it never crowds out a
//          sibling a held border funds for less. #214: when the turn cannot fund a step toward the
//          closest bonus (or in a completion) at that sure size, it is retried at its bare cost, a sure
//          capture of the defenders standing there now — the cost rule 4f ranks the bonuses on — with
//          no worst case: #120's warning says what it faces if the owner deploys there first, and the
//          reason says what would be sure ("sized for the N defenders there now: S would be sure …,
//          more than this turn can fund"). Only a funding shortfall retries (an R3 or trade refusal of
//          the sure step stands — a combined capture refused for a below-even trade or by R3 included),
//          and only after every step had its sure try: pass 1 retries a
//          completion with each step sure first and the ones that failed bare, pass 2 runs the closest
//          bonus's leftover steps again bare once its sure round is done, so a bare step never takes
//          the deploy a sibling's sure size would have had. Pass 2's retry runs only while rule 4f
//          commits to the closest bonus (otherwise its order is the score order, with no closest
//          bonus). #214 review: nor does a bare step take a hold's armies. Holds are sized after the
//          captures (a contested held bonus is held whole from what they leave, #118), so planTurn
//          checks the plan: when one with bare steps leaves a border of mine still threatened after
//          its captures without a hold — conceded, short at the end, or a floored member — that the
//          plan made without bare steps deploys to (or holds) and holds, that plan stands, with a
//          rationale line "Lead step … not taken at its bare cost (#214 review): taking it would
//          leave … without the hold this plan gives it". A failed completion retry leaves the skip
//          line what the sure try said (a bare step it undid erased its member's entry). One those
//          passes do not take is an ordinary enemy territory again for every later rule
//          (rule 4e's fallback, 4g's card pieces, the lead strikes): its plain size, no sure sizing;
//          its "Not attacking" line still ends with why its bonus's step failed (the hold it had to
//          keep, the deploy that could reach it, or why no neighbour could attack).
//       2f. Front outlook (#167; adapting, contact and late phases): rule 4a's expansion share stands
//          only when the main front (the biggest enemy stack next to me against my biggest stack
//          beside it) is no worse than a stand-off with the income less the share deployed there each
//          turn (`forecastBorder`, src/analysis/exchange.ts: both owners deploy on the stacks every
//          turn, simulated with `simulateTurn`; "press" — I attack every turn — and "pressed"); ground
//          down so, the share is 0 this turn and holds come first. A front my stack breaks only if
//          pressed counts as one only when the orders already take that stack; otherwise the share
//          also goes when the border pins more than the income less the share (pressed, I am ground
//          down). A rationale line gives the outcome, the turn and the income the border pins (or
//          that not even the whole income keeps it). #218: the front is `mainFront` (exchange.ts),
//          shared with the game outlook; the plan reports `front`, the same front forecast with my
//          whole income, which warapp_plan_turn feeds back to the outlook (my income there, as the
//          opponent's, is every turn's: a Reinforcement card played this turn is left out, #164), and when that outcome
//          differs the line says what it is ("With my whole N a turn there (as the outlook's front
//          forecast deploys it) …").
//       3. Behind on income: pressure (rule 1e) is sized with no margin. Outside a 1v1 the goal
//          is `defend`; in a 1v1 (#72) it stays `balanced` — strike: rule 1's ordering puts
//          breaks before expansion that completes nothing, and held-bonus units that pay for
//          themselves still come first (rule 1h). Behind on armies in a 1v1 (my visible armies
//          and special units below BEHIND_RATIO × the strongest opponent's): no trade below even —
//          a combined capture of a player's territory whose attacks lose more armies than they
//          kill (its softeners each attack a stack larger than they can take) is not made.
//          Ahead in a 1v1: pressure is allowed up to AHEAD_PRESSURE_FACTOR typical
//          expansions (instead of PRESSURE_FACTOR).
//       3c. Concentrate (#72; adapting in a 1v1, facing the opponent): the leftover deploy (rule 5) goes
//          to one strike stack — an open border next to the strongest opponent (highest income
//          estimate, tracked when trusted), chosen by what it can take (#120): each border's best
//          strike this turn with the whole leftover on it (an adjacent target of that opponent sized
//          for its defenders plus what it may deploy there first, rule 3; never one that lowers
//          income) and the armies it then has to spare once it still holds; the border with the most
//          to spare wins (ties: more armies, then id), and a rationale line names it and the
//          bigger border passed over. With no border able to strike (and always under No-Split), the
//          border holding the most armies, as before — before any comfort margin;
//          the rationale names it and `offence` reports it as a strike. Holds still come first:
//          a border kept for a bonus this turn completes (rule 1c) is first topped up to a
//          comfortable margin, and any other open border that would fall to just hold. Only in a
//          1v1: in an FFA or team game (several fronts) the comfort margins keep the leftover.
//          Spend it (#102): every turn the stack attacks each adjacent enemy territory it can take
//          at the plan's win chance (ordinary capture sizing; never one that lowers income, re-checked
//          against the strike's own captures, which can complete a negative bonus only together),
//          breaking or retaking a bonus first (one the opponent holds in full, or one I held in full
//          on `previousBoard`; only the first member of a bonus to fall this turn breaks it, and a
//          retake that cannot finish this turn is "toward retaking"), then by that bonus's value,
//          then cheapest, then id — while what
//          stays on it holds against the threat left after those attacks (rule 1's arithmetic,
//          the captured territories gone), never below the opponent's deploy alone (orders
//          interleave: it may land on a target first; the target's survivors striking back after a
//          failed attack are not added — an approximation). No S2 top-up draws on that hold, and
//          the transfer step never moves it (its captures can leave it interior). Then (#120) each of
//          the stack's attacks on a player (its earlier breaks and counter-attacks first, then the
//          strikes in order) is sized for its defenders plus what the owner may deploy there first,
//          as rule 3 sizes one, while what stays still holds. Each attack
//          is a rationale line and an `offence` strike entry (target, armies, win chance, what it
//          breaks or retakes); a target not attacked is a strike entry with `taken: false` and why.
//          It only grows (deploy, no attack) when nothing in reach is worth taking: a rationale line
//          ("Grow the strike stack …") names each target and why. The stack's own entry is
//          `taken` only when it attacks this turn — also when it got no deploys (Local Deployment,
//          no room, or holds and captures took the whole income: the stack is chosen the same way
//          with no leftover, and a rationale line says none reached it): a strike stack, once
//          built, is spent.
//          #201: with no border able to strike this turn (not under No-Split), the multi-turn border
//          forecast (`forecastBorder`) chooses: the border whose stack, with the leftover and then the
//          income every turn, breaks the opponent's biggest stack beside it soonest (its owner
//          deploying there every turn), when that is not the border holding the most armies and
//          breaks sooner than it ("Strike stack on … (#201): no border can strike this turn; …").
//          #421: outside a 1v1 (not a siege, not No-Split, not `defend`), a stockpile on a flat income —
//          my armies in view at least STOCKPILE_TURNS turns of my income while `incomeTrend` is flat —
//          builds the same stack facing the opponent beside me whose visible armies mine outnumber
//          STOCKPILE_LEAD× (fewest first, then id; never an income estimate), never on my commander's
//          territory, and spends it as above ("Stockpile (#421): …").
//          #421, the break spend: on the pile (`pc.pile`), rule 4a runs the break of the strongest
//          opponent's cheapest visible bonus before every other capture, never skipped as a second
//          front ("Stockpile spend (#421): …").
//          #421, the all-in completion: on the pile, each contested bonus is planned all-in through
//          #298's push (`planPushed`, `PlanInput.stockpileAllIn`), kept only when taken whole
//          ("Stockpile all-in (#421): …").
//       3d. Decided (#201): given `options.outlook` (#178) reporting winning or losing, the game is
//          decided, and every payback test (PAYBACK_TURNS everywhere it appears in these rules)
//          counts the turns it has left instead: the loser's strength over the winner's income a
//          turn (winning: the strongest opponent's, its high when bounded — #208: its likely high,
//          called an estimate, when only that showed the win — over my income; losing:
//          mine over its income estimate — #228: also when losing rests on the estimate, mine far
//          below its likely high and corroborated by the main front on my boards' incomes or by my
//          income, the line then calling it an estimate), at least DECIDED_PAYBACK_MIN, at most
//          PAYBACK_TURNS; a rationale line ("Outlook (#201): …") says so. The strike stack's forecast
//          uses it too.
//       4. An explicit `goal` always wins: none of the above, and the rationale says the
//          profile was overridden.
//  1. Defence. A visible enemy next to my territory T threatens it when
//     `armiesToTake(armies(T)) ≤ E + enemyDeploy`, where E is that player's
//     movable armies (minus the guard) summed over its territories bordering T.
//     #128: that one attack is not the whole threat. Separate stacks attack separately and
//     each rounds on its own (a 1-army softener kills 1 at 60%), so the threat is the single
//     attack equivalent to the most the stacks take sent one after another: Σ kills of the
//     softeners + what the last (the deploy on it) takes, best last stack (`forceAt`).
//     Opponents on one team attack together (their stacks and deploys combine); two FFA
//     players are judged alone, and a border that holds against each but not against both in
//     one turn gets a warning — except (#201) when I lead an FFA on strength (adapting, two or more
//     opponents left): the others may combine against the leader, so every adjacent opponent's
//     stacks and deploys count together, like a team's, and a rationale line names each border held
//     so ("I lead this free-for-all …") — #235: but only while that pays. A leader's border whose
//     joint hold costs more than CONCEDE_FACTOR × its worth (rule 1a) or the whole income, while
//     its hold against the strongest single opponent passes both, is sized for that opponent
//     (`soloHeld`, read by `borderAt` and `threatAt`), as in any FFA, with #128's pile-on warning;
//     never my commander's territory. A member of a bonus I hold in full is judged with its bonus
//     (#235 review): when the unit sized for them together costs more than the income (rule 1h
//     could never hold it whole) while the unit sized for the strongest single opponent pays, the
//     members that sizing lowers are sized so ("holding bonus … against players attacking together
//     …"), unless another held bonus that fits the income holds them too. Any other held bonus not
//     funded whole up front (#235 review 2: it may be conceded, another member hopeless or the
//     captures leaving too little) gives each member it lowers the per-border test on its value
//     without that bonus — the judgement it gets with no bonus. A rationale line says so ("… as FFA players attack alone (#235)") when the plan
//     keeps it (live: a 23-stack that held against each neighbour alone, even at a 40 deploy, was
//     conceded on the two together and withdrawn as the first order). Teammates (the game's team list) are never a threat, an
//     estimate or a target. Under Local Deployment a bonus an opponent could hold pays only
//     into its own territories (#293, `enemyDeployReaching`): what reaches T is its free income
//     plus the pools that contain one of its stacks next to T, never above its estimate (with
//     per-territory income, plus what the estimate holds beyond every such pool, with a
//     warning). An enemy commander counts in
//     the expected attack too (rule 1h's near miss, kept garrisons).
//     #420 (owner decision of 2026-11-20, "One opponent's deploy"): an opponent deploys its income in
//     one place, so its full deploy sizes only its single most valuable border of mine (by protected
//     value, then its movable armies beside it, then id); its other borders of mine are sized at its
//     stacks beside them plus its largest top-up seen (`OpponentTrack.topUp`: the most one of its
//     stacks beside my land grew in one turn on the tracker's live boards), never above the full deploy
//     (`oneBorder` in plan/threats.ts, read by `forceAt`), with a "deploys its ~D in one place (#420)"
//     line. Not with no top-up seen (no track), under `enemyDeploy`, on my commander's territory, for an
//     untrusted estimate (#275) there, or for an opponent facing a single border of mine.
//     A quiet neighbour (`PlanInput.quiet`, #420's P1 amendment: 10+ contact turns at an attack rate of
//     0.1 or less, no attack on me since) has every border so sized, its most valuable included.
//     enemyDeploy is estimated per opponent (`enemyDeployEstimates`): base
//     income (the larger of MinimumArmyBonus and, with BonusArmyPer on, its
//     visible territories / BonusArmyPer) plus the bonuses that player
//     visibly holds in full, never below max(MIN_ENEMY_DEPLOY, base income).
//     Its stack next to me is no part of it: a stack says how much can *move*,
//     never how much can be deployed (live, a 0.75 × 15 guess on an all-15
//     opening board made every base-income opponent look like ~11; and capping
//     the estimate at 0.75 × a small stack hid income held in plain view — a
//     +10 holder with a 2-stack on my border read as 5). On the opening board (every
//     visible player territory still holds the same count; neutrals aside, and only on the first
//     turn — no previous board, the turn unknown or 1, #128) every opponent gets the
//     floor. Given `previousBoard`, each estimate is at least the deploy observed since
//     then (`observeDeploy`, issue #57: the net change of its armies visible on both
//     boards — shrinks included, so a transfer between its own territories is not deploy —
//     plus, on each territory it captured from a visibly held or neutral territory, the
//     attackers the previous defenders killed at the game's kill rates, and its armies there
//     only up to what its visible-both-turns neighbours sent away (their shrink, each claimed
//     once, ascending id); the rest, when a neighbour was hidden, counts as deployed on the
//     visible stack that attacked when one did shrink into it (deploy-then-capture, #123, up to
//     what it could earn), else arrived from the fog (a move and a threat, never income, issue
//     #86), or counts as deploy when every neighbour was in view). One-off movements (#123):
//     growth on a territory it held both times next to a hidden one, beyond what it was expected
//     to deploy (its visible income, or the fog prior), is a stack walking in from the fog, not
//     income; a capture from me is priced at what the guard I may have left kills, never my
//     stack last turn (I may have attacked out of it). Each observation carries the low and the
//     high reading of those ambiguous armies, and a rationale line names them. A territory hidden last turn
//     (fogged, or under a fog level that hid its armies) is a fog reveal, never growth or a
//     capture (issue #69). The observed figure is capped
//     at what the opponent could earn on this board: its base income plus every bonus none of
//     whose territories someone else visibly holds, owner-only included (a warning says when) —
//     #226: with per-territory income the base counts every territory it could hold (its visible
//     ones and every one whose owner the board hides), so the cap and the fog prior are not held
//     at the base its few visible territories pay; a fog reveal stays no income, but one whose
//     armies exceed its estimate in such a game is named in a warning (stacks that size say it
//     holds more than is in view). #226: given my orders on the previous turn
//     (`previousOrders`, what warapp_submit_turn cached), the defenders my failed attack killed
//     on a territory that stayed its count back into its growth there (after = before + deploy
//     − kills, kills straight-rounded at the offensive kill rate; beside the fog an ambiguous
//     growth like any other, within #123's bound), and a rationale line says so. #271: given those
//     orders, a failed attack on a hold of mine (`repelledFloor`) bounds its deploy from below, fog or
//     not: my loss there (what my orders do not explain) needed at least `fewestAttackersToKill`
//     attackers (luck included), all from its stacks beside the hold at the start of the turn (less
//     the guard) plus what it deployed there — counted when every neighbour showed its owner, its own
//     showed their armies, it is the only other player beside the hold, and Multi-Attack is off;
//     only when every transfer of mine into the hold surely arrived whole (`HoldLoss.inflowSure`: its
//     source mine on both boards, showing exactly what my orders leave there, and left more than the
//     guard or beside no other player), never a hold an order `moves` does not carry touched (a
//     Transfer Only, Attack Only or percentage order in `sent`, a card play in `cards`; orders cached
//     before those were kept read nothing), and on a turn an opponent may have played a Bomb
//     (`bombPossibleOn`, `PlannerSettings.bombFrom`) after taking out half the hold, rounded up. #418
//     (owner decision of 2026-11-20: proof may always raise an estimate): a capture with every source
//     army in view (`captureFloor`) bounds it from below too — what stands on the target plus the
//     attacker its last defender surely killed, and at least the fewest armies that kill every defender
//     however the attack was split, beyond what its stacks beside the target could send (less the
//     guard) — counted when the target was a neutral or mine, every neighbour showed its owner and its
//     own their armies, no other player borders it, Multi-Attack is off, and (beside or out of my land)
//     my orders are known in full and none touches it; a Bomb it may have played halves the defenders. A
//     capture of a neutral in view beside the fog that needed more attackers (`fewestAttackersToTake`)
//     than its stacks in view sent (`unseenAttackers`) reads what stands there beyond those as deploy
//     within #123's bound, the rest a move out of the fog. Its stacks in view beside a capture, hidden
//     the turn after, may have moved in (`arrivals`): never deploy (only the high reading counts them).
//     A known under-read: such a stack is claimed whether or not it emptied, and it is often hidden
//     only because the capture took my territory and my sight with it, so a real deploy-then-capture
//     beside one reads its surplus as an arrival, in the high reading only.
//     A rationale line says each. A rationale line names
//     the turns compared and the territories counted vs skipped as reveals; the warning
//     names which source won. Given `tracks` (`trackOpponents` over my board history, S3), an
//     opponent observed over at least TRACKED_MIN_TURNS turns gets its tracked income (the
//     larger of the most it was observed to deploy over its last three observed turns — each a
//     lower bound — and its visible army growth plus losses per turn less fog arrivals, capped at what it could
//     earn, floored at base + visible bonuses; #99, `trackedIncome` — and never decaying: an
//     earlier window's figure is carried until a bonus it visibly held is visibly broken, less
//     that bonus's value, and never above what it could earn; my own orders, when known, are
//     measurements; #119) in place of the
//     single-turn observed figure, and a rationale line says so; fewer turns change nothing.
//     The newest observed turn never lifts a usable track (#235 1c): a stack walking in beside
//     the fog is not income (#123 lesson 5). When the track ends on this board and #123's bound cut
//     armies beside the fog on its newest turn, a warning labels the cut reading ("reads up to +N
//     if the armies that arrived beside the fog were deploys …; the estimate keeps ~T") and names
//     warapp_check_plan's enemy_deploy to test it (`newestCut`). The planner reads that turn with
//     the track's own bound (`ObservedTurn.expected`), so its observed line agrees with the track.
//     With a usable track the fog prior stays out of the bound (#235 review).
//     The fog prior (#119, `EnemyIncomePrior`): when `game.symmetricStart` says every player
//     started even, with no teams and every seated player still playing — a 1v1, or (#226) a
//     free-for-all, each opponent alike (a game with a player out is not: a survivor, or I, may
//     have absorbed its territories; a player that never took its seat does not count) — an opponent
//     bordering the fog (a territory next to one of its own shows no owner) is estimated at
//     least at my own income (card armies out), capped at what it could earn on this board —
//     every observed figure is a lower bound under fog, and the estimates read 2–3× low
//     against a finished game's true deploys without it. When the award of picks proved all its
//     starts (`game.opening`, #166), the prior is the larger of my income and the income the pick
//     advisor's opening simulation (`openingIncome`) gives it this turn from those starts. It only raises an
//     estimate; the warning calls it a prior, not an observation, and says which. #235: "even" is any
//     distribution but a custom scenario (a map's scenario distribution included: it only says where
//     each player starts); in a free-for-all the cap is an even share (1 of its opponents) of the
//     territories the board hides and of the bonuses it could still hold (its own in full), and a
//     free-for-all with no teams that gets no prior says why (`game.unevenStart`, a player out — never
//     listed among the opponents beside the fog). The
//     prior shrinks with evidence: with a usable track it keeps PRIOR_EVIDENCE_TURNS / (PRIOR_EVIDENCE_TURNS
//     + the sum of each turn's frontier coverage (#294, `frontierCoverage`) over its consecutive observed
//     turns up to the newest board, none when the run stopped earlier) of its lead over the larger of
//     its tracked income and its visible income (`priorBlend`), and the warning names both.
//     #368 (owner decision of 2026-11-19, replacing #294's floor of tracked × 1.5): while the tracked
//     figure was read from under LOW_COVERAGE (0.5) of its frontier, the estimate is the midpoint between
//     its lower bound (visible, tracked, a rising trend's next step) and its upper bound (the fog prior,
//     else what it could earn), moved toward the lower bound as the coverage nears LOW_COVERAGE
//     (`thinEvidence`); the warning names both bounds. Unmeasured.
//     #419 (owner decision of 2026-11-20): with the fog prior on, that upper bound is the larger of the
//     prior and the pace past winners set at this turn (`PlanGameContext.mapPace`, `FogPace`: this map's
//     median winner over 3+ games of the format and settings, else my income × the format's median winner ÷
//     mine), capped and scaled as the prior; the warning names the basis (`thinEvidence.pace`).
//     In a 1v1 too, so it trades #119's prior back toward tracked figures #119 found 2-3x low:
//     PRIOR_EVIDENCE_TURNS (4) is unmeasured against a finished 1v1.
//     #164, exact income: under a fog setting that shows every owner (`OWNERS_SHOWN_FOG`: No, Light
//     and Dense fog, matched by name, never by the engine's order) on a board that shows every
//     territory's owner, an opponent's estimate is its base plus the bonuses it holds, exactly
//     (`source` 'exact', no MIN_ENEMY_DEPLOY floor; the opening board keeps its floor): observed,
//     tracked and prior figures are reported, not used — a deploy above it was a card or a misread.
//     Only the army cap, Sanctions and a Reinforcement card are unknown. #164, Reinforcement card
//     (`game.reinforcement`, the card clock): from the first turn one can be in a hand, its armies
//     are added to every opponent's estimate until a deployment above its income is seen (its low
//     reading over the exact income; under other fog, a jump of the card's armies over its visible
//     income), then again from the turn the next card can be due (the first turn plus a card's
//     capturing turns per card played, never before the turn after the play); a warning names it.
//     It is coarse both ways, and the warnings say so: one card at most is counted, though more may
//     be in hand after a long time due; and under fog, income the fog hides can read as a play, so
//     the card is dropped and the estimate errs low (a warning names the play it took, under exact
//     income too: armies that came into view or were misread can read as one).
//     #164, hidden stacks: an opponent's territory next to mine whose owner shows and whose armies
//     the fog hides (Dense / Heavy fog) is one of its stacks in rule 1's threat, of its unaccounted
//     armies (the tracker's `unexplained`, at most HIDDEN_POOL_INCOMES turns of its income, a
//     Reinforcement card left out; the guard alone without a track) — never unseen land and never a target (a warning says the win
//     chance is unknown). The pool is one: its first hidden stack next to a territory of mine
//     carries it, any other there the guard alone (movable 0).
//     A large stack that left view (the tracker's `lostStacks`, for LOST_STACK_TURNS turns after it
//     was seen: a stack whose territory the fog hid, or, under Normal fog, one that walked off a
//     territory still in view into the fog) is, from the turn it can stand on a territory the fog
//     hides next to mine (one move a turn since it was seen, never through my land), a separate
//     stack of its owner there in that border's threat (its armies less the guard; the larger of
//     the two when that territory is also a hidden stack of its owner; its armies are part of the
//     pool, so the pool's carrier on that border keeps only what the lost stacks elsewhere leave
//     of it, and at least a lost stack that can stand on the carrier itself), and
//     a rationale line names it. Under Normal fog every territory next to mine shows, so it never
//     stands there unseen: where it can stand beside a border of mine by next turn, a warning says
//     so a turn ahead (not counted in this turn's holds). #201: a capture of mine out of the fog fixes
//     where it is (the tracker counts it from the territory it took, on that turn). Arrivals assume one move a turn; with
//     Multi-attack on it can come sooner, and the lines say so.
//     #199: under Multi-Attack an attack's survivors carry on, so a visible enemy stack's chain
//     (chains.ts, shared with check_plan's stress test: its deploy that reaches it, less the
//     guard, luck-free, at most CHAIN_MAX_STEPS attacks deep) that takes one territory or more not
//     mine and then attacks a territory of mine — or one the plan captures (not the chain's own
//     player's: its stacks next to it already count) — is a threat there, the armies it lands; a
//     border's threat is the larger of that and its stacks next to it, and a territory no stack
//     touches can be a border by a chain alone. A chain through a territory the plan captures does
//     not count. The floor tier (#118) counts a chain of the stack's armies alone, no deploy, as
//     armies already next to a border. A warning names each chain that sets a border's threat
//     ("Multi-Attack chain: …"), and its player's deploy estimate is explained like a stack's.
//     `options.enemyDeploy` overrides all of them. Always a warning.
//  1t. Trend. Given `previousBoard` (my view one turn earlier), each visible
//     enemy territory next to me that was visible then (owner and armies, #69) under the same owner and
//     has grown is "building" at growth = armies now − armies then per turn, less what a visible
//     neighbour of the same owner sent (its shrink, claimed once: a transfer is a one-off, not a
//     trend; a neighbour that shrank beside another player's shrinking stack fought and sent
//     nothing) and at most its owner's observed deploy with every ambiguous army read as deploy
//     (#123, `high`: a stack that walked in beside the fog is massing all the same) (a
//     warning naming my most exposed neighbour and the armies it needs to hold
//     next turn and the turn after). A border's threat becomes movable +
//     max(enemyDeploy, the owner's fastest growth next to it), so its hold cost
//     and the leftover margin both use the projection (a rationale line says so).
//  1e. Finish off (under `balanced` and `defend`, before triage; issue #45). For
//     each visible opponent whose every territory is visible (none borders the fog)
//     and borders mine — fewest territories, then fewest armies, then id — size
//     attacks on its territories against its best response: its deploy estimate D is
//     ONE budget, split (in whole armies) over its territories to save as many as it
//     can. An attack that takes up to c defenders is saved by c − armies + 1 deploys
//     there; saving the cheapest first is optimal, so the sure falls are exact
//     (`guaranteedFalls`). Every sizing is searched: each territory attacked as if
//     0..D of the deploy lands there, or not attacked (all of them while there are at
//     most 1024 sizings, else evenly spaced shares, always including D), with the
//     usual capture rules (single and combined attacks, kill rates, luck, R3);
//     a softener in a combined capture never kills the defenders there now either.
//     Every opponent in reach is tried, not only weak ones. A sizing succeeds when every
//     territory falls for sure (elimination, so each attack is sized for all of D), or
//     when the sure falls leave it at most one territory or take at least half of it,
//     no attacking border faces a territory left unattacked, and every hold worth
//     paying for against those is funded. The best success wins: elimination, then
//     more sure falls, then fewer attacking armies, then a dearer cheapest save, then
//     fewer deploys. Holds that pass rule 1a's CONCEDE_FACTOR test against other
//     players (and against what a retry leaves unattacked) come first: an attacking
//     source keeps what holds it; on a border that attacks nothing, each hold, best
//     worth per army first, is deployed there while the attacks are sized when it fits
//     what is left (one that does not is left to triage), then released for triage to
//     deploy. When the best sizing fails only on an unfunded hold, the search runs once
//     more with those holds reserved and those territories left unattacked, and its
//     best is kept if it beats the first search's. With no success, nothing changes.
//     #179: under Local Deployment each territory is sized for the deploy that can reach it
//     (`deployReaching`: its bonus pools pay only into their own territories), and a target whose
//     save needs more than that falls for sure (`guaranteedFallsReaching`). Unless I am known to
//     move first, an elimination is first tried covering its exits onto my land: each territory
//     of mine next to it holds against its stacks there plus that deploy (as if halved by a Bomb
//     first when an opponent may hold one, #163; a source keeps it and
//     what its attack would lose defending; a border that attacks nothing is deployed to), and
//     keeps it through the later passes (`coverKeep`); unaffordable, it is planned uncovered with
//     the move-order caveat ("Cover player …'s exits"). In an FFA (two or more opponents) an
//     elimination is priced first: the players its land makes me border and the frontier cost
//     before and after (`frontierDelta`, its threat gone); a buffer whose removal costs more than
//     a turn of my income and more than PAYBACK_TURNS × the income its land adds is left standing
//     ("Not finishing off player …"), and no pass takes its territories this turn.
//     #201 (adapting, an FFA with two or more opponents and a leader on strength that is not me): a
//     player smaller than me, not the leader, is finished off or pressed only when its income added
//     to mine reaches the leader's ("Absorb player …"); otherwise it is left standing the same way
//     ("Not finishing off player … (#201)"), no pass takes its territories, and its "Not attacking"
//     reason says so: the armies are better spent with the others against the leader.
//     An opponent bordering the fog is never eliminated (issue #60): it is pressured
//     instead — every visible territory attacked, each sized for its full deploy plus
//     pressureMargin (an attack sized for exactly the estimate failed live), and
//     only when all of them fall for sure ("Pressure player …: take all N of its visible
//     territories …, so this is not an elimination", with a warning that it may hold more
//     in the fog) — when each of those margin-sized captures costs at most PRESSURE_FACTOR × a typical
//     expansion capture (the median capture cost of the visible neutrals next to me; with
//     none, any cost), or (#120) is paid outright from the armies already on one of my
//     territories next to it beyond what holds it (no deploys; each source pays once; never under
//     No-Split, where it takes that source's one order): it then displaces no expansion, and a
//     rationale line names the source ("… is paid from idle armies on …"). Otherwise it is not attempted (a warning says so when its visible
//     territories could all be taken); with fog anywhere else, the
//     elimination is hedged ("if it holds nothing in the fog") and a warning says it
//     may hold unseen territories. When it can save some attacked territories, a
//     warning says it chooses which. Borders next to the attacks are then re-judged
//     without the territories attacked, and triage judges each border by the armies
//     that stay on it. A border held last turn (per `previousBoard`) by a weak opponent
//     (fully visible, fewer territories than mine, deploy below my income) that
//     threatens it now is never conceded economically (the rationale says so once its
//     hold is deployed); under `balanced` its hold goes first.
//  #420 (owner decision of 2026-11-20, "Total hold cap", `holdCapOf` in plan/holds.ts): plain holds
//     take at most HOLD_CAP_EVEN (50%) of my income when even or ahead and HOLD_CAP_BEHIND (70%) when
//     the profile reads me behind (rounded down). A held bonus's own gate (rule 1h's units) and my
//     commander's hold (rule 1k) are funded first, outside it, and count nothing toward it. A plain hold
//     past it — rule 1a's `defend` triage, rule 4a's greedy hold, a unit member judged alone, a deferred
//     hold — is conceded with a "cannot be held within the hold cap (#420 …)" line (its armies may still
//     attack out); a hold that breaks its one threat (rule 4a's hold-and-break) runs first, as a capture,
//     and counts. The leftover's revival may still hold a capped border after all. Off under a `defend`
//     goal the caller gave, and with `options.holdCap: false` (tests of earlier hold rules use it).
//  1o. The 1v1 opening guard (#506, owner decisions 2026-12-01 and 2026-12-02; plan/orders.ts, `planGuarded`). In a
//     format of OPENING_GUARD_FORMATS (1v1), on turns 1 to OPENING_GUARD_LAST (4) — both in planner-settings.ts, with
//     the evidence — a territory of mine beside a territory the opponent is seen to hold (its owner shown; never my
//     commander's, not under No-Split) has a guard of OPENING_GUARD (2): every phase moves only what is above it, so no
//     move out leaves it on one army, and one short of it is topped up from the deploy budget before any capture (as
//     #165's sentinel), whether or not triage then concedes it. A budget short of every border tops up the cheapest
//     first, then those facing the most enemy armies, and a warning names the rest. Precedence: a bonus completion, then
//     the guard, then every other capture — when the plan without the guard completes bonuses worth more, the guard
//     yields one border at a time until the plan completes as much, with a warning. On 9 current-era 1v1s a one-army
//     border there fell in the opening 7 times of 11 (7 of the 11 left so by my own move out), one with two or more 2 of
//     23. `options.openingGuard: false` turns it off (tests of other rules on 1v1 opening boards).
//  1a. Triage (every goal). Each threatened border's protected value is the sum
//     of my complete bonuses containing it, plus (#122) its share of every
//     incomplete bonus containing it that I am building (#425: one it is my only way into
//     included — it used to count whole, whatever stood on the rest; now its share, and nothing
//     when an enemy holds or roams a member; a fogged member keeps it, owner decision 2026-11-22) — value × the members I hold ÷ its
//     size, one decimal, when every missing member is a visible neutral and finishing it passes
//     rule 4's economy tests (PAYBACK_TURNS, WASTELAND_FACTOR); #298: or when the missing members
//     are visible neutrals and visible foe territories, one of them a foe's movable stack beside the
//     border that arrived since `previousBoard` (taken from me, or grown there, read only where that
//     board showed it): an enemy stack roaming inside the bonus that can reach the border. On the
//     same economy tests over what
//     stands there now, so the members it can reach are garrisoned — plus the per-territory
//     income it carries (each bonus counted once). Its worth adds the armies a
//     hold saves, in income terms (armies / PAYBACK_TURNS): a top-up that keeps a
//     big stack is worth paying even for a small bonus (live, a 60-army border
//     protecting +4 needed 20 and held against 105). #235: a border whose loss cuts my
//     holdings in two (its neighbours of mine fall into two or more parts without it) also
//     protects what it cuts off — every part but the largest (most territories, then armies, then
//     id): their income (positive bonuses held in full inside them, plus their per-territory
//     income) in its protected value, their armies in its worth (/ PAYBACK_TURNS) — and a
//     rationale line names the cut ("… links my holdings: losing it cuts off …") when it can change
//     the judgement: income, or at least PAYBACK_TURNS armies (never a 1-army leaf). The cut's
//     per-territory share uses my start-of-turn count, as the border's own does. #275 (pattern 2),
//     guard off only: a border also protects BREACH_WEIGHT (0.5) of its breach cost
//     (src/analysis/breach.ts, the deploy book's `breachAt`): the positive bonuses held in full (its own
//     left out) with a member among my territories within two steps behind it that face no enemy or
//     fog, that no other front reaches within two steps, and that are hollow (none of mine beside
//     them, themselves included, holds the largest visible foe stack beside the border plus its
//     owner's deploy), plus their per-territory income; what #235 cuts off is not counted twice. A
//     rationale line names it ("… alone shields … (#275)"). #291, guard on or off: a gate — a border
//     every route from an enemy or the fog takes to reach territories of mine behind it
//     (src/analysis/opens.ts `opensBehind`) — also protects OPENS_WEIGHT (0.5) of the held bonuses its
//     loss opens (none containing it, none its cut or breach counts), with a line ("… is the only way in
//     to …"); and a territory whose loss opens held bonuses guards against a stack two steps away
//     (#172) like a bonus member, so the gate behind a conceded border keeps a hold — save when a stack
//     steps into that conceded border and makes it hold (#257), which cuts the reach. #593: a hub — a member of
//     a positive bonus of HUB_MIN_MEMBERS (4)+ members I hold in full (a bonus completed this turn too, once rule
//     1c counts the captures) that borders HUB_DEGREE (0.75) or more of its other members — also protects
//     HUB_WEIGHT (0.6) × that bonus's value (its fall takes the rest, which comes back only member by member),
//     counted once per bonus in rule 1h's unit worth, with a line ("… borders N of bonus …'s M other members: its
//     fall takes the rest … (#593)"); no cut, breach or opens counts its own bonus. A unit that pays only for its hub
//     share is funded first like any other, even before a larger completion, and gets a contested unit's
//     floor before the captures (#118), so it is floored, never conceded bare, when it cannot be held whole
//     (owner, 2026-11-27).
//     Its hold cost is the fewest
//     deploys making `armiesToTake(armies + d) > threat`. Every border facing one
//     opponent is sized for that opponent's whole deploy (#69): it picks where to land
//     after I commit, so that is each border's worst case, and a sure hold of several
//     needs each sized for it (a rationale line says so when two or more are held
//     against one player); a held bonus whose borders cannot all be sized so is floored and
//     kept rather than conceded (rule 1h's floor tier, #118). Borders are taken in
//     order of worth per army of hold cost (ties: lower hold cost, then id); a
//     border is conceded when its hold cost exceeds the budget left or
//     CONCEDE_FACTOR × its worth (so a thin border protecting nothing is
//     conceded) — but never on worth in the opening phase when the hold costs no more than
//     the armies already there (#122: a start facing an enemy start was stripped for want of
//     2 armies). Under `goal: 'defend'` the plan deploys each hold, and a held
//     border then makes no moves.
//     #201, holds by the standing (adapting, the profile's standing): ahead, every held bonus is held
//     for the worst case — its units (rule 1h) run before any capture in rule 4a's greedy step,
//     completions included ("Ahead (#201): …"); behind, each border is sized for the expected attack
//     (#59: the movable armies next to it plus the whole deploy estimate, the largest over every
//     adjacent player), not the worst case the growth trend projects — the deploy still counts in
//     full on every border, so no border is short of one deploy landing there; separate attacks,
//     chains, Bomb sizing, my commander's territory and an `enemyDeploy` override keep the worst case —
//     and a warning names the gamble ("Behind (#201): …"), and a border's "could be taken" warning is
//     restated against its worst case. Even keeps the rules above. The behind gamble is only the
//     growth trend above the deploy: with no trend above it, behind sizes each border as `defend`
//     does. A border sized below the whole deploy (the movable stacks alone) was tried and dropped:
//     it broke #118, and one stack beside two such borders splits its deploy to take both.
//     Expected-case holds below the whole deploy (cover odds k ≤ 1) remain open on #201.
//     Scope of "protected value", deliberately narrow: only bonuses containing T
//     count (not a bonus T merely borders; a negative bonus I hold in full that contains T
//     counts against it, #128 — losing T lifts it — floored at 0), and an incomplete one counts in full
//     when T is my only foothold, however much of it the enemy holds, else by its share
//     while I am building it (above). So with no complete bonus, no bonus being built and
//     no per-territory income (`bonusArmyPer` off, or its armies still below the base income
//     they replace), a threatened border protects +0 and is conceded: early in a game
//     `defend` holds nothing and withdraws from every threatened border, keeping armies for
//     expansion.
//     Triage deploys nothing to a conceded border (unless every territory I hold is
//     conceded): it may still attack out with the armies already on it, since they
//     are lost anyway if they stay, but no capture is funded there. A conceded border
//     can still get deploys three ways: as a finish-off source (rule 1e runs before
//     triage, and its attacks keep the deploys they were sized with), under Local
//     Deployment, from its held bonus's own pool, which lands only inside that bonus (rule 1b),
//     and (#214) as the source of a lead step (#203, rule 0p.2), sized for the attack alone.
//     Under `balanced` a hold is not deployed here: it competes in the greedy
//     step (rule 4a), and a threatened border it might hold makes no attacks. #215: one whose
//     hold costs more than the whole deploy left is conceded here as under every other goal (the
//     greedy step could never fund it; left pending, a border just taken from a weak opponent —
//     exempt from the economic test — kept its armies home beside a 2-army member of an enemy
//     bonus), and a pending hold the greedy step concedes is unlocked: every break and counter
//     candidate next to it that has not yet captured runs again, in its order, before rule 1b
//     withdraws (the breaks were tried while it was still locked, so its armies would otherwise
//     only withdraw). Except (#215 review) a border in a bonus this turn's captures may complete
//     without it (every missing member a capture target next to another territory of mine, its
//     armies to finish within the income plus the armies there): it stays a pending hold, and once conceded it
//     stays locked until the greedy step ends; then it is unlocked (and its breaks retried) only if
//     no capture completed that bonus — else rule 1c keeps it and the leftover garrisons it (an
//     attack out first, under No-Split with its whole stack, left the kept border empty). Only the
//     lock triage itself added is lifted. The "Not attacking" line gives what a conceded neighbour
//     can still send once its orders leave ("has left for it … conceded"; the guard-off cover's
//     army excluded; under No-Split, one whose order already carries its whole stack says so),
//     never "spare once it holds its border".
//  1h. Held bonuses (under `balanced` and `defend`; issue #51). Every bonus I hold in
//     full with a threatened border is one unit: its threatened borders are all held
//     or none (holding some while conceding another breaks it anyway). Its hold cost
//     is the sum of its borders' (a border shared by two held bonuses counts in both
//     units' feasibility, and is paid for once). A unit pays for itself when that cost
//     ≤ PAYBACK_TURNS × its value and, as rule 1a asks of every border, ≤ CONCEDE_FACTOR
//     × its worth (waived when a member was just taken from a weak opponent); one that
//     does not is not conceded yet (#118): those tests concede only when the armies have a
//     better use. It is floored (below) and waits for the captures; once they are planned
//     (before rule 1c, and under `defend` after passes 1–2), it is held whole if what is left
//     covers it (rationale "… (more than …), and nothing else this turn uses those armies"),
//     else spread (below) when floored, else conceded whole as before. #285 (plan/capture-instead.ts): just before
//     that, an enemy territory whose fall leaves contested members bordering no enemy, fog or hidden territory
//     is captured from the one of them needing the least deploy, sized for its owner's deploy there (the
//     estimate the holds use, #368's middle figure; #120), when that deploy is at most HOLD_CREDIT_TURNS (3)
//     × the hold costs it saves (owner decisions of 2026-11-19); those members are then held ("Take …
//     rather than hold …"). Under Local Deployment (#103) those tests (and its score)
//     use the cost net of the bonus's own pool, max(0, cost − pool): the pool can be
//     deployed nowhere else. A unit that pays is funded before any capture that
//     completes no bonus (advances, breaks, other expansion, unless focused): under `defend` with the
//     other holds, by worth per army (worth = value + the armies its holds save /
//     PAYBACK_TURNS); under `balanced` it competes on that score with holds and
//     completions, and at the first advance or break every pending unit runs first
//     (with the completions outscoring the weakest of them). A completion that runs
//     before a pending unit and would leave too little to fund it (under Local Deployment,
//     a unit counts as fundable only when its own pool and the free armies cover it) waits
//     until they are funded unless (#122): when a starved unit would be conceded (not even
//     kept as a near miss or floored on what is left), its one turn of value beats
//     PAYBACK_TURNS × the bonuses conceded — waiting costs the completion one turn, losing a
//     held bonus costs it every turn until retaken; when every starved unit is only left
//     short, its bonus earns more than they do, or each stays a near miss and the completion
//     pays for itself within a turn (cost ≤ value). It waits for
//     rule 4a's expansion share only until then. Finishing off (rule 1e) keeps its place before
//     it. A unit the armies left cannot cover is first tried as a near miss (issue #59):
//     each border not yet held gets what may still be deployed there, up to its hold
//     cost (pools respected), and the unit is kept — deploys stay, nothing withdrawn,
//     a warning "… is held though short …; X may fall" — when the total is short by at
//     most nearMissMargin(need) = max(NEAR_MISS_ARMIES, NEAR_MISS × need), or when every
//     short border still holds against the expected attack (movable + deploy estimate,
//     no trend projection). Otherwise it is floored (below) and kept, or, when no floor is
//     funded, conceded whole ("conceding bonus …:
//     holding all N threatened borders needs X, more than …"; a one-border unit keeps
//     rule 1a's warnings).
//     Floor tier and one shared deploy (#118). One enemy deploy lands on one target, and
//     sizing each border for all of it (rule 1a) conceded every bonus once the deploy outgrew
//     them though the stacks next to them could take none. So a unit about to be conceded
//     (either test above, or the armies left cannot cover it) whose every threatened border
//     faces a player with two or more threatened borders of mine to aim at gets its floor
//     first: the deploys making each border beat the armies already next to it (the most
//     movable armies one player has there, its commander included; at most its hold cost),
//     all of the unit's floor or none, by value per army. Against a player with one target
//     its whole deploy lands there, so a floor alone saves nothing and the unit goes the old
//     way. A floored unit is kept ("contested"): never conceded or withdrawn from, its borders
//     make no attacks. After the captures, what is left first holds contested units whole (best
//     worth per army first) — unless spreading it over the floored units instead loses less
//     bonus value to the opponents' best response (each player's one deploy split to break the
//     most value, a knapsack over its cheapest break per unit; both simulated, Local Deployment
//     off; a rationale line says so) — then is spread over the borders still short one army at a time, to
//     the one the opponent's deploy breaks most cheaply (armies to take it less the armies next
//     to it; ties: the higher bonus value, then id), each up to its full hold — the way
//     `guaranteedFalls` sizes the opponent's single budget on offence (rule 1e). A warning names
//     a bonus left short ("… is not safe against the whole enemy deploy …, but it is not
//     conceded: … it falls only to armies deployed against it", then one line per opponent:
//     "Player P's ~D deploy can still break … (N of it needed): +V at risk this turn"). Idle armies next to a border
//     are not counted as hold funding: a transfer runs in move order, interleaved with the
//     opponent's attacks, so it may arrive after the attack it was meant to stop.
//     Each border of a conceded unit is then judged alone by rule
//     1a with its protected value less that bonus (other bonuses, per-territory income,
//     the stack it saves), and held only when that justifies it. Under `expand`
//     nothing changes, but a warning names each held bonus whose holds would pay back;
//     `complete-bonus` is unchanged.
//  1k. My commander (every goal; #61). A territory where my own commander stands is
//     must-hold: when threatened it is held before any other hold or capture (only a
//     commander strike, rule 1s, comes first, and it reserves this hold), never
//     conceded, and it makes no attack or transfer except that strike. When the hold
//     does not fit, all that may still be deployed there goes there, with a warning.
//     Unthreatened, any attack from it keeps what holds it against the visible enemies
//     next to it; next to an enemy at the start of the turn, or to a border the plan concedes
//     (#121: the enemy takes that next), it never transfers out (a capture that makes it
//     interior can still fail). A held bonus containing it leaves
//     its hold, once fully funded here, out of the bonus's cost and payback test (rule 1h):
//     neither its hold cost nor the stack it saves counts for the unit.
//     #274: its threat is the worst case, never less than the visible one: per opponent (a team
//     together; as the FFA leader every opponent together) its whole deploy, at least my own
//     income (as warapp_submit_turn sizes its replies; a what-if `enemyDeploy` as given), plus the
//     movable armies of every stack of its within two moves of it. Under Multi-Attack this holds
//     even with no enemy beside it: a stack two moves away may chain through my land onto it.
//  1w. My commander walks (#274, plan/commander.ts). Within COMMANDER_CLEAR_MOVES (3) moves of an
//     enemy or fogged territory, with a territory of mine strictly farther from all of them
//     reachable through my land — never onto one nearer an enemy than where it stands, nor onto
//     one beside an enemy or the fog (taken first, the step would turn the transfer into an
//     attack) — it walks one step a turn along that path (`commander: true` on a transfer, the
//     #165 option, encoding unverified live): on the move out of its territory to that step when
//     the plan has one, else its own transfer carrying no armies (under No-Split, the territory's
//     one order, entered before any pass plans, with the whole stack: it wins over a commander
//     strike or a kill that territory could have made, which the passes then leave out; a commander
//     kill it alone could have sent is named in a warning, with how to send it by hand). The step,
//     not where it stood, is my commander's territory for rule 1k this turn; where it stood is held
//     only for its own worth, its commander's 7 not counted there — except that after the strikes
//     and before triage it gets the deploys that survive what may land there before the walk
//     (each stack plus its owner's whole deploy, at least my income; my commander counted), after
//     the hold the step needs. Moving first, a walk that is not my first order runs after two of
//     the opponent's (me1, opp1, opp2, me2), so the hold is sized for every enemy stack beside it
//     attacking in turn (#274 review 2); when that does not fit, for each player's strongest attack
//     only, and the walk is then my first order (`commanderWalkFirst`, no Order Priority advised for
//     it: the hold covers what lands before it; a warning if a strike or kill still goes first); when
//     neither fits, all that is left goes there, with a warning. It does so even when I am known to
//     move first: warapp_submit_turn's commander check is not told who moves first and tries the
//     opponent first too. The walk goes early; it is my first order after a strike that protects my
//     commander or ends a player when the hold covers only the first attacks, or when my commander
//     may be caught before it runs — the transit hold falls short, or the fog borders where it
//     stands — and only then is Order Priority advised for it when I hold one, whatever it carries;
//     otherwise the first order is chosen as before. Every other move out of its territory waits for
//     the walk (the armies there hold it until it leaves), except a strike that ends a player. A walk
//     carrying no armies never waits behind a move into its territory (one carrying armies does:
//     they may be arriving). The plan's first warning says it
//     walks. With no such territory it stays, rule 1k holds it against the worst case, and a hold it
//     cannot fund is the first warning. `commanderWalks: false` keeps it where it is.
//  1s. Commander strike (every goal, before finishing off, triage and any expansion; #61).
//     A visible enemy commander next to a territory I held at the start of the turn is
//     attacked first — killing it eliminates its owner — sized for its armies + the
//     commander's 7 + its owner's full deploy estimate (#179: under Local Deployment, what can
//     reach it). In an FFA a rationale line says who borders the land it leaves neutral; a
//     commander strike is never gated. Nothing is conceded yet, so a thin
//     border next to it may strike with deploys. No vanishing: war.app interleaves both
//     players' attacks, so only the struck territory stops threatening; the owner's other
//     stacks still count in every threat this turn (elimination changes next turn). My
//     commander's must-hold reserve is funded first: the deploys its territory needs against
//     those threats (all that may be deployed there when the hold does not fit). The strike
//     is funded from what is left plus each source's movable armies beyond its keep (what
//     holds it); a source other than my commander's whose hold is hopeless even with the
//     deploys left keeps nothing (its armies are lost anyway). R3 never vetoes a strike (the
//     bonus side-effect is irrelevant). A source that already issues an order (No-Split) does
//     not strike (strikes run before every other pass, so no source is locked or conceded
//     yet). With no source able to send that many, and no finishing off taking it, a warning
//     names what held it back — a source's keep (only when that source could send enough
//     without it and the reserve), the reserve (only when it binds: a source could send
//     enough with its keep but for the reserve, or dropping the keep alone would not do),
//     No-Split, or "unaffordable" — and nothing is attacked.
//     When a strike is planned and, once every deploy and move is planned, what stays on my
//     commander's territory falls to the visible stacks next to it — the struck one included
//     (attacks interleave, so it may attack before the strike lands; a strike from my
//     commander's territory thins it) — `cardAdvice` is Order Priority if I hold one
//     (`holdsOrderPriority`: my attacks resolve first), with a rationale line; without one, a
//     warning says the attacks interleave. Its owner is not also finished off (rule 1e).
//  1c. Reconsider (every goal, after the capture passes, and again before the leftover for
//     captures made later, #122). Triage runs before captures are known, so a border in a
//     bonus this turn's captures complete may have been conceded. Protected value is then
//     re-judged against my holdings plus this turn's captures: a conceded border in a bonus
//     completed this turn (not already withdrawn from) is kept (its concession warning
//     dropped, a rationale line added), never withdrawn from, and garrisoned from the leftover
//     (rule 5); a warning says so when the leftover still cannot make it hold. A conceded
//     border may fund (be deployed to for) a capture that completes a bonus it is in — with the
//     members already taken, or (#214) with the sibling steps the same completion (pass 1, all or
//     nothing: undone whole if one fails) plans this turn.
//  1g. Garrison a completion (under `balanced` and `defend`; #122). Once a capture completes a
//     bonus, its members I held at the start that face an enemy and would fall are held whole
//     right away, before any later capture — a held bonus's unit tests (cost ≤ PAYBACK_TURNS ×
//     value and ≤ CONCEDE_FACTOR × worth), and its members' deploys must fit together what may
//     still be deployed (under Local Deployment, the pools checked for all of them at once);
//     otherwise they get the leftover as in rule 1c. A rationale line "Garrison … completed this
//     turn" names each; the leftover then tops them up to a comfortable margin as it does a
//     border rule 1c keeps. Captured members are not garrisoned (next turn's deploys land first).
//  1b. Withdraw (under `defend` and `balanced`, after 1c). A conceded border's movable armies move first
//     to the adjacent territory of mine nearest a border that holds (then the
//     one protecting the most value, then id); the largest is my first order, and the plan
//     advises Order Priority (`cardAdvice`) under rule 7's test, because a withdrawal only
//     executes while the border is mine.
//     A conceded border of a bonus I hold in full whose armies staying still hold
//     against the expected attack (movable + deploy estimate) is never withdrawn from
//     (issue #59): its garrison stays, and under Local Deployment its bonus's leftover
//     pool may go there as if it were not conceded. Nor is any other conceded border of a bonus
//     I hold in full (#118; Local Deployment off) unless its armies make the territory they
//     would go to — a border facing an enemy, protecting value, not conceded — hold this turn
//     when it would not without them: where they stand they kill attackers ("Keep the N
//     movable armies on … (not withdrawn): it is a border of held bonus …"). Under Local Deployment (#103) a border
//     of a conceded held bonus also keeps its garrison unless the bonus truly cannot be held
//     (one of its threatened borders needs more than the pools containing it plus every free
//     army): withdrawing turns "might lose it" into "certainly loses it". A warning says which
//     case applied ("… is conceded but might still hold" / "… cannot be held"); a kept border
//     may also take the leftover deploy.
//     #272, before rule 1c re-values the borders and it withdraws (plan/conceded-out.ts): a conceded border attacks out with its own
//     armies (no deploy) into a neighbour holding at most CONCEDED_OUT_MAX (2) armies — a neutral,
//     or a foe's with no special unit, never a truce's, a player's only off `expand` — whose capture
//     completes a positive bonus or advances one I am building (another member mine or captured;
//     under No-Split, which sends the whole stack, a completion only), when its armies cover the
//     cost: completions first, then bonus value, cost, a teammate's focus (C3.4) and id, again
//     while one capture makes another complete. R3 does not refuse it (the armies would otherwise
//     leave a border the plan gives up), and a completed bonus keeps the border (rule 1c). Live, the
//     last empty members of a bonus stood beside a conceded border: one was taken, the other refused
//     ("a conceded border never attacks out for a capture that only costs nothing"). #286: a border
//     rule 1c will keep (a positive bonus containing it already completed by this turn's captures)
//     is no source: its armies would not withdraw (live, a kept +2 member sent 3 into an uneconomic
//     bonus and ended 1 army short of its hold).
//  1i. Income at risk (#109). `expected.nextIncome` is next turn's income if every territory
//     the plan keeps and captures is held — the borders it concedes included, withdrawn from
//     or not. A conceded border is not kept, so the plan also reports
//     `expected.nextIncomeIfConcededFall` — the one income rule (`incomeAfter`, negative and
//     overlapping bonuses and per-territory armies included) over the holdings after the plan
//     less every conceded border — and `expected.bonusesAtRisk`: each positive bonus complete
//     after the plan (held at the start or completed this turn) with a conceded member. Both are
//     present only when the figures differ or a bonus is at risk. When the at-risk figure is
//     lower a warning names both ("This plan concedes bonus …: next income A if they hold, B if
//     the conceded borders fall."), and the frontier rationale's next income names both.
//     Under an army cap (#253) both start from this turn's capped income plus the gains
//     (`nextIncomeWith`): the cap is not re-run for next turn, whose cut depends on the armies
//     spent and on the larger income; R3, rule 4d's frontier test and `sinceLastTurn` read that figure.
//  2. Targets: visible neutrals adjacent to a territory I held at the start of
//     the turn (plus visible enemy territories under `goal: 'complete-bonus'`, and
//     under `balanced` only enemy territories in a breakable bonus — one whose
//     every territory is visible and held by a single enemy, or (#72) a probable one: the
//     opponent's track over at least TRACKED_MIN_TURNS turns lists it in every combination
//     fitting its income gap (none unlisted) or in its single best fit (fewer bonuses than the
//     next), and every member is that opponent's or
//     hidden — and counter-attack targets: an enemy stack next to me visible on both boards
//     that shrank fighting me (every neighbour visible on both, one of them mine on both, every
//     neighbour neither mine nor its owner's unchanged in owner and armies, the shrink not
//     absorbed by its own neighbours' growth) and is now cheaper to take than it
//     was; never under `expand`/`defend`). Fogged or unknown neighbours are never attacked — they
//     produce a warning.
//     #593: in a 1v1 under `balanced`, a member in view of an opponent bonus behind the fog (no member
//     shown with another owner, one fogged, that member its with armies and beside mine) is a probable
//     break target, and on turns 2–4 so is one of a bonus it is one neutral short of (worth
//     ONE_SHORT_WEIGHT × the bonus); rule 4a sizes either for its defenders plus `partialDeploy` (its
//     deploy estimate split over its territories beside my land), the rest as a break (plan/fogged-break.ts).
//     #430 (owner decision of 2026-11-22): under `balanced`, the opponents' territories that retake
//     a bonus I held in full on `previousBoard` are bonus targets too, in every format, when the retake
//     completes it this turn (every missing member in view, beside mine), costs at most RETAKE_VALUE_TURNS
//     (5) × its value — behind (the profile's standing), at most RETAKE_BEHIND_VALUE_TURNS (1) × its value,
//     a retake that repays within a turn (#661); it ranks as any completion, so a stronger hold
//     funds first (plan/targets.ts, `retakeMembers`).
//     #954 (2026-12-06): the same holds for a bonus I did not hold, when completing it through an opponent's
//     territory costs at most CHEAP_COMPLETION_VALUE_TURNS (1) × its value (a completion that repays within a
//     turn; never through a territory my attacks failed on, #240, nor a stockpile's all-in member, #421)
//     (`cheapMembers`). Before, such a member broke no bonus and was no target, so the completion was never a
//     candidate and the income went to plain expansion. `cheapCompletions: false` or
//     `experiments: ['legacy-completions']` turns it off.
//  3. Capture cost (#126): the fewest armies whose exact `winChance` reaches the capture's
//     chance — certain (chance 1) means every roll and rounding takes it: `armiesToTake` at 0%
//     luck under straight rounding, one army more where weighted-random rounding could round a
//     kill down, the kills the luck-free share guarantees with luck. An ordinary capture's
//     chance is `minWinChance` (default 1 with no luck, LUCK_WIN_CHANCE = 0.95 with luck on,
//     where certainty costs several times a likely win), taken to the power 1/k for a
//     territory in a positive bonus with k members not mine, so the captures a bonus still
//     needs reach it together; the plan states each completion's joint chance when below 1.
//     Worst-case sizings (finishing a player off, fog pressure, commander strikes) stay
//     certain. Holds (#126): with luck or weighted rounding a stack "needs N to take" where N
//     is the fewest attackers winning more than HOLD_FALL_CHANCE (5%), so a hold above the
//     threat falls to it at most that often (exact `armiesToTake` otherwise); every attack carries its
//     `winChance`; after the leftover deploy an attack on a player's territory (not already
//     sized for a worst case) is sized for its defenders plus what its owner may deploy there
//     first (its deploy estimate, or its growth there per turn when larger; #120) when the
//     armies on its source beyond what holds it (never a hold, a conceded border or the strike
//     stack) cover the difference — the plain "assumes its owner does not reinforce it" warning
//     is then dropped, and the attack counts as landing for sure (rule 6). Otherwise an attack
//     is topped up to its next kill breakpoint from idle armies on its source (never a hold, a
//     conceded border, my commander's territory or a source still facing an enemy) when its
//     target is a player's or it is not certain, else an attack between breakpoints is named;
//     and an attack on a player's still sized below that deploy keeps the warning, which then
//     gives its win chance against the reinforced target and the size that would be sure.
//     #240, repeated failure is evidence: a territory `input.repulsed` names (`repulsedAttacks`
//     over my board history and cached orders: my attacks on it failed on REPULSE_MIN (2) or more
//     of the last REPULSE_WINDOW (3) turns, its owner reinforcing it each time — its armies after
//     plus my kills above its armies before), still that player's, next to mine and its owner able
//     to deploy there, is attacked only at that sure size: its defenders plus the owner's deploy
//     (a worst case, so no warning and no bare retry), or not at all; a rationale line names the
//     failed turns. #272: when the most its owner reinforced it on those turns (after + my kills −
//     before) is less than that deploy, it is sized for that instead — no worst case then: a larger
//     deploy can still repel it, so it keeps #120's "assumes" warning, may still be sized up to the
//     whole deploy by #120 when the source has the armies, and rule 6 does not count it as held
//     (`repulsed`'s `sure` is false). Never retried at its bare cost either way. Every pass: rule 2's targets and the bonus, break and counter passes, rule 4e's
//     fallback, the 1v1 strike stack, finishing off and fog pressure (rule 1e: its only sizing, or
//     not attacked — never a share of the deploy) and the guard-off one-army break (#165: skipped,
//     with a line saying why). It ranks on its PLAIN cost (#240 review: ranked on the sure size, a
//     target that fitted dropped behind a worse one, most often under No-Split, where the whole stack
//     goes anyway): the sure size only decides what fits (`sizeOf`) and what is sent, rule 4e's
//     contact ranking tries it at its plain size (`ps.plainRepulsed`), and its survivors and trade are
//     read against the defenders there now (`defendersSeen`), as without the evidence. One whose sure
//     size the turn cannot fund when it is taken, but its source and the whole budget could reach,
//     is taken at its plain size pending (`ps.repulsedPending`) — the plan without the evidence pays
//     its sure size from the leftover (#120, #226) — and dropped once the margin has run if it is
//     still short ("Drop the attack on …"). The evidence never shrinks the attack (#240 review):
//     rule 5 judges its source's comfort, and whether to revive a conceded border, as the plan
//     without it would (`repulsedSurplus`: the sure size's surplus over the plain one still on the
//     source; one that would fall without it stays short), and the leftover put there is not kept
//     from the #226 margin; the strike stack reports such an attack as sized for the deploy.
//     #298, all-in or drop (plan/bonus-attempts.ts; owner defaults of 2026-11-20): with
//     `input.bonusAttempts` (the attempt memory, src/bonus-attempt-store.ts) a contested bonus whose
//     expected completion failed on FAILED_ATTEMPTS (2) consecutive turns is pushed all-in once
//     (`planPushed`: focused, every missing member in view and beside mine, each one a player holds
//     sized for its defenders plus its owner's deploy, #368's middle figure, taken at that size or not
//     at all, as #240's sure size; the whole at most ALL_IN_VALUE_TURNS (2) × its value and my income)
//     when that plan takes every missing member; otherwise it is planned again with the bonus dropped
//     for DROP_TURNS (3) turns, this one included, as it is after an all-in that failed: no bonus
//     scoring, and rule 4e's contact fallback, #203's lead steps and #272's attack out of a conceded
//     border never go into its missing members. `bonusPush` and a rationale line say which. No memory,
//     or no verdict: the plan is byte-identical.
//     #226, a margin: once the transfers (rule 6) have moved what they move, an attack on a
//     player's territory whose owner may deploy there (not a combined capture; not under No-Split,
//     which sends the whole stack already) takes the armies still on its source beyond what holds
//     it (`spareBeyondHold`; never from a source rule 5's leftover went to for a comfortable margin,
//     a hold before the strike stack or saving toward a step, `leftoverKept`; and, as rule 6's #128 keep, what holds the source against the threat
//     beside it as if this turn's attacks on players there failed — each such target then also
//     holding its owner's stacks beside it that are not beside the source, which may move in
//     before my attack runs), the target with the most
//     defenders first: sized to the exact kill count at an estimate the plan calls a floor, it
//     would otherwise fail to one army more deployed while those armies sit idle. A rationale
//     line ("Margin on the attack on …") says how much deploy it now covers; when that is the
//     whole estimate the "assumes" warning goes.
//  3a. Combined (multi-source) captures (R4). When no single source can afford a
//     target (its movable armies plus the deploys left), two or more of my
//     sources held at the start of the turn (not locked, not conceded) attack it
//     in sequence: sources by most movable armies, then id; the first is the
//     finisher, the others ("softeners", in id order) each attack first with their
//     movable armies (capped so they never kill the last defender), killing
//     round(off × armies) defenders each, cumulatively; their survivors stay home.
//     The finisher then sends armiesToTake(defenders left), deploying its
//     shortfall. Fewest sources first. Exact only under straight rounding at 0%
//     luck: otherwise it is skipped with a warning. It is a fallback inside every
//     pass, so it only ever takes a target the passes already chose (economic by
//     the same scoring), and only when no single source suffices. The plan lists
//     such targets in `multiSourceCaptures`. #265: once the captures are known (before the
//     leftover), a combined capture one of whose sources is a weak member of a bonus this turn
//     completes (plan/completed.ts: facing an enemy once the captures land, and falling to it) is
//     rebalanced at the same kills to leave armies on it — any split of the same sources that
//     still takes the target with no new deploy (each softener short of the last defender) and
//     lands as many survivors, leaving every other source holding as it held and never spending
//     what it kept back when the capture was built (#121's safe-border keep, #172's two-step hold,
//     #179's cover), never below even where the capture had to trade even (rule 0p.3 / 4e), judged
//     by the armies left on the weak members up to their holds, then the smallest change, then the
//     fewest lost — once they hold, nothing more moves ("Rebalance the combined capture of …").
//     Never under No-Split.
//  4. Bonuses (value > 0) are scored by value / remaining capture cost, ties by
//     fewest external borders, then id; focused bonuses come first. The economy test charges
//     what a capture costs, not what it sends (#125): the armies its attackers lose (the
//     defenders' kills at the defensive rate) plus the one army left on it, that army waived
//     when a territory of mine beside it facing no visible enemy already has idle armies enough
//     to take it. A bonus whose remaining members lose over PAYBACK_TURNS × value, or with one
//     remaining territory losing over WASTELAND_FACTOR × value, is uneconomic and its
//     territories are not planned (unless focused or also in an economic bonus); the "Skip
//     bonus" line names both the armies to finish and the armies lost. Rule 1a's "being built"
//     share uses the same test. With Extra Armies for Territories (`bonusArmyPer`), a bonus's net
//     worth adds the per-territory income its missing members bring (1/per a territory once past
//     the base income, #125), and plain expansion counts that share as each capture's income, so
//     a member of an uneconomic bonus is still a territory worth taking (never a negative
//     bonus's member).
//     A negative-value bonus is always uneconomic unless focused, so the plan
//     never captures into it (completing one would cut income). A positive bonus is
//     scored by its net worth (rule 4c), not its value, in every test above.
//     One owner per bonus (PLAN-TEAMS C3.3): a positive bonus with a member my teammate visibly
//     holds is not scored at all (a bonus pays only the player holding every member), focused or
//     not (a focus on it is ignored with a warning); its other members are plain expansion — unless
//     (#435) the Gift card is in play (`game.cardsInPlay`) and I alone hold the most members: then it is mine to work, its other members scored and
//     advanced, the teammate's left for them to hand over (a Gift), never completable while they
//     stand; an uneconomic one is still skipped as before. The
//     plan's `team.sharedBonuses` (plan/team.ts) lists each such bonus I hold members of too, and
//     who holds the most (`nearer`), from the start-of-turn board. No-team plans are unchanged.
//     Team focus (PLAN-TEAMS C3.4): with my teammates' entered orders read (V5, unverified), a
//     capture of a player one of them attacks this turn ranks above one that is otherwise equal —
//     right after the score in the balanced greedy (breaks, counter-attacks), before the last
//     tie-breaks in rule 4e's contact ranking — and a rationale line says so. With none read,
//     nothing changes. The team section also reports, advisory only (plan/team.ts): a teammate's
//     border my idle armies would make hold (`team.support`, C3.5; a move onto a teammate is V7)
//     and a target we take only together, on the turn simulator in both orders
//     (`team.jointCaptures`, C3.6).
//  4c. Net income (#70). Maps with overlapping bonuses (each sea tile a single-territory
//     −4 bonus and a member of a +22 group) are scored by every capture's effect on
//     income: `incomeGain` — the one income rule's (`boardIncome`, #85) total after the
//     captures less its total now (every bonus whose completion changes, per-territory
//     armies, the 0 floor), the one computation `expected.nextIncome` and R3 use. A positive bonus's
//     net worth is its value plus the (negative) values of the other negative bonuses its
//     missing members complete (= value on a map without negative bonuses); net ≤ 0 is
//     uneconomic unless focused. Completing it is all or nothing (pass 1), refused when it
//     would lower income. A capture that lowers income this turn (it completes a negative
//     bonus) is taken only when (a) it is part of completing a positive bonus this turn,
//     (b) it is in a focused bonus, or (c) it stages a bonus: with k = ceil(the capture
//     cost of the bonus's other missing members / the income left after this step) turns
//     to finish (≥ 1; unknown under fog, or no income left: refused), k ≤ PAYBACK_TURNS and k × every penalty its missing
//     members carry ≤ PAYBACK_TURNS × its net worth; the reason then says "stages", never
//     "advances". Pass 3 never takes one. Guard: after the capture passes, while next income
//     is below this turn's, the latest capture that completes a negative bonus is dropped
//     (its attacks taken back, its deploys left where they are) unless focused, staging,
//     a commander strike or finishing off; whatever remains is a warning with the numbers.
//     Pass 1 completes bonuses that can be finished this turn (all or nothing);
//     pass 2 advances bonuses one capture at a time, cheapest first; pass 3
//     (not under `complete-bonus`) takes any other affordable target (never an
//     enemy one under `balanced`) that passes its own economy test (#125): a member of an
//     economic bonus is judged by that bonus; any other capture's armies lost (the defenders'
//     kills) must be repaid by the income it adds within PAYBACK_TURNS, and one that adds no
//     income may lose at most PLAIN_EXPANSION_LOSS (a rationale line "Do not expand into …"
//     names an affordable one refused). The leftover's expansion stack (rule 5) is a capture's
//     finisher, never a combined capture's softener.
//  4a. Balanced (the default goal; `siege` too, #382: the siege target's breaks weigh
//     SIEGE_BREAK_WEIGHT × a 1v1 break and are never a second front, its other territories are
//     no target until the trigger fires, and rule 0p.3c's strike stack faces it — plan/siege.ts).
//     Instead of passes 1–2, every candidate is
//     scored as income per army and taken greedily (focus first, then score, then
//     cheaper, fewer bonus borders, id): a hold (protected value / hold cost),
//     completing or advancing a bonus (value / remaining cost), breaking an enemy
//     bonus (#72: sized to land, not to survive — aimed at its cheapest visible member, worth
//     BREAK_WEIGHT / opponents × (its value + the armies retaking it costs, at least
//     armiesToTake(my survivors), / PAYBACK_TURNS) over its capture cost plus the frontier it
//     changes without its own hold need, warning when it can be retaken; #201: when I lead an FFA,
//     sized to land for certain against its owner's one deploy there, as rule 1e sizes a target, and
//     its reason says so), or a counter-attack
//     (scored like a break worth no bonus). Every break and counter-attack considered is
//     reported in `offence` with whether it was made and why (a bonus broken through another
//     member, by any path, counts as made). A threatened border whose only
//     visible threat is a member of a breakable bonus also attacks it, once per
//     bonus: it deploys its hold plus the capture, so what stays still holds if
//     the enemy reinforces that member first and the attack fails; when it cannot
//     afford both it just holds (a held border otherwise makes no attacks). While expansion candidates
//     remain, a hold protecting less than the best expansion's value may not dip
//     into the first MIN_EXPANSION_SHARE of income not yet spent on expansion; it
//     is deferred and funded afterwards if the budget allows, else conceded — but (#128) a
//     capture that completes nothing never starves it: when one would leave too little for a
//     deferred hold, it is undone, the hold funded first, and it runs on what is left.
//  4b. Defensibility (R3). A capture that completes a bonus is checked against the
//     frontier it leaves: each member a visible enemy could take next turn (threat as
//     in rule 1, armies staying after this turn's moves; a fresh capture holds its
//     attack's survivors) needs holdArmies(threat) − armies more. When the total
//     exceeds my next income (#128: the income the plan keeps — without the borders it concedes
//     or a held bonus it has not yet decided to hold whole; rule 4d and `frontier.income` use the
//     same figure) (plus this turn's leftover, for members I held at the
//     start) the bonus would fall at once. #128: a member I held at the start that is exposed
//     either way (its armies before any attack leaves it, against the threat without this turn's
//     captures) counts only the need the completion adds — refusing would not save it — and the
//     bonuses this turn's earlier captures completed share the same next income (their added
//     needs count too). Then: under `balanced`/`defend` the capture is
//     refused (warning "… indefensible …: not completed"); under `expand` and
//     `complete-bonus` it is made with a warning. #422, the payback exemption: a completion whose
//     losses — the attackers its captures into the bonus lose this turn plus the armies left on the
//     members that would fall — are at most the bonus's value is made anyway (a "Complete bonus …
//     (#422)" line): held at the end of this turn, the bonus pays that value next turn even if it
//     falls after. Such a bonus keeps no conceded border (rule 1c), gets no #122 garrison or #265
//     weak-member call, and the leftover never rides an attack onto a member it may lose (#288).
//     Under `balanced`/`defend` a bonus's
//     score is value / (capture cost + DEFENSE_DISCOUNT × that defence cost).
//  4d. Frontier cost (#71). Every capture pays for the frontier it adds, in armies: for each
//     territory it touches (the capture and its held neighbours), its border cost after minus
//     before. A border (a territory of mine next to one I do not hold) costs
//     NEUTRAL_BORDER_COST, plus, when it faces a visible enemy and the goal is guarded, the
//     deploys it needs next turn to hold (R3's arithmetic; a capture holds its survivors).
//     A capture that closes a gap lowers it, one that opens fronts raises it. A bonus's score
//     is net / (cost + DEFENSE_DISCOUNT × defence cost + frontier) — its missing members' own
//     hold need left out when R3 judged it, never counted twice — at least 1 army; advances,
//     plain expansion (pass 3) order by capture cost + frontier; breaks and counter-attacks by
//     capture cost + frontier without the captured territory's own hold need (#72: a break
//     only has to land; the frontier change of my borders around it stays). Budget: the plan
//     reports `frontier` (borders, enemy-facing borders, their hold cost — conceded borders
//     excluded — and the next income). Under a guarded goal, a capture that adds an enemy-
//     facing border without completing a bonus (not focused) is undone when the hold cost
//     would then exceed the next income and the start-of-turn hold cost (in rule 4e's
//     contact/late fallback it is a cost instead, #114); a warning ("Frontier grows faster than
//     income") names it, and also fires when the plan's frontier ends so. #281: never a territory a
//     static seat left (rule 0s) that costs at most VACATED_MAX_COST (3, #417: what 2 defenders cost) and borders a live opponent's
//     stack able to take it with what stands there (`denialOf`): that border comes either way, so
//     it is let through, a line ("Take … though it faces player …") says so, and pass 3 ranks it by
//     capture cost plus the frontier without its own hold need, less the denial (1 + PAYBACK_TURNS ×
//     the bonus progress it gives that opponent: a bonus it completes, else value ÷ size per bonus
//     it holds a member of). That credit can put a denial ahead of every plain capture (its score
//     may fall to 0 or below; a plain capture's never goes below one army), and a member of an
//     uneconomic bonus of mine is still eligible for it. Each denial is judged once per plan
//     (`denialsOf`, `Targets.denials`). It spends only what stands above its source's hold (#121).
//     #417, the breach force: land a static seat left whose armies the fog hides is a target at
//     VACATED_FOG_ARMIES defenders (`fogVacated`, read by `defenceAt`), pass 3 takes vacated land outside
//     a negative bonus even in an uneconomic bonus, and rule 6 keeps the idle armies beside such land still
//     untaken and cheap (`breachOf`) until it is taken.
//     #281, the owner's extension (2026-11-16; guard off, not under No-Split, `balanced`/`defend`):
//     a live opponent's own territory beside mine in view at 0 (no special unit) whose owner holds
//     no positive bonus it is in (#165 breaks those) and that was not mine on `previousBoard` (#276
//     retakes those) — `emptyEnemiesOf`, `Targets.emptyEnemies` — is a pass 3 target (`balanced`
//     included; out of the targets again after pass 3 when not taken). It is tried sized for its
//     owner's deploy there (#120, a worst case: no "assumes" warning) and, only when no source can
//     pay that (a refusal stands), at its bare cost with #120's warning (`tryEmptyEnemy`); ranked as
//     a capture of the size it is first tried at plus its frontier. Rule 4d does not undo it when the
//     border it adds faces only enemy (or hidden) territories that a territory of mine beside it
//     already faces (`sameFront`: the front moves one step; a "Take … though it adds a border facing
//     an enemy … (#281)" line says so); a border to a new stack is judged as any. Never a truce's
//     covered territory, a #240 repulsed one, a counter-attack target, or one lowering income; what
//     the #276 second line still lacks is kept out of the deploy it may use. Both exemptions (the
//     denial's and the same front's) live in rule 4d's check itself (`outgrows`), so they also hold
//     in rule 4e's non-contact fallback, where rule 4d is still a veto (in contact it is a cost,
//     #114). #281 × #282: no #281 capture (a denial or an empty enemy territory) is sourced from the
//     territory my commander walks from — all that stands there is its transit hold (rule 1w,
//     `commanderTransit` sizes it on the whole stack); a commander that stays keeps its worst-case
//     hold through `keepOf`, as from any capture.
//     #297, a 1v1 only: the plan reports `gates` (each border of mine facing the opponent, its need and armies,
//     conceded ones marked, the summed need, what stands on them, the per-gate deficit, the next income and the
//     shortfall). #603: a report only — the veto and #432's short-gates horizon are gone; rule 4d's total counts
//     the opponent's one floating deploy once.
//     #426 (draft): a no-loss neutral (its defenders kill none of my attackers, `noLossNeutral`) is taken
//     by pass 3 even in an uneconomic bonus, and rule 4d lets one through when only the fog faces its new
//     border and the hold it adds is at most 1× the next income (`outgrows`, not in a 1v1); a stack idle two
//     turns beside one is warned of (plan/free-capture.ts).
//  4e. Never stand still (#104, #107; every goal but `complete-bonus`, after pass 3). A plan that
//     makes no capture at all (no expansion, break, finishing off or strike) in the opening or
//     expansion phase takes one neutral capture toward a positive bonus (net > 0, never a negative
//     one), uneconomic or not, never one that lowers income. Its candidate steps (#107) are ranked
//     by what this turn can afford first — each step's shortfall: its cost less the armies that can
//     reach it (its best usable source's movable armies plus what may still be deployed there,
//     after every hold; a conceded border counts with the armies rule 1b withdrew and with deploys:
//     rather than withdraw, it attacks out, its deploys leaving with the attack, and the rationale
//     says so) — then by its bonus's armies to finish (ties: higher value, then id), then
//     pass 2's order; the first that fits is taken (usual sizing). So a cheap neutral next to my
//     stack beats a far step toward a bonus with fewer armies to finish; the reason says "the
//     fewest of any bonus in reach" or "… with a capture affordable this turn", and the rationale
//     names the closer bonus and why it was passed over. Rule 4d may stop a step, except in the
//     contact/late fallback (a cost there, below, #114) and in the opening: when 4d refused every
//     step that fits, the first of them is taken anyway (one capture that grows the frontier beats
//     none; the rationale says 4d is waived for it, and 4d still judges every other capture). In
//     every phase, and under the waiver too, every source of the capture must still hold its border
//     once the attack leaves (a softener of a combined capture included; a conceded source
//     excepted): a source left short gets the deploys still available there that make it hold, and
//     a capture they cannot cover is not made — standing still beats trading a held territory and
//     its armies for a neutral that pays nothing (live, an 8-player opening sent a 15-stack's every
//     army at a 15-neutral from beside two enemy 15-stacks). The rationale says nothing passed the economy test and standing
//     still is worse than the cheapest expansion; when nothing is taken, a warning names the
//     top-ranked step and the actual reason: rule 4d's frontier stop, R3 (it completes a bonus
//     that falls next turn), No-Split, no neighbour able to attack (each named as holding its
//     border or already ordered), the holds (it would fit without what they took), or its size
//     (its cost against the movable armies and deploys that can reach it); #235: when the leftover
//     then stages on another source toward that step (rule 5), the warning names that source. Army cap (`armyCap`, × income): war.app
//     pays min(income, round(cap × income) − my armies on the board) (#253, verified by six live cases, the cap on
//     this turn's income), so the
//     caller passes the cut income and `incomeCap`, its arithmetic. When the cap cuts this turn's
//     income, armies left standing cost income next turn, so the same fallback fires in any phase,
//     and the rationale says so; without `incomeCap` it fires when my armies after deploy exceed
//     cap × income. The fog prior and the standing read my income before the cut (the cap is mine).
//     Under Local Deployment the cut income's pools are trimmed outermost first (`deployPools`), a
//     guess: warapp_plan_turn warns so (`armyCapPoolsUncertainty`) and the submit pool check only warns.
//     Contact and late phases (#107): a plan with no capture at all falls back too — unless the
//     caller chose `defend` (a `defend` that adapt picked, rule 0p.3 behind outside a 1v1, still
//     falls back: its holds come first), or the 1v1 strike stack (rule 0p.3c) spends itself this
//     turn. Its candidates are the neutral steps above and (unless the caller chose `expand`) every visible
//     enemy territory next to mine without an enemy commander (rule 1s's) whose capture does not
//     lower income, sized like any capture at the plan's win chance. A capture of a player's
//     territory must trade at least even (defenders killed ≥ attackers lost; a single capture
//     always does, a combined one whose softeners lose more is refused with a warning, "… a trade
//     below even"), and every source must still hold its border once the attack leaves: a source
//     left short gets the deploys still available there that make it hold (a rationale line says
//     so), and a capture they cannot cover is refused (a conceded source excepted; a warning names
//     an enemy capture refused so, with what would stay and the deploys left). Here rule 4d's
//     frontier stop is a cost, not a veto (#114): each candidate is tried (and undone) to find its
//     armies at risk — the survivors its capture leaves on a border that cannot hold next turn at
//     the expected enemy deploy (4d's and R3's arithmetic; 0 when it holds or faces no enemy).
//     Order (#112, #114): affordable first, then (#240) a capture that completes a bonus this turn
//     (every other member already mine) whose bonus repays its cost below within the payback horizon
//     (cost ≤ payback turns × value), then its cost — the armies the capture is expected to
//     lose (the defenders' kills on its attackers at the game's rates; for a combined capture, the
//     total over its attacks) plus its armies at risk — then the armies it sends, then one that
//     breaks a bonus (its owner holds it in full) or advances one of mine (a tie-break only), then
//     (neutral steps) the order above, then id; the reason names both parts ("loses ~3 armies, and
//     its 5 survivors may fall next turn", "loses no armies"). So an enemy 4 taken for ~3 lost, or
//     an empty one for none, beats a 15-neutral taken for ~11 toward a big bonus, even when 4d
//     would refuse their new border. After the capture taken, every other candidate that loses no
//     armies is taken too (by armies sent, then id), when every hold stays covered and income does
//     not fall, never attacking out of a conceded border; 4d does not stop one either (its
//     survivors at risk never exceed the armies it sends); a rationale line says "Also take …: it
//     costs nothing" (with "; its S survivors may fall next turn …" when its border is exposed,
//     and, for one that opens a second front, "… taken only because it costs nothing"). Every
//     candidate considered and not taken is named in one rationale line, "Other candidates not
//     taken: …", with its reason (refused, does not fit, ranked after the capture taken and at
//     what cost, or after a completion that repays its cost, or — rule 0p.2 — tried only after every
//     other); an enemy capture refused as a
//     trade or for a hold is left to its own warning, and when nothing is taken the top one is in
//     the stand-still warning instead. In an FFA with two or more opponents (rule 0p.2's setting,
//     applied here whether or not the plan adapts), a capture against a player that cannot
//     currently attack me (it could take no territory of mine next turn) opens a second front and
//     is tried only after every other — unless it completes a bonus this turn (#240: never demoted;
//     its reason says "completes bonus …"); the rationale says which ("can already attack me …:
//     opens no new front" / "cannot attack me now: … opens a second front (no second front in an
//     FFA), taken only because no neutral capture fits" / "cannot attack me now: … completes bonus
//     … this turn, so the second front is taken for it"), and the trade ("kills K for L lost"). Outside
//     the contact/late fallback (passes 1–3, the opening/expansion and army-cap fallback) rule 4d
//     keeps its veto. An enemy capture carries the usual warning that it assumes the owner does
//     not reinforce first, unless rule 3 sizes it for that deploy (#120).
//  4g. A capture worth a card piece (#127; every goal but `complete-bonus`, after rule 4e, not while
//     the 1v1 strike stack, rule 0p.3c, is contact's answer). Any capture this turn earns the turn's
//     card pieces; `cardPieceValue` is what they are worth in armies (the Reinforcement pieces a
//     capturing turn brings × its armies over its pieces: src/strategy/card-clock.ts
//     `capturePieceValue`; the other cards are not valued). With no capture planned, the target
//     whose capture loses the fewest armies (the defenders' kills on its attackers) is taken when
//     that loss is at most the value — neutrals before players' territories, then the cheapest, then
//     id — with the usual sizing (tryCapture: each source keeps what holds it), never one lowering
//     income. Absent (no Reinforcement card, or a progressive one and none in hand): off.
//  4h. The army cap prices idle armies (#253; every goal but `complete-bonus`; after rules 4e and 4g,
//     whatever else the plan captures — rule 4e's army-cap fallback runs only when it captures
//     nothing). When my armies after this turn (on the board, plus this turn's income, less what the
//     plan's captures lose) and next income (this turn's plus the plan's gains, card armies out)
//     exceed the cap, `eaten` = next income − what the cap would pay is lost unless armies are spent.
//     Candidates: rule 2's neutral targets and every foe territory next to mine holding at most
//     `CAP_SPEND_ENEMY_MAX` (1) armies (no commander, no truce, no teammate; `expand` attacks no
//     player), none lowering income, ranked by expected loss (the defenders' kills on the attackers),
//     neutrals first, then gain, cost, id. Each is taken while its loss is below what the cap would
//     still eat, from idle armies first (deploys still left make up a shortfall; a combined capture
//     of a player's territory only at an even trade), never from a conceded source, and undone when a source could then not hold its border. The
//     rationale names the cap's arithmetic per capture ("Take … for the army cap (rule 4h, #253): …");
//     what it did not take is listed with why, and the "Not attacking" line repeats it ("the army
//     cap's spend of idle armies (rule 4h) tried it: …"); while the cap still eats income a warning
//     names the largest idle stack. #272, a fork: once one of a player's territories is captured this
//     turn (by any pass), its other foe territories next to mine are candidates whatever they hold,
//     ranked and taken the same way after the first list ("… a fork (#272): player P is attacked on N
//     territories this turn (…), more than its one deploy can all save"). Live, three near-empty
//     territories of one owner were taken and two more beside mine (4 and 14 armies) left untouched.
//  4f. Commit to the closest bonus (#101; every goal). While no positive bonus is held in full, in
//     the opening and expansion phases, and in an FFA while a neutral borders a territory of mine
//     (#132: one front leaves the rest of the map to expand into; the rationale says "neutrals in
//     reach"), completions and advances keep the slots their scores give them (rules 4, 4a) but
//     fill them closest to completion first: fewest turns to finish at
//     this income (armies to finish, counting the members I hold, over the income — and never
//     fewer than its depth, #125: the farthest missing member's distance from what I hold, since
//     a capture's armies attack no further this turn; "N turns (N layers deep)"), so a farther
//     bonus gets only armies the closer ones cannot use; bonuses as close as each other go by the
//     income per army of every bonus their capture completes (#438: each bonus whose missing members
//     are all among its own, net values summed, over the score's cost; a "complete together" line
//     names it when another as close competes), then — given `previousBoard` — a bonus advanced last
//     turn (a member captured since), then the score order; the rationale lists the order and says
//     which advanced bonus kept or gave way. Armies to finish count every missing member: a fogged one
//     a static seat left at its #417 price (below); else (#428) at its last sighting on my boards
//     (`options.lastSeen`, unless the fog shows another owner now), else its picking-board size
//     (#201), else — its owner hidden too — the game's neutral size (`settings.neutralArmies`), else at
//     its bonus's costliest visible missing member (counted as free before, the figure jumped when it
//     came into view), named in every "N armies to finish". #439 (plan/two-move.ts): a single-territory bonus of
//     at least TWO_MOVE_MIN_VALUE two moves away through a visible neutral is a two-turn completion
//     (cost: that neutral plus the territory); the neutral in between is a `stage` candidate under
//     `balanced` (net over both costs, ranked as an advance), else taken before the advances.
//     #319 binds (#416, owner 2026-11-22; plan/spread-bind.ts): while #319's opening warning fires, pass-3
//     plain expansion and advances into other bonuses may not spend deploys, or armies on a territory beside the
//     nearest bonus's missing members, until that bonus's reachable steps are funded. Holds keep their places.
//     The nearest bonus is the one the warning names; its reachable steps are its missing members that are
//     capture targets beside a territory of mine; funded = captured by this plan, after which the rest flows
//     as before (a step refused for another reason keeps the bind for the turn: the leftover saves toward it).
//     A stack beside two bonuses' missing members is the nearest bonus's. Bound: other bonuses' advances (pass
//     2, the `balanced` advance slots, #439's stage), pass 3 and rule 5b; never the bonus's own members, a
//     focused bonus, completions, holds, breaks, counters, the 1v1 race, strikes, rule 4e, 4g or 4h. What is
//     bound may still attack with the armies on my other territories. A "#319 binds the deploys" line says so.
//     #593 (plan/dead-advance.ts): no expansion capture (`tryExpand`: pass 2, the `balanced` advance slots,
//     pass 3, #439's stage, rule 5b) advances only bonuses whose other member I hold this plan concedes,
//     unless it completes one, is focused, is no-loss (#426), is land a static seat left, is a step of a bonus
//     this turn's captures could complete, breaks the bonus for the foe attacking a conceded member (owner,
//     2026-11-27: his own member, or the one he would still lack), or every attack on it leaves a conceded border with no deploy; its
//     armies stay for the next candidate, with a "(#593)" line. A concession made after the capture, or a
//     completable bonus the plan leaves incomplete, is caught on the finished plan: planTurn plans again with
//     those bonuses carried (`PlanInput.deadAdvance`, `planAlive`, at most DEAD_PASSES times). Rule 4e's
//     never-stand-still fallback is not bound.
//  3b. One surplus per territory (#121). A border that holds at the start of the turn (its armies
//     beat its visible threat, rule 1) and is not conceded keeps what holds it, as my commander's
//     territory does (rule 1k): a capture from it spends only its armies above that, plus deploys
//     (a rationale line names those that keep it holding), so it never ends the turn takeable
//     after starting safe. The threat counts its captured neighbours as gone. A target no source
//     affords on its surplus may still fall to a combined capture (rule 3a), whose softeners and
//     finisher keep what holds a safe border too; in rule 4e a step
//     that fails only because of a keep is reported as the hold it would leave short.
//  5. Deploys cover only the shortfall of a chosen capture; leftover income never
//     goes to a conceded border. #265: first (after #121's hold after all, when that runs, unless I
//     am known to move first), each
//     weak member of a bonus this turn completes (rule 3a's #265) is brought to its hold — a
//     source of an order too (its size is fixed), except under No-Split, where the deploy would
//     leave with it — most protected value first, when the leftover covers it whole ("it is a
//     member of bonus …, completed this turn, and faces the ~N threat"), before the worse-order
//     holds, the strike stack and any comfort margin. #215: armies withdrawn into a border (rule 1b) land by my own
//     order, after the opponent's first attack when it moves first (and, when I am known to move
//     first, every one but the withdrawal in my first slot: `firstSlotOf`), so the
//     leftover makes each open border that falls without them hold on its own ("so it holds
//     whoever moves first", most protected value first, only when it can afford the whole hold —
//     #215 review: then its own orders have not run either, so the armies it sends out still
//     stand and only the withdrawal less those is left out (`lateNet`), and it never spends what
//     another open border needs to hold whoever moves first: moving first, only my first order
//     lands before the opponent's first, so a border another withdrawal goes into needs its
//     worse-order hold either way, kept back from the one my first order goes into (two such
//     borders go most at stake first, neither reserving for the other);
//     after #121's hold after all below, when that runs: a conceded border falls whoever moves
//     first, this one only if the opponent does — except when I am known to move first, where this
//     step and the completed members' run first and the revival after them: a border another
//     withdrawal goes into then falls whoever moves first too),
//     and a border's keep (`keepFor`: what a capture, a top-up or rule 4e's fallback may not spend)
//     leaves them out too; a border that still holds only with them gets a warning ("holds only
//     if I move first", with the deploy that would hold it either way). #215 review: "known to move
//     first" means `movesFirst` from the user (`movesFirstUnverified` unset: the award of picks'
//     first mover is the wiki's rule, and holds treat it as unknown, the warning naming it) and no
//     opponent that may hold Order Priority (`opponentsMayHoldOrderPriority`, named likewise); and
//     idle armies rule 6 transfers in never count toward a hold — a border that holds only with
//     them gets the same warning, naming the one transfer that must be my first order (moving
//     first, only that one lands before the opponent's first; when I am known to move first, the
//     warning is "holds only if my first order is …"). The warning names why the leftover made no
//     deploy there (too little left, Local Deployment, No-Split sending the stack with its order)
//     only when that was the reason. #440: before the margins below, the territory with the most
//     protected value that carries a single-territory bonus of at least DETERRENT_MIN_VALUE
//     (DETERRENT_VALUE_RATIO × the borders' most, an opponent within two steps) gets a deterrent guard: taking it needs more than
//     COMFORT_MARGIN × that opponent's deploy (plan/leftover.ts `deterrentGuard`). Then it goes to the held
//     border with the highest protected value still short of COMFORT_MARGIN × its threat (counting
//     armies withdrawn into it) — but first (#121), when it would go to such margins (no strike stack;
//     #215 review: judged before the worse-order deploys above, and run before them unless I am
//     known to move first), a conceded border the leftover can make hold is held after all, from what is left once
//     every held border that would fall as it stands has its hold (best worth per army; its
//     withdrawal taken back unless the territory it went to needs it to hold — #215 review: unless
//     I am known to move first, it may still be taken back when the leftover also pays what holds
//     that territory without it, which the worse-order step would spend anyway; never one that
//     attacks out or whose garrison already stays); with two or more such borders, each is first brought to that
//     margin in the same order (#121: two symmetric borders at an exact hold ended as 16 and 7),
//     the rest to the first — #218: unless the step it would save toward (below) has its source on
//     an open border of equal defensive value (the same player's threat, the same size, from the
//     same enemy territories, protecting as much, in the same bonuses): then every short border
//     first gets its margin (a lone one too), and the rest goes to that source, saving toward the
//     step; a margin itself stays on its border. #268: otherwise, once every short border has its
//     margin (a lone short border gets its own first), the rest is spread over the open borders
//     facing that border's opponent alone (its threat that player's, no other opponent's stack
//     beside it; not an attack's source, no order under No-Split; one protecting nothing only when
//     the first protects nothing too), an army at a time to the one that breaks at the smallest
//     deploy (its armies' take less the stacks beside it), ties to the most at stake: the smallest
//     deploy that breaks any of them is as large as it can be, the estimate being only a floor
//     ("Spread the leftover N over the borders facing player P (#268) …", its "~D" the threat
//     arithmetic before any move, which #275's headroom table — the whole turn carried out — may
//     not match, and the line says so; Local Deployment's pools
//     respected, no Bomb split, since it already makes several stacks). With fewer than two such
//     borders, when the first is my commander's or an attack's source, or when every army would go
//     to the first anyway, the rest goes to the first as before — else (#125) it saves toward a capture this turn cannot afford:
//     rule 4e's top-ranked step when it stood still for want of armies, else (rule 4f committing)
//     the closest bonus's cheapest missing member in reach when this turn made no capture into
//     that bonus, and only when its armies free plus what may still be deployed there fall short
//     of it, or (#218 comment, any goal) of it and what holds that source's border once it is
//     taken (armies withdrawn into it counted only when I am known to move first and they are my
//     first order: "which this turn
//     cannot afford and still hold S against the ~T threat") — a step refused for another reason
//     — R3, rule 4c or 4d — is no reason to save; it
//     goes to my territory beside that member with the most armies free (open, not a softener, no
//     order under No-Split; "save toward …, the next step of bonus …") — else the
//     source of the top expansion (a capture's finisher; it then makes no transfer) — #218: but
//     with no enemy territory in view (no front to go to), when that source's attacks land for
//     sure and it lies more than CENTRE_SLACK hops farther from my farthest border than the
//     territory central to what I hold (open, issuing no order; my largest connected holding,
//     then the fewest hops through my land to its farthest border, then the least sum, then id),
//     the leftover stays on that centre ("no front to go to: it stays central …"; rule 6 moves
//     the armies already there, never the leftover); #288: when that source faces no threat, holds
//     no commander of mine and has nothing left to attack once this turn's captures land (every
//     neighbour mine or captured), the leftover goes with its attacks on neutrals whose targets have
//     a step onward (most steps onward first; not under No-Split, not a combined capture: "and send
//     it with the attack on …"): each attack first gets what the next step from its target (its
//     cheapest visible neutral onward) needs beyond the armies that land movable, when the leftover
//     covers that whole; the rest is offered to another capture this turn (a neutral beside another
//     open territory of mine that issues no order, holds no commander and attacks no player, short
//     of its cost by no more than the rest: "for another capture this turn"), which rule 5b takes or
//     planPass sends back with the attacks (`revert`); what is left rides them in equal shares — else the
//     border with the most fogged neighbours, else my biggest stack.
//     #303 (plan/leftover.ts `flatSave`): when my income is flat (`PlanInput.incomeHistory` → `PlanCtx.incomeTrend`,
//     #312's rule: the last FLAT_TURNS + 1 turns consecutive and within FLAT_TOLERANCE of the first) and the step
//     the leftover would save toward is in a positive bonus whose every member not mine is a visible neutral or
//     held by an opponent earning less than I do, the leftover saves toward it before any comfort margin: the
//     holds keep their exact armies, and the idle stacks stage toward the step rather than the front (rule 6).
//     Only where the leftover can land on the step's source (Local Deployment); otherwise unchanged. The plan
//     reports `incomeTrend` (the last five turns, a least-squares slope, `flat`).
//     #953 (owner request 2026-12-06, plan/sure-leftover.ts): once the holds above are paid (the revival, #265's
//     completed members, #215's worse-order holds, the borders short before the strike stack), and with the comfortable
//     margins of my commander's territory, my held bonuses' borders and rule 1c's kept members kept back, the leftover
//     first pays for neutral captures that win with chance 1 at the planner's sizing — bonus progress first (a bonus
//     worth more than 0 I do not hold in full), then the cheapest, then id; never a member of a bonus worth less than 0
//     nor one lowering income; pass 3's eligibility and economy, or a cheap step into a positive bonus (losing at most
//     PLAIN_EXPANSION_LOSS) — each through pass 3's capture (R3, rule 4d, #593, T1, #319's bind), never from my
//     commander's territory or the one it walks from, a held bonus's or untrusted gate's border, a kept member, or the
//     strike stack. A conceded border no spend makes hold (what stays, the whole leftover and the idle armies beside it
//     still fall) attacks out to them, funded from the leftover (the deploy leaves with the attack): "a sure capture
//     the leftover pays for … (#953)". `experiments: ['legacy-leftover']` turns it off.
//  5b. A neutral the leftover pays for (#218; live: a capture ruled out because its source "stays
//     to hold its border", then the leftover put 8 on that source as its comfortable margin, and
//     nothing took the 1-army neutral beside it). After the leftover, the strike stack's orders and
//     the lead strikes, a territory of mine the leftover reached (not conceded, not my commander's,
//     not the strike stack nor the step's source it saves on, attacking no player's territory: the
//     #226 margin sizes those; never under No-Split or `complete-bonus`) takes a neutral beside it
//     from what stands above its hold, by pass 3's order, eligibility and economy test (#125),
//     sized as any capture (the target's cost, R3 and rule 4d through pass 3's capture, which
//     deploys nothing: the leftover is spent). What it keeps: the hold against the threat beside
//     it as if this turn's attacks on players there failed, without armies withdrawn into it
//     unless I am known to move first and they are my first order (#215, as `keepFor`); what holds it against two opponents
//     attacking together when it holds that now (#128); and at least its two-step keep (#172), an
//     exit's cover (#179), the leftover kept central (#218) and a Local Deployment pool's armies
//     (#103). The attack's line gives the arithmetic ("the leftover pays for (#218): of the N on
//     S …, the C sent leave L, above the H that hold it …"); a capture removes rule 4e's
//     stand-still warning, and a refused try leaves no line.
//  6. Idle armies on interior territories transfer one step toward the front,
//     When no front and no territory not mine is reachable without crossing a border the plan concedes (the
//     last neutral taken, the enemy past those borders; owner 2026-11-22, golden s246), an idle interior stack
//     walks up behind the conceded borders on the way to the enemy — never into one, never into a territory an
//     attack leaves from this turn or one beside a rival at the start of the turn — and waits beside them (#367).
//     only into territories held at the start of the turn and never into, or
//     measured through, a conceded border
//     (unless `idleTransfers` is off: the planner's own switch, not war.app's AllowTransferOnly,
//     which toggles the per-order Transfer Only mode, #257). First (#257), an idle interior stack
//     (no enemy beside it, not my commander's) moves into a conceded border beside it when that
//     transfer plus what the plan leaves there (its deploys included) makes the border hold against
//     the threat it was conceded on: the border is then held, not conceded ("Hold X after all (not
//     conceded): transfer N idle armies from Y into it …"), the conceded border the plan attacks
//     from first, then worth per army needed. It sends what makes it hold (No-Split: the whole
//     stack), so one stack may hold several; never into a border a withdrawal leaves. Live, 10
//     idle armies walked to a territory beside empty neutrals while the conceded border the plan
//     attacked from, just as near, would have held with them. The front is the territories a visible
//     enemy holds. When no revival applies and the front is reached only through a conceded border
//     the plan attacks an enemy from (#260; #272: or strictly sooner through it than any other way —
//     live, the other way ran through a neutral captured this turn, one step longer, and the stack
//     went there), an idle stack still steps toward it, into that border,
//     when the nearest territory not mine is no nearer ("… is reached only (or soonest) through a border
//     the plan concedes …; they are lost with it if it falls"); never into another conceded border or one a
//     withdrawal leaves. Live, 10 idle armies walked to an empty neutral edge while the border the
//     plan attacked from missed holding by one; the stress test preferred them there. Only an
//     interior stack steps so: never one beside a visible enemy at the start of the turn, interior
//     only once a strike lands (its armies stay for that strike's #226 margin, sized after rule 6;
//     in the golden corpus a first strike's fell from 26 to 6 before this was kept). When the steps
//     into a conceded border make it hold together (two stacks, each too small for #257 alone), it is
//     held after all, as #257 says ("Hold X after all (not conceded): the N idle armies transferred
//     into it from Y, Z make it hold together …"), never left reported conceded. Only a stack
//     no enemy can be reached from heads for the nearest territory
//     not mine (neutral or fog; never a teammate's, PLAN-TEAMS C3) instead (#121: idle armies walked toward a worthless neutral
//     while the enemy front was short, and a stack beside one never moved). Heading for an enemy
//     front (not by a #260 step, not to a neutral edge), a step must also bring the stack strictly
//     nearer the enemy front measured through every territory held, conceded borders included (#367):
//     a conceded border falls to the stack beside it and the front is then right there, so a stack
//     behind one waits ("Keep the N idle armies on X: the enemy front nearest them, Y, lies past Z, a
//     border the plan concedes (#367) …"). Measured only around it, the front jumped to a farther
//     one; live, a 649 stack walked away from a conceded border and straight back the next turn, once
//     it had fallen. Judged on the one board, no memory of last turn. This turn's
//     captures count as mine only when they land for sure — a neutral, or an attack on a player
//     sized for its owner's whole deploy (rule 1e, 1s, or rule 3's #120 sizing): an exact-sized attack on a player fails
//     if the owner reinforces, and the garrison beside it is not idle. Even a sure one may fail
//     (#128): a territory interior only once an attack on a player beside it lands keeps what
//     holds it against the threat there as the board stands (its neighbours' owners' stacks and
//     deploy) and transfers only the rest. A leftover deploy (rule 5)
//     to a border short of its margin is never transferred away.
//     Two steps away (#172): a territory interior now can be a border next turn when an enemy
//     stack takes the territory in between this turn — the look-ahead warapp_check_plan reports
//     as `exposedNextTurn`, one computation (`twoStepReaches`, lookahead.ts). Wherever armies leave
//     a territory of mine that protects something — a member of a bonus I hold in full, or my
//     commander's — it keeps what it needs against the strongest such reach: these transfers,
//     staging, an attack from it (rule 3b's keep, softeners included) and rule 3's top-ups. Never
//     added to a one-step hold or the hold above (the larger binds), never against a reach whose
//     stack or territory in between this plan takes — by any order, a later one included: when a
//     two-step hold binds, the plan is made again with those reaches cut (the captures of the plan
//     and of one whose attacks ignore the hold, narrowed to those the re-made plan still takes,
//     at most TWO_STEP_PASSES times; else the plan that cuts nothing) — nor through a territory of
//     mine the plan holds (its own hold covers that): one the plan ends keeping (not conceded)
//     with enough on it after the final orders to hold its border. That is judged against how the
//     plan ends, never mid-way (triage concedes a border this turn's captures then keep, rule 1c):
//     a plan that decided a territory otherwise than it ends is made again with the end's answer,
//     at most VIA_PASSES times, else with no territory in between counted held — one answer every
//     order shares, so no "kept N" is stated and then transferred away. And never when even what
//     is there now and what next turn can deploy there (the whole income; under Local Deployment
//     its bonuses' pools and the free rest) could not make it hold (keeping them home saves
//     nothing). What it needs
//     is measured as a one-step hold is (holdArmies: under luck or weighted-random rounding, it
//     falls at most HOLD_FALL_CHANCE of the time), never below check_plan's luck-free `needs`. A
//     territory protecting nothing is not held so: its armies serve the front. The rationale says
//     "Hold X against a stack two steps away (kept N on X: player P can reach it next turn from Y
//     via Z …)" once, at the end, with the stay the plan ends on (an order that keeps it names it
//     without numbers); kept short of what it needs (next turn's deploy makes up the rest), it
//     adds "bring K more next turn". When the one-step hold (or #128's) already needs at least as
//     much, the line claims no "kept N" (#192): it says "already held against the adjacent stack
//     (~T; it needs M to hold)" and what the two-step reach needs.
//     Under No-Split a transfer that must keep some (this hold, or #128's) is not made: it would
//     send the whole stack.
//     Staging (#125): when the leftover saved toward a step (rule 5), idle armies on my other
//     territories facing no visible enemy (a border beside neutrals included; never one that
//     attacks, a conceded border, my commander's, or one beside the step itself) walk one step
//     toward its source first, when it is no farther than the enemy front ("Move N from … to …:
//     stages toward …"): live, a stack two steps from the one neutral its bonus lacked stood
//     still for five turns. A transfer between the same two territories is planned once: a later
//     one is added to it.
//  7r. Reports (#167; every goal, around rule 7). Exchange: every attack on a
//     player's territory is judged by `classifyExchange` (src/analysis/exchange.ts) — kills, losses
//     and capture against its defenders now, plus its owner's estimated deploy there, plus its whole
//     income, labelled certain first strike / favourable exchange / strike last / stand — in
//     `exchanges` and one rationale line. Cover odds: against a player facing two or more of my kept
//     borders, those holding against its stacks alone but not with its whole deploy on them are a
//     gamble on where that one deploy lands; a rationale line names them and the chance each (and
//     all) hold if it picks at random. A deploy can be split: those whose shortfall it funds
//     together with another's are no gamble — the line says how many (k) the split takes at once and
//     gives each 0% when there are k of them or fewer; with m > k (#201), it picks k of the m, so
//     each holds with (m − k) ÷ m and all of them with 0%. Left alone: every visible enemy territory next to mine that no
//     order attacks is named in one line, "Not attacking … next to mine", with its first reason: a
//     special unit, the offence report's reason (a second front, unaffordable, a trade below even), a
//     capture lowering income, its size against the most a neighbour can spare, a lead strike's sure
//     size against what a neighbour can spare for it (#203: and why its bonus's step failed when
//     that pass tried it — the source it tried, what that source could spare and what of the deploy
//     could still reach it then; or R3, a trade below even, rule 4d's frontier budget), or that it
//     is no target of the plan's (rule 2;
//     under another goal, naming the player's territories other rules do attack). The first
//     NOT_ATTACKING_REASONS (by id) get a reason, the rest are named.
//     Retaliation (#201; an FFA with two or more opponents): a capture that breaks a positive bonus
//     a player held in full, while that player keeps a visible territory or one beside the fog, is a
//     warning ("Breaking player … without eliminating it invites retaliation"): what it has left is
//     likeliest aimed at whoever broke it. In a 1v1 it attacks me anyway, so no warning there.
//     Wastelands (#167, `settings.wastelands`): a fogged missing member of a bonus is costed at the
//     neutral size or costliest visible missing member (#428) plus the expected surcharge of being a wasteland
//     (ceil(count ÷ the map's territories × (a wasteland's capture cost − that))), with a rationale line.
//     #201: given `options.rememberedNeutrals` (the picking board's neutrals, which warapp_plan_picks
//     and warapp_submit_picks' preview keep per game), a fogged missing member the picking board showed
//     as a neutral (and whose owner the fog does not show as a player now) is costed at that size
//     instead, never attacked, with a rationale line ("… fogged now, was a neutral of N on the picking
//     board (#201)"). #417: a fogged member a static seat left (`BoardCtx.vacated`: shown owner-only as
//     its, or fogged now and the seat's when last seen — `foggedLastSeen`, the newest earlier board that
//     showed it, else `previousBoard`) is costed at VACATED_FOG_ARMIES (2) defenders, never above the costliest member in view (its border stack says nothing about the
//     land behind it), with a "… was player N's (out, no AI) … (#417)" line; it raises no other fogged
//     member's figure and gets no wasteland surcharge.
//  7. Move order (#127; every goal, last). Orders zigzag — the first mover's 1st, the other's
//     1st and 2nd, the first mover's 2nd and 3rd, … — so `moves` is scheduled
//     (`scheduleMoves`, src/analysis/schedule.ts), earliest first: the one order Order Priority
//     protects (the strike, when rule 1s advised the card for it; else the move out of a conceded
//     border carrying the most armies, which is my first order whether or not the card is
//     advised — and if a move it depends on must run before it, that move is my first order
//     instead, and the card is judged for it); withdrawals, attacks
//     out of a conceded border and transfers into a territory facing a visible enemy at the start
//     of the turn; attacks on a player sized for its owner's whole deploy (rules 1e, 1s, 3's #120
//     sizing) and neutral captures another player can reach whose survivors (sent less the
//     defenders' kills) need more to take than its own capture of that neutral (its capture
//     cost, at most its stacks next to it plus its deploy: a 2-neutral taken with 4 leaves 3,
//     which need 5; with 3 it leaves 2, which 3 retake); filler
//     (uncontested neutral captures, interior transfers); last, attacks into a player's stack
//     not sized for its deploy (a defender kills 70% per army, an attacker 60%: attacking second
//     fights its survivors — 24 against 28 loses attacking first and wins attacking second) and
//     contested neutrals whose survivors would fall (taken last, they meet what is left there).
//     Within a slot, early moves go largest first (one grouped early transfer beats several
//     small ones); other ties keep decision order. Dependencies hold: attacks on one target keep their order
//     (softeners before the finisher), a move out of a territory stays after any earlier move
//     into it, and a transfer into a territory captured this turn after the capture. A rationale
//     line "Move order (#127): …" names the protected order and each move put last, and why.
//     With one opponent in view, a line "Move position (#127): …" gives each move put last its
//     place in the zigzag (`opponentOrdersBefore`: moving first, my k-th order runs after
//     2·floor(k/2) of the opponent's; moving second, after 2·ceil(k/2) − 1; both when the order is
//     not known, first when Order Priority is advised) and, against the opponent's territories in
//     view with armies to move (one order each, at least), the index from which it runs after
//     them all (`indexAfterAll`) and how many more orders above it that takes. It adds no fillers.
//     Deploys are listed next to a visible enemy first, in the back after (ascending id within
//     each): they interleave too, and their order shows the opponent my income and the move order.
//     Order Priority (`cardAdvice`) moves only my FIRST order ahead of the opponent's first: for a
//     move out of a conceded border it is advised only when I hold one (`holdsOrderPriority`), I
//     am not known to move first (`movesFirst`), and that order carries at least
//     ORDER_PRIORITY_MIN_ARMIES; its warning then says so, and the other such moves' warnings say
//     they are listed early but may come too late. Under `movesFirst` the strike's card advice is
//     dropped too, unless `opponentsMayHoldOrderPriority` (two cards cancel, so mine keeps it
//     first; #179). The strike that eliminates a finished-off player (#179: the attack on its
//     largest stack, by armies plus special units) is my first order after a commander strike, and
//     Order Priority is advised for it on the same terms (no minimum armies). With no finish-off and
//     no strike the threat to my commander advised the card for, a commander strike (rule 1s) that
//     eliminates a player is that first order instead, on the same terms: its commander could
//     walk away before it lands. When a combined
//     capture (rule 3a) takes that stack, its first attack only wears it down: no card is advised
//     for it, and a warning says the card cannot secure the kill. Finishing a player off (rule 1e)
//     assumes my attacks land before its own orders: unless `movesFirst`, a warning says it can move between its territories or take my
//     borders next to it that its stacks plus the deploy that can reach them can take (named), and
//     survive. Rule 1e's cover (#179) holds those borders when it can afford to, so the warning then
//     names none; it names those left exposed when the cover was unaffordable.
//  T. Truces (B2, docs/PLAN-TEAMS.md section 8; `relations`, resolved by warapp_plan_turn from the
//     agreement ledger). Honoured only in a free-for-all (with teams or two players: ignored, with a
//     warning — all but T1, which holds wherever the agreement binds: never a surprise break, and
//     warapp_submit_turn refuses the order in any format), with a foe, while `active` or in `notice`
//     before its `endsTurn`. Absent or empty,
//     no rule here runs and the plan is byte-identical to one made without them.
//       T1. A covered territory of the partner is never a target: not in the targets, tryCapture,
//           the commander strikes, the strike stack, the lead strikes, the guard-off breaks or rule
//           4e's enemy fallback; its "Not attacking" line says the truce covers it.
//       T2. A covered border of mine facing only the partner is sized for the partner's stacks
//           next to it attacking with no deploy and no trend (`forceAt`; separate attacks still
//           count; its Multi-Attack chains from the armies standing).
//       T3. Never relaxed: my commander's territory, a border protecting more than
//           TRUCE_RELAX_VALUE (0.25) × my income, and every border while the trust is `watch`.
//       T4. The partner is no front: rule 0p.2 counts the opponents less the partners still playing
//           (`partnerFronts`: on the player list and `Playing`, else in sight), and rule 6's
//           idle armies never head for a covered territory — while a territory beside one keeps what
//           holds it there (T2's truce hold, or T3's full one).
//       T5. A border cap: what my orders leave on a covered border territory is at most the cap.
//           No fill move overfills it (`capRoom`): rule 1b withdraws only where the whole
//           withdrawal fits (else to another neighbour, or a warning that a truce caps them), and
//           #125's staging and rule 6 send at most the room left and never back along a transfer
//           planned this turn (`capStepRoom`). After rule 6, any excess still there: this turn's
//           deploys land one step behind, then a transfer of mine into it carries fewer (its own
//           line retold), then the armies standing move back (toward a foe's territory no truce
//           covers, else any open territory), said so when it already stood above the cap; what
//           cannot go is a warning — naming this plan's own deploy when that is what exceeds it
//           (deploy less there, or give notice and ask the owner first: never a silent break), or
//           Local Deployment's room on the step. A capped border that also faces another
//           opponent is no "toward another front": when what the cap leaves no longer holds it
//           against that opponent (and it held before), a warning names the opponent and the hold;
//           so does one where my commander stands, when the cap leaves it short of T3's full hold
//           against the partner.
//           The report never calls a T2-relaxed border sized for (or a gamble on) the partner's
//           deploy: #69's line, #167's cover odds, #201's gamble and #118's best response leave it
//           out (`relaxedFor`).
//       T6. What a break would cost (`lossIfBroken`, after the orders are final; plan/relations.ts
//           `truceBreakLosses`): per binding, unenforced truce, the partner's whole deploy estimate on
//           any territory of its in view beside a covered territory of mine (covered or not: T2
//           relaxes against every stack there) and an attack on it with everything there (its commander too), carried out against this plan's deploys and
//           moves on the turn simulator (turn-sim.ts; both move orders unless the first mover is known
//           and verified; no other player moves). The costliest pair is reported — my commander, then
//           the income lost, the territories, the armies — with a rationale line; `null` when none
//           exists. It changes no order: the plan is what it was, and only reports what it risks.
//       T7. Never a surprise break: a notice binds until `endsTurn`, then the partner is an
//           ordinary opponent; the plan's `advice` says `give-notice` when the trust turned `watch`
//           for the endgame or for outgrowing (not when I already gave notice).
//       T8. Broken by them (`state: 'broken'`): an ordinary opponent at once; a warning names the
//           term, the turn and the evidence, and says to record `broken-by-them` with
//           warapp_record_agreement before submitting (warapp_submit_turn reads only the ledger).
//       T9. Enforced (a Diplomacy card the decoder is sure of): that player is no foe this turn
//           (`foe`), so its threat is 0 and no attack on any of its territories is planned. A card
//           gone by next turn leaves its player a foe for next turn's reasoning (`lookAheadFoes`): the
//           two-step hold (#172), the frontier (rule 4d) and R3's defensibility (G2, `nextTurnAt`).
//     The plan's `relations` reports each truce: its state, whether it binds, the trust and its
//     flags, the borders relaxed and kept full (and why), the armies the relaxed holds free (per
//     border, what its full hold needs beyond the armies there less what the truce hold needs —
//     only where the full hold would have been funded: not on a border this plan concedes, nor one
//     whose full hold rule 1a would refuse; capped at what the plan's orders really leave short of
//     the full hold, so armies that end there anyway are not freed; at most my income), the armies
//     the cap moved and what
//     a break would cost (T6). A plan holding no territory still reports each truce given.
// Local Deployment (`localDeployments`): a held bonus's value is a pool deployable
// only on that bonus's territories (a superbonus's on all of its territories, beside
// its member bonuses' pools); the rest of the income (base, per-territory, card
// armies) may go anywhere. Every affordability check above uses the armies
// deployable at that territory; leftover bonus pools are still deployed inside their
// bonus, on its most threatened member: a border next to an enemy always before an
// interior member (#103), then not withdrawn from, then most threatened, then id. A
// pool deployed on a border is never moved out the same turn. A rationale line names
// each pool. Off (the default), plans are unchanged.
// No-Split (`noSplit`): a territory issues at most one order (attack or transfer)
// this turn, and the order sends its whole stack (#124; the wiki, and a live turn with the
// guard off that left every source at 0): every army there, this turn's deploys included,
// less the guard (whether the guard stays behind under No-Split is unverified; a warning says
// so). Orders are planned in decision order, so a territory's first order is its best by the
// scoring above; any later attack, withdrawal or transfer from it is not planned (a warning
// names it), and another source may take that target instead. Nothing is kept back on a
// source (no keep for a hold, rule 1e's or rule 1k's): a territory that must hold issues no
// order — one that protects something (a bonus, income, my commander), is not conceded, and
// would fall to the visible threat left once this turn's captures land with only the guard
// (and armies withdrawn into it) on it; the target counts as gone only when the whole stack
// takes it even if its owner deploys there first (a warning names the attack not planned).
// Combined captures (rule 3a) use only sources with no order yet that need not hold, a
// softener only when its whole stack leaves the last defender alive; each still issues one.
// A deploy that reaches a source after its order was planned (the leftover, a pool) leaves
// with it, a rationale line says so; the leftover never goes to a softener, nor a hold top-up
// to a territory with an order. The strike stack (rule 0p.3c) attacks one target with the
// whole stack, only when it need not hold; its one order goes to the strike before a small
// expansion (an attack on a neutral that completes no bonus this turn: taken back, its armies
// rejoin the stack). Efficient sizes (S2) do not apply. Off (the default), plans are unchanged.
// Bomb (#163; `opponentsMayHoldBomb`: the card clock's fastest turn lets an opponent hold one by
// now; whether hands are hidden is not checked, since the plan never sees an opponent's hand). A bomb halves one territory of mine next to the bomber after the deploys and before any
// move (my stack keeps the smaller half; a commander is unharmed), so every threat to my territory
// (rule 1's `forceAt`) becomes the attack that twice the armies just hold against: every hold, near
// miss, keep and comfort margin sized against that threat is sized as if halved first (one bomb,
// but it may land on any border, so each is sized for it, as each is for the whole deploy), and so
// is #179's cover of a finished-off player's exits (`bombSized`). Not
// bomb-adjusted: #172's two-step holds (`twoStepHold`) and #118's floor tier (`floorOf`, against
// the armies already next to a border). The threat warning names the
// bombed take. And the leftover deploy (rule 5), when it goes to a border facing an enemy, gives
// half to a second open border facing an enemy (the same opponent first, then the bigger stack,
// then id): one bomb halves only one of two stacks. Not a strike, saving or expansion stack: each
// concentrates for one attack, which a split would halve for certain. Off (the default), plans are unchanged.
// Guard off (#165; `oneArmyStandsGuard: false`, not under No-Split): every army may move, but an
// empty territory falls to any single army, so each territory of mine next to a visible enemy at the
// start of the turn keeps one army all the same (never my commander's: it is not empty; a rationale
// line names them) — every pass, withdrawals from a conceded border included, counts it as staying.
// And after the holds, before any other capture (every goal), an enemy territory next to mine at 0
// armies (no special unit) whose owner holds a positive bonus it is in is attacked with one army —
// it breaks the bonus — from the neighbour with the most to spare beyond what holds it once the
// target falls, else one deployed on a neighbour not conceded; never one lowering income. Sized for
// the board as it stands: if the owner deploys there first, the one army is lost. #276: an enemy
// stack advancing two steps loses nothing per step either — the two-step look-ahead (#172,
// `twoStepReaches`) moves every army each step, so its holds count the stack whole. #276
// (plan/guard-off.ts; none with the guard on or under No-Split): (1) a second line — an interior
// member of a held bonus within two moves of an enemy stack of at least SECOND_LINE_STACK_INCOMES ×
// my income keeps `garrisonSize` (what one army cannot take) through `guardAt`, its shortfall deployed
// before the leftover (`fillSecondLine`); (2) a raid one step deeper — an empty territory beside me
// taken when the empty enemy territory behind it breaks its owner's bonus (no Multi-Attack chain:
// the far one is the one-army break next turn); (3) a free retake — an enemy territory beside me at
// 0 that `previousBoard` showed mine, taken back. (2) and (3) run right after the one-army breaks,
// from spare armies, else topped up with a deploy; on a player's territory each is sized for its
// owner's deploy there (#120; the raid one army more, to go on), and goes at its bare size
// (RAID_ARMIES, or 1) with #120's "assumes" warning only when nothing covers that.
// Special units: a commander fights as COMMANDER_STRENGTH (7) armies, attacking and
// defending, and takes no partial damage (armies die first; it falls to 7 damage left
// over), so a stack of d armies plus a commander defends exactly as d + 7: every capture
// cost, worst case, survivor count and hold above counts it, and an enemy commander next
// to my border adds 7 to that player's threat. A target with a special unit is never a
// combined capture. Bosses and custom units are not counted (the board carries no strength for
// them): #128, a territory holding one is never attacked (a warning says so), and an enemy one
// next to me is named as left out of the threat.
// Kill rates: every combat computation above (capture cost, threats and holds,
// survivors, R3's frontier, R4's kills) uses the game's offensive/defensive kill
// rates; only when the settings carry none does it assume 60/70, with a warning.
// Every combination of these rules is planned and then checked by
// warapp_submit_turn's validator (`validateTurn`) in the lessons suite: the planner
// never proposes a turn the validator refuses.
// Accounting: a territory's outgoing armies never exceed its armies after deploy
// minus the guard. Armies never move twice and captured armies never attack, so
// the plan is valid with or without multi-attack.

import { analyzeBonus, bonusTerritories } from './bonuses.js';
import {
  guaranteedKills,
  nextBreakpoint,
  straightKills,
} from './combat.js';
import { neighborsOf } from './graph.js';
import { ownerShown } from './plan/observe.js';
import { OPENING_GUARD } from './planner-settings.js';
import { forecastBorder, mainFront, type FrontStack } from './exchange.js';
import { byNum, pct } from './plan/util.js';
import { SIEGE_BREAK_WEIGHT } from './plan/siege.js';
import { ONE_SHORT_WEIGHT, partialDeploy, type FoggedBreak } from './plan/fogged-break.js';
import { ALL_IN_VALUE_TURNS, bonusVerdicts, DROP_TURNS, judgeAttempts, type AllInTry, type BonusPushEntry } from './plan/bonus-attempts.js';
import { planJabs } from './plan/jabs.js';
import {
  BREAK_WEIGHT,
  MIN_EXPANSION_SHARE,
  PLAIN_EXPANSION_LOSS,
  type PlanInput,
  SECOND_FRONT_LEAD,
  SECOND_FRONT_SIMILAR,
  type TurnPlan,
  type TwoStepPass,
  type TwoStepShared,
  captureCost,
  visibleState,
} from './plan/shared.js';
import { emptyPlan, noteEstimates, planContext } from './plan/estimates.js';
import { neutralizeSeats, seatTerritories, staticSeats } from './static-seats.js';
import { deployBook } from './plan/orders.js';
import { holdsPhase, priorOnlyHold, type Threatened, type Unit } from './plan/holds.js';
import { threatsPhase } from './plan/threats.js';
import { targetsPhase, type Breakable } from './plan/targets.js';
import { capturesPhase } from './plan/captures.js';
import { spreadBind } from './plan/spread-bind.js';
import { completedMembers } from './plan/completed.js';
import { chooseStrikeStack, leadStrikes, spendStrikeStack, strikesPhase } from './plan/strike.js';
import { contestedBonuses } from './plan/stockpile.js';
import { warnIdleBesideFree } from './plan/free-capture.js';
import { afterLeftoverCaptures, noLossNeutral, onlyNoLoss, plainEconomy, plainEligible } from './plan/after-leftover.js';
import { deadAdvanceOf } from './plan/dead-advance.js';
import { fundFromSecondSizing } from './plan/second-sizing.js';
import { leftoverDeploy } from './plan/leftover.js';
import { sureLeftoverCaptures, sureLeftoverOn } from './plan/sure-leftover.js';
import { fillSecondLine, guardOffRaids } from './plan/guard-off.js';
import { neverStandStill } from './plan/stand-still.js';
import { stageTwoMove, twoMoveStages } from './plan/two-move.js';
import { addEmptyEnemyTargets, dropEmptyEnemyTargets, foggedLastSeen, plainOrderCosts, raceLine, raceTargets, tryEmptyEnemy, withoutTransit } from './plan/vacated.js';
import { exposedPlain, exposedSkip, freeSkipped, freeSkipsOf, keepRide, RIDE_PLAIN } from './plan/exposed.js';
import { THIN_PASSES, thinLine, thinReadOf, thinSizing, thinStrikesOn } from './plan/thin-strikes.js';
import { spendUnderCap } from './plan/cap-spend.js';
import { attackOutOfConceded } from './plan/conceded-out.js';
import { doomedConcededOut } from './plan/doomed-out.js';
import { captureInsteadOfHold } from './plan/capture-instead.js';
import { transfers } from './plan/transfers.js';
import { scheduleOrders, strikeOrderPriority } from './plan/move-order.js';
import { commanderMoveWarning, placeCommanderMove, reserveCommanderMove } from './plan/commander.js';
import { finishPlan, reportExpected, reportOffence } from './plan/report.js';
import { newPlanState } from './plan/state.js';
import { chooseSureStrikes, heldAtStart, protectedDeploy, restInput, sureStrikesFit, sureStrikesOn, withStrikes, yields } from './plan/sure-strikes.js';
import { teamFocusLine, teamReport } from './plan/team.js';
import { applyBorderCaps, armiesFreed, partnerFronts, reportBreakLosses, reportTruce, trucePass, warnTruceNeutrals } from './plan/relations.js';

export * from './plan/shared.js';
export * from './plan/observe.js';
export * from './plan/deploy-estimates.js';
export { alliesOf, planEnemyEstimates } from './plan/estimates.js';
export { TRUCE_RELAX_VALUE } from './plan/relations.js';
export { HOLDS_BONUS_MIN_VALUE, SPREAD_INCOME_SLACK, SPREAD_LAST_TURN, SPREAD_TERRITORIES } from './plan/targets.js';

/** Passes that refine the cut set (#172) before falling back to the plan that cuts nothing. */
const TWO_STEP_PASSES = 3;
/** Passes that learn which territories in between end held (#172) before none is counted held. */
const VIA_PASSES = 3;

const twoStepPass = (
  shared: TwoStepShared,
  cut: ReadonlySet<number>,
  relaxAttacks: boolean,
  viaHeld: ReadonlyMap<number, boolean> = new Map(),
  viaNever = false,
): TwoStepPass => ({ cut, relaxAttacks, used: false, viaHeld, viaNever, viaSeen: new Map(), viaMixed: false, viaFinal: new Map(), shared });

/**
 * One plan whose "through a territory of mine the plan holds" cut (#172) agrees with how the plan
 * ends: triage can concede a border that this turn's captures make worth keeping (rule 1c), or
 * keep one its stay does not hold, so a decision taken while attacks are sized may not stand at
 * the end. A pass that decided some territory otherwise than it ends is made again with the
 * end's answer (at most VIA_PASSES times), else with none counted held — a decision every order
 * shares, so no rationale states a hold the orders then drop.
 */
function settledPass(
  input: PlanInput,
  shared: TwoStepShared,
  cut: ReadonlySet<number>,
  relaxAttacks: boolean,
): { plan: TurnPlan; used: boolean } {
  let learned = new Map<number, boolean>();
  for (let i = 0; i < VIA_PASSES; i++) {
    const pass = twoStepPass(shared, cut, relaxAttacks, learned);
    const plan = planPass(input, pass);
    if (!pass.viaMixed && [...pass.viaSeen].every(([v, d]) => pass.viaFinal.get(v) === d)) return { plan, used: pass.used };
    learned = new Map([...learned, ...pass.viaFinal]);
  }
  const pass = twoStepPass(shared, cut, relaxAttacks, learned, true);
  return { plan: planPass(input, pass), used: pass.used };
}

/**
 * Plan one turn (see the header). #172: when a two-step hold binds anywhere, the plan is made
 * again with the reaches cut whose stack or territory in between the plan takes, wherever in the
 * plan that order lands: first the captures of the plan as made and of one sized without the
 * hold, then only those the re-made plan still takes, until it takes every territory it cut
 * (a fixed point, so no cut reach is still there); without one, the plan that cuts nothing.
 */
export function planTurn(input: PlanInput): TurnPlan {
  // #270: a player out of the game whose seat no AI plays deploys and attacks nothing: its
  // territories are planned as neutrals (static armies), and it is no opponent anywhere below.
  const seats = staticSeats(input.game?.players, input.game?.endRules, input.me);
  const held = seatTerritories(input.board, seats);
  const plan = dropCompletedSkips(planSure(withoutStaticSeats(input, seats)));
  for (const [p, n] of [...held].sort((a, b) => a[0] - b[0]))
    plan.rationale.push(
      `Player ${p} is out (${seats.get(p)}) and no AI plays its seat: it deploys and attacks nothing, so its ${n} territor${n === 1 ? 'y is' : 'ies are'} planned as neutrals — static armies to take, no hold needed beside them (#270).`,
    );
  return plan;
}

/**
 * Live-play item 6: a skipped completion a later step completed after all (#813's sure strikes add their captures
 * after the report) is no longer reported, and its rationale line goes with it.
 */
function dropCompletedSkips(plan: TurnPlan): TurnPlan {
  const skips = plan.skippedCompletions;
  if (!skips) return plan;
  const done = new Set(plan.expected.bonusesCompleted);
  const gone = skips.filter((e) => done.has(e.bonus));
  if (!gone.length) return plan;
  const prefixes = gone.map((e) => `Skipped completion: bonus ${e.name} (#${e.bonus}) (+${e.value})`);
  plan.rationale = plan.rationale.filter((r) => !prefixes.some((x) => r.startsWith(x)));
  const kept = skips.filter((e) => !done.has(e.bonus));
  if (kept.length) plan.skippedCompletions = kept;
  else delete plan.skippedCompletions;
  return plan;
}

/**
 * #270: the input every pass plans on — {@link planTurn}'s first step: the static seats' territories
 * neutral and the seats no opponent. The same object when the game has no static seat holding land.
 */
export function planningInput(input: PlanInput): PlanInput {
  return withoutStaticSeats(input, staticSeats(input.game?.players, input.game?.endRules, input.me));
}

/** {@link PlanInput} with the static seats' territories neutral and the seats no opponent (#270). */
function withoutStaticSeats(input: PlanInput, seats: ReadonlyMap<number, string>): PlanInput {
  if (!seats.size) return input;
  const opening = input.game?.opening;
  // #281: which neutrals the seats left, so the planner can still tell them from any other.
  const vacated = new Map(input.vacated);
  for (const t of input.board.territories)
    if (t.owner.kind === 'player' && seats.has(t.owner.playerId)) vacated.set(t.territoryId, t.owner.playerId);
  // #417: and the fogged ones last seen held by a seat — on the newest earlier board that showed them
  // (`foggedLastSeen`), not only the previous board, so the pricing outlasts the turn vision was lost.
  const lastSeen = input.foggedLastSeen ?? foggedLastSeen(input.board, input.previousBoard ? [{ turn: 0, board: input.previousBoard }] : []);
  for (const [t, p] of lastSeen) if (seats.has(p)) vacated.set(t, p);
  return {
    ...input,
    ...(vacated.size ? { vacated } : {}),
    board: neutralizeSeats(input.board, seats),
    ...(input.previousBoard ? { previousBoard: neutralizeSeats(input.previousBoard, seats) } : {}),
    ...(input.tracks ? { tracks: input.tracks.filter((t) => !seats.has(t.playerId)) } : {}),
    ...(input.relations ? { relations: input.relations.filter((r) => !seats.has(r.player)) } : {}),
    ...(input.sanctions ? { sanctions: input.sanctions.filter((x) => !seats.has(x.player)) } : {}),
    ...(input.game && opening ? { game: { ...input.game, opening: new Map([...opening].filter(([p]) => !seats.has(p))) } } : {}),
  };
}

/**
 * #813 (plan/sure-strikes.ts): the enemy stacks beside my land that a strike beats for sure even if their owner
 * reinforces them (#815's strike options), funded after my commander's hold and my held bonuses' holds, ahead of the
 * rest of the plan, which the unchanged planner makes around them. A strike set whose plan gives up a held bonus or my
 * commander's deploys is cut from its last strike. Without a strike, the plan without the rule.
 */
function planSure(input: PlanInput): TurnPlan {
  const base = planGuarded(input);
  if (!sureStrikesOn(input)) return base;
  const pc = planContext(input);
  if (!sureStrikesFit(input, pc)) return base;
  const held = heldAtStart(pc);
  const kept = protectedDeploy(pc, base, held);
  let strikes = chooseSureStrikes(input, pc, input.income - kept.commander - kept.bonus, base.moves);
  while (strikes.length) {
    const rest = planGuarded(restInput(input, strikes));
    if (!yields(pc, base, rest, strikes, held)) return withStrikes(input, pc, rest, strikes);
    strikes = strikes.slice(0, -1);
  }
  return base;
}

/** #506: per plan, the borders its 1v1 opening guard covered (before any yield). */
const guardOutcome = new WeakMap<TurnPlan, readonly number[]>();

/** The value of the positive bonuses a plan completes this turn. */
const completedValue = (g: PlanInput['graph'], plan: TurnPlan) =>
  plan.expected.bonusesCompleted.reduce((n, id) => n + Math.max(0, g.bonusById.get(id)?.value ?? 0), 0);

/**
 * #506's precedence (owner decision 2026-12-02): a bonus completion first, then the 1v1 opening guard, then every other
 * capture. The guard is paid from the deploy budget before any capture (plan/orders.ts), so the spare armies go to it
 * first; only when that cancels a completion — the plan without the guard completes bonuses worth more — does it yield,
 * one border at a time (borders the plan without it attacks out of first, then those facing the fewest enemy armies,
 * then the highest id), until the plan completes as much as the one without the guard. The borders given up and the
 * bonuses they yield to go in a warning. Without a guard, or with no completion lost, the plan is unchanged.
 */
function planGuarded(input: PlanInput): TurnPlan {
  const plan = planAlive(input);
  const guarded = guardOutcome.get(plan);
  if (!guarded?.length || input.openingGuardYield) return plan;
  const open = planAlive({ ...input, openingGuardYield: new Map(guarded.map((v) => [v, []])) });
  const want = completedValue(input.graph, open);
  if (want <= completedValue(input.graph, plan)) return plan;
  const done = new Set(plan.expected.bonusesCompleted);
  const lost = open.expected.bonusesCompleted.filter((id) => !done.has(id)).sort(byNum);
  const sources = new Set(open.moves.filter((m) => m.kind === 'attack').map((m) => m.from));
  const foeBeside = (v: number) =>
    neighborsOf(input.graph, v).reduce((n, x) => {
      const t = ownerShown(input.board.territories.find((y) => y.territoryId === x));
      return t?.owner.kind === 'player' && t.owner.playerId !== input.me ? n + Math.max(0, t.armies ?? 0) : n;
    }, 0);
  const order = [...guarded].sort(
    (a, b) => Number(sources.has(b)) - Number(sources.has(a)) || foeBeside(a) - foeBeside(b) || b - a,
  );
  for (let k = 1; k < order.length; k++) {
    const yieldTo = new Map(order.slice(0, k).map((v) => [v, lost]));
    const next = planAlive({ ...input, openingGuardYield: yieldTo });
    if (completedValue(input.graph, next) >= want) return next;
  }
  return planAlive({ ...input, openingGuardYield: new Map(guarded.map((v) => [v, lost])) });
}

/** #593: per plan, the bonuses an expansion capture it kept advances though it concedes another member of them. */
const deadOutcome = new WeakMap<TurnPlan, ReadonlyMap<number, readonly number[]>>();

/** #593: at most this many plans again, each carrying the dead bonuses the ones before found. */
const DEAD_PASSES = 3;

/**
 * #593: never advance a bonus whose other member the same plan concedes. The capture passes refuse such an
 * advance as they go (plan/dead-advance.ts), but a concession can come after the capture (the greedy concedes
 * pending holds as it runs): when the finished plan still advances one, it is planned again with that bonus
 * carried, so its armies go to the next candidate from the start, until no plan does (at most DEAD_PASSES times).
 */
function planAlive(input: PlanInput): TurnPlan {
  let plan = planFree(input);
  const carried = new Map<number, readonly number[]>(input.deadAdvance ?? []);
  for (let i = 0; i < DEAD_PASSES; i++) {
    const found = deadOutcome.get(plan);
    if (!found?.size) return plan;
    let grew = false;
    for (const [id, ms] of found) {
      const was = carried.get(id) ?? [];
      const next = [...new Set([...was, ...ms])].sort(byNum);
      if (next.length > was.length) {
        carried.set(id, next);
        grew = true;
      }
    }
    if (!grew) return plan;
    plan = planFree({ ...input, deadAdvance: new Map(carried) });
  }
  return plan;
}

/** #978: per plan, the exposed captures it keeps that the stacks beside them retake for free. */
const freeOutcome = new WeakMap<TurnPlan, ReadonlyMap<number, string>>();

/** #978: at most this many plans again, each leaving out the free retakes the ones before found. */
const FREE_PASSES = 3;

/**
 * #978: an exposed capture (#969) is judged on the finished plan, once the leftover's #288 ride has landed with it:
 * when the stacks beside it still retake it for free (plan/exposed.ts, `freeSkipsOf`), the turn is planned again
 * without it, so its armies and deploy go to holds and margins (at most FREE_PASSES times).
 */
function planFree(input: PlanInput): TurnPlan {
  let plan = planThin(input);
  const carried = new Map<number, string>(input.freeSkip ?? []);
  for (let i = 0; i < FREE_PASSES; i++) {
    const found = freeOutcome.get(plan);
    if (!found?.size) break;
    let grew = false;
    for (const [t, line] of found)
      if (!carried.has(t)) {
        carried.set(t, line);
        grew = true;
      }
    if (!grew) break;
    plan = planThin({ ...input, freeSkip: new Map(carried), freeSkipPieces: false });
  }
  // A turn with no capture earns no card pieces: when the plan without the skipped steps attacks nothing, rule 4g
  // may take one of them after all (plan once more, the skips carried as they are).
  if (carried.size && (input.options?.cardPieceValue ?? 0) > 0 && !input.freeSkipPieces && !plan.moves.some((m) => m.kind === 'attack'))
    return planThin({ ...input, freeSkip: new Map(carried), freeSkipPieces: true });
  return plan;
}

/** #970: per plan, the thin-read strikes it dropped (plan/thin-strikes.ts), by territory, with the line that says so. */
const thinOutcome = new WeakMap<TurnPlan, ReadonlyMap<number, string>>();

/**
 * #970 (plan/thin-strikes.ts): an attack on a thin-read opponent's territory that no idle armies could size for what
 * the fog may hide is dropped; the turn is planned again with it no target (`PlanInput.thinSkip`, at most
 * {@link THIN_PASSES} times), so the deploy and the armies it held go to other orders.
 */
function planThin(input: PlanInput): TurnPlan {
  let plan = planPushed(input);
  const carried = new Map<number, string>(input.thinSkip ?? []);
  for (let i = 0; i < THIN_PASSES; i++) {
    const found = thinOutcome.get(plan);
    if (!found?.size) break;
    let grew = false;
    for (const [t, line] of found)
      if (!carried.has(t)) {
        carried.set(t, line);
        grew = true;
      }
    if (!grew) break;
    plan = planPushed({ ...input, thinSkip: new Map(carried) });
  }
  return plan;
}

/** #298: per plan, the all-in pushes its pass sized (plan/targets.ts), by bonus id. */
const allInOutcome = new WeakMap<TurnPlan, ReadonlyMap<number, AllInTry>>();

/**
 * #298's attempt memory ({@link planAttempts}), then #421's stockpile all-in completions: on a pile, the
 * contested bonuses a push could complete are planned all-in, those it does not take whole left out.
 */
function planPushed(input: PlanInput): TurnPlan {
  const plan = planAttempts(input);
  const candidates = pileAllInOutcome.get(plan);
  if (!candidates?.length) return plan;
  // #421 (owner decision, 2026-11-20): on a stockpile, every contested bonus whose missing members can all be
  // taken this turn — each an opponent holds sized for its owner's deploy, the push within the payback horizon ×
  // its value — is completed all-in. One the plan does not take whole is left out (no drop: it is no failed
  // attempt), and a push that would cost a #298 verdict its plan is not made.
  const missingOf = (id: number) => {
    const at = new Map(input.board.territories.map((t) => [t.territoryId, t.owner]));
    return bonusTerritories(input.graph, id).filter((t) => {
      const o = at.get(t);
      return !(o?.kind === 'player' && o.playerId === input.me);
    });
  };
  const pushed = new Set(candidates);
  for (;;) {
    const next = planAttempts({ ...input, stockpileAllIn: new Set(pushed) });
    const tries = allInOutcome.get(next);
    const taken = new Set(next.expected.captures);
    const failing = [...pushed].filter((id) => !tries?.get(id)?.feasible || missingOf(id).some((t) => !taken.has(t)));
    if (!failing.length) {
      if (JSON.stringify(next.bonusPush ?? []) !== JSON.stringify(plan.bonusPush ?? [])) return plan;
      const name = (id: number) => `${input.graph.bonusById.get(id)!.name} (#${id})`;
      for (const id of [...pushed].sort((a, b) => a - b)) {
        const t = tries!.get(id)!;
        next.rationale.push(
          `Stockpile all-in (#421): bonus ${name(id)} is contested and my armies stand idle on a flat income, so every missing member is taken this turn, each one another player holds sized for its owner's deploy: ${t.cost} armies, within the cap of ${t.cap} (the payback horizon × its value).`,
        );
      }
      return next;
    }
    for (const id of failing) pushed.delete(id);
    if (!pushed.size) return plan;
  }
}

/** #421: per plan, the contested bonuses a stockpile could push all-in (only on a plan made without such a push). */
const pileAllInOutcome = new WeakMap<TurnPlan, readonly number[]>();

/** Merge the #421 stockpile pushes (`input.stockpileAllIn`) into #298's push and focus. */
function withPush(input: PlanInput, allIn: ReadonlySet<number>, dropped: ReadonlySet<number>): PlanInput {
  const ids = new Set([...allIn, ...(input.stockpileAllIn ?? [])]);
  const focus = [...new Set([...(input.options?.focusBonusIds ?? []), ...ids])];
  return {
    ...input,
    bonusPush: { allIn: ids, dropped },
    options: { ...input.options, ...(ids.size ? { focusBonusIds: focus } : {}) },
  };
}

/**
 * #298: the plan with the attempt memory's verdicts (plan/bonus-attempts.ts). A bonus whose completion
 * failed on two consecutive turns is pushed all-in (focused, every missing member sized for its owner's
 * deploy or not taken); when the push does not fit the cap, or the plan does not take every missing
 * member, it is planned again with that bonus dropped for DROP_TURNS turns. With no verdict, the plan
 * is exactly what it was without the memory.
 */
function planAttempts(input: PlanInput): TurnPlan {
  const turn = input.turn;
  const none = new Set<number>();
  if (!input.bonusAttempts || turn === undefined)
    return planSettled(input.stockpileAllIn?.size ? withPush(input, none, none) : input);
  const judged = judgeAttempts(input.bonusAttempts, turn, input.graph, input.board, input.me);
  const verdicts = bonusVerdicts(judged, turn).filter((v) => input.graph.bonusById.has(v.bonusId));
  if (!verdicts.length) return planSettled(input.stockpileAllIn?.size ? withPush(input, none, none) : input);
  const entries = new Map<number, BonusPushEntry>();
  for (const v of verdicts)
    if (v.kind === 'dropped') entries.set(v.bonusId, { ...v });
  let allIn = verdicts.filter((v) => v.kind === 'all-in');
  const missingOf = (bonusId: number) => {
    const at = new Map(input.board.territories.map((t) => [t.territoryId, t]));
    return bonusTerritories(input.graph, bonusId).filter((t) => {
      const o = at.get(t)?.owner;
      return !(o?.kind === 'player' && o.playerId === input.me);
    });
  };
  // A bonus already complete, or no longer contested, needs no push (#406): an all-in verdict needs a
  // missing member another player still holds; with only neutrals left it is planned as any other bonus,
  // neither pushed nor dropped.
  const owners = new Map(input.board.territories.map((t) => [t.territoryId, t.owner]));
  const contested = (bonusId: number) =>
    missingOf(bonusId).some((t) => {
      const o = owners.get(t);
      return o?.kind === 'player' && o.playerId !== input.me;
    });
  allIn = allIn.filter((v) => missingOf(v.bonusId).length > 0 && contested(v.bonusId));
  let plan: TurnPlan;
  for (;;) {
    const ids = new Set(allIn.map((v) => v.bonusId));
    plan = planSettled(withPush(input, ids, new Set([...entries.keys()])));
    const tries = allInOutcome.get(plan);
    const taken = new Set(plan.expected.captures);
    const failing = allIn.flatMap((v) => {
      const t = tries?.get(v.bonusId);
      if (!t) return [{ v, detail: 'it could not be sized' }];
      if (!t.feasible) return [{ v, detail: t.detail ?? 'it could not be sized', cost: t.cost, cap: t.cap }];
      const left = missingOf(v.bonusId).filter((x) => !taken.has(x));
      return left.length ? [{ v, detail: `this turn's plan cannot take ${left.map((x) => `#${x}`).join(', ')} at that size` }] : [];
    });
    if (!failing.length) {
      for (const v of allIn) {
        const t = tries!.get(v.bonusId)!;
        entries.set(v.bonusId, { bonusId: v.bonusId, kind: 'all-in', failedTurns: v.failedTurns, cost: t.cost, cap: t.cap });
      }
      break;
    }
    for (const f of failing)
      entries.set(f.v.bonusId, {
        bonusId: f.v.bonusId,
        kind: 'dropped',
        why: 'no-all-in',
        from: turn,
        until: turn + DROP_TURNS - 1,
        failedTurns: f.v.failedTurns,
        detail: f.detail,
      });
    const out = new Set(failing.map((f) => f.v.bonusId));
    allIn = allIn.filter((v) => !out.has(v.bonusId));
  }
  const name = (id: number) => `${input.graph.bonusById.get(id)!.name} (#${id})`;
  const turnsText = (ts: number[]) => (ts.length > 1 ? `${ts.slice(0, -1).join(', ')} and ${ts[ts.length - 1]}` : `${ts[0]}`);
  const push = [...entries.values()].sort((a, b) => a.bonusId - b.bonusId);
  for (const e of push) {
    if (e.kind === 'all-in')
      plan.rationale.push(
        `Bonus ${name(e.bonusId)}: my attempts to complete it failed on turns ${turnsText(e.failedTurns)}: all-in this turn, every missing member taken, each one another player holds sized for its owner's deploy (#368's middle figure): ${e.cost} armies, within the cap of ${e.cap} (${ALL_IN_VALUE_TURNS} turns of its value, at most my income) (#298).`,
      );
    else {
      const why =
        e.why === 'still-dropped'
          ? `dropped on turn ${e.from} after repeated failed attempts`
          : e.why === 'all-in-failed'
            ? `my attempts to complete it failed on turns ${turnsText(e.failedTurns)}, the last of them all-in`
            : `my attempts to complete it failed on turns ${turnsText(e.failedTurns)}, and no single all-in push this turn completes it: ${e.detail}`;
      plan.rationale.push(`Bonus ${name(e.bonusId)} is dropped as a target on turns ${e.from} to ${e.until} (#298): ${why}. No armies go into it piecemeal.`);
    }
  }
  plan.bonusPush = push;
  return plan;
}


/** #505: rule 4f's view of the bonuses beside a plan (kept off the plan itself, so its output is unchanged). */
export interface PlanCloseness {
  /** Rule 4f's nearest bonus (the first not focused, by closeness), while it commits; else absent. */
  nearest?: number;
  /** Whether #319's opening warning fired (its nearest bonus is then `nearest`'s). */
  spread: boolean;
  /** Each bonus plan's turns to finish at this income (rule 4f's `turnsOf`). */
  turns: ReadonlyMap<number, number>;
  /** Each bonus plan's missing members on the board planned. */
  remaining: ReadonlyMap<number, readonly number[]>;
}
const closenessOutcome = new WeakMap<TurnPlan, PlanCloseness>();

/** #505: rule 4f's nearest bonus and turns to finish for a plan `planTurn` made; `undefined` for any other object. */
export function planCloseness(plan: TurnPlan): PlanCloseness | undefined {
  return closenessOutcome.get(plan);
}

function planSettled(input: PlanInput): TurnPlan {
  const plan = planRun(input, false);
  const bare = runOutcome.get(plan);
  if (!bare || !bare.bareSteps.length) return plan;
  // #214 review: a lead step retried at its bare cost is not sure to land, so it may never take the
  // armies a hold gets in the plan without bare steps. The planner sizes holds after captures (a
  // contested held bonus is held whole from what they leave, #118), so this is checked on the two
  // plans: when the bare one leaves a border that the other holds (funded there) without its hold,
  // the plan without bare steps stands, and says why.
  const sure = planRun(input, true);
  const kept = runOutcome.get(sure);
  if (!kept) return plan;
  const lost = [...kept.held].filter((x) => bare.unheld.has(x)).sort((a, b) => a - b);
  if (!lost.length) return plan;
  const label = (id: number) => `${input.graph.territoryById.get(id)!.name} (#${id})`;
  const list = (ids: number[]) => ids.map(label).join(', ');
  const one = bare.bareSteps.length === 1;
  sure.rationale.push(
    `Lead step${one ? '' : 's'} ${list(bare.bareSteps)} not taken at ${one ? 'its' : 'their'} bare cost (#214 review): taking ${one ? 'it' : 'them'} would leave ${list(lost)} without the hold this plan gives ${lost.length === 1 ? 'it' : 'them'} — a bare step lands only if its owner does not deploy there first, and never takes a hold's armies.`,
  );
  return sure;
}

/**
 * #214 review: per plan, the lead steps it takes at their bare cost, the borders it deploys to (or
 * funds a hold on) that end holding, and the borders of mine still threatened once its captures
 * land that end without a hold.
 */
const runOutcome = new WeakMap<TurnPlan, { bareSteps: number[]; held: Set<number>; unheld: Set<number> }>();

function planRun(input: PlanInput, noBare: boolean): TurnPlan {
  const shared: TwoStepShared = noBare ? { noBare } : {};
  const { plan, used } = settledPass(input, shared, new Set(), false);
  if (!used) return plan;
  const free = settledPass(input, shared, new Set(), true).plan;
  let cut = new Set([...plan.expected.captures, ...free.expected.captures]);
  for (let i = 0; i < TWO_STEP_PASSES && cut.size > 0; i++) {
    const p = settledPass(input, shared, cut, false).plan;
    const taken = new Set(p.expected.captures);
    const still = new Set([...cut].filter((t) => taken.has(t)));
    if (still.size === cut.size) return p;
    cut = still;
  }
  return plan;
}

function planPass(input: PlanInput, pass: TwoStepPass): TurnPlan {
  // ---- estimates (plan/estimates.ts) ----
  const pc = planContext(input);
  const ps = newPlanState();
  noteEstimates(pc, ps);
  const {
    g, board, s, opts, income, foe, profile, auto, goal, balanced,
    reserve, enemyDeploy, deployOf, incomeOfPlayer, paybackTurns,
  } = pc;
  const {
    territories: state, label, bonusName, mine, mineSet, incomeGain, nextIncomeWith, armiesOf, unitsAt, defenceAt,
    bonusTs, completedBy, inFocus,
  } = pc;
  const {
    guard, rates, chanceOf, chanceAt, costAt, toTake, luck, noSplit,
  } = pc;
  const { armyLead, leadLever, clearLeader, ffaLeader, holdPasses, leadText, myCommanders } = pc;
  const {
    warnings, rationale, avail, locked, spared, captured, combined, moves, survivorsAt, captureOrder, captureUndo,
    staged, incoming,
  } = ps;

  if (!mine.length) {
    const empty = emptyPlan(pc, ps);
    // B2: each truce given is still reported, as the plan treated it (nothing to relax or cap).
    const report = reportTruce(pc, ps, undefined, () => 0);
    if (report) {
      empty.relations = report.relations;
      if (report.advice.length) empty.advice = report.advice;
    }
    return empty;
  }

  // ---- the deploy book (plan/orders.ts): budget, guard, deploys, pools, protected value ----
  const book = deployBook(pc, ps, input.previousBoard, input.openingGuardYield ? new Set(input.openingGuardYield.keys()) : undefined);
  // #274: under No-Split my commander's walk is its territory's one order, entered before any pass plans.
  reserveCommanderMove(pc, ps);
  const {
    guardAt, coverOf, heldNow, gainWith, orderOf, deploy, pools, roomAt, spareAt,
  } = book;
  // ---- B2 (T2, T3): the truce holds, once the book knows what each border protects (plan/relations.ts) ----
  ps.truce = trucePass(pc, book.valueOf);
  // As the deploy book reads it, restated here so TypeScript narrows `pools` wherever it is tested.
  const local = pools !== null && pools.bonuses.length > 0;

  // ---- 1t. threat trend, 1. defence (plan/threats.ts) ----
  const threats = threatsPhase(pc, ps, input, book.valueOf);
  const { growthOf, reinforcementAt, borders, facing, borderAt } = threats;

  // ---- 1. holds, #172, 1h, 1b, 1c, #122 garrisons (plan/holds.ts) ----
  const hd = holdsPhase(pc, ps, book, threats, pass);
  const {
    acting, conceded, concedeUnaffordable, floorOrConcede, fundNearMiss, fundUnit, garrisonCompleted, heldBorders,
    heldStack, hold, holds, keepFor, kept, keptShort, leftFor, mayComplete, mayHold, noteRecent, pendingLocks, reconsider,
    settleContested, twoStepBound, twoStepKeep, uneconomic, units, withdraw, overCap, chargeCap, concedeCapped,
  } = hd;

  // ---- 2. targets, 4d. frontier cost, bonus scoring, #101 (plan/targets.ts) ----
  const tgt = targetsPhase(pc, ps, input, threats, hd);
  const {
    breakable, counterAt, targets, leadSteps, landScoreCost, offence, skipOffence, plans,
    ratio, committing, byCloseness, retakeChecks, retakeWarning, foggedBreaks,
  } = tgt;
  // #215 review: rule 1a's triage (run with the strikes, below) leaves pending a border in a bonus
  // these plans may complete this turn.
  for (const p of plans) if (p.completable) hd.completable.set(p.bonusId, p.cost);

  // ---- R3, No-Split, capture helper, 3a. combined, passes 1 and 2 (plan/captures.ts) ----
  const caps = capturesPhase(pc, ps, pass, book, threats, hd, tgt);
  const { strikes, worstCase, defendersAt, tryCapture, snapshot, complete, tryExpand, advance } = caps;
  /** #593: the fogged breaks taken this turn, by target, with the partial deploy each was sized for. */
  const partialSized = new Map<number, number>();
  /** #439: single-territory bonuses two moves away, each with its neutral in between. */
  const stages = twoMoveStages(pc, tgt);
  /** #416 part 4: while #319 fires, other advances and pass 3 wait for the nearest bonus's steps (plan/spread-bind.ts). */
  const bind = spreadBind(pc, ps, tgt);
  const bound = <T>(exempt: boolean, f: () => T): T => (bind ? bind.bound(exempt, f) : f());
  const otherBonus = (p: { bonusId: number; focus: boolean }) => p.focus || p.bonusId === bind?.bonusId;

  // ---- 1e. finish off an opponent, 1s. strike an enemy commander, #165 guard-off breaks (plan/strike.ts) ----
  const { struck } = strikesPhase(pc, ps, book, threats, hd, tgt, caps);
  ps.firstSlot = { conceded, finishedOff: caps.finishedOff, strikes, struck };
  // ---- #276: guard off — free retakes and raids one step deeper (plan/guard-off.ts) ----
  guardOffRaids(pc, ps, book, hd, tgt, threats, worstCase, input.previousBoard);

  if (balanced) {
    // ---- balanced: greedy by income per army ----
    const opponents = Math.max(
      1,
      Math.floor(
        opts.opponents ??
          new Set(
            board.territories.flatMap((t) =>
              t.owner.kind === 'player' && foe(t.owner.playerId) ? [t.owner.playerId] : [],
            ),
          ).size,
      ),
    );
    // Rule 0p.1: in a 1v1 in contact, a break is a completion of equal value (the opponent
    // loses that income), and expansion that completes nothing ranks below holds and breaks.
    const oneVsOne = auto && profile.format === '1v1' && facing.size > 0;
    // Rule 0p.2: in an FFA with two or more opponents left, no second front.
    // B2 (T4): a player a truce holds is no front.
    const ffa = auto && profile.format === 'ffa' && profile.opponents - partnerFronts(pc) >= 2;
    if (oneVsOne)
      rationale.push(
        '1v1 in contact: breaking an enemy bonus counts like completing one of equal value (the opponent loses that income), and expansion that completes no bonus this turn ranks below holding, breaking and completing.',
      );
    const weight = oneVsOne ? 1 : BREAK_WEIGHT / opponents;
    /** Bonuses I hold in full (value > 0). */
    const heldBonusMembers = g.map.bonuses
      .filter((b) => b.value > 0)
      .map((b) => bonusTerritories(g, b.id))
      .filter((ts) => ts.length > 0 && ts.every((t) => mineSet.has(t)));
    /** Player `p` could take a member of a bonus I hold next turn (its stacks next to it plus its deploy). */
    const threatensMyBonus = (p: number) =>
      heldBonusMembers.some((ts) =>
        ts.some((m) => {
          let movable = 0;
          let growth = 0;
          let next = false;
          for (const n of neighborsOf(g, m)) {
            const st = state.get(n);
            if (st?.owner.kind !== 'player' || st.owner.playerId !== p || st.armies === null) continue;
            next = true;
            movable += Math.max(0, st.armies - guard) + unitsAt(n);
            growth = Math.max(growth, growthOf.get(n)?.growth ?? 0);
          }
          const take = toTake(defenceAt(m));
          return next && take !== null && take <= movable + Math.max(deployOf(p), growth);
        }),
      );
    /** Player `p` loses a territory to this turn's earlier passes (a strike, finishing off, pressure). */
    const beingFinished = (p: number) =>
      [...captured].some((t) => {
        const o = state.get(t)?.owner;
        return o?.kind === 'player' && o.playerId === p;
      });
    /** The best neutral bonus capture per army (complete or advance), 0 with none. */
    const bestNeutral = Math.max(0, ...plans.map(ratio));
    /**
     * Rule 0p.2: breaking `b` would open a second front (said once per bonus; the general rule
     * is said with the first break it skips). Call it only for a break the plan could afford.
     */
    const secondFrontSaid = new Set<number>();
    /** #167: the neutral's share of a break's score that skips it, scaled by my army lead (at least 1×). */
    const similar = SECOND_FRONT_SIMILAR * Math.max(1, Math.min(SECOND_FRONT_LEAD, armyLead.ratio));
    /** #382: a break of the siege target's bonus (scored {@link SIEGE_BREAK_WEIGHT} × a 1v1 break, never a second front). */
    const besieged = (b: Breakable) => pc.siege?.target === b.player;
    const opensSecondFront = (b: Breakable, score: number): boolean =>
      ffa &&
      !besieged(b) &&
      !leadLever &&
      b.player !== clearLeader &&
      !threatensMyBonus(b.player) &&
      !beingFinished(b.player) &&
      bestNeutral >= similar * score;
    const secondFront = (b: Breakable, score: number): boolean => {
      if (!opensSecondFront(b, score)) return false;
      if (!secondFrontSaid.has(b.bonusId)) {
        if (!secondFrontSaid.size)
          rationale.push(
            `FFA with ${profile.opponents} opponents left: no second front — a player that threatens no bonus of mine and is not being finished off is not attacked while a neutral capture of similar value exists.`,
          );
        secondFrontSaid.add(b.bonusId);
        rationale.push(
          `Not breaking ${bonusName(b.bonusId)} (+${b.value} from player ${b.player}): no second front in an FFA — player ${b.player} threatens no bonus of mine and is not being finished off, and a neutral capture earns ${bestNeutral.toFixed(2)} per army against ${score.toFixed(2)}${
            similar > SECOND_FRONT_SIMILAR ? ` (it needs ${similar.toFixed(2)}× of it, scaled by my army lead of ${leadText()})` : ''
          }.`,
        );
      }
      return true;
    };
    // Enemy armies that could hit `t` next turn once it is mine (its own armies excluded).
    const counterThreat = (t: number) => {
      const byPlayer = new Map<number, number>();
      for (const n of neighborsOf(g, t)) {
        const st = state.get(n);
        if (st?.owner.kind !== 'player' || !foe(st.owner.playerId) || st.armies === null) continue;
        byPlayer.set(st.owner.playerId, (byPlayer.get(st.owner.playerId) ?? 0) + Math.max(0, st.armies - guard) + unitsAt(n));
      }
      // Each opponent's movable armies plus its own deploy estimate; with none next to it, the reported estimate.
      if (!byPlayer.size) return enemyDeploy;
      return Math.max(...[...byPlayer].map(([p, movable]) => movable + deployOf(p)));
    };
    interface Candidate {
      kind: 'hold' | 'unit' | 'complete' | 'advance' | 'stage' | 'break' | 'counter' | 'race';
      score: number;
      cost: number;
      id: number;
      value: number;
      focus: boolean;
      /** External borders of the bonus (fewer is easier to keep); 0 for holds. */
      borders: number;
      /** A break's or counter's territory to capture (#215: retried once a source is unlocked). */
      target?: number;
      /** PLAN-TEAMS C3.4: the player holding `target`. */
      owner?: number;
      /** #420: a hold sized only on the fog prior ({@link priorOnlyHold}): the evidence's figure. It ranks after every capture. */
      prior?: number;
      /** #417: my commander's hold (rule 1k): funded ahead of the 1v1 race, as a held bonus's gate is. */
      critical?: boolean;
      /** #421: a stockpile spend (the strongest opponent's cheapest visible break): it runs before every other capture. */
      spend?: boolean;
      run: () => void;
    }
    const rank = { unit: 0, hold: 0, complete: 1, advance: 2, stage: 2, race: 2, break: 3, counter: 3 } as const;
    /** A capture that completes no bonus this turn: an advance, a two-move stage (#439), a 1v1 race (#417), a break or a counter. */
    const completesNothing = (c: Candidate) =>
      c.kind === 'advance' || c.kind === 'stage' || c.kind === 'race' || c.kind === 'break' || c.kind === 'counter';
    const candidates: Candidate[] = [];
    const deferred: Threatened[] = [];
    /** #215: pending holds this step conceded and unlocked, whose armies may still attack out. */
    const unlocked = new Set<number>();
    /** #215 review: conceded pending holds left locked until the captures are known (`mayComplete`). */
    const parked = new Set<number>();
    /** #215: unlock a pending hold triage locked (only that lock: never one another rule added). */
    const unlockPending = (id: number) => {
      if (!pendingLocks.delete(id)) return;
      locked.delete(id);
      unlocked.add(id);
    };
    /**
     * #215: a pending hold (locked by triage until this step decides) conceded here is unlocked: as
     * any conceded border, it may still attack out with the armies on it (rule 1a). One in a bonus
     * this turn's captures may complete stays locked until they are known: rule 1c keeps it for a
     * completed bonus, and an attack out would have emptied it first.
     */
    const concedePending = (t: Threatened, room: number, capped = false) => {
      // #420: past the hold cap, said as such.
      if (capped) concedeCapped(t);
      else concedeUnaffordable(t, room);
      if (heldBorders.has(t.id)) return;
      if (mayComplete(t.id)) parked.add(t.id);
      else unlockPending(t.id);
    };
    let expansionLeft = 0;
    let expansionSpent = 0;
    let topValue = 0;
    const spend = (f: () => void) => () => {
      const before = ps.budget;
      f();
      expansionSpent += before - ps.budget;
      expansionLeft--;
    };
    /** A bonus's worth as the rationale states it: "+22, net +6" when its members carry penalties. */
    const worthOf = new Map<number, string>();
    for (const p of plans) {
      const score = ratio(p);
      // Rule 4c: a completion competes with holds at its net worth (`value` feeds topValue and
      // rule 1h.3's starve check), never its gross value.
      worthOf.set(p.bonusId, p.net === p.value ? `+${p.value}` : `+${p.value}, net +${p.net}`);
      if (p.completable)
        candidates.push({ kind: 'complete', score, cost: p.cost, id: p.bonusId, value: p.net, focus: p.focus, borders: p.borders, run: spend(() => complete(p)) });
      candidates.push({ kind: 'advance', score, cost: p.cost, id: p.bonusId, value: p.net, focus: p.focus, borders: p.borders, run: spend(() => bound(otherBonus(p), () => advance(p))) });
    }
    // #439: a single-territory bonus two moves away is a two-turn completion: its neutral in between
    // competes as an advance does, on the income per army of both captures.
    for (const st of stages)
      candidates.push({ kind: 'stage', score: st.net / st.cost, cost: st.cost, id: st.bonusId, value: st.net, focus: false, borders: 0, target: st.via, run: spend(() => bound(st.bonusId === bind?.bonusId, () => stageTwoMove(pc, ps, st, gainWith, tryExpand))) });
    // #417, the 1v1 race: while a static seat's land is still untaken, its cheap captures rank ahead of
    // rule 0p.1's "expansion last" (`ahead` below); held-bonus gates and my commander's hold go first.
    const races = oneVsOne ? raceTargets(pc, targets, captured) : [];
    if (races.length) rationale.push(raceLine(pc, races));
    for (const r of races)
      candidates.push({
        kind: 'race',
        score: 0,
        cost: r.cost,
        id: r.t,
        value: 0,
        focus: false,
        borders: 0,
        target: r.t,
        run: spend(() => {
          if (captured.has(r.t)) return;
          withoutTransit(pc, tgt, r.t, () => tryExpand(r.t, `races for land player ${pc.vacated.get(r.t)} left (out, no AI), ahead of the 1v1 "expansion last" rule (#417)`));
        }),
      });
    // Capturing a member of a breakable bonus: what survives it, and whether that holds next turn.
    // A break is sized to land (#72): its score leaves out what holding it would need.
    const breakOption = (t: number, partial?: number) => {
      // #201: the FFA leader's break is sized to land for certain against its owner's one deploy.
      // #593: a break behind the fog, against a partial deploy (its owner's estimate split over its fronts).
      const landing = ffaLeader ? defenceAt(t) + reinforcementAt(t) : partial !== undefined ? defenceAt(t) + partial : undefined;
      const cost = (landing !== undefined ? captureCost(landing, s) : null) ?? targets.get(t)!.cost;
      const survivors = cost - straightKills(defenceAt(t), rates.defensiveKillRate);
      const counter = counterThreat(t);
      const take = toTake(survivors);
      // #593: a fogged break's score pays for the partial deploy it is sized for.
      const scoreCost = partial !== undefined ? Math.max(1, landScoreCost(t) + cost - targets.get(t)!.cost) : landScoreCost(t);
      return { t, cost, survivors, counter, take, survives: take === null || take > counter, scoreCost };
    };
    type BreakOption = ReturnType<typeof breakOption>;
    /**
     * What a strike is worth (#72), in income terms like a hold's worth: the income the opponent
     * loses this turn plus the armies it must spend to retake the territory (at least what my
     * survivors need to be taken) over PAYBACK_TURNS, weighted as breaks are.
     */
    const strikeWorth = (lost: number, o: BreakOption) => weight * (lost + (o.take ?? o.survivors) / paybackTurns);
    const round2 = (v: number) => Math.round(v * 100) / 100;
    /**
     * At most what a capture of `t` could draw on now: every source free to attack plus the
     * deployable budget. Below its cost the capture cannot be planned this turn.
     */
    const affordable = (t: number) => {
      const tg = targets.get(t)!;
      const free = tg.sources.filter((x) => !locked.has(x) && !orderOf(x)).reduce((n, x) => n + Math.max(0, avail.get(x)!), 0);
      // #240 review: a repulsed territory's sure size (it ranks on its plain cost).
      return free + Math.max(0, ps.budget - reserve) >= tgt.sizeOf(t);
    };
    const broken = (b: Breakable) => bonusTerritories(g, b.bonusId).some((x) => captured.has(x));
    const breakReason = (b: Breakable) =>
      b.probable
        ? `breaks probable enemy bonus ${bonusName(b.bonusId)} (+${b.value} from player ${b.player}; ${b.probable})`
        : `breaks enemy bonus ${bonusName(b.bonusId)} (+${b.value} from player ${b.player})`;
    const warnRetake = (b: Breakable, o: BreakOption) => {
      const warning = retakeWarning(o.t, b.bonusId, o.survivors, o.counter);
      retakeChecks.set(o.t, { bonusId: b.bonusId, survivors: o.survivors, counter: o.counter, warning });
      if (warning) warnings.push(warning);
    };
    const breakOf = new Map<number, Breakable>();
    for (const b of breakable) for (const t of bonusTerritories(g, b.bonusId)) breakOf.set(t, b);
    // A threatened border whose only visible threat is a member of a breakable enemy
    // bonus also attacks it: the capture removes the threat and breaks the bonus. It
    // attacks on top of its hold, never instead of it: the threat assumes the enemy
    // reinforces that member first, so the capture can fail, and what stays on the
    // border must still hold. When the hold plus the capture is unaffordable, it just
    // holds. (A held border otherwise makes no attacks.)
    const holdAndBreak = (t: Threatened, rest = 0): boolean => {
      const threats = neighborsOf(g, t.id).filter((n) => {
        const st = state.get(n);
        return st?.owner.kind === 'player' && foe(st.owner.playerId) && st.armies !== null;
      });
      if (threats.length !== 1) return false;
      const n = threats[0]!;
      const b = breakOf.get(n);
      if (!b || !targets.has(n) || broken(b) || orderOf(t.id)) return false;
      const o = breakOption(n);
      if (t.holdCost + o.cost > spareAt(t.id) - rest) return false;
      // Scored as the break candidates are: landing armies plus the frontier it adds (#71, #72).
      if (secondFront(b, strikeWorth(b.value, o) / Math.max(1, o.scoreCost))) return false;
      const before = ps.budget;
      noteRecent(t);
      deploy(t.id, t.holdCost);
      chargeCap(t.holdCost);
      if (!tryCapture(n, breakReason(b), { from: t.id, keep: avail.get(t.id)! })) {
        // Refused (R3: it would complete a bonus I cannot hold next turn): just hold.
        rationale.push(
          `Deploy ${t.holdCost} to ${label(t.id)} so it holds (protects +${t.value}): ${heldStack(t)} need ${toTake(t.have + t.units + t.holdCost)} to take, above the ~${t.threat} threat.`,
        );
        return true;
      }
      expansionSpent += before - ps.budget - t.holdCost;
      ps.anchor ??= moves[moves.length - 1]!.from;
      rationale.push(
        `${label(n)} is the only visible threat to ${label(t.id)}: capturing it removes that threat and breaks the bonus.`,
        noSplit
          ? `Deploy ${t.holdCost} to ${label(t.id)}: under No-Split its whole stack attacks ${label(n)} and nothing stays behind, so ${label(t.id)} (protects +${t.value}) is safe only once ${label(n)} falls.`
          : `Deploy ${t.holdCost} to ${label(t.id)} so it still holds (protects +${t.value}) after attacking ${label(n)}: ${heldStack(t)} stay, needing ${toTake(t.have + t.units + t.holdCost)} to take, above the ~${t.threat} threat if the attack fails.`,
      );
      warnRetake(b, o);
      // Its own offence entry (#72): the break option may be another member, which never runs.
      offence.set(`break:${b.bonusId}`, {
        bonusId: b.bonusId,
        target: n,
        kind: 'break',
        cost: o.cost,
        value: round2(strikeWorth(b.value, o)),
        taken: true,
        why: `${breakReason(b)}, removing the only visible threat to ${label(t.id)}`,
      });
      return true;
    };
    /** #593 follow-up: run a break's capture with `t` marked as a break, so a conceded border beside it may fund it. */
    const asBreak = (t: number, f: () => boolean) => {
      ps.breakTarget = t;
      try {
        return f();
      } finally {
        ps.breakTarget = undefined;
      }
    };
    /** The member a break of `b` takes: its cheapest visible member (#72: a break only has to land), then the least frontier, then id. */
    const breakOptionOf = (b: Breakable) =>
      bonusTerritories(g, b.bonusId)
        .filter((t) => targets.has(t))
        .map((t) => breakOption(t))
        .sort((a, b) => a.cost - b.cost || a.scoreCost - b.scoreCost || a.t - b.t)[0];
    // #421 (owner decision, 2026-11-20): on a stockpile (`pc.pile`) the turn spends by breaking the strongest
    // opponent's cheapest visible bonus (every member in view: never a probable one) — ahead of every other
    // capture, never skipped as a second front. The strongest is the highest income estimate, then id.
    const pileBreak = (() => {
      if (!pc.pile) return undefined;
      const strongest = pc.estimateList
        .filter((e) => foe(e.playerId))
        .sort((a, b) => incomeOfPlayer(b.playerId) - incomeOfPlayer(a.playerId) || a.playerId - b.playerId)[0]?.playerId;
      if (strongest === undefined) return undefined;
      return breakable
        .filter((b) => b.player === strongest && !b.probable)
        .flatMap((b) => {
          const o = breakOptionOf(b);
          return o ? [{ b, o }] : [];
        })
        .sort((x, y) => x.o.cost - y.o.cost || y.b.value - x.b.value || x.b.bonusId - y.b.bonusId)[0];
    })();
    if (pileBreak)
      rationale.push(
        `Stockpile spend (#421): ${pc.pile!.my} armies of mine stand on the board, ${pc.pile!.turns} turns of my flat ${income} income, so the turn tries first to break the strongest opponent's cheapest visible bonus, player ${pileBreak.b.player}'s ${bonusName(pileBreak.b.bonusId)} (+${pileBreak.b.value}) through ${label(pileBreak.o.t)} (${pileBreak.o.cost} armies), before any other capture.`,
      );
    for (const b of breakable) {
      // Its cheapest visible member (#72: a break only has to land), then the least frontier, then id.
      const options = bonusTerritories(g, b.bonusId)
        .filter((t) => targets.has(t))
        .map((t) => breakOption(t))
        .sort((a, b) => a.cost - b.cost || a.scoreCost - b.scoreCost || a.t - b.t);
      const o = options[0];
      if (!o) continue;
      const worth = besieged(b) ? (strikeWorth(b.value, o) * SIEGE_BREAK_WEIGHT) / weight : strikeWorth(b.value, o);
      const score = worth / Math.max(1, o.scoreCost);
      offence.set(`break:${b.bonusId}`, {
        bonusId: b.bonusId,
        target: o.t,
        kind: 'break',
        cost: o.cost,
        value: round2(worth),
        taken: false,
        why: breakReason(b),
      });
      const spendIt = pileBreak?.b === b;
      // An FFA skips a second-front break, but only one the plan could pay for is named as
      // skipped: an unaffordable one is dropped quietly (it could not run either way). #421: never the stockpile's.
      if (spendIt) {
        // #421: the stockpile's break runs whatever its front.
      } else if (opensSecondFront(b, score) && !affordable(o.t)) {
        skipOffence(o.t, 'not affordable this turn');
        continue;
      }
      if (!spendIt && secondFront(b, score)) {
        skipOffence(o.t, `no second front in an FFA: player ${b.player} threatens no bonus of mine`);
        continue;
      }
      const reasonOf = (r: string) => (spendIt ? `${r} — the stockpile's spend on the strongest opponent (#421)` : r);
      candidates.push({
        kind: 'break',
        ...(spendIt ? { spend: true } : {}),
        score,
        cost: o.cost,
        id: b.bonusId,
        value: b.value,
        focus: false,
        borders: analyzeBonus(g, b.bonusId)!.borderTerritoryIds.length,
        target: o.t,
        owner: b.player,
        run: spend(() => {
          // Already broken (by a border attacking its only threat): one capture is enough.
          if (broken(b)) return;
          if (ffaLeader && o.cost > targets.get(o.t)!.cost) {
            const tg = targets.get(o.t)!;
            const was = worstCase.get(o.t);
            targets.set(o.t, { ...tg, cost: o.cost });
            worstCase.set(o.t, defenceAt(o.t) + reinforcementAt(o.t));
            if (!asBreak(o.t, () => tryCapture(o.t, reasonOf(`${breakReason(b)}, sized to land against player ${b.player}'s ~${reinforcementAt(o.t)} deploy (#201: I lead this free-for-all)`)))) {
              targets.set(o.t, tg);
              if (was === undefined) worstCase.delete(o.t);
              else worstCase.set(o.t, was);
              return;
            }
          } else if (!asBreak(o.t, () => tryCapture(o.t, reasonOf(breakReason(b))))) return;
          ps.anchor ??= moves[moves.length - 1]!.from;
          warnRetake(b, o);
        }),
      });
    }
    // #593 (items 2 and 5a): in a 1v1, a bonus behind the fog a member in view of which is the opponent's
    // (plan/fogged-break.ts), and on the opening turns one it is a neutral short of, scored as rule 4a scores
    // a break (a denial at ONE_SHORT_WEIGHT of the bonus) and sized for a partial deploy: the opponent's
    // estimate on the target split over its territories in view beside my land. #240's sure size still
    // applies (tryCapture); #298's dropped members are never tried.
    /** The opponent's territories in view beside my land (its fronts, #593). */
    const frontsOf = (p: number) =>
      [...state].filter(([id, st]) => visibleState(st)?.owner.kind === 'player' && (st.owner as { playerId: number }).playerId === p && neighborsOf(g, id).some((n) => mineSet.has(n))).length;
    for (const fb of foggedBreaks as FoggedBreak[]) {
      const fronts = frontsOf(fb.player);
      const sizing = (t: number) => {
        const estimate = reinforcementAt(t);
        return { estimate, partial: partialDeploy(estimate, fronts) };
      };
      const o = fb.members
        .filter((t) => targets.has(t) && !tgt.droppedMembers.has(t))
        .map((t) => breakOption(t, sizing(t).partial))
        .sort((a, b) => a.cost - b.cost || a.scoreCost - b.scoreCost || a.t - b.t)[0];
      if (!o) continue;
      const { estimate, partial } = sizing(o.t);
      const value = fb.shortOf !== undefined ? fb.value * ONE_SHORT_WEIGHT : fb.value;
      const worth = strikeWorth(value, o);
      const score = worth / Math.max(1, o.scoreCost);
      const split =
        fronts > 1 ? `split over the ${fronts} territories of its beside my land, #593` : `its only territory beside my land, so the whole of it, #593`;
      const sized = `sized to land if player ${fb.player} deploys up to ${partial} of its ~${estimate} there first (${split})`;
      const head =
        fb.shortOf !== undefined
          ? `denies player ${fb.player} bonus ${bonusName(fb.bonusId)} (+${fb.value}), one territory short of complete (${label(fb.shortOf)} still neutral; opening strike, #593)`
          : `breaks probable enemy bonus ${bonusName(fb.bonusId)} (+${fb.value} from player ${fb.player}; ${fb.probable})`;
      const reason = `${head}, ${sized}`;
      rationale.push(
        fb.shortOf !== undefined
          ? `Player ${fb.player} is one territory short of bonus ${bonusName(fb.bonusId)} (+${fb.value}): ${label(o.t)} in view is its, beside my land, and ${label(fb.shortOf)} is still neutral; on an opening turn a strike there denies it (worth ${ONE_SHORT_WEIGHT} × the bonus) (#593).`
          : `Player ${fb.player} probably holds bonus ${bonusName(fb.bonusId)} (+${fb.value}): ${label(o.t)} in view is its, beside my land, and its ${fb.fogged} fogged member${fb.fogged > 1 ? 's' : ''} could all be its (#593).`,
      );
      offence.set(`break:${fb.bonusId}`, { bonusId: fb.bonusId, target: o.t, kind: 'break', cost: o.cost, value: round2(worth), taken: false, why: head });
      candidates.push({
        kind: 'break',
        score,
        cost: o.cost,
        id: fb.bonusId,
        value,
        focus: false,
        borders: analyzeBonus(g, fb.bonusId)!.borderTerritoryIds.length,
        target: o.t,
        owner: fb.player,
        run: spend(() => {
          if (captured.has(o.t) || bonusTerritories(g, fb.bonusId).some((x) => captured.has(x))) return;
          // Sized for its defenders plus the partial deploy, a combined capture included (its softeners
          // wear that many down); no worst case once taken: #120 may still size it for the whole deploy,
          // and its "assumes" warning gives the win chance against it.
          const tg = targets.get(o.t)!;
          const raised = o.cost > tg.cost;
          const was = worstCase.get(o.t);
          if (raised) targets.set(o.t, { ...tg, cost: o.cost });
          worstCase.set(o.t, Math.max(was ?? 0, defenceAt(o.t) + partial));
          const ok = asBreak(o.t, () => tryCapture(o.t, reason));
          if (raised) targets.set(o.t, tg);
          if (!ok) {
            if (was === undefined) worstCase.delete(o.t);
            else worstCase.set(o.t, was);
            return;
          }
          // Sent enough for the whole deploy (one front, or #240's sure size): a worst case, no warning.
          const sent = moves.filter((m) => m.kind === 'attack' && m.to === o.t).reduce((n, m) => n + m.armies, 0);
          const whole = costAt(o.t, defenceAt(o.t) + estimate);
          if (whole !== null && sent >= whole && !combined.has(o.t)) worstCase.set(o.t, Math.max(was ?? 0, defenceAt(o.t) + estimate));
          else {
            if (was === undefined) worstCase.delete(o.t);
            else worstCase.set(o.t, was);
            const assumes = `Attack on enemy ${label(o.t)} assumes its owner does not reinforce it first.`;
            if (was === undefined && !warnings.includes(assumes)) warnings.push(assumes);
          }
          partialSized.set(o.t, partial);
          ps.anchor ??= moves[moves.length - 1]!.from;
        }),
      });
    }
    // Counter-attacks (#72): a stack that shrank fighting me, scored like a break that breaks no
    // bonus (the armies its owner must spend to retake it). It is already fighting me (it
    // attacked me, or held off my attack), so it is never a second front.
    for (const [t, c] of counterAt) {
      if (!targets.has(t)) continue;
      const o = breakOption(t);
      const worth = strikeWorth(0, o);
      const reason = `counter-attacks player ${c.player}'s ${label(t)}, which shrank from ${c.from} to ${c.to} fighting me last turn (attacking me, or holding off an attack of mine) (${c.costNow} to take now, ${c.costThen} before)`;
      offence.set(`counter:${t}`, { target: t, kind: 'counter', cost: o.cost, value: round2(worth), taken: false, why: reason });
      candidates.push({
        kind: 'counter',
        score: worth / Math.max(1, o.scoreCost),
        cost: o.cost,
        id: t,
        value: worth,
        focus: false,
        borders: 0,
        target: t,
        owner: c.player,
        run: spend(() => {
          if (captured.has(t)) return;
          if (!tryCapture(t, reason)) return;
          ps.anchor ??= moves[moves.length - 1]!.from;
        }),
      });
    }
    expansionLeft = candidates.length;
    // Under rule 0p.1 an advance never outranks a hold, so it never defers one either.
    topValue = Math.max(0, ...candidates.filter((c) => c.kind !== 'stage' && !(oneVsOne && c.kind === 'advance')).map((c) => c.value));
    let floor = expansionLeft ? Math.ceil(MIN_EXPANSION_SHARE * income) : 0;
    // #167: a multi-turn view of the main front. Adapting in contact, the expansion share stands only
    // when the front is no worse than a stand-off without those armies: my biggest stack facing the
    // opponent with the biggest stack next to me, deploying the income less the share every turn
    // against that stack on the opponent's whole deploy (`forecastBorder`). Ground down so, the share
    // is dropped this turn and holds come first.
    if (floor > 0 && auto && (profile.phase === 'contact' || profile.phase === 'late')) {
      // #218: one definition of the main front, shared with the game outlook (`mainFront`).
      const enemies: FrontStack[] = [];
      for (const [id, st] of state)
        if (st.owner.kind === 'player' && foe(st.owner.playerId) && st.armies !== null)
          enemies.push({ id, armies: st.armies + unitsAt(id), player: st.owner.playerId });
      const front = mainFront(g, (x) => mineSet.has(x), enemies, (x) => armiesOf(x) + unitsAt(x));
      if (front) {
        const settingsF = { offensiveKillRate: rates.offensiveKillRate, defensiveKillRate: rates.defensiveKillRate, oneArmyStandsGuard: guard === 1 };
        // Every turn's income, not this turn's deploy: a card is played once (#164).
        const theirIncome = incomeOfPlayer(front.player);
        // #218 review: my side likewise — the board income, a Reinforcement card's armies out
        // (`income` counts them this turn only), and the expansion share taken of that.
        const every = nextIncomeWith(0);
        const share = Math.min(floor, Math.ceil(MIN_EXPANSION_SHARE * every));
        const cardNote = pc.cardArmies > 0 ? ` (my board income: the ${pc.cardArmies} armies of this turn's card are played once)` : '';
        const f = forecastBorder({ mine: front.mine, theirs: front.theirs, myIncome: every, theirIncome, myDeploy: every - share, settings: settingsF });
        // #218: the same front with my whole income deployed there every turn — what the game
        // outlook's front forecast assumes — so the two can be read together.
        const whole = forecastBorder({ mine: front.mine, theirs: front.theirs, myIncome: every, theirIncome, settings: settingsF, outcomeOnly: true });
        ps.front = { ...front, myIncome: every, theirIncome, outcome: whole.outcome, turn: whole.turn };
        const wholeText =
          whole.outcome === f.outcome && whole.turn === f.turn
            ? ''
            : ` With my whole ${every} a turn there (as the outlook's front forecast deploys it) ${
                whole.outcome === 'ground-down'
                  ? `I am ground down on turn ${whole.turn}`
                  : whole.outcome === 'breaks'
                    ? `my stack breaks it on turn ${whole.turn}`
                    : 'it is a stand-off'
              }.`;
        const pins = f.pinnedHolds ? `the border pins ${f.pinned} of my ${every} income` : `not even my whole ${every} income keeps the border`;
        const pair = `my ${front.mine} on ${label(front.from)} against player ${front.player}'s ${front.theirs} on ${label(front.at)}, each deploying there every turn${cardNote}`;
        // `breaks` means pressing captures before being pressed grinds me down; the plan commits to
        // pressing only when its orders already take that stack. Otherwise being pressed with the
        // income less the share decides: the border pins more than that, so the share goes.
        const pressedGrinds = f.pinned > every - share;
        const pressing = captured.has(front.at);
        if (f.outcome === 'ground-down') {
          rationale.push(
            `Front outlook (#167): ${pair}, with ${every - share} a turn (the income less the ${share} expansion share) I am ground down on turn ${f.turn} — ${pins}. Holds come before the expansion share this turn.${wholeText}`,
          );
          floor = 0;
        } else if (f.outcome === 'breaks' && pressedGrinds && !pressing) {
          rationale.push(
            `Front outlook (#167): ${pair}, my stack breaks it on turn ${f.turn} only if the plan presses it, and it does not; pressed, with ${every - share} a turn (the income less the ${share} expansion share) I am ground down — ${pins}. Holds come before the expansion share this turn.${wholeText}`,
          );
          floor = 0;
        } else if (f.outcome === 'breaks' && pressedGrinds)
          rationale.push(
            `Front outlook (#167): ${pair}, my stack breaks it on turn ${f.turn}, and the plan presses it this turn (pressed instead, ${pins}): the expansion share stands.${wholeText}`,
          );
        else
          rationale.push(
            `Front outlook (#167): ${pair}, ${f.outcome === 'breaks' ? `my stack breaks it on turn ${f.turn}` : 'it is a stand-off'} even with ${share} of income going to expansion (${f.pinnedHolds ? `the border pins ${f.pinned}` : `not even my whole ${every} keeps the border`}): the expansion share stands.${wholeText}`,
          );
      }
    }
    for (const t of holds) {
      const b = borders.get(t.id);
      const prior = t.recentFrom === undefined && !t.critical && b ? priorOnlyHold(pc, b, t) : null;
      candidates.push({
        kind: 'hold',
        ...(prior !== null ? { prior } : {}),
        ...(t.critical ? { critical: true } : {}),
        // A border just taken from a weak opponent is held first: conceding it hands it back.
        score: t.recentFrom !== undefined ? Infinity : t.worth / t.holdCost,
        cost: t.holdCost,
        id: t.id,
        value: t.value,
        focus: false,
        borders: 0,
        run: () => {
          // Already garrisoned for a bonus this turn completed (#122).
          if (heldBorders.has(t.id)) return;
          // #420: a hold that breaks its one threat is a capture first (its hold still counts toward the cap);
          // any other plain hold past the total hold cap is conceded (its armies may still attack out).
          if (holdAndBreak(t)) return;
          if (overCap(t)) return concedePending(t, roomAt(t.id), true);
          const pending =
            expansionLeft > 0 && t.worth < topValue && t.recentFrom === undefined ? Math.max(0, floor - expansionSpent) : 0;
          const room = roomAt(t.id);
          // #215: conceded, its armies may attack out (rule 1a) in the passes still to run.
          if (t.holdCost > room) return concedePending(t, room);
          if (t.holdCost > room - pending) {
            deferred.push(t);
            rationale.push(
              `Hold ${label(t.id)} later (needs ${t.holdCost}, protects +${t.value}): at least ${floor} of income (${MIN_EXPANSION_SHARE * 100}%) goes to expansion first, worth up to +${topValue}.`,
            );
            return;
          }
          hold(t);
        },
      });
    }
    // A conceded unit's members, judged on their own now (rule 1a, against what is left).
    const singleNow = (t: Threatened, quiet: boolean) => {
      if (t.critical) return;
      if (uneconomic(t)) {
        conceded.add(t.id);
        if (!quiet)
          warnings.push(`${label(t.id)} cannot be held economically (needs ${t.holdCost}, protects +${t.value}): conceded`);
        return;
      }
      const room = roomAt(t.id);
      if (t.holdCost > room) {
        if (quiet) conceded.add(t.id);
        else concedeUnaffordable(t, room);
        return;
      }
      if (overCap(t)) return concedeCapped(t, quiet);
      hold(t);
      heldBorders.add(t.id);
    };
    /** Units waiting for the expansion share (rule 4a's MIN_EXPANSION_SHARE), funded before any advance or break. */
    const waiting: Unit[] = [];
    const fundOrConcede = (u: Unit) => {
      if (u.conceded) return;
      if (!fundUnit(u, holdAndBreak) && !fundNearMiss(u)) floorOrConcede(u, leftFor(u), singleNow);
    };
    let unitsDue = false;
    const unitOf = new Map<Candidate, Unit>();
    for (const u of units) {
      if (u.conceded || u.contested) continue;
      const c: Candidate = {
        kind: 'unit',
        score: u.members.some((m) => m.recentFrom !== undefined) ? Infinity : u.worth / u.net,
        cost: u.cost,
        id: u.members[0]!.id,
        value: u.value,
        focus: false,
        borders: 0,
        run: () => {
          if (u.conceded) return;
          const recent = u.members.some((m) => m.recentFrom !== undefined);
          // #201, ahead: held for the worst case before any capture, completions included — no
          // waiting behind the expansion share.
          const pending =
            holdPasses !== 'worst' && !unitsDue && expansionLeft > 0 && u.worth < topValue && !recent ? Math.max(0, floor - expansionSpent) : 0;
          const cost = u.members.filter((m) => !heldBorders.has(m.id)).reduce((n, m) => n + m.holdCost, 0);
          if (cost <= ps.budget && cost > ps.budget - pending) {
            waiting.push(u);
            rationale.push(
              `Hold ${u.members.map((m) => label(m.id)).join(', ')} after this turn's bonus completions (needs ${cost}, protects +${u.value}): a completion worth up to +${topValue} may go first, but the hold is funded before any capture that completes nothing.`,
            );
            return;
          }
          fundOrConcede(u);
        },
      };
      candidates.push(c);
      unitOf.set(c, u);
    }
    // PLAN-TEAMS C3.4: a capture of a player my teammate attacks this turn ranks above an equal one.
    const teamFocused = (c: Candidate) => Number(c.owner !== undefined && pc.teamFocus.has(c.owner));
    /** #417: the 1v1 race's tier: 0 a held bonus's gate or my commander's hold, 1 a race, 2 any other. */
    const raceTier = (c: Candidate) => (c.kind === 'unit' || (c.kind === 'hold' && c.critical) ? 0 : c.kind === 'race' ? 1 : 2);
    const ahead = (a: Candidate, b: Candidate) =>
      Number(b.focus) - Number(a.focus) ||
      // #420: a hold sized only on the fog prior ranks after every capture.
      Number(a.prior !== undefined) - Number(b.prior !== undefined) ||
      // #417, the 1v1 race: held-bonus gates and my commander's hold, then the races, then everything else.
      (races.length ? raceTier(a) - raceTier(b) : 0) ||
      // #201: ahead, every held bonus is held for the worst case before any capture (said below).
      (holdPasses === 'worst' ? Number(b.kind === 'unit') - Number(a.kind === 'unit') : 0) ||
      (oneVsOne ? Number(a.kind === 'advance' || a.kind === 'stage') - Number(b.kind === 'advance' || b.kind === 'stage') : 0) ||
      b.score - a.score;
    const after = (a: Candidate, b: Candidate) =>
      a.cost - b.cost || a.borders - b.borders || rank[a.kind] - rank[b.kind] || a.id - b.id;
    candidates.sort((a, b) => ahead(a, b) || teamFocused(b) - teamFocused(a) || after(a, b));
    for (const c of candidates) {
      if (c.prior === undefined) continue;
      const passed = candidates.filter((d) => d.kind !== 'hold' && d.kind !== 'unit' && d.score < c.score);
      if (!passed.length) continue;
      const b = borders.get(c.id)!;
      rationale.push(
        `Hold ${label(c.id)} after the captures (#420): it needs ${c.cost} only against player ${b.player}'s ~${b.deploy}, the fog prior; against the stacks beside it plus the ~${c.prior} the evidence gives, it holds as it stands.`,
      );
    }
    if (pc.teamFocus.size)
      for (const [i, c] of candidates.entries()) {
        if (!teamFocused(c)) continue;
        const passed = candidates.slice(i + 1).find((d) => !teamFocused(d) && ahead(c, d) === 0 && after(c, d) > 0);
        if (passed) rationale.push(teamFocusLine(pc, c, passed));
      }
    if (holdPasses === 'worst' && candidates.some((c) => c.kind === 'unit'))
      rationale.push(
        `Ahead (#201): every held bonus is held for the worst case (each threatened border against the whole deploy) before any capture, completions included — the leader takes the option that still works when the opponent guesses right.`,
      );
    // #101: completions and advances keep the slots their scores give them, but fill them
    // closest to completion first.
    if (committing) {
      const order = new Map(byCloseness.map((p, i) => [p.bonusId, i]));
      for (const kind of ['complete', 'advance'] as const) {
        const slots = candidates.flatMap((c, i) => (c.kind === kind ? [i] : []));
        const sorted = slots.map((i) => candidates[i]!).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
        slots.forEach((i, k) => (candidates[i] = sorted[k]!));
      }
    }
    // #421: a stockpile spend runs before every other capture; the holds keep their places.
    if (candidates.some((c) => c.spend)) {
      const spends = candidates.filter((c) => c.spend);
      const rest = candidates.filter((c) => !c.spend);
      const at = rest.findIndex((c) => c.kind !== 'hold' && c.kind !== 'unit');
      candidates.splice(0, candidates.length, ...(at < 0 ? [...rest, ...spends] : [...rest.slice(0, at), ...spends, ...rest.slice(at)]));
    }
    // A held-bonus unit that pays for itself is funded before any capture that completes
    // no bonus (an advance or a break, unless focused): at the first such capture, every
    // unit still pending runs first, with the completions that outscore the weakest of them.
    const done = new Set<Candidate>();
    // Rule 1h.3: a completion that outscores a pending unit per army still must not starve
    // it. When completing it first leaves too little to fund units it could have, it runs
    // only if its bonus earns more than those units; otherwise it waits until they are funded.
    const postponed: Candidate[] = [];
    const unitNeed = (u: Unit) => u.members.filter((m) => !heldBorders.has(m.id)).reduce((n, m) => n + m.holdCost, 0);
    /** The units `b` armies fund, taken in order (a unit that does not fit is skipped). */
    const fundable = (us: Unit[], b: number) =>
      us.filter((u) => {
        const need = unitNeed(u);
        // Under Local Deployment (#122) only what may be deployed on its borders counts (its own
        // pool and the free armies): a unit that is a near miss already is not starved by a capture.
        if (need > b || (local && need > leftFor(u))) return false;
        b -= need;
        return true;
      });
    const run = (c: Candidate) => {
      done.add(c);
      const pending =
        c.kind === 'complete' && !c.focus
          ? [...waiting, ...candidates.filter((d) => d.kind === 'unit' && !done.has(d)).map((d) => unitOf.get(d)!)].filter(
              (u) => !u.conceded,
            )
          : [];
      if (!pending.length) return c.run();
      const before = fundable(pending, ps.budget);
      const restore = snapshot();
      const spent = expansionSpent;
      const left = expansionLeft;
      c.run();
      const after = new Set(fundable(pending, ps.budget));
      // #602: a unit that pays only for its hub share and is already floored stays floored either way (it is never
      // conceded); it cannot be starved, so it never holds a completion back (owner, 2026-11-27).
      const starved = before.filter((u) => !after.has(u) && !(u.hubOnly && u.floored));
      const lost = starved.reduce((n, u) => n + u.value, 0);
      // #122: a starved unit that cannot even be kept short (near miss, floor) is conceded. Waiting
      // costs the completion one turn of its value; conceding a held bonus loses its value every
      // turn until it is retaken — counted over PAYBACK_TURNS, the horizon every payback test
      // uses. So the completion goes first only when its one turn earns more than that.
      // Under Local Deployment only what may be deployed on its borders counts (pools respected).
      const kept = starved.map((u) => keptShort(u, local ? Math.min(ps.budget, leftFor(u)) : ps.budget));
      const conceding = starved.filter((_, i) => !kept[i]).reduce((n, u) => n + u.value, 0);
      // Units only left short (a near miss, a floor) still stand: the completion goes first when it
      // earns more than they are worth, or — when each stays a near miss — pays for itself within a
      // turn (#122: a +3 for 3 armies was deferred so a near miss could be topped up to sure).
      const first =
        conceding > 0
          ? c.value > paybackTurns * conceding
          : c.value > lost || (kept.every((k) => k === 'near') && c.cost <= c.value);
      if (!starved.length || first) return;
      restore();
      expansionSpent = spent;
      expansionLeft = left;
      postponed.push(c);
      rationale.push(
        `Complete bonus ${bonusName(c.id)} (${worthOf.get(c.id) ?? `+${c.value}`}) only after holding ${starved.map((u) => `${bonusName(u.bonusId)} (+${u.value})`).join(', ')}: completing it first would leave too little to hold ${starved.length === 1 ? 'it' : 'them'}, ${conceding > 0 ? `and waiting a turn costs +${c.value} once while losing ${starved.length === 1 ? 'it' : 'them'} costs +${conceding} every turn until retaken` : 'and it earns no more'}.`,
      );
    };
    const runPostponed = () => {
      for (const c of postponed.splice(0)) c.run();
    };
    /** #215, rule 0p.1: the contested units were held whole (where they fit) before the first advance. */
    let contestedDue = false;
    /** Lost 1v1 (2026-11-27): the floored units took what was left before the first advance. */
    let flooredDue = false;
    /** #275 (b): the contested units facing an untrusted opponent were held whole (where they fit) before the first capture. */
    let untrustedDue = false;
    candidates.forEach((c, i) => {
      if (done.has(c)) return;
      // #275 (b): while an opponent's estimate is untrusted, a contested held bonus whose border faces
      // it is held whole before any capture (a +1 expansion once went ahead of the gate it left to fall).
      if (c.kind !== 'unit' && !c.focus && !untrustedDue) {
        untrustedDue = true;
        settleContested('untrusted');
      }
      // #215, rule 0p.1: an advance ranks below every hold, a contested held bonus's included
      // (#118 lets the captures go first, but in a 1v1 in contact not one that completes nothing):
      // live, a +4 bonus's one border was left to fall while 15 went to a bonus 47 armies from done.
      if (oneVsOne && (c.kind === 'advance' || c.kind === 'stage' || c.kind === 'race') && !c.focus && !contestedDue) {
        contestedDue = true;
        settleContested(true);
      }
      // Lost 1v1 (2026-11-27): a home bonus that cannot be held whole was floored and the rest went to a
      // bonus 21 armies from done; the opponent broke it with one stack. In a 1v1 in contact the floored
      // units' borders take what is left before any advance that completes nothing (a #417 race still
      // goes first: it ranks ahead of the holds by the owner's decision).
      if (oneVsOne && (c.kind === 'advance' || c.kind === 'stage') && !c.focus && !flooredDue) {
        flooredDue = true;
        settleContested('floored');
      }
      if (completesNothing(c) && !c.focus && !unitsDue) {
        unitsDue = true;
        // Those waiting for the expansion share outscore everything still to run.
        for (const u of waiting.splice(0)) fundOrConcede(u);
        const pending = candidates.filter((d) => d.kind === 'unit' && !done.has(d));
        if (pending.length) {
          const bar = Math.min(...pending.map((d) => d.score));
          for (const d of candidates.slice(i + 1))
            if (!done.has(d) && (d.kind === 'unit' || (d.kind === 'complete' && d.score > bar))) run(d);
        }
        runPostponed();
        garrisonCompleted();
      }
      // #128: a hold deferred for the expansion share is not then starved by a capture that
      // completes nothing: when this one leaves too little for a hold still waiting, it is undone,
      // the waiting holds are funded first, and it runs again on what is left (if it still fits).
      const owed = deferred.filter((t) => !heldBorders.has(t.id) && !conceded.has(t.id));
      if (completesNothing(c) && !c.focus && owed.length) {
        const restore = snapshot();
        const spent = expansionSpent;
        const left = expansionLeft;
        run(c);
        // Every owed hold must fit what is left together, not each on its own: two holds of 4
        // with 5 left both pass alone, and the second would be conceded later.
        if (owed.every((t) => t.holdCost <= roomAt(t.id)) && owed.reduce((n, t) => n + t.holdCost, 0) <= ps.budget)
          return garrisonCompleted();
        restore();
        expansionSpent = spent;
        expansionLeft = left;
        for (const t of owed)
          if (t.holdCost <= roomAt(t.id) && !overCap(t)) {
            rationale.push(
              `Hold ${label(t.id)} now after all: the capture that would have gone first completes no bonus and would leave too little to hold it later.`,
            );
            hold(t);
            heldBorders.add(t.id);
          }
      }
      run(c);
      garrisonCompleted();
    });
    unitsDue = true;
    for (const u of waiting.splice(0)) fundOrConcede(u);
    runPostponed();
    garrisonCompleted();
    for (const t of deferred) {
      if (heldBorders.has(t.id)) continue;
      const room = roomAt(t.id);
      if (t.holdCost > room || overCap(t)) concedePending(t, room, t.holdCost <= room);
      else hold(t);
    }
    // #215 review: a parked concession is unlocked now unless this turn's captures complete a bonus
    // it is in (rule 1c keeps that one, locked, and the leftover garrisons it).
    for (const x of [...parked].sort(byNum)) {
      if (heldBorders.has(x) || !conceded.has(x)) continue;
      const holdings = new Set([...mine, ...captured]);
      const completes = g.map.bonuses.some((b) => {
        const ts = bonusTs.get(b.id)!;
        return b.value > 0 && ts.includes(x) && ts.every((y) => holdings.has(y)) && !ts.every((y) => mineSet.has(y));
      });
      if (!completes) unlockPending(x);
    }
    // #215: a break or counter tried while a pending hold still locked its source runs again, in
    // its order, once the greedy step has conceded and unlocked that hold: the border's armies
    // attack out before rule 1b withdraws them (one already taken returns at once).
    if (unlocked.size)
      for (const c of candidates)
        if (c.target !== undefined && !captured.has(c.target) && targets.get(c.target)?.sources.some((x) => unlocked.has(x))) c.run();
    // #285: a contested held bonus's borders facing one enemy stack take it when that costs less.
    captureInsteadOfHold(pc, ps, book, threats, hd, tgt, caps);
    settleContested();
    // #272: a conceded border attacks out for a free step into a bonus before it withdraws (and
    // before rule 1c re-values the borders, so one whose bonus this completes is kept).
    attackOutOfConceded(pc, ps, book, hd, tgt, caps);
    // #431: a doomed conceded stack with nowhere to withdraw to attacks out or merges instead of standing.
    doomedConcededOut(pc, ps, book, hd, tgt, caps, threats);
    reconsider();
    withdraw();
  } else {
    // #275 (b): as under `balanced`, the gate facing an untrusted opponent before any capture.
    settleContested('untrusted');
    for (const p of byCloseness) {
      complete(p);
      garrisonCompleted();
    }
    // #439: the neutral in between toward a single-territory bonus two moves away, before any advance.
    if (goal !== 'complete-bonus')
      for (const st of stages) {
        bound(st.bonusId === bind?.bonusId, () => stageTwoMove(pc, ps, st, gainWith, tryExpand));
        garrisonCompleted();
      }
    for (const p of byCloseness) {
      bound(otherBonus(p), () => advance(p));
      garrisonCompleted();
    }
    // #285: as under `balanced`.
    captureInsteadOfHold(pc, ps, book, threats, hd, tgt, caps);
    settleContested();
    // #272: a conceded border attacks out for a free step into a bonus before it withdraws (and
    // before rule 1c re-values the borders, so one whose bonus this completes is kept).
    if (acting) attackOutOfConceded(pc, ps, book, hd, tgt, caps);
    // #431: as under `balanced`.
    if (acting) doomedConcededOut(pc, ps, book, hd, tgt, caps, threats);
    reconsider();
    if (acting) withdraw();
  }

  // #203: a lead step the bonus passes did not take is an ordinary enemy territory again: out of
  // the targets (rule 4e's fallback, the card-piece pass and the lead strikes size it their own
  // way), its sure cost and sizing gone with it.
  for (const t of [...leadSteps.keys()])
    if (!captured.has(t)) {
      targets.delete(t);
      leadSteps.delete(t);
    }

  // ---- pass 3: other expansion ----
  if (goal !== 'complete-bonus') {
    // #281 (the owner's extension): empty enemy territories, with the guard off, are cheap expansion.
    const empties = addEmptyEnemyTargets(pc, ps, tgt);
    const eligible = [...targets.values()]
      // #125: a member of an uneconomic bonus is still a territory worth its per-territory income.
      .filter((t) => !captured.has(t.id) && plainEligible(pc, tgt, t.id, t.enemy));
    const plainScore = plainOrderCosts(pc, tgt, eligible.map((t) => t.id));
    // #969: a capture with no bonus progress or break that an enemy stack beside it can take back next turn ranks
    // after every one none can (plan/exposed.ts).
    const exposed = exposedPlain(pc, ps, threats, tgt, eligible.map((t) => t.id), tgt.survivorsOf);
    const plainKey = (a: (typeof eligible)[number], b: (typeof eligible)[number]) => plainScore.get(a.id)! - plainScore.get(b.id)! || a.cost - b.cost || a.id - b.id;
    // The leftover's expansion stack follows the order without the exposure key (rideFirst).
    keepRide(ps, RIDE_PLAIN, [...eligible].sort(plainKey).map((t) => t.id), exposed);
    for (const t of exposed) ps.exposedRanked.add(t);
    const rest = eligible
      .filter((t) => !(exposedSkip(pc) && exposed.has(t.id)))
      .sort((a, b) => Number(exposed.has(a.id)) - Number(exposed.has(b.id)) || plainKey(a, b));
    // Rule 4c: plain expansion never lowers income (a capture completing a negative bonus).
    // #416: the nearest bonus's own members are its steps; everything else waits under #319's bind.
    const nearestTs = bind ? new Set(bonusTs.get(bind.bonusId)) : undefined;
    for (const t of rest) bound(nearestTs?.has(t.id) ?? true, () => {
      // #978: an earlier plan of this turn found it retaken for free (a no-progress step lost next turn for sure).
      if (freeSkipped(tgt, rationale, t.id)) return;
      const gain = gainWith([t.id]);
      if (gain < 0 && !inFocus(t.id)) return;
      if (tgt.emptyEnemies.has(t.id)) {
        // #281: never one lowering income, focused or not; sized for its owner's deploy (#120).
        if (gain >= 0) tryEmptyEnemy(pc, ps, book, tgt, caps, t.id);
        return;
      }
      // #125: its own economy test. A member of an economic bonus is judged by that bonus; any
      // other capture pays for the armies it loses with the income it adds within PAYBACK_TURNS,
      // and one that adds none may lose at most PLAIN_EXPANSION_LOSS.
      {
        const refused = plainEconomy(pc, tgt, t.id, gain);
        if (refused) {
          const { lost, worth } = refused;
          const reach = Math.max(...neighborsOf(g, t.id).filter((x) => avail.has(x)).map((x) => (avail.get(x) ?? 0) + roomAt(x)));
          if (reach >= t.cost)
            rationale.push(
              worth > 0
                ? `Do not expand into ${label(t.id)}: it adds +${worth} a turn and loses ~${lost} armies, more than ${pc.capturePaybackTurns} turns of it pay back.`
                : `Do not expand into ${label(t.id)}: it adds no income and loses ~${lost} armies (more than ${PLAIN_EXPANSION_LOSS}), in no bonus worth completing.`,
            );
          return;
        }
      }
      // #281 × #282: a denial is never sourced from the territory my commander walks from (its transit hold).
      // #426: a no-loss capture in a bonus too costly to finish says why it is taken all the same.
      const reason = onlyNoLoss(pc, tgt, t.id)
        ? `expands territory: a no-loss capture (its defenders kill none of the attackers; what lands stays mine), so the cost of finishing its bonus does not stop it (#426)`
        : 'expands territory';
      if (tgt.denials.has(t.id)) withoutTransit(pc, tgt, t.id, () => tryExpand(t.id, reason));
      else tryExpand(t.id, reason);
    });
    dropEmptyEnemyTargets(ps, tgt, empties);
  }

  // ---- 4e. never stand still (#104, #107), the contact fallback (plan/stand-still.ts) ----
  const { saveStep, standStill } = neverStandStill(pc, ps, book, threats, hd, tgt, caps);

  // ---- 4g. a capture worth a card piece (#127) ----
  // Any capture this turn earns the turn's card pieces. With none planned (every goal but
  // `complete-bonus`; not while the 1v1 strike stack, rule 0p.3c, is contact's answer), the capture
  // losing the fewest armies (the defenders' kills on its attackers) is taken when that loss is no
  // more than the pieces are worth (`cardPieceValue`) — neutrals before players' territories, then
  // the cheapest, then id — with the usual sizing, every source keeping what holds it, never one
  // lowering income. A capture #978 left out (a stack beside it retakes it for free) comes only when none of those
  // is taken: all it sends dies on the retake, so that is its loss (cheapest first, then id); its #978 line goes.
  const pieceValue = opts.cardPieceValue ?? 0;
  if (pieceValue > 0 && goal !== 'complete-bonus' && captured.size === 0 && !(auto && profile.format === '1v1' && goal !== 'defend' && facing.size > 0)) {
    const loss = (t: number) => straightKills(defendersAt(t), rates.defensiveKillRate);
    const eligible = (tg: { id: number }) => !captured.has(tg.id) && !spared.has(tg.id) && gainWith([tg.id]) >= 0;
    const candidates = [...targets.values()]
      .filter((tg) => eligible(tg) && !tgt.freeSkips.has(tg.id) && loss(tg.id) <= pieceValue)
      .sort((a, b) => loss(a.id) - loss(b.id) || Number(a.enemy) - Number(b.enemy) || a.cost - b.cost || a.id - b.id);
    for (const tg of candidates) {
      const reason = `a capture earns this turn's card pieces, worth ~${pieceValue} armies, and this one loses ~${loss(tg.id)} (#127)`;
      if (tryCapture(tg.id, reason)) break;
    }
    if (captured.size === 0 && input.freeSkipPieces) {
      const skipped = [...targets.values()]
        .filter((tg) => tgt.freeSkips.has(tg.id) && eligible(tg) && tg.cost <= pieceValue)
        .sort((a, b) => a.cost - b.cost || a.id - b.id);
      for (const tg of skipped) {
        const reason = `a capture earns this turn's card pieces, worth ~${pieceValue} armies; the stacks beside it will likely retake it, losing the ${tg.cost} sent (#127, #978)`;
        const restore = snapshot();
        if (!tryCapture(tg.id, reason)) continue;
        const sent = ps.moves.filter((m) => m.kind === 'attack' && m.to === tg.id).reduce((n, m) => n + m.armies, 0);
        if (sent > pieceValue) {
          // Sized above the pieces' worth after all: undone, and the step stays skipped.
          restore();
          continue;
        }
        const line = tgt.freeSkips.get(tg.id)!;
        const at = rationale.indexOf(line);
        if (at >= 0) rationale.splice(at, 1);
        break;
      }
    }
  }

  // ---- 4h. the army cap prices idle armies (#253, plan/cap-spend.ts) ----
  spendUnderCap(pc, ps, book, threats, hd, tgt, caps);

  // ---- rule 4c's guard: planned captures never lower next income (#70) ----
  // Known limit: dropping a capture rewinds its attacks, `avail`, `captured`, `survivorsAt` and
  // its own move/rationale/warning lines, but decisions made while it was assumed are not
  // re-checked: an earlier R3 `defensible()` may have counted its survivors, `anchor` may still
  // name its source, and a "Keep X (not conceded): this turn's captures complete ..." line may
  // cite a completion that no longer happens. Only maps with overlapping negative bonuses reach
  // this path (elsewhere no capture lowers income).
  {
    const order = captureOrder.filter((t, i) => captured.has(t) && captureOrder.lastIndexOf(t) === i);
    /** The negative bonuses `t` helps complete in the plan as it stands, as "name value". */
    const negativesOf = (t: number) =>
      completedBy(heldNow())
        .filter((id) => g.bonusById.get(id)!.value < 0 && bonusTs.get(id)!.includes(t))
        .map((id) => `${bonusName(id)} ${g.bonusById.get(id)!.value}`);
    let gain = incomeGain(heldNow());
    for (const t of [...order].reverse()) {
      if (gain >= 0) break;
      const after = incomeGain(new Set([...mine, ...captured].filter((x) => x !== t)));
      if (after <= gain) continue;
      // Kept: a focused bonus, a staging step (rule c), a commander strike, finishing off.
      if (inFocus(t) || staged.has(t) || strikes.has(t) || worstCase.has(t)) continue;
      const negatives = negativesOf(t);
      captureUndo.get(t)!();
      captured.delete(t);
      survivorsAt.delete(t);
      combined.delete(t);
      for (let i = moves.length - 1; i >= 0; i--) if (moves[i]!.kind === 'attack' && moves[i]!.to === t) moves.splice(i, 1);
      const attack = `Attack ${label(t)} `;
      for (let i = rationale.length - 1; i >= 0; i--) if (rationale[i]!.startsWith(attack)) rationale.splice(i, 1);
      for (let i = warnings.length - 1; i >= 0; i--)
        if (
          warnings[i]!.startsWith(`Attack on enemy ${label(t)} `) ||
          warnings[i]!.startsWith(`${label(t)} can be retaken `) ||
          warnings[i]!.startsWith(`The capture of ${label(t)} combines `)
        )
          warnings.splice(i, 1);
      rationale.push(
        `Drop the attack on ${label(t)}: it completes ${negatives.join(', ')}, and next income would fall below the ${nextIncomeWith(0)} it is without these captures (next income ${nextIncomeWith(gain)} → ${nextIncomeWith(after)} without it); its armies stay where they are.`,
      );
      gain = after;
    }
    if (gain < 0) {
      const kept = order.flatMap((t) => {
        const negs = captured.has(t) ? negativesOf(t) : [];
        if (!negs.length) return [];
        // Dropping it would not raise income: it also completes a positive bonus (rule 4c(a)).
        const positives = completedBy(heldNow()).filter(
          (id) => g.bonusById.get(id)!.value > 0 && bonusTs.get(id)!.includes(t),
        );
        const why = inFocus(t)
          ? 'focused'
          : staged.has(t)
            ? `stages bonus ${bonusName(staged.get(t)!)}`
            : strikes.has(t)
              ? 'a commander strike'
              : worstCase.has(t)
                ? 'finishing off a player'
                : positives.length
                  ? `completes bonus ${positives.map(bonusName).join(', ')}`
                  : 'dropping it would not raise income';
        return [`${label(t)} (${negs.join(', ')}; ${why})`];
      });
      warnings.push(
        `This plan lowers next income from ${nextIncomeWith(0)} to ${nextIncomeWith(gain)}: its captures complete negative bonuses — ${kept.join('; ')}.`,
      );
    }
  }

  // Rule 1c again (#122): a capture made after the first reconsideration (pass 3, rule 4e's
  // fallback) may complete a bonus too, and its conceded borders are kept the same way.
  reconsider();

  /** Territories locked before the leftover deploy: holds, kept and standing borders, withdrawals. */
  const holdLocked = new Set(locked);
  /** A territory the plan has not given up (or gave up but whose garrison may still hold it). */
  // #431: a border a doomed stack left gets no leftover, whatever else it is.
  const open = (id: number) => (!conceded.has(id) || mayHold.has(id)) && !ps.doomedOut.has(id);
  /** Armies that stay on a border after its deploys, outgoing moves and incoming withdrawals. */
  const stays = (id: number) => avail.get(id)! + guardAt(id) + (incoming.get(id) ?? 0);
  // ---- #265: a combined capture leaves armies on a weak member of a bonus it completes (plan/captures.ts) ----
  caps.rebalanceCombined(completedMembers(pc, ps, threats, open, stays).weakMember, stays);
  // ---- concentrate (#72, rule 0p.3c): the 1v1 strike stack's border (plan/strike.ts) ----
  const { stack, smallExpansion } = chooseStrikeStack(pc, ps, book, threats, open, stays);
  // ---- 5. the leftover deploy (plan/leftover.ts) ----
  // ---- #276: guard off — the second line's shortfall, before the leftover (plan/guard-off.ts) ----
  fillSecondLine(pc, ps, book);
  /** The deploys before the leftover: rule 5b's sources are the territories it reached. */
  const beforeLeftover = new Map(ps.deployed);
  // #953: sure captures the leftover pays for, once its holds are paid (plan/sure-leftover.ts); #416: plain
  // expansion too, so under #319's bind it leaves the stacks beside the nearest bonus alone.
  const sureSkip = new Set(stack ? [stack.id] : []);
  const sure = sureLeftoverOn(pc)
    ? (whole: number) => bound(false, () => sureLeftoverCaptures(pc, ps, book, threats, hd, tgt, caps, stays, sureSkip, whole))
    : undefined;
  const leftover = leftoverDeploy(pc, ps, book, threats, hd, tgt, saveStep, stack, open, stays, sure);
  let { strikeStack } = leftover;
  const { poolDeployed, staging, offered } = leftover;
  // #235: the Standing-still warning names the source the leftover actually stages on.
  // Found by its text: earlier warnings may have been spliced out since (a revival, a dropped capture).
  if (staging && standStill && staging.t === standStill.t && staging.from !== standStill.named) {
    const at = ps.warnings.indexOf(standStill.text);
    if (at >= 0) ps.warnings[at] = standStill.restate(staging.from);
  }

  // The stack exists whether or not a leftover reached it (#102): holds and captures may take the
  // whole income, and an 80-stack must not stand idle for want of one spare army.
  if (stack && !strikeStack) strikeStack = { ...stack, deployed: 0 };

  // ---- spend the strike stack (#102) (plan/strike.ts) ----
  spendStrikeStack(pc, ps, input, book, threats, tgt, caps, strikeStack, poolDeployed, holdLocked, smallExpansion);

  // A kept border the leftover could not make safe: the completed bonus can fall with it.
  for (const t of [...kept].sort(byNum)) {
    const b = borders.get(t)!;
    const stays = avail.get(t)! + guardAt(t) + (incoming.get(t) ?? 0);
    const take = toTake(stays + unitsAt(t));
    if (take !== null && take <= b.threat)
      warnings.push(
        `${label(t)} is kept for the bonus this turn completes, but its ${stays} armies need only ${take} to take against the ~${b.threat} threat: the bonus can fall next turn.`,
      );
  }

  // ---- No-Split: every order carries the whole stack (#124) ----
  // An order already sends everything on its source when it is planned; a deploy that reached the
  // source afterwards (the leftover, a Local Deployment pool) leaves with it too.
  if (noSplit)
    for (const m of moves) {
      const extra = avail.get(m.from)!;
      if (extra <= 0) continue;
      const was = m.armies;
      avail.set(m.from, 0);
      m.armies += extra;
      const at = moves.filter((o) => o.kind === 'attack' && o.to === m.to);
      if (m.kind === 'transfer') incoming.set(m.to, (incoming.get(m.to) ?? 0) + extra);
      else if (at[at.length - 1] === m) {
        // The attack that moves in: more survivors, against what the attacks before it leave.
        const before = at.slice(0, -1).reduce((n, o) => n + straightKills(o.armies, rates.offensiveKillRate), 0);
        if (survivorsAt.has(m.to)) survivorsAt.set(m.to, survivorsAt.get(m.to)! + extra);
        m.winChance = chanceOf(m.armies, Math.max(0, defenceAt(m.to) - before));
      } else {
        // A softener: its survivors come home.
        incoming.set(m.from, (incoming.get(m.from) ?? 0) + extra);
        const before = at.slice(0, at.indexOf(m)).reduce((n, o) => n + straightKills(o.armies, rates.offensiveKillRate), 0);
        if (straightKills(m.armies, rates.offensiveKillRate) >= defenceAt(m.to) - before)
          warnings.push(
            `No-Split: ${label(m.from)}'s deploys leave with its softening attack on ${label(m.to)}, which may then take it alone; the attacks after it would then move in as transfers.`,
          );
      }
      // Its rationale line names the new size.
      const heads = (n: number) => [
        `Attack ${label(m.to)} from ${label(m.from)} with ${n}`,
        `Attack ${label(m.to)} from the strike stack ${label(m.from)} with ${n}`,
        `Withdraw ${n} from ${label(m.from)} to ${label(m.to)}`,
      ];
      const old = heads(was);
      const r = rationale.findIndex((l) => old.some((h) => l.startsWith(h) && /^[:,( ]/.test(l.slice(h.length))));
      if (r >= 0) {
        const i = old.findIndex((h) => rationale[r]!.startsWith(h) && /^[:,( ]/.test(rationale[r]!.slice(h.length)));
        rationale[r] = `${heads(m.armies)[i]}${rationale[r]!.slice(old[i]!.length)}`;
      }
      rationale.push(
        `No-Split: the ${extra} deployed on ${label(m.from)} after its order was planned leave with it (${m.kind === 'attack' ? 'attacking' : 'moving to'} ${label(m.to)} with ${m.armies}, the whole stack).`,
      );
    }

  // ---- #167: lead strikes (plan/strike.ts) ----
  const { leadSpareFor } = leadStrikes(pc, ps, book, threats, hd, tgt, caps, holdLocked, strikeStack);

  // ---- 5b. a neutral the leftover pays for (#218) (plan/after-leftover.ts) ----
  // The strike stack concentrates for its strike, and a step's source saves toward it: neither spends.
  const keepWhole = new Set([...(strikeStack ? [strikeStack.id] : []), ...(staging ? [staging.from] : [])]);
  // #416: rule 5b is plain expansion too: under #319's bind it leaves the stacks beside the nearest bonus alone.
  const takenAfter = bound(false, () => afterLeftoverCaptures(pc, ps, book, threats, hd, tgt, caps, beforeLeftover, keepWhole, poolDeployed));
  // #288: the rest of the leftover offered to another capture rides the expansion stack's attacks
  // after all when rule 5b took nothing from where it was offered.
  if (offered && !moves.some((m) => m.kind === 'attack' && m.from === offered.at && takenAfter.includes(m.to))) offered.revert();

  // ---- efficient sizes (S2) ----
  // An attack below its next kill breakpoint is topped up to it from armies that would sit
  // idle on its source — never from a hold, a conceded border, my commander's territory, or
  // a source still facing an enemy after this turn's captures — when the extra kill can matter:
  // the target is a player's (its owner may reinforce it) or the attack is not certain.
  // Otherwise an attack between breakpoints is named as wasting armies.
  const rounding = s.roundingMode ?? 'StraightRound';
  const killsBy = (n: number) => guaranteedKills(n, rates.offensiveKillRate, luck, rounding);
  /**
   * Armies on `src` that would sit idle: none on a hold, a conceded border, my commander's
   * territory, or a border still facing an enemy once this turn's captures land (what stays
   * there defends it).
   */
  const idleAt = (src: number): number => {
    if (!mineSet.has(src) || holdLocked.has(src) || conceded.has(src) || myCommanders.has(src)) return 0;
    if (borderAt(src, (x) => captured.has(x))) return 0;
    // #172: nor what a stack two steps away needs it to keep.
    const far = twoStepKeep(src);
    if (far > 0) twoStepBound.add(src);
    // #179: nor what covers a finished-off player's exit.
    return Math.max(0, avail.get(src)! - Math.max(far, coverOf(src)));
  };
  /**
   * #120: armies on `src` beyond what holds it once this turn's captures land — none on a hold, a
   * conceded border or the strike stack; on my commander's territory, or a border that cannot hold
   * on what it has, none either (keepFor keeps everything there).
   */
  const spareBeyondHold = (src: number): number => {
    if (!mineSet.has(src) || holdLocked.has(src) || conceded.has(src)) return 0;
    // #172: the larger of its one-step hold and what a stack two steps away needs it to keep.
    const near = keepFor(src, () => false);
    const far = twoStepKeep(src);
    if (far > near) twoStepBound.add(src);
    return Math.max(0, avail.get(src)! - Math.max(near, far));
  };
  /** The plain "assumes its owner does not reinforce" warning on an attack on `t`. */
  const assumes = (t: number) => `Attack on enemy ${label(t)} assumes its owner does not reinforce it first.`;
  // No-Split (#124): every attack already sends its whole stack; there is nothing to top up or trim.
  for (const m of noSplit ? [] : moves) {
    if (m.kind !== 'attack' || combined.has(m.to)) continue;
    // Sized for a worst case already (finishing a player off, fog pressure, a commander strike).
    const worst = worstCase.has(m.to) || strikes.has(m.to);
    const d = defenceAt(m.to);
    const chance = m.winChance ?? chanceOf(m.armies, d);
    const enemyTarget = state.get(m.to)?.owner.kind === 'player';
    // #120: an attack on a player's territory is sized for its defenders plus what its owner may
    // deploy there first, when armies beyond what holds the source cover it.
    const extra = enemyTarget && !worst ? reinforcementAt(m.to) : 0;
    const full = extra > 0 ? costAt(m.to, d + extra) : null;
    if (full !== null && full > m.armies && full - m.armies <= spareBeyondHold(m.from)) {
      const before = m.armies;
      const add = full - before;
      avail.set(m.from, avail.get(m.from)! - add);
      m.armies = full;
      m.winChance = chanceOf(full, d);
      worstCase.set(m.to, d + extra);
      if (survivorsAt.has(m.to)) survivorsAt.set(m.to, survivorsAt.get(m.to)! + add);
      const check = retakeChecks.get(m.to);
      const at = check?.warning === undefined ? -1 : warnings.indexOf(check.warning);
      if (check && at >= 0) {
        check.survivors += add;
        check.warning = retakeWarning(m.to, check.bonusId, check.survivors, check.counter);
        if (check.warning) warnings[at] = check.warning;
        else warnings.splice(at, 1);
      }
      const w = warnings.indexOf(assumes(m.to));
      if (w >= 0) warnings.splice(w, 1);
      const owner = (state.get(m.to)!.owner as { playerId: number }).playerId;
      rationale.push(
        `Size the attack on ${label(m.to)} from ${label(m.from)} up from ${before} to ${full} with ${add} idle armies there: ${full} take it even if player ${owner} deploys its ~${extra} there first (${d} + ${extra} defenders), and ${label(m.from)} still holds.`,
      );
      continue;
    }
    const next = nextBreakpoint(m.armies, rates.offensiveKillRate, luck, rounding);
    const add = next === null ? 0 : next - m.armies;
    if (next !== null && add > 0 && !worst && (enemyTarget || chance < 1) && add <= idleAt(m.from)) {
      const before = m.armies;
      avail.set(m.from, avail.get(m.from)! - add);
      m.armies = next;
      m.winChance = chanceOf(next, d);
      if (survivorsAt.has(m.to)) survivorsAt.set(m.to, survivorsAt.get(m.to)! + add);
      // A break's retake warning was judged on the survivors before the top-up: re-judge it.
      const check = retakeChecks.get(m.to);
      const at = check?.warning === undefined ? -1 : warnings.indexOf(check.warning);
      if (check && at >= 0) {
        check.survivors += add;
        check.warning = retakeWarning(m.to, check.bonusId, check.survivors, check.counter);
        if (check.warning) warnings[at] = check.warning;
        else warnings.splice(at, 1);
      }
      const why = enemyTarget ? 'its owner may reinforce it' : `the win chance rises from ${pct(chance)} to ${pct(m.winChance)}`;
      rationale.push(
        `Top up the attack on ${label(m.to)} from ${label(m.from)} from ${before} to ${next} with ${add} idle armies there: ${next} is the next efficient size, killing ${killsBy(next)} for sure instead of ${killsBy(before)} (${why}).`,
      );
      continue;
    }
    const kills = killsBy(m.armies);
    if (kills <= 0 || killsBy(m.armies - 1) < kills) continue;
    let b = m.armies - 1;
    while (b > 1 && killsBy(b - 1) === kills) b--;
    if (chanceOf(b, d) < chance) continue;
    rationale.push(
      `The attack on ${label(m.to)} from ${label(m.from)} sends ${m.armies}, but ${b} already kill ${kills} for sure: the other ${m.armies - b} add no kill (only survivors)${next !== null ? `; the next kill needs ${next}` : ''}.`,
    );
  }
  // ---- 6. transfers, #125 staging (plan/transfers.ts) ----
  transfers(pc, ps, book, threats, hd, caps, staging, tgt);
  // ---- B2 (T5): a truce's border cap (plan/relations.ts) ----
  applyBorderCaps(pc, ps, book, hd, ps.truce, threats);

  // ---- #226: a margin on attacks on a player from armies that would sit idle ----
  // An attack on a player's territory is sized to the kill count its defenders plus an ESTIMATED
  // deploy need (#120), and the estimate is a floor. Once the transfers have moved what they move,
  // the armies still on its source beyond what holds it (`spareBeyondHold`: none on a hold, a
  // conceded border or the strike stack; none either where rule 5's leftover went for a comfortable
  // margin, a hold or saving toward a step) would sit idle: they join the attack (the target with the
  // most defenders first, then id; No-Split already sends the whole stack).
  if (!noSplit) {
    const onPlayers = moves
      .filter((m) => m.kind === 'attack' && !combined.has(m.to) && state.get(m.to)?.owner.kind === 'player' && reinforcementAt(m.to) > 0)
      .sort((a, b) => defenceAt(b.to) - defenceAt(a.to) || a.to - b.to);
    for (const m of onPlayers) {
      // #226 review: rule 5 deployed the leftover there to defend it (a comfortable margin, a hold)
      // or to save toward a step: those armies are not idle, and the margin leaves the source alone.
      if (ps.leftoverKept.has(m.from)) continue;
      // #128, as the transfers keep it: a source beside an attack on a player that may fail keeps
      // what holds it against the threat there as if those attacks failed.
      const pending = neighborsOf(g, m.from).filter((x) => captured.has(x) && state.get(x)?.owner.kind === 'player');
      const ifFail = pending.length ? borderAt(m.from, () => false) : null;
      // #226 review: each such target's owner may move its stacks beside the target into it before
      // my attack runs (its stacks beside the source are in the threat already), so the attack
      // fails and the target then holds them too: the keep counts their movable armies (and units).
      const fromSide = new Set([m.from, ...neighborsOf(g, m.from)]);
      let reinforce = 0;
      const counted = new Set<number>();
      const movedIn: string[] = [];
      for (const x of pending) {
        const owner = (state.get(x)!.owner as { playerId: number }).playerId;
        let into = 0;
        for (const n of neighborsOf(g, x)) {
          const st = state.get(n);
          if (fromSide.has(n) || counted.has(n) || st?.owner.kind !== 'player' || st.owner.playerId !== owner || st.armies === null) continue;
          counted.add(n);
          into += Math.max(0, st.armies - guard) + unitsAt(n);
        }
        reinforce += into;
        if (into > 0) movedIn.push(`player ${owner} first moves the ${into} armies beside ${label(x)} into it`);
      }
      const keep128 = ifFail ? Math.max(0, threats.holdArmies(ifFail.threat + reinforce) - unitsAt(m.from)) : 0;
      const add = Math.min(spareBeyondHold(m.from), Math.max(0, hd.stayAt(m.from) - keep128));
      if (add <= 0) continue;
      const d = defenceAt(m.to);
      const before = m.armies;
      avail.set(m.from, avail.get(m.from)! - add);
      m.armies += add;
      m.winChance = chanceOf(m.armies, d);
      if (survivorsAt.has(m.to)) survivorsAt.set(m.to, survivorsAt.get(m.to)! + add);
      const check = retakeChecks.get(m.to);
      const at = check?.warning === undefined ? -1 : warnings.indexOf(check.warning);
      if (check && at >= 0) {
        check.survivors += add;
        check.warning = retakeWarning(m.to, check.bonusId, check.survivors, check.counter);
        if (check.warning) warnings[at] = check.warning;
        else warnings.splice(at, 1);
      }
      // The most its owner could deploy there first and still lose it to this attack.
      const fits = (x: number) => {
        const c = costAt(m.to, d + x);
        return c !== null && c <= m.armies;
      };
      let lo = 0;
      let hi = m.armies;
      if (!fits(0)) hi = -1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fits(mid)) lo = mid;
        else hi = mid - 1;
      }
      const covered = Math.max(0, hi);
      // #774: a lead step or lead strike was sized for its share of its owner's one deploy (below the
      // whole of it when the owner has several territories beside mine): the line names that share.
      // The margin itself is not capped there: the armies it adds would otherwise sit idle (measured:
      // capping it at the share left more opponents alive in the arena).
      const whole = reinforcementAt(m.to);
      const sharedAt = leadLever ? (leadSteps.get(m.to)?.extra ?? ps.leadStruck.get(m.to)) : undefined;
      const extra = sharedAt !== undefined && sharedAt < whole ? sharedAt : whole;
      if (hi >= extra) {
        worstCase.set(m.to, Math.max(worstCase.get(m.to) ?? 0, d + covered));
        const w = warnings.indexOf(assumes(m.to));
        if (w >= 0) warnings.splice(w, 1);
      }
      const owner = (state.get(m.to)!.owner as { playerId: number }).playerId;
      rationale.push(
        `Margin on the attack on ${label(m.to)} from ${label(m.from)} (#226): up from ${before} to ${m.armies} with the ${add} armies that would otherwise sit idle there (no hold needs them, even if the attack fails${movedIn.length ? `, or ${movedIn.join(' and ')}` : ''})${
          hi >= 0
            ? `: ${m.armies} take it even if player ${owner} deploys up to ${covered} there first, against the ~${extra} ${extra < whole ? `share of its ~${whole} deploy (#774)` : 'estimate'}, which is a floor`
            : ''
        }.`,
      );
    }
  }

  // ---- #240 review: a repulsed territory taken pending its sure size ----
  // Taken at its plain size because the sure size could not be funded when it was captured
  // (`ps.repulsedPending`): #120, the No-Split leftover and the #226 margin have now added what they
  // add. At its sure size it is sized for its owner's deploy (no "assumes" warning); still short, the
  // attack is dropped — a territory my attacks failed on is attacked only at the size that lands —
  // and its armies stay where they are.
  for (const t of [...ps.repulsedPending].sort(byNum)) {
    const rep = tgt.repulsed.get(t)!;
    if (!captured.has(t) || combined.has(t)) continue;
    const at = moves.filter((m) => m.kind === 'attack' && m.to === t);
    const sent = at.reduce((n, m) => n + m.armies, 0);
    if (sent >= rep.cost) {
      // #272 review: sized below its owner's deploy estimate, it stays an attack that assumes no more.
      if (!rep.sure) continue;
      worstCase.set(t, Math.max(worstCase.get(t) ?? 0, rep.defenders + rep.extra));
      const w = warnings.indexOf(assumes(t));
      if (w >= 0) warnings.splice(w, 1);
      continue;
    }
    // Every army the attack carries goes home, those #120 or the margin added included.
    for (const m of at) avail.set(m.from, avail.get(m.from)! + m.armies);
    captured.delete(t);
    survivorsAt.delete(t);
    for (let i = moves.length - 1; i >= 0; i--) if (moves[i]!.kind === 'attack' && moves[i]!.to === t) moves.splice(i, 1);
    const heads = [`Attack ${label(t)} `, `Size the attack on ${label(t)} `, `Top up the attack on ${label(t)} `, `Margin on the attack on ${label(t)} `];
    for (let i = rationale.length - 1; i >= 0; i--) if (heads.some((h) => rationale[i]!.startsWith(h))) rationale.splice(i, 1);
    for (let i = warnings.length - 1; i >= 0; i--)
      if (warnings[i]!.startsWith(`Attack on enemy ${label(t)} `) || warnings[i]!.startsWith(`${label(t)} can be retaken `))
        warnings.splice(i, 1);
    rationale.push(
      `Drop the attack on ${label(t)}: it could send only ${sent} by the end of the turn, short of the ${rep.cost} that take it ${rep.sure ? `even if player ${rep.player} deploys its ~${rep.extra} there first` : `against the ~${rep.extra} player ${rep.player} put there on those turns`}, and my attacks on it failed before, its owner reinforcing it (#240); its armies stay where they are.`,
    );
  }

  // ---- #970: an attack on a thin-read opponent's territory, sized for what the fog may hide (plan/thin-strikes.ts) ----
  // Its owner was read from under 0.4 of its frontier: the attack must take its defenders, its stacks beside it moving
  // in, a stack on each neighbour the fog hides and its deploy at the high end of its range. Short of that, idle armies
  // at its source top it up; else it is dropped (its armies stay) and planTurn plans the turn again without it.
  const thinDropped = new Map<number, string>();
  if (thinStrikesOn(opts) && !pc.custom) {
    const hit = [...new Set(moves.filter((m) => m.kind === 'attack').map((m) => m.to))].sort(byNum);
    for (const t of hit) {
      // A commander strike (rule 1s) is sized for its owner's whole deploy already, and decides games.
      if (strikes.has(t)) continue;
      const st = state.get(t);
      if (st?.owner.kind !== 'player' || !foe(st.owner.playerId)) continue;
      const read = thinReadOf(pc.estimates.get(st.owner.playerId));
      if (!read) continue;
      const sz = thinSizing({
        graph: g,
        territories: state,
        isMine: (x) => mineSet.has(x),
        guard,
        t,
        defenders: defenceAt(t),
        read,
        deployAt: (f) => threats.deployReaching(read.player, [t], f),
      });
      const line = thinLine(sz);
      const at = moves.filter((m) => m.kind === 'attack' && m.to === t);
      const sent = at.reduce((n, m) => n + m.armies, 0);
      const need = costAt(t, sz.total);
      const clearAssumes = () => {
        worstCase.set(t, Math.max(worstCase.get(t) ?? 0, sz.total));
        const w = warnings.indexOf(assumes(t));
        if (w >= 0) warnings.splice(w, 1);
      };
      if (need !== null && sent >= need) {
        clearAssumes();
        rationale.push(`Attack on ${label(t)}: ${line}; the ${sent} sent take it even so (#970).`);
        continue;
      }
      const one = at.length === 1 && !noSplit ? at[0]! : undefined;
      if (need !== null && one && need - sent <= spareBeyondHold(one.from)) {
        const before = one.armies;
        const add = need - sent;
        avail.set(one.from, avail.get(one.from)! - add);
        one.armies += add;
        one.winChance = chanceOf(one.armies, defenceAt(t));
        if (survivorsAt.has(t)) survivorsAt.set(t, survivorsAt.get(t)! + add);
        clearAssumes();
        rationale.push(
          `Size the attack on ${label(t)} from ${label(one.from)} up from ${before} to ${one.armies} with ${add} idle armies there: ${line}, which ${need} take (#970).`,
        );
        continue;
      }
      const taken = need === null ? 'no attack takes it then' : `${need} take it then`;
      // Flagged, not dropped: an attack sized only for what is seen (it already warns that it assumes its owner does
      // not reinforce it: a gamble the plan does not count on), or one that later orders go on from (Multi-Attack).
      // A strike the plan counts on landing whatever its owner deploys first (sized for that deploy) is dropped.
      if (!worstCase.has(t) || moves.some((m) => m.from === t)) {
        warnings.push(`Attack on enemy ${label(t)}: ${line}: ${taken}, and it sends ${sent} (#970).`);
        continue;
      }
      for (const m of at) avail.set(m.from, avail.get(m.from)! + m.armies);
      captured.delete(t);
      survivorsAt.delete(t);
      for (let i = moves.length - 1; i >= 0; i--) if (moves[i]!.kind === 'attack' && moves[i]!.to === t) moves.splice(i, 1);
      const heads = [`Attack ${label(t)} `, `Size the attack on ${label(t)} `, `Top up the attack on ${label(t)} `, `Margin on the attack on ${label(t)} `];
      for (let i = rationale.length - 1; i >= 0; i--) if (heads.some((h) => rationale[i]!.startsWith(h))) rationale.splice(i, 1);
      for (let i = warnings.length - 1; i >= 0; i--)
        if (warnings[i]!.startsWith(`Attack on enemy ${label(t)} `) || warnings[i]!.startsWith(`${label(t)} can be retaken `))
          warnings.splice(i, 1);
      const drop = `Do not attack ${label(t)}: ${line}: ${taken}, more than the ${sent} it could send this turn, so its armies go to other orders (#970).`;
      thinDropped.set(t, drop);
      rationale.push(drop);
    }
    for (const [t, l] of [...(input.thinSkip ?? [])].sort((a, b) => a[0] - b[0])) if (!captured.has(t) && !rationale.includes(l)) rationale.push(l);
  }

  // ---- #277: a held bonus funded before a second attack sized for the same deploy (plan/second-sizing.ts) ----
  fundFromSecondSizing(pc, ps, book, threats, hd, caps);

  // #120: an attack on a player's territory still sized below its owner's deploy says what it
  // faces if that deploy lands there first.
  for (const m of moves) {
    if (m.kind !== 'attack' || combined.has(m.to) || worstCase.has(m.to) || strikes.has(m.to)) continue;
    const w = warnings.indexOf(assumes(m.to));
    const extra = reinforcementAt(m.to);
    if (w < 0 || extra <= 0) continue;
    const st = state.get(m.to)!;
    if (st.owner.kind !== 'player') continue;
    const d = defenceAt(m.to);
    const full = costAt(m.to, d + extra);
    const aim = chanceAt(m.to);
    // #593: a fogged break sized for a partial deploy says so.
    const part = partialSized.get(m.to);
    const sizedFor = part !== undefined && part > 0 && part < extra ? ` (sized for a partial deploy of ${part} (#593))` : '';
    warnings[w] = `Attack on enemy ${label(m.to)} assumes its owner does not reinforce it first${sizedFor}: if player ${st.owner.playerId} deploys its ~${extra} there, ${m.armies} attack ${d + extra} (win chance ${pct(chanceOf(m.armies, d + extra))})${full !== null ? `; ${full} would ${aim >= 1 ? 'be sure' : `reach ${pct(aim)}`}` : ''}.`;
  }

  // ---- #361: single-army jabs from the armies still idle beyond each hold (plan/jabs.ts) ----
  const jabsOn = pc.opts.jabs ?? pc.siege !== undefined;
  // A jab never brings on #128's or #314's warning: a border that holds against two opponents
  // attacking it together keeps what holds it so, and one whose hold leaves enough that the attack's
  // survivors cannot take it next turn keeps that too (report.ts's #314 test).
  const thin = (x: number, have: number): boolean => {
    const b = borders.get(x);
    if (!b || conceded.has(x) || b.movable <= 0) return false;
    const take = toTake(have);
    if (take === null || take <= b.threat) return false;
    const mineAfter = Math.max(0, have - straightKills(b.threat, rates.offensiveKillRate));
    const hisAfter = Math.max(0, b.threat - straightKills(have, rates.defensiveKillRate));
    const next = toTake(mineAfter);
    return next !== null && next <= hisAfter;
  };
  const jabSpare = (x: number): number => {
    let spare = spareBeyondHold(x);
    const now = hd.stayAt(x) + unitsAt(x);
    if (!thin(x, now)) while (spare > 0 && thin(x, now - spare)) spare--;
    const pile = threats.forceAt(x, (n) => captured.has(n), { trend: true, allPlayers: true, pileOn: true });
    if (!pile?.split || pile.split.players.length < 2) return spare;
    return now > pile.split.takes ? Math.min(spare, now - pile.split.takes - 1) : spare;
  };
  const jabs = jabsOn ? planJabs(pc, ps, jabSpare, keepWhole, (t) => tgt.repulsed.has(t), pc.siege ? strikeStack?.id : undefined) : [];


  // ---- Order Priority for a strike (rule 1s) (plan/move-order.ts) ----
  const { strikeCard, strikeWho } = strikeOrderPriority(pc, ps, threats, hd, struck);
  // #274: my commander's step toward safety, once every other order is planned (plan/commander.ts).
  placeCommanderMove(pc, ps);

  // ---- expected, frontier, two-step holds, gambled and shared borders (plan/report.ts) ----
  const expected = reportExpected(pc, ps, book, threats, hd, tgt, caps);
  // #426: a stack idle two turns beside a no-loss neutral (plan/free-capture.ts), report only.
  warnIdleBesideFree(pc, ps, tgt, input.previousBoard);
  // ---- offence report (#72), the warnings after the deploys, "Not attacking" (#167) (plan/report.ts) ----
  const { sentAt } = reportOffence(pc, ps, book, threats, hd, tgt, holdLocked, leadSpareFor);
  // ---- 7. schedule the moves (#127), the exits (#179), Order Priority (plan/move-order.ts) ----
  const { slotOf, facesEnemy, exits } = scheduleOrders(pc, ps, threats, hd, caps, struck, strikeCard, strikeWho);

  // ---- B2: what the truces did (plan/relations.ts) ----
  const truceReport = reportTruce(pc, ps, ps.truce, (r) => armiesFreed(pc, ps, threats, r, { conceded, valueOf: book.valueOf }));
  // ---- the plan: offence list, #172's final check, #201 retaliation, #167 exchanges, #179 ETAs (plan/report.ts) ----
  const plan = finishPlan(pc, ps, pass, threats, hd, tgt, expected, sentAt, slotOf, facesEnemy, exits);
  // #218: the main front's forecast at my whole income, for the game outlook to share.
  if (ps.front) plan.front = ps.front;
  if (jabs.length) plan.jabs = jabs;
  // #303: my income over the last turns, as rule 5's flat-income saving (plan/leftover.ts) read it.
  if (pc.incomeTrend) plan.incomeTrend = pc.incomeTrend;
  // PLAN-TEAMS C3.3: the bonuses I share with a teammate (plan/team.ts).
  const team = teamReport(pc, { ps, threats, hd, deploys: plan.deploys });
  if (team) plan.team = team;
  // #457: a neutral taken beside a truce partner may read as a breach to it (plan/relations.ts).
  warnTruceNeutrals(pc, plan);
  if (truceReport) {
    // T6: what a break would cost, against the plan's final orders (plan/relations.ts).
    reportBreakLosses(pc, truceReport.relations, plan);
    plan.relations = truceReport.relations;
    if (truceReport.advice.length) plan.advice = truceReport.advice;
  }
  // #214 review: what planTurn compares between the plans with and without bare steps. A border
  // ends holding when it is not conceded and what the final orders leave there (its armies, deploys
  // and transfers in, less every order out) beats the threat left once this plan's captures land.
  const gone = (n: number) => captured.has(n);
  const holdsAtEnd = (v: number, b: { threat: number }) => {
    const ends = moves.reduce(
      (n, m) => n - (m.from === v ? m.armies : 0) + (m.kind === 'transfer' && m.to === v ? m.armies : 0),
      armiesOf(v) + (ps.deployed.get(v) ?? 0),
    );
    return !conceded.has(v) && (toTake(ends + unitsAt(v)) ?? Infinity) > b.threat;
  };
  const held = new Set<number>();
  const unheld = new Set<number>();
  for (const v of mine) {
    const b = borderAt(v, gone);
    if (!b) continue;
    if (!holdsAtEnd(v, b)) unheld.add(v);
    else if (heldBorders.has(v) || (ps.deployed.get(v) ?? 0) > 0) held.add(v);
  }
  // A held bonus left floored (#118: kept, but short of its whole hold) is short on those borders
  // whatever the count above says: one shared deploy can still break it.
  for (const u of units)
    if (u.contested && !u.conceded) for (const m of u.members) if (!heldBorders.has(m.id)) unheld.add(m.id);
  runOutcome.set(plan, { bareSteps: [...caps.bareTaken].filter(gone).sort(byNum), held, unheld });
  // #593: an expansion capture the finished plan keeps though it concedes another member of every bonus it
  // advances (conceded after the capture was made): planTurn plans again with those bonuses carried.
  {
    const dead = new Map<number, number[]>();
    const after = book.heldNow();
    for (const t of [...ps.expanded].filter(gone).sort(byNum)) {
      if (caps.givenUp(t) || noLossNeutral(pc, tgt, t)) continue;
      for (const d of deadAdvanceOf(pc, t, after, conceded, new Map()) ?? [])
        dead.set(d.bonusId, [...new Set([...(dead.get(d.bonusId) ?? []), ...d.members])].sort(byNum));
    }
    if (dead.size) deadOutcome.set(plan, dead);
  }
  // #978: an exposed capture the finished plan keeps that the stacks beside it retake for free: planTurn plans again
  // without it.
  {
    const free = freeSkipsOf(pc, ps, threats);
    if (free.size) freeOutcome.set(plan, free);
  }
  if (thinDropped.size) thinOutcome.set(plan, thinDropped);
  if (tgt.allInTries.size) allInOutcome.set(plan, tgt.allInTries);
  {
    const nearest = tgt.committing ? (tgt.byCloseness.find((p) => !p.focus) ?? tgt.byCloseness[0]) : undefined;
    const near = tgt.spreadNearest ?? nearest;
    closenessOutcome.set(plan, {
      ...(near ? { nearest: near.bonusId } : {}),
      spread: tgt.spreadNearest !== undefined || plan.warnings.some((w) => w.endsWith('(#319).')),
      turns: new Map(tgt.plans.map((p) => [p.bonusId, tgt.turnsOf(p)])),
      remaining: new Map(tgt.plans.map((p) => [p.bonusId, [...p.remaining].sort((a, b) => a - b)])),
    });
  }
  // #421: on a stockpile, the contested bonuses this plan does not complete that an all-in push could (planPushed).
  if (pc.pile && !input.stockpileAllIn) {
    const done = new Set(plan.expected.bonusesCompleted);
    const pushed = new Set([...(input.bonusPush?.allIn ?? []), ...(input.bonusPush?.dropped ?? [])]);
    const ids = contestedBonuses(g, state, mineSet, foe).filter((id) => !done.has(id) && !pushed.has(id));
    if (ids.length) pileAllInOutcome.set(plan, ids);
  }
  // #506: the opening guard's borders, and a warning naming each one the plan leaves below OPENING_GUARD — given up to
  // a bonus completion (`planGuarded`), or past what the deploy budget could top up.
  if (book.openingCandidates.length) {
    guardOutcome.set(plan, book.openingCandidates);
    const endsOn = (v: number) =>
      moves.reduce(
        (n, m) => n - (m.from === v ? m.armies : 0) + (m.kind === 'transfer' && m.to === v ? m.armies : 0),
        armiesOf(v) + (ps.deployed.get(v) ?? 0),
      );
    const short = book.openingCandidates.filter((v) => endsOn(v) < OPENING_GUARD);
    const yielded = input.openingGuardYield ?? new Map<number, readonly number[]>();
    const list = (ids: readonly number[]) => ids.map(label).join(', ');
    const gave = short.filter((v) => yielded.has(v));
    const unpaid = short.filter((v) => !yielded.has(v));
    if (gave.length) {
      const bonuses = [...new Set(gave.flatMap((v) => yielded.get(v)!))].sort(byNum);
      plan.warnings.push(
        `Opening guard (#506): ${list(gave)} ${gave.length === 1 ? 'is' : 'are'} left on one army beside the opponent, so this turn's armies complete bonus ${bonuses.map(pc.bonusName).join(', bonus ')}: a completion comes before the guard (one-army 1v1 borders fell 7 times of 11 in past openings, two armies 2 of 23).`,
      );
    }
    if (unpaid.length)
      plan.warnings.push(
        `Opening guard (#506): the deploy budget cannot top up every border beside the opponent to ${OPENING_GUARD}, so ${list(unpaid)} ${unpaid.length === 1 ? 'is' : 'are'} left on one army (the cheapest were topped up first, then those facing the most enemy armies).`,
      );
  }
  // #274: a plan that walks my commander says so first.
  if (pc.commanderAt?.retreat) plan.warnings.unshift(commanderMoveWarning(pc.commanderAt.retreat, label));
  return plan;
}
