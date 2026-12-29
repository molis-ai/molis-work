import assert from "node:assert/strict";
import test from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { eventFormKey } from "../plugins/native/goals/src/browser/dom.js";
import { eventDeliverables } from "../plugins/native/goals/src/browser/event-forms.js";
import { formDrafts } from "../plugins/native/goals/src/browser/form-drafts.js";

test("P2-12: Goals closure draft clears rejected proposal ticks from DraftStore and dataset.ticks while preserving other edited controls", async t => {
  const prevGlobals = {
    t: Reflect.get(globalThis, "t"),
    document: Reflect.get(globalThis, "document"),
    HTMLElement: Reflect.get(globalThis, "HTMLElement"),
    HTMLFormElement: Reflect.get(globalThis, "HTMLFormElement"),
    HTMLSelectElement: Reflect.get(globalThis, "HTMLSelectElement"),
    molisWorkRequest: Reflect.get(globalThis, "molisWorkRequest"),
  };
  t.after(() => {
    for (const [key, value] of Object.entries(prevGlobals)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Reflect.set(globalThis, key, value);
    }
  });

  class StubElement {
    readonly tagName: string;
    readonly dataset: Record<string, string> = {};
    readonly attributes = new Set<string>();
    readonly children: StubElement[] = [];
    readonly listeners = new Map<string, Set<(event: Event) => void>>();
    parent: StubElement | null = null;
    className = "";
    hidden = false;
    inert = false;
    textContent = "";
    type = "";
    name = "";
    value = "";
    defaultValue = "";
    checked = false;
    defaultChecked = false;
    disabled = false;
    isConnected = true;
    constructor(tagName: string) { this.tagName = tagName.toUpperCase(); }
    append(...nodes: Array<StubElement | string>): void {
      for (const node of nodes) {
        if (node instanceof StubElement) { node.parent = this; this.children.push(node); }
      }
    }
    replaceChildren(...nodes: Array<StubElement | string>): void {
      for (const child of this.children) child.parent = null;
      this.children.length = 0;
      this.append(...nodes);
    }
    toggleAttribute(name: string, force?: boolean): boolean {
      const next = force ?? !this.attributes.has(name);
      if (next) this.attributes.add(name); else this.attributes.delete(name);
      return next;
    }
    addEventListener(type: string, listener: (event: Event) => void, options?: { signal?: AbortSignal }): void {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
      options?.signal?.addEventListener("abort", () => set.delete(listener));
    }
    dispatchEvent(event: Event): boolean {
      const path: StubElement[] = [];
      for (let node: StubElement | null = this; node; node = node.parent) path.push(node);
      Object.defineProperty(event, "composedPath", { value: () => path, configurable: true });
      for (const node of path) {
        for (const listener of node.listeners.get(event.type) ?? []) listener(event);
        if (!event.bubbles) break;
      }
      return true;
    }
    matches(selector: string): boolean {
      return selector.split(",").some(part => {
        const s = part.trim();
        if (s === "[data-goal-view]") return "goalView" in this.dataset;
        if (s === "[data-event-form]") return "eventForm" in this.dataset;
        if (s === "[data-closure-deliverables]") return "closureDeliverables" in this.dataset;
        if (s === "[data-closure-deliverable-list]") return "closureDeliverableList" in this.dataset;
        if (s === "[data-deliverable-read-status]") return "deliverableReadStatus" in this.dataset;
        if (s === "[data-form-status]") return "formStatus" in this.dataset;
        if (s === "[data-form-draft-clear]") return "formDraftClear" in this.dataset;
        if (s === '[name="request_id"]') return this.name === "request_id";
        if (s === '[name="version"]') return this.name === "version";
        if (s === 'input[name="deliverable"][data-proposed]') return this.tagName === "INPUT" && this.name === "deliverable" && "proposed" in this.dataset;
        if (s === 'input[name="deliverable"]') return this.tagName === "INPUT" && this.name === "deliverable";
        if (s === 'input[name="deliverable-pin"]') return this.tagName === "INPUT" && this.name === "deliverable-pin";
        if (s === "input[name]") return this.tagName === "INPUT" && Boolean(this.name);
        if (s === "textarea[name]") return this.tagName === "TEXTAREA" && Boolean(this.name);
        if (s === "select[name]") return this.tagName === "SELECT" && Boolean(this.name);
        return false;
      });
    }
    closest(selector: string): StubElement | null {
      for (let node: StubElement | null = this; node; node = node.parent) if (node.matches(selector)) return node;
      return null;
    }
    querySelectorAll(selector: string): StubElement[] {
      const found: StubElement[] = [];
      const walk = (node: StubElement) => {
        for (const child of node.children) {
          if (child.matches(selector)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
    querySelector(selector: string): StubElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  }
  class StubFormElement extends StubElement { constructor() { super("form"); } }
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
  const versionA = { version_uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" };
  const versionValue = JSON.stringify(versionA);

  let serverRecorded: Array<{ version: number | null; reference: { version_uuid: string }; title: string | null; proposed?: boolean }> = [];
  Reflect.set(globalThis, "molisWorkRequest", async (path: string) => {
    if (path.includes("/api/artifacts/versions")) return { versions: [] };
    if (path.includes("kind=candidates")) return { items: [], next_cursor: null };
    return { items: serverRecorded, next_cursor: null };
  });

  const makeClosureForm = () => {
    const root = new StubElement("div");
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
    const drafts = formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: () => undefined });
    const deliverables = eventDeliverables({ route: p => p, goalId: () => "goal-1" });

    serverRecorded = [{ version: 1, reference: versionA, title: "Draft spec", proposed: true }];
    await deliverables.loadDeliverables(form as never);
    const checkbox = list.querySelector('input[name="deliverable"][data-proposed]')!;
    assert.ok(checkbox, "proposed deliverable rendered");
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    await settled();
    assert.equal(savedDrafts.size, 1, "ticked proposal saved to DraftStore");

    deliverables.proposalsAnswered(form as never, new Set());
    await settled();
    assert.equal(checkbox.checked, false, "rejected proposal unchecked");
    assert.equal(box.dataset.ticks, undefined, "dataset.ticks cleared");
    assert.equal(savedDrafts.size, 0, "DraftStore entry removed when no edits remain");
    assert.equal(status.hidden, true);
    void drafts;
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
    const { root, form, status, box, draftKey } = makeClosureForm();
    const ac = new AbortController();
    t.after(() => ac.abort());
    const drafts = formDrafts({ root: root as never, drafts: draftStorage, signal: ac.signal, failed: () => undefined });
    const deliverables = eventDeliverables({ route: p => p, goalId: () => "goal-1" });

    savedDrafts.set(draftKey, JSON.stringify({
      at: "2026-12-25T00:00:00.000Z", rows: 0, cited: [],
      controls: { "reason\n\n0": withReason ? "保留原因" : "" },
      ticks: [{ name: "deliverable", value: versionValue, checked: true, proposed: true }],
    }));
    await drafts.restore(form as never);
    assert.equal(status.hidden, false);

    serverRecorded = [];
    await deliverables.loadDeliverables(form as never);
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
    assert.equal(form.attributes.has("data-draft-kept"), false);
  }
});

test("P2-11: Goals formDrafts.clear() clears stored server draft after a failed restore() read while preserving unseen cross-window drafts", async t => {
  const prevGlobals = {
    t: Reflect.get(globalThis, "t"),
    document: Reflect.get(globalThis, "document"),
    HTMLElement: Reflect.get(globalThis, "HTMLElement"),
    HTMLFormElement: Reflect.get(globalThis, "HTMLFormElement"),
    HTMLSelectElement: Reflect.get(globalThis, "HTMLSelectElement"),
    HTMLTextAreaElement: Reflect.get(globalThis, "HTMLTextAreaElement"),
  };
  t.after(() => {
    for (const [key, value] of Object.entries(prevGlobals)) {
      if (value === undefined) Reflect.deleteProperty(globalThis, key);
      else Reflect.set(globalThis, key, value);
    }
  });

  class StubElement {
    readonly tagName: string;
    readonly dataset: Record<string, string> = {};
    readonly attributes = new Set<string>();
    readonly children: StubElement[] = [];
    readonly listeners = new Map<string, Set<(event: Event) => void>>();
    parent: StubElement | null = null;
    className = "";
    hidden = false;
    inert = false;
    textContent = "";
    type = "";
    name = "";
    value = "";
    defaultValue = "";
    checked = false;
    defaultChecked = false;
    disabled = false;
    isConnected = true;
    constructor(tagName: string) { this.tagName = tagName.toUpperCase(); }
    append(...nodes: Array<StubElement | string>): void {
      for (const node of nodes) {
        if (node instanceof StubElement) { node.parent = this; this.children.push(node); }
      }
    }
    toggleAttribute(name: string, force?: boolean): boolean {
      const next = force ?? !this.attributes.has(name);
      if (next) this.attributes.add(name); else this.attributes.delete(name);
      return next;
    }
    addEventListener(type: string, listener: (event: Event) => void, options?: { signal?: AbortSignal }): void {
      const set = this.listeners.get(type) ?? new Set();
      set.add(listener);
      this.listeners.set(type, set);
      options?.signal?.addEventListener("abort", () => set.delete(listener));
    }
    matches(selector: string): boolean {
      return selector.split(",").some(part => {
        const s = part.trim();
        if (s === "[data-goal-view]") return "goalView" in this.dataset;
        if (s === "[data-event-form]") return "eventForm" in this.dataset;
        if (s === "[data-goal-tree-decision-form]") return "goalTreeDecisionForm" in this.dataset;
        if (s === "[data-create-form]") return "createForm" in this.dataset;
        if (s === "[data-goal-trash-form]") return "goalTrashForm" in this.dataset;
        if (s === "[data-closure-deliverables]") return "closureDeliverables" in this.dataset;
        if (s === "[name=\"request_id\"]") return this.name === "request_id";
        if (s === "[name=\"version\"]") return this.name === "version";
        if (s === "input[name]") return this.tagName === "INPUT" && Boolean(this.name);
        if (s === "textarea[name]") return this.tagName === "TEXTAREA" && Boolean(this.name);
        if (s === "select[name]") return this.tagName === "SELECT" && Boolean(this.name);
        return false;
      });
    }
    closest(selector: string): StubElement | null {
      for (let node: StubElement | null = this; node; node = node.parent) if (node.matches(selector)) return node;
      return null;
    }
    querySelectorAll(selector: string): StubElement[] {
      const found: StubElement[] = [];
      const walk = (node: StubElement) => {
        for (const child of node.children) {
          if (child.matches(selector)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
    querySelector(selector: string): StubElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  }
  class StubFormElement extends StubElement {
    readonly elements = {
      namedItem: (name: string) => this.querySelectorAll("input[name], textarea[name], select[name]").find(el => el.name === name) ?? null,
    };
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
  let failReads = true;
  const draftStorage: UiPageDrafts = {
    async read(key) {
      if (failReads) throw new Error("transient draft read failure");
      return savedDrafts.get(key) ?? null;
    },
    async write(key, value) { if (value === null) savedDrafts.delete(key); else savedDrafts.set(key, value); },
    async compareAndSwap(key, expected, value) {
      if ((savedDrafts.get(key) ?? null) !== expected) return false;
      if (value === null) savedDrafts.delete(key); else savedDrafts.set(key, value);
      return true;
    },
  };
  const settled = async () => {
    for (let i = 0; i < 4; i++) await new Promise<void>(resolve => setImmediate(resolve));
  };

  const root = new StubElement("div");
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

  // Initial reads fail -> entry.value stays null while store.state is "failed".
  await drafts.restore(form as never);
  await drafts.restorePlans(root as never);
  assert.equal(savedDrafts.has(formKey), true);
  assert.equal(savedDrafts.has("plan:prop-1"), true);

  // Storage recovers: discarding (start over / cancel) preserves unseen remote drafts, and clearing an unread form preserves its draft.
  failReads = false;
  drafts.discard(form as never);
  drafts.clear(otherWindowForm as never);
  await settled();
  assert.equal(savedDrafts.has(formKey), true, "discard() must not wipe unseen cross-window draft after failed read");
  assert.equal(savedDrafts.has("create"), true, "unseen cross-window draft must stay intact");

  // Submitting the forms whose initial read failed clears both stored server drafts.
  drafts.clear(form as never);
  drafts.clear(planForm as never);
  await settled();
  assert.equal(savedDrafts.has(formKey), false, "clear() removes stale event form draft after failed read");
  assert.equal(savedDrafts.has("plan:prop-1"), false, "clear() removes stale plan draft after failed read");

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
