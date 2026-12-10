import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTextForTest, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { todoManifest, todoWorkEvents } from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";

// The work line's Todo events are put in the person's language from Todo's own pack; what the person typed (who they wait on) goes in as
// written. The state comes from the todo's fields, never from words that look like it.
const pack = (locale: string) => JSON.parse(readFileSync(new URL(`../plugins/native/todo/locales/${locale}.json`, import.meta.url), "utf8"));
const HAN = /\p{Script=Han}/u;

test("Todo work events speak the reader's language and keep the person's own words", t => {
  t.after(installTextForTest({ locale: "en", packs: [pack("zh"), pack("en")], owners: [pluginTextOwner(todoManifest)] }));
  const home = mkdtempSync(join(tmpdir(), "todo-work-events-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = new Date(2026, 8, 28, 10, 30);
  const store = openTodoStore(home, () => now);
  t.after(() => store.close());
  const access = { actor: "user", actorId: "web-user" } as const;
  const who = "王老师 <team> & co";
  const waiting = store.create({ title: "Contract", due_date: "2026-09-28", status: "waiting", waiting: { who, what: "signature", follow_up_on: null } }, access).item;
  const overdue = store.create({ title: "Report", due_date: "2026-09-20", due_time: "09:00" }, access).item;
  const planned = store.create({ title: "Plan", planned_date: "2026-09-28" }, access).item;
  // Looks like an event, is not one: the words say "due today, still waiting", the fields carry no date and no waiting.
  const lookalike = store.create({ title: "今天截止，还在等别人", notes: "约定今天跟进 张三" }, access).item;

  const events = todoWorkEvents(store, { actor: "other", actorId: "home" }, now);
  const byId = new Map(events.map(event => [event.subject.id, event]));
  assert.deepEqual([...byId.keys()].sort(), [waiting.id, overdue.id, planned.id].sort());
  assert.equal(byId.has(lookalike.id), false);

  const waitingEvent = byId.get(waiting.id)!;
  assert.ok(waitingEvent.summary.includes(who), `the person's words go in unchanged: ${waitingEvent.summary}`);
  for (const event of [byId.get(overdue.id)!, byId.get(planned.id)!]) {
    for (const words of [event.summary, event.content, event.open?.label ?? "", ...event.facts.flat()]) assert.equal(HAN.test(words), false, words);
  }
  assert.equal(byId.get(overdue.id)!.needs_attention, true);
  assert.notEqual(byId.get(overdue.id)!.summary, byId.get(planned.id)!.summary);
});
