import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { serviceInstance, servicePlugin, startFixture } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import { pluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createSourcePullPort, DEMO_PROJECT_ID, existingPartitionPluginHost, ExtensionHost, homeIntegrationRegistry, IntegrationRegistry, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { homeConnectorDirectory, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionAudience } from "@molis-ai/molis-work-contracts/platform/actions";
import { WEB_SEARCH_BUILTIN_SOURCE, WEB_SEARCH_QUOTA_EXHAUSTED, type WebSearchSettingsView, type WebSearchQueryResponse } from "@molis-ai/molis-work-contracts/services/web-search";
import { connectorControl } from "./fixtures/connector-control.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { PLUGIN_PACKAGE_FILES, type PluginContribution } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PACKAGE_ACTIONS, packageManifest, payloadOf, withStage } from "./fixtures/code-package.js";
import { defineSettingsActions } from "@molis-ai/molis-work-plugin-sdk";
import { openTestHome } from "./fixtures/test-home.js";
import { fixture, operationsOf, person, ref } from "./fixtures/home-sandbox.js";
import { scriptAnysearchNetwork } from "./fixtures/source-network.js";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { actionClientFailure, modelActionFailure } from "../horizontal/agent-host/dist/adapters/prologue-action-invocation.js";
import { renderWebSearchSentence } from "../apps/workbench/dist/settings-connection-lines.js";

/**
 * The default web search source (specs/assistant-service-connections §13.7; ASC-54, ASC-55). The three search services are reached
 * through a fake `fetch`: the user decided 2026-11-18 to test them against fakes, real keys later in an isolated Home.
 */
type Seen = { url: string; method: string; headers: Record<string, string>; body: unknown };

function searchActions(host: MolisWorkLocalHost, project?: Parameters<MolisWorkLocalHost["actionClient"]>[0]) {
  const client = project ? host.actionClient(project) : host.homeActionClient();
  const partitionId = project?.project_id ?? null;
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: partitionId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["web_search:query", "web_search:manage", "connections:use"] };
  return {
    settings: () => client.invoke(person, { capability_id: "connectors.web_search.sources" }, {}) as Promise<WebSearchSettingsView>,
    choose: (source_id: string) => client.invoke(person, { capability_id: "connectors.web_search.default.set" }, { source_id }) as Promise<WebSearchSettingsView>,
    query: (input: { query: string; count?: number }, audience: ActionAudience = "agent", assert_authority_current?: () => void, signal?: AbortSignal) =>
      client.invoke({ ...person, audience, assert_authority_current, ...(signal ? { signal } : {}) }, { capability_id: "connectors.web_search.query" }, input) as Promise<WebSearchQueryResponse>,
  };
}

async function withHome(t: test.TestContext, run: (home: string, seen: Seen[], answer: (fn: (seen: Seen) => Response | Promise<Response>) => void, search: ReturnType<typeof searchActions>) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-web-search-"));
  const before = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = home;
  const seen: Seen[] = [];
  let reply: (seen: Seen) => Response | Promise<Response> = () => Response.json({ results: [] });
  oauthNetwork(t, async (url, init) => {
    const entry = { url, method: init.method, headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ? JSON.parse(init.body) : undefined };
    seen.push(entry);
    return reply(entry);
  });

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  try {
    await homeIntegrationRegistry(home);
    await run(home, seen, fn => { reply = fn; }, searchActions(host));
  } finally {
    await host.close();
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
}

async function withBuiltin(t: test.TestContext, network: Omit<Parameters<typeof scriptAnysearchNetwork>[1], "system" | "proxy">,
  run: (seen: ReturnType<typeof scriptAnysearchNetwork>, search: ReturnType<typeof searchActions>) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "molis-work-web-search-"));
  const before = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = home;
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false, ...network });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try { await run(seen, searchActions(host)); }
  finally {
    await host.close();
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
}

const connect = (home: string, serviceId: string, token: string) =>
  withConnectorConnections(home, store => store.createToken({ serviceId, displayName: serviceId, token }).connection_id);

test("ASC-54: the search sources come from declarations, and the built-in source is the default until the person picks another", async t => {
  await withHome(t, async (home, _seen, _answer, search) => {
    const directory = await homeConnectorDirectory(home);
    const searchServices = directory.filter(entry => entry.uses?.includes("web_search")).map(entry => entry.connector_id).sort();
    assert.deepEqual(searchServices, ["brave-search", "deepseek-search", "tavily"], "only services declaring a web_search integration are search sources");
    assert.ok(directory.find(entry => entry.connector_id === "linear")?.uses?.includes("category"), "a declared category is a use");
    assert.deepEqual(directory.find(entry => entry.connector_id === "linear")?.categories, ["project-tracker"]);
    const settings = await search.settings();
    assert.equal(settings.default_source, WEB_SEARCH_BUILTIN_SOURCE);
    assert.equal(settings.default_unusable, false);
    assert.deepEqual(settings.sources.filter(source => source.kind === "service").map(source => source.state), ["not_connected", "not_connected", "not_connected"]);
    await assert.rejects(search.choose("service:tavily"), { code: "connector.web_search.source_unknown" }, "a service with no account cannot be the default");
  });
});

// D5-05 (113): the built-in source is one AnySearch `search` call through the one AnySearch transport; no result page is fetched and
// nothing is kept for the search but its last-use line.
test("ASC-54 D5-05: the built-in source answers with one AnySearch search and the snippets AnySearch returns", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-web-search-"));
  const before = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = home;
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const search = searchActions(host);
    const answer = await search.query({ query: "interview evidence" });
    assert.deepEqual(seen.calls, ["search"], "one search request, and no page is fetched to make a snippet");
    assert.equal(seen.recordQueries, 0);
    assert.equal(answer.source.source_id, WEB_SEARCH_BUILTIN_SOURCE);
    assert.deepEqual(answer.results, [{ title: "Interview research", url: "https://research.example/interviews", snippet: "Original evidence" }]);
    assert.equal((await search.settings()).last_use?.source_id, WEB_SEARCH_BUILTIN_SOURCE);
    // A call whose authority is gone is refused as it is, before anything is sent, not reported as AnySearch failing.
    await assert.rejects(search.query({ query: "interview evidence" }, "agent", () => { throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); }), { code: "actions.forbidden" });
    assert.deepEqual(seen.calls, ["search"], "nothing more was sent");
  } finally {
    await host.close();
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
});

const QUOTA_ANSWER = "Free quota exhausted. A valid API key is required to continue. Please configure your API key, or register at https://www.anysearch.com/login?mode=signUp to get one.";

test("the built-in search says its free quota is used up, and stops saying so once it answers again", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-web-search-"));
  const before = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = home;
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false, text: QUOTA_ANSWER });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const search = searchActions(host);
    const builtin = async () => { const view = await search.settings(); return { ...view.sources.find(source => source.source_id === WEB_SEARCH_BUILTIN_SOURCE)!, default_unusable: view.default_unusable }; };
    const refused = await search.query({ query: "interview evidence" }).then(() => assert.fail("expected a refusal"), (error: unknown) => error);
    assert.ok(refused instanceof ActionError);
    assert.deepEqual([refused.code, refused.kind, refused.text_key, refused.recovery],
      [WEB_SEARCH_QUOTA_EXHAUSTED, "unavailable", "workbench.connectors.error.search-free-quota", "reconnect"]);
    for (const [locale, words] of [["zh", /免费额度已用完.*外部连接/u], ["en", /free quota.*External connections/u], ["ja", /無料枠.*外部接続/u]] as const) {
      assert.match(runWithLocale(locale, () => readWorkbenchText(refused.text_key!)), words);
    }
    const system = { provider: { kind: "system" } } as Parameters<typeof actionClientFailure>[0];
    const forModel = modelActionFailure(actionClientFailure(system, refused, true) as ActionError);
    assert.ok(forModel.startsWith(`${WEB_SEARCH_QUOTA_EXHAUSTED}: `));
    assert.match(forModel, /Stop searching.*own key.*External connections/u);
    assert.ok("HOST_RESPONSE_INVALID: ".length + forModel.indexOf("External connections") + "External connections".length <= 240, "the runtime may keep only the first 240 characters");
    const plugin = { provider: { kind: "plugin" } } as Parameters<typeof actionClientFailure>[0];
    assert.equal(modelActionFailure(actionClientFailure(plugin, pluginRaised(new ActionError(refused.code, refused.message, { kind: refused.kind, text_key: refused.text_key! }))) as ActionError), `${WEB_SEARCH_QUOTA_EXHAUSTED}: unavailable`, "a plugin's error never carries the platform's instructions");

    const spent = await builtin();
    assert.deepEqual([spent.state, spent.default_unusable], ["quota_exhausted", true]);
    assert.ok(Number.isFinite(Date.parse(spent.refused_at!)));
    const settings = await search.settings();
    assert.match(runWithLocale("en", () => renderWebSearchSentence(settings, [])), /is-needed.*no free quota left.*data-state="quota_exhausted"/su, "Settings says why searches fail");
    assert.equal((await search.choose(WEB_SEARCH_BUILTIN_SOURCE)).default_source, WEB_SEARCH_BUILTIN_SOURCE, "it can still be chosen: the quota may come back");

    seen.text = JSON.stringify({ results: [{ url: "https://research.example/quota", title: "Free quota exhausted", snippet: "Free quota exhausted" }] });
    assert.equal((await search.query({ query: "quota" })).results.length, 1, "a result about quotas is a result");
    const back = await builtin();
    assert.deepEqual([back.state, back.default_unusable, back.refused_at], ["ready", false, undefined]);
  } finally {
    await host.close();
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
});

test("the used-up notice goes away once the person chooses another source, and a search still out does not bring it back", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-web-search-"));
  const before = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = home;
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false, hold: true, text: QUOTA_ANSWER });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  try {
    await homeIntegrationRegistry(home);
    const search = searchActions(host), other = connect(home, "tavily", "tvly-test-key");
    const builtin = async () => { const view = (await search.settings()).sources.find(source => source.source_id === WEB_SEARCH_BUILTIN_SOURCE)!; return [view.state, view.refused_at !== undefined]; };
    /** Sends a search, does `meanwhile` before AnySearch answers it, and returns what the search was refused with. */
    const refusedAfter = async (meanwhile?: () => Promise<unknown>) => {
      const sent = seen.calls.length;
      let ended = false;
      const outcome = search.query({ query: "interview evidence" }).then(() => "answered", (error: { code?: string }) => error.code).finally(() => { ended = true; });
      while (seen.calls.length === sent && !ended) await new Promise(resolve => setImmediate(resolve));
      assert.equal(ended, false, "the search went out before it was answered");
      await meanwhile?.();
      seen.answer();
      return outcome;
    };
    assert.equal(await refusedAfter(), WEB_SEARCH_QUOTA_EXHAUSTED);
    assert.deepEqual(await builtin(), ["quota_exhausted", true]);
    const left = await search.choose(other);
    assert.deepEqual(await builtin(), ["ready", false], "no search asks it any more, so nothing would ever take the notice back");
    assert.doesNotMatch(runWithLocale("en", () => renderWebSearchSentence(left, [])), /quota/u, "Settings stops saying it too");

    await search.choose(WEB_SEARCH_BUILTIN_SOURCE);
    assert.equal(await refusedAfter(() => search.choose(other)), WEB_SEARCH_QUOTA_EXHAUSTED, "the search that was out still says why it failed");
    assert.deepEqual(await builtin(), ["ready", false], "and leaves no notice on a source the person has left");

    await search.choose(WEB_SEARCH_BUILTIN_SOURCE);
    assert.equal(await refusedAfter(), WEB_SEARCH_QUOTA_EXHAUSTED);
    assert.deepEqual(await builtin(), ["quota_exhausted", true], "chosen again, its next search says how it stands");
  } finally {
    await host.close();
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
});

test("one-character queries and the provider's complete formatted excerpt survive the public action", async t => {
  const snippet = "# 標題\n\n短。\n\n" + "本來的換行與 [連結](https://example.org)。 ".repeat(24);
  await withBuiltin(t, { snippet }, async (seen, search) => {
    for (const query of ["水", "  two  words\nand a line  "]) {
      const result = await search.query({ query });
      assert.equal((seen.arguments.at(-1) as { query: string }).query, query);
      assert.equal(result.results[0]?.snippet, snippet);
    }
  });
});

test("a selected search provider uses another plugin's service and cannot complete the search after detaching", async t => {
  const h = await fixture(t);
  const { home } = h, search = searchActions(h.host, h.reference);
  const registry = await homeIntegrationRegistry(home);
  const service = "archive", integration = "archive-search";
  const { connection_services, ...base } = integrationPackage(undefined, { serviceId: service, connectionsUse: true }).payload.manifest;
  registry.attach(serviceInstance({ ...base, connection_services, integrations: undefined }, "archive-service"));
  const manifest = { ...base, plugin_uuid: "a95673b4-d6a3-4ae5-8431-7834e3907751",
    integrations: [{ integration_id: integration, service_id: service, kind: "web_search" as const }] };
  const contribution: PluginContribution = {
    web_search: { [integration]: { async search({ query }, control) {
      assert.ok(control.account);
      const reply = await control.account.request({ url: "https://api.example-feed.com/search?q=" + encodeURIComponent(query) });
      return { ok: true, results: JSON.parse(reply.body) };
    } } },
  };
  const ambiguous = { ...manifest, integrations: [...manifest.integrations, { ...manifest.integrations[0]!, integration_id: "other-search" }] };
  assert.throws(() => registry.attach(serviceInstance(ambiguous, "installed-archive", { partitionId: DEMO_PROJECT_ID, contribution: () => contribution })),
    { code: "plugin.integration_declaration_conflict" });
  const instance = (partition: string) => serviceInstance(manifest, "installed-archive", { partitionId: partition, contribution: () => contribution, granted: p => p === "connections:use" });
  const project = instance(DEMO_PROJECT_ID);
  registry.attach(project);
  const other = serviceInstance({ ...manifest, plugin_uuid: "c63b51cb-bf9e-4ed6-93d7-8e8d395265d7",
    integrations: [{ ...manifest.integrations[0]!, integration_id: "replacement" }] }, "replacement", {
    partitionId: DEMO_PROJECT_ID, contribution: () => ({ web_search: { replacement: contribution.web_search![integration]! } }), granted: p => p === "connections:use",
  });
  assert.throws(() => registry.attach(other), { code: "plugin.integration_declaration_conflict" });
  const id = withConnectorConnections(home, store => store.createToken({ serviceId: service, displayName: "Archive", token: "archive-fixture" }).connection_id);
  assert.equal((await search.settings()).sources.find(row => row.source_id === id)?.state, "ready");
  await search.choose(id);
  const results = [{ title: "Archive", url: "https://archive.example/", snippet: "水" }];
  let detachOnSend = false;
  const sent = oauthNetwork(t, async (_url, init) => {
    assert.equal(init.headers.authorization, "Bearer archive-fixture");
    if (detachOnSend) registry.detach(manifest.plugin_uuid, project);
    return Response.json(results);
  });
  assert.deepEqual((await search.query({ query: " 水 " })).results, results);
  assert.equal(new URL(sent[0]!).searchParams.get("q"), " 水 ");
  await assert.rejects(searchActions(h.host).query({ query: "水" }), { code: "connector.web_search.source_unusable" });
  const previous = (await search.settings()).last_use;
  detachOnSend = true;
  await assert.rejects(search.query({ query: "again" }), { code: "connector.web_search.source_unusable" });
  await assert.rejects(search.query({ query: "again" }), { code: "connector.web_search.source_unusable" });
  assert.equal(sent.length, 2);
  assert.deepEqual((await search.settings()).last_use, previous);
  registry.attach(other);
  assert.equal((await search.settings()).default_unusable, true);
  await assert.rejects(search.query({ query: "again" }), { code: "connector.web_search.source_unusable" });
  assert.equal(sent.length, 2, "a replacement provider does not inherit the person's choice");
  registry.detach(other.definition.manifest.plugin_uuid);
  registry.attach(instance(PERSONAL_SPACE_PROJECT_ID));
  detachOnSend = false;
  assert.deepEqual((await searchActions(h.host).query({ query: "水" })).results, results);
  await assert.rejects(search.query({ query: "水" }), { code: "connector.web_search.source_unusable" });
  assert.equal(sent.length, 3);
});

test("an installed search provider resolves in its partition and loads only for a query within its declared limit", async t => {
  const h = await fixture(t);
  const service = "research-search", id = "library-search";
  const manifest = { ...integrationPackage(undefined, { serviceId: service, connectionsUse: true }).payload.manifest,
    integrations: [{ integration_id: id, service_id: service, kind: "web_search" as const, max_query_characters: 1 }] };
  const loads = t.mock.method(ExtensionHost.prototype, "load");
  const workerLoads = () => loads.mock.calls.filter(call => call.arguments[2].plugin_uuid === manifest.plugin_uuid).length;
  await h.install({ payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: `
    export default { start() { return {
      web_search: { "library-search": { async search({ query, count }, control) {
        const res = await control.account.request({ url: "https://api.example-feed.com/search?q=" + encodeURIComponent(query) + "&count=" + count });
        return { ok: true, results: JSON.parse(res.body) };
      } } },
    }; } };
  ` }) });
  assert.equal(workerLoads(), 1);
  loads.mock.resetCalls();
  await h.reopen();
  const registry = await homeIntegrationRegistry(h.home);
  const account = withConnectorConnections(h.home, store => store.createToken({ serviceId: service, displayName: "Library", token: "research-fixture" }).connection_id);
  const expected = [{ title: "Research", url: "https://research.example/", snippet: "From the selected account" }];
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(new URL(url).searchParams.get("q"), "文");
    assert.equal(new URL(url).searchParams.get("count"), "2");
    assert.equal(init.headers.authorization, "Bearer research-fixture");
    return Response.json(expected);
  });
  const search = searchActions(h.host, h.reference);
  assert.equal((await search.settings()).sources.find(row => row.source_id === account)?.state, "ready");
  await search.choose(account);
  const provider = registry.webSearchProviders(DEMO_PROJECT_ID).find(item => item.id === service);
  assert.ok(provider);
  await provider.resolve();
  assert.equal(workerLoads(), 0);
  await assert.rejects(search.query({ query: "文字" }), { code: "connector.web_search.query_invalid", text_key: "workbench.connectors.error.search-limit" });
  assert.equal(workerLoads(), 0);
  assert.equal(sent.length, 0);
  assert.deepEqual((await search.query({ query: "文", count: 2 })).results, expected);
  assert.equal(workerLoads(), 1);
  const used = (await search.settings()).last_use;
  await assert.rejects(searchActions(h.host).query({ query: "文" }), { code: "connector.web_search.source_unusable" });
  registry.detach(manifest.plugin_uuid);
  await assert.rejects(search.query({ query: "文" }), { code: "connector.web_search.source_unusable" });
  assert.equal(sent.length, 1);
  assert.deepEqual((await search.settings()).last_use, used);
});

test("disabling an installed package closes its source, search, action, page and setting and keeps the service", async t => {
  const h = await openTestHome(t), project = await h.createProject("Library");
  const client = h.host.actionClient(project.reference), caller = person(project.project_id);
  const service = "library", base = integrationPackage(undefined, { serviceId: service, integrationId: "updates", connectionsUse: true }).payload.manifest;
  const plugin_id = base.plugin_uuid;
  const { read, write } = defineSettingsActions({ scope: "project",
    read: { capability_id: "library.settings.read", title: "Read title", description: "Read the library title", permissions: [] },
    write: { capability_id: "library.settings.write", title: "Rename", description: "Change the library title", permissions: [], effect: "local_write" } });
  const manifest = {
    ...base, integrations: [...base.integrations!, { integration_id: "catalog", service_id: service, kind: "web_search" as const }],
    actions: [packageManifest("library").actions!.find(action => action.capability_id === PACKAGE_ACTIONS.list)!, read, write],
    ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: "library" } },
    settings_entries: { entries: [{ key: "title", title: { key: "library.title" }, layers: ["project" as const], schema: { type: "string" as const } }],
      read: ref(read), write: ref(write) },
  };
  const files = {
    "locales/en.json": JSON.stringify({ format_version: 1, owner: plugin_id, locale: "en", messages: { "library.title": "Library title" } }),
    "client.mjs": `export default async host => {
      const [book] = await host.invokeAction({ capability_id: "fixture.notes.list", version: 1 }, {});
      host.root.textContent = book.text;
    };`,
    "index.mjs": `export default { start({ services }) {
      const title = () => services.storage.get("title") ?? "Books";
      const settings = () => ({ values: [{ key: "title", revision: title(), state: "ok", value: title(), source: "project", layers: { project: title() } }] });
      return {
        views: [],
        sources: { updates(binding) { return {
          connector_driver: { driver_id: "updates", async health() { return { ok: true, status: "connected", message: binding.source_id }; },
            async poll() { return { ok: true, mode: "live", events: [], cursor_after: null }; } },
          signal_adapter: { adapter: { plugin_id: "${plugin_id}" }, toSignalDraft() { throw new Error("no events"); } },
        }; } },
        web_search: { catalog: { async search({ query }) {
          return { ok: true, results: [{ title: title(), url: "https://library.example/", snippet: query }] };
        } } },
        actions: [
          { capability_id: "fixture.notes.list", version: 1, handle: () => [{ id: "1", text: title() }] },
          { capability_id: "library.settings.read", version: 1, handle: settings },
          { capability_id: "library.settings.write", version: 1, handle: (_caller, input) => { services.storage.set("title", input.change.set); return settings(); } },
        ],
      };
    } };`,
  };
  withStage(files, manifest);
  const bundle = { payload: payloadOf(manifest, files) };
  const { preview_id } = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id, consent: true });
  const registry = await homeIntegrationRegistry(h.home);
  const listed = () => registry.connectionServices().some(item => item.declaration.service_id === service);
  assert.ok(listed());
  const account = withConnectorConnections(h.home, store => store.createToken({ serviceId: service, displayName: "Library", token: "library-fixture" }).connection_id);
  const bind = () => registry.bind("updates", "source", { source_id: "my-books", connection_id: account, credential_ref: null, config: {} }, undefined, project.project_id);
  assert.equal((await (await bind()).connector_driver.health(connectorControl())).message, "my-books");
  const search = searchActions(h.host, project.reference);
  await search.choose(account);
  const actions = () => operationsOf(client, caller, plugin_id);
  const offered = await actions();
  const invoke = (capability_id: string, input: unknown) => {
    const action = offered.find(row => row.capability_id === capability_id);
    assert.ok(action?.availability.available, capability_id);
    return client.invoke(caller, { capability_id, provider_id: action.provider.provider_id }, input);
  };
  const prefix = "/projects/" + project.project_id;
  const page = () => fetch(h.origin + prefix + "/plugins/" + plugin_id + "?frame=workbench");
  const frame = await page();
  assert.equal(frame.status, 200);
  assert.ok((await frame.text()).includes(prefix + "/plugins/" + plugin_id + "/client.mjs?v="));
  const setting = async () => (await invoke(read.capability_id, { keys: ["title"] }) as { values: { value: string; revision: string }[] }).values[0]!;
  const before = await setting();
  assert.equal(before.value, "Books");
  await invoke(write.capability_id, { key: "title", layer: "project", change: { set: "Travel" }, expected_revision: before.revision, request_id: "rename" });
  assert.equal((await setting()).value, "Travel");
  assert.deepEqual(await invoke("fixture.notes.list", {}), [{ id: "1", text: "Travel" }]);
  assert.equal((await search.query({ query: "maps" })).results[0]?.title, "Travel");
  // It declares no route of its own; starting it again is the platform's, offered for every plugin.
  await h.web.post(prefix + "/api/plugins/" + plugin_id + "/restart", {});
  assert.equal((await setting()).value, "Travel");

  await h.web.post(prefix + "/api/plugin-trust/installed/disable", { plugin_id });
  assert.equal(listed(), true);
  await assert.rejects(bind(), { code: "plugin.integration_unavailable" });
  await assert.rejects(search.query({ query: "maps" }), { code: "connector.web_search.source_unusable" });
  assert.deepEqual(await actions(), []);
  await assert.rejects(invoke("fixture.notes.list", {}), { code: "actions.plugin_disabled" });
  assert.equal((await page()).status, 409);
  await assert.rejects(setting(), { code: "actions.plugin_disabled" });
  await assert.rejects(invoke(write.capability_id, { key: "title", layer: "project", change: { set: "New" }, expected_revision: "Travel", request_id: "closed" }), { code: "actions.plugin_disabled" });
});

test("ASC-54 SUP-06: a search the caller cancels while AnySearch has not answered ends at once as cancelled, with no clock and no last use", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-web-search-"));
  const before = process.env.MOLIS_WORK_HOME;
  process.env.MOLIS_WORK_HOME = home;
  const seen = scriptAnysearchNetwork(t, { system: "1.1.1.1", proxy: false, hold: true });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    const search = searchActions(host), stop = new AbortController(), reason = new Error("the person stopped the search");
    const pending = search.query({ query: "interview evidence" }, "agent", undefined, stop.signal);
    const outcome = pending.then(() => "answered", (error: unknown) => error);
    await seen.sent;
    stop.abort(reason);
    const error = await outcome;
    assert.notEqual(error, "answered");
    assert.notEqual((error as { code?: string }).code, "connector.web_search.provider", "a cancelled search is not reported as AnySearch giving no result");
    assert.equal(error, reason, "the call ends with the caller's own reason");
    assert.ok(seen.destroyed >= 1, "the request that was out is torn down");
    assert.deepEqual(seen.calls, ["search"]);
    assert.equal((await search.settings()).last_use, null, "a cancelled search records no last use");
  } finally {
    await host.close();
    if (before === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before;
    await rm(home, { recursive: true, force: true });
  }
});

test("ASC-54 SCAF-07: a chosen Tavily account answers the search and the result names that account", async t => {
  await withHome(t, async (home, seen, answer, search) => {
    const [id, other] = withConnectorConnections(home, store => ["Research", "Personal"].map(displayName =>
      store.createToken({ serviceId: "tavily", displayName, token: displayName === "Research" ? "tvly-test-key" : "tvly-other" }).connection_id));
    answer(() => Response.json({ results: [{ title: "Molis", url: "https://example.com/molis", content: "A local-first workbench", published_date: "2026-11-01" },
      { title: "no address", url: "javascript:alert(1)", content: "dropped" }] }));
    const settings = await search.choose(id);
    assert.equal(settings.default_source, id);
    assert.equal(settings.sources.find(source => source.source_id === other)?.account_label, "Personal");
    // ASC-54: only query and count belong to the caller. Extra input cannot choose an account or add provider request fields.
    const input = { query: "molis work", count: 3, source_id: other, search_depth: "advanced" };
    const result = await search.query(input);
    assert.equal(result.source.source_id, id);
    assert.equal(result.source.service_id, "tavily");
    assert.equal(result.source.account_label, "Research");
    assert.deepEqual(result.results, [{ title: "Molis", url: "https://example.com/molis", snippet: "A local-first workbench", published: "2026-11-01" }],
      "results keep their address; a result without a web address is dropped");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, "https://api.tavily.com/search");
    assert.equal(seen[0]!.headers.authorization, "Bearer tvly-test-key");
    assert.deepEqual(seen[0]!.body, { query: "molis work", max_results: 3, search_depth: "basic" });
    const after = await search.settings();
    assert.equal(after.last_use?.source_id, id);
    assert.equal(after.last_use?.audience, "agent");
    // Reloading reads the same default: it is the Home's, not a page's.
    assert.equal((await search.settings()).default_source, id);
    // A search cancelled or no longer allowed by the time the answer comes writes nothing: the last use stays the earlier one.
    const asked = seen.length;
    const stopped = () => { if (seen.length > asked) throw new ActionError("actions.cancelled", "cancelled", { text_key: "" }); };
    await assert.rejects(search.query({ query: "molis again" }, "user", stopped), { code: "actions.cancelled" }, "said as stopped, not as a network failure");
    const kept = (await search.settings()).last_use;
    assert.equal(seen.length, asked + 1, "the service answered before the call was stopped");
    assert.deepEqual([kept?.used_at, kept?.audience], [after.last_use?.used_at, "agent"], "a cancelled search leaves no record");
  });
});

test("a plugin's web query through a chosen account learns the service's name and never the account's", async t => {
  await withHome(t, async (home, _seen, answer, search) => {
    const id = withConnectorConnections(home, store => store.createToken({ serviceId: "tavily", displayName: "Research", token: "tvly-test-key" }).connection_id);
    answer(() => Response.json({ results: [] }));
    await search.choose(id);
    const pulled = await createSourcePullPort({ home }).pull({ kind: "web_query", operation_id: "account-named", source_name: "Tides", query: "tides", read_pages: 1 },
      { signal: new AbortController().signal, current() {}, async beforeEffect() {}, async hold() {} });
    assert.deepEqual(pulled.search, { source_id: id, title: "Tavily" });
    assert.ok(!JSON.stringify(pulled).includes("Research"));
  });
});

test("Brave and DeepSeek are asked the way their own APIs say", async t => {
  await withHome(t, async (home, seen, answer, search) => {
    const brave = connect(home, "brave-search", "BSA-test-key");
    const deepseek = connect(home, "deepseek-search", "sk-test-key");
    answer(entry => entry.url.startsWith("https://api.search.brave.com")
      ? Response.json({ web: { results: [{ title: "B", url: "https://b.example/", description: "brave", meta_url: { hostname: "b.example" } }] } })
      : Response.json({ results: [{ title: "D", url: "https://d.example/", snippet: "deepseek", site_name: "D site", date: "2026-11-10" }] }));
    await search.choose(brave);
    const fromBrave = await search.query({ query: "molis" }, "user");
    assert.equal(seen[0]!.headers["x-subscription-token"], "BSA-test-key");
    assert.equal(seen[0]!.headers.authorization, undefined, "Brave's key goes only in its own header");
    assert.equal(new URL(seen[0]!.url).searchParams.get("count"), "5");
    assert.deepEqual(fromBrave.results, [{ title: "B", url: "https://b.example/", snippet: "brave", site: "b.example" }]);
    await search.choose(deepseek);
    const fromDeepSeek = await search.query({ query: "molis", count: 2 }, "user");
    assert.equal(seen[1]!.url, "https://api.deepseek.com/v1/tools/search");
    assert.equal(seen[1]!.method, "POST");
    assert.deepEqual(seen[1]!.body, { query: "molis", count: 2 });
    assert.deepEqual(fromDeepSeek.results, [{ title: "D", url: "https://d.example/", snippet: "deepseek", site: "D site", published: "2026-11-10" }]);
    // 113-5 ⑥: how many results is the caller's to say; the platform no longer cuts it to 10 (a count above 10 used to be refused).
    // A service whose own API has a limit is asked at that limit (Brave: 20); one without is asked what was asked.
    await search.query({ query: "molis", count: 25 }, "user");
    assert.deepEqual(seen[2]!.body, { query: "molis", count: 25 }, "DeepSeek is asked for all 25");
    await search.choose(brave);
    await search.query({ query: "molis", count: 25 }, "user");
    assert.equal(new URL(seen[3]!.url).searchParams.get("count"), "20", "Brave's API returns at most 20, so it is asked for 20");
  });
});

test("ASC-55: only an actual search answer records a last use, even when it has no results", async t => {
  await withHome(t, async (home, seen, answer, search) => {
    const input = { query: "lunar tides" };
    const hit = { title: "Tides", url: "https://example.com/tides" };
    const error = { code: "TEMPORARY_FAILURE" };
    for (const service of ["brave-search", "tavily", "deepseek-search"]) {
      const id = connect(home, service, `${service}-test-key`);
      await search.choose(id);
      const packet = (results: unknown) => service === "brave-search" ? { web: { results } } : { results };
      const empty: unknown[] = [packet([])];
      if (service === "brave-search") empty.push({ type: "search" }, { query: { original: input.query }, web: null });
      for (const payload of empty) {
        answer(() => Response.json(payload));
        const response = await search.query(input, "user");
        assert.deepEqual(response.results, []);
        assert.equal((await search.settings()).last_use?.used_at, response.searched_at);
      }
      const last = (await search.settings()).last_use;
      assert.equal(last?.source_id, id);
      assert.equal(last?.audience, "user");
      for (const [name, payload] of [
        ["an explicit failure", { error }],
        ["an error alongside empty results", { ...packet([]), error }],
        ["an object instead of a list", packet({ items: [hit] })],
        ["a null result list", packet(null)],
        ["only malformed rows", packet([null, {}, { error }])],
        ["only unusable links", packet([{ title: "Missing host", url: "https://" }, { title: "Not web", url: "file:///tides" }])],
        ["missing result data", {}],
      ] as const) {
        await t.test(`${service} rejects an HTTP 200 with ${name}`, async () => {
          const sent = seen.length;
          answer(() => Response.json(payload));
          await assert.rejects(search.query(input), { code: "connector.web_search.provider", text_key: "workbench.connectors.error.search-failed" });
          const after = await search.settings();
          assert.deepEqual(after.last_use, last);
          assert.equal(after.default_source, id);
          assert.equal(seen.length, sent + 1, "no other source is tried");
        });
      }
      answer(() => Response.json(packet([null, { title: "No web address", url: "file:///tides" }, hit])));
      const recovered = await search.query(input);
      assert.deepEqual(recovered.results, [{ ...hit, snippet: "" }]);
      assert.equal((await search.settings()).last_use?.audience, "agent");
      const capitalized = { title: "Tides", url: "HTTPS://example.com/Tides?q=Utc" };
      answer(() => Response.json(packet([capitalized])));
      const next = await search.query(input, "user");
      assert.deepEqual(next.results, [{ ...capitalized, snippet: "" }]);
      assert.equal((await search.settings()).last_use?.used_at, next.searched_at);
    }
  });
});

test("ASC-55: a default that cannot be used stops the search with its reason; nothing is sent and the default is not swapped", async t => {
  await withHome(t, async (home, seen, _answer, search) => {
    const id = connect(home, "tavily", "tvly-test-key");
    await search.choose(id);
    withConnectorConnections(home, store => store.setEnabled(id, false));
    const settings = await search.settings();
    assert.equal(settings.default_source, id);
    assert.equal(settings.default_unusable, true);
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.source_unusable" });
    assert.equal(seen.length, 0, "no request leaves for a disabled default, and no other source is asked");
    await assert.rejects(search.choose(id), { code: "connector.web_search.source_unusable" }, "a disabled account cannot be made the default");
    withConnectorConnections(home, store => store.remove(id));
    assert.equal((await search.settings()).default_source, id, "a removed default stays named, and searches keep stopping");
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.source_unusable" });
    assert.equal((await search.choose(WEB_SEARCH_BUILTIN_SOURCE)).default_unusable, false, "picking another source repairs it");
  });
});

test("ASC-55 SCAF-07: 401 marks a source as needing repair, and a search keeps the source it started with", async t => {
  await withHome(t, async (home, seen, answer, search) => {
    const id = connect(home, "tavily", "tvly-test-key");
    await search.choose(id);
    answer(() => new Response("{}", { status: 401 }));
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.needs_auth", text_key: "workbench.connectors.error.search-key", recovery: "reconnect" });
    const broken = await search.settings();
    assert.equal(broken.default_unusable, true);
    assert.equal(broken.default_source, id);
    assert.equal(broken.last_use, null);
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.source_unusable" });
    assert.equal(seen.length, 1);
    withConnectorConnections(home, store => store.replaceToken(id, "tvly-replacement-key"));
    assert.equal((await search.settings()).default_unusable, false);
    answer(() => new Response("{}", { status: 429, headers: { "retry-after": "30" } }));
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.rate_limited", text_key: "workbench.connectors.error.search-retry-at" });
    answer(() => new Response("{}", { status: 402 }));
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.provider", text_key: "workbench.connectors.error.search-balance" });
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    answer(async () => { entered.resolve(); await release.promise; return Response.json({ results: [{ title: "T", url: "https://t.example/", content: "t" }] }); });
    const running = search.query({ query: "molis" });
    try {
      await Promise.race([entered.promise, running.then(() => assert.fail("query completed before reaching the fake provider"))]);
      await search.choose(WEB_SEARCH_BUILTIN_SOURCE);
    } finally { release.resolve(); }
    const result = await running;
    assert.equal(result.source.source_id, id, "the search reports the source it actually used");
    assert.equal((await search.settings()).default_source, WEB_SEARCH_BUILTIN_SOURCE, "and the new default stands for later searches");
  });
});

for (const change of ["choose", "replace", "disable", "cancel"] as const) {
  test(`ASC-55: a search keeps its original account while the provider wakes (${change})`, async t => {
    await withHome(t, async (home, seen, _answer, search) => {
      const first = connect(home, "tavily", "tvly-test-key");
      const second = connect(home, "deepseek-search", "sk-test-key");
      await search.choose(first);
      const host = existingPartitionPluginHost(home)!;
      const owners = host.declaring(one => one.kind === "web_search" && one.service_id === "tavily");
      assert.ok(owners.length);
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const hold = host.assembly.hold.bind(host.assembly);
      t.mock.method(host.assembly, "hold", async (plugin: string, partition: string) => {
        if (owners.includes(plugin)) {
          entered.resolve();
          await release.promise;
        }
        return hold(plugin, partition);
      });
      const stop = new AbortController(), reason = new Error("cancelled before dispatch");
      const running = search.query({ query: "early" }, "agent", undefined, stop.signal);
      try {
        await Promise.race([entered.promise, running.then(() => assert.fail("search did not hold its provider"))]);
        assert.equal(seen.length, 0);
        if (change === "choose") await search.choose(second);
        if (change === "replace") withConnectorConnections(home, store => store.replaceToken(first, "tvly-replacement-key"));
        if (change === "disable") withConnectorConnections(home, store => store.setEnabled(first, false));
        if (change === "cancel") stop.abort(reason);
      } finally { release.resolve(); }
      if (change !== "choose") {
        if (change === "cancel") await assert.rejects(running, error => error === reason);
        else await assert.rejects(running, { code: change === "replace" ? "connector.web_search.changed" : "connector.web_search.source_unusable" });
        assert.equal(seen.length, 0);
        assert.equal((await search.settings()).last_use, null);
        if (change === "replace") {
          assert.equal((await search.query({ query: "retry" })).source.source_id, first);
          assert.deepEqual(seen.map(row => row.headers.authorization), ["Bearer tvly-replacement-key"]);
        }
        return;
      }
      assert.equal((await running).source.source_id, first);
      const after = await search.settings();
      assert.equal(after.default_source, second);
      assert.equal(after.last_use?.source_id, first);
      assert.equal((await search.query({ query: "later" })).source.source_id, second);
      assert.deepEqual(seen.map(row => [new URL(row.url).hostname, row.headers.authorization]),
        [["api.tavily.com", "Bearer tvly-test-key"], ["api.deepseek.com", "Bearer sk-test-key"]]);
      assert.deepEqual(seen.map(row => (row.body as { query: string }).query), ["early", "later"]);
    });
  });
}

test("SCAF-07: DeepSeek's query limit is checked in Unicode characters before dispatch", async t => {
  await withHome(t, async (home, seen, _answer, search) => {
    const id = connect(home, "deepseek-search", "deepseek-fixture");
    await search.choose(id);
    await search.query({ query: "🧭".repeat(128) });
    await assert.rejects(search.query({ query: "🧭".repeat(129) }), { code: "connector.web_search.query_invalid", text_key: "workbench.connectors.error.search-limit" });
    assert.equal(seen.length, 1);
  });
});

test("ASC-55: an account changed while its search is out is not reported as the search's result", async t => {
  await withHome(t, async (home, _seen, answer, search) => {
    const id = connect(home, "tavily", "tvly-test-key");
    await search.choose(id);
    answer(async () => {
      withConnectorConnections(home, store => store.replaceToken(id, "tvly-other-key"));
      return Response.json({ results: [{ title: "T", url: "https://t.example/", content: "t" }] });
    });
    await assert.rejects(search.query({ query: "molis" }), { code: "connector.web_search.changed" });
  });
});

test("P2: resolveApiConnection failure propagates actions.forbidden instead of masking it as needs_auth", async t => {
  await withHome(t, async (home, seen, _answer, search) => {
    const id = connect(home, "tavily", "tvly-test-key");
    await search.choose(id);
    let checks = 0;
    await assert.rejects(
      search.query({ query: "molis" }, "agent", () => {
        checks += 1;
        if (checks >= 2) {
          throw new ActionError("actions.forbidden", "revoked during credential resolution", { text_key: "" });
        }
      }),
      (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden",
    );
    assert.equal(seen.length, 0);
  });
});

test("SLIM-09: the catalog search driver uses only the supplied account handle and preserves its provider's result", async () => {
  const registry = new IntegrationRegistry();
  const definition = servicePlugin("tavily");
  await startFixture(registry, definition);
  try {
    const driver = await registry.webSearchProviders().find(item => item.id === "tavily")!.resolve();
    const input = { query: " 水 ", count: 3 }, snippet = "  provider excerpt\n\n ";
    assert.deepEqual(await driver.search(input, connectorControl()), { ok: false, kind: "needs_auth" });
    const control = connectorControl({ account: {
      async describe() { return { bound: true }; },
      async request(request) {
        assert.equal(request.url, "https://api.tavily.com/search");
        assert.equal(request.method, "POST");
        assert.deepEqual(JSON.parse(request.body!), { query: input.query, max_results: 3, search_depth: "basic" });
        assert.equal(new Headers(request.headers).has("authorization"), false);
        return { status: 200, authenticated: true, headers: {}, body: JSON.stringify({ results: [{ title: "A", url: "https://a.example/", content: snippet }] }) };
      },
    } });
    assert.deepEqual(await driver.search(input, control), { ok: true, results: [{ title: "A", url: "https://a.example/", snippet }] });
  } finally { registry.detach(definition.manifest.plugin_uuid); }
});

test("SLIM-09: a connected search the caller stops ends with the caller's reason, and records no last use", async t => {
  await withHome(t, async (home, seen, answer, search) => {
    const id = connect(home, "tavily", "tvly-test-key");
    await search.choose(id);
    let markSent!: () => void;
    const sent = new Promise<void>(resolve => { markSent = resolve; });
    answer(() => { markSent(); return new Promise<Response>(() => undefined); });
    const stop = new AbortController(), reason = new Error("the person stopped the search");
    const outcome = search.query({ query: "molis" }, "agent", undefined, stop.signal).then(() => "answered", (error: unknown) => error);
    await Promise.race([sent, outcome.then(error => { throw error; })]);
    stop.abort(reason);
    assert.equal(await outcome, reason);
    assert.equal(seen.length, 1);
    assert.equal((await search.settings()).last_use, null);
  });
});

test("C-04 D-19 default web search reports the SOCKS-only setting without sending or recording a search", async t => {
  await withBuiltin(t, {}, async (seen, search) => {
    process.env.ALL_PROXY = "socks5h://proxy.example:1080";
    await assert.rejects(search.query({ query: "interview evidence" }), {
      name: "ActionError", code: "network.proxy.unavailable", text_key: "common.error.socks-proxy",
    });
    assert.equal(seen.connections, 0);
    assert.equal((await search.settings()).last_use, null);
  });
});

test("SLIM-09: AnySearch not reached is said as not reaching it, and records no last use", async t => {
  for (const [name, network] of [["an error status", { status: 503 }], ["a gateway timeout", { status: 504 }], ["a dropped connection", { reset: true }]] as const) {
    await t.test(name, async t => withBuiltin(t, network, async (seen, search) => {
      await assert.rejects(search.query({ query: "interview evidence" }), { code: "connector.web_search.network" });
      assert.deepEqual(seen.calls, ["search"]);
      assert.equal((await search.settings()).last_use, null);
    }));
  }
});

test("SLIM-09: a built-in search whose authority is withdrawn while AnySearch is out is refused as such, and records no last use", async t => {
  for (const [name, status] of [["AnySearch then fails", 503], ["AnySearch then answers", 200]] as const) {
    await t.test(name, async t => withBuiltin(t, { hold: true }, async (seen, search) => {
      let withdrawn = false;
      const outcome = search.query({ query: "interview evidence" }, "agent", () => { if (withdrawn) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); })
        .then(() => "answered", (error: unknown) => error);
      await seen.sent;
      withdrawn = true;
      seen.answer(status);
      assert.equal((await outcome as { code?: string }).code, "actions.forbidden", "said as refused, not as AnySearch failing or answering");
      assert.equal((await search.settings()).last_use, null);
    }));
  }
});

