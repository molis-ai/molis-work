import { type CodingActivation, selected } from "./route-activation.js";
import { bodyOf } from "./route-selections.js";
import { text } from "./run-inputs.js";
import { supports } from "./runtime-choice.js";
import { parseFilePath } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { GIT_ACTIONS, gitAnswers } from "./git-actions.js";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingErrors } from "./words.js";
import { codingActions, codingActionControl } from "./route-entry.js";
import { chunkedJsonRoute } from "@molis-ai/molis-work-plugin-sdk";

/** Coding routes for parallel writers: their directories, integrating a child's result, and stopping or judging a child. */

type RouteMaker = (a: CodingActivation) => PluginRouteBinding | PluginRouteBinding[];

/** The files the person picked to bring back, each at the revision they reviewed, and a merge they resolved by hand. */
function integrationChoice(body: Record<string, unknown>) {
  if (!Array.isArray(body.files)) throw codingErrors.invalid("Missing original file selection", { key: "coding.server.pick-original-file" });
  const files = body.files.map(file => ({ path: parseFilePath(file.path), revision: text(file.revision, "coding.field.review-version"),
    ...(typeof file.resolution === "string" ? { resolution: file.resolution } : {}) }));
  return { operation_id: text(body.operation_id, "coding.field.operation"), files };
}

/** Git's writer action, refused calmly when Git does not answer in this project: parallel writers need it, serial rounds do not. */
function needGit<T extends { readonly capability_id: string }>(a: CodingActivation, action: T): T {
  if (!gitAnswers(a.context.services?.actions, action)) throw codingErrors.invalid("Parallel writing needs a Git repository", { key: "coding.server.writers-need-git" });
  return action;
}

const ROUTES: RouteMaker[] = [
  (a) => a.route("coding.remove-writer-directory", async (request, _api, _execution, beforeWrite) =>
    a.context.services!.actions!.invoke(needGit(a, GIT_ACTIONS.writersRemove), {
      workspace_id: text(request.params.workspaceId, "coding.field.main-workspace"),
      worktree_id: text(request.params.worktreeId, "coding.field.worktree"),
      operation_id: text(bodyOf(request).operation_id, "coding.field.operation"),
    }, codingActionControl(beforeWrite))),
  // The writers' directories and integrating a child's result are Git's actions, offered to plugins only (PG-035, batch 109-2). Without
  // Git there are no directories to list, and a round writes in the main workspace one step after another.
  (a) => {
    const { context, route } = a;
    return route("coding.writer-directories", async (request, _api, _execution, beforeWrite) => ({ removed: gitAnswers(context.services?.actions, GIT_ACTIONS.writersRemoved)
      ? await context.services!.actions!.invoke(GIT_ACTIONS.writersRemoved, { workspace_id: text(request.params.workspaceId, "coding.field.main-workspace") }, codingActionControl(beforeWrite)) : [], available: gitAnswers(context.services?.actions, GIT_ACTIONS.writersList), directories: gitAnswers(context.services?.actions, GIT_ACTIONS.writersList)
      ? await context.services!.actions!.invoke(GIT_ACTIONS.writersList, { workspace_id: text(request.params.workspaceId, "coding.field.main-workspace") }, codingActionControl(beforeWrite))
      : [] }));
  },
  (a) => {
    const { context, route } = a;
    return route("coding.prepare-writer-directory", async (request, _api, _execution, beforeWrite) => context.services!.actions!.invoke(needGit(a, GIT_ACTIONS.writersPrepare),
      { workspace_id: text(request.params.workspaceId, "coding.field.main-workspace"), operation_id: text(bodyOf(request).operation_id, "coding.field.operation") }, codingActionControl(beforeWrite)));
  },
  (a) => {
    const { context, route } = a;
    return [false, true].map(prepare => {
      const binding = route(prepare ? "coding.prepare-integration" : "coding.read-integration", async (request, _api, execution, beforeWrite) => {
        const record = selected(a, request, execution);
        // The atomic tasks are a Runtime's sub-agents: its own matrix says whether it has any (PG-054).
        const runtime = (await codingActions(context, beforeWrite).invoke(agent.listRuntimes, [])).find(entry => entry.runtime_id === record.runtime_id);
        if (!record.runtime_session_id || !runtime || !supports(runtime, "subagents")) throw codingErrors.invalid("Session has no subtasks to merge", { key: "coding.server.no-subtasks" });
        const source = { session_id: record.runtime_session_id, run_id: text(request.params.runId, "coding.field.original-run"), subagent_id: text(request.params.childId, "coding.field.subtask") };
        const actions = context.services!.actions!, control = codingActionControl(beforeWrite);
        if (!prepare) return actions.invoke(needGit(a, GIT_ACTIONS.integrationRead), source, control);
        return actions.invoke(needGit(a, GIT_ACTIONS.integrationPrepare), { ...source, ...integrationChoice(bodyOf(request)) }, control);
      });
      return prepare ? chunkedJsonRoute(binding) : binding;
    });
  },
  // A worktree the session ran in (「用于下一轮」) comes back the same way, from the session's latest round there: the Host reads the
  // worktree from that round's frozen record, not from the page.
  (a) => {
    const { context, route } = a;
    return [false, true].map(prepare => {
      const binding = route(prepare ? "coding.prepare-worktree-integration" : "coding.read-worktree-integration", async (request, _api, execution, beforeWrite) => {
        const record = selected(a, request, execution), worktreeId = text(request.params.worktreeId, "coding.field.worktree");
        if (!record.runtime_session_id) throw codingErrors.invalid("No round has run in the selected worktree", { key: "coding.server.worktree-not-run" });
        const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, agents = codingActions(context, beforeWrite);
        let runId: string | undefined;
        for (const ref of [...(await agents.invoke(agent.readSession, [session])).runs].reverse()) {
          const place = (await agents.invoke(agent.readRun, [session, ref])).frozen.directories?.execution;
          if (place?.kind === "worktree" && place.worktree_id === worktreeId) { runId = ref.run_id; break; }
        }
        if (!runId) throw codingErrors.invalid("No round has run in the selected worktree", { key: "coding.server.worktree-not-run" });
        const source = { session_id: record.runtime_session_id, run_id: runId };
        const actions = context.services!.actions!, control = codingActionControl(beforeWrite);
        if (!prepare) return actions.invoke(needGit(a, GIT_ACTIONS.integrationRead), source, control);
        return actions.invoke(needGit(a, GIT_ACTIONS.integrationPrepare), { ...source, ...integrationChoice(bodyOf(request)) }, control);
      });
      return prepare ? chunkedJsonRoute(binding) : binding;
    });
  },
  (a) => {
    const { context, route } = a;
    return route("coding.control-subagent", async (request, _api, execution, beforeWrite) => {
      const record = selected(a, request, execution), body = bodyOf(request);
      if (!record.runtime_session_id) throw codingErrors.invalid("Session has no execution record", { key: "coding.server.session-no-record" });
      const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id };
      const run = { session_id: record.runtime_session_id, run_id: text(request.params.runId, "coding.field.original-run") };
      const children = await codingActions(context, beforeWrite).invoke(agent.listSubagents, [session, run]);
      const child = children.find(child => child.subagent_id === request.params.childId);
      if (!child) throw codingErrors.invalid("Subtask does not belong to the run", { key: "coding.server.subtask-elsewhere" });
      if (["stop", "retry", "extend-budget"].includes(String(body.action))) {
        const target = body.child_run as { session_id?: unknown; run_id?: unknown } | undefined;
        const child_run = { session_id: text(target?.session_id, "coding.field.original-run"), run_id: text(target?.run_id, "coding.field.original-run") };
        const request_id = text(body.request_id, "coding.field.original-run");
        const result = await codingActions(context, beforeWrite).invoke(agent.commandSubagent, [session, run, child.subagent_id, {
          child_run, request_id, ...(body.action === "stop" ? { kind: "stop" as const }
            : body.action === "extend-budget" ? { kind: "extend-budget" as const, attempts: typeof body.extend_attempts === "number" ? body.extend_attempts : 3 }
              : { kind: "retry" as const, source: body.source === "check-failed" || body.source === "model-error" ? body.source : "user-requested",
                ...(typeof body.reason === "string" ? { reason: body.reason } : {}) }),
        }]);
        if (result.state === "unknown") throw codingErrors.invalid("Subtask change outcome is unknown", { key: "coding.subtask.unknown" });
        if (result.state === "not-applied") throw codingErrors.invalid("Subtask change was not applied", { key: "coding.subtask.unavailable" });
        a.subtasks.follow(record.session_id, session, run, child.subagent_id);
        return { ok: true, result };
      } else {
        if (!["accepted", "needs-work"].includes(String(body.action)) || child.state !== "completed") throw codingErrors.invalid("Only completed runs can be rated", { key: "coding.server.rate-ended-only" });
        const notes = typeof body.notes === "string" ? body.notes.trim() : "";
        await beforeWrite(); beforeWrite.assert_current();
        const key = `subagent-verdict:${record.session_id}:${run.run_id}:${child.subagent_id}`;
        const priorRaw = context.services!.storage!.get(key);
        const prior = typeof priorRaw === "string" ? JSON.parse(priorRaw) as { revision: number; status: string; notes: string; actor: string; at: string } : null;
        const revision = prior?.revision ?? 0;
        const verdict = { revision: revision + 1, status: body.action, notes, actor: request.actor_id, at: new Date().toISOString() };
        context.services!.storage!.set(key, JSON.stringify(verdict));
        return { ok: true, verdict, ...(prior ? { previous_verdict: prior } : {}) };
      }
      return { ok: true };
    });
  },
];

/** The writer routes of one activation. */
export const writersRoutes = (a: CodingActivation): PluginRouteBinding[] => ROUTES.flatMap(make => make(a));
