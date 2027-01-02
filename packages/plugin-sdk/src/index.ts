export * from "./realtime-room.js";
export { passageDraft, type PassageDraft } from "./passage-draft.js";
export { rollbackPreservingError } from "./errors.js";
export { isAssetUuid, isPluginUuid, mintAssetUuid, mintPluginUuid } from "./declaration-problems.js";
export { fillPromptCommand, mergePromptCommands, promptCommandName, readPromptCommand } from "./prompt-commands.js";
/** The page runtime installs this helper; its shape is owned by the UI contract. */
declare global {
  var molisWorkRequest: import("@molis-ai/molis-work-contracts/platform/ui").UiRequest;
}

import { createHash } from "node:crypto";
export { createExecutionLifetime, createKeyedQueue, type KeyedQueue, readBoundedBody, untilAborted, type ExecutionLifetime, type ExecutionLifetimeOptions } from "./execution-lifetime.js";
export { createInFlightCoalescer, type InFlightCaller, type InFlightCoalescer } from "./execution-lifetime.js";
import { parsePluginManifest } from "./manifest.js";

export { assertJson, assertJsonSchema, assertJsonMatches, isJsonObject, type JsonSchemaFailure } from "./json-schema.js";
export { parsePluginManifest } from "./manifest.js";
export { regexPatternSafetyProblem } from "./oauth-pattern.js";
export { manifestAdvisories, type ManifestAdvisory } from "./manifest-advisories.js";
export { bindPresentationOverviewHandler, collectPages, collectPagesSync, compareTupleKeys, finishCursorPage, finishMappedPage, pageByKey, pageInOrder, pageOutputSchema, pageSize, pageWindow, PAGE_REQUEST_PROPERTIES, parseJsonTupleCursor, readPages, readPresentationOverview, workflowListCursor, workflowStartPage, type JsonTupleField, type JsonTupleValues, type TupleKeyPart } from "./pagination.js";
export { movedSchemaProblems, type NamedDeclarationProblem, PARTITION_SCHEMA_LIMITS, partitionSchemaProblems } from "./database-declarations.js";
export { pageCaller, pageCursor } from "./pagination.js";
export { addLocalDays, firstDayOfWeek, isCalendarDate, localDate } from "./local-date.js";
/** The calendar arithmetic of a repeat rule: which dates it falls on, and when it next comes up. */
export { clockInstant, moveRecurrence, nextRecurrenceDates, nextRecurrenceTimes, recurrenceDates, recurrenceIncludes, recurrenceProblem, sameRecurrenceDays,
  type RecurrenceDate, type RecurrenceProblem, type RecurrenceTime } from "./recurrence.js";
export { RECURRENCE_MAX_COUNT, recurrenceRuleSchema, recurrenceTimingSchema, type RecurrenceDay, type RecurrenceRule, type RecurrenceTiming } from "@molis-ai/molis-work-contracts/platform/recurrence";
export type { InvalidateTarget, InvalidateTopic, Page, PageRequest, PluginRefreshInput, PluginRefreshOutput, PluginRefreshPolicy, RefreshEvent, RefreshTrigger } from "@molis-ai/molis-work-contracts/platform/refresh";
export { inspectDeclarationsOnly } from "./declaration-problems.js";
export { completeContentPackagePayload, parseContentPackage, type ContentPackage } from "./content-package.js";
export { readPackagedSkills, type PackagedSkillBody, type PackagedSkills } from "./skill-declarations.js";
export { skillBodyPath } from "./skill-declarations.js";
export { promptBodyPath, readPackagedPrompts, type PackagedPrompts } from "./declaration-problems.js";
/** The one refusal of a declaration or package check (`plugin.declaration_invalid`): outside paths quoted and cut short, at most 30 problems listed. */
export { refuseDeclarations } from "./declaration-problems.js";
export { inspectCharacterTemplateAdoption, inspectRoleTemplate, type RoleTemplateInspectionOptions } from "./blueprints.js";
export { blueprintFilePath, blueprintInWords, inspectBlueprint, inspectBlueprintLocales } from "./blueprints.js";
export { defineSettingsActions, validateSettingsDeclaration, type SettingsActions, type SettingsActionsOptions, type SettingsWriteEffect } from "./settings.js";
export { bindSettingsHandlers, resolveEffectiveSetting, type SettingSnapshot, type SettingsOwner, type SettingsFileOwner, type SettingsOwnerScope,
  type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt } from "./settings.js";
export { stripSkillFrontmatter } from "./skill-frontmatter.js";
export { readSkillFrontmatter, skillDeclarationFromFrontmatter, type SkillFrontmatterOptions } from "./skill-declarations.js";
export { contentPackageDraft, skillFromFolder, type ContentPackageInput, type FolderSkill } from "./content-package.js";
export { parsePluginSyncDeclaration } from "./plugin-sync.js";
export { createSyncJsonContent, type SyncJsonContentOptions } from './sync-content.js';
export { transferSyncParts } from './sync-content.js';
export { createSyncErrorFactory, definePluginSyncErrors, syncFailureCode, syncReasonText, type SyncErrorFactoryOptions } from "./sync-errors.js";
export { parseSyncDocumentValue } from "./sync-document.js";
export { openPrivateSyncDocument } from './sync-document.js';
export { SYNC_DOCUMENT_MAX_BYTES, createSyncDocument, type SyncDocument, type SyncDocumentOwner, type SyncDocumentStorage } from './sync-document.js';
export { syncTupleLocation } from './sync-content.js';
export { createSyncConflictState } from './sync-document.js';
export { compareSyncConflictPosition, createSyncConflictIndex } from './sync-document.js';
export type { PluginSyncDeclaration, PluginSyncCollection, PluginSyncIdentity, PluginSyncBinding, PluginSyncContext } from "@molis-ai/molis-work-contracts/platform/plugin";
export { codePackageFiles, parsePluginPackageManifest } from "./content-package.js";
export { inspectActionDeclarations, isProjectReadQuery } from "./action-declarations.js";
export { inspectActionCrossReferences } from "./action-cross-references.js";
/** Bounded line comparison. Its result and row types are in the contracts (modules/workspace-artifacts). */
export { reviewTextChange, type ReviewTextChange } from "./text-diff.js";
export { isOwnedTextRef, isReviewDocumentReadable, isReviewWords } from "./review-document.js";
export { DIFF_STEP_BUDGET, splitLines, joinLines, compareTexts, textDiffRow, alignSplitRows } from "./text-diff.js";
/** A message's `{name}` values filled in, with `{count|one|other}` for a word that agrees with a number. */
export { fillMessage } from "./json-value.js";
/**
 * Copied credentials masked in external text before it goes to a model or back on screen. Code colouring and rich text are
 * subpaths (`/highlight`, `/rich-text`), so an entry that does not use them loads neither the tokenizer nor the Markdown parser.
 */
export { redactSecrets, SECRET_TOKEN_PATTERNS, type SecretTokenPattern } from "./redact-secrets.js";
export { questionAnswer, writtenOnCard } from "./question-rules.js";
export { fromSpreadsheetCell, spreadsheetCell } from "./spreadsheet-cell.js";
export { QUESTION_REASK, questionDraftMaterial } from "./question-rules.js";
/** A whole-page save of a list (questions, slides, columns, rows) that keeps what the page had not seen, instead of refusing or overwriting it. */
export { mergeUnseenItems, stampItems, type BothChanged, type ItemMergeInput, type ItemMergeResult, type StampedItem } from "./item-merge.js";
export { mergeLines, mergeLine, liveMarks, type LineMergeInput, type LineMergeResult, type OtherEditMark } from "./item-merge.js";
export { actionCardView, actionCardStatus, actionCardRunInFlight, trackActionCardRun, cardSubject, draftActionCard, runActionCard, dismissActionCard, sweepActionCard, type ActionCard, type ActionCardStatus, type ActionCardPorts, type ActionCardRefusal, type CardStore, type CardAuthority } from "./action-cards.js";
export { cardInputValues, instantIn, isTimeZone, wallClockIn, OFFSET_TIMESTAMP_FORMAT, zonedTimestamp, zonedParts } from "./card-values.js";
/** The rules of a question set and its answer, for a plugin that asks without an Agent run; the same verdicts as the Agent runtime's. */
export { decimalSum, isDecimal } from "./decimal.js";
export { questionProblems, questionSetFlaw } from "./question-rules.js";
export { defineJudgmentSlotActions, sameSlotRule } from "@molis-ai/molis-work-contracts/platform/actions";
export { askForRecord, judgmentNotAnswered, ruleStillServes } from "./judgments.js";
export { definePublishedKind, publishedCopyId } from "./published-kind.js";
export { localizeManifestActions, localizeManifestPermissions } from "./manifest-text.js";
export { serviceAction, type ServiceCall } from "./actions.js";
export { actionReferenceOf, assertDirectLocalPerson, callerProject, createActionDefinition, defineAction, definePrimaryPageContribution, hostBoundSession, isExactAction, onlyTakesBack, sameActionReference, sha256CanonicalJson, sha256Json, withResultItems, type ActionShape, type PrimaryPageContributionOptions } from "./actions.js";
export { bindActionHandler, inputSchemaFor, type FlatUnion, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
/** The two binders: an HTTP route over an action, and an action over the local owner's personal state. A route answers a failure by its kind. */
export { bindPluginActionRoute, bindOwnerPluginAction, ownerAvailability, createPluginRouteBinder, projectRouteFields, routeJsonObject, routePageQuery, type PluginRouteBinder, type PluginRouteBinderOptions } from "./routes.js";
export { subjectContextAction, subjectContextInput, subjectContextProblems, subjectContextText } from "./subject-pages.js";
export { PAGE_ROUTE_LIMITS, matchDeclaredPageRoute, matchPageRoute, pageRouteProblems, stageRequestParams, type DeclaredPageRouteMatch, type PageRouteMatch } from "./routes.js";
/** One error model: raise `ActionError`s whose codes your plugin declares once with `defineErrorCodes`; the Host's edge answers them by kind. */
export { ActionError, actionErrorFromAvailability, defineErrorCodes, type ActionErrorKind, type ActionErrorOptions } from "@molis-ai/molis-work-contracts/platform/actions";
export { actionErrorKind, actionHttpStatus, actionErrorBody, actionErrorResponse, actionErrorFromResponse, answeredFailure, errorCode, errorMessage, hasErrorCodePrefix, isAbortError, isActionError, isCodedFailure, responseWords, type ActionErrorBody, type ActionErrorBodyOptions } from "./errors.js";
export { resolveActionSubject, readSubjectContext, serviceSubject, subjectContextPage } from "./subject-pages.js";
export { type Passage, passageOf, plainText, type Quoted, readPassage } from "./passages.js";
export { readsInside } from "./action-reads.js";
export { defineSubjectContextAction, subjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
// A kind that can become a work item on the mainline names up to three of its own actions in its presentation declaration (`item`).
export { defineItemBelongingAction, defineItemCompleteAction, defineItemCreateAction, defineItemNextAction, defineItemRelatedAction, type WorkItemCompleteInput, type WorkItemCompleteResult, type WorkItemCreateInput, type WorkItemCreateResult, type WorkItemDate, type WorkItemNextInput,
  type WorkItemNextResult, type WorkItemNextStep, type WorkItemBelongingInput, type WorkItemBelongingResult, type WorkItemRelatedInput, type WorkItemRelatedResult } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineSubjectOffersAction } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineActionUsagesAction, referencesAction, type ActionUsage, type ActionUsagePart, type ActionUsagesInput } from "@molis-ai/molis-work-contracts/platform/actions";
/** Reporting what your plugin's pack holds on the AI kit page (能力包): its prompts, roles and MCP, found by type, stamped as yours by the Host. */
export { defineKitReportAction, KIT_KINDS, KIT_TOOL_ORIGINS } from "@molis-ai/molis-work-contracts/platform/kit-report";
export type {
  KitAvailability, KitDeclared, KitKind, KitManageLink, KitMcpRef, KitMcpState, KitReport, KitReportInput, KitReportedEntry, KitRoleRef, KitToolOrigin, KitUsage, KitVersion,
} from "@molis-ai/molis-work-contracts/platform/kit-report";
export type { SubjectOffersInput, SubjectActionOffer, SubjectOfferChoice } from "@molis-ai/molis-work-contracts/platform/actions";
/** Putting what the person has in hand somewhere: declare `intake` (this command creates an Item) or `attach` (it adds to one) on the command itself. */
export type { ActionIntake, PersonIntake, DeliveredIntake, IntakeNeed, IntakeStart, ItemMaterial, PersonMaterial, DeliveredMaterial, ActionAttach, AttachedObject, AttachMaterial, ItemAttachPosition } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineWorkEventsAction, withinWorkEventWindow, assertWorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
/** A project's background tasks: a read-only project query its panel and line ask; the Home reads `background_task` overview rows instead (V17). */
export { defineBackgroundTasksAction, defineSelfRunningAction, defineTaskServesAction, TASK_SERVES_RELATION } from "@molis-ai/molis-work-contracts/platform/actions";
export { definePlacementRelationAction, type PlacementRelationCandidates, type PlacementRelationCreateInput, type PlacementRelationOptions,
  type PlacementRelationResult, type PlacementRelationSubjectInput, type PlacementRelationTargetInput } from "@molis-ai/molis-work-contracts/platform/actions";
/** System search: list what your plugin can find (by version) and read it through your subject reader. */
export { defineSearchEntriesAction, searchText, searchRevisionOf, SEARCH_SOURCE_AUDIENCES } from "@molis-ai/molis-work-contracts/platform/actions";
/** The workbench's directory: the rows your plugin lists while a page of it is in front. */
export { defineDirectoryListAction, type DirectoryList, type DirectoryListInput, type DirectoryPageQuery, type DirectoryTools, type DirectoryListRow, type DirectoryListSection } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
/** A conversation's goal, step pause and sessions, the question asked beside it, and what `agent.conversation` may name of yours: a check of its goal and what each round is given to read. */
export { agentConversationActions, defineGoalCheckAction, defineRoundMaterialsAction, type AgentGoalCheckInput, type AgentGoalCheckResult, type AgentRoundMaterialsInput, type AgentRoundMaterialsResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
export { defineFileEntriesAction, defineFileContentAction, fileContentOf, FILE_SOURCE_AUDIENCES } from "@molis-ai/molis-work-contracts/platform/actions";
export type { FileEntry, FileContent, FileSourceKind } from "@molis-ai/molis-work-contracts/platform/actions";
/** Taking on work the Assistant hands over: publish all six roles at once; the Assistant calls them as the person at this computer. */
export { defineWorkExecutorAction, defineWorkExecutorActions, WORK_EXECUTOR_ROLES } from "@molis-ai/molis-work-contracts/platform/actions";
export type { WorkExecutorRole, WorkExecutorActionOptions, WorkExecutorCalls, WorkExecutorState, WorkExecutorSession, WorkExecutorRunControl } from "@molis-ai/molis-work-contracts/platform/actions";
export type { SearchEntry, SearchEntriesInput, SearchEntriesPage, SearchOpenTarget, SearchSourceKind } from "@molis-ai/molis-work-contracts/platform/actions";
/** Intelligent surfaces: the owner's values for the fields its presentation declaration shows, and the plugin's overview (`/presentation` has the checks). */
export { definePresentationValuesAction, bindPresentationValuesHandler, isPresentationValuesAction, definePresentationOverviewAction, definePresentationBlockAction, PRESENTATION_VALUES_AUDIENCES } from "@molis-ai/molis-work-contracts/platform/presentation";
export type { PresentationValuesInput, PresentationValues, PresentationValueItem, PresentationOverview, PresentationOverviewPage, PresentationBlockChoice, PresentationBlockInput, PresentationBlockMedia, PresentationBlockPicture, PresentationBlockPoint,
  PresentationBlockSeries, PresentationBlockValue } from "@molis-ai/molis-work-contracts/platform/presentation";
export type { WorkEventWindow, WorkEvent, WorkEventCollection, OpenTarget, ObjectLinkPlace } from "@molis-ai/molis-work-contracts/platform/actions";
export { objectLink, objectLinkAt, objectLinkTemplate, WEB_PAGE_KIND, webPageAddress } from "@molis-ai/molis-work-contracts/platform/object-link";
export type { BackgroundTask, BackgroundTaskCollection, BackgroundTaskCommand, BackgroundTaskExecutor, BackgroundTaskPhrase, TaskServesBindInput, TaskServesInput, TaskServesResult, TaskServesRole } from "@molis-ai/molis-work-contracts/platform/actions";
export type { ActionSubject, ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
export type { ActionExecutionContext, ActionExecutionPolicy, ActionResultView, ActionResultPresentation, ActionDefinition, ActionCallContext, ActionHandlerBinding,
  JudgmentUse, JudgmentUseOption, JudgmentUseDefaultRule, JudgmentSlot, JudgmentSlots, JudgmentSlotChange, JudgmentUseResult } from "@molis-ai/molis-work-contracts/platform/actions";
export type {
  PluginManifest, PluginContribution, PluginAccountReader, AccountIdentity, PluginSource, PluginLimitsDeclaration, PluginFileHandlerDeclaration, PluginDefinition, PluginStartContext, PluginArtifactClient, PluginConsumableFilter, PluginConsumableVersion, PluginPrivateStorage,
  PluginUiClient, PluginHostServices, PluginActionClient, PluginActionDirectory,
  PluginDatabase, PluginDatabaseReader, PluginDatabaseTransaction, PluginDatabaseDeclaration, PluginRequest, PluginRequestReader, PluginRequestWriter, PluginSqlStatement, PluginSqlValue, PluginSqlRow, PluginStatementOutcome, PluginStatementRequest, PluginWriteOptions,
  PluginJournalReader, PluginJournalWriter, PluginJournalEvent, PluginJournalAppend,
  PluginIdempotencyRecord, PluginIdempotencyPut,
  PluginModelClient, PluginModelRequest, PluginModelResult, PluginModelRetry, PluginModelSchemaOutput,
} from "@molis-ai/molis-work-contracts/platform/plugin";
/** What a plugin tells a model: its Manifest's `prompts`, and what `context.services.model` is handed for one of them. */
export { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
export type { PromptCall, PromptClass, PromptDeclaration, PromptPlaceArg, PromptPlaceText, PromptReplyLanguage } from "@molis-ai/molis-work-contracts/platform/model-prompts";
export type { ArtifactReference, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
/** Spatial transfer: the places a transfer goes to and what a framed page may say its source looks like (`window.molisCraft.transfer`). */
export { UI_TRANSFER_ANCHOR_KINDS, UI_TRANSFER_LAYOUTS, UI_TRANSFER_LIMITS } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
export type { UiTransferAnchor, UiTransferAnchorKind, UiTransferBox, UiTransferHint, UiTransferLayout, UiTransferLook, UiTransferPoint, UiTransferPull, UiTransferSend, UiTransferTone, UiTransferVisualSnapshot, UiPageTransfer } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
export type { OpenRecordRequest, ToolbarActionEvent, UiIconDeclaration, UiViewToolbarActionDeclaration, UiPluginClientHost, UiClientScope, UiClientTranslate, UiRequest, UiPageContribution, UiContributionDeclaration, UiContributionDescriptor, UiPageActions, UiStageContext, UiStageProjection, UiFrameReading, UiFrameBlock, UiStageArtifact, UiStageArtifactContext, UiSettingsOverview, SettingsPageContext, UiPageData, UiPageQuery, UiPageView, UiPageWorkspaces, UiPageReviewQuery, UiPageReviewOutcome, UiPageReviews, UiPageNetwork, UiPageMemory, UiKeptMemoryAbout, UiLookedMemoryAbout, UiPageDrafts, UiPageDialogs, UiPageMessage, UiPageMessages, UiPageFiles, UiTerminalCommand, UiTerminalEvent, UiTerminalView, UiTerminalMountOptions, UiPageTerminal, UiConnectionNeedTarget, UiConnectionNeedOutcome, UiReturnNeed, UiReturnCarry, UiReturnOutcome, UiPageReturns } from "@molis-ai/molis-work-contracts/platform/ui";

import type {
  IntegrationProviderPort,
  PluginDefinition,
  PluginManifest,
  PluginSource,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationAccountPresentation, IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
export { checkedSourcePresentation, checkedSourcePresentationInput } from "./subject-pages.js";

export function definePlugin(definition: PluginDefinition): PluginDefinition {
  const manifest = parsePluginManifest(definition.manifest);
  return Object.freeze(manifest === definition.manifest ? definition : { ...definition, manifest });
}

/** Create a provider for each binding so a change of account or settings needs no restart. */
export function pollingSource({ manifest, createProvider, presentAccount, normalize, now }: {
  manifest: PluginManifest;
  normalize?: import("@molis-ai/molis-work-contracts/platform/plugin").BoundSource["normalize"];
  createProvider(binding: IntegrationBinding): IntegrationProviderPort;
  presentAccount?(cursor: unknown, currentAccountLabel: string | null, binding: IntegrationBinding): IntegrationAccountPresentation | null;
  now?: () => Date;
}): PluginSource {
  return binding => {
    const provider = createProvider(binding);
    return {
      ...(normalize ? { normalize } : {}),
      connector_driver: {
        driver_id: `${manifest.plugin_uuid}:connector`,
        async health(control) {
          const health = await provider.health(control);
          await control.beforeEffect(); control.current();
          return {
            ok: health.ok,
            status: health.status === "mock" ? "error" : health.status,
            message: health.message,
            ...(health.action ? { action: health.action } : {}),
          };
        },
        async poll(request, control) {
          const asked = request.intent?.sync_mode;
          const mode = asked === "rebuild_cursor" || asked === "preview" ? asked : "normal";
          const since = request.intent?.since;
          const result = await provider.sync({ cursor: request.cursor, mode, ...(typeof since === "string" ? { since } : {}) }, control);
          await control.beforeEffect(); control.current();
          if (!result.ok) {
            return {
              ok: false,
              mode: "live",
              ...(result.details ? { details: result.details } : {}),
              ...(result.cursor === undefined ? {} : { cursor_after: result.cursor }),
              failure: result.failure,
              message: result.message,
              ...(result.action ? { action: result.action } : {}),
              ...(result.httpStatus == null ? {} : { http_status: result.httpStatus }),
              ...(result.retryAfterAt ? { retry_after_at: result.retryAfterAt } : {}),
            };
          }
          const observedAt = (now ?? (() => new Date()))().toISOString();
          return {
            ok: true,
            mode: result.mode,
            ...(result.details ? { details: result.details } : {}),
            cursor_after: structuredClone(result.cursor),
            ...(result.more ? { more: true } : {}),
            events: result.items.map(({ material, version, message, ...item }, index) => ({
              ...(material ? { material } : {}), ...(version ? { version } : {}), ...(message ? { message } : {}),
              raw_event_id: `raw-event-${digest(`${manifest.plugin_uuid}\u0000${item.externalId}\u0000${JSON.stringify(item)}`)}`,
              provider_dedupe_id: item.externalId,
              occurred_at: normalizeDate(item.occurredAt) ?? normalizeDate(item.sourceUpdatedAt) ?? normalizeDate(item.sourceCreatedAt),
              observed_at: observedAt,
              payload: structuredClone(item) as unknown as Record<string, unknown>,
              ...(index === result.items.length - 1
                ? { cursor_after: structuredClone(result.cursor) }
                : {}),
            })),
          };
        },
        ...(provider.attachment ? { attachment: (input, control) => provider.attachment!(input, control) } : {}),
      },
      signal_adapter: {
        adapter: {
          plugin_id: manifest.plugin_uuid,
        },
        toSignalDraft(event, source) {
          const payload = structuredClone(event.payload);
          const kind = typeof payload.kind === "string" && payload.kind.trim()
            ? payload.kind
            : "update";
          return {
            kind,
            occurred_at: event.occurred_at,
            observed_at: event.observed_at,
            payload,
            content_refs: [],
            provenance: {
              provider_plugin_id: manifest.plugin_uuid,
              project_id: source.project_id,
              source_id: source.source_id,
            },
          };
        },
      },
      ...(presentAccount ? { account: (cursor, label) => presentAccount(cursor, label, binding) } : {}),
    };
  };
}

export function assertManifest(manifest: PluginManifest): void {
  parsePluginManifest(manifest);
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function normalizeDate(value: string | undefined): string | null {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

export { defineWorkflowContentActions, bindWorkflowContentHandlers } from "@molis-ai/molis-work-contracts/platform/actions";
export { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
export {
  defineObjectMoveAction, defineObjectCopyAction, bindObjectMoveHandler, bindObjectCopyHandler, type PlacementResult,
} from "@molis-ai/molis-work-contracts/platform/actions";
/** 「挂到…」 for any plugin's objects, and the summary MCP reads when a project resumes (contract-design §2.2, §5): what Goals declares, any author may. */
export { defineResumeSummaryAction } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * Reminders the person set in your plugin (a time on a to-do): the Host asks, about once a minute, which fall due in a window
 * and tells each one once; you keep no timer. Home scope, read-only.
 */
export { defineDueRemindersAction, assertDueReminderWindow, withinDueReminderWindow } from "@molis-ai/molis-work-contracts/platform/actions";
export type { DueReminderWindow, DueReminder, DueReminderCollection } from "@molis-ai/molis-work-contracts/platform/actions";
export { runIsMissed, RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * Fragment offers: what your plugin can do with a selected word, range or blocks. Declare the finite choices statically and
 * prepare each one's complete input on request; preparing never writes and the chosen action runs only when the person clicks it.
 */
export { defineFragmentOffersAction, FRAGMENT_ANY_OBJECT, FRAGMENT_INTENTS, FRAGMENT_GRANULARITIES, FRAGMENT_ROLES } from "@molis-ai/molis-work-contracts/platform/actions";
export type { FragmentOffersInput, FragmentActionOffer, FragmentOfferChoice, FragmentTarget, FragmentFile, FragmentGranularity, FragmentRole, FragmentIntent, FragmentApply } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * 成果库 helpers for a type your plugin produces (declared in the manifest's `artifacts.produces`): preview a version as a file,
 * pin the current object as a new version (kept with `services.fixedVersions.fix`), compare a version with its object, start new work
 * from a version, list your objects that link to one, and name your objects behind the link kinds you declare (`artifacts.links`,
 * the caller chooses how many ids to send per call).
 */
export {
  defineArtifactPreviewAction, bindArtifactPreview,
  defineArtifactPinAction,
  defineArtifactCompareAction, bindArtifactCompare, sameArtifactFields, objectOrMissing,
  defineArtifactContinueAction, bindArtifactContinue,
  defineArtifactReferrersAction, linkedArtifactVersion, linksToArtifactVersion,
  defineArtifactLinkSubjectsAction,
} from "@molis-ai/molis-work-contracts/platform/actions";
export type {
  ArtifactPreviewInput, ArtifactPinInput, ArtifactPinResult, ArtifactCompareInput, ArtifactCompareResult, ArtifactCompareState,
  ArtifactContinueInput, ArtifactContinueResult, ArtifactReferrersInput, ArtifactReferrer, ArtifactReferrersResult,
  ArtifactLinkSubjectsInput, ArtifactLinkSubject, ArtifactLinkSubjectsResult,
} from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * Moving and copying your objects between partitions (a project, the personal space): read one as a record to carry, write a carried
 * record here, and let the original go once it stands at the target. `sameCarriedRecord` tells an exact replay of a move from a conflict.
 */
export { defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, sameCarriedRecord } from "@molis-ai/molis-work-contracts/platform/actions";
export type { PlacementExportInput, PlacementExport, PlacementPutInput, PlacementRemoveInput, PlacementRemoved, PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";

/** Say what an action really does where its id would be misread (a `delete_preview` deletes nothing); `plugin: false` keeps it from generated plugins. */

export { blobFromBytes, decodeMaterialUpload } from "./content-package.js";
export type { PluginMaterialsClient, PluginMaterialRequest, PluginMaterialSourceRequest, PluginLocalPageRequest, PluginOriginalRequest, PluginOriginalContent, PluginOriginalRangeRequest, PluginOriginalRangeContent, MaterialSourceContent } from "@molis-ai/molis-work-contracts/platform/plugin";
export type { MaterialBytes, MaterialSource, MaterialUpload, MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
export type { BlobHandle, BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
export { type SyncMutation, type SyncEvent, type SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
export { type ProjectCopyAsset, type ProjectCopyReference, type ProjectCopyIdentity, type ProjectCopyOwner } from "@molis-ai/molis-work-contracts/services/placement";

export type { PluginAgentClient, PluginAgentRole, PluginAgentStartInput, PluginAgentWork } from "@molis-ai/molis-work-contracts/platform/plugin";

export type { PluginInstallationClient, PluginInstallationView } from "@molis-ai/molis-work-contracts/platform/plugin";

export type { PluginNotificationClient, PluginNotificationPost, PluginNotificationReceipt, PluginNotificationSettle } from "@molis-ai/molis-work-contracts/platform/plugin";
export { arraySchema, nullableSchema, objectSchema } from "./actions.js";
export { canonicalJsonText, canonicalJsonValue, compareCodeUnits, isIsoTimestamp, isRecord, mergeOwnFields, mergeRowExtras, parseJson, setOwnProperty } from "./json-value.js";
export { portableCell, readFields, readRow, splitFields, splitRequiredFields } from "./json-value.js";

export { controlledConnectorFetch, createAccountFetch, STRIPPED_ACCOUNT_HEADERS } from "./errors.js";
export { readPluginContext, readPluginTurn } from "./plugin-context.js";
export type { PluginContextItem, PluginContextValue, PluginTurnFacts } from "@molis-ai/molis-work-contracts/platform/plugin-context";
export { parseRetryAfter } from "./errors.js";
export { safeJsonScriptLiteral } from "./ui/html.js";
export {
  createCreationTokenStore,
  createPartitionStores,
  modelAvailabilityOf,
  ownPartitionStores,
  madeOnce,
  readOnlyPluginDatabase,
  sqlPlaceholders,
  sqliteTableExists,
  type CreationTokenConsumeOptions,
  type CreationTokenErrors,
  type CreationTokenStore,
  type CreationTokenStoreOptions,
  type PartitionStores,
  type PartitionStoresOptions,
} from "./partition-stores.js";
export { FIRST_RUN, movedKeys, movedOperation, movedRuns, moveRows, type MovedRows } from "./move-rows.js";
export type { RowMove } from "@molis-ai/molis-work-contracts/platform/plugin";
export { ObjectChanges } from "./object-changes.js";

export type { PluginSyncClient, SyncAggregateDefinition, SyncAggregateRecords, SyncPortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';

export type { SyncTrackedTable, SyncKeyPart, PluginSyncCollectionDefinition, PluginSyncCollectionOwner, PluginSyncBusinessDatabase, PluginSyncOwnerContext } from '@molis-ai/molis-work-contracts/platform/plugin-sync';

export { syncAggregateDeclaration, parseSyncTracking, parseSyncAggregates } from './plugin-sync.js';
export { syncSection, syncSectionsDeclaration, syncSectionsTracking } from './plugin-sync.js';

export { assertAttentionEntryInput, attentionEntries, checkAttentionEntry, type AttentionEntriesWriter, type AttentionEntryCheck } from "./overview-rows.js";
export { checkOverviewRow, overviewRows, overviewColumns, type OverviewRowCheck, type OverviewRowsWriter } from "./overview-rows.js";
export { partitionDeclarationProblems, type PartitionDeclarationFields } from "./partition-declarations.js";
export { bindDirectoryListHandler, bindTitleDirectoryHandler, type DirectoryContents, directoryList, titleDirectory, type TitleDirectoryOptions } from "./subject-pages.js";
export { bindSearchEntriesHandler, bindFileEntriesHandler, searchEntriesPage, fileEntriesPage } from "./subject-pages.js";
export { fileHandlerDeclarationProblems, isValidFileHandlerExtension, isValidFileHandlerMimeType } from "./host-declarations.js";
export { manifestSvgIconPaths, uiIconDeclarationProblems } from "./view-placement-declarations.js";
export { isSafePackagedSvgPath, sanitizeSvgIcon, svgIconToDataUri, sanitizeSvgDataUri, renderPluginIconImg } from "./ui/svg-sanitize.js";
export { chunkedJsonRoute, dispatchChunkedJsonRoute } from "./routes.js";
export { decodeMaterialHTMLEntities } from "./json-value.js";
export { processItemVersionUuid, storedVersionUuid } from "./stored-version.js";
/** The tools a role of a conversation has when it names none, and those that hand parts of its work out: a role that names its tools adds to these. */
export { CONVERSATION_HOST_TOOLS, SUBAGENT_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
