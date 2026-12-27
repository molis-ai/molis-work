import { agentDelegationActions, AGENT_DELEGATIONS_PROVIDER_ID, type AgentDelegationProposal, type AgentDelegationPreparation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { blueprintActions, BLUEPRINTS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/blueprints";
import { openTestHome, testProjectReference } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActions } from "@molis-ai/molis-work-plugin-studio";
import { pagesActions, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { todoActions, TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { BUILTIN_DEFINITIONS } from "./fixtures/builtin-definitions.js";
import { ruleFunctionKey } from "@molis-ai/molis-work-contracts/modules/functions";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { HOME_JUDGMENT_USES } from "../apps/local-host/dist/home-actions.js";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { assistantServiceFor, ensureSystemAgentService, assembleMcpCatalog, molisWorkHostProjectReference, PREINSTALLED_LIST, type WebLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { resolveActionLibraryWords } from "../apps/local-host/dist/action-words.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { homeWithWordedPackage, listedWord, WORDED_LOCALES } from "./fixtures/worded-installations.js";

/**
 * What the Assistant reads to pick an action (AI entry inventory §6, §7.4): a title that names the action, a description that
 * says more than the title (what it touches and what it needs), and no two actions answering to the same title.
 */
const MIN_DESCRIPTION = 14;
const displayScripts = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// The Studio's start and control actions are grantable to an external client, but absent from the Assistant.
// Exercise both the list sent to that client and the entries that may become available later.
function mcpRegistrations(actions: readonly ActionView[]) {
  const input = { audience: "runtime", actions, actionToolName: molisWorkActionToolName } as const;
  const withoutAccess = assembleMcpCatalog(input);
  assert.ok(withoutAccess.entries.every(entry => entry.source === "platform"));
  const authorized_actions = actions.map(({ provider, capability_id }) => ({ provider_id: provider.provider_id, capability_id }));
  const { entries, tools } = assembleMcpCatalog({ ...input, authorized_actions });
  const registrations = new Map(entries.map(({ definition, action }) => {
    assert.doesNotMatch(JSON.stringify(definition), displayScripts, definition.name);
    return [definition.name, { definition, effect: action?.action.effect, permissions: action?.action.permissions }] as const;
  }));
  const listed = new Set(tools.map(tool => tool.name));
  for (const item of [pluginStudioActions.sessionSend, pluginStudioActions.sessionControl]) {
    const name = molisWorkActionToolName({ provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: item.capability_id });
    assert.ok(listed.has(name), name);
    assert.equal(registrations.get(name)?.definition.description, item.action.description);
  }
  return { registrations, listed };
}

async function discoverForModel(views: readonly ActionView[]) {
  const { prologueActionGateway } = await import("../horizontal/agent-host/dist/adapters/prologue-action-gateway.js");
  const gateway = prologueActionGateway({ operate: true, client: {
    discover: async () => [...views], invoke: async () => assert.fail("discovery must not execute a capability"),
  } });
  const find = gateway.executors["find-capabilities"]!;
  const remaining = new Map(views.map(view => [JSON.stringify([view.provider.provider_id, view.capability_id]), view]));
  const rows: unknown[] = [], candidates: unknown[] = [];
  let cursor: string | undefined;
  do {
    const result = await find({ args: cursor ? { cursor } : {} } as Parameters<typeof find>[0]);
    assert.ok(Buffer.byteLength(String(result)) <= DEFAULT_ASSISTANT_BUDGETS.observationBytes, "the SDK can send the entire directory page");
    const page = JSON.parse(String(result));
    assert.equal(page.found, views.length);
    assert.ok(page.capabilities.length || !views.length);
    for (const row of page.capabilities) {
      const id = JSON.stringify([row.provider_id, row.capability_id]);
      const view = remaining.get(id);
      assert.ok(view, id);
      remaining.delete(id);
      if (view.availability.available) {
        assert.equal(row.description, view.action.description);
        assert.ok(row.input_schema, id);
        // 118-4: what the entry's owner wants settled first reaches the model by field, never in the words written for a person's page.
        const { intake, input_schema } = view.action, needs = intake && "needs" in intake ? intake.needs : undefined;
        assert.deepEqual(row.needs, needs?.map(need => ({ field: need.field, required: Array.isArray(input_schema.required) && input_schema.required.includes(need.field), ...(need.item_kind ? { item_kind: need.item_kind } : {}) })), id);
      } else {
        assert.equal(row.available, false);
        assert.equal(row.reason, view.availability.code, id);
        assert.ok(!("input_schema" in row), id);
      }
      // This Home contains only shipped providers. Their names are author data, their summaries are tool descriptions.
      assert.doesNotMatch(JSON.stringify(row), displayScripts, id);
      rows.push(row);
    }
    for (const group of page.candidates) {
      assert.doesNotMatch(group.summary ?? "", displayScripts, group.provider_id);
      candidates.push(group);
    }
    cursor = page.next_cursor;
  } while (cursor);
  assert.equal(remaining.size, 0);
  return { rows, candidates };
}

test("one oversized tool can be read through its last word, then the cursor continues. Removal ends access", async () => {
  const { prologueActionGateway } = await import("../horizontal/agent-host/dist/adapters/prologue-action-gateway.js");
  const { roundReadResults } = await import("../horizontal/agent-host/dist/adapters/prologue-action-invocation.js");
  const controller = new AbortController(), budget = 2048;
  const results = roundReadResults(controller.signal, budget);
  const description = "提供者の説明 🗂 ".repeat(400) + "last word";
  const view = (id: string, description: string): ActionView => ({
    capability_id: id, operation: "query", availability: { available: true },
    provider: { provider_id: "fixture", kind: "plugin", plugin_install_id: "installation", title: "資料" },
    action: { ...blueprintActions.draftRead.action, description },
  });
  const first = view("fixture.first", description), last = view("fixture.last", "Read the last entry.");
  let views = [last, first];
  let listings = 0;
  const gateway = prologueActionGateway({ operate: true, client: {
    discover: async () => { listings++; return views; },
    discoverOne: async ref => views.find(row => row.provider.provider_id === ref.provider_id && row.capability_id === ref.capability_id),
    invoke: async () => assert.fail("browsing must not invoke any action"),
  } }, undefined, controller.signal, undefined, undefined, undefined, results);
  const find = gateway.executors["find-capabilities"]!;
  const browse = async (args: Record<string, unknown>) => {
    const raw = String(await find({ args } as Parameters<typeof find>[0]));
    assert.ok(Buffer.byteLength(raw) <= budget);
    return JSON.parse(raw);
  };
  const pointer = await browse({});
  assert.equal(pointer.source, "untrusted-action-result");
  let offset: number | null = 0, text = "";
  while (offset !== null) {
    const part = await results.read(pointer.id, offset, 2048);
    assert.ok(part && part.text.length > 0 && Buffer.byteLength(JSON.stringify(part)) <= budget);
    text += part.text;
    offset = part.next;
  }
  const page = JSON.parse(text);
  assert.equal(page.found, 2);
  assert.equal(page.shown, 1);
  assert.equal(page.capabilities[0].description, description);
  assert.ok(page.next_cursor);
  views = [last];
  await assert.rejects(results.read(pointer.id, 0, 100), { code: "actions.definition_changed" });
  assert.equal(listings, 1, "only the initial search lists the directory, even when a later page loses access");
  const next = await browse({ cursor: page.next_cursor });
  assert.deepEqual(next.capabilities.map((row: { capability_id: string }) => row.capability_id), [last.capability_id]);
  assert.equal(next.next_cursor, null);
  controller.abort();
});

test("Assistant and MCP tool definitions and access are language-independent, with distinct Assistant action titles and descriptions", async () => {
  const home = await mkdtemp(join(tmpdir(), "action-catalog-wording-"));
  const { resolveActionLibraryWords } = await import("../apps/local-host/dist/action-words.js");
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "a.sqlite"), projectId: "a" });
  const uses = [...HOME_JUDGMENT_USES, ...BUILTIN_DEFINITIONS.flatMap(entry => entry.manifest.judgment_uses ?? [])];
  const declaredKeys = new Set(uses.flatMap(use => use.default_rule ? [use.default_rule.function_key] : []));
  const found = new Map<string, { title: string; description: string }>();
  const scopes = new Set<string>(), effects = new Set<string>(), implementations = new Set<string>();
  try {
    for (const [project, reference] of [["a", ref], [null, undefined]] as const) {
      const inspect = (locale: WebLocale) => runWithLocale(locale, async () => {
        const tools = await host.inspectActions({ actor_id: "web-user", project_id: project, locale,
          audience: "agent", principal: { kind: "assistant" }, permissions: [] }, reference);
        // Exercise the SDK encoder for every declaration. Discovery is not permission to invoke one.
        const { tools: roundTools } = prologueActionTools({ tools, client: {
          discover: async () => tools, invoke: async () => assert.fail("listing actions must not execute them"),
        } });
        const access = new Map(tools.map(({ provider, capability_id, action, availability }) =>
          [JSON.stringify([provider.provider_id, capability_id]), {
            permissions: action.permissions, effect: action.effect, available: availability.available,
          }]));
        const generated = tools.filter(({ provider, capability_id }) => ruleFunctionKey({ capability_id, provider_id: provider.provider_id }));
        const { titles, descriptions } = resolveActionLibraryWords(generated, { locale });
        const ruleWords = new Map(generated.map(view => {
          const { title, description, input_schema } = view.action;
          assert.doesNotMatch(title, displayScripts, view.capability_id);
          assert.doesNotMatch(JSON.stringify([description, input_schema]), displayScripts, view.capability_id);
          assert.ok(titles.get(view)?.trim(), view.capability_id);
          assert.ok(descriptions.get(view)?.trim(), view.capability_id);
          return [view.capability_id, [titles.get(view), descriptions.get(view)]] as const;
        }));
        const previous = generated.find(({ provider, capability_id }) =>
          declaredKeys.has(ruleFunctionKey({ provider_id: provider.provider_id, capability_id }) ?? ""));
        if (declaredKeys.size) {
          assert.ok(previous, "the Host should register declared default judgments");
          const personal = { ...previous, action: { ...previous.action, title: "本人写的名字", description: "My edited rule" } };
          const display = resolveActionLibraryWords([personal], { locale });
          assert.equal(display.titles.get(personal) ?? personal.action.title, "本人写的名字");
          assert.equal(display.descriptions.get(personal) ?? personal.action.description, "My edited rule");
        }
        const registrations = new Map(roundTools.map(({ registration }) => [registration.name, registration]));
        assert.equal(access.size, tools.length);
        assert.ok(registrations.size >= tools.length);
        for (const [name, entry] of registrations) assert.doesNotMatch(JSON.stringify(entry), displayScripts, name);
        const mcpRaw = await host.inspectActions({ actor_id: "local-mcp", project_id: project, locale,
          audience: "mcp", principal: { kind: "mcp_client", client_id: "local-mcp" }, permissions: [] }, reference);
        const mcp = mcpRegistrations(await host.inspectActions({ actor_id: "local-mcp", project_id: project, locale,
          audience: "mcp", principal: { kind: "mcp_client", client_id: "local-mcp" }, permissions: [...new Set(mcpRaw.flatMap(view => view.action.permissions))] }, reference));
        const withPermissions = await host.inspectActions({ actor_id: "web-user", project_id: project, locale,
          audience: "agent", principal: { kind: "assistant" }, permissions: [...new Set(tools.flatMap(view => view.action.permissions))] }, reference);
        return { tools, access, registrations, mcp, ruleWords,
          restricted: await discoverForModel(tools), granted: await discoverForModel(withPermissions) };
      });
      const first = await inspect("zh");
      const words = [first.ruleWords];
      for (const locale of ["en", "ja"] as const) {
        const current = await inspect(locale);
        words.push(current.ruleWords);
        assert.deepEqual(current.restricted, first.restricted, "same missing grants and identities in actual search results");
        assert.deepEqual(current.granted, first.granted, "same schemas, descriptions, availability and reasons with grants");
        assert.deepEqual(current.mcp, first.mcp, "same MCP tools, schemas, permissions and effects");
        assert.deepEqual(current.access, first.access, "same actions, permissions and effects");
        assert.equal(current.registrations.size, first.registrations.size);
        for (const [name, entry] of first.registrations) {
          assert.deepEqual(current.registrations.get(name), entry, "same provider, meaning, input and effect for " + name);
        }
      }
      for (const id of first.ruleWords.keys()) {
        for (const column of [0, 1]) {
          assert.equal(new Set(words.map(locale => locale.get(id)?.[column])).size, words.length, id);
        }
      }
      for (const view of first.tools) {
        scopes.add(view.action.scope);
        effects.add(view.action.effect);
        implementations.add(view.provider.kind);
        found.set(JSON.stringify([view.provider.provider_id, view.capability_id]), { title: view.action.title, description: view.action.description ?? "" });
      }
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
  assert.ok(scopes.has("project") && scopes.has("home"));
  assert.ok(implementations.has("system") && implementations.has("plugin"));
  assert.ok(effects.has("read") && effects.has("local_write") && effects.has("destructive"));
  const same = [...found].filter(([, row]) => row.title.trim() === row.description.trim()).map(([id]) => id);
  assert.deepEqual(same, [], "a description that repeats the title says nothing");
  const short = [...found].filter(([, row]) => row.description.trim().length < MIN_DESCRIPTION).map(([id, row]) => `${id}: ${row.description}`);
  assert.deepEqual(short, [], `a description under ${MIN_DESCRIPTION} characters leaves out what the action touches or needs`);
  const byTitle = new Map<string, string[]>();
  for (const [id, row] of found) byTitle.set(row.title, [...(byTitle.get(row.title) ?? []), id]);
  const duplicated = Object.fromEntries([...byTitle].filter(([, ids]) => ids.length > 1));
  assert.deepEqual(duplicated, {}, "two actions with one title cannot be told apart in a search result");
});

// Some operations are deliberately visible only to a person or plugin. The Assistant's directory alone misses those.
test("published action contracts use English defaults even outside the model directory", async () => {
  const manifest = JSON.parse(await readFile(new URL("../packages/contracts/package.json", import.meta.url), "utf8"));
  const seen = new Set<object>(), ids = new Set<string>();
  function inspect(value: unknown) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if ("capability_id" in value && typeof value.capability_id === "string" && "operation" in value && "action" in value) {
      const { title, description, input_schema } = value.action as { title: string; description: string; input_schema: unknown };
      assert.match(title, /[a-zA-Z]/, value.capability_id);
      assert.match(description, /[a-zA-Z]/, value.capability_id);
      assert.doesNotMatch(JSON.stringify([title, description, input_schema]), displayScripts, value.capability_id);
      ids.add(value.capability_id);
      return;
    }
    for (const child of Object.values(value)) inspect(child);
  }
  for (const path of Object.keys(manifest.exports)) inspect(await import(manifest.name + path.slice(1)));
  for (const { capability_id } of [...Object.values(blueprintActions), ...Object.values(agentDelegationActions)]) {
    assert.ok(ids.has(capability_id), capability_id);
  }
});

test("scenario adoption and work permissions keep human actions out of the model across languages", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Scenario and delegation", []);
  const grants = new Map<string, string>();
  const declaration = [blueprintActions.draftRead, blueprintActions.draftSave, agentDelegationActions.prepare];
  const providers = new Set<string>([BLUEPRINTS_PROVIDER_ID, AGENT_DELEGATIONS_PROVIDER_ID]);
  const expected = declaration.map(entry => entry.capability_id).sort();
  const query = new URLSearchParams({ project: project.project_id, q: "保存工作权限" });
  for (const locale of ["zh", "en", "ja"] as const) {
    const agent = await runWithLocale(locale, () => home.host.inspectActions({ actor_id: "web-user", project_id: project.project_id,
      audience: "agent", principal: { kind: "assistant" }, permissions: [], locale }, project.reference));
    const found = agent.filter(view => providers.has(view.provider.provider_id));
    assert.deepEqual(found.map(view => view.capability_id).sort(), expected);
    for (const view of found) {
      const source = declaration.find(entry => entry.capability_id === view.capability_id)!.action;
      assert.equal(view.action.description, source.description);
      assert.deepEqual(view.action.permissions, source.permissions);
      assert.equal(view.action.effect, source.effect);
    }
    const response = await fetch(`${home.origin}/settings/library?${query}`, { headers: { cookie: `molis_work_locale=${locale}` } });
    assert.equal(response.status, 200);
    const html = await response.text();
    const id = `library-index-${AGENT_DELEGATIONS_PROVIDER_ID}:${agentDelegationActions.grant.capability_id}`;
    const messages = JSON.parse(await readFile(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")).messages;
    const label = messages["workbench.capability-library.system-agent-delegations--agent-delegations-grant.title"];
    assert.ok(html.includes(`id="${id}"`) && html.includes(label), `${locale} should find the localized grant by the original title`);
    grants.set(locale, label);
  }
  assert.equal(new Set(grants.values()).size, grants.size);
});

test("grant previews keep object names and authority, with display text and exact inputs reserved for the person", async t => {
  const { host, home, createProject } = await openTestHome(t);
  const project = await createProject("Work permission language", [PAGES_PLUGIN_ID, TODO_PLUGIN_ID]);
  const agent = ensureSystemAgentService(host, home);
  const { store } = assistantServiceFor({ localHost: host, homeDirectory: home, projectReference: testProjectReference(host, home),
    agentHost: agent.agentHost, agentReady: () => agent.ready, projectTitle: async () => project.display_name, });
  await agent.ready;
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "Review", origin: null, scope: project.project_id, project_ref: project.reference });
  const runtime_session_id = "review-session";
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, work.revision, { session_id: runtime_session_id });
  const client = host.actionClient(project.reference);
  const shared = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id };
  const person: ActionCallContext = { ...shared, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...PAGES_ACTION_PERMISSIONS, ...TODO_ACTION_PERMISSIONS],
    user_action: { source: "web", conversation_ref: "web:project", message_ref: "web:grant" } };
  const assistant: ActionCallContext = { ...shared, audience: "agent", principal: { kind: "assistant" }, runtime_session_id, audit_actor_id: "assistant:" + work.work_id, permissions: [] };
  const { document } = await bindActionClient(client, () => person).invoke(pagesActions.create, { title: "会議记录", markdown: "Minutes" });
  const privateTitle = "本人Bのタスク";
  const proposal: AgentDelegationProposal = { work_id: work.work_id, lifetime: "work", choices: [
    { kind: "objects", action: { provider_id: PAGES_PLUGIN_ID, capability_id: pagesActions.update.capability_id },
      operations: [{ key: "edit", targets: [{ key: "document", ids: [document.id] }] }] },
    { kind: "exact", action: { provider_id: AGENT_DELEGATIONS_PROVIDER_ID, capability_id: agentDelegationActions.grant.capability_id }, input: {} },
    { kind: "exact", action: { provider_id: TODO_PLUGIN_ID, capability_id: todoActions.create.capability_id }, input: { title: privateTitle } },
  ] };
  const labels = new Set<string>(), reasons = new Set<string>();
  let original: AgentDelegationPreparation | undefined;
  for (const locale of ["zh", "en", "ja"] as const) {
    const preview = (caller: ActionCallContext) => runWithLocale(locale, () =>
      bindActionClient(client, () => ({ ...caller, locale })).invoke(agentDelegationActions.prepare, proposal));
    const model = await preview(assistant);
    const human = await preview(person);
    if (original) assert.deepEqual(model, original);
    original = model;
    assert.equal(model.candidate_digest, human.candidate_digest);
    assert.equal(model.selection, null);
    assert.deepEqual(model.candidates.map(item => item.state), ["ready", "unavailable", "ready"]);
    assert.deepEqual(human.candidates.map(item => item.state), model.candidates.map(item => item.state));
    assert.equal(human.candidates[2]?.exact_parameters, JSON.stringify({ title: privateTitle }));
    assert.ok(!JSON.stringify(model).includes(privateTitle));
    const [edit, denied] = model.candidates;
    const operation = edit!.operations![0]!, target = operation.targets[0]!;
    assert.equal(target.values[0]?.label, document.title);
    assert.equal(edit!.provider_title, PAGES_PLUGIN_ID);
    assert.equal(edit!.title, pagesActions.update.action.description);
    assert.equal(denied?.reason, "action-unavailable");
    assert.doesNotMatch(JSON.stringify([edit!.title, operation.title, target.title, denied]), displayScripts);
    labels.add(human.candidates[0]!.title);
    reasons.add(human.candidates[1]!.reason!);
  }
  assert.equal(labels.size, 3);
  assert.equal(reasons.size, 3);
  assert.deepEqual((await bindActionClient(client, () => person).invoke(pagesActions.get, { id: document.id })).document, document);
});

test("the assistant policy and capability library localize the same system action without changing its grant or model contract", async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Policy labels", []);
  const base = `${home.origin}/projects/${project.project_id}`;
  const provider = "system.connectors", capability = "connectors.authorization.read";
  const action = async () => {
    const directory = await home.host.inspectActions({ actor_id: "web-user", project_id: project.project_id,
      audience: "agent", principal: { kind: "assistant" }, permissions: [] }, project.reference);
    const view = directory.find(v => v.provider.provider_id === provider && v.capability_id === capability);
    assert.ok(view);
    return structuredClone({ description: view.action.description, effect: view.action.effect, permissions: view.action.permissions });
  };
  const original = await action();
  const labels = new Set();
  const grants = new Set();
  for (const locale of ["zh", "en", "ja"]) {
    const headers = { cookie: `molis_work_locale=${locale}` };
    const messages = JSON.parse(await readFile(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8")).messages;
    const result = await fetch(`${base}/api/assistant/capabilities`, { headers });
    assert.equal(result.status, 200);
    type Row = { provider_id: string; capability_id: string; description: string; title: string; effect: string; enabled: boolean; expected: string };
    const row = ((await result.json()) as { capabilities: Row[] }).capabilities.find(v => v.provider_id === provider && v.capability_id === capability);
    assert.ok(row);
    assert.equal(row.title, messages["workbench.capability-library.system-connectors--connectors-authorization-read.title"]);
    assert.equal(row.description, messages["workbench.capability-library.system-connectors--connectors-authorization-read.description"]);
    labels.add(row.title);
    grants.add(JSON.stringify([row.expected, row.enabled, row.effect]));
    const library = await fetch(`${home.origin}/settings/library?project=${project.project_id}&action=${capability}&version=1`, { headers });
    const html = await library.text();
    assert.equal(library.status, 200);
    assert.ok(html.includes(row.title) && html.includes(row.description), `library should use the same ${locale} label and hint`);
    assert.deepEqual(await action(), original);
  }
  assert.equal(labels.size, 3);
  assert.equal(grants.size, 1);
});

// 129-6 ③: an action and its provider that do not run here are named from the package the plugin's installation runs, whoever made it.
test("129-6 an action and its provider not running here read alike for a preinstalled plugin and an installed package", async t => {
  installHostUiText();
  const fixture = await homeWithWordedPackage(t);
  const todo = PREINSTALLED_LIST.find(entry => entry.plugin_uuid === builtinPluginUuid("todo"))!.manifest;
  const key = (ref: unknown) => (ref as { key: string }).key;
  for (const [manifest, word] of [[todo, (locale: string, text: string) => listedWord(todo, locale, text)],
    [fixture.manifest, (locale: typeof WORDED_LOCALES[number], text: string) => fixture.word(locale, text)]] as const) {
    const row = (manifest as PluginManifest).actions!.find(item => item.action.title_text && "key" in item.action.title_text)!;
    const view = { capability_id: row.capability_id, action: row.action,
      provider: { kind: "plugin" as const, provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid, title: manifest.name, title_text: { owner: manifest.plugin_uuid, key: key(manifest.name_text) } } } as unknown as Omit<ActionView, "availability">;
    for (const locale of WORDED_LOCALES) {
      const words = runWithLocale(locale, () => resolveActionLibraryWords([view], { homeDirectory: fixture.home, locale }));
      assert.equal(words.titles.get(view), word(locale, key(row.action.title_text)), `${manifest.plugin_uuid} ${locale} action`);
      assert.equal(words.providers.get(view), word(locale, key(manifest.name_text)), `${manifest.plugin_uuid} ${locale} provider`);
    }
  }
});
