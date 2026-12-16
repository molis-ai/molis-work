import { declaredPrompts, agentPrompt, resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { PrologueAgentAdapter, type PrologueRuntimePort, type PrologueStartInput, type PrologueRestoredSession } from "../horizontal/agent-host/dist/adapters/prologue.js";
import type { AgentStartRequest, AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { importedCharacterInstructions } from "../horizontal/agent-host/dist/character-import.js";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "board", plugin_id: "unknown.inference", install_id: "installation", actor_id: "user" };
const directory = { canonical_path: "/authorized", realpath_verified: true };
const authority: AgentStartAuthority = { authorizedDirectories: [directory.canonical_path], manifest: {
  roles: [{ role_id: "analyst", name: "Analyst", execution: "read-only", workspace: "none", host_tools: [], prompts: ["analyst"] },
    { role_id: "reader", name: "Reader", execution: "read-only", prompts: ["analyst"] }],
}, prompts: [agentPrompt("analyst", "Analyze only the supplied text.")] };

function fixture(workspaceNone = true, selectModel?: () => Promise<void>) {
  const stored = new Map<string, PrologueRestoredSession>(), starts: PrologueStartInput[] = [];
  const runtime: PrologueRuntimePort = { workspaceNone, sessions: {
    async create(input) { const id = `s${stored.size + 1}`; stored.set(id, { title: input.title, owner: { ...owner, actor_id: input.actor_id }, workspace: input.workspace ?? "required", runs: [] }); return { ref: { id } }; },
    async restore(id) { return stored.get(id); },
  }, async startAgentRun(input) {
    await input.beforeDispatch?.();
    starts.push(input); const ref = { session_id: input.session_id, run_id: `r${starts.length}` };
    stored.get(input.session_id)!.runs.push({ ref, frozen: input.provenance.frozen, started_at: input.provenance.started_at, task: input.task,
      events: [{ type: "text-delta", text: "A grounded finding" }, { type: "completed" }] });
    return { run: { ref: { id: ref.run_id }, subscribe(fn) { fn({ type: "text-delta", text: "A grounded finding" }); fn({ type: "completed" }); return () => {}; }, async cancel() {} },
      control: { state: "completed", stop() {}, pause() {}, resume() {}, async steer() { return { steerId: "s", replayed: false }; }, subscribe() { return () => {}; } } };
  }, async shutdown() {} };
  const make = () => { const adapter = new PrologueAgentAdapter({ runtime, async modelConfiguration() { await selectModel?.(); return { protocol: "anthropic-compatible", endpoint: "https://model.example/messages", model: "fixture", credential_ref: "fixture" }; } }); const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter); return { host, adapter }; };
  return { ...make(), make, starts, stored };
}

test("an explicitly declared inference role runs and restores its original session without any workspace grant", async () => {
  const f = fixture();
  const session = await f.host.createSession("prologue", { ...owner, workspace: "none", role_id: "analyst", title: "Analysis" }, authority);
  const request: AgentStartRequest = { ...owner, workspace: "none", session, role_id: "analyst", task: "Find the change",
    text_materials: [{ material_id: "material", title: "Evidence", text: "A verified update", source_version_uuid: "e560a65c-956d-4321-b7e7-3b31fb123a47" }] };
  const run = await f.host.start("prologue", request, authority);
  assert.equal(run.frozen.workspace, "none"); assert.equal(run.frozen.directory, undefined);
  assert.equal(f.starts[0]!.root_path, undefined); assert.deepEqual(f.starts[0]!.character.tools, []);
  assert.equal(f.starts[0]!.text_materials![0]!.text, "A verified update");
  const restarted = f.make();
  const restored = await restarted.adapter.readSession(session);
  assert.equal(restored.workspace, "none"); assert.deepEqual(restored.owner, owner);
  assert.equal(restored.latest_run!.phase, "completed"); assert.match(restored.latest_run!.turns.at(-1)!.text, /grounded finding/);
  await restarted.host.start("prologue", request, authority); assert.equal(f.starts.length, 2);
});

test("A2-ROLE Character instructions use the marked slot when role prompts move; the reply language goes to the round's tail", async () => {
  const f = fixture();
  const session = await f.host.createSession("prologue", { ...owner, workspace: "none", role_id: "analyst", title: "Analysis" }, authority);
  const prompt = (body: string) => resolvedPrompt(body, body);
  const role: NonNullable<AgentStartRequest["role"]> = { role_id: "analyst", workspace: "none", execution: "read-only",
    host_tools: [], reply_locale: "en", prompts: [{ ...prompt("Reply"), position: "round_tail" }, prompt("Base"),
      { ...prompt("Project"), position: "after_character" }, prompt("Role")] };
  const request: AgentStartRequest = { ...owner, workspace: "none", session, role_id: "analyst", task: "Analyze" };
  await f.adapter.start({ ...request, role: { ...role, character_instructions: "Character" } });
  assert.equal(f.starts[0]!.character.instructions.map(part => part.body).join("\n\n"), ["Base", "Role", "Character", "Project"].join("\n\n"));
  assert.deepEqual(f.starts[0]!.round_tail, [{ ...prompt("Reply"), position: "round_tail" }]);
  await f.adapter.start({ ...request, role });
  assert.equal(f.starts[1]!.character.instructions.map(part => part.body).join("\n\n"), ["Base", "Project", "Role"].join("\n\n"));
  assert.deepEqual(f.starts[1]!.round_tail, [{ ...prompt("Reply"), position: "round_tail" }]);
});

function deferred() { let resolve = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
/**
 * One of the person's originals at a fixed version, as Characters pins it (role-service-design §5). `remove` takes the version away:
 * a new choice is refused, and a round already running with it stops at its next check.
 */
function characterAuthority() {
  let present = true;
  const character: AgentFrozenCharacter = { ref: { kind: "personal", character_id: "original" }, character_id: "original", title: "Analyst",
    instructions: "Use only the supplied evidence.", host_tools: [], project_id: null, owner_actor_id: owner.actor_id, saved_at: "2026-09-26T00:00:00Z" };
  const granted: AgentStartAuthority = { ...authority, manifest: { ...authority.manifest,
    characters: { selection: "optional-role", scope: "owner", role_ids: ["analyst", "reader"] } },
    resolveCharacter() { if (!present) throw new Error("Character removed"); return structuredClone(character); },
    readCharacter() { if (!present) throw new Error("Character removed"); return structuredClone(character); } };
  return { granted, character, choice: { kind: "personal" as const, character_id: "original" }, remove(value: boolean) { present = !value; } };
}

for (const workspace of ["none", "required"] as const) test(`${workspace} Character revoked during model selection cannot dispatch without action tools`, async () => {
  const entered = deferred(), release = deferred(), c = characterAuthority();
  const f = fixture(true, async () => { entered.resolve(); await release.promise; });
  const scope = workspace === "none" ? { workspace, role_id: "analyst" } : { directory, role_id: "reader" };
  const session = await f.host.createSession("prologue", { ...owner, ...scope, title: "Analysis" }, c.granted);
  const request: AgentStartRequest = { ...owner, ...scope, session, task: "Analyze", character: c.choice };
  const pending = f.host.start("prologue", request, c.granted);
  const rejected = assert.rejects(pending, { code: "agent.capability_unavailable", text_key: "common.error.character-removed" });
  await entered.promise; c.remove(true); release.resolve(); await rejected;
  assert.equal(f.starts.length, 0);
  assert.deepEqual((await f.adapter.readSession(session)).runs, []);
  c.remove(false); await f.host.start("prologue", request, c.granted);
  assert.equal(f.starts.length, 1, "the Character can run once its version is there again");
});

test("none Character remains guarded after startup and is rechecked after awaited dispatch authority", async () => {
  const f = fixture(), c = characterAuthority(), entered = deferred(), release = deferred();
  let starting = true, delay = false;
  c.granted.beforeStart = () => { assert.ok(starting, "startup authority must not be reused for later dispatch"); };
  c.granted.beforeDispatch = async () => { if (delay) { entered.resolve(); await release.promise; } };
  const session = await f.host.createSession("prologue", { ...owner, workspace: "none", role_id: "analyst", title: "Analysis" }, c.granted);
  await f.host.start("prologue", { ...owner, workspace: "none", role_id: "analyst", session, task: "Analyze", character: c.choice }, c.granted);
  starting = false; delay = true;
  const dispatch = f.starts[0]!.beforeDispatch!;
  const rejected = assert.rejects(async () => dispatch(), { code: "agent.capability_unavailable", text_key: "common.error.character-removed" });
  await entered.promise; c.remove(true); release.resolve(); await rejected;
  c.remove(false); await dispatch();
  const original = structuredClone(c.character);
  for (const change of [
    () => { c.character.character_id = "replacement"; },
    () => { c.character.ref = { kind: "personal", character_id: "different-original" }; },
    () => { c.character.project_id = "another-board"; },
    () => { c.character.owner_actor_id = "another-owner"; },
  ]) {
    change(); await assert.rejects(async () => dispatch(), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.character-changed" });
    Object.assign(c.character, structuredClone(original));
  }
  await dispatch();
});

test("no workspace is an immutable declared role and session contract, never a caller bypass", async () => {
  const f = fixture();
  await assert.rejects(f.host.createSession("prologue", { ...owner, workspace: "none", role_id: "reader", title: "Bad" }, authority), { code: "agent.role_execution_exceeded", text_key: "common.error.invalid" });
  await assert.rejects(f.host.createSession("prologue", { ...owner, workspace: "none", role_id: "analyst", directory, title: "Bad" } as never, authority), { code: "agent.directory_unauthorized", text_key: "common.error.invalid" });
  const session = await f.host.createSession("prologue", { ...owner, workspace: "none", role_id: "analyst", title: "Analysis" }, authority);
  const request: AgentStartRequest = { ...owner, workspace: "none", session, role_id: "analyst", task: "Analyze" };
  for (const extra of [{ directory }, { action_tools: [{ capability_id: "a", provider_id: "p" }] }, { mcp_sources: [{}] }, { skills: [{}] }, { subagent_workspaces: [{}] }]) {
    await assert.rejects(f.host.start("prologue", { ...request, ...extra } as never, authority), { code: "agent.role_execution_exceeded", text_key: "common.error.invalid" });
  }
  for (const field of ["project_id", "plugin_id", "install_id", "actor_id"] as const) await assert.rejects(f.host.start("prologue", { ...request, [field]: "foreign" }, authority), { code: "agent.session_unknown", text_key: "common.error.invalid" });
  await assert.rejects(f.host.start("prologue", { ...request, workspace: "required", role_id: "reader", directory }, authority), { code: "agent.session_unknown", text_key: "common.error.invalid" });
  const required = await f.host.createSession("prologue", { ...owner, directory, title: "Workspace" }, authority);
  await assert.rejects(f.host.start("prologue", { ...request, session: required }, authority), { code: "agent.session_unknown", text_key: "common.error.invalid" });
  assert.equal(f.starts.length, 0);
  const unavailable = fixture(false); assert.equal(unavailable.host.availableRoles("prologue", authority.manifest)[0]!.available, false);
  await assert.rejects(unavailable.host.createSession("prologue", { ...owner, workspace: "none", role_id: "analyst", title: "Bad" }, authority), { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  const invalid = structuredClone(authority.manifest); invalid.roles[0]!.host_tools = ["read-file"];
  assert.match(manifestProblems(declarationManifest({ agent: invalid })), /无工作区/);
  await assert.rejects(f.host.start("prologue", request, { ...authority, manifest: invalid }), { code: "agent.role_execution_exceeded", text_key: "common.error.invalid" });
});

test("project-scoped imported Character text cannot escape its root", () => {
  const character = { instructions: "Keep references", import_snapshot: { project_root: "/original", rules: [], skills: [] } } as never;
  assert.throws(() => importedCharacterInstructions(character, undefined, []), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.character-project" });
  assert.match(importedCharacterInstructions({ ...character as object, import_snapshot: { rules: [], skills: [] } } as never, undefined, []), /Keep references/);
});
