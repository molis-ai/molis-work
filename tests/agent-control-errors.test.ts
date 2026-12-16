import { agentPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities as agent, type AgentRunControl, type AgentRunRef, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PrologueAgentAdapter, type PrologueEvent, type PrologueRuntimePort } from "@molis-ai/molis-work-service-agent-host";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { readWorkbenchText } from "../apps/local-host/dist/ui-error-words.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createPrologueError } = await import(requireSdk.resolve("@prologue/sdk")) as { createPrologueError(code: string, message: string): Error & { code: string } };

/**
 * A run control's failure reaches the caller in Agent words: the SDK's own codes are mapped in one place, an unmapped one is
 * `agent.control_failed`, and a Molis refusal passes through as it is. `details.runtime_code` is for diagnostics only.
 */

type Answer = (run: AgentRunRef, answer: Extract<AgentRunControl, { kind: "answer" }>) => Promise<"delivered" | "queued">;

async function adapterFor(options: { answer?: Answer; stop?: () => void } = {}) {
  const listeners = new Set<(event: PrologueEvent) => void>();
  const runtime: PrologueRuntimePort = {
    sessions: { create: async () => ({ ref: { id: "session-1" } }) },
    async startAgentRun() {
      return {
        run: { ref: { id: "run-1" }, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, async cancel() {} },
        control: {
          state: "running",
          stop() { options.stop?.(); }, pause() {}, resume() {}, async steer() { return { steerId: "steer-1", replayed: false }; },
          subscribe() { return () => {}; },
        },
      };
    },
    async shutdown() { return {}; },
  };
  const adapter = new PrologueAgentAdapter({
    runtime,
    modelConfiguration: async () => ({ protocol: "anthropic-messages", endpoint: "https://x.test", model: "m", credential_ref: "c" }),
    ...(options.answer ? { answerPending: options.answer } : {}),
  });
  const owner = { project_id: DEMO_PROJECT_ID, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "coding-test", actor_id: "web-user" };
  await adapter.createSession({ ...owner, title: "t", directory: { canonical_path: "/tmp/ws", realpath_verified: true } });
  const handle = await adapter.start({
    ...owner, session: { session_id: "session-1", runtime_id: "prologue" }, task: "看看这段代码", role_id: "reader",
    directory: { canonical_path: "/tmp/ws", realpath_verified: true },
    role: { role_id: "reader", execution: "read-only", prompts: [agentPrompt("p", "b")], host_tools: [] },
  } as AgentStartRequest);
  for (const listener of listeners) listener({ type: "awaiting-input", pendingRef: { id: "q1", revision: 1 }, kind: "text", why: "重试几次？" });
  return { adapter, ref: handle.ref };
}

const answer = { kind: "answer" as const, pending_id: "q1", pending_revision: 1, text: "三次" };
const refusal = async (control: Promise<void>) => { try { await control; } catch (error) { return error as ActionError; } assert.fail("the control was expected to be refused"); };

test("a raw SDK PENDING_* code never reaches the caller: a closed or expired question is agent.pending_not_open", async () => {
  const cases = [
    ["PENDING_ALREADY_SETTLED", "agent.pending_not_open", "common.agent.question.closed"],
    ["PENDING_EXPIRED", "agent.pending_not_open", "workbench.agent-host.error.question-expired"],
    ["PENDING_KIND_MISMATCH", "agent.control_failed", "common.error.internal"],
  ] as const;
  for (const [code, expected, key] of cases) {
    const sdkError = createPrologueError(code, "sdk words");
    const item = await adapterFor({ answer: async () => { throw sdkError; } });
    const error = await refusal(item.adapter.control(item.ref, answer));
    assert.ok(error instanceof ActionError, code);
    assert.match(error.code, /^agent\./, `${code} reaches the caller as an Agent code`);
    assert.equal(error.details?.runtime_code, code, "the SDK code is kept for diagnostics");
    assert.equal(error.cause, sdkError);
    assert.equal(error.code, expected, code);
    assert.equal(error.text_key, key, code);
  }
});

test("BL-156: the three refusals of a round parked at a restart reach the caller as agent.session_busy, in the person's words", async () => {
  const words: Record<string, string> = {
    SESSION_RECOVERY_BUSY: "workbench.agent-host.error.session-recovering",
    SESSION_RUN_PARKED: "workbench.agent-host.error.session-awaiting-answer",
    SESSION_HISTORY_UNAVAILABLE: "workbench.agent-host.error.session-history-unavailable",
  };
  for (const [code, key] of Object.entries(words)) {
    const sdkError = createPrologueError(code, "sdk words");
    const item = await adapterFor({ answer: async () => { throw sdkError; } });
    const error = await refusal(item.adapter.control(item.ref, answer));
    assert.equal(error.code, "agent.session_busy", code);
    assert.equal(error.kind, "conflict", `BL305-BUSY-01: ${code} is a state conflict`);
    assert.equal(error.text_key, key, code);
    assert.equal(error.details?.runtime_code, code);
  }
});

test("BL305-BUSY-02 Agent busy reaches the production Coding HTTP failure route as 409", async () => {
  const root = await mkdtemp(join(tmpdir(), "coding-agent-busy-http-")), dbPath = join(root, "project.db");
  const sdkError = createPrologueError("SESSION_RECOVERY_BUSY", "SDK recovery is busy");
  let controls = 0, caught: unknown;
  const item = await adapterFor({ stop() { controls++; throw sdkError; } });
  seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath), sessions = codingSessions(root, DEMO_PROJECT_ID);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "busy", title: "恢复中的任务", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "busy", item.ref.session_id, new Date().toISOString());
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  const host = withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      const input = args as [AgentRunRef, AgentRunRef, AgentRunControl];
      if (definition.capability_id === agent.readSession.capability_id) return await item.adapter.readSession(input[0] as unknown as Parameters<typeof item.adapter.readSession>[0]) as Output;
      if (definition.capability_id === agent.readRun.capability_id) return await item.adapter.read(input[1]) as Output;
      if (definition.capability_id === agent.controlRun.capability_id) {
        try { return await item.adapter.control(input[1], input[2]) as Output; } catch (error) { caught = error; throw error; }
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host)
    .catch(error => { response.writeHead(500); response.end(String(error)); }); });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const before = await item.adapter.read(item.ref);
    const response = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/busy/control`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ run_id: item.ref.run_id, kind: "stop" }),
    });
    const body = await response.json();
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.code, "agent.session_busy"); assert.equal(body.error, readWorkbenchText("workbench.agent-host.error.session-recovering", "zh"));
    assert.ok(caught instanceof ActionError); assert.equal(caught.kind, "conflict");
    assert.equal(caught.text_key, "workbench.agent-host.error.session-recovering");
    assert.equal(caught.cause, sdkError); assert.equal(caught.details?.runtime_code, "SESSION_RECOVERY_BUSY");
    assert.equal(controls, 1, "the route reached the real adapter's control, with no retry or replacement failure");
    const after = await item.adapter.read(item.ref);
    assert.equal(after.phase, before.phase); assert.equal(after.ended_at, before.ended_at);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); await item.adapter.close(); store.close(); await rm(root, { recursive: true, force: true });
  }
});

test("an SDK error the table does not list, or a plain failure, reaches the caller as agent.control_failed", async () => {
  const sdkError = createPrologueError("RUNTIME_NOT_READY", "not ready");
  const sdk = await adapterFor({ answer: async () => { throw sdkError; } });
  const unlisted = await refusal(sdk.adapter.control(sdk.ref, answer));
  assert.equal(unlisted.code, "agent.control_failed");
  assert.equal(unlisted.kind, "internal");
  assert.equal(unlisted.text_key, "common.error.internal");
  assert.equal(unlisted.cause, sdkError);
  assert.equal(unlisted.details?.runtime_code, "RUNTIME_NOT_READY");

  const plain = new Error("socket closed");
  const item = await adapterFor({ stop: () => { throw plain; } });
  const stopped = await refusal(item.adapter.control(item.ref, { kind: "stop" }));
  assert.equal(stopped.code, "agent.control_failed", "every control maps once, not only the answer");
  assert.equal(stopped.text_key, "common.error.internal", "a plain failure's words are not shown to the person");
  assert.equal(stopped.cause, plain);
  assert.equal(stopped.details, undefined, "a failure that is not the SDK's carries no runtime code");
});

test("a Molis refusal passes through unchanged", async () => {
  const own = new ActionError("agent.answer_invalid", "请填写原问题的文字回答", { kind: "invalid" });
  const item = await adapterFor({ answer: async () => { throw own; } });
  assert.equal(await refusal(item.adapter.control(item.ref, answer)), own);
  const unwired = await adapterFor();
  assert.equal((await refusal(unwired.adapter.control(unwired.ref, answer))).code, "agent.capability_unavailable");
});
