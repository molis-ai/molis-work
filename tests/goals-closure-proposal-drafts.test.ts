import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { eventFormKey } from "../plugins/native/goals/src/browser/dom.js";
import { eventDeliverables } from "../plugins/native/goals/src/browser/event-forms.js";
import { formDrafts } from "../plugins/native/goals/src/browser/form-drafts.js";

import { MiniElement } from "./fixtures/mini-element.js";

function goalForms(t: TestContext) {
  const prevGlobals = {
    t: Reflect.get(globalThis, "t"),
    document: Reflect.get(globalThis, "document"),
    HTMLElement: Reflect.get(globalThis, "HTMLElement"),
    HTMLFormElement: Reflect.get(globalThis, "HTMLFormElement"),
    HTMLSelectElement: Reflect.get(globalThis, "HTMLSelectElement"),
    HTMLTextAreaElement: Reflect.get(globalThis, "HTMLTextAreaElement"),
    molisWorkRequest: Reflect.get(globalThis, "molisWorkRequest"),
  };
  t.after(() => {
    for (const [key, value] of Object.entries(prevGlobals)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Reflect.set(globalThis, key, value);
    }
  });

  class StubElement extends MiniElement {
    defaultValue = "";
    defaultChecked = false;
    get name() { return this.getAttribute("name") ?? ""; }
    set name(value: string) { this.setAttribute("name", value); }
    override dispatchEvent(event: Parameters<MiniElement["dispatchEvent"]>[0]) {
      const path: MiniElement[] = [];
      for (let node: MiniElement | null = this; node; node = node.parentElement) path.push(node);
      const changed = { ...event, type: event.type, composedPath: () => path };
      return super.dispatchEvent(changed);
    }
  }
  class StubFormElement extends StubElement {
    readonly elements = { namedItem: (name: string) => this.querySelector('[name="' + name + '"]') };
    constructor() { super("form"); }
  }
  class StubSelectElement extends StubElement {
    options: Array<{ value: string; selected: boolean; defaultSelected: boolean }> = [];
    selectedIndex = 0;
    constructor() { super("select"); }
  }
  class StubTextAreaElement extends StubElement {
    constructor() { super("textarea"); }
  }

  Reflect.set(globalThis, "HTMLElement", StubElement);
  Reflect.set(globalThis, "HTMLFormElement", StubFormElement);
  Reflect.set(globalThis, "HTMLSelectElement", StubSelectElement);
  Reflect.set(globalThis, "HTMLTextAreaElement", StubTextAreaElement);
  Reflect.set(globalThis, "t", { text: (key: string) => key });
  Reflect.set(globalThis, "document", { createElement: (tag: string) => new StubElement(tag) });

  const savedDrafts = new Map<string, string>();
  const reads = { fail: false };
  const draftStorage: UiPageDrafts = {
    async read(key) {
      if (reads.fail) throw new Error("transient draft read failure");
      return savedDrafts.get(key) ?? null;
    },
    async write(key, value) { if (value === null) savedDrafts.delete(key); else savedDrafts.set(key, value); },
    async compareAndSwap(key, expected, value) {
      if ((savedDrafts.get(key) ?? null) !== expected) return false;
      if (value === null) savedDrafts.delete(key); else savedDrafts.set(key, value);
      return true;
    },
  };
  const settled = () => new Promise<void>(resolve => setImmediate(resolve));

  return { StubElement, StubFormElement, StubTextAreaElement, savedDrafts, reads, draftStorage, settled };
}

test("P2-12: Goals closure draft clears rejected proposal ticks from DraftStore and dataset.ticks while preserving other edited controls", async t => {
  const { StubElement, StubFormElement, savedDrafts, reads, draftStorage, settled } = goalForms(t);
  const versionA = { version_uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" };
  const versionValue = JSON.stringify(versionA);

  let serverRecorded: Array<{ version: number | null; reference: { version_uuid: string }; title: string | null; proposed?: boolean }> = [];
  Reflect.set(globalThis, "molisWorkRequest", async (path: string) => {
    if (path.includes("/api/artifacts/versions")) return { versions: [] };
    if (path.includes("kind=candidates")) return { items: [], next_cursor: null };
    return { items: serverRecorded, next_cursor: null };
  });

  const makeClosureForm = () => {
    const root = new StubElement("body");
    root.dataset.goalView = "goal-1";
    const form = new StubFormElement();
    form.dataset.eventForm = "closure";
    form.dataset.goalId = "goal-1";
    const status = new StubElement("div");
    status.dataset.formStatus = "";
    status.hidden = true;
    const reason = new StubElement("textarea");
    reason.name = "reason";
    const box = new StubElement("div");
    box.dataset.closureDeliverables = "";
    const list = new StubElement("div");
    list.dataset.closureDeliverableList = "";
    const readStatus = new StubElement("p");
    readStatus.dataset.deliverableReadStatus = "";
    box.append(list, readStatus);
    form.append(status, reason, box);
    root.append(form);
    const draftKey = "form:" + eventFormKey(form as never);
    return { root, form, status, reason, box, list, draftKey };
  };

  // Case 1: proposalsAnswered clears both loaded checkbox and DraftStore entry.
  {
    const { root, form, status, box, list } = makeClosureForm();
    const ac = new AbortController();
    t.after(() => ac.abort());
    formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: () => undefined });
    const deliverables = eventDeliverables({ route: p => p, goalId: () => "goal-1" });

    serverRecorded = [{ version: 1, reference: versionA, title: "Draft spec", proposed: true }];
    await deliverables.loadDeliverables(form as never);
    const checkbox = list.querySelector('input[name="deliverable"][data-proposed]')!;
    assert.ok(checkbox, "proposed deliverable rendered");
    checkbox.checked = true;
    checkbox.dispatchEvent({ type: "change" });
    await settled();
    assert.equal(savedDrafts.size, 1, "ticked proposal saved to DraftStore");

    deliverables.proposalsAnswered(form as never, new Set());
    await settled();
    assert.equal(checkbox.checked, false, "rejected proposal unchecked");
    assert.equal(box.dataset.ticks, undefined, "dataset.ticks cleared");
    assert.equal(savedDrafts.size, 0, "DraftStore entry removed when no edits remain");
    assert.equal(status.hidden, true);
  }

  // Case 2: proposalsAnswered on an unloaded restored form prunes box.dataset.ticks, clears DraftStore, and dismisses restored banner.
  {
    const { root, form, status, box, draftKey } = makeClosureForm();
    const ac = new AbortController();
    t.after(() => ac.abort());
    const drafts = formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: () => undefined });
    const deliverables = eventDeliverables({ route: p => p, goalId: () => "goal-1" });

    savedDrafts.set(draftKey, JSON.stringify({
      at: "2026-12-25T00:00:00.000Z", rows: 0, cited: [], controls: { "reason\n\n0": "" },
      ticks: [{ name: "deliverable", value: versionValue, checked: true, proposed: true }],
    }));
    await drafts.restore(form as never);
    assert.ok(box.dataset.ticks, "restored draft populates dataset.ticks");
    assert.equal(status.hidden, false, "restored draft banner shown");

    deliverables.proposalsAnswered(form as never, new Set());
    await settled();
    assert.equal(box.dataset.ticks, undefined, "unloaded dataset.ticks cleared");
    assert.equal(savedDrafts.has(draftKey), false, "DraftStore cleared after unloaded proposal rejection");
    assert.equal(status.hidden, true, "restored-draft banner hidden once draft is empty");
  }

  // Case 3: loadDeliverables dropping a stale proposal from a restored draft clears DraftStore & banner when no other edits exist,
  // and keeps DraftStore & banner when another control (reason) was also edited.
  for (const withReason of [false, true]) {
    savedDrafts.clear();
    const { root, form, status, box, list, draftKey } = makeClosureForm();
    const ac = new AbortController();
    t.after(() => ac.abort());
    let retry!: () => void;
    const drafts = formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: (_, again) => { retry = again; } });
    const deliverables = eventDeliverables({ route: p => p, goalId: () => "goal-1" });

    savedDrafts.set(draftKey, JSON.stringify({
      at: "2026-12-25T00:00:00.000Z", rows: 0, cited: [],
      controls: { "reason\n\n0": withReason ? "保留原因" : "" },
      ticks: [{ name: "deliverable", value: versionValue, checked: true, proposed: true }],
    }));
    let readingSelection = false;
    const reload = () => {
      const loading = deliverables.loadDeliverables(form as never);
      readingSelection = list.inert && !form.inert;
      return loading;
    };
    reads.fail = withReason;
    await drafts.restore(form as never, undefined, reload);
    if (withReason) {
      serverRecorded = [{ version: 1, reference: versionA, title: "Draft spec", proposed: true }];
      await reload();
      const checked = () => list.querySelector('input[name="deliverable"][data-proposed]')!.checked;
      assert.equal(checked(), false);
      reads.fail = false;
      retry();
      await settled();
      assert.equal(checked(), true, "the previously checked version is visibly selected after retry");
      assert.ok(readingSelection && !list.inert, "only the old list is unavailable until the selection is restored");
    }
    assert.equal(status.hidden, false);

    serverRecorded = [];
    await deliverables.loadDeliverables(form as never, true);
    await settled();
    assert.equal(box.dataset.ticks, undefined);
    if (withReason) {
      const kept = JSON.parse(savedDrafts.get(draftKey)!) as { ticks: unknown[]; controls: Record<string, string> };
      assert.deepEqual(kept.ticks, [], "stale proposal tick pruned from DraftStore");
      assert.equal(kept.controls["reason\n\n0"], "保留原因", "other edited control preserved in DraftStore");
      assert.equal(status.hidden, false, "restored banner stays visible while reason edit remains");
    } else {
      assert.equal(savedDrafts.has(draftKey), false, "DraftStore cleared when stale proposal tick was the only edit");
      assert.equal(status.hidden, true, "restored banner dismissed when no edits remain");
    }
  }

  // Only a real conflict can offer to replace another window's draft. The wording alone cannot identify one.
  for (const conflict of [true, false]) {
    const { root, form, reason } = makeClosureForm();
    const ac = new AbortController();
    t.after(() => ac.abort());
    const failures: unknown[] = [];
    const drafts = formDrafts({ root: root as never, signal: ac.signal, failed: error => failures.push(error),
      drafts: { ...draftStorage, async compareAndSwap() {
        if (conflict) return false;
        throw new Error(globalThis.t.text("common.form-draft.changed-elsewhere"));
      } },
    });
    reason.value = "Keep my edits";
    drafts.save(form as never);
    await settled();
    assert.equal(failures.length, 1);
    const error = failures[0];
    assert.ok(error instanceof Error);
    assert.equal(error.message, conflict ? globalThis.t.text("common.form-draft.changed-elsewhere") : globalThis.t.text("goals.form-drafts.not-kept"));
    assert.equal(Reflect.get(error, "recovery"), "retry_save");
    assert.equal(form.hasAttribute("data-draft-kept"), false);
  }
});

test("P2-11: submitting after a failed read leaves unseen drafts available to resume or discard", async t => {
  const { StubElement, StubFormElement, StubTextAreaElement, savedDrafts, reads, draftStorage, settled } = goalForms(t);
  reads.fail = true;
  const root = new StubElement("body");
  root.dataset.goalView = "goal-1";
  const form = new StubFormElement();
  form.dataset.eventForm = "closure";
  const planForm = new StubFormElement();
  planForm.dataset.goalTreeDecisionForm = "";
  planForm.dataset.goalTreeProposalId = "prop-1";
  const planReasonInput = new StubTextAreaElement();
  planReasonInput.name = "reason";
  planForm.append(planReasonInput);
  const otherWindowForm = new StubFormElement();
  otherWindowForm.dataset.createForm = "";
  root.append(form, planForm, otherWindowForm);

  const formKey = "form:" + eventFormKey(form as never);
  savedDrafts.set(formKey, JSON.stringify({ at: "2026-12-27T00:00:00.000Z", rows: 0, cited: [], ticks: [], controls: { "reason\n\n0": "stale" } }));
  savedDrafts.set("plan:prop-1", JSON.stringify("stale plan reason"));
  savedDrafts.set("create", JSON.stringify({ at: "2026-12-27T00:00:00.000Z", rows: 0, cited: [], ticks: [], controls: { "title\n\n0": "other window draft" } }));

  const ac = new AbortController();
  t.after(() => ac.abort());
  const drafts = formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: () => undefined });

  // None of these forms has seen the other window’s drafts.
  await drafts.restore(form as never);
  await drafts.restorePlans(root as never);
  await drafts.restore(otherWindowForm as never);
  const composing = new StubElement("input");
  composing.name = "title";
  otherWindowForm.append(composing);
  composing.value = "New campaign";
  reads.fail = false;
  drafts.save(otherWindowForm as never);
  await settled();
  assert.equal(savedDrafts.has(formKey), true);
  assert.equal(savedDrafts.has("plan:prop-1"), true);

  // Even after typing locally and submitting, a draft we could not read is still available.
  drafts.clear(form as never);
  drafts.clear(otherWindowForm as never);
  await settled();
  assert.equal(savedDrafts.has(formKey), true, "discarding must not wipe unseen cross-window draft after failed read");
  assert.equal(savedDrafts.has("create"), true, "unseen cross-window draft must stay intact");

  // The other window may have saved since we opened. No form here saw that version.
  drafts.clear(form as never);
  drafts.clear(planForm as never);
  await settled();
  assert.equal(savedDrafts.has(formKey), true);
  assert.equal(savedDrafts.get("plan:prop-1"), JSON.stringify("stale plan reason"));
  composing.value = "";
  let retry!: () => void;
  const fresh = formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: (_, again) => { retry = again; } });
  reads.fail = true;
  await fresh.restore(otherWindowForm as never);
  await fresh.restorePlans(root as never);
  assert.equal(composing.value, "");
  reads.fail = false;
  retry();
  await settled();
  assert.equal(composing.value, "other window draft");
  fresh.clear(otherWindowForm as never);
  await fresh.restore(form as never);
  assert.equal(planReasonInput.value, "stale plan reason");
  fresh.clear(form as never);
  fresh.clear(planForm as never);
  await settled();
  assert.equal(savedDrafts.size, 0, "after seeing the drafts, discarding or submitting clears them");

  // P1-15 (Decision 90): Goals recognizes DraftChanged via structured isDraftChanged even if localized text changes between throw and render.
  let localeVariant = "v1";
  Reflect.set(globalThis, "t", { text: (key: string) => `${key}:${localeVariant}` });
  const reported: Array<{ message: string }> = [];
  const otherCreate = new StubFormElement();
  otherCreate.dataset.createForm = "";
  const titleInput = new StubElement("input");
  titleInput.type = "text";
  titleInput.name = "title";
  otherCreate.append(titleInput);
  root.append(otherCreate);
  const conflictDrafts = formDrafts({
    root: root as never,
    drafts: draftStorage,
    signal: ac.signal,
    failed: error => { reported.push({ message: error instanceof Error ? error.message : String(error) }); },
  });
  savedDrafts.set("create", JSON.stringify({ at: "2026-12-27T00:00:00.000Z", rows: 0, cited: [], ticks: [], controls: { "title\n\n0": "window 2" } }));
  // Trigger DraftChanged (DraftChanged constructed with v1 message), then switch localeVariant to v2 before changed() formats it.
  titleInput.value = "window 1";
  const origCas = draftStorage.compareAndSwap;
  draftStorage.compareAndSwap = async (key, expected, value) => {
    const ok = await origCas(key, expected, value);
    localeVariant = "v2";
    return ok;
  };
  conflictDrafts.save(otherCreate as never);
  await settled();
  assert.equal(reported.length, 1);
  assert.equal(reported[0]!.message, "common.form-draft.changed-elsewhere:v2", "isDraftChanged detects conflict structurally regardless of message string");
});
