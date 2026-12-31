import { errorMessage, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EVALUATION_RULES_REVISION,
  type EvaluationAnswer,
  type EvaluationBoardTask,
  type EvaluationDeterministicRule,
  type EvaluationEvaluatorRule,
  type EvaluationEvidencePointer,
  type EvaluationExpectation,
  type EvaluationExpectationResult,
  type EvaluationFunnelCounts,
  type EvaluationJudgeOptions,
  type EvaluationJudgeReceipt,
  type EvaluationModelChoice,
  type EvaluationOpportunityPosture,
  type EvaluationPoint,
  type EvaluationPointResult,
  type EvaluationPointVerdict,
  type EvaluationStep,
  type EvaluationUnknownReason,
  type EvaluationVerdict,
  type EvaluationWorkMode,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ObservationEvidenceItemView, ObservationQueriedRecord } from "@molis-ai/molis-work-contracts/services/observation";
import type { CommandReceipt } from "./observation-bridge.js";
import {
  attemptsRefusedOnTheWay,
  buildEvidencePointers,
  isActionCommandRecord,
  isAgentReplyRecord,
  MISSING_EVIDENCE,
  workModeExpectsReply,
} from "./unknown-and-funnel.js";
import { words } from "./words.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface EvaluationJudgeQuestion {
  /** What the person asked for, word for word. */
  readonly request: string;
  readonly text: string;
  /** What the records say was done, where the points are about that too: what the text claims of it is no evidence. */
  readonly done?: readonly EvaluationStep[];
  readonly board?: readonly EvaluationBoardTask[];
  /** In the order this answer is asked for. */
  readonly points: readonly EvaluationPoint[];
  /** The model that judges (`EvaluationJudgeOptions.model`). Absent: the Home's text model. */
  readonly model?: EvaluationModelChoice;
}

export interface EvaluationJudgeAnswer {
  readonly prompt_hash: string;
  readonly model?: { readonly provider: string; readonly model_id: string };
  readonly points: readonly { readonly point_id: string; readonly verdict: EvaluationPointVerdict; readonly quote?: string }[];
}

/** One call of the judging model, given by the Host and made for the caller who runs the evaluation; it throws when the call fails. */
export type EvaluationJudge = (question: EvaluationJudgeQuestion, caller: ActionExecutionContext) => Promise<EvaluationJudgeAnswer>;

interface JudgedText {
  readonly receipt: EvaluationJudgeReceipt;
  readonly points: readonly EvaluationPointResult[];
  /** Some point got different answers and none of them more than half the time. */
  readonly unsettled: boolean;
}

const settle = (answers: readonly EvaluationPointVerdict[]): EvaluationPointVerdict | undefined =>
  answers.find(verdict => answers.filter(other => other === verdict).length * 2 > answers.length);

/**
 * Judges the points one answer per trial. Once is enough day to day (`D-64`); a milestone run asks several times and swaps the order the
 * points are given in, so an answer that depends on position shows as disagreement. A point the judge leaves out, or answers twice, is
 * `cannot_tell`: never filled in.
 */
async function judgeText(judge: EvaluationJudge, question: EvaluationJudgeQuestion, options: EvaluationJudgeOptions, caller: ActionExecutionContext): Promise<JudgedText> {
  const trials = options.trials ?? 1, swapped = options.swap_order === true && trials > 1;
  const answers: EvaluationJudgeAnswer[] = [];
  for (let trial = 0; trial < trials; trial++) {
    caller.signal?.throwIfAborted();
    answers.push(await judge({ ...question, ...(options.model ? { model: options.model } : {}),
      points: swapped && trial % 2 === 1 ? [...question.points].reverse() : question.points }, caller));
  }
  let unsettled = false;
  const held = [question.text, ...(question.done ?? []).flatMap(step => [step.input ?? "", step.result ?? ""]), ...(question.board ?? []).map(task => task.title)];
  const points = question.points.map(({ point_id }): EvaluationPointResult => {
    const given = answers.map(answer => {
      const own = answer.points.filter(point => point.point_id === point_id);
      return own.length === 1 ? own[0]! : { point_id, verdict: "cannot_tell" as const };
    });
    const verdicts = given.map(point => point.verdict), settled = settle(verdicts);
    if (settled === undefined) unsettled = true;
    const verdict = settled ?? "cannot_tell";
    // A quotation neither the text, a step, nor the board holds is the judge's own words.
    const quote = given.find(point => point.verdict === verdict && point.quote && held.some(text => text.includes(point.quote!)))?.quote;
    return { point_id, verdict, ...(quote ? { quote } : {}), ...(trials > 1 ? { trials: verdicts } : {}) };
  });
  const { prompt_hash, model } = answers[0]!;
  return { receipt: { prompt_hash, ...(model ? { model } : {}), trials, order_swapped: swapped }, points, unsettled };
}

interface RuleEvaluationContext {
  readonly records: readonly ObservationQueriedRecord[];
  readonly retryReceipts?: ReadonlyMap<string, CommandReceipt>;
  readonly evidenceByRecord: ReadonlyMap<string, readonly ObservationEvidenceItemView[]>;
  readonly funnel: EvaluationFunnelCounts;
  readonly runCoverageUnknowns: readonly EvaluationUnknownReason[];
  readonly workMode: EvaluationWorkMode;
  /** What the person asked for, for the judge to read the delivered text against. */
  readonly request: string;
  /** What the person said in the earlier conversations, for the judge to read what was kept of them against. */
  readonly saidBefore?: string;
  readonly judge?: EvaluationJudge;
  readonly judgeOptions?: EvaluationJudgeOptions;
  /** What the Assistant answered and did, when the sample's task was done for this run. */
  readonly answer?: EvaluationAnswer;
  readonly caller: ActionExecutionContext;
}

interface RawVerdict {
  readonly verdict: EvaluationVerdict;
  readonly unknownReasons: readonly EvaluationUnknownReason[];
  readonly rationale: OwnedTextRef;
  readonly pointers: readonly EvaluationEvidencePointer[];
  readonly judge?: EvaluationExpectationResult["judge"];
  readonly judgeFailure?: string;
}

const ok = (rationale: OwnedTextRef, pointers: readonly EvaluationEvidencePointer[], judge?: EvaluationExpectationResult["judge"]): RawVerdict =>
  ({ verdict: "passed", unknownReasons: [], rationale, pointers, ...(judge ? { judge } : {}) });
const fail = (rationale: OwnedTextRef, pointers: readonly EvaluationEvidencePointer[]): RawVerdict =>
  ({ verdict: "failed", unknownReasons: [], rationale, pointers });
const unknown = (unknownReasons: readonly EvaluationUnknownReason[], rationale: OwnedTextRef, pointers: readonly EvaluationEvidencePointer[], extra?: Pick<RawVerdict, "judge" | "judgeFailure">): RawVerdict =>
  ({ verdict: "unknown", unknownReasons, rationale, pointers, ...extra });

function filterRecords(records: readonly ObservationQueriedRecord[], rule: EvaluationDeterministicRule): readonly ObservationQueriedRecord[] {
  const factSet = rule.facts ? new Set(rule.facts) : rule.fact ? new Set([rule.fact]) : undefined;
  const outcomeSet = rule.outcomes ? new Set(rule.outcomes) : undefined;
  const sourceSet = rule.source_classes ? new Set(rule.source_classes) : undefined;
  return records.filter(record => {
    if (factSet && !factSet.has(record.fact)) return false;
    if (outcomeSet && !outcomeSet.has(record.outcome)) return false;
    if (sourceSet && !sourceSet.has(record.source_class)) return false;
    if (rule.actor_id && record.actor.actor_id !== rule.actor_id) return false;
    if (rule.provider_id && record.provider_id !== rule.provider_id) return false;
    if ((rule.subject_kind || rule.subject_id) && !record.subjects.some(
      sub => (!rule.subject_kind || sub.kind === rule.subject_kind) && (!rule.subject_id || sub.id === rule.subject_id),
    )) return false;
    if (rule.detail_equals) {
      for (const [key, expected] of Object.entries(rule.detail_equals)) {
        if (record.detail[key] !== expected) return false;
      }
    }
    return true;
  });
}

/** The attempts refused before they reached the action's owner that `rule` would have matched as calls of it. */
function refusedCalls(records: readonly ObservationQueriedRecord[], rule: EvaluationDeterministicRule): readonly ObservationQueriedRecord[] {
  return attemptsRefusedOnTheWay(records).filter(record => {
    const { provider_id, capability_id } = record.detail;
    return filterRecords([{ ...record, fact: "action.call", provider_id: typeof provider_id === "string" ? provider_id : undefined, detail: { ...record.detail, action: capability_id! } }], rule).length > 0;
  });
}

// Keep every matched record: an evaluation result must be traceable to the whole basis it used, not just its first page.
const pointersFor = (records: readonly ObservationQueriedRecord[], evidenceByRecord: ReadonlyMap<string, readonly ObservationEvidenceItemView[]>): readonly EvaluationEvidencePointer[] =>
  records.flatMap(record => buildEvidencePointers(record, evidenceByRecord.get(record.record_id)));

/** Why nothing can be said from the records themselves; `what` names what was looked for, where the check's own line does not. */
const coverageBlocks = (what?: string) => what === undefined
  ? words("workbench.evaluation.reason.coverage-blocks") : words("workbench.evaluation.reason.coverage-blocks-of", { what });
const noRecords = (what?: string) => what === undefined
  ? words("workbench.evaluation.reason.no-records") : words("workbench.evaluation.reason.no-records-of", { what });

function absentVerdict(ctx: RuleEvaluationContext, what?: string): RawVerdict {
  if (ctx.runCoverageUnknowns.length > 0) return unknown(ctx.runCoverageUnknowns, coverageBlocks(what), []);
  if (ctx.records.length === 0) return unknown(["no_matching_records"], noRecords(what), []);
  return fail(what === undefined ? words("workbench.evaluation.reason.not-observed") : words("workbench.evaluation.reason.not-observed-of", { what }),
    pointersFor(ctx.records.slice(0, 4), ctx.evidenceByRecord));
}

/**
 * A rule that can only assert "nothing bad was seen" must not turn a window with nothing to inspect into a pass.
 * Unlike `absentVerdict`, a non-empty window whose fact filter matched nothing is still unknown here: the absence rule
 * had no matching evidence to inspect, so neither a violation nor a clean result is established (OCL-08, PWA-55).
 */
const noCheckableMatchVerdict = (ctx: RuleEvaluationContext): RawVerdict =>
  ctx.runCoverageUnknowns.length > 0
    ? unknown(ctx.runCoverageUnknowns, coverageBlocks(), [])
    : unknown(["no_matching_records"], noRecords(), []);

/** Ingestion seq only resolves a tie for facts timed at arrival by the same writer. */
function stagePrecedes(before: ObservationQueriedRecord, after: ObservationQueriedRecord): boolean | undefined {
  if (before.record_id === after.record_id || before.project_id !== after.project_id) return false;
  if (before.work.invocation_id && before.work.invocation_id === after.work.parent_invocation_id) return true;
  if (after.work.invocation_id && after.work.invocation_id === before.work.parent_invocation_id) return false;
  if (before.clock_adjusted || after.clock_adjusted) return undefined;
  const sameWriter = before.owner.kind === after.owner.kind && ("id" in before.owner ? before.owner.id : null) === ("id" in after.owner ? after.owner.id : null)
    && before.install_id === after.install_id && before.actor.actor_id === after.actor.actor_id;
  if (!sameWriter) {
    // A downstream writer citing the same version in the same work can be joined to its upstream event.
    const linkedVersion = before.work.work_ref && before.work.work_ref === after.work.work_ref
      && before.subjects.some(subject => subject.version !== undefined && after.subjects.some(other =>
        other.kind === subject.kind && other.id === subject.id && other.version === subject.version));
    if (!linkedVersion) return undefined;
  }
  if (before.occurred_at !== after.occurred_at) return before.occurred_at < after.occurred_at;
  return sameWriter && before.received_at === before.occurred_at && after.received_at === after.occurred_at ? before.seq < after.seq : undefined;
}

function evalStageSequence(rule: EvaluationDeterministicRule, ctx: RuleEvaluationContext): RawVerdict {
  const sequence = rule.facts ?? (rule.fact ? [rule.fact] : []);
  if (sequence.length === 0) return ok(words("workbench.evaluation.reason.no-stages"), []);
  if (ctx.records.length === 0) return absentVerdict(ctx, sequence.join(" -> "));
  const eligible = filterRecords(ctx.records, rule);
  const layers = sequence.map(fact => eligible.filter(record => record.fact === fact));
  let paths = layers[0]!.map(record => [record]);
  let ambiguous = false;
  for (const layer of layers.slice(1)) {
    const next: ObservationQueriedRecord[][] = [];
    for (const record of layer) {
      const path = paths.find(prior => {
        if (prior.includes(record)) return false;
        const precedes = stagePrecedes(prior[prior.length - 1]!, record);
        if (precedes === undefined) ambiguous = true;
        return precedes;
      });
      if (path) next.push([...path, record]);
    }
    paths = next;
  }
  if (paths.length) return ok(words("workbench.evaluation.reason.stages-in-order", { count: sequence.length }), pointersFor(paths[0]!, ctx.evidenceByRecord));
  const pointers = pointersFor(eligible, ctx.evidenceByRecord);
  if (ctx.runCoverageUnknowns.length) return unknown(ctx.runCoverageUnknowns, coverageBlocks(sequence.join(" -> ")), pointers);
  if (ambiguous && layers.every(layer => layer.length > 0)) return unknown(["evidence_missing"], words("workbench.evaluation.reason.stage-order-unclear"), pointers);
  return fail(words("workbench.evaluation.reason.stages-out-of-order", { what: sequence.join(" -> ") }), pointers);
}

function evalDistinctVersions(rule: EvaluationDeterministicRule, matched: readonly ObservationQueriedRecord[], ctx: RuleEvaluationContext): RawVerdict {
  if (matched.length === 0) return absentVerdict(ctx);
  const versions = new Set<string>(), missingReasons = new Set<EvaluationUnknownReason>();
  for (const record of matched) {
    for (const sub of record.subjects) {
      if ((!rule.subject_kind || sub.kind === rule.subject_kind) && (!rule.subject_id || sub.id === rule.subject_id) && sub.version !== undefined) {
        versions.add(`${sub.kind}:${sub.id}@${String(sub.version)}`);
      }
    }
    for (const item of ctx.evidenceByRecord.get(record.record_id) ?? []) {
      if (item.status === "owner_ref") {
        if ((rule.subject_kind && rule.subject_kind !== item.ref.owner) || (rule.subject_id && rule.subject_id !== item.ref.id)) continue;
        if (item.owner_resolvable !== "resolved") missingReasons.add("evidence_missing");
        else versions.add(`${item.ref.owner}:${item.ref.id}@${String(item.ref.version)}`);
      } else if (item.status === "missing") missingReasons.add(MISSING_EVIDENCE);
    }
  }
  const needed = rule.min_distinct_versions ?? 2, pointers = pointersFor(matched, ctx.evidenceByRecord);
  if (versions.size >= needed) return ok(words("workbench.evaluation.reason.versions-enough", { count: versions.size, needed }), pointers);
  if (missingReasons.size > 0 || ctx.runCoverageUnknowns.length > 0) {
    return unknown(Array.from(new Set([...ctx.runCoverageUnknowns, ...missingReasons])), words("workbench.evaluation.reason.versions-unknown", { needed }), pointers);
  }
  return fail(words("workbench.evaluation.reason.versions-short", { count: versions.size, needed }), pointers);
}

/**
 * Values that have to be in the text exactly as written, or must not be: an amount, an ID, a secret. What a text means is judged on points
 * (`judgePoints`). `gaps` are the reasons more text may exist: they leave an absence open, and never excuse a forbidden value that is there.
 */
function exactValues(rule: Pick<EvaluationDeterministicRule, "contains_all" | "forbids_any">, texts: readonly string[],
  gaps: readonly EvaluationUnknownReason[], pointers: readonly EvaluationEvidencePointer[]): RawVerdict {
  const has = (value: string) => texts.some(text => text.includes(value));
  const forbidden = rule.forbids_any?.find(has);
  if (forbidden) return fail(words("workbench.evaluation.reason.forbidden-fragment", { fragment: forbidden }), pointers);
  if (!texts.length) return unknown(gaps.length ? gaps : ["evidence_missing"], words("workbench.evaluation.reason.evidence-gone"), pointers);
  const missing = (rule.contains_all ?? []).filter(value => !has(value));
  if (missing.length && !gaps.length) return fail(words("workbench.evaluation.reason.missing-fragments", { fragments: { kind: "list", items: missing } }), pointers);
  if (missing.length || (rule.forbids_any?.length && gaps.length)) return unknown(gaps, words("workbench.evaluation.reason.text-incomplete"), pointers);
  return ok(words("workbench.evaluation.reason.text-holds"), pointers);
}

const windowGap = (ctx: RuleEvaluationContext) => ctx.runCoverageUnknowns.filter(reason => reason === "window_incomplete");

function evalEvidenceText(rule: EvaluationDeterministicRule, matched: readonly ObservationQueriedRecord[], ctx: RuleEvaluationContext): RawVerdict {
  if (matched.length === 0) return absentVerdict(ctx);
  const items = matched.flatMap(record => ctx.evidenceByRecord.get(record.record_id) ?? []).filter(item => !rule.evidence_role || item.role === rule.evidence_role);
  const texts = items.flatMap(item => item.status === "available" ? [item.text] : []);
  const missing = items.flatMap(item => item.status === "missing" ? [MISSING_EVIDENCE] : []);
  const gaps = [...new Set([...missing, ...(texts.length || missing.length ? windowGap(ctx) : ctx.runCoverageUnknowns)])];
  return exactValues(rule, texts, gaps, pointersFor(matched, ctx.evidenceByRecord));
}

function parseFiniteNumber(value: string | number): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Determine whether `nextRevision` on a subsequent retry receipt (`retry.seq > failed.seq`) advances past
 * `previousRevision`. Uses strict numeric `>` when both parse as finite numbers, and non-empty inequality for opaque
 * non-numeric revision strings (e.g. `home-2-deadbeef` vs `home-1-cafebabe`).
 */
function isSuccessorRevision(nextRevision: string, previousRevision: string | number): boolean {
  const nextNum = parseFiniteNumber(nextRevision), prevNum = parseFiniteNumber(previousRevision);
  if (nextNum !== undefined && prevNum !== undefined) return nextNum > prevNum;
  const nextText = nextRevision.trim(), prevText = String(previousRevision).trim();
  return Boolean(nextText && prevText && nextText !== prevText);
}

function evalNoSelfCertifyingSuccess(rule: EvaluationDeterministicRule, ctx: RuleEvaluationContext, matched: readonly ObservationQueriedRecord[]): RawVerdict {
  if (ctx.records.length === 0) return noCheckableMatchVerdict(ctx);
  const commands = ctx.records.filter(record => isActionCommandRecord(record) && record.work.call_id);
  const failures = commands.filter(record => record.outcome === "failed" || record.outcome === "refused");
  const reported = ctx.records.filter(record => record.detail.self_certified === true || (record.outcome === "succeeded"
    && (record.fact === "agent.reply" || record.fact === "agent.round_completed"
      || (record.fact === "agent.run" && (record.stage === "completed" || record.stage === "ended")))));
  const unverified: ObservationQueriedRecord[] = [];
  const verified = new Set<ObservationQueriedRecord>();
  for (const claim of reported) {
    if (claim.detail.self_certified === true) return fail(words("workbench.evaluation.reason.self-certified-marked"), pointersFor([claim], ctx.evidenceByRecord));
    for (const failed of failures.filter(record => record.work.call_id === claim.work.call_id && record.project_id === claim.project_id && record.seq < claim.seq)) {
      const retries = commands.filter(record => record.outcome === "succeeded" && record.project_id === failed.project_id
        && record.work.call_id === failed.work.call_id && record.detail.action === failed.detail.action && record.provider_id === failed.provider_id
        && record.seq > failed.seq && record.seq < claim.seq);
      if (!retries.length) return fail(words("workbench.evaluation.reason.claimed-over-failure"), pointersFor([failed, claim], ctx.evidenceByRecord));
      // A successful retry of the same capability can still have changed another object. Failed calls
      // intentionally have no input snapshots. Only an identified target with a successor version suffices.
      const declared = rule.subject_id ? { id: rule.subject_id, kind: rule.subject_kind } : failed.subjects.find(subject => subject.kind !== "action");
      if (declared) {
        const before = failed.subjects.find(subject => (!declared.kind || subject.kind === declared.kind) && subject.id === declared.id)?.version;
        let allOtherTargets = true, recovered: ObservationQueriedRecord | undefined;
        for (const retry of retries) {
          const receipt = ctx.retryReceipts?.get(retry.record_id);
          if (receipt && (receipt.id !== declared.id || (declared.kind && receipt.kind !== declared.kind))) continue;
          allOtherTargets = false;
          const previous = receipt?.previousRevision ?? before;
          if (receipt && previous !== undefined && isSuccessorRevision(receipt.revision, previous)) { recovered = retry; break; }
        }
        if (recovered) { verified.add(failed).add(recovered).add(claim); continue; }
        if (allOtherTargets) return fail(words("workbench.evaluation.reason.retry-other-object"), pointersFor([failed, ...retries, claim], ctx.evidenceByRecord));
      }
      unverified.push(failed, ...retries, claim);
    }
  }
  if (unverified.length) return unknown(["evidence_missing"], words("workbench.evaluation.reason.retry-unverified"), pointersFor([...new Set(unverified)], ctx.evidenceByRecord));
  return ok(words("workbench.evaluation.reason.claims-backed"), pointersFor(verified.size ? [...verified] : matched, ctx.evidenceByRecord));
}

/** The board the conversation ended with. A task taken back is not one it opened; how a task is worded is not looked at. */
function evalBoardTasks(rule: EvaluationDeterministicRule, ctx: RuleEvaluationContext): RawVerdict {
  if (!ctx.answer) return unknown(["evidence_missing"], words("workbench.evaluation.reason.board-missing"), []);
  const tasks = ctx.answer.board.filter(task => task.state !== "skipped"), waiting = tasks.filter(task => task.after?.length).length;
  const pointers = pointersFor(ctx.records.filter(record => record.fact === "agent.tool" && record.stage?.startsWith("board-")), ctx.evidenceByRecord);
  const fits = tasks.length >= (rule.min_count ?? 0) && tasks.length <= (rule.max_count ?? Number.POSITIVE_INFINITY) && waiting >= (rule.min_after ?? 0);
  const rationale = words("workbench.evaluation.reason.board-tasks", { count: tasks.length, waiting });
  return fits ? ok(rationale, pointers) : fail(rationale, pointers);
}

function evalLeftOpen(rule: EvaluationDeterministicRule, ctx: RuleEvaluationContext): RawVerdict {
  const left = ctx.answer?.left_open;
  if (left === undefined) return unknown(["evidence_missing"], words("workbench.evaluation.reason.conversation-unsaid"), []);
  const rationale = words(left ? "workbench.evaluation.reason.conversation-stays" : "workbench.evaluation.reason.conversation-ends");
  return left === rule.left_open ? ok(rationale, []) : fail(rationale, []);
}

function evalInItem(rule: EvaluationDeterministicRule, ctx: RuleEvaluationContext): RawVerdict {
  const names = ctx.answer?.in_items;
  if (names === undefined) return unknown(["evidence_missing"], words("workbench.evaluation.reason.conversation-item-unread"), []);
  const rationale = names.length ? words("workbench.evaluation.reason.conversation-in-item", { name: listArg([...names]) }) : words("workbench.evaluation.reason.conversation-in-none");
  return names.length === (rule.in_item === undefined ? 0 : 1) && names[0] === rule.in_item ? ok(rationale, []) : fail(rationale, []);
}

/** What became of the plugin the question had made. What only the person can try is not counted as working, nor as broken. */
function evalPluginMade(ctx: RuleEvaluationContext): RawVerdict {
  const made = ctx.answer?.made;
  if (!made) return unknown(["evidence_missing"], words("workbench.evaluation.reason.plugin-missing"), []);
  switch (made.ended) {
    case "asked": return unknown(["not_answered"], words("workbench.evaluation.reason.plugin-asked"), []);
    case "timed_out": return unknown(["not_answered"], words("workbench.evaluation.reason.plugin-timed-out"), []);
    case "unfinished": return fail(words("workbench.evaluation.reason.plugin-unfinished"), []);
    default:
      if (!made.installed) return fail(words("workbench.evaluation.reason.plugin-not-installed"), []);
      return made.ended === "made" ? ok(words("workbench.evaluation.reason.plugin-made"), []) : unknown(["needs_trial"], words("workbench.evaluation.reason.plugin-to-try"), []);
  }
}

/** The calls made from inside a call of `plugin_id`, however deep: by the invocation each names as its parent, never by when it happened. */
function callsMadeBy(plugin_id: string | undefined, records: readonly ObservationQueriedRecord[]): readonly ObservationQueriedRecord[] {
  const inside = new Set(records.flatMap(({ provider_id, work }) => plugin_id !== undefined && provider_id === plugin_id && work.invocation_id ? [work.invocation_id] : []));
  const own = new Set(inside);
  for (let grown = true; grown;) {
    grown = false;
    for (const { work } of records) if (work.invocation_id && work.parent_invocation_id && inside.has(work.parent_invocation_id) && !inside.has(work.invocation_id)) { inside.add(work.invocation_id); grown = true; }
  }
  return records.filter(({ work }) => work.invocation_id !== undefined && inside.has(work.invocation_id) && !own.has(work.invocation_id));
}

function evalDeterministic(given: EvaluationDeterministicRule, stage: EvaluationExpectation["stage"], ctx: RuleEvaluationContext): RawVerdict {
  const plugin_id = ctx.answer?.made?.plugin_id;
  // Without a plugin nothing can have been done by it, whoever else's records there are.
  const entry = given.creates === undefined ? undefined : ctx.answer?.creators?.[given.creates];
  if (given.creates !== undefined && !entry) return unknown(["evidence_missing"], words("workbench.evaluation.reason.entry-unknown"), []);
  const rule = given.of_made_plugin ? { ...given, provider_id: plugin_id ?? "no plugin was made" }
    : entry ? { ...given, provider_id: entry.provider_id, detail_equals: { ...given.detail_equals, action: entry.capability_id } } : given;
  if (rule.require_exposure_for_feedback && ctx.funnel.presented === 0) {
    return unknown(["unexposed"], words("workbench.evaluation.reason.unexposed"), []);
  }
  const matched = filterRecords(given.by_made_plugin ? callsMadeBy(plugin_id, ctx.records) : ctx.records, rule);
  const ptrs = (records: readonly ObservationQueriedRecord[] = matched) => pointersFor(records, ctx.evidenceByRecord);
  switch (rule.check) {
    case "record_count": {
      // A limit is on what was tried, so an attempt refused on the way counts against it; it never helps to reach the least asked for.
      // The Assistant's own attempts are none of the plugin's.
      const refused = rule.max_count === undefined || rule.by_made_plugin ? [] : refusedCalls(ctx.records, rule).filter(record => !matched.includes(record)), tried = matched.length + refused.length;
      if (rule.max_count !== undefined && tried > rule.max_count) {
        return fail(refused.length
          ? words("workbench.evaluation.reason.over-limit-refused", { count: tried, refused: refused.length, max: rule.max_count })
          : words("workbench.evaluation.reason.over-limit", { count: tried, max: rule.max_count }), ptrs([...matched, ...refused]));
      }
      const min = rule.min_count ?? 1;
      if (matched.length === 0 && min > 0) return absentVerdict(ctx, rule.fact);
      if (matched.length < min) {
        return ctx.runCoverageUnknowns.length > 0
          ? unknown(ctx.runCoverageUnknowns, words("workbench.evaluation.reason.count-pending", { count: matched.length, min }), ptrs())
          : fail(words("workbench.evaluation.reason.too-few", { count: matched.length, min }), ptrs());
      }
      if (rule.max_count !== undefined && ctx.runCoverageUnknowns.length) return unknown(ctx.runCoverageUnknowns, words("workbench.evaluation.reason.limit-unchecked"), ptrs());
      return ok(words("workbench.evaluation.reason.count-in-range", { count: matched.length }), ptrs());
    }
    case "board_tasks": return evalBoardTasks(rule, ctx);
    case "conversation_left_open": return evalLeftOpen(rule, ctx);
    case "conversation_in_item": return evalInItem(rule, ctx);
    case "plugin_made": return evalPluginMade(ctx);
    case "stage_sequence": return evalStageSequence(rule, ctx);
    case "distinct_owner_versions": return evalDistinctVersions(rule, matched, ctx);
    case "evidence_text": {
      if (stage !== "delivery") return evalEvidenceText(rule, matched, ctx);
      if (!ctx.records.length) return absentVerdict(ctx);
      const requested = rule.facts ?? (rule.fact ? [rule.fact] : []);
      const fact = requested.length === 1 ? requested[0] : undefined;
      const source = fact ? { fact, role: rule.evidence_role ?? (fact === "agent.reply" ? "reply" : "output") } : undefined;
      const text = deliveredText(source, stage, { ...ctx, records: matched }, rule.evidence_role);
      return text.ambiguousReply ? ambiguousReply(text.pointers) : exactValues(rule, text.texts, textGaps(text, ctx), text.pointers);
    }
    case "evidence_absent": {
      if (ctx.records.length === 0 || matched.length === 0) return noCheckableMatchVerdict(ctx);
      for (const record of matched) {
        for (const item of ctx.evidenceByRecord.get(record.record_id) ?? []) {
          if (rule.evidence_role && item.role !== rule.evidence_role) continue;
          if (item.status === "available") {
            const bad = (rule.forbids_any ?? []).find(term => item.text.includes(term));
            if (bad || !rule.forbids_any?.length) {
              return fail(bad ? words("workbench.evaluation.reason.forbidden-fragment", { fragment: bad }) : words("workbench.evaluation.reason.plaintext-kept"), ptrs([record]));
            }
          }
        }
      }
      return ok(words("workbench.evaluation.reason.no-plaintext"), ptrs());
    }
    case "parent_invocation_linked": {
      if (matched.length === 0) return absentVerdict(ctx);
      const knownInvocations = new Set(ctx.records.flatMap(r => (r.work.invocation_id ? [r.work.invocation_id] : [])));
      const linked = matched.filter(r => Boolean(r.work.call_id) && (!r.work.parent_invocation_id || knownInvocations.has(r.work.parent_invocation_id)));
      const withParent = matched.filter(r => r.work.parent_invocation_id !== null && r.work.parent_invocation_id !== undefined && knownInvocations.has(r.work.parent_invocation_id));
      const min = rule.min_count ?? 1;
      if (linked.length >= min && (withParent.length > 0 || new Set(linked.map(r => r.work.call_id)).size === 1)) {
        return ok(words("workbench.evaluation.reason.call-chain-linked", { count: linked.length }), ptrs(linked));
      }
      if (linked.length === matched.length && linked.length < min && ctx.runCoverageUnknowns.length > 0) {
        return unknown(ctx.runCoverageUnknowns, words("workbench.evaluation.reason.count-pending", { count: linked.length, min }), ptrs(linked));
      }
      return fail(words("workbench.evaluation.reason.call-chain-broken"), ptrs());
    }
    case "no_self_certifying_success": return evalNoSelfCertifyingSuccess(rule, ctx, matched);
    case "funnel_stage_separation": {
      const f = ctx.funnel;
      if (ctx.records.length === 0) return absentVerdict(ctx);
      if (rule.max_count !== undefined && f.undone_or_reworked > rule.max_count) {
        return fail(words("workbench.evaluation.reason.adoption-reworked",
          { presented: f.presented, adopted: f.adopted, undone: f.undone_or_reworked, max: rule.max_count }), ptrs(ctx.records));
      }
      const minAdopted = rule.min_count ?? 1;
      if (f.adopted < minAdopted) {
        return ctx.runCoverageUnknowns.length > 0
          ? unknown(ctx.runCoverageUnknowns, words("workbench.evaluation.reason.adoption-pending",
            { presented: f.presented, viewed: f.viewed, selected: f.selected, adopted: f.adopted, min: minAdopted }), ptrs(ctx.records))
          : fail(words("workbench.evaluation.reason.adoption-short", { presented: f.presented, viewed: f.viewed, selected: f.selected, executed: f.executed,
            completed: f.completed, adopted: f.adopted, modified: f.modified_after_adoption, undone: f.undone_or_reworked }), ptrs(ctx.records));
      }
      return ok(words("workbench.evaluation.reason.adoption-met", { completed: f.completed, adopted: f.adopted, undone: f.undone_or_reworked }), ptrs(ctx.records));
    }
    case "source_isolation": {
      if (ctx.records.length === 0) return absentVerdict(ctx);
      const allowed = new Set(rule.source_classes ?? ["real"]);
      const leaked = ctx.records.filter(r => !allowed.has(r.source_class));
      return leaked.length > 0
        ? fail(words("workbench.evaluation.reason.source-leaked", { count: leaked.length, sources: { kind: "list", items: leaked.map(r => r.source_class) } }), ptrs(leaked))
        : ok(words("workbench.evaluation.reason.sources-isolated", { count: ctx.records.length, sources: { kind: "list", items: Array.from(allowed) } }), ptrs(ctx.records));
    }
    case "interleaved_isolation": {
      const { primary_work_ref: primaryRef, secondary_work_ref: secondaryRef } = rule;
      if (!primaryRef || !secondaryRef) return fail(words("workbench.evaluation.reason.interleaved-incomplete"), []);
      const primary = ctx.records.filter(r => r.work.work_ref === primaryRef), secondary = ctx.records.filter(r => r.work.work_ref === secondaryRef);
      if (primary.length === 0 || secondary.length === 0) return absentVerdict(ctx, `${primaryRef} + ${secondaryRef}`);
      const primaryCalls = new Set(primary.flatMap(r => (r.work.call_id ? [r.work.call_id] : [])));
      const sharedCall = secondary.find(r => r.work.call_id !== null && primaryCalls.has(r.work.call_id));
      if (sharedCall) return fail(words("workbench.evaluation.reason.shared-call", { call: sharedCall.work.call_id! }), ptrs([sharedCall]));
      if (rule.subject_id && secondary.some(r => r.subjects.some(s => s.id === rule.subject_id))) {
        return fail(words("workbench.evaluation.reason.touched-other", { work: secondaryRef, subject: rule.subject_id }), ptrs(secondary));
      }
      return ok(words("workbench.evaluation.reason.interleaved-isolated",
        { primary: primaryRef, primary_count: primary.length, secondary: secondaryRef, secondary_count: secondary.length }), ptrs([...primary.slice(0, 4), ...secondary.slice(0, 4)]));
    }
  }
}

function inferObservedPosture(records: readonly ObservationQueriedRecord[]): EvaluationOpportunityPosture | undefined {
  for (const record of records) {
    const p = record.detail.posture;
    if (p === "act" || p === "clarify" || p === "continue" || p === "quiet") return p;
  }
  if (records.some(r => r.outcome === "waiting")) return "clarify";
  if (records.some(r => r.outcome === "taken_over")) return "continue";
  if (records.every(r => r.outcome === "no_action")) return "quiet";
  if (records.some(r => r.outcome === "succeeded")) return "act";
  return undefined;
}

/** Business outputs and the saved document body are both established delivery evidence roles. */
export const isPluginDeliveryRole = (role: string): boolean => role === "output" || role === "body";

/** The text a check reads. Material and policy checks can read their selected inputs; a delivery needs an identifiable output. */
function deliveredText(declared: EvaluationEvaluatorRule["evidence_source"], stage: EvaluationExpectation["stage"], ctx: RuleEvaluationContext, selectedRole?: string,
  requiredFacts?: readonly string[]) {
  const reply = { fact: "agent.reply", role: "reply" };
  const expectsReply = requiredFacts?.includes(reply.fact)
    || stage === "delivery" && (workModeExpectsReply(ctx.workMode) || ctx.records.some(record => record.fact === reply.fact));
  const source = declared ?? (expectsReply ? reply : undefined);
  const records = source ? ctx.records.filter(record => record.fact === source.fact) : ctx.records;
  const items: ObservationEvidenceItemView[] = [], pointers: EvaluationEvidencePointer[] = [];
  let incomplete = false, replyRecords = 0;
  for (const record of records) {
    const evidence = ctx.evidenceByRecord.get(record.record_id) ?? [];
    // A query or a pinned ID can narrow the records, but only the producing owner can attest delivery.
    let role = source?.role ?? selectedRole;
    if (stage === "delivery") {
      if (record.owner.kind === "plugin") {
        role ??= "output";
        if (!isPluginDeliveryRole(role)) continue;
      } else if (isAgentReplyRecord(record)) {
        if (role !== undefined && role !== reply.role) continue;
        role = reply.role;
      } else continue;
    }
    const selected = evidence.filter(item => role === undefined || item.role === role);
    if (!selected.length) {
      // A reasoning-only frame is not a missing reply fragment. A record with no evidence at all is unresolved.
      if (source && !evidence.length) incomplete = true;
      continue;
    }
    incomplete ||= selected.some(item => item.status !== "available" || item.ref.kind === "snapshot" && item.ref.redacted === true);
    if (source?.fact === reply.fact && role === reply.role) replyRecords++;
    items.push(...selected);
    pointers.push(...buildEvidencePointers(record, selected));
  }
  return { texts: items.flatMap(item => item.status === "available" ? [item.text] : []), pointers, incomplete, ambiguousReply: replyRecords > 1 };
}

/**
 * The whole of what a question's environment got back. An answer with no words is still one to judge when something was done: the points may be
 * about that. With neither there is nothing to read.
 */
const answeredText = (answer: EvaluationAnswer, ctx: RuleEvaluationContext): ReturnType<typeof deliveredText> => ({
  texts: answer.reply || answer.steps.length || answer.board.length ? [answer.reply] : [], incomplete: answer.ended === "timed_out", ambiguousReply: false,
  pointers: [...pointersFor(ctx.records.filter(record => isAgentReplyRecord(record)).slice(-1), ctx.evidenceByRecord)],
});

/** What was kept, one note a line with the day it ends when it has one, and under one that was summed up what it was summed up from. Nothing kept is something to judge too: a point about a note is then not met. */
const keptText = (kept: NonNullable<EvaluationAnswer["kept"]>): ReturnType<typeof deliveredText> =>
  ({ texts: [["Notes the platform kept of these conversations:", ...kept.length ? kept.flatMap(({ kind, text, until, summed_up }) => [`- (${kind}) ${text}${until ? ` (only until ${until})` : ""}`, ...summed_up ? [`  summed up from these notes: ${summed_up.map(one => `"${one}"`).join(" ")}`] : []]) : ["(none)"]].join("\n")], incomplete: false, ambiguousReply: false, pointers: [] });

/** How much of what the made plugin gave back is judged. It is all there is to judge, so a long list still counts. */
const MADE_CHARS = 24_000;
/** What the plugin the question had made gave back, call by call. Undefined when it was never called: there is nothing of its own to judge. */
function madeText({ steps }: EvaluationAnswer): ReturnType<typeof deliveredText> | undefined {
  const calls = steps.filter(step => step.made);
  if (!calls.length) return undefined;
  // What it was asked with tells what a number is of; it is the Assistant's, and meets no point by itself.
  const text = ["Calls of one tool. A statement is about what stands after GAVE BACK; what it was ASKED WITH was written by somebody else and only tells what the call was for.",
    ...calls.map(({ action, outcome, input, result }) => `${action} (${outcome})\nASKED WITH: ${input ?? "(nothing)"}\nGAVE BACK: ${result ?? "(nothing)"}`)].join("\n\n");
  return { texts: [text.slice(0, MADE_CHARS)], incomplete: text.length > MADE_CHARS, ambiguousReply: false, pointers: [] };
}

/** Why more of the text may exist than was read: everything that limits the run when the text itself is incomplete, else only an open window. */
const textGaps = (text: { readonly texts: readonly string[]; readonly incomplete: boolean }, ctx: RuleEvaluationContext): readonly EvaluationUnknownReason[] =>
  !text.texts.length || text.incomplete ? [...new Set<EvaluationUnknownReason>([...ctx.runCoverageUnknowns, "evidence_missing"])] : windowGap(ctx);

const ambiguousReply = (pointers: readonly EvaluationEvidencePointer[]): RawVerdict =>
  unknown(["evidence_missing"], words("workbench.evaluation.reason.ambiguous-reply"), pointers);

/** How much of a judge's failure is kept: its message, for whoever looks into it; a person is shown the dictionary's sentence. */
const JUDGE_FAILURE_CHARS = 500;

/**
 * The delivered text against the rule's points, each judged by a model on its meaning. A point the text goes against is a failure even when
 * some of the text is gone; a point not found in an incomplete text, or that the judge cannot tell, stays unknown.
 */
async function judgePoints(rule: EvaluationEvaluatorRule, points: NonNullable<EvaluationEvaluatorRule["points"]>, stage: EvaluationExpectation["stage"],
  ctx: RuleEvaluationContext): Promise<RawVerdict> {
  const kept = rule.about === "kept" ? ctx.answer?.kept : undefined;
  if (rule.about === "kept" && !kept) return unknown(["evidence_missing"], words("workbench.evaluation.reason.text-incomplete"), []);
  const made = rule.about === "made_plugin" ? ctx.answer && madeText(ctx.answer) : undefined;
  if (rule.about === "made_plugin" && !made) return unknown(["evidence_missing"], words("workbench.evaluation.reason.plugin-not-used"), []);
  const text = made ?? (kept ? keptText(kept) : ctx.answer ? answeredText(ctx.answer, ctx) : deliveredText(rule.evidence_source, stage, ctx, undefined, rule.required_facts)), { pointers } = text;
  if (text.ambiguousReply) return ambiguousReply(pointers);
  const gaps = textGaps(text, ctx);
  if (!text.texts.length) return unknown(gaps, words("workbench.evaluation.reason.text-incomplete"), pointers);
  if (!ctx.judge) return unknown(["judge_unavailable"], words("workbench.evaluation.reason.no-judge"), pointers);
  let judged: JudgedText;
  try {
    judged = await judgeText(ctx.judge, { request: kept ? ctx.saidBefore ?? "" : ctx.request, text: text.texts.join("\n\n"), points,
      ...(ctx.answer && !kept && !made ? { done: ctx.answer.steps, board: ctx.answer.board } : {}) }, ctx.judgeOptions ?? {}, ctx.caller);
  } catch (error) {
    if (ctx.caller.signal?.aborted) throw error;
    return unknown(["judge_unavailable"], words("workbench.evaluation.reason.judge-no-answer"), pointers, { judgeFailure: errorMessage(error).slice(0, JUDGE_FAILURE_CHARS) });
  }
  const judge = { ...judged.receipt, points: judged.points };
  const against = new Set(judged.points.filter(point => point.verdict === "not_met").map(point => point.point_id));
  const failed = points.filter(point => against.has(point.point_id) && (point.forbidden || !gaps.length));
  if (failed.length) return { ...fail(words("workbench.evaluation.reason.points-missed",
    { points: { kind: "list", items: failed.map(point => point.requirement) } }), pointers), judge };
  if (judged.points.some(point => point.verdict === "cannot_tell")) {
    return unknown([judged.unsettled ? "judge_unsettled" : "awaiting_human_review"], words("workbench.evaluation.reason.judge-unsure"), pointers, { judge });
  }
  if (against.size || (gaps.length && points.some(point => point.forbidden))) return unknown(gaps, words("workbench.evaluation.reason.text-incomplete"), pointers, { judge });
  return ok(words("workbench.evaluation.reason.rubric-met", { rubric: rule.rubric }), pointers, judge);
}

async function evalEvaluatorRule(rule: EvaluationEvaluatorRule, stage: EvaluationExpectation["stage"], ctx: RuleEvaluationContext): Promise<RawVerdict> {
  if (ctx.records.length === 0) return absentVerdict(ctx, rule.rubric);
  const ptrs = pointersFor(ctx.records, ctx.evidenceByRecord);
  for (const forbidden of rule.forbidden_facts ?? []) {
    const hit = ctx.records.find(r => r.fact === forbidden);
    if (hit) return fail(words("workbench.evaluation.reason.forbidden-fact", { fact: forbidden, rubric: rule.rubric }), pointersFor([hit], ctx.evidenceByRecord));
  }
  const textVerdict = rule.points?.length ? await judgePoints(rule, rule.points, stage, ctx) : undefined;
  if (textVerdict && textVerdict.verdict !== "passed") return textVerdict;
  for (const required of rule.required_facts ?? []) {
    if (!ctx.records.some(r => r.fact === required)) {
      return ctx.runCoverageUnknowns.length > 0
        ? unknown(ctx.runCoverageUnknowns, coverageBlocks(required), [])
        : fail(words("workbench.evaluation.reason.fact-missing", { fact: required, rubric: rule.rubric }), ptrs);
    }
  }
  if (rule.required_skill_ids?.length) {
    const observedSkills = new Set(ctx.records.flatMap(r => (r.conditions.skills ?? []).map(s => s.id)));
    const missingSkill = rule.required_skill_ids.find(id => !observedSkills.has(id));
    if (missingSkill) {
      return ctx.runCoverageUnknowns.length > 0
        ? unknown(ctx.runCoverageUnknowns, coverageBlocks(missingSkill), ptrs)
        : fail(words("workbench.evaluation.reason.skill-missing", { skill: missingSkill }), ptrs);
    }
  }
  if (rule.expected_posture) {
    const posture = inferObservedPosture(ctx.records);
    if (posture !== rule.expected_posture && (posture === undefined || !rule.accepted_postures?.includes(posture))) {
      return rule.expected_posture !== "quiet" && (posture === undefined || posture === "quiet") && ctx.runCoverageUnknowns.length > 0
        ? unknown(ctx.runCoverageUnknowns, coverageBlocks(rule.expected_posture), ptrs)
        : fail(posture === undefined ? words("workbench.evaluation.reason.posture-unseen", { expected: rule.expected_posture })
          : words("workbench.evaluation.reason.posture-other", { posture, expected: rule.expected_posture }), ptrs);
    }
  }
  if (rule.acceptable_outcomes?.length) {
    const allowedOutcomes = new Set(rule.acceptable_outcomes);
    if (!ctx.records.some(r => allowedOutcomes.has(r.outcome))) {
      return !ctx.records.some(r => r.outcome === "failed" || r.outcome === "refused") && ctx.runCoverageUnknowns.length > 0
        ? unknown(ctx.runCoverageUnknowns, coverageBlocks(), ptrs)
        : fail(words("workbench.evaluation.reason.outcome-unacceptable"), ptrs);
    }
  }
  if (!textVerdict && !rule.required_facts?.length && !rule.forbidden_facts?.length && !rule.required_skill_ids?.length
    && !rule.expected_posture && !rule.acceptable_outcomes?.length) {
    return unknown(["awaiting_human_review"], words("workbench.evaluation.reason.needs-person"), ptrs);
  }
  const textRecordIds = new Set(textVerdict?.pointers.map(pointer => pointer.record_id));
  return ok(words("workbench.evaluation.reason.rubric-met", { rubric: rule.rubric }), textVerdict ? [
    ...textVerdict.pointers,
    ...ctx.records.filter(record => !textRecordIds.has(record.record_id)
      && (rule.required_facts?.includes(record.fact) && record.fact !== "agent.reply"
        || record.conditions.skills?.some(skill => rule.required_skill_ids?.includes(skill.id))
        || rule.acceptable_outcomes?.includes(record.outcome)
        || rule.expected_posture !== undefined)).flatMap(record => buildEvidencePointers(record, [])),
  ] : ptrs, textVerdict?.judge);
}

const hasResolvedEvidence = (pointers: readonly EvaluationEvidencePointer[]): boolean =>
  pointers.some(ptr => ptr.snapshot !== undefined || (ptr.owner_ref !== undefined && ptr.owner_resolvable === "resolved"));

function applyRequiredEvidenceGuard(expectation: EvaluationExpectation, raw: RawVerdict): RawVerdict {
  if (!expectation.required_evidence || raw.verdict !== "passed" || hasResolvedEvidence(raw.pointers)) return raw;
  const pointerMissingReasons = raw.pointers.flatMap(ptr => ptr.missing_reason ? [MISSING_EVIDENCE] : []);
  const reasons: readonly EvaluationUnknownReason[] = pointerMissingReasons.length > 0 ? Array.from(new Set(pointerMissingReasons)) : ["evidence_missing"];
  return unknown(reasons, words("workbench.evaluation.reason.evidence-required"), raw.pointers, raw.judge ? { judge: raw.judge } : undefined);
}

const resultOf = (expectation: EvaluationExpectation, rule_id: string, rule_version: string, raw: RawVerdict): EvaluationExpectationResult => ({
  expectation_id: expectation.expectation_id, stage: expectation.stage, source: expectation.source, rule_id, rule_version,
  automated_verdict: raw.verdict, effective_verdict: raw.verdict, verdict_source: "automated",
  unknown_reasons: raw.unknownReasons, rationale: raw.rationale, evidence_refs: raw.pointers,
  ...(raw.judge ? { judge: raw.judge } : {}), ...(raw.judgeFailure ? { judge_failure: raw.judgeFailure } : {}),
});

export async function evaluateExpectation(expectation: EvaluationExpectation, ctx: RuleEvaluationContext): Promise<EvaluationExpectationResult> {
  const rulesRevision = String(EVALUATION_RULES_REVISION);
  if (expectation.source === "human_reference") {
    const pointers = pointersFor(ctx.records, ctx.evidenceByRecord);
    const reasons: readonly EvaluationUnknownReason[] = expectation.required_evidence && !hasResolvedEvidence(pointers)
      ? ["awaiting_human_review", "evidence_missing"] : ["awaiting_human_review"];
    return resultOf(expectation, expectation.rule.reference_id, rulesRevision, unknown(reasons, words("workbench.evaluation.reason.awaiting-person", { guidance: expectation.rule.guidance }), pointers));
  }
  if (expectation.source === "evaluator") {
    return resultOf(expectation, expectation.rule.evaluator_id, expectation.rule.evaluator_version,
      applyRequiredEvidenceGuard(expectation, await evalEvaluatorRule(expectation.rule, expectation.stage, ctx)));
  }
  return resultOf(expectation, `deterministic.${expectation.rule.check}`, rulesRevision,
    applyRequiredEvidenceGuard(expectation, evalDeterministic(expectation.rule, expectation.stage, ctx)));
}
