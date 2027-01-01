import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { STORE } from "./fixtures/memory-service-home.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureSystemAgentService, existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host/testing";
import { saveNightlyMost } from "@molis-ai/molis-work-service-memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import type { AgentRunRef, AgentRunView, AgentMemoryCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { finishSteps } from "./fixtures/board-report.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { installRecordsOf } from "./fixtures/plugin-installations.js";
import { asked, changeMemoryPrefsByPage, savePrefs } from "./fixtures/memory-prefs.js";

const coding = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
function formation(request: CodingProviderRequest) {
  const content = request.messages.at(-1)!.content;
  const prompt = typeof content === "string" ? content : content.map(block => block.text ?? "").join("\n");
  const data = extractFencedMaterials(prompt)?.data as { sources?: Array<{ id: string; text: string }>; destinations?: Array<{ replacement?: string; slots: Record<string, string> }> } | undefined;
  return data?.sources && data?.destinations ? data as { sources: Array<{ id: string; text: string }>; destinations: Array<{ replacement?: string; slots: Record<string, string> }> } : undefined;
}

/** 「自己记」 off: what is drawn out waits for the person. */
const reviewed = async (f: Awaited<ReturnType<typeof codingProductHost>>) => changeMemoryPrefsByPage(asked(f, f.project.project_id), "project", "reviewed");

test("116-4: what took several rounds of a Coding conversation is kept at night as one lesson of its project, through Coding's own call", { timeout: 90_000 }, async t => {
  const TRIED = "测试一直报找不到模块，重装依赖没用", HELPED = "清掉 dist 再编一次就过了", LESSON = "测试报找不到模块时，重装依赖没有用，清掉 dist 再编一次就过了。";
  let looked = 0;
  const f = await codingProductHost(t, request => {
    const content = request.messages.at(-1)!.content, prompt = typeof content === "string" ? content : content.map(block => block.text ?? "").join("\n");
    const data = extractFencedMaterials(prompt)?.data as { sources?: unknown; messages?: { id: string; text: string }[] } | undefined;
    if (data?.sources) return cogniaModelResponse(JSON.stringify({ drafts: [] }));
    if (!data?.messages) return cogniaModelResponse("已读。");
    looked++;
    const quote = (text: string) => ({ message_id: data.messages!.find(one => one.text === text)!.id, quote: text });
    return cogniaModelResponse(JSON.stringify({ accounts: [{ ended: quote(HELPED).message_id, paragraphs: [{ text: LESSON, quotes: [quote(TRIED), quote(HELPED)] }] }] }));
  });
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, coding + "/sessions", {}), adapter = () => ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!;
  let ref: AgentRunRef | undefined;
  for (const text of [TRIED, HELPED]) {
    const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, coding + `/sessions/${created.body.session.session_id}/runs`, { task: text, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    ref = result.body.run.ref;
    assert.equal((await f.ended(ref)).phase, "completed");
    await untilSetup(async () => adapter().list("memory.learn").find(task => task.payload.run_id === ref!.run_id && task.payload.source_kind === "plugin-run" && task.state === "done"), "each round is learned from as it ends");
  }
  const nights = adapter().list("memory.learn").filter(task => task.payload.source_kind === "plugin-conversation");
  assert.deepEqual(nights.map(task => [task.state, task.session_id]), [["queued", ref!.session_id]], "one for the conversation, however many rounds it had");
  const [{ key, session_id, kind, payload }] = nights as [typeof nights[number]];
  await adapter().cancel(key);
  await adapter().enqueue({ key: `${key}:over`, session_id, kind, payload, due_at: new Date().toISOString(), max_attempts: 1 });
  const ended = await settled(f, `${key}:over`);
  assert.equal(ended.state, "done", JSON.stringify(ended));
  assert.equal(looked, 1);
  const kept = await f.call<{ items: { text: string; kind: string; spaces: string[] }[] }>(f.project.project_id, "/api/memory/overview?scope=project");
  assert.deepEqual(kept.body.items.filter(item => item.text === LESSON).map(item => [item.kind, item.spaces]), [["experience", [f.project.project_id]]], JSON.stringify(kept.body).slice(0, 400));
});

// MEM-21: Coding's extraction lands in the same durable candidate box, not a new inbox.
test("MEM-V0-C2 Coding's protected completed round enters the original durable learning runner and forms a reviewed candidate", { timeout: 60_000 }, async t => {
  let extracted = 0;
  const text = "本项目以后统一用 pnpm 安装依赖";
  const f = await codingProductHost(t, request => {
    const data = formation(request);
    if (!data) return cogniaModelResponse("已读。");
    extracted++;
    const slot = data.destinations.find(item => !item.replacement)?.slots.convention;
    assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit",
      evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  await reviewed(f);
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, coding + "/sessions", {});
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, coding + `/sessions/${created.body.session.session_id}/runs`, {
    task: text, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
    original_input: { input_id: randomUUID(), text },
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal((await f.ended(result.body.run.ref)).phase, "completed");
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const task = await untilSetup(async () => adapter.schedule!.list("memory.learn").find(task => task.session_id === result.body.run.ref.session_id), "Coding completed round durable learning receipt");
  assert.equal(task.kind, "memory.learn");
  const ended = await settled(f, task.key);
  assert.equal(ended.state, "done", JSON.stringify(ended));
  assert.equal(extracted, 1);
  const candidates = await f.call<{ candidates: Array<{ candidate_id: string; version: number; text: string; state: string; basis: string }> }>(f.project.project_id, "/api/memory/overview?scope=project");
  assert.equal(candidates.status, 200, JSON.stringify(candidates.body));
  const candidate = candidates.body.candidates.find(candidate => candidate.text === text && candidate.state === "pending"); assert.ok(candidate);
  const accepted = await f.call<{ memory: { text: string; source: string } }>(f.project.project_id,
    `/api/memory/candidates/${candidate.candidate_id}/accept`, { expected_version: candidate.version });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body)); assert.equal(accepted.body.memory.text, text); assert.equal(accepted.body.memory.source, "accepted");
  assert.equal(adapter.schedule!.list("memory.learn").filter(one => one.key === task.key).length, 1);
});

async function round(f: Awaited<ReturnType<typeof codingProductHost>>, text: string, { original = true, title }: { original?: boolean; title?: string } = {}) {
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, coding + "/sessions", { title });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = created.body.session.session_id;
  const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, coding + `/sessions/${id}/runs`, {
    task: text, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
    ...(original ? { original_input: { input_id: randomUUID(), text } } : {}),
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal((await f.ended(result.body.run.ref)).phase, "completed");
  return { id, ref: result.body.run.ref };
}
function queued(f: Awaited<ReturnType<typeof codingProductHost>>, ref: AgentRunRef) {
  const schedule = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!;
  return untilSetup(async () => schedule.list("memory.learn").find(task => task.session_id === ref.session_id && task.payload.run_id === ref.run_id), "real Coding learning receipt");
}
function settled(f: Awaited<ReturnType<typeof codingProductHost>>, key: string) {
  const schedule = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!;
  return untilSetup(async () => { const task = schedule.find(key); return task && ["done", "failed", "reconcile-required"].includes(task.state) ? task : undefined; }, "real Coding learning settlement");
}

for (const canonicalOnly of [false, true]) for (const archiveAt of ["extraction", "ledger"] as const) test(`MEM-V0-C2 archiving the conversation at ${archiveAt} ${canonicalOnly ? "before business archive" : "through business owner"} refuses the next real write of what is being drawn out of it`, { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  t.after(() => release.resolve()); let extracted = 0;
  const text = "本项目以后统一用 pnpm 安装依赖";
  const f = await codingProductHost(t, async request => {
    const data = formation(request);
    if (!data) return cogniaModelResponse("已读。");
    extracted++;
    if (archiveAt === "extraction") { entered.resolve(); await release.promise; }
    const slot = data.destinations.find(item => !item.replacement)?.slots.convention; assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit",
      evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  await reviewed(f);
  const system = ensureSystemAgentService(f.host, f.home); await system.ready;
  const capability = system.agentHost.adapter("prologue").memory!, withCaller = capability.withCaller.bind(capability);
  const observe = (current: AgentMemoryCapability): AgentMemoryCapability => ({ ...current,
    candidates: { ...current.candidates, form: async input => {
      const result = await current.candidates.form(input);
      if (archiveAt === "ledger") { assert.ok(result.items.some(item => item.candidate), "SDK has confirmed it before App ledger registration"); entered.resolve(); await release.promise; }
      return result;
    } }, withCaller: caller => observe(current.withCaller(caller)),
    ...(current.withExecution ? { withExecution: control => observe(current.withExecution!(control)) } : {}),
  });
  t.mock.method(capability, "withCaller", (caller: Parameters<typeof withCaller>[0]) => observe(withCaller(caller)));
  const a = await round(f, text, { title: "归档时的记忆写入" }), task = await queued(f, a.ref);
  await entered.promise;
  const reference = { project_id: f.project.project_id, storage_key: f.project.database_path };
  if (canonicalOnly) {
    assert.equal((await system.agentHost.adapter("prologue").sessionLifecycle!.archive({ runtime_id: "prologue", session_id: a.ref.session_id })).state, "archived");
    assert.equal((await f.call<{ session: { archived: boolean } }>(f.project.project_id, coding + `/sessions/${a.id}`)).body.session.archived, false, "SDK success precedes the deliberately unwritten business side");
  } else await f.host.actionClient(reference).invoke(await f.host.localPersonContext(reference),
    { capability_id: "coding.sessions.update", provider_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, { session_id: a.id, archive: true });
  release.resolve();
  const ended = await settled(f, task.key); assert.equal(ended.state, "failed", JSON.stringify(ended));
  assert.equal(extracted, 1, "retry cannot send the archived source to the extractor again");
  const candidates = await f.call<{ candidates: unknown[] }>(f.project.project_id, "/api/memory/overview?scope=project");
  assert.deepEqual([candidates.status, candidates.body.candidates], [200, []], "nothing is registered");
  const entries = await system.agentHost.adapter("prologue").memory!.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, consumer: "ui", project_id: f.project.project_id, person: true, current_scene: "coding", purpose: "management" }).candidates.list(STORE.scope, STORE.owner);
  assert.equal(entries.length, archiveAt === "extraction" ? 0 : 1, "what the SDK confirmed before stays; archive refuses only the subsequent candidate or ledger write");
});

test("MEM-V0-C2 derived work without a protected personal original never enters automatic learning", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("已读。"));
  const work = await round(f, "本项目以后统一用 pnpm 安装依赖", { original: false });
  await untilSetup(async () => {
    const current = await f.call<{ session: { state: string } }>(f.project.project_id, coding + `/sessions/${work.id}`);
    return current.body.session.state === "done" ? true : undefined;
  }, "original Coding follower recorded terminal work");
  const tasks = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!.list("memory.learn");
  assert.equal(tasks.filter(task => task.session_id === work.ref.session_id).length, 0);
});

for (const reinstalled of [false, true]) test(`MEM-V0-C2 queued Host restart ${reinstalled ? "rejects a replacement installation generation" : "re-enters the normally assembled current Coding owner"}`, { timeout: 60_000 }, async t => {
  let extracted = 0;
  const text = "本项目以后统一用 pnpm 安装依赖";
  const f = await codingProductHost(t, request => {
    const data = formation(request); if (!data) return cogniaModelResponse("已读。"); extracted++;
    const slot = data.destinations.find(item => !item.replacement)?.slots.convention; assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit", evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  const originalService = ensureSystemAgentService(f.host, f.home); await originalService.ready;
  const adapter = originalService.agentHost.adapter("prologue"), schedule = adapter.schedule!, enqueue = schedule.enqueue.bind(schedule);
  t.mock.method(schedule, "enqueue", (input: Parameters<typeof enqueue>[0], control: Parameters<typeof enqueue>[1]) => enqueue({ ...input, ...(input.kind === "memory.learn" ? { due_at: new Date(Date.now() + 5000).toISOString() } : {}) }, control));
  const work = await round(f, text), saved = await queued(f, work.ref);
  assert.equal(saved.state, "queued"); assert.equal(extracted, 0);
  const payload = saved.payload as { owner: { install_id: string; installation_generation: string } };
  assert.ok(payload.owner.installation_generation); assert.equal(JSON.stringify(saved.payload).includes(text), false);
  await f.host.close();
  if (reinstalled) {
    const { LocalSqliteStorage } = await import("@molis-ai/molis-work-storage");
    const storage = new LocalSqliteStorage(f.project.database_path);
    try {
      const records = installRecordsOf(storage.db), original = records.get(payload.owner.install_id); assert.ok(original);
      records.save({ ...original, installation_generation: randomUUID() });
    } finally { storage.close(); }
  }
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const reopened = new MolisWorkLocalHost({ homeDirectory: f.home });
  try {
    const withCatalog = reopened.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    const service = ensureSystemAgentService(reopened, f.home, withCatalog); await service.ready;
    const queue = service.agentHost.adapter("prologue").schedule!;
    const outcome = await untilSetup(async () => { const task = queue.find(saved.key); return task && ["done", "failed", "reconcile-required"].includes(task.state) ? task : undefined; }, "queued task after real Host restart");
    assert.equal(outcome.state, reinstalled ? "failed" : "done", JSON.stringify(outcome));
    assert.equal(extracted, reinstalled ? 0 : 1);
  } finally { await reopened.close(); }
});

test("MEM-V0-C2 archive during the real SDK first-Storage beforeCommit wait leaves no durable learning task or extraction", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), rejected = Promise.withResolvers<unknown>();
  t.after(() => release.resolve()); let extracted = 0;
  const f = await codingProductHost(t, request => { if (formation(request)) extracted++; return cogniaModelResponse("已读。"); });
  const originalService = ensureSystemAgentService(f.host, f.home); await originalService.ready;
  const adapter = originalService.agentHost.adapter("prologue"), schedule = adapter.schedule!, enqueue = schedule.enqueue.bind(schedule);
  t.mock.method(schedule, "enqueue", async (input: Parameters<typeof enqueue>[0], control: Parameters<typeof enqueue>[1]) => {
    if (input.kind !== "memory.learn") return enqueue(input, control);
    assert.ok(control?.beforeCommit, "production follow supplies the SDK admission control");
    try { return await enqueue(input, { ...control, beforeCommit: async () => {
      const final = await control.beforeCommit!(); reached.resolve(); await release.promise; return final;
    } }); } catch (error) { rejected.resolve(error); throw error; }
  });
  // An automatic first-round rename would independently invalidate the archive's session revision.
  const work = await round(f, "本项目以后统一用 pnpm 安装依赖", { title: "归档时的记忆写入" }); await reached.promise;
  const reference = { project_id: f.project.project_id, storage_key: f.project.database_path };
  await f.host.actionClient(reference).invoke(await f.host.localPersonContext(reference),
    { capability_id: "coding.sessions.update", provider_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, { session_id: work.id, archive: true });
  release.resolve(); assert.ok(await rejected.promise);
  assert.equal(schedule.list("memory.learn").filter(task => task.session_id === work.ref.session_id).length, 0);
  assert.equal(extracted, 0);
  await f.host.close();
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const reopened = new MolisWorkLocalHost({ homeDirectory: f.home });
  try {
    const withCatalog = reopened.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    const service = ensureSystemAgentService(reopened, f.home, withCatalog); await service.ready;
    const queue = service.agentHost.adapter("prologue").schedule!;
    assert.equal(queue.list("memory.learn").filter(task => task.session_id === work.ref.session_id).length, 0, "fresh Host sees no accepted queue record");
    assert.equal(extracted, 0);
  } finally { await reopened.close(); }
});

test("MEM-V0-C2 a failed Run with a protected original never starts automatic learning", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => new Response("controlled provider refusal", { status: 400 }));
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, coding + "/sessions", {}); assert.equal(created.status, 200);
  const text = "本项目以后统一用 pnpm 安装依赖";
  const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, coding + `/sessions/${created.body.session.session_id}/runs`, {
    task: text, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text },
  });
  assert.equal(result.status, 200); assert.equal((await f.ended(result.body.run.ref)).phase, "failed");
  await untilSetup(async () => { const current = await f.call<{ session: { state: string } }>(f.project.project_id, coding + `/sessions/${created.body.session.session_id}`); return current.body.session.state === "failed" ? true : undefined; }, "original Coding follower recorded failure");
  assert.equal(ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!.list("memory.learn").filter(task => task.session_id === result.body.run.ref.session_id).length, 0);
});

test("MEM-V0-C2 what waits from an Assistant conversation is no part of what is drawn out of a Coding one, though it says the same", { timeout: 60_000 }, async t => {
  const sources: string[][] = [], text = "本项目以后统一用 pnpm 安装依赖";
  const f = await codingProductHost(t, request => {
    const data = formation(request); if (!data) return cogniaModelResponse("已读。");
    sources.push(data.sources.map(source => source.text)); const slot = data.destinations.find(item => !item.replacement)?.slots.convention; assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit", evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  await reviewed(f);
  const sent = await f.web.post<{ work: { work_id: string; session_id: string } }>(`/projects/${f.project.project_id}/api/assistant/send`, { text, scope: f.project.project_id, request_id: randomUUID() });
  const service = ensureSystemAgentService(f.host, f.home); await service.ready;
  const schedule = service.agentHost.adapter("prologue").schedule!;
  const assistantTask = await untilSetup(async () => schedule.list("memory.learn").find(task => task.session_id === sent.work.session_id), "Assistant original pending candidate");
  assert.equal((await settled(f, assistantTask.key)).state, "done");
  const waiting = async () => (await f.call<{ candidates: Array<{ candidate_id: string }> }>(f.project.project_id, "/api/memory/overview?scope=project")).body.candidates.map(one => one.candidate_id);
  const before = await waiting(); assert.equal(before.length, 1);
  const codingRound = await round(f, text); assert.equal((await settled(f, (await queued(f, codingRound.ref)).key)).state, "done");
  assert.deepEqual(sources, [[text], [text]], "each is drawn out of its own message alone");
  assert.deepEqual(await waiting(), before, "the one that waits is asked about once");
});

test("MEM-V0-C2 with 自己记 on, one message to Coding is enough, and the same again is not kept twice", { timeout: 60_000 }, async t => {
  let extracted = 0;
  const text = "本项目以后统一用 pnpm 安装依赖";
  const f = await codingProductHost(t, request => {
    const data = formation(request); if (!data) return cogniaModelResponse("已读。"); extracted++;
    const slot = data.destinations.find(item => !item.replacement)?.slots.convention; assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit", evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  const kept = async () => (await f.call<{ items: Array<{ memory_id: string; text: string; source: string; basis: string; approved_by: { by: string; policy: string; version: number } }> }>(f.project.project_id, "/api/memory/overview?scope=project")).body.items;
  const a = await round(f, text); assert.equal((await settled(f, (await queued(f, a.ref)).key)).state, "done");
  const [first, ...more] = await kept(); assert.deepEqual(more, []);
  assert.deepEqual([first!.text, first!.source, first!.basis, first!.approved_by], [text, "auto", "explicit", { by: "policy", policy: "memory.write-gate", version: 1 }]);
  const b = await round(f, text); assert.equal((await settled(f, (await queued(f, b.ref)).key)).state, "done");
  assert.deepEqual([extracted, (await kept()).map(one => one.memory_id)], [2, [first!.memory_id]]);
});

test("what a Coding conversation learned the hard way is there for the next one in the project (decision 139)", { timeout: 90_000 }, async t => {
  const text = "这个项目的测试要先清缓存再跑", offered: string[][] = []; let looked = "";
  const f = await codingProductHost(t, request => {
    const data = formation(request);
    if (data) {
      const slots = data.destinations.find(item => !item.replacement)!.slots; offered.push(Object.keys(slots).sort());
      const source = data.sources.find(one => one.text === text);
      return cogniaModelResponse(JSON.stringify({ drafts: source ? [{ slot_id: slots.experience, text, suggested_basis: "explicit", evidence: [{ source_id: source.id, quote: text }] }] : [] }));
    }
    if (!JSON.stringify(request.messages).includes("继续修测试") || !request.tools?.some(tool => tool.name === "list-memories")) return cogniaModelResponse("已读。");
    const last = JSON.stringify(request.messages.at(-1));
    if (!last.includes("tool_result")) return cogniaScriptedResponse({ name: "list-memories", input: { card_id: "unfiled" } });
    looked = JSON.stringify(request.messages); return cogniaModelResponse("已看。");
  });
  const { project_id } = f.project, first = await round(f, text); assert.equal((await settled(f, (await queued(f, first.ref)).key)).state, "done");
  assert.deepEqual(offered[0], ["convention", "experience", "fact", "preference"]);
  const { items } = (await f.call<{ items: Array<{ kind: string; spaces: string[] }> }>(project_id, "/api/memory/overview?scope=project")).body;
  assert.deepEqual(items.map(item => [item.kind, item.spaces]), [["experience", [project_id]]], "kept where it was learned");
  await round(f, "继续修测试");
  assert.ok(looked.includes(text), "a new conversation of the project opens it");
});

test("MEM-V0-C2 SDK candidate success followed by App projection failure retries the same operation and records one candidate", { timeout: 60_000 }, async t => {
  let extracted = 0;
  const text = "本项目以后统一用 pnpm 安装依赖";
  const f = await codingProductHost(t, request => {
    const data = formation(request); if (!data) return cogniaModelResponse("已读。"); extracted++;
    const slot = data.destinations.find(item => !item.replacement)?.slots.convention; assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit", evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  await reviewed(f);
  const system = ensureSystemAgentService(f.host, f.home); await system.ready;
  const memory = system.agentHost.adapter("prologue").memory!, withCaller = memory.withCaller.bind(memory);
  let committed = false, failProjection = true, canonical: { candidate_id: string; version: number } | undefined;
  const operations: string[] = [];
  const observe = (capability: AgentMemoryCapability): AgentMemoryCapability => ({ ...capability,
    candidates: { ...capability.candidates,
      form: async input => { operations.push(input.operation_id); const result = await capability.candidates.form(input);
        canonical ??= result.items.find(item => item.candidate)?.candidate; committed = !!canonical; return result; },
      get: async input => {
        const entry = await capability.candidates.get(input);
        if (committed && failProjection) {
          failProjection = false; assert.ok(entry); assert.equal(entry.candidate_id, canonical!.candidate_id);
          const before = await f.call<{ candidates: unknown[] }>(f.project.project_id, "/api/memory/overview?scope=project");
          assert.equal(before.body.candidates.length, 0, "SDK has committed; App ledger has not yet recorded this candidate");
          throw new Error("controlled canonical receipt readback failure before ledger projection");
        }
        return entry;
      },
    }, withCaller: caller => observe(capability.withCaller(caller)),
    ...(capability.withExecution ? { withExecution: control => observe(capability.withExecution!(control)) } : {}),
  });
  t.mock.method(memory, "withCaller", (caller: Parameters<typeof withCaller>[0]) => observe(withCaller(caller)));
  const work = await round(f, text), task = await queued(f, work.ref), result = await settled(f, task.key);
  assert.equal(result.state, "done", JSON.stringify(result)); assert.equal(result.runs, 2); assert.equal(extracted, 2, "the original bounded form retry makes another real extraction; it does not promise exactly-once model calls");
  assert.equal(operations.length, 2); assert.equal(new Set(operations).size, 1, "retry keeps the original SDK formation operation");
  const after = await f.call<{ candidates: Array<{ candidate_id: string; version: number }> }>(f.project.project_id, "/api/memory/overview?scope=project");
  assert.equal(after.body.candidates.length, 1); assert.equal(after.body.candidates[0]!.candidate_id, canonical!.candidate_id); assert.equal(after.body.candidates[0]!.version, canonical!.version);
  const entries = await memory.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: f.project.project_id, consumer: "ui", person: true, current_scene: "coding", purpose: "management" }).candidates.list(STORE.scope, STORE.owner);
  assert.equal(entries.length, 1); assert.equal(entries[0]!.sources?.length, 1, "projection recovery cannot manufacture a second original");
});

test("MEM-V0-C2 a real Host process interruption after durable running is recovered as reconcile-required without owner replay", { timeout: 60_000 }, async t => {
  const { spawn } = await import("node:child_process"); const { fileURLToPath } = await import("node:url");
  let extracted = 0;
  const f = await codingProductHost(t, request => { if (formation(request)) extracted++; return cogniaModelResponse("已读。"); });
  const service = ensureSystemAgentService(f.host, f.home); await service.ready;
  const schedule = service.agentHost.adapter("prologue").schedule!, enqueue = schedule.enqueue.bind(schedule);
  t.mock.method(schedule, "enqueue", (input: Parameters<typeof enqueue>[0], control: Parameters<typeof enqueue>[1]) => enqueue({ ...input, ...(input.kind === "memory.learn" ? { due_at: new Date(Date.now() + 10_000).toISOString() } : {}) }, control));
  const work = await round(f, "本项目以后统一用 pnpm 安装依赖"), task = await queued(f, work.ref); assert.equal(task.state, "queued");
  await f.host.close();
  const child = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/coding-memory-running-crash.mjs", import.meta.url)), f.home, f.project.project_id, task.key], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = "", stderr = ""; child.stdout.on("data", chunk => { stdout += chunk; }); child.stderr.on("data", chunk => { stderr += chunk; });
  const exit = await new Promise<number | null>((resolve, reject) => { child.on("exit", resolve); child.on("error", reject); });
  assert.equal(exit, 0, stderr); assert.match(stdout, /running-durable/);
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const reopened = new MolisWorkLocalHost({ homeDirectory: f.home });
  try {
    const catalog = reopened.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    const next = ensureSystemAgentService(reopened, f.home, catalog); await next.ready;
    const recovered = next.agentHost.adapter("prologue").schedule!.find(task.key); assert.ok(recovered);
    assert.equal(recovered.state, "reconcile-required"); assert.equal(recovered.runs, 1); assert.equal(extracted, 0);
    assert.equal(next.agentHost.adapter("prologue").schedule!.find(task.key)!.state, "reconcile-required", "no automatic owner attempt is dispatched during normal startup");
  } finally { await reopened.close(); }
});


test("MEM-V0-A4-L an unrelated canonical Session archive leaves the real Coding formation and ledger intact", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  const text = "本项目以后统一用 pnpm 安装依赖"; let extracted = 0;
  const f = await codingProductHost(t, async request => {
    const data = formation(request); if (!data) return cogniaModelResponse("已读。");
    extracted++; entered.resolve(); await release.promise;
    const slot = data.destinations.find(item => !item.replacement)?.slots.convention; assert.ok(slot);
    return cogniaModelResponse(JSON.stringify({ drafts: [{ slot_id: slot, text, suggested_basis: "explicit", evidence: data.sources.map(source => ({ source_id: source.id, quote: source.text })) }] }));
  });
  await reviewed(f);
  const a = await round(f, text), task = await queued(f, a.ref); await entered.promise;
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue"), original = await adapter.readSession({ runtime_id: "prologue", session_id: a.ref.session_id });
  const c = await adapter.createSession({ ...original.owner, title: "Unrelated Session", role_id: "unrelated" });
  assert.equal((await adapter.sessionLifecycle!.archive(c)).state, "archived"); release.resolve();
  assert.equal((await settled(f, task.key)).state, "done"); assert.equal(extracted, 1);
  const entries = await adapter.memory!.withCaller({ actor_id: LOCAL_PERSON_ACTOR_ID, consumer: "ui", project_id: f.project.project_id, person: true, current_scene: "coding", purpose: "management" }).candidates.list(STORE.scope, STORE.owner);
  assert.equal(entries.length, 1, "the source-confirmed canonical candidate is durable");
  const overview = await f.call<{ candidates: Array<{ candidate_id: string }> }>(f.project.project_id, "/api/memory/overview?scope=project");
  assert.equal(overview.body.candidates.length, 1, "unrelated Session writes do not suppress actual App ledger registration");
});

test("MEM-V0-C2 what the person says while a Coding round goes on by itself is learned, once; the words it goes on from were learned with the round they opened", { timeout: 120_000 }, async t => {
  const learned: string[][] = [], opening = "先等导出的文件", wish = "本项目以后统一用 pnpm 安装依赖", going = Promise.withResolvers<void>(), said = Promise.withResolvers<void>();
  t.after(() => said.resolve());
  const replies: Array<() => Promise<Response> | Response> = [
    () => cogniaScriptedResponse({ name: "board-open", input: { id: "export", title: "Wait for the export", onFailure: "block-for-human" } }),
    () => cogniaScriptedResponse({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ready.txt" } }], reason: "The export" } }),
    () => cogniaModelResponse("在等。"),
    async () => { going.resolve(); await said.promise; return cogniaModelResponse("到了。"); }];
  const f = await codingProductHost(t, async request => {
    const data = formation(request);
    if (data) { learned.push(data.sources.map(source => source.text)); return cogniaModelResponse(JSON.stringify({ drafts: [] })); }
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const next = finishSteps(request.messages as never);
    return await replies.shift()?.() ?? (next ? cogniaScriptedResponse(next) : cogniaModelResponse("记下了。"));
  });
  const { project_id } = f.project, { body: { session: { session_id } } } = await f.call<{ session: { session_id: string } }>(project_id, coding + "/sessions", {}), at = `${coding}/sessions/${session_id}`;
  const started = await f.call<{ run: { ref: AgentRunRef } }>(project_id, `${at}/runs`, { task: opening, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: opening } });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const { ref } = started.body.run;
  await f.ended(ref);
  assert.equal((await settled(f, (await queued(f, ref)).key)).state, "done");
  await writeFile(join(f.directory, "ready.txt"), "OK\n");
  await going.promise;
  const runs = async () => (await f.call<{ runs: AgentRunView[] }>(project_id, `${at}/runs`)).body.runs, on = (await runs())[1]!, input_id = randomUUID();
  assert.deepEqual(on.frozen.continued_from, ref);
  const sent = await f.call(project_id, `${at}/control`, { kind: "steer", run_id: on.ref.run_id, text: wish, mode: "next-boundary", key: `send.${input_id}`, original_input: { input_id, text: wish, use: "supplement" } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  said.resolve();
  assert.equal((await f.ended(on.ref)).phase, "completed");
  assert.equal((await settled(f, (await queued(f, on.ref)).key)).state, "done");
  assert.deepEqual(learned, [[opening], [wish]]);
});

test("P1-16 nightly plugin-conversation task performs zero project/plugin wake when ineligible on a dormant project, and wakes only the owning plugin when eligible", { timeout: 120_000 }, async t => {
  const CODING_ID = builtinPluginUuid("coding"), ISSUES_ID = builtinPluginUuid("issues");
  const TRIED = "构建一直报找不到类型，清 node_modules 没用", HELPED = "先跑一次 pnpm --filter build 再编就过了", LESSON = "构建报找不到类型时，先编上游包再编当前包即可通过。";
  let looked = 0;
  const f = await codingProductHost(t, request => {
    const content = request.messages.at(-1)!.content, prompt = typeof content === "string" ? content : content.map(block => block.text ?? "").join("\n");
    const data = extractFencedMaterials(prompt)?.data as { sources?: unknown; messages?: { id: string; text: string }[] } | undefined;
    if (data?.sources) return cogniaModelResponse(JSON.stringify({ drafts: [] }));
    if (!data?.messages) return cogniaModelResponse("已读。");
    looked++;
    const quote = (text: string) => ({ message_id: data.messages!.find(one => one.text === text)!.id, quote: text });
    return cogniaModelResponse(JSON.stringify({ accounts: [{ ended: quote(HELPED).message_id, paragraphs: [{ text: LESSON, quotes: [quote(TRIED), quote(HELPED)] }] }] }));
  }, { plugins: [CODING_ID, ISSUES_ID] });
  const pid = f.project.project_id;
  const created = await f.call<{ session: { session_id: string } }>(pid, coding + "/sessions", {});
  const runRound = async (text: string) => {
    const res = await f.call<{ run: { ref: AgentRunRef } }>(pid, coding + `/sessions/${created.body.session.session_id}/runs`, {
      task: text, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
      original_input: { input_id: randomUUID(), text },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await f.ended(res.body.run.ref)).phase, "completed");
    const schedule = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!;
    await untilSetup(async () => schedule.list("memory.learn").find(task => task.payload.run_id === res.body.run.ref.run_id && task.payload.source_kind === "plugin-run" && task.state === "done"), "plugin-run settled");
    return res.body.run.ref;
  };

  // Run only 1 round (ineligible for >=2 round nightly account), close Host so project is dormant.
  await runRound(TRIED);
  const initialSchedule = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!;
  const night1 = initialSchedule.list("memory.learn").find(task => task.payload.source_kind === "plugin-conversation")!;
  assert.ok(night1);
  await initialSchedule.cancel(night1.key);
  await f.host.close();

  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const openDormant = async () => {
    const host = new MolisWorkLocalHost({ homeDirectory: f.home });
    const withCatalog = host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog);
    const system = ensureSystemAgentService(host, f.home, withCatalog);
    await system.ready;
    return { host, schedule: system.agentHost.adapter("prologue").schedule!, pHost: existingPartitionPluginHost(f.home)! };
  };
  const waitTask = (schedule: NonNullable<ReturnType<typeof ensureSystemAgentService>["agentHost"]> extends never ? never : Awaited<ReturnType<typeof openDormant>>["schedule"], key: string) =>
    untilSetup(async () => { const task = schedule.find(key); return task && ["done", "failed", "reconcile-required"].includes(task.state) ? task : undefined; }, `task ${key} settled`);

  // Case 1: 1-round conversation on dormant project -> ZERO project/plugin wake.
  {
    const d = await openDormant();
    try {
      const key = `${night1.key}:one-round`;
      await d.schedule.enqueue({ key, session_id: night1.session_id, kind: night1.kind, payload: night1.payload, due_at: new Date().toISOString(), max_attempts: 1 });
      assert.equal((await waitTask(d.schedule, key)).state, "done");
      assert.deepEqual([d.host.projects().length, d.pHost.isPartitionOpen(pid), d.pHost.platform(CODING_ID, pid), d.pHost.platform(ISSUES_ID, pid), looked],
        [0, false, undefined, undefined, 0], "ineligible 1-round conversation must not wake dormant project or plugins");
    } finally { await d.host.close(); }
  }

  // Reopen via fixture host to add a 2nd round so the conversation now has >= 2 rounds.
  await f.restart();
  await runRound(HELPED);
  const s2 = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").schedule!;
  const night2 = s2.list("memory.learn").find(task => task.payload.source_kind === "plugin-conversation") ?? night1;
  if (night2.state === "queued") await s2.cancel(night2.key);
  await f.host.close();

  // Case 2: 2-round conversation with learn_from_work OFF -> ZERO wake.
  // Case 3: 2-round conversation with nightly budget exhausted -> ZERO wake & deferred for next night.
  // Case 4: 2-round eligible conversation on dormant project -> wakes ONLY Coding (not Issues, partition stays closed).
  {
    const d = await openDormant();
    try {
      const memService = memoryHostFor(d.host)!.service;
      const personCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: pid, consumer: "ui" as const, person: true as const };

      // Case 2: learn_from_work disabled
      savePrefs(memService, personCaller, "project", { learn_from_work: false });
      const keyOff = `${night2.key}:prefs-off`;
      await d.schedule.enqueue({ key: keyOff, session_id: night2.session_id, kind: night2.kind, payload: night2.payload, due_at: new Date().toISOString(), max_attempts: 1 });
      assert.equal((await waitTask(d.schedule, keyOff)).state, "done");
      assert.deepEqual([d.host.projects().length, d.pHost.isPartitionOpen(pid), d.pHost.platform(CODING_ID, pid), d.pHost.platform(ISSUES_ID, pid), looked],
        [0, false, undefined, undefined, 0], "learn_from_work=false must not wake dormant project or plugins");

      // Case 3: nightly budget exhausted (most = 0)
      savePrefs(memService, personCaller, "project", { learn_from_work: true });
      saveNightlyMost(memService["ports"].ledger, LOCAL_PERSON_ACTOR_ID, 0);
      const keyBudget = `${night2.key}:budget-zero`;
      await d.schedule.enqueue({ key: keyBudget, session_id: night2.session_id, kind: night2.kind, payload: night2.payload, due_at: new Date().toISOString(), max_attempts: 1 });
      assert.equal((await waitTask(d.schedule, keyBudget)).state, "done");
      assert.deepEqual([d.host.projects().length, d.pHost.isPartitionOpen(pid), d.pHost.platform(CODING_ID, pid), d.pHost.platform(ISSUES_ID, pid), looked],
        [0, false, undefined, undefined, 0], "exhausted nightly budget must not wake dormant project or plugins");
      assert.equal(memService.askedLast(LOCAL_PERSON_ACTOR_ID)?.put_off, true, "budget-exhausted task records nightly deferral without waking project");

      // Case 4: eligible on dormant project -> wakes ONLY Coding, never Issues, never opens full project partition.
      saveNightlyMost(memService["ports"].ledger, LOCAL_PERSON_ACTOR_ID, null);
      const keyEligible = `${night2.key}:eligible`;
      await d.schedule.enqueue({ key: keyEligible, session_id: night2.session_id, kind: night2.kind, payload: night2.payload, due_at: new Date().toISOString(), max_attempts: 1 });
      assert.equal((await waitTask(d.schedule, keyEligible)).state, "done");
      assert.equal(looked, 1, "eligible dormant conversation runs nightly account extraction");
      assert.equal(d.pHost.isPartitionOpen(pid), false, "targeted plugin wake does not open full project partition");
      assert.equal(d.pHost.platform(ISSUES_ID, pid), undefined, "sibling plugin Issues is never woken for Coding memory learning");
      const kept = (await memService.list(personCaller)).items.filter(item => item.text === LESSON);
      assert.deepEqual(kept.map(item => [item.kind, item.spaces]), [["experience", [pid]]], "experience saved in project scope");
    } finally { await d.host.close(); }
  }
});
