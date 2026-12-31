import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";

type Reply = { status?: string };
type Watch = (request: (path: string, signal: AbortSignal) => Promise<Reply>, handle: string, popup: { closed: boolean } | null,
  success: (reply: Reply) => void, failed: (error?: unknown) => void) => () => void;

const bundled = buildSync({ entryPoints: ["apps/workbench/src/browser/account-auth-state.ts"], bundle: true, format: "cjs", platform: "browser", target: "es2022", write: false }).outputFiles[0]!.text;

/** The page's own watch, with its clock in the test's hands. `answer` says what each read gets. */
function watching(t: TestContext, answer: (path: string, signal: AbortSignal) => Reply | Promise<Reply>, popup: { closed: boolean } | null = null) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const module = { exports: {} as { watchProvider: Watch } }, reads: string[] = [], ended: unknown[] = [];
  runInNewContext(bundled, { module, exports: module.exports, t: { text: (key: string) => key }, AbortController,
    setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval });
  const stop = module.exports.watchProvider(async (path, signal) => { reads.push(path.replace("/auth/transactions/tx", "") || "/"); return answer(path, signal); },
    "tx", popup, reply => ended.push(reply.status), error => ended.push(error ?? "not completed"));
  const pass = async (ms: number) => { for (let at = 0; at < ms; at += 50) { t.mock.timers.tick(50); await new Promise(resolve => setImmediate(resolve)); } };
  return { reads, ended, pass, stop };
}
const failure = (status: number) => Object.assign(new Error("read failed"), { status });

test("an authorization outlives reads that get no answer, however many", async t => {
  let left = 5;
  const { ended, pass } = watching(t, () => { if (left-- > 0) throw failure(left % 2 ? 0 : 503); return { status: "CONSUMED" }; });
  await pass(3_000);
  assert.deepEqual(ended, []);
  await pass(3_000);
  assert.deepEqual(ended, ["CONSUMED"]);
});

for (const [status, end] of [["CONSUMED", "CONSUMED"], ["PENDING", "not completed"]] as const)
  test(`closing the window asks once more before it counts: ${status}`, async t => {
    const popup = { closed: false };
    const { reads, ended, pass } = watching(t, path => path.endsWith("/wait") ? new Promise<Reply>(() => {}) : { status }, popup);
    await pass(1_000);
    assert.deepEqual([reads, ended], [["/wait"], []]);
    popup.closed = true;
    await pass(2_000);
    assert.deepEqual([reads, ended], [["/wait", "/"], [end]]);
  });

test("a cancelled, expired or refused authorization ends, and a stopped watch says nothing", async t => {
  for (const status of ["CANCELLED", "EXPIRED"]) {
    const { ended, pass } = watching(t, () => ({ status }));
    await pass(100);
    assert.deepEqual(ended, ["not completed"]);
    t.mock.timers.reset();
  }
  const gone = failure(404), refused = watching(t, () => { throw gone; });
  await refused.pass(1_500);
  assert.deepEqual(refused.ended, [gone]);
  t.mock.timers.reset();
  const left = watching(t, () => { throw failure(0); });
  await left.pass(1_500);
  left.stop();
  const asked = left.reads.length;
  await left.pass(3_000);
  assert.deepEqual([left.reads.length, left.ended], [asked, []]);
});
