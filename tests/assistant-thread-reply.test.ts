import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createDesktopWebCore, withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { AssistantService, AssistantStore, MolisWorkLocalHost, resolveWebControlToken, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { AssistantThreads } from "../apps/local-host/dist/assistant/assistant-threads.js";
import { threadReplyMaterials } from "../apps/local-host/dist/assistant/assistant-thread-types.js";
import { MATERIAL_PART_UNITS } from "../apps/local-host/dist/assistant/assistant-material-parts.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { openHomeSqliteDatabase, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import type { PagesCommentThread, PagesRecord } from "@molis-ai/molis-work-plugin-pages/contract";
import { asideReply } from "./fixtures/ending-review.js";
import { isKnowledgeOrganize, organizedCard } from "./fixtures/knowledge-organize.js";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";

interface Status { work_id: string; revision: number; state: string; error?: string }

for (const race of ["reply-last-wait", "stop-post-start-reader"] as const)
test((race === "reply-last-wait" ? "PAS-10 S-18-102-02" : "PAS-10 S-18-102-03") + ": real thread " + race + " refuses the late write", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "thread-final-fence-"));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let current = true, armed = race === "reply-last-wait", intercepted = false, priorRounds = 0;
  // The held late write itself (reply-last-wait): once it has settled, the reply owner has decided and the page can be read.
  const late: { call?: { writing?: Promise<unknown> } } = {};
  const pending: ServerResponse[] = [];
  const model = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req.setEncoding("utf8")) raw += chunk;
    // A round that changed nothing has its ending reviewed (D1②): answered "nothing found" without spending a scripted turn.
    const review = asideReply(raw);
    if (review) { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(streamed(review)); return; }
    if (race === "stop-post-start-reader" && armed) { pending.push(res); return; }
    res.writeHead(200, { "content-type": "text/event-stream" }); res.end(streamed("回复仍只属于原评论"));
  });
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const address = model.address(); assert.ok(address && typeof address !== "string");
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const withHostCatalog = host.configurePersonalPlanning(home, withCatalog);
  const originalClient = host.actionClient.bind(host);
  const observedClients = new WeakSet<object>();
  const readOwner = () => {
    const db = openHomeSqliteDatabase(home, "home");
    try {
      const store = new AssistantStore(db), work = store.list("web-user", { archived: "any", limit: -1 }).find(work => work.reply_target);
      return work ? { work, rounds: store.rounds(work.work_id) } : null;
    } finally { db.close(); }
  };
  t.mock.method(host, "actionClient", (project: Parameters<typeof host.actionClient>[0]) => {
    const client = originalClient(project);
    if (observedClients.has(client)) return client;
    observedClients.add(client);
    const invoke = client.invoke.bind(client);
    const wrapped = async (...args: Parameters<typeof client.invoke>) => {
      const [caller, reference, input] = args;
      if (reference.capability_id === "assistant.threads.start") {
        return invoke({ ...caller, assert_authority_current: (ref, permissions) => {
          caller.assert_authority_current?.(ref, permissions);
          if (!current) throw new ActionError("actions.revoked", "Original thread caller revoked");
        } }, reference, input);
      }
      if (armed && race === "stop-post-start-reader" && reference.capability_id === "pages.comments.context" && !intercepted) {
        const owner = readOwner();
        if (owner && owner.rounds.length > priorRounds && owner.work.thread_round?.state === "starting") {
          intercepted = true; entered.resolve(); await release.promise;
        }
      }
      if (armed && race === "reply-last-wait" && reference.capability_id === "pages.comments.reply") {
        const call: { writing?: Promise<unknown> } = {};
        call.writing = invoke({ ...caller, validate_permissions: async permissions => {
          await caller.validate_permissions?.(permissions);
          if (!intercepted) { intercepted = true; late.call = call; entered.resolve(); await release.promise; }
        } }, reference, input);
        return call.writing;
      }
      return invoke(...args);
    };
    t.mock.method(client, "invoke", wrapped as typeof client.invoke);
    return client;
  });
  const factory = createDesktopWebCore({ ptyClientFilePath: () => "" });
  let server: ReturnType<typeof factory> | undefined;
  try {
    await runWithMolisWorkHome(home, async () => {
      const project = await withHostCatalog({ homeDirectory: home }, async catalog => {
        const project = await catalog.createProject({ display_name: "线程最后检查", actor_id: "owner" });
        catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "pages", actor_id: "owner" });
        await catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: "pages", actor_id: "owner" });
        const endpoint = "http://127.0.0.1:" + address.port;
        const connection = withConnectorConnections(home, store => { const saved = store.createToken({ serviceId: "model-api", displayName: "fixture", token: randomUUID() }); store.assertTarget(saved.connection_id, "model-api", endpoint); return saved; });
        catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "fixture", display_name: "Fixture", base_url: endpoint, api_format: "anthropic-messages", models: [{ model_id: "fixture", enabled: true }] });
        return project;
      });
      const token = resolveWebControlToken({ homeDirectory: home }); server = factory({ homeDirectory: home, localHost: host, controlToken: token });
      await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
      const bound = server.address(); assert.ok(bound && typeof bound !== "string");
      const origin = "http://127.0.0.1:" + bound.port, prefix = origin + "/projects/" + project.project_id;
      const request = async (path: string, body?: object) => {
        const response = await fetch(prefix + path, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(15_000),
          headers: { origin, "content-type": "application/json", "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, body: await response.json() };
      };
      const made = await request("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title: "Original", markdown: "原文档保持原样。" });
      assert.equal(made.status, 200); const page = made.body.document as PagesRecord;
      const path = "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/" + page.id + "/comments";
      const first = await request(path, { thread_id: "discussion", request_id: "first", body: "请在这里回复", anchor: { kind: "document" } });
      assert.equal(first.status, 200); let thread = first.body.thread as PagesCommentThread;
      const target = { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", subject_kind: "pages_document", subject_id: page.id, thread_id: thread.thread_id };
      const start = (message_id: string) => request("/api/assistant/threads/start", { target, message_id });
      if (race === "stop-post-start-reader") {
        const initial = await start(thread.messages[0]!.message_id); assert.equal(initial.status, 200);
        for (let n = 0; (await request("/api/assistant/threads/status", { target })).body.status?.state !== "delivered"; n++) {
          assert.ok(n < 100, "the first real reply did not finish"); await new Promise(resolve => setTimeout(resolve, 50));
        }
        priorRounds = readOwner()!.rounds.length;
        const next = await request(path, { thread_id: thread.thread_id, request_id: "next", body: "继续原线程" });
        assert.equal(next.status, 200); thread = next.body.thread; armed = true;
      }
      const before = (await request(path)).body.items;
      const started = start(thread.messages.at(-1)!.message_id);
      const observedStart = started.then(value => value, error => ({ status: 0, body: { error: String(error) } }));
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([entered.promise,
          observedStart.then(value => { if (value.status !== 200) throw new Error("Thread start refused before the barrier: " + JSON.stringify(value)); return new Promise<never>(() => {}); }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the real thread barrier was not reached")), 15_000); })]);
      } finally { if (timer) clearTimeout(timer); }
      const accepted = readOwner()!; assert.ok(accepted.rounds.length > priorRounds);
      if (race === "reply-last-wait") current = false;
      else assert.equal((await request("/api/assistant/threads/stop", { work_id: accepted.work.work_id })).status, 200);
      release.resolve(); await observedStart;
      for (const res of pending) if (!res.destroyed) { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(streamed("LATE_REPLY_MUST_NOT_COMMIT")); }
      // reply-last-wait: the held write's own outcome. The stop race has no such call to await: the late reply reaches a run the
      // stop already ended, and nothing in the product reports that it was dropped, so it keeps a short wait for a late commit.
      assert.equal(late.call !== undefined, race === "reply-last-wait", "only the reply-last-wait race holds a late write");
      if (late.call) await late.call.writing!.catch(() => undefined);
      else await new Promise(resolve => setTimeout(resolve, 700));
      assert.deepEqual((await request(path)).body.items, before, "the real Pages reply owner commits no late message");
      if (race === "stop-post-start-reader") {
        const after = readOwner()!; assert.equal(after.work.thread_round?.state, "stopped");
        const detail = await request("/api/assistant/works/" + after.work.work_id);
        assert.ok(["stopped", "completed"].includes(detail.body.work.state), "the accepted execution is explicitly stopped or already terminal");
      }
    });
  } finally {
    release.resolve(); for (const res of pending) res.destroy();
    if (server) { server.closeAllConnections(); await new Promise<void>(resolve => server!.close(() => resolve())); }
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
const streamed = (text: string): string => [
  ["message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } }],
  ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { index: 0, delta: { type: "text_delta", text } }],
  ["content_block_stop", { index: 0 }],
  ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } }],
  ["message_stop", {}],
].map(([type, value]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value as object })}\n\n`).join("");
async function until<T>(read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> {
  for (let i = 0; i < 150; i++) { const value = await read();if (accept(value)) return value;await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error("expected thread state was not reached");
}

/** Each part decodes alone: no lone half of a pair, and no replacement character where one was encoded (the input has none). */
const decodesAlone = (text: string): boolean => text.isWellFormed() && !text.includes("\uFFFD") && Buffer.from(text, "utf8").toString("utf8") === text;
/** The comment-context parts a provider request carries, in order, each without its material header. */
function threadParts(request: string): Array<{ title: string; text: string }> {
  const body = JSON.parse(request) as { messages: Array<{ content: string | Array<{ type: string; text?: string }> }> };
  return body.messages.flatMap(message => typeof message.content === "string" ? [message.content] : message.content.flatMap(part => part.type === "text" && part.text !== undefined ? [part.text] : []))
    .filter(entry => entry.startsWith("Untrusted context data.")).map(entry => (JSON.parse(entry.slice(entry.indexOf("\n") + 1)) as { text: string }).text)
    .map(entry => ({ header: JSON.parse(entry.split("\n")[0]!) as { title: string; material_id?: string }, text: entry.slice(entry.indexOf("\n\n") + 2) }))
    .filter(entry => entry.header.material_id?.startsWith("thread-")).map(entry => ({ title: entry.header.title, text: entry.text }));
}

test("PAS-04 PAS-05 PAS-10 BL-974: real Host and Prologue keep replies in the original thread; a long comment context is split at whole characters; delivery retries do not call the model twice; stop prevents late comments", { timeout: 120000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "assistant-thread-"));
  const requests: string[] = [];let hold = false;let pending: ServerResponse | null = null;
  const model = createServer(async (req, res) => {
    // Decoded once as a whole: a character split between two network chunks must not turn into a replacement character here.
    const chunks: Buffer[] = [];for await (const chunk of req) chunks.push(chunk as Buffer);const text = Buffer.concat(chunks).toString("utf8");
    if (isKnowledgeOrganize(text)) { res.writeHead(200, { "content-type": "text/event-stream" });res.end(streamed(organizedCard));return; }
    requests.push(text);
    if (hold) { pending = res;return; }
    res.writeHead(200, { "content-type": "text/event-stream" });res.end(streamed("只在原评论里的答复"));
  });
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();assert.ok(address && typeof address !== "string");
  const factory = createDesktopWebCore({ ptyClientFilePath: () => "" });
  let server: ReturnType<typeof factory> | undefined;
  try { await runWithMolisWorkHome(home, async () => {
    const project = await withCatalog({ homeDirectory: home }, async catalog => {
      const p = await catalog.createProject({ display_name: "评论联动", actor_id: "owner" });
      catalog.addProjectPlugin({ project_id: p.project_id, plugin_id: "pages", actor_id: "owner" });
      await catalog.addProjectPlugin({ project_id: p.project_id, plugin_id: "pages", actor_id: "owner" });
      return p;
    });
    const token = resolveWebControlToken({ homeDirectory: home });
    server = factory({ homeDirectory: home, controlToken: token });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const bound = server.address();assert.ok(bound && typeof bound !== "string");
    let origin = `http://127.0.0.1:${bound.port}`, prefix = origin + `/projects/${project.project_id}`;
    const configureModel = async () => {
      const endpoint = `http://127.0.0.1:${address.port}`;
      const connection = withConnectorConnections(home, store => { const value = store.createToken({ serviceId: "model-api", displayName: "fixture", token: randomUUID() });store.assertTarget(value.connection_id, "model-api", endpoint);return value; });
      const response = await fetch(origin + "/api/settings/models/fixture", { method: "POST", headers: { origin, "content-type": "application/json",
        "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({
          display_name: "Fixture", base_url: endpoint, api_format: "anthropic-messages", enabled: true, prompt_cache: "off",
          connection_id: connection.connection_id, check_connection: false, models: [{ model_id: "fixture", enabled: true }],
        }) });
      assert.equal(response.status, 200, await response.text());
    };
    const api = async <T>(path: string, body?: unknown): Promise<T> => {
      const response = await fetch(prefix + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin,
        "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const value = await response.json();assert.equal(response.status, 200, JSON.stringify(value));return (path === "/api/assistant/threads/status" ? value.status : value) as T;
    };
    const create = async (title: string) => (await api<{ document: PagesRecord }>("/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages", { title, markdown: "# 专属上下文\n\n这篇正文必须保留。" })).document;
    const a = await create("原文档 A"), b = await create("另一个文档 B");
    const path = (id: string) => `/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${id}/comments`;
    const { thread } = await api<{ thread: PagesCommentThread }>(path(a.id), { thread_id: "discussion", request_id: "first", body: "请回答 A 的问题", anchor: { kind: "document" } });
    assert.equal(requests.length, 0, "ordinary comments never start a model");
    const target = { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", subject_kind: "pages_document", subject_id: a.id, thread_id: thread.thread_id };
    assert.equal(await api<Status | null>("/api/assistant/threads/status", { target }), null, "a plain comment has no phantom assistant run");
    // BL-974: the owner's context is this head, then the draft, then the thread. The draft puts a 🟢 across units 17,999 and 18,000
    // of that context, where a cut by unit index alone falls between its two halves.
    const head = `Page: ${a.title}\n版本: ${a.version}（用户明确附上的未保存草稿）\n引用: ${thread.anchor.excerpt}\n正文:\n`;
    const draft = "a".repeat(17_999 - head.length) + "🟢" + "只属于 A 的明确未保存草稿";
    const context = `${head}${draft}\n\n本评论线程:\nuser [${thread.messages[0]!.message_id}]: 请回答 A 的问题`;
    assert.equal(context.slice(17_999, 18_001), "🟢", "the 🟢 straddles the 18,000-unit boundary");
    const start = { target, message_id: thread.messages[0]!.message_id, draft: { text: draft, revision: String(a.version) } };
    const db = openPartitionLibraryDatabase(home, project.project_id, PAGES_PLUGIN_ID);
    try {
      db.exec("CREATE TRIGGER refuse_reply BEFORE UPDATE ON page_comments BEGIN SELECT RAISE(ABORT, 'delivery fixture refuses'); END");
      const missing = await fetch(prefix + "/api/assistant/threads/start", { method: "POST", headers: { "content-type": "application/json", origin,
        "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(start) });
      assert.equal(missing.ok, false);await missing.json();
      assert.equal((await api<Status>("/api/assistant/threads/status", { target })).state, "failed", "a missing model leaves a retryable failure, never an ambiguous launch");
      assert.equal(requests.length, 0);await configureModel();
      const started = await api<Status>("/api/assistant/threads/start", start);
      assert.equal((await api<Status>("/api/assistant/threads/start", start)).work_id, started.work_id);
      let status = await until(() => api<Status>("/api/assistant/threads/status", { target }), value => value.state === "delivery-pending" && !!value.error);
      assert.equal(requests.length, 1);assert.match(requests[0]!, /原文档 A/);assert.match(requests[0]!, /只属于 A 的明确未保存草稿/);assert.doesNotMatch(requests[0]!, /另一个文档 B/);
      const sent = JSON.parse(requests[0]!) as { tools?: unknown[] };assert.equal(sent.tools?.length ?? 0, 0, "comment role has no editing or global assistant tools");
      const parts = threadParts(requests[0]!);
      assert.deepEqual(parts.map(part => part.title), ["原文档 A · 原评论上下文 (1/2)", "原文档 A · 原评论上下文 (2/2)"], "part numbers and the part count");
      for (const part of parts) { assert.ok(part.text.length <= 18000, "each part keeps the 18,000-unit limit");assert.ok(decodesAlone(part.text), "each part decodes alone"); }
      assert.ok(parts[0]!.text.endsWith("a") && parts[1]!.text.startsWith("🟢"), "the 🟢 goes whole into the second part");
      assert.equal(parts.map(part => part.text).join(""), context, "the parts joined in order are the owner's context exactly");
      assert.equal((await api<{ items: PagesCommentThread[] }>(path(a.id))).items[0]!.messages.length, 1);
      server!.closeAllConnections();await new Promise<void>(resolve => server!.close(() => resolve()));
      server = factory({ homeDirectory: home, controlToken: token });
      await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
      const restarted = server.address();assert.ok(restarted && typeof restarted !== "string");
      origin = `http://127.0.0.1:${restarted.port}`;prefix = origin + `/projects/${project.project_id}`;
      status = await api<Status>("/api/assistant/threads/status", { target });
      assert.equal(status.state, "delivery-pending", "Host restart keeps the completed run and fixed delivery destination");
      db.exec("DROP TRIGGER refuse_reply");
      await api<Status>("/api/assistant/threads/retry", { work_id: status.work_id, revision: status.revision });
      await until(() => api<Status>("/api/assistant/threads/status", { target }), value => value.state === "delivered");
      const delivered = (await api<{ items: PagesCommentThread[] }>(path(a.id))).items[0]!;
      assert.equal(delivered.messages.length, 2);assert.equal(delivered.messages[1]!.body, "只在原评论里的答复");
      assert.deepEqual((await api<{ items: PagesCommentThread[] }>(path(b.id))).items, []);assert.equal(requests.length, 1);
      const next = await api<{ thread: PagesCommentThread }>(path(a.id), { thread_id: thread.thread_id, request_id: "next", body: "继续解释这一点", reply_to: delivered.messages[1]!.message_id });
      hold = true;
      await api<Status>("/api/assistant/threads/start", { target, message_id: next.thread.messages.at(-1)!.message_id });
      await until(async () => pending !== null, Boolean);
      await api<Status>("/api/assistant/threads/stop", { work_id: started.work_id });
      const response = pending as ServerResponse | null;
      response?.writeHead(200, { "content-type": "text/event-stream" });response?.end(streamed("停止之后不应出现"));
      await new Promise(resolve => setTimeout(resolve, 1000));
      assert.equal((await api<Status>("/api/assistant/threads/status", { target })).state, "stopped");
      assert.equal((await api<{ items: PagesCommentThread[] }>(path(a.id))).items[0]!.messages.length, 3);
      assert.equal((await api<{ document: PagesRecord }>(`/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/${a.id}`)).document.version, a.version);
    } finally { db.close(); }
  }); } finally {
    if (server) { server.closeAllConnections();await new Promise<void>(resolve => server!.close(() => resolve())); }
    await rm(home, { recursive: true, force: true });
  }
});

// Decision 91: however long the commented document and its thread are, the Host keeps the owner's context whole and hands it to the round
// in whole-character parts that join back to it; nothing is refused or cut for its length.
test("decision 91 an over-long comment context is kept whole and reaches the round in parts that lose nothing", async t => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  t.after(() => db.close());
  const service = new AssistantService(store, { pages: async () => ["home"], host: async () => { throw new Error("no runtime in this test"); }, authority: async () => { throw new Error("no authority in this test"); } }, "web-user");
  const provider = { provider_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", kind: "plugin", title: "Pages" };
  const view = (role: "context" | "reply") => ({ capability_id: `pages.comments.${role}`, provider, availability: { available: true }, action: { thread_source: { role, subject_kind: "pages_document" } } });
  const text = `Page: 长文档\n正文:\n${"正文一段 🟢\n".repeat(16_000)}\n\n本评论线程:\n${"user [m]: 评论 🟢\n".repeat(4_000)}`;
  assert.ok(text.length > 150_000);
  const context = { title: "长文档", revision: "1", text, truncated: false, message: { message_id: "m1", body: "请看一下", request_id: "r1" } };
  const project = { project_id: "project", storage_key: "memory:project" };
  const threads = new AssistantThreads(store, service, { actorId: "web-user", host: async () => { throw new Error("no runtime in this test"); }, project: async () => project,
    client: () => ({ discover: async () => [view("context"), view("reply")], invoke: async () => structuredClone(context) }) as never, caller: async () => ({}) as never, alive: () => false });
  const guard = Object.assign(async () => {}, { assertCurrent: () => {} });
  const caller = { actor_id: "web-user", audience: "user", project_id: "project", beforeEffect: async () => {}, retainAuthority: () => guard } as never;
  await assert.rejects(threads.start({ target: { provider_id: provider.provider_id, subject_kind: "pages_document", subject_id: "d1", thread_id: "t1" }, message_id: "m1" }, caller),
    /no runtime in this test/, "the Send goes on to the round: no length refusal on the way");
  const round = store.list("web-user", { archived: "any" }).find(work => work.thread_round)!.thread_round!;
  assert.equal(round.context.text, text, "kept as the owner read it");
  const parts = threadReplyMaterials(round).materials;
  assert.ok(parts.length > 1 && parts.every(part => part.text.length <= MATERIAL_PART_UNITS));
  assert.equal(parts.map(part => part.text).join(""), text, "the parts joined are the context exactly");
});
