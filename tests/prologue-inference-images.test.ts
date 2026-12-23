import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createPrologueNodeAdapter, isDispatchRefusal, type PrologueTextInput } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
// The request body the fixture model received: Anthropic image blocks carry the base64 in source.data, OpenAI ones in a data URL.
type SentBlock = { type: string; source?: { data: string }; image_url?: { url: string } };
type SentBody = { tools?: unknown; messages: { content: SentBlock[] }[] };
const sentImages = (sent: SentBody | undefined) => (sent?.messages.at(-1)?.content ?? []).filter(block => block.type === "image" || block.type === "image_url")
  .map(block => (block.type === "image" ? block.source?.data : block.image_url?.url.split(",")[1]) ?? "");
async function fixture(run: (f: {
  home: string; root: string; storage: string; adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
  requests: SentBody[]; input: (extra?: Partial<PrologueTextInput>) => PrologueTextInput; staged: () => Promise<string[]>;
}) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), "inference-images-")), root = join(home, "source"), storage = join(home, "runtime");
  await mkdir(root); await writeFile(join(root, "one.png"), png);
  const requests: SentBody[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (request.url === "/messages") {
      const event = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
      event("message_start", { message: { id: "image", type: "message", role: "assistant", model: "reported-vision", content: [], usage: { input_tokens: 12, output_tokens: 0 } } });
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "image result" } });
      event("content_block_stop", { index: 0 }); event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }); event("message_stop", {});
    } else response.write('data: {"model":"reported-vision","choices":[{"index":0,"delta":{"content":"image result"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":2}}\n\ndata: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.input-images.test", appVersion: "1.0.0" }, storageRoot: storage, modelConfiguration: async () => { throw new Error("unused"); } }).catch(async error => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); throw error;
  });
  const input = (extra: Partial<PrologueTextInput> = {}): PrologueTextInput => ({ protocol: "openai-compatible", endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    model: "selected-vision", prompt: "Describe the original images in order.", images: [{ root_path: root, relative_path: "one.png" }],
    credential_ref: "fixture", resolveCredential: () => "fixture-private", max_output_tokens: 100, timeout_ms: 15_000, ...extra });
  // The runtime keeps each process's intake in its own folder under `intake/`.
  const absent = (error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; };
  const staged = async () => (await Promise.all((await readdir(join(storage, "intake")).catch(absent)).flatMap(instance =>
    ["staged", "published"].map(kind => readdir(join(storage, "intake", instance, kind)).catch(absent))))).flat();
  try { await run({ home, root, storage, adapter, requests, input, staged }); }
  finally { await adapter.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(home, { recursive: true, force: true }); }
}

test("original images use both Prologue protocols, preserve source/order and release Host bytes", { timeout: 30_000 }, async () => fixture(async f => {
  const secondRoot = join(f.home, "second"); await mkdir(secondRoot);
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  await writeFile(join(secondRoot, "two.gif"), gif);
  for (const protocol of ["openai-compatible", "anthropic-compatible"]) {
    const request = f.input({ protocol, images: [{ root_path: f.root, relative_path: "one.png" }, { root_path: secondRoot, relative_path: "two.gif" }, { root_path: f.root, relative_path: "one.png" }] });
    if (protocol === "anthropic-compatible") request.endpoint = request.endpoint.replace("/chat/completions", "/messages");
    const result = await f.adapter.inference.completeTextResult(request);
    assert.equal(result.value, "image result"); assert.equal(result.state, "completed"); assert.equal(result.run_ref.kind, "run");
    assert.deepEqual(result.reportedModels, ["reported-vision"]); assert.equal(result.usage[0]?.input.tokens, 12);
    const sent = f.requests.at(-1); assert.ok(sent); assert.equal(sent.tools, undefined);
    assert.deepEqual(sentImages(sent).map(value => Buffer.from(value, "base64")), [png, gif, png]);
    assert.deepEqual(await f.staged(), []); assert.deepEqual(await readFile(join(f.root, "one.png")), png);
  }
}));

// Decision 70 / D-34: the clock ends only the wait for an answer. An answer that came back is kept though the clock runs out while the
// last checks run; a cancellation at that same point still drops it (C-09).
test("an answer that came back survives its clock running out during the last checks; a cancellation there still drops it", { timeout: 30_000 }, async () => fixture(async f => {
  const late = (stop?: AbortController) => f.input({ timeout_ms: 1_500, beforeDispatch: async () => {
    if (!f.requests.length) return;
    stop?.abort(new Error("cancelled by the person"));
    await new Promise(resolve => setTimeout(resolve, 2_000));
  } });
  const kept = await f.adapter.inference.completeTextResult(late());
  assert.deepEqual([kept.state, kept.value], ["completed", "image result"]);
  f.requests.length = 0;
  const stop = new AbortController();
  await assert.rejects(f.adapter.inference.completeTextResult({ ...late(stop), signal: stop.signal }), /cancelled by the person/);
  assert.deepEqual(await f.staged(), []);
}));

// BL-355: the vendored Prologue's placeholders had no end, so "…-1" was the start of "…-10" and every call from the 11th image on was refused whole.
test("50 original images from one folder are one call: each reaches the model exactly once, in order", { timeout: 60_000 }, async () => fixture(async f => {
  const pictures = Array.from({ length: 50 }, (_, index) => Buffer.concat([png, Buffer.from([index])]));
  for (const [index, bytes] of pictures.entries()) await writeFile(join(f.root, `${index}.png`), bytes);
  for (const protocol of ["openai-compatible", "anthropic-compatible"]) {
    const request = f.input({ protocol, images: pictures.map((_, index) => ({ root_path: f.root, relative_path: `${index}.png` })) });
    if (protocol === "anthropic-compatible") request.endpoint = request.endpoint.replace("/chat/completions", "/messages");
    const before = f.requests.length;
    const result = await f.adapter.inference.completeTextResult(request);
    assert.equal(result.state, "completed"); assert.equal(f.requests.length, before + 1);
    const sent = f.requests.at(-1), body = JSON.stringify(sent); assert.ok(sent);
    assert.equal(body.includes("PROLOGUE-ATTACHMENT-"), false);
    assert.deepEqual(sentImages(sent).map(value => Buffer.from(value, "base64")), pictures);
    for (const bytes of pictures) assert.equal(body.split(bytes.toString("base64")).length - 1, 1);
    assert.deepEqual(await f.staged(), []);
  }
}));

test("an answer that fails the requested structure is kept as the model gave it, with its usage, and image bytes are destroyed (decision 70)", async () => fixture(async f => {
  const kept = await f.adapter.inference.completeTextResult(f.input({ structured: { schema: { type: "object" } } }));
  assert.equal(kept.kept, "structure_invalid"); assert.equal("structured" in kept, false); assert.ok(kept.value.trim(), "the model's own text");
  assert.equal(kept.usage[0]?.output.tokens, 2);
  assert.equal(f.requests.length, 1); assert.deepEqual(await f.staged(), []);
}));

test("intake rejects false image types, path escapes, symlinks and the runtime's byte limit without dispatch or retained bytes; D-30 the count is the caller's", { timeout: 30_000 }, async () => fixture(async f => {
  await writeFile(join(f.root, "fake.png"), "not an image"); await writeFile(join(f.home, "outside.png"), png);
  await symlink(join(f.home, "outside.png"), join(f.root, "escape.png"));
  const tooLarge = Buffer.alloc(32 * 1024 * 1024 + 1); png.copy(tooLarge); await writeFile(join(f.root, "large.png"), tooLarge);
  for (const [relative_path, refusal] of [
    ["fake.png", { code: "agent.inference.image_format", text_key: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" }],
    ["../outside.png", { code: "ROOT_PATH_DENIED" }],
    ["escape.png", { code: "ROOT_PATH_DENIED" }],
    ["large.png", { code: "agent.inference.image_limit", text_key: "workbench.agent-host.error.image-input-limit" }],
  ] as const) {
    await assert.rejects(f.adapter.inference.completeTextResult(f.input({ images: [{ root_path: f.root, relative_path: "one.png" }, { root_path: f.root, relative_path }] })), refusal);
    assert.deepEqual(await f.staged(), []); assert.equal(f.requests.length, 0);
  }
  // No count of the Host's own: fifty-one pictures go out in one request.
  await f.adapter.inference.completeTextResult(f.input({ images: Array.from({ length: 51 }, () => ({ root_path: f.root, relative_path: "one.png" })) }));
  assert.equal(f.requests.length, 1); assert.equal(sentImages(f.requests[0]).length, 51);
  assert.deepEqual(await f.staged(), []);
  // The size boundary is checked on bytes, independently of external image quality/decoding.
  await writeFile(join(f.root, "large.png"), tooLarge.subarray(0, 32 * 1024 * 1024));
  await f.adapter.inference.completeTextResult(f.input({ images: [{ root_path: f.root, relative_path: "large.png" }] }));
  assert.deepEqual(sentImages(f.requests[1]).map(value => Buffer.from(value, "base64").length), [32 * 1024 * 1024]);
  assert.deepEqual(await f.staged(), []);
}));

for (const reason of ["cancel", "revoke", "close"] as const) test(`image intake ${reason} during an awaited check prevents dispatch and destroys staged bytes`, { timeout: 20_000 }, async () => fixture(async f => {
  const controller = new AbortController(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let held = false, revoked = false;
  const pending = f.adapter.inference.completeTextResult(f.input({ signal: controller.signal, beforeDispatch: async () => {
    if (!held && (await f.staged()).length) { held = true; entered.resolve(); await release.promise; }
    if (revoked) throw new Error("fixture source revoked");
  } }));
  const rejected = assert.rejects(pending, (error: any) => reason === "revoke" ? error.message === "fixture source revoked" && isDispatchRefusal(error) : error.name === "AbortError");
  try {
    await Promise.race([entered.promise, pending]);
    if (reason === "cancel") controller.abort();
    if (reason === "revoke") { revoked = true; release.resolve(); }
    if (reason === "close") await f.adapter.close();
    await rejected;
    // close waits for cleanup even though a cancelled caller is released promptly.
    await f.adapter.close();
    assert.deepEqual(await f.staged(), []); assert.equal(f.requests.length, 0);
  } finally { release.resolve(); }
}));
