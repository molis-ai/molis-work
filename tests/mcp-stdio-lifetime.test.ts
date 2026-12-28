import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { PassThrough, Writable, type Readable } from "node:stream";
import test from "node:test";
import { serveMcpStdio, validateMolisWorkMcpLauncher } from "@molis-ai/molis-work-app-mcp";

const rpc = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }) + "\n";
/** The replies a client reads, in the order they were written. */
function readReplies(output: Readable) {
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  return { async take(count: number): Promise<Array<Record<string, unknown>>> {
    const taken: Array<Record<string, unknown>> = [];
    while (taken.length < count) {
      const next = await lines.next();
      assert.ok(!next.done, "the service ended before it answered");
      taken.push(JSON.parse(next.value) as Record<string, unknown>);
    }
    return taken;
  } };
}
async function until(done: () => boolean, signal: AbortSignal): Promise<void> {
  while (!done()) { signal.throwIfAborted(); await new Promise(resolve => setImmediate(resolve)); }
}
const cancel = (requestId: number) => JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } }) + "\n";

test("RAC-628: stdio observes a matching cancellation while awaiting IO and still dispatches the next request serially", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const seen: unknown[] = [];
  let enter!: () => void, aborted!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const cancelled = new Promise<void>(resolve => { aborted = resolve; });
  const serving = serveMcpStdio({ input, output, async handleMessage(message, signal) {
    seen.push(message.id);
    if (message.id === 1) {
      enter();
      await new Promise<void>((_resolve, reject) => signal!.addEventListener("abort", () => { aborted(); reject(signal!.reason); }, { once: true }));
    }
    return { jsonrpc: "2.0", id: message.id, result: {} };
  } });
  try {
    input.write(rpc(1)); await entered;
    input.write(cancel(99)); assert.deepEqual(seen, [1]);
    input.write(rpc(2)); input.write(cancel(1)); await cancelled;
    const [chunk] = await once(output, "data");
    assert.equal(JSON.parse(String(chunk)).id, 2);
    assert.deepEqual(seen, [1, 2]);
  } finally { input.end(); await serving; output.destroy(); }
});

test("RAC-628: EOF aborts active IO and drops queued effects before they dispatch", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const seen: unknown[] = [];
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const serving = serveMcpStdio({ input, output, async handleMessage(message, signal) {
    seen.push(message.id); enter();
    await new Promise<void>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
    return null;
  } });
  input.write(rpc(1)); await entered; input.write(rpc(2)); input.end(); await serving;
  assert.deepEqual(seen, [1]); assert.equal(output.readableLength, 0); output.destroy();
});

test("RAC-625 RAC-628: invalid protocol requests never dispatch, and a request over the limit is refused on its own while the earlier ones are answered", { timeout: 10_000 }, async () => {
  const input = new PassThrough(), output = new PassThrough(), replies = readReplies(output);
  const called: unknown[] = [];
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const serving = serveMcpStdio({ input, output, async handleMessage(message) {
    called.push(message.id);
    await released;
    return { jsonrpc: "2.0", id: message.id, result: {} };
  } });
  input.write('{"jsonrpc":"2.0","method":"tools/list"}\n');
  input.write('{"jsonrpc":"invalid","id":900,"method":"tools/list"}\n');
  for (let id = 1; id <= 40; id++) input.write(rpc(id));
  const refused = await replies.take(9);
  assert.deepEqual(refused[0], { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
  assert.deepEqual(refused.slice(1).map(reply => reply.id), [33, 34, 35, 36, 37, 38, 39, 40], "only the requests over the limit are refused");
  for (const reply of refused.slice(1)) {
    assert.equal((reply.error as { code: number }).code, -32000);
    assert.equal(reply.result, undefined);
  }
  release();
  const answered = await replies.take(32), first = Array.from({ length: 32 }, (_, index) => index + 1);
  assert.deepEqual(answered.map(reply => reply.id).sort((a, b) => Number(a) - Number(b)), first, "the requests that came first are all answered");
  assert.deepEqual(called, first, "neither the invalid requests nor the refused ones were dispatched");
  input.write(rpc(41));
  assert.deepEqual(await replies.take(1), [{ jsonrpc: "2.0", id: 41, result: {} }], "the service goes on");
  input.end(); await serving; output.destroy();
});

test("F3: ping, initialize, notifications and other calls do not wait for a running call, even with every place taken", { timeout: 10_000 }, async t => {
  const input = new PassThrough(), output = new PassThrough(), replies = readReplies(output);
  const notified: unknown[] = [];
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const serving = serveMcpStdio({ input, output, async handleMessage(message) {
    if (message.id === undefined) { notified.push(message.method); return null; }
    if (message.method === "tools/list" && Number(message.id) > 1) await released;
    return { jsonrpc: "2.0", id: message.id, result: {} };
  } });
  input.write(rpc(2)); input.write(rpc(1));
  assert.deepEqual((await replies.take(1)).map(reply => reply.id), [1], "a quick call overtakes the slow one sent before it");
  for (let id = 3; id <= 33; id++) input.write(rpc(id));
  for (const [id, method] of [[50, "ping"], [51, "initialize"]] as const) input.write(JSON.stringify({ jsonrpc: "2.0", id, method }) + "\n");
  input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  assert.deepEqual(await replies.take(2), [{ jsonrpc: "2.0", id: 50, result: {} }, { jsonrpc: "2.0", id: 51, result: {} }]);
  await until(() => notified.length > 0, t.signal);
  assert.deepEqual(notified, ["notifications/initialized"]);
  release();
  assert.equal((await replies.take(32)).every(reply => reply.error === undefined), true);
  input.end(); await serving; output.destroy();
});

test("F3: a cancellation reaches only its own request among several running ones", { timeout: 10_000 }, async t => {
  const input = new PassThrough(), output = new PassThrough(), replies = readReplies(output);
  const aborted: unknown[] = [], finish = new Map<unknown, () => void>();
  const serving = serveMcpStdio({ input, output, handleMessage: (message, signal) => new Promise((resolve, reject) => {
    finish.set(message.id, () => resolve({ jsonrpc: "2.0", id: message.id, result: {} }));
    signal!.addEventListener("abort", () => { aborted.push(message.id); reject(signal!.reason); }, { once: true });
    if (finish.size === 3) input.write(cancel(2));
  }) });
  for (const id of [1, 2, 3]) input.write(rpc(id));
  await until(() => aborted.length > 0, t.signal);
  finish.get(3)!(); finish.get(1)!();
  assert.deepEqual((await replies.take(2)).map(reply => reply.id), [3, 1], "the others finish in their own time and the cancelled one answers nothing");
  assert.deepEqual(aborted, [2]);
  input.end(); await serving; output.destroy();
});

test("F3: replies that finish together are each written as one whole line, also to a client that reads slowly", { timeout: 10_000 }, async t => {
  const input = new PassThrough(), chunks: Buffer[] = [];
  const output = new Writable({ highWaterMark: 16, write(chunk: Buffer, _encoding, done) { chunks.push(Buffer.from(chunk)); setImmediate(done); } });
  const all = Array.from({ length: 30 }, (_, index) => index + 1);
  const serving = serveMcpStdio({ input, output, async handleMessage(message) {
    return { jsonrpc: "2.0", id: message.id, result: { text: `第 ${message.id} 条 `.repeat(4_000) } };
  } });
  for (const id of all) input.write(rpc(id));
  const lines = () => Buffer.concat(chunks).toString("utf8").split("\n").slice(0, -1);
  await until(() => lines().length >= all.length, t.signal);
  const written = lines().map(line => JSON.parse(line) as { id: number; result: { text: string } });
  assert.deepEqual(written.map(reply => reply.id).sort((a, b) => a - b), all);
  for (const reply of written) assert.equal(reply.result.text, `第 ${reply.id} 条 `.repeat(4_000));
  input.end(); await serving;
});

test("F3: a client that sends without reading its replies is read no further until it reads them, and then gets every one", { timeout: 20_000 }, async t => {
  const input = new PassThrough(), chunks: Buffer[] = [];
  let reading = false, take = () => {};
  const output = new Writable({ write(chunk: Buffer, _encoding, done) { chunks.push(Buffer.from(chunk)); if (reading) done(); else take = done; } });
  let started = 0;
  const serving = serveMcpStdio({ input, output, async handleMessage(message) { started++; return { jsonrpc: "2.0", id: message.id, result: {} }; } });
  const total = 500;
  for (let id = 1; id <= total; id++) {
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method: "ping" }) + "\n");
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(started < 50, `${started} replies were made for a client that reads none`);
  reading = true; take();
  const answered = () => Buffer.concat(chunks).toString("utf8").split("\n").slice(0, -1).map(line => (JSON.parse(line) as { id: number }).id);
  await until(() => chunks.length >= total, t.signal);
  assert.deepEqual(answered(), Array.from({ length: total }, (_, index) => index + 1));
  input.end(); await serving;
});

test("101-2: external abort signal stops serveMcpStdio cleanly and aborts active IO", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const shutdown = new AbortController();
  let aborted = false;
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const serving = serveMcpStdio({
    input,
    output,
    signal: shutdown.signal,
    async handleMessage(_message, signal) {
      enter();
      await new Promise<void>((_resolve, reject) => {
        signal!.addEventListener("abort", () => {
          aborted = true;
          reject(signal!.reason);
        }, { once: true });
      });
      return null;
    },
  });
  input.write(rpc(1));
  await entered;
  shutdown.abort();
  await serving;
  assert.equal(aborted, true, "shutdown signal aborts active request handler");
  assert.equal(output.readableLength, 0);
  input.destroy();
  output.destroy();
});

test("a failed input aborts the active request and rejects the service with the original stream error", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const broken = new Error("input disconnected");
  const started = Promise.withResolvers<AbortSignal>();
  let unsubscribed = 0;
  const serving = serveMcpStdio({
    input, output, onToolsChanged: () => () => { unsubscribed++; },
    async handleMessage(_message, signal) {
      started.resolve(signal!);
      await once(signal!, "abort");
      return null;
    },
  });
  input.write(rpc(1));
  const signal = await started.promise;
  input.destroy(broken);
  await assert.rejects(serving, error => error === broken);
  assert.equal(signal.aborted, true);
  assert.equal(unsubscribed, 1);
  assert.equal(output.readableLength, 0);
  output.destroy();
});

test("the launcher diagnostic keeps at most 4096 bytes, starting on a complete UTF-8 character", async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-mcp-diagnostic-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const launcher = join(directory, "fail");
  const line = "文".repeat(1366);
  await writeFile(launcher, `#!/bin/sh\nprintf '%s' '${line}' >&2\nexit 1\n`, { mode: 0o755 });
  const reported: string[] = [];
  const valid = await validateMolisWorkMcpLauncher({
    runtime_id: "codex", home_directory: directory, launcher_path: launcher, plan_id: "diagnostic",
    onStderr: words => reported.push(words),
  });
  assert.equal(valid, false);
  assert.equal(reported.length, 1);
  assert.ok(Buffer.byteLength(reported[0]!) <= 4096);
  assert.equal(reported[0], line.slice(1));
});
