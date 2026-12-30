import assert from "node:assert/strict";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AgentConversationExport } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { codingPage } from "./fixtures/coding-page.js";
import type { CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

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
