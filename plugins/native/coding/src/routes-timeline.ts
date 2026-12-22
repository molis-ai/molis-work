import { codingData, sessionTitleFor, codingErrors, codingRefusalText, codingText } from "./words.js";
import { withoutRemovedWriters } from "./removed-worktrees.js";
import { sessionState } from "./projection.js";
import { withRound, visibleRun } from "./rounds.js";
import { codingSavedHistoryPage } from "./session-observation.js";
import { type ActionLocale, defineErrorCodes, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { savedCharacter, savedCharacterSkills } from "./characters.js";
import { codingContinuation } from "./interaction-data.js";
import { nextHistoryMode } from "./history-digest.js";
import { savedMaterials } from "./materials.js";
import { type CodingActivation, selected, savedBudget, priorityOf } from "./route-activation.js";
import { codingInFlightCaller, isInvalidInputError, rethrowIfCancelledOrDenied } from "./errors.js";
import { codingActions, codingActionControl, type CodingBeforeWrite, bodyOf, savedActions, savedSkills, mcpSelection, mcpSources } from "./route-entry.js";
import { filled, nextConfiguration, text } from "./run-inputs.js";
import { codingRunForDisplay, codingSessionUsage, savedDigestUsage, SESSION_PAGE, summariesFingerprint } from "./session-window.js";
import { codingRoundPlans, stepVerdictKey } from "./report.js";
import type { PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, isTerminalAgentPhase, type AgentRunView, type AgentStepAmendment, agentOfferActions } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentInputActions } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { isValidFibonacciStoryPoints } from "./active-steps.js";
import { draftActionCard, type ActionCard, type ActionCardPorts, type ActionCardRefusal, type CardStore } from "@molis-ai/molis-work-plugin-sdk";
import type { CodingSessionRecord } from "./store.js";

/** Coding routes for a session's timeline: its rounds as they run and as recorded, the TaskBoard, recovery and rewind, messages and background commands. */

/** The supplement a new step is for, as the page names it; the Host checks it is the round's own (stage 3d-3). */
function origin(value: unknown): { origin?: string } {
  if (value === undefined) return {};
  if (typeof value !== "string" || !value || value.length > 200) throw codingErrors.invalid("Invalid supplement reference", { key: "common.error.invalid" });
  return { origin: value };
}

/** A person's plan change, checked before it reaches the Host. */
function stepAmendment(value: unknown): AgentStepAmendment {
  const entry = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const id = (key: string) => { const found = entry[key]; if (typeof found !== "string" || !/^(step|user)-\d{1,3}$/.test(found)) throw codingErrors.invalid("Invalid step reference", { key: "common.error.invalid" }); return found; };
  const words = (key: string, label: string) => filled(entry[key], label);
  const optionalWords = (key: string, label: string) => {
    const found = entry[key];
    if (found === undefined || found === null) return undefined;
    if (typeof found !== "string") throw codingErrors.invalid("Required field is empty", { key: "coding.server.field-empty", args: { label: codingText(label) } });
    const trimmed = found.trim();
    return trimmed || undefined;
  };
  switch (entry.kind) {
    case "skip": {
      const reason = optionalWords("reason", "coding.field.skip-reason");
      return { kind: "skip", node: id("node"), ...(reason ? { reason } : {}) };
    }
    case "remove-scope": {
      const reason = optionalWords("reason", "coding.field.skip-reason");
      return { kind: "remove-scope", node: id("node"), ...(reason ? { reason } : {}) };
    }
    case "estimate": {
      const points = entry.story_points === null ? null : entry.story_points;
      if (points !== null && !isValidFibonacciStoryPoints(points)) throw codingErrors.invalid("Invalid Fibonacci estimate", { key: "coding.server.plan-story-points" });
      const reason = typeof entry.reason === "string" && entry.reason.trim() ? entry.reason.trim() : undefined;
      return { kind: "estimate", node: id("node"), story_points: points, ...(reason ? { reason } : {}) };
    }
    case "progress": {
      const progress = Number(entry.progress);
      if (!Number.isFinite(progress) || progress < 0 || progress > 1) throw codingErrors.invalid("Invalid plan amendment", { key: "common.error.invalid" });
      const basis = optionalWords("basis", "coding.field.result-note") ?? codingText("coding.server.plan-note-progress");
      return { kind: "progress", node: id("node"), progress, basis };
    }
    case "insert": {
      const points = entry.story_points === undefined || entry.story_points === null ? undefined : entry.story_points;
      if (points !== undefined && !isValidFibonacciStoryPoints(points)) throw codingErrors.invalid("Invalid Fibonacci estimate", { key: "coding.server.plan-story-points" });
      const estimateReason = typeof entry.estimate_reason === "string" && entry.estimate_reason.trim() ? entry.estimate_reason.trim() : undefined;
      const parentId = entry.parent_id === undefined ? undefined : id("parent_id");
      return {
        kind: "insert", after: id("after"), title: words("title", "coding.field.new-step"), acceptance: words("acceptance", "coding.field.acceptance"),
        ...(entry.mine === true ? { mine: true as const } : {}), ...origin(entry.origin),
        ...(parentId ? { parent_id: parentId } : {}),
        ...(points !== undefined ? { story_points: points, estimate_source: "human" as const } : {}),
        ...(estimateReason ? { estimate_reason: estimateReason } : {}),
      };
    }
    case "unblock": {
      const note = optionalWords("note", "coding.field.decision") ?? codingText("coding.server.plan-note-unblock");
      return { kind: "unblock", node: id("node"), note };
    }
    case "move": if (entry.direction !== "up" && entry.direction !== "down") throw codingErrors.invalid("Unknown step direction", { key: "common.error.invalid" }); return { kind: "move", node: id("node"), direction: entry.direction };
    case "assign": if (entry.to !== "me" && entry.to !== "session") throw codingErrors.invalid("Unknown step assignee", { key: "common.error.invalid" }); return { kind: "assign", node: id("node"), to: entry.to };
    case "resolve": {
      if (entry.state !== "succeeded" && entry.state !== "failed") throw codingErrors.invalid("Unknown step result", { key: "common.error.invalid" });
      const note = optionalWords("note", "coding.field.result-note") ?? codingText(entry.state === "succeeded" ? "coding.server.plan-note-resolve-done" : "coding.server.plan-note-resolve-failed");
      return { kind: "resolve", node: id("node"), state: entry.state, note };
    }
    case "reconcile": {
      if (entry.action !== "confirm-done" && entry.action !== "rerun") throw codingErrors.invalid("Invalid plan amendment", { key: "common.error.invalid" });
      const note = optionalWords("note", "coding.field.result-note") ?? codingText(entry.action === "confirm-done" ? "coding.server.plan-note-reconcile-done" : "coding.server.plan-note-reconcile-rerun");
      return { kind: "reconcile", node: id("node"), action: entry.action, note };
    }
    default: throw codingErrors.invalid("Invalid plan amendment", { key: "common.error.invalid" });
  }
}

/**
 * Whether an earlier round may still be continued: only a plan round whose graph is unfinished, when every round
 * after it was plain conversation (no plan of its own) and has ended.
 */
export function planContinuesAfterTalk(run: Pick<AgentRunView, "step_board">, later: ReadonlyArray<Pick<AgentRunView, "frozen" | "phase">>): boolean {
  return Boolean(run.step_board && !run.step_board.terminal) && later.every(view => !view.frozen.execution_plan && isTerminalAgentPhase(view.phase));
}
/** Children of the rounds that coordinate them, with the person's saved verdicts. */
const subagentGroups = async (a: CodingActivation, beforeWrite: CodingBeforeWrite, sessionId: string, session: { runtime_id: string; session_id: string }, runs: readonly AgentRunView[], _locale?: ActionLocale) => {
  const { context } = a;
  const groups = [];
  for (const run of runs.filter(run => ["coordinator", "writers"].includes(run.frozen.role_id))) {
    try {
      const children = await codingActions(a.context, beforeWrite).invoke(agent.listSubagents, [session, run.ref]);
      groups.push({ run_id: run.ref.run_id, children: children.map(child => {
        const saved = context.services!.storage!.get(`subagent-verdict:${sessionId}:${run.ref.run_id}:${child.subagent_id}`);
        return { ...child, integration_available: run.frozen.role_id === "writers" && Boolean(run.frozen.subagent_workspaces?.some(workspace => workspace.directory.canonical_path === child.workspace_path)), verdict: typeof saved === "string" ? JSON.parse(saved) : null };
      }) });
    } catch (error) { rethrowIfCancelledOrDenied(error); groups.push({ run_id: run.ref.run_id, children: [], error: codingRefusalText(error, "coding.server.subtasks-unreadable") }); }
  }
  return groups;
};

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

const ROUTES: RouteMaker[] = [
  (a) => {
    const { context, route } = a;
    return route("coding.evaluate-step", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution record", { key: "coding.server.session-no-record" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      const ref = snapshot.runs.find(run => run.run_id === request.params.runId);
      if (!ref || snapshot.recovery || snapshot.checkpoint_busy) throw codingErrors.invalid("Original execution needs reconciliation", { key: "coding.server.check-original-first" });
      const run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view));
      if (!isTerminalAgentPhase(run.phase)) throw codingErrors.invalid("Step review requires a settled round", { key: "coding.server.rate-after-turn" });
      const entry = codingRoundPlans(context, record.session_id, [run]).find(entry => entry.board);
      const board = entry?.board, node = board?.nodes.find(node => node.id === request.params.stepId);
      if (!board || !node || entry?.board_error || !node.reports.length) throw codingErrors.invalid("Step has no report to review", { key: "coding.server.step-no-report" });
      if (body.taskboard_id !== board.taskboard_id || body.board_version !== board.version) throw codingErrors.invalid("Step report changed before review", { key: "coding.server.step-report-changed" });
      if (!["accepted", "needs-work"].includes(String(body.action)) || body.action === "accepted" && (node.state !== "succeeded" || Boolean(node.unknown_outcome))) throw codingErrors.invalid("Only a successful step report can be accepted", { key: "coding.server.accept-succeeded-only" });
      const notes = typeof body.notes === "string" ? body.notes.trim() : "";
      await beforeWrite(); beforeWrite.assert_current();
      const key = stepVerdictKey(record.session_id, ref.run_id, node.id), saved = context.services!.storage!.get(key);
      const revision = typeof saved === "string" ? JSON.parse(saved).revision : 0;
      const verdict = { revision: revision + 1, status: body.action, notes, taskboard_id: board.taskboard_id, board_version: board.version, actor: request.actor_id, at: new Date().toISOString() };
      context.services!.storage!.set(key, JSON.stringify(verdict));
      return { verdict };
    });
  },
  (a) => {
    const { context, projectId, summaries, route } = a;
    return route("coding.read-session", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      // The Goal's title as Goals has it now (the page shows it in the session header); read through Goals' action, kept for the directory.
      if (record.goal_id) await execution.goalTitles.read([record.goal_id], beforeWrite);
      const saved = savedCharacter(context, record.session_id), character = saved && saved !== "unreadable" ? saved.ref : null;
      const character_title = saved === "unreadable" ? codingText("coding.server.character-gone") : saved ? saved.title : null;
      const plan = execution.sessions.plan(projectId, record.session_id);
      const plan_revision=execution.sessions.planRevision(projectId,record.session_id);
      const savedInputs=execution.sessions.inputs.read(record.session_id),draft=savedInputs.draft,input_revision=savedInputs.revision,held_drafts=execution.sessions.inputs.held(record.session_id);
      const savedConfiguration = execution.sessions.configuration(record.session_id);
      const configuration = savedConfiguration === null ? null : await withoutRemovedWriters(context, nextConfiguration(JSON.parse(savedConfiguration)), beforeWrite);
      const savedMcp = context.services?.storage?.get(`mcp:${record.session_id}`);
      const action_tools = savedActions(context, record.session_id);
      const mcp_tools = typeof savedMcp === "string" ? mcpSelection(JSON.parse(savedMcp)) : [];
      const savedSources = context.services?.storage?.get(`mcp-sources:${record.session_id}`);
      const mcp_sources = typeof savedSources === "string" ? mcpSources(JSON.parse(savedSources)) : [];
      const materials = savedMaterials(context, record.session_id);
      const skills = savedSkills(context, record.session_id);
      const question_drafts=savedInputs.question_drafts;
      const budget = savedBudget(a, record.session_id);
      const wait = await a.waits.openWaitOf(record).catch(error => { rethrowIfCancelledOrDenied(error); return undefined; }), queuedView = wait ? a.waits.waitView(wait) : null, priority = priorityOf(a, record.session_id);
      // Looked at before the rounds are: one that has just begun is then either among them or still named here.
      const submitting = a.busy.has(record.session_id) ? { submitting: true as const } : {};
      if (!record.runtime_session_id) return { saved_history:codingSavedHistoryPage(execution,projectId,record.session_id,undefined,Number(request.query?.window??20)), session: { ...record, queued: queuedView, priority, ...submitting, goal_title: record.goal_id ? execution.goalTitles.known(record.goal_id) ?? null : null }, runs: [], draft, held_drafts, question_drafts,input_revision, budget, materials, skills, configuration, action_tools, mcp_tools, mcp_sources, character, character_title, character_skill_ids: savedCharacterSkills(context, record.session_id), plan,plan_revision };
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      try {
        const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
        // With a window, a refresh costs the same however long the session is: the latest rounds in full, the earlier
        // ones as summaries that are only resent when they changed. Without one, every round is read, as before.
        const size = request.query?.window === undefined ? undefined : Number(request.query.window);
        if (size !== undefined && (!Number.isSafeInteger(size) || size < 1 || size > 50)) throw codingErrors.invalid("Invalid round page size", { key: "common.error.invalid" });
        const offset = size === undefined ? 0 : Math.max(0, snapshot.runs.length - size);
        const caller = codingInFlightCaller(beforeWrite);
        const runs = await a.writeChecks.attach(
          session.session_id,
          await runsWithCards(context, record, await Promise.all(snapshot.runs.slice(offset).map((run) => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, run]).then(view => withRound(a.context, view)))), beforeWrite),
          (runId, ids, signal) => codingActions(a.context, beforeWrite).invoke(agent.readWriteChecks, [session, runId, ids], signal ? { signal, beforeEffect: beforeWrite, assert_authority_current: beforeWrite.assert_current } : undefined),
          caller,
        );
        // A round the page already holds unchanged travels as its fingerprint alone.
        const known = new Set(String(request.query?.known ?? "").split(",").filter(Boolean));
        const shown = size === undefined ? runs : runs.map(run => { const display = codingRunForDisplay(run, execution.locale); return known.has(display.fingerprint) ? { ref: display.ref, fingerprint: display.fingerprint, unchanged: true } : display; });
        const earlier = offset ? await summaries.read(
          session.session_id,
          snapshot.runs.slice(0, offset),
          (ref, signal) => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref], { signal, beforeEffect: beforeWrite, assert_authority_current: beforeWrite.assert_current }).then(view => withRound(a.context, view)),
          caller,
        ) : [];
        const earlierFingerprint = summariesFingerprint(earlier);
        const last = runs.at(-1);
        const state = snapshot.recovery ? "reconcile-required" : queuedView?.waiting_for === "work" ? "queued" : last ? sessionState(last) : "idle";
        const updated = { ...record, state };
        const compactRequested = context.services?.storage?.get(`compact-next:${record.session_id}`) === "1";
        return { saved_history:codingSavedHistoryPage(execution,projectId,record.session_id,undefined,Number(request.query?.window??20)), session: { ...updated, queued: queuedView, queued_inputs: snapshot.queued_inputs, priority, ...submitting, checkpoint_busy: snapshot.checkpoint_busy === true, goal_title: updated.goal_id ? execution.goalTitles.known(updated.goal_id) ?? null : null }, runs: shown, subagents: await subagentGroups(a, beforeWrite, record.session_id, session, runs, execution.locale), round_plans: codingRoundPlans(context, record.session_id, runs), draft, held_drafts, question_drafts,input_revision, budget, materials, skills, configuration, action_tools, mcp_tools, mcp_sources, character, character_title, character_skill_ids: savedCharacterSkills(context, record.session_id), plan,plan_revision, checkpoint_busy: snapshot.checkpoint_busy === true,
          run_count: snapshot.runs.length, runs_offset: offset,
          ...(size === undefined ? {} : { earlier_fingerprint: earlierFingerprint, ...(request.query?.earlier === earlierFingerprint ? {} : { earlier }) }),
          usage_total: codingSessionUsage([...earlier.map(summary => summary.usage), ...runs.map(run => run.usage)], savedDigestUsage(a.context, record.session_id)),
          next_history: nextHistoryMode(last, compactRequested), compact_requested: compactRequested,
          ...(snapshot.recovery ? { recovery_required: true, error: snapshot.recovery.reason } : {}) };
      } catch (error) {
        rethrowIfCancelledOrDenied(error);
        if (isInvalidInputError(error)) throw error;
        beforeWrite.signal?.throwIfAborted();
        beforeWrite.assert_current();
        // Never replace a lost runtime reference with a new session: that would
        // silently lose history and could repeat effects after a restart.
        const session = { ...record, state: "reconcile-required" as const };
        return { session, runs: [], draft, held_drafts, question_drafts,input_revision, budget, materials, skills, configuration, action_tools, mcp_tools,mcp_sources, character, character_title, character_skill_ids: savedCharacterSkills(context, record.session_id), plan,plan_revision, recovery_required: true, unreadable: true,
          error: (error as { code?: string }).code === "agent.session_unknown"
            ? codingText("coding.server.record-not-restored")
            : codingText("coding.server.record-unreadable") };
      }
    });
  },
  // Scrolling back reads earlier rounds a page at a time, with what the timeline shows beside them.
  (a) => {
    const { context, route } = a;
    return route("coding.read-runs", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (request.query?.history_before !== undefined && request.query.before !== undefined) throw codingErrors.invalid("Invalid history range", { key: "common.error.invalid" });
      if (request.query?.history_before !== undefined) {
        return { saved_history: codingSavedHistoryPage(execution, a.projectId, record.session_id, request.query.history_before, Number(request.query?.limit ?? 20)), runs: [], runs_offset: 0, subagents: [], round_plans: [] };
      }
      if (!record.runtime_session_id) {
        if (request.query?.before !== undefined) {
          const before = request.query.before === "" ? Number.NaN : Number(request.query.before);
          const limit = Number(request.query?.limit ?? SESSION_PAGE);
          if (!Number.isSafeInteger(before) || before !== 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw codingErrors.invalid("Invalid history range", { key: "common.error.invalid" });
          return { runs: [], runs_offset: 0, run_count: 0, subagents: [], round_plans: [] };
        }
        return { saved_history: codingSavedHistoryPage(execution, a.projectId, record.session_id, undefined, Number(request.query?.limit ?? 20)), runs: [], runs_offset: 0, subagents: [], round_plans: [] };
      }
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      const before = Number(request.query?.before ?? snapshot.runs.length), limit = Number(request.query?.limit ?? SESSION_PAGE);
      if (!Number.isSafeInteger(before) || before < 0 || before > snapshot.runs.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw codingErrors.invalid("Invalid history range", { key: "common.error.invalid" });
      const offset = Math.max(0, before - limit);
      const runs = await a.writeChecks.attach(
        session.session_id,
        await runsWithCards(context, record, await Promise.all(snapshot.runs.slice(offset, before).map(ref => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view)))), beforeWrite),
        (runId, ids, signal) => codingActions(a.context, beforeWrite).invoke(agent.readWriteChecks, [session, runId, ids], signal ? { signal, beforeEffect: beforeWrite, assert_authority_current: beforeWrite.assert_current } : undefined),
        codingInFlightCaller(beforeWrite),
      );
      return { runs: runs.map(run => codingRunForDisplay(run, execution.locale)), runs_offset: offset, run_count: snapshot.runs.length, subagents: await subagentGroups(a, beforeWrite, record.session_id, session, runs, execution.locale), round_plans: codingRoundPlans(context, record.session_id, runs) };
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.recovery", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
      return codingActions(a.context, beforeWrite).invoke(agent.inspectRecovery, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }]);
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.plan-amendments", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      const ref = snapshot.runs.find(entry => entry.run_id === request.params.runId);
      if (!ref) throw codingErrors.invalid("Run does not belong to the session", { key: "coding.server.run-elsewhere" });
      const body = bodyOf(request), amendment = stepAmendment(body.amendment);
      const before = (await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref])).step_board;
      const { board } = await context.services!.actions!.invoke(agentCollaborationActions.revise, {
        ...session,
        run_id: ref.run_id,
        amendment,
      }, codingActionControl(beforeWrite));
      // The live round learns of the change through the same supplemental channel a person already uses.
      const affected = amendment.kind === "insert" ? amendment.after : amendment.node;
      // The board needs display defaults for empty fields. They are not the person's words.
      const supplied = body.amendment as Record<string, unknown>;
      const facts = Object.fromEntries(Object.entries(amendment).filter(([key]) => {
        if (key !== "note" && key !== "basis" && key !== "reason") return true;
        const value = supplied[key];
        return typeof value === "string" && value.trim() !== "";
      }));
      const note = codingData("plan_amendment", { amendment: facts, affected_title: (before ?? board).nodes.find(node => node.id === affected)?.title,
        taskboard_id: board.taskboard_id, version: board.version, refresh: "board-read" });
      try { await context.services!.actions!.invoke(agentInputActions.send, { ...session, run_id: ref.run_id, source: "host", ...note }, codingActionControl(beforeWrite)); return { board, steered: true }; }
      catch (error) { return { board, steered: false, steer_error: codingRefusalText(error, "coding.error.round-unreachable") }; }
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.continuation", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      if (snapshot.recovery || snapshot.checkpoint_busy) throw codingErrors.invalid("Recovery must finish before resuming", { key: "coding.server.check-before-continue" });
      const index = snapshot.runs.findIndex(ref => ref.run_id === request.params.runId);
      if (index < 0) throw codingErrors.invalid("Run does not belong to the session", { key: "coding.server.run-elsewhere" });
      const ref = snapshot.runs[index]!, run = await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view));
      // Only the newest round picks up again, with one exception: the latest plan round's unfinished graph, when the
      // rounds after it were only conversation (a question, say) and have ended. Nothing else is continued out of order.
      if (index !== snapshot.runs.length - 1) {
        const later = await Promise.all(snapshot.runs.slice(index + 1).map(entry => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, entry]).then(view => withRound(a.context, view))));
        if (!planContinuesAfterTalk(run, later)) throw codingErrors.invalid("Only the latest round can resume", { key: "coding.server.continue-latest" });
      }
      const plan = run.step_board && !run.step_board.terminal ? codingRoundPlans(context, record.session_id, [run]).find(entry => entry.board && entry.revision) : undefined;
      // How the round goes on and what it shows; what the stopped round did, the Host states itself when the round starts (`resume: "from-stop"`).
      const next = codingContinuation({ number: index + 1, run, plan_unfinished: Boolean(plan) });
      // A plan run in parallel goes on in parallel; any other plan continues as one execution round.
      return { ...next, continued_from: run.ref, ...(plan?.plan?.confirmed ? { intent: next.intent === "parallel" ? "parallel" : "execute",
        plan_revision: plan.plan.revision, plan_version_uuid: plan.plan.confirmed.version_uuid, continue_plan_of: run.ref.run_id } : {}) };
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.recover-run", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
      const expectedVersion = bodyOf(request).expected_version;
      if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw codingErrors.invalid("Invalid reconciliation version", { key: "coding.server.check-version-stale" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      return codingActions(a.context, beforeWrite).invoke(agent.recoverRun, [session, { session_id: session.session_id, run_id: text(request.params.runId, "coding.field.run") }, expectedVersion]);
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.checkpoints", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) return { checkpoints: [] };
      return { checkpoints: await codingActions(a.context, beforeWrite).invoke(agent.listCheckpoints, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }]) };
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.prepare-rewind", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
      const intent = bodyOf(request).intent;
      const role = intent === "edit" ? "writer" : intent === "execute" ? "builder" : null;
      if (!role) throw codingErrors.invalid("Rewind requires a writable mode", { key: "coding.server.rollback-needs-edit" });
      return { review: await codingActions(a.context, beforeWrite).invoke(agent.prepareRewind, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }, text(request.params.checkpointId, "coding.field.checkpoint"), role]) };
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.command-output", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      const run = snapshot.runs.find(entry => entry.run_id === request.params.runId);
      if (!run) throw codingErrors.invalid("Run does not belong to the session", { key: "coding.server.run-elsewhere" });
      return codingActions(a.context, beforeWrite).invoke(agent.readCommandOutput, [session, { run_id: run.run_id, call_id: text(request.params.callId, "coding.field.command") }]);
    });
  },
  // Messages this session sent and received, and withdrawing an open one.
  (a) => {
    const { projectId, route } = a;
    return route("coding.messages", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) return { messages: [] };
      const sessions = execution.sessions.list(projectId), coding = (runtime: string) => sessions.find(entry => entry.runtime_session_id === runtime);
      // Letters for people (delegations and their deliveries) are shown with the delegation, not here.
      return { messages: (await codingActions(a.context, beforeWrite).invoke(agent.readMessages, [record.runtime_id, record.runtime_session_id])).filter(message => message.audience !== "people").map(message => {
        const outgoing = message.from_session === record.runtime_session_id, other = coding(outgoing ? message.to_session : message.from_session);
        const from = coding(message.from_session), to = coding(message.to_session);
        return { ...message, from_title: from ? sessionTitleFor(from) : message.from_title, to_title: to ? sessionTitleFor(to) : message.to_title,
          outgoing, peer: other ? { session_id: other.session_id, title: other.title, untitled: other.untitled, delegated: other.delegated } : null };
      }) };
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.message-cancel", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      await codingActions(a.context, beforeWrite).invoke(agent.cancelMessage, [record.runtime_id, text(request.params.messageId, "coding.field.letter")]);
      return { cancelled: true };
    });
  },
  // The session's background commands, and stopping one.
  (a) => {
    const { route } = a;
    return route("coding.background", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      if (!record.runtime_session_id) return { commands: [] };
      return { commands: await codingActions(a.context, beforeWrite).invoke(agent.readBackground, [record.runtime_id, record.runtime_session_id]) };
    });
  },
  (a) => {
    const { route } = a;
    return route("coding.background-stop", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution);
      return { stopped: await codingActions(a.context, beforeWrite).invoke(agent.stopBackground, [record.runtime_id, text(request.params.taskId, "coding.field.background-command")]) };
    });
  },
];

/** The timeline routes of one activation. */
export const timelineRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));

// Merged from action-cards.ts
/**
 * A round's suggestions as Coding's cards (specs/ai-interaction-experience D25): what the person runs with one click, or
 * puts away. The rules are the SDK's (`draftActionCard`, `runActionCard`); Coding keeps the cards of a session in its
 * private storage under `cards:<session_id>`, and a card runs only through the Agent Host's `agent.offers.run`, which runs
 * exactly the action its suggestion names under that round's own grant.
 */
interface CodingActionCard extends ActionCard {
  /** The suggestion it came from, and the round that made it: one card per suggestion, whatever reads it. */
  offer_id: string;
  run_id: string;
}

export const codingCardErrors = defineErrorCodes("coding", {
  card_unknown: "not_found",
  card_conflict: "conflict",
  card_invalid: "invalid",
  card_revoked: "forbidden",
  card_storage_unsupported: "unavailable",
});
function refuseCard(reason: ActionCardRefusal) {
  switch (reason) {
    case "revoked": return codingCardErrors.card_revoked("Suggested action is unavailable", { key: "coding.error.card-unavailable" });
    case "invalid": return codingCardErrors.card_invalid("Invalid suggestion fields", { key: "coding.error.card-invalid" });
    case "conflict": return codingCardErrors.card_conflict("Suggestion revision changed", { key: "coding.error.card-changed" });
  }
}
const keyOf = (sessionId: string) => `cards:${sessionId}`;

/** A session's cards, in the order they were suggested. */
export function sessionCards(context: PluginStartContext, sessionId: string): CodingActionCard[] {
  const raw = context.services?.storage?.get(keyOf(sessionId));
  return typeof raw === "string" ? (JSON.parse(raw) as { cards: CodingActionCard[] }).cards : [];
}

/**
 * Replace the session's cards in one atomic step: `change` reads the cards as stored and returns them changed, or null for
 * no change. Another writer in between (another card of the session, another tab) makes it read again, never overwrite.
 */
function writeCards(context: PluginStartContext, sessionId: string, beforeWrite: CodingBeforeWrite, change: (cards: CodingActionCard[]) => CodingActionCard[] | null): CodingActionCard[] {
  const storage = context.services?.storage;
  if (!storage?.compareAndSet) throw codingCardErrors.card_storage_unsupported("Atomic card storage is unavailable", { key: "common.error.unavailable" });
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = storage.get(keyOf(sessionId)), cards = typeof raw === "string" ? (JSON.parse(raw) as { cards: CodingActionCard[] }).cards : [];
    const next = change(cards);
    if (!next) return cards;
    // A cancelled, revoked or stopped call writes nothing.
    beforeWrite.assert_current();
    if (storage.compareAndSet(keyOf(sessionId), typeof raw === "string" ? raw : null, JSON.stringify({ cards: next }))) return next;
  }
  throw codingCardErrors.card_conflict("Concurrent suggestion updates exhausted retries", { key: "coding.error.card-busy" });
}

/** Where a session's cards are kept: a card changes only at the revision it was read at, which is the claim. */
function cardStore(context: PluginStartContext, sessionId: string, beforeWrite: CodingBeforeWrite): CardStore<CodingActionCard> {
  return { update(card, expected, patch) {
    let updated: CodingActionCard | undefined;
    writeCards(context, sessionId, beforeWrite, cards => {
      const held = cards.find(entry => entry.card_id === card.card_id);
      if (!held || held.revision !== expected) throw refuseCard("conflict");
      updated = { ...held, ...patch, revision: expected + 1, updated_at: new Date().toISOString() } as CodingActionCard;
      return cards.map(entry => entry === held ? updated! : entry);
    });
    return updated!;
  } };
}

/** What a session's card runs and is checked with: the round's suggestions, as the Agent Host runs them. */
export function codingCardPorts(context: PluginStartContext, record: CodingSessionRecord, card: Pick<CodingActionCard, "offer_id" | "run_id">,
  beforeWrite: CodingBeforeWrite, timeZone?: string): ActionCardPorts<CodingActionCard> {
  const runtimeSession = record.runtime_session_id ?? "";
  return { store: cardStore(context, record.session_id, beforeWrite), readSubject: async () => null, now: () => new Date(), ...(context.project_id ? { projectId: context.project_id } : {}), ...(timeZone ? { timeZone } : {}),
    refuse: refuseCard,
    authority: async () => ({
      discover: () => codingActions(context, beforeWrite).invoke(agent.listActions, [record.runtime_id]),
      // The Agent Host checks the input against the action's own contract in `agent.offers.run`, before anything runs.
      check: () => {},
      invoke: async (reference, input) => (await context.services!.actions!.invoke(agentOfferActions.run, { runtime_id: record.runtime_id, session_id: runtimeSession,
        run_id: card.run_id, offer_id: card.offer_id, reference, input }, codingActionControl(beforeWrite))).output,
    }) };
}

/**
 * The suggestions of the rounds just read, made cards once each: checked against the actions the round's grant offers
 * now, written only after the call's own check (`beforeWrite`). A suggestion whose action is no longer offered (access
 * revoked, the action switched off) lands nothing; a later read tries it again.
 */
export async function landRoundOffers(context: PluginStartContext, record: CodingSessionRecord, runs: readonly AgentRunView[],
  beforeWrite: CodingBeforeWrite, persist = false): Promise<CodingActionCard[]> {
  const held = sessionCards(context, record.session_id), known = new Set(held.map(card => card.offer_id));
  const offers = runs.flatMap(run => (run.offers ?? []).filter(offer => !known.has(offer.offer_id)).map(offer => ({ offer, run_id: run.ref.run_id })));
  if (!offers.length) return held;
  let views: readonly ActionView[];
  try { views = await codingActions(context, beforeWrite).invoke(agent.listActions, [record.runtime_id]); }
  catch (error) { rethrowIfCancelledOrDenied(error); return held; /* Nothing offered to this round now: nothing lands. */ }
  const drafted: CodingActionCard[] = [];
  for (const { offer, run_id } of offers) {
    try {
      const card = await draftActionCard(`card-${offer.offer_id}`, offer, views, { readSubject: async () => null, now: () => new Date(offer.offered_at), check: () => {},
        refuse: refuseCard });
      drafted.push({ ...card, offer_id: offer.offer_id, run_id });
    } catch (error) {
      // `coding.card_revoked` means this individual suggestion is no longer offered; still rethrow caller cancel/denial.
      if ((error as { code?: unknown } | undefined)?.code !== "coding.card_revoked") rethrowIfCancelledOrDenied(error);
    }
  }
  if (!drafted.length) return held;
  await beforeWrite();
  if (!persist) { beforeWrite.assert_current(); return [...held, ...drafted]; }
  return writeCards(context, record.session_id, beforeWrite, cards => {
    const landed = new Set(cards.map(card => card.offer_id)), fresh = drafted.filter(card => !landed.has(card.offer_id));
    return fresh.length ? [...cards, ...fresh] : null;
  });
}

/** The rounds read, each with its own cards beside it (landed first), so a card that changed resends its round to the page. */
export async function runsWithCards(context: PluginStartContext, record: CodingSessionRecord, runs: readonly AgentRunView[],
  beforeWrite: CodingBeforeWrite): Promise<Array<AgentRunView & { cards: CodingActionCard[] }>> {
  const cards = await landRoundOffers(context, record, runs, beforeWrite);
  return runs.map(run => {
    const revision = context.services?.storage?.get(`code-revision:${record.session_id}:${run.ref.run_id}`);
    return Object.assign(visibleRun(run), { cards: cards.filter(card => card.run_id === run.ref.run_id) }, revision ? { code_revision: revision } : {});
  });
}
