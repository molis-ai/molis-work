import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { codingArtifacts, CODING_REPORT_TYPE, CODING_CHANGESET_TYPE } from "./artifacts.js";
import { fileReviewKey, fileReviewOf, readRoundStand, withRound, roundTask, type CodingRunView } from "./rounds.js";
import { codingChangeSetLine, codingChangeSetPreview, readCodingChangeSet, createCodingChangeSet, codingChangeStats } from "./changeset.js";
import { codingOutputs, codingReportSteps, codingReportEntry, codingReportKept, createCodingExecutionReport, keepCodingReport, readCodingExecutionReport, type CodingSavedReport } from "./report.js";
import { codingDraft } from "./drafts.js";
import { helpersIn } from "./round-checks.js";
import { codingActions, type CodingBeforeWrite, bodyOf } from "./route-entry.js";
import { runGoalContext } from "./goal-context.js";
import { displayCatalog } from "./skills.js";
import { artifactReferenceOf } from "./materials.js";
import { codingRouteActions } from "./route-actions.js";
import { type CodingActivation, runCoalescedRead, selected } from "./route-activation.js";
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { text } from "./run-inputs.js";
import { sessionTitleFor, codingErrors, codingText } from "./words.js";
import type { CodingSessionRecord } from "./store.js";
import type { PluginRouteBinding, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, isTerminalAgentPhase, roundChecks, type AgentRunView, type WorkRound } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";

/** Coding routes for what a round fixes: its change set, its report, their outputs, the outputs listed, and a commit message drafted from them. */

const queryReference = (query: Readonly<Record<string, string>>) => query.version_uuid === undefined ? undefined : artifactReferenceOf({ version_uuid: query.version_uuid });

/** A round's report: the fixed version when there is one; built from the round and, when asked, fixed now. */
export const roundReport = async (a: CodingActivation, record: CodingSessionRecord, runId: string, save: boolean, beforeWrite: CodingBeforeWrite, fixedOnly = false, pinned?: ArtifactReference) => {
  const { context } = a;
  const existing = await readCodingExecutionReport(context, record.session_id, runId, pinned);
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
    } catch (error) { rethrowIfCancelledOrDenied(error); return { call_id: command.call_id, output: null }; }
  }));
  const childrenOf = async (of: typeof run) => of.frozen.host_tools.includes("dispatch-subagent") ? await codingActions(context, beforeWrite).invoke(agent.listSubagents, [session, of.ref]).catch(error => { rethrowIfCancelledOrDenied(error); return undefined; }) : [];
  const children = await childrenOf(run), helpers = children && helpersIn(run.frozen.directory?.canonical_path, children), earlier: WorkRound[] = [];
  // Read back while what it came to still turns on the round before: it goes on with that one by itself, or a command had not passed before it changed anything.
  for (let at = snapshot.runs.indexOf(ref) - 1; at >= 0; at--) {
    const { failed, helped } = roundChecks(run, helpers, earlier);
    if ((earlier[0]?.run ?? run).frozen?.goes_on !== "wait" && ![...failed, ...helped].some(one => one.failed_before)) break;
    const before = await codingActions(context, beforeWrite).invoke(agent.readRun, [session, snapshot.runs[at]!]);
    earlier.unshift({ run: before, children: helpersIn(before.frozen.directory?.canonical_path, await childrenOf(before) ?? []) });
  }
  // The round number keeps two fixed reports of one session apart wherever they are listed.
  const report = createCodingExecutionReport({ session_id: record.session_id, runtime_id: record.runtime_id, title: `${sessionTitleFor(record)} · ${codingText("coding.turn.number", { number: snapshot.runs.indexOf(ref) + 1 })}`, run, commands, helpers: helpers ?? "unreadable", earlier, steps: codingReportSteps(context, record.session_id, run),
    ...(run.frozen.skills.length ? { skills: await displayCatalog(codingActions(context, beforeWrite)) } : {}), ...runGoalContext(context, run) });
  if (!save) return { report, reference: null, saved_at: null };
  await beforeWrite(); beforeWrite.assert_current();
  // One save of a round at a time: concurrent clicks share the version the first one keeps, with isolated caller checks and abort.
  return runCoalescedRead(
    a.reports,
    `${record.session_id}\n${runId}`,
    async () => {
      const saved = await readCodingExecutionReport(context, record.session_id, runId);
      if (saved) return saved;
      const { version } = await keepCodingReport(context, report);
      return { report, reference: { version_uuid: version.version_uuid }, version: version.ordinal, saved_at: version.fixed_at };
    },
    beforeWrite,
  );
};
const reportRoute = (a: CodingActivation, save: boolean) => a.route(save ? "coding.save-report" : "coding.read-report", async (request, _api, execution, beforeWrite) =>
  roundReport(a, selected(a, request, execution), text(request.params.runId, "coding.field.run"), save, beforeWrite, request.query?.fixed === "1", queryReference(request.query)));
/**
 * A round's fixed report, for a route that runs outside a declared action: its body is read through Coding's own `coding.reports.read` for the
 * caller, as reading kept bytes takes a call made for someone (S-asset-bytes). Null when the round has none.
 */
export const savedRoundReport = async (a: CodingActivation, request: PluginRouteRequest, sessionId: string, runId: string): Promise<CodingSavedReport | null> =>
  codingReportKept(a.context, sessionId, runId) ? await a.context.services!.actions!.invoke(codingRouteActions["coding.read-report"]!.definition,
    { session_id: sessionId, run_id: runId, fixed: true }, request.execution) as CodingSavedReport : null;
const reportOutput = (a: CodingActivation, write: boolean) => a.route(write ? "coding.select-report-output" : "coding.report-output", async (request, _api, execution) => {
  const session = selected(a, request, execution);
  const saved = await savedRoundReport(a, request, session.session_id, text(request.params.runId, "coding.field.run"));
  if (!saved) throw codingErrors.invalid("Selecting report output requires a fixed report", { key: "coding.server.report-save-first" });
  const outputs = a.context.services!.outputs!;
  if (write) outputs.select({ port: "report", reference: saved.reference });
  const current = outputs.reference("report");
  return { reference: saved.reference, current, selected: current?.version_uuid === saved.reference.version_uuid };
});

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  // Like a step verdict, only the page may record this. The immutable review IDs name the exact writes on screen.
  a => a.route("coding.review-files", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution), body = bodyOf(request);
    if (!record.runtime_session_id) throw codingErrors.invalid("Missing runtime session", { key: "coding.server.session-no-run" });
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
    const { action, revision, reviews } = body;
    if ((action !== "accepted" && action !== "needs-work") || !Number.isSafeInteger(revision) || !Array.isArray(reviews)) {
      throw codingErrors.invalid("Invalid review", { key: "common.error.invalid" });
    }
    const agents = codingActions(a.context, beforeWrite);
    const snapshot = await agents.invoke(agent.readSession, [session]), ref = snapshot.runs.find(one => one.run_id === request.params.runId);
    if (!ref || snapshot.recovery || snapshot.checkpoint_busy) throw codingErrors.invalid("Unresolved session", { key: "coding.server.check-original-first" });
    const run = await agents.invoke(agent.readRun, [session, ref]);
    if (run.phase !== "completed") throw codingErrors.invalid("Unfinished round", { key: "coding.server.change-wait-turn" });
    const change = createCodingChangeSet(record.session_id, run, await agents.invoke(agent.readRunReviews, [session, ref]));
    const ids = change.files.map(file => file.review.review_id);
    if (!change.applied || !ids.length || ids.length !== reviews.length || ids.some((id, i) => id !== reviews[i])) {
      throw codingErrors.invalid("Change receipts differ", { key: "coding.review.changed" });
    }
    await beforeWrite(); beforeWrite.assert_current();
    const storage = a.context.services!.storage!, prior = fileReviewOf(storage, ref);
    if (revision !== (prior?.revision ?? 0)) throw codingErrors.invalid("Review version changed", { key: "coding.review.changed" });
    if (prior?.status === action) return { review: prior };
    const review = { status: action, revision: (prior?.revision ?? 0) + 1, at: new Date().toISOString() };
    storage.set(fileReviewKey(ref), JSON.stringify({ ...review, actor: request.actor_id, reviews: ids }));
    return { review };
  }),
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
      const change = createCodingChangeSet(record.session_id, run, await codingActions(a.context, beforeWrite).invoke(agent.readRunReviews, [session, ref]));
      if (stats) return codingChangeStats(change);
      if (!save) return { change, reference: null, saved_at: null, output: context.services!.outputs!.reference("changeset") };
      await beforeWrite(); beforeWrite.assert_current();
      const saved = readCodingChangeSet(context, record.session_id, runId);
      if (saved) return { ...saved, output: context.services!.outputs!.reference("changeset") };
      const result = context.services!.processItems!.record({ artifact_id: codingChangeSetLine(record.session_id, runId), version: 1, artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1,
        content: { kind: "inline", payload: JSON.parse(JSON.stringify(change)) },
        metadata: { title: codingText("coding.server.round-fixed-change-title", { title: sessionTitleFor(record), round: snapshot.runs.indexOf(ref) + 1 }), session_id: record.session_id, run_id: runId } });
      return { change, reference: { version_uuid: result.artifact.version_uuid }, version: result.artifact.version, saved_at: result.artifact.created_at, output: context.services!.outputs!.reference("changeset") };
    }));
  },
  (a) => {
    const { context, route } = a;
    return route("coding.changeset-output", async (request, _api, execution) => {
      const record = selected(a, request, execution), saved = readCodingChangeSet(context, record.session_id, text(request.params.runId, "coding.field.run"));
      if (!saved) throw codingErrors.invalid("No fixed change set", { key: "coding.server.change-save-first" });
      context.services!.outputs!.select({ port: "changeset", reference: saved.reference });
      return { ...saved, output: context.services!.outputs!.reference("changeset") };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.reports", async () => {
      const reports = codingOutputs(context, [CODING_REPORT_TYPE]).flatMap(({ record }) => codingReportEntry(record) ?? []);
      return { reports };
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.artifacts", async request => {
      const reference = queryReference(request.query);
      const records = reference ? [codingArtifacts(context).read(reference)] : codingOutputs(context, [CODING_REPORT_TYPE, CODING_CHANGESET_TYPE]).map(item => item.record);
      const artifacts = records.flatMap(record => {
        const report = codingReportEntry(record);
        if (report) return [{ ...report, kind: "report", file_count: 0 }];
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
      // A session can move between repositories. Only the selected round's execution directory contributes to its commit.
      // Nor what was committed since: a round that started from another commit had its changes committed, or taken away, before this one.
      let directory: string | undefined;
      const storage = a.context.services?.storage, stood = readRoundStand(storage, snapshot.runs[at]!)?.commit;
      for (let index = at; index >= 0; index--) {
        const ref = snapshot.runs[index]!;
        if (readRoundStand(storage, ref)?.commit !== stood) break;
        const view = await agents.invoke(agent.readRun, [session, ref]);
        const place = view.frozen.directories?.execution;
        const path = place?.kind === "worktree" ? `worktree:${place.worktree_id}` : view.frozen.directory?.canonical_path;
        if (index === at) directory = path;
        else if (!directory || path !== directory) continue;
        const run = withRound(a.context, view);
        if (!isTerminalAgentPhase(run.phase)) continue;
        let change: ReturnType<typeof createCodingChangeSet>;
        try { change = createCodingChangeSet(record.session_id, run, await agents.invoke(agent.readRunReviews, [session, ref])); } catch (error) { rethrowIfCancelledOrDenied(error); continue; }
        if (change.files.some(file => file.review.execution === "applied")) rounds.unshift({ number: index + 1, run, change });
      }
      if (!rounds.length) throw codingErrors.invalid("No saved changes to draft from", { key: "coding.server.no-saved-edits" });
      const plan = execution.sessions.plan(projectId, record.session_id);
      const selection = typeof body.provider_id === "string" && typeof body.model_id === "string" ? { provider_id: body.provider_id, model_id: body.model_id } : undefined;
      const input = commitDraftMaterial({ ...(plan?.confirmed ? { planTitle: plan.content.title } : {}), rounds });
      const draft = await codingDraft(a.context, { prompt: "coding.commit-draft",
        material: input.material, ...(selection ? { model_selection: selection } : {}) }, beforeWrite);
      return { message: draft.json_invalid ? draft.text : composeCommitMessage(draft.value as CommitMessageDraft), ...(draft.json_invalid ? { json_invalid: true } : {}), truncated: draft.truncated, usage: draft.usage, rounds: input.rounds,
        paths: [...new Set(rounds.flatMap(({ change }) => change.files.filter(file => file.review.execution === "applied").map(file => file.path)))] };
    });
  },
  (a) => [reportRoute(a, false), reportRoute(a, true), reportOutput(a, false), reportOutput(a, true)],
];

/** The change-set and report routes of one activation. */
export const changesetsRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));

// Merged from commit-draft.ts
/** A file change as unified-diff text, from the original review's before and after text, with three lines of context around each change. */
function fileDiff(review: { before_text: string | null; after_text: string }): string {
  const ops = compareTexts(review.before_text ?? "", review.after_text).ops, keep = new Set<number>();
  ops.forEach((op, index) => { if (op.kind !== "equal") for (let near = Math.max(0, index - 3); near <= Math.min(ops.length - 1, index + 3); near++) keep.add(near); });
  const lines: string[] = [];
  ops.forEach((op, index) => {
    if (!keep.has(index)) { if (lines.at(-1) !== "…") lines.push("…"); return; }
    lines.push((op.kind === "insert" ? "+ " : op.kind === "delete" ? "- " : "  ") + op.line.text);
  });
  return lines.join("\n");
}

/** The Host supplies oversized input as on-demand material. Keep every applied round of this workspace. */
export function commitDraftMaterial(input: { planTitle?: string; rounds: ReadonlyArray<{ number: number; run: CodingRunView; change: CodingChangeSet }> }): { material: string; rounds: number[] } {
  const round = ({ number, run, change }: { number: number; run: CodingRunView; change: CodingChangeSet }) => {
    const answer = run.turns.filter(turn => turn.kind === "assistant").at(-1)?.text.trim() ?? "";
    const files = change.files.filter(file => file.review.execution === "applied").map(file =>
      `#### ${file.path} (${file.kind}, +${file.added_lines} −${file.removed_lines})\n${fileDiff(file.review)}`);
    return [`### Round ${number}`, `Request: ${roundTask(run).trim()}`, `Conclusion: ${answer}`, "Changes:", ...files].join("\n");
  };
  const head = input.planTitle ? [`Plan: ${input.planTitle}`] : [];
  const included = input.rounds.map(entry => ({ number: entry.number, text: round(entry) }));
  return { material: [...head, ...included.map(entry => entry.text)].join("\n\n"), rounds: included.map(entry => entry.number) };
}

export interface CommitMessageDraft { title: string; bullets: string[] }

export function composeCommitMessage({ title, bullets }: CommitMessageDraft): string {
  return bullets.length ? [title, "", ...bullets.map(bullet => `- ${bullet}`)].join("\n") : title;
}
