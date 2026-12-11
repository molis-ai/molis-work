import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentDelegationActions, type AgentDelegationActionChoice } from "@molis-ai/molis-work-contracts/services/agent-host";
import { bindPresentationValuesHandler, definePresentationValuesAction, PRESENTATION_VALUES_INPUT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/presentation";
import { openTestHome, testProjectReference } from "./test-home.js";

/** A third-party provider with many document roles and a bounded metadata reader. */
export async function largeDelegation(t: TestContext) {
  const pluginId = "ce308274-6ff9-460f-9b15-55ba6a553b03";
  const keys = Array.from({ length: 17 }, (_, i) => "document" + i);
  const operations = Array.from({ length: 25 }, (_, i) => ({
    key: "edit" + i, title: "Edit " + i, fields: ["edit" + i], when: ["edit" + i], targets: i === 24 ? keys : [keys[0]!],
  }));
  const ids = Array.from({ length: 51 }, (_, i) => "fixture-note-" + i);
  const reader = definePresentationValuesAction("fixture.documents.names", ["fixture_note"], "Document names", []);
  const names = { ...reader, action: { ...reader.action, input_schema: { ...PRESENTATION_VALUES_INPUT_SCHEMA, properties: {
    ...PRESENTATION_VALUES_INPUT_SCHEMA.properties, subjects: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties.subjects, maxItems: 7 },
  } } } };
  const definition: ActionDefinition = { capability_id: "fixture.documents.edit", operation: "command", action: {
    title: "Edit selected documents", kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "agent"],
    permissions: [], subject_kinds: ["fixture_note"], description: "Edit documents in the named roles",
    input_schema: { type: "object", properties: Object.fromEntries([...keys, ...operations.map(row => row.key)].map(key => [key, { type: "string" }])) },
    delegation: { control_fields: [], targets: keys.map(key => ({ key, field: key, kind: "fixture_note", title: key })), operations },
  } };
  const exact: ActionDefinition = { capability_id: "fixture.documents.note", operation: "command", action: {
    title: "Add a note", description: "Save the supplied text", effect: "local_write", scope: "project", audiences: ["user", "agent"],
    kind: "operation", permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { title: { type: "string" }, notes: { type: "string" } } },
  } };
  const plugin: PluginDefinition = {
    manifest: { plugin_uuid: pluginId, name: "Document roles", kind: "app", publisher: { publisher_id: "fixture" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      permissions: [], ui: { contributions: [] }, actions: [definition, exact, names],
      presentation: { objects: [{ kind: "fixture_note", fields: [{ key: "title", role: "title" }], forms: { chip: { fields: ["title"] } } }] } },
    async start() { return { kind: "app", actions: [...[definition, exact].map(action => ({ ...action, handle: () => assert.fail("granting a scope must not edit a document") })),
      bindPresentationValuesHandler(names, input => ({ items: input.subjects.map(subject => ({
        subject, revision: "1", state: "ok", values: { title: "Reviewed " + subject.id },
      })) }))] }; },
  };
  const f = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin] } } });
  const project = await f.createProject("Large authorization");
  const agent = ensureSystemAgentService(f.host, f.home);
  const { store } = assistantServiceFor({ localHost: f.host, homeDirectory: f.home, projectReference: testProjectReference(f.host, f.home),
    agentHost: agent.agentHost, agentReady: () => agent.ready, projectTitle: async () => project.display_name, pages: async () => [] });
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Review many documents", origin: null,
    scope: { kind: "project", project_id: project.project_id }, project_ref: project.reference });
  const client = bindActionClient(f.host.actionClient(project.reference), () => ({ audience: "user", actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id, principal: { kind: "human", entry: "workbench" }, permissions: [],
    user_action: { source: "web", conversation_ref: "web:project", message_ref: "web:grant" } }));
  await agent.ready;
  const action = (await client.discover()).find(row => row.capability_id === definition.capability_id);
  assert.ok(action?.availability.available);
  const original = { notes: "Line 日本語 <tag>\n".repeat(900) + "END", title: "Long exact note" };
  const choices: AgentDelegationActionChoice[] = Array.from({ length: 24 }, (_, i) => ({
    kind: "exact", action: { capability_id: exact.capability_id, provider_id: action.provider.provider_id }, input: i === 0 ? original : { title: "Note " + i },
  }));
  choices.push({ kind: "objects", action: { capability_id: definition.capability_id, provider_id: action.provider.provider_id },
    operations: operations.map(row => ({ key: row.key, targets: row.targets.map(key => ({ key, ids: key === keys.at(-1) ? ids : [ids[0]!] })) })) });
  const proposal = { work_id: work.work_id, lifetime: "work" as const, choices };
  const preview = await client.invoke(agentDelegationActions.prepare, proposal);
  assert.deepEqual(preview.candidates.map(row => row.state), choices.map(() => "ready"), JSON.stringify(preview.candidates.filter(c => c.state !== "ready").map(c => c.reason)));
  assert.equal(preview.candidates[0]?.exact_parameters, JSON.stringify(original));
  assert.deepEqual(preview.candidates.at(-1)?.operations?.at(-1)?.targets.at(-1)?.values.map(value => value.id), ids);
  const grant = { ...proposal, mode: "automatic" as const, candidate_digest: preview.candidate_digest, expected_version: preview.storage_version, expires_at: null };
  return { f, project, ids, original, client, proposal, grant };
}
