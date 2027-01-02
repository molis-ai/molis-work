import type { AgentContinuationStartAnswer, AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { recurrenceRuleSchema } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { catalogueRoles, type AgentSubjectReader, type AgentHost, type AgentStartAuthority, type DispatchConversation, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, actionErrorKind, OFFSET_TIMESTAMP_FORMAT, objectSchema as object, actionReferenceOf, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { findSubjectReaders, type PieceOfWork, type SubjectReaderOwnerFilter, type HostOfferedOriginalInput, type ActionCallContext, type ActionSubjectContext, type ActionView, type BoundActionClient, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { characterRefKey, parseCharacterChoiceRef, type CharacterRoleCatalog, type CharacterRoleResolution, CHARACTER_PLUGIN_ID, characterRoleActions, type CharacterRoleAvailability, type CharacterTaskSelection } from "@molis-ai/molis-work-contracts/modules/characters";
import { type AgentMemoryExecutionControl, type AgentSessionRef, type AgentTextMaterial, type AgentStartRequest, type AgentRunRef, agentRoundOver, type AgentSessionView, type CapabilityStepReader } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { MemoryServicePorts, MemoryService, AssistantMemorySourceRef } from "@molis-ai/molis-work-service-memory";
import type { AssistantAttachmentPort } from "./assistant-attachments.js";
import type { AssistantFollowUpPorts } from "./assistant-followups.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MaterialRef, MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { assistantRoundOpen, type AssistantWork, type AssistantWorkObject, type AssistantWorkState, ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantMaterial, type AssistantSendInput, type AssistantWorkView, type AssistantCharacter, type AssistantCharacterRef } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantRoundFactPorts } from "./assistant-round-materials.js";
import type { SkillSelection, RoleMaterial, ScopedRole } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillBodyReadResult, SkillCatalogEntry, SkillUse } from "@molis-ai/molis-work-contracts/services/skills";
import type { StoredRound, StoredWork } from "./assistant-store.js";
import type { AssistantTerminals, TerminalReading } from "./assistant-terminal.js";
import { assistantErrors, assistantFailureWords } from "./assistant-errors.js";
import type { AssistantPersonDecision, PersonActions, ExecutorHanded } from "./assistant-executor.js";
import type { AssistantLandingPorts, ReadMaterial } from "./assistant-external-sessions.js";
import type { SentWithTurn } from "./assistant-turn-context.js";
import { UUID_PATTERN } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What the Assistant's service and its collaborators share: the Host port, the runtime's name, and checks every one of them makes. */
export const RUNTIME = "prologue";

/** A hold stops automatic continuation immediately. It does not settle the active round (PWA-134). */
export function pendingAssistantControl(work: StoredWork, state: AssistantWorkState): AssistantWork["pending_control"] {
  if (work.executor.kind !== "assistant" || !assistantRoundOpen(state)) return;
  if (work.continuation_hold === "stopped") return "stopping";
  if (work.continuation_hold === "paused" && state !== "paused") return "pausing";
}

/** What the Host brings to the Assistant whatever Home it serves; `AssistantServicePorts` are one Home's. */
export interface AssistantHostParts {
  /** The language a round answers in, with the name its instructions call it by. */
  replyLanguage(locale: UiLanguageTag): NonNullable<AgentStartAuthority["reply_language"]>;
  /** Serves the start of one owner's continuations on this Agent Host; the function given back withdraws it. */
  serveStarts(host: AgentHost, owner: AgentContinuationStartRequest["owner"], start: (request: AgentContinuationStartRequest) => Promise<AgentContinuationStartAnswer>): () => void;
  /** Which of a round's materials its replies cite, by position, read the way the page draws those replies. */
  citedMaterials(replies: readonly string[], sources: readonly (AssistantMaterial["citation"] | null)[]): ReadonlySet<number>;
}

/** Its name, what it calls the person and how it talks (117-6): the person's own setting, told in every round they have with it. */
export interface AssistantAcquaintance { readonly your_name?: string; readonly your_look?: string; readonly call_the_person?: string; readonly how_you_talk: string }

export interface AssistantServicePorts extends AssistantLandingPorts, AssistantRoundFactPorts {
  /** Withdraw only unfinished setup requests owned by this work's session. */
  cancelSetups?(sessionId: string): void;
  setupMaterial?(work: StoredWork, offered: readonly ActionView[]): AgentTextMaterial | undefined;
  /** What a session the person handed over says, asked of its owner once more for the plugin they chose; none where it may not be read any more. */
  handedSession?(work_id: string, material: Pick<ReadMaterial, "material_id" | "handed_over">): Promise<string | undefined>;
  /** The Home's conversation attachments, as the Assistant's: files the person brings, read once and kept by the platform. */
  attachments?: AssistantAttachmentPort;
  /** The person's own terminals in these conversations; absent where no page can show one. */
  terminals?: Pick<AssistantTerminals, "view">;
  /** Whether what this action reads may go to the plugin that is given what comes of the conversation (decision 127). */
  mayBeGiven?(plugin: string, project: string, view: ActionView): boolean;
  /** The default folder of a project or of the personal space, held for one round that names none; none where the Assistant may not read it. */
  defaultFolder?: import("./assistant-hosted.js").HoldFolder;
  /** A folder the person chose for an earlier round, held again for what goes on with that round; none where it cannot be used now. */
  chosenFolder?: (project: string, workspaceId: string) => ReturnType<import("./assistant-hosted.js").HoldFolder>;
  /** The Home's Agent Host, ready to run. */
  host(): Promise<AgentHost>;
  /** Who the two of them are to each other, as the person set it, read as each round of theirs begins. Null: nothing set. */
  acquaintance?(): AssistantAcquaintance | null;
  /** The language the person last used, read when a round no page started begins. Absent: such a round is told no language. */
  lastLocale?(): UiLanguageTag;
  /** Names a new work with the text model, in the background (decision 91 rule 4). Absent: a work keeps the request it started with as its title. */
  workTitle?: import("./assistant-service.js").AssistantWorkTitler;
  /** `namedSkills` and `autoSkills` are the round's own (`skill_round`): the Skills the person named, and false for 「这次不用技能」. */
  /** `sent`: what the person sent with the turn this is for, and the files of it a tool may send on. Absent for anything that is no turn (a job looked up, a report read): nothing of the person's work is read then. */
  /** `origin`: a card the person pressed, or a round the Host started itself (`byHost`), which is not the person asking for anything. */
  authority(work: StoredWork, origin?: { source: "card" | "host"; /** `SendIntent.goes_on_from`. */ goes_on_from?: readonly string[] }, locale?: UiLanguageTag, namedSkills?: readonly SkillSelection[], autoSkills?: boolean, categories?: ReadonlySet<string>, sent?: SentWithTurn & { readonly files?: readonly MaterialRef[] }): Promise<AgentStartAuthority>;
  /** How the person names a project, for the round's own description of where it runs. */
  projectTitle?(projectId: string): Promise<string | null>;
  /** A plugin's name now, in the reader's language; nothing for one that is not there any more. */
  pluginTitle?(pluginId: string): string | undefined;
  /** The personal space, where a personal work runs (spec R15); the catalog creates it when it opens. */
  personalSpace(): Promise<LocalHostProjectReference>;
  /** IANA zone the person works in, so "tomorrow" means their tomorrow. */
  timeZone?: string;
  /** The Home directory owning these partitions, used to scope cached executor availability observations. */
  /** The Assistant's own entries in the platform's due registry; without it, timed rounds cannot be kept. */
  due?: AssistantFollowUpPorts<StoredWork>["due"];
  /** The same registry's entries for what the conversations wait for that is to appear or change; without it nothing can be watched. */
  changeDue?: import("./assistant-change-waits.js").ChangeWaitsPorts["due"];
  /** What of the computer and of other tools can be waited for though no plugin lists it: a file of the project's folders, another AI tool's session. */
  waitedThings?: readonly import("./assistant-waited-things.js").WaitedThing[];
  /** What of outside services can be waited for. */
  serviceMessages?: import("./assistant-waited-messages.js").ServiceMessages;
  /** Whether that project is open and that plugin runs there just now; neither is started to answer. */
  pluginRuns?(projectId: string, plugin_uuid: string): boolean;
  /** Runs `read` without it counting as use of the projects it reads. */
  quietly?<T>(read: () => Promise<T>): Promise<T>;
  /** Told as the person takes a permission back, whosever it was; answers how to stop. */
  onRevoked?(listener: (event: import("./assistant-wait-rights.js").TakenBack) => void): () => void;
  /** Which of the project's folders is at that place now. */
  folderAt?(projectId: string, canonicalPath: string): { readonly id: string; readonly workspace_id: string } | undefined;
  /** Whether that is the project's own default location, let go for another default (`assistantFolderReplaced`). */
  folderLetGo?(projectId: string, folder: { readonly workspace_id: string; readonly canonical_path: string }): boolean;
  /** What of the side panel the person lets their AI use now. */
  surfaces?(): readonly import("./assistant-given.js").Surface[];
  /** One short judgment on the person's default text model, told apart from any round. Refused with `actions.model_required` while none is set up. */
  judge?(work: StoredWork): import("@molis-ai/molis-work-service-agent-host").AgentJudgment | undefined;
  homeDirectory?: string;
  /** The plugins of a space that take work an AI hands out, after the person's yes. */
  takers?: import("@molis-ai/molis-work-service-agent-host").DispatchTakers;
  /** What the other AI tools on this computer do for a work, likewise after the person's yes. */
  outside?: import("@molis-ai/molis-work-service-agent-host").OutsideParts;
  /** The person's own client in the work's partition, to drive the plugin that carries it as its page would; a dispatch's (a Send, a follow-up's round) is its own. */
  personActions?(work: Pick<StoredWork, "project_ref">, use?: "dispatch", handed?: ExecutorHanded, executorPluginId?: string): Promise<BoundActionClient>;
  /** A run's capability steps with their titles in the reader's language (`capabilityStepReader`). */
  stepWords?(work: StoredWork): Promise<CapabilityStepReader>;
  /** The person's own actions in a work's scope. An effect carries the current workbench decision. */
  scopeActions?(work: Pick<StoredWork, "project_ref"> & Partial<Pick<StoredWork, "work_id">>, decision?: AssistantPersonDecision, signal?: AbortSignal): Promise<PersonActions>;
  /** Whether the person refused their Assistant this action where the work is: then the platform does not do it for the Assistant either. */
  refusedAction?(work: StoredWork, view: Omit<ActionView, "availability">): boolean;
  prepareConnectionAnswer?(work: StoredWork, questions: readonly AgentQuestion[], answers: readonly AgentQuestionAnswer[] | undefined): Promise<() => void>;
  /**
   * A file of the project's folders, or a version the platform's materials service fixed, read back as the person through
   * `materials.read` in the work's project (Files retirement S5): only for a reference the person handed in, with the folder read it asks.
   */
  readMaterial?(project: LocalHostProjectReference, ref: MaterialRef, signal?: AbortSignal): Promise<MaterialsReadResult>;
  /** The person's own actions in their Home, for reading the reminders they set in Plugins. */
  homeActions?(): Promise<PersonActions>;
  /** The person's originals, the partition's members and defaults, and the role for a new task there. */
  characters?(project: LocalHostProjectReference): Promise<CharacterRoleCatalog | null>;
  /** The role a new work gets there now, as a stable choice and its title (`characters.roles.resolve`). */
  resolveRole?(project: LocalHostProjectReference): Promise<CharacterRoleResolution | null>;
  /**
   * What a work may follow (specs/archive/capability-pack/contract-design.md §2.2): the role material Plugins running in the work's scope offer,
   * found by Plugin id and role id, and the shared Skill catalog read as the person for the Assistant.
   */
  methods?: {
    /** The roles Plugins running in this scope offer, with one read of the project's and the Home's install records. */
    roles(project: LocalHostProjectReference, view?: "model"): Promise<ScopedRole[]>;
    readRole(installId: string, pluginId: string, roleId: string): RoleMaterial;
    /** The Skills the catalog offers the Assistant in this scope and the person turned on (`skills.catalog.list@1`). */
    skills(project: LocalHostProjectReference, view?: "model"): Promise<SkillCatalogEntry[]>;
    /** The bodies of the Skills the person named for one round, in one `skills.body.read@1`. */
    readSkills(work: StoredWork, refs: readonly SkillSelection[], categories: Set<string>): Promise<SkillBodyReadResult[]>;
    /** A Skill one round accepted, as the catalog's record of uses keeps it. */
    recordSkillUse(use: SkillUse): void;
  };
  proactive?: Pick<import("./assistant-proactive-looks.js").ProactiveLooksPorts, "heldUntil" | "changes" | "ownChanges" | "byHand">;
  /** Holds the one command a round that a plugin's time opened hands in with to that installation's own data (`assistant.scheduled.run`). */
  scheduledReport?: Pick<import("./assistant-scheduled.js").ScheduledPorts, "reportTo" | "stillReads">;
  /** The platform memory of this Home (specs/archive/memory-system). Absent: the Assistant keeps and recalls nothing. */
  /** `editor`: the Assistant's own call context, whose edits the memory owner asks the permission service about (see memory-host `withExecution`). */
  memory?(...execution: [] | [control: AgentMemoryExecutionControl, bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]>, editor?: ActionCallContext]): MemoryService | undefined;
  /** Reads which projects there are, before a work in the personal space is given memories used in them. */
  memoryProjects?(): Promise<void>;
  memorySources?: Pick<NonNullable<NonNullable<PrologueNodeAdapterOptions["memory"]>["sources"]>, "check">;
  /** A round of a work finished: the platform memory may draw out what is worth keeping from the person's own words. */
  learnFromRound?(input: { work: StoredWork; said: string[]; run_id: string; sources: AssistantMemorySourceRef[] }): void;
  /** A round of this conversation is over, which changes no record of the conversation itself. */
  roundOver?(workId: string): void;
  /** A live run, subagent, or work board changed: signal the Home's `/api/events` SSE stream so pages reread without polling. */
  onProgress?(): void;
}

/** The page acting for this request, bound to its own partition. */
export interface AssistantCaller {
  /** The words given for the person are not theirs, as an evaluation's own filler is not: nothing is learned from them. */
  stand_in?: true;
  /** Only the workbench's own Send / answer can hold a folder, or go on in the one an earlier round had. */
  holdFolder?(project: string, id: string): ReturnType<typeof holdRoundFolder>;
  readonly allowConnectionChoice?: boolean;
  /** Attested by the protected send owner, never read from a business input. */
  original_input?: Omit<HostOfferedOriginalInput, "action">;
  project_ref: LocalHostProjectReference;
  /** The language of the page that sends, read at the Host's entry and never from the input. Absent: the round follows the language last used. */
  reply_locale?: UiLanguageTag;
  /** Set by the discussion controller, never read from HTTP input. */
  thread_request?: string;
  /** The round of arranging a new work was opened for (118-2): what its arranging tools work on, where that is not the work's own space. It gives the work nothing else. Set by the arranging entry, never read from HTTP input. */
  arrangement?: string;
  /**
   * The comment's document and thread as their owner read them for this reply, recorded with the round. Set by the discussion controller,
   * never read from HTTP input: it is not text a page brings, so a Send's material budget does not count it, and the round gets it whole
   * through its per-round reader when too large to inline (`threadReplyMaterials`, decision 91).
   */
  thread_context?: import("@molis-ai/molis-work-contracts/services/assistant").AssistantMaterial;
  /** What an external session handoff carries, read by the Host from the handoff itself and never from HTTP input. */
  session_handoff?: readonly ReadMaterial[];
  /** What is new in the person's own terminal of this conversation, read by the Host for the message they send and never from HTTP input. */
  terminal_reading?: TerminalReading;
  /** What the Assistant wrote ahead for the suggestion the person starts here, from the Host's own record and never from HTTP input. */
  prepared_draft?: import("@molis-ai/molis-work-contracts/services/assistant").AssistantMaterial;
  beforeStart?: () => Promise<void>;
  assertBeforeStart?: () => void;
}

/** Direct sends may omit the page. An existing work supplies its binding, and new Home work resolves the personal space. */
/** Captions are rendered in the reader's language. Only the event itself goes to a model. */
export function pageEventText(event: import("./assistant-inputs.js").PageEvent): string {
  if (event.source === "suggestion") return uiText.text("workbench.assistant-proactive.started", { words: event.words });
  return uiText.text("workbench.assistant-http.suggestion-title-did-not-run-why-read-latest", { title: event.title, why: say.text(event.outcome) });
}

export type AssistantSendCaller = Omit<AssistantCaller, "project_ref"> & { project_ref?: LocalHostProjectReference; schedule_label?: string;
  page_event?: import("./assistant-inputs.js").PageEvent;
  /** An observer of this send can wait for naming and placement without holding up the conversation. */
  onNaming?(done: ReturnType<typeof import("./assistant-send.js").titleWork>): void;
  /**
   * The person themselves, in this conversation in the workbench: words they typed and sent, or their press of 「接着做」 on its board. Only then
   * does a Send go on with a work they stopped (S-stopped-work-reopen). Set by the panel's door, never read from HTTP input.
   */
  own_act?: true };

/** Internal round controls carry no authority to select an account. */
export type AssistantRoundControl = Pick<AssistantCaller, "beforeStart" | "assertBeforeStart" | "reply_locale" | "arrangement">;

export const sessionRef = (work: StoredWork): AgentSessionRef => ({ session_id: work.session_id!, runtime_id: RUNTIME });

export function checkText(value: unknown, field: "message" | "title"): string {
  if (typeof value !== "string" || !value.trim()) throw assistantErrors.invalid("Required work text is empty", { key: field === "message" ? "workbench.assistant.error.message-empty" : "workbench.assistant.error.title-empty" });
  return value;
}

/** What a round is given as marked data, and what in it is told only once (marked told after the round has started). */
export interface RoundMaterials {
  receipts?: Pick<StoredRound, "delivered_jobs" | "delivered_cards" | "delivered_takebacks">;
  /** What its sub-tasks handed back, by receipt: kept once the round has started. */
  handedBack?: import("@molis-ai/molis-work-service-agent-host").HandedBackNow;
  assertResults?: () => void;
  /** Whether the person can still read a source an earlier round of this work was told of. */
  sourceStands?: import("@molis-ai/molis-work-service-agent-host").AgentStartAuthority["sourceStands"];
  /** Reads what this round lists of the text attached earlier. */
  earlierText?: import("./assistant-earlier-attachments.js").EarlierTextReader;
  instructions?: readonly import("@molis-ai/molis-work-contracts/platform/model-prompts").OwnedPrompt[];
  knowledgeDispatch?: import("@molis-ai/molis-work-contracts/services/knowledge").KnowledgeDispatchControl; skillHandles?: ReadonlyMap<string, SkillSelection>; materials: AgentTextMaterial[]; told: { undos: string[]; unsettled: string[] } }

/** Whether an object is refused because the person keeps it from AI. */
export const keptFromAi = (error: unknown): boolean => error instanceof ActionError && error.code === "knowledge.excluded";

/** Read exactly one matching owner's snapshot. An ambiguous result is unavailable. A moved
 * object returns only the state, even when this person may read both projects. `reader`: whom it is for, the person or the model of a work
 * (one not begun yet has no id), which may want its name alone. One the person keeps from AI is refused for a model with the platform's own sentence (`keptFromAi`), never
 * taken for one that could not be read. */
export async function readWorkSubject(projectId: string, actions: PersonActions, views: readonly ActionView[], kind: string, id: string,
  reader: "person" | { readonly work_id?: string; readonly name_only?: true }, owner?: SubjectReaderOwnerFilter | AgentSubjectReader) {
  const exact = owner && "capability_id" in owner ? owner : undefined;
  const candidates = findSubjectReaders(views, kind, owner).filter(view => view.availability.available && (!exact ||
    view.capability_id === exact.capability_id && view.provider.kind === exact.kind && view.provider.plugin_id === exact.plugin_id
    && view.provider.plugin_install_id === exact.plugin_install_id));
  const found: Array<{ context: ActionSubjectContext; reader: AgentSubjectReader }> = [];
  let allMissing = candidates.length > 0;
  for (const { capability_id, provider } of candidates) {
    const { provider_id, kind: providerKind, plugin_id, plugin_install_id } = provider;
    try {
      const context = await actions.invoke({ capability_id, provider_id }, { subject_id: id, ...reader !== "person" && reader.name_only ? { page_size: 1 } : {} },
        reader === "person" ? undefined : { for_model: true, audit_actor_id: `assistant:${reader.work_id ?? ""}` }) as ActionSubjectContext;
      if (context.subject.kind !== kind || context.subject.id !== id) { allMissing = false; continue; }
      found.push({ context, reader: { capability_id, provider_id, kind: providerKind, plugin_id, plugin_install_id } });
    } catch (error) {
      if (exact || keptFromAi(error)) throw error;
      if (actionErrorKind(error) !== "not_found") allMissing = false;
    }
  }
  if (found.length === 1) return belongsElsewhere(projectId, found[0]!.context) ? "moved" as const : found[0]!;
  return found.length === 0 && allMissing ? "missing" as const : null;
}

/**
 * An object that says it belongs to another partition (including `"personal"` for a project work, or a project for personal work):
 * its content is not this work's to read, whatever the owner's reader allows (`S-partition-isolation`, spec §6.2).
 */
export function belongsElsewhere(projectId: string, context: ActionSubjectContext): boolean {
  if (typeof context.project_id !== "string") return false;
  return context.project_id !== projectId;
}

/** What a conversation is called as an object of the platform. */
export const ASSISTANT_WORK_KIND = "assistant_work";

/**
 * Whose the Assistant's entries are in the platform's change register, and under which name what a conversation changes stands there, or what it handed out does
 * (`ActionCallContext.pieces_of_work`): what it waits for itself does not hear of that (S-partition-wake-scope).
 */
export const CHANGE_WAITS_DUE_OWNER = "system.assistant-waits";
export const conversationWork = ({ work_id }: Pick<StoredWork, "work_id">): PieceOfWork => ({ plugin_uuid: CHANGE_WAITS_DUE_OWNER, work: work_id });

/** The work an Assistant round is acting for (its calls are audited as `assistant:<work_id>`, those a plugin makes for one of them too). */
export const callingWork = (context: { readonly audit_actor_id?: string }): string | null => context.audit_actor_id?.startsWith("assistant:") ? context.audit_actor_id.slice("assistant:".length) : null;

/** Whether its conversation may wait for anything and go on by itself: one that is put away, stopped or not its own waits for nothing. */
export const mayWait = (work: StoredWork): boolean => !work.archived && work.continuation_hold !== "stopped" && work.executor.kind === "assistant" && !work.reply_target;

/** The partition chosen at work creation (spec R15). */
export function workPartition(work: Pick<StoredWork, "scope">): PartitionId {
  return work.scope.project_id;
}

/** What every call of a conversation carries of whom its answers go to besides the person: the plugin that opened it, those it did that for, and what nothing is read by there. */
export type GivenWith = Pick<ActionCallContext, "answers_plugins" | "reads_without">;
export const givenWith = ({ opened_by, opened_with }: Pick<StoredWork, "opened_by" | "opened_with">): GivenWith => ({
  ...(opened_by ? { answers_plugins: [opened_by, ...(opened_with?.plugins ?? [])] } : {}), ...(opened_with?.without?.length ? { reads_without: opened_with.without } : {}) });

/** Resolve actions and files through the reference bound when the Host created the work. */
export function workReference(work: StoredWork): LocalHostProjectReference {
  if (!work.project_ref || work.project_ref.project_id !== workPartition(work)) throw assistantErrors.scope("Cannot resolve work partition", { key: "common.error.forbidden" });
  return work.project_ref;
}

export function assertSendCurrent(stillCurrent: (() => boolean) | undefined): void {
  if (stillCurrent && !stillCurrent()) throw assistantErrors.cancelled("Work changed before dispatch", { key: "workbench.assistant.error.send-cancelled" });
}

/**
 * Where an object this work knew has gone, when the person moved it (the placement service follows moves). Content
 * in another project or the personal space is not read from this work's scope: only its name and new place are told.
 */
export async function whereNow(work: StoredWork, actions: PersonActions | null, subject: { kind: string; id: string }): Promise<{ title: string; to: NonNullable<AssistantWorkObject["moved_to"]> } | null> {
  if (!actions) return null;
  const describe = (await actions.discover().catch(() => [] as ActionView[])).find(view => view.capability_id === "placement.describe" && view.availability.available);
  if (!describe) return null;
  try {
    const found = await actions.invoke(actionReferenceOf(describe),
      { object: { kind: subject.kind, id: subject.id, project_id: workPartition(work) } }) as
      { state: string; title: string; location: { title: string; kind: "personal" | "project"; project_id: string | null } | null };
    if (found.state !== "ok" || !found.location) return null;
    if (found.location.project_id === workPartition(work)) return null;
    return { title: found.title, to: { title: found.location.title, kind: found.location.kind } };
  } catch { return null; }
}

export const decideInput = { type: "object", properties: { work_id: { type: "string", minLength: 1, maxLength: 200 }, review_id: { type: "string", minLength: 1, maxLength: 200 },
  version: { type: "string", minLength: 1, maxLength: 200 }, decision: { enum: ["approve", "reject"] }, note: { type: "string", minLength: 1 } }, required: ["work_id", "review_id", "version", "decision"] } as const;

export type ReviewDecision = Omit<InferActionInput<typeof decideInput>, "work_id">;

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength } as const);

export const relatedInput = { type: "object", properties: { kind: text(120), id: text(256) }, required: ["kind", "id"] } as const;

export type RelatedInput = InferActionInput<typeof relatedInput>;

export const roleInput = { type: "object", required: ["plugin_id", "role_id"], properties: { plugin_id: { type: "string", title: "Plugin ID", pattern: UUID_PATTERN }, role_id: { type: "string", title: "Role ID", minLength: 1, maxLength: 71 } } } as const;

export type RoleInput = InferActionInput<typeof roleInput>;

export const addFollowUpInput = { type: "object", required: ["text", "label"],
  oneOf: [{ required: ["at"] }, { required: ["after_seconds"] }],
  not: { required: ["after_seconds", "repeat"] },
  properties: {
    text: { type: "string", title: "Task instruction", title_text: { key: "workbench.assistant-followup.field-text" }, pattern: "\\S" },
    after_seconds: { type: "integer", minimum: 1, title: "Seconds after scheduling", title_text: { key: "workbench.assistant-followup.field-delay" }, description: "For a one-off delay, the number of seconds to wait from when the reminder is saved." },
    at: { type: "string", format: "date-time", title: "First run time", title_text: { key: "workbench.assistant-followup.field-at" }, description: `${OFFSET_TIMESTAMP_FORMAT} in the future, using the offset at the target time in this turn’s time zone.` },
    repeat: { ...recurrenceRuleSchema, title: "Repeat", title_text: { key: "workbench.assistant-followup.field-repeat" }, description: "Omit to run once. Otherwise the rule it repeats by, from the day of at and always at that clock time." },
    label: { type: "string", title: "Schedule label", title_text: { key: "workbench.assistant-followup.field-label" }, pattern: "\\S" },
    hands_to: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 200 }, title: "Whom it hands work to", title_text: { key: "workbench.assistant-followup.field-hands-to" },
      description: "The exact ID of each available delegate in another plugin that the scheduled turn will need. The person is asked now to let work go there for good, since nobody may be there to answer when it runs. asks_then names whom they may be asked about then all the same: tell them." },
  },
} as const;

export type AddFollowUpInput = InferActionInput<typeof addFollowUpInput>;

export const threadId = { type: "string", minLength: 1, maxLength: 160 } as const;

export const threadTarget = object({ provider_id: threadId, subject_kind: threadId, subject_id: threadId, thread_id: threadId });

export const startThreadInput = object({ target: threadTarget, message_id: threadId,
  draft: object({ text: { type: "string" }, revision: threadId }) }, ["target", "message_id"]);

export type StartThreadReply = InferActionInput<typeof startThreadInput>;

/** The caller holds this exact membership for one send. Recheck before starting and before each runtime dispatch. */
export function holdRoundFolder(read: (project: string, selected: string) => (import("@molis-ai/molis-work-contracts/services/assistant").AssistantFolder & { canonical_path?: string } & Pick<import("@molis-ai/molis-work-service-agent-host").AgentStartAuthority, "directories" | "prepareFolder">)[], project: string, id: string) {
  const current = () => {
    const row = typeof id === "string" && id && read(project, id).find(item => item.workspace_id === id);
    if (!row || !row.access || !row.canonical_path) throw assistantErrors.scope("Folder unavailable for this project", { key: "workbench.composer.folder-unavailable" });
    return { ...row, canonical_path: row.canonical_path };
  };
  const { canonical_path, directories, prepareFolder, workspace_id, name, access } = current();
  const folder: import("@molis-ai/molis-work-contracts/services/assistant").AssistantFolder = { workspace_id, name, access }, readOnly = access === "read";
  return { folder, directory: { canonical_path, realpath_verified: true, ...(readOnly ? { read_only: true as const } : {}) },
    authority: { ...(prepareFolder ? { prepareFolder } : {}), ...(readOnly ? { readFolder: { canonical_path, workspace_id: id } } : { authorizedDirectories: [canonical_path], directories }), folder_for_round_only: true as const },
    assertCurrent() {
      const latest = current();
      if (latest.canonical_path !== canonical_path || latest.access !== folder.access) throw assistantErrors.stale("Project folder changed", { key: "workbench.composer.folder-unavailable" });
    } };
}

/** Whose a work's rounds are on the Host: its project's, or the person's own when it belongs to none. */
/** A work's sessions are owned by the partition it runs in (spec R15); personal work by the personal space. */
export const ownerOf = (work: StoredWork) => workPartition(work);

/** A trusted send owner may attest only the exact ordinary input, before any derived materials are added. */
export function sentOriginal(input: AssistantSendInput, offered: Omit<HostOfferedOriginalInput, "action"> | undefined, writtenBy?: string) {
  if (!offered || writtenBy || input.written_by || input.reask !== undefined) return undefined;
  if (offered.install_id !== ASSISTANT_INSTALL_ID || offered.input_id !== input.request_id || offered.text !== input.text || offered.written_by !== "person")
    throw assistantErrors.invalid("Original input differs from accepted send", { key: "common.error.invalid" });
  return Object.freeze({ ...offered });
}

/** The project's side panel is the person's work surface: the Assistant's own conversation may use it; a work delegated in the
 * background, a reply in a thread and a report never drive it. The Host attaches it only where this says so (`sidePanel`). */
export function roundGetsSidePanel(work: Pick<StoredWork, "delegated_by" | "reply_target">, reportOnly: boolean | undefined): boolean {
  return !(work.delegated_by || work.reply_target || reportOnly);
}

/**
 * What a round of `work` asks the Host for: whose it is, the session and role it runs as, what it is told and shown,
 * and how far it may go. The Host checks all of it again when it starts the round.
 */
export function roundStartInput(work: StoredWork, round: {
  actor_id: string; session: AgentSessionRef; role_id: string; task: MaterialText; text_materials: AgentTextMaterial[];
  materials: readonly AssistantMaterial[]; reask?: true;
  original_input?: Omit<HostOfferedOriginalInput, "action">; continued_from?: AgentRunRef;
  resume_answer?: AgentStartRequest["resume_answer"];
  queued?: AgentStartRequest["queued"];
  directory?: AgentStartRequest["directory"];
  /** A round that only reports. */
  report_only?: true;
  /** The person asked for this round to run without automatic Skills. */
  auto_skills?: false;
}): AgentStartRequest {
  const { materials } = round;
  return {
    project_id: ownerOf(work), plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, actor_id: round.actor_id,
    session: round.session, role_id: round.role_id, task: round.task.text,
    ...(round.task.material_notice_offsets ? { material_notice_offsets: round.task.material_notice_offsets } : {}),
    action_gateway: !work.reply_target,
    ...(round.directory ? { directory: round.directory } : {}),
    text_materials: round.text_materials,
    ...(round.reask ? { reask: true } : {}),
    ...(round.original_input ? { original_input: { input_id: round.original_input.input_id, text: round.original_input.text, written_by: round.original_input.written_by, occurred_at: round.original_input.occurred_at } } : {}),
    ...(round.continued_from ? { continued_from: round.continued_from } : {}),
    ...(round.resume_answer ? { resume_answer: round.resume_answer } : {}),
    // Pictures the person added: the Agent Host reads them from the platform's attachments and the runtime shows them to the model in this round (refused if the model cannot see).
    ...(materials.some(item => item.kind === "image") ? { image_materials: materials.filter(item => item.kind === "image" && item.image)
      .map(item => ({ material_id: item.material_id, title: item.title, attachment: structuredClone(item.image!.attachment), media_type: item.image!.media_type })) } : {}),
    queued: round.queued ?? "carry", skills: [], ...(round.auto_skills === false ? { auto_skills: false as const } : {}), session_title: work.title,
    // The chosen role really carries the round: the Host pins its version (the session's earlier one for the same choice) or refuses.
    ...(work.character ? { character: work.character.ref } : {}),
  };
}

/**
 * A question the Assistant asked before a restart, answered after it (specs/ai-interaction-experience §15.9, BL-156). A
 * normal shutdown parks the round on its question; the answer ends that round and waits in the session's queue, and the
 * next round takes it. These are the Assistant's words and rules for it; the service calls them where it answers and reads.
 */

/** What the person does about a session held for checking: answer the parked question it shows, or check the last round. */
export const recoveryAction = (runs: ReadonlyArray<{ awaiting_input: ReadonlyArray<{ parked?: true }> } | null>) =>
  runs.some(run => run?.awaiting_input.some(question => question.parked)) ? uiText.text("workbench.assistant-parked-answer.answer-question") : uiText.text("workbench.assistant-parked-answer.check-last-turn");

/** A work's problem from its session: held for checking, or an answer still waiting for the round that takes it. */
export function sessionProblem(recovery: AgentSessionView["recovery"], runs: Parameters<typeof recoveryAction>[0], session: AgentSessionView | null | undefined) {
  if (recovery) return { problem: { message: recovery.reason, action: recoveryAction(runs) } };
  const waiting = session?.queued_inputs?.some(input => input.key?.startsWith("answer.")) && (!session.latest_run || agentRoundOver(session.latest_run));
  return waiting ? { problem: { message: uiText.text("workbench.assistant-parked-answer.queued"), action: uiText.text("workbench.assistant-parked-answer.continue") } } : {};
}

/**
 * The next round after the answer, started by `start`. Refused, the answer stays queued and the reason is returned; the
 * person's next Send (「继续」) starts it. A session still busy is read once (`look`, which finishes handing the answer
 * over) and the round tried once more, never in a loop.
 */
export async function roundAfterParkedAnswer(start: () => Promise<unknown>, look: () => Promise<unknown>): Promise<string | undefined> {
  try { await start(); return undefined; } catch (error) {
    if (errorCode(error) !== "agent.session_busy") return assistantFailureWords(error);
  }
  await look().catch(() => undefined);
  try { await start(); return undefined; } catch (error) { return assistantFailureWords(error); }
}

/**
 * The work after the answer (read once the next round was tried): it says so when that round did not start. The reason is
 * already in the page's language, so the words around it are too (QA-001); the action is projected with the current view.
 */
export const afterParkedAnswer = (refused: string | undefined, view: AssistantWorkView): AssistantWorkView =>
  refused ? { ...view, problem: { message: uiText.text("workbench.assistant-parked-answer.answered-but-next-turn-couldn-t-start", { reason: refused }), action: uiText.text("workbench.assistant-parked-answer.continue") } } : view;

/** One capability of Characters, named the way the person's directory names it. */
const reference = ({ capability_id }: { capability_id: string }) => ({ capability_id, provider_id: CHARACTER_PLUGIN_ID });

/**
 * The person's roles where a work is (role-service-design §3, §5), read as the person through Characters' public action in one call:
 * their originals, this project's members, the two defaults and the role a new task gets. The Assistant holds no role record or Host
 * port; it keeps only the stable choice and its title on a work.
 */
export async function assistantRoleCatalog(actions: PersonActions): Promise<CharacterRoleCatalog> {
  return await actions.invoke(reference(characterRoleActions.list), {}) as CharacterRoleCatalog;
}

/** The role a new work gets now (`roles.resolve`): the task's own choice, else the defaults; never a version. */
export async function assistantResolveRole(actions: PersonActions, selection?: CharacterTaskSelection): Promise<CharacterRoleResolution> {
  return await actions.invoke(reference(characterRoleActions.resolve), selection ? { selection } : {}) as CharacterRoleResolution;
}

/** A stable key for a choice, the way a work, a delegation and the page name it (`characterRefKey`). */
export const roleKey = (ref: AssistantCharacterRef | null | undefined): string | null => ref ? characterRefKey(ref) : null;

/** Project only the current stored choice contract, including on historical round views. */
export function storedCharacter(value: AssistantCharacter | undefined): AssistantCharacter | undefined {
  const ref = parseCharacterChoiceRef(value?.ref);
  if (ref && typeof value?.title === "string" && typeof value.character_id === "string") {
    return { ref, title: value.title, character_id: value.character_id };
  }
}

export function assertStoredCharacter(value: AssistantCharacter | undefined): void {
  if (value !== undefined && !storedCharacter(value)) {
    throw assistantErrors.character_unavailable("Stored character selection is unavailable", { key: "workbench.assistant.error.character-unavailable" });
  }
}

/** One role of the catalog the person may choose here, an original of theirs in a project too; its availability says whether it can be chosen now. */
export function catalogChoice(catalog: CharacterRoleCatalog, ref: AssistantCharacterRef): ({ character: AssistantCharacter } & CharacterRoleAvailability) | null {
  if (ref.kind === "personal") {
    const entry = catalog.originals.find(item => item.ref.character_id === ref.character_id);
    return entry ? { character: { ref: entry.ref, title: entry.title, character_id: entry.ref.character_id }, ...entry.availability } : null;
  }
  const found = catalogueRoles(catalog).find(item => roleKey(item.role.ref) === roleKey(ref));
  if (!found) return null;
  const { role: character, ...availability } = found;
  return { character, ...availability };
}

/** The plugin that took this part, and its session of it; null for the Assistant's own. */
export const carriedBy = ({ executor }: Pick<StoredWork, "executor">): { plugin_id: string; session_id: string } | null =>
  executor.kind === "plugin" && executor.session_id ? { plugin_id: executor.plugin_id, session_id: executor.session_id } : null;

/** A work as the platform's hand-outs see a conversation. A part handed to another plugin is that plugin's conversation, in the session its rounds run in. */
export const conversationOf = (work: StoredWork): DispatchConversation => {
  const { delegated_by: from, executor, character } = work, to = from?.taken;
  const there = to && executor.kind === "plugin" && executor.session_id && executor.runtime_session_id
    ? { runtime_session_id: executor.runtime_session_id, taken: { plugin_id: to.plugin_id, session_id: executor.session_id } } : undefined;
  return { id: work.work_id, title: work.title, session_id: to ? there?.runtime_session_id ?? null : work.session_id, space: workPartition(work),
    ...(work.taskboard_id ? { board: work.taskboard_id } : {}), ...(from ? { handed_on: from.taskboard_id } : {}),
    ...(work.archived ? { archived: true as const } : {}),
    ...(from?.taken_back_at ? { taken_back: true as const } : {}), ...(work.continuation_hold ? { held: work.continuation_hold } : {}),
    role: to ? to.role : character ? { id: roleKey(character.ref)!, character_id: character.character_id } : null, ...(there ? { taken: there.taken } : {}) };
};
