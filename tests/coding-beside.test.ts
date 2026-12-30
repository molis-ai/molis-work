import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import type { AgentConversationExport } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentRunRef, AgentSavedHistoryRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

type Session = { session_id: string; untitled: boolean; title: string; runtime_session_id: string | null; goal_id: string | null };
type Read = { session: Session; runs: unknown[]; run_count: number; skills: unknown[]; configuration: { model_id: string } | null; budget: unknown; draft: string;
  forked_from?: { session: { session_id: string; title: string } | null; rounds: number }; saved_history: { total: number; offset: number; runs: AgentSavedHistoryRun[] } };

const ASIDE = "asks a question beside a conversation", aside = (request: CodingProviderRequest) => JSON.stringify(request).includes(ASIDE);
const toolsOf = (request: CodingProviderRequest) => (request.tools ?? []).map(tool => tool.name).sort();

/** Coding as its page calls it, over the real Host: only what the model answers is scripted. */
async function coding(t: TestContext, respond: Parameters<typeof codingProductHost>[1]) {
  const f = await codingProductHost(t, respond, { memoryExtractAside: true }), at = `/api/plugins/${builtinPluginUuid("coding")}/sessions`, project = f.project.project_id;
  const ok = async <Output>(path: string, body?: unknown, method?: string): Promise<Output> => {
    const answer = await f.call<Output>(project, at + path, body, "zh", method);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  };
  // As the page sends what the person typed: with the original its protected route attests.
  const start = async (id: string, task: string) => (await ok<{ run: { ref: AgentRunRef } }>(`/${id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: task } })).run.ref;
  return { f, ok, start, refused: (path: string, body?: unknown) => f.call<{ code?: string }>(project, at + path, body, "zh"),
    make: async () => (await ok<{ session: Session }>("", {})).session.session_id, read: (id: string) => ok<Read>(`/${id}?window=20`),
    round: async (id: string, task: string) => f.ended(await start(id, task)) };
}

test("a branch of a conversation keeps what was set for it, shows the rounds it was given, and leaves the conversation as it was", { timeout: 120_000 }, async t => {
  const c = await coding(t, request => cogniaModelResponse(JSON.stringify(request).includes("换成下拉框") ? "换好了。" : "做好了。"));
  const id = await c.make();
  assert.equal((await c.refused(`/${id}/fork`, {})).body.code, "coding.nothing_finished");
  await c.round(id, "第一轮：做场次选择");
  await c.round(id, "第二轮：满员的不能选");
  await c.ok(`/${id}`, { draft: "还没发出去的话", expected_input_revision: (await c.read(id) as Read & { input_revision: number }).input_revision, budget: { tokens: 200_000 },
    configuration: { intent: "execute", provider_id: "fixture", model_id: "fixture-model", workspace_id: c.f.workspaceId } }, "PATCH");
  const first = (await c.ok<{ runs: { ref: AgentRunRef }[] }>(`/${id}/runs?limit=20`)).runs[0]!.ref, before = await c.read(id);

  const branch = (await c.ok<{ session: Session }>(`/${id}/fork`, { run_id: first.run_id })).session;
  assert.deepEqual([branch.untitled, branch.title], [true, ""], "its name is its own, and is not made up in storage");
  const fresh = await c.read(branch.session_id);
  assert.deepEqual([fresh.forked_from?.session?.session_id, fresh.forked_from?.rounds, fresh.run_count], [id, 1, 0]);
  assert.deepEqual(fresh.saved_history.runs.map(run => run.turns.filter(turn => turn.text).map(turn => turn.text)), [["第一轮：做场次选择", "做好了。"]]);
  assert.equal(fresh.configuration?.model_id, "fixture-model");
  assert.deepEqual([fresh.draft, fresh.budget], ["", null], "a draft and a token reminder stay where they were set");

  assert.equal((await c.round(branch.session_id, "换成下拉框")).phase, "completed");
  const sent = JSON.stringify(c.f.requests.at(-1));
  assert.ok(sent.includes("第一轮：做场次选择") && !sent.includes("第二轮：满员的不能选"));
  const grown = await c.read(branch.session_id), after = await c.read(id);
  assert.deepEqual([grown.run_count, grown.saved_history.total], [1, 1]);
  assert.deepEqual([after.run_count, after.draft, after.forked_from], [before.run_count, "还没发出去的话", undefined]);

  // A branch of the branch shows both, each read where it was run.
  const again = (await c.ok<{ session: Session }>(`/${branch.session_id}/fork`, {})).session, both = await c.read(again.session_id);
  assert.deepEqual(both.saved_history.runs.map(run => run.turns[0]!.text), ["第一轮：做场次选择", "换成下拉框"]);
  assert.equal((await c.ok<Read>(`/${again.session_id}/runs?history_before=1&limit=20`)).saved_history.runs.length, 1, "and they are read a page at a time");

  await c.ok(`/${id}`, { archive: true }, "PATCH");
  assert.equal((await c.refused(`/${id}/fork`, {})).body.code, "coding.fork_archived");
  assert.equal((await c.read(branch.session_id)).saved_history.runs.length, 1, "what it was given stays readable");
});

test("S-side-question a question beside a conversation looks through the project's files, changes nothing, asks for no approval and leaves no trace, while the round goes on", { timeout: 120_000 }, async t => {
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const script = [() => codingToolResponse("read", { path: "screenings.ts" }), () => codingToolResponse("read", { path: ".env" }), () => codingToolResponse("read", { path: "../outside.txt" }),
    () => codingToolResponse("write", { path: "written.txt", content: "hi" }), () => codingToolResponse("run-command", { command: "touch", args: ["ran.txt"] }), () => cogniaModelResponse("写死的，夜场 100 人。")];
  const c = await coding(t, async request => {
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

test("S-side-question a folder taken back while a side question looks through it ends the answer before anything more of it is sent", { timeout: 120_000 }, async t => {
  let takeBack: (() => Promise<void>) | undefined;
  const c = await coding(t, async request => {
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

test("S-conversation-export a conversation is exported whole, with every key taken out and nothing in it that runs", { timeout: 120_000 }, async t => {
  const key = "sk-" + "river".repeat(6), c = await coding(t, (_request, turn) => turn === 1 ? codingToolResponse("read", { path: "note.md" })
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
    assert.match(file.text, /遮住了 3 处密钥/u);
  }
  const { text: markdown, filename } = await c.ok<AgentConversationExport>(`/${id}/export?format=markdown`), { text: html } = await c.ok<AgentConversationExport>(`/${id}/export?format=html`);
  assert.match(filename, /^报名页 .*\.md$/u);
  assert.ok(markdown.includes("> 满员的场次别让人选。\n>\n>   短信用这个 key 试：[REDACTED TOKEN]  \n> <img src=x onerror=alert(3)> **照原样**"), "the person's words as they wrote them");
  assert.ok(html.includes("&lt;img src=x onerror=alert(3)&gt; **照原样**"));
  assert.doesNotMatch(html, /<script|<img|javascript:|onerror=(?!alert\(3\)&gt;)/iu);
  assert.match(html, /default-src 'none'/u);
  assert.equal((await c.refused(`/${id}/export?format=pdf`)).status, 400);
});
