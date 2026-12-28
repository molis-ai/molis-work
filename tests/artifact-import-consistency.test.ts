import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { DEMO_PROJECT_ID, LocalProjectDatabase, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { importArtifactDocument, withLibraryLine } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { importLocalArtifactDocument } from "../apps/local-host/dist/artifact-document-import.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { libraryAssets, withBody } from "./fixtures/artifacts.js";

async function project(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "import-consistency-"));
  const database = join(home, "project.db");
  seedBoard(database);
  const store = new LocalProjectDatabase(database);
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const { artifacts } = openProjectVersionStores(store);
  const ports = { projectId: DEMO_PROJECT_ID, actorId: LOCAL_PERSON_ACTOR_ID, ownerActorId: LOCAL_PERSON_ACTOR_ID, routePrefix: "", artifacts };
  return { home, ports };
}

test("an offered text file replaced after extraction cannot mix the first text with the second original", async t => {
  const { home, ports } = await project(t);
  const filename = "notes.txt", offeredPath = join(home, filename);
  const input = { source: "file", filename, original_file: { filename, mime: "text/plain" } };
  const first = Buffer.alloc(ARTIFACT_ORIGINAL_INLINE_MAX_BYTES + 1, 65), second = Buffer.alloc(first.length, 66);
  await writeFile(offeredPath, first);
  const attempt = (beforeSave?: () => Promise<void>) => runWithMolisWorkHome(home, () =>
    importLocalArtifactDocument(input, { ...ports, offeredPath, ...(beforeSave ? { beforeSave } : {}) }));
  let replaced = false;
  const pending = attempt(async () => {
    if (!replaced) { replaced = true; await writeFile(offeredPath, second); }
  });
  await assert.rejects(pending, { code: "artifacts.document.original_invalid", text_key: "workbench.artifacts.error.original-changed" });
  assert.equal(replaced, true);
  assert.deepEqual(ports.artifacts.query.listArtifacts(ports.projectId), []);
  assert.deepEqual(openAssetBlobStore(home).bytesByOwner(), []);
  const saved = await attempt();
  const payload = withBody(home, ports.artifacts.query.getArtifactVersion(ports.projectId, saved))!.payload as { content: string };
  assert.ok(payload.content === second.toString());
  assert.deepEqual(await attempt(), { ...saved, reused: true });
});

for (const mode of ["cancel", "revoke"] as const) test(`queued import checks for ${mode} before reusing an existing version`, async t => {
  const { home, ports } = await project(t);
  const input = { source: "file", filename: "memo.txt", content: "Already saved" };
  const base = { ...ports, assets: libraryAssets(home), readHtml: () => assert.fail(), readExternal: async () => assert.fail() };
  const saved = await importArtifactDocument(input, base);
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const lock = withLibraryLine(ports.projectId, saved.artifact_id, () => release.promise);
  let revoked = false;
  const controller = new AbortController();
  const denied = new Error("permission revoked");
  const pending = importArtifactDocument(input, { ...base, signal: controller.signal, beforeSave() {
    if (revoked) throw denied;
    ready.resolve();
  } });
  try {
    await ready.promise;
    await setImmediate(); // Let the checked import join the queue while the earlier writer still holds it.
    if (mode === "cancel") controller.abort();
    else revoked = true;
  } finally { release.resolve(); }
  await assert.rejects(pending, mode === "cancel" ? { name: "AbortError" } : error => error === denied);
  await lock;
  assert.deepEqual(await importArtifactDocument(input, base), { ...saved, reused: true });
});
