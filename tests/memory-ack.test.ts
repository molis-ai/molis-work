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
  const { takeBack, keepAfterAll } = memoryAnswers({ session: { signal: new AbortController().signal, curId: "river-chat", view: { work: { scope: { project_id: "river" } } } } as never, host: { route: (path: string) => path } as never, reload: async () => { reloads++; } });
  await takeBack(one);
  assert.deepEqual([line(gone), reloads, told], [["again"], 1, ["molis-work:memory-changed"]]);
  fail = true; await assert.rejects(keepAfterAll(one), /offline/); assert.deepEqual(line(gone), ["again"]);
  fail = false; await keepAfterAll(one); assert.match(sent.at(-1)!, /\/forget\/gone-1\/undo$/); assert.deepEqual(line(one), ["show", "everywhere", "undo"]);
  await takeBack(one); timers.at(-1)!(); assert.deepEqual(line(gone), []);
});

for (const late of ["first timer", "restore receipt", "another conversation"]) {
  test("the minute to keep a memory belongs to each request: " + late, async () => {
    let now = Date.parse("2026-12-01T12:00:00.000Z"), count = 0;
    const timers: { run(): void; at: number }[] = [], requests: string[] = [], reads: string[] = [];
    const wait = Promise.withResolvers<void>();
    const { memoryAck: draw, memoryAnswers } = browserModule("assistant/memory-ack", {
      t: { text: pageText("zh") }, Intl, URL, crypto, CustomEvent, document: new EventTarget(),
      Date: class extends Date { static override now() { return now; } },
      window: { setTimeout(run: () => void, delay: number) { timers.push({ run, at: now + delay }); } },
      molisWorkRequest: async (path: string) => {
        requests.push(path);
        if (path.endsWith("/undo")) {
          if (late === "restore receipt" && count === 1) await wait.promise;
          return {};
        }
        const result = { forget_id: "gone-" + ++count, until: new Date(now + 60_000).toISOString() };
        if (late === "another conversation" && count === 2) await wait.promise;
        return result;
      },
    }) as typeof import("../apps/workbench/src/browser/assistant/memory-ack.js");
    const work = (id: string) => ({ work_id: id, scope: { project_id: id } });
    const session = { signal: new AbortController().signal, curId: "river", view: { work: work("river") } };
    const select = (id: string) => { session.curId = id; session.view.work = work(id); };
    const { takeBack, keepAfterAll } = memoryAnswers({
      session: session as never, host: { route: (path: string) => path }, reload: async () => { reads.push(session.curId); },
    });
    const one = change("a", ["river"]);
    const line = (id: string) => acts(draw([kept(id)], { work: session.view.work as never, memory_changes: [change(id, null)] }, session.curId));

    await takeBack(one);
    now += 10_000;
    const restored = keepAfterAll(one);
    if (late === "restore receipt") {
      const duplicate = keepAfterAll(one);
      assert.equal(requests.length, 2, "the other button does not submit the same request again");
      await duplicate;
      now = timers[0]!.at;
      timers[0]!.run();
    }
    else await restored;
    now += 20_000;
    const second = takeBack(one);
    if (late === "another conversation") {
      const duplicate = takeBack(one);
      assert.equal(requests.length, 3);
      await duplicate;
      select("boat");
      wait.resolve();
      await second;
      assert.deepEqual(line("b"), []);
      assert.ok(!reads.includes("boat"));
      select("river");
    } else await second;
    assert.deepEqual(line("a"), ["again"]);
    if (late === "restore receipt") { wait.resolve(); await restored; }
    else { now = timers[0]!.at; timers[0]!.run(); }
    assert.ok(now < timers[1]!.at);
    assert.deepEqual(line("a"), ["again"]);
    await keepAfterAll(one);
    assert.deepEqual(requests, ["/forget", "/forget/gone-1/undo", "/forget", "/forget/gone-2/undo"].map(path => "/projects/river/api/memory" + path));
    assert.deepEqual(line("a"), []);
  });
}
