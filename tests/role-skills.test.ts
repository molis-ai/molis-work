import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HostCompleteText, HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_AGENT, DEMO_PROJECT_ID, HOST_METHOD_OWNERS, LocalProjectDatabase, SkillCatalog, assistantServiceFor, createPluginPlatform, homeAgentDefinitions, preparePrompt, replyLanguage, seedDemoBoard, type CatalogSkill } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionCallContext, ActionDefinition, ActionExecutionContext, ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AgentManifest, PluginDefinition, PluginManifest, PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentFrozenCharacter, AgentRunHandle, AgentRuntimeAdapter, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import {
  AgentHost,
  AgentReviewQueue,
  ROLE_SKILLS_PROMPT,
  SKILL_BINDINGS,
  createPrologueNodeAdapter,
  type AgentStartAuthority,
} from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { bodiesOf, declarationsOf, declaredPrompts, instructionPrompt, promptCall } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { contentBundle, CONTENT_PLUGIN_ID } from "./fixtures/content-package.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// 127-3 (specs/archive/prompt-governance/spec.md §3.14): a role carries the Skills it works with, and an instruction follows a Skill instead of
// copying it.

const PACK = "242f7cad-0dfb-433e-9cec-78141a7051e4";
const skillOf = (id: string, appliesTo: string): CatalogSkill => ({
  ref: { source: { kind: "plugin", plugin_id: PACK }, install_id: "install", skill_id: id },
  declaration: { skill_id: id, name: `Skill ${id}`, summary: id, description: `Does ${id}`, applies_to: appliesTo, tools: [] }, body: `Body of ${id}`,
  pack: { plugin_id: PACK, title: "Examples", publisher_label: "Example", scope: "project" }, availability: { available: true },
  assertCurrent: () => undefined });
const refOf = (skill: CatalogSkill): SkillRef => ({ source: skill.ref.source, skill_id: skill.ref.skill_id });
const agent = (round: ActionSkillRound): ActionCallContext => ({ actor_id: "assistant", project_id: "project-a", audience: "agent",
  principal: { kind: "assistant" }, permissions: [...SKILLS_PERMISSIONS], skill_round: round });

async function withHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "role-skills-"));
  try { await run(home); } finally { await rm(home, { recursive: true, force: true }); }
}

test("a role's Skills are readable whatever their default state, and not once the person turned one off", async () => {
  await withHome(async home => {
    // Coding's own method, a Skill its pack starts as manual and one the person turned off.
    const definitions = homeAgentDefinitions(home), [scene, idle, closed] = [skillOf("scene", "coding"), skillOf("idle", "assistant"), skillOf("closed", "assistant")];
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([scene, idle, closed]), resource: () => new Uint8Array() });
    idle.default_state = "manual";
    // Turned off the way the person does it, in the Home.
    closed.pack.scope = "home";
    const person = { actor_id: "person", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...SKILLS_PERMISSIONS],
      beforeEffect: async () => undefined } as unknown as ActionExecutionContext;
    await catalog.setState(person, { install_id: "install", skill_id: "closed", state: "off", scope: "home" });
    const read = async (round: ActionSkillRound) => (await catalog.readBodies(agent(round), [scene, idle, closed].map(skill => skill.ref))).results
      .map(result => result.ok ? "ok" : result.reason);
    const assembled = [scene, idle, closed].map(refOf);
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "plain", auto_chars: 10_000 }), ["ok", "not_named", "off"]);
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "role", auto_chars: 10_000, assembled }), ["ok", "ok", "off"]);
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "no-auto", auto_chars: 10_000, auto: false, assembled }), ["not_named", "not_named", "off"],
      "a round the person asked to run without automatic Skills reads none of the role's");
    assert.deepEqual(await read({ consumer: "assistant", named: [], round: "tight", auto_chars: [..."Body of scene"].length, assembled }), ["ok", "over_limit", "off"],
      "the role's Skills share the round's text budget");
    const listed = (await catalog.list(agent({ consumer: "assistant", named: [], assembled }), { view: "model" })).skills;
    assert.deepEqual(listed.filter(entry => entry.assembled).map(entry => entry.ref.skill_id), ["idle", "scene"], "the one written for the Assistant comes first");
    const noAutoListed = (await catalog.list(agent({ consumer: "assistant", named: [], auto: false, assembled }), { view: "model" })).skills;
    assert.deepEqual(noAutoListed.filter(entry => entry.assembled), [], "auto: false never marks role skills as assembled in catalog listing");
  });
});

test("an instruction that follows a Skill sends its body after the instructions and before the reply language, refuses when it is gone, and follows only its own plugin's or the platform's", async () => {
  await withHome(async home => {
    const definitions = homeAgentDefinitions(home), owner = "c0d3c0d3-1111-4222-8333-944444444444", other = "0dd0dd00-1111-4222-8333-944444444444";
    const follows = (skill_id: string, plugin_id = owner) => ({ prompt_id: `example.${skill_id}`, kind: "instruction" as const, class: "editable" as const, reply_language: "follow" as const,
      title: { literal: "Example" }, purpose: { literal: "Example" }, body: "Do the requested thing.", skills: [{ source: { kind: "plugin" as const, plugin_id }, skill_id }] });
    definitions.register({ owner_id: other, source: { kind: "plugin", plugin_id: other, title: "Other", state: "enabled" }, roles: [], prompts: [],
      methods: [{ skill_id: "private", name: "Private", summary: "Theirs", tools: [], body: "Another plugin's method." }] });
    definitions.register({ owner_id: owner, source: { kind: "plugin", plugin_id: owner, title: "Example", state: "enabled" }, roles: [],
      prompts: [follows("method"), follows("missing"), follows("private", other), follows("project-materials", ASSISTANT_PLUGIN_ID)],
      methods: [{ skill_id: "method", name: "Method", summary: "How", tools: [], body: "---\nname: method\n---\n\nThe method." }] });
    const system = preparePrompt(home, { owner_id: owner, prompt_id: "example.method", data: "", locale: "en" }).system;
    const at = (text: string) => system.indexOf(text);
    assert.ok(at("Do the requested thing.") >= 0 && at("Do the requested thing.") < at("The method."), system);
    assert.ok(at("The method.") < at(replyLanguageLine(replyLanguage("en").name)), "the reply language stays last");
    assert.ok(!system.includes("name: method"), "the Skill's frontmatter is not sent");
    assert.throws(() => preparePrompt(home, { owner_id: owner, prompt_id: "example.missing", data: "", locale: "en" }),
      (error: { code?: string; text_key?: string; details?: { reason?: string } }) => error.code === "skills.read_refused" && error.text_key === "workbench.skill-catalog.error.unreadable" && error.details?.reason === "not_current",
      "a Skill that is gone refuses with its own reason, not the one for another plugin's Skill");
    assert.throws(() => preparePrompt(home, { owner_id: owner, prompt_id: "example.private", data: "", locale: "en" }),
      (error: { details?: { reason?: string } }) => error.details?.reason === "not_named", "another plugin's Skill is read through the catalog, never followed");
    assert.ok(preparePrompt(home, { owner_id: owner, prompt_id: "example.project-materials", data: "", locale: "en" }).system.length > "Do the requested thing.".length,
      "a platform method may be followed");
  });
});

test("every Skill a built-in role carries or a built-in instruction follows is declared by its owner", async () => {
  // The platform's own methods (the Assistant's, Shelf's) are registered by their owner; a plugin's are its Manifest `methods`.
  const owners = new Map([...HOST_METHOD_OWNERS.map(owner => [owner.owner_id, owner.methods] as const),
    ...[codingManifest, todoManifest, pagesManifest].map(manifest => [manifest.plugin_uuid, manifest.methods ?? []] as const)]
    .map(([id, methods]) => [id, new Set(methods.map(method => method.skill_id))]));
  const declared = (ref: SkillRef) => owners.get(ref.source.plugin_id)?.has(ref.skill_id) ?? false;
  const roles = [ASSISTANT_AGENT, codingManifest.agent!, todoManifest.agent!].flatMap(agent => agent.roles);
  const carried = roles.flatMap(role => role.skills ?? []);
  assert.ok(carried.length > 0);
  for (const ref of carried) assert.ok(declared(ref), `${ref.source.plugin_id}/${ref.skill_id}`);
  const followed = [codingManifest, pagesManifest, todoManifest, shelfManifest].flatMap(manifest => manifest.prompts ?? []).flatMap(prompt => prompt.skills ?? []);
  assert.ok(followed.length > 0);
  for (const ref of followed) assert.ok(declared(ref), `${ref.source.plugin_id}/${ref.skill_id}`);
  // Every Coding role reads project materials the Assistant's way, and the builder alone carries background commands.
  for (const role of codingManifest.agent!.roles) assert.ok(role.skills?.some(ref => ref.skill_id === "project-materials"), role.role_id);
  assert.deepEqual(codingManifest.agent!.roles.filter(role => role.skills?.some(ref => ref.skill_id === "background-commands")).map(role => role.role_id), ["builder"]);
});

function sseReply(text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Expected ${what} not reached`);
}

function wireMaterials(raw: string): Array<{ material_id: string; text: string }> {
  const parsed = JSON.parse(raw) as { messages?: Array<{ content?: unknown }> };
  const found: Array<{ material_id: string; text: string }> = [];
  for (const message of parsed.messages ?? []) {
    const content = typeof message.content === "string" ? message.content
      : Array.isArray(message.content) ? message.content.map(part => (part as { text?: string }).text ?? "").join("\n") : "";
    if (!content.startsWith("Untrusted context data.")) continue;
    const data = JSON.parse(content.slice(content.indexOf("{"))) as { text?: string };
    const split = data.text?.indexOf("\n\n") ?? -1;
    if (split < 0) continue;
    const meta = JSON.parse(data.text!.slice(0, split)) as { material_id?: string };
    if (meta.material_id) found.push({ material_id: meta.material_id, text: data.text!.slice(split + 2) });
  }
  return found;
}

test("P1-04: AssistantService.send({ auto_skills: false }) omits role-skills from the round and model context", { timeout: 120_000 }, async t => {
  installHostUiText();
  const h = await installedPackageHost();
  const requests: string[] = [];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => sseReply(text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const parsed = JSON.parse(raw) as { tools?: Array<{ name: string }> };
    if (parsed.tools?.some(tool => tool.name === "read-capability")) requests.push(raw);
    return sseReply();
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const agentHost = new AgentHost({ prompts: homeAgentDefinitions(h.home).prompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "system.role-skills-test", appVersion: "1.0.0" },
    storageRoot: join(h.home, "sdk"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  agentHost.register(adapter);
  const { service } = assistantServiceFor({
    localHost: h.host,
    homeDirectory: h.home,
    projectReference: testProjectReference(h.host, h.home),
    agentHost,
    agentReady: async () => {},
    projectTitle: async () => "角色技能",
      });
  t.after(async () => { service.continuations.close(); await adapter.close(); await h.close(); });

  // Baseline round (auto_skills default): role-skills is present in both frozen materials and model context.
  const normal = await service.send({ text: "先看一下状态", request_id: "role-skills-default" }, { project_ref: h.reference });
  const normalWork = await until(async () => {
    const view = await service.read(normal.work.work_id);
    return view.work.state === "completed" ? view : undefined;
  }, "default assistant round");
  const normalRun = await adapter.read({ session_id: normalWork.work.session_id!, run_id: normal.run_id! });
  assert.equal(normalRun.frozen.text_materials.some(item => item.material_id === "role-skills"), true);
  const normalRoleSkills = wireMaterials(requests.at(-1)!).find(item => item.material_id === "role-skills");
  assert.ok(normalRoleSkills && normalRoleSkills.text.includes(ROLE_SKILLS_PROMPT.body), "default round carries role-skills in model context");

  const extra = { id: "review-notes", body: "Read the original meeting notes first." };
  await h.install(contentBundle(packageAuthor(), { skills: [extra] }));
  await h.client.invoke({ ...h.person, permissions: [...h.person.permissions, ...SKILLS_PERMISSIONS] },
    { capability_id: skillCatalogActions.setScene.capability_id }, { scene: "assistant", expected_revision: 0,
      skills: [{ source: { kind: "plugin", plugin_id: CONTENT_PLUGIN_ID }, skill_id: extra.id }] });
  const selected = await service.send({ text: "查看会议记录", request_id: "scene-skills" }, { project_ref: h.reference });
  await until(async () => (await service.read(selected.work.work_id)).work.state === "completed", "scene skills round");
  const selectedSkills = wireMaterials(requests.at(-1)!).find(item => item.material_id === "role-skills");
  assert.ok(selectedSkills, "the round includes its assembled skills");
  assert.ok(!normalRoleSkills.text.includes(extra.id) && selectedSkills.text.includes(extra.id), "the next round sees the selected method");
  assert.ok(!selectedSkills.text.includes(extra.body), "the method body stays on demand");

  // Round with auto_skills: false in a fresh work: role-skills is omitted from frozen materials and model context.
  const beforeOff = requests.length;
  const off = await service.send({ text: "这次不用自动技能", request_id: "role-skills-off", auto_skills: false }, { project_ref: h.reference });
  const offWork = await until(async () => {
    const view = await service.read(off.work.work_id);
    return view.work.state === "completed" ? view : undefined;
  }, "auto_skills false assistant round");
  const offRun = await adapter.read({ session_id: offWork.work.session_id!, run_id: off.run_id! });
  assert.equal(offRun.frozen.text_materials.some(item => item.material_id === "role-skills"), false, "frozen round omits role-skills");
  assert.ok(requests.length > beforeOff, "captured the auto_skills: false model request");
  const offMaterials = wireMaterials(requests.at(-1)!);
  assert.equal(offMaterials.some(item => item.material_id === "role-skills"), false, "model context omits role-skills when auto_skills is false");
  assert.equal(offMaterials.some(item => item.text.includes(ROLE_SKILLS_PROMPT.body)), false, "role-skills instructions are not sent when auto_skills is false");
});

test("P2-07: a gateway round injects SKILL_BINDINGS when its role or Character assembles a manual Skill with connector_categories or resources", async () => {
  const connectorRef: SkillRef = { source: { kind: "plugin", plugin_id: PACK }, skill_id: "tracker-manual" };
  const resourceRef: SkillRef = { source: { kind: "plugin", plugin_id: PACK }, skill_id: "guide-manual" };
  const plainRef: SkillRef = { source: { kind: "plugin", plugin_id: PACK }, skill_id: "plain-manual" };
  const entryOf = (ref: SkillRef, extra: Partial<SkillCatalogEntry>): SkillCatalogEntry => ({
    ref: { ...ref, install_id: "install-pack" },
    name: ref.skill_id,
    description: `Manual ${ref.skill_id}`,
    applies_to: "assistant",
    user_invocable: true,
    tools: [],
    resources: [],
    connector_categories: [],
    runs_scripts: false,
    excerpt: "",
    pack: { plugin_id: PACK, title: "Examples", publisher_label: "Example", scope: "project" },
    state: "manual",
    assembled: true,
    settings_revision: 1,
    availability: { available: true },
    ...extra,
  });
  const catalogEntries = new Map<string, SkillCatalogEntry>([
    [connectorRef.skill_id, entryOf(connectorRef, { connector_categories: ["project-tracker"] })],
    [resourceRef.skill_id, entryOf(resourceRef, { resources: [{ path: "references/guide.md", role: "reference", bytes: 42 }] })],
    [plainRef.skill_id, entryOf(plainRef, {})],
  ]);

  const captured: Array<{ prompts: readonly string[]; materials: readonly string[]; texts: readonly string[] }> = [];
  const capabilities = emptyCapabilityMatrix();
  capabilities.skills = "supported";
  const adapter: AgentRuntimeAdapter = {
    descriptor: {
      runtime_id: "gateway-probe",
      display_name: "Gateway Probe",
      provider_version: "1.0.0",
      capabilities,
      supports_action_tools: true,
    },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    createSession: () => { throw new Error("unused"); },
    read: () => { throw new Error("unused"); },
    observe: () => { throw new Error("unused"); },
    control: () => { throw new Error("unused"); },
    readCommandOutput: () => { throw new Error("unused"); },
    async readSession(session) {
      return {
        session,
        owner: { project_id: "project-a", plugin_id: ASSISTANT_PLUGIN_ID, install_id: "install-1", actor_id: "tester" },
        title: "gateway",
        runs: [],
        latest_run: null,
      };
    },
    async start(request: AgentStartRequest): Promise<AgentRunHandle> {
      captured.push({
        prompts: (request.role?.prompts ?? []).map(prompt => prompt.prompt_id),
        materials: (request.text_materials ?? []).map(material => material.material_id),
        texts: (request.text_materials ?? []).map(material => material.text),
      });
      return {
        ref: { run_id: `run-${captured.length}`, session_id: request.session.session_id },
        frozen: {
          role_id: request.role_id,
          execution: "operate",
          model_id: "fixture",
          prompts: [],
          skills: (request.role?.skills ?? []).map(({ body: _body, ...skill }) => skill),
          mcp_tools: [],
          host_tools: [...(request.role?.host_tools ?? [])],
          text_materials: [],
          budget: null,
          ...(request.role?.action_gateway ? { action_gateway: true as const } : {}),
          ...(request.role?.character ? { character: request.role.character } : {}),
        },
      };
    },
  };

  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
  host.register(adapter);
  const manifest: AgentManifest = {
    roles: [
      { role_id: "role-connector", name: "Connector Role", execution: "operate", host_tools: ["ask-user"], skills: [connectorRef] },
      { role_id: "char-role", name: "Character Role", execution: "operate", host_tools: ["ask-user"] },
      { role_id: "role-plain", name: "Plain Role", execution: "operate", host_tools: ["ask-user"], skills: [plainRef] },
    ],
  };
  const characterSnapshot: AgentFrozenCharacter = {
    ref: { kind: "personal", character_id: "char-resources" },
    character_id: "char-resources",
    project_id: null,
    owner_actor_id: "tester",
    saved_at: "2026-12-15T00:00:00.000Z",
    title: "Resource Character",
    instructions: "Follow the guide.",
    host_tools: null,
    skills: [resourceRef],
  };
  const authority: AgentStartAuthority = {
    manifest,
    authorizedDirectories: [],
    roleSkills: async (_consumer, refs) => refs.flatMap(ref => {
      const found = catalogEntries.get(ref.skill_id);
      return found ? [found] : [];
    }),
    actions: async () => ({ discover: async () => [], invoke: async () => ({}) }),
    resolveCharacter: () => characterSnapshot,
    readCharacter: () => characterSnapshot,
  };
  const baseRequest = (role_id: string, extra: Partial<Pick<AgentStartRequest, "character" | "auto_skills">> = {}): AgentStartRequest => ({
    session: { session_id: "session-gw", runtime_id: "gateway-probe" },
    project_id: "project-a",
    plugin_id: ASSISTANT_PLUGIN_ID,
    install_id: "install-1",
    actor_id: "tester",
    action_gateway: true,
    role_id,
    task: "run",
    ...extra,
  });

  // 1) Role-assembled manual skill with connector_categories -> injects SKILL_BINDINGS.
  await host.start("gateway-probe", baseRequest("role-connector"), authority);
  assert.ok(captured.at(-1)?.prompts.includes(SKILL_BINDINGS.prompt_id));
  assert.ok(captured.at(-1)?.materials.includes("role-skills"));

  // 2) Character-assembled manual skill with resources -> injects SKILL_BINDINGS.
  await host.start("gateway-probe", baseRequest("char-role", { character: { kind: "personal", character_id: "char-resources" } }), authority);
  assert.ok(captured.at(-1)?.prompts.includes(SKILL_BINDINGS.prompt_id));
  assert.ok(captured.at(-1)?.materials.includes("role-skills"));

  // 3) Plain manual skill with neither connector_categories nor resources -> does not inject SKILL_BINDINGS.
  await host.start("gateway-probe", baseRequest("role-plain"), authority);
  assert.equal(captured.at(-1)?.prompts.includes(SKILL_BINDINGS.prompt_id), false);
  assert.ok(captured.at(-1)?.materials.includes("role-skills"));

  // SDIR-07: the host's scene extends this role with a connector. A duplicate stays a single choice.
  let effective: readonly SkillRef[] = [];
  await host.start("gateway-probe", baseRequest("role-plain"), {
    ...authority, sceneSkills: [plainRef, connectorRef],
    roleSkills: (consumer, refs) => { effective = refs; return authority.roleSkills!(consumer, refs); },
  });
  assert.deepEqual(effective, [plainRef, connectorRef]);
  assert.ok(captured.at(-1)?.prompts.includes(SKILL_BINDINGS.prompt_id));

  // 4) auto_skills: false omits roleSkills, so SKILL_BINDINGS is not injected either.
  await host.start("gateway-probe", baseRequest("role-connector", { auto_skills: false }), { ...authority, sceneSkills: [connectorRef] });
  assert.equal(captured.at(-1)?.prompts.includes(SKILL_BINDINGS.prompt_id), false);
  assert.equal(captured.at(-1)?.materials.includes("role-skills"), false);

  // 5) One chosen for this round alone brings its instruction with its own material: the system part is as in any other round.
  const entry = catalogEntries.get(resourceRef.skill_id)!, chosen = { ...authority, skillCatalog: { named: [entry.ref], consumer: "assistant", list: async () => [entry],
    readBodies: async () => [{ ref: entry.ref, ok: true as const, name: entry.name, body: "Follow the guide." }] } };
  await host.start("gateway-probe", { ...baseRequest("role-plain"), skills: [entry.ref] }, chosen);
  assert.equal(captured.at(-1)?.prompts.includes(SKILL_BINDINGS.prompt_id), false);
  assert.ok(captured.at(-1)?.texts.some(text => text.startsWith(SKILL_BINDINGS.body) && text.includes("references/guide.md")));
});

test("P2-06: concurrent installations of the same plugin resolve PromptDeclaration.skills strictly from their own declared methods", { timeout: 60_000 }, async () => {
  await withHome(async home => {
    const pluginId = "d1d1d1d1-1111-4222-8333-944444444444";
    const otherId = "e2e2e2e2-1111-4222-8333-944444444444";
    const skillRef = (skill_id: string, id = pluginId): SkillRef => ({ source: { kind: "plugin", plugin_id: id }, skill_id });
    const methodDef = (skill_id: string, body: string): PluginMethodDefinition => ({
      skill_id,
      name: skill_id,
      summary: `Summary of ${skill_id}`,
      description: `When to use ${skill_id}`,
      applies_to: "assistant",
      tools: [],
      body,
    });
    const buildPlugin = (label: string, methods: readonly PluginMethodDefinition[], prompts: readonly PromptDefinition[]) => {
      const shape = {
        scope: "project" as const,
        audiences: ["user" as const],
        subject_kinds: [],
        kind: "operation" as const,
        effect: "local_write" as const,
        input_schema: { type: "object" } as const,
        output_schema: { type: "string" } as const,
      };
      const actionOf = (id: string): ActionDefinition<Record<string, never>, string> => ({
        capability_id: `${pluginId}.${id}`,
        operation: "command",
        action: { ...shape, title: id, description: id, permissions: ["model:invoke"], scheduling: "concurrent" },
      });
      const runShared = actionOf("shared");
      const runV1Only = actionOf("v1only");
      const runPlatform = actionOf("platform");
      const runOther = actionOf("other");
      const manifest: PluginManifest = {
        plugin_uuid: pluginId,
        name: `Dual ${label}`,
        summary: `Revision ${label}`,
        publisher: { publisher_id: "molis" },
        entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
        permissions: [{ permission: "model:invoke", reason: "Run model instructions" }],
        capabilities: { provides: [] },
        artifacts: { produces: [], consumes: [] },
        ui: { contributions: [] },
        actions: [runShared, runV1Only, runPlatform, runOther],
        prompts: declarationsOf(prompts),
        methods: methods.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools] })),
      };
      const definition: PluginDefinition = {
        manifest,
        prompt_bodies: bodiesOf(prompts),
        methods,
        async start(context) {
          const callPrompt = (promptId: string) => async () => {
            const model = context.services?.model;
            if (!model) throw new Error("missing services.model");
            return JSON.stringify(await model.complete(promptCall({ prompt_id: promptId }, "input")));
          };
          return {
            views: [],
            actions: [
              { ...runShared, handle: callPrompt("follow-shared") },
              { ...runV1Only, handle: callPrompt("follow-v1-only") },
              { ...runPlatform, handle: callPrompt("follow-platform") },
              { ...runOther, handle: callPrompt("follow-other") },
            ],
          };
        },
      };
      return { definition, prompts, methods, runShared, runV1Only, runPlatform, runOther };
    };

    const sharedPrompts = (): PromptDefinition[] => [
      instructionPrompt("follow-shared", "Use the shared method.", { skills: [skillRef("shared-method")] }),
      instructionPrompt("follow-v1-only", "Use the v1-only method.", { skills: [skillRef("v1-only")] }),
      instructionPrompt("follow-platform", "Use the platform method.", { skills: [skillRef("project-materials", ASSISTANT_PLUGIN_ID)] }),
      instructionPrompt("follow-other", "Use another plugin's method.", { skills: [skillRef("secret", otherId)] }),
    ];
    const v1 = buildPlugin("v1", [
      methodDef("shared-method", "---\nname: shared\n---\n\nV1 shared method body."),
      methodDef("v1-only", "V1 exclusive method body."),
    ], sharedPrompts());
    const v2 = buildPlugin("v2", [
      methodDef("shared-method", "---\nname: shared\n---\n\nV2 shared method body."),
    ], sharedPrompts());

    // Register another plugin's method too, so cross-plugin isolation stays covered alongside same-plugin isolation.
    homeAgentDefinitions(home).register({
      owner_id: otherId,
      source: { kind: "plugin", plugin_id: otherId, title: "Other", state: "enabled" },
      roles: [],
      prompts: [],
      methods: [{ skill_id: "secret", name: "Secret", summary: "Other plugin", tools: [], body: "Other plugin secret." }],
    });

    const recordedSystems: string[] = [];
    const completeText: HostCompleteText = async (_prompt, options: HostTextRequestOptions = {}) => {
      await options.beforeDispatch?.();
      recordedSystems.push(options.system ?? "");
      return "ok";
    };
    const mountPlatform = () => {
      const file = join(mkdtempSync(join(home, "board-")), "board.db");
      seedDemoBoard(file);
      const store = new LocalProjectDatabase(file);
      const actions = pluginActions(store, DEMO_PROJECT_ID);
      const platform = createPluginPlatform({
        actions,
        project_id: DEMO_PROJECT_ID,
        actor_id: "tester",
        db: store.db,
        journal: store,
        artifacts: new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
        processItems: new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }),
        ui: new UiHost(),
        privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
        home: testPluginPlatformHome(home, () => completeText),
      });
      const caller: ActionCallContext = {
        actor_id: "tester",
        project_id: DEMO_PROJECT_ID,
        audience: "user",
        principal: { kind: "human", entry: "workbench" },
        permissions: ["model:invoke"],
      };
      const invoke = (def: ActionDefinition<Record<string, never>, string>) => actions.client.invoke(caller, def, {});
      return { store, platform, invoke };
    };

    const first = mountPlatform();
    const second = mountPlatform();
    try {
      // Start v2 first, then v1 second so the global owner aggregate holds v1 (including `v1-only`).
      await second.platform.start([{ definition: v2.definition, grants: ["model:invoke"] }]);
      await first.platform.start([{ definition: v1.definition, grants: ["model:invoke"] }]);

      // Direct preparePrompt isolation with declared + declared_methods.
      const v1Prepared = preparePrompt(home, {
        owner_id: pluginId, prompt_id: "follow-shared", data: "", locale: "en",
        declared: v1.prompts, declared_methods: v1.methods,
      });
      const v2Prepared = preparePrompt(home, {
        owner_id: pluginId, prompt_id: "follow-shared", data: "", locale: "en",
        declared: v2.prompts, declared_methods: v2.methods,
      });
      assert.ok(v1Prepared.system.includes("V1 shared method body.") && !v1Prepared.system.includes("V2 shared method body."));
      assert.ok(v2Prepared.system.includes("V2 shared method body.") && !v2Prepared.system.includes("V1 shared method body."));
      assert.throws(() => preparePrompt(home, {
        owner_id: pluginId, prompt_id: "follow-v1-only", data: "", locale: "en",
        declared: v2.prompts, declared_methods: v2.methods,
      }), (error: { details?: { reason?: string } }) => error.details?.reason === "not_current");

      // End-to-end services.model.complete isolation across concurrent installations.
      await first.invoke(v1.runShared);
      assert.ok(recordedSystems.at(-1)?.includes("V1 shared method body.") && !recordedSystems.at(-1)?.includes("V2 shared method body."));

      await second.invoke(v2.runShared);
      assert.ok(recordedSystems.at(-1)?.includes("V2 shared method body.") && !recordedSystems.at(-1)?.includes("V1 shared method body."));

      // v2 does not declare `v1-only`, so it must be refused even though v1 registered it globally.
      await assert.rejects(second.invoke(v2.runV1Only), (error: { details?: { reason?: string } }) => error.details?.reason === "not_current");
      // v1 does declare `v1-only`, so v1 succeeds.
      await first.invoke(v1.runV1Only);
      assert.ok(recordedSystems.at(-1)?.includes("V1 exclusive method body."));

      // Platform Skill stays accessible to v2 even with installation-scoped declared_methods.
      await second.invoke(v2.runPlatform);
      assert.ok((recordedSystems.at(-1)?.length ?? 0) > "Use the platform method.".length);

      // Another plugin's Skill remains refused as not_named even with installation-scoped declared_methods.
      await assert.rejects(second.invoke(v2.runOther), (error: { details?: { reason?: string } }) => error.details?.reason === "not_named");
    } finally {
      first.store.close();
      second.store.close();
    }
  });
});
