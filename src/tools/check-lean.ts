// warapp_check_plan's default answer with `prepare_submit: true` (owner decision 2026-12-06, "Fold both": in a big
// game — about 11 seats, 760 territories, turn 25 — the answer was 52K characters, over the client's result cap). It
// carries the stress test and warapp_submit_turn's preview, so both fold here, in the default ("compact") view only:
// the stress test keeps its verdict, summary and worst reply and the first rows of each list (the rest counted), and
// the preview folds only its advisory lists — warnings repeated per order or per opponent, the attacks that win for
// sure — saying what was folded and that view "full" has it. Never touched: the token and its binding (status,
// action, confirmToken, expiresAt, confirmTool, expectTool, approval), `willSend` (the orders), the account, any line
// that guards a submit (`leanWarnings`' SAFETY lines stay whole), a refusal. The gate binds submit_turn's own preview,
// not this copy, so the token is the same either way. Pure.
import { isRecord } from '../scalars.js';
import { leanSubmitWarnings, leanWarnings, type LeanOmitted } from './plan-lean.js';

type Rec = Record<string, unknown>;

/** The rows each stress-test list keeps in the prepared answer (the worst first, as the check orders them). */
export const LEAN_CHECK_ROWS = 3;

/** What the folded prepared answer says of the rest. */
export const LEAN_PREPARED_MORE =
  'Folded to fit the client: each list keeps its first rows (the worst first) and counts the rest (`…More`); ' +
  "the other replies, every row, every line of the warnings and submit_turn's whole preview: call again with view \"full\" (a new preview and token).";

/** The territories or players each plain id list keeps (the fog's borders and captures, the plan's captures). */
export const LEAN_CHECK_IDS = 10;

/** `list` cut to `max`, its `more` count raised by what was cut (an earlier cut's count kept). */
function capRows(o: Rec, key: string, moreKey: string, max = LEAN_CHECK_ROWS): Rec {
  const v = o[key];
  if (!Array.isArray(v) || v.length <= max) return {};
  const before = typeof o[moreKey] === 'number' ? (o[moreKey] as number) : 0;
  return { [key]: v.slice(0, max), [moreKey]: before + v.length - max };
}

/** A text-line list folded by `fold`, with `<key>Omitted` when anything was. */
function foldLines(o: Rec, key: string, fold: (l: string[]) => { lines: string[]; omitted?: LeanOmitted }): Rec {
  const v = o[key];
  if (!Array.isArray(v) || !v.every((l) => typeof l === 'string')) return {};
  const r = fold(v as string[]);
  return r.omitted ? { [key]: r.lines, [`${key}Omitted`]: r.omitted } : {};
}

/**
 * warapp_submit_turn's preview as the prepared answer shows it: the warnings folded by family
 * ({@link leanSubmitWarnings}), and `attacks` without the rows submit_turn marks `sure` (a win chance of exactly 1
 * before rounding) — the sure ones counted. A row that carries my commander, a softener, a combined attack or one
 * that cannot capture is never folded, nor one rounded to 1 without the flag. `folded` says what was left out; absent
 * (and the preview the same object) when nothing was.
 */
export function leanSubmitPreview(preview: Rec): { preview: Rec; folded?: Rec } {
  const w = foldLines(preview, 'warnings', leanSubmitWarnings);
  const attacks = Array.isArray(preview.attacks) ? preview.attacks.filter(isRecord) : undefined;
  const open = attacks?.filter(
    (a) => a.sure !== true || a.commander === true || a.softener === true || a.cannotCapture === true || a.combined !== undefined,
  );
  const sure = attacks && open ? attacks.length - open.length : 0;
  if (!w.warningsOmitted && !sure) return { preview };
  const { warningsOmitted, ...warnings } = w;
  return {
    preview: { ...preview, ...warnings, ...(sure ? { attacks: open } : {}) },
    folded: {
      ...(warningsOmitted ? { warnings: warningsOmitted } : {}),
      ...(sure ? { attacks: { sure, note: 'attacks marked `sure` (a win chance of exactly 1) without my commander left out; `willSend.orders` lists every order' } } : {}),
      more: 'call again with view "full" for warapp_submit_turn\'s whole preview (a new preview and token).',
    },
  };
}

/**
 * warapp_check_plan's compact answer with `prepare_submit`, folded to fit the client (see the header). The stress
 * test: `otherReplies` counted only (`worst` and `summary` stay), the worst reply's attacks, `exposedNextTurn`,
 * `headroom`, `atRisk`'s lists, `jointFalls`, `dodges`, `belowPlan` and `staging` cut to {@link LEAN_CHECK_ROWS}; the
 * fog's borders and captures, the unseen opponents and the plan's captures and softeners to {@link LEAN_CHECK_IDS}
 * (`failedAttacks` and `shortOrders` whole); the warnings folded by family. The submit: its preview through {@link leanSubmitPreview}, nothing else of it touched.
 */
export function leanPreparedCheck(answer: Rec): Rec {
  const { otherReplies, ...rest } = answer;
  const worst = isRecord(answer.worst) ? answer.worst : undefined;
  const atRisk = isRecord(answer.atRisk) ? answer.atRisk : undefined;
  const submit = isRecord(answer.submit) ? answer.submit : undefined;
  const previewFold = submit && isRecord(submit.preview) ? leanSubmitPreview(submit.preview) : undefined;
  return {
    ...rest,
    ...(Array.isArray(otherReplies) && otherReplies.length ? { otherRepliesMore: otherReplies.length } : otherReplies !== undefined ? { otherReplies } : {}),
    ...(worst ? { worst: { ...worst, ...capRows(worst, 'attacks', 'attacksMore') } } : {}),
    ...capRows(answer, 'exposedNextTurn', 'exposedMore'),
    ...capRows(answer, 'headroom', 'headroomMore'),
    ...(atRisk
      ? {
          atRisk: {
            ...atRisk,
            ...capRows(atRisk, 'territories', 'territoriesMore'),
            ...capRows(atRisk, 'captures', 'capturesMore'),
            ...capRows(atRisk, 'bonuses', 'bonusesMore'),
          },
        }
      : {}),
    ...capRows(answer, 'jointFalls', 'jointFallsMore'),
    ...capRows(answer, 'dodges', 'dodgesMore'),
    ...capRows(answer, 'belowPlan', 'belowPlanMore'),
    ...capRows(answer, 'staging', 'stagingMore'),
    ...capRows(answer, 'blindBorders', 'blindBordersMore', LEAN_CHECK_IDS),
    ...capRows(answer, 'blindCaptures', 'blindCapturesMore', LEAN_CHECK_IDS),
    ...capRows(answer, 'unseenOpponents', 'unseenOpponentsMore', LEAN_CHECK_IDS),
    ...(isRecord(answer.plan)
      ? { plan: { ...answer.plan, ...capRows(answer.plan, 'captures', 'capturesMore', LEAN_CHECK_IDS), ...capRows(answer.plan, 'softened', 'softenedMore', LEAN_CHECK_IDS) } }
      : {}),
    ...foldLines(answer, 'warnings', (l) => leanWarnings(l)),
    ...(submit && previewFold?.folded ? { submit: { ...submit, preview: previewFold.preview, previewFolded: previewFold.folded } } : {}),
    folded: LEAN_PREPARED_MORE,
  };
}
