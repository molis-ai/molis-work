import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRecalledMemory, AgentRunHandle, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MemoryService, defaultPrefs, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { memoryRuntimePolicy, type MemoryRuntimePolicyOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { openAccess, policyFacts } from "./fixtures/memory-service-home.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { memoryLookup, opensUnfiled } from "./fixtures/memory-card-opening.js";
import { memoryUses } from "./fixtures/memory-uses.js";

const project = "run-facts", coding = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "agent", plugin_id: coding, current_scene: "coding" } as const;
const person = { ...caller, consumer: "ui", person: true, purpose: "management" } as const;

async function finished(adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, handle: AgentRunHandle, expected = "completed"): Promise<AgentRunView> {
  const until = Date.now() + 15_000;
  for (;;) {
    const view = await adapter.read(handle.ref);
    if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) {
      assert.equal(view.phase, expected, JSON.stringify({ phase: view.phase, stop_reason: view.stop_reason }));
      return view;
    }
    if (Date.now() > until) assert.fail(`Run did not finish: ${view.phase}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** Real Node/HTTP/SQLite and production App authority; scripted model output is engineering evidence, not model quality. */
// MEM-14: memory reaches the model only through the SDK's own read and its receipt, on the asynchronous Run path; Molis
// prepares no body of its own (the §9.2 benefit clause is MEM-38's measurement, not proven here).
// MEM-07: the real Run keeps the read's receipt id into the final Context, and a round refused before dispatch keeps
// its ready read apart from delivery (injected stays empty).
// MEM-16: the recent reference is the final Context's receipt, survives a usage-sink fault and adapter reopen, a repeat read keeps it,
// and a refused round cannot replace it.
test("trusted Run goal/object facts let only applicable memory of a card the AI opens through to the final HTTP Context, also after the Session is reopened", { timeout: 40_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-run-context-")), requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    requests.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(opensUnfiled(body));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const ledger = openMemoryLedger({ homeDirectory: home });
  for (const key of ["personal", "project-default"]) ledger.savePrefs(caller.actor_id, key, { ...defaultPrefs(), auto: false });
  let alive = true, service!: MemoryService, failUsage = true;
  const owner: MemoryRuntimePolicyOwner = { alive: () => alive, ...policyFacts(() => service),
    projectExists: async id => id === project, deletingProject: () => undefined };
  const memory = memoryRuntimePolicy(() => owner);
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"),
    memoryUsage: receipt => { if (failUsage) throw new Error("isolated ledger fault"); service.settleUses(receipt); },
    memory: { ...memory, promotion: { policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
      decide: (caller, request) => service.promotion.decide(caller, request) } }, modelConfiguration: async () => ({ protocol: "openai-compatible", endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`,
      model: "scripted", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await open().catch(async error => {
    ledger.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true }); throw error;
  });
  const backend = prologueMemoryBackend(async () => adapter.memory!);
  service = new MemoryService({ access: openAccess, ledger, backend });
  try {
    const entries: Awaited<ReturnType<typeof backend.write>>[] = [];
    for (const item of [{ text: "Release checklist: ALPHA_ONLY", goal: "goal-a", object: "file" },
      { text: "Release checklist: BETA_ONLY", goal: "goal-b", object: "document" }]) {
      entries.push(await backend.withCaller(person).write({ text: item.text, origin: "person", operation_id: item.goal,
        meta: { kind: "convention", source: "manual", approved_by: { by: "person" }, classification: { scenes: ["coding"], lifecycle: "long-term" },
          applies_when: { spaces: [project], plugins: [coding], objects: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", kind: "goal", id: item.goal }], object_kinds: [item.object] } } }));
    }
    const sessionOwner = { project_id: project, plugin_id: coding, install_id: "coding", actor_id: caller.actor_id };
    const session = await adapter.createSession({ ...sessionOwner, role_id: "reader", title: "Memory context" });
    const reads = ({ spaces, facts }: AgentRecalledMemory) => memoryLookup(service, { ...caller, ...(facts ? { facts } : {}) }, spaces);
    const run = async (goal: string, object: string) => {
      const associated = [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", kind: "goal", id: goal }];
      const recipe = await service.forRun({ ...caller, work: { work_id: "work-context", title: "Release preparation" } }, { situation: { objects: associated, object_kind: object } });
      assert.ok(recipe); assert.deepEqual([recipe.pinned, recipe.directory], [[], { cards: [], unfiled: true }]);
      assert.deepEqual(recipe.facts, { plugins: [coding], objects: associated, object_kinds: [object] });
      return finished(adapter, await adapter.start({ ...sessionOwner, session, role_id: "reader", task: "Release checklist",
        role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [], memory: recipe, memory_lookup: reads(recipe) } }));
    };
    const first = await run("goal-a", "file");
    assert.equal(requests.length, 2); assert.doesNotMatch(requests[0]!, /ALPHA_ONLY|BETA_ONLY/); assert.match(requests[1]!, /ALPHA_ONLY/); assert.doesNotMatch(requests[1]!, /BETA_ONLY/);
    const verifyReceipt = (view: AgentRunView, expected: typeof entries[number]) => {
      assert.deepEqual(view.memory_recalled?.injected, [{ memory_id: expected.memory_id, version: expected.version }]);
      assert.deepEqual(view.memory_recalled?.retrievals?.map(one => one.outcome), ["none"], "the round searched for nothing: its AI opened the card");
      assert.ok(!JSON.stringify(view.memory_recalled).includes(home) && !JSON.stringify(view.memory_recalled).includes(expected.text), "the facts contain neither paths nor memory bodies");
      const contexts = view.memory_recalled?.contexts?.slice(1); assert.equal(contexts?.length, 1, "the request after the one that opened it");
      assert.equal(contexts![0]!.status, "response-observed"); assert.ok(contexts![0]!.tokens > 0);
      assert.ok(contexts![0]!.tokens <= contexts![0]!.budget_tokens);
      assert.deepEqual(contexts![0]!.references.map(ref => ({ memory_id: ref.memory_id, version: ref.version })),
        [{ memory_id: expected.memory_id, version: expected.version }]);
      assert.ok(contexts![0]!.references.every(ref => ref.receipt_id));
    };
    verifyReceipt(first, entries[0]!);
    assert.equal(first.memory_recalled?.recording_error, "memory.receipt_unrecorded");
    assert.deepEqual(memoryUses(home, { work_id: "work-context" }), [], "a failed projection does not fabricate saved usage or repeat the model call");
    await adapter.close(); adapter = await open();
    failUsage = false;
    const recovered = await adapter.read(first.ref);
    assert.deepEqual(recovered.memory_recalled?.contexts, first.memory_recalled?.contexts, "Run replay preserves the exact receipts without reading again");
    assert.equal(requests.length, 2, "restoring the original receipt does not dispatch another model request");
    assert.equal(recovered.memory_recalled?.recording_error, undefined);
    const firstUse = memoryUses(home, { work_id: "work-context" });
    assert.equal(firstUse.length, 1);
    assert.deepEqual([firstUse[0]!.memory_id, firstUse[0]!.memory_version, firstUse[0]!.at], [entries[0]!.memory_id, entries[0]!.version, first.started_at]);
    await adapter.read(first.ref);
    assert.deepEqual(memoryUses(home, { work_id: "work-context" }), firstUse, "repeat read preserves the original receipt and round time");
    const second = await run("goal-b", "document");
    assert.equal(requests.length, 4); assert.match(requests[3]!, /BETA_ONLY/); assert.doesNotMatch(requests[3]!, /ALPHA_ONLY/);
    verifyReceipt(second, entries[1]!);
    assert.equal(memoryUses(home, { work_id: "work-context" }).length, 2);
    assert.notEqual(second.ref.run_id, first.ref.run_id);
    const recipe = await service.forRun({ ...caller, work: { work_id: "refused-work", title: "Refused release" } },
      { situation: { objects: [{ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", kind: "goal", id: "goal-a" }], object_kind: "file" } });
    assert.ok(recipe);
    let finalFenceChecks = 0;
    const refused = await finished(adapter, await adapter.start({ ...sessionOwner, session, role_id: "reader", task: "Release checklist",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [], memory: recipe, memory_lookup: reads(recipe) } },
    { beforeDispatch: () => () => { if (requests.length > 4) { finalFenceChecks++; throw new Error("current dispatch authorization withdrawn"); } } }), "failed");
    assert.equal(requests.length, 5, "refusal after Context preparation makes no HTTP request");
    assert.ok(finalFenceChecks > 0, "the same-call closure reaches the final transport check before a not-dispatched receipt");
    assert.ok(refused.memory_recalled?.contexts?.some(context => context.status === "not-dispatched"));
    assert.deepEqual(refused.memory_recalled?.injected, [], "opened alone is never projected as delivered memory");
    assert.deepEqual(memoryUses(home, { work_id: "refused-work" }), []);
    assert.equal(ledger.lastUse(entries[0]!.memory_id)?.work, "work-context", "a refused round is not a use");
    assert.deepEqual((await backend.withCaller(person).list()).map(row => row.memory_id).sort(), entries.map(row => row.memory_id).sort());
  } finally {
    alive = false; await adapter.close(); ledger.close();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

/** The same real Node/HTTP/SQLite App wiring as above, for the cases that only need one Run and its final HTTP body. */
async function runRig(options: { appId?: string; home?: string } = {}) {
  const ownHome = !options.home;
  const home = options.home ?? await mkdtemp(join(tmpdir(), "molis-memory-run-rig-")), requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    requests.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"model":"scripted","choices":[{"index":0,"delta":{"content":"Ready."},"finish_reason":null}]}\n\n'
      + 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  if (ownHome) {
    const initialOwner = acquireStorageOwner(join(home, "agent-runtime"));
  initialOwner.release();
  }
  const ledger = openMemoryLedger({ homeDirectory: home });
  if (ownHome) for (const key of ["personal", "project-default"]) ledger.savePrefs(caller.actor_id, key, { ...defaultPrefs(), auto: false });
  let alive = true, service!: MemoryService;
  const owner: MemoryRuntimePolicyOwner = { alive: () => alive, ...policyFacts(() => service),
    projectExists: async id => id === project, deletingProject: () => undefined };
  const memory = memoryRuntimePolicy(() => owner);
  const close = async () => {
    alive = false; ledger.close();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    if (ownHome) await rm(home, { recursive: true, force: true });
  };
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: options.appId ?? "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"),
    memoryUsage: receipt => service.settleUses(receipt), memory: { ...memory, promotion: { policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
      decide: (caller, request) => service.promotion.decide(caller, request) } },
    modelConfiguration: async () => ({ protocol: "openai-compatible", endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`, model: "scripted", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" }).catch(async error => { await close(); throw error; });
  const backend = prologueMemoryBackend(async () => adapter.memory!);
  service = new MemoryService({ access: openAccess, ledger, backend });
  const sessionOwner = { project_id: project, plugin_id: coding, install_id: "coding", actor_id: caller.actor_id };
  const session = await adapter.createSession({ ...sessionOwner, role_id: "reader", title: "Memory context" });
  return {
    home, requests, service, backend, ledger, talking: { ...caller, session_id: session.session_id },
    opened: (...ids: string[]) => service.noteOpened(caller.actor_id, session.session_id, ids),
    save: (text: string, meta: Record<string, unknown>) => backend.withCaller(person).write({ text, origin: "person", operation_id: text,
      meta: { kind: "convention", source: "manual", approved_by: { by: "person" }, applies_when: { spaces: [project] }, ...meta } as never }),
    start: async (recipe: NonNullable<Awaited<ReturnType<MemoryService["forRun"]>>>, expected = "completed") => finished(adapter, await adapter.start({ ...sessionOwner, session, role_id: "reader", task: "Release checklist", role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [], memory: recipe } }), expected),
    close: async () => { try { await adapter.close(); } finally { await close(); } },
  };
}

// MEM-32: a round searches the store for nothing: until its AI opens something, no memory is in the final Context, and it is told of the cards
// alone. What its conversation opened comes with it, unless the person keeps memories from coming up by themselves; the person's explicit recall
// still reads it. A Coding Run never receives an entry classified for the Assistant, whoever says it was opened. The explicit-only HTTP entry
// under the manual preset is memory-presets.test.ts "manual recall is explicit only…".
test("MEM-32 a Run carries no memory nobody opened in the final HTTP Context, explicit recall still reads, and Coding never gets Assistant entries", { timeout: 40_000 }, async () => {
  const rig = await runRig();
  try {
    const coded = await rig.save("Release checklist: CODING_ONLY", { classification: { scenes: ["coding"], lifecycle: "long-term" } });
    const other = await rig.save("Release checklist: ASSISTANT_ONLY", { classification: { scenes: ["assistant"], lifecycle: "long-term" } });
    await rig.save("Release checklist: NOT_OPENED", { kind: "preference", classification: { scenes: ["coding"], lifecycle: "long-term" } });
    const start = async (work_id: string) => { const recipe = await rig.service.forRun({ ...rig.talking, work: { work_id, title: "Release" } }, {}); assert.ok(recipe); return { recipe, view: await rig.start(recipe) }; };
    const quiet = await start("quiet");
    assert.deepEqual([quiet.recipe.pinned, quiet.recipe.directory], [[], { cards: [], unfiled: true }]);
    assert.equal(rig.requests.length, 1); assert.doesNotMatch(rig.requests[0]!, /CODING_ONLY|ASSISTANT_ONLY|NOT_OPENED/);
    assert.deepEqual(quiet.view.memory_recalled?.injected ?? [], []);
    assert.deepEqual(quiet.view.memory_recalled?.retrievals?.map(({ receipt_id: _id, ...rest }) => rest), [{ outcome: "none" }], "it attempts no algorithm and scans nothing");
    assert.deepEqual(quiet.view.memory_recalled?.selected, []);
    assert.deepEqual(quiet.view.memory_recalled?.contexts?.map(context => [context.status, context.tokens, context.references.length]), [["response-observed", 0, 0]],
      "the final Context the model saw holds no memory");
    assert.deepEqual(memoryUses(rig.home, { work_id: "quiet" }), []);
    const explicit = await rig.service.recall(person, { query: "Release checklist" });
    assert.ok(explicit.items.some(item => item.memory_id === coded.memory_id), "explicit recall is still readable while the Run read none");
    rig.opened(coded.memory_id, other.memory_id);
    const next = await start("next");
    assert.equal(rig.requests.length, 2);
    assert.match(rig.requests[1]!, /CODING_ONLY/);
    assert.doesNotMatch(rig.requests[1]!, /ASSISTANT_ONLY/, "the Coding scene never receives an Assistant entry");
    assert.doesNotMatch(rig.requests[1]!, /NOT_OPENED/, "nor one nobody opened");
    assert.deepEqual(next.view.memory_recalled?.injected.map(one => one.memory_id), [coded.memory_id]);
  } finally { await rig.close(); }
});

// MEM-25: one entry classified for two scenes is the same reference in both, with no copied body; Molis's own authority
// refuses an App that is not Molis on the same storage (it answers no for any other App id, so this part proves Molis's
// gate, not the SDK's isolation); Molis's classes are unchanged when it reopens. The SDK's own cross-App isolation, each
// App's own taxonomy and kinds the SDK does not rewrite, is Prologue packages/sdk/test/memory-access.live.test.ts
// "并行场景视图固定身份；分类跨重启保存且不同 App 隔离" (an App with another taxonomy and its own permissive authority).
test("MEM-25 two scenes share one reference without copies, and Molis's authority refuses another App on the same storage", { timeout: 40_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-two-apps-"));
  try {
    const owner = acquireStorageOwner(join(home, "agent-runtime"));
  owner.release();
    const seed = openMemoryLedger({ homeDirectory: home });
    for (const key of ["personal", "project-default"]) seed.savePrefs(caller.actor_id, key, { ...defaultPrefs(), auto: false });
    seed.close();
    const molis = await runRig({ home });
    let shared: Awaited<ReturnType<typeof molis.save>>;
    try {
      shared = await molis.save("Release checklist: SHARED_ONLY", { classification: { scenes: ["coding", "assistant"], lifecycle: "long-term" } });
      const assistant = { actor_id: caller.actor_id, project_id: project, consumer: "assistant", current_scene: "assistant", purpose: "task" } as const;
      const fromCoding = await molis.service.recall(caller, { query: "Release checklist" });
      const fromAssistant = await molis.service.recall(assistant, { query: "Release checklist" });
      assert.deepEqual(fromCoding.items.map(item => item.memory_id), [shared.memory_id]);
      assert.deepEqual(fromAssistant.items.map(item => item.memory_id), [shared.memory_id], "both scenes read the one reference");
      assert.equal((await molis.backend.withCaller(person).list()).length, 1, "no per-scene copy is stored");
    } finally { await molis.close(); }
    const other = await runRig({ home, appId: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" });
    try {
      // The runtime asks the App once for the listed scopes and refuses the whole read on a no (it used to answer empty).
      await assert.rejects(other.backend.withCaller(person).list(), { code: "MEMORY_SCOPE_DENIED" }, "Molis's authority shows another App nothing");
      await assert.rejects(other.save("Release checklist: OTHER_APP", { classification: { scenes: ["coding"], lifecycle: "long-term" } }), { code: "MEMORY_SCOPE_DENIED" });
    } finally { await other.close(); }
    const again = await runRig({ home });
    try {
      const rows = await again.backend.withCaller(person).list();
      assert.deepEqual(rows.map(row => [row.memory_id, row.meta.classification]), [[shared.memory_id, { scenes: ["coding", "assistant"], lifecycle: "long-term" }]]);
    } finally { await again.close(); }
  } finally { await rm(home, { recursive: true, force: true }); }
});
