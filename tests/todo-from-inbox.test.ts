import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { renderInboxWorkbench, type InboxUiEntry } from "@molis-ai/molis-work-plugin-inbox";
import { LINGGUANG_CLIENT_FACTORY_SCRIPT, renderLingguangWorkbench } from "@molis-ai/molis-work-plugin-lingguang";
import { TODO_ACTION_PERMISSIONS, createTodoActionHandlers, todoActions, todoManifest, ownTodoStores, type TodoCreateInput } from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { pageText, withPageText } from "./fixtures/page-text.js";

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/gu, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
const entry = (status: InboxUiEntry["status"]): InboxUiEntry => ({
  entry_id: "entry-1", entry_key: "entry-1", revision: 3, subject_type: "feed_item", subject_id: "item-1", reason: "manual", status, kind_label: "Inbox", source_label: "研究库",
  title: "回复\"供应商\"报价", reason_label: "你手工加入", relation_label: "研究库", next_action: "查看原消息", status_label: "待处理", updated_at: "2026-09-28T10:00:00Z",
  available: true, open: { kind: "feed", item_id: "item-1" }, attention_rank: 1, suggested_behavior_ids: [],
} as InboxUiEntry);

test("RAC-135 an Inbox entry offers 转为待办 whether or not it is handled, naming the creation entry and the entry itself; nothing names Todo's own input", () => {
  for (const status of ["open", "done"] as const) {
    const html = withPageText("zh", ["inbox"], () => renderInboxWorkbench({ route_prefix: "", entries: [entry(status)], filter: "active" as never,
      primitives: { escape, icon: () => "", text: pageText("zh", "inbox"), formatDate: value => value } }));
    const button = /<button[^>]*data-context-intake="todo"[^>]*>/u.exec(html)?.[0] ?? "";
    assert.ok(button, status);
    assert.match(button, /data-context-id="entry-1"/u);
    assert.match(button, /data-context-title="回复&quot;供应商&quot;报价"/u, "标题转义后放进属性");
    assert.doesNotMatch(html, /data-make-todo/u, "页面不再写待办的来源格式");
  }
});

test("RAC-135 灵光 offers 转为待办 from its editor; its client script parses", () => {
  const html = withPageText("zh", ["lingguang"], () => renderLingguangWorkbench({ primitives: { escape, text: pageText("zh", "lingguang") } }));
  assert.match(html, /<button[^>]*data-lingguang-todo data-context-intake="todo">转为待办<\/button>/u);
  assert.doesNotMatch(html, /data-make-todo/u);
  assert.doesNotThrow(() => new Function(`return (${LINGGUANG_CLIENT_FACTORY_SCRIPT});`));
  assert.doesNotMatch(LINGGUANG_CLIENT_FACTORY_SCRIPT, /makeTodo/u);
});

test("a todo made from an Inbox entry or a 灵光 keeps it as its source; converting the same one again finds that todo; a third-party source can supply its own label", async t => {
  const home = mkdtempSync(join(tmpdir(), "todo-from-inbox-"));
  const store = openTodoStore(home);
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownTodoStores(run => run(store)) }) });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const inA = bindActionClient(service, () => ({ actor_id: "web-user", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: TODO_ACTION_PERMISSIONS }));
  const fromInbox = { title: "回复供应商报价", request_id: "inbox:entry-1",
    sources: [{ plugin_id: "inbox-example", label_ref: { literal: "Inbox" }, title: "回复供应商报价", reason: "你从 Inbox 转为待办", subject: { kind: "inbox_entry", id: "entry-1" }, open: { surface: builtinPluginUuid("inbox"), id: "entry-1" } }] } as unknown as TodoCreateInput;
  const first = await inA.invoke(todoActions.create, fromInbox);
  assert.equal(first.replayed, false);
  assert.deepEqual([first.item.sources[0]!.label_ref, first.item.sources[0]!.open], [{ literal: "Inbox" }, { surface: builtinPluginUuid("inbox"), id: "entry-1" }]);
  const again = await inA.invoke(todoActions.create, fromInbox);
  assert.deepEqual([again.replayed, again.item.id], [true, first.item.id], "同一条再转一次找到原来的待办");
  const spark = await inA.invoke(todoActions.create, { title: "给新人写一页入门", request_id: "lingguang:spark-1",
    sources: [{ plugin_id: "external-notebook", label_ref: { owner: "external-notebook", key: "notebook.spark" }, title: "给新人写一页入门", excerpt: "先列常见问题", reason: "你从灵光转为待办", subject: { kind: "lingguang_spark", id: "spark-1" }, open: { surface: builtinPluginUuid("lingguang"), id: "spark-1" } }] });
  assert.deepEqual(spark.item.sources[0]!.label_ref, { owner: "external-notebook", key: "notebook.spark" });
  await assert.rejects(inA.invoke(todoActions.create, { title: "x", sources: [{ plugin_id: "external-notebook", label_ref: { owner: "unrelated", key: "other.page" }, title: "x" } as never] }), { code: "todo.invalid" });
  // Deleting it lets the entry be converted afresh.
  await inA.invoke(todoActions.remove, { id: first.item.id });
  const afresh = await inA.invoke(todoActions.create, fromInbox);
  assert.equal(afresh.replayed, false);
  assert.notEqual(afresh.item.id, first.item.id);
});

test("RAC-135 a whole object or a passage made into a todo lands in the partition the call comes from; the offer names no place", async t => {
  const { host, request, project, personal } = await serveHomeRuntime(t);
  const here = await project("选区入口", [todoManifest.plugin_uuid]);
  const mine = await personal([todoManifest.plugin_uuid]);
  const titles = async (partition: { project_id: string }) => {
    const response = await request(`/projects/${encodeURIComponent(partition.project_id)}/api/plugins/${todoManifest.plugin_uuid}/items?view=all`);
    assert.equal(response.status, 200);
    return (await response.json() as { items: { title: string }[] }).items.map(item => item.title);
  };
  const object = { kind: "inbox_entry", id: "entry-9", title: "回复报价" };
  for (const [granularity, partition, other, text] of [
    ["range", here, mine, "项目片段"], ["object", mine, here, "本人对象"], ["object", here, mine, "项目对象"],
  ] as const) {
    const caller = person(TODO_ACTION_PERMISSIONS, partition.project_id), actions = host.actionClient(partition.reference);
    const offered = await actions.invoke(caller, todoActions.fragmentOffers, { request_id: text,
      fragment: { object: { ...object, id: "entry-" + granularity, title: text }, granularity,
        targets: [{ kind: granularity === "object" ? "object" : "text_range", text }] } });
    const input = offered.offers[0]!.input as TodoCreateInput;
    assert.equal("placement" in input || "project_id" in input, false);
    const created = await actions.invoke(caller, todoActions.create, input);
    assert.equal(created.item.title, text);
    assert.ok((await titles(partition)).includes(text));
    assert.equal((await titles(other)).includes(text), false);
  }
});
test("RAC-1668 a selection made into a todo loses nothing: the title is its whole first line, the notes and the excerpt are the whole selection, and todo.items.create takes it as offered (decision 91)", async t => {
  // One 🟢 is one character but two UTF-16 units; every length here is far past the caps there used to be (80, 200, 2000, 10000).
  const home = mkdtempSync(join(tmpdir(), "todo-offers-wide-"));
  const store = openTodoStore(home);
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownTodoStores(run => run(store)) }) });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const inA = bindActionClient(service, () => ({ actor_id: "web-user", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: TODO_ACTION_PERMISSIONS }));
  const wide = (count: number) => "🟢".repeat(count);
  const offered = (request_id: string, texts: string[]) => inA.invoke(todoActions.fragmentOffers, { request_id, fragment: {
    object: { kind: "inbox_entry", id: "entry-w", title: wide(300) }, granularity: "range", targets: texts.map(text => ({ kind: "text_range" as const, text })) } })
    .then(out => out.offers[0]!.input as TodoCreateInput);
  const firstLine = `周四前回复。${wide(300)}！还要附上报价`;
  const texts = [`${firstLine}\n第二行`, wide(6000), wide(6000)];
  const long = await offered("wide-1", texts);
  const whole = texts.join("\n");
  assert.equal(long.title, firstLine, "the title is the whole first line, not its first sentence or first 80 characters");
  assert.equal(long.notes, whole, "the notes are the whole selection");
  assert.equal(long.sources![0]!.title, wide(300), "the source keeps the object's whole name");
  assert.equal(long.sources![0]!.excerpt, whole, "the excerpt is the whole selection");
  const { item } = await inA.invoke(todoActions.create, long);
  assert.deepEqual([item.title, item.notes, item.sources[0]!.title, item.sources[0]!.excerpt], [firstLine, whole, wide(300), whole],
    "todo.items.create takes the offer as it is");
  const prefix = "ref-".repeat(140);
  const a = await offered(prefix + "A", ["西门店", "", "    加急"]);
  const b = await offered(prefix + "B", ["东门店", "", "    稍后"]);
  const west = await inA.invoke(todoActions.create, a);
  const east = await inA.invoke(todoActions.create, b);
  assert.notEqual(west.item.id, east.item.id);
  assert.equal(east.item.notes, "东门店\n\n    稍后");
  assert.equal(east.item.sources[0]!.excerpt, east.item.notes);
  assert.equal((await inA.invoke(todoActions.create, b)).item.id, east.item.id);
  const one = await offered("wide-2", [wide(500)]);
  assert.equal(one.title, wide(500), "a one-line selection is the whole title");
  assert.equal("notes" in one, false, "and needs no notes");
});
