/**
 * One Home with the runtime and one running installation that is neither the Assistant nor Coding, whose Agent hands parts of its work out:
 * to a role of the space, or to another plugin that takes work. The model's replies are the test's.
 */
import { cpSync, existsSync } from "node:fs";
import { cp, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import type { AgentContinuationStartAnswer, AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ActionError, type WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentFrozenCharacter, AgentRunRef, AgentSessionRef, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { partsOfTurnedOff, AgentHost, AgentReviewQueue, createPrologueNodeAdapter, goOn, DispatchSlots, mayGoOnAlone, PluginDispatches, takenFor, withParts, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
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
export async function world(t: TestContext, script: { parent: Array<(body: Body) => Reply>; part: Array<(body: Body) => Reply> }, more: { limit?: number; /** In how many rounds in a row it goes on by itself. */ alone?: number; tools?: string[] | null; /** What the person chose for the role a part works as. */ chosenFor?: ConstructorParameters<typeof PluginDispatches>[1]["chosenFor"]; /** There is a plugin that takes work beside it. */ taker?: true; /** What its editor may use besides, such as writing to other conversations. */ also?: string[]; surfaces?: Parameters<typeof createPrologueNodeAdapter>[0]["surfaces"]; /** The test answers another AI's look at what was changed (115-8). */ looks?: "scripted" } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-dispatch-roles-")));
  const seen = { parent: [] as Body[], part: [] as Body[] };
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as Body, all = JSON.stringify(body);
    if (all.includes("SAY A TITLE") || !body.tools?.length) return cogniaModelResponse("Title");
    const who = all.includes("CHECK_THE_FIGURES") && !all.includes("WRITE_THE_REPORT") ? "part" as const : "parent" as const;
    seen[who].push(body);
    const next = await (script[who].shift() ?? (() => "Done."))(body);
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, undefined, more.looks ? { looks: more.looks } : {});
  const worked: AgentRunRef[] = [];
  let active = true, asleep = false, takenBack = false, leave = true, chosen = true, asks: Partial<AgentStartRequest> = {}, extra: Partial<AgentStartAuthority> = {}, limit = more.limit ?? 3, limitChanged = () => {};
  let stop = new AbortController();
  const failures: unknown[] = [], answers: AgentContinuationStartAnswer[] = [];
  let queue = new AgentReviewQueue({ permissions: testPermissionService() });
  // The process's own: gone with it, places in line included.
  const placesOf = () => new DispatchSlots({ apart: run => run(), limit: () => limit, onLimit: changed => { limitChanged = changed; return () => {}; }, changed: () => {}, failures: { failed: (_key, error) => failures.push(error), worked: () => {} } });
  let slots = placesOf();
  const catalog = (): CharacterRoleCatalog => ({ in_project: false, members: [], defaults: { personal: null, project: null }, effective: { kind: "assistant" } as never,
    originals: [{ ...EDITOR, availability: chosen ? { available: true } : { available: false, reason: "disabled" } }, { ...AWAY, availability: { available: false, reason: "disabled" } }] as never,
    plugin_roles: [{ ref: { kind: "plugin", plugin_id: "other", role_id: "layout" }, title: "Layout", purpose: "Lays a page out", plugin_title: "Pages", state: "active", availability: { available: true }, host_tools: null }] as never });
  const snapshot = (): AgentFrozenCharacter => ({ ...EDITOR, character_id: "checker", project_id: null, owner_actor_id: OWNER.actor_id, saved_at: "2026-12-01T00:00:00.000Z",
    instructions: "You check every figure against its source.", host_tools: more.tools === undefined ? null : more.tools });
  const assertActive = () => { if (!active) throw new ActionError("actions.plugin_unavailable", "Plugin stopped", { text_key: "common.error.plugin-unavailable" }); };
  const assertMayStart = () => { if (!leave) throw new ActionError("actions.plugin_permission", "No leave to start rounds", { text_key: "common.error.forbidden" }); };
  const authority = async (): Promise<AgentStartAuthority> => ({ sidePanel: () => true, startedBy: "person", manifest: more.also ? { ...MANIFEST, roles: MANIFEST.roles!.map(role => role.role_id === "editor" ? { ...role, host_tools: [...role.host_tools!, ...more.also!] } : role) } : MANIFEST, prompts: [agentPrompt("editor", "You edit reports.")], authorizedDirectories: [home],
    assertBeforeStart: assertActive, assertBeforeDispatch: assertActive, revocationSignal: stop.signal, sessionInstallation: { generation: "1",
      childSlot: async (child, _subject, grant) => slots.slot(child, `sub-task ${child} under ${grant.version}`, () => { assertActive(); grant.assertCurrent(); }, null) }, space: () => ({ in_use: [], can_be_added: [] }),
    roles: catalog, resolveCharacter: snapshot, readCharacter: snapshot,
    actions: async () => ({ discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }), ...extra });
  let host!: AgentHost, adapter!: Awaited<ReturnType<typeof createPrologueNodeAdapter>>, dispatches!: PluginDispatches;
  const theirs = workTaker(() => ({ host, adapter }), home, OWNER), { taker, takers, goOn: theyGoOn } = theirs;
  /** How many rounds hold the plugin that hands out up, and how often it was started for one. */
  const giver = { up: 0, woken: 0 };
  const told = new Map<string, WorkExecutorNews>(), toldEver: Array<[string, WorkExecutorNews["what"]]> = [], passing = { by: (_id: string): void => {} }, since = new Map<string, string>();
  const onward = async <T,>(round: AgentRunRef, start: () => Promise<T>): Promise<T | undefined> => { worked.push(round); return takenBack ? undefined : start(); };
  const bind = () => {
    const bound = new PluginDispatches(host, { owner: OWNER, slots, failures: { failed: (_key, error) => failures.push(error), worked: () => {} }, limits: () => ({ materials: 3, followUps: 2 }), assertActive, assertMayStart, authorize: authority, ...(more.taker ? { takers } : {}),
      onward, changed: () => {}, passed: ({ id }) => { passing.by(id); }, ...(more.chosenFor ? { chosenFor: more.chosenFor } : {}), tell: (_of, part, news, at) => { if (at) since.set(part.id, at); if (news) told.set(part.id, news); else told.delete(part.id); if (news) toldEver.push([part.id, news.what]); } }, stop.signal);
    host.bindDispatches(OWNER, bound, stop.signal);
    // The plugin that takes work hands some on itself, when the person works there.
    if (more.taker) host.bindDispatches(theirs.owner, there = new PluginDispatches(host, { owner: theirs.owner, slots, failures: { failed: (_key, error) => failures.push(error), worked: () => {} }, limits: () => ({ materials: 3, followUps: 2 }), assertActive: () => {}, assertMayStart: () => {},
      changed: () => {}, passed: () => {}, authorize: async () => ({ ...theirs.authority(), roles: catalog, resolveCharacter: snapshot, readCharacter: snapshot }), onward: async (_round, start) => start(), tell: () => {} }));
    return bound;
  };
  // The Host closes both.
  let there: PluginDispatches | undefined;
  const closeScenes = () => { dispatches.close(); there?.close(); };
  let turnedOff!: () => Promise<void>;
  const startPlugin = () => { active = true; asleep = false; stop = new AbortController(); dispatches = bind(); };
  const open = async () => {
    host = new AgentHost({ prompts: declaredPrompts, reviews: queue, parts: theirs.parts(error => { failures.push(error); }, async () => {
      if (!leave || !active && !asleep) return null;
      if (!active) { giver.woken++; startPlugin(); }
      let held = true;
      giver.up++;
      return { release() { if (held) { held = false; giver.up--; } } };
    }) });
    adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, ...(more.surfaces ? { surfaces: more.surfaces } : {}), app: { appId: "io.molis.dispatch-roles", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
      checks: { directoryAuthorized: async (_project, path) => path === home, holdWorkspaceDirectory: async (_project, path) => path === home ? { identity: "folder", beforeEffect: async () => {}, assertCurrent: () => {} } : undefined },
      modelConfiguration: async chosen => ({ protocol: "anthropic-compatible", endpoint, model: chosen?.model_id ?? "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    host.register(adapter);
    turnedOff = partsOfTurnedOff(adapter, { takers, isOff: ({ plugin_id }) => plugin_id === TAKER ? !taker.on : plugin_id === OWNER.plugin_id && (!leave || !active && !asleep),
      over: (_giver, _of, part) => { told.delete(part.id); }, failed: (_part, error) => { failures.push(error); } });
    dispatches = bind();
    // What cannot start for good is refused and held for the person, as the platform answers it (`continueRound`).
    adapter.collaboration!.serveStarts!(async request => {
      const answer = answers[answers.push(await served(request).catch(error => { if (/^agent\./u.test(error?.code)) return { refused: { code: error.code as string } }; throw error; })) - 1]!;
      if ("refused" in answer) setImmediate(() => { void host.heldThere({ project_id: OWNER.project_id, plugin_id: request.owner.plugin_id }, request).catch(error => failures.push(error)); });
      return answer;
    });
  };
  const served = async (request: AgentContinuationStartRequest): Promise<AgentContinuationStartAnswer> => {
      const refused = mayGoOnAlone(request, more.alone === undefined ? MANIFEST : { ...MANIFEST, conversation: { rounds_alone: more.alone } });
      if (refused) return refused;
      const answered = active ? await dispatches.goOn(request) : undefined;
      if (answered) return answered;
      if (adapter.collaboration!.boards!.handouts.session(request.session_id)?.owner.plugin_id === TAKER) {
        // As the platform asks for it (`AgentWorks.goOn`).
        const [view] = await adapter.collaboration!.read(request.project_id, request.session_id, request.wait_id), from = await takenFor(adapter.collaboration!.boards!, request.session_id, view?.wait?.run_id);
        return from?.round ? await onward(from.round, () => theyGoOn(request)) ?? { refused: { code: "agent.continuation_stopped" } } : theyGoOn(request);
      }
      assertActive();
      return goOn(host, request, OWNER, { ...await authority(), startedBy: "job", assertBeforeStart: () => { assertActive(); assertMayStart(); } });
  };
  const start = async (session: AgentSessionRef, task: string) => host.start("prologue", { ...OWNER, session, role_id: "editor", task, action_gateway: true, directory: { canonical_path: home, realpath_verified: true }, ...asks }, await authority());
  await open();
  t.after(async () => { closeScenes(); await adapter.close(); slots.close(); await rm(home, { recursive: true, force: true }); });
  const session = await host.createSession("prologue", { ...OWNER, title: "Report", role_id: "editor" }, await authority());
  const parts = async () => { const { boards } = adapter.collaboration!; await boards!.handouts.load(session.session_id); return boards!.handouts.of(session.session_id); };
  return { script, seen, failures, /** How the platform takes back what it told of the round before. */ passing, /** What was answered each time a wait was over and its conversation could go on. */ answers, taker, takers, theirs, giver, /** What the person is told of each part now, and every time they were; `since`: of what nobody was here to tell as it happened. */ told, toldEver, since, home, /** For which rounds a part was to start, and that their work was stopped or taken back. */ worked, takeBack() { takenBack = true; }, get slots() { return slots; }, session, start: (task: string, at = session) => start(at, task), parts, get queue() { return queue; },
    get host() { return host; }, get adapter() { return adapter; }, get dispatches() { return dispatches; }, authority, asks(more: Partial<AgentStartRequest>) { asks = more; }, holds(more: Partial<AgentStartAuthority>) { extra = more; }, choose(yes: boolean) { chosen = yes; }, subtasks: () => withParts(adapter.subagents, adapter, dispatches),
    /** `cards`: they are put up anew too, by what is kept. */
    async restart(cards = false) { closeScenes(); await adapter.close(); slots.close(); slots = placesOf(); if (cards) queue = new AgentReviewQueue({ permissions: queue.permissions }); await open(); },
    /** What is on disk now is what the next `kill` finds. */
    killedNow() { cpSync(join(home, "runtime"), join(home, "then"), { recursive: true }); },
    /** Killed, not closed, and opened again: what is on disk is what was there at that moment. `write`: killed as it closes, right after that one of its writes; false where it made fewer. */
    async kill(write?: number) {
      const runtime = join(home, "runtime"), then = join(home, "then"), exec = DatabaseSync.prototype.exec;
      let writes = 0;
      if (write !== undefined) DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) { exec.call(this, sql); if (sql === "COMMIT" && ++writes === write) cpSync(runtime, then, { recursive: true }); };
      else if (!existsSync(then)) await cp(runtime, then, { recursive: true });
      try { closeScenes(); await adapter.close(); } finally { DatabaseSync.prototype.exec = exec; }
      slots.close(); slots = placesOf();
      const killed = existsSync(then);
      if (killed) { await rm(runtime, { recursive: true, force: true }); await rename(then, runtime); }
      await open();
      return killed;
    },
    /** It is turned off, whether it is up or asleep, or it only goes to sleep. */
    stopPlugin(sleeps = false) {
      active = false; asleep = sleeps; stop.abort(new Error("stopped"));
      if (!sleeps) void turnedOff();
    },
    /** The person turned the other plugin off, or no longer lets this one's AI work, and the Host looks at what that ends. */
    turnedOff: () => turnedOff(),
    async startPlugin() { startPlugin(); }, letStart(yes: boolean) { leave = yes; }, allow(n: number) { limit = n; limitChanged(); },
    rounds: async (id = session.session_id) => { const view = await adapter.readSession({ runtime_id: "prologue", session_id: id }); return Promise.all(view.runs.map(run => adapter.read(run))); },
    ended: async (ref: AgentRunRef) => until(async () => { const view = await adapter.read(ref); return view.ended_at ? view : undefined; }) };
}

export const step = { name: "board-open", input: { id: "figures", title: "Check the figures", onFailure: "block-for-human" } };
export const handOut = (role: string | undefined = "personal:checker", brief = "CHECK_THE_FIGURES in the draft.") => ({ name: "delegate-work", input: { title: "Figures", brief, acceptance: "Each figure has a source.", ...(role ? { role } : {}) } });
export const said = (body: Body) => JSON.stringify(body.messages);
