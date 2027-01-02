/**
 * A plugin that takes work: what the work-executor protocol asks of it, over conversations of its own in the runtime a test already has. It
 * is neither Coding nor anything the platform knows, and answers both ways it is reached: as `DispatchTakers`, and as the person's client.
 */
import { ActionError, type BoundActionClient, type WorkExecutorSession, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import { heldForPerson, openWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentInputSend } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { isTerminalAgentPhase, planTextMaterial, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DispatchSlots, goOn, hostSupplement, type AgentHost, type AgentStartAuthority, type DispatchPlace, type DispatchTakers, type PartKeeper } from "@molis-ai/molis-work-service-agent-host";
import { agentPrompt } from "./agent-prompts.js";
import { roleOfCapability, roleViews } from "./work-executor-fake.js";

export const TAKER = "c2b0f5d8-1a57-4c39-9a41-6f5f0e9b7d10", MAKER = `plugin:${TAKER}/maker`;
const MANIFEST: AgentManifest = { roles: [{ role_id: "maker", name: "Maker", execution: "operate", prompts: ["maker"], host_tools: ["ask-user", "read-file", "write", "board-read", "board-open", "board-report", "board-wait", "dispatch-subagent", "await-subagents", "steer-subagent"] }] };
type Start = Parameters<DispatchTakers["start"]>[2];

export function workTaker(at: () => { readonly host: AgentHost; readonly adapter: AgentRuntimeAdapter }, home: string, person: { readonly project_id: string; readonly actor_id: string }) {
  const owner = { ...person, plugin_id: TAKER, install_id: "taker" }, runtimeOf = (id: string) => ({ runtime_id: "prologue" as const, session_id: id.slice("made:".length) });
  const taker = { on: true, /** Its rounds change files. */ changes: false, /** What it is asked for is a review (`AgentRoleDeclaration.reviews`). */ reviews: false, /** It has a way that changes nothing too. */ looks: false, /** By conversation, what the person set it to work as since it was opened. */ modes: new Map<string, "make" | "look">(), /** The person lets it begin work: taken back, its other actions stay. */ begins: true, folders: [{ workspace_id: "main", name: "main" }], opened: [] as Array<{ place: Omit<DispatchPlace, "plugin_id" | "title">; given: { title: string; done_when?: string } }>, started: [] as string[], /** The round it says every start goes on from, in place of the words it was given. */ claims: undefined as string | undefined, /** What each round was asked to leave to whoever started it. */ tells: [] as string[][], /** How many rounds hold each plugin up as the one that does them. */ kept: new Map<string, number>(), get up(): number { return this.kept.get(TAKER) ?? 0; }, /** Why none of its conversations goes on by itself, for good: the runtime holds it for the person. */ refuses: "",
    /** Told right before it opens or starts anything, or puts something into a round: a test changes the world there. */
    before: async (_what: "open" | "start" | "tell"): Promise<void> => {}, /** Told of every look at one of its conversations. */ looked: () => {} };
  const standing = () => { if (!taker.on) throw new ActionError("actions.unavailable", "It takes no work now", { text_key: "common.error.unavailable" }); };
  /** By round, what whoever started it tells the person itself. */
  const told = new Map<string, readonly WorkExecutorTelling[]>();
  const slots = new DispatchSlots({ apart: run => run(), limit: () => 3, onLimit: () => () => {}, changed: () => {}, failures: { failed: (_key, error) => { throw error; }, worked: () => {} } });
  const authority = (): AgentStartAuthority => ({ startedBy: "person", sidePanel: () => true, sessionInstallation: { generation: "1", childSlot: async (child, _subject, grant) => slots.slot(child, `sub-task ${child} under ${grant.version}`, () => { standing(); grant.assertCurrent(); }, null) }, manifest: taker.reviews ? { roles: MANIFEST.roles.map(role => ({ ...role, reviews: true as const })) } : MANIFEST, prompts: [agentPrompt("maker", "You make what is asked.")], authorizedDirectories: [home], assertBeforeStart: standing, assertBeforeDispatch: standing,
    actions: async () => ({ discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }) });
  const directory = { canonical_path: home, realpath_verified: true as const };

  const open = async (place: Omit<DispatchPlace, "plugin_id" | "title">, given: { title: string; done_when?: string }, check: () => void) => {
    await taker.before("open"); check(); standing();
    const { session_id } = await at().host.createSession("prologue", { ...owner, title: given.title, role_id: "maker" }, authority());
    taker.opened.push({ place, given });
    taker.modes.set(`made:${session_id}`, place.role_id === "looker" ? "look" : "make");
    return { session_id: `made:${session_id}`, runtime_session_id: session_id };
  };
  const start = async (id: string, { task, materials, resume_answer, original_input, caller_tells, pieces_of_work }: Pick<Start, "task" | "materials" | "resume_answer" | "original_input" | "caller_tells" | "pieces_of_work">, check: () => void) => {
    await taker.before("start"); check(); standing();
    const session = runtimeOf(id), { ref } = await at().host.start("prologue", { ...owner, session, role_id: "maker", task, action_gateway: true, directory, ...(materials?.length ? { text_materials: materials.map(({ title, text }, at) => planTextMaterial({ material_id: `handed-over-${at}`, title, text })) } : {}), ...(taker.claims ? { continued_from: { session_id: session.session_id, run_id: taker.claims } } : original_input ? { original_input } : {}),
      // As Coding does: what waits in the conversation goes along.
      ...(resume_answer ? { resume_answer: { ...resume_answer, run_id: resume_answer.run_id } } : { queued: "carry" as const }) }, { ...authority(), caller_tells: caller_tells ?? [], ...(pieces_of_work ? { pieces_of_work } : {}), ...(original_input ? { original_input: { ...original_input, install_id: owner.install_id } } : {}) });
    taker.started.push(task);
    told.set(ref.run_id, caller_tells ?? []); taker.tells.push([...caller_tells ?? []]);
    return { run_id: ref.run_id };
  };
  const read = async (id: string): Promise<WorkExecutorSession> => {
    taker.looked();
    const { adapter } = at(), session = runtimeOf(id), view = await adapter.readSession(session), runs = await Promise.all(view.runs.map(run => adapter.read(run))), phase = runs.at(-1)?.phase;
    // It says itself that a turn that ended is not its end while it waits for something of its own.
    standing();
    const open = openWait((await adapter.collaboration!.read(owner.project_id, session.session_id))[0]), waits = open !== undefined && !heldForPerson(open);
    return { session_id: id, title: "", mode: taker.modes.get(id) ?? null, runs, runtime_session_id: session.session_id, recovery: null, queued_inputs: view.queued_inputs,
      state: !phase ? "idle" : ["awaiting-input", "awaiting-review", "paused"].includes(phase) ? "waiting-person" : phase === "reconcile-required" ? "needs-check" : !isTerminalAgentPhase(phase) ? "running" : waits ? "waiting" : open ? "waiting-person" : "ended" };
  };
  const control = async (id: string, run_id: string, { continue_after_answer, ...given }: { kind?: string; pending_id?: string; continue_after_answer?: false }, check: () => void) => {
    check(); standing();
    const { adapter } = at(), { session_id } = runtimeOf(id), run = { session_id, run_id };
    if (given.kind === "steer") {
      await taker.before("tell");
      const { relayed, ...send } = given as typeof given & AgentInputSend & { relayed?: { key: string; text: string } };
      return { receipt: await adapter.inputs!.send(run, hostSupplement({ ...send, source: "host" }, [], [], undefined, undefined, relayed?.key === send.key ? relayed?.text : undefined), () => { check(); standing(); }) };
    }
    const parked = given.kind === "answer" && (await adapter.read(run)).awaiting_input.some(question => question.pending_id === given.pending_id && question.parked);
    await adapter.control(run, given as never);
    // An answer to a question its turn no longer waits on starts the next one, unless the caller does that.
    const queued = parked && continue_after_answer !== false && (await adapter.readSession(runtimeOf(id))).queued_inputs?.find(one => one.key === `answer.${given.pending_id}`);
    if (queued) await start(id, { task: "Go on with the answer.", caller_tells: [...told.get(run_id) ?? []], resume_answer: { run_id, pending_id: given.pending_id!, queued_input_id: queued.input_id } }, check);
  };

  const takers: DispatchTakers = {
    list: async (_space, why) => [{ plugin_id: TAKER, title: "Workshop", ...(why && !taker.on ? { idle: { roles: [{ role_id: "maker", title: "Maker" }], problem: "还没有模型" } } : {}), roles: taker.on ? [{ role_id: "maker", title: "Maker", mode: "make", purpose: "Makes things", ...(taker.changes ? { changes_files: true as const } : {}) }, ...(taker.looks ? [{ role_id: "looker", title: "Looker", mode: "look", read_only: true as const }] : [])] : [], folders: taker.folders, folder: taker.folders[0]?.workspace_id ?? null }],
    standing: async () => { standing(); return { title: "Workshop", session_kind: "made_thing", version: "taker", stoppedByPerson: () => false, assertCurrent: standing }; },
    open: async (_space, { role_id, workspace_id }, given, check) => open({ role_id, workspace_id }, given, check),
    start: async (_space, { session_id }, given, check) => start(session_id, given, check),
    read: async (_space, { session_id }) => read(session_id),
    control: async (_space, { session_id }, run_id, given, check) => { await control(session_id, run_id, given, check); },
  };
  const views = roleViews(TAKER, "Workshop", "made_thing");
  const client = { discover: async () => !taker.on ? [] : taker.begins ? views : views.map(view => ["session.read", "run.control"].includes(roleOfCapability(TAKER, view.capability_id)) ? view
    : { ...view, availability: { available: false as const, code: "actions.not_granted", reason: "Taken back" } }), discoverOne: async () => undefined, invoke: async ({ capability_id }: { capability_id: string }, input: Record<string, any>, during?: { assert_authority_current?(): void }) => {
    const check = () => { during?.assert_authority_current?.(); };
    check();
    switch (roleOfCapability(TAKER, capability_id)) {
      case "state": return { modes: [{ id: "make", title: "Maker", role_id: "maker" }], default_mode: "make", workspace_id: "main", workspaces: taker.folders };
      case "session.open": return open({ role_id: "maker", workspace_id: null }, { title: input.title, done_when: "" }, check);
      case "session.read": return read(input.session_id);
      case "run.start": return start(input.session_id, input as never, check);
      case "run.control": { const { session_id, run_id, ...given } = input; return { accepted: true, ...await control(session_id, run_id, given, check) }; }
      default: throw new Error(capability_id);
    }
  } } as unknown as BoundActionClient;
  return { taker, takers, client, owner, authority, slots,
    /** What the Host needs up for a round there (`dispatch/kept.ts`): this one, unless it is off, and whoever handed the part out as `giver` has it. */
    parts: (failed: (error: unknown) => void, giver: () => Promise<{ release(): void } | null> = async () => ({ release() {} })): PartKeeper => ({ failed: (_session, error) => failed(error),
      keepUp: async (_space, plugin, as) => { if (as === "giver") return giver(); if (plugin === TAKER && !taker.on) return null; let held = true; const count = (by: number) => { taker.kept.set(plugin, (taker.kept.get(plugin) ?? 0) + by); }; count(1); return { release() { if (held) { held = false; count(-1); } } }; } }),
    /** One of its conversations goes on by itself: the runtime asks, and it starts the round like the last. */
    goOn: async (request: Parameters<typeof goOn>[1]) => taker.refuses ? { refused: { code: taker.refuses } } : goOn(at().host, request, owner, { ...authority(), startedBy: "job" }) };
}
