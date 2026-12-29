import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createJellyActionHandlers, jellyManifest as manifest, jellySearchActions, jellyActions } from "@molis-ai/molis-work-plugin-jelly";
import { noteRest } from "../plugins/native/jelly/dist/ui.js";
import { openJellyStore } from "./fixtures/plugin-home-stores.js";

test("the directory shows only notes by last edit with the same Markdown title as the notes tab", async t => {
  const home = await mkdtemp(join(tmpdir(), "jelly-directory-"));
  const db = openJellyStore(home);
  t.after(async () => { db.close(); await rm(home, { recursive: true, force: true }); });
  const handlers = createJellyActionHandlers({ read: db.read, write: async run => db.write(run) }, { invalidate() {} });
  const id = manifest.plugin_uuid;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...new Set(manifest.actions!.flatMap(action => action.action.permissions))] },
    plugins: [{
    id, actions: manifest.actions!.map(action => ({ ...action, provider: { kind: "plugin", title: "jelly", provider_id: id }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input),
  }],
  });
  const old = "2026-09-10T12:00:00Z", recent = "2026-09-11T12:00:00Z";
  db.write(store => {
    const note = { day: null, revision: 1, created_at: old, other_title: null, body_marks: [] };
    store.insert("note", { ...note, id: "a", title: "Ideas", body: "New", updated_at: old });
    store.insert("note", { ...note, id: "b", title: "", body: "# **Draft**", day: "2026-09-11", updated_at: recent });
    store.insert("item", { id: "c", title: "Call", kind: "event", category_id: "uncategorized", time_zone: "UTC",
      start_date: "2026-09-11", end_date: "2026-09-11", start_time: null, end_time: null, notes: "", reminder_minutes: null,
      created_at: recent, updated_at: recent, revision: 1, completed_at: null });
  });
  const list = await boundActions.invoke(jellySearchActions.directoryList, { limit: 10 });
  assert.ok(jellySearchActions.directoryList.action.output_schema);
  assertActionInput(jellySearchActions.directoryList.action.output_schema, list);
  assert.deepEqual(list, { tools: { page: "notes", search: { key: "jelly.notes.search" },
      add: { label: { key: "jelly.intake.note.verb" }, target: "intake", id: "note" } },
    sections: [{
    title_text: { key: "jelly.tab.notes" }, rows: [{ id: "b", title: "Draft", kind: "jelly_note", view: "notes" }, { id: "a", title: "Ideas", kind: "jelly_note", view: "notes" }],
  }], more: 0 });
  const found = await boundActions.invoke(jellySearchActions.directoryList, { limit: 1, search: "NEW" });
  assert.deepEqual(found.sections.flatMap(section => section.rows.map(row => row.id)), ["a"], "a note is searchable by its text as on the notes page");

  // JPRV-03 Both surfaces read the same first line, with operators and identifiers left intact.
  const long = "文".repeat(220);
  for (const [title, first, rest, name, after = rest] of [
    ["", "#4518 2*3 > CAM_A", "2*3*4 > 5 & <x>", "#4518 2*3 > CAM_A"],
    ["", "# **Draft**", "Version_1 > 0", "Draft"],
    ["", "# #4518", "内容", "#4518"],
    ["# 原名", "# 原名", "<your name> & CAM_A", "# 原名"],
    ["Plan", "Planet", "Earth", "Plan", "Planet Earth"],
    ["", long, "另一行", long, ""],
  ]) {
    const body = first + "\n" + rest;
    const { note } = await boundActions.invoke(jellyActions.saveNote, { title, body });
    const directory = await boundActions.invoke(jellySearchActions.directoryList, { limit: 10 });
    const row = directory.sections.flatMap(group => group.rows).find(row => row.id === note.id);
    const summary = (await boundActions.invoke(jellyActions.notes, {})).items.find(row => row.id === note.id)!;
    assert.equal(row?.title, name);
    assert.equal(summary.name, name);
    assert.equal(noteRest(summary), after);
    assert.equal((await boundActions.invoke(jellyActions.note, { id: note.id })).note.body, body);
  }
});
