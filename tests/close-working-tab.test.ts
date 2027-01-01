import assert from "node:assert/strict";
import test from "node:test";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { closeAsked, goesWith } from "../apps/workbench/src/browser/shell/close-working.js";
import type { TabOps, WorkspaceState } from "../apps/workbench/src/browser/shell/ports.js";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { createTabWorkspaceOps, isLoosePluginTab, settlePluginTabs, withLayout, withPluginGroups, withSidePane } from "../apps/workbench/src/tab-workspace-ops.js";

test.after(installTextForTest({ locale: "zh", packs: chinesePagePacks() }));

// Closing the last place a conversation is open in while the AI is still at work in it (specs/slimming-and-unified-permissions §5.9, 32).

/** The arrangement the page keeps, with the conversations a, b and c open in the plugin's group. */
function workspace() {
  const ops = withLayout(withSidePane(withPluginGroups(createTabWorkspaceOps({ writer: "Writer" }), settlePluginTabs, isLoosePluginTab))) as unknown as TabOps, state = ops.create();
  const tabs = Object.fromEntries(["a", "b", "c"].map(id => [id, ops.openItem(state, "writer", id, id).id])), pane = ops.focused(state);
  const gone = (close: (after: WorkspaceState) => unknown) => goesWith(state, close).map(({ item }) => item);
  return { ops, state, tabs, pane, gone };
}

test("what goes with a close is what that very close takes away and nothing else still shows", () => {
  const { ops, state, tabs, pane, gone } = workspace(), before = JSON.stringify(state);
  assert.deepEqual(gone(after => ops.closeTab(after, pane.id, tabs.a!)), ["a"]);
  const head = pane.tabs.find(tab => tab.kind === "plugin")!;
  assert.deepEqual(gone(after => ops.closeTab(after, pane.id, head.id)), ["a", "b", "c"], "a plugin's tab takes its group");
  assert.equal(JSON.stringify(state), before, "asking closes nothing");

  ops.togglePinned(state, pane.id, head.id);
  assert.deepEqual(gone(after => ops.closeTab(after, pane.id, head.id)), [], "a pinned one goes alone");
  ops.addTabToNewGroup(state, pane.id, tabs.b!);
  assert.deepEqual(gone(after => ops.closeGroup(after, pane.id, pane.tabs.find(tab => tab.id === tabs.b)!.groupId!)), ["b"], "a group the person made");

  const beside = ops.moveToSide(state, pane.id, tabs.c!)!;
  assert.deepEqual(gone(after => ops.closeSide(after, beside.id)), ["c"], "beside the page it was the last place");
  ops.openItem(state, "writer", "c", "c");
  assert.deepEqual(gone(after => ops.closeSide(after, beside.id)), [], "the page shows it too");
});

interface Said { tasks?: BackgroundTaskRow[]; issues?: object[] }
const end = (id: string, summary = "stop") => ({ role: "end", action: { capability_id: "writer.end" }, input: { id }, summary });
const working = (id: string, more: object = {}) => ({ id, title: id, subject: { kind: "talk", id }, source: { capability_id: "writer.tasks", provider_id: "writer" }, origin: { surface: "writer" },
  commands: [end(id)], open: { kind: "item", surface: "writer", id, title: id, label: id }, ...more }) as unknown as BackgroundTaskRow;

/**
 * The page with a plugin that has tasks of its own. `said`: what the project's tasks are at each read, the last one from then on, or that it cannot be
 * read; `stop`: how stopping one goes; `page`: what the page was last told.
 */
function page(t: import("node:test").TestContext, said: (Said | Error)[], { agrees = true, stop = async () => {}, told = {} }: { agrees?: boolean | (() => Promise<boolean>); stop?: (id: string, summary: string) => Promise<void>; told?: object } = {}) {
  const asked: string[] = [], stopped: string[] = [], failed: unknown[] = [], before = { attention: globalThis.molisWorkAttention, request: globalThis.molisWorkRequest, document: globalThis.document, t: globalThis.t };
  let closed = 0, reads = 0;
  Object.assign(globalThis, {
    t: uiText,
    document: { querySelector: () => ({}) },
    molisWorkAttention: { read: () => ({ line: { slices: [{ plugin_uuid: "writer", provider_id: "writer", capability_id: "writer.tasks", tasks: true }, { plugin_uuid: "reader", provider_id: "reader", capability_id: "reader.events" }] }, ...told }) },
    molisWorkRequest: Object.assign(async (path: string, { body }: { body: { command?: { summary: string }; subject?: { id: string } } }) => {
      if (body.command) { stopped.push(body.subject!.id); return stop(body.subject!.id, body.command.summary); }
      assert.equal(path, "/api/mainline/tasks");
      const now = said[Math.min(reads++, said.length - 1)]!;
      if (now instanceof Error) throw now;
      return { tasks: now.tasks ?? [], issues: now.issues ?? [] };
    }, { toast: (_target: unknown, error: unknown) => { failed.push(error); } }),
  });
  t.after(() => Object.assign(globalThis, { t: before.t, document: before.document, molisWorkAttention: before.attention, molisWorkRequest: before.request }));
  return { asked, stopped, failed, closed: () => closed, reads: () => reads,
    close: (items: readonly string[], plugin = "writer") => closeAsked(items.map(item => ({ plugin, item })), { route: path => path, confirm: async ({ title }) => { asked.push(title); return typeof agrees === "function" ? agrees() : agrees; } }, () => { closed += 1; }) };
}
const changed = () => Object.assign(new Error("changed"), { code: "mainline.task_changed" });

test("a tab closes at once where nothing can be at work in it, and without a question where its owner says nothing is", async t => {
  const p = page(t, [{ tasks: [working("other"), working("a", { commands: [{ ...end("a"), role: "stop" }] })] }]);
  p.close(["a"], "reader"); p.close([]);
  assert.deepEqual([p.closed(), p.reads()], [2, 0]);
  await p.close(["a"]);
  assert.deepEqual([p.closed(), p.asked, p.stopped], [3, [], []], "its owner keeps it going without a tab");
});

test("the person is asked, what is under way is stopped, and only then it closes; declined, it stays and goes on", async t => {
  const held = Promise.withResolvers<void>(), stopping = Promise.withResolvers<void>(), p = page(t, [{ tasks: [working("a")] }], { stop: () => { stopping.resolve(); return held.promise; } });
  const closed = p.close(["a"]);
  assert.equal(p.close(["a"]), undefined, "pressed again, it is not asked about again");
  await stopping.promise;
  assert.equal(p.close(["a"]), undefined, "nor while it is being stopped");
  assert.deepEqual([p.asked.length, p.stopped, p.closed()], [1, ["a"], 0]);
  held.resolve(); await closed;
  assert.equal(p.closed(), 1);
  const no = page(t, [{ tasks: [working("a")] }], { agrees: false });
  await no.close(["a"]);
  assert.deepEqual([no.asked.length, no.stopped, no.closed()], [1, [], 0]);
});

test("another's row that opens this object ends nothing of it", async t => {
  const p = page(t, [{ tasks: [working("a", { origin: { surface: "reader" } })] }]);
  await p.close(["a"]);
  assert.deepEqual([p.asked, p.closed()], [[], 1]);
});

test("what ends it has changed while the person was asked: what is offered now ends it, and one that offers nothing any more has ended", async t => {
  const renamed = page(t, [{ tasks: [working("a", { commands: [end("a", "old name")] })] }, { tasks: [working("a", { commands: [end("a", "new name")] })] }], { stop: async (_id, summary) => { if (summary === "old name") throw changed(); } });
  await renamed.close(["a"]);
  assert.deepEqual([renamed.stopped, renamed.closed()], [["a", "a"], 1]);
  const over = page(t, [{ tasks: [working("a")] }, { tasks: [] }], { stop: async () => { throw changed(); } });
  await over.close(["a"]);
  assert.deepEqual([over.stopped, over.closed(), over.failed], [["a"], 1, []]);
});

test("of several, one that cannot be stopped keeps them all open, whichever answers first", async t => {
  const refused = new Error("refused"), p = page(t, [{ tasks: [working("a"), working("b")] }, { tasks: [working("b")] }], { stop: async id => { if (id === "a") throw changed(); await new Promise(later => setImmediate(later)); throw refused; } });
  await p.close(["a", "b"]);
  assert.deepEqual([p.stopped, p.closed(), p.failed], [["a", "b"], 0, [refused]]);
});

test("where nobody can say what is under way, one the page saw at work stays open, by its own row or by that of whoever had it done; any other closes", async t => {
  const row = { tasks: [working("a")], issues: [] }, carried = { tasks: [working("z", { open: null, carried_in: { kind: "talk", id: "a", plugin_id: "writer" } })], issues: [] };
  for (const silent of [new Error("offline"), { tasks: [], issues: [{ source: { provider_id: "writer" } }] }]) for (const [told, stays] of [[{ tasks: row }, true], [{ background_tasks: carried }, true], [{ tasks: null }, false]] as const) {
    const p = page(t, [silent], { told });
    await p.close(["a"]);
    assert.deepEqual([p.closed(), p.failed.length], stays ? [0, 1] : [1, 0]);
  }
  const unread = page(t, [{ tasks: [working("a")] }], { told: { line: null }, agrees: false });
  await unread.close(["a"]);
  assert.equal(unread.asked.length, 1, "a page that was told nothing yet asks");
});
