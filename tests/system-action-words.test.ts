import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { assistantServiceFor, ensureSystemAgentService, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { evaluationActions, EVALUATION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/evaluation";
import { localizeCallRecords, resolveActionLibraryWords } from "../apps/local-host/dist/action-words.js";
import { assistantPanelActions } from "../apps/local-host/dist/assistant/assistant-http.js";
import { connectorMcpResourceCapabilityId } from "../apps/local-host/dist/connectors/outbound-mcp.js";
import { SYSTEM_LIBRARY_WORDS } from "../apps/local-host/dist/system-action-words.js";
import { callerPlugin, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { openTestHome, testProjectReference } from "./fixtures/test-home.js";

test("every registered system action, including page-only and installation-specific actions, has a title in each language", async t => {
  const plugin = callerPlugin("outputs", { "artifact:read": true, "artifact:write": true });
  const { host, home, createProject } = await openTestHome(t, { host: { evaluation: true, pluginFixtures: { project: [plugin.definition] } } });
  const project = await createProject("System action titles");
  const agent = ensureSystemAgentService(host, home);
  await agent.ready;
  await host.shelf?.ready();
  assistantServiceFor({ localHost: host, homeDirectory: home, projectReference: testProjectReference(host, home),
    agentHost: agent.agentHost, agentReady: () => agent.ready, projectTitle: async () => project.display_name, pages: async () => [] });

  // A connection supplies the resource, but the Host names the operation that reads it. No server is contacted.
  const connectionId = randomUUID();
  withConnectorConnections(home, store => store.saveProtocol({ connectionId, serviceId: "fixture", displayName: "Library",
    credentialRef: null, endpoint: "https://example.invalid/mcp" }));
  host.connectorMcp!.remember(connectionId, [], [{ uri: "test://document" }]);
  await startProjectPlugins(host, project.reference);
  // The registry includes actions that no single audience can discover together.
  const entries = host.status().capabilities.flatMap(({ capability_id, operation, action, action_provider: provider }) =>
    provider?.kind === "system" && action ? [{ capability_id, operation, action, provider }] : []);
  const install = plugin.context(project.project_id).install_id;
  assert.ok(entries.some(row => row.provider.provider_id === `sdk.artifacts.${install}`));
  const ids = new Set(entries.map(row => row.capability_id));
  for (const id of [assistantPanelActions.send.definition.capability_id, evaluationActions.runsGet.capability_id,
    "agent.run.start", "assistant.threads.start", "projects.settings.write", connectorMcpResourceCapabilityId(connectionId)]) {
    assert.ok(ids.has(id), `provider not started for ${id}`);
  }
  for (const locale of ["zh", "en", "ja"]) {
    const { titles } = resolveActionLibraryWords(entries, { locale });
    const { messages } = workbenchPlatformText.pack(locale)!;
    for (const entry of entries) {
      const id = `${entry.provider.provider_id}/${entry.capability_id}`;
      const word = entry.action.title_text ?? SYSTEM_LIBRARY_WORDS[id]?.title;
      const expected = word && "key" in word ? messages[word.key] : undefined;
      assert.ok(typeof expected === "string" && expected.trim(), `missing ${locale} title for ${id}`);
      assert.equal(titles.get(entry), expected, `${locale} title for ${id}`);
    }
  }
});

test("the same logged page command and failed query show the reader’s language", async t => {
  const { host } = await openTestHome(t, { host: { evaluation: true } });
  const client = host.homeActionClient(), person = await host.localPersonContext();
  // Calling outside the panel cannot send a message. An incomplete query is also logged without executing it.
  const send = { provider_id: "system.assistant-panel", capability_id: assistantPanelActions.send.definition.capability_id };
  const details = { provider_id: EVALUATION_PROVIDER_ID, capability_id: evaluationActions.runsGet.capability_id };
  await assert.rejects(client.invoke(person, send, { body: {} }), { code: "actions.forbidden" });
  await assert.rejects(client.invoke(person, details, {}), { code: "actions.input_invalid" });
  const history = host.callLog!.list(null);
  for (const [target, key] of [
    [send, "workbench.capability-library.system-assistant-panel--assistant-panel-send.title"],
    [details, "workbench.capability-library.system-evaluation--evaluation-runs-get.title"],
  ] as const) {
    const row = history.find(call => call.provider_id === target.provider_id && call.capability_id === target.capability_id);
    assert.ok(row, target.capability_id);
    const labels = ["zh", "en", "ja"].map(locale => {
      const title = localizeCallRecords([row], { locale })[0]!.title;
      assert.equal(title, workbenchPlatformText.pack(locale)!.messages[key], `${locale} ${target.capability_id}`);
      return title;
    });
    assert.equal(new Set(labels).size, labels.length, target.capability_id);
  }
});
