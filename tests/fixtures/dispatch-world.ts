/**
 * One Home with the runtime and one running installation that is neither the Assistant nor Coding, whose Agent hands parts of its work out:
 * to a role of the space, or to another plugin that takes work. The model's replies are the test's.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentFrozenCharacter, AgentRunRef, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, goOn, DispatchSlots, PluginDispatches, withParts, type AgentStartAuthority, type DispatchPlace, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { agentPrompt, declaredPrompts } from "./agent-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { sameProjectBoards } from "./board-permission.js";
import { until } from "./prologue-reviewed-tool.js";
import { testPermissionService } from "./test-permissions.js";
import { standingOf } from "./work-executor-fake.js";

export const OWNER = { project_id: "space", plugin_id: "7d0f2f0e-5f0e-4c7d-9f1f-1c2a3b4c5d6e", install_id: "install", actor_id: "person" };
const HANDS = ["dispatch-subagent", "await-subagents", "steer-subagent"], BOARD = ["board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait"];
const MANIFEST: AgentManifest = { roles: [{ role_id: "editor", name: "Editor", execution: "operate", prompts: ["editor"], host_tools: ["ask-user", ...BOARD, "read-file", "write", ...HANDS] }] };
const EDITOR = { ref: { kind: "personal" as const, character_id: "checker" }, title: "Fact checker" }, AWAY = { ref: { kind: "personal" as const, character_id: "away" }, title: "Away" };

export type Call = { name: string; input: object };
export type Body = { system?: unknown; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> };
export type Reply = string | Call | Promise<string | Call>;

/** Another plugin that takes work (the work-executor protocol, without the plugin): its conversations are its own, in the same runtime. */
export const TAKER = "c2b0f5d8-1a57-4c39-9a41-6f5f0e9b7d10", MAKER = `plugin:${TAKER}/maker`;

/** One Home with the runtime and one running installation. `parent` and `part` answer the model calls of each, in order. */
export async function world(t: TestContext, script: { parent: Array<(body: Body) => Reply>; part: Array<(body: Body) => Reply> }, more: { limit?: number; tools?: string[] | null; /** There is a plugin that takes work beside it. */ taker?: true } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-dispatch-roles-")));
  const seen = { parent: [] as Body[], part: [] as Body[] };
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as Body, all = JSON.stringify(body);
    if (all.includes("SAY A TITLE") || !body.tools?.length) return cogniaModelResponse("Title");
    const who = all.includes("CHECK_THE_FIGURES") && !all.includes("WRITE_THE_REPORT") ? "part" as const : "parent" as const;
    seen[who].push(body);
    const next = await (script[who].shift() ?? (() => "Done."))(body);
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  });
  let active = true, leave = true, limit = more.limit ?? 3, limitChanged = () => {};
  const stop = new AbortController(), failures: unknown[] = [];
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const slots = new DispatchSlots({ limit: () => limit, onLimit: changed => { limitChanged = changed; return () => {}; }, changed: () => {}, failures: { failed: (_key, error) => failures.push(error), worked: () => {} } });
  const catalog = (): CharacterRoleCatalog => ({ in_project: false, members: [], defaults: { personal: null, project: null }, effective: { kind: "assistant" } as never,
    originals: [{ ...EDITOR, availability: { available: true } }, { ...AWAY, availability: { available: false, reason: "disabled" } }] as never,
    plugin_roles: [{ ref: { kind: "plugin", plugin_id: "other", role_id: "layout" }, title: "Layout", purpose: "Lays a page out", plugin_title: "Pages", state: "active", availability: { available: true }, host_tools: null }] as never });
  const snapshot = (): AgentFrozenCharacter => ({ ...EDITOR, character_id: "checker", project_id: null, owner_actor_id: OWNER.actor_id, saved_at: "2026-12-01T00:00:00.000Z",
    instructions: "You check every figure against its source.", host_tools: more.tools === undefined ? null : more.tools });
  const assertActive = () => { if (!active) throw new ActionError("actions.plugin_unavailable", "Plugin stopped", { text_key: "common.error.plugin-unavailable" }); };
  const assertMayStart = () => { if (!leave) throw new ActionError("actions.plugin_permission", "No leave to start rounds", { text_key: "common.error.forbidden" }); };
  const authority = async (): Promise<AgentStartAuthority> => ({ sidePanel: () => true, startedBy: "person", manifest: MANIFEST, prompts: [agentPrompt("editor", "You edit reports.")], authorizedDirectories: [home],
    assertBeforeStart: assertActive, assertBeforeDispatch: assertActive, revocationSignal: stop.signal, sessionInstallation: { generation: "1",
      childSlot: async (child, _subject, grant) => slots.slot(child, `sub-task ${child} under ${grant.version}`, () => { assertActive(); grant.assertCurrent(); }, null) }, space: () => undefined,
    roles: catalog, resolveCharacter: snapshot, readCharacter: snapshot,
    actions: async () => ({ discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }) });
  let host!: AgentHost, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, dispatches!: PluginDispatches;
  const taker = { on: true, folders: [{ workspace_id: "main", name: "main" }], opened: [] as Array<{ place: DispatchPlace; given: { title: string; done_when: string } }>, started: [] as string[], /** Told right before the taker opens or starts anything: a test changes the world there. */ before: async (_what: "open" | "start"): Promise<void> => {} };
  const theirs = { ...OWNER, plugin_id: TAKER, install_id: "taker" }, runtimeOf = (id: string) => ({ runtime_id: "prologue" as const, session_id: id.slice("made:".length) });
  const standing = () => { if (!taker.on) throw new ActionError("actions.unavailable", "It takes no work now", { text_key: "common.error.unavailable" }); };
  const takers: DispatchTakers = {
    list: async () => [{ plugin_id: TAKER, title: "Workshop", roles: taker.on ? [{ role_id: "maker", title: "Maker", purpose: "Makes things" }] : [], folders: taker.folders, folder: taker.folders[0]?.workspace_id ?? null }],
    standing: async () => { standing(); return { title: "Workshop", session_kind: "made_thing", version: "taker", stoppedByPerson: () => false, assertCurrent: standing }; },
    open: async (_space, place, given, check) => {
      await taker.before("open"); check();
      const { session_id } = await host.createSession("prologue", { ...theirs, title: given.title, role_id: "editor" }, await authority());
      taker.opened.push({ place, given });
      return { session_id: `made:${session_id}`, runtime_session_id: session_id };
    },
    start: async (_space, { session_id }, { task, resume_answer }, check) => {
      await taker.before("start"); check();
      const { ref } = await host.start("prologue", { ...theirs, session: runtimeOf(session_id), role_id: "editor", task, action_gateway: true, directory: { canonical_path: home, realpath_verified: true }, ...(resume_answer ? { resume_answer: { run: { ...runtimeOf(session_id), run_id: resume_answer.run_id }, pending_id: resume_answer.pending_id, queued_input_id: resume_answer.queued_input_id } } : {}) } as never, await authority());
      taker.started.push(task);
      return { run_id: ref.run_id };
    },
    read: async (_space, { session_id }) => {
      const view = await adapter.readSession(runtimeOf(session_id)), runs = await Promise.all(view.runs.map(run => adapter.read(run)));
      return { session_id, title: "", state: standingOf(runs), mode: null, runs, runtime_session_id: runtimeOf(session_id).session_id, recovery: null };
    },
    control: async (_space, { session_id }, run_id, control, check) => { check(); await adapter.control({ session_id: runtimeOf(session_id).session_id, run_id }, control as never); },
  };
  const open = async () => {
    host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.dispatch-roles", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
      checks: { directoryAuthorized: async (_project, path) => path === home, holdWorkspaceDirectory: async (_project, path) => path === home ? { identity: "folder", beforeEffect: async () => {}, assertCurrent: () => {} } : undefined },
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    host.register(adapter);
    dispatches = new PluginDispatches(host, { owner: OWNER, slots, failures: { failed: (_key, error) => failures.push(error), worked: () => {} }, limits: () => ({ materials: 3, followUps: 2 }), assertActive, assertMayStart, authorize: authority, ...(more.taker ? { takers } : {}) }, stop.signal);
    host.bindDispatches(OWNER, dispatches, stop.signal);
    adapter.collaboration!.serveStarts!(async request => {
      assertActive();
      if (request.stopped) return { refused: { code: "agent.stopped_by_person" } };
      if (await dispatches.carries(request.session_id)) return dispatches.goOn(request);
      return goOn(host, request, OWNER, { ...await authority(), startedBy: "job", assertBeforeStart: () => { assertActive(); assertMayStart(); } });
    });
  };
  const start = async (session: AgentSessionRef, task: string) => host.start("prologue", { ...OWNER, session, role_id: "editor", task, action_gateway: true, directory: { canonical_path: home, realpath_verified: true } }, await authority());
  await open();
  t.after(async () => { dispatches.close(); await adapter.close(); slots.close(); await rm(home, { recursive: true, force: true }); });
  const session = await host.createSession("prologue", { ...OWNER, title: "Report", role_id: "editor" }, await authority());
  const parts = async () => { const { boards } = adapter.collaboration!; await boards!.handouts.load(session.session_id); return boards!.handouts.of(session.session_id); };
  return { script, seen, failures, taker, slots, session, start: (task: string) => start(session, task), parts, queue,
    get adapter() { return adapter; }, subtasks: () => withParts(adapter.subagents, adapter, dispatches),
    async restart() { dispatches.close(); await adapter.close(); await open(); },
    stopPlugin() { active = false; stop.abort(new Error("stopped")); }, letStart(yes: boolean) { leave = yes; }, allow(n: number) { limit = n; limitChanged(); },
    rounds: async (id = session.session_id) => { const view = await adapter.readSession({ runtime_id: "prologue", session_id: id }); return Promise.all(view.runs.map(run => adapter.read(run))); },
    ended: async (ref: AgentRunRef) => until(async () => { const view = await adapter.read(ref); return view.ended_at ? view : undefined; }) };
}

export const step = { name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } };
export const handOut = (role: string | undefined = "personal:checker") => ({ name: "delegate-work", input: { title: "Figures", brief: "CHECK_THE_FIGURES in the draft.", acceptance: "Each figure has a source.", ...(role ? { role } : {}) } });
export const said = (body: Body) => JSON.stringify(body.messages);
