import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { ISSUES_DATABASE, IssueStore, issueActionHandlers, issuesActions, issuesManifest, type IssueImage } from "@molis-ai/molis-work-plugin-issues";
import type { IssuesPage } from "../plugins/native/issues/src/browser/types.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const script = buildSync({
  stdin: { resolveDir: join(process.cwd(), "plugins/native/issues/src/browser"), contents:
    'export { installCapture, installDetail, installReview, retainDraft } from "./detail.ts"; export { installList } from "./list.ts"; export { renderIssuesWorkbench } from "./workbench.ts";' },
  bundle: true, platform: "browser", format: "iife", globalName: "capture", write: false,
}).outputFiles[0]!.text;

class Element {
  dataset: Record<string, string> = {};
  children: Element[] = [];
  value = "";
  textContent = "";
  innerHTML = "";
  attributes = new Set<string>();
  toggleAttribute(name: string, on: boolean) {
    if (on) this.attributes.add(name); else this.attributes.delete(name);
    return on;
  }
  removeAttribute(name: string) { this.attributes.delete(name); } replaceChildren() {} focus() {}
  querySelector() { return null; }
  closest() { return null; }
  contains() { return false; }
}

function mount(t: TestContext, { lose = false, pick = false, locale = "zh", title = "Export stalled" } = {}) {
  const db = memoryPluginDatabase(ISSUES_DATABASE.schema);
  t.after(() => db.close());
  const store = new IssueStore(db, LOCAL_PERSON_ACTOR_ID), id = issuesManifest.plugin_uuid;
  let models = 0, reads = 0;
  const handlers = issueActionHandlers(store, async () => null, {
    choices: () => [], availability: () => ({ available: true, runtime_label: "Local stand-in" }),
    async complete() {
      models++;
      return { value: { status: "named", title, type: pick ? null : "bug" }, text: "", validateResult() {} };
    },
  });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" },
      permissions: ["issues:read", "issues:write", "model:invoke"] },
    plugins: [{ id, actions: issuesManifest.actions!.map(action => ({ ...action,
      provider: { kind: "plugin", title: issuesManifest.name, provider_id: id }, availability: { available: true } })),
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const packs = ["workbench", "issues"].map(owner => shippedPagePack(owner, locale));
  const word = pageTextForPacks(locale, packs);
  const notices: { message: string; undo?: () => Promise<void> }[] = [];
  let check: (() => void) | undefined, work: Promise<unknown> | undefined;
  const client = runInNewContext(pageTextScriptForPacks(locale, packs) + "\n" + script + "\ncapture", {
    window: { addEventListener() {} }, document: { documentElement: {}, activeElement: null, createElement: () => new Element() },
    CSS: { escape: (key: string) => key }, crypto, AbortController,
    molisWorkRequest: { show(_box: Element, error: { recovery?: string }, _fallback: string, actions: { check_result?: () => void }) {
      if (error.recovery === "check_result") check = actions.check_result;
    } },
  }) as Record<"installCapture" | "installDetail" | "installReview" | "installList" | "retainDraft", (page: IssuesPage) => void>;
  const nodes = new Map<string, Element>();
  const $ = (key: string) => {
    if (!nodes.has(key)) nodes.set(key, new Element());
    return nodes.get(key)!;
  };
  const desc = $("composer"), detailInput = $("description"), titleInput = $("title-input"), editor = $("editor"), list = $("list");
  const calls: string[] = [];
  const page = {
    el: { desc, list, gone: $("gone"), root: $("root"), home: $("home"), detail: $("detail"), editor, titleInput, detailInput }, $,
    host: {}, scope: { alive: true, signal: new AbortController().signal, frame() {}, assertCurrent() {} },
    state: { images: [], pending: [], current: null, rows: [], held: new Set(), dirtyRows: new Set(), readEpoch: 0 },
    run(fn: () => Promise<unknown>) { work = fn(); },
    async api(path: string, data: never) {
      calls.push(path);
      if (path === "prepare") return boundActions.invoke(issuesActions.prepare, data);
      if (path === "cancel-capture") return boundActions.invoke(issuesActions.cancel, data);
      if (path === "capture") return boundActions.invoke(issuesActions.capture, data);
      if (path === "list") return boundActions.invoke(issuesActions.list, {});
      if (path === "discard") return boundActions.invoke(issuesActions.discard, data);
      if (path === "update") return boundActions.invoke(issuesActions.update, data);
      if (path === "name-draft") {
        const result = await boundActions.invoke(issuesActions.nameDraft, data);
        if (lose) throw Object.assign(new Error("Lost response"), { status: 0, recovery: "check_result" });
        return result;
      }
      assert.fail("Unexpected request " + path);
    },
    async read(itemId: string) {
      if (++reads === 1 && lose) throw new Error("Read unavailable");
      try { return await boundActions.invoke(issuesActions.read, { id: itemId }); }
      catch (error) {
        if ((error as { code?: string }).code === "actions.missing") throw Object.assign(new Error("Missing issue"), { status: 404 });
        throw error;
      }
    },
    toast(message: string, undo?: () => Promise<void>) { notices.push({ message, undo }); },
    composerDraft: { clear() {}, save() {} }, async pictures(change: (items: IssueImage[]) => IssueImage[]) { page.state.images = change(page.state.images); },
    draft() { return !!page.state.current && !("version" in page.state.current); },
    paint() {}, ready() {}, fit() {}, primary() {}, shots() { return ""; },
    flag(note: string) { $("flag").textContent = note; },
    pick(type: string) { editor.dataset.type = type; },
    values() { return { type: editor.dataset.type ?? "", title: titleInput.value, description: detailInput.value, images: page.state.edits }; },
  } as unknown as IssuesPage;
  client.installList(page);
  client.installDetail(page);
  client.installReview(page);
  client.installCapture(page);
  desc.value = "  Export stops\n  on the last page  ";
  return { page, store, word, notices, list, desc, calls, models: () => models, reads: () => reads,
    async check() { assert.ok(check); check(); await work; },
    change(description: string) { detailInput.value = description; client.retainDraft(page); },
  };
}

test("Issues checks the specific capture after the original response and first read are lost", async t => {
  const p = mount(t, { lose: true }), original = p.desc.value;
  await p.page.submit();
  const [saved] = p.store.list({}).items;
  assert.equal(saved?.description, original);
  assert.equal(p.page.state.pending.length, 1);
  const before = p.calls.slice();
  await p.check();
  assert.equal(p.page.state.pending.length, 0);
  assert.equal(p.page.state.current?.id, saved!.id);
  assert.equal(p.page.state.editing, false);
  assert.equal(p.page.$("text").textContent, original);
  assert.equal(p.reads(), 2);
  assert.equal(p.models(), 1);
  assert.deepEqual(p.calls, before);
  assert.equal(p.store.list({}).items.length, 1);
  assert.ok(p.notices.every(notice => !notice.undo));
  await p.page.back();
  assert.ok(p.list.innerHTML.includes(saved!.title));
});

test("Issues checks a lost capture without writing the person's later edit over the saved record", async t => {
  const p = mount(t, { lose: true });
  await p.page.submit();
  const [saved] = p.store.list({}).items;
  await p.page.open(saved!.id);
  const edit = "  Later\n  with detail  ";
  p.change(edit);
  await p.page.back();
  const title = "Renamed elsewhere";
  await p.store.update({ id: saved!.id, title, type: "experience" });
  await p.check();
  assert.equal(p.page.state.editing, true);
  assert.equal(p.page.values().description, edit);
  assert.equal(p.page.values().title, title);
  assert.equal(p.page.values().type, "experience");
  assert.equal(p.store.read(saved!.id).description, saved!.description);
  assert.equal(p.models(), 1);
});

test("Issues leaves an interrupted capture alone when the person opens its editor during a check", async t => {
  const p = mount(t, { lose: true });
  await p.page.submit();
  const saved = p.store.list({}).items[0]!;
  const gate = Promise.withResolvers<void>(), read = p.page.read;
  p.page.read = async id => { const issue = await read(id); await gate.promise; return issue; };
  const checking = p.check();
  await p.page.open(saved.id);
  p.change("I changed the description while waiting");
  gate.resolve();
  await checking;
  assert.equal(p.page.state.current, p.page.state.pending[0]);
  assert.equal(p.page.state.editing, true);
  assert.equal(p.page.values().description, "I changed the description while waiting");
  assert.equal(p.store.read(saved.id).description, saved.description);
  assert.equal(p.models(), 1);
});

test("Issues keeps the held draft and the check action when another read fails", async t => {
  const p = mount(t, { lose: true });
  await p.page.submit();
  const draft = p.page.state.pending[0]!;
  const read = p.page.read;
  p.page.read = async () => { throw new Error("Read still unavailable"); };
  await assert.rejects(p.check(), { message: "Read still unavailable" });
  assert.equal(p.page.state.pending[0], draft);
  assert.equal(p.store.read(draft.id).description, draft.text);
  p.page.read = read;
  await p.check();
  assert.equal(p.page.state.current?.id, draft.id);
  assert.equal(p.models(), 1);
});

for (const locale of ["zh", "en", "ja"]) {
  test("Issues keeps undo for a long title in " + locale + " and preserves the next draft", async t => {
    const title = "📋".repeat(2_000);
    const p = mount(t, { locale, title }), description = p.desc.value;
    await p.page.submit();
    const [saved] = p.store.list({}).items;
    assert.equal(saved?.title, title);
    assert.equal(saved?.description, description);
    const notice = p.notices[0]!;
    assert.ok(notice.message.length > 0 && notice.message.length <= 4_000);
    assert.ok(!notice.message.includes("📋"), "the notice should not contain a cut-off title");
    p.desc.value = "  Different report\n";
    await notice.undo!();
    assert.equal(p.store.list({}).items.length, 0);
    assert.equal(p.desc.value, "  Different report\n");
  });
}

test("Issues names the saved item in a regular notice and refuses undo after another edit", async t => {
  const title = "  Export 📋\nfailed  ";
  const p = mount(t, { title });
  await p.page.submit();
  const { id } = p.store.list({}).items[0]!;
  const notice = p.notices[0]!;
  assert.equal(notice.message, p.word("issues.capture.recorded", { title: title.trim() }));
  await p.store.update({ id, title: "Later title" });
  await assert.rejects(notice.undo!(), { code: "actions.conflict" });
  assert.equal(p.store.read(id).title, "Later title");
  assert.equal(p.desc.value, "");
});

test("Issues restores the exact description when undoing a manual save with a long title", async t => {
  const p = mount(t, { pick: true });
  const description = p.desc.value, title = "  Title\n" + "長".repeat(4_000) + "  ";
  await p.page.submit();
  await p.page.open(p.page.state.pending[0]!.id);
  p.page.el.titleInput.value = title;
  p.page.pick("feature");
  await p.page.save();
  const saved = p.store.list({}).items[0]!;
  assert.equal(saved.title, title);
  assert.equal(saved.type, "feature");
  assert.equal(p.models(), 1);
  const notice = p.notices[0]!;
  assert.ok(notice.message.length > 0 && notice.message.length <= 4_000);
  await notice.undo!();
  assert.equal(p.store.list({}).items.length, 0);
  assert.equal(p.desc.value, description);
});

for (const locale of ["zh", "en", "ja"]) {
  test("VUX-56 Issues explains model use and possible charges beside both commands in " + locale, () => {
    const packs = ["workbench", "issues"].map(owner => shippedPagePack(owner, locale));
    const word = pageTextForPacks(locale, packs);
    const render = runInNewContext(pageTextScriptForPacks(locale, packs) + "\n" + script + "\ncapture.renderIssuesWorkbench",
      { document: { documentElement: { lang: locale } } }) as (root: Element, side: boolean) => void;
    for (const side of [true, false]) {
      const root = new Element();
      render(root, side);
      assert.equal(root.attributes.has("data-issue-side"), side);
      for (const [form, key, button] of [["composer", "issues.composer.model-use", "submit"], ["editor", "issues.editor.model-use", "redo"]] as const) {
        const content = root.innerHTML.split("data-issue-" + form)[1]!.split("</form>")[0]!;
        const [before, after] = content.split("data-issue-" + button);
        assert.ok(after);
        assert.ok(before!.includes(word(key)));
        assert.ok(before!.includes(word("issues.shots.model-use")));
        assert.equal(content.split(word(key)).length - 1, 1);
      }
    }
  });
}

async function heldDraft(t: TestContext) {
  const p = mount(t, { pick: true });
  await p.page.submit();
  const item = p.page.state.pending[0]!;
  await p.page.open(item.id);
  p.page.confirm = async () => true;
  const entered = Promise.withResolvers<void>(), wait = Promise.withResolvers<void>(), read = p.page.read;
  p.page.read = async id => { entered.resolve(); await wait.promise; return read(id); };
  return { ...p, item, entered: entered.promise, release: wait.resolve, read };
}

test("Issues does not discard a draft changed after confirmation", async t => {
  const p = await heldDraft(t);
  const discard = p.page.abandon(p.item);
  await p.entered;
  const description = "  Added while waiting\n  second line  ";
  p.page.pick("experience");
  p.change(description);
  p.release();
  await discard;
  assert.equal(p.page.state.pending[0], p.item);
  assert.equal(p.page.state.current, p.item);
  assert.equal(p.page.values().description, description);
  assert.equal(p.notices.length, 0);
  await p.page.save();
  const saved = p.store.list({}).items[0]!;
  assert.equal(saved.description, description);
  assert.equal(saved.type, "experience");
  assert.equal(p.models(), 1);
});

for (const action of ["abandon", "redo"] as const) {
  test("Issues ignores a late " + action + " after reopening the same draft", async t => {
    const p = await heldDraft(t);
    const result = p.page[action](p.item);
    await p.entered;
    await p.page.back();
    await p.page.open(p.item.id);
    p.release();
    await result;
    assert.equal(p.page.state.current, p.item);
    assert.equal(p.page.state.pending[0], p.item);
    assert.equal(p.page.values().description, p.item.text);
    assert.equal(p.store.list({}).items.length, 0);
    assert.equal(p.models(), 1);
    assert.equal(p.notices.length, 0);
  });
}

test("Issues discards an unchanged draft only after confirmation and a successful check", async t => {
  const p = await heldDraft(t);
  p.page.confirm = async () => false;
  await p.page.abandon(p.item);
  assert.equal(p.calls.includes("cancel-capture"), false);
  p.page.confirm = async () => true;
  p.page.read = async () => { throw new Error("Unavailable"); };
  await assert.rejects(p.page.abandon(p.item), { message: "Unavailable" });
  assert.equal(p.page.state.current, p.item);
  p.page.read = p.read;
  await p.page.abandon(p.item);
  assert.equal(p.page.state.current, null);
  assert.equal(p.page.state.pending.length, 0);
  assert.equal(p.store.list({}).items.length, 0);
  assert.equal(p.models(), 1);
  assert.equal(p.notices[0]?.message, p.word("issues.capture.abandoned"));
});

test("Issues undo does not overwrite the next input's spaces and line breaks", async t => {
  const p = mount(t);
  await p.page.submit();
  const next = "  \n  ";
  p.desc.value = next;
  await p.notices[0]!.undo!();
  assert.equal(p.store.list({}).items.length, 0);
  assert.equal(p.desc.value, next);
  assert.equal(p.notices.at(-1)?.message, p.word("issues.capture.undone"));
});

test("Issues undo returns from the removed record and leaves another open detail alone", async t => {
  const p = mount(t);
  await p.page.submit();
  const first = p.store.list({}).items[0]!;
  await p.page.open(first.id);
  await p.notices[0]!.undo!();
  const afterUndo = p.page.state.current;
  assert.equal(afterUndo, null);
  assert.equal(p.page.el.home.hidden, false);
  assert.equal(p.store.list({}).items.length, 0);

  await p.page.submit();
  const second = p.store.list({}).items[0]!, undoSecond = p.notices.at(-1)!.undo!;
  p.desc.value = "Another report";
  await p.page.submit();
  const third = p.store.list({}).items.find(entry => entry.id !== second.id)!;
  await p.page.open(third.id);
  await undoSecond();
  assert.equal(p.page.state.current?.id, third.id);
  assert.equal(p.page.$("text").textContent, "Another report");
  assert.deepEqual(p.store.list({}).items.map(item => item.id), [third.id]);
});
