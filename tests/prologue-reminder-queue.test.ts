import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentReviewQueue, COORDINATION_PROMPTS, createPrologueNodeAdapter, modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunRef, AgentRunView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DEFAULT_AGENT_EXECUTION_REMINDERS } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// 62-4B-1f: a platform reminder is the platform's note to the round that set it off. When that round ends before the model answered
// the call that carried it (the person stopped it, or the Home stopped under it), the runtime puts the note back in the session's
// queue; it must neither wait there for the person to see nor ride into the next round that carries what waits.

const until = async <T>(read: () => Promise<T | undefined>, ms = 15_000): Promise<T> => {
  for (const deadline = Date.now() + ms; ;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const ended = (view: AgentRunView) => ["completed", "failed", "cancelled", "stopped"].includes(view.phase) ? view : undefined;

async function reminderRound(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "reminder-queue-")), project = join(home, "project");
  await mkdir(project);
  const bodies: string[] = [];
  const state = { calls: 0, ref: undefined as AgentRunRef | undefined, carrying: Promise.withResolvers<void>() };
  const write = (text: string) => cogniaScriptedResponse({ name: "write", input: { path: "notes.md", text } });
  const read = () => cogniaScriptedResponse({ name: "read", input: { path: "notes.md" } });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    bodies.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    switch (++state.calls) {
      case 1: return write("one\n");
      case 2: case 4: return read();
      case 3: return write("one\ntwo\n");
      case 5: return write("one\ntwo\nthree\n");
      case 6: {
        await until(async () => (await adapter.read(state.ref!)).turns.some(turn => turn.notice === "execution-reminder"));
        return read();
      }
      case 7: {
        // The call that carries the reminder: the round ends before it is answered.
        state.carrying.resolve();
        await new Promise<void>(resolve => { if (init.signal?.aborted) resolve(); else init.signal?.addEventListener("abort", () => resolve(), { once: true }); });
        return cogniaModelResponse("Too late.");
      }
      default: return cogniaModelResponse("Done.");
    }
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a91", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    executionReminders: () => ({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { enabled: true, appends: 2, min_bytes: 1 } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  let adapter = await open();
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  let approving = true;
  void (async () => {
    while (approving) {
      for (const review of queue.list("board", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "owner" }).catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })();
  t.after(() => { approving = false; });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: project, realpath_verified: true } };
  const session = await adapter.createSession({ ...owner, title: "Notes" });
  const role: NonNullable<AgentStartRequest["role"]> = { role_id: "writer", execution: "text-edit", host_tools: ["read-file", "write"],
    prompts: [resolvedPrompt("base", "You keep the notes the person asks for.", { layer: "base" })] };
  const start = async (task: string) => {
    const handle = await adapter.start({ ...owner, session, role_id: "writer", task, role, queued: "carry" },
      { beforeDispatch: modelDispatch(() => undefined, () => undefined, () => undefined) });
    state.ref = handle.ref;
    return handle.ref;
  };
  const living = COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.living-document")!.body.slice(0, 40);
  return { get adapter() { return adapter; }, reopen: async () => { await adapter.close(); adapter = await open(); }, session, start, state, bodies, living };
}

test("62-4B-1f: a reminder in a call the round never got the answer to does not wait in the session's queue, nor ride into the next round", { timeout: 60_000 }, async t => {
  const round = await reminderRound(t);
  const first = await round.start("Keep notes.md");
  await round.state.carrying.promise;
  assert.ok(round.bodies.at(-1)!.includes(round.living), "the reminder went into the call");
  await round.adapter.control(first, { kind: "stop" });
  const view = await until(async () => ended(await round.adapter.read(first)));
  assert.notEqual(view.phase, "completed");
  const note = view.turns.find(turn => turn.notice === "execution-reminder")!;
  assert.ok(note.steer, "the reminder is an input of the round");
  // Taken back from the queue the runtime put it in when the round ended, not only left out of what pages read.
  assert.deepEqual(await until(async () => {
    const located = await round.adapter.inputs!.read!({ session_id: first.session_id, input_id: note.steer!.id });
    return located?.state === "queued" ? undefined : located;
  }), { state: "withdrawn", ref: { session_id: first.session_id, input_id: note.steer!.id } });
  assert.ok(!((await round.adapter.readSession(round.session)).queued_inputs ?? []).some(input => input.text.includes(round.living)), "no page shows it waiting");
  const from = round.bodies.length;
  const second = await round.start("Go on with notes.md");
  assert.ok(await until(async () => ended(await round.adapter.read(second))));
  const next = round.bodies.slice(from);
  assert.ok(next.length > 0 && next.every(body => !body.includes(round.living)), "the next round's requests do not carry it");
  assert.ok(!(await round.adapter.read(second)).turns.some(turn => turn.steer && turn.notice === "execution-reminder"), "the next round took no reminder in");
});

test("62-4B-1f: after the Home stopped under the round, the reminder the runtime puts back in the queue is not listed or carried either", { timeout: 60_000 }, async t => {
  const round = await reminderRound(t);
  const first = await round.start("Keep notes.md");
  await round.state.carrying.promise;
  await round.reopen();
  const { runs } = await round.adapter.recovery!.inspect(round.session);
  const cut = runs.find(run => run.run_id === first.run_id);
  if (cut) await round.adapter.recovery!.close(round.session, first.run_id, cut.version);
  assert.ok(!((await round.adapter.readSession(round.session)).queued_inputs ?? []).some(input => input.text.includes(round.living)), "no page shows it waiting");
  const from = round.bodies.length;
  const second = await round.start("Go on with notes.md");
  const view = await until(async () => ended(await round.adapter.read(second)));
  assert.ok(round.bodies.slice(from).every(body => !body.includes(round.living)), "the next round's requests do not carry it");
  assert.ok(!view.turns.some(turn => turn.steer && turn.notice === "execution-reminder"), "the next round took no reminder in");
});
