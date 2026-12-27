import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, resolveWebControlToken } from "@molis-ai/molis-work-app-local-host";
import { existingPartitionPluginHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { installIdentity, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { FORM_PLUGIN_ID, formActions as formPluginActions } from "@molis-ai/molis-work-plugin-form";
import { lingguangActions } from "@molis-ai/molis-work-plugin-lingguang";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { cogniaActions } from "@molis-ai/molis-work-plugin-cognia";
import { PERSONAL_SPACE_PROJECT_ID, pinProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { shelfActions } from "@molis-ai/molis-work-module-shelf/surface";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { encodeSearchHitId } from "@molis-ai/molis-work-service-search";
import type { ActionCallContext, ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler, defineSearchEntriesAction, definePlugin, defineSubjectContextAction, subjectContext } from "@molis-ai/molis-work-plugin-sdk";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { pageText } from "./fixtures/page-text.js";

// W1-f: a grant without a provider admits only platform providers, so the Form grants below name Form.
const formActions = pinProvider(formPluginActions, FORM_PLUGIN_ID);

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph" as const, content: [{ type: "text" as const, text }] }] });
const ids = (response: SearchQueryResponse) => response.hits.map(hit => `${hit.plugin_id}:${hit.subject.kind}`).sort();

test("real Host: unopened content of every wired plugin is searchable, kept current, scoped and opened by its owner", { timeout: 120_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "system-search-host-"));
  const [a, b] = await withCatalog({ homeDirectory: home }, async catalog => [
    await (async () => { const p = await catalog.createProject({ display_name: "搜索项目甲", actor_id: "owner" }); for (const plugin_id of ["goals", "pages", "form", "lingguang"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: p.project_id, plugin_id, actor_id: "owner" }); return p; })(),
    await (async () => { const p = await catalog.createProject({ display_name: "搜索项目乙", actor_id: "owner" }); for (const plugin_id of ["goals", "pages"].map(builtinPluginUuid)) catalog.addProjectPlugin({ project_id: p.project_id, plugin_id, actor_id: "owner" }); return p; })(),
  ]);
  // Cognia is a partition plugin since batch 108: the person's own material is in the personal space.
  const space = await withCatalog({ homeDirectory: home }, async catalog => {
    catalog.addProjectPlugin({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: builtinPluginUuid("cognia"), actor_id: "owner" });
    return catalog.getProject(PERSONAL_SPACE_PROJECT_ID);
  });
  const refSpace = molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id });
  const refA = molisWorkHostProjectReference({ databasePath: a.database_path, projectId: a.project_id });
  const refB = molisWorkHostProjectReference({ databasePath: b.database_path, projectId: b.project_id });
  const installedByHand = new Set<PluginDefinition>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { installed: installedByHand } });
  const token = resolveWebControlToken({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  let runtime: PluginRuntime | undefined;
  try {
    const owner = (reference: typeof refA) => host.localPersonContext(reference);
    const call = async <I, O>(reference: typeof refA, definition: ActionDefinition<I, O>, input: I) =>
      await host.actionClient(reference).invoke(await owner(reference), definition, input) as O;
    const search = (reference: typeof refA, query: string, extra: Record<string, unknown> = {}) => call(reference, searchActions.query, { query, ...extra });

    // Content created through the owners' own actions. Nothing here opens a page or asks search to update.
    const page = (await call(refA, pagesActions.create, { title: "第四季度计划要点", body: doc("预算控制在50万以内，上线前完成法务审核。") })).document;
    const form = (await call(refA, formActions.create, { title: "客户满意度回访" })).form;
    await call(refA, formActions.update, { id: form.id, read_version: form.version, description: "回访季度OKR执行情况", questions: [{ id: "q1", type: "text", title: "你对交付速度满意吗", required: true, options: [] }] });
    const spark = (await call(refA, lingguangActions.create, { title: "灵光：搜索用短词", body: "中文两字查询要可靠" })).spark;
    await call(refA, goalsActions.create, { title: "上线系统级搜索", outcome: "用户能搜到未打开页面的内容", why: "工作台搜索只看当前页面", idempotency_key: randomUUID() });
    await call(refB, pagesActions.create, { title: "乙项目的预算", body: doc("乙项目预算只在乙项目里") });

    const first = await search(refA, "预算");
    assert.deepEqual(ids(first), ["94020ba8-1177-4976-a21a-f2ee58b702e2:pages_document"], JSON.stringify(first.sources));
    assert.equal(first.hits[0]!.title, "第四季度计划要点");
    assert.deepEqual(first.hits[0]!.open, { surface: builtinPluginUuid("pages"), id: page.id });
    assert.equal(first.hits[0]!.locator.text, "预算");
    assert.ok(first.sources.some(source => source.plugin_id === "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" && source.state === "ready"));
    assert.deepEqual(ids(await search(refA, "OKR")), ["320281a5-951e-4d88-8059-982a0578e75e:form"]);
    assert.deepEqual(ids(await search(refA, "满意")), ["320281a5-951e-4d88-8059-982a0578e75e:form"]);
    assert.deepEqual(ids(await search(refA, "两字")), ["1664eed4-14e6-4a1d-816d-0583cff24bab:lingguang_spark"]);
    assert.deepEqual(ids(await search(refA, "系统级搜索")), ["1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal"]);
    assert.deepEqual(ids(await search(refA, "法务", { scope: "personal" })), [], "project content is not personal content");
    assert.deepEqual(ids(await search(refB, "预算")).length, 1);
    assert.deepEqual((await search(refB, "预算")).hits[0]!.partition_label, { kind: "project", partition_id: refB.project_id, title: b.display_name });
    assert.equal((await search(refB, "预算")).hits[0]!.title, "乙项目的预算");

    // Personal content: one Cognia material in the personal space, found from either project and from outside any project, never as project content.
    const personalCaller = await host.localPersonContext();
    await call(refSpace, cogniaActions.createMaterial, { title: "个人知识：鲸落", body: "鲸落是深海生态的重要养分来源" });
    for (const reference of [refA, refB, refSpace]) {
      const found = await search(reference, "鲸落");
      assert.deepEqual(ids(found), ["1057ecf4-58a6-4c70-9d49-8f55c16483f6:cognia_material"]);
      assert.deepEqual(found.hits[0]!.partition_label, { kind: "personal", partition_id: PERSONAL_SPACE_PROJECT_ID });
      assert.equal(found.hits[0]!.project_id, PERSONAL_SPACE_PROJECT_ID, "the hit names the personal space it is in");
    }
    assert.deepEqual(ids(await search(refA, "鲸落", { scope: "project" })), []);
    const homeOnly = await host.homeActionClient().invoke(personalCaller, searchActions.query, { query: "深海生态" }) as SearchQueryResponse;
    assert.deepEqual(ids(homeOnly), ["1057ecf4-58a6-4c70-9d49-8f55c16483f6:cognia_material"]);
    assert.ok(homeOnly.sources.every(source => source.scope === "personal" || source.scope === "home"), "a caller without a project sees no project source");
    assert.ok(homeOnly.sources.some(source => source.scope === "home"), "Home-level sources name the Home, never the personal space");

    // Shelf: a material reaches as far as it is readable; clipboard history stays with the local person, as every clipboard action does.
    await host.homeActionClient().invoke(personalCaller, shelfActions.admit, { text: "置物架里的抹香鲸观察笔记", title: "抹香鲸观察"});
    await host.homeActionClient().invoke(personalCaller, shelfActions.clip, { text: "剪贴板里的抹香鲸暗号 7731" });
    const shelfHits = await search(refA, "抹香鲸");
    assert.deepEqual(ids(shelfHits), ["system.shelf:shelf_clip", "system.shelf:shelf_item"]);
    // W2-18-SHELF-OPEN-01: listing-backed open retains the real clipboard ID, without requiring a subject reader.
    const clipHit = shelfHits.hits.find(hit => hit.subject.kind === "shelf_clip")!;
    assert.equal(clipHit.partition_label, null);
    const openedClip = await call(refA, searchActions.open, { hit_id: clipHit.hit_id });
    assert.equal(openedClip.state, "ok");
    if (openedClip.state === "ok") assert.deepEqual(openedClip.open, { surface: SHELF_PLUGIN_ID, id: clipHit.subject.id });
    const agent: ActionCallContext = { ...await owner(refA), actor_id: "agent:reader", audience: "agent" };
    const agentSees = await host.actionClient(refA).invoke(agent, searchActions.query, { query: "抹香鲸" }) as SearchQueryResponse;
    assert.deepEqual(ids(agentSees), ["system.shelf:shelf_item"], "an Agent never finds clipboard history");
    assert.ok(!JSON.stringify(agentSees).includes("7731"), "not even in a snippet or a source status");
    const agentOpen = await host.actionClient(refA).invoke(agent, searchActions.open, { hit_id: clipHit.hit_id }) as { state: string };
    assert.notEqual(agentOpen.state, "ok", "a user's clipboard hit does not authorize an Agent to open it");
    const shelfClient: ActionCallContext = { actor_id: "mcp:shelf-client", project_id: refA.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp:shelf-client" }, permissions: ["search:read", "shelf:read"],
      allowed_actions: [searchActions.query, shelfActions.searchEntries, shelfActions.clipboardSearchEntries].map(definition => ({ capability_id: definition.capability_id })) };
    assert.deepEqual(ids(await host.actionClient(refA).invoke(shelfClient, searchActions.query, { query: "暗号" }) as SearchQueryResponse), [], "a grant cannot widen a local-only source");

    // Ruling A1 (P1-02): a sensitive Shelf copy stays out of shared search hits for Agents (C-03), while a direct human
    // opening its hit via `search.open` succeeds (`state: "ok"`), and an Agent calling `search.open` on that hit gets
    // `unavailable` (never `missing`).
    const sensitive = (await host.homeActionClient().invoke(personalCaller, shelfActions.admit, {
      filename: "db-prod-key.env",
      bytes_base64: Buffer.from("SECRET_TOKEN=top-secret-ruling-a1", "utf8").toString("base64"),
      sensitive: true,
    }) as { item: { item_id: string } }).item;
    assert.deepEqual(ids(await host.actionClient(refA).invoke(agent, searchActions.query, { query: "db-prod-key" }) as SearchQueryResponse), [], "Agent never sees sensitive Shelf filenames in shared search");
    const sensitiveHitId = encodeSearchHitId({
      project_id: null,
      provider_id: SHELF_PLUGIN_ID,
      capability_id: shelfActions.searchEntries.capability_id,
      kind: "shelf_item",
      id: sensitive.item_id,
    });
    const openedSensitive = await call(refA, searchActions.open, { hit_id: sensitiveHitId });
    assert.equal(openedSensitive.state, "ok", "direct human opens sensitive Shelf hit via search.open");
    if (openedSensitive.state === "ok") assert.deepEqual(openedSensitive.open, { surface: SHELF_PLUGIN_ID, id: sensitive.item_id });
    const agentSensitiveOpen = await host.actionClient(refA).invoke(agent, searchActions.open, { hit_id: sensitiveHitId }) as { state: string };
    assert.equal(agentSensitiveOpen.state, "unavailable", "Agent refused on sensitive Shelf hit reports unavailable, never missing");

    // A change through the owner's command is visible to the next query; the old words are gone.
    await call(refA, pagesActions.update, { id: page.id, read_version: page.version, body: doc("成本控制在六十万以内。") });
    assert.deepEqual(ids(await search(refA, "预算")), []);
    assert.deepEqual(ids(await search(refA, "六十万")), ["94020ba8-1177-4976-a21a-f2ee58b702e2:pages_document"]);
    const hit = (await search(refA, "六十万")).hits[0]!;
    const opened = await call(refA, searchActions.open, { hit_id: hit.hit_id });
    assert.equal(opened.state, "ok");
    await call(refA, lingguangActions.discard, { ids: [spark.id] });
    assert.deepEqual(ids(await search(refA, "两字")), [], "a discarded spark leaves the results");
    await call(refA, pagesActions.delete, { id: page.id });
    assert.deepEqual(ids(await search(refA, "六十万")), []);
    assert.equal((await call(refA, searchActions.open, { hit_id: hit.hit_id })).state, "missing");

    // An external client sees only what it was granted, through the same action.
    const mcp = (allowed: ReadonlyArray<ActionDefinition & { readonly provider_id?: string }>): ActionCallContext => ({ actor_id: "mcp:test-client", project_id: refA.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp:test-client" },
      permissions: [...new Set(allowed.flatMap(definition => definition.action.permissions))],
      allowed_actions: allowed.map(definition => ({ capability_id: definition.capability_id, ...(definition.provider_id ? { provider_id: definition.provider_id } : {}) })) });
    const asClient = (allowed: ReadonlyArray<ActionDefinition & { readonly provider_id?: string }>, query: string) => host.actionClient(refA).invoke(mcp(allowed), searchActions.query, { query }) as Promise<SearchQueryResponse>;
    await assert.rejects(asClient([], "OKR"), (error: { code?: string }) => ["actions.forbidden", "actions.missing"].includes(error.code ?? ""));
    assert.deepEqual(ids(await asClient([searchActions.query], "OKR")), [], "search itself grants no content");
    assert.deepEqual(ids(await asClient([searchActions.query, formActions.searchEntries, formActions.subject], "OKR")), ["320281a5-951e-4d88-8059-982a0578e75e:form"]);
    assert.deepEqual(ids(await asClient([searchActions.query, formActions.searchEntries], "满意")), [], "reader-provided text needs the reader grant");

    // A plugin nobody told the Host about joins by declaring the protocol, through the real Plugin Runtime.
    const NEWCOMER_PLUGIN_ID = "edf5cad6-1693-4d6a-94d9-f99d769ed01c";
    const entries = defineSearchEntriesAction("newcomer.search.entries", [{ kind: "newcomer-note", title: "新插件笔记", surface: NEWCOMER_PLUGIN_ID }], "新插件笔记", ["newcomer:read"]);
    const reader = defineSubjectContextAction("newcomer.subject.read", "newcomer-note", "新插件笔记", ["newcomer:read"]);
    const plugin = definePlugin({ manifest: { plugin_uuid: NEWCOMER_PLUGIN_ID, name: "新插件",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [{ permission: "newcomer:read", reason: "读取笔记" }], actions: [entries, reader], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } },
      async start() { return { actions: [
        { ...entries, ...bindSearchEntriesHandler(entries, () => [{ subject: { kind: "newcomer-note", id: "n1" }, revision: "1", title: "新来的笔记", summary: "",
          updated_at: null, content: "context", open: { surface: NEWCOMER_PLUGIN_ID, id: "n1" } }]) },
        { ...reader, handle: () => subjectContext({ subject: { kind: "newcomer-note", id: "n1" }, revision: "1", title: "新来的笔记", content: "插件自己的正文里有鲸鱼" }) },
      ] }; } });
    // The partition's own runtime instance (batch 109 / SLIM-05): what this Runtime saves is what the project's readers, the person's
    // authority among them, see, through the partition's live installation overlay.
    installedByHand.add(plugin);
    const installId = installIdentity(plugin.manifest);
    const platform = await existingPartitionPluginHost(home)!.openPluginInstance(plugin.manifest.plugin_uuid, refA.project_id, installId);
    runtime = platform.runtime;
    runtime.install({ definition: plugin, deployment: "local", grants: ["newcomer:read"] });
    await runtime.start(installId);
    const newcomer = await search(refA, "鲸鱼");
    assert.deepEqual(newcomer.hits.map(item => item.title), ["新来的笔记"]);
    assert.deepEqual(newcomer.hits[0]!.open, { surface: NEWCOMER_PLUGIN_ID, id: "n1" });
    await runtime.stop(installId);
    assert.deepEqual(ids(await search(refA, "鲸鱼")), [], "a stopped plugin leaves nothing searchable");

    // The Workbench route is the same action with the person's own authority in that project.
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (path: string, body: unknown, authorized = true) => fetch(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", origin,
      ...(authorized ? { "x-molis-work-control-token": token } : {}), "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
    assert.equal((await post(`/projects/${a.project_id}/api/search/query`, { query: "OKR" }, false)).status, 403);
    const viaHttp = await post(`/projects/${a.project_id}/api/search/query`, { query: "OKR" });
    assert.equal(viaHttp.status, 200, await viaHttp.clone().text());
    assert.deepEqual(ids(await viaHttp.json() as SearchQueryResponse), ["320281a5-951e-4d88-8059-982a0578e75e:form"]);
    const personal = await post("/api/search/query", { query: "OKR" });
    assert.equal(personal.status, 200, await personal.clone().text());
    assert.deepEqual(ids(await personal.json() as SearchQueryResponse), [], "the project list page searches personal content only");
    // W3-02-G1-03: actual HTTP input refusals keep their current codes; a formerly live, deleted result remains a normal business answer.
    for (const [path, input, code, message] of [
      [`/projects/${a.project_id}/api/search/open`, { hit_id: "not a hit" }, "actions.input_invalid", pageText("zh")("workbench.search.error.hit-stale")],
      [`/projects/${a.project_id}/api/search/query`, { query: "OKR", cursor: "not a cursor" }, "actions.input_invalid", pageText("zh")("workbench.search.error.cursor-stale")],
      ["/api/search/query", { query: "OKR", scope: "project" }, "actions.project_required", pageText("zh")("workbench.search.error.project-required")],
    ] as const) {
      const refused = await post(path, input), answer = await refused.json();
      assert.equal(refused.status, 400);
      assert.deepEqual([answer.code, answer.error], [code, message]);
    }
    const gone = await post(`/projects/${a.project_id}/api/search/open`, { hit_id: hit.hit_id });
    assert.equal(gone.status, 200);
    assert.equal((await gone.json()).state, "missing");
  } finally {
    await new Promise<void>(resolve => server.listening ? server.close(() => resolve()) : resolve());
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
