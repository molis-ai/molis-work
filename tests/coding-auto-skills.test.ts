import { MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { declaredPrompts, agentPrompt, instructionPrompt, allowedEditor } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { replyLanguage } from "../apps/local-host/dist/reply-language.js";
import { homeAgentDefinitions, molisWorkHostProjectReference, pluginInstallActions, PLUGIN_INSTALL_PERMISSIONS, SkillCatalog, type CatalogSkill } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext, ActionSkillRound, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { AGENT_TEXT_MATERIAL_CHARS, agentTextMaterialContent, type AgentRunHandle, type AgentRuntimeAdapter, type AgentStartRequest, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { contentBundle } from "./fixtures/content-package.js";
import { packageAuthor } from "./fixtures/code-package.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
// SKP-10 (specs/skill-packs/spec.md §7, specs/capability-pack/contract-design.md §2.3/§3.1): a Coding round lists the Skills set to 「自动」 that
// apply to Coding, the model reads one through that round's own `skills.body.read@1` tool — where the Host writes `skill_round` — and an
// unnamed `manual` Skill stays `not_named`. SKP-03: a plugin that is no round lists only directory metadata, never a body.

const AUTO_SKILLS = "coding.auto-skill-catalog";

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const action = (value: { capability_id: string }) => ({ capability_id: value.capability_id });
const READ_LABEL = `[${SKILLS_PROVIDER_ID} / ${skillCatalogActions.readBodies.capability_id}]`;

/** One Skill of the catalog as the projection builds it; only what a list/read test needs. */
const catalogSkill = (id: string, appliesTo: "assistant" | "coding" | "both", body: string): CatalogSkill => ({
  ref: { source: { kind: "plugin", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" }, install_id: "notes-install", skill_id: id },
  declaration: { skill_id: id, name: id, summary: `${id} summary`, description: `${id} description`, applies_to: appliesTo, tools: [] },
  body, pack: { plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", title: "Notes", publisher_label: "Example", scope: "project" },
  availability: { available: true }, assertCurrent: () => undefined });

test("SKP-03 SKP-10: a plugin that is no round lists the class it asks for; bodies still need the Host's frozen round", async () => {
  const home = await mkdtemp(join(tmpdir(), "coding-auto-catalog-"));
  try {
    const definitions = homeAgentDefinitions(home);
    const codingAuto = catalogSkill("coding-auto", "coding", "coding auto body"), bothAuto = catalogSkill("both-auto", "both", "both auto body");
    const codingManual = catalogSkill("coding-manual", "coding", "coding manual body"), assistantAuto = catalogSkill("assistant-auto", "assistant", "assistant auto body");
    const offCoding = catalogSkill("off-coding", "coding", "off body");
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([codingAuto, bothAuto, codingManual, assistantAuto, offCoding]),
      resource: () => new Uint8Array() });
    for (const skill of [codingAuto, bothAuto, assistantAuto]) definitions.skills.set("project-a", "notes-install", skill.ref.skill_id, "auto", "person");
    definitions.skills.set("project-a", "notes-install", "coding-manual", "manual", "person");
    const plugin: ActionCallContext = { actor_id: `plugin:${builtinPluginUuid("coding")}`, project_id: "project-a", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [SKILLS_READ_PERMISSION] };
    const ids = (skills: readonly SkillCatalogEntry[]) => skills.map(skill => skill.ref.skill_id);

    // The page's own menu read: the class it asked for, including coding-only Skills (before SKP-03 the second filter dropped them).
    assert.deepEqual(ids((await catalog.list(plugin, { applies_to: "coding", states: ["auto", "manual"] })).skills), ["coding-auto", "both-auto", "coding-manual"]);
    // Without a class named it keeps the round's rule: a plugin that is no round sees "both" only.
    assert.deepEqual(ids((await catalog.list(plugin, {})).skills), ["both-auto"]);
    // Directory metadata alone: a body read without the Host's round is still refused for the round's reason.
    assert.deepEqual((await catalog.readBodies(plugin, [codingAuto.ref])).results.map(row => row.ok ? "ok" : row.reason), ["not_applicable"]);

    // The Host's round carries the consumer and the frozen named list; only these make a body readable.
    const round: ActionCallContext = { ...plugin, skill_round: { consumer: "coding", named: [] } };
    assert.deepEqual(ids((await catalog.list(round, { applies_to: "coding", states: ["auto"] })).skills), ["coding-auto", "both-auto"]);
    const read = async (caller: ActionCallContext, refs: readonly SkillSelection[]) => (await catalog.readBodies(caller, refs)).results.map(row => row.ok ? "ok" : row.reason);
    assert.deepEqual(await read(round, [codingAuto.ref, codingManual.ref]), ["ok", "not_named"], "an automatic Skill reads; an unnamed manual one does not");
    assert.deepEqual(await read({ ...plugin, skill_round: { consumer: "coding", named: [codingManual.ref] } }, [codingManual.ref]), ["ok"], "named manual Skill opens in its round");
    // What the list showed is no grant: the assistant-only Skill still does not apply to a Coding round.
    assert.deepEqual(await read(round, [assistantAuto.ref, offCoding.ref]), ["not_applicable", "off"]);
  } finally { await rm(home, { recursive: true, force: true }); }
});

const DIRECTORY = "/Users/tester/code/project";
const manifest: AgentManifest = { directory_input_port: "project", roles: [{ role_id: "reader", name: "Reader", host_tools: ["read-file"] }] };
const skillRef = (id: string): SkillSelection => ({ source: { kind: "plugin", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" },
  install_id: "notes-install", skill_id: id });
const view = (_ref: SkillSelection): ActionView => ({ capability_id: "skills.body.read", operation: "query",
  provider: { provider_id: "system.skills", title: "技能", kind: "system" }, availability: { available: true },
  action: { title: "读取技能正文", description: "按精确引用读技能正文", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [SKILLS_READ_PERMISSION], subject_kinds: [], input_schema: { type: "object" } } });
const entry = (ref: SkillSelection): SkillCatalogEntry => ({ ref, name: ref.skill_id, description: "d", applies_to: "coding", user_invocable: true, tools: [], resources: [],
  connector_categories: [], runs_scripts: false, excerpt: "", state: "auto", settings_revision: 1,
  pack: { plugin_id: ref.source.plugin_id, title: "Notes", publisher_label: "Example", scope: "project" }, availability: { available: true } });

test("SKP-10: the round hands its consumer and frozen named list to the action client its tool calls go through", async () => {
  const seen: Array<ActionSkillRound | undefined> = [];
  const named = skillRef("coding-auto"), viewUnderTest = view(named);
  const capabilities = emptyCapabilityMatrix(); capabilities.skills = "supported";
  const adapter: AgentRuntimeAdapter = {
    descriptor: { runtime_id: "probe", display_name: "probe", provider_version: "1.0.0", capabilities, supports_action_tools: true },
    async health() { return { ok: true, status: "ready", message: "就绪" }; },
    createSession: () => { throw new Error("not used"); }, read: () => { throw new Error("not used"); }, observe: () => { throw new Error("not used"); },
    control: () => { throw new Error("not used"); }, readCommandOutput: () => { throw new Error("not used"); },
    async readSession(session) { return { session, owner: { project_id: "project", plugin_id: CODING, install_id: "install-1", actor_id: "tester" }, title: "读", runs: [], latest_run: null }; },
    async start(request: AgentStartRequest): Promise<AgentRunHandle> {
      return { ref: { run_id: "run-1", session_id: request.session.session_id }, frozen: { role_id: "reader", execution: "read-only", model_id: "m",
        prompts: [], skills: (request.role?.skills ?? []).map(({ body: _body, ...skill }) => skill), mcp_tools: [], host_tools: [...(request.role?.host_tools ?? [])],
        text_materials: [], budget: null, directory: { canonical_path: DIRECTORY, realpath_verified: true },
        ...(request.action_tools?.length ? { action_tools: [...request.action_tools] } : {}) } };
    },
  };
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const authority: AgentStartAuthority = { manifest, authorizedDirectories: [DIRECTORY],
    // Coding's declared scene, as the Host's composition passes it (`skillConsumerOf`, BL-b44-coding-scene-enum).
    skillCatalog: { consumer: "coding", named: [named], list: async (_consumer, refs) => refs.map(entry), readBodies: async (_consumer, refs) => refs.map(ref => ({ ref, ok: true as const, name: ref.skill_id, body: "做法" })) },
    actions: async (_runtime, _validate, _session, skillRound) => { seen.push(skillRound); return { discover: async () => [viewUnderTest], invoke: async () => ({ results: [] }) }; } };
  const request: AgentStartRequest = { session: { session_id: "session-1", runtime_id: "probe" }, project_id: "project", plugin_id: CODING, install_id: "install-1",
    actor_id: "tester", task: "读一下", role_id: "reader", directory: { canonical_path: DIRECTORY, realpath_verified: true }, skills: [named],
    action_tools: [{ capability_id: "skills.body.read", provider_id: "system.skills" }] };
  await host.start("probe", request, authority);
  const round = seen[0]?.round;
  assert.match(round ?? "", /^[0-9a-f-]{36}$/u, "SKL-02: the round carries its own number, which the catalog counts its automatic picks under");
  assert.deepEqual(seen, [{ consumer: "coding", named: [named], round }], "a workspace role's round is Coding's, with its frozen named list, its number and nothing else");
  seen.length = 0;
  await host.start("probe", { ...request, auto_skills: false }, authority);
  assert.equal((seen[0] as ActionSkillRound | undefined)?.auto, false, "SKL-11: 「这次不用技能」 reaches the catalog as the round's own word");
  assert.notEqual(seen[0]?.round, round, "each round has its own number");
});

/** Tools offered to the model on a round. The fixture answers background title drafts separately. */
const roundTools = (request: unknown): Array<{ name: string; description: string }> => ((request as { tools?: Array<{ name: string; description: string }> }).tools) ?? [];

async function skillMenu(t: TestContext) {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"));
  const projectId = f.project.project_id;
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
    user_action: { source: "management", conversation_ref: "coding-auto-skills", message_ref: "confirm" },
    permissions: ["artifact:read", "artifact:write", "storage:private", ...PLUGIN_INSTALL_PERMISSIONS, ...SKILLS_PERMISSIONS] };
  const preview = await client.invoke(person, action(pluginInstallActions.preview), { bundle: contentBundle(packageAuthor(), { skills: [
    { id: "auto-coding", name: "自动纪要", applies_to: "coding", body: "# 会议纪要自动\n\n先读模板，再整理。" },
    { id: "manual-coding", name: "手动纪要", applies_to: "coding", body: "# 会议纪要手动\n\n只按点名使用。" },
    { id: "auto-both", name: "通用纪要", applies_to: "both", body: "# 通用自动\n\n两边都能自己用。" },
    { id: "auto-assistant", name: "助理纪要", applies_to: "assistant", body: "# 助理自动\n\n只给助理。" },
    { id: "off-coding", name: "关着的纪要", applies_to: "coding", body: "# 关着的\n\n不该出现。" },
  ] }) }) as { preview_id: string };
  await client.invoke(person, action(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const listed = await client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
  const refOf = (id: string) => { const found = listed.skills.find(row => row.ref.skill_id === id); assert.ok(found, `${id} is listed`); return found.ref; };
  const codingAuto = refOf("auto-coding"), codingManual = refOf("manual-coding"), bothAuto = refOf("auto-both");
  const setState = (ref: SkillSelection, state: "auto" | "manual" | "off") => client.invoke(person, action(skillCatalogActions.setState),
    { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state });
  await setState(codingAuto, "auto"); await setState(bothAuto, "auto");
  await setState(codingManual, "manual"); await setState(refOf("auto-assistant"), "auto"); // off-coding stays off.

  const startRound = async (task: string, locale?: "en" | "zh" | "ja", skills: SkillSelection[] = []) => {
    const session = await f.call<{ session: { session_id: string } }>(projectId, `/api/plugins/${CODING}/sessions`, { title: task });
    assert.equal(session.status, 200, JSON.stringify(session.body));
    const started = await f.call<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(projectId,
      `/api/plugins/${CODING}/sessions/${session.body.session.session_id}/runs`,
      { task, skills, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" }, locale);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const run = await f.ended(started.body.run.ref);
    assert.equal(run.phase, "completed", run.stop_reason);
    assert.equal(run.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "好的。");
    return run;
  };
  const mark = () => f.requests.length;
  const roundRequests = (from: number) => f.requests.slice(from).filter(request => roundTools(request).length);

  const prompt = codingPrompts.find(item => item.prompt_id === AUTO_SKILLS);
  assert.ok(prompt && "key" in prompt.title);
  const dict = JSON.parse(await readFile(new URL("../plugins/native/coding/locales/en.json", import.meta.url), "utf8"));
  const title = dict.messages[prompt.title.key];
  assert.ok(title);
  const definitions = homeAgentDefinitions(f.home), autoKey = `${CODING}/${AUTO_SKILLS}`;
  const task = "整理这次会议纪要";
  const override = "任意开头はタイトルではない\n\nKeep the author's wording.  最後の行";
  return { f, projectId, codingAuto, codingManual, bothAuto, setState, startRound, mark, roundRequests,
    prompt, dict, title, definitions, autoKey, task, override };
}

test("SKP-10: changing language or editing the catalog instructions preserves the title, scope and tools", { timeout: 120_000 }, async t => {
  const { f, codingAuto, startRound, mark, roundRequests, prompt, title, definitions, autoKey, task, override } = await skillMenu(t);
  // Allow both Skill readers but no project catalog, which would contribute its own material notice.
  const characters = openCharacters(f.home, "web-user");
  try {
    const role = characters.service.create({ title: "Skill reader", instructions: "Use the meeting notes.", host_tools: null,
      action_tools: [skillCatalogActions.readBodies, skillCatalogActions.readResource].map(tool => ({ capability_id: tool.capability_id, provider_id: SKILLS_PROVIDER_ID })) });
    characters.service.roles.setDefault(null, { layer: "personal", selection: { kind: "personal", character_id: role.character_id } });
  } finally { characters.close(); }
  let baseline: unknown;
  for (const locale of ["zh", "en", "ja"] as const) {
    if (locale === "zh") {
      const before = mark();
      const first = await startRound(task, locale);
      const messages = JSON.stringify(roundRequests(before)[0]!.messages);
      assert.ok(messages.includes(prompt.body.split("\n")[0]!));
      assert.equal(first.frozen.text_materials.find(m => m.material_id === "coding-auto-skills")?.title, title);
      assert.equal(definitions.prompts.view(autoKey).last_used?.user_revision, null);
      definitions.prompts.save(autoKey, override, allowedEditor("web-user"));
    }
    const from = mark();
    const run = await startRound(task, locale);
    assert.equal(run.frozen.text_materials.find(m => m.material_id === "coding-auto-skills")?.title, title);
    assert.ok(run.frozen.action_tools?.some(tool => tool.capability_id === skillCatalogActions.readBodies.capability_id && tool.provider_id === SKILLS_PROVIDER_ID));
    const requests = roundRequests(from);
    assert.equal(requests.length, 1);
    const wire = requests[0]!, messages = JSON.stringify(wire.messages);
    const system = Array.isArray(wire.system) ? wire.system.map(block => block.text).join("\n") : wire.system ?? "";
    const tail = replyLanguageLine(replyLanguage(locale).name);
    assert.ok(system.endsWith(tail), locale);
    assert.equal(system.split(tail).length, 2);
    for (const id of ["coding-base", "coding-reader"]) {
      const body = codingPrompts.find(p => p.prompt_id === id)!.body;
      assert.equal(system.split(body).length, 2, `${id} is used once in ${locale}`);
    }
    assert.ok(messages.includes(title) && messages.includes(codingAuto.install_id));
    assert.equal(messages.split(MATERIALS_NOTICE.body).length, 2, "only the automatic directory contributes a notice");
    assert.ok(!run.frozen.text_materials.some(item => item.material_id === "knowledge-catalog"));
    const autoUse = definitions.prompts.uses(autoKey)[0]!;
    const noticeUses = definitions.prompts.uses(MATERIALS_NOTICE.owner_id + "/" + MATERIALS_NOTICE.prompt_id);
    assert.equal(autoUse.caller, "agent:" + CODING);
    assert.deepEqual(noticeUses.filter(use => use.call_id === autoUse.call_id).map(use => use.caller), [autoUse.caller]);
    assert.ok(override.split("\n\n").every(line => messages.includes(line)));
    assert.ok(!system.includes(override.split("\n")[0]!));
    assert.ok(messages.includes("自动纪要") && messages.includes("通用纪要"));
    assert.ok(!messages.includes("手动纪要") && !messages.includes("助理纪要") && !messages.includes("关着的纪要"));
    const tools = roundTools(wire);
    assert.ok(tools.some(tool => tool.description.includes(READ_LABEL)));
    assert.ok(!tools.some(tool => tool.description.includes(`[${SKILLS_PROVIDER_ID} / ${skillCatalogActions.readResource.capability_id}]`)),
      "an automatic skill without any files needs no file reader");
    const signature = { actions: run.frozen.action_tools, host: run.frozen.host_tools, tools: tools.map(({ name, description }) => ({ name, description })) };
    baseline ??= signature;
    assert.deepEqual(signature, baseline, "the locale does not change grants or tool declarations");
    assert.equal(definitions.prompts.view(autoKey).last_used?.user_revision, 1);
  }
});

test("SKP-10: a selected method and skill are available directly, while turning off automatic skills removes the directory and tool", { timeout: 120_000 }, async t => {
  const { f, projectId, codingAuto, codingManual, bothAuto, setState, startRound, mark, roundRequests,
    prompt, dict, definitions, autoKey, task, override } = await skillMenu(t);
  // Pick an own method and an automatic skill from the actual menu. The manual skill of a different
  // plugin can only be named by the Assistant. Selecting a method never confers that authority.
  const state = await f.call<{ skills: Array<{ ref: SkillSelection; name: string; assistant_only: boolean }> }>(
    projectId, `/api/plugins/${CODING}/state`, undefined, "ja");
  assert.equal(state.status, 200);
  const own = state.body.skills.find(skill => skill.ref.skill_id === "coding-review-change")!;
  const ja = JSON.parse(await readFile(new URL("../plugins/native/coding/locales/ja.json", import.meta.url), "utf8"));
  assert.equal(own.name, ja.messages["coding.skill.coding-review-change.name"]);
  assert.equal(state.body.skills.find(skill => skill.ref.skill_id === codingManual.skill_id)?.assistant_only, true);
  definitions.prompts.save(autoKey, override, allowedEditor("web-user"));
  definitions.prompts.reset(autoKey, allowedEditor("web-user"));
  const namedAt = mark();
  const named = await startRound(task, "ja", [own.ref, codingAuto]);
  const method = named.frozen.skills.find(skill => skill.ref.skill_id === own.ref.skill_id);
  assert.equal(method?.origin, "own");
  assert.equal(method?.name, dict.messages["coding.skill.coding-review-change.name"]);
  assert.ok(named.frozen.skills.some(skill => skill.ref.skill_id === codingAuto.skill_id));
  const selected = JSON.stringify(roundRequests(namedAt)[0]);
  assert.ok(!selected.includes("只按点名使用。") && selected.includes("先读模板，再整理。"));
  assert.ok(selected.includes(prompt.body.split("\n")[0]!));
  assert.ok(!selected.includes(override.split("\n")[0]!));
  assert.equal(definitions.prompts.view(autoKey).last_used?.user_revision, null);

  for (const ref of [codingAuto, bothAuto]) await setState(ref, "off");
  const plain = await startRound("普通一轮");
  assert.ok(!plain.frozen.text_materials.some(item => item.material_id === "coding-auto-skills"), "no automatic Skills, no material");
  assert.equal(plain.frozen.action_tools?.some(tool => tool.capability_id === skillCatalogActions.readBodies.capability_id) ?? false,
    plain.frozen.text_materials.some(item => item.material_id === "role-skills"), "a Skill read tool is left only for the role's own Skills");
});

test("SKP-10: the model reads an automatic Skill through the round's own tool; an unnamed manual Skill is refused", { timeout: 120_000 }, async t => {
  const seen: { tool?: string } = {};
  let autoRef: SkillSelection | undefined, manualRef: SkillSelection | undefined;
  // The provider answers the round's first request with a tool_use for the round's own Skill read tool, then the tool result goes back to it.
  const f = await codingProductHost(t, request => {
    const body: typeof request & { tools?: Array<{ name: string; description?: string }> } = request;
    const hasToolResult = JSON.stringify(body.messages ?? "").includes("tool_result");
    const read = (body.tools ?? []).find(tool => (tool.description ?? "").includes(READ_LABEL));
    if (!hasToolResult && read && autoRef && manualRef) {
      seen.tool = read.name;
      return cogniaScriptedResponse({ name: read.name, input: { refs: [autoRef, manualRef] } }, "好的。");
    }
    return cogniaModelResponse("好的。");
  });
  const projectId = f.project.project_id;
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
    user_action: { source: "management", conversation_ref: "coding-auto-read", message_ref: "confirm" },
    permissions: ["artifact:read", "artifact:write", "storage:private", ...PLUGIN_INSTALL_PERMISSIONS, ...SKILLS_PERMISSIONS] };
  const preview = await client.invoke(person, action(pluginInstallActions.preview), { bundle: contentBundle(packageAuthor(), { skills: [
    { id: "auto-coding-read", name: "自动读取", applies_to: "coding", body: "# 自动读取\n\n先读模板，再整理。" },
    { id: "manual-coding-read", name: "手动读取", applies_to: "coding", body: "# 手动读取\n\n只按点名使用。" },
  ] }) }) as { preview_id: string };
  await client.invoke(person, action(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const listed = await client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
  const refOf = (id: string) => { const found = listed.skills.find(row => row.ref.skill_id === id); assert.ok(found, `${id} is listed`); return found.ref; };
  autoRef = refOf("auto-coding-read"); manualRef = refOf("manual-coding-read");
  await client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: autoRef.install_id, skill_id: autoRef.skill_id, state: "auto" });
  await client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: manualRef.install_id, skill_id: manualRef.skill_id, state: "manual" });
  const session = await f.call<{ session: { session_id: string } }>(projectId, `/api/plugins/${CODING}/sessions`, {});
  assert.equal(session.status, 200, JSON.stringify(session.body));
  const started = await f.call<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(projectId,
    `/api/plugins/${CODING}/sessions/${session.body.session.session_id}/runs`,
    { task: "按自动技能整理这次会议纪要", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await f.ended(started.body.run.ref);
  assert.ok(seen.tool, "the model was offered and used the round's Skill read tool");
  const withResult = f.requests.find(request => JSON.stringify(request.messages).includes("tool_result"));
  assert.ok(withResult, "the tool result came back to the model in the same round");
  const results = JSON.stringify(withResult!.messages);
  assert.match(results, /先读模板/, "the automatic Skill body was read through the round's tool");
  assert.match(results, /not_named/, "the unnamed manual Skill was refused, as in the Host's round");
});

test("AgentHost.start sends the person's instruction_prompt_id override and the material whole, in whole-character parts past one material, and refuses a missing instruction resolver", async () => {
  const receivedMaterials: AgentTextMaterial[][] = [];
  const capabilities = emptyCapabilityMatrix();
  const fakeAdapter: AgentRuntimeAdapter = {
    descriptor: { runtime_id: "fake", display_name: "Fake", provider_version: "1.0.0", capabilities, supports_action_tools: true },
    async health() { return { ok: true, status: "ready", message: "就绪" }; },
    createSession: () => { throw new Error("unused"); },
    read: () => { throw new Error("unused"); },
    observe: () => { throw new Error("unused"); },
    control: () => { throw new Error("unused"); },
    readCommandOutput: () => { throw new Error("unused"); },
    async readSession(session) { return { session, owner: { project_id: "project", plugin_id: CODING, install_id: "install-1", actor_id: "tester" }, title: "读", runs: [], latest_run: null }; },
    async start(request, execution): Promise<AgentRunHandle> {
      const fence = await execution!.beforeDispatch!();
      fence?.();
      receivedMaterials.push(structuredClone(request.text_materials ?? []));
      return { ref: { run_id: "run-1", session_id: request.session.session_id }, frozen: { role_id: "reader", execution: "read-only", model_id: "m",
        prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: DIRECTORY, realpath_verified: true } } };
    },
  };
  const authority: AgentStartAuthority = { manifest, authorizedDirectories: [DIRECTORY], prompts: [instructionPrompt(AUTO_SKILLS, "shipped"), agentPrompt("role-text", "a role's own prompt")] };
  const bigCatalog = JSON.stringify(Array.from({ length: 40 }, (_, i) => ({ name: `skill-${i}`, description: "D".repeat(420) })));
  const baseRequest: AgentStartRequest = {
    session: { session_id: "s1", runtime_id: "fake" },
    project_id: "project",
    plugin_id: CODING,
    install_id: "install-1",
    actor_id: "tester",
    role_id: "reader",
    directory: { canonical_path: DIRECTORY, realpath_verified: true },
    task: "hello",
    text_materials: [{ material_id: "coding-auto-skills", title: "Auto skills", text: bigCatalog, instruction_prompt_id: AUTO_SKILLS }],
  };

  // Without prompts.instruction resolver, instruction_prompt_id must fail closed rather than dropping safety instructions.
  const hostNoPrompts = new AgentHost({ permissions: testPermissionService() });
  hostNoPrompts.register(fakeAdapter);
  await assert.rejects(() => hostNoPrompts.start("fake", baseRequest, authority), { code: "agent.capability_unavailable" });

  let override = "", useRecorded = 0;
  const hostWithPrompts = new AgentHost({
    permissions: testPermissionService(), prompts: {
      inForce: (owner, id) => ({ body: override, use: { key: `${owner}/${id}`, hash: "h", user_revision: id === AUTO_SKILLS ? 1 : null } }),
      recordUse: use => { if (use.user_revision !== null) useRecorded++; },
    },
  });
  hostWithPrompts.register(fakeAdapter);
  const sent = async (body: string, text = bigCatalog) => {
    override = body;
    await hostWithPrompts.start("fake", { ...baseRequest, text_materials: [{ ...baseRequest.text_materials![0]!, text }] }, authority);
    return receivedMaterials.at(-1)!;
  };

  // A short multi-line override: one material, the material's own title, the person's first line kept in the text.
  const short = await sent("My heading\nRead only the skills you need.", "[]");
  assert.equal(short.length, 1);
  assert.equal(short[0]!.title, "Auto skills");
  assert.equal(short[0]!.text, "My heading\nRead only the skills you need.\n\n[]");

  // 60,000 characters of the person's own, with emoji and newlines, ahead of the whole catalog: nothing is cut or dropped.
  const long = "First line the person wrote\n" + Array.from({ length: 6_000 }, (_, i) => `${i % 7 === 0 ? "\n" : ""}规则🟢${i}；`).join("").padEnd(60_000, "🙂x");
  const parts = await sent(long);
  assert.ok(parts.length > 1, "it goes as several materials");
  assert.equal(parts.map(part => part.text).join(""), `${long}\n\n${bigCatalog}`, "the parts joined are the override and the catalog exactly");
  for (const part of parts) {
    assert.ok(agentTextMaterialContent(part).length <= AGENT_TEXT_MATERIAL_CHARS, "each part, with its header, is one material the runtime takes");
    assert.ok(part.text.isWellFormed(), "no part splits a character");
    assert.ok(part.title.startsWith("Auto skills"), "each part keeps the material's own title");
  }
  assert.equal(new Set(parts.map(part => part.material_id)).size, parts.length, "every part is its own material");
  assert.equal(useRecorded, 2, "one prompt use per accepted run");

  // A material names an instruction its own installation declares: not one it does not, nor a role's prompt.
  for (const instruction_prompt_id of ["coding.not-declared", "role-text"]) {
    await assert.rejects(hostWithPrompts.start("fake", { ...baseRequest, text_materials: [{ ...baseRequest.text_materials![0]!, instruction_prompt_id }] }, authority),
      { code: "prompts.not_found" });
  }
  assert.equal(useRecorded, 2, "a refused round records no use");
});
