import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { jellyActions, JELLY_ACTION_PERMISSIONS, JELLY_PLUGIN_ID } from "@molis-ai/molis-work-plugin-jelly";
import { bindDatabaseSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { openJellyStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";

test("B112-06 SLIM-05: idempotent CREATE TABLE IF NOT EXISTS recovers renamed Jelly tables while C-11 foreign space still refuses intact", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Jelly mismatch", [builtinPluginUuid("jelly")]);
  const projectId = project.project_id;
  await f.host.closeProject(project.reference);
  openJellyStore(f.home, projectId).close();
  const file = partitionLibraryFile(f.home, projectId, JELLY_PLUGIN_ID);
  const db = new DatabaseSync(file);
  try { db.exec("DROP TABLE jelly_items"); } finally { db.close(); }

  const pagePath = `/projects/${encodeURIComponent(projectId)}/?openPlugin=${JELLY_PLUGIN_ID}`;
  const response = await f.request(pagePath, { headers: { accept: "text/html" } });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.doesNotMatch(html, /data-owner-unavailable="structure_mismatch"/u);
  const client = bindActionClient(f.host.actionClient(project.reference), () => person(JELLY_ACTION_PERMISSIONS, projectId));
  const range = { start: "2026-09-01", end: "2026-09-30" };
  assert.deepEqual((await client.invoke(jellyActions.calendar, range)).items, []);

  // C-11: replacing Jelly's partition library with a foreign storage space refuses Jelly with zero byte mutations.
  await f.host.closeProject(project.reference);
  const foreign = new DatabaseSync(file);
  try {
    foreign.exec("DELETE FROM molis_storage_space");
    bindDatabaseSpace(foreign, personalStorageSpace("https://auth.example.test", "work", "foreign-user"));
    foreign.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally { foreign.close(); }
  const before = readFileSync(file);
  await assert.rejects(client.invoke(jellyActions.calendar, range), { code: "actions.missing" });
  assert.deepEqual(readFileSync(file), before, "foreign-space Jelly library is left byte-identical");
});
