import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { forgetWritten } from "../plugins/native/goals/src/browser/dialogs-trash.js";
import { eventFormKey, keepUnsent } from "../plugins/native/goals/src/browser/dom.js";
import { eventDeliverables } from "../plugins/native/goals/src/browser/event-forms.js";
import { formDrafts, type FormDraftsHost } from "../plugins/native/goals/src/browser/form-drafts.js";

import { MiniElement } from "./fixtures/mini-element.js";

function goalForms(t: TestContext) {
  for (const key of ["t", "CSS", "document", "HTMLElement", "HTMLFormElement", "HTMLSelectElement", "HTMLTextAreaElement", "molisWorkRequest"]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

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

  Reflect.set(globalThis, "CSS", { escape: (id: string) => id });
  Reflect.set(globalThis, "HTMLElement", StubElement);
  Reflect.set(globalThis, "HTMLFormElement", StubFormElement);
  Reflect.set(globalThis, "HTMLSelectElement", StubSelectElement);
  Reflect.set(globalThis, "HTMLTextAreaElement", StubTextAreaElement);
  Reflect.set(globalThis, "t", { text: (key: string) => key });
  Reflect.set(globalThis, "document", { createElement: (tag: string) => new StubElement(tag) });

  const savedDrafts = new Map<string, string>();
  const draftStorage: UiPageDrafts = {
    async read(key) { return savedDrafts.get(key) ?? null; },
    async write(key, value) { if (value === null) savedDrafts.delete(key); else savedDrafts.set(key, value); },
    async compareAndSwap(key, expected, value) {
      if ((savedDrafts.get(key) ?? null) !== expected) return false;
      if (value === null) savedDrafts.delete(key); else savedDrafts.set(key, value);
      return true;
    },
  };
  const settled = () => new Promise<void>(resolve => setImmediate(resolve));
  const mount = (root: StubElement, failed: FormDraftsHost["failed"] = () => assert.fail("unexpected draft failure")) => {
    const ac = new AbortController();
    t.after(() => ac.abort());
    return formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed });
  };
  const makePlan = () => {
    const form = new StubFormElement(), reason = new StubTextAreaElement();
    Object.assign(form.dataset, { goalTreeDecisionForm: "", liveForm: "decision-1", goalTreeProposalId: "prop-1" });
    reason.name = "reason";
    form.append(reason);
    return { form, reason };
  };
  const openPage = async (failed?: FormDraftsHost["failed"]) => {
    const root = new StubElement("body");
    root.dataset.goalView = "goal-1";
    const { form: plan, reason: planReason } = makePlan();
    const form = new StubFormElement(), create = new StubFormElement();
    form.dataset.eventForm = "closure";
    create.dataset.createForm = "";
    const reason = new StubTextAreaElement(), title = new StubElement("input");
    reason.name = "reason";
    title.name = "title";
    const status = new StubElement("div");
    status.dataset.formStatus = "";
    status.hidden = true;
    form.append(reason);
    create.append(title, status);
    const tree = new StubElement("div");
    tree.append(plan);
    root.append(form, tree, create);
    const drafts = mount(root, failed);
    await drafts.restore(form as never);
    await drafts.restorePlans(root as never);
    await drafts.restore(create as never);
    return { root, tree, drafts, title, reason, planReason, status, form, plan, create };
  };
  const type = (field: StubElement, value: string) => {
    field.value = value;
    field.dispatchEvent({ type: "input" });
  };
  return { StubElement, StubFormElement, savedDrafts, draftStorage, settled, mount, openPage, type, makePlan };
}

test("P2-12: Goals closure draft clears rejected proposal ticks from DraftStore and dataset.ticks while preserving other edited controls", async t => {
  const { StubElement, StubFormElement, savedDrafts, draftStorage, settled, mount } = goalForms(t);
  const versionA = { version_uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" };
  const versionValue = JSON.stringify(versionA);

  let serverRecorded: Array<{ version: number | null; reference: { version_uuid: string }; title: string | null; proposed?: boolean }> = [];
  Reflect.set(globalThis, "molisWorkRequest", async (path: string) => {
    if (path.includes("/api/artifacts/versions")) return { versions: [] };
    if (path.includes("kind=candidates")) return { items: [], next_cursor: null };
    return { items: serverRecorded, next_cursor: null };
  });

  const makeClosureForm = (failed?: FormDraftsHost["failed"]) => {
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
    const drafts = mount(root, failed);
    const deliverables = eventDeliverables({ route: p => p, goalId: () => "goal-1" });
    return { form, status, box, list, draftKey, drafts, deliverables, reason };
  };

  // Case 1: proposalsAnswered clears both loaded checkbox and DraftStore entry.
  {
    const { form, status, box, list, deliverables } = makeClosureForm();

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

  const restoredClosure = async (reason = "") => {
    const read = draftStorage.read;
    let retry!: () => void;
    const view = makeClosureForm((_, again) => { retry = again; });
    const { list, form, deliverables } = view;
    savedDrafts.set(view.draftKey, JSON.stringify({
      at: "2026-12-25T00:00:00.000Z", rows: 0, cited: [], controls: { "reason\n\n0": reason },
      ticks: [{ name: "deliverable", value: versionValue, checked: true, proposed: true }],
    }));
    let readingSelection = false;
    const reload = () => {
      const loading = deliverables.loadDeliverables(form as never);
      readingSelection = list.inert && !form.inert;
      return loading;
    };
    if (reason) draftStorage.read = async () => { throw new Error("offline"); };
    await view.drafts.restore(form as never, undefined, reload);
    if (reason) {
      serverRecorded = [{ version: 1, reference: versionA, title: "Draft spec", proposed: true }];
      await reload();
      const checked = () => list.querySelector('input[name="deliverable"][data-proposed]')!.checked;
      assert.equal(checked(), false);
      draftStorage.read = read;
      retry();
      await settled();
      assert.equal(checked(), true, "the previously checked version is visibly selected after retry");
      assert.ok(readingSelection && !list.inert, "only the old list is unavailable until the selection is restored");
    } else assert.ok(view.box.dataset.ticks, "restored draft populates dataset.ticks");
    assert.equal(view.status.hidden, false, "restored draft banner shown");
    return view;
  };

  // Case 2: an answer may arrive before the proposed deliverables load.
  {
    const { form, status, box, draftKey, deliverables } = await restoredClosure();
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
    const { form, status, box, draftKey, deliverables } = await restoredClosure(withReason ? "保留原因" : "");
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
    const failures: unknown[] = [];
    const { drafts, form, reason } = makeClosureForm(error => failures.push(error));
    draftStorage.compareAndSwap = async () => {
      if (conflict) return false;
      throw new Error(globalThis.t.text("common.form-draft.changed-elsewhere"));
    };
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

test("P2-11: submitting after a failed read preserves unseen drafts for the next opening", async t => {
  const { savedDrafts, draftStorage, settled, openPage, type } = goalForms(t);
  const other = await openPage();
  type(other.reason, "Keep this evidence");
  type(other.planReason, "Review this first");
  type(other.title, "A different goal");
  await settled();
  assert.equal(savedDrafts.size, 3);

  const read = draftStorage.read;
  draftStorage.read = async () => { throw new Error("transient read failure"); };
  const retries: Array<() => void> = [];
  const { drafts, title, form, plan, create, reason, planReason } = await openPage((_, retry) => retries.push(retry));
  assert.equal(retries.length, 1);
  assert.equal(form.inert, false);
  assert.deepEqual([reason.value, planReason.value, title.value], ["", "", ""]);

  // The other window continues writing while this page submits a different goal.
  draftStorage.read = read;
  type(other.reason, "Revised elsewhere");
  await settled();
  const unseen = new Map(savedDrafts);
  type(title, "New campaign");
  drafts.save(create as never);
  await settled();
  assert.deepEqual(savedDrafts, unseen);
  forgetWritten(create as never, drafts);
  await settled();
  assert.deepEqual(savedDrafts, unseen, "submitting a new goal must not discard another draft");

  // Submitting without a reason while the read is still unresolved must not remove one from elsewhere.
  drafts.save(form as never);
  drafts.clear(form as never);
  drafts.clear(plan as never);
  await settled();
  assert.deepEqual(savedDrafts, unseen, "the form displayed neither of the recovered reasons");

  const next = await openPage();
  assert.deepEqual([next.reason.value, next.planReason.value, next.title.value], ["Revised elsewhere", "Review this first", "A different goal"]);
  assert.ok(next.status.querySelector("[data-form-draft-clear]"));
  type(next.title, next.title.value + " — continued");
  await settled();
  assert.equal(JSON.parse(savedDrafts.get("create")!).controls["title\n\n0"], "A different goal — continued");
  forgetWritten(next.create as never, next.drafts);
  assert.equal(next.status.hidden, true);
  type(other.reason, "Newer evidence");
  await settled();
  next.drafts.clear(next.form as never);
  next.drafts.clear(next.plan as never);
  await settled();
  assert.equal(savedDrafts.size, 1, "only the newer draft should remain");
  const last = await openPage();
  assert.equal(last.reason.value, "Newer evidence");
  last.drafts.clear(last.form as never);
  await settled();
  assert.equal(savedDrafts.size, 0, "a known draft can be discarded");
});

test("retry puts the unseen title back before editing and never replaces typing while it reads", async t => {
  const { savedDrafts, draftStorage, settled, openPage, type } = goalForms(t);
  const other = await openPage();
  type(other.title, "Original proposal");
  await settled();
  const read = draftStorage.read;
  for (const typing of [true, false]) {
    draftStorage.read = async key => { if (key === "create") throw new Error("offline"); return read(key); };
    const retries: Array<() => void> = [];
    const { drafts, create, title, status } = await openPage((_, retry) => retries.push(retry));
    const before = savedDrafts.get("create");
    const response = Promise.withResolvers<string | null>();
    draftStorage.read = () => response.promise;
    retries[0]!();
    if (typing) type(title, "Different goal");
    response.resolve(before!);
    await settled();
    if (typing) {
      assert.equal(title.value, "Different goal");
      drafts.save(create as never);
      await settled();
      forgetWritten(create as never, drafts);
      await settled();
      assert.equal(savedDrafts.get("create"), before, "the other draft never appeared in this form");
    } else {
      assert.equal(title.value, "Original proposal");
      assert.ok(status.querySelector("[data-form-draft-clear]"));
      type(title, title.value + " with notes");
      await settled();
      assert.equal(JSON.parse(savedDrafts.get("create")!).controls["title\n\n0"], "Original proposal with notes");
    }
  }
});

test("a read retry follows a redrawn plan in both views and lets a separate failed save retry", async t => {
  const { savedDrafts, draftStorage, settled, openPage, type, makePlan } = goalForms(t);
  const other = await openPage();
  type(other.planReason, "First proposal");
  await settled();
  const read = draftStorage.read, save = draftStorage.compareAndSwap;
  draftStorage.read = async key => { if (key === "plan:prop-1") throw new Error("offline"); return read(key); };
  const retries: Array<() => void> = [];
  const { root, tree, title } = await openPage((_, retry) => retries.push(retry));
  const list = makePlan(), detail = makePlan();
  tree.replaceChildren(list.form);
  root.append(detail.form);
  draftStorage.compareAndSwap = async () => { throw new Error("offline"); };
  type(title, "An unrelated goal");
  await settled();
  draftStorage.read = read;
  draftStorage.compareAndSwap = save;
  retries.shift()!();
  await settled();
  assert.deepEqual([list.reason.value, detail.reason.value], ["First proposal", "First proposal"]);
  assert.equal(savedDrafts.has("create"), false);
  retries.shift()!();
  await settled();
  assert.equal(JSON.parse(savedDrafts.get("create")!).controls["title\n\n0"], "An unrelated goal");
  type(list.reason, list.reason.value + " with revisions");
  await settled();
  assert.equal(savedDrafts.get("plan:prop-1"), JSON.stringify("First proposal with revisions"));
});

test("a redrawn plan can clear its submitted reason without clearing a newer edit in the detail", async t => {
  const { savedDrafts, openPage, type, settled, makePlan } = goalForms(t);
  for (const detailEdited of [true, false]) {
    const { drafts, planReason, tree, root } = await openPage();
    type(planReason, "Keep the earlier scope");
    await settled();
    const putBack = keepUnsent(tree as never);
    const list = makePlan(), detail = makePlan();
    tree.replaceChildren(list.form);
    putBack();
    assert.equal(list.reason.value, "Keep the earlier scope");
    root.append(detail.form);
    if (detailEdited) type(detail.reason, "Newer edit");
    drafts.clear(list.form as never);
    await settled();
    assert.equal(savedDrafts.get("plan:prop-1"), detailEdited ? JSON.stringify("Newer edit") : undefined);
  }
});

test("P1-15: a conflict is recognized even when the language changes between the error and its display", async t => {
  const { StubElement, StubFormElement, savedDrafts, settled, mount } = goalForms(t);
  const root = new StubElement("body");
  let localeVariant = "v1";
  Reflect.set(globalThis, "t", { text: (key: string) => {
    const text = key + ":" + localeVariant;
    localeVariant = "v2";
    return text;
  } });
  const reported: unknown[] = [];
  const form = new StubFormElement();
  form.dataset.createForm = "";
  const title = new StubElement("input");
  title.type = "text";
  title.name = "title";
  form.append(title);
  root.append(form);
  const drafts = mount(root, error => reported.push(error));
  savedDrafts.set("create", JSON.stringify({ at: "2026-12-27T00:00:00.000Z", rows: 0, cited: [], ticks: [], controls: { "title\n\n0": "window 2" } }));
  drafts.clear(form as never);
  await settled();
  assert.equal(savedDrafts.has("create"), true, "clearing an unopened form cannot remove its draft");
  title.value = "window 1";
  drafts.save(form as never);
  await settled();
  assert.equal(reported.length, 1);
  assert.ok(reported[0] instanceof Error);
  assert.equal(reported[0].message, "common.form-draft.changed-elsewhere:v2");
});
