// Owner decision 2026-12-06 ("Fold both"): in a big game warapp_plan_turn with `strategy: true` answered 86K characters
// and warapp_check_plan with `prepare_submit: true` 52K, both over the client's result cap. The default answers fold their
// lists (the worst kept, the rest counted, view "full" for everything); the orders, the token and the account binding,
// and every line that guards a submit stay whole. Pure tests; synthetic data only.
import { describe, expect, it } from 'vitest';
import {
  LEAN_ALT_ORDERS_MAX,
  LEAN_OPTION_PARTS_MAX,
  LEAN_OPTIONS_MAX,
  LEAN_STRATEGY_MORE,
  leanStrategy,
  leanSubmitWarnings,
} from '../src/tools/plan-lean.js';
import {
  LEAN_CHECK_IDS,
  LEAN_CHECK_ROWS,
  LEAN_PREPARED_MORE,
  leanPreparedCheck,
  leanSubmitPreview,
} from '../src/tools/check-lean.js';

type Rec = Record<string, unknown>;

const capture = (i: number): Rec => ({
  target: 100 + i,
  owner: 'neutral',
  defenders: 2,
  needs: 3,
  from: Array.from({ length: 6 }, (_, k) => ({ territoryId: 200 + k, spare: k })),
  completes: [{ bonusId: 1, value: 3 }],
  advances: Array.from({ length: 5 }, (_, k) => ({ bonusId: 10 + k, value: k, missingAfter: 2 })),
  incomeGain: 3,
  opensBorders: 0,
});
const hold = (i: number): Rec => ({
  territoryId: 300 + i,
  armies: 5,
  facing: Array.from({ length: 5 }, (_, k) => ({ player: 7 + k, stacks: k, deploy: 9 })),
  addAgainstStacks: 1,
  addAgainstDeploy: 9,
  protects: Array.from({ length: 6 }, (_, k) => ({ bonusId: 20 + k, value: k })),
});
const deploys = (n: number, base = 0) => Array.from({ length: n }, (_, k) => ({ territoryId: base + k, armies: 2 }));
const moves = (n: number, base = 0) => Array.from({ length: n }, (_, k) => ({ from: base + k, to: base + k + 1, armies: 3, kind: 'transfer' }));

describe('leanStrategy folds the options and the alternatives', () => {
  const v = {
    options: { captures: Array.from({ length: 15 }, (_, i) => capture(i)), holds: Array.from({ length: 15 }, (_, i) => hold(i)) },
    alternatives: [
      {
        name: 'default', goal: 'balanced', deploys: deploys(10), moves: moves(60),
        expected: { nextIncome: 30, captures: Array.from({ length: 30 }, (_, k) => k), bonusesCompleted: [1] },
        conceded: Array.from({ length: 14 }, (_, k) => k),
        stress: { safe: false, harmful: 3, considered: 9, worst: { opponent: 7, lost: Array.from({ length: 25 }, (_, k) => k), capturesFailed: [1, 2], incomeLost: 5 } },
      },
      // The same deploys; 60 moves of which the first 50 are the default's and 10 new.
      { name: 'expand', goal: 'expand', deploys: deploys(10), moves: [...moves(50), ...moves(10, 500)], expected: { nextIncome: 31, captures: [1], bonusesCompleted: [] }, conceded: [] },
      // Every order different: more than the cap on each side.
      { name: 'defend', goal: 'defend', deploys: deploys(10, 900), moves: moves(60, 1000), expected: { nextIncome: 20, captures: [], bonusesCompleted: [] }, conceded: [] },
    ],
    available: { a: 1 },
    steps: ['x'],
    note: 'n',
  };
  const lean = leanStrategy(v) as { options: { captures: Rec[]; holds: Rec[]; capturesMore: number; holdsMore: number }; alternatives: Rec[]; more: string };

  it('keeps the best options, each with its few deciding parts, and counts the rest', () => {
    expect(lean.options.captures).toHaveLength(LEAN_OPTIONS_MAX);
    expect(lean.options.capturesMore).toBe(15 - LEAN_OPTIONS_MAX);
    expect(lean.options.holds).toHaveLength(LEAN_OPTIONS_MAX);
    expect(lean.options.holdsMore).toBe(15 - LEAN_OPTIONS_MAX);
    const c = lean.options.captures[0]!;
    // Ranked order kept: the first options stay.
    expect(c.target).toBe(100);
    expect(c.completes).toEqual([{ bonusId: 1, value: 3 }]);
    // The sources with the most to spare first; the most valuable advances first.
    expect(c.from).toEqual([5, 4, 3].map((k) => ({ territoryId: 200 + k, spare: k })));
    expect(c.fromMore).toBe(6 - LEAN_OPTION_PARTS_MAX);
    expect((c.advances as Rec[]).map((a) => a.bonusId)).toEqual([14, 13, 12]);
    expect(c.advancesMore).toBe(2);
    const h = lean.options.holds[0]!;
    expect((h.facing as Rec[]).map((f) => f.player)).toEqual([11, 10, 9]);
    expect(h.facingMore).toBe(2);
    expect((h.protects as Rec[]).map((p) => p.bonusId)).toEqual([25, 24, 23]);
    expect(h.protectsMore).toBe(3);
  });

  it('the default plan points to `orders`; another is told as its difference from it, capped and counted', () => {
    const [def, expand, defend] = lean.alternatives as Rec[];
    expect(def).not.toHaveProperty('deploys');
    expect(def).not.toHaveProperty('moves');
    expect(def).toMatchObject({ name: 'default', orders: 'the plan\'s `orders`', deployCount: 10, moveCount: 60 });
    // Its expectations and stress kept, the long lists capped.
    expect((def!.expected as Rec).captures).toHaveLength(10);
    expect((def!.expected as Rec).capturesMore).toBe(20);
    expect(def!.conceded).toHaveLength(10);
    expect(def!.concededMore).toBe(4);
    const worst = (def!.stress as { worst: Rec }).worst;
    expect(worst.lost).toHaveLength(10);
    expect(worst.lostMore).toBe(15);
    expect(worst.capturesFailed).toEqual([1, 2]);
    // The alternative's orders as a difference from the default's: nothing lost, nothing capped here.
    expect(expand).toMatchObject({ name: 'expand', deployCount: 10, moveCount: 60, vsDefault: { added: moves(10, 500).map((m) => `${m.from}->${m.to} ${m.armies} ${m.kind}`), dropped: moves(10, 50).map((m) => `${m.from}->${m.to} ${m.armies} ${m.kind}`) } });
    expect(expand).not.toHaveProperty('moves');
    const d = defend!.vsDefault as { added: string[]; dropped: string[]; addedMore: number; droppedMore: number };
    expect(d.added).toHaveLength(LEAN_ALT_ORDERS_MAX);
    expect(d.addedMore).toBe(70 - LEAN_ALT_ORDERS_MAX);
    expect(d.added[0]).toBe('deploy 2 on 900');
    expect(d.droppedMore).toBe(70 - LEAN_ALT_ORDERS_MAX);
    expect(lean.more).toBe(LEAN_STRATEGY_MORE);
    expect(LEAN_STRATEGY_MORE).toMatch(/view "full"/);
  });

  it('with no default alternative each plan keeps its own orders, never a pointer to `orders`', () => {
    const noDefault = {
      options: { captures: [], holds: [] },
      alternatives: [
        { name: 'expand', goal: 'expand', deploys: deploys(2), moves: moves(3), expected: { nextIncome: 5, captures: [], bonusesCompleted: [] }, conceded: [] },
        { name: 'defend', goal: 'defend', deploys: deploys(1, 50), moves: [], expected: { nextIncome: 4, captures: [], bonusesCompleted: [] }, conceded: [] },
      ],
      available: {},
      steps: [],
      note: '',
    };
    const [a, b] = (leanStrategy(noDefault) as { alternatives: Rec[] }).alternatives;
    expect(a).not.toHaveProperty('orders');
    expect(a).not.toHaveProperty('vsDefault');
    expect(a).toMatchObject({ name: 'expand', deploys: deploys(2), moves: moves(3), deployCount: 2, moveCount: 3 });
    expect(b).toMatchObject({ name: 'defend', deploys: deploys(1, 50), moves: [], deployCount: 1, moveCount: 0 });
  });

  it('a small strategy view folds nothing but the static text', () => {
    const small = { options: { captures: [capture(0)], holds: [] }, alternatives: [{ name: 'default', goal: 'balanced', deploys: deploys(1), moves: moves(1), expected: { nextIncome: 5, captures: [], bonusesCompleted: [] }, conceded: [] }], available: {}, steps: [], note: '' };
    const l = leanStrategy(small) as { options: { captures: Rec[] } };
    expect(l.options).not.toHaveProperty('capturesMore');
    expect(l.options.captures[0]).toMatchObject({ from: (capture(0).from as Rec[]).slice().reverse().slice(0, LEAN_OPTION_PARTS_MAX) });
  });
});

describe('leanPreparedCheck folds the stress test and the submit preview, never the token, orders or guards', () => {
  const place = (id: number) => ({ id, name: `T${id}` });
  const row = (i: number) => ({ text: `row ${i}`, territory: place(i) });
  const attack = (i: number, winChance: number) => ({ from: place(i), to: place(i + 1), armies: 3, defenders: 2, expectedKills: 1.8, winChance });
  const orders = Array.from({ length: 40 }, (_, i) => ({ kind: 'move', from: place(i), to: place(i + 1), armies: 3 }));
  const preview = {
    account: '⟦Ann⟧ (3312345644)',
    note: 'These orders reach the game',
    attacks: [
      ...Array.from({ length: 30 }, (_, i) => ({ ...attack(i, 1), sure: true })),
      attack(90, 0.4),
      { ...attack(92, 0), cannotCapture: true },
      // Sure, but my commander walks with it: never folded.
      { ...attack(94, 1), sure: true, commander: true },
      // Rounded to 1 without being exactly 1 (no `sure` flag): never folded.
      attack(96, 1),
    ],
    warnings: [
      'accept_commander_risk is true: your commander can be killed.',
      ...Array.from({ length: 6 }, (_, i) => `Territory ${i + 1} sends all ${i + 3} of its own armies: this relies on an army moved in earlier in the list standing guard there, as the game rules allow (unverified live). If war.app keeps one of its own armies back, it may refuse the orders or send one fewer.`),
      'Your chat promised player 7 no attack on territory 4. Keep the promise (change these orders), or ask the owner and tell the player before breaking it — never silently.',
      ...Array.from({ length: 3 }, (_, i) => `Enemy deploy estimate for player ${i + 7}: ~9 (base + visible bonuses).`),
    ],
    untrusted: 'names are other players\' words',
  };
  const answer = {
    game: { id: 1, turn: 25 },
    safe: false,
    summary: 'Worst: …',
    warnings: Array.from({ length: 4 }, (_, i) => `Enemy deploy estimate for player ${i + 7}: ~9 (base + visible bonuses).`),
    worst: { text: 'worst', attacks: Array.from({ length: 20 }, (_, i) => ({ from: place(i), to: place(i + 1) })) },
    otherReplies: [row(1), row(2)],
    harmful: 14,
    considered: 14,
    atRisk: { commander: 0, territories: Array.from({ length: 10 }, (_, i) => ({ territory: place(i), replies: 1 })), territoriesMore: 2, captures: [], bonuses: [] },
    exposedNextTurn: Array.from({ length: 10 }, (_, i) => row(i)),
    exposedMore: 17,
    headroom: Array.from({ length: 10 }, (_, i) => row(i)),
    headroomMore: 4,
    jointFalls: [row(1), row(2), row(3), row(4)],
    dodges: [row(1), row(2), row(3), row(4), row(5)],
    blindBorders: Array.from({ length: 15 }, (_, i) => place(i)),
    plan: { captures: Array.from({ length: 12 }, (_, i) => place(i)), failedAttacks: [place(50)], softened: [], shortOrders: [{ from: place(1), to: place(2), sent: 0 }] },
    submit: {
      status: 'confirmation-required',
      action: 'warapp.submit_turn',
      preview: { action: 'Commit 41 orders', willSend: { game: 1, player: '⟦Ann⟧', turn: 25, income: 30, orders }, ...preview },
      confirmToken: 'v1.a.b.c.d',
      expiresAt: '2026-12-06T00:00:00.000Z',
      confirmTool: 'warapp_confirm',
      expectTool: 'warapp_submit_turn',
      approval: 'This is a confirmation token, not permission.',
    },
  };
  const out = leanPreparedCheck(answer) as Rec & { submit: Rec & { preview: Rec } };

  it('keeps the worst reply and the summary, and counts the other lists past their first rows', () => {
    expect(out.summary).toBe(answer.summary);
    expect(out.safe).toBe(false);
    expect(out).not.toHaveProperty('otherReplies');
    expect(out.otherRepliesMore).toBe(2);
    expect((out.worst as Rec).text).toBe('worst');
    expect((out.worst as Rec).attacks).toHaveLength(LEAN_CHECK_ROWS);
    expect((out.worst as Rec).attacksMore).toBe(20 - LEAN_CHECK_ROWS);
    expect(out.exposedNextTurn).toEqual(answer.exposedNextTurn.slice(0, LEAN_CHECK_ROWS));
    expect(out.exposedMore).toBe(17 + 10 - LEAN_CHECK_ROWS);
    expect(out.headroom).toEqual(answer.headroom.slice(0, LEAN_CHECK_ROWS));
    expect(out.headroomMore).toBe(4 + 10 - LEAN_CHECK_ROWS);
    expect((out.atRisk as Rec).territories).toHaveLength(LEAN_CHECK_ROWS);
    expect((out.atRisk as Rec).territoriesMore).toBe(12 - LEAN_CHECK_ROWS);
    expect(out.jointFalls).toHaveLength(LEAN_CHECK_ROWS);
    expect(out.jointFallsMore).toBe(1);
    expect(out.dodgesMore).toBe(2);
    expect(out.harmful).toBe(14);
    // The plain id lists keep their first LEAN_CHECK_IDS; a short order (a typo or missing armies) is never cut.
    expect(out.blindBorders).toHaveLength(LEAN_CHECK_IDS);
    expect(out.blindBordersMore).toBe(5);
    expect((out.plan as Rec).captures).toHaveLength(LEAN_CHECK_IDS);
    expect((out.plan as Rec).capturesMore).toBe(2);
    expect((out.plan as Rec).shortOrders).toEqual(answer.plan.shortOrders);
    expect((out.plan as Rec).failedAttacks).toEqual([place(50)]);
    // The repeated deploy-estimate lines fold into one, counted.
    expect(out.warnings).toHaveLength(1);
    expect(out.warningsOmitted).toMatchObject({ count: 4 });
    expect(out.folded).toBe(LEAN_PREPARED_MORE);
    expect(LEAN_PREPARED_MORE).toMatch(/view "full"/);
    expect(LEAN_PREPARED_MORE).not.toMatch(/same token/);
    expect(LEAN_PREPARED_MORE).toMatch(/new preview and token/);
  });

  it('the token, its binding, the orders and the approval line are untouched', () => {
    const s = out.submit;
    for (const k of ['status', 'action', 'confirmToken', 'expiresAt', 'confirmTool', 'expectTool', 'approval']) expect(s[k], k).toEqual((answer.submit as Rec)[k]);
    expect(s.preview.willSend).toEqual(answer.submit.preview.willSend);
    expect(s.preview.account).toBe(preview.account);
    expect(s.preview.action).toBe('Commit 41 orders');
    expect(s.preview.untrusted).toBe(preview.untrusted);
  });

  it("the preview's warnings fold by family, every guarding line whole; the sure attacks are counted", () => {
    const w = out.submit.preview.warnings as string[];
    expect(w).toContain(preview.warnings[0]);
    expect(w).toContain(preview.warnings[7]);
    expect(w.filter((l) => /own armies/.test(l))).toHaveLength(1);
    expect(w.find((l) => /own armies/.test(l))).toMatch(/6 territories .*1, 2, 3, 4, 5, 6/);
    expect(w.filter((l) => /^Enemy deploy estimate/.test(l))).toHaveLength(1);
    const attacks = out.submit.preview.attacks as Rec[];
    expect(attacks.map((a) => a.winChance)).toEqual([0.4, 0, 1, 1]);
    expect(attacks.map((a) => (a.to as Rec).id)).toEqual([91, 93, 95, 97]);
    expect(attacks[2]!.commander).toBe(true);
    expect(out.submit.previewFolded).toMatchObject({ attacks: { sure: 30 }, warnings: { count: 9 } });
    expect((out.submit.previewFolded as Rec).more).toMatch(/view "full"/);
    // A fresh view "full" call makes a new preview and token: the text must not promise the same one.
    expect((out.submit.previewFolded as Rec).more).not.toMatch(/same token/);
    expect((out.submit.previewFolded as Rec).more).toMatch(/new preview and token/);
  });

  it('percentage-order lines fold into one; a single one stays whole', () => {
    const pct = (i: number) =>
      `⟦T${i}⟧ (${i}) → ⟦T${i + 1}⟧ (${i + 1}) sends 50% of the armies ⟦T${i}⟧ (${i}) can move when it runs: about ${i + 2} now (worked out when the order runs, so it scales with what is left).`;
    const r = leanSubmitWarnings([pct(1), 'keep me', pct(2)]);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toMatch(/^2 percentage orders .*50% \(~3 now\).*50% \(~4 now\)/);
    expect(r.lines[1]).toBe('keep me');
    expect(r.omitted).toEqual({ count: 2, byKind: { percentOrders: 2 } });
    expect(leanSubmitWarnings([pct(1)])).toEqual({ lines: [pct(1)] });
  });

  it('a preview with nothing to fold is returned as it is, with no fold note', () => {
    const small = { account: 'a', note: 'n', attacks: [attack(1, 0.5)], warnings: ['one line'], untrusted: 'u' };
    const r = leanSubmitPreview(small);
    expect(r.preview).toEqual(small);
    expect(r.folded).toBeUndefined();
  });

  it('a refused submit is kept whole', () => {
    const refused = { ...answer, submit: { refused: 'a card is not in the hand', hint: 'h' } };
    expect((leanPreparedCheck(refused) as Rec).submit).toEqual(refused.submit);
  });
});
