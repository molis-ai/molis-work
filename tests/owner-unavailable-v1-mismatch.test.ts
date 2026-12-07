import assert from "node:assert/strict";
import { readFileSync, renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { jellyActions, JELLY_ACTION_PERMISSIONS, JELLY_PLUGIN_ID } from "@molis-ai/molis-work-plugin-jelly";
import { openJellyStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";

test("B112-06 Clean v1 names a structure mismatch and can restart after the person moves the old file", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Jelly mismatch", ["jelly"]);
  const projectId = project.project_id;
  // Ensure Jelly's partition library exists, close the project cleanly, then introduce a schema mismatch offline.
  await f.host.closeProject(project.reference);
  openJellyStore(f.home, projectId).close();
  const file = partitionLibraryFile(f.home, projectId, JELLY_PLUGIN_ID);
  const db = new DatabaseSync(file);
  try { db.exec("ALTER TABLE jelly_notes RENAME TO old_notes"); } finally { db.close(); }
  const original = readFileSync(file);

  const pagePath = `/projects/${encodeURIComponent(projectId)}/?openPlugin=jelly`;
  const assertMismatchPage = async () => {
    const response = await f.request(pagePath, { headers: { accept: "text/html" } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /data-project-plugin-unavailable/u);
    assert.match(html, /data-owner-unavailable="structure_mismatch"/u);
    assert.match(html, new RegExp(`href="${pagePath.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}"`, "u"));
    assert.match(html, /数据结构.*备份/u);
    assert.deepEqual(readFileSync(file), original, "the mismatched library file is left untouched");
  };

  await assertMismatchPage();
  const client = bindActionClient(f.host.actionClient(project.reference), () => person(JELLY_ACTION_PERMISSIONS, projectId));
  await assert.rejects(client.invoke(jellyActions.notes, {}));
  // Reloading while the mismatched file is still in place reports the same mismatch and keeps the file untouched.
  await assertMismatchPage();

  // Moving the mismatched file aside lets the next reload start Jelly cleanly on a fresh database.
  renameSync(file, file + ".backup");
  const recovered = await f.request(pagePath, { headers: { accept: "text/html" } });
  assert.equal(recovered.status, 200);
  const recoveredHtml = await recovered.text();
  assert.doesNotMatch(recoveredHtml, /data-owner-unavailable="structure_mismatch"/u);
  const result = await client.invoke(jellyActions.notes, {});
  assert.deepEqual(result, { items: [], next_cursor: null });
  assert.deepEqual(readFileSync(file + ".backup"), original, "the moved backup keeps the exact original bytes");
});
