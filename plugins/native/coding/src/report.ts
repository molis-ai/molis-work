import { AGENT_QUESTION_UNAVAILABLE_KEYS } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { materialLabels, methodLabel } from "./material-labels.js";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingReportStepsMarkdown, type CodingReportSteps } from "./report-steps.js";
import { explainCodingFailure } from "./failure-words.js";
import { codingReportInputsMarkdown } from "./report-inputs.js";
import { roundRequest, type CodingRunView } from "./rounds.js";
import { activeLeafSteps } from "./active-steps.js";
import type { ArtifactReference, ArtifactVersionRecord, FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentCommandOutput, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingUsageSummary } from "./usage.js";
import { codingGoalVersionLabel } from "./goal-versions.js";
import { childStepLabel, codingErrors, codingText } from "./words.js";
import { CODING_REPORT_TYPE, codingArtifacts, type CodingReport } from "./artifacts.js";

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

/** How the round ended, as the report's status says it. */
const REPORT_PHASE = { completed: "coding.report.doc.phase.completed", failed: "coding.report.doc.phase.failed",
  stopped: "coding.report.doc.phase.stopped", cancelled: "coding.report.doc.phase.cancelled" } as const;

function literal(value: string): string {
  const fences = value.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(3, ...fences.map(item => item.length + 1)));
  return `${fence}\n${value}\n${fence}`;
}

export function createCodingExecutionReport(input: {
  session_id: string; runtime_id: string; title: string; run: CodingRunView;
  commands: CodingExecutionReport["commands"];
  steps?: CodingReportSteps;
  goal?: CodingExecutionReport["goal"];
  goal_source_error?: CodingExecutionReport["goal_source_error"];
}): CodingExecutionReport {
  const { run } = input;
  if (!isTerminalAgentPhase(run.phase)) {
    throw codingErrors.invalid("Cannot save a report until the round settles", { key: "coding.server.report-not-ready" });
  }
  const phase = (value: string) => codingText(REPORT_PHASE[value as keyof typeof REPORT_PHASE]);
  // The opening and subsequent material blocks use the same transport role. Only the receipt names the request.
  const task = roundRequest(run) || codingText("coding.turn.request-unavailable");
  // Why the round ended, in the same words its card says; the run's `stop_reason` is for developers.
  const failure = run.phase === "completed" ? null : explainCodingFailure(run, codingText);
  const modelAnswer = run.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text).join("\n\n");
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
    : `${item.name} · ${item.name === "compaction" ? item.target || codingText("common.agent.compaction.target") : item.target} · ${
    codingText(item.state === "completed" ? "coding.report.doc.activity-returned" : item.state === "failed" ? "coding.report.doc.activity-failed" : "coding.report.doc.activity-unknown")
  }`).join("\n");
  const changedFiles = [...new Set(run.activity.filter(item => item.activity_kind === "file-change" && item.state === "completed" && item.target).map(item => item.target))];
  let lastEditAt = -1, lastPassAt = -1;
  const cmdMap = new Map(input.commands.map(entry => [entry.call_id, entry.output]));
  run.activity.forEach((item, idx) => {
    if (item.activity_kind === "file-change" && item.state === "completed") lastEditAt = idx;
    if (item.activity_kind === "command") {
      const out = cmdMap.get(item.call_id);
      if (out && !out.timed_out && !out.cancelled && out.exit_code === 0) lastPassAt = idx;
    }
  });
  const staleCheck = lastEditAt >= 0 && lastPassAt >= 0 && lastEditAt > lastPassAt;
  const unknownCmdCount = input.commands.filter(({ output }) => !output || (!output.timed_out && !output.cancelled && output.exit_code === null)).length;
  const cancelledCmdCount = input.commands.filter(({ output }) => Boolean(output && !output.timed_out && output.cancelled)).length;
  const failedCmdCount = input.commands.filter(({ output }) => Boolean(output && (output.timed_out || (!output.cancelled && output.exit_code !== null && output.exit_code !== 0)))).length;
  const passedCmdCount = input.commands.filter(({ output }) => Boolean(output && !output.timed_out && !output.cancelled && output.exit_code === 0)).length;
  const openSteps = activeLeafSteps(run.step_board?.nodes ?? []).filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state));
  const deliveredSummary = changedFiles.length
    ? codingText("coding.report.doc.delivered", { count: changedFiles.length, files: listArg(changedFiles.slice(0, 12)),
      more: changedFiles.length > 12 ? codingText("coding.report.doc.delivered-more", { count: changedFiles.length }) : "" })
    : codingText("coding.report.doc.delivered-none");
  const verifiedSummary = input.commands.length === 0
    ? codingText("coding.report.doc.verified-none")
    : [
        codingText("coding.report.doc.verified-counts", { count: input.commands.length, passed: passedCmdCount, failed: failedCmdCount,
          cancelled: cancelledCmdCount > 0 ? codingText("coding.report.doc.verified-cancelled", { count: cancelledCmdCount }) : "", unknown: unknownCmdCount }),
        staleCheck ? codingText("coding.report.doc.verified-stale") : "",
        unknownCmdCount > 0 ? codingText("coding.report.doc.verified-unknown") : "",
      ].filter(Boolean).join(" ");
  const remainingSummary = [
    openSteps.length ? codingText("coding.report.doc.remaining-steps", { count: openSteps.length, steps: listArg(openSteps.slice(0, 6).map(n => n.title ?? n.id)) }) : "",
    run.awaiting_input.length ? codingText("coding.report.doc.remaining-questions", { count: run.awaiting_input.length }) : "",
    unknownCmdCount > 0 ? codingText("coding.report.doc.remaining-commands", { count: unknownCmdCount }) : "",
    run.phase !== "completed" ? codingText("coding.report.doc.remaining-phase", { phase: phase(run.phase) }) : "",
  ].filter(Boolean).join(" ") || codingText("coding.report.doc.remaining-none");
  const lastCheckpoint = run.turn_changes?.at(-1)?.files?.at(-1)?.checkpoint_id;
  const whereSummary = [
    run.frozen.directories?.execution.kind === "worktree" ? codingText("coding.report.doc.where-worktree", { worktree: run.frozen.directories.execution.worktree_id }) : codingText("coding.report.doc.where-project"),
    changedFiles.length ? codingText("coding.report.doc.where-changed", { count: changedFiles.length,
      checkpoint: lastCheckpoint ? codingText("coding.report.doc.where-checkpoint", { checkpoint: lastCheckpoint }) : "" }) : codingText("coding.report.doc.where-unchanged"),
  ].join(" ");
  const usage = codingUsageSummary(run.usage, codingText);
  const { directory: _directory, ...frozen } = run.frozen;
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
      section(codingText("coding.report.doc.status"), `${codingText("coding.report.doc.status-body", { phase: phase(run.phase) })}\n${codingText("coding.report.doc.status-ended", { ended: run.ended_at ?? codingText("coding.report.doc.ended-unrecorded") })}${failure ? `\n${failure.title}${codingText("coding.timeline.colon")}${failure.hint}` : ""}`),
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
      ...(frozen.subagent_workspaces?.length ? [section(codingText("coding.report.doc.subagent-heading"), `${literal(frozen.subagent_workspaces.map(item => item.directory.canonical_path).join("\n"))}\n${codingText("coding.report.doc.subagent-note")}`)] : []),
      section(codingText("coding.report.doc.config-heading"), literal([
        codingText("coding.report.doc.config-model", { model: frozen.model_id }),
        codingText("coding.report.doc.config-role", { role: frozen.role_id }),
        codingText("coding.report.doc.config-prompts", { prompts: listArg(frozen.prompts.map(p => `${p.layer}: ${p.prompt_id}${p.user_revision === undefined ? "" : ` r${p.user_revision}`}`)) }),
        codingText("coding.report.doc.config-skills", { skills: listed(frozen.skills.map(methodLabel)) }),
        codingText("coding.report.doc.config-mcp", { tools: listed(frozen.mcp_tools.map(t => `${t.server}/${t.tool} ${t.version} ${codingText("coding.report.doc.config-version", { version: String(t.configuration_version) })}`)) }),
        codingText("coding.report.doc.config-mcp-sources", { sources: listed((frozen.mcp_sources ?? []).map(s => `${s.server} ${codingText("coding.report.doc.config-version", { version: String(s.configuration_version) })}`)) }),
        codingText("coding.report.doc.config-materials", { materials: listed(materialLabels(frozen.text_materials).map((label, at) => label || (frozen.text_materials[at]!.source_version_uuid ? codingText("coding.turn.material") : frozen.text_materials[at]!.material_id))) }),
      ].join("\n"))),
      section(codingText("coding.report.doc.usage-heading"), `${usage}${!run.usage.compaction && run.activity.some(item => item.name === "compaction") ? `\n${codingText("coding.report.doc.usage-main-only")}` : ""}`),
      section(codingText("coding.report.doc.boundary-heading"), codingText("coding.report.doc.boundary")),
    ].join("\n\n"),
  };
}
