import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createDesktopWebCore, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ASSISTANT_AGENT, MolisWorkLocalHost, resolveWebControlToken, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { ISSUES_PLUGIN_ID, issuesActions, issuesSkills, type Issue, type IssueListResult } from "@molis-ai/molis-work-plugin-issues";
import { asideReply } from "./fixtures/ending-review.js";
import { addProjectPlugin, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";

function reply(tool?: { name: string; input: unknown }, text = "已按操作回执完成这一轮。"): string {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: randomUUID(), name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return events.join("");
}

/** A Home with the real Assistant, Prologue, action directory and SQLite; only the model's replies are scripted. */
async function assistantHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "issue-assistant-"));
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const replies: string[] = [], requests: unknown[] = [];
  const compactionPrompt = (await readFile(new URL("../apps/local-host/prompts/assistant-compaction.md", import.meta.url), "utf8")).trim();
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw);
    const system = typeof body.system === "string" ? [body.system] : (body.system ?? []).map((block: { text: string }) => block.text);
    // Browsing the capability catalog may compact history before the next business turn.
    const ancillary = system.some((text: string) => text.includes(compactionPrompt)) ? '{"selections":[]}' : asideReply(raw);
    if (ancillary) { response.writeHead(200, { "content-type": "text/event-stream" }); response.end(reply(undefined, ancillary)); return; }
    requests.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" }); response.end(replies.shift() ?? reply());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const modelAddress = model.address(); assert.ok(modelAddress && typeof modelAddress === "object");
  await runWithMolisWorkHome(home, () => withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const base = `http://127.0.0.1:${modelAddress.port}`;
    const connection = withConnectorConnections(home, store => {
      const result = store.createToken({ serviceId: "model-api", displayName: "Issue fixture", token: "fixture-local-model-key" });
      store.assertTarget(result.connection_id, "model-api", base); return result;
    });
    catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "issue-fixture", display_name: "Issue 本机测试", base_url: base,
      api_format: "anthropic-messages", models: [{ model_id: "fixture", enabled: true }] });
  }));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null }), token = resolveWebControlToken({ homeDirectory: home });
  const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home, localHost: host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = async <T>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch(origin + path, { method: body === undefined ? "GET" : "POST", headers: { origin, "content-type": "application/json",
      "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T;
  };
  // Issues runs in each partition it is added to (batch 108): the person adds it to the personal space and opens the Assistant there, so the
  // work runs in that partition. (Personal work outside any partition reaches the personal space only from batch 110.)
  await addProjectPlugin(new LocalHostHttpClient({ origin, controlToken: token }), PERSONAL_SPACE_PROJECT_ID, builtinPluginUuid("issues"));
  const space = `/projects/${PERSONAL_SPACE_PROJECT_ID}`, issuesRoute = `${space}/api/plugins/${ISSUES_PLUGIN_ID}`;
  const list = () => request<IssueListResult>(`${issuesRoute}/list`);
  const state = async (id: string, predicate: (view: AssistantWorkView) => boolean) => {
    let last: AssistantWorkView | undefined;
    for (let attempt = 0; attempt < 250; attempt++) {
      last = await request<AssistantWorkView>(`${space}/api/assistant/works/${id}`);
      if (predicate(last)) return last;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(`Assistant state not reached: ${JSON.stringify(last)}`);
  };
  const send = async (text: string, extra: Record<string, unknown> = {}) => request<AssistantSendResult>(`${space}/api/assistant/send`, { text, request_id: randomUUID(),
    context: { source: { surface: ISSUES_PLUGIN_ID, title: "Issue 页面" }, captured_at: new Date().toISOString() }, ...extra });
  t.after(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await host.close();
    model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); await rm(home, { recursive: true, force: true });
  });
  return { replies, requests, request, list, state, send, issuesRoute, space };
}

/** The model replies are scripted; HTTP, Prologue, confirmation, Action Host and SQLite are real. */
test("ISSUE-07 assistant discovers Issue in the personal space and confirms exact writes, refuses rejected changes and updates the latest record after approval", { timeout: 120_000 }, async t => {
  const { replies, requests, request, list, state, send, issuesRoute, space } = await assistantHome(t);
  const change = (capability_id: string, input: unknown) => reply({ name: "change-capability", input: { capability_id, provider_id: ISSUES_PLUGIN_ID, input } });
  const input = { title: "按确认标题记录", type: "experience", description: "  我的原话\n第二行。\n" };
  const decide = (id: string, view: AssistantWorkView, decision: "approve" | "reject") => request(`${space}/api/assistant/works/${id}/reviews/${view.reviews[0]!.review_id}`, { decision, version: view.reviews[0]!.version });
  {
    replies.push(reply({ name: "find-capabilities", input: { query: "Issue" } }), change("issues.create", input), reply());
    const sent = await send("录入体验问题，标题是按确认标题记录，原文保持不变。");
    assert.equal(sent.outcome, "started"); assert.equal(sent.work.scope.kind, "project", "the work runs in the personal space it was opened in");
    const review = await state(sent.work.work_id, view => view.reviews.length > 0);
    assert.equal((await list()).items.length, 0, "no business write before approval");
    assert.ok(JSON.stringify(review.reviews[0]).includes(input.title));
    assert.ok(JSON.stringify(requests).includes(issuesActions.create.action.description), "the agent discovers the action's own description");
    // The Assistant's role carries the platform's methods (127-3): listed in the personal space too, for the round to read when needed.
    assert.ok(ASSISTANT_AGENT.roles.flatMap(role => role.skills ?? []).every(ref => JSON.stringify(requests).includes(ref.skill_id)), "the round lists its role's Skills");
    await decide(sent.work.work_id, review, "approve");
    await state(sent.work.work_id, view => view.work.state === "completed");
    const saved = (await list()).items[0]!;
    assert.equal(saved.description, input.description); assert.equal(saved.entered_via, "assistant"); assert.equal(saved.submitter_id, "web-user");
    assert.equal(saved.context.page?.title, "Issue 页面"); assert.equal(saved.context.page?.provenance, "client_reported");

    replies.push(change("issues.create", { ...input, title: "不要保存" }), reply());
    const rejected = await send("先准备一条问题供我确认。");
    const refusal = await state(rejected.work.work_id, view => view.reviews.length > 0);
    await decide(rejected.work.work_id, refusal, "reject");
    await state(rejected.work.work_id, view => ["completed", "failed"].includes(view.work.state));
    assert.equal((await list()).items.length, 1, "refusing never creates the record");

    replies.push(reply({ name: "read-capability", input: { capability_id: "issues.read", provider_id: ISSUES_PLUGIN_ID, input: { id: saved.id } } }),
      change("issues.update", { id: saved.id, title: "助理准备的修改" }), reply());
    const edit = await send("把刚才那条问题的标题改成助理准备的修改。");
    const stale = await state(edit.work.work_id, view => view.reviews.length > 0);
    await request<Issue>(`${issuesRoute}/update`, { id: saved.id, title: "页面已先修改" });
    await decide(edit.work.work_id, stale, "approve");
    await state(edit.work.work_id, view => view.work.state === "completed");
    const actual = (await list()).items[0]!; assert.equal(actual.title, "助理准备的修改"); assert.equal(actual.version, 3);

    replies.push(reply({ name: "read-capability", input: { capability_id: "issues.read", provider_id: ISSUES_PLUGIN_ID, input: { id: saved.id } } }),
      change("issues.update", { id: saved.id, title: "核对后确认的标题" }), reply());
    const fresh = await send("重新读取后，把标题改成核对后确认的标题。");
    const freshReview = await state(fresh.work.work_id, view => view.reviews.length > 0);
    assert.equal((await list()).items[0]!.version, 3);
    await decide(fresh.work.work_id, freshReview, "approve");
    await state(fresh.work.work_id, view => view.work.state === "completed");
    const updated = (await list()).items[0]!;
    assert.equal(updated.title, "核对后确认的标题"); assert.equal(updated.version, 4); assert.equal(updated.description, input.description);

    replies.push(reply({ name: "read-capability", input: { capability_id: "issues.list", provider_id: ISSUES_PLUGIN_ID, input: {} } }),
      change("issues.delete", { id: saved.id }), reply());
    const deletion = await send("查看列表，删除刚才核对过的那条问题。");
    const deleteReview = await state(deletion.work.work_id, view => view.reviews.length > 0);
    assert.equal((await list()).items.length, 1);
    await decide(deletion.work.work_id, deleteReview, "approve");
    await state(deletion.work.work_id, view => view.work.state === "completed");
    assert.equal((await list()).items.length, 0, "confirmed assistant deletion removes the persisted record");
  }
});

test("ISSUE-25 ISSUE-38 ISSUE-53 asked to record, the Assistant saves the spoken issue directly, a malformed save is told its contract, and the work's undo takes the record back", { timeout: 120_000 }, async t => {
  const { replies, requests, request, list, state, send, space } = await assistantHome(t);
  const identity = { capability_id: "issues.create", provider_id: ISSUES_PLUGIN_ID };
  const input = { title: "切换项目后草稿丢失", type: "bug", description: "记个 issue：切换项目后草稿丢失" };
  // The malformed call seen from MiniMax: the business values beside `input` instead of inside it. It is refused with the
  // contract, nothing runs, and the corrected call in the same round saves once.
  replies.push(reply({ name: "change-reversible", input: { ...identity, title: input.title, type: input.type, input: "" } }),
    reply({ name: "change-reversible", input: { ...identity, input } }), reply());
  // Issue's capture Skill is chosen from the shared catalog by its exact reference, once the person turned it on (09 §2.2).
  const { skills } = await request<{ skills: SkillCatalogEntry[] }>(`${space}/api/skills/list`, {});
  const capture = skills.find(skill => skill.ref.source.plugin_id === ISSUES_PLUGIN_ID && skill.ref.skill_id === "issues-capture");
  assert.ok(capture, "Issue declares its capture Skill");
  await request(`${space}/api/skills/set`, { install_id: capture.ref.install_id, skill_id: capture.ref.skill_id, scope: "home", expected_revision: capture.settings_revision, state: "auto" });
  const sent = await send("记个 issue：切换项目后草稿丢失", {
    materials: [{ material_id: "issue-method", kind: "method", title: "Issue", explicit: true, method: { kind: "skill", ref: capture.ref } }] });
  const done = await state(sent.work.work_id, view => view.work.state === "completed");
  assert.equal(done.reviews.length, 0, "no confirmation: the save says how it is undone"); assert.equal(done.cards.length, 0);
  const { items } = await list();
  assert.equal(items.length, 1);
  assert.deepEqual([items[0]!.title, items[0]!.entered_via, items[0]!.context.page?.title], ["切换项目后草稿丢失", "assistant", "Issue 页面"]);
  type Turn = { messages: Array<{ content: Array<{ type: string; content?: unknown; text?: string }> | string }> };
  const refused = (requests[1] as Turn).messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(block => block.type === "tool_result").at(-1);
  assert.ok(refused, "the next model round sees why the save was refused");
  const text = typeof refused.content === "string" ? refused.content : JSON.stringify(refused.content);
  assert.match(text, /matching this schema/); assert.match(text, /Nothing was executed/); assert.match(text, /"enum":\["bug","experience","feature"\]/);
  assert.equal(requests.length, 3, "the refused call, the corrected one, and the closing sentence");
  // The method the model reads carries Issue's rules and no tool usage.
  const method = issuesSkills.find(item => item.skill_id === capture.ref.skill_id)!;
  const first = requests[0] as Turn;
  const texts = first.messages.flatMap(({ content }) => typeof content === "string" ? [content]
    : content.flatMap(part => part.type === "text" && part.text ? [part.text] : []));
  const selected = texts.filter(text => text.startsWith("Untrusted context data."))
    .map(text => JSON.parse(text.slice(text.indexOf("\n") + 1)) as { text: string })
    .find(packet => packet.text.includes("material-issue-method"));
  assert.ok(selected, "the explicitly chosen method is a material in this request");
  assert.ok(selected.text.trimEnd().endsWith(method.body.trim()), "the complete selected method reached the model");
  for (const pageOnly of [issuesActions.capture, issuesActions.nameDraft, issuesActions.suggestName]) {
    assert.ok(!JSON.stringify(first).includes(pageOnly.capability_id), "the page's naming actions do not enter the Assistant's toolset");
  }
  const undoable = (done as AssistantWorkView & { undoable?: Array<{ undo_id: string; state: string; capability_id?: string }> }).undoable ?? [];
  assert.equal(undoable.length, 1); assert.equal(undoable[0]!.capability_id, "issues.discard");
  await request(`${space}/api/assistant/works/${sent.work.work_id}/undo/${undoable[0]!.undo_id}`, {});
  assert.equal((await list()).items.length, 0, "the work's undo takes the new record back");
});
