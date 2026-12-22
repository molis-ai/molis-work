import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentQueuedInput, AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import type { InputReceipts } from "../plugins/native/coding/src/browser/input-receipts.js";
import { codingPiece } from "./coding-piece.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

const receiptScript = codingPiece("input-receipts");
const words = pageText("zh", "coding");
const header = "x-molis-work-idempotency-key";
const sessionHeader = "x-molis-work-page-session";

type Attempt = { oneTimeKey: string; body: { key: string; text: string; mode: string }; receipt: AgentSteerReceipt };

/** Forward both writes unchanged. Only break the first response, after the real Host has returned its receipt. */
async function pageWithLostReply(t: TestContext, origin: string, project: string, id: string) {
  const prefix = project + "/api/plugins/" + CODING_PLUGIN_ID;
  const page = await fetch(origin + project + "/?openPlugin=" + CODING_PLUGIN_ID);
  assert.equal(page.status, 200);
  const cookie = page.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0];
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(await page.text())?.[1];
  assert.ok(cookie && proof);
  const attempts: Attempt[] = [];
  let proxyFailure: unknown;
  const proxy = createServer(async (req, res) => {
    try {
      assert.equal(req.url, prefix + "/sessions/" + id + "/control");
      assert.equal(req.method, "POST");
      const body = await text(req);
      const oneTimeKey = req.headers[header];
      assert.ok(typeof oneTimeKey === "string" && oneTimeKey);
      const upstream = await fetch(origin + req.url, { method: req.method, body, headers: {
        origin, cookie, "content-type": "application/json", [header]: oneTimeKey, [sessionHeader]: String(req.headers[sessionHeader]),
      } });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, { "content-type": "application/json", "content-length": bytes.length });
      if (upstream.ok) {
        attempts.push({ oneTimeKey, body: JSON.parse(body), receipt: JSON.parse(bytes.toString()).receipt });
        if (attempts.length === 1) {
          res.write(bytes.subarray(0, 1), () => res.destroy());
          return;
        }
      }
      res.end(bytes);
    } catch (error) { proxyFailure = error; res.destroy(); }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(async () => {
    proxy.closeAllConnections();
    await proxy[Symbol.asyncDispose]();
    assert.ifError(proxyFailure);
  });
  const address = proxy.address(); assert.ok(address && typeof address === "object");
  const request = createUiRequest({ origin: "http://127.0.0.1:" + address.port, token: () => proof, newKey: randomUUID, readText: words, fetch }, UI_HOST_CLIENT_CODES);
  const context = vm.createContext({ crypto: { randomUUID }, document: { documentElement: {}, createElement: () => ({ dataset: {}, append() {} }) } });
  vm.runInContext(pageTextScript("zh", "coding"), context);
  const factory = vm.runInContext("(" + receiptScript + ")", context) as (ports: object) => InputReceipts;
  // No fresh session read reaches the page before the person retries.
  const ui = factory({ api: (path: string, method: "POST", body: object) => request(prefix + path, { method, body }), refresh() {}, show() {}, identified() {} });
  return { ui, attempts };
}

for (const retry of ["during", "after"] as const) test(`QA-009: Coding replays a lost supplement receipt ${retry} the original run`, { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  const host = await codingProductHost(t, async (_request, turn) => {
    if (turn === 1) { await release.promise; return codingToolResponse("read", { path: "notes.md" }); }
    return cogniaModelResponse("已核对。");
  }, { memoryExtractAside: true });
  await writeFile(join(host.directory, "notes.md"), "本轮工作区记录");
  const project = "/projects/" + host.project.project_id;
  const sessions = project + "/api/plugins/" + CODING_PLUGIN_ID + "/sessions";
  const { session: { session_id: id } } = await host.web.post<{ session: { session_id: string } }>(sessions, { title: "核对记录" });
  const path = sessions + "/" + id;
  const { ui, attempts } = await pageWithLostReply(t, host.origin, project, id);
  const { run: { ref } } = await host.web.post<{ run: { ref: AgentRunRef } }>(path + "/runs", {
    task: "请读 notes.md", intent: "discuss", workspace_id: host.workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  await untilSetup(async () => host.requests.length ? true : undefined, "the first provider call is in flight");

  const supplement = "请单独核对橙色标记的记录。";
  const send = () => ui.steer(id, ref.run_id, supplement, "next-boundary");
  const pending = send();
  assert.equal(ui.bubble(id, { turns: [] })?.dataset.lost, "0");
  await assert.rejects(pending, { message: words("coding.sent.unconfirmed"), recovery: "check_result" });
  const lost = ui.bubble(id, { turns: [] });
  assert.equal(lost?.dataset.lost, "1");
  assert.equal(lost?.textContent, supplement);
  assert.equal(attempts.length, 1, "no automatic retry");
  const first = attempts[0]!;
  assert.ok(first.body.key && first.receipt.input_id);
  assert.equal(first.body.mode, "next-boundary");
  assert.equal(first.body.text, supplement);
  assert.equal(first.receipt.delivered, "run");
  assert.equal(first.receipt.replayed, false);

  const finish = async () => {
    release.resolve();
    const ended = await host.ended(ref);
    assert.equal(ended.phase, "completed", ended.stop_reason);
  };
  if (retry === "after") await finish();
  assert.equal(await send(), words("coding.sent.again"));
  assert.equal(attempts.length, 2);
  const second = attempts[1]!;
  assert.notEqual(second.oneTimeKey, first.oneTimeKey);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.receipt.input_id, first.receipt.input_id);
  assert.equal(second.receipt.replayed, true);
  if (retry === "during") await finish();

  const { session, runs } = await host.web.get<{ session: { queued_inputs: AgentQueuedInput[] }; runs: AgentRunView[] }>(path);
  assert.deepEqual(session.queued_inputs, []);
  assert.deepEqual(runs.map(run => run.ref.run_id), [ref.run_id]);
  const recorded = runs[0]!;
  const inputs = recorded.turns.flatMap(turn => turn.steer ? [{ id: turn.steer.id, key: turn.steer.key }] : []);
  assert.deepEqual(inputs, [{ id: first.receipt.input_id, key: first.body.key }]);
  const messages = host.requests.map(request => request.messages);
  assert.equal(JSON.stringify(messages).split(supplement).length - 1, 1, "only one copy reached the provider");
  assert.equal(ui.bubble(id, recorded), null, "no pending bubble alongside the recorded turn");
});
