import { frozenCompactionOf } from "./compaction.js";
import { homePrompts, PluginStudioRounds, type PluginStudioAgentPorts } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionService } from "@molis-ai/molis-work-kernel";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/skills";
import { createActionDefinition, defineAction } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentRunControl, AgentSessionRef, AgentStartExecution, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, type DispatchSlots } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { PLUGIN_STUDIO_HOME_TABLES } from "@molis-ai/molis-work-plugin-studio";
import { homeTransaction, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { testPermissionService } from "./test-permissions.js";

/**
 * A runtime that runs nothing: it records what the Agent Host hands it for the Studio's rounds (`plugin-studio-agent.ts`), echoes back the
 * frozen record the Agent Host checks, and records controls and archives.
 */
export function studioProbeRuntime(home: string) {
  const starts: AgentStartRequest[] = [], sessions: Array<Record<string, unknown>> = [];
  const controls: Array<{ run: { session_id: string; run_id: string }; control: AgentRunControl }> = [], archived: AgentSessionRef[] = [], goals: string[] = [];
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
    async start(request: AgentStartRequest, execution: AgentStartExecution) {
      // Asked where the real runtime asks it: inside the Home transaction that saves what the round may do, where no table can be read.
      withHomeDatabase(home, PLUGIN_STUDIO_HOME_TABLES, ({ writer }) => { homeTransaction(writer, () => { execution.assertBeforeStart?.(); }); });
      starts.push(request);
      return { ref: { session_id: request.session.session_id, run_id: `run-${starts.length}` }, frozen: {
        role_id: request.role!.role_id, execution: request.role!.execution, model_id: "m",
        prompts: request.role!.prompts.map(({ prompt_id, hash, layer }) => ({ prompt_id, hash, layer })), skills: [], mcp_tools: [],
        host_tools: [...request.role!.host_tools], text_materials: request.text_materials ?? [], budget: request.budget ?? null,
        ...(request.directory ? { directory: request.directory } : {}),
        // What the runtime froze is what it was given: the Agent Host cancels a round whose record says otherwise.
        action_tools: request.action_tools ?? [], ...(request.role!.action_gateway ? { action_gateway: true } : {}), reply_locale: request.role!.reply_locale,
        ...frozenCompactionOf(request.role),
      } };
    },
    async control(run: { session_id: string; run_id: string }, control: AgentRunControl) { controls.push({ run, control }); },
    sessionLifecycle: { async archive(session: AgentSessionRef) { archived.push(session); return {}; } },
    conversation: { async setGoal(_session: AgentSessionRef, { description }: { description: string }) { goals.push(description); } },
    subagents: {},
  } as never);
  return { host, starts, sessions, controls, archived, goals };
}

/** The catalog a round lists its role's Skills from, with none in it. */
export function registerEmptySkillCatalog(service: ActionService): void {
  const { definition, handler } = defineAction(createActionDefinition("skills.catalog.list", "query", { title: "List", description: "List Skills.", scope: "home", audiences: ["agent"], permissions: [SKILLS_READ_PERMISSION], subject_kinds: [],
    input_schema: { type: "object", properties: { view: { type: "string" }, states: { type: "array" } } }, output_schema: { type: "object" } }) as never, () => ({ skills: [] }));
  service.registerProvider({ provider: { provider_id: SKILLS_PROVIDER_ID, title: "Skills", kind: "system" }, definitions: [definition as never], handlers: [handler] });
}

/** The Studio's rounds on it. It keeps no task graph, so the creation assistant works alone and nothing is ever handed out. */
export function studioProbeRounds(home: string, agentHost: AgentHost, service: PluginStudioAgentPorts["homeActionClient"]): PluginStudioRounds {
  const alone = (): DispatchSlots => { throw new Error("nothing is handed out here"); };
  return new PluginStudioRounds({ homeDirectory: home, agentHost, ready: async () => {}, homeActionClient: service, lifecycle: () => "running", continuations: { serve: () => () => {} },
    hands: { slots: alone, limits: () => ({ materials: 0, followUps: 0 }) }, recoverHelpers: () => {}, memberOver: async () => {} });
}
