import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, installHostUiText, pluginPackageText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { OVERVIEW_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent, AGENT_RUNTIME_CAPABILITIES, type AgentDraftTextRequest, type AgentDraftTextResult, type AgentRunView, type AgentRuntimeCapabilityMatrix, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { codingManifest, sessionTitleFor } from "@molis-ai/molis-work-plugin-coding";
import { codingLibrary, codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const titleDraft = (title: string): AgentDraftTextResult => ({ value: { title }, text: "unused original text", truncated: false, usage: null });
const FIRST = "## 修复 `login` 重试\nnpm test 现在是失败的。请找出原因并修复，细节在下面……";

/**
 * A project with one session, started by its round route the way the page, a queued round or a delegation's first round starts it.
 * The model answers the title draft with `reply`; `gate` holds that answer until the test releases it.
 */
async function harness(title: string | null, reply: AgentDraftTextResult, gate: Promise<void> = Promise.resolve()) {
  const root = mkdtempSync(join(tmpdir(), "coding-session-title-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "app", title: title ?? "", untitled: title === null, runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "app", "sdk", new Date().toISOString());
  const runs: AgentRunView[] = [], drafts: AgentDraftTextRequest[] = [], asked = Promise.withResolvers<void>();
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "agent-fixture", title: "Agent", kind: "system" }, definitions: [agent.draftText],
    handlers: [{ ...agent.draftText, handle: async (_caller, input) => {
      drafts.push(structuredClone(input as AgentDraftTextRequest)); asked.resolve(); await gate;
      return reply;
    } }] });
  const host = { store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
      if (definition.capability_id === agent.listRuntimes.capability_id) return [{ runtime_id: "prologue", display_name: "Prologue", provider_version: "fixture",
        capabilities: Object.fromEntries(AGENT_RUNTIME_CAPABILITIES.map(capability => [capability, "supported"])) as AgentRuntimeCapabilityMatrix }] as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: runs.map(item => item.ref) } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return runs.find(item => item.ref.run_id === (args as any[])[1].run_id) as Output;
      if (definition.capability_id === agent.startRun.capability_id) {
        const request = structuredClone((args as any[])[1]) as AgentStartRequest, ref = { session_id: "sdk", run_id: `r${runs.length + 1}` };
        runs.push({ ref, phase: "running", started_at: new Date().toISOString(), frozen: { role_id: "builder", model_id: "m", text_materials: [] },
          turns: [{ turn_id: "u", kind: "user", text: request.task, at: null }], activity: [], command_outputs: [], usage: { tokens: { input: 0, output: 0 } }, awaiting_input: [] } as unknown as AgentRunView);
        return { ref, frozen: {} } as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  };
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host, [agent.draftText])).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, method: string, body?: unknown) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/${CODING}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: result.status, body: await result.json() };
  };
  const send = (task: string) => call("/sessions/app/runs", "POST", { task, intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" });
  const titled = () => drafts.filter(draft => draft.prompt === "coding.session-title");
  /** Waits until the session's title is no longer `from`, or `ms` passes; returns what it is then. */
  const titleAfter = async (from: string, ms = 5_000) => {
    for (const end = Date.now() + ms; Date.now() < end && sessions.get(DEMO_PROJECT_ID, "app").title === from;) await new Promise(resolve => setTimeout(resolve, 20));
    return sessions.get(DEMO_PROJECT_ID, "app").title;
  };
  const close = async () => { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); };
  return { sessions, call, send, titled, titleAfter, asked: asked.promise, close };
}

test("M26: untitled sessions store empty title with untitled=true instead of a Chinese placeholder", async () => {
  const h = await harness(null, titleDraft("unused"));
  try {
    const created = await h.call("/sessions", "POST", {});
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.session.title, "", "no localized placeholder stored in session data");
    assert.equal(created.body.session.untitled, true);
    const saved = h.sessions.get(DEMO_PROJECT_ID, created.body.session.session_id as string);
    assert.deepEqual([saved.title, saved.untitled], ["", true]);
  } finally { await h.close(); }
});

test("a title explicitly matching the Chinese placeholder remains the person's own", async () => {
  const h = await harness("新编码会话", titleDraft("unwanted"));
  try {
    assert.equal((await h.send(FIRST)).status, 200);
    assert.equal(h.sessions.get(DEMO_PROJECT_ID, "app").untitled, false);
    assert.equal(h.titled().length, 0);
  } finally { await h.close(); }
});

test("decision 91: once a round starts, Coding itself names an untitled session from the model's structured answer; the request reaches the model whole", { timeout: 30_000 }, async () => {
  const h = await harness(null, titleDraft("修复登录重试导致的测试失败"));
  try {
    const started = await h.send(FIRST);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    // Nobody asks the page's way: the round's own follower names it, so a queued round or a delegation's first round is named too.
    assert.equal(await h.titleAfter(""), "修复登录重试导致的测试失败", "the title field of the model's answer, whole");
    assert.equal(h.sessions.get(DEMO_PROJECT_ID, "app").untitled, false);
    assert.equal(h.titled().length, 1);
    const output = h.titled()[0]!.output;
    assert.ok(typeof output === "object" && output.name);
    assert.deepEqual(output.schema.required, ["title"]);
    assert.equal(h.titled()[0]!.material, FIRST.trim(), "the person's request reaches the model whole: nothing cut, no Markdown stripped");
    assert.deepEqual(h.titled()[0]!.model_selection, { provider_id: "p", model_id: "m" }, "named by the model the round runs on");
  } finally { await h.close(); }
});

for (const truncated of [false, true]) test(`an invalid title keeps the reply in the round with truncated=${truncated} and leaves the session unnamed`, { timeout: 30_000 }, async () => {
  const text = truncated ? '{"title":"修复登录' : '模型的建议：\n{"title":"修复登录重试"}\n仅供参考。';
  const h = await harness(null, { text, truncated, json_invalid: true, usage: null });
  try {
    assert.equal((await h.send(FIRST)).status, 200);
    await h.asked;
    let round;
    for (const end = Date.now() + 5_000; Date.now() < end;) {
      const read = await h.call("/sessions/app?window=20", "GET");
      assert.equal(read.status, 200);
      round = read.body.runs[0]?.round;
      if (round?.title_draft_reply !== undefined) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(round?.title_draft_reply, text);
    assert.equal(round.title_draft_truncated, truncated);
    assert.equal(round.request, FIRST);
    assert.equal(h.sessions.get(DEMO_PROJECT_ID, "app").title, "");
    assert.equal(h.sessions.get(DEMO_PROJECT_ID, "app").untitled, true);
  } finally { await h.close(); }
});

test("decision 91: a session the person named keeps its name, before the round and while the model writes", { timeout: 30_000 }, async () => {
  const named = await harness("我自己起的名字", titleDraft("不该用到"));
  try {
    assert.equal((await named.send(FIRST)).status, 200);
    assert.equal(await named.titleAfter("我自己起的名字", 300), "我自己起的名字");
    assert.equal(named.titled().length, 0, "no title is drafted for a named session");
  } finally { await named.close(); }

  const gate = Promise.withResolvers<void>();
  const racing = await harness(null, titleDraft("模型起的名字"), gate.promise);
  try {
    assert.equal((await racing.send(FIRST)).status, 200);
    await racing.asked;
    await racing.sessions.rename(noEffect, DEMO_PROJECT_ID, "app", "写的时候改的名字", new Date().toISOString());
    gate.resolve();
    assert.equal(await racing.titleAfter("写的时候改的名字", 300), "写的时候改的名字", "a rename while the model wrote is not overwritten");
  } finally { gate.resolve(); await racing.close(); }
});

test("decision 91: a title has no length of its own: one typed at creation or renaming, and one the model writes, is kept whole", { timeout: 30_000 }, async () => {
  // Well past any field-sized limit, with inner line breaks and spaces that are the person's own.
  const long = (words: string) => Array.from({ length: 120 }, (_, i) => `${words} ${i}`).join("  \n");
  const typed = long("我自己起的很长的名字"), renamed = long("后来改成的名字"), drafted = long("模型起的很长的名字");
  const h = await harness(null, titleDraft(drafted));
  try {
    const created = await h.call("/sessions", "POST", { title: `  ${typed}\n` });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.session.session_id as string;
    assert.equal(h.sessions.get(DEMO_PROJECT_ID, id).title, typed, "created: stored whole, only its ends trimmed");
    const patched = await h.call(`/sessions/${id}`, "PATCH", { title: renamed });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(h.sessions.get(DEMO_PROJECT_ID, id).title, renamed, "renamed: stored whole");
    assert.equal((await h.send(FIRST)).status, 200);
    assert.equal(await h.titleAfter(""), drafted, "the model's title is taken whole too");
  } finally { await h.close(); }
});

test("M26 follow-up: overview rows localize untitled sessions without leaking session_id, and stay safe outside a UI text context", async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-overview-title-"));
  const lib = codingLibrary(root, DEMO_PROJECT_ID);
  const readOverviewTitle = (sessionId: string): string | null => {
    const db = new DatabaseSync(lib.path, { readOnly: true });
    try {
      const row = db.prepare(`SELECT title FROM ${OVERVIEW_TABLE} WHERE kind = 'background_task' AND row_id = ?`).get(sessionId) as { title?: string } | undefined;
      return row?.title ?? null;
    } finally { db.close(); }
  };
  try {
    const at = new Date().toISOString();
    // Outside any UI text context, creating/activating an untitled session must not throw ui.text_no_context.
    await lib.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "sess-no-ctx", title: "", untitled: true, runtime_id: "prologue", at });
    await lib.sessions.setState(noEffect, DEMO_PROJECT_ID, "sess-no-ctx", "running", at);
    assert.equal(readOverviewTitle("sess-no-ctx"), "sess-no-ctx");

    // Inside a Host UI text locale scope, untitled sessions project their localized label (and delegated mark) instead of raw session_id.
    installHostUiText();
    const words = pluginPackageText(codingManifest);
    assert.ok(words);
    await lib.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "sess-zh", title: "", untitled: true, delegated: true, runtime_id: "prologue", at });
    await runWithLocale("zh", () => runWithRegisteredText(words, () => lib.sessions.setState(noEffect, DEMO_PROJECT_ID, "sess-zh", "running", at)));
    const expectedZh = runWithLocale("zh", () => runWithRegisteredText(words, () => sessionTitleFor({ title: "", untitled: true, delegated: true })));
    assert.equal(readOverviewTitle("sess-zh"), expectedZh);
    assert.notEqual(readOverviewTitle("sess-zh"), "sess-zh");

    await lib.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "sess-en", title: "", untitled: true, runtime_id: "prologue", at });
    await runWithLocale("en", () => runWithRegisteredText(words, () => lib.sessions.setState(noEffect, DEMO_PROJECT_ID, "sess-en", "running", at)));
    const expectedEn = runWithLocale("en", () => runWithRegisteredText(words, () => sessionTitleFor({ title: "", untitled: true })));
    assert.equal(readOverviewTitle("sess-en"), expectedEn);
    assert.notEqual(expectedEn, expectedZh, "untitled label adapts to active locale");
  } finally {
    lib.close();
    rmSync(root, { recursive: true, force: true });
  }
});
