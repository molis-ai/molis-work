import { isNonBlankText, isRecord } from "./json.js";
import { JUDGMENT_MISMATCHES, judgmentMismatchTextKey, type JudgmentUse, type JudgmentUseReference } from "./judgment-uses.js";
import type { ActionSchema, ActionExecutionPolicy, ActionDelegationSource, ActionPersonEntry, ActionResultView, SubjectOfferChoice } from "./action-types-meta.js";
import type { EffectClass, CallPrincipal } from "./permissions.js";
import { ACTION_ERROR_KINDS, ACTION_ERROR_TEXT_KEYS as errorTextKeys, ActionError, requireSynchronous, type ActionErrorKind } from "./action-errors-and-client.js";
import type { OwnedTextRef, TextArgs, TextRef, UiLanguageTag } from "./ui-surface-types.js";
import type { HostCapabilityDescriptor } from "./app-host.js";
import type { WorkflowContentStation, SearchSourceDeclaration } from "./search-workflow-types.js";
import type { PlacementRelationDeclaration } from "./placement-review-types.js";
import type { InvalidateTopic } from "./refresh.js";
import type { FragmentOfferChoice } from "./action-presentation.js";
import type { ActionAttach, ActionIntake, FileSourceDeclaration } from "./intake-file-types.js";
import type { ComposerSourceDeclaration } from "./composer.js";

export { actionReachesNetwork } from "./action-network.js";
export { EFFECT_CLASSES, READ_ONLY_EFFECTS, isReadOnlyEffects, narrowAllowedEffects, type EffectClass } from "./shared-helpers.js";
export * from "./judgment-uses.js";
export { ACTION_RESULT_LINK_KEYS, ACTION_RESULT_SUMMARY_KEYS, type ActionResultLinkKey, type ActionResultLinkRef, type ActionResultOwnerScope, type ActionResultPresentation, type ActionResultSummaryKey, type ActionResultSummaryRef, type ActionResultView, actionResultOwnerScope, presentActionResult, validActionResultLinkRef, validActionResultSummaryRef, validActionResultView } from "./action-types-meta.js";
export { ACTION_CHANGE_TEXT_SCHEMA, actionDotPathValue, type ActionChangeText, declaredChangeView, type DeclaredChangeView, declaredUndo, type DeclaredUndo } from "./action-types-meta.js";
export { bindActionHandler, type DeepReadonly, type FlatUnion, type InferActionInput, inputSchemaFor, tellsOf } from "./action-types-meta.js";
export { actionFieldChild, actionFieldChoiceKey, actionFieldChoiceTextRef, actionFieldChoiceWords, actionFieldInput, actionFieldItemsSchema, actionFieldLabel, actionFieldLabelSource, actionFieldOptions, actionFieldValue, ACTION_FIELD_CHOICE_KEYS, COMMON_ACTION_FIELD_KEYS, type ActionFieldChoiceKey, type ActionFieldTextReader, type ActionFieldWords } from "./action-presentation.js";
export { type ActionExecutionPolicy, validActionExecutionPolicy } from "./action-types-meta.js";
export { assertCallerCurrent, checkAll, type CheckPart, errorCode, errorMessage, type CallerCurrentCheck, requireSynchronous, type ActionClient, type ActionClientControl, actionErrorFromAvailability, type ActionInvokeTransport, type ActionProgressEvent, actionViewFor, bindActionClient, type BoundActionClient, exactActionView, exactBoundActionView, pinProvider, retainActionAuthority, type SyncActionClient, withControlChecks } from "./action-errors-and-client.js";
export { ACTION_ERROR_CODE, ACTION_ERROR_KIND_NAMES, ACTION_ERROR_KINDS, ACTION_RECOVERY_NAMES, ACTION_RECOVERY_SETTINGS, ActionError, type ActionErrorKind, type ActionErrorOptions, type ActionErrorText, type ActionRecovery, asActionError, defineErrorCodes, type ErrorCodeRaisers, isActionErrorKind, isActionRecovery, PLATFORM_REFUSAL_REF, platformErrorKind, platformErrorRecovery } from "./action-errors-and-client.js";
export { delegationPersonEntry } from "./action-types-meta.js";
export { BACKGROUND_TASK_COLLECTION_SCHEMA, BACKGROUND_TASK_DECISION_SCHEMA, BACKGROUND_TASK_DONE_STATES, BACKGROUND_TASK_SCHEMA, BACKGROUND_TASKS_INPUT_TYPE, BACKGROUND_TASKS_OUTPUT_TYPE, type BackgroundTask, type BackgroundTaskAnswer, type BackgroundTaskCollection, type BackgroundTaskCommand, type BackgroundTaskDecision, type BackgroundTaskExecutor, type BackgroundTaskPhrase, defineBackgroundTasksAction, defineSelfRunningAction, defineTaskServesAction, SELF_RUNNING_COLLECTION_SCHEMA, SELF_RUNNING_INPUT_TYPE, SELF_RUNNING_OUTPUT_TYPE, SELF_RUNNING_SCHEMA, SELF_RUNNING_STATES, type SelfRunning, type SelfRunningCollection, TASK_SERVES_RELATION, type TaskServesBindInput, type TaskServesInput, type TaskServesResult, type TaskServesRole } from "./work-schedule-types.js";
export { defineResumeSummaryAction, isResumeSummaryAction, RESUME_SUMMARY_INPUT_TYPE, RESUME_SUMMARY_OUTPUT_TYPE, RESUME_SUMMARY_SCHEMAS, type ResumeItem, type ResumeProgressItem, type ResumeSummary, type ResumeSummaryInput } from "./placement-review-types.js";
export { assertWorkEventWindow, defineWorkEventsAction, OPEN_TARGET_SCHEMA, type OpenTarget, withinWorkEventWindow, WORK_EVENT_COLLECTION_SCHEMA, WORK_EVENT_SCHEMA, WORK_EVENT_SOURCE_SCHEMA, WORK_EVENT_WINDOW_SCHEMA, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type WorkEvent, type WorkEventCollection, type WorkEventView, type WorkEventWindow } from "./work-schedule-types.js";
export * from "./object-link.js";
export { type ChangedObject, changedObjects } from "./changed-objects.js";
export { assertDueReminderWindow, defineDueRemindersAction, DUE_REMINDER_COLLECTION_SCHEMA, DUE_REMINDER_SCHEMA, DUE_REMINDER_WINDOW_SCHEMA, DUE_REMINDERS_INPUT_TYPE, DUE_REMINDERS_OUTPUT_TYPE, type DueReminder, type DueReminderCollection, type DueReminderWindow, withinDueReminderWindow } from "./work-schedule-types.js";
export { RUN_MISSED_GRACE_MS, runIsMissed } from "./work-schedule-types.js";
export { ACTION_REFERENCE_SCHEMA, ACTION_SUBJECT_SCHEMA, defineSubjectOffersAction, SUBJECT_OFFER_SCHEMA, SUBJECT_OFFERS_INPUT_SCHEMA, SUBJECT_OFFERS_INPUT_TYPE, SUBJECT_OFFERS_OUTPUT_SCHEMA, SUBJECT_OFFERS_OUTPUT_TYPE, type SubjectActionOffer, type SubjectOfferChoice, type SubjectOffersInput } from "./action-types-meta.js";
export { ACTION_USAGE_SCHEMA, ACTION_USAGES_INPUT_SCHEMA, ACTION_USAGES_INPUT_TYPE, ACTION_USAGES_OUTPUT_SCHEMA, ACTION_USAGES_OUTPUT_TYPE, type ActionUsage, type ActionUsagePart, type ActionUsagesInput, defineActionUsagesAction, referencesAction } from "./action-types-meta.js";
export { parseServiceSubjectId, serviceSubjectId, actionInputRevision, actionInputSubject, actionResultKind, actionResultStanding, actionResultSubject, actionSubjectKey, type ActionSubject, type ActionSubjectContext, type ActionSubjectCurrentState, type ActionSubjectState, defineSubjectContextAction, type EntityRef, findSubjectReader, findSubjectReaders, isSubjectReader, type RetainedSubjectState, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA, SUBJECT_CONTEXT_TYPE, SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, SUBJECT_STATE_TYPE, subjectContext, type SubjectContextRequest, type SubjectReaderLookup, type SubjectReaderOwnerFilter, type SubjectStateCapture } from "./action-presentation.js";
export type { ActionNamedSkills, ActionSkillRound } from "./action-types-meta.js";
export { bindWorkflowContentHandlers, defineWorkflowContentActions, isWorkflowQueryRole, receivesText, WORKFLOW_CONTENT_OUTPUT_VERSIONS, WORKFLOW_CONTENT_SCHEMAS, WORKFLOW_CONTENT_VERSIONS, type WorkflowAppendColumn, type WorkflowAppendInput, type WorkflowAppendResult, type WorkflowSummary, type WorkflowSummaryColumn, type WorkflowSummaryInput, type WorkflowPicture, type WorkflowPictures, type WorkflowContentActions, type WorkflowContentHandlers, type WorkflowContentRole, type WorkflowContentStation, type WorkflowCreateInput, type WorkflowItemRef, type WorkflowPayload, type WorkflowReceiveInput, type WorkflowSourceContentActions, type WorkflowStartItem, type WorkflowStartPosition, type WorkflowStationCreate } from "./search-workflow-types.js";
export { defineSearchEntriesAction, isSearchEntriesSource, SEARCH_ENTRIES_INPUT_SCHEMA, SEARCH_ENTRIES_INPUT_TYPE, SEARCH_ENTRIES_OUTPUT_SCHEMA, SEARCH_ENTRIES_OUTPUT_TYPE, SEARCH_ENTRY_SCHEMA, SEARCH_OPEN_TARGET_SCHEMA, SEARCH_SOURCE_AUDIENCES, SEARCH_SURFACE_SCHEMA, type SearchEntriesInput, type SearchEntriesPage, type SearchEntry, type SearchOpenTarget, searchRevisionOf, type SearchSourceDeclaration, type SearchSourceKind, searchText } from "./search-workflow-types.js";
export { defineFragmentOffersAction, FRAGMENT_ANY_OBJECT, FRAGMENT_GRANULARITIES, FRAGMENT_INTENTS, FRAGMENT_OFFERS_INPUT_SCHEMA, FRAGMENT_OFFERS_INPUT_TYPE, FRAGMENT_OFFERS_OUTPUT_SCHEMA, FRAGMENT_OFFERS_OUTPUT_TYPE, FRAGMENT_ROLES, type FragmentActionOffer, type FragmentApply, type FragmentFile, type FragmentGranularity, type FragmentIntent, type FragmentOfferChoice, type FragmentOffersInput, type FragmentRole, type FragmentTarget } from "./action-presentation.js";
export { type ActionAttach, type ActionIntake, type AttachedObject, type AttachMaterial, attachTakes, DELIVERED_MATERIAL_KINDS, type DeliveredIntake, type DeliveredMaterial, type DeliveredMaterialKind, intakeAccepts, intakeMaterial, type IntakeNeed, type IntakeStart, isDeliveredIntake, ITEM_ATTACH_POSITIONS, type ItemAttachPosition, type ItemMaterial, type PersonIntake, type PersonMaterial, takesSelectedText } from "./intake-file-types.js";
export { ARTIFACT_PREVIEW_INPUT_TYPE, ARTIFACT_PREVIEW_OUTPUT_TYPE, type ArtifactPreviewInput, bindArtifactPreview, defineArtifactPreviewAction, defineFileContentAction, defineFileEntriesAction, FILE_CONTENT_INPUT_SCHEMA, FILE_CONTENT_INPUT_TYPE, FILE_CONTENT_OUTPUT_SCHEMA, FILE_CONTENT_OUTPUT_TYPE, FILE_ENTRIES_INPUT_SCHEMA, FILE_ENTRIES_INPUT_TYPE, FILE_ENTRIES_OUTPUT_SCHEMA, FILE_ENTRIES_OUTPUT_TYPE, FILE_ENTRY_SCHEMA, FILE_SOURCE_AUDIENCES, SLIDE_CONTEXT_TYPE, SLIDE_REQUEST_TYPE, type FileContent, type FileContentInput, fileContentOf, type FileEntriesInput, type FileEntriesPage, type FileEntry, type FileSourceDeclaration, type FileSourceKind, isArtifactPreviewAction, isFileContentSource, isFileEntriesSource } from "./intake-file-types.js";
export { ARTIFACT_COMPARE_INPUT_TYPE, ARTIFACT_COMPARE_OUTPUT_TYPE, ARTIFACT_CONTINUE_INPUT_TYPE, ARTIFACT_CONTINUE_OUTPUT_TYPE, ARTIFACT_LINK_SUBJECTS_INPUT_TYPE, ARTIFACT_LINK_SUBJECTS_OUTPUT_TYPE, ARTIFACT_PIN_INPUT_SCHEMA, ARTIFACT_PIN_INPUT_TYPE, ARTIFACT_PIN_OUTPUT_SCHEMA, ARTIFACT_PIN_OUTPUT_TYPE, ARTIFACT_REFERRERS_INPUT_TYPE, ARTIFACT_REFERRERS_OUTPUT_TYPE, type ArtifactCompareInput, type ArtifactCompareResult, type ArtifactCompareState, artifactContentOf, type ArtifactContinueFrom, type ArtifactContinueInput, type ArtifactContinueResult, type ArtifactLinkSubject, type ArtifactLinkSubjectsInput, type ArtifactLinkSubjectsResult, type ArtifactPinInput, type ArtifactPinResult, type ArtifactReferrer, type ArtifactReferrersInput, type ArtifactReferrersResult, bindArtifactCompare, bindArtifactContinue, defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactLinkSubjectsAction, defineArtifactPinAction, defineArtifactReferrersAction, isArtifactCompareAction, isArtifactContinueAction, isArtifactLinkSubjectsAction, isArtifactPinAction, isArtifactReferrersAction, isFixedArtifact, type KeptVersionReader, linkedArtifactVersion, linksToArtifactVersion, objectOrMissing, pinActionSubject, pinnableSubjectKinds, sameArtifactFields } from "./intake-file-types.js";
export { LOCAL_PERSON_ACTOR_ID } from "./shared-helpers.js";
export * from "./local-date.js";
export { bindObjectCopyHandler, bindObjectMoveHandler, defineObjectCopyAction, defineObjectExportAction, defineObjectMoveAction, defineObjectPutAction, defineObjectRemoveAction, definePlacementRelationAction, isObjectCopier, isObjectExporter, isObjectMover, isObjectPutter, isObjectRemover, isPlacementRelationPart, PLACEMENT_COPY_INPUT_SCHEMA, PLACEMENT_COPY_INPUT_TYPE, PLACEMENT_COPY_OUTPUT_TYPE, PLACEMENT_EXPORT_INPUT_SCHEMA, PLACEMENT_EXPORT_INPUT_TYPE, PLACEMENT_EXPORT_OUTPUT_TYPE, PLACEMENT_EXPORT_SCHEMA, PLACEMENT_MOVE_INPUT_SCHEMA, PLACEMENT_MOVE_INPUT_TYPE, PLACEMENT_MOVE_OUTPUT_TYPE, PLACEMENT_PUT_INPUT_SCHEMA, PLACEMENT_PUT_INPUT_TYPE, PLACEMENT_PUT_OUTPUT_TYPE, PLACEMENT_RELATION_ROLES, PLACEMENT_RELATION_TYPE, PLACEMENT_REMOVE_INPUT_SCHEMA, PLACEMENT_REMOVE_INPUT_TYPE, PLACEMENT_REMOVE_OUTPUT_TYPE, PLACEMENT_REMOVED_SCHEMA, PLACEMENT_RESULT_SCHEMA, type PlacementCopyInput, type PlacementExport, type PlacementExportInput, type PlacementMoveInput, type PlacementPutInput, type PlacementRecord, type PlacementRelationBindInput, type PlacementRelationCandidates, type PlacementRelationCreateInput, type PlacementRelationDeclaration, type PlacementRelationOptions, type PlacementRelationRead, type PlacementRelationResult, type PlacementRelationRole, type PlacementRelationSubjectInput, type PlacementRelationTarget, type PlacementRelationTargetInput, placementRelationType, type PlacementRemoved, type PlacementRemoveInput, type PlacementResult, placementSourceProject, sameCarriedRecord } from "./placement-review-types.js";
export { PERSONAL_SPACE_PROJECT_ID } from "./partition-scope.js";
export { defineItemBelongingAction, defineItemCompleteAction, defineItemCreateAction, defineItemNextAction, defineItemRelatedAction, isItemBelongingAction, isItemPartAction, parseItemPartReference, WORK_ITEM_CREATE_INPUT_SCHEMA, WORK_ITEM_CREATE_OUTPUT_SCHEMA, WORK_ITEM_NEXT_INPUT_SCHEMA, WORK_ITEM_NEXT_OUTPUT_SCHEMA, WORK_ITEM_NEXT_STEP_SCHEMA, WORK_ITEM_PARTS, WORK_ITEM_RELATED_INPUT_SCHEMA, WORK_ITEM_RELATED_OUTPUT_SCHEMA, type WorkItemCompleteInput, type WorkItemCompleteResult, type WorkItemCreateInput, type WorkItemCreateResult, type WorkItemDate, type WorkItemNextInput, type WorkItemNextResult, type WorkItemNextStep, type WorkItemPart, type WorkItemBelongingInput, type WorkItemBelongingResult, type WorkItemRelatedInput, type WorkItemRelatedResult } from "./work-schedule-types.js";
export { protocolSchemaFits } from "./search-workflow-types.js";
export { defineWorkExecutorAction, defineWorkExecutorActions, TAKEN_WORK_ACTION_PREFIX, WORK_EXECUTOR_PROTOCOL, WORK_EXECUTOR_ROLES, WORK_EXECUTOR_TELLINGS, type WorkExecutorActionOptions, type WorkExecutorCalls, type WorkExecutorMode, type WorkExecutorNews, type WorkExecutorRole, type WorkExecutorRoleContract, workExecutorRoleOf, type WorkExecutorRunControl, type WorkExecutorRunControlResult, type WorkExecutorRunStart, type WorkExecutorRunStarted, type WorkExecutorSession, type WorkExecutorSessionOpen, type WorkExecutorSessionOpened, type WorkExecutorSessionReadInput, type WorkExecutorSessionState, type WorkExecutorSessionUpdate, type WorkExecutorState, type WorkExecutorTelling, type WorkExecutorWorkspace } from "./work-schedule-types.js";
export { ARTIFACT_DOCUMENT_INPUT_TYPE, ARTIFACT_DOCUMENT_OUTPUT_TYPE, DOCUMENT_GENERATION_MODE, DOCUMENT_GENERATION_PROTOCOL, DOCUMENT_GENERATION_REQUIREMENTS, DOCUMENT_GENERATION_ROLES, type DocumentGenerationMode, type DocumentGenerationRole, documentGenerationRoleOf, FILE_COPY_INTAKE_INPUT_TYPE, FILE_COPY_INTAKE_OUTPUT_TYPE, IMAGE_GENERATION_PROTOCOL, IMAGE_GENERATION_ROLES, type ImageGenerationRole, isArtifactDocumentAction, isFileCopyIntakeAction, WORK_PROGRESS_CONTINUITY_PROTOCOL, WORK_PROGRESS_CONTINUITY_ROLES, type WorkProgressContinuityRole } from "./plugin-role-state-specs.js";
export { actionSchemaForModel, type ActionSchema } from "./action-types-meta.js";

// Keep a named table here so callers' choices are visible to the translation checker.
export const ACTION_ERROR_TEXT_KEYS = errorTextKeys;

export type ActionAudience = "user" | "agent" | "workflow" | "mcp" | "plugin";

export interface ActionReference {
  readonly capability_id: string;
  /** Persisted consumers can require the original provider even after re-registration. */
  readonly provider_id?: string;
}

/**
 * The host's number for one operation (a page request, an MCP tool call, an Assistant or Agent round, a command, a timer
 * firing); every call that operation causes carries it. It is a diagnostic handle that names no one and grants nothing:
 * only the host assigns it, a handler may log or return it, and may count what one operation used by it (project knowledge's
 * read budget per Agent round), but must never decide who may do what by it; it is never read from business input.
 */
export interface ActionCallOrigin {
  readonly call_id?: string;
}

/** A file the person gave the Host's entry, and the installation that entry served; see `ActionCallContext.original_file`. */
export interface HostOfferedOriginalFile {
  readonly path: string;
  readonly install_id: string;
}

/** A protected HTTP entry's original text, limited to its installation and exact first own Action. Grants nothing. */
export interface HostOfferedOriginalInput {
  /** What the words are for, where they do not begin a turn: a supplement, or the answer to the question card `input_id` names. */
  readonly use?: "supplement" | "answer";
  readonly input_id: string;
  readonly text: string;
  readonly written_by: "person" | "host";
  readonly occurred_at: string;
  readonly install_id: string;
  readonly action: ActionReference;
}

/** The languages a page is shown in; the words a handler sends back follow the caller's. */
export type ActionLocale = UiLanguageTag;

/**
 * Which protected entry a person's operation came through, and where to find it: audit locators that grant nothing on their own (PG-029).
 * Only the entry gives it (a page route: `web`; a management command: `management`, which never records a person's decision). A call made
 * inside a running handler carries the one that handler was given, or none: the dispatcher refuses a nested call that brings its own. Never
 * copied from tool or business input.
 */
export interface ActionUserAction {
  readonly source: string;
  readonly conversation_ref: string;
  readonly message_ref: string;
  /** Protected UI confirmation provenance; optional for operations without a whole-subject decision. */
  readonly whole_confirmation_prompted?: boolean;
  readonly prompted_subject_id?: string;
}

/** A piece of a plugin's own work, by the plugin's name for it. `led`: not the work something is done for, but what set that work off. */
export interface PieceOfWork { readonly plugin_uuid: string; readonly work: string; readonly led?: true }

/**
 * Each piece of work once, wherever lists of them come together: one that is worked for is that, also where the same piece set something off (`led`) in another
 * list. It stands where it was first worked for, not where it had only set something off: the first of a plugin's that is worked for is whose change it is.
 */
export function piecesOnce(pieces: readonly PieceOfWork[]): readonly PieceOfWork[] {
  const once = new Map<string, PieceOfWork>();
  for (const piece of pieces) {
    const name = JSON.stringify([piece.plugin_uuid, piece.work]), before = once.get(name);
    if (before && (piece.led || !before.led)) continue;
    once.delete(name); once.set(name, piece);
  }
  return [...once.values()];
}

/** Adds a plugin's current `work` to the causal chain `prior`: what else of that plugin's was worked for is kept as what set this off (`led`), and other plugins' pieces stay as they came. */
export function withPluginWork(prior: readonly PieceOfWork[] | undefined, pluginUuid: string, work: string): readonly PieceOfWork[] {
  return piecesOnce([...(prior ?? []).map(piece => piece.plugin_uuid === pluginUuid && !piece.led ? { ...piece, led: true as const } : piece), { plugin_uuid: pluginUuid, work }]);
}

/** What the platform adds to the pieces where nobody was there to set the work off: a schedule, a plugin's job, work let run by itself. Like the others it goes on to whatever comes of that work, and it only ever holds back. */
const BY_ITSELF: PieceOfWork = Object.freeze({ plugin_uuid: "platform", work: "by-itself", led: true });
export const setOffByItself = (prior: readonly PieceOfWork[] | undefined): readonly PieceOfWork[] => piecesOnce([...prior ?? [], BY_ITSELF]);
export const wasSetOffByItself = (pieces: readonly PieceOfWork[] | undefined): boolean => pieces?.some(({ plugin_uuid, work }) => plugin_uuid === BY_ITSELF.plugin_uuid && work === BY_ITSELF.work) === true;

/**
 * What the platform adds where a time the person set comes and the work goes to the plugin they chose for it (decision 143 ⑤): nobody is asked anything
 * while it goes on. What needs their yes and has none is refused at once and left out. Like `setOffByItself` it goes on to whatever comes of that work, ends
 * with the person's own words there, and only ever holds back.
 */
const ASKS_NOBODY: PieceOfWork = Object.freeze({ plugin_uuid: "platform", work: "asks-nobody", led: true });
export const askingNobody = (prior: readonly PieceOfWork[] | undefined): readonly PieceOfWork[] => piecesOnce([...prior ?? [], ASKS_NOBODY]);
export const asksNobody = (pieces: readonly PieceOfWork[] | undefined): boolean => pieces?.some(({ plugin_uuid, work }) => plugin_uuid === ASKS_NOBODY.plugin_uuid && work === ASKS_NOBODY.work) === true;

/** Supplied by the authenticated host, never taken from model/tool arguments. */
export interface ActionCallContext extends ActionCallOrigin, ActionDelegationSource {
  /** Host-only capture for one exact subject-state call; never business input. */
  readonly subject_state_capture?: import("./action-presentation.js").SubjectStateCapture;
  readonly actor_id: string;
  /**
   * Who is calling, signed by the Host at the place it builds this context (C-05), never read from input or guessed from `audience`. A
   * delegated, judgment or nested call carries the original caller's principal unchanged; `delegated_by` / `judgment_use` say how it came.
   * Whether this is the person acting directly is answered only by `isDirectHuman`. A plugin may read it on its view of the context; the
   * Host never reads it back from there.
   */
  readonly principal: CallPrincipal;
  /**
   * The pieces of work of the plugins this call came through (`PluginExecutionControl.work`), each under the plugin the Host knows it from, and with
   * `led` those whose change set off the work it is for (`services.due.watch`). It grants nothing.
   */
  readonly pieces_of_work?: readonly PieceOfWork[];
  /**
   * Whether the request this call answers, which the person set off by a press or a key in the plugin's own page, has exactly these words as one of its
   * values: how the Host tells what they wrote from what a plugin only says they did (`PromptCall.person_words`). Read from the request itself, and only
   * where the shell saw the press; no plugin sees it.
   */
  readonly sent_by_page?: (words: string) => boolean;
  /** Memory read intent fixed by a protected Host entry; never copied from business/model input. Absent means task. */
  readonly memory_read_mode?: "explicit" | "task";
  /** Validated Memory HTTP command identity, separate from this request's call_id. Grants nothing; never a model argument. */
  readonly memory_operation_id?: string;
  /** Current live Run selection only; removed from plugin callbacks, never business input. */
  readonly memory_context_selection?: { assert_current(): void };
  /** Only a protected person's business entry supplies this; stripped from plugin callbacks and dependencies. */
  readonly memory_session?: import("../services/memory-parts.js").MemorySessionBinding & {
    beforeEffect(): void | Promise<void>; assertCurrent(): void;
  };
  /** The spaces the Host bound this Run's memory reads to; never an Action input or plugin callback field. */
  readonly runtime_memory?: { readonly plugin_id: string; readonly current_scene: string; readonly spaces: readonly string[]; /** `AgentRecalledMemory.skipped`. */ readonly skipped?: readonly string[]; /** The Character carrying the Run: what is kept for it alone is read, and kept, in its rounds. */ readonly character?: { readonly id: string; readonly title: string } };
  /** Host-authenticated delivery of a completed discussion run; never accepted from business input. */
  readonly assistant_reply?: import("../services/assistant.js").AssistantReplyDelivery;
  /**
   * Host-only: how the `context.*` actions read what the person is working on here (`plugin-context.ts`). Set where a page request or an AI
   * turn enters, kept on every call made inside it, and never given to plugin code or taken from input. It grants nothing: those actions
   * are asked of the permission service like any other.
   */
  readonly context_reader?: import("./plugin-context.js").PluginContextReader;
  /** The page's language (from the request: language cookie, else Accept-Language), or the one a delegating round hands on. It picks
   * only shown words and a round's reply language; grants nothing, is never business input; absent otherwise (handlers use a default). */
  readonly locale?: ActionLocale;
  /** Host-only: Skills named by the routed naming envelope or the Host's `run.start` call, bound to that installation and action; not
   * carried by nested or gateway calls; freezes only that round's `system.skills` reads. A `SkillSelection` in action input names nothing. */
  readonly named_skills?: import("./action-types-meta.js").ActionNamedSkills;
  /** Host-only, on a round's own `system.skills` calls: the reads' `consumer`, the frozen `named` list, `engine: "local"` for `native_only`. */
  readonly skill_round?: import("./action-types-meta.js").ActionSkillRound;
  /** Optional historical author supplied by a trusted adapter; grants still belong to actor_id. Never business input. */
  readonly audit_actor_id?: string;
  /**
   * The plugin (its Manifest `plugin_id`) whose running action made this call through its action directory (`actions:delegate`), on its
   * original caller's behalf. Set only by the Host while it builds that nested caller; the call log keeps it beside the actor. It grants
   * nothing; the permission service checks that plugin's authority on the target. A proven person entry uses the person's own authority
   * subject to explicit plugin refusals and permissions the target requires every plugin to hold.
   * Never business input.
   */
  readonly delegated_by?: string;
  /**
   * Host-only: the other plugins (their `plugin_uuid`s, outermost first) whose running actions this plugin call is made inside, when a
   * plugin's action calls another provider's action as itself. Each platform service the called action names is asked of them as of the
   * caller (C-11: the intersection only narrows), so a plugin does not reach, one call deeper, a service it does not hold or the person
   * turned off for it; on a person's call a plugin only hands on, they are asked only what the person turned off for them. Set only by the Host while it builds that nested caller (a plugin's own call, its dynamic dependency, a job it kept
   * in another plugin's call, a call its directory hands on); never business input.
   */
  readonly enclosing_plugins?: readonly string[];
  /**
   * The audience of the call the delegating plugin's running action was itself made under, before the Host ran this one as a workflow
   * (`delegated_by` says which plugin): a person's direct call, or a workflow handing in through another plugin. Set only together with
   * `delegated_by`. Attribution reads it (who handed this in: a person, an agent, an MCP client or a workflow); the audience that decides
   * what the call may reach stays `audience`, so it grants nothing and narrows nothing. Never business input.
   */
  readonly delegated_audience?: ActionAudience;
  /** Stable session supplied by the authenticated Host; never a business input. */
  readonly runtime_session_id?: string;
  /**
   * Set by the trusted MCP adapter on an external Runtime client's call when the host gave it no stable Session.
   * Dispatch refuses an action that declares `authorship: "session"` on such a context, however deeply the call is
   * nested (a wrapper action, a workflow step). Never business input.
   */
  readonly runtime_session_missing?: true;
  /** Authenticated user-operation provenance supplied only by a protected Host entry (PG-029); see `ActionUserAction`. */
  readonly user_action?: ActionUserAction;
  /**
   * Host only: a round of the Host's own Agent, which puts what it changes before the person first. An action the permission service answers
   * "ask" for (a send out, a deletion: C-08) may then be found, checked and put on a card. The call that runs it carries this only with the
   * person's approval of exactly that call. It means nothing on any other caller, and nothing the action goes on to call carries it.
   */
  readonly asks_person?: true;
  /**
   * Host only: on a call a plugin delegated for an Agent (`delegated_by` + `delegated_audience === "agent"`), true only when that
   * originating Agent round had `asks_person: true` and was not set off by itself (`!wasSetOffByItself`). Never set from input, and
   * never carried across further nested calls (`ONE_CALL`, S-irreversible-callers).
   */
  readonly delegated_asks_person?: true;
  /**
   * Host only: what this call answers is put before a model, though it is made with the person's own access or by a plugin (the Host gathering
   * a round's materials; whatever an Agent's or an MCP client's call goes on to read). See `answersModel`. It only narrows.
   */
  readonly for_model?: true;
  /** Host only: this call is made inside one the person made of an action that is `person_only`, whoever it is made as. The work records keep no content of it either. */
  readonly person_only?: true;
  /**
   * Host only: the plugins that are given what this call's round answers: the one that opened the conversation with the Assistant it is in
   * (`assistant.scheduled.run`, `services.agents`; the parts handed out there too), and those a plugin's round was started for. What one of them
   * may not read is kept from the round. It only narrows.
   */
  readonly answers_plugins?: readonly string[];
  /**
   * Host only: permissions nothing this call causes may read by, whoever holds them: what the plugin its round is for was told to leave alone, or
   * another plugin that is given what comes of it may not read (`assistant.scheduled.run`). See `readsWithout`. It only narrows.
   */
  readonly reads_without?: readonly string[];
  readonly project_id: string | null;
  readonly audience: ActionAudience;
  /**
   * The plugin whose installation made this call, as the Host issued its caller (S-15): set on every call of the plugin audience a plugin's own
   * handler answers, fresh on each call, and never one a caller carried in. A plugin's handler never sees the issued caller itself
   * (`host_plugin`), so this is how a handler of one plugin's Home half knows the call came from that plugin's project instance. Never business input.
   */
  readonly calling_plugin_uuid?: string;
  /**
   * The installation that made this call, beside `calling_plugin_uuid` and under the same rule (S-15): set by the Host on every call of the plugin
   * audience, fresh on each call, never one a caller carried in. Lets a plugin, and the platform for it, keep each installation's records apart
   * (batch 109-2, as S-50 records `install_id`). Never business input.
   */
  readonly calling_install_id?: string;
  /**
   * The object a call speaks for, when the Host itself acts for it (contract-design §10.3): set only where the Host issues a delegated
   * Assistant work its own authority, naming that work, and never one a caller carried in (a plugin's, an MCP client's and a workflow's
   * callers are built fresh by the Host). The platform's requirements and acceptance read it as the object's own side
   * (`S-acceptance-subject-owner`). Never business input.
   */
  readonly acting_for?: { readonly provider_id: string; readonly kind: string; readonly id: string };
  /** Host-bound installation identity for private Plugin SDK services. */
  readonly plugin_install_id?: string;
  /** Exact Host-issued installations whose code this read passed through; never supplied by business input. */
  readonly artifact_read_callers?: readonly import("./app-host.js").HostPluginCaller[];
  /** The Host-issued plugin caller this call is made for. Never accepted from business arguments or persisted. */
  readonly host_plugin?: import("./app-host.js").HostPluginCaller;
  /**
   * The one original file the person handed the Host in this request (an import through the Host's own entry), set only on the control
   * the Host made for that request and only for the installation whose route received it. It names a path and grants nothing: what a
   * plugin may do with it is the `materials:original` service's, which asks for the declaration and the grant. Never business input.
   */
  readonly original_file?: HostOfferedOriginalFile;
  /** Protected HTTP provenance only; never copied from Action/model arguments or carried into background work. */
  readonly original_input?: HostOfferedOriginalInput;
  /** The Agent's held review, issued only by the Host for this exact delivery. */
  readonly reviewed_account?: (reference: ExactActionReference, input: unknown, selection: ServiceSelection) => void;
  /** Only files explicitly attached to this turn by the person. Never populated from tool arguments. */
  readonly selected_files?: {
    readonly owner: { plugin_id: string; install_id: string; project_id: string | null };
    readonly refs: readonly import("./project-materials.js").MaterialRef[];
  };
  readonly account_visible?: (id: string, action?: ActionReference) => boolean;
  /**
   * On work with nobody there, which sees only the actions of its grant. `own`, the provider whose work it is, goes by that. Any other action would
   * take the few for all there is: a listing it asks for is refused, and so is an action it asks for by name that is there and not given (never "not
   * installed"). With an action that only reads, so is whatever it makes of that, so that nothing is said to be missing or empty for want of it. What
   * an action wrote stands. Without `own`, on an action that reads the project, a listing gives what it may read. `declared` knows what a plugin that
   * is on in the project declares while it is asleep, when nothing of it is registered. Issued only by the Host.
   */
  readonly kept_to_grant?: { readonly own?: string; declared?(reference: ActionReference): Promise<boolean>; refusal(): ActionError };
  /**
   * On work with nobody there: the caller that `target` is called as when it is an action of the grant that may read through the project
   * (`ActionMetadata.reads_project`), with the plugins that keep something to read kept up until `release`. Nothing for any other action, which is
   * called as it came. `offered` is what the project offers then. Issued only by the Host.
   */
  readonly reads_through?: (caller: ActionCallContext, target: ActionReference, offered: () => readonly Omit<ActionView, "availability">[]) => Promise<{ readonly caller: ActionCallContext; release(): void } | undefined>;
  /** Which roles work with nobody there may read, by `characterRefKey`; without it, none. Issued only by the Host. */
  readonly role_visible?: (key: string) => boolean;
  /** Restrict this call and its descendants to registered query operations; never grants authority. */
  readonly query_only?: true;
  /** Host-bound plugin report. After dispatch, calls from its handler are read-only except for writes to its own private storage. */
  readonly plugin_round_report?: ExactActionReference;
  /** Restrict execution to the listed effect classes without hiding directory metadata; read-only callers also refuse metered queries. */
  readonly allowed_effects?: readonly EffectClass[];
  readonly permissions: readonly string[];
  /** Exact grants; when present, the call reaches only these actions. */
  readonly allowed_actions?: readonly ActionReference[];
  /** Trusted authority owner rechecks revocable access at dispatch, including after a Host queue. */
  readonly validate_authority?: (reference: ActionReference) => void | Promise<void>;
  /** Trusted synchronous check after the final await, never business input or persisted state.
   * Additional permissions come from the current consumer's declaration, not from action input.
   * Without a target, retain only the originating call's authority and lifetime (for disabling a binding). */
  readonly assert_authority_current?: (reference?: ActionReference, requiredPermissions?: readonly string[]) => void;
  /** Recheck permissions consumed directly by a judgment's consumer, without pretending it invoked another action. */
  readonly validate_permissions?: (permissions: readonly string[]) => void | Promise<void>;
  readonly signal?: AbortSignal;
  /** Trusted entrypoint only: capture revocable authority independently of its completed transport.
   * The dispatcher wraps this with exact registration checks; business input never supplies it. */
  readonly retain_background_authority?: (references: readonly ActionReference[], additionalPermissions?: readonly string[]) => RetainedActionAuthority;
  /**
   * Trusted transport callback; never accepted as capability input or persisted as run state. `text_delta` is new text a
   * model wrote since the last event, a preview only: what the action returns, after its checks, is the result.
   */
  readonly on_progress?: (event: { readonly stage: string; readonly progress: number; readonly text_delta?: string }) => void;
  /** Set by the Host on the call that asks a rule for a declared use: it is no direct act of the person, and the use's owner keeps the result's history. */
  readonly judgment_use?: { readonly use_id: string };
}

/** Supplied only by the original dispatcher to an active handler, never by business input.
 * After asynchronous work, await this immediately before committing each effect. It rechecks
 * this exact registration, live authority/availability, scope, cancellation and call lifetime.
 * The provider still owns the following transaction and optimistic concurrency checks. */
export interface RetainedActionAuthority {
  (): Promise<void>;
  /** Recheck original authority and registrations after a downstream action's final await. No handler lifetime is retained. */
  readonly assertCurrent: () => void;
  /** Cooperative cancellation signal wired to permission revocations when the authority runs in background (`C-09`). */
  readonly signal?: AbortSignal;
  /** Release any revocation listener attached by this retained authority when the background job ends (`C-09`). */
  readonly dispose?: () => void;
  /**
   * Background authority only: the same caller's authority over other actions the accepted work calls, once its handler has answered. The entry that
   * accepted the work is asked about each of them, this authority must still stand, and nothing in it says the person has just pressed anything.
   */
  readonly forTargets?: (references: readonly ActionReference[], options?: { readonly permissions?: readonly string[]; readonly audience?: "workflow" }) => RetainedActionAuthority;
}

export interface ServiceSelection {
  readonly account: string;
  readonly label: string;
  readonly delivery?: {
    readonly method: string;
    readonly url: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly content: string | { name: string; bytes: number; content_type: string; sha256: string; metadata?: Record<string, unknown> };
  };
}

export interface ActionInputAuthority {
  assertCurrent(): void;
  /** What the caller is given of the answer, asked once, right before it is handed over: the answer itself, or with things it may not see left out. */
  deliver?(result: unknown): unknown;
  /** Which of these the handler leaves out of what it reads by itself (`ActionExecutionContext.kept_from_ai`). */
  kept?(subjects: readonly import("./action-presentation.js").ActionSubject[]): readonly import("./action-presentation.js").ActionSubject[];
  readonly selection?: ServiceSelection;
  open?(caller: ActionExecutionContext): ActionAccountClient;
  /** A sent operation can lose its reply at any point, including during the last authority check. */
  rethrow?(error: unknown): never;
  dispose?(): void;
}

export interface ActionAccountClient {
  request(path: string, init?: Pick<import("./plugin-connections.js").PluginConnectionRequest, "method" | "headers" | "body">): Promise<import("./plugin-connections.js").PluginConnectionResponse & {
    hasNext: boolean; nextCursor?: string; header?: string;
  }>;
  readonly cursor: { read(): string | null; next(value: string): string };
}

export interface ActionExecutionContext extends ActionCallContext, ActionPersonEntry {
  readonly account?: ActionAccountClient;
  /**
   * There when what this handler answers goes to a model: asks which of these objects the person keeps from AI in this project, as of now.
   * The platform takes them out of the answer; a handler that reads its store by itself and hands text on (to a model of its own, into a
   * summary) asks right before it does, and leaves them out. Undefined for the person's own call, which reads everything.
   */
  readonly kept_from_ai?: (subjects: readonly import("./action-presentation.js").ActionSubject[]) => readonly import("./action-presentation.js").ActionSubject[];
  /** Cooperative work stops on caller cancellation, provider disposal or the declared timeout. Never a caller credential. */
  readonly execution_signal?: AbortSignal;
  /** Kernel-issued, once while this handler is active; only a synchronous owner reader. */
  readonly provideSubjectState?: (current: () => import("./action-presentation.js").ActionSubjectCurrentState) => void;
  readonly beforeEffect: () => Promise<void>;
  /** The action this handler runs, with the provider the dispatcher resolved: a plugin finds "its own action" here rather than naming itself (PG-030). */
  readonly current_action?: ExactActionReference;
  /** Set by the dispatcher when this handler was invoked from another running action handler; never accepted from business input. */
  readonly parent_action?: ExactActionReference;
  /** Capture existing registrations while this handler is active. A background owner must recheck the returned guard before each new action; this grants no new permissions and does not extend beforeEffect.
   * `audience: "workflow"` admits each target as the workflow audience sees it instead of this caller's own audience, for the Host when it calls
   * the targets under that audience on this caller's behalf (the plugin action directory, S-43). Every other check is the same, and the guard still grants nothing.
   * A plugin calling as itself retains each target as its own new call to it, decided by the Host's permission service as its direct call is (batch 113 P 0a). */
  readonly retainAuthority?: (references: readonly ActionReference[], options?: { readonly audience?: "workflow" }) => RetainedActionAuthority;
  /** Capture this command's registration and original authority while active, for explicitly accepted background work.
   * Additional permissions must already belong to this caller and remain revocable. Entry-owned transport may detach;
   * absent a separate authority, the original cancellation boundary remains. */
  readonly retainBackgroundAuthority?: (additionalPermissions?: readonly string[]) => RetainedActionAuthority;
}

/** Guidance for an authorized agent tool and the original input fields its owner asks the person to review. */
export interface AgentActionScenario {
  readonly id: string;
  /** Stable heading of the authored instructions. The person's localized action and review titles are separate. */
  readonly title: string;
  readonly instructions: string;
  readonly review?: {
    readonly kind: string;
    readonly title: string;
    readonly title_text?: TextRef;
    readonly fields: readonly { readonly field: string; readonly label: string; readonly label_text?: TextRef }[];
  };
}

export const ACCOUNT_READ_AUDIENCES = ["user", "agent", "workflow", "mcp"] as const;
/** The platform's query for the accounts the person has connected to one service, as an action's `account` names it. */
export const CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID = "connectors.accounts.list";
export const SERVICE_SEND_FAILURES = ["reauth_required", "scope_required", "forbidden", "not_found", "rate_limited", "invalid"] as const;

export interface ActionAccount {
  readonly service_id: string;
  readonly methods: readonly ("token" | "oauth")[];
  readonly scopes?: readonly string[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly response?: "text" | "empty" | { readonly material: string };
  readonly response_header?: string;
  readonly cursor?: { readonly link: string } | { readonly header: string };
  /** Each path field is a required input encoded as one segment. Only named parameters may vary. */
  readonly post?: { readonly path: string; readonly origin?: string; readonly parameters: readonly string[] } & (
    { readonly graphql: string; readonly fixed?: never } |
    { readonly fixed: Readonly<Record<string, unknown>>; readonly graphql?: never;
      /** A separate continuation endpoint accepts only the bound cursor. */
      readonly cursor_path?: string;
      /** Position of the decoded cursor in the JSON body, e.g. "pagination.starting_after". */
      readonly cursor_parameter?: string;
      /** Carry the JSON arguments in a protocol header instead of the request body. */
      readonly json_header?: string }
  );
  /** Each placeholder fills one path segment or query value. These fields are omitted from the body. */
  readonly send?: {
    readonly method: "POST" | "PUT" | "PATCH";
    readonly path: string;
    readonly origin?: string;
    readonly encoding?: "rfc5322";
    /**
     * Text fields the service reads as markup, and the characters it takes for marks. The Host puts `prefix` before each of them when it sends,
     * so the text arrives as the person wrote and reviewed it. `before_word` are marks the service also reads in front of a word the way the
     * person means them (a hashtag): they are escaped only when no letter or digit follows.
     */
    readonly escape?: { readonly field: string; readonly prefix: string; readonly characters: string; readonly before_word?: string };
    /** One fixed mutation. The other fields go out as its variables, so the person reads fields and never the document. */
    readonly graphql?: string;
    readonly upload?: {
      readonly field: string;
      readonly content_type: string;
      /** Reviewed non-file fields travel as JSON in a header or before the file in a multipart form. */
      readonly json_header?: string;
      /** A named form part, or a multipart/related JSON part carrying the selected file name. */
      readonly metadata_part?: string | { readonly filename: string };
    };
    /** Provider codes that guarantee no delivery, mapped to the refusal the caller can act on. */
    readonly definite_failures?: Readonly<Record<string, typeof SERVICE_SEND_FAILURES[number]>>;
  };
}

export interface ActionMetadata {
  /** The activation owner is known before code is loaded. */
  readonly owner_only?: true;
  readonly account?: ActionAccount;
  /**
   * Topics the host invalidates after a command succeeds. Omitted defaults to ["self"].
   * An explicit [] suppresses refresh and replaces view_changed: false. Queries do not invalidate on success.
   */
  readonly invalidates?: readonly InvalidateTopic[];
  readonly agent_scenario?: AgentActionScenario;
  readonly title: string;
  /** Localized display title (single-line, no arguments/plurals, max 80 chars). Falls back to `title` when omitted. */
  readonly title_text?: TextRef;
  /** Stable action semantics for callers, including models. UI translations must only change the display fields. */
  readonly description: string;
  /** Localized display description (single-line, no arguments/plurals, max 400 chars). Falls back to `description` when omitted. */
  readonly description_text?: TextRef;
  /** The word on the button that does it, on the platform's card for a send (`host.sendCard`), when “send” is not what it does: “Merge”. */
  readonly press_text?: TextRef;
  /** Stable name inside this provider. Consumers resolve it within one plugin, then invoke the exact public reference. */
  readonly local_id?: string;
  readonly kind: "query" | "judgment" | "operation" | "navigation";
  readonly scope: "home" | "project";
  /**
   * What calling it does to the world, written on every definition (113 W1-d): it reads, writes this Home's own data, starts a process,
   * sends something out of the Home, or deletes what cannot be got back (`isIrreversible`). Nothing is inferred from the id. An
   * irreversible action is never offered to plugins. `external` below is a separate mark for display and cost, not this class.
   */
  readonly effect: EffectClass;
  /** A read that looks things up by the words or conditions its caller gives, rather than returning one thing or a whole list already known. */
  readonly finds?: true;
  /** The provider declares that this action sends content outside the Home. */
  readonly external?: true;
  /**
   * Its input is a draft the person has not sent yet (a composer's text, an answer being written). The work records keep that the draft was
   * saved, never its words: unsent drafts are not collected (observation-collection design §6, OCL-11).
   */
  readonly draft?: true;
  /**
   * What the person asks, answers and is told here may be for them alone. Called by them, the work records keep that it was called and when, never what
   * with or what came back, and the same of every call made inside it: others may read the records (S-observation-records ⑮). For the platform's own actions: a plugin's Manifest with it is refused.
   */
  readonly person_only?: true;
  /** `false` keeps an agent-facing action away from generated plugins even when it is reversible. */
  readonly plugin?: false;
  /**
   * `personal`: what it reads or writes is the person's own, kept in the personal space and in no project (their Assistant's rules and timed
   * rounds, their judgment rules, their plugin drafts). Under Decision 88 D4 (user 2026-12-08, evaluated by the single authoritative UPS policy
   * in `horizontal/permissions`), the person and all AI callers (assistant, workflow, external MCP) are exempt even when the personal space has
   * not ticked the caller's project; only plugin callers are gated (a plugin enabled in the personal space follows that space's default; a plugin
   * of any other space is refused, ticked under the personal space's switch or not; `C-11`, `C-09`).
   * `home`: what it reads or writes is the person's, Home-wide and in no space (their connected accounts and connection settings, web search
   * with their accounts, the Shelf, where things sit across spaces, the Assistant's delegations, where a capability is used). A plugin calling
   * as itself is asked in the Home scope, the same mechanism: a plugin enabled in the Home follows its default; a plugin of a project is not
   * enabled there and is refused (`C-09`). The person, an Agent, a workflow and an MCP client are not gated by this field (Decision 88 D4).
   */
  readonly space?: "personal" | "home";
  /** Provider owns transaction/conflict safety across awaits; Host still tracks lifetime. Default is serial. */
  readonly scheduling?: "concurrent";
  /** `session`: an external AI tool (a Runtime reached through MCP) may call it only from a stable Session, which becomes the author of what it records;
   * dispatch refuses a call whose context says the Session is missing (`runtime_session_missing`), nested or not. Only that entry is asked: for the
   * Assistant and the built-in Agents the Host records the author itself (`audit_actor_id`), and on a page the author is the person (decided 2026-10-10). */
  readonly authorship?: "session";
  /** Declarative limits shared by every entry; cancellation uses signal + beforeEffect. */
  readonly execution?: ActionExecutionPolicy;
  readonly audiences: readonly ActionAudience[];
  readonly permissions: readonly string[];
  /**
   * Permissions every other plugin behind a call of this action must declare in its Manifest and hold, like a service held only by agreement
   * (never bypassed by `scope_default`), e.g. actions exposing content pulled from the person's connected external private accounts (`U-01`).
   * What the person starts in the Host's own surface stays theirs where a plugin only hands it on.
   */
  readonly explicit_plugin_permissions?: readonly string[];
  /**
   * The person's own content an answer tells of, by the permission that content is read by, where the action is not read by it itself: the title of a
   * conversation, the text of a file as a change left it, a letter in a connected account. Nobody has to hold it to call this; a call that goes without
   * it (`reads_without`) is refused.
   */
  readonly tells_of?: readonly string[];
  readonly subject_kinds: readonly string[];
  /** Manifest work-event source: event kinds this source contributes to Home's Recent list. No declaration means no Recent events. */
  readonly recent_event_kinds?: readonly string[];
  /** This project command can execute only with the platform's proof for one original person decision. */
  readonly requires_trusted_decision?: true;
  /** Same-provider query that projects the exact request and prepares its option inputs. */
  readonly trusted_decision_request?: Pick<ActionReference, "capability_id">;
  /**
   * The one outbound call this protected decision approves: the dot paths in this command's input to the action it calls and the input it sends.
   * The person decides on the platform's own card alone (`UiRenderHost.sendCard`), which shows that call word for word. The Host lets that call,
   * with exactly that input and once, use the person's account as an approved send, after the command's first write has saved the decision; nothing
   * else the command calls gets that. Only with `requires_trusted_decision` (S-irreversible-callers, S-plugin-send-card).
   */
  readonly trusted_send?: { readonly action: string; readonly input: string };
  /**
   * This protected decision lets a piece of the plugin's work run with nobody there: the dot paths in this command's input to its id, its name, the
   * version of it the person agrees to, and what it uses (`UnattendedUse[]`). The person decides on the platform's own card alone
   * (`UiRenderHost.grantCard`), which lists each action as its owner declares it. Once the command succeeded the Host records the grant
   * (`capability.runsByItself`), and the plugin runs the work through `services.unattended`. Only with `requires_trusted_decision`
   * (S-unattended-work).
   */
  readonly trusted_grant?: { readonly id: string; readonly title: string; readonly version: string; readonly uses: string };
  /** Exact row and version check for a command whose project writer is a sandbox process. */
  readonly trusted_decision_row?: import("../services/project-approvals.js").TrustedReviewRow;
  readonly input_schema: ActionSchema;
  readonly output_schema?: ActionSchema;
  /** Plain-language result and original-object link, declared by the provider for all consumers. */
  readonly result_view?: ActionResultView;
  /** Semantic contracts supplement JSON shape for references and workflow matching. */
  readonly input_type?: string;
  readonly output_type?: string;
  readonly workflow_content?: WorkflowContentStation;
  /** A system search source: the object kinds it lists and the Workbench surface each opens in (specs/archive/system-search §5.1). */
  readonly search_source?: SearchSourceDeclaration;
  /** A side panel file source: the file kinds it lists (or previews) and where each opens (specs/archive/side-panel §3.3). */
  readonly file_source?: FileSourceDeclaration;
  /** A source in the unified input's `+` menu: what it is called, the kinds it picks and which composers list it (specs/unified-input-voice/implementation-plan.md §3.3). */
  readonly composer_source?: ComposerSourceDeclaration;
  /** Common owner protocol for reading a discussion and committing its fixed reply destination. */
  readonly thread_source?: { readonly role: "context" | "reply"; readonly subject_kind: string };
  /**
   * The part this action plays in a relation placement keeps for the person (PG-032): it lists what an object is attached to, attaches,
   * releases, lists what can be attached to, or makes a target and attaches to it. Placement finds the relation's actions by this, never by
   * name; a background task's 「为哪个事件办」 (`serves`) is one such relation, written by `defineTaskServesAction`.
   */
  readonly placement_relation?: PlacementRelationDeclaration;
  /** Optional rule choices owned by this subject-offer query; each target is declared in the same registration, in the same scope, and handles the option's subject kinds. */
  readonly subject_offer_choices?: readonly SubjectOfferChoice[];
  /** Finite choices of a fragment-offer query (specs/archive/contextual-interaction §5.1); each target is declared in the same registration and scope. */
  readonly fragment_offer_choices?: readonly FragmentOfferChoice[];
  /** This command creates an Item: the workbench derives a destination for what is in hand and a “✦ 一句话新建” from it (context-program §3.3). */
  readonly intake?: ActionIntake;
  /** This command puts material into an existing Item of the provider's own kind, at a position in it (context-program §3.4). */
  readonly attach?: ActionAttach;
  /** On a judgment whose rule was written for one declared use (`JudgmentUse`): it serves that use and no other. */
  readonly result_use?: JudgmentUseReference;
  /** Mandatory nested calls use the same caller's authority; this never grants access. */
  readonly required_actions?: readonly ActionReference[];
  /** Mandatory nested typed-role calls satisfied together by one available provider; never grants access. */
  readonly required_roles?: readonly { readonly input_type: string; readonly output_type: string }[];
  /**
   * Where a command's input names the target object and its optimistic-concurrency revision: dot paths to its id and expected
   * revision, e.g. `{ id: "item_id", expected_revision: "expected_cursor" }`. Written, it is an object, and its paths must be
   * in this action's `input_schema` (checked at registration). Undeclared, `actionInputRevision` falls back to `{ id, expected_revision }`
   * or `{ id, expected_version }`.
   */
  readonly input_subject?: { readonly id: string; readonly expected_revision?: string };
  /**
   * Where a command's output names the object it created or changed: dot paths to its id and new revision, e.g.
   * `{ id: "document.id", revision: "document.version" }`. An action involving several kinds may name the one it changes with `kind` from `subject_kinds`. Both paths must be
   * in this action's `output_schema` (checked at registration). Callers that keep relations to results (the Assistant's work) use it;
   * undeclared, `actionResultSubject` reads the result by the rule written in its comment. `false`: what it answers with, and an `id` it is
   * given, are of something else than its subject kind (a draft from a material, a conversation about an idea), so no caller keeps a relation
   * or offers to open it. With an `input_subject` beside it, the command is still about that
   * object and only its answer is none to keep: a delete leaves nothing to open. A command that changes several objects at once says `false` as
   * well and names each where it writes (`services.ui.invalidate`, `subjects`).
   *
   * `state` is the path to where the object stands now, in the owner's own word for it (`done`, `closed`): whatever waits for the object is told it
   * (`ObjectChange`). A word, never a sentence or anything the person wrote. `made`: the object is there only since this call, new or put back after it
   * was deleted; an `intake` of this kind says so already. Where the same request asked again answers with what it made before, `unless` is the path to
   * the yes-or-no in the output that says so, also beside an `intake`.
   */
  readonly result_subject?: { readonly kind?: string; readonly id: string; readonly revision?: string; readonly state?: string; readonly made?: true | { readonly unless: string } } | false;
  /**
   * A command that deletes the very object it is asked to: the one its `input_subject` names, or `id` in its input. Whatever waits for that
   * object (`services.due.watch`) is told that it is gone. One that deletes something of the object, such as a comment on it, leaves this out.
   */
  readonly removes_subject?: true;
  /**
   * A command that deletes something of the person's and gives it back by its own `undo` for some days (decision 143). An AI in a conversation does it
   * without asking, as any change that can be taken back; to everyone else it is a deletion like one for good (`takesAway`), since nothing they do is
   * offered to be undone. What was deleted, by anyone, stands in 「最近删除」 by the `title` its output gives until it is put back or its days are over;
   * a command that deletes by one of its answers alone (switching a role off, or removing it) gives a `title` only where it did.
   */
  readonly deletes?: true;
  /**
   * It answers out of what other plugins of the project keep, read as its caller through their own reading actions (a search, a chart drawn from a
   * table). Work with nobody there (`services.unattended`) sees only the actions of its grant and is refused a listing inside such an action. With
   * this, the platform's card says that the work reads what the person can see in the project; once they agreed, this action may read it while it is
   * called, and nothing more than read (S-unattended-work). A plugin's action reaches others only with `actions:delegate`.
   */
  readonly reads_project?: true;
  /**
   * On a query that answers with a list of things: `list` is the dot path to that list in this query's output, `id` and `title` the dot paths
   * inside one item to what tells it from every other (a text or a number) and to its name, which may be empty, e.g.
   * `{ list: "items", id: "id", title: "title" }`. The id stays the same for the same thing in every answer. A caller that handles each thing once (a workflow that does its steps for each) goes by it; without
   * this declaration it cannot tell what was already done. Several paths in `id` tell a thing apart only together (a kind and an id, a channel and a time).
   * An answer that says `more: true` and has no way to ask for the rest is taken for a list that was cut, not for a whole one. `next` is the input that takes the answer's `next_cursor`, where that is not `cursor`.
   * `words` is the input that holds what is looked for, where the query is a search: a conversation then says what was searched and how much was found.
   */
  readonly result_items?: { readonly list: string; readonly id: string | readonly string[]; readonly title?: string; readonly next?: string; readonly words?: string };
  /**
   * A command that starts background work (a research run, a generation job): how a caller follows it to its end.
   * `id` is the dot path to the job id in this command's output; the `status` query, declared in the same registration and scope,
   * takes it in its `input` field and reports the state at the dot path `state` (all three paths are checked against the schemas); `done` and `failed` list the final states.
   * The Assistant uses it to watch a job it started and tell the person when it ends (the convention for long work).
   */
  readonly background_job?: {
    readonly status: { readonly capability_id: string };
    readonly id: string;
    readonly input: string;
    readonly state: string;
    readonly done: readonly string[];
    readonly failed: readonly string[];
    /** Milliseconds from the start of follow-up. Omit to wait until the job resolves or the person stops following it. */
    readonly deadline_ms?: number;
  };
  /**
   * On a background job's status query: how its answer reads to a person, for a task board that shows the job (dot paths into this query's own
   * output, checked against its schema). `title` is the job's own name, shown instead of the action's; `waiting` lists the states in which it
   * waits on the person; `steps` leads to its parts, a list of `BackgroundJobStep`; `open` is where the person opens it, the owner's Workbench
   * surface and the id there. The board asks for them when it is looked at and keeps nothing.
   */
  readonly job_report?: {
    readonly state: string;
    readonly title?: string;
    readonly waiting?: readonly string[];
    readonly steps?: string;
    readonly open?: { readonly surface: string; readonly id: string };
  };
  /**
   * How this change is taken back: another command declared in the same registration and scope, with its input read from this command's
   * output (a path such as "spark.id"; a one-item array wraps the value in an array, e.g. ["spark.id"]). A change that
   * declares it may run without a confirmation when the person asked for exactly this effect (they can set it back to
   * confirm each time), and the work then offers “撤销”. Never on an irreversible change.
   */
  readonly undo?: {
    readonly capability_id: string;
    readonly input: Readonly<Record<string, string | readonly [string]>>;
  };
  /**
   * On an ordinary change without `undo`: nothing of the person's is changed or lost by it, so there is nothing to take back (decision 143). It looks
   * something up or works something out and keeps the answer, brings in what a source already has, marks something as seen, or stops work that can
   * be started again. It runs without asking like a change that can be undone. One that changes or removes what the person made declares `undo`.
   */
  readonly nothing_to_undo?: true;
  /**
   * This command sends to one repository, and an input it requires says which: the linked folder it pushes from (`folder`, a workspace id; the platform reads
   * the address itself), or the owner and name on `host`. What the person lets an AI do for good on its card, or tells it not to, is then for that one
   * repository, from that account where it goes out from one, and any other is asked about (decision 143 ⑤). They can also be asked ahead, as they
   * set work for a time nobody is there. Without it the answer is for the account.
   */
  readonly to_repository?: { readonly folder: string } | { readonly host: string; readonly owner: string; readonly name: string };
  /**
   * How a person sees what this change did, wherever it is listed (「查看改动」): a query declared in the same registration and scope that answers
   * `ActionChangeText`, its input read from this command's output as `undo`'s is. `places` is where the output says how many places it changed.
   * An output that names nothing to read has no change to show.
   */
  readonly change_view?: {
    readonly capability_id: string;
    readonly input: Readonly<Record<string, string>>;
    readonly places?: string;
  };
}

/** One part of a background job as its owner reports it (`job_report.steps`), in the words a person reads. */
export interface BackgroundJobStep {
  readonly id: string;
  readonly title: string;
  /** `waiting`: only the person can move it on. `checking`: its outcome is not known and it is not done again by itself. */
  readonly state: "queued" | "running" | "waiting" | "checking" | "held" | "failed" | "skipped" | "done";
}

/**
 * Stable, transport-neutral action identity with its metadata. The optional type member is compile-time only; JSON transports
 * use the public descriptor fields.
 */
export interface ActionDefinition<Input = unknown, Output = unknown> extends Omit<HostCapabilityDescriptor, "observation_source"> {
  readonly __types__?: { input: Input; output: Output };
  /** An action is a query or a command; following a live round is a query declared `scheduling: "concurrent"`. */
  readonly operation: "query" | "command";
  readonly provider_id?: string;
  readonly action: ActionMetadata;
}

export interface ActionProvider {
  /** A Host registration kept only to refuse calls by reference. It contributes no offers to the directory. */
  readonly call_refusal?: Extract<ActionAvailability, { available: false }>;
  /** On the accepting action's directory entry, the content types this provider accepts there: a system provider's own, or a plugin's from its Manifest. */
  readonly adopts?: readonly import("./blueprints.js").AdoptsDeclaration[];
  readonly provider_id: string;
  readonly title: string;
  /** Display-only one-line summary from the provider/plugin manifest, used for assistant discovery and same-name disambiguation. */
  readonly summary?: string;
  /**
   * Localized provider display name bound to its trusted owner: a plugin's Manifest `name_text` (bound to the plugin by the
   * Plugin Runtime), or a platform text key bound to the workbench owner for `kind: "system"` providers. Falls back to `title`.
   */
  readonly title_text?: OwnedTextRef;
  /** Display-only names for a self-contained document, requested explicitly by the document producer from the delegated directory. */
  readonly title_locales?: Readonly<Record<string, string>>;
  /**
   * Localized arguments whose own `OwnedTextRef` values are resolved in the active language and supplied to `title_text`
   * when shown (for example, `{ plugin }` on a per-plugin system provider such as `sdk.artifacts.<install>`).
   */
  readonly title_args?: Readonly<Record<string, OwnedTextRef>>;
  /**
   * Set only by the Plugin Runtime's registration, from the Manifest (`pluginTextOwner`): the first segment of the plugin's keys, so whoever reads
   * its answers (a page, the Host, another plugin) binds their words to it without its Manifest (batch 113 W1-c2).
   */
  readonly text_prefix?: string;
  /** The picture a plugin goes by in the shell (`PLUGIN_ICON_NAMES`), set only by the Plugin Runtime's registration from the Manifest; none where it ships its own drawing. */
  readonly icon?: string;
  readonly kind: "system" | "plugin" | "mcp";
  /** A project activation cannot accidentally service another project's calls. */
  readonly project_id?: string;
  readonly plugin_id?: string;
  /**
   * Set only by the Plugin Runtime's registration: the installation whose grants this provider's availability reads. A plugin
   * that ships with the Host registers under its `plugin_id` (its Host-assembled providers share that id), every other plugin
   * under its installation id, so `provider_id` alone does not say which installation a registration belongs to.
   */
  readonly plugin_install_id?: string;
}

export type ActionAvailability = { readonly available: true } | {
  readonly available: false;
  readonly code: string;
  readonly reason: string;
  /** The owner's classification of this refusal; the Kernel and SDK preserve it when raising the failure. */
  readonly kind?: ActionErrorKind;
  /**
   * The words for the person, as a key of the owner's (or a shared refusal word, `isSharedRefusalTextKey`) and its arguments; `reason` is then only for logs. A
   * page shows `text_key` through `t()` when there is one, and the Kernel carries both onto the `ActionError` it raises from this refusal.
   */
  readonly text_key?: string;
  readonly text_args?: TextArgs;
};

/** C-08: what cannot be taken back once it happened, a send out of the Home or a real deletion. Only these two ask by default. */
export const isIrreversible = (effect: EffectClass): boolean => effect === "external_send" || effect === "destructive";
/** An undo that changes something here and nothing else: it sends nothing out, deletes nothing for good and runs no program. */
export const undoesHere = (view: { readonly action: { readonly effect?: unknown } }): boolean =>
  view.action.effect === "read" || view.action.effect === "local_write";
/** What only the person, or an AI in a conversation of theirs, does without having been let: sending out, and deleting even where it can be got back. */
export const takesAway = (action: Pick<ActionMetadata, "effect" | "deletes">): boolean => isIrreversible(action.effect) || action.deletes === true;
/**
 * Whether an action is offered to a caller of this audience. Generated plugins reach every action already offered to
 * agents unless it cannot be undone or opts out. Being offered is not being allowed: whether a plugin may call one is the Host's one
 * permission service's answer, asked when the call is admitted and again before each effect.
 */
export function actionReachesAudience(action: Pick<ActionMetadata, "effect" | "deletes" | "plugin" | "audiences">, audience: ActionAudience): boolean {
  if (action.audiences.includes(audience)) return audience !== "plugin" || !takesAway(action);
  return audience === "plugin" && action.audiences.includes("agent") && action.plugin !== false && !takesAway(action);
}


/** Whether an action reads by, or tells of, something its caller goes without (`reads_without`). */
export function readsWithout(caller: Pick<ActionCallContext, "reads_without">, { permissions, explicit_plugin_permissions = [], tells_of = [] }: Pick<ActionMetadata, "permissions" | "explicit_plugin_permissions" | "tells_of">): boolean {
  return caller.reads_without?.some(permission => [permissions, explicit_plugin_permissions, tells_of].some(named => named.includes(permission))) === true;
}

/** Whether a plugin is behind a call. How the person's matters bear on each other is not told to one here (S-plugin-context). */
export const pluginBehind = (caller: ActionCallContext): boolean => caller.principal?.kind === "plugin" || !!caller.host_plugin || caller.delegated_by !== undefined || !!caller.enclosing_plugins?.length || !!caller.answers_plugins?.length;

export interface ActionView extends ActionReference {
  readonly operation: "query" | "command";
  readonly action: ActionMetadata;
  readonly provider: ActionProvider;
  readonly availability: ActionAvailability;
}

/** This concerns the result's wording only. Access still depends on the caller's permissions. */
export function modelReadsAction(caller: Pick<ActionCallContext, "audience">): boolean {
  return caller.audience === "agent" || caller.audience === "mcp";
}

/** Whether what this call answers reaches a model, however many plugins it has passed through: what a person keeps from AI is kept from it. */
export function answersModel(caller: Pick<ActionCallContext, "audience" | "for_model">): boolean {
  return caller.for_model === true || modelReadsAction(caller);
}

/**
 * The plugins behind a call, whoever's it is: the one it is made as or for, the one whose action directory handed it on, the one whose page set it
 * off (`page`, which only the Host can tell) and those whose running actions it is made inside. Everything that asks who may have what a call reaches
 * asks these. Whom its answer goes to besides is `answers_plugins`.
 */
export function pluginsBehind(caller: Pick<ActionCallContext, "principal" | "host_plugin" | "delegated_by" | "enclosing_plugins">, page?: string): readonly string[] {
  const named = [caller.principal?.kind === "plugin" ? caller.principal.plugin_uuid : undefined, caller.host_plugin?.plugin_id, caller.delegated_by, page, ...(caller.enclosing_plugins ?? [])];
  return [...new Set(named.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/** Query results carrying an optional action's availability keep the same decision for both audiences. */
export function actionAvailabilityReason(caller: Pick<ActionCallContext, "audience">, availability: ActionAvailability): string | null {
  if (availability.available) return null;
  return modelReadsAction(caller) ? availability.code : availability.reason;
}

/** Pass a service check into an action directory without changing the service response.
 * The provider opts in for its platform checks. Other providers may have their own authored explanations. */
export function actionAvailabilityForCaller(caller: Pick<ActionCallContext, "audience">, availability: ActionAvailability, provider?: ActionProvider): ActionAvailability {
  if (availability.available || !modelReadsAction(caller)) return availability;
  return { ...availability, reason: provider ? actionReasonForModel(provider, availability) : availability.code };
}

/** A platform refusal can concern a plugin. Keep its diagnostic for the person and its code for the model. */
export function platformActionUnavailable(code: keyof typeof ACTION_ERROR_KINDS, reason: string) {
  return { available: false, code, reason, text_key: ACTION_ERROR_TEXT_KEYS[ACTION_ERROR_KINDS[code]] } as const;
}

/** Stable reason for a model-facing action directory or refusal. With a text key the diagnostic is for logs only.
 * An outside provider's own explanation remains its data when there is no separate display contract. */
export function actionReasonForModel(provider: ActionProvider, blocked: Extract<ActionAvailability, { available: false }>): string {
  // The host checks the actor before a plugin gets control. Its owner refusal is never author text.
  return provider.kind === "system" || blocked.code === "actions.owner_mismatch" || blocked.text_key ? blocked.code : blocked.reason;
}

/** A judgment inside a query response follows directory naming. The Host already resolves display words on the user path. */
export function judgmentViewForCaller(caller: Pick<ActionCallContext, "audience">, view: ActionView): ActionView {
  if (!modelReadsAction(caller)) return view;
  const { provider } = view;
  return { ...view, provider: provider.kind === "system" ? { ...provider, title: provider.provider_id } : provider,
    availability: actionAvailabilityForCaller(caller, view.availability, provider) };
}

export interface ActionHandlerBinding {
  readonly capability_id: string;
  /** Trusted provider promises that this handler completes without yielding. */
  readonly execution?: "sync";
  /**
   * Host-only: the class the kernel gives this action's own `action.call` record, when its provider is `system`. A replay runs its
   * model calls under `withObservationSource("trial")`, but the call's exit happens after the handler, so the class has to be carried
   * by the registration; a plugin provider's value is ignored.
   */
  readonly observation_source?: "trial";
  handle(context: ActionExecutionContext, input: unknown): unknown | Promise<unknown>;
  availability?(context: ActionCallContext): ActionAvailability;
  /**
   * All `availability` asks is whether the caller is the activation's owner and whether these actions are available, in order: the Host
   * may answer that itself, without asking the plugin's process.
   */
  readonly availability_asks?: readonly ActionReference[];
}

/**
 * Which rule of its contract an action's input broke, as the person reads it (batch 113 B-14): the action service names the first field
 * that does not fit with the shared key `common.input-mismatch.<rule>` (`inputMismatchTextKey`) and the arguments `field` (the field's
 * path in the input, ` › ` between levels) and, for a rule with a bound, `limit`. Only the schema's own names and bounds, never a value.
 */
export const ACTION_INPUT_MISMATCHES = [
  "required", "type", "too_long", "too_short", "too_many", "too_few", "at_most", "at_least", "below", "above", "not_allowed", "format", "other",
] as const;
export type ActionInputMismatch = (typeof ACTION_INPUT_MISMATCHES)[number];
const INPUT_MISMATCH_KEYS = {
  required: "common.input-mismatch.required",
  type: "common.input-mismatch.type",
  too_long: "common.input-mismatch.too_long",
  too_short: "common.input-mismatch.too_short",
  too_many: "common.input-mismatch.too_many",
  too_few: "common.input-mismatch.too_few",
  at_most: "common.input-mismatch.at_most",
  at_least: "common.input-mismatch.at_least",
  below: "common.input-mismatch.below",
  above: "common.input-mismatch.above",
  not_allowed: "common.input-mismatch.not_allowed",
  format: "common.input-mismatch.format",
  other: "common.input-mismatch.other",
} as const;

export const inputMismatchTextKey = (rule: ActionInputMismatch): string => INPUT_MISMATCH_KEYS[rule];

/** These callers must report loss of authority before cancellation, even when both happened. */
export function assertAuthorityThenCheckAbort(caller: Pick<ActionCallContext, "assert_authority_current" | "signal">): void {
  requireSynchronous(caller.assert_authority_current?.());
  caller.signal?.throwIfAborted();
}

export function invalidActionInput(message: string): ActionError {
  return new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
}

/**
 * The shared words any owner, a plugin included, may name for a refusal by `text_key` (batch 113): one sentence per kind of failure
 * (`common.error.<kind>`), the judgment-mismatch words and the input-mismatch words. Every other key belongs to its owner; the Host reads a
 * plugin's refusal words only from this list or from the plugin's own text prefix, so a plugin cannot make the Host say the Host's or
 * another owner's sentences.
 */
export const SERVICE_REFUSAL_KEYS = {
  account_required: "common.service.account-required", account_choice: "common.service.account-choice",
  account_unavailable: "common.service.account-unavailable", reauth_required: "common.service.reauth-required",
  method_unsupported: "common.service.method-unsupported", scope_required: "common.service.scope-required",
  review_required: "common.service.review-required",
  forbidden: "common.service.forbidden", not_found: "common.service.not-found", rate_limited: "common.service.rate-limited",
  upstream: "common.service.upstream", invalid: "common.service.invalid", unknown: "common.service.unknown",
} as const;

export function serviceOutcomeUnknown(): ActionError {
  return new ActionError("actions.outcome_unknown", "Delivery could not be confirmed", { text_key: SERVICE_REFUSAL_KEYS.unknown });
}

export const SHARED_REFUSAL_TEXT_KEYS: ReadonlySet<string> = /* @__PURE__ */ (() => new Set([
  ...Object.values(SERVICE_REFUSAL_KEYS),
  ...Object.values(ACTION_ERROR_TEXT_KEYS),
  ...JUDGMENT_MISMATCHES.map(code => judgmentMismatchTextKey({ code })),
  ...ACTION_INPUT_MISMATCHES.map(inputMismatchTextKey),
  // A plugin refusing a structured answer cut short at the model's output limit says so in the platform's words, not as a bad format (104-1b).
  "common.error.model-output-truncated",
  // A plugin's call that needs a text model and has none says so in the platform's words, with `actions.model_required` (104-2).
  "common.error.model-required",
  // A plugin route asked for another project than the plugin's own (the SDK's `projectRouteFields`).
  "common.error.project-mismatch",
  // An action over the local owner's own data, called by anyone else (`owner_only`, the SDK's `bindOwnerPluginAction`), and such an
  // action whose registration was gone by the time it saved: both said by the plugin's own code as by the Runtime.
  "common.error.owner-only",
  "common.error.save-unavailable",
  // Shared refusals thrown by `@molis-ai/molis-work-plugin-sdk` helpers (P1-31): plugins may emit them across ExtensionHost unchanged.
  "common.error.project-required",
  "common.error.attention-entry-missing",
  "common.error.incomplete-request",
  "common.error.request-busy",
  "common.error.request-too-large",
  "common.error.invalid-filename",
  "common.error.unsupported-upload-format",
  "common.error.empty-upload-data",
  "common.error.published-original-missing",
  "common.error.output-type-mismatch",
  "common.error.setting-unreadable",
  "common.error.setting-changed",
  "common.error.setting-undo-unavailable",
  "common.error.setting-undo-changed",
  "common.error.setting-person-only",
  "common.error.state-transition-invalid",
  "common.error.subject-reader-ambiguous",
  "common.error.subject-unavailable",
  "common.error.subject-mismatch",
  "common.error.subject-changed",
  "common.error.diff-incomplete",
  "common.error.diff-unreadable",
  "common.error.sync-read-only",
]))();
export const isSharedRefusalTextKey = (key: string): boolean => SHARED_REFUSAL_TEXT_KEYS.has(key.trim());

/**
 * Whether a key is the platform's own words: the workbench's (`workbench.*`), the shared vocabulary (`common.*`, which no plugin's
 * `text_prefix` may take) or a shared refusal. Such a key reads in the person's language without asking which plugin refused; a plugin may
 * name only the shared refusals among them (`pluginMayNameTextKey`).
 */
export function isPlatformTextKey(key: string): boolean {
  const trimmed = key.trim();
  return isSharedRefusalTextKey(trimmed) || trimmed.startsWith("workbench.") || trimmed.startsWith("common.");
}

/** Pass the text prefix of the plugin reporting the refusal. Without a known owner, only shared refusal keys qualify. */
export function pluginMayNameTextKey(key: string, textPrefix?: string): boolean {
  return isSharedRefusalTextKey(key) || (Boolean(textPrefix) && key.trim().startsWith(`${textPrefix}.`));
}

export interface ActionProviderRegistration {
  /** System actions offered only to a caller outside every project. Projects may register their own definition under the same identity. */
  readonly home_only?: true;
  readonly provider: ActionProvider;
  readonly definitions: readonly ActionDefinition[];
  readonly handlers: readonly ActionHandlerBinding[];
  /** Where this provider uses a judgment: declarations only. The provider's own actions keep the slots and ask the judgments. */
  readonly judgment_uses?: readonly JudgmentUse[];
  availability?(context: ActionCallContext): ActionAvailability;
}

/** Host lifecycle registers and disposes contributions; clients cannot register implementations. */
export interface ActionRegistryPort {
  registerProvider(registration: ActionProviderRegistration): () => void;
}

/** A Manifest declares every permission its actions use; installing the plugin grants them with the rest (install means grant). */
export function actionPermissionDeclarations(definitions: readonly ActionDefinition[], reason: string,
  declared: readonly { readonly permission: string }[] = [], reasonText?: TextRef): { permission: string; reason: string; reason_text?: TextRef }[] {
  const known = new Set(declared.map(item => item.permission));
  return [...new Set(definitions.flatMap(definition => definition.action.permissions))].filter(permission => !known.has(permission))
    .map(permission => ({ permission, reason, ...(reasonText === undefined ? {} : { reason_text: reasonText }) }));
}

export function isActionId(v: unknown): v is string { return isNonBlankText(v) && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(v); }
/**
 * A provider id is only ever matched exactly against the directory, and the platform makes ids that follow no one alphabet: an external
 * MCP server's is `system.connectors#mcp:<connection>` or `<plugin_id>#mcp:<server>`, with the server's own id in it. What is refused is
 * what no provider can be named: a blank id, a control character, or one longer than any the platform makes.
 */
const PROVIDER_ID_LIMIT = 512;
export function isActionProviderId(v: unknown): v is string { return isNonBlankText(v) && v.length <= PROVIDER_ID_LIMIT && !/\p{Cc}/u.test(v); }

/** Exact selections do not grant permission; the action service checks live authority, so a wider provider id reaches no new provider. */
export type ExactActionReference = ActionReference & { readonly provider_id: string };
export function parseExactActionReferences(value: unknown): ExactActionReference[] {
  if (!Array.isArray(value)) throw new ActionError("actions.reference_invalid", "An action selection must be an array", { text_key: "common.error.invalid" });
  const refs = value.map(item => {
    if (!isRecord(item) || !isActionId(item.capability_id) || !isActionProviderId(item.provider_id)) {
      throw new ActionError("actions.reference_invalid", "An action selection requires its exact identity and provider", { text_key: "common.error.invalid" });
    }
    return { capability_id: item.capability_id, provider_id: item.provider_id };
  });
  if (new Set(refs.map(ref => JSON.stringify(ref))).size !== refs.length) throw new ActionError("actions.reference_invalid", "Duplicate action selection", { text_key: "common.error.invalid" });
  return refs;
}
