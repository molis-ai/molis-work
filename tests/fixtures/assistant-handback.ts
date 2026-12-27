import { roundEvent } from "./round-parts.js";
import { declaredPrompts } from "./agent-prompts.js";
import assert from "node:assert/strict";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalSpace } from "./assistant-partition.js";
import type { TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { reply } from "./fixture-replies.js";
import { answeringTitles } from "./background-calls.js";
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./test-permissions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * One Home: a parent that delegates the given sub-tasks and ends its round, children held until released, and every
 * model request the parent's later rounds make. `authority` may refuse a start (a revoked scope, a Host gone away).
 */
export async function handbackFixture(t: TestContext, name: string, children: string[], options: { refuse?: () => string | undefined; assertChildCurrent?: () => void;
  /** What a released child calls before its draft, one per model request; `said` is its whole context. */
  childCalls?: Array<(said: string) => Parameters<typeof reply>[0]>;
  /** What the parent's later model requests are answered with, by number: a call, or its last words held half-way until `held`. */
  laterReply?: (n: number) => { call: Parameters<typeof reply>[0] } | { held: Promise<void> } | undefined;
  /** What the parent calls once its parts are handed out, one per model request. */
  laterCalls?: Array<(said: string) => Parameters<typeof reply>[0]> } = {}) {
  const home = await mkdtemp(join(tmpdir(), `molis-handback-${name}-`));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "board", storage_key: "memory:project" };
  const releases = new Map(children.map(title => [title, Promise.withResolvers<void>()]));
  const running = new Map(children.map(title => [title, Promise.withResolvers<void>()]));
  const later: string[] = [], failing = new Set<string>();
  let parentStep = 0;
  const parentScript = [...children.map(title => () => reply({ name: "delegate-work", input: { title, brief: `起草「${title}」。`, acceptance: "一段话" } })),
    () => reply(undefined, "已交给子任务，它们还在做，做完我再汇总。")];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const body = JSON.parse(raw), said = JSON.stringify(body.messages);
    if (roundEvent(said)?.source === "delegation") {
      const title = children.find(item => said.includes(`起草「${item}」`))!;
      running.get(title)!.resolve();
      await Promise.race([releases.get(title)!.promise, new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))]);
      if (failing.has(title)) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "refused" } }), { status: 400, headers: { "content-type": "application/json" } });
      const call = options.childCalls?.shift();
      return call ? reply(call(said)) : reply(undefined, `「${title}」的草稿：三句话。`);
    }
    if (parentStep < parentScript.length) return parentScript[parentStep++]!();
    later.push(raw);
    const call = options.laterCalls?.shift();
    if (call) return reply(call(said));
    const next = options.laterReply?.(later.length), words = next && "call" in next ? reply(next.call) : reply(undefined, "已核对子任务的结果，汇总好了。");
    if (!next || "call" in next) return words;
    const whole = await words.text(), half = whole.indexOf("event: content_block_stop"), bytes = new TextEncoder();
    return new Response(new ReadableStream({ async start(out) { out.enqueue(bytes.encode(whole.slice(0, half))); await next.held; out.enqueue(bytes.encode(whole.slice(half))); out.close(); } }), { headers: words.headers });
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: `be1771d4-198c-4b0a-ac9f-c3ce5688b8a1${name}`, appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const services: AssistantService[] = [];
  /** Runs before the parent's start is authorised (a sub-task's start is not held): a test holds a start here. */
  const hooks: { beforeAuthority?: () => Promise<void> } = {};
  // The work's root on its graph: what it waits for and what goes on after (specs/prologue-adoption §6.0n).
  const nodes = () => adapter.collaboration!.boards!.read(store.get("web-user", sent.work.work_id).taskboard_id!);
  const root = async () => (await nodes()).find(node => node.node_id === "work")!;
  const open = (): AssistantService => {
    const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
      authority: async work => {
        if (!work.delegated_by) await hooks.beforeAuthority?.();
        const refused = options.refuse?.(); if (refused) throw new ActionError("actions.forbidden", refused, { text_key: "" }); const authority = assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work));
        const checkChild = options.assertChildCurrent;
        return work.delegated_by && checkChild ? { ...authority, assertBeforeDispatch() {
          authority.assertBeforeDispatch?.(); checkChild();
        } } : authority; },
      projectTitle: async () => "项目" }, "web-user");
    services.push(service);
    return service;
  };
  const service = open();
  t.after(async () => { for (const opened of services) opened.continuations.close(); for (const release of releases.values()) release.resolve(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); });
  const sent = await service.send({ text: "把这两段分给子任务起草，做完汇总", request_id: `req-${name}` }, { project_ref: project });
  assert.ok(sent.run_id && sent.work.session_id);
  const ended = Promise.withResolvers<void>();
  const unsubscribe = adapter.observe({ run_id: sent.run_id, session_id: sent.work.session_id }, view => {
    if (view.phase === "completed") ended.resolve();
    else if (isTerminalAgentPhase(view.phase)) ended.reject(new Error("Parent ended with " + view.phase));
  });
  try { await Promise.all([ended.promise, ...[...running.values()].map(child => child.promise)]); }
  finally { unsubscribe(); }
  const started = await service.read(sent.work.work_id);
  assert.equal(started.work.state, "completed");
  assert.deepEqual(started.delegated?.map(child => child.state), children.map(() => "running"));
  return { service, store, adapter, hooks, open, root, nodes, parentId: sent.work.work_id, children: started.delegated!, release: (title: string) => releases.get(title)!.resolve(), fail: (title: string) => { failing.add(title); releases.get(title)!.resolve(); }, later, rounds: () => store.rounds(sent.work.work_id) };
}
