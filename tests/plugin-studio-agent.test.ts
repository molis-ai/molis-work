import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { AgentHost, emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host";
import { pluginStudioAgentPort } from "@molis-ai/molis-work-app-local-host";
import {
  PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PROVIDER_ID, PLUGIN_STUDIO_ROLE_ID, PLUGIN_STUDIO_STANDARDS_PROMPT_ID,
  pluginStudioActionProvider, StudioDrafts,
} from "@molis-ai/molis-work-plugin-studio";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { simulatedPrincipal } from "./fixtures/principals.js";

// Spec §5.5 pillar one (SLIM-17): the Studio is a Coding Agent on the Home's one Agent Host. Its rounds pass the Agent Host's own start
// checks, work in the draft's real folder only, carry the person's Advanced Settings as the standards prompt, and may call only the
// Studio's own actions, on their own draft.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

test("SLIM-17 the Studio's Agent block is a valid Agent declaration", () => {
  assert.equal(manifestProblems(declarationManifest({ agent: PLUGIN_STUDIO_AGENT })), "");
  const builder = PLUGIN_STUDIO_AGENT.roles.find(role => role.role_id === PLUGIN_STUDIO_ROLE_ID)!;
  assert.equal(builder.execution, "workspace-write");
  // Checks run in the sandbox through the Studio's actions, never as shell commands.
  assert.ok(!builder.host_tools?.includes("run-command"));
});

function probeRuntime() {
  const starts: AgentStartRequest[] = [], sessions: Array<Record<string, unknown>> = [];
  const capabilities = Object.fromEntries(Object.keys(emptyCapabilityMatrix()).map(key => [key, "supported"]));
  const host = new AgentHost();
  host.register({
    descriptor: { runtime_id: "prologue", display_name: "probe", provider_version: "1.0.0", capabilities, supports_workspace_none: true, supports_workspace_business: true, supports_action_tools: true },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession(input: Record<string, unknown>) { sessions.push(input); return { session_id: `session-${sessions.length}`, runtime_id: "prologue" }; },
    async readSession(session: { session_id: string }) {
      const input = sessions[Number(session.session_id.split("-")[1]) - 1]!;
      return { session, owner: { project_id: input.project_id, plugin_id: input.plugin_id, install_id: input.install_id, actor_id: input.actor_id },
        title: input.title, runs: [], latest_run: null };
    },
    async start(request: AgentStartRequest) {
      starts.push(request);
      return { ref: { session_id: request.session.session_id, run_id: `run-${starts.length}` }, frozen: {
        role_id: request.role!.role_id, role_version: request.role!.version, execution: request.role!.execution, model_id: "m",
        prompts: request.role!.prompts.map(({ prompt_id, version, layer }) => ({ prompt_id, version, layer })), skills: [], mcp_tools: [],
        host_tools: [...request.role!.host_tools], text_materials: request.text_materials ?? [], budget: request.budget ?? null,
        ...(request.directory ? { directory: request.directory } : {}),
        // What the runtime froze is what it was given: the Agent Host cancels a round whose record says otherwise.
        action_tools: request.action_tools ?? [], reply_locale: request.role!.reply_locale, subagent_workspaces: request.role!.subagent_workspaces,
        ...(request.role!.compaction ? { compaction: { prompt_id: request.role!.compaction.prompt.prompt_id, version: request.role!.compaction.prompt.version,
          above_tokens: request.role!.compaction.above_tokens } } : {}),
      } };
    },
    async control() {},
    subagents: {},
  } as never);
  return { host, starts, sessions };
}

test("SLIM-17 a Studio round starts on the Agent Host in the draft's folder, with the person's standards and only its own actions", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const partition = () => join(realpathSync(home), "personal-space");
    const { host, starts, sessions } = probeRuntime();
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, partition, { agent: () => pluginStudioAgentPort({
      homeDirectory: home, agentHost: host, ready: async () => {}, homeActionClient: () => service, lifecycle: () => "running" }) }));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [], locale: "en" };
    const call = (capability: string, input: Record<string, unknown>) => service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: capability, version: 1 }, input);

    const { draft } = await call("plugin_builder.drafts.create", { title: "Reading list" }) as { draft: { build_uuid: string } };
    const other = await new StudioDrafts(home, partition).create("Another");
    await call("plugin_builder.settings.save", { settings: { custom_instructions: ["Call it a shelf, not a list."], agent: { max_turns: 12 } } });

    const first = await call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Make me a reading list" }) as { session_id: string; run_id: string };
    const second = await call("plugin_builder.session.send", { build_uuid: draft.build_uuid, text: "Add a done checkbox" }) as { session_id: string };
    assert.equal(sessions.length, 1, "the draft keeps one conversation");
    assert.equal(second.session_id, first.session_id);

    const folder = realpathSync(new StudioDrafts(home, partition).folders(draft.build_uuid).draft);
    const round = starts[0]!;
    assert.equal(sessions[0]!.plugin_id, PLUGIN_STUDIO_AGENT_OWNER);
    assert.deepEqual(round.directory, { canonical_path: folder, realpath_verified: true });
    assert.equal(round.role_id, PLUGIN_STUDIO_ROLE_ID);
    assert.equal(round.budget?.max_turns, 12);
    const standards = round.role!.prompts.find(prompt => prompt.prompt_id === PLUGIN_STUDIO_STANDARDS_PROMPT_ID)!;
    assert.match(standards.body, /Call it a shelf, not a list\./);
    assert.ok(round.text_materials?.some(material => material.text.includes(draft.build_uuid)));

    // Its tools are the Studio's own, and they act on its own draft only.
    const tools = round.role!.actions!;
    assert.ok(tools.tools.length > 0 && tools.tools.every(view => view.provider.provider_id === PLUGIN_STUDIO_PROVIDER_ID));
    const build = { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.build", version: 1 };
    await assert.rejects(tools.client.invoke(build, { build_uuid: other.build_uuid }), /自己的草稿/);
    await assert.rejects(tools.client.invoke({ ...build, capability_id: "plugin_builder.drafts.delete" }, { build_uuid: draft.build_uuid }));
    const built = await tools.client.invoke(build, { build_uuid: draft.build_uuid }) as { ok: boolean };
    assert.equal(typeof built.ok, "boolean");

    // A folder other than the draft's is not the round's to work in: the Agent Host refuses it.
    await assert.rejects(host.start("prologue", { ...round, directory: { canonical_path: realpathSync(tmpdir()), realpath_verified: true } } as never,
      { manifest: PLUGIN_STUDIO_AGENT, authorizedDirectories: [folder], prompts: round.role!.prompts } as never));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SLIM-17 without the Home's Agent service the Studio says so instead of failing elsewhere", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-agent-"));
  try {
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, () => join(realpathSync(home), "personal-space")));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [] };
    const { draft } = await service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.drafts.create", version: 1 }, { title: "x" }) as { draft: { build_uuid: string } };
    await assert.rejects(service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.session.send", version: 1 },
      { build_uuid: draft.build_uuid, text: "hi" }), (error: { code?: string }) => error.code === "plugin_builder.agent_unavailable");
    const read = await service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.session.get", version: 1 }, { build_uuid: draft.build_uuid });
    assert.deepEqual(read, { session: null });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
