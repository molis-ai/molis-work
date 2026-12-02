import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentMemoryCaller, AgentMemoryMeta } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PERSONAL_OWNER, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { MemoryService, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, characterOwner, defaultPrefs } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner, initializeMemoryForgetting, openMemoryLedger } from "@molis-ai/molis-work-storage";
import { memoryRuntimePolicy, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host";

const person: AgentMemoryCaller & { consumer: "ui"; current_scene: string } = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "ui", person: true, current_scene: "common", purpose: "management" };
const task: AgentMemoryCaller & { consumer: "agent"; current_scene: string } = { ...person, consumer: "agent", person: false, purpose: "task" };
const meta: AgentMemoryMeta = { kind: "convention", source: "manual", approved_by: { by: "person" }, classification: { scenes: ["common"], lifecycle: "long-term" } };
type MemoryOptions = NonNullable<Parameters<typeof createPrologueNodeAdapter>[0]["memory"]>;

async function fixture(t: TestContext, onAuthorize?: MemoryOptions["authorize"]) {
  const home = mkdtempSync(join(tmpdir(), "molis-memory-runtime-policy-"));
  const storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  initializeMemoryForgetting({ homeDirectory: home, storageOwner, assertCurrent() {} });
  const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
  for (const key of ["personal", "project-default"]) ledger.savePrefs(LOCAL_PERSON_ACTOR_ID, key, defaultPrefs(key === "personal" ? "personal" : "project", "reviewed"));
  const projects = new Set(["a", "b"]);
  let alive = true, registered = true, projectCheck: ((id: string) => Promise<boolean>) | undefined;
  let service!: MemoryService;
  const owner: MemoryRuntimePolicyOwner = { alive: () => alive,
    forgettingPhase: () => service.forgettingPhase(),
    prefsFor: (scope, project) => service.prefsFor(LOCAL_PERSON_ACTOR_ID, scope, project),
    owners: project => ledger.owners(project), candidateOwners: project => ledger.candidateOwners(project),
    projectExists: id => projectCheck ? projectCheck(id) : Promise.resolve(projects.has(id)), deletingProject: () => undefined };
  const options = { ...memoryRuntimePolicy(() => registered ? owner : undefined), promotion: {
    policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
    decide: (caller, request) => service.promotion.decide(caller, request),
    undo: { prepare: (caller, request) => service.promotion.undo.prepare(caller, request),
      record: (caller, request) => service.promotion.undo.record(caller, request) },
  } } satisfies NonNullable<Parameters<typeof createPrologueNodeAdapter>[0]["memory"]>;
  if (onAuthorize) {
    const authorize = options.authorize, authorizeEach = options.authorizeEach!;
    options.authorize = async (caller, requests) => await onAuthorize(caller, requests) && authorize(caller, requests);
    // Read pages reach the App through authorizeEach (BL-1072): the same awaited App authority, so the same hook.
    options.authorizeEach = async (caller, requests) => await onAuthorize(caller, requests) ? authorizeEach(caller, requests) : requests.map(() => false);
  }
  let network = 0;
  t.mock.method(globalThis, "fetch", async () => { network++; throw new Error("Memory policy must not send model requests"); });
  const open = () => createPrologueNodeAdapter({ app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner, memory: options,
    modelConfiguration: async () => { throw new Error("No model is needed for policy"); } });
  let adapter!: Awaited<ReturnType<typeof open>>;
  t.after(async () => { await adapter?.close(); ledger.close(); storageOwner.release(); rmSync(home, { recursive: true, force: true }); assert.equal(network, 0); });
  adapter = await open();
  service = new MemoryService({ ledger, backend: prologueMemoryBackend(async () => adapter.memory!) });
  return { home, ledger, service, options, projects, owner, get adapter() { return adapter; }, bound: (caller: AgentMemoryCaller = person) => adapter.memory!.withCaller(caller),
    save: (id: string, extra: Partial<AgentMemoryMeta> = {}) => adapter.memory!.withCaller(person).write({ scope: "project", owner: "a", text: `Convention ${id}`, origin: "person", operation_id: id, meta: { ...meta, ...extra } }),
    reopen: async () => { await adapter.close(); adapter = await open(); }, closeOwner: () => { alive = false; }, unregister: () => { registered = false; },
    projectCheck: (check: (id: string) => Promise<boolean>) => { projectCheck = check; } };
}

test("WARM-APP-01 production policy explicitly accepts frozen list input with ordinary Session and facts prototypes", async t => {
  let reading = false, batches = 0;
  const deepFrozen = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    assert.equal(Object.isFrozen(value), true);
    for (const child of Object.values(value)) deepFrozen(child);
  };
  const f = await fixture(t, async (_caller, requests) => {
    if (!reading) return true;
    batches++; deepFrozen(requests);
    for (const request of requests) {
      assert.equal(Object.getPrototypeOf(request), Object.prototype);
      assert.equal(Object.getPrototypeOf(request.context), Object.prototype);
      assert.equal(Object.getPrototypeOf(request.target.classification), Object.prototype);
      if (request.context.sessionRef) assert.equal(Object.getPrototypeOf(request.context.sessionRef), Object.prototype);
      if (request.context.facts) assert.equal(Object.getPrototypeOf(request.context.facts), Object.prototype);
      assert.equal(Reflect.set(request.target, "owner", "different-project"), false);
    }
    await Promise.resolve(); return true;
  });
  assert.equal(f.options.readInput, "frozen");
  const plain = await f.save("plain");
  const session = await f.adapter.createSession({ actor_id: person.actor_id, project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    install_id: "coding", workspace: "none", role_id: "coding", title: "Frozen read context" });
  const caller: AgentMemoryCaller = { ...person, session_id: session.session_id, facts: { plugins: ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"] } };
  const manager = f.bound(caller);
  const entry = await manager.write({ scope: "project", owner: "a", text: "Session convention", origin: "person", operation_id: "session-frozen",
    meta: { ...meta, classification: { scenes: ["common"], lifecycle: "session" } } });
  reading = true;
  assert.deepEqual((await manager.list("project", "a")).map(one => one.memory_id).sort(),
    [entry.memory_id, plain.memory_id].sort());
  assert.deepEqual((await f.bound(task).list("project", "a")).map(one => one.text), ["Convention plain"]);
  const checked = batches; assert.ok(checked > 0);
  await manager.list("project", "a"); assert.ok(batches > checked, "later calls must authorize independently");
});

test("WARM-APP-01 frozen input retains current preference revocation after the awaited App authority", async t => {
  let revoke = false, change: () => void = () => undefined;
  const f = await fixture(t, async (_caller, requests) => {
    if (revoke && requests.some(request => request.action === "read")) {
      assert.equal(Object.isFrozen(requests), true);
      await Promise.resolve();
      change();
    }
    return true;
  });
  change = () => { f.service.savePrefs({ ...person, consumer: "ui" }, "project", "off"); };
  await f.save("read-revoked");
  assert.equal((await f.bound(task).list("project", "a")).length, 1);
  revoke = true;
  assert.deepEqual(await f.bound(task).list("project", "a"), []);
  assert.equal((await f.bound().list("project", "a")).length, 1, "personal management remains independently authorized");
  revoke = false; f.service.savePrefs({ ...person, consumer: "ui" }, "project", "reviewed");
  assert.equal((await f.bound(task).list("project", "a")).length, 1);
});

test("off keeps personal management and deletion but refuses new saves, candidate acceptance and restore", async t => {
  const f = await fixture(t), caller = { ...person, project_id: null }, memory = f.bound(caller);
  const entry = await memory.write({ scope: "user", owner: person.actor_id, text: "Use plain language", origin: "person", operation_id: "personal", meta });
  const candidate = await memory.candidates.propose({ scope: "user", owner: person.actor_id, text: "Use concise answers", origin: "person", meta, expected_version: 0, operation_id: "proposal" });
  const disabled = await memory.disable({ scope: "user", owner: person.actor_id, memory_id: entry.memory_id, expected_version: entry.version, operation_id: "disable", reason: "person" });
  f.service.savePrefs({ ...caller, consumer: "ui" }, "personal", "off");
  assert.equal((await memory.list("user", person.actor_id)).length, 1);
  await assert.rejects(memory.write({ scope: "user", owner: person.actor_id, text: "New text", origin: "person", operation_id: "off-save", meta }));
  await assert.rejects(memory.resume({ scope: "user", owner: person.actor_id, memory_id: entry.memory_id, expected_version: disabled.version, operation_id: "off-restore" }));
  await assert.rejects(memory.candidates.accept({ scope: "user", owner: person.actor_id, candidate_id: candidate.candidate_id, expected_version: candidate.version, operation_id: "off-accept" }));
  await memory.remove({ scope: "user", owner: person.actor_id, memory_id: entry.memory_id, expected_version: disabled.version, operation_id: "delete" });
  await f.reopen(); assert.deepEqual(await f.bound(caller).list("user", person.actor_id), []);
});

test("MEM-20 with form off the assistant still turns a memory off; turning it on again, editing and a consumer without its grant stay refused", async t => {
  // The form switch governs adding and changing, not forgetting (user 2026-11-12): only a save that takes its target off passes it.
  const f = await fixture(t), assistant: AgentMemoryCaller = { ...person, consumer: "assistant", person: false, purpose: "management" };
  const memory = f.bound(assistant), prefs = (input: Parameters<MemoryService["savePrefs"]>[2]) => f.service.savePrefs({ ...person, consumer: "ui" }, "project", input);
  const at = (entry: { memory_id: string; version: number }) => ({ scope: "project" as const, owner: "a", memory_id: entry.memory_id, expected_version: entry.version });
  const [first, second, third] = [await f.save("form-off-disable"), await f.save("form-off-pause"), await f.save("form-off-edit")];
  prefs({ form: false });
  const disabled = await memory.disable({ ...at(first), operation_id: "off-disable", reason: "assistant" });
  const paused = await memory.pause({ ...at(second), operation_id: "off-pause", reason: "assistant" });
  assert.ok(disabled.disabled && paused.paused);
  await assert.rejects(memory.resume({ ...at(disabled), operation_id: "off-resume" }), undefined, "turning it on again is not forgetting");
  await assert.rejects(memory.update({ ...at(third), operation_id: "off-update", change: { text: "Rewritten convention" } }), undefined, "an edit still needs form");
  prefs({ form: false, consumers: { assistant: false } });
  await assert.rejects(memory.disable({ ...at(third), operation_id: "off-revoked", reason: "assistant" }), undefined, "the consumer's own grant still applies");
  // The same refused calls pass once form and the grant are back: what refused them was the switch, nothing else.
  prefs({ form: true, consumers: { assistant: true } });
  assert.equal((await memory.resume({ ...at(disabled), operation_id: "on-resume" })).disabled, undefined);
  assert.equal((await memory.update({ ...at(third), operation_id: "on-update", change: { text: "Rewritten convention" } })).text, "Rewritten convention");
});

test("MEM-20 with form off a retried pause or disable passes again, before and after reopening, asking the Authority its first question", async t => {
  // Prologue #113: a replay carries the before state its operation recorded, so the form-off deactivation rule recognises it again.
  type Asked = { target: unknown; before?: { paused?: boolean; disabled?: boolean } };
  const asked: Asked[] = [];
  const f = await fixture(t, async (caller, requests) => {
    if (caller.consumer === "assistant") asked.push(...(requests as readonly (Asked & { action: string; target: { paused?: boolean; disabled?: boolean } })[])
      .filter(request => request.action === "save" && request.before !== undefined && (request.target.paused || request.target.disabled)));
    return true;
  });
  const assistant: AgentMemoryCaller = { ...person, consumer: "assistant", person: false, purpose: "management" };
  const at = (entry: { memory_id: string; version: number }) => ({ scope: "project" as const, owner: "a", memory_id: entry.memory_id, expected_version: entry.version });
  const [toPause, toDisable, pausedFirst] = [await f.save("retry-pause"), await f.save("retry-disable"), await f.save("retry-paused-disable")];
  const earlier = await f.bound(assistant).pause({ ...at(pausedFirst), operation_id: "retry-earlier-pause", reason: "assistant" });
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { form: false });
  const calls = [
    { name: "pause", run: () => f.bound(assistant).pause({ ...at(toPause), operation_id: "retry-off-pause", reason: "assistant" }), before: { paused: false, disabled: false } },
    { name: "disable", run: () => f.bound(assistant).disable({ ...at(toDisable), operation_id: "retry-off-disable", reason: "assistant" }), before: { paused: false, disabled: false } },
    { name: "disable after pause", run: () => f.bound(assistant).disable({ ...at(earlier), operation_id: "retry-off-paused-disable", reason: "assistant" }), before: { paused: true, disabled: false } },
  ];
  for (const call of calls) {
    asked.length = 0;
    const first = await call.run();
    const original = asked.splice(0);
    assert.ok(original.length > 0, `${call.name}: the first call asked the Authority`);
    assert.deepEqual({ paused: original[0]!.before!.paused === true, disabled: original[0]!.before!.disabled === true }, call.before, `${call.name}: first before`);
    const replayed = async (when: string) => {
      assert.deepEqual(await call.run(), first, `${call.name} ${when}: the retry returns the committed result`);
      const again = asked.splice(0);
      assert.ok(again.length > 0, `${call.name} ${when}: the retry asked the Authority`);
      for (const request of again) assert.deepEqual({ target: request.target, before: request.before }, { target: original[0]!.target, before: original[0]!.before }, `${call.name} ${when}: same question`);
    };
    await replayed("in the same runtime");
    await f.reopen();
    await replayed("after reopening");
  }
});

test("mixed on/off scope queries remain admitted while canonical task reads use current consumer switches", async t => {
  const f = await fixture(t); await f.save("project");
  await f.bound().write({ scope: "user", owner: person.actor_id, text: "Private convention", origin: "person", operation_id: "personal", meta });
  f.service.savePrefs({ ...person, consumer: "ui" }, "personal", "off");
  const query = await f.options.authorizeRecall(task, { appId: "io.molis.work", context: { consumer: "agent", currentScene: "common", purpose: "task" },
    scopes: [{ scope: "user", owner: person.actor_id }, { scope: "project", owner: "a" }], readMode: "task", filter: {} });
  assert.equal(query.allowed, true); assert.equal(query.storageCost, "redacted");
  await assert.rejects(f.bound(task).recall({ scope: "user", owner: person.actor_id, text: "convention" }), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal((await f.bound(task).recall({ scope: "project", owner: "a", text: "Convention" })).length, 1);
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", "manual");
  await assert.rejects(f.bound(task).recall({ scope: "project", owner: "a", text: "Convention" }), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal((await f.bound().list("project", "a")).length, 1);
});

test("all-off scope queries refuse task and explicit admission while management stays available", async t => {
  const f = await fixture(t); await f.save("retained");
  f.service.savePrefs({ ...person, consumer: "ui" }, "personal", "off");
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", "off");
  for (const readMode of ["task", "explicit"] as const) {
    const caller = readMode === "task" ? task : person;
    const query = await f.options.authorizeRecall(caller, { appId: "io.molis.work",
      context: { consumer: caller.consumer, currentScene: caller.current_scene, purpose: caller.purpose },
      scopes: [{ scope: "user", owner: person.actor_id }, { scope: "project", owner: "a" }], readMode, filter: {} });
    assert.equal(query.allowed, false);
  }
  await assert.rejects(f.bound(task).recall({ scope: "project", owner: "a", text: "Convention" }), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal((await f.bound().list("project", "a")).length, 1);
});

test("the trusted scene, plugin kinds and namespace intersect without granting a foreign project", async t => {
  const f = await fixture(t);
  await f.save("coding", { classification: { scenes: ["coding"], lifecycle: "long-term" } });
  await f.save("assistant", { classification: { scenes: ["assistant"], lifecycle: "long-term" } });
  await f.save("own", { namespace: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }); await f.save("foreign", { namespace: "other.plugin" });
  await f.save("fact", { kind: "fact" }); await f.save("experience", { kind: "experience" });
  const coding: AgentMemoryCaller = { ...task, current_scene: "coding", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  const texts = (await f.bound(coding).recall({ scope: "project", owner: "a", text: "Convention" })).map(hit => hit.entry.text).sort();
  // BL-1073 (user 2026-11-12): a plugin's project default adds the project's approved facts; experience stays out.
  assert.deepEqual(texts, ["Convention coding", "Convention fact", "Convention own"]);
  await f.bound(person).write({ scope: "user", owner: LOCAL_PERSON_ACTOR_ID, text: "Convention personal fact", origin: "person", operation_id: "personal-fact", meta: { ...meta, kind: "fact" } });
  await f.bound(person).write({ scope: "user", owner: LOCAL_PERSON_ACTOR_ID, text: "Convention personal habit", origin: "person", operation_id: "personal-convention", meta: { ...meta, kind: "convention" } });
  assert.deepEqual((await f.bound(coding).recall({ scope: "user", owner: LOCAL_PERSON_ACTOR_ID, text: "Convention" })).map(hit => hit.entry.text), ["Convention personal habit"],
    "the plugin reads the person's conventions, so the missing personal fact is its kind being held back, not the scope");
  assert.deepEqual(await f.bound(coding).list("project", "b"), []);
  await assert.rejects(f.bound(coding).write({ scope: "project", owner: "b", text: "Cross-project", origin: "person", meta, operation_id: "foreign-project" }));
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { plugins: { "4195638c-0ef3-4d89-9f95-e97baad5e8c8": { allowed: false, kinds: ["convention"] } } });
  await assert.rejects(f.bound(coding).recall({ scope: "project", owner: "a", text: "Convention" }), { code: "MEMORY_SCOPE_DENIED" });
});

test("revoking current preferences during project admission prevents the formal commit and survives restart", async t => {
  const f = await fixture(t); let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { release = done; });
  f.projectCheck(async () => { entered(); await gate; return true; });
  const pending = f.save("revoked"); await waiting;
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", "off"); release();
  await assert.rejects(pending); await f.reopen(); assert.deepEqual(await f.bound().list("project", "a"), []);
});

test("missing owners, deleted projects and unknown actors cannot reuse management grants", async t => {
  const f = await fixture(t); await f.save("before-deletion"); f.projects.delete("a");
  assert.deepEqual(await f.bound().list("project", "a"), []);
  await assert.rejects(f.save("deleted"));
  await assert.rejects(f.bound({ ...person, actor_id: "other" }).write({ scope: "user", owner: "other", text: "Foreign", origin: "person", operation_id: "foreign", meta }));
  f.projects.add("a"); f.unregister(); await assert.rejects(f.save("missing-owner"));
  assert.equal(await f.options.callerForSession({ actor_id: "other", project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "coding" }, "session"), undefined);
});

test("only recorded character membership authorizes a task; background sessions do not invent it", async t => {
  const f = await fixture(t), id = "reviewer", owner = characterOwner("a", id);
  f.ledger.noteOwner({ scope: "character", owner, project_id: "a", title: "Reviewer", subject: id });
  await f.bound().write({ scope: "character", owner, text: "Review in small steps", origin: "person", operation_id: "character", meta });
  assert.equal((await f.bound({ ...task, character_id: id }).list("character", owner)).length, 1);
  assert.deepEqual(await f.bound({ ...task, character_id: "other" }).list("character", owner), []);
  const session = await f.adapter.createSession({ actor_id: person.actor_id, project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "coding", workspace: "none", role_id: "coding", title: "Code" });
  const view = await f.adapter.readSession(session), restored = await f.options.callerForSession(view.owner, session.session_id);
  assert.equal(restored?.current_scene, "coding"); assert.equal(restored?.character_id, undefined);
  assert.deepEqual(await f.bound(restored!).list("character", owner), []);
  f.projects.delete("a"); assert.equal(await f.options.callerForSession(view.owner, session.session_id), undefined);
});

test("a trusted current Character can start with an empty scope without blocking other recall scopes", async t => {
  const f = await fixture(t), owner = characterOwner("a", "reviewer");
  const caller = { ...task, character_id: "reviewer" };
  const request = { appId: "io.molis.work", context: { consumer: "agent", currentScene: "common", purpose: "task" as const },
    scopes: [{ scope: "project" as const, owner: "a" }, { scope: "character" as const, owner }], readMode: "task" as const, filter: {} };
  assert.deepEqual(f.ledger.owners("a"), []);
  assert.equal((await f.options.authorizeRecall(caller, request)).allowed, true);
  assert.deepEqual(await f.bound(caller).recall({ scope: "character", owner, text: "Review" }), []);
  for (const other of [{ ...caller, character_id: "different" }, { ...caller, character_id: undefined }, { ...caller, project_id: "b" }]) {
    assert.equal((await f.options.authorizeRecall(other, request)).allowed, false);
  }
  f.ledger.noteOwner({ scope: "character", owner, project_id: "a", title: "Conflicting owner", subject: "different" });
  assert.equal((await f.options.authorizeRecall(caller, request)).allowed, false);
});

test("global personal candidate management binds each ledger-owned project without widening task callers", async t => {
  const f = await fixture(t), global = { ...person, project_id: null };
  const propose = (project_id: string, text: string) => f.service.propose({ ...person, project_id },
    { scope: "project", text, kind: "convention", basis: "explicit", why: "Person proposed", from: "work" });
  const a = await propose("a", "Use pnpm"), b = await propose("b", "Use npm");
  assert.deepEqual((await f.service.candidates(global, { scope: "all", anywhere: true })).map(one => one.candidate_id).sort(), [a.candidate_id, b.candidate_id].sort());
  assert.deepEqual((await f.service.candidates(task, { scope: "all", anywhere: true })).map(one => one.candidate_id), [a.candidate_id],
    "task candidate results stay in their own authorized project; anywhere cannot expose the other project's candidate");
  await assert.rejects(f.service.accept({ ...person, project_id: "b" }, a.candidate_id, { expected_version: a.version }));
  const accepted = await f.service.accept(global, a.candidate_id, { expected_version: a.version });
  assert.equal(accepted.memory?.project_id, "a");
  assert.equal((await f.service.discard(global, b.candidate_id, b.version)).candidate.state, "discarded");
  await f.reopen();
  assert.deepEqual(await f.service.candidates(global, { scope: "all", anywhere: true }), []);
  assert.equal((await f.bound().list("project", "a"))[0]?.text, "Use pnpm");
  assert.deepEqual(await f.bound({ ...person, project_id: "b" }).list("project", "b"), []);
});

test("QEA-52 · candidate-only character management grants only the person's candidate read and deletion in the recorded project", async t => {
  const f = await fixture(t), owner = characterOwner("a", "reviewer");
  const pending = await f.service.propose({ ...task, character: { id: "reviewer", title: "Reviewer" }, operation_id: "role-proposal" },
    { scope: "character", text: "审查先看实际写入", kind: "convention", basis: "inferred", why: "Review practice", from: "extraction" });
  assert.deepEqual(f.ledger.owners("a"), []);
  const target = { scope: "character" as const, owner, candidate_id: pending.candidate_id };
  assert.equal((await f.bound().candidates.get(target))?.candidate_id, pending.candidate_id);
  await assert.rejects(f.bound({ ...person, project_id: "b" }).candidates.get(target), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound({ ...task, purpose: "management" }).candidates.get(target), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound().write({ scope: "character", owner, text: "不能借候选归属写正式记忆", origin: "person", operation_id: "formal-denied", meta }), { code: "MEMORY_SCOPE_DENIED" });
  await assert.rejects(f.bound().candidates.accept({ ...target, expected_version: 1, operation_id: "accept-denied" }), { code: "MEMORY_SCOPE_DENIED" });
  const request = { appId: "io.molis.work", context: { consumer: "ui", currentScene: "common", purpose: "management" as const }, action: "delete" as const,
    target: { scope: "character", owner, ref: { kind: "memory-candidate" as const, id: pending.candidate_id, revision: 1 }, version: 1, createdAtMs: 1, identityKnown: true } };
  assert.equal(await f.options.authorize(person, [{ ...request, before: { ...request.target, owner: characterOwner("b", "reviewer") } }]), false,
    "before and target each require their own actual project ownership");
  const expired = await f.bound().candidates.expire({ ...target, expected_version: 1, operation_id: "expire-role" });
  assert.equal(expired.state, "expired"); assert.equal(expired.version, 2);
});

test("an app or session scope cannot reuse a recorded character owner", async t => {
  const f = await fixture(t), owner = characterOwner("a", "reviewer");
  f.ledger.noteOwner({ scope: "character", owner, project_id: "a", title: "Reviewer", subject: "reviewer" });
  for (const scope of ["app", "session"] as const) {
    assert.equal(await f.options.authorize(person, [{ appId: "io.molis.work", context: { consumer: "ui", currentScene: "common", purpose: "management" },
      action: "manage-read", target: { scope, owner, ref: { kind: "memory", id: "scope-probe", revision: 1 }, version: 1,
        createdAtMs: 1, identityKnown: true } }]), false);
    assert.equal((await f.options.authorizeRecall(person, { appId: "io.molis.work", context: { consumer: "ui", currentScene: "common", purpose: "management" },
      scopes: [{ scope, owner }], readMode: "explicit", filter: {} })).allowed, false);
  }
  assert.deepEqual(await f.bound().list("project", "a"), []);
});

test("Assistant session owners restore their actual personal/project scope without a private plugin namespace", async t => {
  const f = await fixture(t);
  for (const project_id of [ASSISTANT_PERSONAL_OWNER, "a"]) {
    const session = await f.adapter.createSession({ actor_id: person.actor_id, project_id, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, workspace: "none", role_id: "assistant", title: "Assist" });
    const view = await f.adapter.readSession(session), caller = await f.options.callerForSession(view.owner, session.session_id);
    assert.equal(caller?.consumer, "assistant"); assert.equal(caller?.current_scene, "assistant"); assert.equal(caller?.plugin_id, undefined);
    assert.equal(caller?.project_id, project_id === ASSISTANT_PERSONAL_OWNER ? null : "a");
    assert.equal(await f.options.callerForSession({ ...view.owner, install_id: "other-install" }, session.session_id), undefined);
  }
  f.closeOwner(); assert.equal(await f.options.callerForSession({ actor_id: person.actor_id, project_id: ASSISTANT_PERSONAL_OWNER,
    plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, "session"), undefined);
});

test("only the real deletion hook clears a missing project, keeping unrelated scopes and later retry targets", async t => {
  const { registerMemoryProjectDeletion } = await import("@molis-ai/molis-work-app-local-host");
  const { projectDeletedHooksFor } = await import("@molis-ai/molis-work-app-local-host");
  const f = await fixture(t), original = await f.save("clear-original");
  const other = await f.bound({ ...person, project_id: "b" }).write({ scope: "project", owner: "b", text: "Other project", origin: "person", meta, operation_id: "other-project" });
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
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", "off");
  const clearing = projectDeletedHooksFor(f.home).clear("memory", "a", receipt); await pending;
  assert.equal(deletion.deletingProject(), undefined, "the in-flight clear does not grant its scope to another invocation");
  await assert.rejects(f.bound(task).remove({ scope: "project", owner: "a", memory_id: original.memory_id, expected_version: original.version, operation_id: "task-delete" }));
  release(); assert.equal(await clearing, true);
  assert.equal(deletion.deletingProject(), undefined);
  f.projects.add("a"); f.service.savePrefs({ ...person, consumer: "ui" }, "project", "reviewed");
  assert.deepEqual(await f.bound().list("project", "a"), []);
  const later = await f.save("after-original-preview");
  f.projects.delete("a"); await projectDeletedHooksFor(f.home).clear("memory", "a", receipt);
  f.projects.add("a");
  assert.deepEqual((await f.bound().list("project", "a")).map(item => item.memory_id), [later.memory_id]);
  assert.deepEqual((await f.bound({ ...person, project_id: "b" }).list("project", "b")).map(item => item.memory_id), [other.memory_id]);
});

test("demo cleanup keeps its operation after a failed dispatch and starts a new one only after completion", async t => {
  const { registerMemoryProjectDeletion } = await import("@molis-ai/molis-work-app-local-host");
  const { projectDeletedHooksFor } = await import("@molis-ai/molis-work-app-local-host");
  const f = await fixture(t); await f.save("demo-original");
  let refuse = true;
  const backend = prologueMemoryBackend(async () => f.adapter.memory!, {
    beforeEffect: async () => { if (refuse) throw new Error("controlled cleanup failure"); }, assert_current: () => undefined });
  const deletion = registerMemoryProjectDeletion({ homeDirectory: f.home, backend, ledger: f.ledger,
    alive: f.owner.alive, executes: () => true, ready: async () => undefined, projectExists: f.owner.projectExists });
  f.owner.deletingProject = deletion.deletingProject;
  await assert.rejects(projectDeletedHooksFor(f.home).clear("memory", "a"));
  const first = f.ledger.marker(person.actor_id, "memory-project-delete:a")?.body;
  assert.ok(first && typeof first === "object" && "operation_id" in first && "complete" in first && first.complete === false);
  refuse = false; await projectDeletedHooksFor(f.home).clear("memory", "a");
  assert.deepEqual(f.ledger.marker(person.actor_id, "memory-project-delete:a")?.body, { operation_id: first.operation_id, complete: true });
  assert.deepEqual(await f.bound().list("project", "a"), []);
  await f.save("new-demo"); await projectDeletedHooksFor(f.home).clear("memory", "a");
  assert.notDeepEqual(f.ledger.marker(person.actor_id, "memory-project-delete:a")?.body, { operation_id: first.operation_id, complete: true });
  assert.deepEqual(await f.bound().list("project", "a"), []);
});


test("candidate sources resolve through the same trusted caller and foreign or absent bindings read no originals", async t => {
  const f = await fixture(t), calls: string[] = [];
  let sourceCurrent = true;
  const original = { event_id: "person-input", version: "1", speaker: { kind: "person" as const, id: person.actor_id },
    derivation: "original" as const, occurred_at_ms: 1000, text: "For this project use pnpm." };
  f.options.sources = {
    async resolve(caller, request) {
      assert.equal(caller.actor_id, person.actor_id); assert.equal(caller.project_id, "a"); assert.equal(caller.person, true);
      assert.equal(caller.consumer, "ui"); assert.equal(request.target.owner, "a");
      calls.push("resolve"); return sourceCurrent ? [original] : [];
    },
    async check(caller, request) {
      assert.equal(caller.actor_id, person.actor_id); assert.equal(caller.project_id, "a");
      calls.push("check"); return sourceCurrent && request.identities.every(one => one.event_id === original.event_id && one.version === original.version);
    },
  };
  await f.reopen();
  const proposal = { scope: "project" as const, owner: "a", text: "Use pnpm", origin: "person", meta,
    sources: [{ event_id: original.event_id, version: original.version }], expected_version: 0 as const, operation_id: "bound-source" };
  const candidate = await f.bound().candidates.propose(proposal);
  assert.deepEqual(candidate.sources?.map(one => [one.event_id, one.version, one.speaker.kind]), [[original.event_id, "1", "person"]]);
  assert.ok(calls.includes("resolve")); assert.ok(calls.includes("check"));
  const before = calls.length;
  await assert.rejects(f.adapter.memory!.candidates.propose({ ...proposal, operation_id: "no-caller" }));
  await assert.rejects(f.bound({ ...person, project_id: "b" }).candidates.propose({ ...proposal, operation_id: "foreign-caller" }));
  assert.equal(calls.length, before, "rejected identities never ask the source owner for text");
  sourceCurrent = false;
  await assert.rejects(f.bound().candidates.propose({ ...proposal, operation_id: "withdrawn" }), { code: "MEMORY_NOT_ACCEPTED" });
  assert.deepEqual((await f.bound().candidates.list("project", "a")).map(one => one.candidate_id), [candidate.candidate_id]);
});


test("source use alone grants neither candidate context nor unrelated reads when task recall is off", async t => {
  const f = await fixture(t); await f.save("formal-retained");
  const candidate = await f.bound().candidates.propose({ scope: "project", owner: "a", text: "Keep reports concise", origin: "person",
    meta, expected_version: 0, operation_id: "candidate-management" });
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { task_recall: false });
  const learner: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "assistant",
    current_scene: "common", purpose: "management", source_use: "learning" };
  assert.deepEqual(await f.bound(learner).candidates.list("project", "a"), [], "read∩form tightening: source use is not a general candidate body grant");
  assert.deepEqual(await f.bound(learner).list("project", "a"), [], "the candidate grant is not formal memory access");
  await assert.rejects(f.bound({ ...learner, purpose: "task" }).candidates.list("project", "a"), { code: "MEMORY_SCOPE_DENIED" },
    "a task caller cannot turn a candidate query into management");
  for (const other of [{ ...learner, source_use: undefined }, { ...learner, source_use: "explicit" as const }, { ...learner, project_id: "b" }]) {
    assert.deepEqual(await f.bound(other).candidates.list("project", "a"), []);
  }
  for (const override of [{ form: false }, { learn_from_work: false }, { enabled: false },
    { consumers: { ...defaultPrefs("project", "reviewed").consumers, assistant: false } }]) {
    f.service.savePrefs({ ...person, consumer: "ui" }, "project", { ...defaultPrefs("project", "reviewed"), task_recall: false, ...override });
    assert.deepEqual(await f.bound(learner).candidates.list("project", "a"), []);
  }
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", "reviewed"); await f.reopen();
  assert.equal((await f.bound().candidates.list("project", "a"))[0]?.version, candidate.version);
  assert.equal((await f.bound().list("project", "a")).length, 1, "permission probes never modify persistent values");
});

test("candidate receipt reads bind exact scope, owner, id and version without granting ordinary lists", async t => {
  const f = await fixture(t);
  const first = await f.bound().candidates.propose({ scope: "project", owner: "a", text: "Keep releases staged", origin: "person",
    meta, expected_version: 0, operation_id: "receipt-first" });
  const second = await f.bound().candidates.propose({ scope: "project", owner: "a", text: "Keep reports concise", origin: "person",
    meta, expected_version: 0, operation_id: "receipt-second" });
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { class_restrictions: [
    { selector: { consumer: "assistant", current_scene: "common" }, read: "off", form: "inherit" },
  ] });
  const caller: AgentMemoryCaller = { actor_id: person.actor_id, project_id: "a", consumer: "assistant", current_scene: "common",
    purpose: "management", source_use: "learning" };
  const lookup = { scope: "project" as const, owner: "a", candidate_id: first.candidate_id };
  for (const source_use of ["learning", "explicit"] as const) {
    assert.deepEqual(await f.bound({ ...caller, source_use }).candidates.list("project", "a"), []);
    await assert.rejects(f.bound({ ...caller, source_use }).candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  }
  const receipt: NonNullable<AgentMemoryCaller["candidate_access"]> = { purpose: "formation-receipt", ...lookup, version: first.version };
  const bound = f.bound({ ...caller, candidate_access: receipt });
  assert.equal((await bound.candidates.get(lookup))?.candidate_id, first.candidate_id);
  assert.deepEqual(await bound.candidates.list("project", "a"), [], "a receipt is for exact get, never a listing grant");
  await assert.rejects(bound.candidates.get({ ...lookup, candidate_id: second.candidate_id }), { code: "MEMORY_SCOPE_DENIED" });
  for (const candidate_access of [{ ...receipt, version: first.version + 1 }, { ...receipt, owner: "b" }, { ...receipt, scope: "user" as const }])
    await assert.rejects(f.bound({ ...caller, candidate_access }).candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal(await bound.candidates.get({ ...lookup, candidate_id: "unknown-candidate" }), undefined, "no unknown body is granted");
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { class_restrictions: [] });
  await assert.rejects(f.bound({ ...caller, candidate_access: { ...receipt, version: first.version + 1 } }).candidates.get(lookup),
    { code: "MEMORY_SCOPE_DENIED" }, "a wrong receipt cannot fall back to broader normal read permission");
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { form: false });
  await assert.rejects(bound.candidates.get(lookup), { code: "MEMORY_SCOPE_DENIED" });
  assert.equal((await f.bound().candidates.list("project", "a")).length, 2, "the person still manages both unchanged candidates");
});

test("C1 only trusted management memory preflight inherits explicit access; ordinary reads and candidate grants do not", async t => {
  const f = await fixture(t), entry = await f.save("explicit-management-target");
  const row = { selector: { consumer: "assistant" as const, current_scene: "common" as const, kind: "convention" }, read: "explicit-only" as const, form: "inherit" as const };
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { class_restrictions: [row] });
  const caller: AgentMemoryCaller = { actor_id: person.actor_id, project_id: "a", consumer: "assistant", current_scene: "common", purpose: "management", run_explicit: true,
    class_restrictions: { policy_version: 1, taxonomy_version: 1, personal: [], project: [row] } };
  type Request = Parameters<typeof f.options.authorize>[1][number];
  const request: Request = { appId: "io.molis.work", context: { consumer: "assistant", currentScene: "common", purpose: "management" }, action: "manage-read",
    target: { scope: "project", owner: "a", ref: { kind: "memory", id: entry.memory_id, revision: 1 }, version: entry.version, createdAtMs: 1, identityKnown: true,
      kind: "convention", source: "manual", classification: { scenes: ["common"], lifecycle: "long-term" }, approvedBy: { by: "person" } } };
  assert.equal(await f.options.authorize(caller, [request]), true);
  assert.equal(f.options.assertCurrent?.(caller, [request]), true);
  for (const other of [{ ...caller, run_explicit: false }, { ...caller, purpose: "task" as const }])
    assert.equal(await f.options.authorize(other, [request]), false);
  for (const changed of [
    { ...request, action: "read" as const }, { ...request, action: "delete" as const },
    { ...request, readMode: "task" as const }, { ...request, readMode: "resident" as const },
    { ...request, target: { ...request.target, ref: { kind: "memory-candidate" as const, id: "candidate", revision: 1 } } },
    { ...request, target: { ...request.target, owner: "b" } },
  ]) assert.equal(await f.options.authorize(caller, [changed]), false);
  const off = { ...row, read: "off" as const };
  assert.equal(await f.options.authorize({ ...caller, class_restrictions: { ...caller.class_restrictions!, project: [off] } }, [request]), false, "frozen off still wins");
  f.service.savePrefs({ ...person, consumer: "ui" }, "project", { class_restrictions: [off] });
  assert.equal(await f.options.authorize(caller, [request]), false); assert.equal(f.options.assertCurrent?.(caller, [request]), false);
});
