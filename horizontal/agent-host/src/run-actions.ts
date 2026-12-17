import { agentErrors } from "./errors.js";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCallPorts, Call, Register } from "./capability-ports.js";
import { projectBoardScope } from "./project-board-scope.js";
import { waitForRunChange } from "./run-wait.js";
import { registerSubagentActions } from "./subagent-actions.js";

/**
 * Following, waiting on and controlling the caller's own rounds, their subtasks, and the project's queued work as far as it
 * is the caller's. A wait's answer is dropped if the caller lost its authority while it waited.
 */
export function registerRunActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  const { pluginFor, denied, readScopedSession, requireRun } = ports;
  return [
    ...registerSubagentActions(register, ports),
    register(agentHostCapabilities.readRun, async (context, [session, run]) => {
      await requireRun(context, session, run);
      return ports.agentHost(context).adapter(session.runtime_id).read(run);
    }),

    // Following a live round (run-wait.ts). The answer is dropped if the caller lost its authority while it waited.
    register(agentHostCapabilities.waitRun, async (context, [session, run, since, timeoutMs]) => {
      const caller = pluginFor(context);
      if (!caller) throw denied();
      await requireRun(context, session, run);
      const answer = await waitForRunChange(ports.agentHost(context).adapter(session.runtime_id), run, since, timeoutMs, context.invocation.signal);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return answer;
    }),
    register(agentHostCapabilities.listSubagents, async (context, [session, run]) => {
      await requireRun(context, session, run);
      const port = ports.agentHost(context).adapter(session.runtime_id).subagents;
      if (!port) throw agentErrors.capability_unavailable("Runtime has no subagent service", { key: "common.error.invalid" });
      return port.list(run);
    }),
    // The project's board and giving up a wait, as far as it is the caller's own (project-board-scope.ts); no one else's.
    register(agentHostCapabilities.readProjectBoard, async (context, [runtimeId, probe]) => {
      const caller = pluginFor(context), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!caller) throw denied();
      return adapter.projectBoard ? projectBoardScope(adapter, runtimeId, ports.projectId(context), caller).read(probe) : { items: [], overlaps: [] };
    }),
    register(agentHostCapabilities.queueProjectRound, async (context, [runtimeId, input]) => {
      if (input.session.runtime_id !== runtimeId) throw agentErrors.session_unknown("Queue request and session runtimes differ", { key: "common.error.invalid" });
      const view = await readScopedSession(context, input.session), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!adapter.projectBoard) throw agentErrors.capability_unavailable("Runtime cannot schedule waits", { key: "common.error.invalid" });
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return adapter.projectBoard.queue(ports.projectId(context), input, pluginFor(context)?.actor_id ?? view.owner.actor_id);
    }),
    register(agentHostCapabilities.releaseProjectRound, async (context, [runtimeId, waitId, note]) => {
      const caller = pluginFor(context), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!caller) throw denied();
      if (!adapter.projectBoard) throw agentErrors.capability_unavailable("Runtime cannot schedule waits", { key: "common.error.invalid" });
      await projectBoardScope(adapter, runtimeId, ports.projectId(context), caller).requireOwn(waitId);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      await adapter.projectBoard.release(ports.projectId(context), waitId, caller.actor_id, note);
    }),
    register(agentHostCapabilities.controlRun, async (context, [session, run, control]) => {
      await requireRun(context, session, run);
      const adapter = ports.agentHost(context).adapter(session.runtime_id);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      if (control.kind === "switch-model" && !adapter.withEffect) throw agentErrors.capability_unavailable("Runtime cannot switch models under the original grant", { key: "common.error.invalid" });
      await adapter.control(run, control);
    }),
  ];
}
