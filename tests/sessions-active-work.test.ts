import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { liveSessions } from "../apps/local-host/dist/sessions-actions.js";
import { person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { writeSessionTools } from "./fixtures/session-tools.js";

test("a tool running on one of the person's sessions is work under way: the desktop app asks before it quits and ends it", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "sessions-active-"))), user = path.join(root, "user"), bin = path.join(root, "bin"), folder = path.join(root, "web"), id = randomUUID();
  t.after(async () => {
    for (const pid of (await readFile(path.join(user, "commands"), "utf8").catch(() => "")).split("\n").filter(Boolean)) try { process.kill(Number(pid), "SIGKILL"); } catch { /* already gone, as it should be */ }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (const directory of [path.join(user, ".claude/projects/p"), bin, folder]) await mkdir(directory, { recursive: true });
  await writeSessionTools(bin);
  await writeFile(path.join(user, ".claude/projects/p", `${id}.jsonl`), `${JSON.stringify({ type: "user", uuid: randomUUID(), sessionId: id, cwd: folder, timestamp: "2026-12-21T06:00:00Z", message: { role: "user", content: "Start" } })}\n`);
  const f = await serveHomeRuntime(t, { sessions: { homeRoot: user, env: { PATH: bin, HOME: user } } }), { service } = liveSessions(f.home)!, caller = person([]);
  const active = async () => (await (await f.request("/health")).json() as { active_work: number }).active_work;

  await service.scopeSet({ sources: [{ entry_id: "claude-code", allowed: true, directories: { mode: "all" } }] }, caller);
  await service.waitForDiscoveryIdle();
  const session_key = (await service.list({ view: "all" }, caller)).sessions[0]!.session_key;
  const until = async (there: (view: Awaited<ReturnType<typeof service.control.read>>) => boolean) => {
    let view = await service.control.read({ session_key }, caller);
    while (!there(view)) view = await service.control.read({ session_key, after_revision: view.revision }, { ...caller, signal: AbortSignal.timeout(20_000) });
    return view;
  };
  assert.equal(await active(), 0);
  await service.control.send({ session_key, message_id: randomUUID(), text: "ask" }, caller);
  const { asks_in } = await until(view => view.asks_in !== null), { reviews } = ensureSystemAgentService(f.host, f.home).agentHost, [asked] = reviews.list(asks_in!, "pending");
  assert.equal(await active(), 1, "it waits for the person's answer, and quitting would end it");
  await reviews.respond({ review_id: asked!.review_id, version: asked!.reference.version, decision: "approve", actor_id: LOCAL_PERSON_ACTOR_ID });
  await until(view => view.state === "idle");
  assert.equal(await active(), 0, "the turn is over");
});
