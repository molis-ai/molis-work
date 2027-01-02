// A conversation whose work another AI looks over before it ends (115-8), on the real Node Host: both AIs are scripts of one loopback model, told
// apart by the tool a look hands its result in with. Commands are real processes in the real command sandbox.
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentConversationDeclaration, AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentRunRef, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentLookWish } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { lookerFor } from "@molis-ai/molis-work-service-agent-host/testing";
import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import type { Turn } from "./after-write-round.ts";
import { declaredPrompts } from "./agent-prompts.js";
import { sameProjectBoards } from "./board-permission.js";
import { testPermissionService } from "./test-permissions.js";

const OWNER = { project_id: "board", plugin_id: "6f0f6c1e-54f0-4f5e-9a44-0d2f7a2b8c11", install_id: "installed", actor_id: "user" };
export interface Sent { readonly messages: readonly unknown[]; readonly tools?: readonly { readonly name: string }[]; readonly system?: unknown }
/** What an AI answers next; a function answers once it has seen what it was sent, and may take its time. */
export type Next = Turn | ((sent: Sent) => Turn | Promise<Turn>);
export const handIn = (findings: readonly object[], more: object = {}): Turn => ({ tool: "submit-result", input: { findings, covered: "The changed files.", unverified: [], ...more } });
export const finding = (more: object = {}) => ({ file: "a.txt", line: 1, problem: "It says one.", effect: "The reader is told the wrong number.", evidence: "Line 1 reads one.", ...more });

function reply(turn: Turn, number: number): Response {
  if ("broken" in turn) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no" } }), { status: 400, headers: { "content-type": "application/json" } });
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  const steps = "all" in turn ? turn.all : "tool" in turn ? [turn] : [];
  emit("message_start", { message: { id: `message-${number}`, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  steps.forEach((step, index) => {
    emit("content_block_start", { index, content_block: { type: "tool_use", id: step.id ?? `call-${number}-${index}`, name: step.tool, input: {} } });
    emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(step.input) } });
    emit("content_block_stop", { index });
  });
  if ("text" in turn) {
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: turn.text } });
    emit("content_block_stop", { index: 0 });
  }
  emit("message_delta", { delta: { stop_reason: steps.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

export async function lookedOver(t: TestContext, setup: { /** What the AI that does the work answers, and what the one that looks over it does. */ readonly does: readonly Next[]; readonly looks?: readonly Next[];
  readonly files?: Readonly<Record<string, string>>; readonly tier?: "cautious" | "efficient";
  /** Whether the person has it done, as the workbench reads it from their settings. */ readonly looksWanted?: () => boolean;
  /** Asked before a round of the plugin's may start, as the workbench asks whether it may still run Agents here. */ readonly mayStart?: () => void;
  /** What the plugin writes of it; `null`: nothing. Left out: the one line that is enough. */
  readonly declares?: AgentConversationDeclaration["second_look"] | null; readonly roles?: readonly AgentRoleDeclaration[];
  /** A real model answers instead (`scripts/evaluation/second-look.mts`): the service's own answer to what was sent, or nothing where the script still does. */
  readonly live?: { readonly model: string; readonly prompts?: Parameters<AgentHost["start"]>[2]["prompts"]; readonly reply_language?: Parameters<AgentHost["start"]>[2]["reply_language"]; answer(body: string, look: boolean): Promise<Response> | undefined } }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "second-look-"))), project = join(root, "project");
  await mkdir(project);
  for (const [path, text] of Object.entries(setup.files ?? {})) { await mkdir(dirname(join(project, path)), { recursive: true }); await writeFile(join(project, path), text); }
  const doing: Sent[] = [], looking: Sent[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const sent = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as Sent;
    const look = sent.tools?.some(tool => tool.name === "submit-result") === true, [seen, script] = look ? [looking, setup.looks ?? []] : [doing, setup.does];
    seen.push(sent);
    const live = setup.live?.answer(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array), look);
    if (live) return live;
    const next = script[seen.length - 1] ?? { text: "Done." };
    return reply(typeof next === "function" ? await next(sent) : next, doing.length + looking.length);
  }, undefined, { looks: "scripted" });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: setup.tier === "cautious" ? [OWNER.project_id] : [] }) });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.second-look.test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), reviewQueue: queue,
    checks: { workspaceAt: async (_project, path) => path === project ? "app" : undefined, foldersOf: async () => [{ workspace_id: "app", canonical_path: project }] },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: setup.live?.model ?? "fixture", credential_ref: "test" }), resolveCredential: () => "test-only" });
  const adapter = await open();
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const prompts = setup.live ? declaredPrompts : homePrompts(root), hostOf = (over: typeof adapter) => { const host = new AgentHost({ reviews: queue, prompts }); host.register(over); return host; };
  const host = hostOf(adapter);
  const folder = { workspace_id: "app", canonical_path: project };
  const roles = setup.roles ?? [{ role_id: "builder", name: "Builder", execution: "operate" as const, prompts: [], host_tools: ["read-file", "write", "run-command"] }];
  const authority = { manifest: { roles: [...roles], conversation: { role_id: "builder", ...(setup.declares === null ? {} : { second_look: setup.declares ?? {} }) } }, prompts: setup.live?.prompts ?? [], ...(setup.live?.reply_language ? { reply_language: setup.live.reply_language } : {}), authorizedDirectories: [project], ...(setup.mayStart ? { assertMayStart: setup.mayStart } : {}), ...(setup.looksWanted ? { looksWanted: setup.looksWanted } : {}),
    directories: { revision: "1", default: folder, folders: [{ ...folder, access: "read_write" as const }], instructions_trusted: true } };
  const session: AgentSessionRef = await host.createSession("prologue", { ...OWNER, title: "Notes" }, authority);
  const until = async <T>(read: () => T | Promise<T>, what: string, tries = 400): Promise<NonNullable<T>> => {
    for (let i = 0; i < tries; i++) { const found = await read(); if (found) return found as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
    throw new Error(`not reached: ${what}`);
  };
  return {
    project, queue, adapter, session, doing, looking, until, owner: OWNER,
    /** The person asks for something in their own words, of the role that does the work or another. `over`: the Host as it came back (`again`). */
    ask(text: string, role_id = "builder", over = adapter) {
      const at = over === adapter ? host : hostOf(over);
      const original_input = { input_id: randomUUID(), text, written_by: "person" as const, occurred_at: new Date().toISOString() };
      return at.start("prologue", { ...OWNER, session, directory: { canonical_path: project, realpath_verified: true }, role_id, task: text, queued: "carry", original_input },
        { ...authority, original_input: { ...original_input, install_id: OWNER.install_id } }).then(({ ref }) => ref);
    },
    /** The round's end. Writes the person is asked about are allowed on the way. */
    ended: (ref: AgentRunRef, tries?: number) => until(async () => {
      for (const review of queue.list(OWNER.project_id, "pending")) if (review.document.kind === "text-edit") await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }).catch(() => undefined);
      const view = await adapter.read(ref);
      return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : null;
    }, "the round's end", tries),
    look: (ref: AgentRunRef) => adapter.secondLook(ref),
    /** The person has the work of a round that is over looked over. Answers once that has begun. */
    lookOver: async (ref: AgentRunRef, wish: AgentLookWish = {}, over = adapter) => over.lookOver(ref, (await lookerFor(over === adapter ? host : hostOf(over), OWNER, session, ref, authority))!, wish),
    /** The Host stopped and started again. */
    async again() { await adapter.close(); const next = await open(); t.after(() => next.close()); return next; },
    /** The Host killed in the middle of what it was at, and started again: it finds what was on disk then. The round it left is closed, as the person does on its card. */
    async killed() {
      const sdk = join(root, "sdk"), then = join(root, "then");
      await cp(sdk, then, { recursive: true });
      await adapter.close();
      await rm(sdk, { recursive: true });
      await rename(then, sdk);
      const next = await open();
      t.after(() => next.close());
      for (let { runs } = await next.recovery!.inspect(session); runs.length;) ({ runs } = await next.recovery!.close(session, runs[0]!.run_id, runs[0]!.version));
      return next;
    },
  };
}
