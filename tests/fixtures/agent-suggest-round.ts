import { declaredPrompts } from "./agent-prompts.js";
// A per-action Agent round (frozen action_tools) whose role may suggest, against the real Prologue SDK with a scripted
// model: the round's two actions are plain views served by a counting client, so a test sees exactly what ran.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./test-permissions.js";

export const NOTES_WRITE: ActionView = { capability_id: "fixture.notes.write", operation: "command",
  provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true },
  action: { title: "Save a note", description: "Store a note in the project", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    output_schema: { type: "object", properties: { saved: { type: "string" } }, required: ["saved"] } } };
/** Discoverable by the same caller but not chosen for the round. */
export const NOTES_DELETE: ActionView = { ...NOTES_WRITE, capability_id: "fixture.notes.delete",
  action: { ...NOTES_WRITE.action, title: "Delete every note", description: "Remove all notes" } };
/** A read whose answer a test sets (`setAnswer`). */
export const NOTES_READ: ActionView = { ...NOTES_WRITE, capability_id: "fixture.notes.read", operation: "query",
  action: { ...NOTES_WRITE.action, title: "Read the notes", description: "Read notes and their sources", kind: "query", effect: "read",
    output_schema: { type: "object" } } };
export const refOf = (view: ActionView): ExactActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });

export async function until<T>(read: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error("Expected SDK state not reached");
}

/** One streamed model reply: a single tool call, or a closing text. */
export function reply(name?: string, input: unknown = {}): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: name ? { type: "tool_use", id: "call-" + Math.random().toString(36).slice(2), name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: name ? { type: "input_json_delta", partial_json: JSON.stringify(input) } : { type: "text_delta", text: "Finished." } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: name ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

type Body = { tools?: Array<{ name: string; description: string; input_schema: { properties?: Record<string, { enum?: string[] }> } }>; messages: unknown[] };
/** What the model does next, given the request it was sent; `undefined` closes the round with text. */
export type Turn = (body: Body) => Response | undefined;

export async function suggestRound(t: TestContext, budgets: Partial<typeof DEFAULT_ASSISTANT_BUDGETS> = {}) {
  const home = await mkdtemp(join(tmpdir(), "molis-agent-suggest-"));
  const turns: Turn[] = [], requests: Body[] = [];
  const counts = { invoked: 0, checked: 0 };
  let available: ActionView[] = [NOTES_WRITE, NOTES_DELETE];
  const written: unknown[] = [];
  let answer: unknown = { saved: "ran" };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as Body;
    requests.push(body);
    return turns.shift()?.(body) ?? reply();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const make = () => createPrologueNodeAdapter({ budgets: { ...DEFAULT_ASSISTANT_BUDGETS, ...budgets }, permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "497bc819-6ee3-4b9b-aaf4-246fb8b36d15", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  let adapter = await make(); host.register(adapter);
  const owner = { project_id: "project", plugin_id: "caller", install_id: "i", actor_id: "user" }, directory = { canonical_path: home, realpath_verified: true };
  const authority = (execution: "read-only" | "operate", hostTools: string[]): AgentStartAuthority => ({ authorizedDirectories: [home],
    manifest: { roles: [{ role_id: "writer", name: "Writer", execution, prompts: [], host_tools: hostTools }] },
    actions: async () => ({
      discover: async () => available,
      check: async (_ref: ExactActionReference, input: unknown) => {
        counts.checked++;
        if (typeof (input as { text?: unknown } | null)?.text !== "string") throw new ActionError("actions.input_invalid", "text must be a string", { text_key: "" });
      },
      invoke: async (ref: ExactActionReference, input: unknown) => { counts.invoked++; if (ref.capability_id !== NOTES_READ.capability_id) { written.push(input); return { saved: "ran" }; } return answer; },
    }) });
  const session = await adapter.createSession({ ...owner, title: "Suggestions" });
  return {
    home, queue, host, turns, requests, counts, owner, directory, session, authority,
    get adapter() { return adapter; },
    setAvailable(views: ActionView[]) { available = views; },
    /** What `NOTES_READ` answers with. */
    setAnswer(value: unknown) { answer = value; },
    /** The input of each change that ran. */
    written,
    pending: () => until(() => queue.list(owner.project_id, "pending")[0]),
    approve: (review: ReturnType<typeof queue.list>[number]) => queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }),
    start: (task: string, execution: "read-only" | "operate" = "operate", hostTools: string[] = ["suggest-action"], action_tools = [refOf(NOTES_WRITE)]) =>
      host.start("prologue", { ...owner, session, task, role_id: "writer", action_tools }, authority(execution, hostTools)),
    /** The same round through the capability gateway, as the Character given (none: every action). */
    startGateway: (task: string, execution: "read-only" | "operate" = "operate", hostTools: string[] = ["suggest-action"], action_tools?: ExactActionReference[]) => {
      const base = authority(execution, hostTools), request = { ...owner, session, task, role_id: "writer", action_gateway: true };
      if (!action_tools) return host.start("prologue", request, base);
      const character: AgentFrozenCharacter = { ref: { kind: "project", member_id: "c", original: { kind: "personal", character_id: "c" } }, character_id: "c", title: "Clerk",
        instructions: "Keep notes.", host_tools: null, action_tools, project_id: owner.project_id, owner_actor_id: owner.actor_id, saved_at: "2026-09-26T00:00:00Z" };
      return host.start("prologue", { ...request, character: { kind: "project", member_id: "c" } }, { ...base, resolveCharacter: () => structuredClone(character), readCharacter: () => structuredClone(character) });
    },
    finished: (ref: Parameters<typeof adapter.read>[0]) => until(async () => { const run = await adapter.read(ref); return ["completed", "failed", "cancelled"].includes(run.phase) ? run : undefined; }),
    async reopen() { await adapter.close(); adapter = await make(); },
    async close() { await adapter.close(); await rm(home, { recursive: true, force: true }); },
  };
}

/** The round's suggest tool and the action tool that writes notes, as the model was offered them. */
export function suggestTools(body: Body) {
  const suggest = body.tools?.find(tool => tool.name.startsWith("molis-suggest-"));
  const write = body.tools?.find(tool => tool.description.includes(NOTES_WRITE.capability_id));
  return { suggest, write };
}
