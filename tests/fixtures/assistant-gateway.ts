import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import { AssistantService, AssistantStore, LocalHost, assistantRoundActions, homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { personalSpace } from "./assistant-partition.js";
import { sameProjectBoards } from "./board-permission.js";
import { cogniaScriptedResponse as reply } from "./cognia-model-response.js";
import { compactionAnswer } from "./compaction.js";
import { titleReply } from "./background-calls.js";
import { withTestPermissions } from "./test-permissions.js";

export async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

export const write: ActionDefinition = { capability_id: "fixture.notes.write", operation: "command", action: {
  title: "Save a note", description: "Store a note in the project", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"],
  permissions: ["notes:write"], subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string", title: "内容" },
    remind_at: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }], title: "提醒时间" } }, required: ["text"] } } };
export const count: ActionDefinition = { capability_id: "fixture.notes.count", operation: "query", action: {
  title: "Count notes", description: "How many notes there are", kind: "query", effect: "read", scope: "project", audiences: ["agent"],
  permissions: ["notes:read"], subject_kinds: [], input_schema: { type: "object", properties: {} } } };

export async function assistantGateway(t: TestContext, script: Array<(body: any, init: RequestInit) => Response | Promise<Response>>, options: { model?: boolean; now?: () => Date; database?: DatabaseSync; eagerToolSchemas?: number; chatCompletions?: true; /** The window the model states; the runtime's default applies without one. */ contextTokens?: number; observeRun?: Parameters<typeof createPrologueNodeAdapter>[0]["observeRun"];
  /** The Host's collection exit and its scope of one tool attempt, as `system-agent-service.ts` wires them. */
  toolAttempt?: Parameters<typeof createPrologueNodeAdapter>[0]["toolAttempt"]; actionObserved?: ConstructorParameters<typeof LocalHost>[0]["actionObserved"] } = {}) {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-"));
  const notes = new DatabaseSync(":memory:");
  notes.exec("CREATE TABLE notes (body TEXT NOT NULL, project TEXT NOT NULL, actor TEXT NOT NULL, audit TEXT)");
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} }, ...(options.actionObserved ? { actionObserved: options.actionObserved } : {}) }));
  const project = { project_id: "project", storage_key: "memory:project" };
  const seen: unknown[] = [];
  /** The call number each action handler was given, in the order the tools ran. */
  const calls: Array<string | undefined> = [];
  const unregister = local.actionRegistry(project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, definitions: [write, count],
    handlers: [{ ...write, handle(context, input) { seen.push(input); calls.push(context.call_id); notes.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)").run((input as { text: string }).text, context.project_id, context.actor_id, context.audit_actor_id ?? null); return { saved: true }; } },
      { ...count, handle(context) { calls.push(context.call_id); return Number(notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n); } }] });
  const requests: any[] = [];
  let turn = 0;
  const modelEndpoint = options.model === false ? null : await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const title = titleReply(JSON.stringify(body));
    if (title) return reply(undefined, title);
    // Writing up earlier work is a side call of the round, not one of the scripted turns.
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return reply(undefined, snapshot);
    requests.push(body);
    const next = script[turn++] ?? (() => reply());
    return next(body, init);
  }, options.chatCompletions ? "/v1/chat/completions" : undefined);
  // One permission service, as a Host has: what the person says of an action is asked by the round, its cards and the Assistant alike.
  const permissions = local.permissions.service;
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
    const adapter = await createPrologueNodeAdapter({
      observeRun: options.observeRun, toolAttempt: options.toolAttempt,
      ...(options.eagerToolSchemas ? { budgets: { ...DEFAULT_ASSISTANT_BUDGETS, eagerToolSchemas: options.eagerToolSchemas } } : {}),
      permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
      modelConfiguration: async () => modelEndpoint === null ? null : ({ protocol: options.chatCompletions ? "openai-compatible" : "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", ...(options.contextTokens ? { context_tokens: options.contextTokens } : {}) }),
      // The background jobs the works follow are looked at with the work's authority, as the Host wires it (agent-work-authority.ts).
      resolveCredential: () => "fixture-only", checks: { workAuthority: at => service.jobs.authority(at) } });
    host.register(adapter);
    return { host, adapter, queue };
  };
  let { host, adapter, queue } = await open();
  const store = new AssistantStore(options.database ?? new DatabaseSync(":memory:"), undefined, () => local.permissions.service);
  const ports: ConstructorParameters<typeof AssistantService>[1] = { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, (offer, views) => service.offers.recordOffer(work, offer, views),
      (view, input, output, step) => service.outcomes.recordResult(work, view, input, output, undefined, step), undefined,
      (view, call, step) => service.dispatcher.trackUnsettled(work, view, call, step), undefined, undefined, view => service.dispatcher.noteDispatched(work, view)),
    projectTitle: async () => "Fixture project", timeZone: "Asia/Shanghai" };
  const service: AssistantService = new AssistantService(store, ports, "web-user", options.now);
  return { home, service, ports, store, notes, seen, calls, requests, project, local, unregister,
    get host() { return host; }, get adapter() { return adapter; }, get queue() { return queue; },
    async reopen() {
      await adapter.close();
      queue.close();
      ({ host, adapter, queue } = await open());
    },
    async close() { service.continuations.close(); await adapter.close(); await local.close(); notes.close(); await rm(home, { recursive: true, force: true }); } };
}
