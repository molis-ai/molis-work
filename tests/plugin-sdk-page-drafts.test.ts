import assert from "node:assert/strict";
import test from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { DraftStore, formDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPack } from "./fixtures/shipped-language-file.js";

// The SDK's form draft (`formDraft`), on the page drafts the platform keeps: what a submit-only form keeps across a reload.
// A small stand-in for the fields it reads, so the behaviour is pinned without a browser; the page itself is covered in CI.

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
  const storage = drafts(), first = noteForm(), draft = formDraft(storage, "note:r1", asForm(first));
  first.type(first.fields[0]!, "标题草稿"); first.type(first.fields[1]!, "正文草稿");
  await settled();

  const second = noteForm(), status = { textContent: "", hidden: true };
  second.fields[0]!.value = "已有的标题"; // typed before the draft came back
  assert.equal(await formDraft(storage, "note:r1", asForm(second), { status: element(status) }).restore(), true);
  assert.equal(second.fields[0]!.value, "已有的标题", "what the person already typed is not overwritten");
  assert.equal(second.fields[1]!.value, "正文草稿");
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /^已放回上次没写完的内容 · /);
  draft.stop();
});

test("formDraft drops the draft when the form is submitted or cancelled", async () => {
  const storage = drafts(), form = noteForm(), draft = formDraft(storage, "note:r2", asForm(form));
  form.type(form.fields[0]!, "提交前");
  await settled();
  assert.ok(storage.saved.has("note:r2"));
  await draft.clear();
  assert.equal(storage.saved.has("note:r2"), false);
  assert.equal(await formDraft(storage, "note:r2", asForm(noteForm())).restore(), false);
});

test("formDraft takes the kept mark off while the latest save failed, and puts it back when one holds", async () => {
  const storage = drafts(), form = noteForm();
  formDraft(storage, "note:r3", asForm(form));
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
  await formDraft(storage, "note:r4", asForm(noteAgain)).restore();
  await formDraft(storage, "focus:r4", asForm(focusAgain)).restore();
  assert.equal(noteAgain.fields[1]!.value, "备注");
  assert.equal(focusAgain.fields[0]!.value, "重点");
  assert.deepEqual([...storage.saved.keys()].sort(), ["focus:r4", "note:r4"]);
});

test("formDraft keeps only typed text: nothing for a form put back as drawn, never a search box, password, check box or read-only field", async () => {
  const fixed = new Field("INPUT", "text", "id", "r5"); fixed.readOnly = true;
  const storage = drafts(), form = new Form([new Field("INPUT", "search", "q"), new Field("INPUT", "password", "secret"), new Field("INPUT", "checkbox", "urgent"), fixed, new Field("INPUT", "text", "name"), new Field("INPUT", "url", "link")]);
  formDraft(storage, "login", asForm(form));
  form.type(form.fields[0]!, "查询"); form.type(form.fields[1]!, "hunter2"); form.fields[2]!.checked = true; form.emit("input", form.fields[2]!); form.type(fixed, "r6");
  await settled();
  assert.equal(storage.saved.size, 0);
  form.type(form.fields[4]!, "名字"); form.type(form.fields[5]!, "https://example.com");
  await settled();
  assert.deepEqual(Object.keys(JSON.parse(storage.saved.get("login")!).fields), ["name", "link"]);
  form.type(form.fields[4]!, ""); form.type(form.fields[5]!, "");
  await settled();
  assert.equal(storage.saved.size, 0, "a form back to how it was drawn has no draft");
});

test("a form the page draws again keeps its draft: fields are found afresh, put back with an input event, and marked again", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), page = new Form(), note = () => new Form([new Field("INPUT", "text", "note")]);
  page.redraw(note());
  const draft = formDraft(storage, "note:r6", asForm(page), { form: "form" });
  page.redraw(note());
  page.type(page.inner!.fields[0]!, "Check the vendor");
  assert.equal(page.inner!.fields[0]!.kept, true, "a field drawn again is marked when typed in");
  // The page draws what was typed as the new field's default; typing a letter and taking it away still leaves a draft.
  page.redraw(new Form([new Field("INPUT", "text", "note", "Check the vendor")]));
  page.type(page.inner!.fields[0]!, "Check the vendor!");
  page.type(page.inner!.fields[0]!, "Check the vendor");
  await settled();
  assert.ok(storage.saved.has("note:r6"));
  draft.stop();

  const again = new Form();
  again.redraw(note());
  const back = formDraft(storage, "note:r6", asForm(again), { form: "form" });
  assert.equal(back.note, "");
  assert.equal(await back.restore(), true);
  assert.equal(again.inner!.fields[0]!.value, "Check the vendor");
  assert.deepEqual(again.heard, ["input:note"], "the page hears the value come back, as if typed");
  assert.match(back.note, /^Put back what you were writing · /);
  await back.clear();
  assert.equal(back.note, "");
  assert.equal(storage.saved.has("note:r6"), false);
});

test("putting a draft back keeps when it was written, and never overwrites words typed while it was on its way", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts(), written = "2026-01-01T00:00:00.000Z", note = () => new Form([new Field("INPUT", "text", "note")]);
  storage.saved.set("note:r7", JSON.stringify({ at: written, fields: { note: "kept words" } }));
  const page = new Form();
  page.redraw(note());
  assert.equal(await formDraft(storage, "note:r7", asForm(page), { form: "form" }).restore(), true);
  await settled();
  assert.equal(JSON.parse(storage.saved.get("note:r7")!).at, written, "a reload after putting it back still says when it was typed");

  // A page that draws what was typed as the field's default, while the kept draft is still being read.
  const typing = new Form();
  typing.redraw(note());
  const pending = formDraft(storage, "note:r7", asForm(typing), { form: "form" }).restore();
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
  const reasons: string[] = [], first = noteForm(), second = noteForm();
  const firstStore = new DraftStore(storage, (_, reason) => reasons.push(reason));
  formDraft(firstStore, "note:r8", asForm(first));
  first.type(first.fields[1]!, "first view");
  await settled();
  assert.equal(first.fields[1]!.kept, true);
  assert.equal(await formDraft(storage, "note:r8", asForm(second)).restore(), true);
  second.type(second.fields[1]!, "second view");
  await settled();
  first.type(first.fields[1]!, "first view, again");
  await settled();
  assert.equal(first.fields[1]!.kept, false, "a reload would lose these words, so the platform asks first");
  assert.match(reasons.at(-1)!, /another window just changed this draft/);
  first.type(first.fields[1]!, "first view, typed on");
  await settled();
  assert.equal(JSON.parse(storage.saved.get("note:r8")!).fields.body, "second view", "typing on does not write over the other view");
  assert.equal(first.fields[1]!.kept, false);
  // Only the person's retry writes this view's words over the other's.
  await firstStore.retry();
  await settled();
  assert.equal(JSON.parse(storage.saved.get("note:r8")!).fields.body, "first view, typed on");
  assert.equal(first.fields[1]!.kept, true);
  assert.equal(reasons.at(-1), "");
});

test("a change made again on another view's value stops after three tries in a row and counts as not saved", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  let tries = 0;
  const storage = drafts();
  storage.compareAndSwap = async () => { tries += 1; storage.saved.set("shots", JSON.stringify([`other ${tries}`])); return false; };
  const states: string[] = [], store = new DraftStore(storage, state => states.push(state));
  const entry = await store.update<string[]>("shots", items => [...items ?? [], "mine.png"]);
  await assert.rejects(entry.saved!, /another window just changed this draft/);
  assert.equal(tries, 4, "the first write and three redos");
  assert.equal(store.state, "failed");
  assert.deepEqual(entry.value, ["other 3", "mine.png"], "the last redo was made on what the other view wrote");
});

test("a draft left out when putting one back is not written over unseen, and taking a draft away leaves another view's", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPack("apps/workbench/resources/locales/en.json")] }));
  const storage = drafts();
  storage.saved.set("note:r9", JSON.stringify({ at: "2026-01-01T00:00:00.000Z", fields: { title: "kept title", body: "kept body" } }));
  const form = noteForm();
  form.fields[0]!.value = "typed title"; // typed before the draft came back, so the kept title is left out
  const draft = formDraft(storage, "note:r9", asForm(form));
  assert.equal(await draft.restore(), true);
  await settled();
  assert.equal(JSON.parse(storage.saved.get("note:r9")!).fields.title, "kept title");
  assert.equal(form.fields[0]!.kept, false);

  const other = noteForm(), store = new DraftStore(storage), mine = formDraft(store, "note:r10", asForm(other));
  other.type(other.fields[1]!, "this view");
  await settled();
  storage.saved.set("note:r10", JSON.stringify({ at: "2026-01-01T00:00:00.000Z", fields: { body: "another view" } }));
  await mine.clear();
  assert.equal(JSON.parse(storage.saved.get("note:r10")!).fields.body, "another view", "clearing this view's draft leaves the other view's words");
  assert.equal(store.state, "ready", "nothing of this view's was lost");
});
