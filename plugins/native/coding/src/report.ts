import { personalSupplement, delegated, roundChecks, type WorkRound } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_QUESTION_UNAVAILABLE_KEYS } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { listArg, tryUiText, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogLabels, roleNames, isRoundDirectory, materialLabels, explainCodingFailure, codingUsageSummary, codingGoalVersionLabel, childStepLabel, codingErrors, codingText } from "./words.js";
import { isCheckReceipt, capabilityStepName, isTerminalAgentPhase, type AgentCommandOutput, type AgentRunView, type AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import { roundRequest, type CodingRunView } from "./rounds.js";
import { checkWords, helperFiles, ownCheckLines, pendingWords, quoted as literal, uncheckedLines } from "./round-checks.js";
import { coveredWords, findingMeta, leftBy, lookWords, unended } from "./round-look.js";
import { setAside } from "./round-reminded.js";
import { activeLeafSteps, doneAgain, stepOfTask, verdictStands, type StepVerdict } from "./active-steps.js";
import type { ArtifactReference, ArtifactVersionRecord, FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, bindArtifactPreview, defineArtifactPreviewAction, type KeptVersionReader, bindActionHandler, defineErrorCodes, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPrivateStorage, PluginStartContext, PluginArtifactClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CODING_REPORT_TYPE, codingArtifacts, type CodingReport, type CodingChangeSet, CODING_ARTIFACT_SCHEMA_VERSIONS } from "./artifacts.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { confirmedPlan, type CodingFixedPlan } from "./plans.js";
import { executionSteps } from "./active-steps.js";
import { codingResultDocument, type CodingResultDocument } from "./contract.js";
import { codingChangeSetPreview } from "./changeset.js";

export interface CodingExecutionReport extends CodingReport {
  steps?: CodingReportSteps;
  goal?: { goal_id: string; title: string; agreement_version: number; goal_event_cursor: number; reference: ArtifactReference } | null;
  goal_source_error?: { references: ArtifactReference[]; reason: string };
  source: { session_id: string; runtime_id: string; runtime_session_id: string };
  state: AgentRunView["phase"];
  ended_at: string | null;
  task: string;
  model_answer: string;
  frozen: Omit<AgentRunView["frozen"], "directory">;
  usage: AgentRunView["usage"];
  commands: Array<{ call_id: string; output: AgentCommandOutput | null }>;
}

const CODING_PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
/** A report is a version of its session, fixed at one finished round: the round is the version's source revision. */
const REPORT_OBJECT = "coding_session";

/** What the 成果库's record of a fixed Coding report says of it, without its content: which session and round, its title and when. */
export function codingReportEntry(artifact: FixedVersionRecord | null) {
  if (!artifact || artifact.artifact_type_id !== CODING_REPORT_TYPE || artifact.schema_version !== 1
    || artifact.producer_plugin_id !== CODING_PLUGIN || artifact.availability !== "available" || !("origin" in artifact)) return null;
  const { origin, title } = artifact as ArtifactVersionRecord;
  if (origin.kind !== "pinned" || origin.subject.kind !== REPORT_OBJECT || !origin.subject.id || !origin.revision) return null;
  return { title, run_id: origin.revision, session_id: origin.subject.id, reference: { version_uuid: artifact.version_uuid }, version: artifact.version,
    saved_at: artifact.created_at, archived: artifact.lifecycle_state === "archived" };
}

/** Reads `content` as the report `artifact` records; content of another session or round is not its report. */
export function codingReportPreview(artifact: FixedVersionRecord | null, content: unknown) {
  const entry = codingReportEntry(artifact), report = content as Partial<CodingExecutionReport> | null;
  if (!entry || !report || typeof report !== "object" || typeof report.title !== "string" || typeof report.body_markdown !== "string"
    || report.run_id !== entry.run_id || report.source?.session_id !== entry.session_id) return null;
  return { ...entry, body_markdown: report.body_markdown };
}

export function codingFixedVersions(context: PluginStartContext) {
  if (!context.services?.fixedVersions) throw new ActionError("actions.unredeemed", "Fixed version service is missing", { text_key: "common.error.unavailable" });
  return context.services.fixedVersions;
}

export interface CodingSavedReport { report: CodingExecutionReport; reference: ArtifactReference; version: number; saved_at: string }

/** Keeps a round's report. The caller has looked for one already: a round has one report, and saving again answers it. */
export const keepCodingReport = (context: PluginStartContext, report: CodingExecutionReport) => codingFixedVersions(context).fix({
  object_kind: REPORT_OBJECT, object_id: report.source.session_id, source_revision: report.run_id, artifact_type_id: CODING_REPORT_TYPE, schema_version: 1,
  title: report.title, content: { json: JSON.parse(JSON.stringify(report)) } });

/** The fixed report of one round, or null. The 成果库 is asked for its record too, so an archived report is refused, never saved over. */
/** Whether a round has a fixed report: its record only, which Coding may read outside a call (its body is read in one, `coding.reports.read`). */
export function codingReportKept(context: PluginStartContext, sessionId: string, runId: string): boolean {
  return codingFixedVersions(context).list(REPORT_OBJECT, sessionId).some(version => version.source_revision === runId);
}

export async function readCodingExecutionReport(context: PluginStartContext, sessionId: string, runId: string, pinned?: ArtifactReference): Promise<CodingSavedReport | null> {
  const versions = codingFixedVersions(context);
  const kept = pinned ? versions.get(pinned.version_uuid) : versions.list(REPORT_OBJECT, sessionId).find(version => version.source_revision === runId);
  if (!kept) return null;
  const reference = { version_uuid: kept.version_uuid }, artifact = codingArtifacts(context).read(reference);
  if (!artifact) return null;
  const report = await versions.readJson(kept.version_uuid, CODING_REPORT_TYPE) as CodingExecutionReport, read = codingReportPreview(artifact, report);
  if (!read || read.session_id !== sessionId || read.run_id !== runId) {
    throw codingErrors.invalid("Saved report belongs to another session or run", { key: "coding.server.report-mismatch" });
  }
  // When and which version, as Coding fixed it: the same answer the save gave.
  return { report, reference, version: kept.ordinal, saved_at: kept.fixed_at };
}

export function createCodingExecutionReport(input: {
  session_id: string; runtime_id: string; title: string; run: CodingRunView;
  commands: CodingExecutionReport["commands"];
  steps?: CodingReportSteps;
  goal?: CodingExecutionReport["goal"];
  goal_source_error?: CodingExecutionReport["goal_source_error"];
  /** What its sub-tasks did in the same folder (`helpersIn`). */
  helpers?: WorkRound["children"] | "unreadable";
  /** The rounds the platform went on from by itself to this one, oldest first: what they left is this one's to say. */
  earlier?: readonly WorkRound[];
  /** What another AI found in the piece of work it ended (`lookAt`). */
  look?: AgentRunView["second_look"];
  /** The Skills in use now, in the reader's language: what the round froze is the model's own copy of their names. */
  skills?: Parameters<typeof catalogLabels>[0];
}): CodingExecutionReport {
  const { run } = input;
  if (!isTerminalAgentPhase(run.phase)) {
    throw codingErrors.invalid("Cannot save a report until the round settles", { key: "coding.server.report-not-ready" });
  }
  // The opening and subsequent material blocks use the same transport role. Only the receipt names the request.
  const task = roundRequest(run) || codingText("coding.turn.request-unavailable");
  // Why the round ended, in the same words its card says; the run's `stop_reason` is for developers.
  const failure = run.phase === "completed" ? null : explainCodingFailure(run, codingText);
  // What it said before it was told of what was left, and then answered anew, stands in no conversation as its answer.
  const before = new Set(setAside(run).map(one => one.reply)), modelAnswer = run.turns.filter(turn => turn.kind === "assistant" && !before.has(turn)).map(turn => turn.text).join("\n\n");
  const supplemental = codingReportInputsMarkdown(run, literal);
  const commandEvidence = input.commands.map(({ call_id, output }) => {
    if (!output) return codingText("coding.report.doc.command-unreadable", { call: call_id });
    const state = output.timed_out ? codingText("coding.report.doc.command-timed-out") : output.cancelled ? codingText("coding.report.doc.command-cancelled")
      : output.exit_code === null ? codingText("coding.report.doc.command-exit-unknown") : codingText("coding.report.doc.command-exit", { code: String(output.exit_code) });
    return `${state}${output.truncated ? codingText("coding.report.doc.command-truncated") : ""}\n${literal(output.command)}\n${codingText("coding.report.doc.stdout")}\n${literal(output.stdout)}\n${codingText("coding.report.doc.stderr")}\n${literal(output.stderr)}`;
  }).join("\n\n");
  // Model reasoning is not evidence of anything done, so the report's activity lists only operations.
  const activity = run.activity.filter(item => item.name !== "reasoning").map(item => item.name === "subagent"
    ? `${codingText("coding.field.subtask")} · ${item.target} · ${childStepLabel(item)}`
    : `${item.name} · ${capabilityStepName(item) ?? (item.name === "compaction" ? item.target || codingText("common.agent.compaction.target") : item.target)} · ${
    codingText(item.state === "completed" ? "coding.report.doc.activity-returned" : item.ended_by === "person-declined" ? "coding.timeline.declined" : item.state === "failed" ? "coding.report.doc.activity-failed" : "coding.report.doc.activity-unknown")
  }`).join("\n");
  const outputs = new Map(input.commands.map(entry => [entry.call_id, entry.output]));
  // Judged as the conversation judges it, from the same receipts: what ran since the round's first change, each command by its newest run.
  const checks = roundChecks({ ...run, activity: run.activity.map(item => {
    const output = outputs.get(item.call_id), end = !output ? undefined : output.timed_out ? "timed-out" as const : output.cancelled ? "cancelled" as const : output.exit_code;
    return end === undefined || end === null ? item : { ...item, command_end: end };
  }) }, input.helpers === "unreadable" ? [] : input.helpers, input.earlier);
  const changedFiles = [...checks.edited, ...helperFiles(checks.edited, input.helpers === "unreadable" ? [] : input.helpers).map(([file]) => codingText("coding.report.doc.delivered-helper", { file }))];
  const writeLines = [...ownCheckLines(checks), ...uncheckedLines(run.checks), ...(checks.pending ? [{ name: checks.pending.command, meta: pendingWords(checks.pending) }] : [])].map(({ name, meta }) => [name, meta].filter(Boolean).join(" · "));
  const checkLines = [...checks.failed, ...(checks.passed ? [checks.passed] : [])].map(check => `${check.command || codingText("coding.round.command")} · ${checkWords(check)}`)
    .concat(checks.helped.map(one => `${one.command || codingText("coding.round.command")} · ${[checkWords(one), codingText("coding.outcome.helper-ran")].join(" · ")}`), writeLines, input.helpers === "unreadable" ? [codingText("coding.server.subtasks-unreadable")] : []);
  const { look } = input, lookLines = look ? [`${codingText("coding.look.name")} · ${lookWords(look)}`, ...leftBy(look).map(one => `${unended(one.problem)} · ${findingMeta(one)}`), ...[coveredWords(look)].filter(Boolean)] : [];
  const shellCommands = input.commands.filter(({ call_id }) => !isCheckReceipt(call_id));
  const unknownCmdCount = shellCommands.filter(({ output }) => !output || (!output.timed_out && !output.cancelled && output.exit_code === null)).length;
  const cancelledCmdCount = shellCommands.filter(({ output }) => Boolean(output && !output.timed_out && output.cancelled)).length;
  const failedCmdCount = shellCommands.filter(({ output }) => Boolean(output && (output.timed_out || (!output.cancelled && output.exit_code !== null && output.exit_code !== 0)))).length;
  const passedCmdCount = shellCommands.filter(({ output }) => Boolean(output && !output.timed_out && !output.cancelled && output.exit_code === 0)).length;
  const openSteps = activeLeafSteps(run.step_board?.nodes ?? []).filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state));
  const deliveredSummary = changedFiles.length
    ? codingText("coding.report.doc.delivered", { count: changedFiles.length, files: listArg(changedFiles.slice(0, 12)),
      more: changedFiles.length > 12 ? codingText("coding.report.doc.delivered-more", { count: changedFiles.length }) : "" })
    : codingText("coding.report.doc.delivered-none");
  const verifiedBase = shellCommands.length === 0
    ? checkLines.length > 0
      ? ""
      : codingText(delegated(run) ? "coding.report.doc.verified-subtasks" : "coding.report.doc.verified-none")
    : [
        codingText("coding.report.doc.verified-counts", { count: shellCommands.length, passed: passedCmdCount, failed: failedCmdCount,
          cancelled: cancelledCmdCount > 0 ? codingText("coding.report.doc.verified-cancelled", { count: cancelledCmdCount }) : "", unknown: unknownCmdCount }),
        unknownCmdCount > 0 ? codingText("coding.report.doc.verified-unknown") : "",
        checks.none ? codingText("coding.report.doc.verified-none-after") : "",
      ].filter(Boolean).join(" ");
  const verifiedAfter = checkLines.length ? `${codingText(changedFiles.length ? "coding.report.doc.verified-after" : "coding.report.doc.verified-summary")}\n${literal(checkLines.join("\n"))}` : "";
  const verifiedSummary = [verifiedBase, verifiedAfter, lookLines.length ? `${codingText("coding.report.doc.reviewed")}\n${literal(lookLines.join("\n"))}` : ""].filter(Boolean).join("\n");
  const remainingSummary = [
    openSteps.length ? codingText("coding.report.doc.remaining-steps", { count: openSteps.length, steps: listArg(openSteps.slice(0, 6).map(n => n.title ?? n.id)) }) : "",
    run.awaiting_input.length ? codingText("coding.report.doc.remaining-questions", { count: run.awaiting_input.length }) : "",
    unknownCmdCount > 0 ? codingText("coding.report.doc.remaining-commands", { count: unknownCmdCount }) : "",
    run.phase !== "completed" ? codingText("coding.report.doc.remaining-phase", { phase: runStateText(run.phase) }) : "",
  ].filter(Boolean).join(" ") || codingText("coding.report.doc.remaining-none");
  const lastCheckpoint = run.turn_changes?.at(-1)?.files?.at(-1)?.checkpoint_id;
  const whereSummary = [
    run.frozen.directories?.execution.kind === "worktree" ? codingText("coding.report.doc.where-worktree", { worktree: run.frozen.directories.execution.worktree_id }) : codingText("coding.report.doc.where-project"),
    changedFiles.length ? codingText("coding.report.doc.where-changed", { count: changedFiles.length,
      checkpoint: lastCheckpoint ? codingText("coding.report.doc.where-checkpoint", { checkpoint: lastCheckpoint }) : "" }) : codingText("coding.report.doc.where-unchanged"),
  ].join(" ");
  const usage = codingUsageSummary(run.usage, codingText);
  const { directory: _directory, ...frozen } = run.frozen;
  const materials = frozen.text_materials.filter(item => !isRoundDirectory(item));
  const fixedTitle = (reference: ArtifactReference) => frozen.text_materials.find(item => item.source_version_uuid === reference.version_uuid)?.title
    || codingText("coding.turn.material");
  const none = codingText("coding.report.doc.none-chosen");
  const listed = (items: readonly string[]) => items.length ? listArg(items) : none;
  const section = (heading: string, body: string) => `## ${heading}\n${body}`;
  return {
    title: `${input.title} · ${codingText("coding.report.label")}`, run_id: run.ref.run_id,
    source: { session_id: input.session_id, runtime_id: input.runtime_id, runtime_session_id: run.ref.session_id },
    ...(input.steps ? { steps: structuredClone(input.steps) } : {}),
    state: run.phase, ended_at: run.ended_at, task, model_answer: modelAnswer,
    ...(input.goal ? { goal: structuredClone(input.goal) } : {}),
    ...(input.goal_source_error ? { goal_source_error: structuredClone(input.goal_source_error) } : {}),
    frozen: structuredClone(frozen), usage: structuredClone(run.usage), commands: structuredClone(input.commands),
    body_markdown: [
      section(codingText("coding.report.doc.status"), `${codingText("coding.report.doc.status-body", { phase: runStateText(run.phase) })}\n${codingText("coding.report.doc.status-ended", { ended: run.ended_at ?? codingText("coding.report.doc.ended-unrecorded") })}${failure ? `\n${failure.title}${codingText("coding.timeline.colon")}${failure.hint}` : ""}`),
      section(codingText("coding.report.doc.delivered-heading"), deliveredSummary),
      section(codingText("coding.report.doc.verified-heading"), verifiedSummary),
      section(codingText("coding.report.doc.remaining-heading"), remainingSummary),
      section(codingText("coding.report.doc.where-heading"), whereSummary),
      section(codingText("coding.report.doc.task-heading"), task || codingText("coding.report.doc.task-missing")),
      ...(input.steps ? [codingReportStepsMarkdown(run, input.steps, literal)] : []),
      ...(input.goal_source_error ? [section(codingText("coding.report.doc.goal-source-heading"), `${codingText("coding.report.doc.goal-source-body")}\n${literal(`${input.goal_source_error.reason}\n${codingText("coding.report.doc.goal-source-fixed", { references: listArg(input.goal_source_error.references.map(fixedTitle)) })}`)}`)] : []),
      ...(input.goal ? [section(codingText("coding.report.doc.goal-heading"), `${literal(`${input.goal.title}\n${codingText("coding.report.doc.goal-id", { goal: input.goal.goal_id })}\n${codingGoalVersionLabel(input.goal, codingText)} · ${codingText("coding.report.doc.goal-event", { cursor: String(input.goal.goal_event_cursor) })}\n${codingText("coding.report.doc.goal-fixed", { reference: fixedTitle(input.goal.reference) })}`)}\n${codingText("coding.report.doc.goal-note")}`)] : []),
      ...(supplemental ? [supplemental] : []),
      ...(run.awaiting_input.length ? [section(codingText("coding.report.doc.questions-heading"), run.awaiting_input.map(question => `${literal(question.prompt)}\n${question.unavailable_code ? codingText(AGENT_QUESTION_UNAVAILABLE_KEYS[question.unavailable_code]) : question.unavailable_reason || codingText("coding.report.doc.question-closed")}`).join("\n\n"))] : []),
      section(codingText("coding.report.doc.answer-heading"), `${codingText("coding.report.doc.answer-note")}\n\n${modelAnswer || codingText("coding.report.doc.answer-missing")}`),
      section(codingText("coding.report.doc.commands-heading"), commandEvidence || codingText(run.command_outputs === undefined ? "coding.report.doc.commands-no-index" : "coding.report.doc.commands-none")),
      section(codingText("coding.report.doc.activity-heading"), activity ? literal(activity) : codingText("coding.report.doc.activity-none")),
      section(codingText("coding.report.doc.character-heading"), frozen.character ? literal(`${frozen.character.title}\n${codingText("coding.report.doc.character-saved", { at: frozen.character.saved_at })}\n${codingText("coding.report.doc.character-tools", { tools: frozen.host_tools?.length ? listArg(frozen.host_tools) : codingText("coding.report.doc.character-no-tools") })}\n\n${frozen.character.instructions}`) : codingText("coding.report.doc.character-none")),
      section(codingText("coding.report.doc.config-heading"), literal([
        codingText("coding.report.doc.config-model", { model: frozen.model_id }),
        codingText("coding.report.doc.config-role", { role: roleNames()[frozen.role_id] ?? frozen.role_id }),
        codingText("coding.report.doc.config-prompts", { prompts: listArg(frozen.prompts.map(p => `${p.layer}: ${p.prompt_id}${p.user_revision === undefined ? "" : ` r${p.user_revision}`}`)) }),
        codingText("coding.report.doc.config-skills", { skills: listed(frozen.skills.map(catalogLabels(input.skills ?? []))) }),
        codingText("coding.report.doc.config-mcp-sources", { sources: listed((frozen.mcp_sources ?? []).map(s => `${s.server} ${codingText("coding.report.doc.config-version", { version: String(s.configuration_version) })}`)) }),
        codingText("coding.report.doc.config-materials", { materials: listed(materialLabels(materials).map((label, at) => label || (materials[at]!.source_version_uuid ? codingText("coding.turn.material") : materials[at]!.material_id))) }),
      ].join("\n"))),
      section(codingText("coding.report.doc.usage-heading"), `${usage}${!run.usage.compaction && run.activity.some(item => item.name === "compaction") ? `\n${codingText("coding.report.doc.usage-main-only")}` : ""}`),
      section(codingText("coding.report.doc.boundary-heading"), codingText("coding.report.doc.boundary")),
    ].join("\n\n"),
  };
}

// Merged from report-inputs.ts
/** The ledger's fact about a supplement, in the shared receipt's words (`common.input-receipts.fact.*`). */
const FACT = { received: "common.input-receipts.fact.received", applied: "common.input-receipts.fact.applied", read: "common.input-receipts.fact.read",
  unread: "common.input-receipts.fact.unread", withdrawn: "common.input-receipts.fact.withdrawn" } as const;

/**
 * The report's 补充要求 (§4.7, RCPT-341–343): one entry per supplement, read only from the round's own view, which the
 * runtime projects from its ledger (`projectInputReceipts`); Coding keeps no copy. The ledger's fact and the person's words
 * are kept apart, said in the shared receipt's words (`common.input-receipts.*`, BL-158). Whatever the person or the
 * model wrote goes in a fenced block, so it reads as quoted material on the page and to a later model, never as the report's
 * own words. "Took effect" needs an observed result and is not written here (D21).
 */
export function codingReportInputsMarkdown(run: AgentRunView, literal: (value: string) => string): string {
  const steers = run.turns.filter(turn => personalSupplement(turn) !== undefined);
  if (!steers.length) return "";
  const number = new Map(steers.map((turn, index) => [turn.steer!.id, index + 1]));
  const entries = steers.map((turn, index) => {
    const steer = turn.steer!;
    const lines = [codingText("coding.report.doc.inputs-entry", { index: index + 1, fact: codingText(FACT[steer.state]) })];
    if (steer.about) lines.push(codingText("coding.report.doc.inputs-correction", { about: number.has(steer.about) ? codingText("coding.report.doc.inputs-name", { index: number.get(steer.about)! }) : codingText("coding.report.doc.inputs-earlier") }));
    const corrections = steers.filter(other => other.steer!.about === steer.id).map(other => codingText("coding.report.doc.inputs-name", { index: number.get(other.steer!.id)! }));
    if (corrections.length) lines.push(codingText("coding.report.doc.inputs-corrected-by", { names: listArg(corrections) }));
    const open = steer.questions?.filter(question => question.state === "open" || question.state === "unresolved").length ?? 0;
    if (open) lines.push(codingText("coding.report.doc.inputs-open-questions", { count: open }));
    lines.push(codingText("coding.report.doc.inputs-words"), literal(personalSupplement(turn)!));
    return lines.join("\n");
  });
  return [`## ${codingText("coding.report.doc.inputs-heading")}`, codingText("coding.report.doc.inputs-note"),
    ...entries].join("\n\n");
}

// Merged from report-steps.ts
/** Evidence captured when the report is saved, never a live task ledger. */
export interface CodingReportSteps {
  board?: AgentStepBoard;
  verdicts: Record<string, StepVerdict>;
  unavailable_reason?: string;
}

export function codingReportSteps(context: PluginStartContext, sessionId: string, run: AgentRunView): CodingReportSteps | undefined {
  const entries = codingRoundPlans(context, sessionId, [run]);
  const plan = run.frozen.execution_plan;
  if (!plan && !entries.length) return undefined;
  const unavailable = (reason: string): CodingReportSteps => ({ verdicts: {}, unavailable_reason: reason });
  if (!plan) return unavailable(codingText("coding.report.doc.steps-plan-only"));
  const entry = entries.length === 1 ? entries[0] : undefined;
  if (!entry?.plan || entry.plan.confirmed?.version_uuid !== plan.source.version_uuid) {
    return unavailable(entry?.error || codingText("coding.report.doc.steps-plan-unverifiable"));
  }
  if (entry.board_error || !entry.board) return unavailable(entry.board_error || codingText("coding.report.doc.steps-board-unreadable"));
  const ids = entry.board.nodes.map(node => node.id);
  if (new Set(ids).size !== ids.length || plan.steps.some(step => !ids.includes(step.id))
    || entry.board.nodes.some(node => !plan.steps.some(step => step.id === node.id) && !node.inserted)) return unavailable(codingText("coding.report.doc.steps-board-mismatch"));
  return structuredClone({ board: entry.board, verdicts: entry.verdicts ?? {} });
}

/** A step's state as the saved report says it: the model's report, never a check. */
const STEP_STATE: Record<AgentStepBoard["nodes"][number]["state"], string> = {
  "not-started": "coding.report.doc.step-state.not-started", ready: "coding.report.doc.step-state.ready", running: "coding.report.doc.step-state.running",
  succeeded: "coding.report.doc.step-state.succeeded", failed: "coding.report.doc.step-state.failed", cancelled: "coding.report.doc.step-state.cancelled",
  blocked: "coding.report.doc.step-state.blocked", waiting: "coding.report.doc.step-state.waiting", "needs-reconciliation": "coding.report.doc.step-state.needs-reconciliation",
};

export function codingReportStepsMarkdown(run: AgentRunView, evidence: CodingReportSteps, literal: (value: string) => string): string {
  const plan = run.frozen.execution_plan;
  const board = evidence.board;
  const sections = [`## ${codingText("coding.report.doc.steps-heading")}`, codingText("coding.report.doc.steps-note")];
  if (plan) {
    const source = run.frozen.text_materials.find(item => item.source_version_uuid === plan.source.version_uuid);
    sections.push(literal(codingText("coding.report.doc.steps-plan", { plan: source?.title || plan.title })));
  }
  if (evidence.unavailable_reason) sections.push(literal(evidence.unavailable_reason));
  if (board) sections.push(literal(`${codingText("coding.report.doc.steps-board", { board: board.taskboard_id, plan: `${board.plan} v${board.version}` })}\n${codingText(board.terminal ? "coding.report.doc.steps-board-ended" : "coding.report.doc.steps-board-open")}`));
  const steps = board ? board.nodes.map(node => plan?.steps.find(step => step.id === node.id) ?? {
    id: node.id, title: node.title || node.id,
    acceptance: node.inserted?.acceptance ?? "",
  }) : plan?.steps ?? [];
  for (const [index, step] of steps.entries()) {
    const node = board?.nodes.find(node => node.id === step.id);
    const verdict = evidence.verdicts[step.id];
    const lines = [codingText("coding.report.doc.step-title", { index: index + 1, title: step.title }), ...(step.acceptance ? [codingText("coding.report.doc.step-acceptance", { acceptance: step.acceptance })] : []),
      codingText(node ? STEP_STATE[node.state] : "coding.report.doc.step-unknown")];
    if (node) {
      // A person's record and a handover are not the model's report; a subtask's report says which subtask.
      const label = (by?: AgentStepBoard["nodes"][number]["reports"][number]["by"]) => by?.kind === "person" ? codingText("coding.report.doc.step-by-person") : by?.kind === "handover" ? codingText("coding.report.doc.step-by-handover")
        : by && by.kind !== "session" ? codingText("coding.report.doc.step-by-subtask", { label: by.label }) : codingText("coding.report.doc.step-by-model");
      if (node.owner && node.owner.kind !== "session") lines.push(codingText("coding.report.doc.step-owner", { owner: node.owner.kind === "person" ? codingText("coding.report.doc.step-owner-person") : node.owner.label }));
      lines.push(...node.reports.map(report => codingText("coding.report.doc.step-report", { by: label(report.by), note: report.note })));
      if (!node.reports.length) lines.push(codingText("coding.report.doc.step-no-reports"));
    }
    if (verdict) {
      const current = node !== undefined && verdictStands(verdict, node);
      lines.push(current ? codingText(verdict.status === "accepted" ? "coding.report.doc.verdict-accepted" : "coding.report.doc.verdict-rework")
        : codingText(verdict.status === "accepted" ? "coding.report.doc.verdict-past-accepted" : "coding.report.doc.verdict-past-rework"),
        codingText("coding.report.doc.verdict-actor", { actor: verdict.actor, at: verdict.at }), verdict.notes || codingText("coding.report.doc.verdict-no-notes"));
    } else lines.push(codingText(evidence.unavailable_reason ? "coding.report.doc.verdict-unverifiable" : "coding.report.doc.verdict-none"));
    sections.push(literal(lines.join("\n")));
  }
  return sections.join("\n\n");
}

// Merged from round-plans.ts
interface CodingRoundPlan {
  run_id: string;
  revision: number | null;
  plan: CodingFixedPlan | null;
  error: string | null;
  board?: AgentStepBoard;
  board_error?: string;
  verdicts?: Record<string, StepVerdict>;
}

const stepVerdictKey = (session: string, task: string) => `step-verdict:${session}:${stepOfTask(task)}`;
/** What the person made of a step of the conversation's board, as it was last said. */
export function readStepVerdict(storage: PluginPrivateStorage, session: string, task: string): StepVerdict | undefined {
  const saved = storage.get(stepVerdictKey(session, task));
  return typeof saved === "string" ? JSON.parse(saved) as StepVerdict : undefined;
}
/** A window that still shows an earlier doing of the step cannot put its word over what was said of the later one. */
export const saidOfLater = (storage: PluginPrivateStorage, session: string, task: string): boolean => { const saved = readStepVerdict(storage, session, task); return saved !== undefined && doneAgain(task, [saved.task]); };
/** `null`: they took it back. */
export const saveStepVerdict = (storage: PluginPrivateStorage, session: string, task: string, verdict: StepVerdict | null): void => {
  if (verdict) storage.set(stepVerdictKey(session, task), JSON.stringify(verdict)); else storage.delete(stepVerdictKey(session, task));
};

/** Resolve only this session's original frozen references, never its newer draft. */
export function codingRoundPlans(context: PluginStartContext, sessionId: string, runs: readonly AgentRunView[]): CodingRoundPlan[] {
  return runs.flatMap(run => run.frozen.text_materials.filter(material => material.subject?.kind === "coding_plan" && material.subject.id === sessionId).map(material => {
    const revision = Number(material.read_revision);
    try {
      if (!Number.isSafeInteger(revision) || revision < 1 || !isUuid(material.source_version_uuid)) throw new Error("Invalid frozen plan reference");
      const plan = confirmedPlan(context, sessionId, revision, { version_uuid: material.source_version_uuid });
      const frozen = run.frozen.execution_plan;
      const original = frozen && frozen.source.version_uuid === material.source_version_uuid
        && JSON.stringify(frozen.steps) === JSON.stringify(executionSteps(plan.content));
      const verdicts: Record<string, StepVerdict> = {};
      if (original && run.step_board) for (const node of run.step_board.nodes) {
        const said = readStepVerdict(context.services!.storage!, sessionId, `plan-${run.step_board.plan}.${node.id}`);
        if (said) verdicts[node.id] = said;
      }
      return { run_id: run.ref.run_id, revision, plan, error: null,
        ...(original ? { board: run.step_board, board_error: run.step_board_error, verdicts } : frozen ? { board_error: codingText("coding.records.plan-steps-differ") } : {}) };
    } catch {
      return { run_id: run.ref.run_id, revision: Number.isSafeInteger(revision) && revision > 0 ? revision : null,
        plan: null, error: codingText("coding.records.plan-original-unreadable") };
    }
  }));
}

// Merged from artifact-preview.ts
/**
 * A saved run report as its Markdown body (specs/artifact-positioning A4); the run itself stays in Coding. A report whose
 * identity does not match its own session and round is not previewed.
 */
const rawCodingArtifactPreview = defineArtifactPreviewAction("coding.artifacts.preview", "Coding 执行报告", ["artifact:read"]);
export const codingArtifactPreview = { ...rawCodingArtifactPreview, action: { ...rawCodingArtifactPreview.action, title_text: { key: "coding.action.artifacts-preview.title" }, description: "Preview the Markdown body of a saved Coding run report.", description_text: { key: "coding.action.artifacts-preview.description" } } };
export const codingArtifactPreviewHandler = (kept: KeptVersionReader) => bindArtifactPreview(codingArtifactPreview, CODING_REPORT_TYPE, (artifact, content) => {
  const report = codingReportPreview(artifact, content);
  if (!report) throw new ActionError("actions.input_invalid", "Report does not match its session and run", { text_key: "coding.error.report-preview" });
  return { media_type: "text/markdown", text: report.body_markdown };
}, kept);

// Merged from results-document.ts
/** The refusal of a result that is not a fixed Coding report or change set of this project, or is no longer current. */
const codingResultErrors = defineErrorCodes("coding", { shelf_material_invalid: "invalid" });

const DECISION_KEYS = {
  pending: "coding.result.change.decision.pending",
  approved: "coding.result.change.decision.approved",
  rejected: "coding.result.change.decision.rejected",
  cancelled: "coding.result.change.decision.cancelled",
} as const satisfies Record<CodingChangeSet["files"][number]["review"]["decision"], string>;
const DECISION_FALLBACK: Record<keyof typeof DECISION_KEYS, string> = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};
const EXECUTION_KEYS = {
  applied: "coding.result.change.execution.applied",
  failed: "coding.result.change.execution.failed",
  unknown: "coding.result.change.execution.unknown",
  "not-applied": "coding.result.change.execution.not-applied",
} as const satisfies Record<CodingChangeSet["files"][number]["review"]["execution"], string>;
const EXECUTION_FALLBACK: Record<keyof typeof EXECUTION_KEYS, string> = {
  applied: "Applied",
  failed: "Failed",
  unknown: "Outcome unconfirmed",
  "not-applied": "Not applied",
};

/** The change set's files, each with the reviewed text before and after it and what became of the write. */
function codingChangeSetMarkdown(change: CodingChangeSet): string {
  return change.files.map((file, index) => {
    const review = file.review;
    const heading = tryUiText("coding.result.change.heading", { index: index + 1, path: file.path }) ?? `## Change ${index + 1} · ${file.path}`;
    const decision = tryUiText(DECISION_KEYS[review.decision]) ?? DECISION_FALLBACK[review.decision];
    const execution = tryUiText(EXECUTION_KEYS[review.execution]) ?? EXECUTION_FALLBACK[review.execution];
    const meta = tryUiText("coding.result.change.meta", { decision, execution }) ?? `Decision: ${decision}; execution status when saved: ${execution}`;
    const reviewLine = tryUiText("coding.result.change.review-id", { id: review.review_id }) ?? `Original review: ${review.review_id}`;
    const beforeLabel = review.before_text === null
      ? (tryUiText("coding.result.change.before-missing") ?? "Before (file did not exist):")
      : (tryUiText("coding.result.change.before") ?? "Before:");
    const afterSection = file.kind === "deleted"
      ? (tryUiText("coding.result.change.after-deleted") ?? "After: file deleted")
      : `${tryUiText("coding.result.change.after") ?? "After:"}\n${literal(review.after_text)}`;
    return `${heading}\n\n${meta}\n${reviewLine}\n\n${beforeLabel}\n${literal(review.before_text ?? "")}\n\n${afterSection}`;
  }).join("\n\n") + (change.files.length ? "" : (tryUiText("coding.result.change.none") ?? "No readable text-edit reviews in this turn; check the execution record below for commands and external actions."));
}

/** The 成果库's record of a report Coding keeps itself; an archived or unavailable one is null, refused below in Coding's words. */
function keptRecord(context: PluginStartContext, ref: ArtifactReference) {
  try { return codingArtifacts(context).read(ref); }
  catch (error) {
    const reason = error instanceof ActionError ? error.details?.reason : undefined;
    if (reason === "artifact_archived" || reason === "artifact_unavailable") return null;
    throw error;
  }
}

/**
 * The version is read as this plugin's own: a report from the fixed versions Coding keeps, a change set from its process items. An archived
 * one, one of another project or another kind is refused here in Coding's words.
 */
async function readCodingResultDocument(context: PluginStartContext, ref: ArtifactReference): Promise<CodingResultDocument> {
  const versions = codingFixedVersions(context);
  if (!context.services?.processItems) throw new ActionError("actions.unredeemed", "Process item service is missing", { text_key: "common.error.unavailable" });
  const kept = versions.get(ref.version_uuid), record = kept ? keptRecord(context, ref) : context.services.processItems.readOwn(ref);
  if (!record || record.project_id !== context.project_id || record.lifecycle_state !== "active") throw codingResultErrors.shelf_material_invalid("Result is inactive or outside the project", { key: "coding.error.result-inactive" });
  const report = kept ? codingReportPreview(record, await versions.readJson(kept.version_uuid, CODING_REPORT_TYPE)) : null, changes = codingChangeSetPreview(record);
  if (!report && !changes) throw codingResultErrors.shelf_material_invalid("Result is not a fixed report or change set", { key: "coding.error.result-unsupported" });
  const value = report ?? changes!;
  return { reference: value.reference, title: value.title, saved_at: value.saved_at, markdown: report ? report.body_markdown : codingChangeSetMarkdown(changes!.change) };
}

export const codingResultDocumentHandler = (context: PluginStartContext): ActionHandlerBinding =>
  bindActionHandler(codingResultDocument, ({ reference }) => readCodingResultDocument(context, reference));

// Merged from outputs.ts
type CodingOutputRecord = NonNullable<ReturnType<PluginArtifactClient["read"]>>;

/**
 * The fixed versions of the given kinds that this project's Coding pinned itself, in the order of `types`, as the platform lists
 * what the Manifest consumes. The platform keeps only the versions it recorded Coding as producing (BL-375), so a version of the same
 * type another producer pinned is neither listed nor read. The list is asked for once and each own version read once: a page refreshes
 * these while a session is open.
 */
export function codingOutputs(context: PluginStartContext, types: readonly string[]): Array<{ reference: ArtifactReference; record: CodingOutputRecord }> {
  const artifacts = codingArtifacts(context), rows = artifacts.listConsumable({ producer_plugin_id: context.plugin_id });
  return types.flatMap(type => rows.filter(row => row.artifact_type_id === type && row.schema_version === CODING_ARTIFACT_SCHEMA_VERSIONS[type]).flatMap(row => {
    const reference = { version_uuid: row.version_uuid }, record = artifacts.read(reference);
    return record ? [{ reference, record }] : [];
  }));
}

/** The references of one kind of Coding's own fixed versions. */
export const codingOutputReferences = (context: PluginStartContext, type: string): ArtifactReference[] => codingOutputs(context, [type]).map(output => output.reference);

