import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { COGNIA_DATABASE, CogniaStore, cogniaActions, cogniaManifest, createCogniaActionHandlers, type Material } from "@molis-ai/molis-work-plugin-cognia";
import { MiniElement } from "./fixtures/mini-element.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { emptyFixedVersions } from "./fixtures/published-object.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

// The draft SDK reads textarea names both from the rendered form and from programmatically created fields.
class Element extends MiniElement {
  constructor(tag = "div") { super(tag); }
  appendChild(field: Element) { this.append(field); return field; }
  get name() { return this.getAttribute("name") ?? ""; }
  set name(value: string) { this.setAttribute("name", value); }
  override set innerHTML(html: string) {
    super.innerHTML = html;
    for (const field of this.querySelectorAll("textarea[name]")) Object.assign(field, { name: field.getAttribute("name"), setSelectionRange() {} });
  }
}

const script = buildSync({
  stdin: { resolveDir: join(process.cwd(), "plugins/native/cognia/src/browser"), contents:
    'export { DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts"; export { openEditor, installEditor, leaveEditor, fold } from "./reading.ts";'
    + 'export { settleRecheck } from "./recheck.ts"; export { reload } from "./list.ts";' },
  bundle: true, platform: "browser", format: "iife", globalName: "editor", write: false,
}).outputFiles[0]!.text;

function mount(t: TestContext, locale = "zh") {
  const db = memoryPluginDatabase(COGNIA_DATABASE.schema);
  t.after(() => db.close());
  const store = new CogniaStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) });
  const id = cogniaManifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["cognia:read", "cognia:write"] },
    plugins: [{ id, actions: cogniaManifest.actions!.map(action => ({ ...action, provider: { provider_id: id, kind: "plugin", title: cogniaManifest.name }, availability: { available: true } })),
      invoke: (ref, input, caller, runtime) => {
        const handlers = createCogniaActionHandlers({ read: run => run(store), write: run => db.transaction(tx => run(new CogniaStore(tx))),
          fixedVersions: emptyFixedVersions, actions: runtime.actions, model: () => ({}), ai: () => ({}), scan: async () => assert.fail("editing does not scan files") });
        return handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input);
      } }],
  });
  const word = pageTextForPacks(locale, ["workbench", "cognia"].map(owner => shippedPagePack(owner, locale)));
  const errors: unknown[] = [], retries: (() => void)[] = [];
  const toast: { message: string; undo?: () => void }[] = [];
  const editor = runInNewContext(script + "\neditor", {
    t: Object.assign(word, { text: word }), navigator: { platform: "Mac" }, window: {}, CSS: { escape: (key: string) => key },
    document: { activeElement: null, createElement: (tag: string) => new Element(tag), hasFocus: () => false },
    Event, HTMLElement: Element, AbortController, AbortSignal, URLSearchParams,
    FormData: class {
      constructor(private readonly sheet: Element) {}
      get(name: string) { return this.sheet.querySelector("[name=" + name + "]:enabled")?.value ?? null; }
    },
    molisWorkRequest: { show(_el: unknown, error: unknown, _fallback: unknown, steps: { retry?: () => void } = {}) {
      errors.push(error); if (steps.retry) retries.push(steps.retry);
    } },
  }) as {
    DraftStore: new (storage: object, options: { changed(): void }) => object;
    openEditor(page: object, material: Material | null): Promise<void>;
    leaveEditor(page: object, discard: boolean): Promise<void>;
    installEditor(page: object): void;
    fold(page: object): void;
    reload(page: object): Promise<void>;
    settleRecheck(page: object, button: object, refresh: () => Promise<void>): Promise<void>;
  };
  const sheet = new Element("form"), root = new Element(), button = new Element("button");
  root.innerHTML = '<button data-cognia-action="edit-material"><span></span></button><button class="plugin-stage-back"><span></span></button><div class="cognia-sources"><small></small></div>';
  sheet.setAttribute("data-cognia-editor", "");
  button.setAttribute("data-cognia-save", "");
  const reading = new Element();
  reading.setAttribute("data-cognia-reading", "");
  root.append(sheet, button, reading);
  const find = root.querySelector.bind(root);
  root.querySelector = key => find(key) ?? new Element();
  const local = new Map<string, string>();
  const storage = {
    read: async (key: string) => local.get(key) ?? null,
    compareAndSwap: async (key: string, old: string | null, value: string | null) => {
      if ((local.get(key) ?? null) !== old) return false;
      if (value === null) local.delete(key); else local.set(key, value);
      return true;
    },
  };
  const gate = Promise.withResolvers<void>();
  let nextWrite: Promise<void> | undefined;
  let hold = true, fail = false, readStatus: number | Promise<number> = 0;
  const writes: Material[] = [];
  const page = {
    root, seq: 0, trail: [], outline: { update() {} }, listSettled() {}, picks: new Set(), asks: [],
    host: { scope: { alive: true, signal: new AbortController().signal }, pluginRoute: () => "", confirm: async () => true,
      showToast: (message: string, options?: { undo?: () => void }) => toast.push({ message, ...options }) },
    state: { domains: [] as ReturnType<CogniaStore["domains"]>, materials: [], rechecks: [] as ReturnType<CogniaStore["rechecks"]>["items"], sources: [], drafts: [] },
    work: { track: (fn: () => unknown) => fn(), press: (_el: unknown, fn: () => unknown) => fn() },
    drafts: {} as object, editing: null as { follow(): void } | null, cur: null as ReturnType<CogniaStore["detail"]> | null, fixedRevision: undefined as number | undefined,
    async api(key: string, input?: { title: string; body: string } | { seen: { material_id: string; revision: number }[]; settled: boolean }) {
      if (key.startsWith("?")) return store.workspacePage({}, {});
      const id = key.split("/")[2]?.split("?")[0];
      if (input && "seen" in input) return boundActions.invoke(cogniaActions.settleRecheck, { ...input, id: id! });
      if (key.startsWith("/rechecks")) return store.rechecks({}, {});
      if (key.includes("?revision=")) {
        const status = await readStatus;
        if (status) throw Object.assign(new Error("Cannot read earlier version"), { status });
      }
      if (!input) return store.detail(id!, Number(key.split("?revision=")[1]) || undefined);
      if (fail) { fail = false; throw new Error("Save failed"); }
      if (nextWrite) { const wait = nextWrite; nextWrite = undefined; await wait; }
      const result = id ? await boundActions.invoke(cogniaActions.updateMaterial, { ...input, id }) : await boundActions.invoke(cogniaActions.createMaterial, input);
      writes.push(result.material);
      if (hold) { hold = false; await gate.promise; }
      return result;
    },
  };
  const reload = () => { editor.fold(page); page.drafts = new editor.DraftStore(storage, { changed: () => page.editing?.follow() }); };
  reload();
  editor.installEditor(page);
  const field = (key: string) => sheet.querySelector("[name=" + key + "]")!;
  return {
    store, writes, errors, retries, toast, reload, button, field, storage, drafts: () => [...local.values()],
    holdWrite() { const ready = Promise.withResolvers<void>(); nextWrite = ready.promise; return ready.resolve; },
    fixed(id: string, revision: number) { page.cur = store.detail(id, revision); page.fixedRevision = revision; },
    viewed: () => page.cur?.material, reading, sheet,
    holdDiscard(step: string) {
      const wait = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
      const pause = () => { started.resolve(); return wait.promise; };
      if (step === "confirm") page.host.confirm = async () => { await pause(); return true; };
      else {
        const write = storage.compareAndSwap;
        storage.compareAndSwap = async (key, old, value) => {
          if (value === null) await pause();
          return write(key, old, value);
        };
      }
      return { started: started.promise, finish: wait.resolve };
    },
    rechecks: () => page.state.rechecks,
    async markUnaffected() {
      await editor.reload(page);
      const item = page.state.rechecks[0]!;
      const seen = item.sources.map(source => ({ material_id: source.material_id, revision: source.current_revision }));
      const row = { dataset: { cogniaRecheck: item.id, seen: JSON.stringify(seen) } };
      await editor.settleRecheck(page, { closest: () => row }, () => editor.reload(page));
    },
    versionStatus(status: number | Promise<number>) { readStatus = status; },
    async open(id?: string) {
      page.state.domains = store.domains();
      page.cur = id ? store.detail(id) : null;
      await editor.openEditor(page, page.cur?.material ?? null);
      await settle();
    },
    read: (key: string) => field(key)?.value,
    write(key: string, value: string) {
      const node = field(key);
      assert.equal(node.disabled || node.readOnly, false);
      node.value = value;
      node.dispatchEvent({ type: key === "domain_id" ? "change" : "input" });
    },
    async save() { assert.equal(button.disabled, false); sheet.dispatchEvent({ type: "submit" }); await settle(); },
    fail() { fail = true; }, async release() { gate.resolve(); await settle(); },
    leave: () => editor.fold(page), back: () => editor.leaveEditor(page, false), discard: () => editor.leaveEditor(page, true),
  };
}

test("Cognia keeps a domain-only draft on Back and a later unfiled choice while saving", async t => {
  const p = mount(t), first = p.store.createDomain("Field notes"), next = p.store.createDomain("Reports");
  const { id } = p.store.createMaterial({ title: "Survey", body: "Start", domain_id: first.id });
  await p.open(id);
  p.write("domain_id", next.id);
  await settle();
  await p.back();
  assert.equal(p.toast.length, 1);
  assert.equal(p.store.read(id).domain_id, first.id);
  await p.open(id);
  assert.equal(p.read("domain_id"), next.id);
  p.reload();
  p.store.updateMaterial(id, { title: "New survey", body: "More", domain_id: first.id });
  await p.open(id);
  assert.equal(p.read("domain_id"), next.id);
  await p.save();
  p.write("domain_id", "");
  p.leave();
  await p.release();
  const current = p.store.read(id);
  assert.deepEqual([current.title, current.body, current.domain_id], ["New survey", "More", next.id]);
  p.reload();
  await p.open(id);
  assert.equal(p.read("domain_id"), "");
  await p.discard();
  assert.deepEqual(p.drafts(), []);
  await p.open(id);
  assert.equal(p.read("domain_id"), next.id);
  assert.equal(p.writes.length, 1);
});

test("Cognia reverting a restored domain change preserves a later move by another writer", async t => {
  const p = mount(t), first = p.store.createDomain("Field notes"), later = p.store.createDomain("Archive");
  const { id } = p.store.createMaterial({ title: "Survey", body: "Start", domain_id: first.id });
  await p.open(id);
  p.write("domain_id", "");
  p.reload();
  p.store.updateMaterial(id, { title: "Survey", body: "Start", domain_id: later.id });
  await p.open(id);
  assert.equal(p.read("domain_id"), "");
  p.write("domain_id", first.id);
  await settle();
  assert.equal(p.button.disabled, true);
  assert.deepEqual(p.drafts(), []);
  p.write("body", "Updated");
  await p.save();
  await p.release();
  assert.equal(p.store.read(id).domain_id, later.id);
  assert.equal(p.store.read(id).body, "Updated");
});

/** The write reached the library. The editor is still waiting for its receipt until release(). */
async function startFirstSave(p: ReturnType<typeof mount>, id?: string) {
  await p.open(id);
  p.write("title", "First");
  p.write("body", "Sent");
  await p.save();
  assert.equal(p.writes.length, 1);
}

for (const create of [true, false]) {
  const kind = create ? "new" : "existing";
  test("Cognia " + kind + " material: an old receipt does not erase new typing after leaving and returning", async t => {
    const p = mount(t), id = create ? undefined : p.store.createMaterial({ title: "Original", body: "Start" }).id;
    await startFirstSave(p, id);
    p.leave();
    await p.open(id);
    p.write("title", "Second");
    p.write("body", "New  draft\n二");
    await p.release();
    assert.equal(p.read("body"), "New  draft\n二");
    p.reload();
    await p.open(id);
    assert.equal(p.read("body"), "New  draft\n二");
    assert.equal(p.read("title"), "Second");
    assert.equal(p.store.read(p.writes[0]!.id).body, "Sent");
    await p.save();
    assert.equal(p.store.materials().length, create ? 2 : 1);
    assert.equal(p.writes[1]!.body, "New  draft\n二");
    assert.deepEqual(p.errors, []);
  });

  test("Cognia " + kind + " material: returning without edits leaves no extra copy after success", async t => {
    const p = mount(t), id = create ? undefined : p.store.createMaterial({ title: "Original", body: "Start" }).id;
    await startFirstSave(p, id);
    p.leave();
    await p.open(id);
    await p.release();
    if (create) assert.equal(p.read("body"), "", "the second New sheet is ready for the next entry");
    p.reload();
    await p.open(id);
    assert.equal(p.read("body"), create ? "" : "Sent");
    assert.equal(p.button.disabled, true);
    assert.equal(p.store.materials().length, 1);
    assert.deepEqual(p.errors, []);
  });
}

for (const leave of [true, false]) {
  test("Cognia new material keeps later typing on the saved material " + (leave ? "after leaving" : "in place"), async t => {
    const p = mount(t), next = p.store.createDomain("Reports");
    await startFirstSave(p);
    p.write("domain_id", next.id);
    p.write("body", "Sent\ncontinued");
    if (leave) p.leave();
    await p.release();
    assert.equal(p.store.materials().length, 1);
    p.reload();
    await p.open();
    assert.equal(p.read("title"), "");
    assert.equal(p.read("domain_id"), "");
    await p.open(p.writes[0]!.id);
    assert.equal(p.read("body"), "Sent\ncontinued");
    assert.equal(p.read("domain_id"), next.id);
    await p.save();
    assert.equal(p.writes[1]!.domain_id, next.id);
    assert.equal(p.writes[1]!.id, p.writes[0]!.id);
    assert.equal(p.writes[1]!.body, "Sent\ncontinued");
    assert.deepEqual(p.errors, []);
  });
}

for (const view of ["new", "current", "fixed", "confirm", "clear"]) test("Cognia dropping later edits while saving: " + view, async t => {
  const p = mount(t), id = view === "new" ? undefined : p.store.createMaterial({ title: "First", body: "Original" }).id;
  await startFirstSave(p, id);
  p.write("body", id ? "Original" : "Not kept");
  const wait = view === "confirm" || view === "clear" ? p.holdDiscard(view) : null;
  const done = p.discard();
  await (wait?.started ?? done);
  if (view === "fixed") p.fixed(id!, 1);
  await p.release();
  wait?.finish();
  await done;
  if (id) assert.equal(p.viewed()?.body, view === "fixed" ? "Original" : "Sent");
  if (id && view !== "fixed") {
    assert.equal(p.sheet.hidden, true);
    assert.equal(p.reading.hidden, false);
    assert.equal(p.reading.querySelector("[data-cognia-body]")!.textContent, "Sent");
  }
  p.reload();
  await p.open(p.writes[0]!.id);
  assert.equal(p.read("body"), "Sent");
  assert.deepEqual(p.errors, []);
});

test("Cognia retries only the failed editor with its latest words", async t => {
  const p = mount(t);
  await p.open();
  p.write("title", "First");
  p.write("body", "Sent");
  p.fail();
  await p.save();
  assert.equal(p.errors.length, 1);
  assert.equal(p.read("body"), "Sent");
  p.write("body", "Revised");
  p.retries[0]!();
  await p.release();
  assert.equal(p.writes[0]!.body, "Revised");
  const other = p.store.createMaterial({ title: "Other", body: "Keep" });
  await p.open(other.id);
  p.write("body", "Unsent");
  p.retries[0]!();
  await settle();
  assert.equal(p.store.read(other.id).body, "Keep");
  assert.equal(p.read("body"), "Unsent");
});

async function openOriginal(t: TestContext) {
  const p = mount(t), { id } = p.store.createMaterial({ title: "Original", body: "Start" });
  await p.open(id);
  return { p, id };
}

for (const change of ["no other edit", "after saving", "before saving", "before the draft was saved"]) {
  test("D6 Cognia reload merges on the words read, " + change, async t => {
    const { p, id } = await openOriginal(t);
    const title = "A  new title\r\n" + "二".repeat(350);
    if (change === "before the draft was saved") {
      p.write("body", "Sent\nMore");
      p.store.updateMaterial(id, { title, body: "Start\nElsewhere" });
    } else {
      p.write("body", "Sent");
      if (change === "before saving") p.store.updateMaterial(id, { title, body: "Start\nElsewhere" });
      await p.save();
      p.write("body", "Sent\nMore");
      await p.release();
      if (change === "after saving") p.store.updateMaterial(id, { title, body: "Sent\nElsewhere" });
    }
    const saved = p.store.read(id);
    p.reload();
    await p.open(id);
    assert.equal(p.read("body"), "Sent\nMore");
    assert.deepEqual(p.store.read(id), saved, "opening the draft cannot change the material");
    await p.save();
    await p.release();
    const current = p.store.read(id);
    assert.equal(current.body, change === "no other edit" ? "Sent\nMore" : "Sent\nMore\nElsewhere");
    assert.equal(current.title, change === "no other edit" ? "Original" : title);
    assert.deepEqual(p.drafts(), []);
    assert.deepEqual(p.errors, []);
  });
}

for (const [fault, resume] of [["form", "reload"], ["form", "retry"], ["form", "return"], ["basis", "retry"], ["basis before typing", "retry"]]) {
  test("D6 Cognia " + resume + " after an unreadable " + fault + " keeps the draft and the other writer's changes", async t => {
    const { p, id } = await openOriginal(t);
    const first = fault === "basis before typing", latest = { title: "Renamed", body: "Start\nElsewhere" };
    if (!first) { p.write("body", "My  text"); await settle(); }
    p.reload();
    if (!first) p.store.updateMaterial(id, latest);
    const saved = p.drafts(), read = p.storage.read, error = new Error("Draft unavailable");
    const key = (fault === "form" ? "form-draft:material:" : "material-read:") + id;
    const pending = Promise.withResolvers<string | null>();
    p.storage.read = name => name === key ? pending.promise : read(name);
    const opening = p.open(id); await settle();
    const locked = () => [p.field("title").readOnly, p.field("body").readOnly, p.field("domain_id").disabled, p.button.disabled];
    const waiting = locked();
    pending.reject(error); await opening;
    p.storage.read = read;
    const kept = p.drafts(), mine = fault === "basis" ? "Continued" : "My  text";
    if (resume === "reload") { p.reload(); await p.open(id); }
    else if (resume === "return") {
      await p.back(); await p.open();
      p.retries[0]!(); await settle();
      assert.equal(p.read("body"), "");
      assert.equal(p.field("body").readOnly, false, "another key is independent");
      p.store.updateMaterial(id, { title: "Later", body: latest.body });
      await p.open(id);
    } else {
      const readOnly = fault !== "basis";
      assert.deepEqual(waiting, [readOnly, readOnly, true, true]);
      assert.deepEqual(locked(), waiting);
      if (fault === "basis") { assert.equal(p.read("body"), "My  text"); p.write("body", mine); }
      p.retries.at(-1)!(); await settle();
      if (first) {
        p.write("body", mine); await settle(); await p.back();
        p.store.updateMaterial(id, latest);
        p.reload(); await p.open(id);
      }
    }
    assert.equal(p.read("body"), mine);
    assert.equal(p.field("body").readOnly, false);
    assert.equal(p.writes.length, 0);
    await p.save(); await p.release();
    const current = p.store.read(id);
    assert.deepEqual([current.title, current.body], [resume === "return" ? "Later" : "Renamed", mine + "\nElsewhere"]);
    assert.deepEqual(kept, saved);
    assert.deepEqual(p.errors, [error]);
    assert.deepEqual(p.drafts(), []);
  });
}

test("D6 Cognia retries only the missing version without sending the recovered text", async t => {
  const p = mount(t), { id } = p.store.createMaterial({ title: "Original", body: "Start" });
  const draft = p.store.createDomain("Research"), selected = p.store.createDomain("Report");
  await p.open(id);
  p.write("body", "Draft");
  p.write("domain_id", draft.id);
  p.reload();
  const current = p.store.updateMaterial(id, { title: "Renamed", body: "Start\nElsewhere" });
  const held = Promise.withResolvers<number>(), during = p.store.createDomain("Notes");
  p.versionStatus(held.promise);
  const opening = p.open(id);
  await settle();
  assert.deepEqual([p.read("domain_id"), p.button.disabled], [draft.id, true]);
  p.write("domain_id", during.id);
  await settle();
  await p.back();
  p.reload();
  p.versionStatus(503);
  await p.open(id);
  held.resolve(0);
  await opening;
  assert.equal(p.read("domain_id"), during.id);
  assert.equal(p.read("body"), "Draft");
  assert.equal(p.button.disabled, true);
  assert.equal(p.retries.length, 1);
  p.write("body", "Draft continued");
  p.write("domain_id", selected.id);
  p.versionStatus(403);
  p.retries[0]!();
  await settle();
  assert.equal(p.button.disabled, true);
  assert.equal(p.read("body"), "Draft continued");
  await p.back();
  p.reload();
  await p.open(id);
  assert.deepEqual(p.store.read(id), current);
  assert.deepEqual(p.errors.map(error => (error as { status: number }).status), [503, 403, 403]);
  p.versionStatus(0);
  p.retries.at(-1)!();
  await settle();
  assert.equal(p.button.disabled, false);
  assert.equal(p.writes.length, 0);
  assert.equal(p.read("domain_id"), selected.id);
  await p.save();
  await p.release();
  assert.equal(p.store.read(id).body, "Draft continued\nElsewhere");
  assert.equal(p.store.read(id).domain_id, selected.id);
  assert.equal(p.store.read(id).title, "Renamed");
  assert.deepEqual(p.drafts(), []);
});

test("D6 Cognia returning to the same page after an edit elsewhere preserves both versions", async t => {
  const p = mount(t), { id } = p.store.createMaterial({ title: "Original", body: "Start" });
  const removed = p.store.createDomain("Temp"), active = p.store.createDomain("Archive");
  await p.open(id);
  p.write("body", "Draft");
  p.write("domain_id", removed.id);
  p.leave();
  p.store.deleteDomain(removed.id);
  p.store.updateMaterial(id, { title: "Renamed", body: "Start\nElsewhere", domain_id: active.id });
  await p.open(id);
  assert.equal(p.read("body"), "Draft");
  assert.equal(p.read("domain_id"), active.id, "a missing choice must not silently unfile the material");
  await p.save();
  await p.release();
  assert.equal(p.store.read(id).domain_id, active.id);
  assert.equal(p.store.read(id).body, "Draft\nElsewhere");
  assert.equal(p.store.read(id).title, "Renamed");
  assert.deepEqual(p.drafts(), []);
});

test("D6 Cognia discarding or returning to the starting text drops both draft and comparison basis", async t => {
  const { p, id } = await openOriginal(t);
  p.write("body", "Draft");
  p.write("body", "Start");
  await settle();
  assert.deepEqual(p.drafts(), []);
  p.write("body", "Draft");
  p.store.updateMaterial(id, { title: "Renamed", body: "Start\nElsewhere" });
  await p.save();
  p.write("body", "Draft continued");
  await p.release();
  await p.discard();
  await settle();
  assert.deepEqual(p.drafts(), []);
});

async function merge(t: TestContext, title = "Theirs") {
  const { p, id } = await openOriginal(t);
  p.write("title", "Mine");
  p.write("body", "Sent");
  p.store.updateMaterial(id, { title, body: "Other" });
  await p.save();
  p.leave();
  await p.release();
  const merged = p.store.read(id), receipt = p.toast.find(one => one.undo);
  assert.deepEqual([merged.title, merged.body], ["Mine", "Sent\nOther"]);
  assert.ok(receipt?.undo);
  return { p, merged, undo: receipt.undo, message: receipt.message };
}

test("D6 Cognia undo preserves a rename, an added line and a domain change during the request", async t => {
  const { p, merged, undo } = await merge(t);
  const { id } = merged, title = "Later\r\n新  标题", domain = p.store.createDomain("Shared");
  const release = p.holdWrite();
  undo();
  await settle();
  assert.deepEqual(p.store.read(id), merged);
  p.fixed(id, 1);
  p.store.updateMaterial(id, { title, body: merged.body + "\nAdded later", domain_id: domain.id });
  release();
  await settle();
  const current = p.store.read(id);
  assert.deepEqual([current.title, current.body, current.domain_id], [title, "Sent\nAdded later", domain.id]);
  assert.equal(p.viewed()?.revision, 1);
  undo();
  await settle();
  assert.deepEqual(p.store.read(id), current);
  assert.deepEqual(p.errors, []);
});

test("D6 Cognia undo keeps its action and restores the exact long title", async t => {
  const title = "甲  乙\n" + "長".repeat(3_999);
  const { p, merged, undo, message } = await merge(t, title);
  assert.ok(message.length > 0 && message.length <= 4_000, "the host must accept the undo toast");
  undo();
  await settle();
  const current = p.store.read(merged.id);
  assert.deepEqual([current.title, current.body], [title, "Sent"]);
  assert.deepEqual(p.errors, []);
});

test("D6 Cognia undo leaves another title being typed in the editor intact", async t => {
  const { p, merged, undo } = await merge(t);
  await p.open(merged.id);
  p.write("title", "我的  新标题\nSecond");
  undo();
  await settle();
  assert.equal(p.read("title"), "我的  新标题\nSecond");
  await p.save();
  assert.equal(p.store.read(merged.id).title, "我的  新标题\nSecond");
  assert.equal(p.store.read(merged.id).body, "Sent");
  assert.deepEqual(p.errors, []);
});

for (const locale of ["zh", "en", "ja"]) test("Cognia recheck keeps undo available for long titles and honors later reviews in " + locale, async t => {
  const p = mount(t, locale), source = p.store.createMaterial({ title: "Source", body: "First" });
  const title = "甲  乙\n" + "長".repeat(3_999);
  const draft = p.store.addDraft({ id: "conclusion", title, body: "Conclusion [S1]", domain_id: null, mode: "synthesize",
    saved_id: null, created_at: new Date().toISOString(), references: [{ label: "S1", material_id: source.id,
      revision: 1, title: source.title, path: source.path, body: source.body }] });
  const conclusion = p.store.saveDraft(draft.id);
  p.store.updateMaterial(source.id, { title: source.title, body: "Second" });
  await p.markUnaffected();
  assert.equal(p.rechecks().length, 0);
  const first = p.toast[0]!;
  assert.ok(first.undo && first.message.length > 0 && first.message.length <= 4_000);
  p.store.updateMaterial(source.id, { title: source.title, body: "Third" });
  await p.markUnaffected();
  first.undo();
  await settle();
  assert.equal(p.rechecks().length, 0);
  p.toast[1]!.undo!();
  await settle();
  assert.equal(p.rechecks()[0]?.sources[0]?.current_revision, 3);
  assert.equal(p.rechecks()[0]?.title, title);
  assert.deepEqual(p.store.read(conclusion.id), conclusion);
  assert.deepEqual(p.errors, []);
});
