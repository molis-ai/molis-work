/**
 * A plugin that takes work: what the work-executor protocol asks of it, over conversations of its own in the runtime a test already has. It
 * is neither Coding nor anything the platform knows, and answers both ways it is reached: as `DispatchTakers`, and as the person's client.
 */
import { ActionError, type BoundActionClient, type WorkExecutorSession } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isTerminalAgentPhase, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { DispatchSlots, goOn, type AgentHost, type AgentStartAuthority, type DispatchPlace, type DispatchTakers } from "@molis-ai/molis-work-service-agent-host";
import { agentPrompt } from "./agent-prompts.js";
import { roleOfCapability, roleViews } from "./work-executor-fake.js";

export const TAKER = "c2b0f5d8-1a57-4c39-9a41-6f5f0e9b7d10", MAKER = `plugin:${TAKER}/maker`;
const MANIFEST: AgentManifest = { roles: [{ role_id: "maker", name: "Maker", execution: "operate", prompts: ["maker"], host_tools: ["ask-user", "read-file", "write", "board-read", "board-open", "board-report", "board-wait", "dispatch-subagent", "await-subagents", "steer-subagent"] }] };
type Start = Parameters<DispatchTakers["start"]>[2];

export function workTaker(at: () => { readonly host: AgentHost; readonly adapter: AgentRuntimeAdapter }, home: string, person: { readonly project_id: string; readonly actor_id: string }) {
  const owner = { ...person, plugin_id: TAKER, install_id: "taker" }, runtimeOf = (id: string) => ({ runtime_id: "prologue" as const, session_id: id.slice("made:".length) });
  const taker = { on: true, folders: [{ workspace_id: "main", name: "main" }], opened: [] as Array<{ place: Omit<DispatchPlace, "plugin_id" | "title">; given: { title: string; done_when: string } }>, started: [] as string[], /** How many times it is held up now. */ up: 0,
    /** Told right before it opens or starts anything: a test changes the world there. */
    before: async (_what: "open" | "start"): Promise<void> => {} };
  const standing = () => { if (!taker.on) throw new ActionError("actions.unavailable", "It takes no work now", { text_key: "common.error.unavailable" }); };
  const slots = new DispatchSlots({ limit: () => 3, onLimit: () => () => {}, changed: () => {}, failures: { failed: (_key, error) => { throw error; }, worked: () => {} } });
  const authority = (): AgentStartAuthority => ({ startedBy: "person", sidePanel: () => true, sessionInstallation: { generation: "1", childSlot: async (child, _subject, grant) => slots.slot(child, `sub-task ${child} under ${grant.version}`, () => { standing(); grant.assertCurrent(); }, null) }, manifest: MANIFEST, prompts: [agentPrompt("maker", "You make what is asked.")], authorizedDirectories: [home], assertBeforeStart: standing, assertBeforeDispatch: standing,
    actions: async () => ({ discover: async () => [], invoke: async () => { throw new Error("nothing here"); } }) });
  const directory = { canonical_path: home, realpath_verified: true as const };

  const open = async (place: Omit<DispatchPlace, "plugin_id" | "title">, given: { title: string; done_when: string }, check: () => void) => {
    await taker.before("open"); check();
    const { session_id } = await at().host.createSession("prologue", { ...owner, title: given.title, role_id: "maker" }, authority());
    taker.opened.push({ place, given });
    return { session_id: `made:${session_id}`, runtime_session_id: session_id };
  };
  const start = async (id: string, { task, resume_answer, original_input }: Pick<Start, "task" | "resume_answer" | "original_input">, check: () => void) => {
    await taker.before("start"); check();
    const session = runtimeOf(id), { ref } = await at().host.start("prologue", { ...owner, session, role_id: "maker", task, action_gateway: true, directory, ...(original_input ? { original_input } : {}),
      ...(resume_answer ? { resume_answer: { ...resume_answer, run_id: resume_answer.run_id } } : {}) }, { ...authority(), ...(original_input ? { original_input: { ...original_input, install_id: owner.install_id } } : {}) });
    taker.started.push(task);
    return { run_id: ref.run_id };
  };
  const read = async (id: string): Promise<WorkExecutorSession> => {
    const { adapter } = at(), session = runtimeOf(id), view = await adapter.readSession(session), runs = await Promise.all(view.runs.map(run => adapter.read(run))), phase = runs.at(-1)?.phase;
    // It says itself that a turn that ended is not its end while it waits for something of its own.
    const wait = (await adapter.collaboration!.read(owner.project_id)).find(one => one.session_id === session.session_id), waits = wait?.wait?.state === "waiting" || wait?.continuation?.state === "armed" || wait?.continuation?.state === "claimed";
    return { session_id: id, title: "", mode: null, runs, runtime_session_id: session.session_id, recovery: null, for_caller: null, queued_inputs: view.queued_inputs,
      state: !phase ? "idle" : ["awaiting-input", "awaiting-review", "paused"].includes(phase) ? "waiting-person" : phase === "reconcile-required" ? "needs-check" : !isTerminalAgentPhase(phase) ? "running" : waits ? "waiting" : "ended" };
  };
  const control = async (id: string, run_id: string, { continue_after_answer, ...given }: { kind?: string; pending_id?: string; continue_after_answer?: false }, check: () => void) => {
    check();
    const { adapter } = at(), { session_id } = runtimeOf(id), run = { session_id, run_id };
    const parked = given.kind === "answer" && (await adapter.read(run)).awaiting_input.some(question => question.pending_id === given.pending_id && question.parked);
    // A stop of the latest turn also ends what the conversation waits for after it.
    const waits = given.kind === "stop" && (await read(id)).state === "waiting" && (await adapter.collaboration!.read(owner.project_id, session_id))[0]?.wait;
    if (waits) await adapter.collaboration!.control(owner.project_id, { kind: "cancel-wait", wait_id: waits.wait_id, note: "Stopped" }, owner.actor_id);
    else await adapter.control(run, given as never);
    // An answer to a question its turn no longer waits on starts the next one, unless the caller does that.
    const queued = parked && continue_after_answer !== false && (await adapter.readSession(runtimeOf(id))).queued_inputs?.find(one => one.key === `answer.${given.pending_id}`);
    if (queued) await start(id, { task: "Go on with the answer.", resume_answer: { run_id, pending_id: given.pending_id!, queued_input_id: queued.input_id } }, check);
  };

  const takers: DispatchTakers = {
    list: async () => [{ plugin_id: TAKER, title: "Workshop", roles: taker.on ? [{ role_id: "maker", title: "Maker", purpose: "Makes things" }] : [], folders: taker.folders, folder: taker.folders[0]?.workspace_id ?? null }],
    standing: async () => { standing(); return { title: "Workshop", session_kind: "made_thing", version: "taker", stoppedByPerson: () => false, assertCurrent: standing }; },
    open: async (_space, { role_id, workspace_id }, given, check) => open({ role_id, workspace_id }, given, check),
    start: async (_space, { session_id }, given, check) => start(session_id, given, check),
    awake: async () => { taker.up++; return { release: () => { taker.up--; } }; },
    read: async (_space, { session_id }) => read(session_id),
    control: async (_space, { session_id }, run_id, given, check) => control(session_id, run_id, given, check),
  };
  const views = roleViews(TAKER, "Workshop", "made_thing");
  const client = { discover: async () => taker.on ? views : [], discoverOne: async () => undefined, invoke: async ({ capability_id }: { capability_id: string }, input: Record<string, any>, during?: { assert_authority_current?(): void }) => {
    const check = () => { during?.assert_authority_current?.(); };
    check();
    switch (roleOfCapability(TAKER, capability_id)) {
      case "state": return { modes: [{ id: "make", title: "Maker", role_id: "maker" }], default_mode: "make", images: false, workspace_id: "main", workspaces: taker.folders };
      case "session.read": return read(input.session_id);
      case "run.start": return start(input.session_id, input as never, check);
      case "run.control": { const { session_id, run_id, ...given } = input; await control(session_id, run_id, given, check); return { accepted: true }; }
      default: throw new Error(capability_id);
    }
  } } as unknown as BoundActionClient;
  return { taker, takers, client, owner,
    /** One of its conversations goes on by itself: the runtime asks, and it starts the round like the last. */
    goOn: (request: Parameters<typeof goOn>[1]) => goOn(at().host, request, owner, { ...authority(), startedBy: "job" }) };
}
