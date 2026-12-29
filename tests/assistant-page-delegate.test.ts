import type { AssistantMaterial, AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const noop = () => {}, readText = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
const page = {
  message_id: "page-item-1", purpose: "delegate", source: { surface: "fixture", title: "简报" },
  text: "请  核对\n进度", object: { kind: "brief", id: "brief-x", title: "本周简报" },
  materials: [{ title: "这条材料", text: "本次  提交" }],
};
const material = (title: string): AssistantMaterial => ({ material_id: title, kind: "text", text: title, title, explicit: true });

function fixture() {
  const window = new EventTarget(), userActivation = { isActive: true };
  const document = Object.assign(new EventTarget(), { querySelector: () => null, querySelectorAll: () => [] });
  const globals = { window, document, crypto, TextEncoder, navigator: { userActivation }, AbortController, t: { text: readText } };
  const island = Object.assign(new EventTarget(), { querySelector: () => null });
  const tray = { files: [material("原对话")], materialRevision: 0, joined: new Set(), removed: new Set(), delegatedMaterials: new WeakSet() };
  const session = {
    signal: new AbortController().signal, project: { id: assistantWorkFixture.scope.project_id }, curId: "one" as string | null,
    works: ["one", "two"].map(work_id => ({ ...assistantWorkFixture, work_id })),
  };
  const drafts = new Map<string | null, object>(), input = { value: "", focus: noop };
  const ready = Promise.withResolvers<void>(), sent: AssistantSendInput[] = [], posts: Promise<unknown>[] = [], offered: unknown[] = [];
  const api = async (path: string, method: string, body: AssistantSendInput) => {
    if (path === "/surface-kinds") return { kinds: {}, glyphs: {} };
    assert.deepEqual([path, method], ["/send", "POST"]);
    sent.push(structuredClone(body));
    return { work: { ...assistantWorkFixture, work_id: body.work_id ?? "created" }, submission_id: body.submission_id };
  };
  const conversation = { materialTitle: (item: AssistantMaterial) => item.title, sidePanelHere: () => false, pending: { settle: noop, draw: noop } };
  const switchTo = (id: string | null) => {
    session.curId = id;
    if (!drafts.has(id)) drafts.set(id, {});
    materials.bindDraft(drafts.get(id));
    return ready.promise;
  };
  const heading = { drawHead: noop, paintEmpty: noop, aboutObject: () => switchTo(null) };
  const shared = { session, tray, input, conversation, api, heading, readText, editorState: { sending: 0 }, host: { route: String },
    setPanel: noop, getWork: () => session.works.find(work => work.work_id === session.curId), targeting: { nextScope: "project" } };
  const materials = assistantModule("materials", globals).createMaterials({
    ...shared, kit: { kindGlyphs: {} }, blocks: {}, island, stripPending: () => [], externalMentions: () => [],
  });
  switchTo("one");
  const sender = assistantModule("send", globals).createSend({
    ...shared, materials, store: new Map(), scoped: String, drafts: { writing: new Map() },
    choices: { selectedPartition: () => session.project.id }, inPartition: (_: string, path: string) => path,
    entered: noop, said: noop, paintList: noop, remember: noop, reload: async () => {}, poll: noop,
  });
  assistantModule("page-messages", globals).createPageMessages({
    ...shared, materials, switchTo, threadReply: { tidyThread: noop }, display: { stepRow: { offer: (one: unknown) => offered.push(one) } },
    composer: { askAssistant: noop, checkingReceipt: sender.checkingReceipt, say: (text: string, extra: unknown) => posts.push(sender.post(text, extra)) },
  });
  return {
    sent, offered, input, tray, session, userActivation, switchTo,
    place(title: string) {
      let withdraw: (() => void) | undefined;
      document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: {
        source: { surface: "knowledge" }, materials: [{ title, text: title }], open: false,
        placed: (undo: () => void) => { withdraw = undo; },
      } }));
      assert.ok(withdraw);
      return withdraw;
    },
    delegate(detail: object) { window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail })); },
    async finish() { ready.resolve(); await setImmediate(); await Promise.all(posts); },
  };
}

for (const target of ["two", null]) {
  test("a page handoff opens " + (target ?? "a new conversation") + " once, without sending or restoring personal edits", async () => {
    const f = fixture();
    const detail = { ...page, work_id: target };
    f.delegate(detail);
    assert.equal(f.session.curId, target);
    f.delegate(detail);
    f.input.value = "新的  草稿\n保留";
    const withdraw = f.place("已撤回");
    f.place("本人另选");
    withdraw();
    assert.equal(f.sent.length, 0);
    await f.finish();
    f.delegate(detail);
    await setImmediate();
    assert.equal(f.sent.length, 1);
    const body = f.sent[0]!;
    assert.equal(body.work_id, target ?? undefined);
    assert.equal(body.scope, target ? undefined : f.session.project.id);
    assert.equal(body.origin_material_id, target ? undefined : body.materials![0]!.material_id);
    assert.deepEqual([body.text, body.written_by, body.context?.source], [page.text, "page", page.source]);
    assert.deepEqual(body.materials?.map(one => [one.title, one.text, one.object]), [[page.materials[0]!.title, page.materials[0]!.text, page.object]]);
    assert.equal(body.draft_revision, undefined);
    assert.equal(f.input.value, "新的  草稿\n保留");
    assert.deepEqual(Array.from(f.tray.files, item => item.title), ["本人另选"]);
    await f.switchTo("one");
    assert.deepEqual(Array.from(f.tray.files, item => item.title), ["原对话"]);
  });
}

for (const back of [false, true]) for (const text of [page.text, ""]) {
  test("a late page handoff is discarded after leaving, return " + back + ", words " + Boolean(text), async () => {
    const f = fixture();
    f.delegate({ ...page, text, work_id: "two" });
    f.switchTo("one");
    if (back) f.switchTo("two");
    await f.finish();
    assert.deepEqual(f.sent, []);
    assert.deepEqual(Array.from(f.tray.files, item => item.title), back ? [] : ["原对话"]);
  });
}

test("switching projects while the destination opens drops the old page message", async () => {
  const f = fixture();
  f.delegate({ ...page, work_id: "two" });
  f.session.project = { id: "different" };
  await f.finish();
  assert.deepEqual(f.sent, []);
  assert.equal(f.tray.files.length, 0);
});

test("a materials-only handoff adds the attachment to the new draft without posting", async () => {
  const f = fixture();
  f.delegate({ ...page, text: "" });
  await f.finish();
  assert.deepEqual(f.sent, []);
  assert.deepEqual(Array.from(f.tray.files, one => [one.title, one.text]), [[page.materials[0]!.title, page.materials[0]!.text]]);
});

test("a page message without a person's action still waits for them", async () => {
  const f = fixture();
  f.userActivation.isActive = false;
  f.delegate({ ...page, work_id: "two" });
  await f.finish();
  assert.equal(f.offered.length, 1);
  assert.equal(f.session.curId, "one");
  assert.deepEqual(f.sent, []);
  assert.deepEqual(Array.from(f.tray.files, item => item.title), ["原对话"]);
});
