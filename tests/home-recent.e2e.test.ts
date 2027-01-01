import { openWork, putInput, seedWork, sendBarrier, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { CODING_ON_SHOW } from "./fixtures/coding-composer.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginPagesFor } from "../apps/local-host/dist/plugin-page-authority.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { memoryActions, MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

test("CUI-29: Home recent opens the chosen assistant conversation with its own draft", { timeout: 120_000 }, async t => {
  const page = await sendBrowser(t);
  if (!page) return;
  const question = "核对书店交接单的到场时间", draft = "另核对样书";
  const work = await seedWork(page, question);
  await openWork(page, work);
  await putInput(page, draft);
  const original = await waitWork(page, work, view => view.work.draft === draft);
  await page.evaluate(`localStorage.setItem(${JSON.stringify("molis-work-home-seen:" + page.projectId)}, new Date().toISOString())`);
  const other = await seedWork(page, "列出周末的活动");
  assert.notEqual(work, other);
  await openWork(page, other);
  await page.navigate(() => page.command("Page.navigate", { url: page.origin + "/projects/" + page.projectId + "/" }, page.sessionId));
  const entry = `[...document.querySelectorAll('[data-home-recent] button[data-home-control]')].find(b => b.textContent.includes(${JSON.stringify(question)}))`;
  const more = '[data-home-control="more"]', less = '[data-home-control="less"]', title = "document.querySelector('[data-home-group=since] h2')";
  const words = pageTextForPacks("zh", [shippedPagePack("workbench", "zh")]);
  await page.waitFor(`document.querySelector('${more}')?.checkVisibility()`);
  assert.equal(await page.evaluate(`!!(${entry})`), false);
  await page.click(more);
  assert.equal(await page.evaluate(`${title}.textContent`), words("workbench.home.recent"));
  assert.ok(await page.evaluate(`document.activeElement.matches('${less}')`));
  await page.click(less);
  assert.ok(await page.evaluate(`document.activeElement.matches('${more}') && ${title}.querySelector('small') && !(${entry})`));
  await page.click(more);
  await page.waitFor(`(${entry})?.checkVisibility()`);
  const control = await page.evaluate<string>(`(${entry}).dataset.homeControl`);
  await page.click(`[data-home-recent] [data-home-control=${JSON.stringify(control)}]`);
  const removed = "document.querySelector('[data-tab-removed-stage]')?.checkVisibility()";
  const thread = `document.querySelector('[data-assistant-thread] [data-round="${original.rounds[0]!.run_id}"]')`;
  await page.waitFor(`${removed} || ${thread}?.checkVisibility()`);
  assert.equal(await page.evaluate(`!!${removed}`), false, "an assistant work is not a removed plugin");
  await page.waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === '${work}'
    && document.querySelector('[data-assistant-composer] textarea')?.value === ${JSON.stringify(draft)}`);
  assert.ok((await page.evaluate<string>(`${thread}.innerText`)).includes(question));
});

test("CUI-29: an uncached Home conversation cannot reopen over a document after leaving Home", { timeout: 120_000 }, async t => {
  const page = await sendBrowser(t);
  if (!page) return;
  const work = await seedWork(page, "核对书店交接单");
  const plugin = builtinPluginUuid("pages");
  const pending = await sendBarrier(page, [{ urlPattern: "*/api/assistant/works", requestStage: "Response" }]);
  await page.command("Network.enable", {}, page.sessionId);
  try {
    const url = page.origin + "/projects/" + page.projectId + "/?openPlugin=" + plugin;
    await page.navigate(() => page.command("Page.navigate", { url }, page.sessionId));
    await page.surfaceReady(plugin);
    const initial = await pending.next(20_000);
    assert.equal(initial.responseStatusCode, 200);
    const tab = await page.evaluate<string>('document.querySelector("[data-tab-id][aria-current]").dataset.tabId');
    await page.click("[data-tab-home] .tab-item-trigger");
    const recent = "[data-home-recent] button[data-home-control]";
    await page.waitFor(`[...document.querySelectorAll('${recent}')].some(b => b.checkVisibility() && b.textContent.includes("核对书店交接单"))`);
    const target = await page.evaluate<string>(`[...document.querySelectorAll('${recent}')].find(b => b.textContent.includes("核对书店交接单")).dataset.homeControl`);
    const entry = `[data-home-recent] [data-home-control=${JSON.stringify(target)}]`;
    // Leave after the Host has resolved the event but while the conversation is still missing from the list.
    await page.evaluate(`document.addEventListener("molis:assistant-open", e => { if (e.detail.work_id === "${work}") window.openingRecent = true; })`);
    await page.click(entry);
    await page.waitFor("window.openingRecent");
    await page.click(`[data-tab-id="${tab}"] .tab-item-trigger`);
    await page.surfaceReady(plugin);
    await pending.release(initial);
    const fresh = await pending.next(20_000);
    assert.equal(fresh.responseStatusCode, 200);
    assert.ok(fresh.networkId);
    const finished = Promise.withResolvers<void>();
    const off = page.on("Network.loadingFinished", event => { if (event.requestId === fresh.networkId) finished.resolve(); });
    try { await pending.release(fresh); await finished.promise; } finally { off(); }
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    assert.equal(await page.evaluate(`document.querySelector('[data-tab-id="${tab}"]').hasAttribute("aria-current")`), true);
    assert.equal(await page.evaluate("document.querySelector('[data-assistant-panel]').checkVisibility()"), false);
    await page.click("[data-tab-home] .tab-item-trigger");
    await page.waitFor(`document.querySelector(${JSON.stringify(entry)})?.checkVisibility()`);
    await page.click(entry);
    await page.waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === "${work}" && document.querySelector('[data-assistant-panel]').checkVisibility()`);
  } finally { await pending.close(); }
});

// Actual Home -> Host event revalidation -> installed Coding stage, using only the isolated test browser/profile.
test("BL-home-recent-coverage Home shows a completed Coding round at desktop and phone widths and opens its original session", { timeout: 120_000 }, async t => {
  const endpoint = await loopbackModel(t, async () => cogniaModelResponse("本轮完成。"));
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["coding"], prepareHome: home => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "fixture" }], endpoint) });
  if (!b) return;
  assert.ok(b.localHost);
  const project = b.projectId!, sessions = codingSessions(b.homeDirectory, project);
  const service = ensureSystemAgentService(b.localHost, b.homeDirectory); await service.ready;
  const adapter = service.agentHost.adapter("prologue");
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, plugin_id: codingManifest.plugin_uuid, install_id: installIdentity(codingManifest) };
  for (const [id, title, task] of [["recent-session", "首页最近验收", "打开并核实这一轮原文"], ["other-session", "另一个会话", "这是用来排除的会话"]] as const) {
    const at = new Date(Date.now() - 60_000).toISOString();
    await sessions.create(noEffect, { project_id: project, session_id: id, title, runtime_id: "prologue", at });
    const session = await adapter.createSession({ ...owner, title, role_id: "recent-fixture" });
    await sessions.setRuntimeSession(noEffect, project, id, session.session_id, at);
    // Simulate the host's accepted original. The model also sees context that must never be attributed to the person.
    const run = await adapter.start({ ...owner, session, task: `HOST_ONLY_CONTEXT\n${task}`,
      original_input: { input_id: `input-${id}`, text: task, written_by: "person", occurred_at: at },
      role_id: "recent-fixture", model_selection: { provider_id: "fixture", model_id: "fixture" },
      role: { role_id: "recent-fixture", execution: "read-only", prompts: [], host_tools: [] } });
    for (const deadline = Date.now() + 20_000;;) {
      const view = await adapter.read(run.ref);
      if (view.phase === "completed") { await sessions.setState(noEffect, project, id, "done", view.ended_at!); break; }
      assert.ok(Date.now() < deadline, `actual round did not complete: ${view.phase}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  const child = await pluginFrameBrowser(t, b, builtinPluginUuid("coding"));
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/projects/${project}` }, b.sessionId));
  await b.waitFor("[...document.querySelectorAll('[data-home-recent]')].some(row => row.textContent.includes('首页最近验收'))", 25_000);
  for (const width of [1440, 390]) {
    await b.setViewport(width, 950, width === 390);
    assert.equal(await b.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.equal(await b.evaluate("[...document.querySelectorAll('[data-home-recent]')].filter(row => row.textContent.includes('首页最近验收')).length"), 1);
    if (process.env.BL_RECENT_SCREENSHOT_DIRECTORY) {
      const shot = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
      await writeFile(`${process.env.BL_RECENT_SCREENSHOT_DIRECTORY}/home-recent-${width}.png`, Buffer.from(shot.data, "base64"));
    }
  }
  await b.setViewport(1440, 950);
  await b.evaluate(`[...document.querySelectorAll("[data-home-recent] [data-home-control]")].find(button => button.textContent.includes("首页最近验收")).click()`);
  await child.waitFor(`${CODING_ON_SHOW} === "recent-session"`);
  await child.waitFor("document.body.innerText.includes('打开并核实这一轮原文')");
  assert.equal(await child.evaluate("document.body.innerText.includes('HOST_ONLY_CONTEXT')"), false);
  assert.equal(await child.evaluate("document.body.innerText.includes('这是用来排除的会话')"), false);
  await b.waitFor(`Boolean(document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("coding")}"]'))`, 20_000);
  assert.equal(await b.evaluate(`document.querySelector('[data-work-surface="${builtinPluginUuid("coding")}"]')?.hidden === false || Boolean(document.querySelector('iframe[data-plugin-frame="${builtinPluginUuid("coding")}"]')?.getClientRects().length)`), true);
});

test("Home keeps the current pickup when another part of the same plugin finishes late", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["todo"] });
  if (!b) return;
  const project = b.projectId!, plugin = builtinPluginUuid("todo");
  const pages = pluginPagesFor(b.homeDirectory), bus = pages.events;
  const connected = Promise.withResolvers<AbortSignal>(), subscribe = bus.subscribe.bind(bus);
  t.mock.method(bus, "subscribe", (...args: Parameters<typeof subscribe>) => {
    if (args[2]) connected.resolve(args[2]);
    return subscribe(...args);
  });
  const store = openTodoStore(b.homeDirectory, undefined, project);
  t.after(() => store.close());
  const add = (title: string) => store.create({ title }, { actor: "user", actorId: "test" });
  add("Check the guest list");
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project }, b.sessionId));
  const rows = `[...document.querySelectorAll('[data-home-group="plugin:${plugin}"] [data-home-row]')].filter(row => row.checkVisibility())`;
  await b.waitFor(`${rows}.some(row => row.textContent.includes("Check the guest list"))`, 25_000);
  const session = await connected.promise, live = pages.refreshOwner(plugin, project);
  assert.ok(live);
  // Hold the first real HTTP answer. A second completion for the same reader must wait its turn.
  await b.evaluate(`(() => {
    const request = window.fetch.bind(window);
    window.pickups = 0;
    window.deliver = Promise.withResolvers();
    window.fetch = async (input, init) => {
      if (typeof init?.body !== "string" || !String(input).endsWith("/api/host/surface-home") || JSON.parse(init.body).slice !== "${plugin}") return request(input, init);
      const hold = ++window.pickups === 1;
      const reply = await request(input, init);
      if (hold) {
        window.received = init.signal;
        await window.deliver.promise;
      }
      return reply;
    };
  })()`);
  add("Collect the passes");
  bus.invalidate(live.owner, { topics: ["home"] });
  await b.waitFor("!!window.received", 25_000);
  bus.late(live.owner, "home", session, project);
  const [epoch, seq] = bus.cursor.split(":");
  try {
    await b.waitFor(`[...window.molisShellStreams.keys()].some(key => {
      const [epoch, seq] = (localStorage.getItem(key) || '').split(':');
      return epoch === "${epoch}" && Number(seq) >= ${Number(seq)};
    })`, 20_000);
    assert.deepEqual(await b.evaluate("[window.pickups, window.received.aborted]"), [1, false]);
  } finally {
    await b.evaluate("window.deliver.resolve()");
  }
  await b.waitFor(`window.pickups >= 2 && ${rows}.some(row => row.textContent.includes("Collect the passes"))`, 25_000);
});

test("two Home pages sharing a browser session each receive their own late project memory and open its settings", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  assert.ok(b.localHost);
  const project = b.projectId!;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, project_id: project,
    principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] };
  const client = b.localHost.actionClient({ project_id: project, storage_key: b.databasePath });
  const saved = await client.invoke(caller, memoryActions.write, { scope: "project", text: "项目总结先列结论" }) as MemoryWriteResult;
  assert.ok(saved.memory);
  const entered = Promise.withResolvers<void>(), first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  let gate = first;
  const list = MemoryService.prototype.list;
  const bus = pluginPagesFor(b.homeDirectory).events, late = bus.lateSystemRecent.bind(bus);
  const readers = new Set<string>(), sessions = new Set<AbortSignal>();
  let reads = 0, readsAtFirstPaint = 0, completions = 0, otherSessionFrames = 0;
  t.mock.method(bus, "lateSystemRecent", (...args: Parameters<typeof late>) => {
    if (args[0] === MEMORY_PROVIDER_ID && args[1] === project) { completions++; sessions.add(args[2]); readers.add(args[3]); }
    late(...args);
  });
  t.after(bus.subscribe(bus.cursor, frame => {
    if (frame.kind === "home_recent" && frame.provider_id === MEMORY_PROVIDER_ID) otherSessionFrames++;
  }, new AbortController().signal));
  t.mock.method(MemoryService.prototype, "list", async function (this: MemoryService, ...args: Parameters<typeof list>) {
    if (args[0].project_id === project && args[1]?.spaces?.includes(project) && args[1].states?.includes("active")) {
      reads++; entered.resolve(); await gate.promise;
    }
    return list.apply(this, args);
  });
  // Two tabs in separate Chrome windows keep both real Home documents visible, with one cookie jar and shell event channel.
  const { targetId } = await b.command<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  t.after(() => b.command("Target.closeTarget", { targetId }).catch(() => undefined));
  const other = await b.openPage(targetId);
  const url = b.origin + "/projects/" + project;
  const firstPaint = "!!document.querySelector('[data-home-group=start], [data-home-group=since]')?.checkVisibility()";
  const hasMemory = "[...document.querySelectorAll('[data-home-recent]')].some(row => row.textContent.includes('项目总结先列结论'))";
  const countPickups = `(() => {
    window.memoryPickups = 0;
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (typeof init?.body === "string" && String(input).endsWith("/api/host/surface-home") && JSON.parse(init.body).slice === "system.memory") window.memoryPickups++;
      return fetch(input, init);
    };
  })()`;
  try {
    await b.navigate(() => b.command("Page.navigate", { url }, b.sessionId));
    await entered.promise;
    await b.waitFor(firstPaint, 20_000);
    gate = second;
    await other.command("Page.navigate", { url });
    await other.wait(firstPaint, { timeoutMs: 20_000 });
    assert.equal(await b.evaluate(hasMemory), false);
    assert.equal(await other.evaluate(hasMemory), false);
    readsAtFirstPaint = reads;
    await Promise.all([b.evaluate(countPickups), other.evaluate(countPickups)]);
    first.resolve();
    await b.waitFor(hasMemory, 25_000);
    assert.equal(await other.evaluate(hasMemory), false, "the second page still awaits its own result");
    second.resolve();
    await other.wait(hasMemory, { timeoutMs: 25_000 });
  } finally { first.resolve(); second.resolve(); }
  assert.deepEqual(await Promise.all([b.evaluate("window.memoryPickups"), other.evaluate("window.memoryPickups")]), [1, 1]);
  assert.equal(completions, 2); assert.equal(sessions.size, 1); assert.equal(readers.size, 2);
  assert.equal(otherSessionFrames, 0);
  assert.equal(reads, readsAtFirstPaint, "both tabs picked up their answer without starting a new memory query");
  await b.click('[data-home-recent*="' + saved.memory.memory_id + '"] [data-home-control]');
  await b.waitFor("Boolean(document.querySelector('[data-work-surface=project-settings] [data-settings-panel=memory]')?.getClientRects().length)", 20_000);
});
