import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryChangeResult, type MemoryItem, type MemoryPageResponse, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AgentMemoryCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MemoryService, openMemoryLedger, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";

test("overview and filtered HTTP pages share the real bounded Action and never fetch a formal full list", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const saved: string[] = [];
  for (let index = 0; index < 43; index++) {
    const result = await client.invoke(memoryActions.write, { spaces: ["*"], text: `Distinct personal convention number ${index}`, kind: "convention" }) as MemoryWriteResult;
    assert.ok(result.memory); saved.push(result.memory.memory_id);
  }
  const ledger = openMemoryLedger({ homeDirectory: env.home });
  try { ledger.savePair(LOCAL_PERSON_ACTOR_ID, { pair_id: "actual-pending-pair", kind: "conflict", spaces: ["*"],
    state: "pending", a: { memory_id: saved[0]!, text: "Old copy must be re-read", source: "manual" },
    b: { memory_id: saved[1]!, text: "Another old copy", source: "manual" }, why: "Needs a person", created_at: new Date().toISOString() }); }
  finally { ledger.close(); }
  const system = ensureSystemAgentService(env.host, env.home); await system.ready;
  const memory = system.agentHost.adapter("prologue").memory!; let fullLists = 0;
  const observe = (bound: AgentMemoryCapability): AgentMemoryCapability => ({ ...bound,
    withCaller: caller => observe(bound.withCaller(caller)),
    ...(bound.withExecution ? { withExecution: control => observe(bound.withExecution!(control)) } : {}),
    list: async (scope, owner) => { fullLists++; return bound.list(scope, owner); },
  });
  const bind = memory.withCaller.bind(memory);
  t.mock.method(memory, "withCaller", (caller: Parameters<AgentMemoryCapability["withCaller"]>[0]) => observe(bind(caller)));
  t.mock.method(MemoryService.prototype, "list", async () => { assert.fail("HTTP management must not use the old full list"); });
  let calls = 0; const page = MemoryService.prototype.page;
  t.mock.method(MemoryService.prototype, "page", function(this: MemoryService, ...args: Parameters<MemoryService["page"]>) { calls++; return page.apply(this, args); });
  const response = await env.request("/api/memory/overview?scope=personal"), first = await response.json() as MemoryPageResponse & { labels: { objects: object }; pairs: null };
  assert.equal(response.status, 200, JSON.stringify(first)); assert.equal(first.items.length, 40); assert.ok(first.items.every(item => item.spaces.join() === "*")); assert.equal(calls, 1);
  assert.equal(first.exhausted, false); assert.deepEqual(first.total, { kind: "unknown" }); assert.deepEqual(first.labels, { objects: {} });
  assert.equal(first.pairs, null); assert.equal(fullLists, 0, "even a nonempty pending pair must not trigger a first-screen full read");
  const next = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify({ spaces: ["*", "personal"], cursor: first.cursor }))}`);
  const last = await next.json() as MemoryPageResponse;
  assert.equal(next.status, 200, JSON.stringify(last)); assert.equal(last.exhausted, true); assert.equal(calls, 2);
  assert.deepEqual([...first.items, ...last.items].map(item => item.memory_id).sort(), saved.sort());
  const empty = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify({ spaces: ["*"], query: "no-matching-body", limit: 1 }))}`);
  const search = await empty.json() as MemoryPageResponse;
  assert.equal(empty.status, 200, JSON.stringify(search)); assert.deepEqual(search.items, []); assert.equal(search.exhausted, true); assert.equal(search.cursor, undefined);
  assert.deepEqual(search.total, { kind: "exact", value: 0 }); assert.equal(search.scanned, 43, "a search that found nothing read on to the end and says how many records it looked at"); assert.equal(fullLists, 0);
  const pairResult = await bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS)).invoke(memoryActions.pairs, { spaces: ["*", "personal"] });
  assert.deepEqual(pairResult.pairs.map(pair => pair.pair_id), ["actual-pending-pair"]);
  assert.ok(fullLists > 0, "only the explicit pair query retains its existing full-read behavior");
});

test("the overview counts every memory only when asked to", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  for (const text of ["Answer in short sentences", "Keep a formal tone in letters"]) await client.invoke(memoryActions.write, { spaces: ["*"], text, kind: "preference" });
  const counts = async (query: string) => (await (await env.request(`/api/memory/overview?scope=personal${query}`)).json() as { counts?: { total: number } }).counts;
  assert.deepEqual([(await counts("&counts=1"))?.total, await counts("")], [2, undefined]);
});

test("one unreadable memory does not take the memory page down", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS)), ids: string[] = [];
  for (const text of ["Answer in short sentences", "Keep a formal tone in letters"]) ids.push((await client.invoke(memoryActions.write, { spaces: ["*"], text, kind: "preference" }) as MemoryWriteResult).memory!.memory_id);
  const system = ensureSystemAgentService(env.host, env.home); await system.ready;
  const memory = system.agentHost.adapter("prologue").memory!, bind = memory.withCaller.bind(memory);
  const damaged = (bound: AgentMemoryCapability): AgentMemoryCapability => ({ ...bound, withCaller: caller => damaged(bound.withCaller(caller)),
    ...(bound.withExecution ? { withExecution: control => damaged(bound.withExecution!(control)) } : {}),
    history: async input => { if (input.memory_id === ids[0]) throw Object.assign(new Error("That stored memory does not match its identity or shape."), { code: "MEMORY_NOT_ACCEPTED" }); return bound.history(input); } });
  t.mock.method(memory, "withCaller", (caller: Parameters<AgentMemoryCapability["withCaller"]>[0]) => damaged(bind(caller)));
  const response = await env.request("/api/memory/overview?scope=personal"), shown = await response.json() as { changes: Array<{ memory_id: string; text: string; text_unreadable?: true }> };
  assert.equal(response.status, 200, JSON.stringify(shown));
  assert.deepEqual(shown.changes.map(change => [change.memory_id, change.text, change.text_unreadable]), [[ids[1], "Keep a formal tone in letters", undefined], [ids[0], "", true]]);
});

test("page Action denies a non-person before the Service, drops an injected owner and rejects invalid cursor changes", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t); let calls = 0; const page = MemoryService.prototype.page;
  t.mock.method(MemoryService.prototype, "page", function(this: MemoryService, ...args: Parameters<MemoryService["page"]>) { calls++; return page.apply(this, args); });
  for (const input of [{ spaces: [] }, { limit: 0 }, { filter: { kinds: ["unknown"] } }]) {
    const response = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify(input))}`);
    assert.notEqual(response.status, 200);
  }
  assert.equal(calls, 0);
  const agent = bindActionClient(env.host.homeActionClient(), () => ({ ...person(MEMORY_PERMISSIONS), audience: "agent", principal: { kind: "assistant" } }));
  await assert.rejects(agent.invoke(memoryActions.page, { spaces: ["*"] }), { code: "actions.forbidden" }); assert.equal(calls, 0);
  const response = await env.request("/api/memory/page?input=%7B"); assert.notEqual(response.status, 200); assert.equal(calls, 0);
  const valid = await env.request("/api/memory/page?input=%7B%7D"), body = await valid.json() as MemoryPageResponse;
  assert.equal(valid.status, 200, JSON.stringify(body)); assert.deepEqual(body.total, { kind: "exact", value: 0 });
  // An owner the input names is dropped before the Service (W1-b): the page is the person's own, the same as without it.
  const owned = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify({ owner: "someone-else" }))}`);
  assert.equal(owned.status, 200); assert.deepEqual(await owned.json(), body);
});

// MEM-22/23/28: management supports all six formal kinds. New saves only match entries of the requested kind.
test("HTTP saves keep reclassified memories separate and deduplicate identical text within a kind", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const expected: MemoryItem[] = [];
  const identity = ({ memory_id, kind, text, version }: MemoryItem) => ({ memory_id, kind, text, version });
  for (const kind of ["habit", "project-decision"] as const) {
    const text = `Classified formal text ${kind}`;
    const { memory: saved } = await client.invoke(memoryActions.write, { spaces: ["*"], text, kind: "convention" });
    assert.ok(saved);
    const change = await env.request("/api/memory/change", { method: "POST", body: { memory_id: saved.memory_id,
      action: "reclassify", expected_version: saved.version, kind, classification: { scenes: ["common"], lifecycle: "long-term" }, operation_id: crypto.randomUUID() } });
    const corrected = await change.json() as MemoryChangeResult;
    assert.equal(change.status, 200, JSON.stringify(corrected));
    assert.ok(corrected.memory);
    assert.deepEqual(identity(corrected.memory), { memory_id: saved.memory_id, kind, text, version: saved.version + 1 });

    const saveConvention = async () => {
      const response = await env.request("/api/memory/items", { method: "POST", body: { spaces: ["*"], text, kind: "convention", operation_id: crypto.randomUUID() } });
      const result = await response.json() as MemoryWriteResult;
      assert.equal(response.status, 200, JSON.stringify(result));
      return result;
    };
    const written = await saveConvention();
    assert.equal(written.outcome, "written");
    assert.ok(written.memory);
    assert.notEqual(written.memory.memory_id, saved.memory_id);
    assert.equal(written.memory.kind, "convention");
    assert.equal(written.memory.text, text);
    const duplicate = await saveConvention();
    assert.equal(duplicate.outcome, "duplicate");
    assert.ok(duplicate.memory);
    assert.deepEqual(identity(duplicate.memory), identity(written.memory));
    expected.push(corrected.memory, written.memory);
  }
  const overview = await env.request("/api/memory/overview?scope=personal");
  assert.equal(overview.status, 200);
  const { items } = await overview.json() as MemoryPageResponse;
  assert.equal(items.length, 4);
  assert.deepEqual(new Set(items.map(identity)), new Set(expected.map(identity)));
});

test("B4 selected batch and discovery are the person's own Actions and drop foreign owner input", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const saved = (await client.invoke(memoryActions.write, { spaces: ["*"], text: "HTTP选中批量真实正文", kind: "preference" })).memory!;
  const input = { action: "disable", items: [{ memory_id: saved.memory_id, expected_version: saved.version }] };
  const done = await client.invoke(memoryActions.batch, { ...input, owner: "someone-else" } as never);
  assert.equal(done.complete, true);
  assert.deepEqual(done.items.map(item => [item.memory_id, item.outcome]), [[saved.memory_id, "completed"]]);
  assert.equal(JSON.stringify(done).includes("someone-else"), false);
  assert.equal(JSON.stringify(await client.invoke(memoryActions.operations, {})).includes(saved.text), false);
  const agent = bindActionClient(env.host.homeActionClient(), () => ({ ...person(MEMORY_PERMISSIONS), audience: "agent", principal: { kind: "assistant" } }));
  await assert.rejects(agent.invoke(memoryActions.operations, {}), { code: "actions.forbidden" });
});

// MR-11, C-02: the store's own code never reaches a page, so an edit it refuses for a provider's key is told apart from a write whose outcome is unknown.
test("an edit carrying a provider's key is refused in words over HTTP and leaves nothing behind; a changed retry is not called refused", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const key = ["sk-proj-", "abcdefghijklmnopqrstu12345"].join(""); // Put together here, so that this file holds no key shape itself.
  const saved = (await client.invoke(memoryActions.write, { spaces: ["*"], text: "Answer in short sentences", kind: "preference" }) as MemoryWriteResult).memory!;
  const change = async (body: object) => {
    const response = await env.request("/api/memory/change", { method: "POST", body: { memory_id: saved.memory_id, expected_version: saved.version, ...body } });
    return { status: response.status, body: await response.json() as { code?: string; text_key?: string; error?: string; details?: { outcome?: string } } };
  };
  const state = async () => ({ page: (await client.invoke(memoryActions.page, { spaces: ["*"] })).items, history: await client.invoke(memoryActions.history, { memory_id: saved.memory_id }),
    changes: await client.invoke(memoryActions.changes, { spaces: ["*"] }), waiting: await client.invoke(memoryActions.operations, {}) }), before = await state();
  const steps = () => { const ledger = openMemoryLedger({ homeDirectory: env.home }); try { return ledger.tasks("operation", LOCAL_PERSON_ACTOR_ID); } finally { ledger.close(); } };
  const started = steps(), kept = { text: saved.text, kind: "preference" as const }, classification = { scenes: ["common"], lifecycle: "long-term" as const };
  for (const edit of [{ action: "update", text: `Answer with ${key}` }, { action: "reclassify", ...kept, classification, text: `Answer with ${key}` },
    { action: "update", ...kept, applies: { task: `calling with ${key}` } }, { action: "reclassify", ...kept, classification, applies: { task: `calling with\n${key}` } },
    { action: "update", ...kept, applies: { object_kinds: [key] } }, { action: "update", ...kept, applies: { objects: [{ plugin_id: "plugin", kind: "page", id: key }] } }]) {
    const refused = await change({ ...edit, operation_id: crypto.randomUUID() });
    assert.deepEqual([refused.status, refused.body.code, refused.body.text_key, refused.body.details], [400, "memory.invalid", "workbench.memory.refused.vendor-key", { outcome: "refused" }], JSON.stringify(edit));
    assert.equal(JSON.stringify(refused.body).includes(key), false);
  }
  assert.deepEqual([await state(), steps()], [before, started]);

  const operation_id = crypto.randomUUID(), text = "Answer in one sentence";
  assert.equal((await change({ action: "update", text, operation_id })).status, 200);
  const retried = await change({ action: "update", text: "Answer in two sentences", operation_id });
  assert.notEqual(retried.status, 200);
  assert.notEqual(retried.body.code, "memory.invalid"); assert.notEqual(retried.body.text_key, "workbench.memory.refused.vendor-key"); assert.equal(retried.body.details?.outcome, undefined);
  assert.deepEqual((await state()).page.map(item => item.text), [text]);
});

// MR-11, C-02: the same for the words a person puts in place of a suggestion's, whether it stands alone or replaces a memory.
test("a suggestion reworded with a provider's key is refused in words over HTTP, stays waiting and leaves nothing behind", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const key = ["sk-proj-", "abcdefghijklmnopqrstu12345"].join(""); // Put together here, so that this file holds no key shape itself.
  await ensureSystemAgentService(env.host, env.home).ready;
  const service = memoryHostFor(env.host)!.service, saved = (await client.invoke(memoryActions.write, { spaces: ["*"], text: "Answer in short sentences", kind: "preference" }) as MemoryWriteResult).memory!;
  const suggest = (text: string, supersedes?: string) => service.propose({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true, purpose: "management", operation_id: crypto.randomUUID() },
    { text, kind: "preference", basis: "explicit", why: "Said twice this week", from: "work", ...(supersedes ? { supersedes } : {}) });
  const alone = await suggest("Keep a formal tone in letters"), replacing = await suggest("Answer in one short sentence", saved.memory_id);
  const accept = async (candidate: { candidate_id: string; version: number }, text: string, operation_id: string = crypto.randomUUID()) => {
    const response = await env.request(`/api/memory/candidates/${candidate.candidate_id}/accept`, { method: "POST", body: { expected_version: candidate.version, ...(candidate === replacing ? { expected_target_version: saved.version } : {}), text, operation_id } });
    return { status: response.status, body: await response.json() as { code?: string; text_key?: string; details?: { outcome?: string } } };
  };
  const steps = () => { const ledger = openMemoryLedger({ homeDirectory: env.home }); try { return ledger.tasks("operation", LOCAL_PERSON_ACTOR_ID); } finally { ledger.close(); } };
  const state = async () => ({ page: (await client.invoke(memoryActions.page, {})).items, waiting: await client.invoke(memoryActions.candidates, {}),
    changes: await client.invoke(memoryActions.changes, {}), steps: steps() }), before = await state();
  for (const candidate of [alone, replacing]) {
    const refused = await accept(candidate, `${candidate.text} with ${key}`);
    assert.deepEqual([refused.status, refused.body.code, refused.body.text_key, refused.body.details], [400, "memory.invalid", "workbench.memory.refused.vendor-key", { outcome: "refused" }], candidate.text);
    assert.equal(JSON.stringify(refused.body).includes(key), false);
  }
  assert.deepEqual(await state(), before);

  const operation_id = crypto.randomUUID();
  assert.equal((await accept(alone, "Keep a formal tone in every letter", operation_id)).status, 200);
  assert.equal((await accept(replacing, "Answer in two short sentences")).status, 200);
  const retried = await accept(alone, "Keep a friendly tone in letters", operation_id);
  assert.notEqual(retried.status, 200); assert.notEqual(retried.body.text_key, "workbench.memory.refused.vendor-key"); assert.equal(retried.body.details?.outcome, undefined);
  assert.deepEqual((await state()).page.map(item => item.text).sort(), ["Answer in two short sentences", "Keep a formal tone in every letter"]);
});

// MEM-20: use the real HTTP envelope, action gateway and SDK writer, not an internal parser export.
test("Memory retries preserve their operation identity while HTTP calls and authority remain independent", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t), seen: MemoryCaller[] = [];
  const write = MemoryService.prototype.write;
  t.mock.method(MemoryService.prototype, "write", function(this: MemoryService, ...args: Parameters<MemoryService["write"]>) {
    seen.push(args[0]); return write.apply(this, args);
  });
  const operation_id = randomUUID(), body = { operation_id, spaces: ["*"], text: "Keep summaries concise.", kind: "preference" };
  const first = await env.request("/api/memory/items", { method: "POST", body });
  const saved = await first.json() as MemoryWriteResult;
  assert.equal(first.status, 200, JSON.stringify(saved)); assert.ok(saved.memory);
  const second = await env.request("/api/memory/items", { method: "POST", body: structuredClone(body) });
  const retried = await second.json() as MemoryWriteResult;
  assert.equal(second.status, 200, JSON.stringify(retried));
  assert.equal(retried.memory?.memory_id, saved.memory.memory_id);
  assert.equal(retried.memory?.version, saved.memory.version);
  assert.equal(seen[0]!.operation_id, operation_id); assert.equal(seen[1]!.operation_id, operation_id);
  assert.equal(seen[0]!.person, true); assert.equal(seen[1]!.person, true);
  const firstCall = first.headers.get("x-molis-work-call-id"), secondCall = second.headers.get("x-molis-work-call-id");
  assert.ok(firstCall); assert.ok(secondCall); assert.notEqual(firstCall, secondCall);
  assert.notEqual(firstCall, operation_id); assert.notEqual(secondCall, operation_id);
  const unprivileged = bindActionClient(env.host.homeActionClient(), () => ({ ...person(MEMORY_PERMISSIONS), audience: "agent", principal: { kind: "assistant" }, call_id: "unprivileged-command" }));
  const reached = seen.length;
  await assert.rejects(unprivileged.invoke(memoryActions.write, { spaces: ["*"], text: "May not claim a person." }),
    { code: "memory.unavailable", text_key: "workbench.memory.error.run-expired" });
  assert.equal(seen.length, reached, "the refused runtime command does not reach the memory Service");
  const changed = await env.request("/api/memory/items", { method: "POST", body: { ...body, text: "Changed command must be rejected." } });
  assert.notEqual(changed.status, 200);
  const list = await env.request("/api/memory/overview?scope=personal");
  const overview = await list.json() as { items: Array<{ text: string }> };
  assert.equal(list.status, 200, JSON.stringify(overview));
  assert.deepEqual(overview.items.map(item => item.text), [body.text]);
});

test("invalid HTTP Memory identities fail before dispatch and an aborted request cancels the live writer", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t);
  let calls = 0, entered!: (caller: MemoryCaller) => void, settled!: (error: unknown) => void;
  const held = new Promise<MemoryCaller>(resolve => { entered = resolve; });
  const finished = new Promise<unknown>(resolve => { settled = resolve; });
  const write = MemoryService.prototype.write;
  t.mock.method(MemoryService.prototype, "write", async function(this: MemoryService, ...args: Parameters<MemoryService["write"]>) {
    calls++; const caller = args[0];
    assert.ok(caller.signal, "the actual transport cancellation must reach the Memory writer");
    entered(caller);
    if (!caller.signal.aborted) await new Promise<void>(resolve => caller.signal!.addEventListener("abort", () => resolve(), { once: true }));
    try { const result = await write.apply(this, args); settled(undefined); return result; }
    catch (error) { settled(error); throw error; }
  });
  for (const operation_id of ["", "../target", 1, {}, "a".repeat(1000)]) {
    const reply = await env.request("/api/memory/items", { method: "POST", body: { operation_id, spaces: ["*"], text: "Must not be saved." } });
    assert.notEqual(reply.status, 200);
    assert.equal((await reply.json() as { code: string }).code, "memory.invalid");
  }
  assert.equal(calls, 0);
  const controller = new AbortController();
  const request = env.request("/api/memory/items", { method: "POST", signal: controller.signal,
    body: { operation_id: randomUUID(), spaces: ["*"], text: "Cancelled before saving." } });
  const rejected = assert.rejects(request, /abort/i);
  const caller = await held; controller.abort(); await rejected;
  if (!caller.signal!.aborted) await new Promise<void>(resolve => caller.signal!.addEventListener("abort", () => resolve(), { once: true }));
  assert.throws(() => caller.signal!.throwIfAborted(), { code: "actions.cancelled" });
  assert.ok(await finished, "the production writer must reject after cancellation before the persisted state is checked");
  const overview = await env.request("/api/memory/overview?scope=personal");
  const empty = await overview.json() as { items: unknown[] };
  assert.equal(overview.status, 200, JSON.stringify(empty)); assert.deepEqual(empty.items, []);
});

const RENEWAL_START = Date.parse("2026-10-24T08:00:00Z"), RENEWAL_DAY = 86_400_000;

// MEM-08/17/28/34: real HTTP -> Action -> trusted caller -> Service -> persistent SDK owner.
test("HTTP renewal keeps the original decision after a lost response, rejects injected authority and does not enable disabled memory", { timeout: 30_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: RENEWAL_START });
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  assert.equal(memoryActions.change.capability_id, "memory.change");
  const saved = (await client.invoke(memoryActions.write, { spaces: ["*"], text: "The original HTTP expiry decision", kind: "convention",
    expires_at: new Date(RENEWAL_START + 1000).toISOString() })).memory!;
  const disabled = (await client.invoke(memoryActions.change, { memory_id: saved.memory_id, expected_version: saved.version, action: "disable" })).memory!;
  t.mock.timers.setTime(RENEWAL_START + 2000);
  const body = { action: "renew", memory_id: disabled.memory_id, expected_version: disabled.version,
    expires_at: new Date(RENEWAL_START + RENEWAL_DAY).toISOString(), operation_id: randomUUID() };
  const post = (value: unknown, authorized = true) => env.request("/api/memory/change", { method: "POST", body: value, authorized });
  assert.notEqual((await post(body, false)).status, 200);
  const identities = [{ actor_id: "other-person" }, { owner: "other-person" }, { person: true }, { namespace: "foreign-plugin" }, { session_id: "untrusted-session" }];
  for (const injected of [{ expires_at: null }, { expires_at: undefined }, { text: "Mixed edit" }]) {
    const response = await post({ ...body, ...injected, operation_id: randomUUID() });
    assert.notEqual(response.status, 200, JSON.stringify(await response.json()));
  }
  const agent = bindActionClient(env.host.homeActionClient(), () => ({ ...person(MEMORY_PERMISSIONS), audience: "agent", principal: { kind: "assistant" } }));
  await assert.rejects(agent.invoke(memoryActions.change, { memory_id: body.memory_id, expected_version: body.expected_version, action: "renew", expires_at: body.expires_at }), { code: "actions.forbidden" });
  const change = MemoryService.prototype.change; let loseReply = true;
  t.mock.method(MemoryService.prototype, "change", async function(this: MemoryService, ...args: Parameters<MemoryService["change"]>) {
    const result = await change.apply(this, args);
    if (args[1].action === "renew" && loseReply) { loseReply = false; throw new Error("Committed response unavailable"); }
    return result;
  });
  const lost = await post(body); assert.notEqual(lost.status, 200);
  const replayResponse = await post(body), replay = await replayResponse.json() as MemoryChangeResult;
  assert.equal(replayResponse.status, 200, JSON.stringify(replay)); assert.equal(replay.memory!.version, disabled.version + 1);
  assert.equal(replay.memory!.expires_at, body.expires_at); assert.equal(replay.memory!.state, "disabled"); assert.equal(replay.memory!.text, saved.text);
  for (const injected of identities) {
    const named = await post({ ...body, ...injected }), result = await named.json() as MemoryChangeResult;
    assert.equal(named.status, 200, JSON.stringify(result)); assert.deepEqual(result.memory, replay.memory, "the same renewal, the person's own");
    assert.doesNotMatch(JSON.stringify(result), /other-person|foreign-plugin|untrusted-session/u);
  }
  const history = await client.invoke(memoryActions.history, { memory_id: saved.memory_id });
  assert.deepEqual(history.revisions.map(row => [row.version, row.by, row.expires_at]), [
    [saved.version, "person", saved.expires_at],
    [disabled.version, "person", saved.expires_at],
    [disabled.version + 1, "person", body.expires_at],
  ]);
  const changedExpiry = await post({ ...body, expires_at: new Date(RENEWAL_START + 2 * RENEWAL_DAY).toISOString() }); assert.equal(changedExpiry.status, 409);
  const changedAction = await post({ memory_id: saved.memory_id, expected_version: disabled.version, action: "remove", operation_id: body.operation_id });
  assert.equal(changedAction.status, 409);
  const pageResponse = await env.request("/api/memory/page?input=" + encodeURIComponent(JSON.stringify({ spaces: ["*"] })));
  const page = await pageResponse.json() as MemoryPageResponse; assert.equal(pageResponse.status, 200);
  assert.equal(page.items[0]!.expired, false); assert.equal(page.items[0]!.state, "disabled");
  const later = (await client.invoke(memoryActions.change, { action: "update", memory_id: saved.memory_id,
    expected_version: replay.memory!.version, text: "The later HTTP decision" })).memory!;
  const stale = await post(body), staleError = await stale.json() as { code: string };
  assert.equal(stale.status, 409, JSON.stringify(staleError)); assert.equal(staleError.code, "agent.memory_conflict");
  assert.equal((await client.invoke(memoryActions.list, {})).items[0]!.text, later.text);
});

test("project HTTP renewal cannot cross the trusted project or create an unknown formal identity", { timeout: 30_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: RENEWAL_START });
  const env = await serveHomeRuntime(t), a = await env.project("Expiry owner A"), b = await env.project("Expiry owner B");
  const client = bindActionClient(env.host.actionClient(a.reference), () => person(MEMORY_PERMISSIONS, a.project_id));
  const saved = (await client.invoke(memoryActions.write, { text: "A project-specific expiry", kind: "convention",
    expires_at: new Date(RENEWAL_START + 1000).toISOString() })).memory!;
  t.mock.timers.setTime(RENEWAL_START + 2000);
  const body = { memory_id: saved.memory_id, expected_version: saved.version, action: "renew", expires_at: new Date(RENEWAL_START + RENEWAL_DAY).toISOString(), operation_id: randomUUID() };
  const refused = await env.request(`/projects/${b.project_id}/api/memory/change`, { method: "POST", body });
  assert.notEqual(refused.status, 200, JSON.stringify(await refused.json()));
  const valid = await env.request(`/projects/${a.project_id}/api/memory/change`, { method: "POST", body });
  const result = await valid.json() as MemoryChangeResult; assert.equal(valid.status, 200, JSON.stringify(result));
  assert.equal(result.memory!.memory_id, saved.memory_id); assert.deepEqual(result.memory!.spaces, [a.project_id]);
  const missing = await env.request(`/projects/${a.project_id}/api/memory/change`, { method: "POST", body: { ...body,
    memory_id: "unknown-formal-ref", operation_id: randomUUID() } });
  assert.notEqual(missing.status, 200); assert.equal((await client.invoke(memoryActions.page, { spaces: [a.project_id] })).items.length, 1);
});
