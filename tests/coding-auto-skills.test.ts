import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { declaredPrompts, agentPrompt, instructionPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { homeAgentDefinitions, molisWorkHostProjectReference, pluginInstallActions, PLUGIN_INSTALL_PERMISSIONS, SkillCatalog, type CatalogSkill } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext, ActionSkillRound, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { AGENT_TEXT_MATERIAL_CHARS, agentTextMaterialContent, type AgentRunHandle, type AgentRunRef, type AgentRunView, type AgentRuntimeAdapter, type AgentStartRequest, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { contentBundle } from "./fixtures/content-package.js";
import { packageAuthor } from "./fixtures/code-package.js";

import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
// SKP-10 (specs/skill-packs/spec.md §7, specs/capability-pack/contract-design.md §2.3/§3.1): the platform lists the automatic Skills in the
// round's `methods` directory, each by a handle of that round; the model reads one through the gateway — where the Host writes `skill_round` —
// and an unnamed `manual` Skill stays `not_named`. SKP-03: who a Skill was written for only orders the list; one nobody chose about is automatic.

/** An instruction prompt the installation declares, for the Host's own handling of `instruction_prompt_id`. */
const CATALOG_PROMPT = "coding.fixture-catalog";

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const action = (value: { capability_id: string }) => ({ capability_id: value.capability_id });

/** One Skill of the catalog as the projection builds it; only what a list/read test needs. */
const catalogSkill = (id: string, appliesTo: "assistant" | "coding" | "both", body: string): CatalogSkill => ({
  ref: { source: { kind: "plugin", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" }, install_id: "notes-install", skill_id: id },
  declaration: { skill_id: id, name: id, summary: `${id} summary`, description: `${id} description`, applies_to: appliesTo, tools: [] },
  body, pack: { plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", title: "Notes", publisher_label: "Example", scope: "project" },
  availability: { available: true }, assertCurrent: () => undefined });

test("SKP-03 SKP-10: the Skills written for the caller come first and none is kept from it; a manual one still needs the Host's frozen round", async () => {
  const home = await mkdtemp(join(tmpdir(), "coding-auto-catalog-"));
  try {
    const definitions = homeAgentDefinitions(home);
    const codingAuto = catalogSkill("coding-auto", "coding", "coding auto body"), bothAuto = catalogSkill("both-auto", "both", "both auto body");
    const codingManual = catalogSkill("coding-manual", "coding", "coding manual body"), assistantAuto = catalogSkill("assistant-auto", "assistant", "assistant auto body");
    const offCoding = catalogSkill("off-coding", "coding", "off body");
    const catalog = new SkillCatalog({ definitions, withSkills: async (_caller, use) => use([codingAuto, bothAuto, codingManual, assistantAuto, offCoding]),
      resource: () => new Uint8Array() });
    // Nobody chose about the automatic ones: installed is in use.
    definitions.skills.set("project-a", "notes-install", "coding-manual", "manual", "person");
    definitions.skills.set("project-a", "notes-install", "off-coding", "off", "person");
    const plugin: ActionCallContext = { actor_id: `plugin:${builtinPluginUuid("coding")}`, project_id: "project-a", audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN }, permissions: [SKILLS_READ_PERMISSION] };
    const ids = (skills: readonly SkillCatalogEntry[]) => skills.map(skill => skill.ref.skill_id);

    // The page's own menu read: the ones written for it first, whoever the rest were written for after them.
    assert.deepEqual(ids((await catalog.list(plugin, { applies_to: "assistant", states: ["auto", "manual"] })).skills), ["both-auto", "assistant-auto", "coding-auto", "coding-manual"]);
    assert.deepEqual(ids((await catalog.list(plugin, {})).skills), ["coding-auto", "both-auto", "coding-manual", "assistant-auto"]);
    assert.deepEqual((await catalog.readBodies(plugin, [codingAuto.ref, codingManual.ref])).results.map(row => row.ok ? "ok" : row.reason), ["ok", "not_named"]);

    // The Host's round carries the consumer and the frozen named list; only these make a body readable.
    const round: ActionCallContext = { ...plugin, skill_round: { consumer: "coding", named: [] } };
    assert.deepEqual(ids((await catalog.list(round, { applies_to: "coding", states: ["auto"] })).skills), ["coding-auto", "both-auto", "assistant-auto"]);
    const read = async (caller: ActionCallContext, refs: readonly SkillSelection[]) => (await catalog.readBodies(caller, refs)).results.map(row => row.ok ? "ok" : row.reason);
    assert.deepEqual(await read(round, [codingAuto.ref, codingManual.ref]), ["ok", "not_named"], "an automatic Skill reads; an unnamed manual one does not");
    assert.deepEqual(await read({ ...plugin, skill_round: { consumer: "coding", named: [codingManual.ref] } }, [codingManual.ref]), ["ok"], "named manual Skill opens in its round");
    assert.deepEqual(await read(round, [assistantAuto.ref, offCoding.ref]), ["ok", "off"], "one written for the Assistant reads here too; what the person turned off does not");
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
    actions: async (_runtime, { skillRound } = {}) => { seen.push(skillRound); return { discover: async () => [viewUnderTest], invoke: async () => ({ results: [] }) }; } };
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

type ToolResult = { type: string; content?: string | Array<{ text?: string }> };
/** What the model's last call came back with, without what the SDK adds after it. */
function toolResult(request: CodingProviderRequest): string | undefined {
  const parts = request.messages.at(-1)?.content, found = Array.isArray(parts) ? (parts as ToolResult[]).find(part => part.type === "tool_result") : undefined;
  return found && (typeof found.content === "string" ? found.content : found.content?.[0]?.text ?? "").split("\n", 1)[0];
}
type Row = { handle: string; name: string };
/** The round's `methods` directory as the model reads it: how to read one and every name, then the rows. */
const methodRows = (result: string): Row[] => {
  const [head, rows] = (JSON.parse(result) as { text: string }).text.split("\n").slice(-2).map(line => JSON.parse(line)) as [{ names: unknown }, Row[]];
  assert.deepEqual(head.names, { skills: Object.fromEntries(rows.map(row => [row.handle, row.name])), roles: [] }, "a model that reads only the start learns them all");
  return rows;
};
const readBody = (ref: unknown) => ({ name: "read-capability", input: { capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID, input: { refs: [ref] } } });
const hasMethods = (run: AgentRunView) => run.frozen.text_materials.some(item => item.material_id === "methods");

test("SKP-10: a Coding round lists the automatic Skills by handle, reads the one it needs, and is refused an unnamed manual one", { timeout: 180_000 }, async t => {
  let script: Array<(result: string | undefined) => { name: string; input: unknown } | undefined> = [];
  const f = await codingProductHost(t, request => request.tools?.length ? cogniaScriptedResponse(script.shift()?.(toolResult(request)), "好的。") : cogniaScriptedResponse(undefined, "{}"), { memoryExtractAside: true });
  const projectId = f.project.project_id;
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
    user_action: { source: "management", conversation_ref: "auto-skills", message_ref: "confirm" },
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
  const setState = (ref: SkillSelection, state: "auto" | "manual" | "off") => client.invoke(person, action(skillCatalogActions.setState),
    { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state });
  const codingAuto = refOf("auto-coding"), codingManual = refOf("manual-coding"), bothAuto = refOf("auto-both");
  // The person only says which one waits for its name and which one is off: the rest are in use since the install.
  await setState(codingManual, "manual");
  await setState(refOf("off-coding"), "off");
  const round = async (steps: typeof script, extra: object = {}, locale?: "en" | "zh" | "ja") => {
    script = steps;
    const session = await f.call<{ session: { session_id: string } }>(projectId, `/api/plugins/${CODING}/sessions`, {});
    const started = await f.call<{ run: { ref: AgentRunRef } }>(projectId, `/api/plugins/${CODING}/sessions/${session.body.session.session_id}/runs`,
      { task: "整理这次会议纪要", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...extra }, locale);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const run = await f.ended(started.body.run.ref);
    assert.equal(run.phase, "completed", run.stop_reason);
    return run;
  };
  const openMethods = () => ({ name: "read-round-text", input: { id: "methods", offset: 0 } });

  let rows: Row[] = [], body = "", refused = "";
  const read = await round([openMethods, result => { rows = methodRows(result!); return readBody(rows.find(row => row.name === "自动纪要")?.handle); },
    result => { body = result!; return readBody(codingManual); }, result => { refused = result!; return undefined; }]);
  assert.deepEqual(rows.map(row => row.name).filter(name => name.endsWith("纪要")), ["自动纪要", "通用纪要", "助理纪要"], "installed is in use, the ones written for Coding first; the manual one and the one turned off are not listed");
  assert.match(body, /先读模板，再整理。/);
  assert.match(refused, /not_named/, "an unnamed manual Skill stays closed");
  assert.deepEqual(read.skill_reads?.map(item => item.ref), [codingAuto]);
  // The page's language changes the reply, never what a round may choose from.
  for (const locale of ["en", "ja"] as const) {
    let seen: Row[] = [];
    await round([openMethods, result => { seen = methodRows(result!); return undefined; }], {}, locale);
    assert.deepEqual(seen, rows, locale);
  }

  // A Skill picked for the round travels with it whole, so it is not offered a second time.
  let others: Row[] = [];
  const picked = await round([openMethods, result => { others = methodRows(result!); return undefined; }], { skills: [codingAuto] });
  assert.deepEqual(picked.frozen.skills.map(skill => skill.ref), [codingAuto]);
  assert.deepEqual(others.map(row => row.name).filter(name => name.endsWith("纪要")), ["通用纪要", "助理纪要"]);
  assert.equal(hasMethods(await round([], { auto_skills: false })), false, "「这次不用技能」 lists none");
  for (const ref of [codingAuto, bothAuto]) await setState(ref, "off");
  await round([openMethods, result => { others = methodRows(result!); return undefined; }]);
  assert.deepEqual(others.map(row => row.name).filter(name => name.endsWith("纪要")), ["助理纪要"], "what the person turned off is gone from the next round");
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
  const authority: AgentStartAuthority = { manifest, authorizedDirectories: [DIRECTORY], prompts: [instructionPrompt(CATALOG_PROMPT, "shipped"), agentPrompt("role-text", "a role's own prompt")] };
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
    text_materials: [{ material_id: "fixture-catalog", title: "Auto skills", text: bigCatalog, instruction_prompt_id: CATALOG_PROMPT }],
  };

  // Without prompts.instruction resolver, instruction_prompt_id must fail closed rather than dropping safety instructions.
  const hostNoPrompts = new AgentHost({ permissions: testPermissionService() });
  hostNoPrompts.register(fakeAdapter);
  await assert.rejects(() => hostNoPrompts.start("fake", baseRequest, authority), { code: "agent.capability_unavailable" });

  let override = "", useRecorded = 0;
  const hostWithPrompts = new AgentHost({
    permissions: testPermissionService(), prompts: {
      inForce: (owner, id) => ({ body: override, use: { key: `${owner}/${id}`, hash: "h", user_revision: id === CATALOG_PROMPT ? 1 : null } }),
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
