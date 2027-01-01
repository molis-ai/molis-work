import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOCALE_COOKIE, workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { memoryInputSource, MemoryService, readMemoryInputSource, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { assistantMemoryTools } from "../horizontal/assistant/dist/assistant-memory-bridge.js";
import { openAccess, memoryServiceHome, observeMemoryBackend, originalMemorySources } from "./fixtures/memory-service-home.js";
import { appStore } from "./fixtures/sdk-app-store.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { inspectMemoryForgetting } from "./fixtures/memory-forgetting.js";

const person = (operation_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "ui", person: true,
  current_scene: "common", purpose: "management", operation_id });
async function binding(f: Awaited<ReturnType<typeof memoryServiceHome>>, id = "business-a"): Promise<MemoryCaller> {
  const session = await f.adapter().createSession({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    install_id: "coding", role_id: "coding", title: id });
  return { ...person(id), session_id: session.session_id, current_scene: "coding", memory_session: {
    session, current_scene: "coding", target: { kind: "coding", id, project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", provider_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" } } };
}
const sessionClass: { scenes: string[]; lifecycle: "session" } = { scenes: ["coding"], lifecycle: "session" };

test("changes in the same work are limited after applying the current session's identities", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open();
  const work = { work_id: "shared-work", title: "Shared work" };
  const first = { ...await binding(f, "first"), work }, second = { ...await binding(f, "second"), work };
  const write = async (caller: MemoryCaller, text: string) => (await service.write(caller, {
    spaces: ["*"], text, kind: "preference", classification: sessionClass,
  })).memory!.memory_id;
  const firstId = await write(first, "Use the short version");
  const secondId = await write(second, "Keep the full version");
  const recent = async (caller: MemoryCaller) => (await service.changes(caller, {
    spaces: ["*"], work_id: work.work_id, limit: 1,
  })).map(change => change.memory_id);
  assert.deepEqual(await recent(first), [firstId]);
  assert.deepEqual(await recent(second), [secondId]);
  await service.sessionClear.clear({ ...first, operation_id: "clear-first" });
  assert.deepEqual(await recent(first), []);
  assert.deepEqual(await recent(second), [secondId]);
});

test("Session clear independently inspects disabled (by the person or for a gone basis) and expired fixed identities across scopes, preserving other Session and long-term", async t => {
  let now = new Date("2026-11-05T00:00:00.000Z");
  const f = await memoryServiceHome(t, { projects: ["project-a"], now: () => now }), service = await f.open(), who = await binding(f), other = await binding(f, "other");
  const paused = (await service.write({ ...who, operation_id: "paused" }, { spaces: ["*"], text: "Paused exact session memory", kind: "preference", classification: sessionClass })).memory!;
  await service.change({ ...who, operation_id: "pause" }, { action: "disable", memory_id: paused.memory_id, expected_version: paused.version });
  const expired = (await service.write({ ...who, operation_id: "expiry" }, { text: "Expired exact project session memory", kind: "preference",
    classification: sessionClass, expires_at: "2026-11-05T01:00:00.000Z" })).memory!;
  const sourcePaused = (await service.write({ ...who, operation_id: "source-paused" }, { spaces: ["*"], text: "Switched off for a failed original source", kind: "preference", classification: sessionClass })).memory!;
  const rawPaused = await f.raw(who).disable({ memory_id: sourcePaused.memory_id, expected_version: sourcePaused.version, operation_id: "pause-original-source", reason: "basis-gone" });
  assert.equal(rawPaused.disabled?.reason, "basis-gone");
  for (const operation_id of ["stable-order-a", "stable-order-b", "stable-order-c"]) await service.write({ ...who, operation_id }, { spaces: ["*"], text: `Another selected canonical identity ${operation_id}`, kind: "preference", classification: sessionClass });
  const keep = (await service.write({ ...other, operation_id: "other" }, { spaces: ["*"], text: "Other session survives", kind: "preference", classification: sessionClass })).memory!;
  const long = (await service.write(person("long"), { spaces: ["*"], text: "Unselected long term survives", kind: "preference" })).memory!;
  now = new Date("2026-11-05T02:00:00.000Z");
  assert.deepEqual(service.listOperations(who, {}).items, [], "an unstarted clear has no pending operation");
  const result = await service.sessionClear.clear(who);
  assert.equal(result.complete, true, JSON.stringify(result));
  assert.deepEqual(result.items.map(one => one.outcome), Array(6).fill("completed"));
  assert.equal(f.ledger().forgetting.read().decisions.length, 1);
  assert.ok(f.ledger().forgetting.read().decisions.every(one => one.selection_mode === "exact-identities"));
  assert.equal(f.ledger().revisions(paused.memory_id).length, 0); assert.equal(f.ledger().revisions(expired.memory_id).length, 0);
  assert.ok((await f.raw(other).list()).some(one => one.memory_id === keep.memory_id));
  assert.ok((await f.raw().list()).some(one => one.memory_id === long.memory_id));
  await f.close(); const reopened = await f.open();
  assert.deepEqual(await reopened.sessionClear.clear(who), result);
  assert.deepEqual(reopened.listOperations(who, {}).items, []);
});

test("Session clear requires the whole selection accepted before physical purge and resumes the original plan after reopen", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }); const base = await f.open(), who = await binding(f);
  for (const spaces of [["*"], ["project-a"]]) await base.write({ ...who, operation_id: spaces[0] }, { spaces, text: `Fixed identity in ${spaces[0]}`, kind: "preference", classification: sessionClass });
  const fault = t.mock.method(f.ledger().forgetting, "accept", () => { throw new Error("durable acceptance interrupted"); });
  const partial = await base.sessionClear.clear(who); fault.mock.restore();
  assert.equal(partial.complete, false); assert.equal(partial.items.some(one => one.cleanup === "complete"), false);
  assert.equal(f.ledger().forgetting.read().decisions.length, 0);
  assert.equal((await f.raw(who).previewSessionPurge!({ selection: {
    session_ref: { kind: "session", id: who.session_id!, revision: 1 }, operation_id: who.operation_id! } })).items.length, 2);
  const pending = base.listOperations(who, {}); assert.equal(pending.items.length, 1); assert.equal(pending.items[0]!.kind, "session-clear"); assert.equal(pending.items[0]!.forgetting, "not-accepted");
  await assert.rejects(base.sessionClear.clear({ ...who, memory_session: { ...who.memory_session!, target: { ...who.memory_session!.target, id: "different" } } }), { code: "memory.forbidden" });
  await f.close(); const reopened = await f.open(); assert.equal((await reopened.sessionClear.clear(who)).complete, true);
  assert.equal(f.ledger().forgetting.read().decisions.length, 1);
});

test("Session clear preserves accepted long-term candidate and candidate-only plans are discoverable; unknown durable acceptance is an error", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open(), who = await binding(f);
  const candidate = await service.propose(person("original"), { text: "Original retained candidate wording", kind: "preference", basis: "inferred", from: "gate", why: "Retained candidate explanation" });
  const accepted = await service.accept(person("accept"), candidate.candidate_id);
  await service.change({ ...who, operation_id: "classify" }, { action: "reclassify", kind: "preference", memory_id: accepted.memory!.memory_id, expected_version: accepted.memory!.version, classification: sessionClass });
  const note = f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).find(one => one.candidate_id === candidate.candidate_id)!;
  assert.equal((await service.sessionClear.clear(who)).complete, true);
  assert.deepEqual(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).find(one => one.candidate_id === candidate.candidate_id), note);
  // One table: the accepted suggestion became the memory the clear removed; only its ledger note keeps the history.
  assert.equal((await f.raw().candidates.list()).some(one => one.candidate_id === candidate.candidate_id), false);
  const only = await service.propose({ ...who, operation_id: "candidate-only" }, { text: "Only selected Session candidate", kind: "preference", basis: "inferred", from: "gate", why: "Selected Session candidate explanation" },
    { classificationMeta: { classification: sessionClass, session_ref: { kind: "session", id: who.session_id!, revision: 1 } } });
  const next = { ...who, operation_id: "clear-candidate" };
  const fail = t.mock.method(f.ledger().forgetting, "accept", () => { throw new Error("known not accepted"); });
  assert.equal((await service.sessionClear.clear(next)).complete, false); fail.mock.restore();
  assert.equal(service.listOperations(who, {}).items[0]!.kind, "session-clear");
  const accept = f.ledger().forgetting.accept; let reached = false;
  const fault = t.mock.method(f.ledger().forgetting, "accept", (selection: Parameters<typeof accept>[0]) => {
    accept(selection); reached = true; throw Object.assign(new Error("the decision is on the disk and its answer is lost"), { code: "EIO" });
  });
  try { await assert.rejects(service.sessionClear.clear(next), error => {
    assert.equal((error as { details?: { forgetting?: string } }).details?.forgetting, "unknown"); return true;
  }); } finally { fault.mock.restore(); }
  assert.equal(reached, true);
  assert.equal((await f.raw(who).previewSessionPurge!({ selection: {
    session_ref: { kind: "session", id: who.session_id!, revision: 1 }, operation_id: next.operation_id } })).items.some(one => one.id === only.candidate_id), true);
  assert.equal((await service.sessionClear.clear(next)).complete, true);
  assert.equal(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).some(one => one.candidate_id === only.candidate_id), false);
  assert.deepEqual(f.ledger().candidates(LOCAL_PERSON_ACTOR_ID).find(one => one.candidate_id === candidate.candidate_id), note);
});

test("Session clear keeps a known accepted-plan tuple conflict as needs-reconcile without reinterpreting it as unknown durability", async t => {
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), service = await f.open(), who = await binding(f);
  await service.write({ ...who, operation_id: "mismatch-seed" }, { spaces: ["*"], text: "Original accepted fixed identity", kind: "preference", classification: sessionClass });
  assert.equal((await service.sessionClear.clear(who)).complete, true);
  const marker = f.ledger().task("session-clear", who.actor_id, who.operation_id!)!;
  const plan = structuredClone(marker.body) as { targets: Array<{ version: number }>; selection: { memories: Array<{ version: number }> } };
  plan.targets[0]!.version++; plan.selection.memories[0]!.version++;
  const facts = f.ledger().forgetting.read(); f.ledger().saveTask("session-clear", who.actor_id, who.operation_id!, plan, marker.at);
  await assert.rejects(service.sessionClear.clear(who), error => {
    assert.equal((error as { code?: string }).code, "memory.conflict");
    assert.equal((error as { details?: { cleanup?: string } }).details?.cleanup, "needs-reconcile"); return true;
  });
  assert.deepEqual(f.ledger().forgetting.read(), facts);
});

for (const failure of ["forbidden", "cancelled"] as const)
test(`Session clear preserves ${failure} after acceptance and does not purge while the original control is gone`, async t => {
  const { ActionError } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const f = await memoryServiceHome(t, { projects: ["project-a"] }), base = await f.open(), who = await binding(f), abort = new AbortController(); let revoked = false;
  const saved = (await base.write({ ...who, operation_id: "control-seed" }, { spaces: ["*"], text: `Retained until original ${failure} control returns`, kind: "preference", classification: sessionClass })).memory!;
  const service = new MemoryService({ access: openAccess, ledger: f.ledger(), backend: f.raw(), beforeEffect() { if (revoked) throw new ActionError("actions.forbidden", "original management authority revoked", { text_key: "" }); } });
  const accept = f.ledger().forgetting.accept.bind(f.ledger().forgetting);
  const fault = t.mock.method(f.ledger().forgetting, "accept", (...args: Parameters<typeof accept>) => { const result = accept(...args);
    if (failure === "forbidden") revoked = true; else abort.abort(new Error("original request cancelled")); return result; });
  try { await assert.rejects(service.sessionClear.clear({ ...who, signal: abort.signal }), error => {
    if (failure === "forbidden") assert.equal((error as { code?: string }).code, "actions.forbidden");
    else { assert.equal(abort.signal.aborted, true); assert.equal((error as { details?: { forgetting?: string } }).details?.forgetting, "accepted"); }
    return true;
  }); }
  finally { fault.mock.restore(); }
  assert.equal(f.ledger().forgetting.read().decisions.length, 1);
  const rows = await f.raw(who).previewSessionPurge!({ selection: { session_ref: { kind: "session", id: who.session_id!, revision: 1 }, operation_id: who.operation_id! } });
  assert.ok(rows.items.some(one => one.id === saved.memory_id));
  await f.close(); const reopened = await f.open(); assert.equal((await reopened.sessionClear.clear(who)).complete, true);
});

for (const ownerFault of ["original", "missing", "corrupt", "wrong-owner"] as const)
test(`accepted fixed Session clear after public SDK purge validates the real ${ownerFault} original owner`, { timeout: 60_000 }, async t => {
  const { createRequire } = await import("node:module"), { join } = await import("node:path");
  const { codingProductHost } = await import("./fixtures/coding-product-host.js"), { cogniaModelResponse } = await import("./fixtures/cognia-model-response.js");
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { ensureSystemAgentService, workspaceRefFor } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop"), { LocalHostHttpClient } = await import("@molis-ai/molis-work-test-kit/local-host-http");
  const { createSingleHomeTestWebServer } = await import("./fixtures/local-web-core.js");
  const f = await codingProductHost(t, () => cogniaModelResponse("已完成。")), project = f.project.project_id, coding = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
  const created = await f.call<{ session: { session_id: string } }>(project, coding + "/sessions", { title: "Retained owner purge continuation" });
  const business = created.body.session.session_id, base = `/api/memory/sessions/coding/4195638c-0ef3-4d89-9f95-e97baad5e8c8/${business}`;
  const started = await f.call<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(project, coding + `/sessions/${business}/runs`, {
    task: "检查当前目录，不改文件。", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body)); await f.ended(started.body.run.ref);
  const saved = await f.call<import("@molis-ai/molis-work-contracts/services/memory").MemoryWriteResult>(project, base + "/items", { text: "Fixed exact identity retained after original Session ends", kind: "preference", classification: { scenes: ["coding"], lifecycle: "session" }, operation_id: crypto.randomUUID() });
  assert.equal(saved.status, 200, JSON.stringify(saved.body)); const memory = saved.body.memory!;
  const clearOperation = crypto.randomUUID();
  const capability = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").memory!, bind = capability.withCaller.bind(capability); let failed = false;
  type Capability = import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryCapability;
  const interrupted = (bound: Capability): Capability => ({ ...bound, withExecution: control => { assert.ok(bound.withExecution); return interrupted(bound.withExecution(control)); }, purgeSessionTarget: async () => { failed = true; throw new Error("fixed SDK physical cleanup interrupted"); } });
  const fault = t.mock.method(capability, "withCaller", (...args: Parameters<typeof bind>) => interrupted(bind(...args)));
  const partial = await f.call<{ complete: boolean }>(project, base + "/clear", { operation_id: clearOperation }); fault.mock.restore();
  assert.equal(partial.status, 200, JSON.stringify(partial.body)); assert.equal(partial.body.complete, false); assert.equal(failed, true);
  assert.ok(inspectMemoryForgetting(f.home).decisions.some(one => one.selection_mode === "exact-identities" && one.memories.some(ref => ref.memory_id === memory.memory_id && ref.version === memory.version)));
  await f.close();
  const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk")), { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const { createHash } = await import("node:crypto");
  const inspector = createNodeHost({ storageRoot: join(f.home, "agent-runtime") }), indexKind = `molis-agent-index-${createHash("sha256").update("io.molis.work").digest("hex").slice(0, 24)}`;
  const indexTarget = { kind: indexKind, id: started.body.run.ref.session_id };
  const originalIndex = await inspector.storage.get(indexTarget); assert.ok(originalIndex);
  const originalIndexBytes: Uint8Array = (await inspector.storage.readSecure(indexTarget)).slice();
  const runtime = await createRuntime({ app: { appId: "io.molis.work", appVersion: "1.0.0" }, host: inspector });
  let memoryRecord: { id: string; version: number } | undefined, memoryBytes: Uint8Array | undefined;
  try {
    const original = await runtime.sessions.open({ kind: "session", id: started.body.run.ref.session_id, revision: 1 }); assert.ok(original);
    const receipt = await runtime.sessions.purge(await original.previewPurge()); assert.equal(receipt.state, "purged");
    assert.equal(await runtime.sessions.open(original.ref), undefined);
    memoryRecord = (await appStore(inspector, "io.molis.work").list({ kind: "memories" })).records.find((one: { id: string; version: number; metadata?: { rowId?: string } }) => one.metadata?.rowId === memory.memory_id);
    assert.ok(memoryRecord); memoryBytes = (await appStore(inspector, "io.molis.work").readSecure({ kind: "memories", id: memoryRecord.id })).slice();
    if (ownerFault === "missing") { await inspector.storage.remove({ ...indexTarget, expectedVersion: originalIndex.version }); await inspector.storage.purge(indexTarget); }
    if (ownerFault === "corrupt" || ownerFault === "wrong-owner") {
      const index = JSON.parse(new TextDecoder().decode(originalIndexBytes));
      if (ownerFault === "wrong-owner") index.owner.actor_id = "deliberately-wrong-owner";
      await inspector.storage.commit({ ...indexTarget, expectedVersion: originalIndex.version, metadata: originalIndex.metadata,
        secureBody: new TextEncoder().encode(ownerFault === "corrupt" ? "{" : JSON.stringify(index)) });
    }
  } finally { await runtime.shutdown(); }
  const host: InstanceType<typeof MolisWorkLocalHost> = new MolisWorkLocalHost({ homeDirectory: f.home,
    workspacesFor: projectId => withMolisWorkProjectCatalog({ homeDirectory: f.home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    workspaceFor: projectId => withMolisWorkProjectCatalog({ homeDirectory: f.home }, catalog => workspaceRefFor(catalog, projectId)) });
  host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
  // The same single-Home web server as before the restart; the desktop entry would first ask for an account session (#2025), which is not what this checks.
  const token = crypto.randomUUID(), server = createSingleHomeTestWebServer({ homeDirectory: f.home, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); let closed = false;
  const close = async () => { if (closed) return; closed = true; server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); }; t.after(close);
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string"); const web = new LocalHostHttpClient({ origin: `http://127.0.0.1:${address.port}`, controlToken: token }), prefix = `/projects/${project}`;
    const system = ensureSystemAgentService(host, f.home); await system.ready;
    const adapter = system.agentHost.adapter("prologue"), lifecycle = adapter.sessionLifecycle!, ref = { runtime_id: "prologue", session_id: started.body.run.ref.session_id };
    const unreadable = ownerFault === "corrupt" ? SyntaxError : { code: "agent.session_unknown" };
    await assert.rejects(lifecycle.read(ref), unreadable);
    if (ownerFault === "original") assert.ok(await lifecycle.readOwner!(ref));
    let creates = 0, restores = 0;
    const create = adapter.createSession.bind(adapter), restore = lifecycle.unarchive.bind(lifecycle);
    t.mock.method(adapter, "createSession", (...args: Parameters<typeof create>) => { creates++; return create(...args); });
    t.mock.method(lifecycle, "unarchive", (...args: Parameters<typeof restore>) => { restores++; return restore(...args); });
    // Read with the control token, as the calls before the restart do, so a refusal is the purged Session's and not a missing token's.
    const overview = await fetch(web.origin + prefix + base + "/overview?scope=project", { headers: {
      accept: "application/json", origin: web.origin, "x-molis-work-control-token": token, cookie: `${LOCALE_COOKIE}=ja`,
    } });
    const overviewBody = await overview.text();
    assert.equal(overview.status, 409, overviewBody);
    const text_key = "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished";
    assert.deepEqual(JSON.parse(overviewBody), { error: workbenchPlatformText.pack("ja")!.messages[text_key], text_key,
      code: "memory.conflict", details: { cleanup: "needs-reconcile" } });
    await assert.rejects(web.post(prefix + base + "/items", { text: "Must not revive a purged Session", kind: "preference", classification: { scenes: ["coding"], lifecycle: "session" }, operation_id: crypto.randomUUID() }), { code: "memory.conflict" });
    if (ownerFault === "original") {
      const done = await web.post<{ complete: boolean; items: Array<{ outcome: string; cleanup: string }> }>(prefix + base + "/clear", { operation_id: clearOperation });
      assert.equal(done.complete, true); assert.deepEqual(done.items.map(one => [one.outcome, one.cleanup]), [["completed", "complete"]]);
    } else {
      const refusal = await fetch(web.origin + prefix + base + "/clear", { method: "POST", headers: { origin: web.origin, "content-type": "application/json",
        "x-molis-work-control-token": token, "x-molis-work-idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ operation_id: clearOperation }) });
      const error = await refusal.json() as { code: string; details?: { cleanup?: string } };
      assert.notEqual(refusal.status, 200); assert.equal(error.details?.cleanup, "needs-reconcile", JSON.stringify(error));
      if (ownerFault === "wrong-owner") assert.equal(error.code, "memory.forbidden");
    }
    assert.equal(creates, 0); assert.equal(restores, 0); await assert.rejects(lifecycle.read(ref), unreadable);
  } finally {
    await close();
    if (ownerFault !== "original") {
      const verifierHost = createNodeHost({ storageRoot: join(f.home, "agent-runtime") }), verifier = appStore(verifierHost, "io.molis.work");
      try { assert.ok(memoryRecord); const row = await verifier.get({ kind: "memories", id: memoryRecord.id }); assert.equal(row.version, memoryRecord.version);
        assert.deepEqual(await verifier.readSecure({ kind: "memories", id: memoryRecord.id }), memoryBytes); }
      finally { await verifierHost.closeStorage(); }
      const restoring = createNodeHost({ storageRoot: join(f.home, "agent-runtime") }), current = await restoring.storage.get(indexTarget);
      await restoring.storage.commit({ ...indexTarget, expectedVersion: current?.version ?? 0, metadata: originalIndex.metadata, secureBody: originalIndexBytes });
      assert.deepEqual(await restoring.storage.readSecure(indexTarget), originalIndexBytes);
    }
  }
});

test("Session view and clear include what was learned in the session: long-term memories and suggestions whose sources name it", async t => {
  const sourceSession = (ref: { event_id: string }) => ref.event_id.startsWith("session:") ? ref.event_id.split(":")[1] : undefined;
  const originals = originalMemorySources(["project-a"]);
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, sourceSession }), service = await f.open(), who = await binding(f);
  const said = originals.add(`session:${who.session_id}:said`, "周报先写风险"), elsewhere = originals.add("session:other:said", "日报写进度");
  const learned = (await service.write(person("learned"), { spaces: ["*"], text: "周报先写风险", kind: "preference" }, { sources: [said] })).memory!;
  const kept = (await service.write(person("kept"), { spaces: ["*"], text: "日报写进度", kind: "preference" }, { sources: [elsewhere] })).memory!;
  const suggestion = await service.propose(person("suggested"), { text: "周报附上下周计划", kind: "preference", basis: "inferred",
    why: "摘自你在这次工作里说的话", from: "extraction" }, { sources: [said] });
  await service.write({ ...who, operation_id: "own" }, { spaces: ["*"], text: "This session only", kind: "preference", classification: sessionClass });
  const page = await service.page({ ...who, purpose: "management" }, { spaces: ["*"], limit: 20 });
  assert.deepEqual(page.items.map(item => item.text).sort(), ["This session only", "周报先写风险"].sort());
  assert.deepEqual(page.total, { kind: "exact", value: 2 });
  const later = await service.propose(person("later"), { text: "周报附项目进度", kind: "preference", basis: "inferred",
    why: "在另一个会话里建议修改这条记忆", from: "extraction", supersedes: learned.memory_id }, { sources: [elsewhere] });
  assert.deepEqual(await service.sessionClear.noted(who), [learned.memory_id], "shown beside the conversation before anything is cleared");
  const result = await service.sessionClear.clear(who);
  assert.equal(result.complete, true, JSON.stringify(result));
  const left = (await service.list(person("after"), { spaces: ["*"] })).items.map(item => item.memory_id);
  assert.ok(!left.includes(learned.memory_id), "the long-term memory learned in this session is forgotten with it");
  assert.ok(left.includes(kept.memory_id), "one learned elsewhere stays");
  assert.deepEqual(await service.sessionClear.noted(who), []);
  assert.ok(!(await service.candidates(person("after-candidates"))).some(item => item.candidate_id === suggestion.candidate_id));
  assert.ok((await f.raw().candidates.list()).some(item => item.candidate_id === later.candidate_id), "a candidate created after preview in another session is not selected by its replacement target");
  assert.ok((await service.changes(person("changes"), { spaces: ["*"] })).some(change => change.memory_id === learned.memory_id && change.kind === "removed"));
});

test("116-4: clearing a conversation takes along what was summed up at night from something learned in it", async t => {
  const sourceSession = (ref: { event_id: string }) => ref.event_id.startsWith("session:") ? ref.event_id.split(":")[1] : undefined, originals = originalMemorySources(["project-a"]);
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, sourceSession }), service = await f.open(), who = await binding(f);
  const said = originals.add(`session:${who.session_id}:said`, "周报先写风险"), write = async (text: string, sources?: [typeof said]) => (await service.write(person(text), { spaces: ["project-a"], text, kind: "preference" }, sources ? { sources } : { originals: [text] })).memory!.memory_id;
  const learned = await write("周报先写风险", [said]), others = [await write("日报先写卡在哪"), await write("汇总先写缺什么")];
  const { category_id } = (await service.changeCards(person("category"), { action: "add-category", name: "写作", keeps: "怎么写", open_when: "写东西时" })).categories.find(one => one.name === "写作")!;
  const card = (await service.changeCards(person("card"), { action: "add-card", category_id, name: "汇报", keeps: "汇报怎么写", open_when: "写汇报时" })).id!;
  await service.changeCards(person("file"), { action: "file", id: card, memory_ids: [learned, ...others] });
  assert.equal((await service.upkeep(person("night"), { patterns: async data => ({ file: [], new_cards: [], patterns: [{ kind: "preference", text: "汇报先写哪里有问题，再写进度。", rests_on: data.memories.map(one => one.id) }] }) })).patterns, 1);
  const pattern = (await service.list(person("list"))).items.find(one => one.pattern)!.memory_id;
  assert.deepEqual(new Set(await service.sessionClear.noted(who)), new Set([learned, pattern]));
  const result = await service.sessionClear.clear(who);
  assert.equal(result.complete, true, JSON.stringify(result));
  assert.deepEqual(new Set((await service.list(person("after"))).items.map(one => one.memory_id)), new Set(others));
});

for (const kind of ["memory", "memory-candidate"] as const)
test(`MEM-09 MEM-18 Session clear resumes a source-linked ${kind} after physical removal fails and the Home reopens`, async t => {
  const sourceSession = (ref: { event_id: string }) => ref.event_id.split(":")[1];
  const originals = originalMemorySources(["project-a"]);
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: originals.port, sourceSession });
  const service = await f.open(), who = await binding(f);
  const source = originals.add(`session:${who.session_id}:said`, "周报先写本周做完的事");
  const target = kind === "memory"
    ? (await service.write(person("learned"), { spaces: ["*"], text: "周报先写本周做完的事", kind: "preference" }, { sources: [source] })).memory!.memory_id
    : (await service.propose(person("suggested"), { text: "周报先写本周做完的事", kind: "preference", basis: "inferred",
      why: "来自本会话", from: "extraction" }, { sources: [source] })).candidate_id;
  let attempted = 0;
  const interrupted = async () => { attempted++; throw new Error("physical removal interrupted after acceptance"); };
  const deleting = new MemoryService({ access: openAccess, ledger: f.ledger(), sourceSession, backend: observeMemoryBackend(f.raw(), bound => ({ ...bound,
    // One table: a waiting suggestion is removed like any entry.
    remove: interrupted,
  })) });
  const partial = await deleting.sessionClear.clear(who);
  assert.equal(attempted, 1);
  assert.equal(partial.complete, false);
  assert.equal(partial.items[0]?.forgetting, "accepted");
  assert.equal(partial.items[0]?.cleanup, "pending");
  const decision = f.ledger().forgetting.read().decisions[0];
  assert.equal(decision?.selection_mode, "exact-identities");
  const canonicalPresent = async () => kind === "memory"
    ? (await f.raw().list()).some(item => item.memory_id === target)
    : (await f.raw().candidates.list()).some(item => item.candidate_id === target);
  assert.equal(await canonicalPresent(), true);
  await f.close();
  const reopened = await f.open();
  assert.equal(reopened.listOperations(who, {}).items.some(item => item.kind === "session-clear" && item.cleanup === "pending" && item.operation_id === who.operation_id!), true);
  const retried = await reopened.sessionClear.clear(who);
  assert.equal(retried.complete, true);
  assert.equal(retried.items[0]?.outcome, "completed");
  assert.equal(await canonicalPresent(), false);
  assert.deepEqual(await reopened.sessionClear.clear(who), retried);
  assert.deepEqual(reopened.listOperations(who, {}).items, []);
});

/** A round whose words are being drawn from while the person clears: `answer()` lets the model go on, `asked` counts its questions. */
async function learningHome(t: test.TestContext, texts: Record<string, string>) {
  const sources = originalMemorySources(["project-a"]), gate = { opened: Promise.resolve(), asked: Promise.withResolvers<void>(), calls: 0 };
  const generate = (async (prompt: string, options?: { beforeDispatch?(): Promise<void> }) => {
    await options?.beforeDispatch?.();
    const data = extractFencedMaterials(prompt)!.data as { destinations: { replacement?: string; slots: Record<string, string> }[]; sources: { id: string; text: string }[] };
    gate.calls += 1; gate.asked.resolve(); await gate.opened;
    return { value: "{}", structured: { drafts: data.sources.map(({ id, text }) => ({ slot_id: data.destinations.find(one => !one.replacement)!.slots.preference, text: texts[text]!, suggested_basis: "explicit", evidence: [{ source_id: id, quote: text }] })) },
      run_ref: { kind: "run", id: "draw", revision: 1 }, state: "completed", configuredModel: "fixture", reportedModels: [], usage: [], attempts: [], validateResult() {} };
  }) as never;
  const f = await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port, generate, sourceSession: ref => readMemoryInputSource(ref as never)?.session_id }), service = await f.open();
  const say = (session_id: string, input_id: string, text: string) => sources.add(memoryInputSource({ actor_id: LOCAL_PERSON_ACTOR_ID, session_id, kind: "original", input_id }).event_id, text);
  const learn = (operation_id: string, session_id: string, said: ReturnType<typeof say>) => service.learnFromWork({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant", session_id, spaces: ["project-a"],
    operation_id, said_at: new Date(said.occurred_at_ms).toISOString() }, { said: [said.text], sources: [said] });
  const kept = async () => (await service.list(person("list"))).items.map(one => one.text);
  return { f, service, say, learn, kept, gate, hold: () => { const held = Promise.withResolvers<void>(); gate.opened = held.promise; gate.asked = Promise.withResolvers<void>(); return held.resolve; } };
}

test("116-5: once a conversation's memories are forgotten, what was said there before makes none, not even while it is being drawn from, and no AI finds it from elsewhere", async t => {
  const PEANUT = "对花生过敏，点菜一定避开", SALT = "以后外卖选少盐的", { service, say, learn, kept, hold, gate, f } = await learningHome(t, { "对花生过敏，点菜一定避开": "点菜避开花生", "以后外卖选少盐的": "外卖选少盐的" });
  const who = await binding(f), session = who.session_id!, clear = (operation_id: string) => service.sessionClear.clear({ ...who, operation_id });
  const found = (input_id: string, at: number) => service.mayBeShownLater({ actor_id: LOCAL_PERSON_ACTOR_ID, session_id: session, at: new Date(at).toISOString(), inputs: [{ session_id: session, kind: "original", input_id }] });
  const salt = say(session, "1", SALT);
  await learn("first", session, salt);
  assert.deepEqual([await kept(), found("1", salt.occurred_at_ms), service.forgottenFrom(LOCAL_PERSON_ACTOR_ID, [session])], [["外卖选少盐的"], true, false]);
  const peanut = say(session, "2", PEANUT), goOn = hold(), learning = learn("second", session, peanut).catch(() => undefined);
  await gate.asked.promise;
  assert.equal((await clear("clear")).complete, true);
  goOn(); await learning;
  assert.deepEqual(await kept(), [], "the answer came after the person cleared");
  assert.deepEqual((await service.candidates(person("waiting"))).map(one => one.text), [], "nor does it wait for them");
  await learn("second", session, peanut); await learn("third", session, salt);
  assert.deepEqual(await kept(), [], "a second try draws on none of it");
  assert.deepEqual([found("1", salt.occurred_at_ms), found("2", peanut.occurred_at_ms), service.forgottenFrom(LOCAL_PERSON_ACTOR_ID, [session])], [false, false, true]);
  await new Promise(resolve => setTimeout(resolve, 5));
  const again = { ...say(session, "3", SALT) };
  await learn("fourth", session, again);
  assert.deepEqual([await kept(), found("3", again.occurred_at_ms)], [["外卖选少盐的"], true], "said after that, it is as anything else");
});

test("116-5: once a space's memories are cleared, what was said there before makes none, tried again or still being drawn from", async t => {
  const PEANUT = "对花生过敏，点菜一定避开", { service, say, learn, kept, hold, gate } = await learningHome(t, { "对花生过敏，点菜一定避开": "点菜避开花生" });
  const peanut = say("one", "1", PEANUT), goOn = hold(), learning = learn("first", "one", peanut).catch(() => undefined);
  await gate.asked.promise;
  assert.equal((await service.clear({ ...person("clear"), project_id: null }, ["*", "project-a"])).complete, true);
  goOn(); await learning;
  await learn("first", "one", peanut).catch(() => undefined); await learn("second", "one", peanut);
  assert.deepEqual([await kept(), (await service.candidates(person("waiting"))).length], [[], 0]);
  await new Promise(resolve => setTimeout(resolve, 5));
  await learn("third", "two", say("two", "2", PEANUT));
  assert.deepEqual(await kept(), ["点菜避开花生"]);
});

test("116-5: a clearing that is gone on with later is still from when the person asked for it: what they said since is learned", async t => {
  const NOTICE = "以后通知都先写时间和地点", { f, service, say, learn, kept } = await learningHome(t, { "以后通知都先写时间和地点": "通知先写时间和地点" });
  await service.write(person("before"), { text: "写东西先给结论" });
  const clear = () => service.clear({ ...person("clear"), project_id: null }, ["*", "project-a"]), fault = t.mock.method(f.ledger().forgetting, "accept", () => { throw new Error("stopped half way"); });
  await assert.rejects(clear(), /Forgetting/u);
  fault.mock.restore();
  await new Promise(resolve => setTimeout(resolve, 5));
  const notice = say("one", "1", NOTICE);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await clear()).complete, true);
  await learn("after", "one", notice);
  assert.deepEqual(await kept(), ["通知先写时间和地点"]);
});

test("116-5: cleared, the conversation's own AI keeps nothing of it either, asked in other words or suggested, until the person says something more", async t => {
  const SAID = "帮我记一下，我对花生过敏，点菜一定避开", { f, service, say } = await learningHome(t, {}), who = await binding(f), session_id = who.session_id!, heard = [say(session_id, "1", SAID)];
  const work = { work_id: "work", title: "聊天", session_id, scope: { kind: "project", project_id: "project-a" } };
  const tools = assistantMemoryTools({ work, projectId: "project-a", actorId: LOCAL_PERSON_ACTOR_ID, currentWork: () => work, currentInput: () => true, sources: { check: async () => true }, spoken: async () => heard, onSourceWithdrawal: () => () => {}, memory: service, controlled: () => service,
    caller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant", spaces: ["project-a"], session_id, work: { work_id: "work" } } } as never)!;
  const call = (operation_id: string) => ({ signal: new AbortController().signal, operation_id }) as never, waiting = async () => (await service.candidates(person("waiting"))).map(one => one.text);
  await new Promise(resolve => setTimeout(resolve, 5));
  await service.sessionClear.clear({ ...who, operation_id: "clear" });
  for (const [at, keep] of [() => tools.remember!({ text: SAID, said: SAID } as never, call("same")), () => tools.remember!({ text: "点菜避开花生", said: SAID } as never, call("reworded")), () => tools.propose!({ text: "点菜时避开花生", why: "对花生过敏", applies: "" } as never, call("suggested"))].entries())
    await assert.rejects(keep(), { code: "memory.off", text_key: "workbench.memory.error.cleared", details: { reason: "cleared" } }, String(at));
  assert.deepEqual([await waiting(), (await service.list(person("none"))).items.length], [[], 0]);
  await new Promise(resolve => setTimeout(resolve, 5));
  heard.push(say(session_id, "2", "以后周报用表格写"));
  await tools.propose!({ text: "周报用表格写", why: "这么说过", applies: "" } as never, call("later"));
  assert.deepEqual(await waiting(), ["周报用表格写"]);
});
