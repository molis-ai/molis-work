import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { prologueMemoryBackend } from "@molis-ai/molis-work-app-local-host/testing";
import { memoryServiceHome, observeMemoryBackend } from "./fixtures/memory-service-home.js";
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
