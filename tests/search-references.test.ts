import { fakeActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import test from "node:test";

import { searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { findReferenceCandidates, readReferences } from "@molis-ai/molis-work-service-search";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { person, referenceOwners as fixture } from "./fixtures/reference-owners.js";

// specs/ai-interaction-experience H3: the objects a person may pick for a question that asks for one. The Host's read of a
// picked one before the answer goes on is S-26 (security-invariants-object-references).

test("AC-24 the candidates are objects of the asked kinds in the caller's project, each as its owner has it now", async t => {
  const f = await fixture(t);
  const found = await findReferenceCandidates(f.search, f.access(person("a")), { kinds: ["goal"], query: "试用" });
  assert.deepEqual(found.candidates.map(item => item.id).sort(), ["g1", "g2"], "a page is not a goal, another project's goal is not offered, a locked one is left out");
  const g1 = found.candidates.find(item => item.id === "g1")!;
  assert.deepEqual([g1.kind, g1.label, g1.revision, g1.plugin_title], ["goal", "内部试用上线", "3", "Goals"]);
  // Renamed since it was indexed: the label is the owner's current title, not the index's.
  f.goals.set("g2", { ...f.goals.get("g2")!, title: "试用反馈（改名）", version: 2 });
  const again = await findReferenceCandidates(f.search, f.access(person("a")), { kinds: ["goal"], query: "反馈" });
  assert.deepEqual(again.candidates.map(item => [item.label, item.revision]), [["试用反馈（改名）", "2"]]);
});

test("AC-24 a caller who cannot read a kind is offered none of it", async t => {
  const f = await fixture(t);
  const found = await findReferenceCandidates(f.search, f.access(person("a", ["pages:read", "search:read"])), { kinds: ["goal", "page"], query: "试用" });
  assert.deepEqual(found.candidates.map(item => item.id), ["p1"]);
});

test("AC-24 the candidate search is a read for people and their pages, never offered to a model", () => {
  assert.deepEqual(inspectActionDeclarations([searchActions.references], undefined), []);
  assert.equal(searchActions.references.action.kind, "query");
  assert.deepEqual(searchActions.references.action.audiences, ["user", "plugin"]);
});

test("QEA-13 reference reads preserve cancellation instead of calling it an unavailable object", async t => {
  const f = await fixture(t);
  const abort = new AbortController();
  const reason = new ActionError("actions.cancelled", "selection ended", { text_key: "" });
  const access = f.access({ ...person("a"), signal: abort.signal });
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  const original = access.client.invoke.bind(access.client);
  const reading = readReferences({ ...access, client: fakeActionClient({ ...access.client, discover: access.client.discover.bind(access.client),
    invoke: async (...args) => { entered.resolve(); await released.promise; return original(...args); },
  }) }, [{ kind: "goal", id: "g1" }]);
  const rejected = assert.rejects(reading, error => error === reason);
  await entered.promise;
  abort.abort(reason); released.resolve();
  await rejected;
  assert.ok((await readReferences(f.access(person("a")), [{ kind: "goal", id: "g1" }]))[0], "a new valid read still succeeds");
});

test("a person can select any matching object beyond the first page of references", async t => {
  const f = await fixture(t);
  for (let i = 0; i < 10; i++) {
    const id = "same" + i;
    f.goals.set(id, { ...f.goals.get("g1")!, id, title: "重复名称" });
  }
  const query = { kinds: ["goal"], query: "重复名称" };
  const all = await findReferenceCandidates(f.search, f.access(person("a")), query);
  assert.deepEqual(all.candidates.map(item => item.id).sort(), Array.from({ length: 10 }, (_, i) => "same" + i));
  const limited = await findReferenceCandidates(f.search, f.access(person("a")), { ...query, limit: 2 });
  assert.equal(limited.candidates.length, 2);
});

test("search and submission each read the owner’s current title and revision without following body pages", async t => {
  const f = await fixture(t);
  const row = f.pages.get("p1")!;
  f.pages.set("p1", { ...row, body: "文".repeat(96_000) });
  const calls: unknown[] = [];
  const access = f.access(person("a"));
  const observed = { ...access, client: fakeActionClient({
    discover: access.client.discover.bind(access.client),
    invoke: async (...args) => {
      if (args[1].capability_id === "pages.subject.read") calls.push(args[2]);
      return access.client.invoke(...args);
    },
  }) };
  const found = await findReferenceCandidates(f.search, observed, { kinds: ["page"], query: "试用" });
  assert.deepEqual(found.candidates.map(item => item.label), [row.title]);
  f.pages.set("p1", { ...row, body: "文".repeat(96_000), version: 2, title: "新标题" });
  assert.deepEqual(await readReferences(observed, [{ kind: "page", id: "p1" }]), [{ label: "新标题", revision: "2" }]);
  assert.deepEqual(calls, [{ subject_id: "p1", page_size: 1 }, { subject_id: "p1", page_size: 1 }]);
});
