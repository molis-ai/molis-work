import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, actionReachesAudience, bindActionClient, findSubjectReader, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import type { ShelfArtifactSource, ShelfJobFailure } from "@molis-ai/molis-work-module-shelf/contract";
import { createExtractablePdf, isShelfFailure } from "@molis-ai/molis-work-module-shelf";
import { extractMaterial } from "@molis-ai/molis-work-service-materials";
import { shelfStorePorts, SHELF_ACTIONS, SHELF_PROJECT_ACTIONS, SHELF_RUNTIME_ACTIONS, shelfActions as a } from "@molis-ai/molis-work-module-shelf/surface";
import { createPluginProjectsClient } from "@molis-ai/molis-work-plugin-runtime";
import { createActionMcpPorts, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { undoInput } from "./fixtures/declared-undo.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, seedDemoBoard, DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { directShelfActions, openTestShelfStore, saveShelfSettings, SHELF_ACTION_PERMISSIONS, shelfStoreProvider, testShelfRoot } from "./shelf-direct-actions.js";
import { shelfTestAi, shelfTestReceipt } from "./shelf-test-ai.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { mainlineActions, type WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { openTestHome } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";

test("a work card reaches the Shelf whole within the local JSON budget", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Card handoff");
  const send = (text: string) => f.request(`/projects/${project.project_id}/api/mainline/receive`, {
    method: "POST", body: { title: "长标题".repeat(80), text },
  });
  const text = "x".repeat(200_001) + "结尾🌿";
  const received = await send(text);
  assert.equal(received.status, 200, await received.clone().text());
  const { item } = await received.json() as { item: { item_id: string } };
  const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
  const stored = await bindActionClient(f.host.homeActionClient(), () => caller).invoke(a.readText, { item_id: item.item_id });
  assert.equal(stored.text, text);
  assert.equal((await send("字".repeat(90_000))).status, 413);
});

test("a long article put on the Shelf from its card arrives whole, though the line carries only its summary", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("Card with an article", [FEED_PLUGIN_ID]), body = "段落".repeat(3_000);
  const item = await f.host.withProject(project.reference, async ({ store }) => {
    const source = (await createLocalFeedSourceService(store.db, project.project_id).register({ kind: "web_query", query: "Articles" })).source;
    return createLocalFeedApplication(store.db).ingestItem({ source, externalId: "article", title: "长文章", summary: "一句话", body, occurredAt: new Date().toISOString(), attention: false }).item;
  });
  const now = Date.now(), owner = await f.host.localPersonContext(project.reference);
  const line = await f.host.actionClient(project.reference).invoke(owner, mainlineActions.line, { from: new Date(now - 86_400_000).toISOString(), to: new Date(now + 86_400_000).toISOString(), now: new Date(now + 1_000).toISOString() }) as WorkLineReadResult;
  const event = line.events.find(one => one.subject.id === item.item_id)!;
  assert.equal(event.content, "一句话");
  const put = async (about: object | undefined) => {
    const { item: kept } = await f.web.post<{ item: { item_id: string } }>(`/projects/${project.project_id}/api/mainline/receive`, { title: "长文章", text: "长文章\n一句话\nhttps://here", ...(about ? { event: about } : {}) });
    const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
    return (await bindActionClient(f.host.homeActionClient(), () => caller).invoke(a.readText, { item_id: kept.item_id })).text;
  };
  assert.equal(await put({ source: event.source, event_id: event.event_id, address: "https://here" }), `长文章\n${body}\nhttps://here`);
  for (const other of [{ source: event.source, event_id: "gone" }, { source: { ...event.source, capability_id: "feed.items.list" }, event_id: event.event_id }]) assert.equal(await put(other), "长文章\n一句话\nhttps://here");
});

test("what an Agent puts on the Shelf, hides or edits is taken back by the undo it gives, and kept once it was changed again", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-undo-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = openTestShelfStore(home, { extract: extractMaterial });
  const provider = shelfStoreProvider(() => store), actions = new ActionService();
  actions.registerProvider(provider);
  const agent = bindActionClient(actions, () => ({ actor_id: "person", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: SHELF_ACTION_PERMISSIONS } as ActionCallContext));
  const text = (item_id: string) => store.readFile(item_id).bytes.toString("utf8");
  const made = await agent.invoke(a.admit, { text: "一稿", title: "稿子" }), { item_id } = made.item;
  await agent.invoke(a.edit, { item_id, text: "二稿" });
  await assert.rejects(agent.invoke(a.discard, undoInput(a.admit, a.discard, made)), { code: "shelf.conflict" });
  const edited = await agent.invoke(a.edit, { item_id, text: "三稿" });
  await store.collectGarbage();
  await agent.invoke(a.restore, undoInput(a.edit, a.restore, edited));
  assert.equal(text(item_id), "二稿");
  const again = await agent.invoke(a.edit, { item_id, text: "四稿" });
  await store.writeCopy(item_id, "本人改的");
  await assert.rejects(agent.invoke(a.restore, undoInput(a.edit, a.restore, again)), { code: "shelf.conflict" });
  assert.equal(text(item_id), "本人改的");
  await agent.invoke(a.restore, undoInput(a.hide, a.restore, await agent.invoke(a.hide, { item_id })));
  assert.ok(store.snapshot().materials.some(row => row.item_id === item_id));
  await assert.rejects(agent.invoke(a.restore, { item_id }), { code: "shelf.conflict" }, "nothing is hidden");
  const fresh = await agent.invoke(a.admit, { text: "多余的" });
  await agent.invoke(a.discard, undoInput(a.admit, a.discard, fresh));
  assert.equal(store.findItem(fresh.item.item_id), undefined);
});

test("C-03: Shelf checks the current caller on both item reads and search, including nested calls", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-sensitive-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = openTestShelfStore(home);
  const text = "private note";
  const item = await store.admit({ filename: "personal.md", bytes: Buffer.from(text), sensitive: true });
  const reads = t.mock.method(store, "readFile");
  const provider = shelfStoreProvider(() => store);
  const service = new ActionService();
  t.after(service.registerProvider(provider));
  const person: ActionCallContext = { actor_id: "owner", project_id: null, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
  const page = { cursor: null, limit: 10 }, input = { item_id: item.item_id };
  let allowed = true;
  const client = bindActionClient(service, () => ({ ...person, permissions: allowed ? person.permissions : [] }));
  assert.equal((await client.invoke(a.readText, input)).text, text);
  const { entries } = await client.invoke(a.searchEntries, page);
  assert.deepEqual(entries.map(entry => [entry.subject.id, entry.title, entry.summary]), [[item.item_id, item.name, ""]]);
  assert.equal((await client.invoke(a.subject, { subject_id: item.item_id })).content, "");
  assert.deepEqual((await client.invoke(a.files, page)).entries.map(entry => entry.subject.id), [item.item_id]);
  const before = reads.mock.callCount();
  assert.ok(before > 0);

  // Exercise Shelf's own checks even for calls the Host would refuse before dispatch.
  const read = provider.handlers.find(row => row.capability_id === a.readText.capability_id)!;
  const listings = [a.searchEntries, a.files].map(action => provider.handlers.find(row => row.capability_id === action.capability_id)!);
  const plugin = "00000000-0000-4000-8000-000000000099";
  // Ruling A1 (P1-02): direct human arriving via trusted `system.search` / `search.open` MAY read sensitive Shelf copies;
  // every other parent_action, plugin enclosure, delegation, scene binding, or non-human caller stays refused (C-03).
  const viaSearchOpen = { ...person, parent_action: { provider_id: "system.search", capability_id: "search.open" }, beforeEffect: async () => {} };
  assert.equal((await read.handle(viaSearchOpen, input) as { text: string }).text, text);
  for (const listing of listings) {
    const result = await listing.handle(viaSearchOpen, page) as { entries: Array<{ subject: { id: string } }> };
    assert.deepEqual(result.entries.map(entry => entry.subject.id), [item.item_id]);
  }

  for (const indirect of [
    { parent_action: { provider_id: plugin, capability_id: "example.read" } },
    { parent_action: { provider_id: "system.search", capability_id: "search.query" } },
    { parent_action: { provider_id: "system.search", capability_id: "search.open" }, enclosing_plugins: [plugin] },
    { parent_action: { provider_id: "system.search", capability_id: "search.open" }, delegated_by: { plugin_uuid: plugin } },
    { parent_action: { provider_id: "system.search", capability_id: "search.open" }, calling_plugin_uuid: plugin },
    { parent_action: { provider_id: "system.search", capability_id: "search.open" }, judgment_use: { use_id: "use-1" } },
    { enclosing_plugins: [plugin] },
    { audience: "agent" as const },
    { principal: { kind: "plugin" as const, plugin_uuid: plugin } },
  ]) {
    const caller = { ...person, ...indirect, beforeEffect: async () => {} } as Parameters<typeof read.handle>[0];
    await assert.rejects(async () => read.handle(caller, input), { code: "shelf.forbidden", details: { floor: "C-03" } });
    for (const listing of listings) {
      const result = await listing.handle(caller, page) as { entries: unknown[] };
      assert.deepEqual(result.entries, []);
    }
  }

  const beforeDenied = reads.mock.callCount();
  allowed = false;
  await assert.rejects(client.invoke(a.readText, input), { code: "actions.forbidden" });
  await assert.rejects(client.invoke(a.searchEntries, page), { code: "actions.forbidden" });
  await assert.rejects(client.invoke(a.files, page), { code: "actions.forbidden" });
  assert.equal(reads.mock.callCount(), beforeDenied, "denied reads must stop before touching the stored copy");
});

test("SYS-15-F1 the personal Shelf runs in Home Runtime; clipboard, settings and local paths stay with the local user", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-actions-"));
  const previous = process.env.MOLIS_WORK_LOCAL_TOOLS;
  process.env.MOLIS_WORK_LOCAL_TOOLS = "off";
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const user: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
  const client = host.homeActionClient(), bound = bindActionClient(client, () => user);
  try {
    const directory = (await client.discover(user)).filter(row => row.provider.plugin_id === "system.shelf" && row.action.scope === "home");
    const panel = directory.filter(row => !row.capability_id.startsWith("shelf.preferences."));
    assert.deepEqual(panel.map(row => row.capability_id).sort(), SHELF_ACTIONS.map(row => row.capability_id).sort());
    assert.ok(panel.every(row => row.action.scheduling === "concurrent"));
    const subjectReader = findSubjectReader(panel, "shelf_item");
    assert.equal(subjectReader.found, "one");
    assert.equal(subjectReader.view.capability_id, "shelf.subject.read");
    // Batch 113 P3 (统筹 12-05 ruling c): a plugin working in a space reaches nothing of the person's Shelf but putting a copy in; admit returns only what it put.
    // A settings read is listed to plugins by the settings protocol itself (`defineSettingsActions`); Shelf's handler refuses every caller but the local person (below).
    // 统筹 12-05 ruling (not the user's words): Shelf's own actions declare `space: "home"`, refused to a project's plugin by the permission service
    // in the Home scope; was: each carried `plugin: false`.
    assert.deepEqual(directory.filter(row => actionReachesAudience(row.action, "plugin") && row.action.space !== "home").map(row => row.capability_id).sort(), [a.admit.capability_id, "shelf.preferences.read"].sort());
    const preferences = directory.filter(row => row.capability_id.startsWith("shelf.preferences."));
    assert.deepEqual(preferences.map(row => row.capability_id).sort(), ["shelf.preferences.read", "shelf.preferences.write"]);
    for (const action of preferences) {
      await assert.rejects(client.invoke({ ...user, audience: "agent" }, action, { keys: ["shelf.hotkeys"] }), { code: "actions.forbidden" });
      await assert.rejects(client.invoke({ ...user, judgment_use: { use_id: "s1" } }, action, { keys: ["shelf.hotkeys"] }), { code: "actions.forbidden" });
      await assert.rejects(client.invoke({ ...user, plugin_install_id: "system.shelf" }, action, { keys: ["shelf.hotkeys"] }), { code: "actions.forbidden" });
      // Even when the delegating/calling plugin is system.shelf itself (which owns the home grants), isDirectHuman rejects delegation and plugin principals.
      await assert.rejects(client.invoke({ ...user, delegated_by: "system.shelf" }, action, { keys: ["shelf.hotkeys"] }), { code: "actions.forbidden" });
      await assert.rejects(client.invoke({ ...user, principal: { kind: "plugin", plugin_uuid: "system.shelf" } }, action, { keys: ["shelf.hotkeys"] }), { code: "actions.forbidden" });
      await assert.rejects(
        client.invoke({ ...user, delegated_by: "00000000-0000-4000-8000-000000000001" }, action, { keys: ["shelf.hotkeys"] }),
        (error: unknown) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.plugin_permission"),
      );
      await assert.rejects(
        client.invoke({ ...user, principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000001" } }, action, { keys: ["shelf.hotkeys"] }),
        (error: unknown) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.plugin_permission"),
      );
    }

    // The panel's writes and an Agent's writes land in the same store the HTTP panel reads.
    const { item } = await bound.invoke(a.admit, { text: "会议纪要：周三前定稿", title: "纪要"});
    const agent = bindActionClient(client, () => ({ ...user, actor_id: "agent:writer", audience: "agent" }));
    const initial = await agent.invoke(a.readText, { item_id: item.item_id });
    assert.deepEqual(initial.text, "会议纪要：周三前定稿");
    const whole = "项目材料\r\n" + "许多原文".repeat(5_200) + "\n最后一段";
    const { item: longer } = await bound.invoke(a.admit, { text: whole });
    const firstPage = await agent.invoke(a.subject, { subject_id: longer.item_id, page_size: 20_000 });
    assert.ok(firstPage.next_cursor && firstPage.truncated);
    const lastPage = await agent.invoke(a.subject, { subject_id: longer.item_id, cursor: firstPage.next_cursor });
    assert.equal(firstPage.content + lastPage.content, whole);
    assert.equal(lastPage.truncated, false);
    assert.equal(lastPage.next_cursor, null);
    const pdfText = "The PDF keeps its extracted evidence";
    const { item: pdf } = await bound.invoke(a.admit, { filename: "evidence.pdf", bytes_base64: createExtractablePdf(pdfText).toString("base64") });
    assert.ok(pdf.preview_text?.includes(pdfText));
    const note = await agent.invoke(a.subject, { subject_id: pdf.item_id });
    assert.ok(note.content.includes("shelf.documents.read"));
    assert.ok(!note.content.includes(pdfText));
    await rm(join(testShelfRoot(home), longer.relative_path));
    const fallback = await agent.invoke(a.subject, { subject_id: longer.item_id, page_size: 20_000 });
    const tail = fallback.next_cursor ? await agent.invoke(a.subject, { subject_id: longer.item_id, cursor: fallback.next_cursor }) : undefined;
    const preview = fallback.content + (tail?.content ?? "");
    assert.ok(longer.preview_text && preview.endsWith(longer.preview_text));
    assert.ok(preview.length > longer.preview_text.length, "the preview is labeled when its complete copy is missing");
    const oversized = "a".repeat(2_000_001);
    const shelfLimit = { code: "shelf.too_large", details: { max_characters: 2_000_000 } };
    await assert.rejects(bound.invoke(a.admit, { text: oversized }), shelfLimit);
    await assert.rejects(bound.invoke(a.clip, { text: oversized }), shelfLimit);
    const edited = (await agent.invoke(a.edit, { item_id: item.item_id, text: "会议纪要：周五前定稿", expected_content_hash: initial.content_hash })).item;
    // P1-06: single-user local text edit succeeds with stale or omitted expected_content_hash (LWW).
    const laterEdit = (await agent.invoke(a.edit, { item_id: item.item_id, text: "会议纪要：周六前定稿", expected_content_hash: initial.content_hash })).item;
    assert.equal(laterEdit.item_id, item.item_id);
    await agent.invoke(a.edit, { item_id: item.item_id, text: "会议纪要：周五前定稿" });
    assert.equal(edited.item_id, item.item_id);
    assert.equal(openTestShelfStore(home).readFile(item.item_id).bytes.toString("utf8"), "会议纪要：周五前定稿");
    const listed = await agent.invoke(a.list, {});
    assert.deepEqual(Object.keys(listed).sort(), ["materials", "results", "running_jobs"], "the shared list carries no clipboard, settings or root path");
    assert.ok(listed.materials.some(row => row.item_id === item.item_id));

    // No caller names a real path any more: admitting takes bytes only, and the original is the platform's (`shelf.items.original`, local only).
    const upload = { filename: "a.txt", bytes_base64: Buffer.from("private").toString("base64"), origin_realpath: join(home, "secret.txt") };
    // W1-b: a path in the input is dropped before the handler, so the bytes are admitted as a copy with no origin and the path is kept nowhere.
    const admitted = await bound.invoke(a.admit, upload as never);
    assert.doesNotMatch(JSON.stringify(admitted), /secret\.txt/u);
    assertWrittenNowhere(home, join(home, "secret.txt"));
    await bound.invoke(a.delete, { item_id: admitted.item.item_id });
    await assert.rejects(bound.invoke(a.admit, {}), { code: "shelf.invalid" });

    for (const local of [a.snapshot, a.clip, a.settings, a.file, a.admitFolder, a.original, a.sample, a.deleteClip, a.clipToMaterial, a.clipboardSearchEntries]) {
      await assert.rejects(client.invoke({ ...user, audience: "agent" }, local, {}), (error: { code?: string }) => error.code === "actions.forbidden",
        `${local.capability_id} must not be callable by an Agent`);
    }
    const clip = (await bound.invoke(a.clip, { text: "https://example.com/private-link" })).clip;
    assert.ok(clip);
    assert.equal((await bound.invoke(a.clip, { text: "hunter2", types: ["org.nspasteboard.ConcealedType"] })).clip, null, "concealed clipboard is never kept");
    assert.equal((await bound.invoke(a.snapshot, {})).clipboard.length, 1);

    // External clients see the shared actions only, and only with the permissions their grant carries.
    const mcp = createActionMcpPorts({ service: client, serverInfo: { name: "shelf", version: "1" },
      context: () => ({ actor_id: "runtime:reader", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:reader" }, permissions: ["shelf:read"] }) });
    const shelfTools = async (ports: typeof mcp) => {
      const tools = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, ports) as { result: { tools: { name: string }[] } };
      return tools.result.tools.map(tool => tool.name).filter(name => name.startsWith("shelf.")).sort();
    };
    const names = ["shelf.items.list", "shelf.items.read", "shelf.search.entries", "shelf.subject.read"];
    assert.deepEqual(await shelfTools(mcp), names);
    const subject = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "shelf.subject.read", arguments: { subject_id: item.item_id } } }, mcp) as { result: { structuredContent: { content: string } } };
    assert.equal(subject.result.structuredContent.content, "会议纪要：周五前定稿");
    const pdfCall = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "shelf.documents.read", arguments: { subject_id: pdf.item_id } } };
    const denied = await handleMcpMessage(pdfCall, mcp) as { result: { isError: boolean } };
    assert.equal(denied.result.isError, true);
    const documents = createActionMcpPorts({ service: client, serverInfo: { name: "shelf", version: "1" },
      context: () => ({ actor_id: "runtime:docs", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:docs" }, permissions: ["shelf:read", "materials:read"] }) });
    assert.deepEqual(await shelfTools(documents), ["shelf.documents.read", ...names]);
    const document = await handleMcpMessage(pdfCall, documents) as { result: { structuredContent: { content: string } } };
    assert.equal(document.result.structuredContent.content, pdfText);
    const read = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "shelf.items.read", arguments: { item_id: item.item_id } } }, mcp) as { result: { structuredContent: { text: string } } };
    assert.equal(read.result.structuredContent.text, "会议纪要：周五前定稿");
    const writer = createActionMcpPorts({ service: client, serverInfo: { name: "shelf", version: "1" },
      context: () => ({ actor_id: "runtime:writer", project_id: null, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:writer" }, permissions: SHELF_ACTION_PERMISSIONS }) });
    const writerTools = await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }, writer) as { result: { tools: { name: string }[] } };
    assert.ok(writerTools.result.tools.some(tool => tool.name === "shelf.items.edit"));
    assert.ok(!writerTools.result.tools.some(tool => tool.name === "shelf.items.edit__v2"));
    const mcpWrite = await handleMcpMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {
      name: "shelf.items.edit", arguments: { item_id: item.item_id, text: "updated MCP draft", expected_content_hash: initial.content_hash } } }, writer);
    assert.doesNotMatch(JSON.stringify(mcpWrite), /shelf\.conflict/);
    assert.equal(openTestShelfStore(home).readFile(item.item_id).bytes.toString("utf8"), "updated MCP draft");
    await agent.invoke(a.edit, { item_id: item.item_id, text: "会议纪要：周五前定稿" });

    // Without a configured model the automatic action refuses before creating a job, with the platform's word for it (as Jelly, Todo, Form and Dataset do).
    await assert.rejects(bound.invoke(a.generate, { recipe: "summarize", item_id: item.item_id }), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    await bound.invoke(a.hide, { item_id: item.item_id });
    assert.ok(!(await bound.invoke(a.list, {})).materials.some(row => row.item_id === item.item_id));

    // In a project, the one Home instance (Shelf is a platform part, 44B) serves its project actions for the project each call is for:
    // the save-as-material pair and the Coding results it reads through the platform's Home artifact service.
    const database = join(home, "project.sqlite");
    seedDemoBoard(database);
    const project = molisWorkHostProjectReference({ databasePath: database, projectId: DEMO_PROJECT_ID });
    const owner: ActionCallContext = { actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...SHELF_ACTION_PERMISSIONS, "artifact:read", "artifacts:read", "artifacts:write", "storage:private", "actions:invoke"] };
    const scoped = (await host.actionClient(project).discover(owner)).filter(row => row.provider.plugin_id === "system.shelf" && row.action.scope === "project");
    assert.ok(scoped.every(row => row.provider.plugin_install_id), "a real Runtime installation");
    await host.shelf!.ready();
    const homeInstall = host.shelf!.record;
    assert.deepEqual(scoped.filter(row => row.provider.plugin_install_id === homeInstall.install_id && !row.provider.project_id).map(row => row.capability_id).sort(),
      [...SHELF_PROJECT_ACTIONS, ...SHELF_RUNTIME_ACTIONS].map(row => row.capability_id).sort());
    assert.deepEqual(scoped.filter(row => row.provider.project_id), [], "no project half: there is one Shelf");
    assert.ok(scoped.every(row => row.availability.available));
    // Owner-bound: another identity cannot read results into this person's Shelf.
    const other = await host.actionClient(project).discover({ ...owner, actor_id: "runtime:other", audience: "mcp" });
    assert.ok(other.filter(row => row.capability_id === "shelf.results.list").every(row => !row.availability.available));
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_LOCAL_TOOLS; else process.env.MOLIS_WORK_LOCAL_TOOLS = previous;
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("Shelf puts its first-run sample down once and restores it on explicit shelf.sample.seed", { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-demo-sample-"));
  const previous = process.env.MOLIS_WORK_LOCAL_TOOLS;
  process.env.MOLIS_WORK_LOCAL_TOOLS = "off";
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const user: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
  const bound = bindActionClient(host.homeActionClient(), () => user);
  const names = async () => (await bound.invoke(a.snapshot, {})).materials.map(item => item.name);
  try {
    const [sample] = (await bound.invoke(a.snapshot, {})).materials;
    assert.equal(sample?.name, "试用示例.pdf", "Shelf put its first-run sample down itself");
    await bound.invoke(a.delete, { item_id: sample!.item_id });
    assert.deepEqual(await names(), []);
    await bound.invoke(a.sample, {});
    assert.deepEqual(await names(), ["试用示例.pdf"], "explicit shelf.sample.seed restores the sample");
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_LOCAL_TOOLS; else process.env.MOLIS_WORK_LOCAL_TOOLS = previous;
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

for (const mode of ["cancel", "abort", "revoke"] as const) {
  test(`Shelf ${mode} refuses late model results and failure records`, async () => {
    const home = await mkdtemp(join(tmpdir(), "shelf-late-"));
    let enter!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let valid = true;
    const controller = new AbortController();
    const store = openTestShelfStore(home, {}, shelfTestAi(async () => {
      enter();
      await held;
      return { text: "Late output", execution: shelfTestReceipt };
    }));
    try {
      const item = await store.admit({ filename: "材料.md", bytes: Buffer.from("原材料") });
      await saveShelfSettings(store, { shortcuts: [{ id: "custom", name: "摘要", prompt: "总结", kinds: ["markdown"] }] });
      const pending = store.runJob({ recipe: "summarize", item_id: item.item_id },
        { signal: controller.signal, beforeEffect: async () => { if (!valid) throw new Error("revoked"); } });
      const rejected = assert.rejects(pending, mode === "cancel" ? { code: "shelf.cancelled" } : { message: mode === "abort" ? "aborted" : "revoked" });
      await started;
      const job = (await store.snapshot()).running_jobs[0]!;
      if (mode === "cancel") await store.cancelJob(job.job_id);
      if (mode === "abort") controller.abort(new Error("aborted"));
      if (mode === "revoke") valid = false;
      release();
      await rejected;
      assert.equal((await store.snapshot()).results.length, 0);
      const saved = JSON.parse(readFileSync(join(store.root, "catalog.json"), "utf8")).jobs[0];
      assert.equal(saved.status, mode === "cancel" ? "cancelled" : "running");
      assert.equal(saved.error, null);
      assert.equal((await store.snapshot()).running_jobs.length, 0);
    } finally {
      release();
      await rm(home, { recursive: true, force: true });
    }
  });
}

// SLIM-10: a paid answer is saved when what changed meanwhile was the settings or the materials; only a withdrawal (above) stops it.
for (const mode of ["source", "model", "shortcut"] as const) {
  test(`Shelf keeps the paid result when the ${mode} changed while it generated`, async () => {
    const home = await mkdtemp(join(tmpdir(), "shelf-kept-"));
    let enter!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const store = openTestShelfStore(home, {}, shelfTestAi(async () => {
      enter();
      await held;
      return { text: "Late output", execution: shelfTestReceipt };
    }));
    try {
      const item = await store.admit({ filename: "材料.md", bytes: Buffer.from("原材料") });
      await saveShelfSettings(store, { shortcuts: [{ id: "custom", name: "摘要", prompt: "总结", kinds: ["markdown"] }] });
      const pending = store.runJob({ recipe: mode === "shortcut" ? "shortcut" : "summarize", item_id: item.item_id, shortcut_id: "custom" });
      await started;
      if (mode === "source") writeFileSync(join(store.root, item.relative_path), "changed");
      if (mode === "model") await saveShelfSettings(store, { model_selection: { provider_id: "test", model_id: "other" } });
      if (mode === "shortcut") await saveShelfSettings(store, { shortcuts: [{ id: "custom", name: "摘要", prompt: "已改变的任务", kinds: ["markdown"] }] });
      release();
      const out = await pending;
      assert.equal(out.job.status, "succeeded");
      assert.deepEqual(out.result?.source_item_ids, [item.item_id]);
      assert.equal(store.readFile(out.result!.item_id).bytes.toString(), "Late output");
    } finally {
      release();
      await rm(home, { recursive: true, force: true });
    }
  });
}

// A failure always leaves its row: the step's own timeout or a model failure closes the job as failed, with the reason filed beside it.
for (const [label, failure, reason] of [
  ["timeout", () => new ActionError("actions.timeout", "Test inference timed out", { text_key: "common.error.timeout" }),
    { code: "actions.timeout", text_key: "common.error.timeout" }],
  ["model", () => new Error("Test model failed"), { code: "shelf.job_failed", text_key: "shelf.panes.the-job-failed" }],
] as const) {
  test(`Shelf records a ${label} failure as a failed job with its reason`, async () => {
    const home = await mkdtemp(join(tmpdir(), "shelf-failed-"));
    const store = openTestShelfStore(home, {}, shelfTestAi(async () => { throw failure(); }));
    try {
      const item = await store.admit({ filename: "材料.md", bytes: Buffer.from("原材料") });
      await assert.rejects(store.runJob({ recipe: "summarize", item_id: item.item_id }), { code: "shelf.job_failed" });
      const catalog = JSON.parse(readFileSync(join(store.root, "catalog.json"), "utf8")) as {
        jobs: Array<{ status: string; error: ShelfJobFailure | null }>; items: Array<{ group: string; status?: string; failure_reason?: ShelfJobFailure | null; source_item_ids?: string[] }> };
      assert.equal(catalog.jobs[0]!.status, "failed");
      assert.deepEqual(catalog.jobs[0]!.error, reason);
      const filed = catalog.items.filter(row => row.group === "result");
      assert.equal(filed.length, 1);
      assert.equal(filed[0]!.status, "failed");
      assert.deepEqual(filed[0]!.failure_reason, reason);
      assert.deepEqual(filed[0]!.source_item_ids, [item.item_id]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
}

test("F-modules-server-19 recordFailure preserves cancelled status under concurrent cancel", async () => {
  const home = await mkdtemp(join(tmpdir(), "shelf-f19-"));
  try {
    let modelFailed = false;
    let simulated = false;
    const cancelHome = await mkdtemp(join(tmpdir(), "shelf-f19-cancel-"));
    try {
      const store = openTestShelfStore(cancelHome, {}, shelfTestAi(async () => {
        modelFailed = true;
        throw new Error("model error");
      }));
      const doc = await store.admit({ filename: "doc.md", bytes: Buffer.from("body") });
      await assert.rejects(
        store.runJob({ recipe: "summarize", item_id: doc.item_id }, {
          beforeEffect: async () => {
            if (modelFailed && !simulated) {
              simulated = true;
              const catalogPath = join(store.root, "catalog.json");
              const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as { jobs: Array<{ status: string }> };
              catalog.jobs[0]!.status = "cancelled";
              writeFileSync(catalogPath, JSON.stringify(catalog));
            }
          },
        }),
        (error: unknown) => isShelfFailure(error) && error.code === "shelf.cancelled",
      );
      assert.equal(simulated, true, "concurrent cancel happened right before recordFailure");
      const catalog = JSON.parse(readFileSync(join(store.root, "catalog.json"), "utf8")) as { jobs: Array<{ status: string; error: ShelfJobFailure | null }> };
      assert.equal(catalog.jobs[0]!.status, "cancelled");
      assert.equal(catalog.jobs[0]!.error, null);
      assert.equal((await store.snapshot()).results.length, 0);
    } finally {
      await rm(cancelHome, { recursive: true, force: true });
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("C-09 ShelfJobs checks authority before stageJob and cancelJob and leaves no partial writes on revocation", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-c09-jobs-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let revoked = false;
  let originRead = false;
  const store = openTestShelfStore(home, {
    readOriginal: async () => {
      originRead = true;
      revoked = true;
      return { bytes: Buffer.from("body") };
    },
  }, shelfTestAi(async () => ({ text: "unused", execution: shelfTestReceipt })));
  const doc = await store.admit({ filename: "doc.md", bytes: Buffer.from("body") });
  await assert.rejects(
    store.runJob({ recipe: "summarize", item_id: doc.item_id }, {
      beforeEffect: async () => {
        if (revoked) throw new ActionError("actions.forbidden", "revoked before stage", { text_key: "" });
      },
      assertCurrent: () => {
        if (revoked) throw new ActionError("actions.forbidden", "revoked before stage", { text_key: "" });
      },
    }),
    { code: "actions.forbidden" },
  );
  assert.equal(originRead, true);
  const afterStageRefusal = JSON.parse(readFileSync(join(store.root, "catalog.json"), "utf8")) as { jobs: unknown[] };
  assert.deepEqual(afterStageRefusal.jobs, [], "revoked job must not stage a catalog row");

  // cancelJob also enforces assertCurrent/beforeEffect before mutating job status.
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const store2 = openTestShelfStore(home, {}, shelfTestAi(async () => {
    started.resolve();
    await release.promise;
    return { text: "done", execution: shelfTestReceipt };
  }));
  const running = store2.runJob({ recipe: "summarize", item_id: doc.item_id });
  await started.promise;
  const runningJob = (await store2.snapshot()).running_jobs[0]!;
  await assert.rejects(
    store2.cancelJob(runningJob.job_id, {
      assertCurrent: () => { throw new ActionError("actions.forbidden", "revoked before cancel", { text_key: "" }); },
    }),
    { code: "actions.forbidden" },
  );
  assert.equal((await store2.snapshot()).running_jobs[0]?.status, "running", "revoked cancel must leave job running");
  release.resolve();
  assert.equal((await running).job.status, "succeeded");
});

test("PR-26 / P0-30 C-03: shelf.items.admit text preserves sensitive flag and flags credential titles; admitFolder marks nested .gnupg sensitive", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-pr26-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = openTestShelfStore(home);
  const service = new ActionService();
  t.after(service.registerProvider(shelfStoreProvider(() => store)));
  const person: ActionCallContext = {
    actor_id: "owner", project_id: null, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS,
  };
  const client = bindActionClient(service, () => person);

  const byFlag = (await client.invoke(a.admit, { text: "TOKEN=abc", title: "notes", sensitive: true })).item;
  assert.equal(byFlag.sensitive, true);
  assert.equal(byFlag.preview_text, null);

  const byTitle = (await client.invoke(a.admit, { text: "TOKEN=def", title: ".env" })).item;
  assert.equal(byTitle.sensitive, true);
  assert.equal(byTitle.preview_text, null);

  const folder = await store.admitFolder({
    name: "backup-bundle",
    entries: [{ relative: "backup/.gnupg/secring.gpg", bytes: Buffer.from("secret-ring") }],
  });
  assert.equal(folder.sensitive, true);
  assert.equal(folder.preview_text, null);

  // An entry of several segments can start at the folder's own name.
  const config = await store.admitFolder({ name: ".config", entries: [{ relative: "gcloud/access_tokens.db", bytes: Buffer.from("token") }] });
  assert.equal(config.sensitive, true);
  const notes = await store.admitFolder({ name: ".config", entries: [{ relative: "gcloud-notes.md", bytes: Buffer.from("notes") }] });
  assert.equal(notes.sensitive, undefined);
});

test("PR-27 / P0-28: shelf job read and cancel routes declare permissions and authorize before touching tracked jobs", async t => {
  const { shelfManifest, createShelfRouteHandlers, ShelfRouteJobRegistry } = await import("@molis-ai/molis-work-module-shelf/surface");
  const readRoute = shelfManifest.routes?.find(route => route.route_id === "shelf.job.read");
  const cancelRoute = shelfManifest.routes?.find(route => route.route_id === "shelf.job.cancel");
  assert.equal(readRoute?.permission, "shelf:read");
  assert.equal(cancelRoute?.permission, "shelf:write");

  const jobs = new ShelfRouteJobRegistry();
  t.after(() => jobs.close());
  const started = jobs.start(() => new Promise(() => {}));
  let allow = false;
  const invoked: string[] = [];
  const handlers = createShelfRouteHandlers({
    jobs,
    actions: {
      discoverOne: async () => undefined,
      discover: async () => [],
      invoke: async (definition) => {
        invoked.push(definition.capability_id);
        if (!allow) throw new ActionError("actions.forbidden", "permission denied", { text_key: "common.error.forbidden" });
        if (definition.capability_id === a.snapshot.capability_id) {
          return { materials: [], results: [], running_jobs: [], clipboard: [], settings: {} } as never;
        }
        throw new ActionError("shelf.item_not_found", "job missing", { text_key: "common.error.not-found" });
      },
    },
  });

  await assert.rejects(
    async () => handlers["shelf.job.read"]!({ params: { job_id: started.job_id }, request: { method: "GET", pathname: `/jobs/${started.job_id}`, query: new URLSearchParams(), body: {} } }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    async () => handlers["shelf.job.cancel"]!({ params: { job_id: started.job_id }, request: { method: "POST", pathname: `/jobs/${started.job_id}/cancel`, query: new URLSearchParams(), body: {} } }),
    { code: "actions.forbidden" },
  );
  assert.equal(jobs.read(started.job_id)?.status, "running", "denied cancel must leave tracked job running");
  assert.deepEqual(invoked, [a.snapshot.capability_id, a.cancelJob.capability_id]);

  allow = true;
  const readOk = await handlers["shelf.job.read"]!({ params: { job_id: started.job_id }, request: { method: "GET", pathname: `/jobs/${started.job_id}`, query: new URLSearchParams(), body: {} } });
  assert.equal(readOk.status, 200);
  const cancelOk = await handlers["shelf.job.cancel"]!({ params: { job_id: started.job_id }, request: { method: "POST", pathname: `/jobs/${started.job_id}/cancel`, query: new URLSearchParams(), body: {} } });
  assert.equal(cancelOk.status, 200);
  assert.equal(jobs.read(started.job_id)?.status, "cancelled");
});

test("cancelling a Shelf job from the page aborts generation and releases its source copy", { timeout: 30_000 }, async t => {
  const { createShelfRouteHandlers, ShelfRouteJobRegistry } = await import("@molis-ai/molis-work-module-shelf/surface");
  const home = await mkdtemp(join(tmpdir(), "shelf-job-cancel-id-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const waiting = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const ai = shelfTestAi(async (_request, control) => {
    waiting.resolve();
    await new Promise<void>((_, reject) => {
      if (control?.signal?.aborted) { aborted.resolve(); reject(new Error("aborted")); return; }
      control?.signal?.addEventListener("abort", () => { aborted.resolve(); reject(new Error("aborted")); }, { once: true });
    });
    return { text: "", execution: shelfTestReceipt };
  });
  const store = openTestShelfStore(home, {}, ai);
  const item = await store.admit({ filename: "long.md", bytes: Buffer.from("# Long note\n\nNeeds summary\n"), mime: "text/markdown" });
  const service = new ActionService();
  t.after(service.registerProvider(shelfStoreProvider(() => store, ai)));
  const person: ActionCallContext = {
    actor_id: "owner", project_id: null, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS,
  };
  const jobs = new ShelfRouteJobRegistry();
  t.after(() => jobs.close());
  const handlers = createShelfRouteHandlers({ jobs, actions: bindActionClient(service, () => person) });

  const started = await handlers["shelf.job"]!({
    params: {},
    request: { method: "POST", pathname: "/jobs", query: new URLSearchParams(), body: { recipe: "summarize", item_id: item.item_id, async: true } },
  });
  assert.equal(started.status, 202);
  const jobId = (started.body as { job_id: string }).job_id;
  await waiting.promise;
  assert.ok((await store.snapshot()).running_jobs.some(row => row.job_id === jobId), "catalog job row uses the route job_id");

  const cancelled = await handlers["shelf.job.cancel"]!({
    params: { job_id: jobId },
    request: { method: "POST", pathname: `/jobs/${jobId}/cancel`, query: new URLSearchParams(), body: {} },
  });
  assert.equal(cancelled.status, 200);
  await aborted.promise;
  assert.equal(jobs.read(jobId)?.status, "cancelled");
  assert.deepEqual((await store.snapshot()).running_jobs, [], "catalog job row leaves running state");
  await store.deleteCopy(item.item_id);
});

test("Shelf documents stream a stored PDF to the extractor and distinguish a missing copy", async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-doc-stream-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = openTestShelfStore(home);
  const pdf = await store.admit({ filename: "report.pdf", bytes: createExtractablePdf("Stream test"), mime: "application/pdf" });
  const client = directShelfActions({ ...shelfStorePorts(() => store, () => shelfTestAi().status()), extract: extractMaterial });
  t.mock.method(store, "readFile", () => assert.fail("a binary document must be opened as a stream"));
  const doc = await client.invoke(a.readDocument, { subject_id: pdf.item_id });
  assert.ok(doc.content.includes("Stream test"));
  unlinkSync(join(testShelfRoot(home), pdf.relative_path));
  assert.throws(() => store.openFile(pdf.item_id), { code: "shelf.missing_output", text_key: "shelf.error.copy-missing" });
});

// BL-680: copies on the Shelf that came from a project stay when the project is deleted.
const originSourceOf = (projectId: string, artifact: string): ShelfArtifactSource => ({ project_id: projectId, project_path: `/projects/${projectId}`,
  reference: { version_uuid: randomUUID() }, producer_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", content_hash: `hash-${artifact}` });

test("BL-680 RAC-1066-BATCH Shelf queries 201 origins in bounded batches and keeps known answers when one batch fails", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "shelf-origin-batch-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = openTestShelfStore(home), ids = Array.from({ length: 201 }, (_, index) => `origin-${index}`);
  const items: Array<{ item_id: string }> = [];
  for (const [index, id] of ids.entries()) items.push(await store.admit({ filename: `${id}.md`, bytes: Buffer.from(`copy-${index}`),
    mime: "text/markdown", artifact_source: originSourceOf(id, `version-${index}`) }));
  const kept = new Set([ids[0]!, ids[200]!]);
  for (const failingBatch of [null, 0, 1]) {
    const calls: string[][] = [];
    const projects = createPluginProjectsClient({ existing: async asked => {
      const index = calls.length; calls.push([...asked]);
      if (index === failingBatch) throw new Error("this catalog batch is unavailable");
      return new Set(asked.filter(id => kept.has(id)));
    } }, { assertActive() {}, requireGrant() {} });
    const snapshot = await shelfStorePorts(() => store, () => ({ available: true }), projects).snapshot();
    assert.deepEqual(calls.map(batch => batch.length), [200, 1], "the real client retains its 200-id limit");
    assert.deepEqual(new Set(calls.flat()), new Set(ids), "each held origin is queried exactly once regardless of snapshot order");
    const unknown = new Set(failingBatch === null ? [] : calls[failingBatch]);
    for (const [index, id] of ids.entries()) {
      const mark = snapshot.materials.find(item => item.item_id === items[index]!.item_id)?.origin_project_deleted;
      assert.equal(mark, unknown.has(id) ? undefined : !kept.has(id), `${id}: only the failed batch is unknown, every successful batch retains its actual answer`);
    }
  }
  assert.ok((await store.snapshot()).materials.every(item => item.origin_project_deleted === undefined), "markers never write back to Shelf");
});

test("BL-680 RAC-1066 a copy from a deleted project stays on the Shelf and is marked as having come from a deleted project; the deletion does not go through Shelf", { timeout: 90_000 }, async t => {
  const prior = process.env.MOLIS_WORK_LOCAL_TOOLS;
  process.env.MOLIS_WORK_LOCAL_TOOLS = "off";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_LOCAL_TOOLS; else process.env.MOLIS_WORK_LOCAL_TOOLS = prior; });
  const served = await serveHomeRuntime(t);
  await served.host.shelf!.ready();
  const kept = (await served.project("BL-680 kept")).project_id, gone = (await served.project("BL-680 gone")).project_id;
  const user: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SHELF_ACTION_PERMISSIONS };
  const shelf = bindActionClient(served.host.homeActionClient(), () => user);
  const store = openTestShelfStore(served.home);
  const fromKept = await store.admit({ filename: "kept.md", bytes: Buffer.from("from the project that stays"), mime: "text/markdown", artifact_source: originSourceOf(kept, "a-kept") });
  const fromGone = await store.admit({ filename: "gone.md", bytes: Buffer.from("from the project that goes"), mime: "text/markdown", artifact_source: originSourceOf(gone, "a-gone") });
  const own = await store.admit({ filename: "own.md", bytes: Buffer.from("made here"), mime: "text/markdown" });
  const marks = async () => {
    const { materials, results } = await shelf.invoke(a.snapshot, {});
    const mine = new Set([fromKept.item_id, fromGone.item_id, own.item_id]);
    return Object.fromEntries([...materials, ...results].filter(item => mine.has(item.item_id)).map(item => [item.item_id, item.origin_project_deleted ?? null]));
  };

  assert.deepEqual(await marks(), { [fromKept.item_id]: false, [fromGone.item_id]: false, [own.item_id]: null }, "both projects are there; a copy with no project has no mark");

  const response = await served.request(`/api/settings/projects/${gone}/delete`, { method: "POST", body: { delete_confirmed: true, idempotency_key: "bl680-delete" } });
  assert.equal(response.status, 200, await response.clone().text());
  const deletion = await response.json() as { deletion: { cleanup_state: string; owner_steps: Array<{ owner_id: string }> } };
  assert.equal(deletion.deletion.cleanup_state, "complete");
  assert.ok(!deletion.deletion.owner_steps.some(step => /shelf/iu.test(step.owner_id)), "Shelf takes no step in deleting a project");

  assert.deepEqual(await marks(), { [fromKept.item_id]: false, [fromGone.item_id]: true, [own.item_id]: null }, "the copy stays; only it says its project is gone");
  assert.equal(openTestShelfStore(served.home).readFile(fromGone.item_id).bytes.toString("utf8"), "from the project that goes", "the copy's file is whole");
  const listed = await shelf.invoke(a.list, {});
  assert.equal(listed.materials.find(item => item.item_id === fromGone.item_id)?.origin_project_deleted, true, "the shared list says the same");
  assert.equal(fromGone.origin_project_deleted, undefined, "the mark is made when the snapshot is read and is not stored with the copy");
  assert.equal(openTestShelfStore(served.home).readFile(fromGone.item_id).item.origin_project_deleted, undefined);
});
