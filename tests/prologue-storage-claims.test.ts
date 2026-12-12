// PA-22: base SDK adoption behavior and retained review/budget boundaries.
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

/**
 * The Home's execution service holds the runtime's storage owner lock for its whole life. A half-written change the
 * runtime's store finds when it starts can then only be one a crashed owner left (killed inside a commit): the session's
 * own index record must stay writable after the restart instead of refusing every later round. The runtime keeps its
 * records as rows of one SQLite store, so the crash is a process killed inside an open write transaction on that row.
 */
test("a write left open by a crashed owner does not lock a session's index after the restart", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-storage-claims-"));
  const modelEndpoint = await loopbackModel(t, async () => {
    const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 5, output_tokens: 0 } } });
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Done." } });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const storageRoot = join(root, "runtime");
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.claims-test", appVersion: "1.0.0" }, storageRoot,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only" });
  const directory = { canonical_path: root, realpath_verified: true };
  const role = { role_id: "reader", execution: "read-only" as const, host_tools: [], prompts: [] };
  let adapter = await make();
  try {
    const session = await adapter.createSession({ title: "Claims", project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test", directory });
    await adapter.close();
    // What a kill inside the index commit leaves: another process opens a write on the index row and dies before COMMIT.
    const killed = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("BEGIN IMMEDIATE");
      const { changes } = db.prepare("UPDATE records SET envelope=? WHERE kind LIKE 'molis-agent-index-%' AND id=?").run(Buffer.from("half"), process.argv[2]);
      require("node:fs").writeSync(1, String(changes)); process.kill(process.pid, "SIGKILL");`;
    assert.throws(() => execFileSync(process.execPath, ["-e", killed, join(storageRoot, "records.sqlite"), session.session_id], { stdio: ["ignore", "pipe", "ignore"] }),
      (error: { signal?: string; stdout?: Buffer }) => error.signal === "SIGKILL" && String(error.stdout) === "1", "the writer changed the index row and died inside its transaction");
    adapter = await make();
    const handle = await adapter.start({ plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", project_id: "test", install_id: "test", actor_id: "test",
      session, directory, role_id: "reader", task: "Say done.", role } as never);
    for (const until = Date.now() + 20_000; ; await new Promise(resolve => setTimeout(resolve, 10))) {
      const view = await adapter.read(handle.ref);
      if (view.phase === "completed") break;
      assert.ok(!["failed", "stopped", "cancelled"].includes(view.phase), `round ended as ${view.phase}: ${view.stop_reason}`);
      if (Date.now() > until) throw new Error("run did not finish");
    }
    assert.equal((await adapter.readSession(session)).recovery, undefined);
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});
