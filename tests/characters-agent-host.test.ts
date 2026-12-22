import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { declaredPrompts, agentPrompt, declarationsOf, guidanceEntry, resolvedPrompt } from "./fixtures/agent-prompts.js";
import { projectGuidancePrompt } from "@molis-ai/molis-work-service-prompts";

/** The project layer every round of the fixture's project carries. */
const PROJECT_LAYER = projectGuidancePrompt([guidanceEntry("project")]);
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, subagentExecution, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentFrozenCharacter, AgentSessionRef, AgentStartRequest, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

function fixture() {
  // The person's original as Characters resolves it now (role-service-design §5): the caller names a stable choice, never a version.
  const character: AgentFrozenCharacter = { ref: { kind: "personal", character_id: "profile" }, character_id: "profile", title: "Verifier",
    instructions: "Verify results. Mark unknowns explicitly.", host_tools: ["read-file"], project_id: null, owner_actor_id: "user", saved_at: "2026-09-22T00:00:00Z" };
  const authority: AgentStartAuthority = { authorizedDirectories: ["/tmp/ws"],
    manifest: { roles: [{ role_id: "reader", name: "Reader", prompts: ["base", "reader"], host_tools: ["read-file", "search"] }],
      characters: { selection: "optional-role", scope: "owner", role_ids: ["reader"] } },
    prompts: [agentPrompt("base", "base", { layer: "base" }), agentPrompt("reader", "reader", { layer: "role" })],
    resolveCharacter: () => character, readCharacter: () => character };
  const request: AgentStartRequest = { session: { runtime_id: "probe", session_id: "s" }, project_id: "board", plugin_id: "caller", install_id: "i", actor_id: "user",
    task: "Read the repository.", role_id: "reader", directory: { canonical_path: "/tmp/ws", realpath_verified: true }, character: { kind: "personal", character_id: "profile" } };
  const captured: AgentStartRequest[] = []; let cancelled = 0, widen = false, previous: AgentFrozenCharacter | null = null;
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: ["another-project", "board"] }), projectGuidance: async () => [guidanceEntry("project")] });
  host.register({ descriptor: { runtime_id: "probe", display_name: "Probe", provider_version: "1", supports_action_tools: true, capabilities: { ...emptyCapabilityMatrix(), "run.start": "supported", skills: "supported" } },
    async readSession(session: AgentSessionRef) { return { session, owner: { project_id: "board", plugin_id: "caller", install_id: "i", actor_id: "user" }, title: "Read", runs: [], latest_run: previous ? { ref: { run_id: "r0", session_id: "s" }, frozen: { character: previous } } : null } as never; },
    async start(input: AgentStartRequest) {
      captured.push(input); const role = input.role!;
      return { ref: { run_id: "r", session_id: "s" }, frozen: { role_id: role.role_id, execution: role.execution, model_id: "fixture",
        ...(role.reply_locale === undefined ? {} : { reply_locale: role.reply_locale }),
        ...(input.action_tools === undefined ? {} : { action_tools: structuredClone(input.action_tools) }),
        ...(role.character ? { character: structuredClone(role.character) } : {}), ...(role.character_skill_ids === undefined ? {} : {character_skill_ids: [...role.character_skill_ids]}), prompts: role.prompts.map((p: typeof role.prompts[number]) => ({ prompt_id: p.prompt_id, hash: p.hash, layer: promptLayerOf(p) })),
        host_tools: widen ? ["read-file", "run-command"] : [...role.host_tools], skills: [], mcp_tools: [], mcp_sources: [], text_materials: [], budget: null,
        directory: input.directory } };
    }, async control() { cancelled++; },
  } as unknown as AgentRuntimeAdapter);
  return { host, authority, request, character, captured, cancelled: () => cancelled, widen: () => { widen = true; }, previous: (character: AgentFrozenCharacter) => { previous = character; } };
}

test("Host freezes the authoritative Character instructions separately from declared prompts, narrows tools and ignores the supplied role body", async () => {
  const f = fixture();
  f.request.role = { role_id: "forged", execution: "operate", prompts: [resolvedPrompt("forged", "forged")], host_tools: ["run-command"] };
  const result = await f.host.start("probe", f.request, f.authority);
  const role = f.captured[0]!.role!;
  assert.deepEqual(role.prompts.map(p => p.body), ["base", "reader", PROJECT_LAYER]);
  assert.equal(role.character_instructions, f.character.instructions);
  assert.equal(f.captured[0]!.task, f.request.task); assert.deepEqual(result.frozen.host_tools, ["read-file"]);
  assert.equal(result.frozen.execution, "read-only"); assert.deepEqual(result.frozen.character, f.character);
  f.character.instructions = "later edit"; f.character.host_tools!.push("search");
  assert.notEqual(result.frozen.character!.instructions, f.character.instructions);
  assert.deepEqual(f.captured[0]!.role!.host_tools, ["read-file"]);
});

test("no Character preserves ordinary execution and never calls the source resolver", async () => {
  const f = fixture(); f.request.character = null;
  f.authority.resolveCharacter = () => { throw new Error("should not resolve"); };
  const result = await f.host.start("probe", f.request, f.authority);
  assert.equal(result.frozen.character, undefined); assert.deepEqual(result.frozen.host_tools, ["read-file", "search"]);
  assert.deepEqual(f.captured[0]!.role!.prompts.map(p => p.body), ["base", "reader", PROJECT_LAYER]);
  assert.equal(f.captured[0]!.role!.character_instructions, undefined);
});

test("S-character-role-scope ROLE-11 ROLE-16: undeclared, disallowed, wrong-owner, wrong-project, mismatched, versioned, disabled and wider-tool Character selections never start", async () => {
  const cases: [(f: ReturnType<typeof fixture>) => void, object][] = [
    [(f: ReturnType<typeof fixture>) => { delete f.authority.manifest.characters; }, { code: "agent.capability_unavailable" }],
    [(f: ReturnType<typeof fixture>) => { f.authority.manifest.characters!.role_ids = ["builder"]; }, { code: "agent.capability_unavailable" }],
    [(f: ReturnType<typeof fixture>) => { delete f.authority.readCharacter; }, { code: "agent.capability_unavailable" }],
    [(f: ReturnType<typeof fixture>) => { f.character.owner_actor_id = "other"; }, { code: "agent.capability_unavailable" }],
    // An original belongs to no project; a member belongs to the round's own project only.
    [(f: ReturnType<typeof fixture>) => { f.character.project_id = "other"; }, { code: "agent.capability_unavailable" }],
    [(f: ReturnType<typeof fixture>) => { f.request.character = { kind: "project", member_id: "m" }; f.character.ref = { kind: "project", member_id: "m", original: { kind: "personal", character_id: "profile" } }; f.character.project_id = "other"; }, { code: "agent.capability_unavailable" }],
    // What Characters resolved is not what was chosen.
    [(f: ReturnType<typeof fixture>) => { f.character.ref = { ...f.character.ref, character_id: "another" } as typeof f.character.ref; }, { code: "agent.capability_unavailable" }],
    // The caller cannot pin a version: a choice carrying one is refused before anything is resolved.
    [(f: ReturnType<typeof fixture>) => { f.request.character = { kind: "personal", character_id: "profile", version: 1 } as never; }, { code: "agent.capability_unavailable" }],
    [(f: ReturnType<typeof fixture>) => { f.character.host_tools = ["run-command"]; }, { code: "agent.role_execution_exceeded" }],
    // A role turned off is refused for a new choice.
    [(f: ReturnType<typeof fixture>) => { f.authority.resolveCharacter = () => { throw new Error("disabled"); }; }, { message: "disabled" }],
  ];
  for (const [change, expected] of cases) { const f = fixture(); change(f); await assert.rejects(f.host.start("probe", f.request, f.authority), expected); assert.equal(f.captured.length, 0); }
});

test("Character none-tools and inherit-tools stay distinct; adapter expansion is cancelled", async () => {
  const none = fixture(); none.character.host_tools = [];
  assert.deepEqual((await none.host.start("probe", none.request, none.authority)).frozen.host_tools, []);
  const inherit = fixture(); inherit.character.host_tools = null;
  assert.deepEqual((await inherit.host.start("probe", inherit.request, inherit.authority)).frozen.host_tools, ["read-file", "search"]);
  const liar = fixture(); liar.widen(); await assert.rejects(liar.host.start("probe", liar.request, liar.authority), { code: "agent.role_execution_exceeded", text_key: "common.error.invalid" }); assert.equal(liar.cancelled(), 1);
});

test("Character declaration cannot name undeclared roles or imply latest-version selection", () => {
  const f = fixture(); assert.equal(manifestProblems(declarationManifest({ agent: f.authority.manifest, prompts: declarationsOf(f.authority.prompts!) })), "");
  f.authority.manifest.characters!.role_ids = ["missing"];
  assert.match(manifestProblems(declarationManifest({ agent: f.authority.manifest, prompts: declarationsOf(f.authority.prompts!) })), /Character/);
  f.authority.manifest.characters = { selection: "latest" as never, scope: "owner", role_ids: ["reader"] };
  assert.match(manifestProblems(declarationManifest({ agent: f.authority.manifest, prompts: declarationsOf(f.authority.prompts!) })), /Character/);
});

test("a selected method cannot restore a tool removed by the Character", async () => {
  const f = fixture(), method = { skill_id: "needs-search", version: 1, name: "Search method", summary: "Search the repository.", tools: ["search"] };
  f.authority.manifest.skills = [method]; f.authority.skills = [{ ...method, body: "Search the repository." }];
  const source = { source: { kind: "plugin" as const, plugin_id: "caller" }, install_id: "i" };
  f.authority.skill_source = source; f.request.skills = [{ ...source, skill_id: method.skill_id }];
  await assert.rejects(f.host.start("probe", f.request, f.authority), { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.skill-tools", text_args: { name: "Search method" } });
  assert.equal(f.captured.length, 0);
});

test("imported Character rules and text Skill attachments reach the adapter as frozen scoped instructions", async () => {
  const f = fixture();
  f.character.import_snapshot = { runtime_id: "codex", config_root: "/tmp/config", project_root: "/tmp/ws", captured_at: "2026-09-23T00:00:00Z",
    rules: [{ path: "/tmp/ws/AGENTS.md", scope: "project", condition: "only *.ts", content: "RULE_CONTENT" }],
    skills: [{ id: "skill", name: "Verifier", description: "Verify evidence", path: "/tmp/config/skills/verify", compatibility: "portable",
      files: [{ path: "SKILL.md", encoding: "utf8", content: "Use references/check.md" }, { path: "references/check.md", encoding: "utf8", content: "ATTACHMENT_CONTENT" }] }] };
  const result = await f.host.start("probe", f.request, f.authority);
  const body = f.captured[0]!.role!.character_instructions!;
  assert.match(body, /RULE_CONTENT/); assert.match(body, /only \*\.ts/); assert.match(body, /ATTACHMENT_CONTENT/);
  assert.match(body, /references\/check.md/); assert.match(body, /Verify results/);
  f.character.import_snapshot.skills[0]!.files[1]!.content = "LATER_EDIT";
  assert.equal(result.frozen.character!.import_snapshot!.skills[0]!.files[1]!.content, "ATTACHMENT_CONTENT");
});

test("incompatible imported skills and other project scopes fail before a Run starts", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  for (const issue of ["native", "project"]) {
    const f = fixture();
    f.character.import_snapshot = { runtime_id: "codex", config_root: "/tmp/config", project_root: issue === "project" ? "/tmp/ws-other" : "/tmp/ws", captured_at: "2026-09-23T00:00:00Z", rules: [],
      skills: [{ id: "s", name: "special", description: "", path: "/tmp/config/s", compatibility: issue === "native" ? "native-only" : "portable",
        files: [{ path: "SKILL.md", encoding: "utf8", content: "skill" }] }] };
    await assert.rejects(f.host.start("probe", f.request, f.authority), issue === "native"
      ? { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.skills-incompatible", text_args: { skills: { kind: "list", items: ["special"] } } }
      : { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.character-project" });
    assert.equal(f.captured.length, 0);
  }
});

test("a round can select more than 200 imported Skills and freeze them with their complete text", async () => {
  const f = fixture();
  const content = "Use the complete source.\n".repeat(3_000) + "Last instruction 🌱.";
  const skills = Array.from({ length: 203 }, (_, i) => ({ id: `skill-${i}`, name: `Skill ${i}`, path: `/tmp/config/skill-${i}`,
    description: "", compatibility: "portable" as const, files: [{ path: "SKILL.md", encoding: "utf8" as const, content: i === 202 ? content : `Instruction ${i}.` }] }));
  f.character.import_snapshot = { runtime_id: "codex", config_root: "/tmp/config", captured_at: "2026-09-23T00:00:00Z", rules: [], skills };
  f.request.character_skill_ids = skills.map(skill => skill.id);
  const result = await f.host.start("probe", f.request, f.authority);
  assert.deepEqual(result.frozen.character!.import_snapshot!.skills, skills);
  assert.ok(f.captured[0]!.role!.character_instructions!.includes(content));
});

test("per-run Character Skill selection excludes unused native packages while preserving the saved source", async () => {
  const f = fixture();
  f.character.import_snapshot = { runtime_id:"codex",config_root:"/tmp/config",captured_at:"2026-09-23T00:00:00Z",rules:[],skills:[
    {id:"text",name:"Portable",description:"",path:"/tmp/config/text",compatibility:"portable",files:[{path:"SKILL.md",encoding:"utf8",content:"SELECTED_TEXT"}]},
    {id:"native",name:"Native",description:"",path:"/tmp/config/native",compatibility:"native-only",files:[{path:"SKILL.md",encoding:"utf8",content:"DO_NOT_LOAD"}]},
  ]};
  f.request.character_skill_ids=["text"];
  const result=await f.host.start("probe",f.request,f.authority);
  assert.deepEqual(result.frozen.character_skill_ids,["text"]);
  assert.deepEqual(result.frozen.character!.ref,f.character.ref);
  assert.equal(result.frozen.character!.import_snapshot!.skills.length,1);
  assert.equal(f.character.import_snapshot.skills.length,2);
  const body = f.captured[0]!.role!.character_instructions!;
  assert.match(body, /SELECTED_TEXT/);
  assert.doesNotMatch(body, /DO_NOT_LOAD/);
});

const actionView: ActionView = { capability_id: "unknown.read", operation: "query", provider: { provider_id: "unknown", kind: "plugin", title: "Unknown" },
  availability: { available: true }, action: { title: "Read", description: "Read the original record", kind: "query", effect: "read", scope: "project", audiences: ["agent"],
    permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
const actionRef = { capability_id: actionView.capability_id, provider_id: actionView.provider.provider_id };

test("Character only narrows explicit action selection; omitted, null and empty preserve their meaning", async () => {
  for (const scope of [undefined, null, [actionRef], []]) {
    const f = fixture(); f.character.action_tools = scope;
    let calls = 0;
    f.authority.actions = async () => { calls++; return { discover: async () => [actionView], invoke: async () => ({}) }; };
    assert.deepEqual((await f.host.start("probe", f.request, f.authority)).frozen.action_tools ?? [], []);
    assert.equal(calls, 0, "selecting a Character never selects or authorizes actions");
    f.request.action_tools = [actionRef];
    if (scope?.length === 0) await assert.rejects(f.host.start("probe", f.request, f.authority), { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.character-scope" });
    else assert.deepEqual((await f.host.start("probe", f.request, f.authority)).frozen.action_tools, [actionRef]);
  }
});

test("Host rejects wrong source, missing grant, non-Agent audience, duplicate selection and commands in a read-only role", async () => {
  type MutableActionView = { -readonly [K in keyof ActionView]: ActionView[K] };
  for (const [modify, expected] of [
    [(view: MutableActionView) => { view.provider = { ...view.provider, provider_id: "replacement" }; }, { code: "agent.capability_unavailable" }],
    [(view: MutableActionView) => { view.availability = { available: false, code: "actions.revoked", reason: "revoked" }; }, { code: "agent.capability_unavailable" }],
    [(view: MutableActionView) => { view.availability = { available: false, code: "actions.model_required", reason: "Text model unavailable", text_key: "common.error.model-required" }; },
      { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" }],
    [(view: MutableActionView) => { view.action = { ...view.action, audiences: ["user"] }; }, { code: "agent.capability_unavailable" }],
    [(view: MutableActionView) => { view.operation = "command"; }, { code: "agent.role_execution_exceeded" }],
  ] as const) {
    const f = fixture(), view = structuredClone(actionView) as MutableActionView; modify(view); f.request.action_tools = [actionRef];
    f.authority.actions = async () => ({ discover: async () => [view], invoke: async () => ({}) });
    await assert.rejects(f.host.start("probe", f.request, f.authority), expected); assert.equal(f.captured.length, 0);
  }
  const f = fixture(); f.request.action_tools = [actionRef, actionRef];
  await assert.rejects(f.host.start("probe", f.request, f.authority), { code: "actions.reference_invalid" }); assert.equal(f.captured.length, 0);
});

test("ROLE-07 ROLE-08: the role guard is carried to dispatch; turning the role off later does not stop the round, removing it does, and history never changes", async () => {
  const f = fixture(); f.request.action_tools = [actionRef]; let dispatchGuard: (() => void | Promise<void>) | undefined;
  f.authority.reply_language = { locale: "en", name: "English" };
  f.authority.actions = async (_runtime, round) => { dispatchGuard = round?.validate; return { discover: async () => [actionView], invoke: async () => ({}) }; };
  const result = await f.host.start("probe", f.request, f.authority), history = structuredClone(result.frozen);
  const prompts = f.captured[0]!.role!.prompts;
  assert.equal(prompts.find(prompt => prompt.prompt_id === "reader")?.body, "reader");
  assert.deepEqual(prompts.filter(prompt => prompt.position === "after_character").map(prompt => prompt.prompt_id), ["project-guidance"]);
  assert.deepEqual(prompts.filter(prompt => prompt.position === "round_tail").map(prompt => prompt.prompt_id), ["reply-language"]);
  assert.ok(dispatchGuard); await dispatchGuard();
  f.authority.resolveCharacter = () => { throw new Error("Character disabled"); };
  await f.captured[0]!.role!.actions!.client.invoke(actionRef, {});
  await dispatchGuard();
  f.authority.readCharacter = () => { throw new Error("Character removed"); };
  await assert.rejects(f.captured[0]!.role!.actions!.client.invoke(actionRef, {}), { code: "agent.capability_unavailable", text_key: "common.error.character-removed" });
  assert.throws(() => dispatchGuard!(), { code: "agent.capability_unavailable", text_key: "common.error.character-removed" });
  assert.deepEqual(result.frozen, history);
});

test("ROLE-07 ROLE-16: two rounds in the same session use the content saved at each start", async () => {
  const f = fixture();
  const first = await f.host.start("probe", f.request, f.authority);
  const admitted = structuredClone(first.frozen.character!);
  f.previous(admitted);
  f.character.instructions = "New instructions for the next round";
  f.character.host_tools = [];
  const next = await f.host.start("probe", f.request, f.authority);
  assert.deepEqual(first.frozen.character, admitted);
  assert.deepEqual(f.captured[0]!.role!.character, admitted);
  assert.deepEqual(next.frozen.character!.ref, admitted.ref);
  assert.equal(next.frozen.character!.instructions, "New instructions for the next round");
  assert.deepEqual(next.frozen.host_tools, []);
  f.character.ref = { kind: "personal", character_id: "another" };
  f.character.character_id = "another";
  f.request.character = f.character.ref;
  const another = await f.host.start("probe", f.request, f.authority);
  assert.deepEqual(another.frozen.character!.ref, { kind: "personal", character_id: "another" });
});

test("SAI-08 SAI-10 ROLE-08: child continuation checks the original parent's frozen project role", async () => {
  const f = fixture();
  f.request.character = { kind: "project", member_id: "board-member" };
  f.character.ref = { kind: "project", member_id: "board-member",
    original: { kind: "personal", character_id: "profile" } };
  f.character.project_id = f.request.project_id;
  const child = { role_id: "child", name: "Child", execution: "read-only" as const, host_tools: [] };
  const { frozen } = await f.host.start("probe", f.request, f.authority);

  f.authority.manifest.subagents = { parent_role_ids: ["reader"], roles: [child] };
  f.authority.resolveCharacter = () => { throw new Error("Stopped offering this role for new choices"); };
  const reads: Array<{ ref: AgentFrozenCharacter["ref"]; actor: string }> = [];
  let current = structuredClone(f.character);
  f.authority.readCharacter = (ref, actor) => { reads.push({ ref, actor }); return current; };
  const execution = subagentExecution(f.authority, "probe", frozen, { actor_id: f.request.actor_id, project_id: f.request.project_id });
  execution.assertSubagent!(child);
  assert.deepEqual(reads, [{ ref: f.character.ref, actor: f.request.actor_id }]);

  current = { ...current, project_id: "another-project" };
  assert.throws(() => execution.assertSubagent!(child), { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.role-unavailable" });
  f.authority.readCharacter = () => { throw new Error("The original project member was removed"); };
  await assert.rejects(async () => execution.beforeStart!(), /original project member was removed/);
});

