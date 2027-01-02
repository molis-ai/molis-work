import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentConversationActions as conversation, type AgentConversationExport } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService, LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { codingPage } from "./fixtures/coding-page.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";

const aside = (request: CodingProviderRequest) => JSON.stringify(request).includes("asks a question beside a conversation");
const toolsOf = (request: CodingProviderRequest) => (request.tools ?? []).map(tool => tool.name).sort();

test("S-side-question a question beside a conversation looks through the project's files, changes nothing, asks for no approval and leaves no trace, while the round goes on", { timeout: 120_000 }, async t => {
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const script = [() => codingToolResponse("read", { path: "screenings.ts" }), () => codingToolResponse("read", { path: ".env" }), () => codingToolResponse("read", { path: "../outside.txt" }),
    () => codingToolResponse("write", { path: "written.txt", content: "hi" }), () => codingToolResponse("run-command", { command: "touch", args: ["ran.txt"] }), () => cogniaModelResponse("写死的，夜场 100 人。")];
  const c = await codingPage(t, async request => {
    if (aside(request)) return script.shift()!();
    if (!JSON.stringify(request).includes("做候补名单")) return cogniaModelResponse("好的。");
    reached.resolve(); await release.promise; return cogniaModelResponse("候补名单做好了。");
  });
  await writeFile(join(c.f.directory, "screenings.ts"), "export const night = 100;\n");
  await writeFile(join(c.f.directory, ".env"), "TOKEN=SECRETVALUE\n");
  await writeFile(join(c.f.home, "outside.txt"), "OUTSIDEVALUE\n");
  const id = await c.make(), main = await c.start(id, "做候补名单");
  await reached.promise;
  const answer = await c.ok<{ answer: string; kept: string }>(`/${id}/ask`, { question: "名额是写死的吗？", earlier: [{ question: "在做什么？", answer: "候补名单。" }] });
  assert.deepEqual(answer, { answer: "写死的，夜场 100 人。", kept: "complete" });
  const asked = c.f.requests.filter(aside), all = JSON.stringify(asked);
  assert.deepEqual(toolsOf(asked[0]!), ["list", "read", "search"], "it is given nothing that writes, runs or asks");
  for (const given of ["名额是写死的吗？", "做候补名单", "候补名单。"]) assert.ok(JSON.stringify(asked[0]).includes(given), given);
  assert.ok(JSON.stringify(asked[1]).includes("night = 100"), "it read the file");
  assert.ok(!all.includes("SECRETVALUE") && !all.includes("OUTSIDEVALUE"), "neither a key file nor one outside the folder");
  for (const name of ["written.txt", "ran.txt"]) await assert.rejects(access(join(c.f.directory, name)), { code: "ENOENT" });
  assert.equal((await c.read(id)).session.runtime_session_id !== null, true);
  release.resolve();
  const done = await c.f.ended(main);
  assert.equal(done.phase, "completed");
  assert.ok(!JSON.stringify(done).includes("名额是写死的吗"), "the round knows nothing of it");
  await c.f.restart();
  const kept = await c.read(id), listed = await c.ok<{ items: unknown[] }>("?archived=false");
  assert.deepEqual([kept.run_count, listed.items.length], [1, 1], "nor does anything after a restart");
});

test("115-5 a side question follows the selected folder of an idle branch, including before its first turn", { timeout: 120_000 }, async t => {
  const busy = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  t.after(() => finish.resolve());
  let reading = false;
  const c = await codingPage(t, async request => {
    if (aside(request)) {
      if (!toolsOf(request).length) return cogniaModelResponse("这次没有文件。");
      reading = !reading;
      if (reading) return codingToolResponse("read", { path: "screenings.ts" });
    } else if (JSON.stringify(request).includes("保持运行")) { busy.resolve(); await finish.promise; }
    return cogniaModelResponse("好的。");
  });
  const id = await c.make(), { directory, workspaceId, project: { project_id: project } } = c.f;
  await writeFile(join(directory, "screenings.ts"), "const source = 1357;");
  const git = promisify(execFile);
  for (const args of [["init", "-b", "main"], ["config", "user.name", "Fixture"], ["config", "user.email", "fixture@example.invalid"], ["add", "."], ["commit", "-m", "base"]]) await git("git", args, { cwd: directory });
  await c.round(id, "查看场次");
  const branch = (await c.ok<{ session: { session_id: string } }>(`/${id}/fork`, {})).session.session_id;
  const endpoint = `/api/plugins/${CODING_PLUGIN_ID}/workspaces/${workspaceId}/worktrees`;
  const prepared = await c.f.call<{ review_id: string }>(project, endpoint, { operation_id: randomUUID() });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  const { review_id } = prepared.body;
  const list = await c.f.call<{ reviews: { request: { review_id: string; reference: { version: string } } }[] }>(project, "/api/agent/reviews?workspace_id=" + workspaceId);
  const version = list.body.reviews.find(item => item.request.review_id === review_id)!.request.reference.version;
  assert.equal((await c.f.call(project, "/api/agent/reviews/decide", { review_id, version, decision: "approve" })).status, 200);
  const tree = (await c.f.call<{ worktrees: { worktree_id: string; canonical_path: string }[] }>(project, endpoint)).body.worktrees[0]!;
  await writeFile(join(tree.canonical_path, "screenings.ts"), "const source = 2468;");
  const choose = (worktree_id?: string) => c.ok(`/${branch}`, { configuration: { workspace_id: workspaceId,
    ...(worktree_id ? { worktree: { worktree_id, canonical_path: directory } } : {}), provider_id: "fixture", model_id: "fixture-model", intent: "execute" } }, "PATCH");
  const ask = async (number: number) => {
    await c.ok(`/${branch}/ask`, { question: "场次数量？" });
    const response = JSON.stringify(c.f.requests.filter(aside).at(-1));
    assert.ok(response.includes(`source = ${number}`), "read the selected copy");
  };
  await choose(tree.worktree_id); // The stored display path deliberately points at the wrong copy.
  await ask(2468);
  await choose();
  await ask(1357);
  const { run } = await c.ok<{ run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }>(`/${branch}/runs`,
    { task: "保持运行", intent: "execute", workspace_id: workspaceId, worktree_id: tree.worktree_id, provider_id: "fixture", model_id: "fixture-model" });
  await busy.promise;
  await ask(2468);
  finish.resolve();
  assert.equal((await c.f.ended(run.ref)).phase, "completed");
  await choose(tree.worktree_id);
  await ask(2468);
  await choose();
  await ask(1357);
  // Only the last round's settlement is simulated. The question still reads the actual file.
  const adapter = ensureSystemAgentService(c.f.host, c.f.home).agentHost.adapter("prologue"), read = adapter.readSession.bind(adapter);
  let ended = false;
  const pending = t.mock.method(adapter, "readSession", async (...args: Parameters<typeof read>) => {
    const view = await read(...args), last = view.latest_run;
    if (last?.ref.run_id !== run.ref.run_id) return view;
    return { ...view, latest_run: { ...last, phase: "reconcile-required" as const, ended_at: ended ? last.ended_at : null } };
  });
  try {
    await ask(2468);
    ended = true;
    await ask(1357);
  } finally { pending.mock.restore(); }
  await choose("missing");
  await c.ok(`/${branch}/ask`, { question: "场次数量？" });
  assert.deepEqual(toolsOf(c.f.requests.filter(aside).at(-1)!), [], "a missing selection never opens the previous folder");
});

test("S-side-question a folder taken back while a side question looks through it ends the answer before anything more of it is sent", { timeout: 120_000 }, async t => {
  let takeBack: (() => Promise<void>) | undefined;
  const c = await codingPage(t, async request => {
    if (!aside(request) || !takeBack) return cogniaModelResponse("好的。");
    await takeBack(); takeBack = undefined;
    return codingToolResponse("read", { path: "screenings.ts" });
  });
  await writeFile(join(c.f.directory, "screenings.ts"), "export const night = 100;\n");
  const id = await c.make();
  await c.round(id, "看看场次");
  type Directories = { directories: { workspace_id: string; canonical_path: string; default: boolean }[]; revision: string };
  takeBack = async () => {
    const project = c.f.project.project_id, read = (await c.f.call<Directories>(project, "/api/project-settings/directories")).body;
    const other = join(c.f.home, "elsewhere");
    await mkdir(other);
    const set = await c.f.call<Directories>(project, "/api/project-settings/directories", { change: "set_default", input: { workspace_path: other, expected_revision: read.revision } });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const gone = await c.f.call(project, "/api/project-settings/directories", { change: "remove", input: { workspace_id: c.f.workspaceId, expected_revision: set.body.revision } });
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
  };
  const answer = await c.refused(`/${id}/ask`, { question: "名额是写死的吗？" });
  assert.notEqual(answer.status, 200);
  assert.ok(!JSON.stringify(c.f.requests.filter(aside)).includes("night = 100"));
  assert.equal((await c.ok<{ answer: string }>(`/${id}/ask`, { question: "名额是写死的吗？" })).answer, "好的。", "asked again, it is answered from the conversation alone");
  assert.deepEqual(toolsOf(c.f.requests.filter(aside).at(-1)!), []);
});

test("S-side-question a plugin that may not read the project's files now, or whose call goes without them, is answered from the conversation alone", { timeout: 120_000 }, async t => {
  let takeBack: (() => Promise<void>) | undefined;
  const f = await codingProductHost(t, async request => {
    if (!aside(request) || !takeBack) return cogniaModelResponse("好的。");
    await takeBack(); takeBack = undefined;
    return codingToolResponse("read", { path: "screenings.ts" });
  }, { memoryExtractAside: true });
  await writeFile(join(f.directory, "screenings.ts"), "export const night = 100;\n");
  const store = new LocalProjectDatabase(join(f.home, "beside-plugins.db")), reference = { project_id: f.project.project_id, storage_key: f.project.database_path };
  t.after(() => store.close());
  const plugin = withReaderRole(callerPlugin("beside", { "agent:run": true, "model:invoke": true }));
  await startPlugin(f.host, reference, store, plugin);
  const actions = plugin.actions(reference.project_id), session = await actions.invoke(agent.createSession, ["prologue", { title: "场次", role_id: "reader" }]);
  const { ref } = await actions.invoke(agent.startRun, ["prologue", { session, role_id: "reader", task: "看看场次", directory: { canonical_path: f.directory, realpath_verified: true } }]);
  await until(async () => (await actions.invoke(agent.readRun, [session, ref])).phase === "completed" || undefined);
  const ask = () => actions.invoke(conversation.ask, { session, question: "名额是写死的吗？" }), given = () => toolsOf(f.requests.filter(aside).at(-1)!);
  const files = (on: boolean) => setServiceSwitch(f.host.permissions!.service, plugin.id, reference.project_id, WORKSPACE_READ_PERMISSION, on);
  await ask();
  assert.deepEqual(given(), ["list", "read", "search"]);
  // Asked inside a call that was told to leave the project's files alone.
  const { install_id, installation_generation } = plugin.context(reference.project_id), definition = { ...conversation.ask, capability_id: "fixture.beside.ask", operation: "command" as const };
  const inside = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin.id }, reads_without: [WORKSPACE_READ_PERMISSION], permissions: [], beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  await runInPluginAction({ install_id, installation_generation, definition, caller: inside }, ask);
  assert.deepEqual(given(), [], "the call goes without the files");
  await files(false);
  await ask();
  assert.deepEqual(given(), [], "the plugin no longer holds them, though its round once worked in the folder");
  await files(true);
  takeBack = () => files(false);
  await assert.rejects(ask(), { code: "actions.forbidden" });
  assert.ok(!JSON.stringify(f.requests.filter(aside)).includes("night = 100"), "taken back while it looked, nothing it read is sent");
});

test("S-conversation-export a conversation is exported whole, with every key taken out and nothing in it that runs", { timeout: 120_000 }, async t => {
  const key = "sk-" + "river".repeat(6), c = await codingPage(t, (_request, turn) => turn === 1 ? codingToolResponse("read", { path: "note.md" })
    : cogniaModelResponse(`做好了，key 是 ${key}。\n\n<script>alert(1)</script>\n\n[点这里](javascript:alert(2)) ![图](https://example.com/a.png)`));
  await writeFile(join(c.f.directory, "note.md"), "RAWOUTPUT\n");
  const id = await c.make(), said = `满员的场次别让人选。\n\n  短信用这个 key 试：${key}  \n<img src=x onerror=alert(3)> **照原样**`;
  await c.refused(`/${id}/export?format=markdown`).then(answer => assert.equal(answer.body.code, "coding.nothing_finished"));
  await c.round(id, said);
  await c.ok(`/${id}`, { title: `报名页 ${key}` }, "PATCH");
  for (const format of ["markdown", "html"] as const) {
    const file = await c.ok<AgentConversationExport>(`/${id}/export?format=${format}`);
    assert.ok(!JSON.stringify(file).includes(key), format);
    assert.ok(!file.text.includes("RAWOUTPUT"), "what a step read is not in it");
    assert.equal(file.hidden, 3, "the title's, the person's and the answer's");
    assert.match(file.text, /note\.md/u);
    assert.match(file.text, /已隐藏 3 处密钥/u);
  }
  const { text: markdown, filename } = await c.ok<AgentConversationExport>(`/${id}/export?format=markdown`), { text: html } = await c.ok<AgentConversationExport>(`/${id}/export?format=html`);
  assert.match(filename, /^报名页 .*\.md$/u);
  assert.ok(markdown.includes("> 满员的场次别让人选。\n>\n>   短信用这个 key 试：[REDACTED TOKEN]  \n> <img src=x onerror=alert(3)> **照原样**"), "the person's words as they wrote them");
  assert.ok(html.includes("&lt;img src=x onerror=alert(3)&gt; **照原样**"));
  assert.doesNotMatch(html, /<script|<img|javascript:|onerror=(?!alert\(3\)&gt;)/iu);
  assert.match(html, /default-src 'none'/u);
  assert.equal((await c.refused(`/${id}/export?format=pdf`)).status, 400);
});
