import assert from "node:assert/strict";
import test from "node:test";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { closeAsked, closedWith, endingWith } from "../apps/workbench/src/browser/shell/close-working.js";
import type { Pane, Tab, WorkspaceState } from "../apps/workbench/src/browser/shell/ports.js";

// Closing the last tab of a conversation in which the AI is still at work (specs/slimming-and-unified-permissions §5.9, 32).

const tab = (id: string, item = id, plugin = "writer"): Tab => ({ id, kind: "item", plugin, itemId: item, title: id }) as Tab;
const group = { id: "writer-tab", kind: "plugin", plugin: "writer", title: "Writer" } as Tab;
const state = (panes: Tab[][], beside: string[] = []) => ({ panes: panes.map((tabs, index) => ({ id: `p${index}`, tabs })),
  side: { blocks: beside.map(item => ({ id: item, kind: "pane", plugin: "writer", item })) } }) as unknown as WorkspaceState;
const working = (id: string, role: "end" | "stop" = "end") => ({ id, title: id, subject: { kind: "talk", id }, source: { capability_id: "writer.tasks", provider_id: "writer" },
  commands: [{ role, action: { capability_id: "writer.end" }, input: { id }, summary: id }], open: { kind: "item", surface: "writer", id, title: id, label: id } }) as unknown as BackgroundTaskRow;
const ids = (ending: ReturnType<typeof endingWith>) => ending.map(({ task }) => task.id);

test("work ends with a tab only when its owner says it does and it is open nowhere else", () => {
  const a = tab("a"), b = tab("b"), tasks = [working("a"), working("c")];
  assert.deepEqual(ids(endingWith(state([[a, b]]), [a], tasks)), ["a"]);
  assert.deepEqual(ids(endingWith(state([[a, b]]), [b], tasks)), [], "nothing is under way in this one");
  assert.deepEqual(ids(endingWith(state([[a]]), [a], [working("a", "stop")])), [], "its owner keeps it going without a tab");
  assert.deepEqual(ids(endingWith(state([[a], [tab("a2", "a")]]), [a], tasks)), [], "the other half still shows it");
  assert.deepEqual(ids(endingWith(state([[a]], ["a"]), [a], tasks)), [], "it stands beside the page");
  assert.deepEqual(ids(endingWith(state([[tab("other", "a", "reader")]]), [a], tasks)), ["a"], "another plugin's object of the same id is another object");
  // A plugin's tab takes its group: each of them that works is asked about.
  const pane = { id: "p0", tabs: [group, a, tab("c")] } as Pane, closing = closedWith({ pluginGroup: at => at.tabs }, pane, group);
  assert.deepEqual([ids(endingWith(state([pane.tabs]), closing, tasks)), closedWith({ pluginGroup: at => at.tabs }, pane, a)], [["a", "c"], [a]]);
});

test("with nothing under way a tab closes at once, without asking and without a request", () => {
  const before = globalThis.molisWorkAttention, a = tab("a"), at = state([[a]]);
  let closed = 0;
  try {
    globalThis.molisWorkAttention = { read: () => ({ tasks: { tasks: [working("b")], issues: [] } }) } as never;
    closeAsked(at, { pluginGroup: pane => pane.tabs }, { route: path => path }, at.panes[0], a, () => { closed += 1; });
    assert.equal(closed, 1);
    closeAsked(at, { pluginGroup: pane => pane.tabs }, { route: path => path }, undefined, undefined, () => { closed += 1; });
    assert.equal(closed, 2);
  } finally { globalThis.molisWorkAttention = before; }
});
