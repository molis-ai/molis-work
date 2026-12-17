import { declaredPrompts, agentPrompt, resolvedPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { PrologueAgentAdapter, type PrologueRuntimePort, type PrologueStartInput, type PrologueRestoredSession } from "../horizontal/agent-host/dist/adapters/prologue.js";
import type { AgentStartRequest, AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { importedCharacterInstructions } from "../horizontal/agent-host/dist/character-import.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { withObservedSdk } from "./fixtures/observed-prologue-sdk.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "board", plugin_id: "unknown.inference", install_id: "installation", actor_id: "user" };
const directory = { canonical_path: "/authorized", realpath_verified: true };
const authority: AgentStartAuthority = { authorizedDirectories: [directory.canonical_path], manifest: {
  roles: [{ role_id: "analyst", name: "Analyst", execution: "read-only", host_tools: [], prompts: ["analyst"] },
    { role_id: "reader", name: "Reader", execution: "read-only", host_tools: ["read-file"], prompts: ["analyst"] }],
}, prompts: [agentPrompt("analyst", "Analyze only the supplied text.")] };

function fixture(selectModel?: () => Promise<void>) {
  const stored = new Map<string, PrologueRestoredSession>(), starts: PrologueStartInput[] = [];
  const runtime: PrologueRuntimePort = { sessions: {
    async create(input) { const id = `s${stored.size + 1}`; stored.set(id, { title: input.title, owner: { ...owner, actor_id: input.actor_id }, runs: [] }); return { ref: { id } }; },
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

test("pure inference restores the original session without a folder or tools", async () => {
  const f = fixture();
  const session = await f.host.createSession("prologue", { ...owner, role_id: "analyst", title: "Analysis" }, authority);
  const request: AgentStartRequest = { ...owner, session, role_id: "analyst", task: "Find the change",
    text_materials: [{ material_id: "material", title: "Evidence", text: "A verified update", source_version_uuid: "e560a65c-956d-4321-b7e7-3b31fb123a47" }] };
  const run = await f.host.start("prologue", request, authority);
  assert.deepEqual(run.frozen.host_tools, []); assert.equal(run.frozen.directory, undefined);
  assert.equal(f.starts[0]!.root_path, undefined); assert.deepEqual(f.starts[0]!.character.tools, []);
  assert.equal(f.starts[0]!.text_materials![0]!.text, "A verified update");
  const restarted = f.make();
  const restored = await restarted.adapter.readSession(session);
  assert.equal(restored.latest_run!.frozen.directory, undefined); assert.deepEqual(restored.latest_run!.frozen.host_tools, []); assert.deepEqual(restored.owner, owner);
  assert.equal(restored.latest_run!.phase, "completed"); assert.match(restored.latest_run!.turns.at(-1)!.text, /grounded finding/);
  await restarted.host.start("prologue", request, authority); assert.equal(f.starts.length, 2);
});

test("A2-ROLE Character instructions use the marked slot when role prompts move; the reply language goes to the round's tail", async () => {
  const f = fixture();
  const session = await f.host.createSession("prologue", { ...owner, role_id: "analyst", title: "Analysis" }, authority);
  const prompt = (body: string) => resolvedPrompt(body, body);
  const role: NonNullable<AgentStartRequest["role"]> = { role_id: "analyst", execution: "read-only",
    host_tools: [], reply_locale: "en", prompts: [{ ...prompt("Reply"), position: "round_tail" }, prompt("Base"),
      { ...prompt("Project"), position: "after_character" }, prompt("Role")] };
  const request: AgentStartRequest = { ...owner, session, role_id: "analyst", task: "Analyze" };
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

for (const role_id of ["analyst", "reader"] as const) test(`${role_id === "analyst" ? "pure inference" : "folder round"} Character revoked during model selection cannot dispatch without action tools`, async () => {
  const entered = deferred(), release = deferred(), c = characterAuthority();
  const f = fixture(async () => { entered.resolve(); await release.promise; });
  const session = await f.host.createSession("prologue", { ...owner, role_id, title: "Analysis" }, c.granted);
  const request: AgentStartRequest = { ...owner, session, role_id, ...(role_id === "reader" ? { directory } : {}), task: "Analyze", character: c.choice };
  const pending = f.host.start("prologue", request, c.granted);
  const rejected = assert.rejects(pending, { code: "agent.capability_unavailable", text_key: "common.error.character-removed" });
  await entered.promise; c.remove(true); release.resolve(); await rejected;
  assert.equal(f.starts.length, 0);
  assert.deepEqual((await f.adapter.readSession(session)).runs, []);
  c.remove(false); await f.host.start("prologue", request, c.granted);
  assert.equal(f.starts.length, 1, "the Character can run once its version is there again");
});

test("pure inference Character remains guarded after startup and is rechecked after awaited dispatch authority", async () => {
  const f = fixture(), c = characterAuthority(), entered = deferred(), release = deferred();
  let starting = true, delay = false;
  c.granted.beforeStart = () => { assert.ok(starting, "startup authority must not be reused for later dispatch"); };
  c.granted.beforeDispatch = async () => { if (delay) { entered.resolve(); await release.promise; } };
  const session = await f.host.createSession("prologue", { ...owner, role_id: "analyst", title: "Analysis" }, c.granted);
  await f.host.start("prologue", { ...owner, role_id: "analyst", session, task: "Analyze", character: c.choice }, c.granted);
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

test("pure inference checks the declared role and session owner and refuses a folder without a folder tool", async () => {
  const f = fixture();
  await assert.rejects(f.host.createSession("prologue", { ...owner, role_id: "unknown", title: "Bad" }, authority), { code: "agent.role_not_declared", text_key: "common.error.invalid" });
  await assert.rejects(f.host.createSession("prologue", { ...owner, title: "No roles" }, { ...authority, manifest: { roles: [] } }),
    { code: "agent.role_not_declared", text_key: "common.error.invalid" });
  const session = await f.host.createSession("prologue", { ...owner, role_id: "analyst", title: "Analysis" }, authority);
  const request: AgentStartRequest = { ...owner, session, role_id: "analyst", task: "Analyze" };
  await assert.rejects(f.host.start("prologue", { ...request, directory }, authority),
    { code: "agent.role_execution_exceeded", message: /does not work in a folder/, text_key: "workbench.agent-host.error.role-no-folder" });
  await assert.rejects(f.host.start("prologue", { ...request, action_gateway: true }, authority), { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  await assert.rejects(f.host.start("prologue", { ...request, action_tools: [{ capability_id: "notes.read", provider_id: "p" }] }, authority),
    { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  await assert.rejects(f.host.start("prologue", { ...request, mcp_sources: [{ server: "s", configuration_version: 1 }] }, authority),
    { code: "agent.capability_unavailable", text_key: "common.error.invalid" });
  await assert.rejects(f.host.start("prologue", { ...request, skills: [{ source: { kind: "plugin", plugin_id: owner.plugin_id }, install_id: owner.install_id, skill_id: "read" }] }, authority),
    { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.skills-unsupported" });
  await assert.rejects(f.host.start("prologue", { ...request, subagent_workspaces: [{ worktree_id: "child", directory }] }, authority),
    { code: "agent.directory_unauthorized", text_key: "common.error.invalid" });
  for (const field of ["project_id", "plugin_id", "install_id", "actor_id"] as const) {
    await assert.rejects(f.host.start("prologue", { ...request, [field]: "foreign" }, authority), { code: "agent.session_unknown", text_key: "common.error.invalid" });
  }
  assert.equal(f.starts.length, 0);
  assert.deepEqual((await f.adapter.readSession(session)).runs, []);
});

test("pure inference gives the SDK no workspace and sends the model zero tools", { timeout: 30_000 }, t => withObservedSdk(t, import.meta.url, async sdk => {
  const root = await mkdtemp(join(tmpdir(), "molis-pure-inference-"));
  const sent: unknown[][] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    sent.push(body.tools ?? []);
    return cogniaModelResponse("A grounded finding");
  });
  const permissions = testPermissionService();
  const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards,
    app: { appId: "io.molis.pure-inference", appVersion: "1.0.0" }, storageRoot: root,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const runtime = sdk(), start = runtime.startAgentRun.bind(runtime);
  const calls: Parameters<typeof start>[0][] = [];
  Object.defineProperty(runtime, "startAgentRun", { value: (input: Parameters<typeof start>[0]) => {
    calls.push(input);
    return start(input);
  } });
  const host = new AgentHost({ prompts: declaredPrompts, permissions });
  host.register(adapter);
  const session = await host.createSession("prologue", { ...owner, title: "Analysis" }, authority);
  const run = await host.start("prologue", { ...owner, session, role_id: "analyst", task: "Analyze this sentence." }, authority);
  assert.equal(calls.length, 1);
  assert.partialDeepStrictEqual(calls[0], { workspace: "none" });
  assert.equal(calls[0]!.rootRef, undefined);
  await new Promise<void>((resolve, reject) => {
    adapter.observe(run.ref, view => {
      if (view.phase === "completed") resolve();
      if (["failed", "cancelled", "stopped"].includes(view.phase)) reject(new Error(view.stop_reason ?? view.phase));
    });
  });
  assert.deepEqual(sent, [[]]);
}));

test("project-scoped imported Character text cannot escape its root", () => {
  const character = { instructions: "Keep references", import_snapshot: { project_root: "/original", rules: [], skills: [] } } as never;
  assert.throws(() => importedCharacterInstructions(character, undefined, []), { code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.character-project" });
  assert.match(importedCharacterInstructions({ ...character as object, import_snapshot: { rules: [], skills: [] } } as never, undefined, []), /Keep references/);
});
