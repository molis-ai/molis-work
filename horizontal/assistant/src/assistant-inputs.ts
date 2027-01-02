import type { ObservationHandiwork } from "@molis-ai/molis-work-contracts/services/observation";
import type { ObjectChange } from "@molis-ai/molis-work-contracts/services/scheduler";
import type { AssistantMemorySourceRef } from "@molis-ai/molis-work-service-memory";
import { roundMaterialId, carriesExternalSessionInput, sentMaterial } from "./assistant-external-sessions.js";
import { ASSIGNMENT, PERSON_SINCE, CONTINUATION_RESUME, PARKED_ANSWER, type PromptMaterial, type TaskPromptDelivery, hostSupplement, supplementMaterial, SKILL_BINDINGS } from "@molis-ai/molis-work-service-agent-host";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { FOLDER_ANSWER, HAND_BACK_TRIGGER, PROACTIVE_LOOK, REFRESH_OFFER, REPORT_ONLY, SUGGESTION_STARTED } from "./assistant-agent.js";
import { joinMaterialText, MATERIALS_NOTICE, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { isTerminalAgentPhase, type AgentActionClient, type AgentRunView, type AgentSessionView, type AgentRuntimeAdapter, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { personalInputText, AGENT_INPUT_KEY_PATTERN, AGENT_STEER_MODES, type AgentInputSend, type AgentInputsPort, type AgentSteerMode, type AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { saidAnswersIn } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AssistantContextSnapshot, AssistantMaterial, AssistantNamed, AssistantSendInput, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";

/** Validate the destination before looking up a work or its receipt. The
 * transport and direct callers share the same invalid combinations. */
export function checkDelivery(input: AssistantSendInput) {
  // A message cannot carry a question intent. Reject it before reserving a request or dispatching any words.
  if ("target" in input || "answer_to" in input) throw assistantErrors.invalid("Messages cannot select an answer target", { key: "common.error.invalid" });
  // D37. Re-asking starts a fresh round in the same work. Do not look up mixed targets.
  if (input.reask !== undefined && (!input.work_id || input.about !== undefined
    || input.delivery !== undefined || input.subtask !== undefined || input.steer_run_id !== undefined)) {
    throw assistantErrors.invalid("A re-ask needs the original work and no other destination",
      { key: "workbench.assistant.error.reask-separate" });
  }
  if (input.delivery !== undefined && (!(AGENT_STEER_MODES as readonly unknown[]).includes(input.delivery) || !input.work_id)) {
    throw assistantErrors.invalid("Invalid delivery mode for this input", { key: "workbench.assistant-composer-labels.this-work-does-not-take-that-way-of" });
  }
  if (input.goes_on_run !== undefined && (typeof input.goes_on_run !== "string" || !input.work_id || input.written_by !== "page"))
    throw assistantErrors.invalid("Only page-authored input goes on with a round of its work", { key: "common.error.invalid" });
  if (input.only_if_last !== undefined && (input.only_if_last !== true || !input.goes_on_run || input.reask !== undefined || input.board_go_on !== undefined
    || input.delivery !== undefined || input.steer_run_id !== undefined || input.about !== undefined || input.subtask !== undefined))
    throw assistantErrors.invalid("A conditional continuation needs a single original round", { key: "common.error.invalid" });
  if (input.steer_run_id !== undefined && (typeof input.steer_run_id !== "string" || !input.steer_run_id || !input.work_id ||
    input.subtask || input.about !== undefined)) {
    throw assistantErrors.invalid("Invalid run target for a supplement", { key: "workbench.assistant-send.run-changed" });
  }
}

/** Whom the person named: each once, by exact id. Naming is for work the Assistant itself hands on, so nothing else takes it. */
export function checkNamed({ hand_to, subtask }: Pick<AssistantSendInput, "hand_to" | "subtask">): AssistantSendInput["hand_to"] {
  if (hand_to === undefined) return undefined;
  if (!Array.isArray(hand_to) || subtask || hand_to.some(one => !one || typeof one.id !== "string" || !one.id || typeof one.title !== "string" || !one.title)
    || new Set(hand_to.map(({ id }) => id)).size !== hand_to.length) throw assistantErrors.invalid("Invalid named roles", { key: "common.error.invalid" });
  return hand_to.length ? hand_to.map(({ id, title }) => ({ id, title })) : undefined;
}

/** What became of a Send that reached a round already under way, or one that had just ended (its words wait for the next). */
type RoundInputOutcome = "steered" | "queued";

/** Host-authored events carry their own data. The displayed message is not parsed or sent as the person's task. */
export type DelegationEvent =
  | { source: "delegation"; /** The person's own words it is handed out for, each as they wrote it. */ person_said?: readonly string[]; brief: string; acceptance?: string; requirements?: readonly import("./assistant-delegation.js").ListedRequirement[]; /** A time the person set gave it out (`asksNobody`). */ asks_nobody?: true }
  | CorrectionEvent | HandBackEvent;
/**
 * What a look the Assistant takes by itself goes by: the kinds that are on (`habit`: one that stands only on what the person did themselves), when it
 * last looked and what it said before, with what became of it. `changed` and `by_hand` are the work records summed up, so that it starts from what
 * happened here and not from every list there is; none when the records are off or say nothing.
 */
export interface LookEvent { source: "look"; readonly looked_before: string | null; readonly room: number; readonly kinds: readonly { readonly kind: string; readonly name: string; readonly what: string; readonly habit?: true }[];
  readonly changed: readonly { readonly kind: string; readonly id: string; readonly at: string; readonly what: ObjectChange["what"]; readonly state?: string }[]; readonly by_hand: readonly ObservationHandiwork[];
  /** In the personal space: what changed in the overviews of the projects the person joined to it. */
  readonly elsewhere?: readonly { readonly space: string; readonly kind: string; readonly title: string; readonly at: string }[];
  /** `came_of`: how the conversation stands that the person started from it; only one that is not finished has an `id` to remind them by. */
  readonly said_before: readonly { readonly words: string; readonly said_at: string; readonly answer: "started" | "declined" | "later" | "withdrawn" | "lapsed" | "none"; readonly id?: string; readonly came_of?: CameOf; readonly since?: string;
    /** It still stands, and what was written ahead for it rests on something that says something else since: a new draft goes in under this id. */ readonly rewrite?: string }[] }
/** What became of a suggestion the person started: read from its conversation each time, never kept beside it. `put_away`: archived by the person before it was finished. */
export type CameOf = "finished" | "under_way" | "waiting" | "open" | "put_away" | "gone";
/** What the person said while a part is at work, for that round: their words as they wrote them, and nobody else's. */
export interface CorrectionEvent { source: "correction"; person_said: readonly string[] }
/** What a work's parts brought back while it waited for them: the parts by name, and how many are still under way. */
export interface HandBackEvent { source: "handback"; results: string[]; pending: number }

export type PageEvent = { source: "refresh-offer"; title: string; outcome: import("@molis-ai/molis-work-contracts/platform/ui").OwnedTextRef } | SuggestionEvent;
/** The person pressed Start on something the Assistant had said by itself (decision 141). All of it is what the Assistant wrote and where it stood, none of it the person's words. */
export interface SuggestionEvent { source: "suggestion"; readonly words: string; readonly inferred?: string; readonly first_step: string;
  /** `space`: a row of that project's overview. */
  readonly sources: readonly { readonly kind: string; readonly id: string; readonly title: string; readonly space?: string }[];
  readonly occasions: readonly { readonly record_id: string; readonly at: string }[];
  /** What it wrote ahead comes along as a material of this title. `next_step`: what its card said comes after the check, in the place of `first_step`. `changed_since`: what it was written from that says something else now. */
  readonly draft?: { readonly title: string; readonly next_step: string; readonly missing: readonly string[]; readonly changed_since: readonly string[] } }

export function pageEventOf(intent?: SendIntent): PageEvent | undefined {
  const event = intent?.event;
  return event?.source === "refresh-offer" || event?.source === "suggestion" ? event : undefined;
}

/** The text of this event is somebody's words, to be shown as they were written: a page's for the person, or the person's own to a part. */
export const relaysWords = (intent?: SendIntent): boolean => pageEventOf(intent) !== undefined || intent?.event?.source === "correction";

export function inputEvent(intent: SendIntent | undefined, text: string) {
  const event = intent?.event ?? (intent?.resume_wait ? { source: "wait" as const, reason: text } : undefined);
  if (!event) return;
  const prompt = { "refresh-offer": REFRESH_OFFER, suggestion: SUGGESTION_STARTED, wait: CONTINUATION_RESUME, delegation: ASSIGNMENT, correction: PERSON_SINCE, handback: HAND_BACK_TRIGGER, report: REPORT_ONLY, look: PROACTIVE_LOOK, "parked-answer": PARKED_ANSWER, "folder-answer": FOLDER_ANSWER }[event.source];
  if (event.source === "report") return { prompt, event: { source: event.source,
    tasks: event.tasks.map(({ title, outcome, source, detail }) => ({ title, outcome, source, detail })) } };
  return { prompt, event };
}

/** The page's `id` identifies the same supplement across retries, even if the Host lost its receipt.
 * `byHost` marks words from a page or the Host. `about` links a correction to the earlier input (D34). */
export interface SendIntent { submission_id?: string; schedule_label?: string; resume_wait?: "explicit" | "subtask-update"; reask?: true;
  folder?: ReturnType<typeof import("./assistant-service-shared.js").holdRoundFolder>;
  /** The person sent this in the workbench and named no folder: the round works in the default one. */
  default_folder?: true;
  /** The folder it should have worked in and cannot use now: gone from the disk, or no longer open to the Assistant. */
  no_folder?: StoredRound["no_folder"];
  /** The round this one goes on with, when its words are not the person's: it works in the folder that one had. */
  goes_on_run?: string;
  /** The page's conditional continuation still targets this round even when it inherits no folder. */
  only_after?: string;
  /** Whom the person named for it. */
  hand_to?: readonly AssistantNamed[];
  /** What it goes on from is the person's own doing: an account they connected. Their unread words go along. */
  persons_part?: true;
  /** What the round that waited could do (`assistant-given.ts`): this one goes on by itself from something that appeared or changed. */
  given?: ReadonlySet<string>;
  /** The rounds that waited for what the Host goes on with here. */
  goes_on_from?: readonly string[];
  folderAnswerRun?: string;
  /** Host-only, from the same scoped read as the supplied role bodies. */
  roles?: readonly PromptMaterial[];
  event?: PageEvent | DelegationEvent | { source: "parked-answer" | "folder-answer" } | { source: "report"; tasks: readonly import("./assistant-task-reports.js").ReportFact[] } | LookEvent;
  id?: string; steer_run_id?: string; delivery?: AgentSteerMode; byHost?: boolean; about?: string; original_input?: Omit<HostOfferedOriginalInput, "action">; continued_from?: AgentRunRef; reply_locale?: UiLanguageTag; draftCurrent?: () => boolean;
  /** False: the person asked for this round without automatic Skills (`AssistantSendInput.auto_skills`). */
  auto_skills?: false;
  /** Only categories from Skill bodies the original Assistant read as the person. */
  connector_categories?: ReadonlySet<string>;
  bindings?: string;
  subtask?: AssistantSendInput["subtask"];
  parent_answer?: boolean;
  resume_answer?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartRequest["resume_answer"];
  /**
   * Told when the input leaves this Host: a new round handed to the runtime (`AgentStartExecution.handing`, after the Host's own
   * checks), words sent to a running round, or a plugin executor's call. From then on its effect may stand even if the answer is lost.
   */
  handed?(): void;
  /** It came back refused with nothing started: it never left after all. */
  unsent?(): void;
  /** An existing round acknowledged the input. A closing page can no longer change this outcome. */
  delivered?(runId: string, outcome: RoundInputOutcome): void;
  /**
   * The first round of a conversation the Host opened with nobody watching: it reads, and does nothing else (`reportOnlyAuthority`). It reports
   * a task no conversation started or, with `schedule_label`, does what a schedule's time came for. Where the person chose whom that may go to
   * (`StoredWork.scheduled_to`), it hands on to that one what has to be changed.
   */
  report_only?: true;
  /** The person chose somebody for it, and nothing can be handed on now: they do not let work go there, or that plugin can take none. The round only looks, and says so. */
  not_handed?: "not-let" | "unavailable";
  /** With `report_only`: the one command it hands its result in with, bound by the Host to the installation whose time came. */
  report?: BindRoundReport }

/** Binds the hand-in of one round, in the session it runs in. Refused, the round does not start. */
export type BindRoundReport = (session: { readonly session_id: string }) => ReturnType<NonNullable<AgentActionClient["bindRoundReport"]>>;

export interface AssistantMemorySource extends AssistantMemorySourceRef { text: string }

export function memorySourceIdentity(source: AssistantMemorySourceRef): string {
  return JSON.stringify(source.original ? ["original", source.original.session_id, source.original.input_id, source.original.version] : [source.answer ? "answer" : "input", source.input_id, source.version]);
}

/** Only Runtime-owned originals, the personal supplements the model was given and what the person wrote on its question cards qualify, never an App display row or a prepared task. */
export function typedMemorySources(views: readonly AgentRunView[]): AssistantMemorySource[] {
  const seen = new Set<string>(), sources: AssistantMemorySource[] = [];
  for (const view of views) {
    const original = view.original_input;
    const eligible: AssistantMemorySource[] = [
      // The words a round goes on from are the earlier round's: learned with that one, or not at all where it never completed.
      ...(original?.written_by === "person" && !view.frozen.continued_from ? [{ run_id: view.ref.run_id, input_id: null, version: "1" as const, original: original.ref, text: original.text }] : []),
      // In the order they came, whether typed in the box or on a card.
      ...[...saidAnswersIn(view).map(({ input_id, text, at_ms }) => ({ at: at_ms, source: { run_id: view.ref.run_id, input_id, version: "1" as const, answer: true as const, text } })),
        ...view.turns.filter(turn => turn.steer && !turn.said && ["applied", "read"].includes(turn.steer.state) && personalInputText(turn.text, turn.steer) !== undefined)
          .map(turn => ({ at: turn.steer!.accepted_at_ms ?? 0, source: { run_id: view.ref.run_id, input_id: turn.steer!.id, version: "1" as const, text: personalInputText(turn.text, turn.steer!)! } }))]
        .sort((a, b) => a.at - b.at).map(one => one.source),
    ];
    for (const source of eligible) {
      const key = memorySourceIdentity(source);
      if (!seen.has(key)) { seen.add(key); sources.push(source); }
    }
  }
  return sources;
}

/** How many messages of earlier rounds go beside a round's own, to say what it is about. */
const EARLIER_MESSAGES = 5;

/** All the person said in this round, however much, after the last of what they said before it; nothing for a round they said nothing in. */
export function memoryLearningSources(views: readonly AgentRunView[], runId: string): { said: string[]; sources: AssistantMemorySourceRef[] } {
  const typed = typedMemorySources(views.filter(view => view.phase === "completed")), own = typed.filter(source => source.run_id === runId);
  const sources = own.length ? [...typed.slice(0, typed.indexOf(own[0]!)).slice(-EARLIER_MESSAGES), ...own] : [];
  return { said: sources.map(source => source.text), sources: sources.map(({ text: _text, ...ref }) => ref) };
}

/** Include the accepted latest Run: its first tool can run before the Assistant adds its display round. */
export async function readAssistantInputs(adapter: AgentRuntimeAdapter, sessionRef: { session_id: string; runtime_id: string }, runIds: readonly string[]) {
  const session = await adapter.readSession(sessionRef);
  const latest = session.latest_run?.ref.run_id;
  const ids = new Set(runIds);
  if (latest) ids.add(latest);
  // Earlier details can expire independently of the saved conversation. The
  // current read also supplies live questions and receipts. Losing it must
  // interrupt the subscription so it can reconnect, never imply an idle work.
  const found = await Promise.all([...ids].map(async run_id => {
    const view = await adapter.read({ session_id: sessionRef.session_id, run_id }).catch(error => {
      if (run_id === latest) throw error;
      return null;
    });
    if (view && (view.ref.session_id !== sessionRef.session_id || view.ref.run_id !== run_id))
      throw assistantErrors.scope("Run is outside this conversation.", { key: "workbench.assistant-stream.closed" });
    return view;
  }));
  const views = new Map(found.filter((view): view is AgentRunView => view !== null).map(view => [view.ref.run_id, view]));
  return { session, views };
}

/** The round a Send reaches, whichever executor carries it (the Assistant's own runtime or an executor plugin's session). */
interface RunningRoundPort {
  send(input: AgentInputSend): Promise<AgentSteerReceipt | undefined>;
  /** Called before a supplement goes out; it throws when this executor cannot take one now. */
  beforeSteer?(): void;
}

/** The runtime's supplement port, or a refusal that says this runtime has none. */
export function inputsOf(adapter: { readonly inputs?: AgentInputsPort }): AgentInputsPort {
  if (!adapter.inputs) throw assistantErrors.unsupported("Supplement port unavailable", { key: "workbench.assistant.error.supplement-unavailable" });
  return adapter.inputs;
}

/**
 * Takes back a supplement the model has not seen yet (specs/ai-input-receipts §4.6), from the work's round it was sent to
 * or from the session where it waits. The runtime refuses one already read: the person sends a correction then.
 */
export async function withdrawInput(work: StoredWork, store: Pick<AssistantStore, "round">, { run_id, input_id }: { run_id: string; input_id: string },
  via: {
    executor(): Promise<{ withdraw(sessionId: string, runId: string, inputId: string): Promise<void> }>;
    runtime(): Promise<AgentInputsPort>;
    beforeEffect(): Promise<void>;
    assertCurrent(): void;
    cancelMemoryUse(sessionId: string, inputId: string): void;
  }): Promise<void> {
  if (typeof run_id !== "string" || !run_id || typeof input_id !== "string" || !input_id) throw assistantErrors.invalid("Missing round or supplement reference", { key: "common.error.invalid" });
  // A plugin may also own runs started on its page. The plugin checks membership
  // of those runs in its session. Never pass it a known Assistant run, or vice versa.
  const stored = store.round(work.work_id, run_id);
  if (stored && (stored.executor ?? "assistant") !== work.executor.kind) throw assistantErrors.scope(
    "The queued input belongs to another executor", { key: "workbench.assistant-send.queue-changed" });
  if (work.executor.kind === "plugin") {
    if (!work.executor.session_id) throw assistantErrors.state("No supplement sent to executor", { key: "workbench.assistant.error.no-supplement" });
    return (await via.executor()).withdraw(work.executor.session_id, run_id, input_id);
  }
  if (!work.session_id || !stored) throw assistantErrors.scope("The input is outside this session", { key: "workbench.assistant-send.queue-changed" });
  const inputs = await via.runtime();
  if (!inputs.withdraw) throw assistantErrors.unsupported("Withdrawal port unavailable", { key: "workbench.assistant.error.no-withdraw" });
  const session_id = work.session_id;
  await via.beforeEffect();
  // An authorized withdrawal also cancels an in-flight memory write, even
  // if the model already read the input and the adapter refuses to retract it.
  via.assertCurrent();
  via.cancelMemoryUse(session_id, input_id);
  // Guard each actual attempt, including a later attempt on the session queue.
  await inputs.withdraw({ session_id, run_id }, input_id, via.assertCurrent);
}

/**
 * The queue is only read between rounds (D31). Undefined is different from an empty queue.
 * Project the person's own words without exposing the Host's context or changing the ledger.
 */
export function queuedInputs(session: Pick<AgentSessionView, "queued_inputs"> | null): Pick<AssistantWorkView, "queued_inputs"> {
  if (!session?.queued_inputs) return {};
  return { queued_inputs: session.queued_inputs.map(input => {
    const text = personalInputText(input.text, input);
    return text === undefined ? input : { ...input, text, source: "person" };
  }) };
}

/** The revision an answer names: the first one given. An answer to a question no one numbered is not sent. */
export function exactRevision(...revisions: Array<number | undefined>): number {
  const revision = revisions.find(value => value !== undefined);
  if (revision === undefined) throw assistantErrors.stale("Missing question revision", { key: "workbench.assistant.error.answer-refresh" });
  return revision;
}

/** Messages supplement the running turn even while a question waits. Only the question card sends an answer. */
export async function deliverAssistantInput(round: AgentRunView, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, port: RunningRoundPort, intent: SendIntent = {}): Promise<RoundInputOutcome> {
  if (carriesExternalSessionInput(materials, context)) {
    throw assistantErrors.state("External context requires a new turn", { key: isTerminalAgentPhase(round.phase) ? "workbench.assistant.error.external-resend" : "workbench.assistant.error.external-next" });
  }
  port.beforeSteer?.();
  const key = intent.id && new RegExp(AGENT_INPUT_KEY_PATTERN).test(`send.${intent.id}`) ? { key: `send.${intent.id}` } : {};
  const original = !intent.byHost && intent.original_input?.written_by === "person" ? { text: intent.original_input.text, source: "person" as const } : undefined;
  const event = inputEvent(intent, text);
  const attached = Boolean(materials.length || context?.selection || intent.bindings || intent.hand_to?.length);
  const derived = intent.byHost || !original || attached || !!event;
  // Words a page wrote for the person, or theirs passed on, are shown as written; the instructions and materials that go with them, or an event's, never are.
  const relayed = derived && !original && (!event || relaysWords(intent)) && text.trim() ? text : undefined;
  const named = materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [item.method.ref] : []);
  const instructions = [...(event ? [event.prompt] : []), ...(intent.bindings ? [SKILL_BINDINGS] : [])];
  const payload = composeAssistantInput(event ? "" : text, materials, context, { bindings: intent.bindings, event: event?.event, key: key.key, named: intent.hand_to });
  const [first, ...rest] = instructions;
  const message = first ? joinMaterialText(composePrompt(first.body, ...rest.map(item => item.body)), "\n\n", payload) : payload;
  const receipt = await port.send(hostSupplement({ ...message, ...(derived && original ? { original } : {}), ...key,
    ...(derived ? { source: "host" as const } : {}), ...(intent.about ? { about: intent.about } : {}),
    ...(intent.delivery ? { mode: intent.delivery } : {}), ...(intent.subtask?.operation === "send" || intent.event?.source === "correction" ? { require_running: true as const } : {}) },
    attached || event ? [...instructions, MATERIALS_NOTICE] : [], named, intent.connector_categories, intent.roles?.map(item => item.use), relayed));
  // A round that ended as the words arrived does not take them; they wait in its session for the next round.
  if (!receipt) throw assistantErrors.pending_request("The executor accepted the input without its delivery receipt.",
    { key: "workbench.assistant.error.pending-request" });
  const outcome = receipt.delivered === "queued" ? "queued" : "steered";
  intent.delivered?.(round.ref.run_id, outcome);
  return outcome;
}

/**
 * A supplement reaches a running round as text; its materials go with it, marked as data. Everything goes whole (decision 91): the
 * runtime keeps a supplement as it is, it does not cut it to a material's size.
 */
export function composeAssistantInput(text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null,
  { bindings, event, key, roles, named }: { bindings?: string; named?: SendIntent["hand_to"]; event?: NonNullable<ReturnType<typeof inputEvent>>["event"] | Pick<Extract<DelegationEvent, { source: "delegation" }>, "source" | "person_said">; key?: string;
    roles?: readonly PromptMaterial[] } = {}): MaterialText & { delivery?: TaskPromptDelivery } {
  if (!context?.selection && !materials.length && !bindings && !event && !named?.length) return { text };
  const data = { source: "supplement", event, ...(named?.length ? { named } : {}), bindings, selection: context?.selection, materials: materials.map(sentMaterial) };
  const evidence = supplementMaterial(data, key);
  const task = text ? joinMaterialText(text, "\n\n", evidence) : evidence;
  if (!roles?.length) return task;

  // The fenced line ends in the material array. Only Host-selected roles contribute spans. An identical quote
  // elsewhere (including in the person's original or another attachment) must not select a page for this role.
  const offset = task.material_notice_offsets![0]!;
  const line = task.text.indexOf("\n", offset + MATERIALS_NOTICE.body.length + 1) + 1;
  let at = line + JSON.stringify({ ...data, materials: [] }).length - 2;
  const selected = new Map(roles.map(item => [item.material_id, item]));
  const spans: TaskPromptDelivery["spans"][number][] = [];
  for (const [index, entry] of data.materials.entries()) {
    const size = JSON.stringify(entry).length;
    const material = materials[index]!;
    if (material.method?.kind === "role") {
      const mark = selected.get(roundMaterialId("role", material.material_id));
      if (!mark || !material.text) throw assistantErrors.invalid("Role material revision changed", { key: "workbench.assistant.error.role-changed" });
      const { start, end, use } = mark;
      const original = material.text;
      // sentMaterial keeps text last. Measure the extra escaping inside the outer JSON string.
      const head = JSON.stringify({ ...entry, text: original.slice(0, start) }).length - 2;
      const tail = JSON.stringify(original.slice(end)).length;
      spans.push({ start: at + head, end: at + size - tail, use });
    }
    at += size + 1;
  }
  return { ...task, delivery: { text: task.text, offset, spans } };
}

type RoundTarget = Pick<SendIntent, "steer_run_id" | "delivery">;

/**
 * 打断并改向 and 下一轮再做 speak to the round under way (specs/unified-input-voice §4, UIV-17; specs/ai-input-receipts §4.1) and
 * never start one. A round that has ended still takes them: the runtime keeps them in its session for the next round the
 * person starts and says so (`queued`), just as when the round ends while they are on their way. 补充 (`next-boundary`, or
 * none) starts a round when idle only when no specific run was addressed.
 */
export function addressesRound(intent?: RoundTarget): boolean {
  return !!intent?.steer_run_id || intent?.delivery === "interrupt" || intent?.delivery === "after-run";
}

/**
 * A work that never had a round has none to interrupt or wait behind, and is refused, never turned into a start. The Send
 * checks a work with no session yet before it writes anything; the dispatch checks a session that has no round.
 */
export function assertRoundToAddress(hasRound: boolean, intent?: RoundTarget): void {
  if (hasRound) return;
  if (addressesRound(intent)) throw assistantErrors.state("No turn to interrupt or queue behind", { key: "workbench.assistant.error.no-first-round" });
}
