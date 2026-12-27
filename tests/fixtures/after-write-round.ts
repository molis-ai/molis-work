// A Coding round with after-write checks on the real Node Host (specs/prologue-adoption §6.0p, A2-2): the model is a script
// (one Anthropic-compatible reply per request), the checks are real processes, and the person answers the reviews.
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AgentReviewRequest, AgentWriteChecker } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptDispatch } from "../../horizontal/agent-host/dist/model-dispatch.js";
import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentReviewQueue, createPrologueNodeAdapter, modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./test-permissions.js";

export type Turn = { readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly id?: string } | { readonly text: string };
/** What the model answers once it has read the results before it. */
type Reading = (result: (callId: string) => string | undefined) => Turn;
export const write = (path: string, text: string, id?: string): Turn => ({ tool: "write", input: { path, text }, ...(id ? { id } : {}) });
export const say = (text: string): Turn => ({ text });

const OWNER = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" };
const until = async <T>(read: () => T | Promise<T>, what: string, limit = 400): Promise<NonNullable<T>> => {
  for (let i = 0; i < limit; i++) { const result = await read(); if (result) return result as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`not reached: ${what}`);
};

/** A checker as the person saves it, with the working directory the store keeps. */
export const kept = (checker: AgentWriteChecker) => ({ cwd: ".", ...checker });

export async function afterWriteRound(t: TestContext, setup: { readonly checkers?: readonly AgentWriteChecker[]; readonly turns: readonly (Turn | Reading)[];
  /** The round's own check before anything leaves for it (its plugin instance, its Character), as the Host gives it to `start`; absent, nothing is checked. */
  readonly beforeDispatch?: () => void | Promise<void> }) {
  const root = await mkdtemp(join(tmpdir(), "after-write-")), project = join(root, "project");
  await mkdir(project);
  const requests: Array<{ messages: unknown[]; tools?: Array<{ name: string }> }> = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    const next = setup.turns[requests.length - 1] ?? say("done"), turn = typeof next === "function" ? next(result) : next, events: string[] = [], number = requests.length;
    const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: `message-${number}`, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
    if ("tool" in turn) {
      emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: turn.id ?? `call-${number}`, name: turn.tool, input: {} } });
      emit("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(turn.input) } });
    } else {
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: turn.text } });
    }
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: "tool" in turn ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) });
  let authorized = true;
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.after-write.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "test" }), resolveCredential: () => "test-only",
    checks: { workspaceAt: async (projectId, path) => authorized && projectId === OWNER.project_id && path === project ? "app" : undefined } });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  if (setup.checkers?.length) await adapter.writeCheckers.save(OWNER.project_id, "app", 0, setup.checkers.map(kept));
  const directory = { canonical_path: project, realpath_verified: true };
  const session = await adapter.createSession({ ...OWNER, title: "after-write checks" });
  /** The text of the tool result the model got back for this call, in the request that followed it. */
  const result = (callId: string): string | undefined => {
    for (const request of requests) for (const message of request.messages as Array<{ content?: unknown }>) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) {
        if (block.type !== "tool_result" || block.tool_use_id !== callId) continue;
        return typeof block.content === "string" ? block.content : (block.content as Array<{ text?: string }>).map(part => part.text ?? "").join("");
      }
    }
    return undefined;
  };
  const prompts = homePrompts(root);
  return {
    project, queue, adapter, requests, session, result, prompts,
    /** Takes the project's authorization of the workspace back (or gives it again). */
    authorize(value: boolean) { authorized = value; },
    /** Starts a round; `turns` raises the round's tool turns above the default of 8. */
    start: (tools: readonly string[] = ["read-file", "write"], turns?: number) => {
      const dispatch = promptDispatch(prompts, OWNER.plugin_id);
      return adapter.start({ ...OWNER, directory, session, task: "Write the files.", role_id: "writer",
        role: { role_id: "writer", execution: "text-edit", prompts: [], host_tools: [...tools] }, ...(turns ? { budget: { max_turns: turns } } : {}) },
      { beforeDispatch: modelDispatch(() => setup.beforeDispatch?.(), dispatch.sent, dispatch.select) });
    },
    /** The next review not yet answered, of this kind. */
    pending: (kind: AgentReviewRequest["document"]["kind"], seen: ReadonlySet<string> = new Set()) =>
      until(() => queue.list(OWNER.project_id, "pending").find(row => row.document.kind === kind && !seen.has(row.review_id)), `a pending ${kind} review`),
    pendingNow: () => queue.list(OWNER.project_id, "pending"),
    approve: (review: AgentReviewRequest, remember?: "permanent") => queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user", ...(remember ? { remember } : {}) }),
    reject: (review: AgentReviewRequest) => queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "user" }),
    ended: (ref: Parameters<typeof adapter.read>[0]) => until(async () => { const view = await adapter.read(ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : null; }, "the round's end"),
    until,
  };
}
