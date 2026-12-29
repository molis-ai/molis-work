import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { HostAssistantService as AssistantService } from "../apps/local-host/dist/assistant/assistant-host-service.js";

const ACTOR = "web-user";

function fixture() {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, {
    personalSpace,
        host: async () => { throw new Error("no agent host in this test"); },
    authority: async () => { throw new Error("unused"); },
    projectTitle: async () => null,
  }, ACTOR);
  return { store, service };
}

test("D6 renaming a work is a local save: it needs no revision, a round's own writes do not refuse it, and the last name wins", async () => {
  const { store, service } = fixture();
  try {
    const work = store.create({ actor_id: ACTOR, title: "Original request", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    // While a round runs the work keeps changing under the page (its own writes); the page's name is still saved.
    store.update(ACTOR, work.work_id, null, { draft: "typed while running" }, false);
    assert.ok(store.get(ACTOR, work.work_id).revision > work.revision);
    const name = "My name\tfor it ".repeat(20) + "原样";
    const first = await service.rename(work.work_id, `  ${name}  `);
    assert.equal(store.get(ACTOR, work.work_id).title, name);
    assert.equal(first.title, name, "only the outer blanks go; the rest is kept as typed");
    // Two pages rename at once: both saves succeed and the one that lands last is in effect.
    const [a, b] = await Promise.all([service.rename(work.work_id, "Name from page A"), service.rename(work.work_id, "Name from page B")]);
    assert.ok(a.title === "Name from page A" && b.title === "Name from page B");
    const stored = store.get(ACTOR, work.work_id);
    assert.equal(stored.title, "Name from page B");
    assert.equal(stored.renamed, true);
  } finally {
    service.continuations.close();
  }
});

test("D6 a system write that still compares revisions refuses a stale one, unlike the person's rename", () => {
  const { store, service } = fixture();
  try {
    const work = store.create({ actor_id: ACTOR, title: "Original request", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    store.update(ACTOR, work.work_id, null, { draft: "newer" }, false);
    assert.throws(() => store.update(ACTOR, work.work_id, work.revision, { title: "Automatic title" }, false), { code: "assistant.conflict" });
    assert.equal(store.get(ACTOR, work.work_id).title, "Original request");
  } finally {
    service.continuations.close();
  }
});
