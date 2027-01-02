import { waitViewOf } from "./waits.js";
import { CODING_WAYS, sessionTitleFor, codingErrors, codingRefusalText, codingText } from "./words.js";
import { withoutRemovedWorktree } from "./worktrees.js";
import { sessionState, waitsForWord } from "./projection.js";
import { roundRevision, withRound, visibleRun, type RoundOutcomes } from "./rounds.js";
import { carriedOver, codingSavedHistoryPage } from "./session-observation.js";
import { type ActionLocale, defineErrorCodes, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { savedCharacter, savedCharacterSkills } from "./characters.js";
import { codingContinuation } from "./interaction-data.js";
import { savedMaterials } from "./materials.js";
import { type CodingActivation, selected, savedBudget, priorityOf } from "./route-activation.js";
import { codingInFlightCaller, isInvalidInputError, rethrowIfCancelledOrDenied } from "./errors.js";
import { codingActions, codingActionControl, type CodingBeforeWrite, bodyOf, savedSkills, mcpSources } from "./route-entry.js";
import { savedConfiguration, text } from "./run-inputs.js";
import { codingRunForDisplay, codingSessionUsage, SESSION_PAGE, summariesFingerprint } from "./session-window.js";
import { codingRoundPlans, readStepVerdict, saidOfLater, saveStepVerdict } from "./report.js";
import type { PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, agentRoundOver, type AgentBoardChange, type AgentRunView, agentOfferActions } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { isValidFibonacciStoryPoints, stepOfTask, type StepVerdict } from "./active-steps.js";
import { draftActionCard, type ActionCard, type ActionCardPorts, type ActionCardRefusal, type CardStore, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import type { CodingSessionRecord } from "./store.js";

/** Coding routes for a session's timeline: its rounds as they run and as recorded, the TaskBoard, recovery and rewind, messages and background commands. */

/** The runtime session whose board the conversation works on. */
function boardOf(record: CodingSessionRecord) {
  if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution", { key: "coding.server.session-no-run" });
  return { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
}

/**
 * Whether an earlier round may still be continued: only a plan round whose graph is unfinished, when every round
 * after it was plain conversation (no plan of its own) and has ended.
 */
export function planContinuesAfterTalk(run: Pick<AgentRunView, "step_board">, later: ReadonlyArray<Pick<AgentRunView, "frozen" | "phase" | "ended_at">>): boolean {
  return Boolean(run.step_board && !run.step_board.terminal) && later.every(view => !view.frozen.execution_plan && agentRoundOver(view));
}
/** What each round that hands work out handed to others, with the person's saved verdicts. */
const subagentGroups = async (a: CodingActivation, beforeWrite: CodingBeforeWrite, sessionId: string, session: { runtime_id: string; session_id: string }, runs: readonly AgentRunView[], _locale?: ActionLocale) => {
  const { context } = a;
  const groups = [];
  for (const run of runs.filter(run => run.frozen.host_tools.includes("dispatch-subagent"))) {
    try {
      const children = await codingActions(a.context, beforeWrite).invoke(agent.listSubagents, [session, run.ref]);
      groups.push({ run_id: run.ref.run_id, children: children.map(child => {
        const saved = context.services!.storage!.get(`subagent-verdict:${sessionId}:${run.ref.run_id}:${child.subagent_id}`);
        return { ...child, verdict: typeof saved === "string" ? JSON.parse(saved) : null };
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
      const record = selected(a, request, execution), body = bodyOf(request), task = text(request.params.stepId, "coding.field.plan-step"), storage = context.services!.storage!;
      const session = boardOf(record), snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      if (snapshot.recovery || snapshot.checkpoint_busy) throw codingErrors.invalid("Original execution needs reconciliation", { key: "coding.server.check-original-first" });
      const work = await context.services!.actions!.invoke(agentCollaborationActions.step, { ...session, node: task }, codingActionControl(beforeWrite));
      const ref = snapshot.runs.find(run => run.run_id === work.run_id), run = ref && await codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view));
      if (run && !agentRoundOver(run)) throw codingErrors.invalid("Step review requires a settled round", { key: "coding.server.rate-after-turn" });
      if (work.ended !== "succeeded" && work.ended !== "failed") throw codingErrors.invalid("Step has not been done", { key: "coding.server.step-no-report" });
      if (body.generation !== work.generation || saidOfLater(storage, record.session_id, task)) throw codingErrors.invalid("Step was done again before review", { key: "coding.server.step-report-changed" });
      // A command of a plan's step whose end nobody knows leaves the step open until the person has checked it (BL-222).
      const board = run?.step_board, unknown = board?.nodes.some(node => node.unknown_outcome && `plan-${board.plan}.${node.id}` === stepOfTask(task)), { action } = body;
      if (action !== "accepted" && action !== "needs-work" && action !== "none" || action === "accepted" && (work.ended !== "succeeded" || unknown)) throw codingErrors.invalid("Only a step that was done can be accepted", { key: "coding.server.accept-succeeded-only" });
      const verdict: StepVerdict | null = action === "none" ? null : { status: action, notes: typeof body.notes === "string" ? body.notes.trim() : "", task, generation: work.generation, actor: request.actor_id, at: new Date().toISOString() };
      await beforeWrite(); beforeWrite.assert_current();
      saveStepVerdict(storage, record.session_id, task, verdict);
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
      const chosen = savedConfiguration(execution.sessions.configuration(record.session_id));
      const configuration = chosen && await withoutRemovedWorktree(context, chosen, beforeWrite);
      const savedSources = context.services?.storage?.get(`mcp-sources:${record.session_id}`);
      const mcp_sources = typeof savedSources === "string" ? mcpSources(JSON.parse(savedSources)) : [];
      const materials = savedMaterials(context, record.session_id), brought = savedMaterials(context, record.session_id, "brought");
      const skills = savedSkills(context, record.session_id);
      const question_drafts=savedInputs.question_drafts;
      const budget = savedBudget(a, record.session_id);
      const wait = await a.waits.openWaitOf(record).catch(error => { rethrowIfCancelledOrDenied(error); return undefined; }), queuedView = wait ? waitViewOf(wait) : null, priority = priorityOf(a, record.session_id);
      // Looked at before the rounds are: one that has just begun is then either among them or still named here.
      const submitting = a.busy.has(record.session_id) ? { submitting: true as const } : {};
      if (!record.runtime_session_id) return { saved_history:await codingSavedHistoryPage(execution,projectId,record.session_id,undefined,undefined,Number(request.query?.window??20)), session: { ...record, queued: queuedView, priority, ...submitting, goal_title: record.goal_id ? execution.goalTitles.known(record.goal_id) ?? null : null }, runs: [], draft, held_drafts, question_drafts,input_revision, budget, materials, brought, skills, configuration, mcp_sources, character, character_title, character_skill_ids: savedCharacterSkills(context, record.session_id), plan,plan_revision };
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      try {
        const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
        // With a window, a refresh costs the same however long the session is: the latest rounds in full, the earlier
        // ones as summaries that are only resent when they changed. Without one, every round is read, as before.
        const size = request.query?.window === undefined ? undefined : Number(request.query.window);
        if (size !== undefined && (!Number.isSafeInteger(size) || size < 1 || size > 50)) throw codingErrors.invalid("Invalid round page size", { key: "common.error.invalid" });
        const offset = size === undefined ? 0 : Math.max(0, snapshot.runs.length - size);
        const caller = codingInFlightCaller(beforeWrite);
        const runs = await runsWithCards(context, record, await Promise.all(snapshot.runs.slice(offset).map((run) => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, run]).then(view => withRound(a.context, view)))), beforeWrite);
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
        // Held for a write of something that works for it, it waits for the person's word like for one of its own.
        const word = snapshot.unsettled_write || snapshot.unsettled_below ? { unsettled_write: true as const } : {};
        const state = snapshot.recovery || waitsForWord(word, last?.phase) ? "reconcile-required" : queuedView?.waiting_for === "work" ? "queued" : last ? sessionState(last) : "idle";
        const carried = await carriedOver(a, snapshot, beforeWrite), updated = { ...record, state, ...(carried ? { forked_from: carried.forked_from } : {}) };
        return { ...(carried ? { forked_from: carried.from } : {}), saved_history:await codingSavedHistoryPage(execution,projectId,record.session_id,carried?.rounds,undefined,Number(request.query?.window??20),request.query?.history), session: { ...updated, queued: queuedView, queued_inputs: snapshot.queued_inputs, priority, ...submitting, checkpoint_busy: snapshot.checkpoint_busy === true, goal_title: updated.goal_id ? execution.goalTitles.known(updated.goal_id) ?? null : null }, runs: shown, subagents: await subagentGroups(a, beforeWrite, record.session_id, session, runs, execution.locale), round_plans: codingRoundPlans(context, record.session_id, runs), draft, held_drafts, question_drafts,input_revision, budget, materials, brought, skills, configuration, mcp_sources, character, character_title, character_skill_ids: savedCharacterSkills(context, record.session_id), plan,plan_revision, checkpoint_busy: snapshot.checkpoint_busy === true,
          run_count: snapshot.runs.length, runs_offset: offset,
          ...(size === undefined ? {} : { earlier_fingerprint: earlierFingerprint, ...(request.query?.earlier === earlierFingerprint ? {} : { earlier }) }),
          usage_total: codingSessionUsage([...earlier.map(summary => summary.usage), ...runs.map(run => run.usage)], snapshot.compactions),
          ...(last && snapshot.compactions?.after_run === last.ref.run_id ? { compacted: true as const } : {}), ...(snapshot.compacting ? { compacting: true as const } : {}), ...(snapshot.compact_missed ? { compact_missed: true as const } : {}),
          ...word,
          ...(snapshot.recovery ? { recovery_required: true, error: snapshot.recovery.reason } : {}) };
      } catch (error) {
        rethrowIfCancelledOrDenied(error);
        if (isInvalidInputError(error)) throw error;
        beforeWrite.signal?.throwIfAborted();
        beforeWrite.assert_current();
        // Never replace a lost runtime reference with a new session: that would
        // silently lose history and could repeat effects after a restart.
        const session = { ...record, priority, state: "reconcile-required" as const };
        return { session, runs: [], draft, held_drafts, question_drafts,input_revision, budget, materials, brought, skills, configuration, mcp_sources, character, character_title, character_skill_ids: savedCharacterSkills(context, record.session_id), plan,plan_revision, recovery_required: true, unreadable: true,
          error: errorCode(error) === "agent.session_unknown"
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
        const session = record.runtime_session_id ? await codingActions(context, beforeWrite).invoke(agent.readSession, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }]) : undefined;
        return { saved_history: await codingSavedHistoryPage(execution, a.projectId, record.session_id, session && (await carriedOver(a, session, beforeWrite))?.rounds, request.query.history_before, Number(request.query?.limit ?? 20)), runs: [], runs_offset: 0, subagents: [], round_plans: [] };
      }
      if (!record.runtime_session_id) {
        if (request.query?.before !== undefined) {
          const before = request.query.before === "" ? Number.NaN : Number(request.query.before);
          const limit = Number(request.query?.limit ?? SESSION_PAGE);
          if (!Number.isSafeInteger(before) || before !== 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw codingErrors.invalid("Invalid history range", { key: "common.error.invalid" });
          return { runs: [], runs_offset: 0, run_count: 0, subagents: [], round_plans: [] };
        }
        return { saved_history: await codingSavedHistoryPage(execution, a.projectId, record.session_id, undefined, undefined, Number(request.query?.limit ?? 20)), runs: [], runs_offset: 0, subagents: [], round_plans: [] };
      }
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const snapshot = await codingActions(a.context, beforeWrite).invoke(agent.readSession, [session]);
      const before = Number(request.query?.before ?? snapshot.runs.length), limit = Number(request.query?.limit ?? SESSION_PAGE);
      if (!Number.isSafeInteger(before) || before < 0 || before > snapshot.runs.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw codingErrors.invalid("Invalid history range", { key: "common.error.invalid" });
      const offset = Math.max(0, before - limit);
      const runs = await runsWithCards(context, record, await Promise.all(snapshot.runs.slice(offset, before).map(ref => codingActions(a.context, beforeWrite).invoke(agent.readRun, [session, ref]).then(view => withRound(a.context, view)))), beforeWrite);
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
  // What became of a round's steps that nobody saw end, by their receipts. Reading only: the round is closed by its own command.
  (a) => {
    const { route } = a;
    return route("coding.step-outcomes", async (request, _api, execution, beforeWrite): Promise<RoundOutcomes> =>
      ({ steps: await codingActions(a.context, beforeWrite).invoke(agent.checkSteps, [boardOf(selected(a, request, execution)), text(request.params.runId, "coding.field.run")]) }));
  },
  // The person changes a step of the conversation's board. The Host checks and applies it, and tells a running round; the scale of points is Coding's own.
  // It goes with the request itself: only the person changes a step, and that is how the Host knows the page asks.
  (a) => {
    const { context, route } = a;
    return route("coding.change-step", async (request, _api, execution) => {
      const change = bodyOf(request).change as AgentBoardChange;
      if (change?.kind === "estimate" && change.story_points !== null && !isValidFibonacciStoryPoints(change.story_points)) throw codingErrors.invalid("Invalid Fibonacci estimate", { key: "coding.server.plan-story-points" });
      return context.services!.actions!.invoke(agentCollaborationActions.revise, { ...boardOf(selected(a, request, execution)), change }, request.execution);
    });
  },
  // What was done at one step, and what the person made of it, read when they open it.
  (a) => {
    const { context, route } = a;
    return route("coding.step-work", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), task = request.query?.step ?? "";
      const work = await context.services!.actions!.invoke(agentCollaborationActions.step, { ...boardOf(record), node: task }, codingActionControl(beforeWrite)), verdict = readStepVerdict(context.services!.storage!, record.session_id, task);
      return { ...work, ...(verdict?.task === task && verdict.generation === work.generation ? { verdict } : {}) };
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
      // A plan continues as one execution round.
      return { ...next, continued_from: run.ref, ...(plan?.plan?.confirmed ? { intent: "execute",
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
      return { review: await codingActions(a.context, beforeWrite).invoke(agent.prepareRewind, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }, text(request.params.checkpointId, "coding.field.checkpoint"), CODING_WAYS.execute]) };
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
      return { messages: (await codingActions(a.context, beforeWrite).invoke(agent.readMessages, [record.runtime_id, record.runtime_session_id])).map(message => {
        const outgoing = message.from_session === record.runtime_session_id, other = coding(outgoing ? message.to_session : message.from_session);
        const from = coding(message.from_session), to = coding(message.to_session);
        return { ...message, from_title: from ? sessionTitleFor(from) : message.from_title, to_title: to ? sessionTitleFor(to) : message.to_title,
          outgoing, peer: other ? { session_id: other.session_id, title: other.title, untitled: other.untitled } : null };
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
  (a) => {
    const { route } = a;
    return route("coding.end-session", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), actions = codingActions(a.context, beforeWrite);
      if (!record.runtime_session_id) return { cancelled: 0 };
      // The round first, so that it starts nothing more; what it left running on its own is stopped after it.
      const { cancelled } = await actions.invoke(agent.endConversation, [{ runtime_id: record.runtime_id, session_id: record.runtime_session_id }]);
      for (const command of await actions.invoke(agent.readBackground, [record.runtime_id, record.runtime_session_id])) {
        if (command.state === "running") await actions.invoke(agent.stopBackground, [record.runtime_id, command.task_id]);
      }
      return { cancelled: cancelled.length };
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
  return runs.map(run => Object.assign(visibleRun(run), { cards: cards.filter(card => card.run_id === run.ref.run_id) }, roundRevision(context.services?.storage, run.ref)));
}
