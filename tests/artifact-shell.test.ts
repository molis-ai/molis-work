import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";

const t = { text: pageTextForPacks("zh", chinesePagePacks()) };
const route = (path: string) => "/projects/sample" + path;
const reference = { version_uuid: "51208bd3-68fb-4cca-8b65-174a3fccca6e" };

test("a missing version opens the reason in the other pane and returning to the list closes it", async () => {
  const path = "/artifacts/versions/" + reference.version_uuid;
  const workspace = { hidden: true };
  const detail = {
    dataset: {}, parentElement: workspace, markers: [] as string[],
    replaceChildren(...items: string[]) { this.markers = items; },
    querySelector(selector: string) { return this.markers.find(item => selector.includes(item)); },
    querySelectorAll: () => [],
  };
  const directory = { replaceChildren() {}, querySelectorAll: () => [] };
  const surface = {
    isConnected: true, expanded: "",
    querySelector: (selector: string) => selector === "[data-artifact-detail]" ? detail : selector === "[data-artifact-directory]" ? directory : null,
    setAttribute(key: string, value: string) { if (key === "data-expanded") this.expanded = value; },
  };
  const document = {
    createElement() {
      let missing = false;
      return {
        set innerHTML(response: string) { missing = response === route(path); },
        content: {
          querySelector: (selector: string) => ({
            childNodes: selector === "[data-artifact-detail]" && missing ? ["[data-artifact-missing]"] : [],
          }),
        },
      };
    },
  };
  const { loadArtifactCloneView } = browserModule("shell/ports", {
    document, t, AbortController, molisWorkRequest: async (url: string) => url,
  });
  const requests = new WeakMap();
  assert.equal(await loadArtifactCloneView({ route }, requests, surface, path), false, "there is no version to embed");
  assert.deepEqual([workspace.hidden, surface.expanded], [false, "true"]);
  await loadArtifactCloneView({ route }, requests, surface, "/artifacts");
  assert.deepEqual([workspace.hidden, surface.expanded], [true, "false"]);
});

const target = (id: string, kind = "goal") => JSON.stringify({ kind, id });
function inputPicker() {
  type Request = { target?: unknown; object?: unknown; mode?: string };
  const listeners = new Map<string, (event: unknown) => Promise<void>>();
  const calls: Request[] = [], notices: string[] = [];
  let refreshes = 0;
  const reads: (object | Error)[] = [], write = Promise.withResolvers<void>();
  const status = { textContent: "" }, button = { disabled: false, busy: false };
  let more: { onclick(): Promise<void>; remove(): void; textContent: string; disabled: boolean };
  class Option {
    constructor(readonly text: string, readonly value: string) {}
  }
  const select = {
    options: [] as Option[], value: "", disabled: false, onchange: null as (() => void) | null,
    get selectedOptions() { return this.options.filter(o => o.value === this.value); },
    add(option: Option) {
      if (!this.options.length) this.value = option.value;
      this.options.push(option);
    },
    replaceChildren(...options: Option[]) {
      this.options.length = 0;
      this.value = "";
      options.forEach(item => this.add(item));
    },
    after(button: typeof more) { more = button; },
  };
  const form = {
    isConnected: true,
    dataset: { artifactReference: JSON.stringify(reference) },
    elements: { target: select },
    closest: () => form,
    querySelector: (selector: string) => selector === "button[type=submit]" ? button : selector === "[data-attach-more]" ? more : status,
  };
  class Details {
    open = false;
    matches() { return true; }
    querySelector(selector: string) {
      if (selector === "button[type=submit][aria-busy=true]") return button.busy ? button : null;
      return selector === "select" ? select : selector === "[data-artifact-attach-target-form]" ? form
        : selector === "[data-attach-more]" ? more : status;
    }
  }
  const box = new Details();
  const document = {
    body: { dataset: { projectId: "sample" } },
    createElement: () => ({ dataset: {}, remove() {} }),
    addEventListener(name: string, fn: (event: unknown) => Promise<void>) { listeners.set(name, fn); },
  };
  const molisWorkRequest = Object.assign(async (path: string, { body }: { body: Request }) => {
    if (path === route("/api/placement/attach")) {
      calls.push(structuredClone(body));
      return write.promise;
    }
    assert.equal(path, route("/api/placement/attach-targets"));
    const page = reads.shift();
    if (page instanceof Error) throw page;
    return page;
  }, { show: (node: typeof status, error: Error) => { node.textContent = error.message; } });
  const { bindAttachTarget } = browserModule("shell/plugin-clients", {
    document, t, AbortController, Option, HTMLDetailsElement: Details, molisWorkRequest,
    molisBusy: async (target: typeof button, run: () => Promise<void>) => {
      target.disabled = target.busy = true;
      try { await run(); } finally { target.disabled = target.busy = false; }
    },
    window: { molisToast: (message: string) => notices.push(message) },
  });
  bindAttachTarget(route, () => () => { refreshes++; });
  const toggle = (open: boolean) => { box.open = open; return listeners.get("toggle")!({ target: box }); };
  return {
    page(ids: string[], next?: string, kind = "goal") {
      reads.push({ kinds: [{ kind, noun: kind, targets: ids.map(id => ({ id, title: "标题" + id })), next_cursor: next }] });
    },
    async reopen() { await toggle(false); await toggle(true); },
    choose(id: string) {
      assert.equal(select.disabled, false);
      assert.ok(select.options.some(o => o.value === target(id)));
      select.value = target(id);
      select.onchange?.();
    },
    submit: () => listeners.get("submit")!({ target: form, preventDefault() {} }),
    more: () => more.onclick(),
    locks: () => [button.disabled, select.disabled, more.disabled],
    leave() { form.isConnected = false; },
    refreshes: () => refreshes, select, reads, calls, write, status, notices,
  };
}

test("reopening Record as input keeps the same target through a failed read and paging, never a different kind or the first item", async () => {
  const f = inputPicker();
  f.page(["A", "B"]);
  await f.reopen();
  f.choose("B");
  f.reads.push(new Error("offline"));
  f.write.resolve();
  await f.reopen();
  assert.equal(f.status.textContent, "offline");
  f.page(["B"], "more", "project");
  await f.more();
  await f.submit();
  assert.deepEqual(f.calls, []);
  f.page(["A", "B"]);
  await f.more();
  assert.equal(f.select.value, target("B"));
  f.page(["A"]);
  await f.reopen();
  assert.equal(f.select.value, "");
  await f.submit();
  assert.deepEqual(f.calls, []);
});

test("empty and failed reads differ and a successful input refreshes only its own detail", async () => {
  const f = inputPicker();
  f.page([]);
  await f.reopen();
  assert.equal(f.status.textContent, t.text("workbench.attach-target-client.nothing-to-attach-yet"));
  f.reads.push(new Error("offline"));
  await f.reopen();
  assert.equal(f.status.textContent, "offline");
  f.page(["A", "B"]);
  await f.more();
  assert.equal(f.select.value, "");
  f.choose("B");
  const sent = f.submit();
  await f.submit();
  f.write.resolve();
  await sent;
  assert.equal(f.refreshes(), 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0]!.target, { kind: "goal", id: "B" });
});

test("an unconfirmed input stays on the chosen target without refreshing or writing twice", async () => {
  const f = inputPicker();
  f.page(["A", "B"]);
  await f.reopen();
  f.choose("B");
  const sent = f.submit();
  f.write.reject(new Error("offline"));
  await sent;
  assert.equal(f.status.textContent, "offline");
  assert.deepEqual(f.locks(), [false, false, false]);
  assert.equal(f.select.value, target("B"));
  assert.equal(f.refreshes(), 0);
  assert.equal(f.calls.length, 1);
});

test("paging keeps the choice, reopening during a write stays locked and a late receipt names the original target", async () => {
  const f = inputPicker();
  f.page(["A", "B"], "more");
  await f.reopen();
  f.choose("B");
  f.page(["C"]);
  await f.more();
  assert.equal(f.select.value, target("B"));
  const sent = f.submit();
  await f.reopen();
  assert.deepEqual(f.locks(), [true, true, true]);
  assert.equal(f.select.value, target("B"));
  f.leave();
  f.write.resolve();
  await sent;
  assert.deepEqual(f.calls, [{
    project_id: "sample", object: { kind: "artifact", id: reference.version_uuid, project_id: "sample" },
    target: { kind: "goal", id: "B" }, mode: "fixed",
  }]);
  assert.equal(f.refreshes(), 0);
  assert.ok(f.notices.some(text => text.includes("标题B")));
});

test("continue only opens automatically for the current artifact; a late result still opens on request", async () => {
  const reply = Promise.withResolvers<object>();
  const opened: string[][] = [], receipts: (() => void)[] = [], calls: unknown[] = [];
  const host = { route, openTabItem: (...values: string[]) => opened.push(values) };
  const button = {
    disabled: false, isConnected: true, checkVisibility: () => true,
    dataset: { artifactReference: JSON.stringify(reference), artifactContinue: "editor" },
    parentElement: { querySelector: () => ({ textContent: "" }) },
  };
  const { continueFromArtifact } = browserModule("shell/plugin-event-recovery", {
    t,
    window: { molisToast: (_: string, options: { action: { onClick(): void } }) => receipts.push(options.action.onClick) },
    molisWorkRequest: async (_: string, { body }: { body: unknown }) => { calls.push(structuredClone(body)); return reply.promise; },
  });
  const sent = continueFromArtifact(button, host);
  await continueFromArtifact(button, host);
  button.checkVisibility = () => false;
  reply.resolve({ open: { surface: "editor", id: "saved", title: "另存的原版" } });
  await sent;
  assert.deepEqual(calls, [{ reference, plugin_id: "editor" }]);
  assert.deepEqual(opened, []);
  receipts[0]!();
  assert.deepEqual(opened, [["editor", "saved", "另存的原版"]]);
  assert.equal(calls.length, 1, "opening the receipt must not create another copy");
  button.checkVisibility = () => true;
  await continueFromArtifact(button, host);
  assert.equal(opened.length, 2);
  assert.equal(receipts.length, 1);
});
