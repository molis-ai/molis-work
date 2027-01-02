import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMemoryCaller, AgentMemoryExecutionControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { memoryServiceHome, observeMemoryBackend, STORE } from "./fixtures/memory-service-home.js";
import { memoryUses } from "./fixtures/memory-uses.js";
import { savePrefs } from "./fixtures/memory-prefs.js";

const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui" as const, person: true };
const worker = { ...person, consumer: "agent" as const, person: false, current_scene: "common", purpose: "task" as const };
/** What closes these reads under way: the person's own memory is switched off. */
const closed = { enabled: false };
const access = { mayUse: () => true, crosses: () => false, projects: () => [] };

// MEM-CLASS-02: pending-count preparation is a real asynchronous tail after the formal entries were collected.
test("switching memory off during the pending-count wait does not return the already collected body", async t => {
  const f = await memoryServiceHome(t, { projects: [] }), original = await f.open();
  await original.write(person, { spaces: ["*"], text: "每次发布先验证清单", kind: "convention" });
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  let armed = true;
  const backend = observeMemoryBackend(prologueMemoryBackend(async () => f.memory()), bound => ({ ...bound,
    candidates: { ...bound.candidates, list: async (...args) => {
      const rows = await bound.candidates.list(...args);
      if (armed) { armed = false; reached.resolve(); await release.promise; }
      return rows;
    } },
  }));
  const service = new MemoryService({ backend, ledger: f.ledger(), access });
  const pending = service.list(worker, { spaces: ["*"] });
  await reached.promise; savePrefs(original, person, "personal", closed); release.resolve();
  await assert.rejects(pending, { code: "memory.forbidden" });
  assert.equal((await original.page(person, { spaces: ["*"] })).items.length, 1, "management and the persisted entry remain intact");
});

// MEM-CLASS-01: task list/count is a read, not permission to inspect automatic-formation material.
test("pending candidates while memory is off do not contribute task list counts or candidate bodies", async t => {
  const f = await memoryServiceHome(t, { projects: [] }), service = await f.open();
  await service.propose({ ...person, operation_id: "person-pending" }, { text: "每次发布先验证清单", kind: "convention", basis: "inferred", why: "等待本人决定", from: "gate" });
  savePrefs(service, person, "personal", closed);
  assert.equal((await service.list(worker, { spaces: ["*"] })).counts.pending, 0);
  assert.deepEqual(await service.candidates(worker), []);
  assert.equal((await service.candidates(person, { spaces: ["personal"] })).length, 1);
});

// The controlled list returns real persisted SDK entries; only App reads of the actual SQLite ledger are counted.
test("a recall asks for the switches at each boundary, however many entries there are", async t => {
  const f = await memoryServiceHome(t, { projects: [] }), original = await f.open();
  for (const text of ["每次发布先验证清单", "日志检查保留错误码", "文档标题使用完整名称"])
    await original.write(person, { spaces: ["*"], text, kind: "convention" });
  const persisted = await f.raw().list(), counts: number[] = [];
  assert.equal(persisted.length, 3);
  for (const rows of [persisted.slice(0, 1), persisted]) {
    const backend = observeMemoryBackend(prologueMemoryBackend(async () => f.memory()), bound => ({ ...bound, list: async () => rows }));
    const service = new MemoryService({ backend, ledger: f.ledger(), access }), prefs = t.mock.method(f.ledger(), "prefs");
    const result = await service.recall(worker, { card_id: "unfiled" });
    assert.deepEqual(result.items.map(item => item.memory_id).sort(), rows.map(entry => entry.memory_id).sort());
    counts.push(prefs.mock.callCount()); prefs.mock.restore();
  }
  assert.equal(counts[0], counts[1], "the switches are read per boundary, never per entry");
  assert.deepEqual(memoryUses(f.home), []);
});

for (const boundary of ["backend", "beforeEffect"] as const) {
  test(`switching memory off during recall ${boundary} wait refuses stale bodies and records no use`, async t => {
    const f = await memoryServiceHome(t, { projects: [] }), original = await f.open();
    const saved = await original.write(person, { spaces: ["*"], text: "每次发布先验证清单", kind: "convention" });
    assert.ok(saved.memory);
    const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); t.after(() => release.resolve());
    const backend = observeMemoryBackend(prologueMemoryBackend(async () => f.memory()), bound => ({ ...bound,
      list: async (...args) => {
        const rows = await bound.list(...args);
        if (boundary === "backend") { reached.resolve(); await release.promise; }
        return rows;
      },
    }));
    const service = new MemoryService({ backend, ledger: f.ledger(), access });
    const pending = service.recall(worker, { card_id: "unfiled" }, { beforeEffect: async () => {
      if (boundary === "beforeEffect") { reached.resolve(); await release.promise; }
    } });
    await reached.promise; savePrefs(original, person, "personal", closed); release.resolve();
    await assert.rejects(pending, { code: "memory.forbidden", text_key: "workbench.memory.error.access-changed" });
    assert.deepEqual(memoryUses(f.home), []);
    assert.equal((await original.page(person, { spaces: ["*"] })).items[0]?.memory_id, saved.memory.memory_id);
  });
}

for (const phase of ["filter", "delivery"] as const) for (const mutation of ["forgetting", "preferences"] as const)
test(`synchronous ${phase} reentry changing ${mutation} refuses every collected body`, async t => {
  const f = await memoryServiceHome(t, { projects: [] }), original = await f.open();
  for (const text of ["发布前验证完整清单", "发布后核查错误日志"])
    await original.write(person, { spaces: ["*"], text, kind: "convention" });
  const persisted = await f.raw().list();
  assert.equal(persisted.length, 2);
  let armed = phase === "filter", changed = false;
  const field = phase === "filter" ? "meta" : "text";
  const rows = persisted.map((entry, index) => index !== 1 ? entry : { ...entry, get [field]() {
    if (armed && !changed) {
      changed = true;
      if (mutation === "preferences") savePrefs(original, person, "personal", closed);
      else f.ledger().forgetting.accept({ actor_id: person.actor_id,
        operation_id: `reentrant-${phase}`, selection_mode: "exact-identities",
        memories: [{ memory_id: persisted[0]!.memory_id, version: persisted[0]!.version }], candidates: [], source_event_ids: [] });
    }
    return entry[field];
  } });
  const backend = observeMemoryBackend(prologueMemoryBackend(async () => f.memory()), bound => ({ ...bound, list: async () => rows }));
  const service = new MemoryService({ backend, ledger: f.ledger(), access });
  await assert.rejects(service.recall(worker, { card_id: "unfiled" }, { beforeEffect: async () => { armed = true; } }), {
    code: mutation === "preferences" ? "memory.forbidden" : "memory.conflict",
  });
  assert.equal(changed, true, "the mutation occurred inside the actual synchronous filter or delivery checks");
  assert.deepEqual(memoryUses(f.home), []);
  assert.equal((await f.raw().list()).length, 2, "the refusal did not modify canonical entries");
  if (mutation === "preferences") assert.deepEqual((await original.recall(worker, { card_id: "unfiled" })).items, []);
  else assert.equal((await original.recall(worker, { card_id: "unfiled" })).items.some(item => item.memory_id === persisted[0]!.memory_id), false);
});

// MEM-CLASS-02 / MEM-34: the real SDK's canonical check must be the final asynchronous boundary before Host commit.
for (const entrance of ["explicit", "outer"] as const) for (const revoke of ["switch", "authority", "cancel"] as const)
  test(`Memory ${entrance} control rejects ${revoke} changed in beforeEffect without a target write`, async t => {
    const f = await memoryServiceHome(t, { projects: [] }), service = await f.open();
    const caller: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "agent", current_scene: "common", purpose: "management" };
    let current = true, checks = 0;
    const cancelled = new AbortController();
    const control: AgentMemoryExecutionControl = {
      beforeEffect: async () => {
        checks++;
        if (revoke === "switch") savePrefs(service, person, "personal", { form: false });
        if (revoke === "authority") current = false;
        if (revoke === "cancel") cancelled.abort(new Error("cancelled original invocation"));
      },
      assert_current: () => { cancelled.signal.throwIfAborted(); assert.ok(current, "original authority revoked"); },
    };
    const memory = f.memory().withCaller(caller), input = { ...STORE,
      text: "发布前总是核验测试结果", origin: "本人已确认的工作约定", operation_id: `original-${entrance}-${revoke}`,
      signal: cancelled.signal, meta: { kind: "convention", source: "said", approved_by: { by: "person" as const },
        classification: { scenes: ["common"], lifecycle: "long-term" }, applies_when: { spaces: ["personal"] } } };
    let rejected: unknown;
    await assert.rejects(entrance === "explicit" ? memory.withExecution!(control).write(input)
      : f.adapter().withEffect(control, () => memory.write(input)), error => {
      rejected = error;
      if (!(error instanceof Error)) return false;
      return revoke === "cancel"
        ? /cancelled|abort/i.test(error.message) || error.name === "AbortError"
        : revoke === "authority"
          ? /authority|revoked/i.test(error.message) || (error as { code?: string }).code === "ERR_ASSERTION"
          : /form|disabled|denied|policy|not allowed|MEMORY_/i.test(error.message) || Boolean((error as { code?: string }).code);
    });
    assert.ok(checks > 0, `the original asynchronous authority was actually exercised: ${String(rejected)}`);
    assert.deepEqual(await f.raw(person).list(), []);
    await f.close(); await f.open();
    assert.deepEqual(await f.raw(person).list(), [], "restart must not reveal a late committed target");
  });

// MEM-CLASS-02: a nested ordinary start without a new control keeps the original asynchronous guard.
test("an ordinary Session start inside Memory beforeEffect cannot inherit Memory's synchronous-write marker", async t => {
  const f = await memoryServiceHome(t, { projects: [] }); await f.open();
  const caller: AgentMemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "agent", current_scene: "common", purpose: "management" };
  let checks = 0, current = true;
  const control: AgentMemoryExecutionControl = {
    beforeEffect: async () => {
      checks++;
      if (checks === 1) await f.adapter().createSession({ project_id: "scratch", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "fixture",
        actor_id: LOCAL_PERSON_ACTOR_ID, role_id: "assistant", title: "Nested ordinary start" });
      else current = false;
    },
    assert_current: () => assert.ok(current, "nested ordinary start must recheck the original authority"),
  };
  await assert.rejects(f.memory().withCaller(caller).withExecution!(control).write({ ...STORE,
    text: "发布前核对结果", origin: "原确认", operation_id: "nested-ordinary-start", meta: { kind: "convention", source: "said",
      approved_by: { by: "person" }, classification: { scenes: ["common"], lifecycle: "long-term" }, applies_when: { spaces: ["personal"] } } }), { code: "ERR_ASSERTION" });
  assert.ok(checks >= 2, "the nested no-control start must execute the inherited asynchronous check");
  assert.deepEqual(await f.raw().list(), []);
});
