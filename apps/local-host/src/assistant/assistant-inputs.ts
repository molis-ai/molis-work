import { roundMaterialId } from "./assistant-method-materials.js";
import { CONTINUATION_RESUME, PARKED_ANSWER, type PromptMaterial, type TaskPromptDelivery, hostSupplement, supplementMaterial, SKILL_BINDINGS } from "@molis-ai/molis-work-service-agent-host";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { FOLDER_ANSWER, ASSIGNMENT, HAND_BACK_TRIGGER, REPORT_ONLY } from "./assistant-round-prompts.js";
import { joinMaterialText, MATERIALS_NOTICE, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { isTerminalAgentPhase, type AgentRunView, type AgentSessionView, type AgentRuntimeAdapter, type AgentRunRef, type AgentOriginalInputRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentAnswerControl } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { personalInputText, AGENT_INPUT_KEY_PATTERN, AGENT_STEER_MODES, type AgentInputSend, type AgentInputsPort, type AgentSteerMode, type AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { folderQuestion, type AssistantContextSnapshot, type AssistantMaterial, type AssistantSendInput, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { WebLocale } from "../web-locale.js";
import { textFieldId } from "../agent-question-card.js";
import { assistantErrors } from "./assistant-errors.js";
import { carriesExternalSessionInput, sentMaterial } from "./assistant-external-sessions.js";
import type { StoredWork } from "./assistant-store.js";

/** Validate the destination before looking up a work or its receipt. The
 * transport and direct callers share the same invalid combinations. */
export function checkDelivery(input: AssistantSendInput) {
  // D37. Re-asking starts a fresh round in the same work. Do not look up mixed targets.
  if (input.reask !== undefined && (!input.work_id || input.target !== undefined || input.about !== undefined
    || input.delivery !== undefined || input.answer_to !== undefined || input.subtask !== undefined || input.steer_run_id !== undefined)) {
    throw assistantErrors.invalid("A re-ask needs the original work and no other destination",
      { key: "workbench.assistant.error.reask-separate" });
  }
  if (input.written_by && input.target === "answer") throw assistantErrors.invalid("A page handover cannot answer for the person",
    { key: "workbench.assistant-send.review-target" });
  if (input.delivery !== undefined && (!(AGENT_STEER_MODES as readonly unknown[]).includes(input.delivery) || !input.work_id || input.target === "answer")) {
    throw assistantErrors.invalid("Invalid delivery mode for this input", { key: "workbench.assistant-composer-labels.this-work-does-not-take-that-way-of" });
  }
  if (input.steer_run_id !== undefined && (typeof input.steer_run_id !== "string" || !input.steer_run_id || !input.work_id ||
    input.target === "answer" || input.subtask || input.about !== undefined)) {
    throw assistantErrors.invalid("Invalid run target for a supplement", { key: "workbench.assistant-send.run-changed" });
  }
}

/** What became of a Send that reached a round already under way, or one that had just ended (its words wait for the next). */
type RoundInputOutcome = "answered" | "steered" | "queued";

/**
 * One press of Send as the round under way sees it. `id`: the page's id for it, which the supplement carries as its key,
 * so a Send repeated after a lost answer is the same supplement to the runtime, even when the Host crashed before it
 * recorded the outcome. `answer_to`: the exact question chosen while a question waits (§4.1, D14). `byHost`: the words are not
 * the person's (a page or the Host wrote them), so the runtime records them as the Host's. `about`: the earlier input
 * these words correct (D34); the runtime keeps the link, the words say what changes.
 */
/** Host-authored events carry their own data. The displayed message is not parsed or sent as the person's task. */
export type DelegationEvent =
  | { source: "delegation"; brief: string; acceptance?: string; requirements?: readonly import("./assistant-delegated-delivery.js").ListedRequirement[] }
  | { source: "handback"; results: string[]; pending: number };

export function inputEvent(intent: SendIntent | undefined, text: string) {
  const event = intent?.event ?? (intent?.resume_wait ? { source: "wait" as const, reason: text } : undefined);
  if (!event) return;
  const prompt = { wait: CONTINUATION_RESUME, delegation: ASSIGNMENT, handback: HAND_BACK_TRIGGER, report: REPORT_ONLY, "parked-answer": PARKED_ANSWER, "folder-answer": FOLDER_ANSWER }[event.source];
  if (event.source === "report") return { prompt, event: { source: event.source,
    tasks: event.tasks.map(({ title, outcome, source, detail }) => ({ title, outcome, source, detail })) } };
  return { prompt, event };
}

export interface SendIntent { submission_id?: string; schedule_label?: string; resume_wait?: "explicit" | "subtask-update"; reask?: true;
  folder?: ReturnType<typeof import("./assistant-round-start.js").holdRoundFolder>;
  folderAnswerRun?: string;
  /** Host-only, from the same scoped read as the supplied role bodies. */
  roles?: readonly PromptMaterial[];
  event?: DelegationEvent | { source: "parked-answer" | "folder-answer" } | { source: "report"; tasks: readonly import("./assistant-task-reports.js").ReportFact[] };
  id?: string; steer_run_id?: string; answer_to?: AssistantSendInput["answer_to"]; delivery?: AgentSteerMode; byHost?: boolean; about?: string; original_input?: Omit<HostOfferedOriginalInput, "action">; continued_from?: AgentRunRef; reply_locale?: WebLocale; draftCurrent?: () => boolean;
  /** False: the person asked for this round without automatic Skills (`AssistantSendInput.auto_skills`). */
  auto_skills?: false;
  /** Only categories from Skill bodies the original Assistant read as the person. */
  connector_categories?: ReadonlySet<string>;
  bindings?: string;
  subtask?: AssistantSendInput["subtask"];
  resume_answer?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartRequest["resume_answer"];
  /**
   * Told when the input leaves this Host: a new round handed to the runtime (`AgentStartExecution.handing`, after the Host's own
   * checks), words sent to a running round, or a plugin executor's call. From then on its effect may stand even if the answer is lost.
   */
  handed?(): void;
  /** An existing round acknowledged the input. A closing page can no longer change this outcome. */
  delivered?(runId: string, outcome: RoundInputOutcome): void;
  /** A round the Host starts only to report a task no conversation started: it reads, and does nothing else (`reportOnlyAuthority`). */
  report_only?: true }

/** Source identities point into the Runtime's immutable originals; run_id is only the route used to re-read them. */
export interface AssistantMemorySourceRef { run_id: string; input_id: string | null; /** @record-revision Initial revision of immutable source input. */ version: "1"; original?: AgentOriginalInputRef }
export interface AssistantMemorySource extends AssistantMemorySourceRef { text: string }
export function memorySourceIdentity(source: AssistantMemorySourceRef): string {
  return JSON.stringify(source.original ? ["original", source.original.session_id, source.original.input_id, source.original.version] : ["input", source.input_id, source.version]);
}

/** Only Runtime-owned originals and non-withdrawn personal supplements qualify, never an App display row or a prepared task. */
export function typedMemorySources(views: readonly AgentRunView[]): AssistantMemorySource[] {
  const seen = new Set<string>(), sources: AssistantMemorySource[] = [];
  for (const view of views) {
    const original = view.original_input;
    const eligible: AssistantMemorySource[] = [
      ...(original?.written_by === "person" ? [{ run_id: view.ref.run_id, input_id: null, version: "1" as const, original: original.ref, text: original.text }] : []),
      ...view.turns.filter(turn => turn.steer && personalInputText(turn.text, turn.steer) !== undefined && turn.steer.state !== "withdrawn")
        .map(turn => ({ run_id: view.ref.run_id, input_id: turn.steer!.id, version: "1" as const, text: personalInputText(turn.text, turn.steer!)! })),
    ];
    for (const source of eligible) {
      const key = memorySourceIdentity(source);
      if (!seen.has(key)) { seen.add(key); sources.push(source); }
    }
  }
  return sources;
}

export function typedWords(views: readonly AgentRunView[]): string[] { return typedMemorySources(views).map(source => source.text); }

export function memoryLearningSources(views: readonly AgentRunView[]): { said: string[]; sources: AssistantMemorySourceRef[] } {
  const sources = typedMemorySources(views.filter(view => view.phase === "completed")).slice(-6);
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
  answer(control: AgentAnswerControl & { pending_revision: number }): Promise<void>;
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
export async function withdrawInput(work: StoredWork, rounds: ReadonlyArray<{ run_id: string; executor?: "plugin" }>, { run_id, input_id }: { run_id: string; input_id: string },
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
  const stored = rounds.find(round => round.run_id === run_id);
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

/** Moving the draft and sending an answer must address the same question the person chose. */
export function requireComposerQuestion(round: AgentRunView | undefined, to: NonNullable<SendIntent["answer_to"]>, intent: "answer" | "draft") {
  const found = round?.phase === "awaiting-input" && composerQuestion(round.awaiting_input);
  if (!found || Boolean(found.field) !== (intent === "draft") || found.question.answerable === false
    || to.run_id !== round.ref.run_id || to.pending_id !== found.question.pending_id
    || !Number.isSafeInteger(to.pending_revision) || to.pending_revision !== found.question.pending_revision) {
    throw assistantErrors.stale("The original composer question is no longer available.",
      { key: "workbench.assistant-send.review-target" });
  }
  return found.question;
}

/** The revision an answer names: the first one given. An answer to a question no one numbered is not sent. */
export function exactRevision(...revisions: Array<number | undefined>): number {
  const revision = revisions.find(value => value !== undefined);
  if (revision === undefined) throw assistantErrors.stale("Missing question revision", { key: "workbench.assistant.error.answer-refresh" });
  return revision;
}

/**
 * The person's words to a round under way (specs/ai-input-receipts §4.1): an answer to its one open free-text question
 * (a question in words, or a questionnaire whose one question asks for words: specs/ai-interaction-experience D34),
 * or a supplement it reads at its next boundary. One place decides, for the Assistant's own rounds and for the executor
 * sessions it carries, so the two never disagree on where the same words go.
 */
export class AssistantInputs {
  /**
   * The person chooses (D14): words go to the round as a supplement unless they chose to answer its question. Answering
   * takes its one free-text question, without materials; anything else is refused, never quietly sent as a supplement.
   * To answer, `round` is the run as read (a session's summary has not read a questionnaire's questions yet).
   */
  async deliver(round: AgentRunView, text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, port: RunningRoundPort, intent: SendIntent = {}): Promise<RoundInputOutcome> {
    if (carriesExternalSessionInput(materials, context)) {
      throw assistantErrors.state("External context requires a new turn", { key: isTerminalAgentPhase(round.phase) ? "workbench.assistant.error.external-resend" : "workbench.assistant.error.external-next" });
    }
    const to = intent.answer_to;
    if (to) {
      const question = requireComposerQuestion(round, to, "answer");
      if (materials.length) throw assistantErrors.invalid("Answer cannot include materials", { key: "workbench.assistant.error.answer-materials" });
      const words = question.questions?.length ? { answers: [{ question: question.questions[0]!.index, value: text }] } : { text };
      await port.answer({ kind: "answer", pending_id: question.pending_id, pending_revision: exactRevision(question.pending_revision), ...words });
      intent.delivered?.(round.ref.run_id, "answered");
      return "answered";
    }
    port.beforeSteer?.();
    const key = intent.id && new RegExp(AGENT_INPUT_KEY_PATTERN).test(`send.${intent.id}`) ? { key: `send.${intent.id}` } : {};
    const original = !intent.byHost && intent.original_input?.written_by === "person" ? { text: intent.original_input.text, source: "person" as const } : undefined;
    const event = inputEvent(intent, text);
    const attached = Boolean(materials.length || context?.selection || intent.bindings);
    const derived = intent.byHost || !original || attached || !!event;
    const named = materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [item.method.ref] : []);
    const instructions = [...(event ? [event.prompt] : []), ...(intent.bindings ? [SKILL_BINDINGS] : [])];
    const payload = this.compose(event ? "" : text, materials, context, { bindings: intent.bindings, event: event?.event, key: key.key });
    const [first, ...rest] = instructions;
    const message = first ? joinMaterialText(composePrompt(first.body, ...rest.map(item => item.body)), "\n\n", payload) : payload;
    const receipt = await port.send(hostSupplement({ ...message, ...(derived && original ? { original } : {}), ...key,
      ...(derived ? { source: "host" as const } : {}), ...(intent.about ? { about: intent.about } : {}),
      ...(intent.delivery ? { mode: intent.delivery } : {}), ...(intent.subtask?.operation === "send" ? { require_running: true as const } : {}) },
      attached || event ? [...instructions, MATERIALS_NOTICE] : [], named, intent.connector_categories, intent.roles?.map(item => item.use)));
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
  compose(text: string, materials: AssistantMaterial[], context: AssistantContextSnapshot | null,
    { bindings, event, key, roles }: { bindings?: string; event?: NonNullable<ReturnType<typeof inputEvent>>["event"]; key?: string;
      roles?: readonly PromptMaterial[] } = {}): MaterialText & { delivery?: TaskPromptDelivery } {
    if (!context?.selection && !materials.length && !bindings && !event) return { text };
    const data = { source: "supplement", event, bindings, selection: context?.selection, materials: materials.map(sentMaterial) };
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
}

type RoundTarget = Pick<SendIntent, "answer_to" | "steer_run_id" | "delivery">;

/**
 * Answers, 打断并改向 and 下一轮再做 speak to the round under way (specs/unified-input-voice §4, UIV-17; specs/ai-input-receipts §4.1) and
 * never start one. A round that has ended still takes them: the runtime keeps them in its session for the next round the
 * person starts and says so (`queued`), just as when the round ends while they are on their way. 补充 (`next-boundary`, or
 * none) starts a round when idle only when no specific run was addressed.
 */
export function addressesRound(intent?: RoundTarget): boolean {
  return !!intent?.answer_to || !!intent?.steer_run_id || intent?.delivery === "interrupt" || intent?.delivery === "after-run";
}

/**
 * A work that never had a round has none to interrupt or wait behind, and is refused, never turned into a start. The Send
 * checks a work with no session yet before it writes anything; the dispatch checks a session that has no round.
 */
export function assertRoundToAddress(hasRound: boolean, intent?: RoundTarget): void {
  if (hasRound) return;
  if (intent?.answer_to) throw assistantErrors.stale("Original question changed or ended", { key: "workbench.assistant.error.question-changed" });
  if (addressesRound(intent)) throw assistantErrors.state("No turn to interrupt or queue behind", { key: "workbench.assistant.error.no-first-round" });
}

/**
 * Where words from the composer can go while the round waits on one question (specs/ai-interaction-experience D34, R4):
 * they answer it when it asks only for words (a question in words, or a questionnaire whose one question asks for words);
 * they go into its draft when it is a questionnaire with more than one question and one of them asks for words (`field`
 * names that field; the card's own submit hands it back). The page shows its chip by the same answer (`from_composer`,
 * `draft_from_composer` on the drawn view), so the two never disagree.
 */
export function composerQuestion(questions: AgentRunView["awaiting_input"]): { question: AgentRunView["awaiting_input"][number]; field?: string } | undefined {
  const [only, ...more] = questions.filter(item => !folderQuestion(item.questions)), asked = only?.questions ?? [], words = asked.filter(item => item.type === "text");
  if (!only || only.answerable === false || more.length) return undefined;
  if (!asked.length) return only.allows_free_text ? { question: only } : undefined;
  if (words.length !== 1) return undefined;
  return asked.length === 1 ? { question: only } : { question: only, field: textFieldId(words[0]!.index) };
}
