import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentMemoryCaller, AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { MemoryService, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, bindableSpaces, defaultPrefs, switchesOf,
  openMemoryLedger, type MemoryReaderAccess } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { memoryRuntimePolicy, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { openAccess, STORE } from "./fixtures/memory-service-home.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

const person: AgentMemoryCaller & { consumer: "ui"; current_scene: string } = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "ui", person: true, current_scene: "common", purpose: "management" };
const task: AgentMemoryCaller & { consumer: "agent"; current_scene: string } = { ...person, consumer: "agent", person: false, purpose: "task", spaces: ["*", "a"] };
const meta: AgentMemoryMeta = { kind: "convention", source: "manual", approved_by: { by: "person" }, classification: { scenes: ["common"], lifecycle: "long-term" }, applies_when: { spaces: ["a"] } };
/** The same, used everywhere. */
const everywhere: AgentMemoryMeta = { ...meta, applies_when: { spaces: ["*"] } };
const list = (memory: { list(scope: "user", owner: string): Promise<{ memory_id: string; text: string }[]> }) => memory.list(STORE.scope, STORE.owner);
type MemoryOptions = NonNullable<Parameters<typeof createPrologueNodeAdapter>[0]["memory"]>;

type Asked = Parameters<MemoryOptions["authorize"]>[1];
async function fixture(t: TestContext, onAuthorize?: (caller: AgentMemoryCaller, request: Asked) => Promise<boolean>) {
  const home = mkdtempSync(join(tmpdir(), "molis-memory-runtime-policy-"));
  const storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
  for (const key of ["personal", "project-default"]) ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, key, { ...defaultPrefs(), auto: false });
  const projects = new Set(["personal", "a", "b"]);
  let alive = true, registered = true, projectCheck: ((id: string) => Promise<boolean>) | undefined;
  let service!: MemoryService;
  /** 谁能用: the readers switched off, by consumer or plugin. */
  const off = new Set<string>(), access: MemoryReaderAccess = { ...openAccess, mayUse: (_space, reader) => !off.has(reader.consumer) && !off.has(reader.plugin_id ?? "") };
  const owner: MemoryRuntimePolicyOwner = { skipped: () => [], alive: () => alive,
    forgettingPhase: () => service.forgettingPhase(),
    prefsIn: space => { const { scope, project_id } = switchesOf(space); return service.prefsFor(LOCAL_PERSON_ACTOR_ID, scope, project_id); },
    cards: () => ({ access: () => "usual", inFull: false }), lastKnown: () => ({ spaces: [] }), bindableSpaces: (who, automatic) => bindableSpaces(who, { prefsFor: (...of) => service.prefsFor(...of), access, gives: () => true }, automatic),
    projectExists: id => projectCheck ? projectCheck(id) : Promise.resolve(projects.has(id)), deletingProject: () => undefined };
  const options = { ...memoryRuntimePolicy(() => registered ? owner : undefined), promotion: {
    policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
    decide: (caller, request) => service.promotion.decide(caller, request)
    ,
  } } satisfies NonNullable<Parameters<typeof createPrologueNodeAdapter>[0]["memory"]>;
  if (onAuthorize) {
    const authorize = options.authorize;
    options.authorize = async (caller, request, session) => await onAuthorize(caller, request) ? authorize(caller, request, session) : { allowed: false };
  }
  let network = 0;
  t.mock.method(globalThis, "fetch", async () => { network++; throw new Error("Memory policy must not send model requests"); });
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, memory: options,
    modelConfiguration: async () => { throw new Error("No model is needed for policy"); } });
  let adapter!: Awaited<ReturnType<typeof open>>;
  t.after(async () => { await adapter?.close(); ledger.close(); storageOwner.release(); rmSync(home, { recursive: true, force: true }); assert.equal(network, 0); });
  adapter = await open();
  service = new MemoryService({ access, ledger, backend: prologueMemoryBackend(async () => adapter.memory!) });
  return { home, ledger, service, options, projects, owner, off, get adapter() { return adapter; }, bound: (caller: AgentMemoryCaller = person) => adapter.memory!.withCaller(caller),
    save: (id: string, extra: Partial<AgentMemoryMeta> = {}) => adapter.memory!.withCaller(person).write({ ...STORE, text: `Convention ${id}`, origin: "person", operation_id: id, meta: { ...meta, ...extra } }),
    reopen: async () => { await adapter.close(); adapter = await open(); }, closeOwner: () => { alive = false; }, unregister: () => { registered = false; },
    projectCheck: (check: (id: string) => Promise<boolean>) => { projectCheck = check; } };
}

test("WARM-APP-01 production policy accepts the SDK's frozen operation question", async t => {
  let reading = false, batches = 0;
  const deepFrozen = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    assert.equal(Object.isFrozen(value), true);
    for (const child of Object.values(value)) deepFrozen(child);
  };
  const f = await fixture(t, async (_caller, request) => {
    if (!reading) return true;
    batches++; deepFrozen(request);
    assert.equal(Object.getPrototypeOf(request), Object.prototype);
    assert.equal(Object.getPrototypeOf(request.context), Object.prototype);
    for (const place of request.scopes) assert.equal(Object.getPrototypeOf(place), Object.prototype);
    assert.equal(Reflect.set(request.scopes[0]!, "owner", "different-project"), false);
    await Promise.resolve(); return true;
  });
  const plain = await f.save("plain");
  const session = await f.adapter.createSession({ actor_id: person.actor_id, project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    install_id: "coding", role_id: "coding", title: "Frozen read context" });
  const caller: AgentMemoryCaller = { ...person, session_id: session.session_id, facts: { plugins: ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"] } };
  const manager = f.bound(caller);
  const entry = await manager.write({ ...STORE, text: "Session convention", origin: "person", operation_id: "session-frozen",
    meta: { ...meta, classification: { scenes: ["common"], lifecycle: "session" } } });
  reading = true;
  assert.deepEqual((await manager.list(STORE.scope, STORE.owner)).map(one => one.memory_id).sort(),
    [entry.memory_id, plain.memory_id].sort());
  assert.deepEqual((await list(f.bound(task))).map(one => one.text), ["Convention plain"]);
  const checked = batches; assert.ok(checked > 0);
  await manager.list(STORE.scope, STORE.owner); assert.ok(batches > checked, "later calls must authorize independently");
});

test("WARM-APP-01 frozen input retains current preference revocation after the awaited App authority", async t => {
  let revoke = false, change: () => void = () => undefined;
  const f = await fixture(t, async (_caller, request) => {
    if (revoke && request.operation === "read") {
      assert.equal(Object.isFrozen(request), true);
      await Promise.resolve();
      change();
    }
    return true;
  });
  change = () => { savePrefs(f.service, { ...person, consumer: "ui" }, "project", "off"); };
  await f.save("read-revoked");
  assert.equal((await f.bound(task).list(STORE.scope, STORE.owner)).length, 1);
  revoke = true;
  await assert.rejects(f.bound(task).list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" }, "revoked while the App answered: the whole read is refused");
  assert.equal((await f.bound().list(STORE.scope, STORE.owner)).length, 1, "personal management remains independently authorized");
  revoke = false; savePrefs(f.service, { ...person, consumer: "ui" }, "project", "reviewed");
  assert.equal((await f.bound(task).list(STORE.scope, STORE.owner)).length, 1);
});

test("off keeps personal management and deletion but refuses new saves, candidate acceptance and restore", async t => {
  const f = await fixture(t), caller = { ...person, project_id: null }, memory = f.bound(caller);
  const entry = await memory.write({ ...STORE, text: "Use plain language", origin: "person", operation_id: "personal", meta: everywhere });
  const candidate = await f.service.propose({ ...caller, consumer: "ui", operation_id: "proposal" }, { text: "Use concise answers", kind: "preference", basis: "explicit", why: "Person proposed", from: "work" });
  const disabled = await memory.disable({ ...STORE, memory_id: entry.memory_id, expected_version: entry.version, operation_id: "disable", reason: "person" });
  savePrefs(f.service, { ...caller, consumer: "ui" }, "personal", "off");
  assert.equal((await memory.list(STORE.scope, STORE.owner)).length, 1);
  await assert.rejects(memory.write({ ...STORE, text: "New text", origin: "person", operation_id: "off-save", meta: everywhere }), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.service.change({ ...caller, consumer: "ui" }, { action: "enable", memory_id: entry.memory_id, expected_version: disabled.version }), { code: "memory.off" });
  await assert.rejects(f.service.accept({ ...caller, consumer: "ui" }, candidate.candidate_id, { expected_version: candidate.version }), { code: "memory.off" });
  // The store refuses both by itself, whatever the service asked before.
  await assert.rejects(memory.resume({ ...STORE, memory_id: entry.memory_id, expected_version: disabled.version, operation_id: "off-restore" }), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(memory.candidates.accept({ ...STORE, candidate_id: candidate.candidate_id, expected_version: candidate.version, operation_id: "off-accept" }), { code: "MEMORY_SCOPE_DENIED" });
  await memory.remove({ ...STORE, memory_id: entry.memory_id, expected_version: disabled.version, operation_id: "delete" });
  await f.reopen(); assert.deepEqual(await f.bound(caller).list(STORE.scope, STORE.owner), []);
});

test("MEM-20 with form off the assistant still turns a memory off; turning it on again, editing and a reader switched off stay refused", async t => {
  // The form switch governs adding and changing, not forgetting (user 2026-11-12): only a save that takes its target off passes it.
  const f = await fixture(t), assistant: AgentMemoryCaller = { ...person, consumer: "assistant", person: false, purpose: "management", screened: true };
  const memory = f.bound(assistant), prefs = (input: Parameters<typeof savePrefs>[3]) => savePrefs(f.service, { ...person, consumer: "ui" }, "project", input);
  const at = (entry: { memory_id: string; version: number }) => ({ ...STORE, memory_id: entry.memory_id, expected_version: entry.version });
  const [first, third] = [await f.save("form-off-disable"), await f.save("form-off-edit")];
  prefs({ form: false });
  const disabled = await memory.disable({ ...at(first), operation_id: "off-disable", reason: "assistant" });
  assert.ok(disabled.disabled);
  await assert.rejects(memory.resume({ ...at(disabled), operation_id: "off-resume" }), (error: unknown) => error instanceof Error && /form|disabled|denied|policy|not allowed|MEMORY_/i.test(String((error as { code?: string }).code ?? error.message)), "turning it on again is not forgetting");
  await assert.rejects(memory.update({ ...at(third), operation_id: "off-update", change: { text: "Rewritten convention" } }), (error: unknown) => error instanceof Error && /form|disabled|denied|policy|not allowed|MEMORY_/i.test(String((error as { code?: string }).code ?? error.message)), "an edit still needs form");
  f.off.add("assistant");
  await assert.rejects(memory.disable({ ...at(third), operation_id: "off-revoked", reason: "assistant" }), (error: unknown) => error instanceof Error && /denied|policy|not allowed|MEMORY_/i.test(String((error as { code?: string }).code ?? error.message)), "a reader switched off here changes nothing here either");
  // The same refused calls pass once form and the grant are back: what refused them was the switch, nothing else.
  f.off.clear(); prefs({ form: true });
  assert.equal((await memory.resume({ ...at(disabled), operation_id: "on-resume" })).disabled, undefined);
  assert.equal((await memory.update({ ...at(third), operation_id: "on-update", change: { text: "Rewritten convention" } })).text, "Rewritten convention");
});

test("MEM-20 with form off a retried disable passes again, before and after reopening, asking the Authority its first question", async t => {
  // Prologue #113: a replay carries the before state its operation recorded, so the form-off deactivation rule recognises it again.
  // The question names the operation, its scopes and the entry, never its body or state: the retry asks the same one.
  const asked: Asked[] = [];
  const f = await fixture(t, async (caller, request) => {
    if (caller.consumer === "assistant" && caller.change === "disable" && request.operation === "save") asked.push(request);
    return true;
  });
  const assistant: AgentMemoryCaller = { ...person, consumer: "assistant", person: false, purpose: "management", screened: true };
  const at = (entry: { memory_id: string; version: number }) => ({ ...STORE, memory_id: entry.memory_id, expected_version: entry.version });
  const toDisable = await f.save("retry-disable");
  savePrefs(f.service, { ...person, consumer: "ui" }, "project", { form: false });
  const calls = [
    { name: "disable", run: () => f.bound(assistant).disable({ ...at(toDisable), operation_id: "retry-off-disable", reason: "assistant" }) },
  ];
  for (const call of calls) {
    asked.length = 0;
    const first = await call.run();
    const original = asked.splice(0);
    assert.ok(original.length > 0, `${call.name}: the first call asked the Authority`);
    assert.deepEqual(original[0]!.refs?.map(ref => ref.id), [toDisable.memory_id], `${call.name}: it names the entry it turns off`);
    const replayed = async (when: string) => {
      assert.deepEqual(await call.run(), first, `${call.name} ${when}: the retry returns the committed result`);
      const again = asked.splice(0);
      assert.ok(again.length > 0, `${call.name} ${when}: the retry asked the Authority`);
      for (const request of again) assert.deepEqual([request.operation, request.scopes, request.refs], [original[0]!.operation, original[0]!.scopes, original[0]!.refs], `${call.name} ${when}: same question`);
    };
    await replayed("in the same runtime");
    await f.reopen();
    await replayed("after reopening");
  }
});

test("revoking current preferences during project admission prevents the formal commit and survives restart", async t => {
  const f = await fixture(t); let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { release = done; });
  f.projectCheck(async () => { entered(); await gate; return true; });
  const pending = f.save("revoked"); await waiting;
  savePrefs(f.service, { ...person, consumer: "ui" }, "project", "off"); release();
  await assert.rejects(pending, { code: "MEMORY_SCOPE_DENIED" }); await f.reopen(); assert.deepEqual(await f.bound().list(STORE.scope, STORE.owner), []);
});

test("missing owners, deleted projects and unknown actors cannot reuse management grants", async t => {
  const f = await fixture(t); await f.save("before-deletion"); f.projects.delete("a");
  await assert.rejects(f.bound().list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.save("deleted"), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound({ ...person, actor_id: "other" }).write({ scope: "user", owner: "memory:other", text: "Foreign", origin: "person", operation_id: "foreign", meta }), { code: "MEMORY_SCOPE_DENIED" });
  f.projects.add("a"); f.unregister(); await assert.rejects(f.save("missing-owner"), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal(await f.options.callerForSession({ actor_id: "other", project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "coding" }, "session"), undefined);
});

test("the person answers every project's suggestions from anywhere, and an AI sees only its own project's", async t => {
  const f = await fixture(t), global = { ...person, project_id: null };
  const propose = (project_id: string, text: string) => f.service.propose({ ...person, project_id },
    { text, kind: "convention", basis: "explicit", why: "Person proposed", from: "work" });
  const a = await propose("a", "Use pnpm"), b = await propose("b", "Use npm");
  assert.deepEqual((await f.service.candidates(global)).map(one => one.candidate_id).sort(), [a.candidate_id, b.candidate_id].sort());
  assert.deepEqual((await f.service.candidates(task)).map(one => one.candidate_id), [a.candidate_id],
    "an AI is given only the suggestions waiting for the project it works in");
  await assert.rejects(f.service.accept({ ...person, project_id: "b" }, a.candidate_id, { expected_version: a.version }), { code: "memory.not_found" }, "another project's page answers nothing of this one");
  const accepted = await f.service.accept(global, a.candidate_id, { expected_version: a.version });
  assert.deepEqual(accepted.memory?.spaces, ["a"], "accepted from anywhere, it is used where it was suggested");
  assert.equal((await f.service.discard(global, b.candidate_id, b.version)).candidate.state, "discarded");
  await f.reopen();
  assert.deepEqual(await f.service.candidates(global), []);
  assert.deepEqual((await list(f.bound())).map(one => one.text), ["Use pnpm"]);
});

test("Assistant session owners restore the space their session is in without a private plugin namespace", async t => {
  const f = await fixture(t);
  for (const project_id of [PERSONAL_SPACE_PROJECT_ID, "a"]) {
    const session = await f.adapter.createSession({ actor_id: person.actor_id, project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, role_id: "assistant", title: "Assist" });
    const view = await f.adapter.readSession(session), caller = await f.options.callerForSession(view.owner, session.session_id);
    assert.equal(caller?.consumer, "assistant"); assert.equal(caller?.current_scene, "assistant"); assert.equal(caller?.plugin_id, undefined);
    assert.equal(caller?.project_id, project_id);
    assert.equal(await f.options.callerForSession({ ...view.owner, install_id: "other-install" }, session.session_id), undefined);
  }
  f.closeOwner(); assert.equal(await f.options.callerForSession({ actor_id: person.actor_id, project_id: PERSONAL_SPACE_PROJECT_ID,
    plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, "session"), undefined);
});

test("only the real deletion hook clears a missing project, keeping other projects' memories and later retry targets", async t => {
  const { registerMemoryProjectDeletion } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { projectDeletedHooksFor } = await import("@molis-ai/molis-work-app-local-host/testing");
  const f = await fixture(t), original = await f.save("clear-original");
  const other = await f.bound({ ...person, project_id: "b" }).write({ ...STORE, text: "Other project", origin: "person", meta: { ...meta, applies_when: { spaces: ["b"] } }, operation_id: "other-project" });
  const receipt = { deletion_id: "confirmed-deletion", project_id: "a" };
  let release!: () => void, entered!: () => void, first = true;
  const gate = new Promise<void>(done => { release = done; }), pending = new Promise<void>(done => { entered = done; });
  const backend = prologueMemoryBackend(async () => f.adapter.memory!, {
    beforeEffect: async () => { if (first) { first = false; entered(); await gate; } }, assert_current: () => undefined });
  const deletion = registerMemoryProjectDeletion({ homeDirectory: f.home, backend, ledger: f.ledger,
    alive: f.owner.alive, executes: () => true, ready: async () => undefined, projectExists: f.owner.projectExists });
  f.owner.deletingProject = deletion.deletingProject;
  f.projects.delete("a");
  await assert.rejects(projectDeletedHooksFor(f.home).clear("memory", "a"), { code: "memory.forbidden" });
  await assert.rejects(projectDeletedHooksFor(f.home).clear("memory", "a", { ...receipt, project_id: "b" }), { code: "memory.forbidden" });
  savePrefs(f.service, { ...person, consumer: "ui" }, "project", "off");
  const clearing = projectDeletedHooksFor(f.home).clear("memory", "a", receipt); await pending;
  assert.equal(deletion.deletingProject(), undefined, "the in-flight clear grants nothing to another invocation");
  await assert.rejects(f.bound(task).remove({ ...STORE, memory_id: original.memory_id, expected_version: original.version, operation_id: "task-delete" }), { code: "MEMORY_SCOPE_DENIED" });
  release(); assert.equal(await clearing, true);
  assert.equal(deletion.deletingProject(), undefined);
  f.projects.add("a"); savePrefs(f.service, { ...person, consumer: "ui" }, "project", "reviewed");
  assert.deepEqual((await list(f.bound())).map(item => item.memory_id), [other.memory_id]);
  const later = await f.save("after-original-preview");
  f.projects.delete("a"); await projectDeletedHooksFor(f.home).clear("memory", "a", receipt);
  f.projects.add("a");
  assert.deepEqual((await list(f.bound())).map(item => item.memory_id).sort(), [later.memory_id, other.memory_id].sort());
});

test("demo cleanup keeps its operation after a failed dispatch and starts a new one only after completion", async t => {
  const { registerMemoryProjectDeletion } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { projectDeletedHooksFor } = await import("@molis-ai/molis-work-app-local-host/testing");
  const f = await fixture(t); await f.save("demo-original");
  let refuse = true;
  const backend = prologueMemoryBackend(async () => f.adapter.memory!, {
    beforeEffect: async () => { if (refuse) throw new Error("controlled cleanup failure"); }, assert_current: () => undefined });
  const deletion = registerMemoryProjectDeletion({ homeDirectory: f.home, backend, ledger: f.ledger,
    alive: f.owner.alive, executes: () => true, ready: async () => undefined, projectExists: f.owner.projectExists });
  f.owner.deletingProject = deletion.deletingProject;
  await assert.rejects(projectDeletedHooksFor(f.home).clear("memory", "a"), { message: "controlled cleanup failure" });
  const first = f.ledger.task("project-delete", person.actor_id, "a")?.body;
  assert.ok(first && typeof first === "object" && "operation_id" in first && "complete" in first && first.complete === false);
  refuse = false; await projectDeletedHooksFor(f.home).clear("memory", "a");
  assert.deepEqual(f.ledger.task("project-delete", person.actor_id, "a")?.body, { operation_id: first.operation_id, complete: true });
  assert.deepEqual(await f.bound().list(STORE.scope, STORE.owner), []);
  await f.save("new-demo"); await projectDeletedHooksFor(f.home).clear("memory", "a");
  assert.notDeepEqual(f.ledger.task("project-delete", person.actor_id, "a")?.body, { operation_id: first.operation_id, complete: true });
  assert.deepEqual(await f.bound().list(STORE.scope, STORE.owner), []);
});


test("candidate sources resolve through the same trusted caller and foreign or absent bindings read no originals", async t => {
  const f = await fixture(t), calls: string[] = [];
  let sourceCurrent = true;
  const original = { event_id: "person-input", version: "1", speaker: { kind: "person" as const, id: person.actor_id },
    derivation: "original" as const, occurred_at_ms: 1000, text: "For this project use pnpm." };
  f.options.sources = {
    async resolve(caller, request) {
      if (caller.project_id !== "a") return [];
      assert.equal(caller.actor_id, person.actor_id); assert.equal(caller.person, true);
      assert.equal(caller.consumer, "ui"); assert.equal(request.target.owner, STORE.owner);
      calls.push("resolve"); return sourceCurrent ? [original] : [];
    },
    async check(caller, request) {
      assert.equal(caller.actor_id, person.actor_id); assert.equal(caller.project_id, "a");
      calls.push("check"); return sourceCurrent && request.identities.every(one => one.event_id === original.event_id && one.version === original.version);
    },
  };
  await f.reopen();
  const proposal = { ...STORE, text: "Use pnpm", origin: "person", meta,
    sources: [{ event_id: original.event_id, version: original.version }], expected_version: 0 as const, operation_id: "bound-source" };
  const candidate = await f.bound().candidates.propose(proposal);
  assert.deepEqual(candidate.sources?.map(one => [one.event_id, one.version, one.speaker.kind]), [[original.event_id, "1", "person"]]);
  assert.ok(calls.includes("resolve")); assert.ok(calls.includes("check"));
  const before = calls.length;
  await assert.rejects(f.adapter.memory!.candidates.propose({ ...proposal, operation_id: "no-caller" }), { code: "agent.capability_unavailable" });
  await assert.rejects(f.bound({ ...person, project_id: "b" }).candidates.propose({ ...proposal, operation_id: "foreign-caller" }), { code: "MEMORY_NOT_ACCEPTED" }, "the source's owner answers for the project the source is in");
  assert.equal(calls.length, before, "rejected identities are given no text");
  sourceCurrent = false;
  await assert.rejects(f.bound().candidates.propose({ ...proposal, operation_id: "withdrawn" }), { code: "MEMORY_NOT_ACCEPTED" });
  assert.deepEqual((await f.bound().candidates.list(STORE.scope, STORE.owner)).map(one => one.candidate_id), [candidate.candidate_id]);
});


test("source use alone grants neither candidate context nor unrelated reads when task recall is off", async t => {
  const f = await fixture(t); await f.save("formal-retained");
  const candidate = await f.bound().candidates.propose({ ...STORE, text: "Keep reports concise", origin: "person",
    meta, expected_version: 0, operation_id: "candidate-management" });
  savePrefs(f.service, { ...person, consumer: "ui" }, "project", { task_recall: false });
  const learner: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "assistant",
    current_scene: "common", purpose: "management", source_use: "learning" };
  await assert.rejects(f.bound(learner).candidates.list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" }, "read∩form tightening: source use is not a general candidate body grant");
  await assert.rejects(f.bound(learner).list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" }, "the candidate grant is not formal memory access");
  await assert.rejects(f.bound({ ...learner, purpose: "task" }).candidates.list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" },
    "a task caller cannot turn a candidate query into management");
  for (const other of [{ ...learner, source_use: undefined }, { ...learner, source_use: "explicit" as const }, { ...learner, project_id: "b" }]) {
    await assert.rejects(f.bound(other).candidates.list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" });
  }
  for (const override of [{ form: false }, { learn_from_work: false }, { enabled: false }]) {
    savePrefs(f.service, { ...person, consumer: "ui" }, "project", { ...defaultPrefs(), auto: false, task_recall: false, ...override });
    await assert.rejects(f.bound(learner).candidates.list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" });
  }
  savePrefs(f.service, { ...person, consumer: "ui" }, "project", "reviewed"); await f.reopen();
  assert.equal((await f.bound().candidates.list(STORE.scope, STORE.owner))[0]?.version, candidate.version);
  assert.equal((await f.bound().list(STORE.scope, STORE.owner)).length, 1, "permission probes never modify persistent values");
});

test("candidate receipt reads bind the exact suggestion and version without granting ordinary lists", async t => {
  const f = await fixture(t);
  const first = await f.bound().candidates.propose({ ...STORE, text: "Keep releases staged", origin: "person",
    meta, expected_version: 0, operation_id: "receipt-first" });
  const second = await f.bound().candidates.propose({ ...STORE, text: "Keep reports concise", origin: "person",
    meta, expected_version: 0, operation_id: "receipt-second" });
  const caller: AgentMemoryCaller = { actor_id: person.actor_id, project_id: "a", consumer: "assistant", current_scene: "common",
    purpose: "management", source_use: "learning", spaces: ["a"] };
  const lookup = { ...STORE, candidate_id: first.candidate_id };
  for (const source_use of ["learning", "explicit"] as const) {
    await assert.rejects(f.bound({ ...caller, source_use }).candidates.list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" });
    await assert.rejects(f.bound({ ...caller, source_use }).candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  }
  const receipt = { purpose: "formation-receipt" as const, candidate_id: first.candidate_id, version: first.version };
  const bound = f.bound({ ...caller, candidate_access: receipt });
  assert.equal((await bound.candidates.get(lookup))?.candidate_id, first.candidate_id);
  await assert.rejects(bound.candidates.list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" },
    "a receipt is for exact get, never a listing grant");
  await assert.rejects(bound.candidates.get({ ...lookup, candidate_id: second.candidate_id }), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound({ ...caller, candidate_access: { ...receipt, version: first.version + 1 } }).candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(bound.candidates.get({ ...lookup, owner: "memory:someone-else" }), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(bound.candidates.get({ ...lookup, candidate_id: "unknown-candidate" }), { code: "MEMORY_SCOPE_DENIED" }, "a scoped read authorizes the named identity before lookup");
  savePrefs(f.service, { ...person, consumer: "ui" }, "project", { form: false });
  await assert.rejects(bound.candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal((await f.bound().candidates.list(STORE.scope, STORE.owner)).length, 2, "the person still manages both unchanged candidates");
});

test("a plugin's AI gets its own namespace and the open one, and a project's facts and experiences", async t => {
  const f = await fixture(t), plugin = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  await f.save("coding", { classification: { scenes: ["coding"], lifecycle: "long-term" } });
  await f.save("assistant", { classification: { scenes: ["assistant"], lifecycle: "long-term" } });
  await f.save("own", { namespace: plugin }); await f.save("foreign", { namespace: "other.plugin" });
  await f.save("fact", { kind: "fact" }); await f.save("experience", { kind: "experience" });
  const coding: AgentMemoryCaller = { ...task, current_scene: "coding", plugin_id: plugin };
  const texts = async (who: AgentMemoryCaller) => (await f.bound(who).recall({ ...STORE, text: "Convention" })).map(hit => hit.entry.text).sort();
  // BL-1073 (user 2026-11-12) and decision 139: a plugin's project default adds the project's facts and experiences.
  // Which AI noted one settles nothing: the Assistant's is there too, another plugin's own namespace is not.
  assert.deepEqual(await texts(coding), ["Convention assistant", "Convention coding", "Convention experience", "Convention fact", "Convention own"]);
  assert.deepEqual(await texts({ ...coding, spaces: ["*"] }), [], "a round not bound to the project gets none of it");
  await assert.rejects(f.bound({ ...coding, spaces: ["b"] }).list(STORE.scope, STORE.owner), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound(coding).write({ ...STORE, text: "Cross-project fact", origin: "person", meta: { ...meta, kind: "fact", applies_when: { spaces: ["b"] } }, operation_id: "foreign-project" }), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound(coding).write({ ...STORE, text: "Cross-project experience", origin: "person", meta: { ...meta, kind: "experience", applies_when: { spaces: ["b"] } }, operation_id: "foreign-lesson" }), { code: "MEMORY_SCOPE_DENIED" });
  f.off.add(plugin);
  await assert.rejects(f.bound(coding).recall({ ...STORE, text: "Convention" }), { code: "MEMORY_SCOPE_DENIED" });
});

test("a Character's memory reaches only the round that Character carries; background sessions do not invent one", async t => {
  const f = await fixture(t), id = "reviewer";
  await f.save("reviewer", { applies_when: { spaces: ["a"], characters: [id] } });
  assert.equal((await list(f.bound({ ...task, character_id: id }))).length, 1);
  for (const who of [{ ...task, character_id: "other" }, task]) assert.deepEqual(await list(f.bound(who)), []);
  const session = await f.adapter.createSession({ actor_id: person.actor_id, project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "coding", role_id: "coding", title: "Code" });
  const view = await f.adapter.readSession(session), restored = await f.options.callerForSession(view.owner, session.session_id);
  assert.equal(restored?.current_scene, "coding"); assert.equal(restored?.character_id, undefined);
  await assert.rejects(list(f.bound(restored!)), { code: "MEMORY_SCOPE_DENIED" }, "nor does it bind any space by itself");
  f.projects.delete("a"); assert.equal(await f.options.callerForSession(view.owner, session.session_id), undefined);
});

test("QEA-52 · a suggestion kept for a Character is the person's to read and settle, and no AI's", async t => {
  const f = await fixture(t);
  const pending = await f.service.propose({ ...task, character: { id: "reviewer", title: "Reviewer" }, operation_id: "role-proposal" },
    { character_id: "reviewer", text: "审查先看实际写入", kind: "convention", basis: "inferred", why: "Review practice", from: "extraction" });
  assert.deepEqual([pending.spaces, pending.character_id], [["a"], "reviewer"]);
  const target = { ...STORE, candidate_id: pending.candidate_id };
  assert.equal((await f.bound().candidates.get(target))?.candidate_id, pending.candidate_id);
  for (const who of [{ ...task, purpose: "management" as const }, { ...task, purpose: "management" as const, character_id: "reviewer" }, { ...task, project_id: "b", spaces: ["b"], purpose: "management" as const }])
    await assert.rejects(f.bound(who).candidates.get(target), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.service.accept({ ...task, character: { id: "reviewer", title: "Reviewer" } }, pending.candidate_id), { code: "memory.forbidden" });
  const accepted = await f.service.accept({ ...person }, pending.candidate_id, { expected_version: pending.version });
  assert.deepEqual([accepted.memory?.spaces, accepted.memory?.character_id], [["a"], "reviewer"], "taken, it is still that Character's in that project");
});
