import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { assistantServiceFor, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorMcpResourceCapabilityId, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { evaluationActions, EVALUATION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/evaluation";
import { capabilityStepName, type AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { fixedUiText, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_PLUGIN_ID, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { capabilityStepReader, localizeCallRecords, resolveActionLibraryWords } from "../apps/local-host/dist/action-words.js";
import { assistantPanelActions } from "../apps/local-host/dist/assistant/assistant-http.js";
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
    agentHost: agent.agentHost, agentReady: () => agent.ready, projectTitle: async () => project.display_name, });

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
    const { titles, descriptions } = resolveActionLibraryWords(entries, { locale });
    const { messages } = workbenchPlatformText.pack(locale)!;
    for (const entry of entries) {
      const id = `${entry.provider.provider_id}/${entry.capability_id}`;
      const word = entry.action.title_text ?? SYSTEM_LIBRARY_WORDS[id]?.title;
      const expected = word && "key" in word ? fixedUiText(messages[word.key], locale) : undefined;
      assert.ok(typeof expected === "string" && expected.trim(), `missing ${locale} title for ${id}`);
      assert.equal(titles.get(entry), expected, `${locale} title for ${id}`);
      const desc = entry.action.description_text ?? SYSTEM_LIBRARY_WORDS[id]?.description;
      if (desc && "key" in desc) {
        const expectedDesc = fixedUiText(messages[desc.key], locale);
        assert.ok(typeof expectedDesc === "string" && expectedDesc.trim(), `missing ${locale} description for ${id}`);
        assert.equal(descriptions.get(entry), expectedDesc, `${locale} description for ${id}`);
      }
    }
    for (const folderCap of ["materials.folder.browse", "materials.folder.roots", "materials.folder.subject"]) {
      const id = `system.materials/${folderCap}`;
      const desc = SYSTEM_LIBRARY_WORDS[id]?.description;
      assert.ok(desc && "key" in desc, `missing description mapping for ${id}`);
      const expectedDesc = messages[desc.key];
      assert.ok(typeof expectedDesc === "string" && expectedDesc.trim(), `missing ${locale} description for ${id}`);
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
      assert.equal(title, fixedUiText(workbenchPlatformText.pack(locale)!.messages[key], locale), `${locale} ${target.capability_id}`);
      return title;
    });
    assert.equal(new Set(labels).size, labels.length, target.capability_id);
  }
});

test("2A-2 a step that used a plugin's capability reads by its titles in the reader's language, and a step read again is the same entry", () => {
  installHostUiText();
  const pack = (locale: string) => JSON.parse(readFileSync(new URL(`../plugins/native/todo/locales/${locale}.json`, import.meta.url), "utf8"));
  const reader = { owner: TODO_PLUGIN_ID, textOwner: pluginTextOwner(todoManifest), default: "zh", pack }, projectReaders = new Map([[TODO_PLUGIN_ID as string, reader]]);
  const create = todoManifest.actions!.find(action => action.capability_id === "todo.items.create")!.action;
  const step = (capability?: AgentToolActivity["capability"]): AgentToolActivity => ({ call_id: "c", name: "change-capability", activity_kind: "capability-change", target: "todo.items.create",
    state: "completed", summary: "", at: null, ...(capability ? { capability } : {}) });
  // The provider's words as the Plugin Runtime stamps them, with their owner.
  const name = todoManifest.name_text!; assert.ok("key" in name);
  const used = step({ title: create.title, title_text: create.title_text, provider: { provider_id: TODO_PLUGIN_ID, kind: "plugin", plugin_id: TODO_PLUGIN_ID, title: todoManifest.name,
    title_text: { owner: TODO_PLUGIN_ID, key: name.key } } });
  const names = ["zh", "en", "ja"].map(locale => {
    const read = capabilityStepReader({ locale, projectReaders }), [shown] = read([used]), { messages } = pack(locale);
    assert.equal(capabilityStepName(shown!), `${messages["todo.directory.name"]} · ${messages["todo.actions.items-create.title"]}`, locale);
    assert.equal(read([used])[0], shown, "an open page is not sent it again");
    return capabilityStepName(shown!);
  });
  assert.equal(new Set(names).size, names.length);
  assert.equal(capabilityStepName(capabilityStepReader({ locale: "en", projectReaders })([step()])[0]!), "", "a capability the Host did not find shows no id");
});
