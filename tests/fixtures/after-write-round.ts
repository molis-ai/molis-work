// A round with the person's checks on the real Node Host (115-3): the model is a script (one Anthropic-compatible reply per request), the checks
// are real processes in the real command sandbox, and the person answers the reviews.
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentCheckInput, AgentChecksChange, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptDispatch } from "../../horizontal/agent-host/dist/model-dispatch.js";
import { folderState, homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentReviewQueue, createPrologueNodeAdapter, modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./test-permissions.js";

/** Checks run in the command sandbox: macOS has it, and so does CI's Linux. */
export const LIMIT = { timeout: 60_000, skip: process.platform !== "darwin" && !(process.platform === "linux" && process.env.CI) && "no system sandbox on this platform" };
export type Turn = { readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly id?: string } | { readonly text: string; /** As it streams, one delta each. */ readonly pieces?: readonly string[] } | { readonly all: readonly Extract<Turn, { tool: string }>[] } | { /** The model refuses the request. */ readonly broken: true };
/** What the model answers once it has read the results before it. */
type Reading = (result: (callId: string) => string | undefined) => Turn;
export const write = (path: string, text: string, id?: string): Extract<Turn, { tool: string }> => ({ tool: "write", input: { path, text }, ...(id ? { id } : {}) });
/** In one piece, or streamed in several. */
export const say = (...pieces: readonly string[]): Turn => ({ text: pieces.join(""), pieces });
export const run = (command: string, id?: string): Extract<Turn, { tool: string }> => ({ tool: "run-command", input: { executable: "bash", argv: ["-c", command] }, ...(id ? { id } : {}) });
/** Several steps in one reply. */
export const together = (...all: readonly Extract<Turn, { tool: string }>[]): Turn => ({ all });

export const OWNER = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" };
/** Another project the same folder belongs to. */
export const NEIGHBOUR = "next-door";
const until = async <T>(read: () => T | Promise<T>, what: string, limit = 400): Promise<NonNullable<T>> => {
  for (let i = 0; i < limit; i++) { const result = await read(); if (result) return result as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`not reached: ${what}`);
};

/** The person at their own workbench: what the settings page's calls carry once the door has let them in. */
export const PERSON = { actor_id: "user", project_id: OWNER.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"], beforeEffect: async () => {} } as unknown as ActionExecutionContext;

export async function afterWriteRound(t: TestContext, setup: { readonly checks?: readonly AgentCheckInput[]; readonly tier?: "cautious" | "efficient"; /** Files the folder has before the round, by path. */ readonly files?: Readonly<Record<string, string>>; readonly git?: boolean; readonly turns: readonly (Turn | Reading)[];
  /** How far the round's role may act; absent, it only edits. */
  readonly execution?: "text-edit" | "operate";
  /** A folder inside the round's own that is linked to the project too. */
  readonly inner?: string;
  /** The Host starts again once `checks` are kept and the repository's are turned on: it holds nothing of them in hand. */
  readonly restarted?: true;
  /** Waited for whenever the folder is gone through. */
  readonly listing?: () => Promise<void>;
  /** The conversation has the person see every change, as the Assistant's do. */
  readonly each?: true;
  /** The round's own check before anything leaves for it (its plugin instance, its Character), as the Host gives it to `start`; absent, nothing is checked. */
  readonly beforeDispatch?: () => void | Promise<void> }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "after-write-"))), project = join(root, "project");
  await mkdir(project);
  for (const [path, text] of Object.entries(setup.files ?? {})) { await mkdir(dirname(join(project, path)), { recursive: true }); await writeFile(join(project, path), text); }
  if (setup.git) execFileSync("git", ["init", "-q"], { cwd: project });
  const requests: Array<{ messages: unknown[]; tools?: Array<{ name: string }> }> = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    const next = setup.turns[requests.length - 1] ?? say("done"), turn = typeof next === "function" ? next(result) : next, events: string[] = [], number = requests.length;
    if ("broken" in turn) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no" } }), { status: 400, headers: { "content-type": "application/json" } });
    const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: `message-${number}`, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
    const steps = "all" in turn ? turn.all : "tool" in turn ? [turn] : [];
    steps.forEach((step, index) => {
      emit("content_block_start", { index, content_block: { type: "tool_use", id: step.id ?? `call-${number}-${index}`, name: step.tool, input: {} } });
      emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(step.input) } });
      emit("content_block_stop", { index });
    });
    if ("text" in turn) {
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      for (const text of turn.pieces ?? [turn.text]) emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
      emit("content_block_stop", { index: 0 });
    }
    emit("message_delta", { delta: { stop_reason: steps.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  let listed = 0;
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: setup.tier === "efficient" ? [] : ["board"] }) });
  let authorized = true, failing = 0;
  const open = (queue: AgentReviewQueue) => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.after-write.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "test" }), resolveCredential: () => "test-only",
    checks: { foldersOf: async () => [{ workspace_id: "app", canonical_path: project }, ...(setup.inner ? [{ workspace_id: "inner", canonical_path: join(project, setup.inner) }] : [])],
      workspaceAt: async (projectId, path) => { if (failing > 0) { failing -= 1; throw new Error("database is locked"); } return authorized && (projectId === OWNER.project_id || projectId === NEIGHBOUR) && path === project ? "app" : undefined; }, folderState: async folder => { listed += 1; await setup.listing?.(); return folderState(folder); } } });
  const at = { project_id: OWNER.project_id, workspace_id: "app", folder: project, read_only: false };
  if (setup.restarted) {
    const before = await open(new AgentReviewQueue({ permissions: queue.permissions })), desk = before.checks!;
    for (const check of setup.checks ?? []) await desk.change(at, PERSON, { save: check, shared: false });
    const shown = (await desk.read(at)).checks.filter(row => row.unseen).map(row => row.check_id);
    if (shown.length) await desk.change(at, PERSON, { decide: shown, shown });
    await before.close();
  }
  const adapter = await open(queue);
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const change = (what: AgentChecksChange) => adapter.checks!.change(at, PERSON, what);
  if (!setup.restarted) for (const check of setup.checks ?? []) await change({ save: check, shared: false });
  const directory = { canonical_path: project, realpath_verified: true };
  const directories = setup.each ? { directories: { review_each_change: true as const, directories_revision: "r1", default: "app", read_write: ["app"], read: [], execution: { kind: "folder" as const, workspace_id: "app" } } } : {};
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
    project, queue, adapter, requests, session, result, prompts, at, change,
    /** The Host stopped and started again, with a queue that holds nothing of what was asked before. */
    async again() {
      await adapter.close();
      const fresh = new AgentReviewQueue({ permissions: queue.permissions }), next = await open(fresh);
      t.after(() => next.close());
      return { adapter: next, queue: fresh };
    },
    /** How often the whole folder was gone through. */
    listings: () => listed,
    /** Another conversation of the same project. */
    another: () => adapter.createSession({ ...OWNER, title: "another" }),
    /** The list as the person reads it now. */
    checks: () => adapter.checks!.read(at),
    /** What the checks of a round did, by its own record. */
    ran: async (ref: Parameters<typeof adapter.read>[0]) => (await adapter.read(ref)).checks?.runs ?? [],
    /** The next times the project is asked for its folder, it cannot say. */
    fail(times: number) { failing = times; },
    /** Takes the project's authorization of the workspace back (or gives it again). */
    authorize(value: boolean) { authorized = value; },
    /** Starts a round; `turns` raises the round's tool turns above the default of 8. */
    start: (tools: readonly string[] = ["read-file", "write"], turns?: number, in_session = session, queued?: "carry") => {
      const dispatch = promptDispatch(prompts, OWNER.plugin_id);
      return adapter.start({ ...OWNER, directory, session: in_session, task: "Write the files.", role_id: "writer",
        role: { role_id: "writer", execution: setup.execution ?? "text-edit", prompts: [], host_tools: [...tools], ...directories }, ...(turns ? { budget: { max_turns: turns } } : {}), ...(queued ? { queued } : {}) },
      { beforeDispatch: modelDispatch(() => setup.beforeDispatch?.(), dispatch.sent, dispatch.select) });
    },
    /** The next review not yet answered, of this kind. */
    pending: (kind: AgentReviewRequest["document"]["kind"], seen: ReadonlySet<string> = new Set()) =>
      until(() => queue.list(OWNER.project_id, "pending").find(row => row.document.kind === kind && !seen.has(row.review_id)), `a pending ${kind} review`),
    pendingNow: () => queue.list(OWNER.project_id, "pending"),
    approve: (review: AgentReviewRequest, remember?: "permanent") => queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user", ...(remember ? { remember } : {}) }),
    reject: (review: AgentReviewRequest) => queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "user" }),
    /** The round's end, with every change to a file allowed on the way: what is looked at then is the checks. */
    written: (ref: Parameters<typeof adapter.read>[0]) => until(async () => {
      for (const review of queue.list(OWNER.project_id, "pending")) if (review.document.kind === "text-edit") await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }).catch(() => undefined);
      const view = await adapter.read(ref);
      return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : null;
    }, "the round's end"),
    ended: (ref: Parameters<typeof adapter.read>[0]) => until(async () => { const view = await adapter.read(ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : null; }, "the round's end"),
    until,
  };
}
