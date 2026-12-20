import { homePrompts } from "@molis-ai/molis-work-app-local-host";
import type { AgentRunControl, AgentSessionRef, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { testPermissionService } from "./test-permissions.js";

/**
 * A runtime that runs nothing: it records what the Agent Host hands it for the Studio's rounds (`plugin-studio-agent.ts`), echoes back the
 * frozen record the Agent Host checks, and records controls and archives.
 */
export function studioProbeRuntime(home: string) {
  const starts: AgentStartRequest[] = [], sessions: Array<Record<string, unknown>> = [];
  const controls: Array<{ run: { session_id: string; run_id: string }; control: AgentRunControl }> = [], archived: AgentSessionRef[] = [];
  const capabilities = Object.fromEntries(Object.keys(emptyCapabilityMatrix()).map(key => [key, "supported"]));
  const host = new AgentHost({ prompts: homePrompts(home), permissions: testPermissionService() });
  host.register({
    descriptor: { runtime_id: "prologue", display_name: "probe", provider_version: "1.0.0", capabilities, supports_action_tools: true },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession(input: Record<string, unknown>) { sessions.push(input); return { session_id: `session-${sessions.length}`, runtime_id: "prologue" }; },
    async readSession(session: { session_id: string }) {
      const input = sessions[Number(session.session_id.split("-")[1]) - 1]!;
      const runs = starts.filter(start => start.session.session_id === session.session_id);
      return { session, owner: { project_id: input.project_id, plugin_id: input.plugin_id, install_id: input.install_id, actor_id: input.actor_id },
        title: input.title, runs: [], latest_run: runs.length ? { ref: { session_id: session.session_id, run_id: `run-${starts.indexOf(runs.at(-1)!) + 1}` } } : null };
    },
    async start(request: AgentStartRequest) {
      starts.push(request);
      return { ref: { session_id: request.session.session_id, run_id: `run-${starts.length}` }, frozen: {
        role_id: request.role!.role_id, execution: request.role!.execution, model_id: "m",
        prompts: request.role!.prompts.map(({ prompt_id, hash, layer }) => ({ prompt_id, hash, layer })), skills: [], mcp_tools: [],
        host_tools: [...request.role!.host_tools], text_materials: request.text_materials ?? [], budget: request.budget ?? null,
        ...(request.directory ? { directory: request.directory } : {}),
        // What the runtime froze is what it was given: the Agent Host cancels a round whose record says otherwise.
        action_tools: request.action_tools ?? [], reply_locale: request.role!.reply_locale, subagent_workspaces: request.role!.subagent_workspaces,
        ...(request.role!.compaction ? { compaction: { prompt_id: request.role!.compaction.prompt.prompt_id, hash: request.role!.compaction.prompt.hash,
          above_tokens: request.role!.compaction.above_tokens } } : {}),
      } };
    },
    async control(run: { session_id: string; run_id: string }, control: AgentRunControl) { controls.push({ run, control }); },
    sessionLifecycle: { async archive(session: AgentSessionRef) { archived.push(session); return {}; } },
    subagents: {},
  } as never);
  return { host, starts, sessions, controls, archived };
}
