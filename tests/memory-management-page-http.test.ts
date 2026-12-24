import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryChangeResult, type MemoryItem, type MemoryPageResponse, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import type { AgentMemoryCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MemoryService, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";

test("overview and filtered HTTP pages share the real bounded Action and never fetch a formal full list", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const saved: string[] = [];
  for (let index = 0; index < 43; index++) {
    const result = await client.invoke(memoryActions.write, { scope: "personal", text: `Distinct personal convention number ${index}`, kind: "convention" }) as MemoryWriteResult;
    assert.ok(result.memory); saved.push(result.memory.memory_id);
  }
  const ledger = openMemoryLedger({ homeDirectory: env.home });
  try { ledger.savePair(LOCAL_PERSON_ACTOR_ID, { pair_id: "actual-pending-pair", kind: "conflict", scope: "personal", project_id: null,
    owner: LOCAL_PERSON_ACTOR_ID, state: "pending", a: { memory_id: saved[0]!, text: "Old copy must be re-read", source: "manual" },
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
  assert.equal(response.status, 200, JSON.stringify(first)); assert.equal(first.items.length, 40); assert.ok(first.items.every(item => item.owner === LOCAL_PERSON_ACTOR_ID)); assert.equal(calls, 1);
  assert.equal(first.exhausted, false); assert.deepEqual(first.total, { kind: "unknown" }); assert.deepEqual(first.labels, { objects: {} });
  assert.equal(first.pairs, null); assert.equal(fullLists, 0, "even a nonempty pending pair must not trigger a first-screen full read");
  const next = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify({ scope: "personal", cursor: first.cursor }))}`);
  const last = await next.json() as MemoryPageResponse;
  assert.equal(next.status, 200, JSON.stringify(last)); assert.equal(last.exhausted, true); assert.equal(calls, 2);
  assert.deepEqual([...first.items, ...last.items].map(item => item.memory_id).sort(), saved.sort());
  const empty = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify({ scope: "personal", query: "no-matching-body", limit: 1 }))}`);
  const search = await empty.json() as MemoryPageResponse;
  assert.equal(empty.status, 200, JSON.stringify(search)); assert.deepEqual(search.items, []); assert.equal(search.exhausted, false); assert.ok(search.cursor);
  assert.deepEqual(search.total, { kind: "unknown" }); assert.ok(Number.isSafeInteger(search.scanned) && search.scanned > 0, "a search that found nothing still says how many records it looked at"); assert.equal(fullLists, 0);
  const pairs = await env.request("/api/memory/pairs?scope=personal"), pairResult = await pairs.json() as { pairs: Array<{ pair_id: string }> };
  assert.equal(pairs.status, 200, JSON.stringify(pairResult)); assert.deepEqual(pairResult.pairs.map(pair => pair.pair_id), ["actual-pending-pair"]);
  assert.ok(fullLists > 0, "only the explicit pair query retains its existing full-read behavior");
});

test("the overview counts every memory only when asked to", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  for (const text of ["Answer in short sentences", "Keep a formal tone in letters"]) await client.invoke(memoryActions.write, { scope: "personal", text, kind: "preference" });
  const counts = async (query: string) => (await (await env.request(`/api/memory/overview?scope=personal${query}`)).json() as { counts?: { personal: number; project: number } }).counts;
  assert.deepEqual([(await counts("&counts=1"))?.personal, await counts("")], [2, undefined]);
});

test("one unreadable memory does not take the memory page down", { timeout: 20_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS)), ids: string[] = [];
  for (const text of ["Answer in short sentences", "Keep a formal tone in letters"]) ids.push((await client.invoke(memoryActions.write, { scope: "personal", text, kind: "preference" }) as MemoryWriteResult).memory!.memory_id);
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
  for (const input of [{ scope: "app" }, { limit: 0 }, { filter: { kinds: ["unknown"] } }]) {
    const response = await env.request(`/api/memory/page?input=${encodeURIComponent(JSON.stringify(input))}`);
    assert.notEqual(response.status, 200);
  }
  assert.equal(calls, 0);
  const agent = bindActionClient(env.host.homeActionClient(), () => ({ ...person(MEMORY_PERMISSIONS), audience: "agent", principal: { kind: "assistant" } }));
  await assert.rejects(agent.invoke(memoryActions.page, { scope: "personal" }), { code: "actions.forbidden" }); assert.equal(calls, 0);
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
    const { memory: saved } = await client.invoke(memoryActions.write, { scope: "personal", text, kind: "convention" });
    assert.ok(saved);
    const change = await env.request("/api/memory/change", { method: "POST", body: { memory_id: saved.memory_id,
      action: "reclassify", expected_version: saved.version, kind, classification: { scenes: ["common"], lifecycle: "long-term" }, operation_id: crypto.randomUUID() } });
    const corrected = await change.json() as MemoryChangeResult;
    assert.equal(change.status, 200, JSON.stringify(corrected));
    assert.ok(corrected.memory);
    assert.deepEqual(identity(corrected.memory), { memory_id: saved.memory_id, kind, text, version: saved.version + 1 });

    const saveConvention = async () => {
      const response = await env.request("/api/memory/items", { method: "POST", body: { scope: "personal", text, kind: "convention", operation_id: crypto.randomUUID() } });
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

test("B4 selected batch and discovery use the actual protected HTTP Actions and drop foreign owner input", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const saved = (await client.invoke(memoryActions.write, { scope: "personal", text: "HTTP选中批量真实正文", kind: "preference" })).memory!;
  const input = { scope: "personal", action: "disable", items: [{ memory_id: saved.memory_id, expected_version: saved.version }] };
  const response = await env.request("/api/memory/batch", { method: "POST", body: { ...input, owner: "someone-else", operation_id: crypto.randomUUID() } });
  const done = await response.json() as { complete: boolean; items: { memory_id: string; outcome: string }[] };
  assert.equal(response.status, 200, JSON.stringify(done));
  assert.equal(done.complete, true);
  assert.deepEqual(done.items.map(item => [item.memory_id, item.outcome]), [[saved.memory_id, "completed"]]);
  assert.equal(JSON.stringify(done).includes("someone-else"), false);
  assert.notEqual((await env.request("/api/memory/operations?scope=app")).status, 200);
  const operations = await env.request("/api/memory/operations?scope=personal");
  assert.equal(operations.status, 200); assert.equal(JSON.stringify(await operations.json()).includes(saved.text), false);
  const agent = bindActionClient(env.host.homeActionClient(), () => ({ ...person(MEMORY_PERMISSIONS), audience: "agent", principal: { kind: "assistant" } }));
  await assert.rejects(agent.invoke(memoryActions.operations, { scope: "personal" }), { code: "actions.forbidden" });
});

// MR-11, C-02: the store's own code never reaches a page, so an edit it refuses for a provider's key is told apart from a write whose outcome is unknown.
test("an edit carrying a provider's key is refused in words over HTTP and leaves nothing behind; a changed retry is not called refused", { timeout: 30_000 }, async t => {
  const env = await serveHomeRuntime(t), client = bindActionClient(env.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  const key = ["sk-proj-", "abcdefghijklmnopqrstu12345"].join(""); // Put together here, so that this file holds no key shape itself.
  const saved = (await client.invoke(memoryActions.write, { scope: "personal", text: "Answer in short sentences", kind: "preference" }) as MemoryWriteResult).memory!;
  const change = async (body: object) => {
    const response = await env.request("/api/memory/change", { method: "POST", body: { memory_id: saved.memory_id, expected_version: saved.version, ...body } });
    return { status: response.status, body: await response.json() as { code?: string; text_key?: string; error?: string; details?: { outcome?: string } } };
  };
  const state = async () => ({ page: (await client.invoke(memoryActions.page, { scope: "personal" })).items, history: await client.invoke(memoryActions.history, { memory_id: saved.memory_id }),
    changes: await client.invoke(memoryActions.changes, { scope: "personal" }), waiting: await client.invoke(memoryActions.operations, { scope: "personal" }) }), before = await state();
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
  const service = memoryHostFor(env.host)!.service, saved = (await client.invoke(memoryActions.write, { scope: "personal", text: "Answer in short sentences", kind: "preference" }) as MemoryWriteResult).memory!;
  const suggest = (text: string, supersedes?: string) => service.propose({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true, purpose: "management", operation_id: crypto.randomUUID() },
    { scope: "personal", text, kind: "preference", basis: "explicit", why: "Said twice this week", from: "work", ...(supersedes ? { supersedes } : {}) });
  const alone = await suggest("Keep a formal tone in letters"), replacing = await suggest("Answer in one short sentence", saved.memory_id);
  const accept = async (candidate: { candidate_id: string; version: number }, text: string, operation_id: string = crypto.randomUUID()) => {
    const response = await env.request(`/api/memory/candidates/${candidate.candidate_id}/accept`, { method: "POST", body: { expected_version: candidate.version, text, operation_id } });
    return { status: response.status, body: await response.json() as { code?: string; text_key?: string; details?: { outcome?: string } } };
  };
  const steps = () => { const ledger = openMemoryLedger({ homeDirectory: env.home }); try { return ledger.tasks("operation", LOCAL_PERSON_ACTOR_ID); } finally { ledger.close(); } };
  const state = async () => ({ page: (await client.invoke(memoryActions.page, { scope: "personal" })).items, waiting: await client.invoke(memoryActions.candidates, { scope: "personal" }),
    changes: await client.invoke(memoryActions.changes, { scope: "personal" }), steps: steps() }), before = await state();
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
