import assert from "node:assert/strict";
import test from "node:test";
import type { PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_DATABASE, CodingSessionStore, DEFAULT_SESSION_TITLE } from "@molis-ai/molis-work-plugin-coding";
import { codingFixtureRoutes as codingRoutes } from "./fixtures/coding-surface.js";
import { noEffect } from "./fixtures/coding-sessions.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

const FIRST = "## 修复 `login` 重试\nnpm test 现在是失败的。请找出原因并修复，细节在下面……";

async function harness(title: string, drafted: string) {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const sessions = new CodingSessionStore(db), at = "2026-12-09T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "app", title, runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "app", "sdk", at);
  const drafts: Array<{ prompt: string; material: string }> = [];
  const host = async (definition: { capability_id: string }, input: unknown) => {
    if (definition.capability_id === agent.readSession.capability_id) return { runs: [{ session_id: "sdk", run_id: "first" }] };
    if (definition.capability_id === agent.readRun.capability_id) return { ref: { session_id: "sdk", run_id: "first" }, turns: [{ turn_id: "u", kind: "user", text: FIRST, at: null }] };
    if (definition.capability_id === agent.draftText.capability_id) { drafts.push(input as { prompt: string; material: string }); return { text: drafted, usage: null }; }
    throw new Error("unexpected capability " + definition.capability_id);
  };
  const context = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    services: { storage: { get: () => null, set: () => {}, delete: () => true },
      actions: { invoke: async (definition: { capability_id: string }, input: unknown, control?: { beforeEffect(): Promise<void> }) => { await control?.beforeEffect(); return host(definition, Array.isArray(input) ? input[1] ?? input : input); } } } } as unknown as PluginStartContext;
  const route = codingRoutes(context, sessions).find(item => item.route_id === "coding.session-title")!;
  const call = async () => (await route.handle({ params: { sessionId: "app" }, body: {} } as unknown as PluginRouteRequest)).body as { session: { title: string } };
  return { db, sessions, drafts, call };
}

test("decision 90: an untitled session is named by the model from its first request, which is handed over whole", async () => {
  const { db, sessions, drafts, call } = await harness(DEFAULT_SESSION_TITLE, "修复登录重试导致的测试失败\n（多余的一行）");
  try {
    const named = await call();
    assert.equal(named.session.title, "修复登录重试导致的测试失败", "the model's title, one line");
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]!.material, FIRST.trim(), "the person's request reaches the model whole: nothing cut, no Markdown stripped");
    assert.equal(sessions.get("board", "app").title, "修复登录重试导致的测试失败");
  } finally { db.close(); }
});

test("decision 90: a session the person already named keeps its name and no title is drafted", async () => {
  const { db, drafts, call } = await harness("我自己起的名字", "不该用到");
  try {
    assert.equal((await call()).session.title, "我自己起的名字");
    assert.equal(drafts.length, 0);
  } finally { db.close(); }
});
