import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { codingArtifacts, CODING_REPORT_TYPE, CODING_CHANGESET_TYPE } from "./artifacts.js";
import { withRound } from "./rounds.js";
import { codingChangeSetLine, codingChangeSetPreview, readCodingChangeSet, createCodingChangeSet, codingChangeFeedback, codingChangeStats } from "./changeset.js";
import { codingOutputs } from "./outputs.js";
import { COMMIT_DRAFT_OUTPUT, commitDraftMaterial, composeCommitMessage, type CommitMessageDraft } from "./commit-draft.js";
import { codingDraft } from "./drafts.js";
import { runGoalContext } from "./goal-context.js";
import { artifactReferenceOf } from "./materials.js";
import { codingReportSteps } from "./report-steps.js";
import { codingReportPreview, codingReportPublication, codingReportLine, createCodingExecutionReport, readCodingExecutionReport } from "./report.js";
import { type CodingActivation, selected } from "./route-activation.js";
import { codingActions, type CodingBeforeWrite } from "./route-entry.js";
import { bodyOf } from "./route-selections.js";
import { text } from "./run-inputs.js";
import { sessionTitleFor } from "./session-title.js";
import type { CodingSessionRecord } from "./store.js";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, isTerminalAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingErrors, codingText } from "./words.js";
import { GIT_ACTIONS, gitAnswers, type WriterIntegrationResult } from "./git-actions.js";

/** The integrations Coding asked Git for, as Git records them now; none without Git (a round then wrote in the main workspace alone). */
async function integrationResults(a: CodingActivation, beforeWrite: CodingBeforeWrite): Promise<readonly WriterIntegrationResult[]> {
  if (!gitAnswers(a.context.services?.actions, GIT_ACTIONS.integrationResults)) return [];
  return codingActions(a.context, beforeWrite).invoke(GIT_ACTIONS.integrationResults, {});
}

/** Coding routes for what a round fixes: its change set, its report, their outputs, the outputs listed, and a commit message drafted from them. */

const queryReference = (query: Readonly<Record<string, string>>) => query.version_uuid === undefined ? undefined : artifactReferenceOf({ version_uuid: query.version_uuid });

/** A round's report: the fixed version when there is one; built from the round and, when asked, fixed now. */
export const roundReport = async (a: CodingActivation, record: CodingSessionRecord, runId: string, save: boolean, beforeWrite: CodingBeforeWrite, fixedOnly = false, pinned?: ArtifactReference) => {
  const { context } = a;
  const artifacts = codingArtifacts(context);
  const existing = readCodingExecutionReport(artifacts, record.session_id, runId, pinned);
  if (existing) return existing;
  if (fixedOnly || pinned) throw codingErrors.invalid("Cannot read the original report", { key: "coding.server.report-unreadable" });
  if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
  const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
  const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
  const ref = snapshot.runs.find(entry => entry.run_id === runId);
  if (!ref) throw codingErrors.invalid("Run does not belong to the session", { key: "coding.server.run-elsewhere" });
  const run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view));
  if (!isTerminalAgentPhase(run.phase)) throw codingErrors.invalid("Cannot save a report until the round settles", { key: "coding.server.report-not-ready" });
  const commands = await Promise.all((run.command_outputs ?? []).map(async command => {
    try {
      const output = await codingActions(context, beforeWrite).invoke(agent.readCommandOutput, [session, { run_id: runId, call_id: command.call_id }]);
      return { call_id: command.call_id, output };
    } catch { return { call_id: command.call_id, output: null }; }
  }));
  // The round number keeps two fixed reports of one session apart wherever they are listed.
  const report = createCodingExecutionReport({ session_id: record.session_id, runtime_id: record.runtime_id, title: `${sessionTitleFor(record)} · ${codingText("coding.turn.number", { number: snapshot.runs.indexOf(ref) + 1 })}`, run, commands, steps: codingReportSteps(context, record.session_id, run), ...runGoalContext(context, run) });
  if (!save) return { report, reference: null, saved_at: null };
  // No asynchronous gap between recheck and publish: concurrent clicks share
  // the existing fixed version, even if their evidence reads finished later.
  await beforeWrite(); beforeWrite.assert_current();
  const saved = readCodingExecutionReport(artifacts, record.session_id, runId);
  if (saved) return saved;
  const result = artifacts.publish({ artifact_id: codingReportLine(record.session_id, runId), version: 1, artifact_type_id: CODING_REPORT_TYPE, schema_version: 1,
    content: { kind: "inline", payload: JSON.parse(JSON.stringify(report)) }, ...codingReportPublication(report, record.session_id, runId, context) });
  return { report, reference: { version_uuid: result.artifact.version_uuid }, version: result.artifact.version, saved_at: result.artifact.created_at };
};
const reportRoute = (a: CodingActivation, save: boolean) => a.route(save ? "coding.save-report" : "coding.read-report", async (request, _api, execution, beforeWrite) =>
  roundReport(a, selected(a, request, execution), text(request.params.runId, "coding.field.run"), save, beforeWrite, request.query?.fixed === "1", queryReference(request.query)));
const reportOutput = (a: CodingActivation, write: boolean) => a.route(write ? "coding.select-report-output" : "coding.report-output", async (request, _api, execution) => {
  const session = selected(a, request, execution);
  const saved = readCodingExecutionReport(codingArtifacts(a.context), session.session_id, text(request.params.runId, "coding.field.run"));
  if (!saved) throw codingErrors.invalid("Selecting report output requires a fixed report", { key: "coding.server.report-save-first" });
  const outputs = a.context.services!.outputs!;
  if (write) {
    const body = bodyOf(request);
    const expected = body.expected_reference === null ? null : artifactReferenceOf(body.expected_reference);
    outputs.select({ port: "report", reference: saved.reference, expected_reference: expected });
  }
  const current = outputs.reference("report");
  return { reference: saved.reference, current, selected: current?.version_uuid === saved.reference.version_uuid };
});

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  (a) => {
    const { context, route } = a;
    return [false, true].map(save => route(save ? "coding.save-changeset" : "coding.read-changeset", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), runId = text(request.params.runId, "coding.field.run");
      // 只回统计 (`stats`): the same round, answered in lines alone — no text of any file, no reader markup.
      const stats = !save && request.query?.stats === "1";
      const pinned = queryReference(request.query);
      const existing = readCodingChangeSet(context, record.session_id, runId, pinned);
      if (existing) return stats ? codingChangeStats(existing.change) : { ...existing, output: context.services!.outputs!.reference("changeset") };
      if (pinned || request.query?.fixed === "1") throw codingErrors.invalid("Cannot read the original change set", { key: "coding.server.change-unreadable" });
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]), ref = snapshot.runs.find(run => run.run_id === runId);
      if (!ref) throw codingErrors.invalid("Run does not belong to the session", { key: "coding.server.run-elsewhere" });
      const run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view));
      const change = createCodingChangeSet(record.session_id, run, await codingActions(a.context, beforeWrite).invoke(agent.readRunReviews, [session, ref]), await integrationResults(a, beforeWrite));
      if (stats) return codingChangeStats(change);
      if (!save) return { change, reference: null, saved_at: null, output: context.services!.outputs!.reference("changeset") };
      await beforeWrite(); beforeWrite.assert_current();
      const saved = readCodingChangeSet(context, record.session_id, runId);
      if (saved) return { ...saved, output: context.services!.outputs!.reference("changeset") };
      const result = context.services!.processItems!.record({ artifact_id: codingChangeSetLine(record.session_id, runId), version: 1, artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1,
        content: { kind: "inline", payload: JSON.parse(JSON.stringify(change)) },
        metadata: { title: `${sessionTitleFor(record)} · 第 ${snapshot.runs.indexOf(ref) + 1} 轮固定变更`, session_id: record.session_id, run_id: runId } });
      return { change, reference: { version_uuid: result.artifact.version_uuid }, version: result.artifact.version, saved_at: result.artifact.created_at, output: context.services!.outputs!.reference("changeset") };
    }));
  },
  (a) => {
    const { context, route } = a;
    return route("coding.changeset-output", async (request, _api, execution) => {
      const record = selected(a, request, execution), saved = readCodingChangeSet(context, record.session_id, text(request.params.runId, "coding.field.run"));
      if (!saved) throw codingErrors.invalid("No fixed change set", { key: "coding.server.change-save-first" });
      const body = bodyOf(request), expected = body.expected_reference === null ? null : artifactReferenceOf(body.expected_reference);
      context.services!.outputs!.select({ port: "changeset", reference: saved.reference, expected_reference: expected });
      return { ...saved, output: context.services!.outputs!.reference("changeset") };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.changeset-feedback", async (request, _api, execution) => {
      const record = selected(a, request, execution), runId = text(request.params.runId, "coding.field.run");
      const saved = readCodingChangeSet(context, record.session_id, runId);
      if (!saved) throw codingErrors.invalid("Line comments require a fixed change set", { key: "coding.server.change-save-for-notes" });
      const source = `${sessionTitleFor(record)} · 固定变更 v${saved.version} · ${saved.saved_at}`;
      return { task: codingChangeFeedback(saved.change, source, bodyOf(request).comments), reference: saved.reference };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.reports", async () => {
      const reports = codingOutputs(context, [CODING_REPORT_TYPE]).flatMap(({ record }) => {
        const value = codingReportPreview(record);
        if (!value) return [];
        const { body_markdown: _body, ...entry } = value;
        return [entry];
      });
      return { reports };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.artifacts", async request => {
      const reference = queryReference(request.query);
      const records = reference ? [codingArtifacts(context).read(reference)] : codingOutputs(context, [CODING_REPORT_TYPE, CODING_CHANGESET_TYPE]).map(item => item.record);
      const artifacts = records.flatMap(record => {
        const report = codingReportPreview(record);
        if (report) { const { body_markdown: _body, ...entry } = report; return [{ ...entry, kind: "report", file_count: 0 }]; }
        const saved = codingChangeSetPreview(record);
        if (!saved) return [];
        const { change, ...entry } = saved;
        return [{ ...entry, kind: "changeset", file_count: change.files.length }];
      }).sort((a, b) => b.saved_at.localeCompare(a.saved_at) || a.reference.version_uuid.localeCompare(b.reference.version_uuid));
      return { artifacts };
    });
  },
  // The model drafts a commit message from the rounds that changed files; the person edits it and commits under review.
  (a) => {
    const { projectId, route } = a;
    return route("coding.commit-draft", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), runId = text(request.params.runId, "coding.field.run"), body = bodyOf(request);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const agents = codingActions(a.context, beforeWrite);
      const snapshot = await agents.invoke(agent.readSession, [session]);
      const at = snapshot.runs.findIndex(run => run.run_id === runId);
      if (at < 0) throw codingErrors.invalid("Run does not belong to the session", { key: "coding.server.run-elsewhere" });
      const rounds: Array<{ number: number; run: AgentRunView; change: ReturnType<typeof createCodingChangeSet> }> = [];
      const integrations = await integrationResults(a, beforeWrite);
      // A session can move between repositories. Only the selected round's execution directory contributes to its commit.
      let directory: string | undefined;
      for (let index = at; index >= 0; index--) {
        const ref = snapshot.runs[index]!, view = await agents.invoke(agent.readRun, [session, ref]);
        const place = view.frozen.directories?.execution;
        const path = place?.kind === "worktree" ? `worktree:${place.worktree_id}` : view.frozen.directory?.canonical_path;
        if (index === at) directory = path;
        else if (!directory || path !== directory) continue;
        const run = withRound(a.context, view);
        if (!isTerminalAgentPhase(run.phase)) continue;
        let change: ReturnType<typeof createCodingChangeSet>;
        try { change = createCodingChangeSet(record.session_id, run, await agents.invoke(agent.readRunReviews, [session, ref]), integrations); } catch { continue; }
        if (change.files.some(file => file.review.execution === "applied")) rounds.unshift({ number: index + 1, run, change });
      }
      if (!rounds.length) throw codingErrors.invalid("No saved changes to draft from", { key: "coding.server.no-saved-edits" });
      const plan = execution.sessions.plan(projectId, record.session_id);
      const selection = typeof body.provider_id === "string" && typeof body.model_id === "string" ? { provider_id: body.provider_id, model_id: body.model_id } : undefined;
      const input = commitDraftMaterial({ ...(plan?.confirmed ? { planTitle: plan.content.title } : {}), rounds });
      const draft = await codingDraft(a.context, { prompt: "coding.commit-draft", output: COMMIT_DRAFT_OUTPUT,
        material: input.material, ...(selection ? { model_selection: selection } : {}) }, beforeWrite);
      return { message: draft.json_invalid ? draft.text : composeCommitMessage(draft.value as CommitMessageDraft), ...(draft.json_invalid ? { json_invalid: true } : {}), truncated: draft.truncated, usage: draft.usage, rounds: input.rounds };
    });
  },
  (a) => [reportRoute(a, false), reportRoute(a, true), reportOutput(a, false), reportOutput(a, true)],
];

/** The change-set and report routes of one activation. */
export const changesetsRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));
