/**
 * One Home with the runtime and the Plugin Studio on it, wired as the Host wires it: the Studio's own actions, its rounds, the platform's
 * hand-outs, and the permission service that counts the Studio as enabled. Only the model's replies and the sandbox are the test's.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { homePrompts, hostBoardPermission, hostPermissionAnswers, pluginStudioAttachments, PluginStudioRounds } from "@molis-ai/molis-work-app-local-host/testing";
import {
  PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, StudioDrafts, type SandboxDraftRef, type PluginStudioPorts, type StudioCatalogPort, type StudioDraft, type StudioQaState, type StudioSandboxPort, type StudioSandboxRef,
} from "@molis-ai/molis-work-plugin-studio";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, DispatchSlots } from "@molis-ai/molis-work-service-agent-host";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { type AgentContinuationStarts, agentContinuationStarts } from "../../apps/local-host/dist/agent-continuation-starts.js";
import { recoverPluginSubagents } from "../../apps/local-host/dist/plugin-subagent-recovery.js";
import { HostAuthorization } from "../../apps/local-host/dist/project-host-authorization.js";
import { finishSteps } from "./board-report.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { compactionAnswer } from "./compaction.js";
import { simulatedPrincipal } from "./principals.js";
import { registerEmptySkillCatalog } from "./studio-probe-runtime.js";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

export type StudioBody = { model?: string; system?: unknown; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> };
type Call = { name: string; input: object };
export type StudioTurn = (body: StudioBody) => string | Call | Promise<string | Call>;
/** Who a model call is for, by the prompt only that role is given. */
const WHO = { lead: "You are the creation assistant.", designer: "You are the designer.", frontend: "You are the front-end member.", backend: "You are the back-end member.", migration: "You are the migration member.", qa: "You are QA." } as const;
export type StudioWho = keyof typeof WHO;

export const act = (capability_id: string, input: object, direct = true): Call => ({ name: direct ? "change-reversible" : "read-capability", input: { capability_id, provider_id: PLUGIN_STUDIO_PROVIDER_ID, input } });
export const handTo = (role: Exclude<StudioWho, "lead">, title: string, brief = title): Call => ({ name: "delegate-work", input: { title, brief, acceptance: "It is as asked.", role: `plugin:0ccdd6ec-f0b0-4a1b-b7b6-f0755d8a81ca/${role}` } });
export const openStep = (id: string, title = id): Call => ({ name: "board-open", input: { id, title, onFailure: "block-for-human" } });
export const saidIn = (body: StudioBody): string => JSON.stringify(body.messages);

/** A file is read before it is changed, as the runtime asks of every round. */
export const look = () => ({ name: "read", input: { path: "src/index.ts" } });
export const file = (path: string, text: string) => ({ name: "write", input: { path, text } });
/** A server side that builds and starts, with one error of its own. */
export const STUDIO_SERVER = `import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";\nexport const refuse = () => new ActionError("x.y", "Not found");\nexport default { async start() { return {}; } };\n`;
/** Ends its open steps, then its turn. */
export const finish: StudioTurn = body => finishSteps(body.messages as never) ?? "The plugin is ready.";
/** Waits for what several rounds in a row come to. */
export async function until<T>(read: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error("Expected state not reached");
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** What the rest of Molis Work offers here: one action, and one service a plugin can ask for. */
export const STUDIO_CATALOG: StudioCatalogPort = {
  offers: async () => [], elsewhere: () => [], made: () => ({ pages: [], does: [], offers: [], reasons: {}, titles: {} }),
  actions: async () => [{ capability_id: "todo.create", provider_id: "todo", provider: "Todos", title: "Add a todo", description: "Adds one todo.", effect: "local_write", available: true, input_schema: { type: "object", properties: { title: { type: "string" } } } }],
  permission: name => name === "model:invoke" ? { asked: true } : undefined, installed: () => undefined, left: () => undefined, parts: () => [], package: () => undefined,
};

/** `script` answers each role's model calls in order, over every draft unless a draft's title is named: `"Title/qa"`. One that runs out ends its turn. `ports`: what the Host gives in the place of the test's own. */
export async function studioWorld(t: TestContext, script: Partial<Record<string, StudioTurn[]>>, ports: Partial<PluginStudioPorts> = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-studio-team-"))), partition = () => join(home, "projects", "personal");
  const calls: Array<{ who: StudioWho; draft: string; body: StudioBody }> = [], others: StudioBody[] = [], compactions: StudioBody[] = [], failures: unknown[] = [], titles = new Map<string, string>();
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as StudioBody, all = JSON.stringify(body);
    // What a long conversation is shortened to is no turn of anybody's.
    const shortened = compactionAnswer(body);
    if (shortened !== undefined) { compactions.push(body); return cogniaModelResponse(shortened); }
    const who = (Object.keys(WHO) as StudioWho[]).filter(key => all.includes(WHO[key]));
    if (!who.length || !body.tools?.length) { if (body.tools?.length) others.push(body); return cogniaModelResponse("Title"); }
    if (who.length > 1) throw new Error(`one round was given the prompts of ${who.join(" and ")}`);
    const draft = [...titles].find(([id]) => all.includes(id))?.[1] ?? "";
    calls.push({ who: who[0]!, draft, body });
    const next = await ((script[`${draft}/${who[0]}`] ?? script[who[0]!])?.shift() ?? (() => "Done."))(body);
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  });
  const authorization = new HostAuthorization({ projects: () => ({ openRuntimes: () => [] }), shelf: () => undefined, homeDirectory: () => undefined, assertRunning() {} });
  const permissions = createPermissionService({ database: memoryPermissionDatabase().database, host: hostPermissionAnswers(authorization.enabledPlugins()) } as never);
  const queue = new AgentReviewQueue({ permissions }), asked: string[] = [];
  queue.observeWaiting((request, waiting) => { if (waiting) asked.push(request.document.kind); });
  let limit = 3, limitChanged = () => {};
  const starters = new Map<string, Parameters<AgentContinuationStarts["serve"]>[1]>();
  const sandboxes = new Map<string, string>(), cleared: string[] = [];
  const keyOf = ({ build_uuid, conversation }: StudioSandboxRef) => conversation ? `${build_uuid}/${conversation}` : build_uuid;
  const drafts = new StudioDrafts(home, partition);
  const start = (draft: SandboxDraftRef) => { const version = drafts.version(draft.build_uuid)!; sandboxes.set(keyOf(draft), version); return version; };
  const sandbox: StudioSandboxPort = {
    start: async draft => ({ ok: true, version: start(draft), problems: [], actions: [], views: [] }),
    invoke: async (draft, call) => {
      if (!sandboxes.has(keyOf(draft))) start(draft);
      const output = call.capability_id === "book.add" ? { added: true } : call.capability_id === "book.read" ? { read: true } : { from: keyOf(draft) };
      return { ok: true, output, invalidated: [] };
    },
    preview: async ({ build_uuid, plugin_uuid }) => ({ ok: false, build_uuid, plugin_uuid, problems: [{ code: "start-failed", text: "No preview here" }], actions: [], views: [], has_client: false }),
    rehearse: async () => ({ ok: true, alike: true, problems: [], spaces: [] }),
    readRehearsal: () => null, triedFor: () => "",
    kept: () => [],
    reset: async ref => { cleared.push(keyOf(ref)); sandboxes.delete(keyOf(ref)); },
    running: ref => sandboxes.get(keyOf(ref)) ?? null,
    instance: ref => sandboxes.has(keyOf(ref)) ? keyOf(ref) : null,
    observePage: async () => { throw new Error("Unexpected page check"); },
    reopen: async () => null,
    spaces: async () => [],
    trySpace: async () => { throw new Error("Unexpected copy of a space"); },
    leaveSpace: async () => {},
    clear: async build_uuid => { for (const key of [...sandboxes.keys()]) if (key.startsWith(build_uuid)) { cleared.push(key); sandboxes.delete(key); } },
  };
  const attachments = pluginStudioAttachments(home);
  let host!: AgentHost, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, rounds!: PluginStudioRounds, slots!: DispatchSlots, service!: ActionService, running = true;
  const open = async () => {
    running = true;
    slots = new DispatchSlots({ apart: outsidePluginAction, limit: () => limit, onLimit: changed => { limitChanged = changed; return () => {}; }, changed: () => {}, failures: { failed: (_key, error) => failures.push(error), worked: () => {} } });
    host = new AgentHost({ prompts: homePrompts(home), permissions, reviews: queue, parts: { keepUp: async () => ({ release() {} }), failed: (_id, error) => { failures.push(error); } } });
    adapter = await createPrologueNodeAdapter({ permissions, boardPermission: hostBoardPermission(permissions), app: { appId: "io.molis.studio-team", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
      checks: { directoryAuthorized: async (_project, path) => rounds.holdFolder(path) !== undefined, holdWorkspaceDirectory: async (_project, path) => rounds.holdFolder(path) },
      modelConfiguration: async chosen => ({ protocol: "anthropic-compatible", endpoint, model: chosen?.model_id ?? "default-model", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    host.register(adapter);
    // What shows a conversation that was refused is told, as the Host composes it.
    agentContinuationStarts(host).servePlugins(async () => { throw new Error("no plugin here"); }, ({ owner, project_id, session_id }) => { host.dispatches({ project_id, ...owner })?.held(session_id); });
    service = new ActionService();
    const made = rounds = new PluginStudioRounds({ homeDirectory: home, agentHost: host, ready: async () => {}, homeActionClient: () => service, lifecycle: () => running ? "running" : "closed",
      continuations: { serve: (owner, starter) => { starters.set(owner.install_id, starter); return agentContinuationStarts(host).serve(owner, starter); } }, hands: { slots: () => slots, limits: () => ({ materials: 3, followUps: 2 }) }, memberOver: ref => sandbox.reset(ref),
      recoverHelpers: (caller, authorize) => recoverPluginSubagents(caller, host, Promise.resolve(), () => ({ dispatchSlots: () => slots }), authorize) });
    service.registerProvider(pluginStudioActionProvider(home, partition, { agent: () => made, sandbox: () => sandbox, catalog: () => STUDIO_CATALOG, attachments: () => attachments, ...ports }));
    registerEmptySkillCatalog(service);
  };
  const close = async () => { running = false; await adapter.close(); slots.close(); };
  await open();
  t.after(async () => { await close().catch(() => {}); await rm(home, { recursive: true, force: true }); });
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "en" };
  const call = <T>(capability_id: string, input: object, caller = person) => service.invoke(caller, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${capability_id}` }, input) as Promise<T>;
  const session = (build_uuid: string) => adapter.readSession({ runtime_id: "prologue", session_id: drafts.session(build_uuid)! });
  return {
    /** `others`: the model calls of nobody in the team, which are its helpers'. */
    home, calls, others, compactions, starters, failures, asked, sandboxes, cleared, drafts, permissions, call, person,
    get adapter() { return adapter; }, get rounds() { return rounds; }, get service() { return service; }, get host() { return host; }, get slots() { return slots; },
    allow(count: number) { limit = count; limitChanged(); },
    async draft(title: string): Promise<StudioDraft> { const { draft } = await call<{ draft: StudioDraft }>("drafts.create", { title }); titles.set(draft.build_uuid, title); return draft; },
    send: (build_uuid: string, text: string, caller = person) => call<{ session_id: string; run_id: string }>("session.send", { build_uuid, text }, caller),
    qa: (build_uuid: string) => call<StudioQaState>("requirements.get", { build_uuid }),
    session,
    /** The parts a draft handed out, as they stand. */
    async parts(build_uuid: string) {
      const id = drafts.session(build_uuid)!, { handouts } = adapter.collaboration!.boards!;
      await handouts.load(id);
      return handouts.of(id).map(({ part_id }) => ({ part_id, role: handouts.session(part_id)?.handed_from?.as?.character_id }));
    },
    goal: async (build_uuid: string) => (await adapter.conversation!.read({ runtime_id: "prologue", session_id: drafts.session(build_uuid)! })).goal,
    until,
    async restart() { await close(); await open(); },
    phases: async (session_id: string) => { const { runs } = await adapter.readSession({ runtime_id: "prologue", session_id }); return Promise.all(runs.map(async run => (await adapter.read(run)).phase)); },
  };
}
