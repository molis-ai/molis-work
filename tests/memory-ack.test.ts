import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantActivity, AssistantMemoryChange } from "@molis-ai/molis-work-contracts/services/assistant";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { memoryAck as Ack } from "../apps/workbench/src/browser/assistant/memory-ack.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// Under the answer that kept something: where it is used now, and what can be done about it there (116-3, decision 122 ③).
const { memoryAck } = browserModule("assistant/memory-ack", { t: { text: pageText("zh") }, Intl, URL }) as { memoryAck: typeof Ack };
const kept = (memory_id: string) => ({ call_id: "call-" + memory_id, verb: "memory-keep", target: "", state: "completed", memory_id }) as AssistantActivity;
const change = (memory_id: string, now: string[] | null | undefined, more: Partial<AssistantMemoryChange> = {}) => ({ change_id: "change-" + memory_id, kind: "kept", memory_id, spaces: ["river"], text: "通知里别用感叹号", state: "active", undoable: true, ...(now === undefined ? {} : { now }), ...more }) as AssistantMemoryChange;
const drawn = (activity: AssistantActivity[], changes: AssistantMemoryChange[]) => memoryAck(activity, { work: { scope: { project_id: "river" } } as never, memory_changes: changes }, "河岸 <放映会>");
const words = (html: string) => html.replace(/<[^>]+>/gu, "|").replace(/\|+/gu, "|"), acts = (html: string) => [...html.matchAll(/data-memory-ack="(\w+)"/gu)].map(match => match[1]);

test("what was kept says where it is used now; only the person widens it, and it can be taken back", () => {
  const here = drawn([kept("a")], [change("a", ["river"])]);
  assert.match(here, /已保存在「河岸 &lt;放映会&gt;」。开启互通后，个人空间也可能读取。/u); assert.deepEqual(acts(here), ["show", "everywhere", "undo"]);
  const wide = drawn([kept("a")], [change("a", ["*"], { undoable: false })]);
  assert.match(words(wide), /适用于所有空间。/u); assert.deepEqual(acts(wide), ["show", "undo"], "nothing left to widen");
  assert.match(words(drawn([kept("a")], [change("a", [PERSONAL_SPACE_PROJECT_ID])])), /已保存在个人空间。已开启互通的项目也可能读取。/u);
  assert.match(words(drawn([kept("a")], [change("a", ["river", "boat"])])), /适用于 2 个项目。/u);
  assert.match(words(drawn([kept("a")], [change("a", ["boat"])])), /适用于 1 个项目。/u, "moved to another project, it is not said to be in this one");
  assert.match(words(drawn([kept("a")], [change("a", undefined)])), /已保存在「/u, "not read just now, it is where it was kept");
});

test("gone or taken back it says so; what replaced another and changed since offers no way back; what kept nothing says nothing", () => {
  for (const one of [change("a", null), change("a", ["river"], { state: "undone" })]) { const html = drawn([kept("a")], [one]); assert.match(words(html), /这次更改当前未生效。/u); assert.deepEqual(acts(html), []); }
  assert.deepEqual(acts(drawn([kept("a")], [change("a", ["river"], { kind: "replaced", undoable: false })])), ["show", "everywhere"]);
  assert.equal(drawn([kept("a")], []), "", "it was there already: nothing changed");
  assert.equal(drawn([{ ...kept("a"), verb: "memory-forget" } as AssistantActivity, { ...kept("b"), memory_id: undefined } as AssistantActivity], [change("a", ["river"]), change("b", ["river"])]), "");
});

test("taken back, the same line brings it back until its minute is over; an answer that fails loses neither", async () => {
  const sent: string[] = [], timers: (() => void)[] = [], told: string[] = []; let fail = false, reloads = 0;
  const { memoryAck: draw, memoryAnswers } = browserModule("assistant/memory-ack", { t: { text: pageText("zh") }, Intl, URL, crypto, encodeURIComponent, document: { dispatchEvent: (event: { type: string }) => { told.push(event.type); } }, CustomEvent,
    window: { setTimeout: (run: () => void) => { timers.push(run); } },
    molisWorkRequest: async (path: string) => { sent.push(path); if (fail) throw new Error("offline"); return { forget_id: "gone-1", until: new Date(Date.now() + 60_000).toISOString() }; } }) as typeof import("../apps/workbench/src/browser/assistant/memory-ack.js");
  const one = change("a", ["river"]), gone = change("a", null), line = (now: AssistantMemoryChange) => acts(draw([kept("a")], { work: { scope: { project_id: "river" } } as never, memory_changes: [now] }, "河岸"));
  const { takeBack, keepAfterAll } = memoryAnswers({ session: { view: { work: { scope: { project_id: "river" } } } } as never, host: { route: (path: string) => path } as never, reload: async () => { reloads++; } });
  await takeBack(one);
  assert.deepEqual([line(gone), reloads, told], [["again"], 1, ["molis-work:memory-changed"]]);
  fail = true; await assert.rejects(keepAfterAll(one), /offline/); assert.deepEqual(line(gone), ["again"]);
  fail = false; await keepAfterAll(one); assert.match(sent.at(-1)!, /\/forget\/gone-1\/undo$/); assert.deepEqual(line(one), ["show", "everywhere", "undo"]);
  await takeBack(one); timers.at(-1)!(); assert.deepEqual(line(gone), []);
});
