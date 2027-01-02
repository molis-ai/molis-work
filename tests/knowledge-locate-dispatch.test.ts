import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeActions, type KnowledgeLocateResponse } from "@molis-ai/molis-work-contracts/services/knowledge";
import { KnowledgeCards, KnowledgeOrganizer, knowledgeCatalog, openKnowledgeCards, KNOWLEDGE_HOME_TABLES, type KnowledgeLocator } from "@molis-ai/molis-work-service-knowledge";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { createKnowledgeHost, knowledgeModelLocator } from "../apps/local-host/dist/knowledge-actions.js";
import { person, referenceOwners } from "./fixtures/reference-owners.js";

registerHomeTables(KNOWLEDGE_HOME_TABLES);

async function hostLookup(t: import("node:test").TestContext, locator: KnowledgeLocator) {
  const f = await referenceOwners(t), owner = person("a");
  f.pages.set("p1", { id: "p1", title: "试用说明", body: "# 试用\n正文", version: 2 });
  const cards = openKnowledgeCards({ homeDirectory: f.home });
  t.after(() => cards.close());
  const organizer = new KnowledgeOrganizer({ store: cards, catalog: async projectId => ({ pieces: knowledgeCatalog(f.index, projectId), unsettled: new Set<string>() }), writer: () => null });
  t.after(() => organizer.close());
  const host = createKnowledgeHost({ homeDirectory: f.home, search: f.search, index: f.index, clientFor: () => f.actions, locator: () => locator, writer: () => null });
  t.after(() => host.close());
  const action = host.registration.handlers.find(binding => binding.capability_id === knowledgeActions.locate.capability_id)!;
  const locate = async (subjects: { kind: string; id: string }[]) => await action.handle({ ...owner, beforeEffect: async () => {} },
    { question: "哪一节？", subjects }) as KnowledgeLocateResponse;
  const index = async () => { await f.search.query(f.access(owner), { query: "试用", scope: "project", limit: 30 }); await organizer.reconcile("a"); };
  return { ...f, locate, indexAll: index, manage: new KnowledgeCards(cards, organizer), owner };
}

const firstSection = { sections: [{ piece: 1, anchor: "h1", reason: "正文" }] };
const subject = { kind: "page", id: "p1" };

test("PMAT-38 a heading withdrawn after model preparation never leaves the Host", async t => {
  let prepared = 0, dispatched = 0, locator: KnowledgeLocator;
  const f = await hostLookup(t, (...args) => locator(...args));
  locator = knowledgeModelLocator(f.home, undefined, async (_prompt, request) => {
    await request?.beforeDispatch?.();
    prepared++;
    f.manage.exclude(f.owner, { subject, excluded: true });
    request?.assertDispatchCurrent?.();
    dispatched++;
    throw new Error("Withdrawn headings reached the model");
  })!;
  await f.indexAll();
  await assert.rejects(f.locate([subject]), { code: "knowledge.excluded" });
  assert.deepEqual({ prepared, dispatched }, { prepared: 1, dispatched: 0 });
});

test("PMAT-38 an excluded piece is reported as unread without blocking the remaining readable tree", async t => {
  const f = await hostLookup(t, async (input, _signal, prepare, assertCurrent) => {
    await prepare?.();
    assertCurrent?.();
    assert.deepEqual(input.pieces.map(piece => piece.title), ["试用说明"]);
    return firstSection;
  });
  const hidden = { kind: "goal", id: "g2" };
  await f.indexAll();
  f.manage.exclude(f.owner, { subject: hidden, excluded: true });
  const result = await f.locate([hidden, subject]);
  assert.deepEqual(result.unread.map(item => item.subject), [hidden]);
  assert.deepEqual(result.sections.map(item => item.subject), [subject]);
});

test("PMAT-39 a readable piece with no catalog card can be opened again by subject, never a fabricated ref", async t => {
  const f = await hostLookup(t, async (_input, _signal, prepare) => { await prepare?.(); return firstSection; });
  const result = await f.locate([subject]);
  assert.equal(result.sections.length, 1);
  assert.equal(result.sections[0]!.ref, null);
});
