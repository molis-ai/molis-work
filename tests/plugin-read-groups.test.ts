// PWA-148 (batch 18 P0): a Manifest's `read_groups` (specs/proactive-assistant/schedule-task-reads.md §3.2, decided 2026-11-05). A group is
// one switch a person turns on to let another plugin's background task read this plugin's data, so it may hold only what such a task
// can be given: the plugin's own actions, offered to agents, read-only (a query whose effect is `read`), each in one group. Every rule
// has a Manifest that passes and one that breaks only that rule, with what the author is told written out.
import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assertPageWords } from "./fixtures/page-text.js";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { jellyManifest } from "@molis-ai/molis-work-plugin-jelly";
import { scheduleActions, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";

type Part = Record<string, unknown>;

function action(id: string, operation: "query" | "command", over: Part = {}, _version = 1): Part {
  return {
    capability_id: id, operation,
    action: { title: id, description: id, kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", permissions: [], subject_kinds: [],
      audiences: ["user", "agent"], input_schema: { type: "object" }, ...over },
  };
}

const calendar = action("notes.calendar.list", "query");
const search = action("notes.search", "query");
const group = (over: Part = {}): Part => ({ group_id: "calendar", title: "日历", description: "日历事项与进展", actions: ["notes.calendar.list"], ...over });
const problems = (groups: unknown, actions: unknown[] = [calendar, search]) => manifestProblems(declarationManifest({ actions, read_groups: groups }));

test("read groups of the plugin's own read-only agent queries parse, and a Manifest without groups is unchanged", () => {
  assert.equal(problems([group(), group({ group_id: "notes", title: "笔记", description: "笔记全文", actions: ["notes.search"] })]), "");
  assert.equal(manifestProblems(declarationManifest({ actions: [calendar] })), "");
  const parsed = parsePluginManifest(declarationManifest({ actions: [calendar], read_groups: [group()] }));
  assert.deepEqual(parsed.read_groups, [group()]);
});

test("read_groups is a non-empty list of objects with only the four fields", () => {
  assert.equal(problems([]), "read_groups must declare at least one group; omit it otherwise");
  assert.equal(problems({ calendar: group() }), "read_groups must declare at least one group; omit it otherwise");
  assert.equal(problems(["calendar"]), "Each entry in read_groups must be an object");
  assert.equal(problems([group({ default_on: true })]), "Unknown fields in read_groups: default_on");
});

test("a group has a stable id of its own, a title and a line saying what it contains", () => {
  assert.equal(problems([group({ group_id: "Calendar" })]), "read_groups group_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)");
  assert.equal(problems([group({ group_id: "1st" })]), "read_groups group_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)");
  // A group without a usable id is named by its place in the list, so its other problems still say which one.
  assert.equal(problems([group(), group({ group_id: 7, title: "", actions: ["notes.search"] })]),
    "read_groups group_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)；Read group group #2 requires a title (at most 80 chars)");
  assert.equal(problems([group(), group({ actions: ["notes.search"] })]), "Duplicate read_groups group_id: calendar");
  assert.equal(problems([group({ title: " " })]), "Read group calendar requires a title (at most 80 chars)");
  assert.equal(problems([group({ description: "" })]), "Read group calendar requires a description (at most 200 chars)");
  assert.equal(problems([group({ description: "长".repeat(201) })]), "Read group calendar requires a description (at most 200 chars)");
});

test("a group lists at least one of the plugin's own declared actions, and an action is in one group only", () => {
  assert.equal(problems([group({ actions: [] })]), "Read group calendar must list at least one action");
  assert.equal(problems([group({ actions: ["todo.items.list"] })]), "Read group calendar may only list actions declared by this plugin: todo.items.list");
  assert.equal(problems([group(), group({ group_id: "notes", actions: ["notes.calendar.list"] })]), "Action notes.calendar.list may only belong to one read group");
  assert.equal(problems([group({ actions: ["notes.calendar.list", "notes.calendar.list"] })]), "Read group calendar lists action notes.calendar.list more than once");
});

test("only a read-only query offered to agents may be in a group", () => {
  assert.equal(problems([group()], [action("notes.calendar.list", "query", { audiences: ["user"] })]),
    "Action notes.calendar.list in read group calendar must include the agent audience");
  assert.equal(problems([group({ actions: ["notes.add"] })], [action("notes.add", "command")]),
    "Read group calendar may only contain read-only queries; notes.add is not");
  // A query that declares a write effect (the Home's aggregate test, S-49) is not read-only either.
  assert.equal(problems([group()], [action("notes.calendar.list", "query", { effect: "local_write" })]),
    "Read group calendar may only contain read-only queries; notes.calendar.list is not");
});


test("a malformed Manifest is refused as a Manifest, never by a TypeError from the read group checks", () => {
  // An action that is not an object, and one with no metadata: the action checks report them; a group naming them is refused too.
  const told = problems([group({ actions: ["notes.calendar.list", "notes.search"] })], [null, { capability_id: "notes.calendar.list", operation: "query" }, search]);
  assert.ok(told.includes("Action notes.calendar.list in read group calendar must include the agent audience"), told);
  assert.ok(told.includes("Read group calendar may only contain read-only queries; notes.calendar.list is not"), told);
  assert.ok(!told.includes("notes.search"), told);
});

// PWA-148 (moved here from the Schedule task grant tests): the read groups the five plugins declare, as the batch decided them (§3.2,
// 2026-11-05): 日程 is Jelly's calendar and Schedule's reminders, not notes. Each Manifest is accepted as it is read.
const MANIFESTS: Record<string, PluginManifest> = { todo: todoManifest, inbox: inboxManifest, goals: goalsManifest, jelly: jellyManifest, schedule: scheduleManifest };
const EXPECTED: Record<string, Record<string, string>> = {
  todo: { todo: "待办" }, inbox: { inbox: "来信" }, goals: { goals: "目标" },
  jelly: { calendar: "日历", notes: "随手记" }, schedule: { reminders: "提醒", operations: "定时操作" },
};

test("PWA-148 the five plugins declare their read groups, and each Manifest is accepted as it is read", () => {
  for (const [name, manifest] of Object.entries(MANIFESTS)) {
    const groups = manifest.read_groups ?? [];
    assert.deepEqual(Object.fromEntries(groups.map(entry => [entry.group_id, entry.title])), EXPECTED[name], `${name}'s groups`);
    // The SDK's checks run when the Manifest is read: only the plugin's own agent-audience read-only queries, each in one group.
    assert.deepEqual(parsePluginManifest(JSON.parse(JSON.stringify(manifest))).read_groups, groups, `${name} parses with its groups`);
    for (const entry of groups) {
      assert.ok(entry.description.trim(), `${name}/${entry.group_id} says what it contains`);
      for (const id of entry.actions) {
        for (const declared of (manifest.actions ?? []).filter(item => item.capability_id === id)) {
          assert.ok(declared.action.audiences.includes("agent") && declared.operation === "query" && declared.action.effect === "read", `${id} reads only`);
        }
      }
    }
  }
});

test("PWA-148 日程 is Jelly's calendar and Schedule's reminders: notes, and other plugins' scheduled operations, are groups of their own", () => {
  const jelly = new Map(jellyManifest.read_groups!.map(entry => [entry.group_id, entry.actions]));
  assert.deepEqual([...jelly.get("calendar")!].sort(), ["jelly.calendar.list", "jelly.item.get", "jelly.item.subject.read"]);
  for (const id of ["jelly.note.days", "jelly.note.list", "jelly.note.get", "jelly.note.subject.read", "jelly.content.read"]) {
    assert.ok(jelly.get("notes")!.includes(id), `${id} is a note read`);
    assert.ok(!jelly.get("calendar")!.includes(id), `and not in the calendar`);
  }
  // `schedule.tasks.list` carries other plugins' scheduled operations with their original input: it is not part of 日程.
  const schedule = new Map(scheduleManifest.read_groups!.map(entry => [entry.group_id, entry.actions]));
  assert.ok(schedule.get("operations")!.includes(scheduleActions.list.capability_id));
  assert.deepEqual(schedule.get("reminders"), [scheduleActions.reminders.capability_id]);
  for (const id of [scheduleActions.list.capability_id, scheduleActions.searchEntries.capability_id, scheduleActions.subject.capability_id]) {
    assert.ok(!schedule.get("reminders")!.includes(id), `${id} is not read through 提醒`);
  }
  const reminders = scheduleManifest.actions!.find(declared => declared.capability_id === scheduleActions.reminders.capability_id)!;
  assert.equal(reminders.operation, "query");
  assert.ok(reminders.action.audiences.includes("agent"));
  assert.deepEqual(reminders.action.audiences, scheduleActions.list.action.audiences, "offered to the same callers as the task list");
  assert.equal(reminders.action.effect, "read");
});

test("PWA-148 every group's words have their English in the plugin's own translations", () => {
  for (const [name, manifest] of Object.entries(MANIFESTS)) {
    const prefix = pluginTextOwner(manifest).prefix;
    assertPageWords(name, (manifest.read_groups ?? []).flatMap(entry =>
      ["title", "description"].map(field => `${prefix}.read-group.${entry.group_id}.${field}`)));
  }
});
