import assert from "node:assert/strict";
import test from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { DraftStore, formDraft, isDraftChanged, saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { installTextForTest, t as sdkText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPack } from "./fixtures/shipped-language-file.js";

// The SDK's form draft (`formDraft`), on the page drafts the platform keeps: what a submit-only form keeps across a reload.
// A small stand-in for the fields it reads, so the behaviour is pinned without a browser; the page itself is covered in CI.
// The drafts read their words from the page's `globalThis.t`, which the language entry installs before a client runs.
Reflect.set(globalThis, "t", sdkText);

type Listener = (event: { target: unknown; type: string }) => void;
class Field {
  readonly attributes = new Set<string>();
  disabled = false;
  readOnly = false;
  owner: Form | null = null;
  constructor(readonly tagName: string, readonly type: string, readonly name: string, public value = "", public defaultValue = value, public checked = false, public defaultChecked = checked) {}
  toggleAttribute(name: string, yes: boolean): void { if (yes) this.attributes.add(name); else this.attributes.delete(name); }
  dispatchEvent(event: Event): boolean { this.owner?.emit(event.type, this); return true; }
  get kept(): boolean { return this.attributes.has("data-draft-kept"); }
}
/** A form, or the part of the page that stays while the page redraws the form inside it (`inner`). */
class Form {
  readonly listeners = new Map<string, Set<Listener>>();
  heard: string[] = [];
  inner: Form | null = null;
  constructor(readonly fields: Field[] = []) { for (const field of fields) field.owner = this; }
  querySelectorAll(): Field[] { return this.inner ? this.inner.fields : this.fields; }
  querySelector(): Form | null { return this.inner; }
  redraw(form: Form): void { this.inner = form; for (const field of form.fields) field.owner = this; }
  addEventListener(type: string, listener: Listener, options: { signal: AbortSignal }): void {
    const set = this.listeners.get(type) ?? new Set(); set.add(listener); this.listeners.set(type, set);
    options.signal.addEventListener("abort", () => set.delete(listener));
  }
  emit(type: string, target: Field): void { this.heard.push(`${type}:${target.name}`); for (const listener of this.listeners.get(type) ?? []) listener({ target, type }); }
  type(field: Field, value: string): void { field.value = value; this.emit("input", field); }
}
/** The stand-ins have only what the draft reads, so they are handed in as the elements they stand for. */
function element(value: object): HTMLElement;
function element(value: object) { return value; }
const asForm = (form: Form) => element(form);

function drafts(): UiPageDrafts & { saved: Map<string, string>; refuse: boolean } {
  const saved = new Map<string, string>();
  const store = {
    saved, refuse: false,
    async read(key: string) { return saved.get(key) ?? null; },
    async write(key: string, value: string | null) {
      if (store.refuse) throw new Error("Draft refused");
      if (value === null) saved.delete(key); else saved.set(key, value);
    },
    async compareAndSwap(key: string, expected: string | null, value: string | null) {
      if (store.refuse) throw new Error("Draft refused");
      if ((saved.get(key) ?? null) !== expected) return false;
      if (value === null) saved.delete(key); else saved.set(key, value);
      return true;
    },
  };
  return store;
}
const settled = () => new Promise(resolve => setImmediate(resolve));
const noteForm = () => new Form([new Field("INPUT", "text", "title"), new Field("TEXTAREA", "textarea", "body"), new Field("INPUT", "checkbox", "urgent")]);

test("formDraft puts a kept draft back only into fields still as the page drew them, and says so in one line", async (t) => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("apps/workbench/resources/locales/zh.json")] }));
  const storage = drafts(), first = noteForm(), draft = formDraft(new DraftStore(storage), "note:r1", asForm(first));
  first.type(first.fields[0]!, "标题草稿"); first.type(first.fields[1]!, "正文草稿");
  await settled();

  const second = noteForm(), status = { textContent: "", hidden: true };
  const back = formDraft(new DraftStore(storage), "note:r1", asForm(second), { status: element(status) });
  second.fields[0]!.value = "已有的标题"; // changed after the page drew the form, before the draft came back
  assert.equal(await back.restore(), true);
  assert.equal(second.fields[0]!.value, "已有的标题", "what the person already typed is not overwritten");
  assert.equal(second.fields[1]!.value, "正文草稿");
  assert.equal(status.hidden, false);
  assert.equal(back.restoredAt, JSON.parse(storage.saved.get("form-draft:note:r1")!).at);
  assert.match(status.textContent, /^已恢复未保存的内容 · \S.*$/u);
  draft.stop();
});

test("formDraft drops the draft when the form is submitted or cancelled", async () => {
  const storage = drafts(), form = noteForm(), draft = formDraft(new DraftStore(storage), "note:r2", asForm(form));
  form.type(form.fields[0]!, "提交前");
  await settled();
  assert.ok(storage.saved.has("form-draft:note:r2"));
  await draft.clear();
  assert.equal(storage.saved.has("form-draft:note:r2"), false);
  assert.equal(await formDraft(new DraftStore(storage), "note:r2", asForm(noteForm())).restore(), false);
});

test("formDraft takes the kept mark off while the latest save failed, and puts it back when one holds", async () => {
  const storage = drafts(), form = noteForm();
  formDraft(new DraftStore(storage), "note:r3", asForm(form));
  assert.equal(form.fields[0]!.kept, true);
  assert.equal(form.fields[2]!.kept, false, "a check box is not typed text");
  storage.refuse = true;
  form.type(form.fields[0]!, "存不上");
  await settled();
  assert.equal(form.fields[0]!.kept, false);
  storage.refuse = false;
  form.type(form.fields[0]!, "存上了");
  await settled();
  assert.equal(form.fields[0]!.kept, true);
});

test("two forms' drafts do not mix: each key gets back only its own fields", async (t) => {
  t.after(installTextForTest({ locale: "ja", packs: [shippedPack("apps/workbench/resources/locales/ja.json")] }));
  const storage = drafts(), store = new DraftStore(storage);
  const note = noteForm(), focus = new Form([new Field("TEXTAREA", "textarea", "focus")]);
  formDraft(store, "note:r4", asForm(note)); formDraft(store, "focus:r4", asForm(focus));
  note.type(note.fields[1]!, "备注");
  focus.type(focus.fields[0]!, "重点");
  await settled();
  const noteAgain = noteForm(), focusAgain = new Form([new Field("TEXTAREA", "textarea", "focus")]);
  await formDraft(new DraftStore(storage), "note:r4", asForm(noteAgain)).restore();
  await formDraft(new DraftStore(storage), "focus:r4", asForm(focusAgain)).restore();
  assert.equal(noteAgain.fields[1]!.value, "备注");
  assert.equal(focusAgain.fields[0]!.value, "重点");
  assert.deepEqual([...storage.saved.keys()].sort(), ["form-draft:focus:r4", "form-draft:note:r4"]);
});

test("formDraft keeps only typed text: nothing for a form put back as drawn, never a search box, password, check box or read-only field", async () => {
  const fixed = new Field("INPUT", "text", "id", "r5"); fixed.readOnly = true;
  const storage = drafts(), form = new Form([new Field("INPUT", "search", "q"), new Field("INPUT", "password", "secret"), new Field("INPUT", "checkbox", "urgent"), fixed, new Field("INPUT", "text", "name"), new Field("INPUT", "url", "link")]);
  formDraft(new DraftStore(storage), "login", asForm(form));
  form.type(form.fields[0]!, "查询"); form.type(form.fields[1]!, "hunter2"); form.fields[2]!.checked = true; form.emit("input", form.fields[2]!); form.type(fixed, "r6");
  await settled();
  assert.equal(storage.saved.size, 0);
  form.type(form.fields[4]!, "名字"); form.type(form.fields[5]!, "https://example.com");
  await settled();
  assert.deepEqual(Object.keys(JSON.parse(storage.saved.get("form-draft:login")!).fields), ["name", "link"]);
  form.type(form.fields[4]!, ""); form.type(form.fields[5]!, "");
  await settled();
  assert.equal(storage.saved.size, 0, "a form back to how it was drawn has no draft");
});

test("a form the page draws again keeps its draft: fields are found afresh, put back with an input event, and marked again", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), page = new Form(), note = () => new Form([new Field("INPUT", "text", "note")]);
  page.redraw(note());
  const draft = formDraft(new DraftStore(storage), "note:r6", asForm(page), { form: "form" });
  page.redraw(note());
  page.type(page.inner!.fields[0]!, "Check the vendor");
  assert.equal(page.inner!.fields[0]!.kept, true, "a field drawn again is marked when typed in");
  // The page draws what was typed as the new field's default; typing a letter and taking it away still leaves a draft.
  page.redraw(new Form([new Field("INPUT", "text", "note", "Check the vendor")]));
  page.type(page.inner!.fields[0]!, "Check the vendor!");
  page.type(page.inner!.fields[0]!, "Check the vendor");
  await settled();
  assert.ok(storage.saved.has("form-draft:note:r6"));
  draft.stop();

  const again = new Form();
  again.redraw(note());
  const back = formDraft(new DraftStore(storage), "note:r6", asForm(again), { form: "form" });
  assert.equal(back.note, "");
  assert.equal(await back.restore(), true);
  assert.equal(again.inner!.fields[0]!.value, "Check the vendor");
  assert.deepEqual(again.heard, ["input:note"], "the page hears the value come back, as if typed");
  assert.equal(back.restoredAt, JSON.parse(storage.saved.get("form-draft:note:r6")!).at);
  assert.match(back.note, /^Restored unsaved draft · \S.*$/u);
  await back.clear();
  assert.equal(back.note, "");
  assert.equal(storage.saved.has("form-draft:note:r6"), false);
});

test("putting a draft back keeps when it was written, and never overwrites words typed while it was on its way", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), written = "2026-01-01T00:00:00.000Z", note = () => new Form([new Field("INPUT", "text", "note")]);
  storage.saved.set("form-draft:note:r7", JSON.stringify({ at: written, fields: { note: "kept words" } }));
  const page = new Form();
  page.redraw(note());
  assert.equal(await formDraft(new DraftStore(storage), "note:r7", asForm(page), { form: "form" }).restore(), true);
  await settled();
  assert.equal(JSON.parse(storage.saved.get("form-draft:note:r7")!).at, written, "a reload after putting it back still says when it was typed");

  // A page that draws what was typed as the field's default, while the kept draft is still being read.
  const typing = new Form();
  typing.redraw(note());
  const pending = formDraft(new DraftStore(storage), "note:r7", asForm(typing), { form: "form" }).restore();
  typing.type(typing.inner!.fields[0]!, "new words");
  typing.redraw(new Form([new Field("INPUT", "text", "note", "new words")]));
  assert.equal(await pending, false);
  assert.equal(typing.inner!.fields[0]!.value, "new words");
});

test("two views of one page never write over each other unseen: a change of a list is made again on the other's, typed text waits for retry", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  // Two Issues views adding a screenshot each at once: both read nothing, and the later write is redone on the earlier one's list.
  const storage = drafts(), sidebar = new DraftStore(storage), tab = new DraftStore(storage);
  const shot = (name: string) => (items: string[] | null) => [...items ?? [], name];
  const [left, right] = await Promise.all([sidebar.update<string[]>("shots", shot("a.png")), tab.update<string[]>("shots", shot("b.png"))]);
  await Promise.all([left.saved, right.saved]);
  assert.deepEqual(JSON.parse(storage.saved.get("shots")!).sort(), ["a.png", "b.png"], "neither view's screenshot is lost");
  assert.equal(sidebar.state, "ready"); assert.equal(tab.state, "ready");

  // Two forms on one key: the one that wrote first and writes again finds the other's words, and its mark comes off.
  const reasons: unknown[] = [], first = noteForm(), second = noteForm();
  const firstStore = new DraftStore(storage, { changed: (_, reason) => reasons.push(reason) });
  formDraft(firstStore, "note:r8", asForm(first));
  first.type(first.fields[1]!, "first view");
  await settled();
  assert.equal(first.fields[1]!.kept, true);
  assert.equal(await formDraft(new DraftStore(storage), "note:r8", asForm(second)).restore(), true);
  second.type(second.fields[1]!, "second view");
  await settled();
  first.type(first.fields[1]!, "first view, again");
  await settled();
  assert.equal(first.fields[1]!.kept, false, "a reload would lose these words, so the platform asks first");
  assert.equal((reasons.at(-1) as Error).message, sdkText.text("common.form-draft.changed-elsewhere"));
  first.type(first.fields[1]!, "first view, typed on");
  await settled();
  assert.equal(JSON.parse(storage.saved.get("form-draft:note:r8")!).fields.body, "second view", "typing on does not write over the other view");
  assert.equal(first.fields[1]!.kept, false);
  // Only the person's retry writes this view's words over the other's.
  await firstStore.retry();
  await settled();
  assert.equal(JSON.parse(storage.saved.get("form-draft:note:r8")!).fields.body, "first view, typed on");
  assert.equal(first.fields[1]!.kept, true);
  assert.equal(reasons.at(-1), undefined);
});

test("a change made again on another view's value stops after three tries in a row and counts as not saved", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  let tries = 0;
  const storage = drafts();
  storage.compareAndSwap = async () => { tries += 1; storage.saved.set("shots", JSON.stringify([`other ${tries}`])); return false; };
  const states: string[] = [], store = new DraftStore(storage, { changed: state => states.push(state) });
  const entry = await store.update<string[]>("shots", items => [...items ?? [], "mine.png"]);
  await assert.rejects(entry.saved!, { message: sdkText.text("common.form-draft.changed-elsewhere") });
  assert.equal(tries, 4, "the first write and three redos");
  assert.equal(store.state, "failed");
  assert.deepEqual(entry.value, ["other 3", "mine.png"], "the last redo was made on what the other view wrote");
});

test("a draft left out when putting one back is not written over unseen, and taking a draft away leaves another view's", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts();
  const key = "form-draft:note:r9";
  const remote = JSON.stringify({ at: "2026-01-01T00:00:00.000Z", fields: { title: "kept title", body: "kept body" } });
  storage.saved.set(key, remote);
  const afterClear = new DraftStore(storage);
  await afterClear.clear(key);
  for (const current of [new DraftStore(storage), afterClear]) {
    const form = noteForm(), draft = formDraft(current, "note:r9", asForm(form));
    const restoring = draft.restore();
    form.fields[0]!.value = "typed title"; // changed after the page drew the form, so the kept title is left out
    assert.equal(await restoring, true);
    await settled();
    assert.equal(form.fields[0]!.value, "typed title");
    assert.equal(form.fields[1]!.value, "kept body");
    assert.equal(storage.saved.get(key), remote);
    assert.equal(form.fields[0]!.kept, false);
  }

  const other = noteForm(), store = new DraftStore(storage), mine = formDraft(store, "note:r10", asForm(other), { original: { title: "", body: "" } });
  assert.equal(await mine.restore(), false);
  other.type(other.fields[1]!, "this view");
  await settled();
  storage.saved.set("form-draft:note:r10", JSON.stringify({ at: "2026-01-01T00:00:00.000Z", original: { body: "before\r\nediting" }, fields: { body: "another view" } }));
  await mine.clear();
  assert.equal(JSON.parse(storage.saved.get("form-draft:note:r10")!).fields.body, "another view", "clearing this view's draft leaves the other view's words");
  assert.equal(store.state, "ready", "nothing of this view's was lost");

  mine.stop();
  const reopened = noteForm();
  reopened.fields[0]!.value = "new title";
  reopened.fields[1]!.value = "new body";
  const draftAgain = formDraft(store, "note:r10", asForm(reopened), { original: { title: "new title", body: "new body" } });
  assert.equal(await draftAgain.restore(), true);
  assert.equal(reopened.fields[1]!.value, "another view");
  assert.equal(reopened.fields[0]!.value, "new title");
  assert.deepEqual(draftAgain.restoredOriginal, { body: "before\r\nediting" });
  reopened.type(reopened.fields[1]!, "another view, continued");
  await settled();
  const continued = JSON.parse(storage.saved.get("form-draft:note:r10")!);
  assert.deepEqual(continued.fields, { body: "another view, continued" });
  assert.deepEqual(continued.original, { body: "before\r\nediting" });
  await draftAgain.clear();
  assert.equal(storage.saved.has("form-draft:note:r10"), false);
});

test("retrying an interrupted clear removes only the original draft and reopening waits for that result", async () => {
  const storage = drafts(), store = new DraftStore(storage);
  for (const newer of [false, true]) {
    const key = newer ? "changed" : "unchanged";
    await store.write(key, "original");
    storage.refuse = true;
    await assert.rejects(store.clear(key), /Draft refused/);
    storage.refuse = false;
    if (newer) await storage.write(key, JSON.stringify("in another window"));
    const retry = store.retry(), opening = store.read<string>(key);
    await retry;
    const expected = newer ? "in another window" : null;
    assert.equal(storage.saved.get(key), expected ? JSON.stringify(expected) : undefined);
    assert.equal((await opening).value, expected);
    assert.equal(store.unsaved, false);
  }
});

test("a late retry cannot turn a later discard into permission to delete another view’s draft", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), store = new DraftStore(storage);
  await storage.write("k", JSON.stringify("another view"));
  await assert.rejects(store.write("k", "my draft"), isDraftChanged);
  const read = storage.read, answer = Promise.withResolvers<string | null>();
  storage.read = () => answer.promise;
  const retry = store.retry();
  await store.clear("k");
  answer.resolve(await read("k"));
  await retry;
  assert.equal(storage.saved.get("k"), JSON.stringify("another view"));
  assert.equal(store.entry("k").value, null);
  assert.equal((await store.read("k")).value, "another view");
});

test("a late reopen does not replace a newer edit or its failure", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), store = new DraftStore(storage);
  await storage.write("k", JSON.stringify("another view"));
  await store.clear("k");
  const answer = Promise.withResolvers<string | null>();
  storage.read = () => answer.promise;
  const opening = store.read("k");
  await assert.rejects(store.write("k", "new draft"), isDraftChanged);
  answer.reject(new Error("lost read"));
  await assert.rejects(opening, /lost read/);
  assert.equal(store.entry("k").value, "new draft");
  assert.equal(store.unsaved, true);
  assert.equal(storage.saved.get("k"), JSON.stringify("another view"));
});

test("DraftStore: two changes of one key at once each build on the one before, and a write made while the key is read wins", async () => {
  const storage = drafts(), store = new DraftStore(storage);
  const add = (name: string) => (items: string[] | null) => [...items ?? [], name];
  const [first, second] = await Promise.all([store.update<string[]>("shots", add("a.png")), store.update<string[]>("shots", add("b.png"))]);
  await Promise.all([first.saved, second.saved]);
  assert.deepEqual(JSON.parse(storage.saved.get("shots")!), ["a.png", "b.png"], "the second change was made on the first one's list");

  let answer: (raw: string | null) => void = () => {};
  storage.saved.set("slow", JSON.stringify("theirs"));
  storage.read = () => new Promise(resolve => { answer = resolve; });
  const reading = store.read<string>("slow");
  store.edit("slow", "typed while reading");
  answer(JSON.stringify("theirs"));
  assert.equal((await reading).value, "typed while reading", "what was typed is not replaced by what the read brought back");
});

test("DraftStore: a read that failed is tried again by retry and never counts as unsaved; a failed write keeps its value for retry", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  let reason: unknown;
  const storage = drafts(), read = storage.read, store = new DraftStore(storage, { changed: (_, why) => { reason = why; } });
  storage.saved.set("k", JSON.stringify("kept"));
  const refusal = Object.assign(new Error(sdkText.text("common.error.forbidden")), { callId: "draft-read-123", recovery: "retry" });
  storage.read = async () => { throw refusal; };
  await assert.rejects(store.read("k"), (error) => error === refusal);
  assert.equal(reason, refusal);
  assert.equal(reason.callId, "draft-read-123");
  assert.equal(reason.recovery, "retry");
  assert.equal(store.state, "failed");
  assert.equal(store.unsaved, false, "a failed read loses nothing, so leaving is not held up");
  storage.read = read;
  await store.retry();
  assert.equal(store.state, "ready");
  assert.equal((await store.read<string>("k")).value, "kept");

  storage.refuse = true;
  await assert.rejects(store.write("k", "not saved"), /Draft refused/);
  assert.equal(store.entry<string>("k").value, "not saved", "a plain write keeps its value, for retry");
  assert.equal(store.state, "failed");
  assert.equal(store.unsaved, true);
  storage.refuse = false;
  await store.retry();
  assert.equal(JSON.parse(storage.saved.get("k")!), "not saved");
  assert.equal(store.unsaved, false);
});

test("DraftStore: update can undo a change that was not saved, unless a later edit replaced it, and the next write builds on what is kept", async () => {
  const storage = drafts(), store = new DraftStore(storage);
  const add = (name: string) => (items: string[] | null) => [...items ?? [], name];
  await (await store.update<string[]>("shots", add("a.png"))).saved;
  storage.refuse = true;
  const failed = await store.update<string[]>("shots", add("b.png"), { undoOnFailure: true });
  await assert.rejects(failed.saved!, /Draft refused/);
  assert.deepEqual(failed.value, ["a.png"], "what was not saved is not shown as kept");
  storage.refuse = false;
  await (await store.update<string[]>("shots", add("c.png"))).saved;
  assert.deepEqual(JSON.parse(storage.saved.get("shots")!), ["a.png", "c.png"], "the next write is made over what the key holds");

  storage.refuse = true;
  const replaced = await store.update<string[]>("shots", add("d.png"), { undoOnFailure: true });
  store.edit("shots", ["typed after"]);
  await settled();
  assert.deepEqual(replaced.value, ["typed after"], "a later edit is never undone");
});

test("DraftStore: typing while the kept draft is still being read builds on what the read finds: saved, no change elsewhere", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), read = storage.read.bind(storage);
  storage.saved.set("k", JSON.stringify("kept"));
  let answer: () => void = () => {};
  storage.read = key => new Promise(resolve => { answer = () => resolve(read(key)); });
  const store = new DraftStore(storage), reading = store.read<string>("k");
  const first = store.write("k", "t"), second = store.write("k", "ty"), third = store.write("k", "typ");
  answer();
  await Promise.all([reading, first, second, third]);
  assert.equal(JSON.parse(storage.saved.get("k")!), "typ", "every keystroke made while the read was on its way is saved, in order");
  assert.equal(store.state, "ready");
  assert.equal(store.unsaved, false);
  storage.read = read;
  await store.write("k", "typed on");
  assert.equal(JSON.parse(storage.saved.get("k")!), "typed on");

  // P1-15: a failed read never showed remote content to this window, so writing over a non-empty remote draft throws DraftChanged
  // instead of silently overwriting it; explicit retry overwrites, empty remote writes succeed, and clear({ force: true }) removes stale drafts.
  const again = new DraftStore(storage);
  storage.read = async () => { throw new Error("Draft unreadable"); };
  await assert.rejects(again.read("k"), /Draft unreadable/);
  storage.read = read;
  await assert.rejects(again.write("k", "after a failed read"), (error: unknown) => {
    assert.equal(isDraftChanged(error), true);
    assert.equal((error as { code?: unknown }).code, "draft.changed");
    return true;
  });
  assert.equal(JSON.parse(storage.saved.get("k")!), "typed on", "non-empty remote draft is preserved after a failed read");
  assert.equal(again.state, "failed");
  assert.equal(again.unsaved, true);
  // A non-forced clear also leaves another window's draft intact.
  await again.clear("k");
  assert.equal(JSON.parse(storage.saved.get("k")!), "typed on");
  // An explicit post-submit force clear removes the stale draft even when bases is STALE or unread.
  await again.clear("k", { force: true });
  assert.equal(storage.saved.has("k"), false);
  assert.equal(again.state, "ready");
  // Writing after a failed read onto an empty remote key succeeds cleanly, and retry overwrites when chosen.
  const freshStore = new DraftStore(storage);
  storage.read = async () => { throw new Error("Draft unreadable"); };
  await assert.rejects(freshStore.read("empty"), /Draft unreadable/);
  await assert.rejects(freshStore.read("occupied"), /Draft unreadable/);
  storage.read = read;
  storage.saved.set("occupied", JSON.stringify("other window"));
  await freshStore.write("empty", "written after failed read");
  assert.equal(JSON.parse(storage.saved.get("empty")!), "written after failed read");
  await assert.rejects(freshStore.write("occupied", "mine after failed read"), (error: unknown) => isDraftChanged(error));
  assert.equal(JSON.parse(storage.saved.get("occupied")!), "other window");
  await freshStore.retry();
  assert.equal(JSON.parse(storage.saved.get("occupied")!), "mine after failed read");
  assert.equal(freshStore.state, "ready");
  assert.equal(isDraftChanged(new Error("other")), false);
});

test("DraftStore: two stores on one key, each changing it twice in a row, keep all four changes", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), sidebar = new DraftStore(storage), tab = new DraftStore(storage);
  const add = (name: string) => (items: string[] | null) => [...items ?? [], name];
  const entries = await Promise.all([
    sidebar.update<string[]>("shots", add("a1")), sidebar.update<string[]>("shots", add("a2")),
    tab.update<string[]>("shots", add("b1")), tab.update<string[]>("shots", add("b2")),
  ]);
  await Promise.all(entries.map(entry => entry.saved));
  assert.deepEqual(JSON.parse(storage.saved.get("shots")!).sort(), ["a1", "a2", "b1", "b2"]);
  assert.equal(sidebar.state, "ready"); assert.equal(tab.state, "ready");
});

test("DraftStore: a store that never asked for a key takes it to hold nothing, so it does not write over another store's value; its retry does", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), sidebar = new DraftStore(storage), tab = new DraftStore(storage);
  await sidebar.write("k", "sidebar");
  await assert.rejects(tab.write("k", "tab"), { message: sdkText.text("common.form-draft.changed-elsewhere") });
  assert.equal(JSON.parse(storage.saved.get("k")!), "sidebar");
  assert.equal(tab.state, "failed");
  assert.equal(tab.unsaved, true);
  await tab.retry();
  assert.equal(JSON.parse(storage.saved.get("k")!), "tab");
  assert.equal(tab.state, "ready");
});

test("DraftStore: a write built on an earlier one that failed gives that failure's reason, not a change elsewhere", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), swap = storage.compareAndSwap.bind(storage);
  let reason: unknown, calls = 0;
  const refusal = Object.assign(new Error(sdkText.text("common.error.forbidden")), { callId: "draft-write-123", recovery: "retry_save" });
  storage.compareAndSwap = async (key, expected, value) => {
    calls += 1;
    if (calls === 1) { await settled(); throw refusal; }
    return swap(key, expected, value);
  };
  const store = new DraftStore(storage, { changed: (_state, why) => { reason = why; } });
  const first = store.write("k", "one"), second = store.write("k", "one two"), third = store.write("k", "one two three");
  await assert.rejects(first, (error: unknown) => error === refusal);
  await assert.rejects(second, (error: unknown) => error === refusal, "the key never changed elsewhere: the write it built on was not made");
  await assert.rejects(third, (error: unknown) => error === refusal, "nor for a write built on that one");
  assert.equal(reason, refusal);
  assert.equal(reason.callId, "draft-write-123");
  assert.equal(reason.recovery, "retry_save");
  assert.equal(storage.saved.has("k"), false);
  await store.write("k", "typed on");
  assert.equal(JSON.parse(storage.saved.get("k")!), "typed on", "the next keystroke builds on what the key holds, not on what was not made");
  assert.equal(store.state, "ready");
});

test("page drafts without the page's words (outside Workbench) give the key instead of throwing", async () => {
  const storage = drafts(), sidebar = new DraftStore(storage), tab = new DraftStore(storage);
  Reflect.deleteProperty(globalThis, "t");
  try {
    await sidebar.write("k", "sidebar");
    await assert.rejects(tab.write("k", "tab"), /^Error: common\.form-draft\.changed-elsewhere$/);
  } finally { Reflect.set(globalThis, "t", sdkText); }
});

test("formDraft for a record opened again keeps the first baseline, even drawn with the kept words as its default, until clear", async () => {
  // Risk: leaving a risk and opening it again in the same page draws the note typed so far as the field's default.
  const storage = drafts(), store = new DraftStore(storage), note = (value = "") => new Form([new Field("TEXTAREA", "textarea", "note", value)]);
  const first = note();
  const left = formDraft(store, "note:r11", asForm(first));
  first.type(first.fields[0]!, "half a note");
  await settled();
  left.stop();
  const again = note("half a note"), back = formDraft(store, "note:r11", asForm(again));
  again.type(again.fields[0]!, "half a note!");
  again.type(again.fields[0]!, "half a note");
  await settled();
  assert.equal(JSON.parse(storage.saved.get("form-draft:note:r11")!).fields.note, "half a note", "the words typed earlier are still the draft");
  await back.clear();
  assert.equal(storage.saved.has("form-draft:note:r11"), false);
  // After clear the next formDraft takes what the page draws then as the baseline.
  const fresh = note("drawn by the page");
  formDraft(store, "note:r11", asForm(fresh));
  fresh.type(fresh.fields[0]!, "drawn by the page");
  await settled();
  assert.equal(storage.saved.has("form-draft:note:r11"), false, "a form as the page drew it has no draft");
});

test("formDraft never rejects: an unreadable draft or one of another shape gives nothing back, a failed clear goes on", async () => {
  const storage = drafts(), read = storage.read;
  storage.read = async () => { throw new Error("Draft unreadable"); };
  const store = new DraftStore(storage), form = noteForm(), draft = formDraft(store, "note:r12", asForm(form));
  assert.equal(await draft.restore(), false);
  assert.equal(store.state, "failed");
  assert.equal(store.unsaved, false);
  storage.read = read;
  for (const raw of ["[1,2]", JSON.stringify({ at: 1, fields: {} }), JSON.stringify({ at: "x", fields: ["a"] }), "not json"]) {
    storage.saved.set("form-draft:note:r13", raw);
    assert.equal(await formDraft(new DraftStore(storage), "note:r13", asForm(noteForm())).restore(), false, raw);
  }
  form.type(form.fields[1]!, "words");
  await settled();
  storage.refuse = true;
  await draft.clear();
  assert.equal(draft.restoredAt, null);
  assert.equal(store.unsaved, true, "the draft that could not be taken away still shows as not saved");
});

test("page drafts with no `t`, or a `t` without `text`, still redo an update and put a draft back, with the key for the words", async () => {
  for (const page of [undefined, {}]) {
    if (page === undefined) Reflect.deleteProperty(globalThis, "t"); else Reflect.set(globalThis, "t", page);
    try {
      const storage = drafts(), sidebar = new DraftStore(storage), tab = new DraftStore(storage);
      const add = (name: string) => (items: string[] | null) => [...items ?? [], name];
      await sidebar.write("shots", ["a"]);
      await tab.read("shots");
      await sidebar.write("shots", ["a", "b"]);
      await (await tab.update<string[]>("shots", add("c"))).saved;
      assert.deepEqual(JSON.parse(storage.saved.get("shots")!), ["a", "b", "c"], "the change is redone on what the other view wrote");

      const first = noteForm();
      formDraft(new DraftStore(storage), "note:r14", asForm(first));
      first.type(first.fields[1]!, "words kept");
      await settled();
      const status = { textContent: "", hidden: true }, again = noteForm();
      assert.equal(await formDraft(new DraftStore(storage), "note:r14", asForm(again), { status: element(status) }).restore(), true);
      assert.equal(again.fields[1]!.value, "words kept");
      assert.equal(status.textContent, "common.form-draft.restored");
    } finally { Reflect.set(globalThis, "t", sdkText); }
  }
});

test("DraftStore: while the read of a key hangs, writes wait unsent and show as saving and not yet saved", async () => {
  const storage = drafts(), sent: string[] = [], swap = storage.compareAndSwap.bind(storage);
  storage.compareAndSwap = async (key, expected, value) => { sent.push(String(value)); return swap(key, expected, value); };
  storage.read = () => new Promise<string | null>(() => {});
  const store = new DraftStore(storage);
  void store.read("k").catch(() => {});
  store.edit("k", "t"); store.edit("k", "ty");
  await settled();
  assert.deepEqual(sent, [], "nothing is handed over before the read answers");
  assert.equal(store.state, "saving");
  assert.equal(store.unsaved, true, "a reload now would lose the typing");
  assert.equal(store.entry<string>("k").value, "ty");
});

test("DraftStore: a key whose base is unknown is still handed over as a swap, which never writes over another view's text", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), swap = storage.compareAndSwap.bind(storage), swaps: Array<[string | null, string | null]> = [];
  storage.compareAndSwap = async (key, expected, value) => { swaps.push([expected, value]); return swap(key, expected, value); };
  const sidebar = new DraftStore(storage), tab = new DraftStore(storage);
  await sidebar.write("k", "a");
  await tab.read("k");
  await tab.write("k", "b");
  await sidebar.write("k", null); // not made: the key changed elsewhere, so the sidebar no longer knows what it holds
  assert.equal(JSON.parse(storage.saved.get("k")!), "b");

  swaps.length = 0;
  await assert.rejects(sidebar.write("k", "c"), { message: sdkText.text("common.form-draft.changed-elsewhere") });
  assert.deepEqual(swaps, [[JSON.stringify("c"), JSON.stringify("c")]], "handed over, as a swap that holds only over this very text");
  assert.equal(JSON.parse(storage.saved.get("k")!), "b", "the other view's text stays");

  // Unknown again, and the key already holds this very text: the swap holds.
  await sidebar.write("k", null);
  await tab.write("k", "d");
  swaps.length = 0;
  await sidebar.write("k", "d");
  assert.equal(swaps.length, 1);
  assert.equal(JSON.parse(storage.saved.get("k")!), "d");
  assert.equal(sidebar.state, "ready");
});

// Decision 93: a page that saves its own fields after a pause marks them kept, so before a reload it saves at once and the page waits for it.
test("saveOnDraftFlush saves at once when the platform flushes, hands that save to waitUntil settled either way, and stops with its signal", async () => {
  const page = new EventTarget(), stop = new AbortController();
  let saves = 0, outcome: "ok" | "fail" | "none" = "ok";
  saveOnDraftFlush(page, () => {
    saves += 1;
    return outcome === "none" ? null : outcome === "ok" ? Promise.resolve("saved") : Promise.reject(new Error("refused"));
  }, stop.signal);
  const flush = (quitting = false) => {
    const handed: Promise<unknown>[] = [];
    page.dispatchEvent(new CustomEvent("molis-work:draft-flush", { detail: { quitting, waitUntil: (promise: Promise<unknown>) => { handed.push(promise); } } }));
    return handed;
  };
  const saved = flush();
  assert.equal(saves, 1, "saved during the dispatch, not after a pause");
  assert.equal(saved.length, 1);
  assert.equal(await saved[0], undefined);
  outcome = "fail";
  const failed = flush();
  assert.equal(failed.length, 1);
  assert.equal(await failed[0], undefined, "a failed save is not an error of the flush: its fields' mark shows it");
  await assert.rejects(flush(true)[0]!, /refused/);
  outcome = "none";
  assert.equal(flush().length, 0, "nothing to save hands nothing");
  outcome = "fail";
  page.dispatchEvent(new CustomEvent("molis-work:draft-flush", { detail: null }));
  assert.equal(saves, 5, "a flush with no waitUntil still saves");
  stop.abort();
  assert.equal(flush().length, 0);
  assert.equal(saves, 5, "the page's lifetime ended: no more saves");
});

test("DraftStore.#put ABA race: a late failure of write #1 ('A') after write #2 ('B') and write #3 ('A') does not corrupt write #3's base", async () => {
  let call = 0;
  let releaseFirst!: () => void;
  const firstPending = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const saved = new Map<string, string>();
  const swapCalls: Array<{ expected: string | null; value: string | null }> = [];
  const storage: UiPageDrafts = {
    async read(key) { return saved.get(key) ?? null; },
    async write(key, value) { if (value === null) saved.delete(key); else saved.set(key, value); },
    async compareAndSwap(key, expected, value) {
      swapCalls.push({ expected, value });
      call += 1;
      if (call === 1) {
        // Write #1 ("A") stalls, then fails with a transient error AFTER writes #2 and #3 have been queued.
        await firstPending;
        throw new Error("transient write #1 failure");
      }
      // Writes #2, #3, #4 succeed cleanly on the storage backend.
      if (value === null) saved.delete(key); else saved.set(key, value);
      return true;
    },
  };

  const store = new DraftStore(storage);
  const w1 = store.write("k", "A");
  const w2 = store.write("k", "B");
  const w3 = store.write("k", "A");

  // Wait for w2 and w3 to complete first while w1 is still pending, then let w1 fail late!
  await Promise.all([w2, w3]);
  releaseFirst();
  await assert.rejects(w1, /transient write #1 failure/);

  // Because w1 used token #1 while #latest holds token #3, w1's late failure MUST NOT roll `bases` back to `null`!
  // Write #4 ("C") must therefore expect `"A"` (from w3), not `null`.
  await store.write("k", "C");
  assert.equal(swapCalls.at(-1)?.expected, JSON.stringify("A"), "bases was not rolled back by stale ABA write #1");
  assert.equal(saved.get("k"), JSON.stringify("C"));
});

test("formDraft keeps same-name text controls separately and follows stable ids across redraws", async () => {
  const storage = drafts();
  const member = (id = "") => Object.assign(new Field("INPUT", "text", "member"), { id });
  const first = new Form([member(), member(), member("a"), member("b")]);
  const draft = formDraft(new DraftStore(storage), "members", asForm(first));
  const people = ["赵一", "周二", "A", "B"];
  first.fields.forEach((field, i) => first.type(field, people[i]!));
  await settled();
  draft.stop();
  const again = new Form([member("b"), member(), member("a"), member()]);
  const back = formDraft(new DraftStore(storage), "members", asForm(again));
  assert.equal(await back.restore(), true);
  assert.deepEqual(again.fields.map(field => field.value), ["B", "赵一", "A", "周二"]);
  back.stop();
});

test("a failed read of the same key cannot turn a failed write into a saved draft", async () => {
  const storage = drafts(), read = storage.read, store = new DraftStore(storage);
  storage.refuse = true;
  await assert.rejects(store.write("note", "  未完成\n正文  "), /Draft refused/);
  storage.read = async () => { throw new Error("read unavailable"); };
  await assert.rejects(store.read("note"), /read unavailable/);
  assert.equal(store.unsaved, true);
  storage.read = read;
  storage.refuse = false;
  await store.retry();
  assert.equal(storage.saved.get("note"), JSON.stringify("  未完成\n正文  "));
  assert.equal(store.unsaved, false);
  assert.equal(store.state, "ready");
});

test("a retry that is still reading cannot overwrite another window with a later edit", async t => {
  t.after(installTextForTest({ locale: "ja", packs: [shippedPack("apps/workbench/resources/locales/ja.json")] }));
  const storage = drafts(), store = new DraftStore(storage), read = storage.read;
  storage.saved.set("note", JSON.stringify("other window"));
  const conflict = { message: sdkText.text("common.form-draft.changed-elsewhere") };
  await assert.rejects(store.write("note", "first edit"), conflict);
  const held = Promise.withResolvers<string | null>();
  storage.read = () => held.promise;
  const retry = store.retry();
  await assert.rejects(store.write("note", "new edit"), conflict);
  held.resolve(storage.saved.get("note")!);
  await retry;
  assert.equal(storage.saved.get("note"), JSON.stringify("other window"));
  assert.equal(store.entry("note").value, "new edit");
  assert.equal(store.unsaved, true);
  storage.read = read;
  await store.retry();
  assert.equal(storage.saved.get("note"), JSON.stringify("new edit"));
});

test("an earlier list update must not restore the old selection over a newer edit during a conflict", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("apps/workbench/resources/locales/zh.json")] }));
  const storage = drafts(), store = new DraftStore(storage);
  await store.read("shots");
  storage.saved.set("shots", JSON.stringify(["another.png"]));
  const start = Promise.withResolvers<void>(), held = Promise.withResolvers<string | null>();
  storage.read = () => { start.resolve(); return held.promise; };
  const entry = await store.update<string[]>("shots", items => [...items ?? [], "old.png"], { undoOnFailure: true });
  const writing = entry.saved!;
  await start.promise;
  const conflict = { message: sdkText.text("common.form-draft.changed-elsewhere") };
  await assert.rejects(store.write("shots", ["latest.png"]), conflict);
  held.resolve(storage.saved.get("shots")!);
  await assert.rejects(writing, conflict);
  assert.deepEqual(entry.value, ["latest.png"]);
  assert.equal(storage.saved.get("shots"), JSON.stringify(["another.png"]));
  assert.equal(store.unsaved, true);
});

test("retry after a storage error must report a new conflict before replacing the other window's draft", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), store = new DraftStore(storage);
  await store.write("note", "original");
  storage.refuse = true;
  await assert.rejects(store.write("note", "my change"), /Draft refused/);
  storage.refuse = false;
  storage.saved.set("note", JSON.stringify("new in another window"));
  await assert.rejects(store.retry(), { message: sdkText.text("common.form-draft.changed-elsewhere") });
  assert.equal(storage.saved.get("note"), JSON.stringify("new in another window"));
  assert.equal(store.unsaved, true);
  await store.retry();
  assert.equal(storage.saved.get("note"), JSON.stringify("my change"));
  assert.equal(store.state, "ready");
});

test("an update undone on failure leaves no edit for retry to write over someone else's work", async () => {
  const storage = drafts(), store = new DraftStore(storage);
  await store.write("shots", ["first.png"]);
  storage.refuse = true;
  const update = await store.update<string[]>("shots", items => [...items ?? [], "second.png"], { undoOnFailure: true });
  await assert.rejects(update.saved!, /Draft refused/);
  storage.refuse = false;
  storage.saved.set("shots", JSON.stringify(["other.png"]));
  await store.retry();
  assert.deepEqual(update.value, ["first.png"]);
  assert.equal(storage.saved.get("shots"), JSON.stringify(["other.png"]));
  assert.equal(store.unsaved, false);
});

test("retry resolves only the draft conflict that the person was shown", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("apps/workbench/resources/locales/zh.json")] }));
  const storage = drafts();
  let shown: unknown;
  const store = new DraftStore(storage, { changed: (_state, reason) => { shown = reason; } });
  for (const key of ["first", "second"]) {
    storage.saved.set(key, JSON.stringify("another window"));
    await assert.rejects(store.write(key, "my change"), isDraftChanged);
  }
  const first = shown;
  await assert.rejects(store.retry(), error => error === shown && shown !== first);
  assert.equal(storage.saved.get("first"), JSON.stringify("my change"));
  assert.equal(storage.saved.get("second"), JSON.stringify("another window"));
  assert.equal(store.unsaved, true);
  await assert.rejects(store.retry(first), error => error === shown);
  assert.equal(storage.saved.get("second"), JSON.stringify("another window"));
  await store.retry();
  assert.equal(storage.saved.get("second"), JSON.stringify("my change"));
  assert.equal(store.unsaved, false);
});

test("undoing a second failed change leaves the first unsaved draft available for retry", async () => {
  const storage = drafts(), store = new DraftStore(storage);
  await store.read("shots");
  storage.refuse = true;
  await assert.rejects(store.write("shots", ["first.png"]), /Draft refused/);
  const update = await store.update<string[]>("shots", items => [...items ?? [], "second.png"], { undoOnFailure: true });
  await assert.rejects(update.saved!, /Draft refused/);
  assert.deepEqual(update.value, ["first.png"]);
  assert.deepEqual([store.state, store.unsaved], ["failed", true]);
  storage.refuse = false;
  await store.retry();
  assert.equal(storage.saved.get("shots"), JSON.stringify(["first.png"]));
  assert.deepEqual([store.state, store.unsaved], ["ready", false]);
});

test("an update cannot consume an earlier unsaved edit by redoing only its own change on another window", async t => {
  t.after(installTextForTest({ locale: "zh", packs: [shippedPack("apps/workbench/resources/locales/zh.json")] }));
  const storage = drafts(), store = new DraftStore(storage);
  await store.read("shots");
  storage.refuse = true;
  await assert.rejects(store.write("shots", ["first.png"]), /Draft refused/);
  storage.refuse = false;
  storage.saved.set("shots", JSON.stringify(["other.png"]));
  const update = await store.update<string[]>("shots", items => [...items ?? [], "second.png"], { undoOnFailure: true });
  await assert.rejects(update.saved!, isDraftChanged);
  assert.deepEqual(update.value, ["first.png"]);
  await assert.rejects(store.retry(), isDraftChanged);
  assert.equal(storage.saved.get("shots"), JSON.stringify(["other.png"]));
  assert.deepEqual([store.state, store.unsaved], ["failed", true]);
  await store.retry();
  assert.equal(storage.saved.get("shots"), JSON.stringify(["first.png"]));
  assert.deepEqual([store.state, store.unsaved], ["ready", false]);
});

test("P1-15 DraftStore: two rapid edits after failed read preserve cross-window draft and allow post-submit clear({ force: true })", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts();
  await storage.write("k", JSON.stringify("from-B"));

  let failFirstRead = true;
  let releaseBring!: () => void;
  const bringHold = new Promise<void>(resolve => { releaseBring = resolve; });
  const baseRead = storage.read.bind(storage);
  let reads = 0;
  storage.read = async key => {
    reads += 1;
    if (failFirstRead) {
      failFirstRead = false;
      throw new Error("initial read offline");
    }
    if (reads === 2) await bringHold;
    return baseRead(key);
  };

  const store = new DraftStore(storage);
  await assert.rejects(store.read("k"), /initial read offline/);

  // Two rapid edits while #bring is still in flight: both must refuse to overwrite "from-B".
  store.edit("k", "a");
  const first = store.entry<string>("k").saved!;
  store.edit("k", "ab");
  const second = store.entry<string>("k").saved!;
  releaseBring();
  await assert.rejects(first, (err: unknown) => isDraftChanged(err));
  await assert.rejects(second, (err: unknown) => isDraftChanged(err));
  assert.equal(storage.saved.get("k"), JSON.stringify("from-B"), "remote draft preserved across rapid edits");

  // Post-submit clear({ force: true }) must still read the current remote value and clear it.
  await store.clear("k", { force: true });
  assert.equal(storage.saved.has("k"), false, "force clear removed remote draft after rapid edits");

  // Also verify clear({ force: true }) clears after an ordinary DraftChanged conflict.
  const winA = new DraftStore(storage), winB = new DraftStore(storage);
  await winA.write("k2", "v1");
  await winB.read("k2");
  await winB.write("k2", "v2-from-B");
  await assert.rejects(winA.write("k2", "v2-from-A"), (err: unknown) => isDraftChanged(err));
  assert.equal(storage.saved.get("k2"), JSON.stringify("v2-from-B"));
  await winA.clear("k2", { force: true });
  assert.equal(storage.saved.has("k2"), false, "force clear removed remote draft after ordinary DraftChanged");
});

test("P2-10 DraftStore.read re-reads from storage when an in-flight clear() fails instead of resolving null", async () => {
  const storage = drafts();
  const baseSwap = storage.compareAndSwap.bind(storage);
  const baseRead = storage.read.bind(storage);
  const clearGate = Promise.withResolvers<void>();
  let failClear = false;
  let failRead = false;
  storage.compareAndSwap = async (key, expected, value) => {
    if (value === null && failClear) {
      await clearGate.promise;
      throw new Error("clear failed");
    }
    return baseSwap(key, expected, value);
  };
  storage.read = async key => {
    if (failRead) throw new Error("storage still unreachable");
    return baseRead(key);
  };

  // Case 1: clear() fails transiently while read() is waiting; re-read recovers the draft still on disk.
  const store = new DraftStore(storage);
  await store.read("k1");
  await store.write("k1", "kept-on-disk");
  failClear = true;
  const clearing = store.clear("k1");
  const reopened = store.read<string>("k1");
  clearGate.resolve();
  await assert.rejects(clearing, /clear failed/);
  const entry = await reopened;
  assert.equal(entry.value, "kept-on-disk", "reopening after failed clear must recover the draft remaining in storage");
  assert.equal(store.state, "ready");

  // Case 2: both clear() and the follow-up read() fail; read() rejects rather than returning value: null.
  const gate2 = Promise.withResolvers<void>();
  storage.compareAndSwap = async (key, expected, value) => {
    if (value === null) {
      await gate2.promise;
      throw new Error("offline clear");
    }
    return baseSwap(key, expected, value);
  };
  const store2 = new DraftStore(storage);
  await store2.write("k2", "still-on-disk");
  const clearing2 = store2.clear("k2");
  const reopened2 = store2.read<string>("k2");
  failRead = true;
  gate2.resolve();
  await assert.rejects(clearing2, /offline clear/);
  await assert.rejects(reopened2, /storage still unreachable/);
  assert.equal(store2.state, "failed");
  assert.equal(store2.unsaved, true);
});
