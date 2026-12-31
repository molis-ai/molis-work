import type { UiPluginClientHost, UiRunFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import { agentRoundMessages, agentRoundOver, isTerminalAgentPhase, type AgentRunRef, type AgentRunView, type AgentSessionView, type AgentSubagentCommand, type AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { heldForPerson, openWaits, queuedByPerson, type AgentCollaborationSessionView, type AgentPartQuestion } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { MwSubtaskDetail } from "../ui/boards.js";
import { changeName } from "../ui/reading-turn.js";
import { t } from "../ui/text.js";
import { type AgentSubtaskRead, type AgentSubtaskSourcePorts, createAgentSubtaskSource } from "./subtask-state.js";

/** The platform's actions a page calls for it, as the plugin. Their contracts with every schema stay out of a page's own code. */
export const CONVERSATION_CALLS = { session: "agent.session.read", round: "agent.run.read", control: "agent.run.control", send: "agent.inputs.send", waits: "agent.collaboration.read", wait: "agent.collaboration.control", part: "agent.subagents.command", sent: "agent.subagents.request", undo: "agent.conversation.undo" } as const;
/** Those that only read: one with no answer can simply be asked again. */
const READS: ReadonlySet<keyof typeof CONVERSATION_CALLS> = new Set(["session", "round", "waits", "sent"] as const);

export interface AgentConversationSourcePorts extends Pick<AgentSubtaskSourcePorts, "drafts" | "labels" | "text" | "action"> {
  /** The page's own client and followers, as its host gives them. */
  readonly host: Pick<UiPluginClientHost, "invokeAction" | "onRefresh"> & { readonly runs: UiRunFollower };
  /**
   * Starts a round in the person's own words, through a route of the plugin's that carries them as `original_input`, so the platform knows them
   * for the person's; answers once it is accepted. `latest`: null for the first round of a conversation. A page that leaves this out shows its
   * conversations, answers and stops them, and adds to a round that is on.
   */
  start?(session_id: string, input: { readonly request_id: string; readonly text: string }, latest: AgentRunView | null, signal: AbortSignal): Promise<void>;
  /** What the page shows of a round beside its words: its questions (`awaiting_input`), those of a part it handed out that are the person's among them, and a place for the platform's card while something waits for the person's approval (`approval`), in the round or in what it handed out. */
  details?(session_id: string, round: AgentRunView, asks: { readonly approval: boolean }): MwSubtaskDetail[] | Promise<MwSubtaskDetail[]>;
}

/** What is known of a conversation on show: its rounds that ended never change, and the one that is on is followed. */
const TAKE_BACK = "take-back";
/** What the AI changed there that the person can take back, or has, each with its one press: under the words of the conversation, with nothing for the plugin to write. */
const changesOf = (rounds: readonly AgentRunView[]): MwSubtaskDetail[] => rounds.filter(agentRoundOver).flatMap(({ ref, activity }) => activity.flatMap(step => step.undos ?? []).map(undo => ({
  id: `undo:${undo.undo_id}`, content: { text: [`${t.text(undo.state === "undone" ? "common.reading.undone" : "common.reading.changed")} ${changeName(undo)}`, ...(undo.state === "failed" ? [undo.detail || t.text("common.reading.undo-failed")] : [])].join("\n") },
  ...(undo.state === "undone" ? {} : { actions: [{ id: TAKE_BACK, label: t.text("common.reading.undo"), ref: JSON.stringify({ run: ref, undo_id: undo.undo_id }), pendingSafe: true }] }) })));

interface Shown { readonly invalidate: () => void; readonly ended: Map<string, AgentRunView>; /** What it waits for, and whether something below it asks, as of the platform's last word. */ standing?: Promise<AgentCollaborationSessionView | undefined>; session?: AgentSessionView; live?: AgentRunView; /** What the round that is on asks, read whole. */ asked?: { readonly key: string; readonly questions: Promise<AgentRunView["awaiting_input"]> }; following?: { readonly run_id: string; stop(): void } }

/**
 * One of a plugin's own conversations, for `createSubtaskConversation`: read, followed and controlled through the page's own client, with nothing
 * written by the plugin. A target is the conversation's session id, as `agent.sessions.list` names it.
 */
export function createAgentConversationSource({ host, start, details, ...ports }: AgentConversationSourcePorts) {
  /** What parts ask, by the name it has here: two of them may call theirs the same. And what was answered of it, by the request. */
  const ofParts = new Map<string, AgentPartQuestion>(), sentTo = new Map<string, AgentPartQuestion>();
  const shown = new Map<string, Shown>(), session = (session_id: string) => ({ runtime_id: "prologue", session_id });
  const invoke = <Output>(call: keyof typeof CONVERSATION_CALLS, input: unknown) => host.invokeAction<Output>({ capability_id: CONVERSATION_CALLS[call] }, input, { readOnly: READS.has(call) });
  /** What the platform refused did not happen, and why is said; an answer that was lost says neither. */
  const refusable = async (done: () => Promise<AgentSubagentRequestResult>): Promise<AgentSubagentRequestResult> => {
    try { return await done(); } catch (error) {
      const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };
      if (typeof status !== "number" || status < 400 || status >= 500) throw error;
      return { state: "not-applied", reason: typeof message === "string" && message ? message : ports.text("action-failed") };
    }
  };
  /**
   * The stream only says that a round asks. What it asks, and among what the person may choose, is read where the round is kept: once for each question,
   * and again only while one that is asked is not there yet or cannot be answered.
   */
  const asking = async (id: string, at: Shown, live: AgentRunView): Promise<AgentRunView> => {
    const asks = live.awaiting_input;
    if (!asks.some(({ unavailable_code }) => unavailable_code === "loading")) return live;
    const key = JSON.stringify(asks.map(({ pending_id, pending_revision }) => [pending_id, pending_revision]));
    if (at.asked?.key !== key) {
      const asked = at.asked = { key, questions: invoke<AgentRunView>("round", [session(id), live.ref]).then(round => round.awaiting_input) }, again = () => { if (at.asked === asked) delete at.asked; };
      asked.questions.then(found => { if (!asks.every(({ pending_id }) => found.some(one => one.pending_id === pending_id && !one.unavailable_code))) again(); }, again);
    }
    return { ...live, awaiting_input: await at.asked.questions };
  };
  /** The rounds, oldest first. While one is on it comes from the stream, and nothing is asked again for each word of it. */
  const rounds = async (id: string): Promise<{ session: AgentSessionView; rounds: AgentRunView[] }> => {
    const at = shown.get(id), known = at?.live && at.session, view = known || await invoke<AgentSessionView>("session", [session(id)]), ended = at?.ended ?? new Map<string, AgentRunView>();
    const read = await Promise.all(view.runs.map(async run => {
      const latest = run.run_id === view.latest_run?.ref.run_id;
      if (latest) return at?.live ? asking(id, at, at.live) : view.latest_run!;
      const round = ended.get(run.run_id) ?? await invoke<AgentRunView>("round", [session(id), run]);
      ended.set(run.run_id, round);
      return round;
    }));
    const latest = read.at(-1);
    if (at) {
      at.session = view;
      if (latest && !isTerminalAgentPhase(latest.phase)) { if (at.following?.run_id !== latest.ref.run_id) follow(id, at, latest.ref); }
      else at.following?.stop();
    }
    return { session: view, rounds: read };
  };
  function follow(id: string, at: Shown, run: AgentRunRef): void {
    at.following?.stop();
    const leave = host.runs.follow(session(id), run, view => { at.live = view; at.invalidate(); }, () => { stop(); at.invalidate(); });
    const stop = () => { leave(); delete at.live; if (at.following?.run_id === run.run_id) delete at.following; };
    at.following = { run_id: run.run_id, stop };
  }
  const applied = (run: AgentRunRef): AgentSubagentRequestResult => ({ state: "applied", run });
  const standing = async (id: string) => (await invoke<{ sessions: AgentCollaborationSessionView[] }>("waits", session(id))).sessions[0];
  /** What it waits for after its last round, or is held at. A round the person queued there is theirs. */
  const waitsOf = (view: AgentCollaborationSessionView | undefined) => openWaits(view).filter(({ wait }) => !queuedByPerson(wait));
  return createAgentSubtaskSource({ ...ports,
    async action(view, action, requestId, signal) {
      if (action.id !== TAKE_BACK) return ports.action ? ports.action(view, action, requestId, signal) : { state: "not-applied", reason: ports.text("unavailable") };
      const given = JSON.parse(action.ref) as { run: AgentRunRef; undo_id: string }, at = shown.get(view.target);
      const result = await refusable(async () => { await invoke("undo", { session: session(view.target), ...given }); return applied(given.run); });
      // The round has long ended: what is known of it is read anew.
      at?.ended.delete(given.run.run_id); at?.invalidate();
      return result.state === "applied" ? { state: "applied" } : { state: "not-applied", reason: result.state === "not-applied" ? result.reason : ports.text("action-failed") };
    },
    async subscribe(id, invalidate, signal) {
      const at: Shown = { invalidate, ended: shown.get(id)?.ended ?? new Map() };
      // What it goes on with by itself between its rounds, and what waits below it, the platform tells the page.
      const off = host.onRefresh(() => { delete at.standing; invalidate(); }), close = () => { off(); at.following?.stop(); if (shown.get(id) === at) shown.delete(id); };
      shown.get(id)?.following?.stop();
      shown.set(id, at);
      signal.addEventListener("abort", close, { once: true });
      return close;
    },
    async read(id): Promise<AgentSubtaskRead> {
      const { session: view, rounds: all } = await rounds(id), latest = all.at(-1), on = latest !== undefined && !agentRoundOver(latest), at = shown.get(id);
      // While a round is on that is asked once, and again when the platform says that something changed: not for each word.
      if (at && !on) delete at.standing;
      const stands = latest && await (at ? at.standing ??= standing(id) : standing(id)).catch(error => { delete at?.standing; throw error; }), open = on ? [] : waitsOf(stands), asks_approval = stands?.asks_approval;
      // A part's question is asked, and answered, here like one of the round's own.
      const asks = (stands?.asks ?? []).map(one => { const pending_id = `${one.subagent_id}/${one.question.pending_id}`; ofParts.set(pending_id, one); return { ...one.question, pending_id }; });
      const more = latest && await details?.(id, asks.length ? { ...latest, awaiting_input: [...latest.awaiting_input, ...asks] } : latest, { approval: latest.phase === "awaiting-review" || asks_approval === true });
      const changed = changesOf(all);
      // An answer that was kept and that nobody had taken up: the page closed in between, or the platform refused it then.
      const kept = view.queued_inputs?.find(({ key, left_by }) => latest && left_by?.run_id === latest.ref.run_id && !left_by.applied && key?.startsWith("answer."));
      return { conversation: { child: { role_id: latest?.frozen.role_id ?? "", role_name: view.title, ...(latest ? { child_run: latest.ref, activity: latest.activity } : {}) }, messages: agentRoundMessages(all),
        phase: latest?.phase ?? "starting", ...(latest ? {} : { fresh: true as const }), ...(open.length ? { wait: { held: open.some(heldForPerson) } } : {}), ...(asks.length || asks_approval ? { below: asks.length ? "answer" as const : "approval" as const } : {}), ...(kept ? { queued_answer: { pending_id: kept.key!.slice("answer.".length), pending_revision: 1 } } : {}), ...(on || start && !view.recovery ? {} : { input_unavailable: view.recovery?.reason ?? ports.text("unavailable") }) }, ...(changed.length || more?.length ? { details: [...changed, ...more ?? []] } : {}) };
    },
    command: (id, command: AgentSubagentCommand, signal) => refusable(async () => {
      const at = session(id);
      if (command.kind === "continue") {
        if (!start) return { state: "not-applied", reason: ports.text("unavailable") };
        await start(id, command, (await rounds(id)).rounds.at(-1) ?? null, signal);
        // The first round has none before it.
        return applied(command.child_run ?? { session_id: id, run_id: "" });
      }
      if (command.kind === "send") {
        const { input_id } = await invoke<{ input_id: string }>("send", { ...at, run_id: command.child_run.run_id, text: command.text, key: command.request_id, require_running: true });
        return { ...applied(command.child_run), input_id } as AgentSubagentRequestResult;
      }
      if (command.kind === "stop") {
        const latest = (await rounds(id)).rounds.at(-1);
        // The round that is on; between rounds, all it waits for, so it goes on by itself no more.
        if (latest && !agentRoundOver(latest)) await invoke("control", [at, command.child_run, { kind: "stop" }]);
        else for (const { wait: { wait_id } } of waitsOf(await standing(id))) await invoke("wait", { runtime_id: at.runtime_id, kind: "cancel-wait", wait_id });
        return applied(command.child_run);
      }
      if (command.kind === "answer") {
        const part = ofParts.get(command.pending_id);
        if (part) {
          sentTo.set(command.request_id, part);
          return invoke<AgentSubagentRequestResult>("part", [at, part.parent_run, part.subagent_id, { ...command, child_run: part.child_run, pending_id: part.question.pending_id }]);
        }
        const { request_id: _request, child_run, ...answer } = command;
        await invoke("control", [at, child_run, answer]);
        // A question kept over a restart has no round left to take the answer: the next one does.
        const queued = queuedAnswerFor((await invoke<AgentSessionView>("session", [at])).queued_inputs, child_run.run_id, answer.pending_id);
        return { ...applied(child_run), answer_delivery: queued ? "queued" : "delivered" } as AgentSubagentRequestResult;
      }
      if (command.kind !== "resume-answer") return { state: "not-applied", reason: ports.text("unavailable") };
      // The platform takes it up, as the round that asked was started: a page begins no round but the person's own.
      await invoke("control", [at, command.child_run, { kind: "take-up", pending_id: command.pending_id }]);
      return applied(command.child_run);
    }),
    /** A request whose answer was lost: what it was to bring is in the conversation, or it did not arrive. */
    async check(id, request) {
      const part = sentTo.get(request);
      if (part) return invoke<AgentSubagentRequestResult>("sent", [session(id), part.parent_run, part.subagent_id, request]);
      const all = (await rounds(id)).rounds, found = all.find(round => round.original_input?.ref.input_id === request || round.turns.some(turn => turn.steer?.key === request));
      return found ? applied(found.ref) : { state: "unknown" };
    },
  });
}
