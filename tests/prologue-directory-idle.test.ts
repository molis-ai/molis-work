import assert from "node:assert/strict";
import test from "node:test";
import { createPrologueInference } from "../horizontal/agent-host/dist/adapters/prologue-inference.js";
import { directoriesIdle } from "../horizontal/agent-host/dist/adapters/prologue-node-port.js";

const paths = ["/output", "/worktree"];
const busy = { code: "agent.session_busy" };
const run = { kind: "run", id: "model-run", origin: { session: "model-session", startedAtMs: 1 } };
const missing = { read: async () => undefined };
const input = { protocol: "openai-compatible" as const, endpoint: "https://example.invalid/v1/chat/completions", model: "fixture",
  credential_ref: "test", resolveCredential: () => "test", max_output_tokens: 32, prompt: "reply" };

test("only the creating Runtime can identify an open Host model run, never a pending, effect or unreadable record", async () => {
  let work: unknown = { items: [run], unavailable: [] };
  const entered = Promise.withResolvers<void>(), start = Promise.withResolvers<never>();
  const runtime = {
    listOpenWork: async () => work,
    sessions: { create: async () => ({ ephemeral: true, ref: { id: run.origin.session }, archive: async () => {},
      startRun() { entered.resolve(); return start.promise; } }) },
  };
  const idle = directoriesIdle(runtime as never, missing as never);
  const inference = createPrologueInference(runtime as never, async () => ({ ref: undefined, assertCurrent: async () => {} }), (_check, call) => call());
  await assert.rejects(idle(paths), busy);
  const call = inference.completeTextResult(input);
  try {
    await Promise.race([entered.promise, call]);
    await idle(paths);
    const restarted = directoriesIdle({ ...runtime } as never, missing as never);
    await assert.rejects(restarted(paths), busy);
    for (const other of [{ ...run, origin: { ...run.origin, session: "unknown" } }, { ...run, kind: "pending" }, { ...run, kind: "effect" },
      { ...run, origin: { session: run.origin.session } }, { ...run, origin: { startedAtMs: 1 } }]) {
      work = { items: [run, other], unavailable: [] };
      await assert.rejects(idle(paths), busy);
    }
    work = { items: [run], unavailable: [{ kind: "effect", why: "unavailable" }] };
    await assert.rejects(idle(paths), busy);
  } finally {
    start.reject(new Error("start failed"));
    await assert.rejects(call, { code: "agent.inference.failed" });
    await inference.close();
  }
  work = { items: [run], unavailable: [] };
  await assert.rejects(idle(paths), busy);
});

test("a directory scan can span the entire lifetime of a cancelled Host call, but no later scan inherits it", async () => {
  const finish = Promise.withResolvers<void>(), controller = new AbortController();
  let archived = false;
  const runtime = {
    async listOpenWork() { await finish.promise; return { items: [run], unavailable: [] }; },
    sessions: { create: async () => ({ ephemeral: true, ref: { id: run.origin.session }, archive: async () => { archived = true; },
      async startRun() {
        controller.abort();
        throw controller.signal.reason;
      } }) },
  };
  const idle = directoriesIdle(runtime as never, missing as never);
  const inference = createPrologueInference(runtime as never, async () => ({ ref: undefined, assertCurrent: async () => {} }), (_check, call) => call());
  const scanning = idle(paths);
  try {
    await assert.rejects(inference.completeTextResult({ ...input, signal: controller.signal }));
    await inference.close();
    assert.equal(archived, true);
    finish.resolve();
    await scanning;
    await assert.rejects(idle(paths), busy);
  } finally { finish.resolve(); await inference.close(); }
});

test("a directory check needs a readable owner and an attempt for the open run", async () => {
  const runtime = { listOpenWork: async () => ({ items: [run], unavailable: [] }) };
  const attempt: { run_id?: string; frozen: { execution: string; directory?: { canonical_path: string } } } = { run_id: "different-run", frozen: { execution: "read-only" } };
  const index = { read: async () => ({ title: "Reading", attempts: [attempt] }) };
  const idle = directoriesIdle(runtime as never, index as never);
  await assert.rejects(idle(paths), busy);
  attempt.run_id = run.id;
  await idle(paths);
  // A round is recorded before its run has an id: one that only reads does not hold the merge up, one that writes there does.
  delete attempt.run_id;
  await idle(paths);
  attempt.frozen = { execution: "workspace-write", directory: { canonical_path: paths[0]! } };
  await assert.rejects(idle(paths), busy);
  attempt.run_id = run.id; attempt.frozen = { execution: "read-only" };

  const failure = new Error("unreadable");
  const unreadable = async () => { throw failure; };
  for (const check of [directoriesIdle(runtime as never, { read: unreadable } as never),
    directoriesIdle({ listOpenWork: unreadable } as never, index as never)]) {
    await assert.rejects(check(paths), { ...busy, cause: failure });
  }
});
