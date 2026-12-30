import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openAccess } from "./fixtures/memory-service-home.js";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentMemoryCaller, AgentRecalledMemory, AgentRunHandle } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindableSpaces, MemoryService, defaultPrefs, switchesOf, type MemoryReaderAccess, MEMORY_GATE_POLICY, MEMORY_GATE_VERSION, openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { memoryRuntimePolicy, prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "frozen-policy", consumer: "agent", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", current_scene: "coding" } as const;
const person = { ...caller, consumer: "ui", person: true, purpose: "management" } as const;

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const home = await mkdtemp(join(tmpdir(), "molis-memory-class-run-")), requests: string[] = [], authorized: AgentMemoryCaller[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request.setEncoding("utf8")) body += chunk;
    requests.push(body); response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"choices":[{"index":0,"delta":{"content":"Ready."},"finish_reason":null}]}\n\n'
      + 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const storageOwner = acquireStorageOwner(join(home, "agent-runtime"));
  const ledger = openMemoryLedger({ homeDirectory: home, storageOwner });
  for (const key of ["personal", "project-default"]) ledger.savePrefs(caller.actor_id, key, { ...defaultPrefs(), auto: false });
  let alive = true, service!: MemoryService, beforeCaller: () => Promise<void> = async () => {};
  let transformCaller: (trusted: AgentMemoryCaller | undefined) => AgentMemoryCaller | undefined = trusted => trusted;
  /** 谁能用, as the permission service answers it: the spaces switched off for this reader. */
  const off = new Set<string>(), access: MemoryReaderAccess = { ...openAccess, mayUse: space => !off.has(space) };
  const policy = memoryRuntimePolicy(() => ({ skipped: () => [], alive: () => alive, forgettingPhase: () => service.forgettingPhase(),
    prefsIn: space => { const { scope, project_id } = switchesOf(space); return service.prefsFor(caller.actor_id, scope, project_id); },
    cards: () => ({ access: () => "usual", inFull: false }), lastKnown: () => ({ spaces: [] }), bindableSpaces: (who, automatic) => bindableSpaces(who, { prefsFor: (...of) => service.prefsFor(...of), access, gives: () => true }, automatic),
    projectExists: async project => project === caller.project_id, deletingProject: () => undefined }));
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.work", appVersion: "1.0.0" }, storageRoot: join(home, "agent-runtime"), storageOwner,
    memory: { ...policy, promotion: { policy: MEMORY_GATE_POLICY, version: MEMORY_GATE_VERSION,
      decide: (caller, request) => service.promotion.decide(caller, request) },
      callerForSession: async (owner, id) => { await beforeCaller(); return transformCaller(await policy.callerForSession(owner, id)); }, authorize: async (trusted, request, owner) => { authorized.push(structuredClone(trusted)); return policy.authorize(trusted, request, owner); } },
    modelConfiguration: async () => ({ protocol: "openai-compatible", endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  let adapter: Awaited<ReturnType<typeof open>>;
  t.after(async () => { alive = false; await adapter?.close(); ledger.close(); storageOwner.release(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); });
  adapter = await open();
  const backend = prologueMemoryBackend(async () => adapter.memory!);
  service = new MemoryService({ access, ledger, backend });
  const entry = await backend.withCaller(person).write({ text: "Release checklist: FROZEN_CONVENTION", origin: "person", operation_id: "seed",
    meta: { kind: "convention", source: "manual", approved_by: { by: "person" }, classification: { scenes: ["coding"], lifecycle: "long-term" }, applies_when: { spaces: [caller.project_id] } } });
  const owner = { project_id: caller.project_id, plugin_id: caller.plugin_id, install_id: "coding", actor_id: caller.actor_id };
  const session = await adapter.createSession({ ...owner, role_id: "reader", title: "Frozen policy" });
  // Its conversation opened the one there is: what a round starts with is what was opened before and may be read now.
  service.noteOpened(caller.actor_id, session.session_id, [entry.memory_id]);
  const recipe = async () => { const memory = await service.forRun({ ...caller, session_id: session.session_id }, {}); assert.ok(memory); return memory; };
  const run = async (memory: AgentRecalledMemory, beforeDispatch?: () => void | Promise<void>) => {
    const handle = await adapter.start({ ...owner, session, role_id: "reader", task: "Release checklist",
      role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [], memory } }, { beforeDispatch });
    return finish(handle);
  };
  const finish = async (handle: AgentRunHandle) => {
    for (const until = Date.now() + 15_000;; await new Promise(resolve => setTimeout(resolve, 10))) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      assert.ok(Date.now() < until, `run did not finish: ${view.phase}`);
    }
  };
  return { service, backend, entry, off, requests, authorized, recipe, run, get adapter() { return adapter; },
    beforeCaller: (check: () => Promise<void>) => { beforeCaller = check; },
    transformCaller: (transform: typeof transformCaller) => { transformCaller = transform; },
    restart: async () => { await adapter.close(); adapter = await open(); } };
}

// MR-20: a round's spaces are the ones allowed when it started. Opening one later is for the next round.
test("a round keeps the spaces it started with after one is opened, while the next round reads it", { timeout: 40_000 }, async t => {
  const f = await fixture(t);
  f.off.add(caller.project_id);
  const frozen = await f.recipe();
  assert.deepEqual(frozen.spaces, ["*"]);
  f.off.clear();
  const first = await f.run(frozen);
  assert.equal(first.phase, "completed", first.stop_reason);
  assert.deepEqual(first.memory_spaces, ["*"]);
  assert.equal(f.requests.length, 1); assert.doesNotMatch(f.requests[0]!, /FROZEN_CONVENTION/);
  assert.ok(f.authorized.some(item => item.purpose === "task" && item.spaces?.length === 1), "the SDK authority saw the actual Run snapshot");
  const second = await f.run(await f.recipe());
  assert.equal(second.phase, "completed", second.stop_reason); assert.match(f.requests[1]!, /FROZEN_CONVENTION/);
  assert.deepEqual(second.memory_spaces, ["*", caller.project_id]);
  await f.restart();
  assert.deepEqual([(await f.adapter.read(first.ref)).memory_spaces, (await f.adapter.read(second.ref)).memory_spaces], [["*"], ["*", caller.project_id]]);
  assert.equal(f.requests.length, 2, "reading a round again does not run its model again");
  const task = f.backend.withCaller({ ...caller, session_id: first.ref.session_id, purpose: "task", spaces: first.memory_spaces! });
  assert.deepEqual(await task.list(), [], "the round's own caller still reads only what it started with");
  assert.equal((await f.backend.withCaller(person).list()).length, 1, "the person's management sees it all along");
});

// C-09, MR-20: closing a space acts on a round already prepared, before anything of it leaves.
test("a round prepared with a space closed since is given nothing of it, and neither is the next one", { timeout: 40_000 }, async t => {
  const f = await fixture(t), prepared = await f.recipe();
  f.off.add(caller.project_id);
  assert.equal((await f.run(prepared)).phase, "completed", "the round goes on without");
  assert.doesNotMatch(f.requests[0]!, /FROZEN_CONVENTION/, "nothing of it left for the model");
  const next = await f.run(await f.recipe());
  assert.deepEqual([next.phase, next.memory_spaces], ["completed", ["*"]]); assert.doesNotMatch(f.requests[1]!, /FROZEN_CONVENTION/);
  f.off.add("personal");
  const off = await f.recipe(); assert.deepEqual([off.spaces, off.pinned, off.directory], [[], [], undefined]);
});

test("closing a space while the actual network guard waits prevents its prepared body from dispatching", { timeout: 40_000 }, async t => {
  const f = await fixture(t), recipe = await f.recipe();
  const atDispatch = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const running = f.run(recipe, async () => { atDispatch.resolve(); await release.promise; });
  try {
    await atDispatch.promise;
    f.off.add(caller.project_id);
    release.resolve();
    const view = await running;
    assert.equal(f.requests.length, 0, "a space closed at the actual network boundary must prevent the already prepared memory body from leaving");
    assert.equal(view.phase, "failed");
    assert.deepEqual(view.memory_recalled?.injected ?? [], []);
  } finally { release.resolve(); await running.catch(() => undefined); }
});

test("a resolver cannot replace the trusted project behind an unchanged SDK context while the Host guard waits", { timeout: 40_000 }, async t => {
  const f = await fixture(t), recipe = await f.recipe();
  const atDispatch = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const replacements: Array<{ original: AgentMemoryCaller; changed: AgentMemoryCaller }> = [];
  const running = f.run(recipe, async () => { atDispatch.resolve(); await release.promise; });
  try {
    await atDispatch.promise;
    assert.ok(f.authorized.some(trusted => trusted.purpose === "task" && trusted.project_id === caller.project_id),
      "the real Run reached its Host dispatch guard after authorization with the original project");
    f.transformCaller(trusted => {
      if (!trusted) return trusted;
      const changed = { ...trusted, project_id: "another-trusted-project" };
      replacements.push({ original: structuredClone(trusted), changed: structuredClone(changed) });
      return changed;
    });
    release.resolve();
    const view = await running;
    assert.ok(replacements.length > 0, "the production resolver was consulted again after the Host wait");
    for (const { original, changed } of replacements) {
      const { project_id: originalProject, ...originalContext } = original;
      const { project_id: changedProject, ...changedContext } = changed;
      assert.notEqual(changedProject, originalProject);
      assert.deepEqual(changedContext, originalContext, "only the trusted project changed; every SDK context field stayed fixed");
    }
    assert.equal(f.requests.length, 0, "an unchanged SDK context cannot authorize dispatch for another trusted project");
    assert.equal(view.phase, "failed");
    assert.deepEqual(view.memory_recalled?.injected ?? [], []);
    assert.equal(f.authorized.some(trusted => trusted.project_id === "another-trusted-project"), false,
      "the substituted caller must be rejected before it reaches App authorization, not merely rejected by the App's scope policy");
  } finally { release.resolve(); await running.catch(() => undefined); }
});
