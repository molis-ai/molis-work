import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog, openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  LocalPersonalSync, LocalProjectDatabase, artifactSyncSelection, createPersonalArtifactRegistration, serveSpaceSync,
} from "@molis-ai/molis-work-app-local-host/testing";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { ArtifactsModule, ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { personalSyncFixture } from "./fixtures/personal-sync-coordinator.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";

async function resolutionUrl(t: TestContext, service: LocalPersonalSync, spaceId: string) {
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    const locale = request.headers["accept-language"];
    assert.ok(locale === "zh" || locale === "en" || locale === "ja");
    void runWithLocale(locale, () => serveSpaceSync({ request, response, url, spaceId, local: false, service: async () => service }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/sync/resolve";
}

function versionNumbers(value: unknown) {
  return (value as { artifact: { versions: { version: number }[] } }).artifact.versions.map(v => v.version);
}

for (const kind of ["placeholder", "owner", "late placeholder", "portable"] as const) {
  test("Library sync compares and replaces only portable versions (" + kind + ")", async t => {
    const f = personalSyncFixture(t), check = () => {};
    const { spaceId } = f.space;
    const project = await withMolisWorkProjectCatalog({ homeDirectory: f.homes[0] }, c =>
      c.createProject({ display_name: "Snapshots", actor_id: "alice" }));
    const target = await withMolisWorkProjectCatalog({ homeDirectory: f.homes[1] }, c =>
      c.ensureSyncedProject({ project_id: project.project_id, display_name: project.display_name, actor_id: "alice" }, check));
    const device = async (home: string) => {
      // Keep the catalog open throughout this session. Closing the owner would end an active sync cycle.
      const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
      const { registration } = createPersonalArtifactRegistration(home, spaceId, "alice", check, async (_options, read) => read(catalog));
      const sync = new LocalPersonalSync({
        home, spaceId, endpoint: "https://sync.example", fetch: f.transport, registrations: [registration],
        authority: { signal: new AbortController().signal, assertCurrent: check, accessToken: async () => "synthetic-only" },
      }, { home, check, available: () => "", projectJournals: new Set() });
      t.after(() => { sync.close(); catalog.close(); });
      return sync;
    };
    const source = await device(f.homes[0]!), destination = await device(f.homes[1]!);
    const library = (path: string) => {
      const db = new LocalProjectDatabase(path, { existingOnly: true });
      t.after(() => db.close());
      return new ArtifactsModule({ db: db.db, appendEvent: e => db.appendEvent(e), eventCursor: id => db.eventCursor(id) });
    };
    const a = library(project.database_path), b = library(target.database_path);
    const producer = { plugin_id: "db155760-96b5-4c7f-aa1c-ce05ad88f8c4" };
    const artifact_id = ownerLineId(producer.plugin_id, "document", "trial-report");
    const base = {
      project_id: project.project_id, actor_id: "alice", artifact_id, schema_version: 1,
      artifact_type_id: "d91a8c21-a846-4afb-8463-25cf375569c2", title: "Notes", media_type: "application/json", producer,
      origin: { kind: "imported" as const, file_name: "notes.json" },
    };
    const remote = await keepLibraryVersion(f.homes[0]!, a, { ...base, version: 1, payload: { text: "Their version" } });
    const original = await keepLibraryVersion(f.homes[1]!, b, { ...base, version: 1, payload: { text: "This device" } });
    const addLocalOnly = () => {
      const id = randomUUID();
      b.commands.registerVersion({
        ...base, version: 2, version_uuid: id,
        content: {
          kind: "reference", content_ref: kind === "owner" ? id : "unavailable://" + id,
          ...(kind === "owner" ? {} : { available: false }),
          digest: original.artifact.content_digest, size_bytes: original.artifact.size_bytes,
        },
      });
    };
    if (kind === "portable") {
      await keepLibraryVersion(f.homes[1]!, b, { ...base, version: 2, payload: { text: "Second portable version" } });
    } else if (kind !== "late placeholder") addLocalOnly();

    await source.save({ spaceId, revision: 0, selections: [artifactSyncSelection] });
    await source.run();
    assert.equal(source.status().error, null);
    await destination.run();
    const key = JSON.stringify([project.project_id, "artifact", artifact_id]), namespace = syncNamespace(artifactSyncSelection);
    const view = destination.inspectConflict(namespace, key);
    assert.ok(view);
    const compared = kind === "portable" ? [1, 2] : [1];
    assert.deepEqual(versionNumbers(view.local), compared);
    if (kind === "late placeholder") addLocalOnly();
    const list = () => b.query.listArtifactVersions(project.project_id, artifact_id);
    const before = list();
    assert.deepEqual(before.map(row => row.version), [1, 2]);

    const url = await resolutionUrl(t, destination, spaceId);
    const choose = (choice: "local" | "remote", language: string) => fetch(url, {
      method: "POST", headers: { "accept-language": language },
      body: JSON.stringify({ namespace, key, choice, spaceId, revision: view.revision, state: view.state }),
    });
    if (kind === "portable") {
      assert.equal((await choose("remote", "en")).status, 200);
      assert.deepEqual(list().map(v => v.version_uuid), [remote.artifact.version_uuid]);
    } else {
      for (const language of ["zh", "en", "ja"]) {
        const response = await choose("remote", language);
        assert.equal(response.status, 409);
        const refusal = await response.json();
        assert.equal(refusal.code, "artifacts.sync_local_versions");
        assert.equal(refusal.error, readWorkbenchText("workbench.artifacts.error.sync-local-versions", language));
        assert.deepEqual(list(), before);
        assert.equal(destination.inspectConflict(namespace, key)?.state, view.state);
        assert.deepEqual(destination.recoveries(namespace), []);
      }
      assert.equal((await choose("local", "zh")).status, 200);
      assert.deepEqual(list(), before);
    }
    assert.equal(destination.inspectConflict(namespace, key), null);
    assert.deepEqual(f.retained.map(row => versionNumbers(row.mutation.value)), [compared]);
  });
}
