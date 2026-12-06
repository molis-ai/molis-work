import { notifyPluginPage, pluginFrameBrowser, pluginFrameInitScript } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { definePlugin, type PluginDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition, ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { INBOX_PLUGIN_ID, inboxActions, inboxNextScene, inboxSceneBindingId, INBOX_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-inbox";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { withFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { reviewEvidenceUrl } from "./fixtures/review-evidence.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { projectPluginRuntime } from "./fixtures/plugin-installations.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

test("Inbox shows and runs an installed plugin judgment, then withdraws advice while preserving its stopped binding and history", { timeout: 90000 }, async t => {
  // Its plugin is installed by hand into the project's Runtime, which runs it only as an object it was told of (S-75 ⑥).
  const admitted = new Set<PluginDefinition>();
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, {}, { installed: admitted }); if (!browser) return;
  const { store, localHost, projectId, homeDirectory, command, sessionId, navigate, origin } = browser;
  const { evaluate, waitFor, click } = await pluginFrameBrowser(t, browser, "inbox");
  assert.ok(localHost); assert.ok(projectId);
  const reference = molisWorkHostProjectReference({ databasePath: browser.databasePath, projectId });
  await localHost.withProject(reference, () => undefined);
  const feed = createLocalFeedApplication(store.db);
  const source = createLocalFeedSourceService(store.db, projectId).register({ kind: "research_library", repository: "fixture/inbox", research_source: "current" }).source;
  const item = feed.ingestItem({ source, externalId: "inbox-current", title: "等待核对的研究", summary: "待核对", body: "研究原文需要人工确认", occurredAt: new Date().toISOString(), attention: false }).item;
  const entry = feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual").entry;
  const definition: ActionDefinition = { capability_id: "fixture.inbox." + randomUUID(), version: 1, operation: "command", action: {
    title: "插件判断：核对研究", description: "检查原材料", kind: "judgment", effect: "local_write", scope: "project", audiences: ["user", "workflow", "mcp"], permissions: ["fixture:inbox"], subject_kinds: ["inbox_entry"],
    input_schema: inboxNextScene.input_schema, output_schema: inboxNextScene.result_schema, output_type: inboxNextScene.result_type } };
  const inputs: string[] = [];
  const plugin = definePlugin({ manifest: { plugin_uuid: "ce6bdc7a-3de9-416c-add1-361807cb9166", version: "1.0.0", name: "Inbox 判断插件",
    kind: "app", publisher: { publisher_id: "example", signature: "inbox-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [{ permission: "fixture:inbox", reason: "运行插件判断" }],
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [definition] },
    async start() { return { kind: "app", actions: [{ ...definition, handle: (_caller, input) => { assert.ok(_caller.permissions.includes("fixture:inbox")); inputs.push((input as { content: string }).content); return { status: "ok", suggested_behavior_ids: ["inbox.verify"] }; } }] }; } });
  admitted.add(plugin);
  const runtime = await projectPluginRuntime(localHost, reference);
  const installed = runtime.install({ definition: plugin, deployment: "local", grants: ["fixture:inbox"] }).install;
  await runtime.start(installed.install_id);
  const caller: ActionCallContext = { actor_id: "owner", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "fixture:inbox"] };
  // Inbox is a plugin of the project: its scene is there once the plugin has started, which an action of its own waits for.
  await localHost.actionClient(reference).invoke(caller, inboxActions.readJudgment, {});
  await localHost.sceneClient(reference).bind(caller, { binding_id: inboxSceneBindingId(projectId), scene_id: inboxNextScene.scene_id, scene_version: 1, project_id: projectId,
    enabled: true, function: { capability_id: definition.capability_id, version: 1 }, title: "Inbox 下一步", href: `/projects/${projectId}/?openPlugin=inbox` });
  const open = async () => {
    await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=inbox` }, sessionId));
    await browser.waitFor("document.querySelector('[data-plugin-id=inbox]')");
    if (await browser.evaluate("document.body.dataset.desktopSurface") !== "inbox") {
      await browser.click('[data-plugin-strip] [data-plugin-id=inbox]');
    }
    await browser.waitFor("document.body.dataset.desktopSurface === 'inbox'");
    await waitFor("document.querySelector('.inbox-next-config')");
    await evaluate("document.querySelector('.inbox-next-config').open = true");
  };
  try {
    await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false }, sessionId);
    await open();
    assert.match(await evaluate<string>("document.querySelector('.inbox-next-config').innerText"), /插件判断：核对研究/);
    assert.equal(await evaluate("document.querySelector('.inbox-next-config [data-inbox-evaluate]').disabled"), false);
    await click('.inbox-next-config [data-inbox-evaluate]');
    // The click runs the judgment and then re-renders the whole Inbox stage in the Host: about two seconds of one thread on a quiet machine
    // (a board refresh that lands in the same window adds about four), so the default four seconds is no budget when the machine is busy.
    await waitFor("document.querySelector('[data-inbox-evaluate-status]')?.textContent.includes('已更新')", 15_000);
    assert.ok(inputs.some(input => input.includes("研究原文需要人工确认")));
    const history = withFunctionsService(homeDirectory, service => service.listJudgments().filter(record => record.scene_id === inboxNextScene.scene_id && record.subject.id === attentionEntryKey(entry)));
    assert.equal(history.length, 1); assert.ok(history[0]!.scene_provenance);
    assert.ok(await evaluate("Array.from(document.querySelectorAll('.inbox-next-suggestion')).some(node => node.textContent.includes('先核查'))"));
    assert.equal(feed.getInboxEntry(projectId, entry.entry_id).status, "open");
    await runtime.stop(installed.install_id);
    await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
    await open();
    assert.equal(await evaluate("document.querySelector('.inbox-next-config [data-inbox-evaluate]').disabled"), true);
    assert.equal(await evaluate("document.querySelectorAll('.inbox-next-suggestion').length"), 0);
    const text = await evaluate<string>("document.querySelector('.inbox-next-config').innerText");
    assert.match(text, /已绑定判断能力/); assert.doesNotMatch(text, /还没绑定规则|在 Functions/);
    assert.ok((await localHost.sceneClient(reference).usages(caller)).some(usage => usage.function.capability_id === definition.capability_id && !usage.availability.available));
    assert.ok(withFunctionsService(homeDirectory, service => service.listJudgments()).some(record => record.judgment_id === history[0]!.judgment_id));
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true);
    const dir = reviewEvidenceUrl("inbox-current/"); await mkdir(dir, { recursive: true });
    await writeFile(new URL("unavailable-narrow.png", dir), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  } finally { await runtime.stop(installed.install_id); }
});

test("B27-FF05 Inbox keeps its selected item and the compose draft when a list read fails and recovers", { timeout: 90000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const { projectId, store, origin, sessionId } = b;
  assert.ok(projectId);
  await addProjectPlugin(b.web, projectId, "feed");
  await addProjectPlugin(b.web, projectId, "inbox");
  await addProjectPlugin(b.web, projectId, "pages");
  const feed = createLocalFeedApplication(store.db);
  const source = createLocalFeedSourceService(store.db, projectId).register({ kind: "web_query", query: "inbox-feedback", name: "Inbox feedback" }).source;
  const admit = (title: string) => {
    const item = feed.ingestItem({ source, externalId: title, title, body: title, summary: title, occurredAt: new Date().toISOString(), attention: false }).item;
    return feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual").entry;
  };
  const first = admit("Inbox item to keep");
  const pages = openPagesStore(b.homeDirectory, projectId);
  t.after(() => pages.close());
  const historyIds = Array.from({ length: 53 }, (_, index) => {
    const id = "inbox-history-" + index;
    pages.beginGeneration({ request_id: id, project_id: projectId, request_hash: id, title: id, instructions: "Draft", status: "running", document_id: null,
      error: null, updated_at: first.updated_at, inputs: [{ entry_id: attentionEntryKey(first), item_id: first.subject_id, revision: 1, title: id, body: id,
        source_label: "Inbox feedback", url: null, captured_at: first.created_at, provenance: [] }] });
    return id;
  });
  await b.setViewport(1024, 900);
  await pluginFrameInitScript(t, b, `
    window.inboxFeedback = { reads: 0, pending: 0, toasts: [] };
    window.molisWorkbenchPluginFactories = new Proxy({}, { set(target, key, value) {
      target[key] = key === "inbox" ? host => {
        const read = host.view.readDocument, toast = host.showToast, onRefresh = host.onRefresh, invoke = host.invokeAction;
        host.onRefresh = handler => {
          window.deliverInboxChange = async (key, cancel) => {
            const controller = new AbortController();
            inboxFeedback.afterRead = cancel ? () => controller.abort() : undefined;
            await handler({ trigger: "invalidated", signal: controller.signal, target: { subjects: [{ kind: "inbox_entry", id: key }] } });
          };
          return onRefresh(handler);
        };
        host.invokeAction = async (ref, input) => {
          const data = await invoke(ref, input);
          if (ref.capability_id === "inbox.stage.read") { inboxFeedback.keys = input.entry_keys; inboxFeedback.afterRead?.(); }
          return data;
        };
        // A change made elsewhere: the notice another view's invalidation delivers (a page's own invalidation is not sent back to it).
        host.view.readDocument = async (...args) => {
          inboxFeedback.reads++; inboxFeedback.pending++;
          try { return await read(...args); } finally { inboxFeedback.pending--; }
        };
        host.showToast = (...args) => { inboxFeedback.toasts.push(args); return toast(...args); };
        return value(host);
      } : value;
      return true;
    } });
  `);
  const child = await pluginFrameBrowser(t, b, "inbox");
  await b.navigate(() => b.command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=inbox` }, sessionId));
  await child.waitFor("inboxFeedback.reads > 0 && inboxFeedback.pending === 0");
  const row = `[data-inbox-row][data-inbox-entry-key="${attentionEntryKey(first)}"]`;
  await child.click(row);
  await child.click("[data-inbox-detail]:not([hidden]) [data-inbox-compose-open]");
  const name = "[data-inbox-compose] [name=title]", instructions = "[data-inbox-compose] [name=instructions]";
  for (const [field, words] of [[name, "Unsaved inbox title"], [instructions, "Keep these instructions"]]) {
    await child.click(field!);
    await child.evaluate(`document.querySelector(${JSON.stringify(field)}).select()`);
    await b.command("Input.insertText", { text: words }, sessionId);
  }
  const state = () => child.evaluate(`({
    selected: document.querySelector("[data-inbox-row].is-selected").dataset.inboxEntryKey,
    title: document.querySelector(${JSON.stringify(name)}).value,
    instructions: document.querySelector(${JSON.stringify(instructions)}).value,
    material: document.querySelector("[data-inbox-compose] input:checked").value
  })`);
  const original = { selected: attentionEntryKey(first), title: "Unsaved inbox title", instructions: "Keep these instructions", material: attentionEntryKey(first) };
  assert.deepEqual(await state(), original);
  await b.evaluate(`(() => {
    const fetchOriginal = window.fetch;
    window.inboxListRequests = 0; window.failInboxList = true;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.href === location.href && (init?.method ?? "GET") === "GET") {
        inboxListRequests++;
        if (failInboxList) return Promise.reject(new TypeError("fixture: read connection lost"));
      }
      return fetchOriginal(input, init);
    };
  })()`);
  const count = await child.evaluate<number>("inboxFeedback.toasts.length");
  notifyPluginPage(b, INBOX_PLUGIN_ID);
  await child.waitFor(`inboxFeedback.toasts.length > ${count} && inboxFeedback.pending === 0`);
  assert.deepEqual(await state(), original);
  const feedback = await child.evaluate<Array<[string, boolean]>>(`inboxFeedback.toasts.slice(${count})`);
  const image = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId);
  const directory = reviewEvidenceUrl("inbox-current/"); await mkdir(directory, { recursive: true });
  await writeFile(new URL("list-read-failed.png", directory), Buffer.from(image.data, "base64"));
  await b.evaluate("window.failInboxList = false");
  const reads = await child.evaluate<number>("inboxFeedback.reads");
  const next = admit("Inbox refresh recovered");
  notifyPluginPage(b, INBOX_PLUGIN_ID);
  await child.waitFor(`inboxFeedback.reads > ${reads} && inboxFeedback.pending === 0 && document.querySelector('[data-inbox-row][data-inbox-entry-key="${attentionEntryKey(next)}"]')`);
  assert.deepEqual(await state(), original);
  const requests = await b.evaluate<number>("inboxListRequests");
  t.diagnostic(JSON.stringify({ requests, feedback }));
  assert.equal(requests, 2);
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0]![1], true);
  assert.match(feedback[0]![0], /你填的内容都保留着.*重试/);
  const nextKey = attentionEntryKey(next);
  await child.evaluate(`window.keptInboxRow = document.querySelector(${JSON.stringify(row)}); document.querySelector('[data-inbox-stage-group="history"]').open = false`);
  const wholeReads = await child.evaluate<number>("inboxFeedback.reads");
  feed.setInboxEntryStatus(projectId, next.entry_id, "in_progress", next.revision);
  const nextRow = `[data-inbox-row][data-inbox-entry-key="${nextKey}"]`;
  await child.evaluate(`deliverInboxChange(${JSON.stringify(nextKey)}, true)`);
  assert.equal(await child.evaluate(`document.querySelector(${JSON.stringify(nextRow)}).dataset.inboxStatus`), "open", "an aborted subject read leaves the visible row alone");
  await child.evaluate(`deliverInboxChange(${JSON.stringify(nextKey)}, false)`);
  assert.equal(await child.evaluate(`document.querySelector(${JSON.stringify(nextRow)}).dataset.inboxStatus`), "in_progress");
  assert.deepEqual(await child.evaluate("inboxFeedback.keys"), [nextKey]);
  assert.equal(await child.evaluate("inboxFeedback.reads"), wholeReads);
  assert.equal(await child.evaluate(`window.keptInboxRow === document.querySelector(${JSON.stringify(row)}) && !document.querySelector('[data-inbox-stage-group="history"]').open`), true);
  assert.deepEqual(await state(), original);
  const shown = await child.evaluate<string[]>("Array.from(document.querySelectorAll('[data-inbox-compose-results] [data-inbox-compose-request]'), row => row.dataset.inboxComposeRequest)");
  assert.deepEqual(shown.sort(), historyIds.sort(), "all receipt pages survive a scoped update of a different material");
});
