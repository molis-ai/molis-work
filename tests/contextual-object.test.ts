import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openJellyStore } from "./fixtures/plugin-home-stores.js";
import { openTestHome } from "./fixtures/test-home.js";

// 119-4: what is dragged by a tab or a row is an object of its plugin. Jelly's page opens two kinds, so its owner is asked which one an
// id is; a file in Git is no object, and nothing is made up for it.
test("an item of a page that opens several kinds is named by the owner that reads it; what no owner reads is not named", { timeout: 90_000 }, async t => {
  const { home, web, createProject } = await openTestHome(t), [jelly, git] = [builtinPluginUuid("jelly"), builtinPluginUuid("git")];
  const { project_id } = await createProject("拖放", [jelly, git]), at = new Date().toISOString(), [note, item] = [randomUUID(), randomUUID()];
  const ask = async (surface: string, id: string) => (await web.post<{ object: unknown }>(`/projects/${project_id}/api/contextual/object`, { surface, id })).object;
  assert.equal(await ask(jelly, note), null, "not there yet");
  const store = openJellyStore(home, project_id);
  try {
    store.write(rows => {
      rows.insert("note", { id: note, title: "场地", body: "东门 17:30 开放", body_marks: [], other_title: null, day: null, revision: 1, created_at: at, updated_at: at });
      rows.insert("item", { id: item, title: "布置东门", kind: "task", category_id: "uncategorized", notes: "", completed_at: null, revision: 1, created_at: at, updated_at: at,
        start_date: "2026-12-23", end_date: "2026-12-23", start_time: null, end_time: null, time_zone: null, reminder_minutes: null });
    });
  } finally { store.close(); }
  assert.deepEqual([await ask(jelly, note), await ask(jelly, item)], [{ kind: "jelly_note", plugin_id: jelly }, { kind: "jelly_item", plugin_id: jelly }]);
  assert.deepEqual([await ask(jelly, randomUUID()), await ask(git, "src/index.ts"), await ask("elsewhere", note)], [null, null, null]);
});
