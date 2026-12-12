import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  LocalProjectDatabase,
  openProjectVersionStores,
} from "@molis-ai/molis-work-app-local-host";
import { openPagesStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

const TOKEN = "pages-project-binding-token-0123456789";

async function listen(homeDirectory: string): Promise<{ origin: string; close(): Promise<void> }> {
  const server = createMolisWorkWebServer({ homeDirectory, controlToken: TOKEN });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function headers(origin: string, key: string): HeadersInit {
  return {
    origin,
    "content-type": "application/json",
    "x-molis-work-control-token": TOKEN,
    "x-molis-work-idempotency-key": key,
  };
}

test("W5-01-PAGES-02 Host 路由里的项目与 query/body 不一致时，发布在写入前失败", async () => {
  const home = await mkdtemp(join(tmpdir(), "pages-project-binding-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const first = await catalog.createProject({ display_name: "项目 A", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: first.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" });
  const second = await catalog.createProject({ display_name: "项目 B", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: second.project_id, plugin_id: builtinPluginUuid("pages"), actor_id: "test" });
  catalog.close();
  const server = await listen(home);
  try {
    const created = await fetch(`${server.origin}/projects/${first.project_id}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages?project_id=${first.project_id}`, {
      method: "POST",
      headers: headers(server.origin, "pages-create-a"),
      body: JSON.stringify({ project_id: first.project_id, title: "只属于 A" }),
    });
    assert.equal(created.status, 200);
    const page = (await created.json() as { document: { id: string; version: number; fixed_ordinal: number } }).document;
    const mismatched = await fetch(`${server.origin}/projects/${first.project_id}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${page.id}/promote?project_id=${second.project_id}`, {
      method: "POST",
      headers: headers(server.origin, "pages-promote-mismatch"),
      body: JSON.stringify({ project_id: second.project_id }),
    });
    const mismatchBody = await mismatched.json() as { code?: string; error?: string };
    assert.equal(mismatched.status, 403);
    assert.equal(mismatchBody.code, "actions.scope_mismatch");
    const split = await fetch(`${server.origin}/projects/${first.project_id}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${page.id}/promote?project_id=${first.project_id}`, {
      method: "POST",
      headers: headers(server.origin, "pages-promote-split"),
      body: JSON.stringify({ project_id: second.project_id }),
    });
    assert.equal(split.status, 403);

    const pages = openPagesStore(home, first.project_id);
    try {
      const stored = pages.get(page.id);
      assert.equal(stored.version, page.version);
      assert.equal(stored.fixed_ordinal, 0);
      const library = openPartitionLibraryDatabase(home, first.project_id, builtinPluginUuid("pages"));
      try { assert.deepEqual(library.prepare("SELECT version_uuid FROM molis_fixed_versions WHERE object_id = ?").all(page.id), []); }
      finally { library.close(); }
    } finally {
      pages.close();
    }
    const elsewhere = openPagesStore(home, second.project_id);
    try { assert.equal(elsewhere.list().some((item) => item.id === page.id), false, "the other project's library holds none of it"); } finally { elsewhere.close(); }
    for (const project of [first, second]) {
      const database = new LocalProjectDatabase(project.database_path);
      try {
        const artifacts = openProjectVersionStores(database).artifacts.query;
        assert.deepEqual(artifacts.listArtifacts(project.project_id).filter(row => row.origin.kind === "pinned" && row.origin.subject.id === page.id), []);
      } finally {
        database.close();
      }
    }

    const promoted = await fetch(`${server.origin}/projects/${first.project_id}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${page.id}/promote?project_id=${first.project_id}`, {
      method: "POST",
      headers: headers(server.origin, "pages-promote-ok"),
      body: JSON.stringify({ project_id: first.project_id }),
    });
    assert.equal(promoted.status, 200);
    const again = await fetch(`${server.origin}/projects/${first.project_id}/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${page.id}/promote?project_id=${first.project_id}`, {
      method: "POST",
      headers: headers(server.origin, "pages-promote-again"),
      body: JSON.stringify({ project_id: first.project_id }),
    });
    assert.equal(again.status, 200);
    type Pin = { artifact: { version_uuid: string }; ordinal: number; recovered: boolean };
    const published = await promoted.json() as Pin, repeated = await again.json() as Pin;
    assert.deepEqual([published.ordinal, published.recovered], [1, false]);
    assert.deepEqual([repeated.artifact, repeated.ordinal, repeated.recovered], [published.artifact, 1, true]);
    const database = new LocalProjectDatabase(first.database_path);
    try {
      const query = openProjectVersionStores(database).artifacts.query;
      const found = query.getArtifactVersion(first.project_id, published.artifact);
      assert.equal(found?.version, 1);
      assert.ok(found?.origin.kind === "pinned" && found.origin.subject.id === page.id);
      assert.deepEqual(query.listArtifactVersions(first.project_id, found.artifact_id), [found]);
    } finally {
      database.close();
    }
  } finally {
    await server.close();
    await rm(home, { recursive: true, force: true });
  }
});
