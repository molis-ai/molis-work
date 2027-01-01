import assert from "node:assert/strict";
import test from "node:test";
import { codingResultDocument } from "@molis-ai/molis-work-plugin-coding/contract";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { shelfManifest, shelfRuntimeActions } from "@molis-ai/molis-work-module-shelf/surface";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import {
  CHANGESET_REFERENCE, CHANGE_SET_MARKDOWN, PROJECT_ID, PROJECT_PATH, REPORT_BODY, REPORT_REFERENCE,
  callerFor, changeSetRecord, fakePlatform, handlerOf, reportOf, reportRecord, startShelf,
} from "./fixtures/coding-results.js";

/**
 * What Shelf makes of a Coding result once the host composes nothing: the version is read as Shelf, its text is Coding's own answer to a
 * consumed action, taken as it is, and Shelf adds the source and fingerprint beside it (specs/coding-plugin 验收 W5-01-CODING-07..12).
 */

// What the Host gives Shelf on each call (`copyOutTypes`): the types their producer marks `copy_out` (44B review P-07).
const CONSUMED = new Set(
  [...codingManifest.artifacts.produces, ...(codingManifest.process_items?.produces ?? [])].filter(type => type.copy_out === true).map(({ artifact_type_id }) => artifact_type_id),
);
const owner = callerFor({ audience: "user", principal: { kind: "human", entry: "workbench" } });
const source = (reference: typeof REPORT_REFERENCE, content_hash: string) => ({ project_id: PROJECT_ID, project_path: PROJECT_PATH, reference, producer_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_hash });

async function preview(platform: ReturnType<typeof fakePlatform>, reference: typeof REPORT_REFERENCE) {
  const { handlers } = await startShelf(platform);
  return handlerOf(handlers, shelfRuntimeActions.preview).handle(owner, { reference });
}

// The expectations below are fixed values: they were taken from the host's own composition (`codingShelfMaterial`) on these same fixtures
// before it was deleted, and the new path matched it byte for byte, key order included (the fingerprint hashes the source object's text).
// Batch 113 (BM-59..67): Shelf no longer writes a heading or disclaimer of its own into the copy; the text is Coding's answer alone.
// The producer is named by its UUID (batch 113 W1-c). Only the text and the fingerprints were taken again.
// BL-coding-changeset-diff-field (#2896) dropped the change set's unused `diff` field from the payload, so its content hash and
// fingerprint were taken again; the text is unchanged.
// Batch 111-3b: the content hash is read off the version's recorded digest, not its payload (a body the 成果库 keeps as an asset is not in
// the record), so the content hashes and fingerprints were taken again; both fixtures record the same digest. The text is unchanged.
// #4960 updated the unknown-execution wording (`Outcome unknown` -> `Outcome unconfirmed`), so the change set's fingerprint was taken again.
test("W5-01-CODING-07 the preview of a fixed report is the very copy the host used to compose: source and fingerprint, the text as Coding gave it", async () => {
  const platform = fakePlatform({ artifacts: [reportRecord()] }, CONSUMED);
  const copy = await preview(platform, REPORT_REFERENCE);
  assert.deepEqual(copy, {
    title: "已固定的原报告",
    text: REPORT_BODY,
    source: source(REPORT_REFERENCE, "0bf474896363505e5ea5e5d6ace8ebfb13a760a409b1fb467d428fc716f9f284"),
    fingerprint: "6df91e179ff62067fb38b6fe874f6e99a7fe24eb246761aa824ab0fed876db5e",
  });
  assert.deepEqual(Object.keys((copy as { source: object }).source), ["project_id", "project_path", "reference", "producer_plugin_id", "content_hash"]);
});

test("W5-01-CODING-08 the preview of a fixed change set is the very copy the host used to compose, down to the fence lengths", async () => {
  const platform = fakePlatform({ processItems: [changeSetRecord()] }, CONSUMED);
  assert.deepEqual(await preview(platform, CHANGESET_REFERENCE), {
    title: "这一轮的固定变更",
    text: CHANGE_SET_MARKDOWN,
    source: source(CHANGESET_REFERENCE, "0bf474896363505e5ea5e5d6ace8ebfb13a760a409b1fb467d428fc716f9f284"),
    fingerprint: "c96e386ada3fafce3e2b3b5ed09bd91b7374a47e2c0e0ed95813271202a3e433",
  });
});

test("W5-01-CODING-09 Audit #10 Coding declares the artifact-document role and Shelf discovers it through actions:invoke without pinning Coding's action id", () => {
  // The definition lives in Coding (`@molis-ai/molis-work-plugin-coding/contract`, PG-111) and tags the artifact-document role; Shelf discovers it via `actions:invoke` (`services.actions.dependencies`, Audit #10).
  assert.ok(codingManifest.actions?.some(row => Object.is(row, codingResultDocument)), "Coding's Manifest declares the contract's definition");
  const manifest = parsePluginManifest(JSON.parse(JSON.stringify(shelfManifest)));
  assert.ok(manifest.permissions.some(row => row.permission === "actions:invoke"), "Shelf declares actions:invoke for role discovery");
  for (const permission of codingResultDocument.action.permissions) {
    assert.ok(manifest.permissions.some(row => row.permission === permission), `Shelf's Manifest declares ${permission}`);
  }
  assert.deepEqual(shelfRuntimeActions.preview.action.audiences, ["user", "agent", "workflow", "mcp"], "Shelf's own actions are not changed");
});

test("P-07 Shelf names no plugin's types: Coding marks the report and the change set copy_out, and not its plan", () => {
  assert.deepEqual({ artifacts: shelfManifest.artifacts.consumes, process_items: shelfManifest.process_items }, { artifacts: [], process_items: undefined });
  assert.deepEqual([...CONSUMED].sort(), ["coding.report.v1", "workspace.run-changeset.v1"]);
});

test("SCC-03 W5-01-CODING-10 Shelf uses the platform's consumable list for the caller's project, and skips candidates whose producer declares no way to read them", async () => {
  const second = reportOf("session-b", "run-2");
  const foreign = reportOf("session-d", "run-4", { producer_plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" });
  const archived = reportOf("session-c", "run-3", { lifecycle_state: "archived" });
  const plan = changeSetRecord({ version_uuid: "f8f90e2e-894f-5e50-9ccd-2ed997fef10f", artifact_id: "coding-plan:session-a:run-1", artifact_type_id: "coding.plan.v1" });
  const platform = fakePlatform({ artifacts: [reportRecord(), second, foreign, archived], processItems: [changeSetRecord(), plan] }, CONSUMED);
  assert.equal(shelfManifest.ports, undefined, "Shelf wires no ports: it lists what the caller's project holds");
  const { handlers, asked } = await startShelf(platform);
  const listed = await handlerOf(handlers, shelfRuntimeActions.results).handle(owner, {});
  // The project's 成果库 versions first, then its process items, each in the order the platform lists them.
  assert.deepEqual(listed, { results: [
    { reference: REPORT_REFERENCE, version: 1, title: "已固定的原报告" },
    { reference: { version_uuid: second.version_uuid }, version: second.version, title: "报告 run-2" },
    { reference: CHANGESET_REFERENCE, version: 1, title: "这一轮的固定变更" },
  ] });
  // The list opens no body: the plan type is not one Shelf consumes, an archived version is not listed, and a foreign producer with no
  // registered document or preview role is skipped. A version that still will not read says so when it is previewed (W5-01-CODING-11).
  assert.deepEqual(asked, [], "listing asks no producer for text");
});

test("W5-01-CODING-11 a refusal of the platform or of Coding reaches the person in its own code, and a missing version is Shelf's own", async () => {
  const code = (platform: ReturnType<typeof fakePlatform>, reference: typeof REPORT_REFERENCE) => preview(platform, reference).then(() => "none", (error: { code?: string }) => error.code);
  assert.equal(await code(fakePlatform({ artifacts: [reportRecord({ lifecycle_state: "archived" })] }, CONSUMED), REPORT_REFERENCE), "artifacts.plugin_incompatible", "archived");
  assert.equal(await code(fakePlatform({ artifacts: [reportRecord({ availability: "unavailable", unavailable_reason: "原正文失效" })] }, CONSUMED), REPORT_REFERENCE), "artifacts.plugin_incompatible", "unavailable");
  assert.equal(await code(fakePlatform({}, CONSUMED), REPORT_REFERENCE), "shelf.unavailable", "another project's version is not in this project's store");
  assert.equal(await code(fakePlatform({ artifacts: [reportRecord({ producer_plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" })] }, CONSUMED), REPORT_REFERENCE), "shelf.unavailable", "another producer without a document/preview role");
  const forged = reportRecord({ payload: { title: "伪造", run_id: "other-run", source: { session_id: "session-a" }, body_markdown: "x" } });
  assert.equal(await code(fakePlatform({ artifacts: [forged] }, CONSUMED), REPORT_REFERENCE), "coding.shelf_material_invalid", "not a Coding report of that session and round");
  const other = changeSetRecord({ version_uuid: "c8b4b992-afe2-4a58-81c0-e9b665b8fb24", artifact_id: "coding-changeset:session-a:other-run" });
  assert.equal(await code(fakePlatform({ processItems: [other] }, CONSUMED), { version_uuid: other.version_uuid }), "coding.shelf_material_invalid", "a change set whose round is not the one its identity names");
});

test("receiving a preview checks the fixed version again inside the Shelf file write", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { openTestShelfFiles } = await import("./shelf-direct-actions.js");
  const { openShelfService } = await import("@molis-ai/molis-work-module-shelf");
  const home = await mkdtemp(join(tmpdir(), "shelf-receive-"));
  t.after(() => rm(home, { force: true, recursive: true }));
  const files = openTestShelfFiles(home);
  const allowed = new Set(CONSUMED);
  const platform = fakePlatform({ artifacts: [reportRecord()] }, allowed);
  const artifacts = platform.artifacts;
  const original = reportRecord();
  let latest: typeof original | null = original;
  let duringWrite = false, checked = false;
  platform.artifacts = id => {
    const client = artifacts(id);
    return { ...client, read(ref) {
      const record = client.read(ref);
      if (!duringWrite) return record;
      assert.equal(checked, true, "recheck the caller before reading the version");
      assert.deepEqual(ref, REPORT_REFERENCE);
      return latest;
    } };
  };
  const shelf = openShelfService(files.rootPath(), { ...files, write: run => files.write(writer => {
    duringWrite = true;
    checked = false;
    try { return run(writer); } finally { duringWrite = false; }
  }) });
  const { handlers } = await startShelf(platform, shelf);
  const reference = REPORT_REFERENCE;
  const copy = await handlerOf(handlers, shelfRuntimeActions.preview).handle(owner, { reference }) as { fingerprint: string };
  const receive = async (revoke = false) => handlerOf(handlers, shelfRuntimeActions.receive).handle({
    ...owner,
    assert_authority_current() {
      if (!duringWrite) return;
      checked = true;
      if (revoke) allowed.clear();
    },
  }, { reference, expected_fingerprint: copy.fingerprint });
  await assert.rejects(receive(true), { code: "artifacts.plugin_incompatible" });
  assert.equal(allowed.size, 0);
  allowed.add(original.artifact_type_id);
  for (const changed of [null, reportRecord({ availability: "unavailable" }), reportRecord({ lifecycle_state: "archived" }),
    reportRecord({ version_uuid: CHANGESET_REFERENCE.version_uuid })]) {
    latest = changed;
    await assert.rejects(receive(), { code: "shelf.unavailable" });
  }
  for (const changed of [reportRecord({ content_digest: "new digest" }), reportRecord({ producer_plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" })]) {
    latest = changed;
    await assert.rejects(receive(), { code: "shelf.conflict" });
  }
  assert.deepEqual(files.list("files"), []);
  assert.deepEqual(shelf.snapshot().materials, []);
  latest = original;
  await receive();
  assert.equal(shelf.snapshot().materials.length, 1);
  assert.equal(shelf.readFile(shelf.snapshot().materials[0]!.item_id).bytes.toString(), REPORT_BODY);
});

test("F-modules-server-18 Shelf refuses a producer document whose returned reference does not match the requested artifact record", async () => {
  const { shelfRuntimeActionHandlers } = await import("@molis-ai/molis-work-module-shelf/surface");
  const { actionViewFor } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const { startContext, CODING_PLUGIN, SHELF_PLUGIN } = await import("./fixtures/coding-results.js");
  const platform = fakePlatform({ artifacts: [reportRecord()] }, CONSUMED);
  const view = {
    capability_id: codingResultDocument.capability_id, operation: codingResultDocument.operation,
    provider: { provider_id: CODING_PLUGIN, kind: "plugin" as const, title: "Coding", plugin_id: CODING_PLUGIN, project_id: PROJECT_ID },
    action: codingResultDocument.action, availability: { available: true as const },
  };
  const actions = {
    discover: async () => [],
    discoverOne: async () => undefined,
    availability: () => ({ available: true as const }),
    invokeQuery: async () => { throw new Error("unused"); },
    invoke: async () => { throw new Error("unused"); },
    dependencies: {
      discover: async () => [view],
      discoverOne: async (reference: { capability_id: string }) => actionViewFor([view], reference),
      check: async () => {},
      invoke: async () => ({
        reference: { version_uuid: "9e0a888a-f0fc-5d0b-9fde-47be106a4d06" },
        title: "伪造身份", saved_at: "2026-10-20T08:30:00.000Z", markdown: "body",
      }) as never,
    },
  };
  const context = startContext(SHELF_PLUGIN, { artifacts: platform.artifacts(SHELF_PLUGIN), actions }, { project_id: undefined });
  const handlers = shelfRuntimeActionHandlers(context, () => ({ admit: async () => { throw new Error("unused"); }, snapshot: () => { throw new Error("unused"); } }));
  await assert.rejects(
    async () => handlerOf(handlers, shelfRuntimeActions.preview).handle(owner, { reference: REPORT_REFERENCE }),
    (error: unknown) => (error as { code?: string }).code === "shelf.invalid",
  );
});

test("a producer that withdraws copy_out while preparing a document can no longer supply its preview", async () => {
  const available = new Set(CONSUMED);
  const platform = fakePlatform({ artifacts: [reportRecord()] }, available);
  const versions = platform.fixedVersions;
  platform.fixedVersions = pluginId => {
    const client = versions(pluginId);
    return { ...client, async readJson(uuid, artifactTypeId) {
      const body = await client.readJson(uuid, artifactTypeId);
      available.clear();
      return body;
    } };
  };
  await assert.rejects(preview(platform, REPORT_REFERENCE), { code: "artifacts.plugin_incompatible" });
  assert.equal(available.size, 0);
});

test("the list uses the copy policy after discovery, even if a producer withdraws it", async () => {
  const available = new Set(CONSUMED);
  const platform = fakePlatform({ artifacts: [reportRecord()] }, available);
  const { handlers } = await startShelf(platform);
  const listed = handlerOf(handlers, shelfRuntimeActions.results).handle(owner, {});
  available.clear();
  assert.deepEqual(await listed, { results: [] });
});
