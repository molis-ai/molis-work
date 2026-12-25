/**
 * One Home with the runtime and one running installation that is neither the Assistant nor Coding, whose Agent hands parts of its work out:
 * to a role of the space, or to another plugin that takes work. The model's replies are the test's.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AgentContinuationStartAnswer, AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ActionError, type WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentFrozenCharacter, AgentRunRef, AgentSessionRef, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { endHandedOut, AgentHost, AgentReviewQueue, createPrologueNodeAdapter, goOn, DispatchSlots, PluginDispatches, takenFor, withParts, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { agentPrompt, declaredPrompts } from "./agent-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./cognia-model-response.js";
import { sameProjectBoards } from "./board-permission.js";
import { until } from "./prologue-reviewed-tool.js";
import { testPermissionService } from "./test-permissions.js";
import { TAKER, workTaker } from "./work-taker.js";

export const OWNER = { project_id: "space", plugin_id: "7d0f2f0e-5f0e-4c7d-9f1f-1c2a3b4c5d6e", install_id: "install", actor_id: "person" };
const HANDS = ["dispatch-subagent", "await-subagents", "steer-subagent"], BOARD = ["board-read", "board-open", "board-plan", "board-revise", "board-report", "board-wait"];
const MANIFEST: AgentManifest = { roles: [{ role_id: "editor", name: "Editor", execution: "operate", prompts: ["editor"], host_tools: ["ask-user", ...BOARD, "read-file", "write", ...HANDS] },
  // One to talk things over with: it hands nothing out.
  { role_id: "talker", name: "Talker", execution: "read-only", prompts: ["editor"], host_tools: ["ask-user", "board-read", "read-file"] }] };
const EDITOR = { ref: { kind: "personal" as const, character_id: "checker" }, title: "Fact checker" }, AWAY = { ref: { kind: "personal" as const, character_id: "away" }, title: "Away" };

export type Call = { name: string; input: object };
export type Body = { model?: string; system?: unknown; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> };
export type Reply = string | Call | Promise<string | Call>;

/** One Home with the runtime and one running installation. `parent` and `part` answer the model calls of each, in order. */
export async function world(t: TestContext, script: { parent: Array<(body: Body) => Reply>; part: Array<(body: Body) => Reply> }, more: { limit?: number; tools?: string[] | null; /** What the person chose for the role a part works as. */ chosenFor?: ConstructorParameters<typeof PluginDispatches>[1]["chosenFor"]; /** There is a plugin that takes work beside it. */ taker?: true; /** The platform answers for the work this one takes. */ answered?: true } = {}) {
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
  const worked: AgentRunRef[] = [];
  let active = true, asleep = false, takenBack = false, leave = true, chosen = true, asks: Partial<AgentStartRequest> = {}, extra: Partial<AgentStartAuthority> = {}, limit = more.limit ?? 3, limitChanged = () => {};
  let stop = new AbortController();
  const failures: unknown[] = [];
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const slots = new DispatchSlots({ apart: run => run(), limit: () => limit, onLimit: changed => { limitChanged = changed; return () => {}; }, changed: () => {}, failures: { failed: (_key, error) => failures.push(error), worked: () => {} } });
  const catalog = (): CharacterRoleCatalog => ({ in_project: false, members: [], defaults: { personal: null, project: null }, effective: { kind: "assistant" } as never,
    originals: [{ ...EDITOR, availability: chosen ? { available: true } : { available: false, reason: "disabled" } }, { ...AWAY, availability: { available: false, reason: "disabled" } }] as never,
    plugin_roles: [{ ref: { kind: "plugin", plugin_id: "other", role_id: "layout" }, title: "Layout", purpose: "Lays a page out", plugin_title: "Pages", state: "active", availability: { available: true }, host_tools: null }] as never });
  const snapshot = (): AgentFrozenCharacter => ({ ...EDITOR, character_id: "checker", project_id: null, owner_actor_id: OWNER.actor_id, saved_at: "2026-12-01T00:00:00.000Z",
    instructions: "You check every figure against its source.", host_tools: more.tools === undefined ? null : more.tools });
  const assertActive = () => { if (!active) throw new ActionError("actions.plugin_unavailable", "Plugin stopped", { text_key: "common.error.plugin-unavailable" }); };
  const assertMayStart = () => { if (!leave) throw new ActionError("actions.plugin_permission", "No leave to start rounds", { text_key: "common.error.forbidden" }); };
  const authority = async (): Promise<AgentStartAuthority> => ({ sidePanel: () => true, startedBy: "person", manifest: MANIFEST, prompts: [agentPrompt("editor", "You edit reports.")], authorizedDirectories: [home],
    assertBeforeStart: assertActive, assertBeforeDispatch: assertActive, revocationSignal: stop.signal, sessionInstallation: { generation: "1",
      childSlot: async (child, _subject, grant) => slots.slot(child, `sub-task ${child} under ${grant.version}`, () => { assertActive(); grant.assertCurrent(); }, null) }, space: () => ({ in_use: [], can_be_added: [] }),
    roles: catalog, resolveCharacter: snapshot, readCharacter: snapshot,
    actions: async () => ({ discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }), ...extra });
  let host!: AgentHost, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, dispatches!: PluginDispatches;
  const theirs = workTaker(() => ({ host, adapter }), home, OWNER), { taker, takers, goOn: theyGoOn } = theirs;
  /** How many rounds hold the plugin that hands out up, and how often it was started for one. */
  const giver = { up: 0, woken: 0 };
  const told = new Map<string, WorkExecutorNews>(), toldEver: Array<[string, WorkExecutorNews["what"]]> = [], since = new Map<string, string>();
  const onward = async <T,>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> => { worked.push(round); return takenBack ? undefined : start(); };
  const bind = () => {
    const bound = new PluginDispatches(host, { owner: OWNER, slots, failures: { failed: (_key, error) => failures.push(error), worked: () => {} }, limits: () => ({ materials: 3, followUps: 2 }), assertActive, assertMayStart, authorize: authority, ...(more.taker ? { takers } : {}),
      onward, atWork: () => [], ...(more.chosenFor ? { chosenFor: more.chosenFor } : {}), ...(more.answered ? { answered: { changed: () => {} } } : {}), tell: (_of, part, news, at) => { if (at) since.set(part.id, at); if (news) told.set(part.id, news); else told.delete(part.id); if (news) toldEver.push([part.id, news.what]); } }, stop.signal);
    host.bindDispatches(OWNER, bound, stop.signal);
    // The plugin that takes work hands some on itself, when the person works there.
    if (more.taker) host.bindDispatches(theirs.owner, new PluginDispatches(host, { owner: theirs.owner, slots, failures: { failed: (_key, error) => failures.push(error), worked: () => {} }, limits: () => ({ materials: 3, followUps: 2 }), assertActive: () => {}, assertMayStart: () => {},
      atWork: () => [], authorize: async () => ({ ...theirs.authority(), roles: catalog, resolveCharacter: snapshot, readCharacter: snapshot }), onward: async (_round, start) => start(), tell: () => {} }));
    return bound;
  };
  const startPlugin = () => { active = true; asleep = false; stop = new AbortController(); dispatches = bind(); };
  const open = async () => {
    host = new AgentHost({ prompts: declaredPrompts, reviews: queue, parts: theirs.parts(error => { failures.push(error); }, async () => {
      if (!leave || !active && !asleep) return null;
      if (!active) { giver.woken++; startPlugin(); }
      let held = true;
      giver.up++;
      return { release() { if (held) { held = false; giver.up--; } } };
    }) });
    adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.dispatch-roles", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
      checks: { directoryAuthorized: async (_project, path) => path === home, holdWorkspaceDirectory: async (_project, path) => path === home ? { identity: "folder", beforeEffect: async () => {}, assertCurrent: () => {} } : undefined },
      modelConfiguration: async chosen => ({ protocol: "anthropic-compatible", endpoint, model: chosen?.model_id ?? "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    host.register(adapter);
    dispatches = bind();
    // What cannot start for good is refused and held for the person, as the platform answers it (`continueRound`).
    adapter.collaboration!.serveStarts!(async request => {
      const answer = await served(request).catch(error => { if (/^agent\./u.test(error?.code)) return { refused: { code: error.code as string } }; throw error; });
      if ("refused" in answer) setImmediate(() => { void host.heldThere({ project_id: OWNER.project_id, plugin_id: request.owner.plugin_id }, request).catch(error => failures.push(error)); });
      return answer;
    });
  };
  const served = async (request: AgentContinuationStartRequest): Promise<AgentContinuationStartAnswer> => {
      if (request.stopped) return { refused: { code: "agent.stopped_by_person" } };
      if (active && await dispatches.carries(request.session_id)) return dispatches.goOn(request);
      if (adapter.collaboration!.boards!.handouts.session(request.session_id)?.owner.plugin_id === TAKER) {
        // As the platform asks for it (`goOnHanded`).
        const from = await takenFor(adapter.collaboration!.boards!, request.session_id);
        return from?.round ? await onward(from.round, () => theyGoOn(request)) ?? { refused: { code: "agent.continuation_stopped" } } : theyGoOn(request);
      }
      assertActive();
      return goOn(host, request, OWNER, { ...await authority(), startedBy: "job", assertBeforeStart: () => { assertActive(); assertMayStart(); } });
  };
  const start = async (session: AgentSessionRef, task: string) => host.start("prologue", { ...OWNER, session, role_id: "editor", task, action_gateway: true, directory: { canonical_path: home, realpath_verified: true }, ...asks }, await authority());
  await open();
  t.after(async () => { dispatches.close(); await adapter.close(); slots.close(); await rm(home, { recursive: true, force: true }); });
  const session = await host.createSession("prologue", { ...OWNER, title: "Report", role_id: "editor" }, await authority());
  const parts = async () => { const { boards } = adapter.collaboration!; await boards!.handouts.load(session.session_id); return boards!.handouts.of(session.session_id); };
  return { script, seen, failures, taker, takers, theirs, giver, /** What the person is told of each part now, and every time they were; `since`: of what nobody was here to tell as it happened. */ told, toldEver, since, home, /** For which rounds a part was to start, and that their work was stopped or taken back. */ worked, takeBack() { takenBack = true; }, slots, session, start: (task: string, at = session) => start(at, task), parts, queue,
    get host() { return host; }, get adapter() { return adapter; }, get dispatches() { return dispatches; }, authority, asks(more: Partial<AgentStartRequest>) { asks = more; }, holds(more: Partial<AgentStartAuthority>) { extra = more; }, choose(yes: boolean) { chosen = yes; }, subtasks: () => withParts(adapter.subagents, adapter, dispatches),
    async restart() { dispatches.close(); await adapter.close(); await open(); },
    /** It is turned off, whether it is up or asleep, or it only goes to sleep. */
    stopPlugin(sleeps = false) {
      active = false; asleep = sleeps; stop.abort(new Error("stopped"));
      if (!sleeps) void endHandedOut(adapter, OWNER, { takers, over: (_of, part) => { told.delete(part.id); }, failed: (_part, error) => { failures.push(error); } });
    },
    async startPlugin() { startPlugin(); }, letStart(yes: boolean) { leave = yes; }, allow(n: number) { limit = n; limitChanged(); },
    rounds: async (id = session.session_id) => { const view = await adapter.readSession({ runtime_id: "prologue", session_id: id }); return Promise.all(view.runs.map(run => adapter.read(run))); },
    ended: async (ref: AgentRunRef) => until(async () => { const view = await adapter.read(ref); return view.ended_at ? view : undefined; }) };
}

export const step = { name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } };
export const handOut = (role: string | undefined = "personal:checker", brief = "CHECK_THE_FIGURES in the draft.") => ({ name: "delegate-work", input: { title: "Figures", brief, acceptance: "Each figure has a source.", ...(role ? { role } : {}) } });
export const said = (body: Body) => JSON.stringify(body.messages);
