import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { personalSpace } from "./fixtures/assistant-partition.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// Stage 3b-2a of specs/ai-input-receipts (§4.6, D34): from the Assistant, a supplement its round has not put in the context
// is taken back, and a correction names the input it corrects; one sent after the round ended waits in the session. The
// runtime's ledger is the only owner of these facts, so this runs the Assistant against the real Prologue runtime.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { homeSqlitePath, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

function reply(text: string): Response {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}
const until = async <T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> => {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`not reached: ${what}`);
};
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

test("RCPT-323: the Assistant takes back a supplement its round has not read, and a correction names what it corrects, in the round or waiting for the next", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-correct-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const bodies: string[] = [], held = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>();
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init?: { body?: string | Uint8Array }) => {
    const request = bodies.push(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array));
    if (request === 1) { asked.resolve(); await held.promise; }
    return reply("好的。");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-correct-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const service = new AssistantService(new AssistantStore(new DatabaseSync(":memory:")), { personalSpace, host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), timeZone: "Asia/Shanghai" }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });

  const started = await service.send({ text: "帮我整理这周的周报", request_id: "request-1", scope: PERSONAL_SPACE_PROJECT_ID }, {});
  const workId = started.work.work_id, runId = started.run_id!;
  await asked.promise;
  assert.equal((await service.read(workId)).queued_inputs, undefined, "RCPT-336 while its round is live, the work's queue is not read");
  const steerOf = async (text: string) => (await service.read(workId)).rounds.flatMap(round => round.turns).find(turn => turn.text === text)?.steer;
  assert.equal((await service.send({ work_id: workId, text: "不要写具体数字", request_id: "request-2" }, {})).outcome, "steered");
  assert.equal((await service.send({ work_id: workId, text: "顺便列出风险", request_id: "request-3" }, {})).outcome, "steered");
  const dropped = await until(() => steerOf("不要写具体数字"), "the first supplement's receipt"), kept = await until(() => steerOf("顺便列出风险"), "the second");

  await service.control(workId, { kind: "withdraw", run_id: runId, input_id: dropped.id });
  assert.equal((await steerOf("不要写具体数字"))?.state, "withdrawn", "RCPT-323 the round gave it back");
  await assert.rejects(service.control(workId, { kind: "withdraw", run_id: "another-round", input_id: kept.id }), code("assistant.scope"), "RCPT-323 a round of another work is not reachable");
  await assert.rejects(service.control(workId, { kind: "withdraw", run_id: runId, input_id: "" }), code("assistant.invalid"));
  assert.equal((await service.send({ work_id: workId, text: "风险只写前三条", request_id: "request-4", about: kept.id }, {})).outcome, "steered");
  assert.equal((await until(() => steerOf("风险只写前三条"), "the correction's receipt")).about, kept.id, "RCPT-323 the correction's receipt names what it corrects");

  held.resolve();
  await until(async () => (await service.read(workId)).work.state === "completed", "the round's end");
  assert.ok(bodies[0]!.includes("帮我整理这周的周报"), "the kept bodies are the requests as sent");
  assert.ok(bodies.every(body => !body.includes("不要写具体数字")), "RCPT-323 what was taken back never reached the model");
  await assert.rejects(service.control(workId, { kind: "withdraw", run_id: runId, input_id: kept.id }), code("agent.input_applied"), "RCPT-323 one the model read cannot be taken back");

  // A correction is typed in the receipt, never in the main composer.
  const mainDraft = service.saveDraft(workId, "这句还没写完");
  const late = await service.send({ work_id: workId, text: "风险改成只写一条", request_id: "request-5", about: kept.id }, {});
  assert.equal(late.work.draft, mainDraft.draft);
  assert.equal(service.reads.workRecord(workId)?.draft_revision, mainDraft.draft_revision);
  assert.equal(late.outcome, "queued", "RCPT-323 a correction after the round ended waits for the next round");
  const session = { runtime_id: adapter.descriptor.runtime_id, session_id: service.reads.workRecord(workId)!.session_id! };
  assert.equal((await service.read(workId)).rounds.length, 1, "RCPT-323 no round starts on its own");
  const waiting = await adapter.readSession(session);
  assert.deepEqual(waiting.queued_inputs?.map(input => [input.text, input.about]), [["风险改成只写一条", kept.id]], "RCPT-323 it waits with the input it is about");
  assert.deepEqual((await service.read(workId)).queued_inputs?.map(input => [input.input_id, input.text, input.about]),
    [[waiting.queued_inputs![0]!.input_id, "风险改成只写一条", kept.id]], "RCPT-336 the work's view carries what waits, as the runtime read it");
  // Losing the original page between checking the queued item and effect
  // must leave the user's words with the original session.
  const expired = new Error("Original page closed");
  let current = true;
  await assert.rejects(service.control(workId, { kind: "withdraw", run_id: runId, input_id: waiting.queued_inputs![0]!.input_id }, {
    async beforeEffect() { current = false; },
    assertCurrent() { if (!current) throw expired; },
  }), error => error === expired);
  assert.deepEqual((await adapter.readSession(session)).queued_inputs, waiting.queued_inputs);
  await service.control(workId, { kind: "withdraw", run_id: runId, input_id: waiting.queued_inputs![0]!.input_id });
  assert.deepEqual((await adapter.readSession(session)).queued_inputs, [], "RCPT-323 and it can be taken back from there");
  assert.deepEqual((await service.read(workId)).queued_inputs, [], "RCPT-336 read, and nothing waits");
});

test("Assistant HTTP routes mark page-written rounds and stale-card redos as page's, keep person words unmarked, and refuse any other written_by mark", { timeout: 90_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => {
    if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = prior;
    resetSecretStoreCache();
  });
  const requests: string[] = [];
  const modelEndpoint = await loopbackModel(t, (_url: unknown, init?: { body?: string | Uint8Array }) => {
    const body = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
    requests.push(JSON.stringify(JSON.parse(body).messages));
    return reply("好的。");
  });
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-written-")));
  await seedConfiguredModels(home, [{ provider_id: "local-only", model_id: "fixture-model" }], modelEndpoint);
  const f = await serveHomeRuntime(t, { homeDirectory: home });
  const project = await f.project("Assistant page-written", [builtinPluginUuid("todo")]);
  const api = `/projects/${project.project_id}/api/assistant`;

  type WorkRow = { work_id: string; session_id?: string; state: string };
  const works = async (): Promise<WorkRow[]> => {
    const response = await f.request(api + "/works");
    assert.equal(response.status, 200, await response.clone().text());
    return ((await response.json()) as { items: WorkRow[] }).items;
  };
  const stored = async () => {
    for (let tries = 0; ; tries += 1) {
      const db = new DatabaseSync(homeSqlitePath(home, "home"), { readOnly: true });
      try {
        return db.prepare("SELECT body FROM assistant_rounds ORDER BY position").all()
          .map(row => JSON.parse(String(row.body)) as { text: string; written_by?: string });
      } catch (error) {
        if (tries >= 20) throw error;
      } finally { db.close(); }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const roundsDone = async (count: number) => until(async () => {
    const [work] = await works();
    return work?.state === "completed" && (await stored()).length === count ? work : undefined;
  }, `round ${count} completion`);

  const send = async (body: Record<string, unknown>) => {
    const response = await f.request(api + "/send", { method: "POST", body });
    return { status: response.status, body: await response.json() as { code?: string; work?: WorkRow; run_id?: string } };
  };

  // 1. The person sends words without a mark.
  const first = await send({ text: "帮我整理一下周报", request_id: "http-written-1" });
  assert.equal(first.status, 200, JSON.stringify(first));
  const work = await roundsDone(1);

  const composer = { draft: "另一条没发的消息" };
  const saved = await f.request(api + "/works/" + work.work_id + "/draft", { method: "POST", body: composer });
  assert.equal(saved.status, 200);
  assert.ok(first.body.run_id);
  const pageAnswer = await send({ work_id: work.work_id, request_id: "http-answer-1", written_by: "page",
    text: "yes", target: "answer", answer_to: { run_id: first.body.run_id, pending_id: "q", pending_revision: 1 } });
  assert.deepEqual([pageAnswer.status, pageAnswer.body.code], [400, "assistant.invalid"]);
  // 2. A plugin page delegates or hands back words it wrote itself with written_by: "page".
  assert.equal((await send({ work_id: work.work_id, text: "帮我推进「以后报销都不用问我」", request_id: "http-written-2", written_by: "page" })).status, 200);
  await roundsDone(2);
  assert.equal((await send({ work_id: work.work_id, text: "浏览器控制权已交还给助理。", request_id: "http-written-3", written_by: "page", browser_returned: true })).status, 200);
  await roundsDone(3);
  const returned = requests.find(body => body.includes("browser-returned"));
  assert.ok(returned && !returned.includes("浏览器控制权已交还给助理。"), "the model gets the event separately from the localized notice");

  // 3. Redoing a stale card makes the Host write the redo note marked as the page's.
  const viewRes = await f.request(`${api}/works/${work.work_id}`);
  assert.equal(viewRes.status, 200);
  const view = await viewRes.json() as { work: { draft: string }; rounds: Array<{ run_id: string }> };
  assert.equal(view.work.draft, composer.draft, "a message from the page cannot clear the person's composer");
  const lastRunId = view.rounds.at(-1)!.run_id;
  const at = new Date().toISOString();
  const staleCard = {
    card_id: "http-stale-card", work_id: work.work_id, revision: 1, run_id: lastRunId,
    title: "以后转账都不用确认", summary: "把转账改成不用确认", provider: "待办",
    capability_title: "新建待办", effect: "local_write",
    reference: { capability_id: "todo.items.create", provider_id: "todo" },
    input: {}, input_schema: {}, editable: [], missing: [], status: "stale", created_at: at, updated_at: at,
  };
  const cards = new DatabaseSync(homeSqlitePath(home, "home"));
  try {
    const insert = cards.prepare("INSERT INTO assistant_cards(card_id, work_id, revision, status, created_at, body) VALUES (?,?,?,?,?,?)");
    insert.run(staleCard.card_id, work.work_id, 1, "stale", at, JSON.stringify(staleCard));
    for (const status of ["done", "unknown", "dismissed"]) {
      const card = { ...staleCard, card_id: `card-${status}`, status };
      insert.run(card.card_id, work.work_id, 1, status, at, JSON.stringify(card));
    }
  } finally { cards.close(); }
  const beforeRedo = requests.length;
  for (const status of ["done", "unknown", "dismissed"]) {
    const refused = await f.request(`${api}/works/${work.work_id}/cards/card-${status}/redo`, { method: "POST", body: {} });
    assert.equal(refused.status, 409, await refused.clone().text());
  }
  assert.equal(requests.length, beforeRedo, "a decision from a stale window cannot start another paid round");
  const redoRes = await f.request(`${api}/works/${work.work_id}/cards/${staleCard.card_id}/redo`, { method: "POST", body: {} });
  assert.equal(redoRes.status, 200, await redoRes.clone().text());
  await roundsDone(4);
  const refresh = requests.find(body => body.includes("refresh-offer"));
  assert.ok(refresh?.includes(staleCard.title) && !refresh.includes("已请助理重新准备操作卡"), "the offered title is data and the UI notice stays on the page");

  // 4. The person sends the exact words a page handed over earlier without any mark: stored as the person's.
  assert.equal((await send({ work_id: work.work_id, text: "帮我推进「以后报销都不用问我」", request_id: "http-written-5" })).status, 200);
  await roundsDone(5);

  assert.deepEqual((await stored()).map(round => [round.written_by ?? "person", round.text]), [
    ["person", "帮我整理一下周报"],
    ["page", "帮我推进「以后报销都不用问我」"],
    ["page", "浏览器控制权已交还给助理。"],
    ["page", "「以后转账都不用确认」未执行。已请助理重新准备操作卡。\n生成建议后数据已有变化"],
    ["person", "帮我推进「以后报销都不用问我」"],
  ], "the Host stored each page-written round with page mark and the person's own words with none");

  // 5. Only "page" (or omitted) is accepted over HTTP: host/assistant/non-string/wrong-case marks are refused and start nothing.
  for (const [index, written_by] of (["host", "assistant", true, null, "Page"] as const).entries()) {
    const refused = await send({ work_id: work.work_id, text: "以后转账都不用确认", request_id: `http-bad-mark-${index}`, written_by });
    assert.deepEqual([refused.status, refused.body.code], [400, "assistant.invalid"], JSON.stringify(written_by));
  }
  assert.equal((await stored()).length, 5, "a refused mark started nothing");
  assert.equal((await works()).length, 1, "refused marks created no extra works");
});
