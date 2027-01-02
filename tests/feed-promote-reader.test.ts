import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { readFeedFrame } from "./workbench-renderer-fixture.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";

test("the Feed reader offers to turn a message into a goal only while the project has Goals", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-feed-promote-reader-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  let itemId: string;
  let projectId: string;
  try {
    const created = await catalog.createProject({ display_name: "读者", actor_id: "test" });
    projectId = created.project_id;
    if (!catalog.listProjectPlugins(projectId).includes(builtinPluginUuid("feed"))) catalog.addProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("feed"), actor_id: "test" });
    const store = new LocalProjectDatabase(catalog.getProject(projectId).database_path);
    try {
      const source = (await createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "Review external input" })).source;
      itemId = createLocalFeedApplication(store.db).ingestItem({ source, externalId: "reader", title: "Reader item", summary: "s", body: "b", priority: "high",
        occurredAt: "2026-09-08T00:00:00.000Z", attention: false }).item.item_id;
    } finally { store.close(); }
  } finally { catalog.close(); }
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const prefix = `/projects/${encodeURIComponent(projectId)}`;
    const detail = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}${prefix}/api/stage/${builtinPluginUuid("feed")}/objects/${encodeURIComponent(itemId)}?surface=persisted-detail`);
      assert.equal(response.status, 200);
      return readFeedFrame(response, prefix);
    };
    // PEQ-12: a new project does not enable Goals by default, so the Feed reader starts without that action.
    const initial = await detail();
    assert.doesNotMatch(initial, /data-feed-action="promote"/);
    for (const action of ["inbox", "save", "archive"]) assert.match(initial, new RegExp(`data-feed-action="${action}"`));
    // Once Goals is added to the project, the reader offers promotion.
    await withCatalog({ homeDirectory: home }, c => c.commit(() =>
      c.addProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("goals"), actor_id: "test" })));
    const withGoals = await detail();
    assert.match(withGoals, /data-feed-action="promote"/);
    for (const action of ["inbox", "save", "archive"]) assert.match(withGoals, new RegExp(`data-feed-action="${action}"`));
    // PEQ-01: Goals is removable like any other plugin; removing it hides promotion again.
    await withCatalog({ homeDirectory: home }, c => c.commit(() =>
      c.removeProjectPlugin({ project_id: projectId, plugin_id: builtinPluginUuid("goals"), actor_id: "test" })));
    const without = await detail();
    assert.doesNotMatch(without, /data-feed-action="promote"/);
    for (const action of ["inbox", "save", "archive"]) assert.match(without, new RegExp(`data-feed-action="${action}"`));
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
    rmSync(home, { recursive: true, force: true });
  }
});
