import { fakeAgentHostActions, fakeGoalDirectory, pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DEMO_PROJECT_ID,
  LocalProjectDatabase,
  releaseProjectPlugins,
  seedDemoBoard,
  openProjectVersionStores,
} from "@molis-ai/molis-work-app-local-host/testing";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { CODING_OPENED, CODING_UNAVAILABLE, codingView } from "./fixtures/coding-view.js";

/**
 * 运行中的 Coding 插件读取本人的目录，页面模块在浏览器里绘制首屏。
 */

const escapeHtml = (value: unknown) => String(value)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function project(directory: string) {
  const file = join(directory, "board.db");
  seedDemoBoard(file);
  return new LocalProjectDatabase(file);
}

/** `titles` is what Goals' public directory answers (`goals.list`), the one place a Goal title is read from (PG-091). */
/**
 * `home` is the Home the project sits in: Coding runs as its own instance in the partition, over its own library there. No catalog is
 * bound here, so the ports enable every shipped plugin, as a test's disposable Host does.
 */
function ports(store: LocalProjectDatabase, home: string, titles: Readonly<Record<string, string>> = {}) {
  return {
    store, homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const,
    ...openProjectVersionStores(store),
    projectId: DEMO_PROJECT_ID, actions: fakeGoalDirectory(pluginActions(store, DEMO_PROJECT_ID), () => titles),
    actorId: "web-user",
    escapeHtml,
    translate: (value: string) => value,
  };
}

// RAC-634-MIG-03: the original surface, input-port and companion-stage suites keep their behavior assertions with the read-only directory fixture.
test("W5-01-CODING-20 面板来自运行中的插件，会话来自它自己的库；Goal 标题经 Goals 的公开读动作读到", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-surface-"));
  try {
    const store = project(directory);
    await codingSessions(directory, DEMO_PROJECT_ID).create(noEffect, {
      project_id: DEMO_PROJECT_ID,
      session_id: "s1",
      title: "修好 runtime 连接提示",
      runtime_id: "claude-code",
      goal_id: "g1",
      at: "2026-09-19T14:00:00Z",
    });

    // The route reads titles through Goals' action and no Agent action, so no fake agent Host is registered.
    const host = ports(store, directory, { g1: "让首次使用不再卡住" });
    const panel = await codingView(host);
    assert.doesNotMatch(panel, CODING_UNAVAILABLE, "插件跑起来了就该给出面板");
    assert.match(panel, CODING_OPENED, "面板是 Coding 自己的页");
    assert.match(panel, /data-coding-home/);
    assert.match(panel, /修好 runtime 连接提示/);
    // 第一次读取目录时还没有 Goal 标题，先显示 Goal 的 id。
    assert.doesNotMatch(panel, /让首次使用不再卡住/);
    assert.match(panel, /g1/);

    // 页面一打开就读 Coding 的路由；路由经 Goals 的公开读动作读标题并记下，之后目录画的就是标题。
    const { handleProjectPluginHttp } = await import("@molis-ai/molis-work-app-local-host/testing");
    const server = createServer((request, response) => {
      void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host).catch(error => { response.writeHead(500); response.end(String(error)); });
    });
    try {
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const address = server.address(); assert.ok(address && typeof address === "object");
      const read = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/search/entries`);
      const answer = await read.text();
      assert.equal(read.status, 200, answer);
      assert.match(answer, /Linked goal: 让首次使用不再卡住/);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
    // Goal 标题是读时从 Goals 取的，不是存在 Coding 自己表里的会话字段
    assert.match(await codingView(host), /让首次使用不再卡住/);

    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("会话标题里的标记不会原样进页面", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-surface-"));
  try {
    const store = project(directory);
    await codingSessions(directory, DEMO_PROJECT_ID).create(noEffect, {
      project_id: DEMO_PROJECT_ID,
      session_id: "s1",
      title: '<img src=x onerror="alert(1)">',
      runtime_id: "claude-code",
      at: "2026-09-19T14:00:00Z",
    });

    const panel = await codingView(ports(store, directory));
    assert.equal(panel.includes("<img src=x"), false);
    assert.match(panel, /&lt;img src=x/);

    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("没有对话时首屏照样是 Coding 自己的页；怎么开始由页面读到文件夹后说", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coding-surface-"));
  try {
    const store = project(directory);
    assert.match(await codingView(ports(store, directory)), CODING_OPENED);
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("recovery receipt lists cross the formal HTTP surface without being rendered as conversation turns", async () => {
  const { handleProjectPluginHttp } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { agentHostCapabilities } = await import("@molis-ai/molis-work-contracts/services/agent-host");
  const directory = mkdtempSync(join(tmpdir(), "coding-recovery-http-"));
  const store = project(directory), sessions = codingSessions(directory, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: "中断", runtime_id: "prologue", at: "2026-09-20T00:00:00Z" });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "app", "sdk", "2026-09-20T00:00:00Z");
  const report = { session_id: "sdk", blockers: [], runs: [{ run_id: "run", version: 1, live: false, waiting: 0,
    can_close: true, blockers: [], operations: [{ effect_id: "effect", kind: "edit", summary: "cart.mjs", outcome: "not-dispatched" }] }] };
  const agentHost = {
    async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === agentHostCapabilities.checkSteps.capability_id) {
        assert.deepEqual(args, [{ runtime_id: "prologue", session_id: "sdk" }, "run"]);
        return [{ call_id: "w1", outcome: "not-dispatched" }] as Output;
      }
      assert.equal(definition.capability_id, agentHostCapabilities.inspectRecovery.capability_id);
      assert.deepEqual(args, [{ runtime_id: "prologue", session_id: "sdk" }]);
      return structuredClone(report) as Output;
    },
  };
  const host = ports(store, directory);
  fakeAgentHostActions(host.actions, (definition, input) => agentHost.invoke(definition, input));
  const server = createServer((request, response) => {
    void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host).catch(error => {
      response.writeHead(500); response.end(String(error));
    });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/recovery`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), report);
    // 134-5: what became of a round's own steps, asked of the round's session alone.
    const outcomes = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/runs/run/outcomes`);
    assert.equal(outcomes.status, 200);
    assert.deepEqual(await outcomes.json(), { steps: [{ call_id: "w1", outcome: "not-dispatched" }] });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(directory, { recursive: true, force: true });
  }
});
