import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { bindManagedAccount, saveManagedPreferences } from "@molis-ai/molis-work-service-models";
import { asideReply } from "./fixtures/background-calls.js";
import { openCoding } from "./fixtures/coding-browser.js";
import { CODING_COMPOSER, CODING_MODEL, CODING_SEND } from "./fixtures/coding-composer.js";

/** One streamed Anthropic-format model turn of text. */
const turn = (text: string) => ([
  ["message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } }],
  ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text } }], ["content_block_stop", { index: 0 }],
  ["message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } }], ["message_stop", {}],
] as const).map(([type, value]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`).join("");

test("while platform credits are on and cannot be used, a new Coding session takes no model of the person's by itself; once picked it is sent there", { timeout: 300_000 }, async t => {
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const { runWithMolisWorkHome, resetSecretStoreCache } = await import("@molis-ai/molis-work-storage");
  const backend = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = backend; resetSecretStoreCache(); });
  const calls: string[] = [];
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8"), aside = asideReply(raw);
    if (aside === undefined) calls.push(raw);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(turn(aside ?? "看过了。"));
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const opened = await openCoding(t, "", async homeDirectory => {
    await runWithMolisWorkHome(homeDirectory, () => withMolisWorkProjectCatalog({ homeDirectory }, catalog => {
      const connection = withConnectorConnections(homeDirectory, store => {
        const created = store.createToken({ serviceId: "model-api", displayName: "own", token: "fixture-own-key" });
        store.assertTarget(created.connection_id, "model-api", origin);
        return created;
      });
      catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "own", display_name: "我的", base_url: origin, api_format: "anthropic-messages", models: [{ model_id: "own-model", enabled: true }] });
    }));
    // The person turned on platform credits earlier and their session is now gone, so the platform's models cannot be used.
    const controller = new AbortController();
    const lease = { userId: "alice", applicationId: "app", authOrigin: "https://auth.test", signal: controller.signal, assertCurrent() { controller.signal.throwIfAborted(); }, async accessToken() { controller.signal.throwIfAborted(); return "token"; } };
    t.after(bindManagedAccount(homeDirectory, { lease, assertCurrent: lease.assertCurrent }));
    saveManagedPreferences(homeDirectory, { active_track: "managed" });
    controller.abort();
  });
  if (!opened) return;
  const { owner, evaluate, waitFor } = opened, words = "看一下 note.txt";
  await opened.start(words);
  const select = `document.querySelector(${JSON.stringify(CODING_MODEL)})`;
  await waitFor(`${select}?.options.length === 2`, 30_000);
  assert.deepEqual(await evaluate(`[${select}.value, [...${select}.options].map(one => one.textContent)]`), ["", ["请先选择可用的模型", "我的 · own-model"]]);
  await owner.waitFor(`document.querySelector(${JSON.stringify(CODING_COMPOSER)}).textContent.includes("请先选择可用的模型")`, 10_000);
  await owner.evaluate(`document.querySelector(${JSON.stringify(CODING_SEND)}).click()`);
  await opened.afterAStateRead();
  assert.deepEqual([await opened.sentWith(words), calls.length], [[], 0], "nothing goes before the person picks");

  await evaluate(`(()=>{const node=${select};node.value=node.options[1].value;node.dispatchEvent(new Event("change",{bubbles:true}));})()`);
  await owner.waitFor(`!document.querySelector(${JSON.stringify(CODING_SEND)}).disabled`, 10_000);
  await owner.evaluate(`document.querySelector(${JSON.stringify(CODING_SEND)}).click()`);
  await waitFor(`posts.some(one => /\\/runs$/.test(one.path))`, 30_000);
  const body = await evaluate<{ provider_id: string; model_id: string }>(`JSON.parse(posts.find(one => /\\/runs$/.test(one.path)).body)`);
  assert.deepEqual([body.provider_id, body.model_id], ["own", "own-model"]);
  const deadline = Date.now() + 30_000;
  while (!calls.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(calls[0]?.includes(words), "the round was sent to the model the person picked");
});
