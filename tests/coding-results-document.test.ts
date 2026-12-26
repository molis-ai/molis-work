import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import test from "node:test";
import { codingResultDocument } from "@molis-ai/molis-work-plugin-coding/contract";
import { codingManifest, codingOutputReferences, codingOutputs } from "@molis-ai/molis-work-plugin-coding";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import {
  CHANGESET_REFERENCE, CHANGE_SET_MARKDOWN, CODING_PLUGIN, PROJECT_ID, REPORT_BODY, REPORT_REFERENCE,
  callerFor, changeSetRecord, codingDocumentHandler, fakePlatform, reportOf, reportRecord, startContext,
} from "./fixtures/coding-results.js";

/**
 * Coding turns its own fixed results into text for a plugin that takes a copy (Shelf), and lists its own outputs through the platform
 * (specs/coding-plugin 验收 W5-01-CODING-01..06; the host composes neither any more).
 */

const CODING_TYPES = new Set(["coding.report.v1", "workspace.run-changeset.v1", "coding.plan.v1"]);
const ask = async (platform: ReturnType<typeof fakePlatform>, reference: ArtifactReference) =>
  codingDocumentHandler(platform).handle(callerFor(), { reference });
const refused = (code: string) => (error: unknown) => { assert.equal((error as { code?: string }).code, code); return true; };

test("W5-01-CODING-01 the text action is a plugin-only query that reads artifacts, declared beside the untouched preview", () => {
  const { action } = codingResultDocument;
  assert.deepEqual([codingResultDocument.capability_id, codingResultDocument.operation], ["coding.results.document", "query"]);
  assert.deepEqual(action.audiences, ["plugin"], "neither the person, an Agent, a workflow nor an MCP client can pick it");
  assert.deepEqual(action.permissions, ["artifact:read"]);
  assert.equal(action.scope, "project");
  assert.equal(action.kind, "query");
  assert.deepEqual(Object.keys((action.output_schema as { properties: object }).properties).sort(), ["markdown", "reference", "saved_at", "title"]);
  assert.ok(codingManifest.actions?.some(row => Object.is(row, codingResultDocument)), "Coding declares the very definition the contract exports, not a copy of it");
  const manifest = parsePluginManifest(JSON.parse(JSON.stringify(codingManifest)));
  const declared = manifest.actions?.filter(row => row.capability_id === "coding.results.document");
  assert.equal(declared?.length, 1);
  const preview = manifest.artifacts.produces.find(row => row.artifact_type_id === "coding.report.v1")?.preview;
  assert.deepEqual(preview && { capability_id: preview.capability_id }, { capability_id: "coding.artifacts.preview" },
    "the report's preview action keeps its id and version");
  assert.ok(manifest.actions?.some(row => row.capability_id === "coding.artifacts.preview"));
});

test("W5-01-CODING-02 a fixed report is answered as its own Markdown, byte for byte", async () => {
  const platform = fakePlatform({ artifacts: [reportRecord()] }, CODING_TYPES);
  assert.deepEqual(await ask(platform, REPORT_REFERENCE), { reference: REPORT_REFERENCE, title: "已固定的原报告", saved_at: "2026-10-20T08:30:00.000Z", markdown: REPORT_BODY });
});

test("W5-01-CODING-03 a fixed change set is answered as each file's reviewed text before and after, with what became of the write", async () => {
  const platform = fakePlatform({ processItems: [changeSetRecord()] }, CODING_TYPES);
  assert.deepEqual(await ask(platform, CHANGESET_REFERENCE), { reference: CHANGESET_REFERENCE, title: "这一轮的固定变更", saved_at: "2026-10-20T08:30:00.000Z", markdown: CHANGE_SET_MARKDOWN });
  const empty = changeSetRecord({ payload: { scope: "run-frozen", run_id: "run-1", applied: false, coverage: "text-reviews", files: [], origin: { session_id: "session-a", runtime_session_id: "r", workspace_id: "w", workspace_name: "n" } } });
  const none = await ask(fakePlatform({ processItems: [empty] }, CODING_TYPES), CHANGESET_REFERENCE) as { markdown: string };
  assert.equal(none.markdown, "No readable text-edit reviews in this turn; check the execution record below for commands and external actions.");
  const restore = installTextForTest({ locale: "en", packs: [pagePack("workbench", "en"), pagePack("coding", "en")] });
  try {
    const localized = await ask(fakePlatform({ processItems: [empty] }, CODING_TYPES), CHANGESET_REFERENCE) as { markdown: string };
    assert.equal(localized.markdown, "No text-edit reviews are available. See this turn’s run log for commands and external actions.");
  } finally { restore(); }
});

// DEL-08 (batch 99; handed on by 44B when Shelf stopped reading change sets through the project test rig): a file a confirmed subtask
// integration deleted reads as deleted, with its text before and no text after. Which files a change set holds (only what a confirmed
// integration brought back, nothing a command or an unknown outcome may have) is decided where it is made: coding-changeset-http.test.ts.
test("DEL-08 a deleted file in a fixed change set reads as deleted, with its text before and nothing after", async () => {
  const deleted = { path: "src/gone.ts", kind: "deleted" as const, added_lines: 0, removed_lines: 2,
    review: { review_id: "review-gone", before_text: "was\nhere\n", after_text: "", decision: "approved" as const, execution: "applied" as const } };
  const change = changeSetRecord({ payload: { scope: "run-frozen", run_id: "run-1", applied: true, coverage: "text-reviews",
    origin: { session_id: "session-a", runtime_session_id: "runtime-1", workspace_id: "workspace-1", workspace_name: "demo" }, files: [deleted] } });
  const { markdown } = await ask(fakePlatform({ processItems: [change] }, CODING_TYPES), CHANGESET_REFERENCE) as { markdown: string };
  assert.equal(markdown, "## Change 1 · src/gone.ts\n\nDecision: Approved; execution status when saved: Applied\nOriginal review: review-gone\n\nBefore:\n```\nwas\nhere\n\n```\n\nAfter: file deleted");
});

test("W5-01-CODING-04 archived, other-project, other-kind, forged and unavailable versions are refused in Coding's own code", async () => {
  const code = "coding.shelf_material_invalid";
  const held = (over: Parameters<typeof reportRecord>[0]) => fakePlatform({ artifacts: [reportRecord(over)] }, CODING_TYPES);
  await assert.rejects(ask(held({ lifecycle_state: "archived" }), REPORT_REFERENCE), refused(code));
  await assert.rejects(ask(held({ project_id: "another-project" }), REPORT_REFERENCE), refused(code));
  await assert.rejects(ask(held({ availability: "unavailable", unavailable_reason: "原正文失效" }), REPORT_REFERENCE), refused(code));
  await assert.rejects(ask(held({ artifact_type_id: "coding.plan.v1" }), REPORT_REFERENCE), refused(code), "a Coding version of another kind is not a report");
  // The identity inside must agree with the reference the record is held under.
  const forged = reportRecord({ payload: { title: "伪造", run_id: "other-run", source: { session_id: "session-a" }, body_markdown: "x" } });
  await assert.rejects(ask(fakePlatform({ artifacts: [forged] }, CODING_TYPES), REPORT_REFERENCE), refused(code));
  await assert.rejects(ask(fakePlatform({ processItems: [changeSetRecord({ lifecycle_state: "archived" })] }, CODING_TYPES), CHANGESET_REFERENCE), refused(code));
  await assert.rejects(ask(fakePlatform({}, CODING_TYPES), REPORT_REFERENCE), refused(code), "a version the project does not hold");
  await assert.rejects(ask(held({ lifecycle_state: "archived" }), REPORT_REFERENCE), { code: "coding.shelf_material_invalid", text_key: "coding.error.result-inactive" }, "the person is told in words");
});

// A report is looked up among the fixed versions Coding keeps itself (batch 111), so another producer's never reaches Coding: it is refused in
// Coding's own code, as one the project does not hold. A change set is a process item, refused by the platform as before.
test("W5-01-CODING-05 a version another producer pinned is refused before Coding reads it", async () => {
  const other = reportRecord({ producer_plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" });
  await assert.rejects(ask(fakePlatform({ artifacts: [other] }, CODING_TYPES), REPORT_REFERENCE), refused("coding.shelf_material_invalid"));
  await assert.rejects(ask(fakePlatform({ processItems: [changeSetRecord({ producer_plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" })] }, CODING_TYPES), CHANGESET_REFERENCE), refused("artifacts.plugin_denied"));
});

test("W5-01-CODING-06 Coding lists its own outputs by type through the platform, with no host port", () => {
  const second = reportOf("session-b", "run-2");
  const archived = reportOf("session-c", "run-3", { lifecycle_state: "archived" });
  const foreign = reportOf("session-d", "run-4", { producer_plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" });
  const other = reportRecord({ version_uuid: "0e092b48-e2a2-5912-830c-e9225c93cb48", artifact_id: "other-report:x", artifact_type_id: "other.report.v1" });
  const plan = changeSetRecord({ version_uuid: "f8f90e2e-894f-5e50-9ccd-2ed997fef10f", artifact_id: "coding-plan:session-a:run-1", artifact_type_id: "coding.plan.v1" });
  const platform = fakePlatform({ artifacts: [reportRecord(), second, archived, foreign, other], processItems: [changeSetRecord(), plan] }, new Set([...CODING_TYPES, "other.report.v1"]));
  // Only the platform's services: this is all Coding's context carries, so there is no port a host could have been asked for the lists.
  const context = startContext(CODING_PLUGIN, { artifacts: platform.artifacts(CODING_PLUGIN), processItems: platform.processItems(CODING_PLUGIN) });
  assert.equal(context.project_id, PROJECT_ID);
  assert.deepEqual(codingOutputReferences(context, "coding.report.v1"), [REPORT_REFERENCE, { version_uuid: second.version_uuid }],
    "the archived version and another producer's version of the same type are not Coding's current outputs");
  assert.deepEqual(codingOutputReferences(context, "workspace.run-changeset.v1"), [CHANGESET_REFERENCE]);
  assert.deepEqual(codingOutputReferences(context, "coding.plan.v1"), [{ version_uuid: plan.version_uuid }]);
  assert.deepEqual(codingOutputReferences(context, "coding.diagram.v1"), [], "a type nothing was pinned under");
  // One listing and one read per listed version, however many kinds are asked for: the page refreshes these while a session is open.
  const calls = { list: 0, read: 0 }, client = platform.artifacts(CODING_PLUGIN);
  const counted = startContext(CODING_PLUGIN, { processItems: platform.processItems(CODING_PLUGIN), artifacts: { ...client,
    listConsumable: filter => { calls.list++; return client.listConsumable(filter); }, read: reference => { calls.read++; return client.read(reference); } } });
  const outputs = codingOutputs(counted, ["coding.report.v1", "workspace.run-changeset.v1", "coding.plan.v1"]);
  assert.deepEqual(outputs.map(output => output.reference),
    [REPORT_REFERENCE, { version_uuid: second.version_uuid }, CHANGESET_REFERENCE, { version_uuid: plan.version_uuid }]);
  assert.equal(outputs[0]?.record.version_uuid, REPORT_REFERENCE.version_uuid, "the version read for the listing comes with it, so a route does not read it again");
  // BL375-07: the platform lists only what it recorded Coding as producing, so another producer's report is not even read.
  assert.deepEqual(calls, { list: 1, read: 4 }, "another producer's report and the archived one are not listed at all");
});
