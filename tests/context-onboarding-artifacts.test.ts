import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { importArtifactDocument } from "@molis-ai/molis-work-module-artifacts";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { libraryAssets, withBody } from "./fixtures/artifacts.js";

test("original file snapshots retain bytes in exact project versions, retry is idempotent, invalid originals never persist", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-onboarding-artifacts-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const storage = new LocalProjectDatabase(":memory:"), project = new GoalProjectApplication(storage);
  // The library holds one Goals board (batch 109-1); the Artifacts versions still name their project, so project-b is only a root row.
  project.initializeBoard({ project_id: "project-a", actor_id: "fixture", idempotency_key: "project-a" });
  storage.db.prepare("INSERT INTO project_root (project_id, created_at) VALUES (?, ?)").run("project-b", new Date().toISOString());
  const artifacts = openProjectVersionStores(storage).artifacts;
  const ports = { projectId: "project-a", actorId: "fixture", ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "", artifacts, assets: libraryAssets(home),
    readExternal: async (): Promise<never> => { throw Error("unexpected external request"); }, readHtml: () => ({ title: "", content: "" }) };
  const original = { filename: "brief.pdf", mime: "application/pdf", data_base64: Buffer.from([37, 80, 68, 70, 0, 255]).toString("base64") };
  const input = { source: "file", filename: "material.md", source_id: "onboarding:fixture:brief", content: "Extracted words", original_file: original };
  try {
    const first = await importArtifactDocument(input, ports);
    const { made_version_uuid: _made, ...kept } = first as typeof first & { made_version_uuid?: string };
    assert.deepEqual(await importArtifactDocument(input, ports), { ...kept, reused: true }, "nothing was made, so there is nothing to take back");
    const record = artifacts.query.getArtifactVersion("project-a", first)!;
    assert.deepEqual((withBody(home, record).payload as any).original_file, original);
    const second = await importArtifactDocument({ ...input, content: "New extraction", original_file: { ...original, data_base64: Buffer.from("new bytes").toString("base64") } }, ports);
    assert.equal(second.artifact_id, first.artifact_id); assert.equal(second.version, 2);
    assert.deepEqual(artifacts.query.getArtifactVersion("project-a", first), record);
    const other = await importArtifactDocument(input, { ...ports, projectId: "project-b" });
    assert.notEqual(other.artifact_id, first.artifact_id); assert.equal(artifacts.query.getArtifactVersion("project-a", other), null);
    for (const [file, text_key] of [
      [{ ...original, filename: "../outside.pdf" }, "workbench.native-folder-files.file-name-isnt-valid"],
      [{ ...original, data_base64: "%%%" }, "common.error.invalid"],
      [{ ...original, data_base64: Buffer.alloc(6_000_001).toString("base64") }, "workbench.artifacts.error.original-invalid"],
    ] as const) {
      await assert.rejects(importArtifactDocument({ ...input, original_file: file }, ports), { code: "artifacts.document.original_invalid", text_key });
    }
    assert.equal(artifacts.query.listArtifactVersions("project-a", first.artifact_id).length, 2);
  } finally { storage.close(); }
});
