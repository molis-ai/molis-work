import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { PluginHostExecutor } from "@molis-ai/molis-work-app-local-host/testing";
import { keepCodingReport } from "./fixtures/coding-kept-report.js";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { codingResultDocument } from "@molis-ai/molis-work-plugin-coding/contract";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { PluginActionClient, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
import { person } from "./fixtures/home-runtime.js";
import { runsOutsideSupervisors } from "./fixtures/outside-supervisors.js";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
/**
 * What the real platform lets Shelf have of Coding's text: the project's own action directory and the Host's one permission service
 * decide alongside the consumer type declaration (specs/coding-plugin 验收 W5-01-CODING-13..14; batch 113 P 0a). The consumers below are fixtures that exercise ordinary plugin declarations; the platform Shelf itself keeps its producer copy_out policy.
 */

const BODY = "## 完整原文\r\n含 ``` 与 <script>。\n最后一行🌲";
const OWNER = "web-user";
// What Shelf declares, without Shelf's own words for the reason: a fixture plugin may only name its own keys, common ones or plain text.
const shelfPermission = shelfManifest.permissions.filter(row => row.permission === "artifact:read").map(({ reason_text: _shelfWords, ...row }) => ({ ...row, reason: "读取成果" }));
const refused = (code: string) => (error: unknown) => { assert.equal((error as { code?: string }).code, code); return true; };

/** Coding keeps a fixed report as it does when the person saves one; its first use starts it in the project. */
async function seed(home: TestHome, project: TestProject) {
  const list = codingManifest.actions!.find(action => action.capability_id === "coding.reports.list")!;
  await home.host.actionClient(project.reference).invoke(person([...list.action.permissions], project.project_id), list, {});
  return keepCodingReport(home.home, project.project_id, () => home.host.permissions?.service,
    { session_id: "session-a", run_id: "run-1", title: "已固定的原报告", body_markdown: BODY }, { owner: OWNER });
}

/** A plugin installed in the project through the real executor, with the declaration and grants given, and the action client the platform bound for it. */
async function consumer(t: Parameters<typeof openTestHome>[0], home: TestHome, project: TestProject,
  declared: { name: string; permissions: typeof shelfPermission; grants: readonly string[]; consumes?: boolean }): Promise<PluginActionClient> {
  let client: PluginActionClient | undefined;
  const actions = { registry: home.host.actionRegistry(project.reference), client: { ...home.host.actionClient(project.reference), ...home.host.syncActionClient(project.reference) }, project_id: project.project_id };
  const runtime = await home.host.withProject(project.reference, owner => new PluginRuntime(undefined, new PluginHostExecutor({ actions,
    project_id: project.project_id, actor_id: OWNER, artifacts: owner.artifacts, processItems: owner.processItems,
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) }), { owners: ISOLATED_OWNERS, actions }));
  const definition: PluginDefinition = { manifest: { plugin_uuid: testPluginUuid(`com.example.fixture.${declared.name}`), name: declared.name,
    publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [...declared.permissions], capabilities: { provides: [] }, artifacts: { produces: [], consumes: declared.consumes === false ? [] : [{ artifact_type_id: "coding.report.v1", schema_version: 1 }] }, ui: { contributions: [] }, actions: [] },
    async start(context) { client = context.services?.actions; return {}; } };
  runsOutsideSupervisors(home.host, project.project_id, runtime);
  const install = runtime.install({ definition, deployment: "local", grants: [...declared.grants] }).install;
  t.after(() => runtime.stop(install.install_id));
  await runtime.start(install.install_id);
  assert.ok(client, "the real executor bound the declared action client");
  return client;
}

test("W5-01-CODING-13 a plugin declaring the report type gets Coding's own Markdown through the real Host, which rejects missing versions", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Coding text", [builtinPluginUuid("coding")]);
  const reference = await seed(home, project);
  const shelfLike = await consumer(t, home, project, { name: "shelf-like", permissions: shelfPermission, grants: ["artifact:read"] });
  const document = await shelfLike.invoke(codingResultDocument, { reference });
  assert.deepEqual([document.reference, document.title, document.markdown], [reference, "已固定的原报告", BODY]);
  assert.equal(typeof document.saved_at, "string");
  await assert.rejects(shelfLike.invoke(codingResultDocument, { reference: { version_uuid: "58e72162-2e92-5870-8e79-bc4aa45217d1" } }), refused("artifacts.plugin_denied"),
    "a missing version is refused at the Host before the producer reads a body");
  await assert.rejects(shelfLike.invoke(codingResultDocument, { reference: { version_uuid: "b2a43236-403c-5ee6-b5bd-e0d697bbf9ac" } }), refused("artifacts.plugin_denied"));
});

test("113 P 0a PW-6 PW-4 W5-01-CODING-14 a plugin declaring the consumed type reads by the default action policy until the person denies it; without Coding in the project, or as a person or an MCP client, the text is not reachable", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Coding text refused", [builtinPluginUuid("coding")]), without = await home.createProject("No Coding", [builtinPluginUuid("schedule")]);
  const reference = await seed(home, project);
  const input = { reference };
  // BL-566: action permission never replaces the consumed type; PW-6 still answers the action grant independently.
  const missingType = await consumer(t, home, project, { name: "no-type", permissions: shelfPermission, grants: ["artifact:read"], consumes: false });
  await assert.rejects(missingType.invoke(codingResultDocument, input), refused("artifacts.plugin_denied"));
  const undeclared = await consumer(t, home, project, { name: "undeclared", permissions: shelfPermission, grants: ["artifact:read"] });
  assert.equal((await undeclared.invoke(codingResultDocument, input)).markdown, BODY);
  const ungranted = await consumer(t, home, project, { name: "ungranted", permissions: shelfPermission.map(row => ({ ...row })), grants: [] });
  assert.equal((await ungranted.invoke(codingResultDocument, input)).markdown, BODY);
  // PW-4: the person denies one plugin the text; it is refused, the other is not.
  await home.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: project.project_id },
    { scope: { kind: "partition", partitionId: project.project_id }, subjectKey: `plugin:${testPluginUuid("com.example.fixture.ungranted")}`,
      capability: capability.action(codingResultDocument.capability_id), origin: "explicit_grant", effect: "deny" });
  await assert.rejects(ungranted.invoke(codingResultDocument, input), refused("actions.plugin_permission"));
  assert.equal((await undeclared.invoke(codingResultDocument, input)).markdown, BODY);
  const elsewhere = await consumer(t, home, without, { name: "elsewhere", permissions: shelfPermission, grants: ["artifact:read"] });
  // A plugin client sees a missing dependency if Coding has never been a member here, even when it runs in the other project.
  await assert.rejects(elsewhere.invoke(codingResultDocument, input), {
    code: "actions.dependency_missing", text_key: "workbench.capabilities.capability-selection-unavailable",
  });
  // Not an action a person, an Agent, a workflow or an MCP client can pick.
  const views = await home.inspect("runtime:coding-text", project.project_id);
  assert.ok(views.some(view => view.capability_id.startsWith("coding.")), "the same directory does list Coding's actions open to an MCP client");
  assert.deepEqual(views.filter(view => view.capability_id === codingResultDocument.capability_id), []);
  const person = (audience: "user" | "agent" | "workflow" | "mcp") => home.host.actionClient(project.reference).invoke(
    { actor_id: OWNER, project_id: project.project_id, audience, principal: simulatedPrincipal(audience, OWNER), permissions: ["artifact:read"] }, codingResultDocument, input);
  for (const audience of ["user", "agent", "workflow", "mcp"] as const) {
    await assert.rejects(person(audience), { code: "actions.forbidden", text_key: "common.error.forbidden" }, `${audience}: the action is open to the plugin audience only`);
  }
  // Explicit removal withdraws the same document that this caller could read before.
  await home.web.delete(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, {
    plugin_id: codingManifest.plugin_uuid, expected_revision: await projectPluginRevision(home.web, project.project_id),
  });
  await assert.rejects(undeclared.invoke(codingResultDocument, input), refused("actions.plugin_disabled"));
});
