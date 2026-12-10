import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginPagesFor } from "../apps/local-host/dist/plugin-page-authority.js";
import { MemoryService } from "@molis-ai/molis-work-service-memory";
import { memoryActions, MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";

// Actual Home -> Host event revalidation -> installed Coding stage, using only the isolated test browser/profile.
test("BL-home-recent-coverage Home shows a completed Coding round at desktop and phone widths and opens its original session", { timeout: 120_000 }, async t => {
  const endpoint = await loopbackModel(t, async () => cogniaModelResponse("本轮完成。"));
  const b = await openGoalBrowser(t, "user", undefined, null, undefined, undefined, { projectPlugins: ["coding"], prepareHome: home => seedConfiguredModels(home, [{ provider_id: "fixture", model_id: "fixture" }], endpoint) });
  if (!b) return;
  const project = b.projectId!, sessions = codingSessions(b.homeDirectory, project);
  const at = new Date(Date.now() - 60_000).toISOString();
  await sessions.create(noEffect, { project_id: project, session_id: "recent-session", title: "首页最近验收", runtime_id: "prologue", at });
  const service = ensureSystemAgentService(b.localHost, b.homeDirectory); await service.ready;
  const adapter = service.agentHost.adapter("prologue");
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, plugin_id: codingManifest.plugin_uuid, install_id: installIdentity(codingManifest) };
  const session = await adapter.createSession({ ...owner, title: "首页最近验收", workspace: "none", role_id: "recent-fixture" });
  await sessions.setRuntimeSession(noEffect, project, "recent-session", session.session_id, at);
  const run = await adapter.start({ ...owner, session, task: "结束本轮", workspace: "none", role_id: "recent-fixture", model_selection: { provider_id: "fixture", model_id: "fixture" },
    role: { role_id: "recent-fixture", workspace: "none", execution: "read-only", prompts: [], host_tools: [] } });
  for (const deadline = Date.now() + 20_000;;) {
    const view = await adapter.read(run.ref);
    if (view.phase === "completed") { await sessions.setState(noEffect, project, "recent-session", "done", view.ended_at!); break; }
    assert.ok(Date.now() < deadline, `actual round did not complete: ${view.phase}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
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
  await b.click('[data-home-recent] [data-home-control]');
  await b.waitFor("Boolean(document.querySelector('iframe[data-plugin-frame=\"coding\"]'))", 20_000);
  assert.equal(await b.evaluate("document.querySelector('[data-work-surface=\"coding\"]')?.hidden === false || Boolean(document.querySelector('iframe[data-plugin-frame=\"coding\"]')?.getClientRects().length)"), true);
});

test("a slow project memory read reaches the same open Home and opens project memory settings", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  const project = b.projectId!;
  const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, project_id: project,
    principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] };
  const client = b.localHost.actionClient({ project_id: project, storage_key: b.databasePath });
  const saved = await client.invoke(caller, memoryActions.write, { scope: "project", text: "项目总结先列结论" });
  assert.ok(saved.memory);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const list = MemoryService.prototype.list;
  const bus = pluginPagesFor(b.homeDirectory).events, late = bus.lateSystemRecent.bind(bus);
  let reads = 0, readsAtFirstPaint = 0, completions = 0, otherSessionFrames = 0;
  t.mock.method(bus, "lateSystemRecent", (...args: Parameters<typeof late>) => {
    if (args[0] === MEMORY_PROVIDER_ID && args[1] === project) completions++;
    late(...args);
  });
  t.after(bus.subscribe(bus.cursor, frame => {
    if (frame.kind === "home_recent" && frame.provider_id === MEMORY_PROVIDER_ID) otherSessionFrames++;
  }, new AbortController().signal));
  t.mock.method(MemoryService.prototype, "list", async function (this: MemoryService, ...args: Parameters<typeof list>) {
    if (args[0].project_id === project && args[1]?.scope === "project" && args[1].states?.includes("active")) {
      reads++; entered.resolve(); await release.promise;
    }
    return list.apply(this, args);
  });
  try {
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project }, b.sessionId));
    await entered.promise;
    await b.waitFor("!!document.querySelector('[data-home-group=start], [data-home-group=since]')?.checkVisibility()", 20_000);
    assert.equal(await b.evaluate("[...document.querySelectorAll('[data-home-recent]')].some(row => row.textContent.includes('项目总结先列结论'))"), false);
    readsAtFirstPaint = reads;
  } finally { release.resolve(); }
  const row = '[data-home-recent]';
  await b.waitFor(`[...document.querySelectorAll('${row}')].some(el => el.textContent.includes('项目总结先列结论'))`, 25_000);
  assert.equal(completions, 1); assert.equal(otherSessionFrames, 0);
  assert.equal(reads, readsAtFirstPaint, "the original answer reaches the visible page without another memory list call");
  await b.click('[data-home-recent*="' + saved.memory.memory_id + '"] [data-home-control]');
  await b.waitFor("Boolean(document.querySelector('[data-work-surface=project-settings] [data-settings-panel=memory]')?.getClientRects().length)", 20_000);
});
