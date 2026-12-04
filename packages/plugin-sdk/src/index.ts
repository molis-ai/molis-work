export { rollbackPreservingError } from "./transaction-errors.js";
export { isAssetUuid, isPluginUuid, mintAssetUuid, mintPluginUuid } from "./plugin-uuid.js";
export { fillPromptCommand, mergePromptCommands, promptCommandName, readPromptCommand } from "./prompt-commands.js";
/** The page runtime installs this helper; its shape is owned by the UI contract. */
declare global {
  var molisWorkRequest: import("@molis-ai/molis-work-contracts/platform/ui").UiRequest;
}

import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHash } from "node:crypto";
export { createExecutionLifetime, type ExecutionLifetime, type ExecutionLifetimeOptions } from "./execution-lifetime.js";
import { parsePluginManifest } from "./manifest.js";

export { SANDBOX_VALIDATE_UPGRADE, assertSandboxUpgradeValidator, sandboxUpgradeOperation } from "./sandbox-actions.js";
export { sandboxPluginManifest, sandboxIntegrationManifest, sandboxDerivedPermissions, sandboxOperationPermissions, sandboxProjectedPermissions, SANDBOX_IMAGE_PERMISSIONS, effectsFromContract, type SandboxManifestInput, type SandboxIntegrationManifestInput } from "./sandbox-manifest.js";
export { parseConnectionSlots } from "./connection-declarations.js";
export { parseSandboxUi, sandboxUiContribution, sandboxUiDeclaration, type SandboxUiContribution } from "./sandbox-ui.js";
export { sandboxScenes, sandboxSceneId } from "./sandbox-scenes.js";
export { sandboxOperationActions, sandboxActionId, sandboxPackageBuildId, sandboxOperationEffects, sandboxBackgroundProblems, sandboxStartProblems } from "./sandbox-actions.js";
export { sandboxStateMachineDeclarations, sandboxStateMachineProblems } from "./sandbox-state-machines.js";
export { assertJson as assertSandboxJson, assertSchema as assertSandboxSchema, assertMatches as assertSandboxMatches, type SandboxSchemaFailure } from "./sandbox-schema.js";
export { parsePluginManifest, comparePluginVersions } from "./manifest.js";
export { inspectContentPlugin } from "./content-plugin.js";
export { completeContentPackagePayload, parseContentPackage, type ContentPackage } from "./content-package.js";
export { readPackagedSkills, type PackagedSkillBody, type PackagedSkills } from "./skill-files.js";
export { skillTranslationPath } from "./skill-declarations.js";
/** The one refusal of a declaration or package check (`plugin.declaration_invalid`): outside paths quoted and cut short, at most 30 problems listed. */
export { refuseDeclarations } from "./declaration-problems.js";
export { inspectCharacterTemplateAdoption, inspectRoleTemplate, type RoleTemplateInspectionOptions } from "./role-template.js";
export { inspectBlueprint, inspectBlueprintLocales } from "./blueprints.js";
export { validateAdoptsDeclaration } from "./adopts-declaration.js";
export { inspectHomePageDraft } from "./home-page.js";
export { defineSettingsActions, validateSettingsDeclaration, type SettingsActions, type SettingsActionsOptions, type SettingsWriteEffect } from "./settings-declaration.js";
export { bindSettingsHandlers, resolveEffectiveSetting, type SettingSnapshot, type SettingsOwner, type SettingsFileOwner, type SettingsOwnerScope,
  type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt } from "./settings.js";
export { skillDeclarationFromFrontmatter, type SkillFrontmatterOptions } from "./skill-frontmatter.js";
export { contentPackageDraft, contentPackagePayload, skillFromFolder, type ContentPackageInput, type FolderSkill } from "./skill-folder.js";
export { parsePluginSyncDeclaration, expandPluginSyncSelection } from "./plugin-sync.js";
export { createSyncJsonContent, type SyncJsonContentOptions } from './sync-content.js';
export { parseSyncDocumentValue } from "./sync-document-state.js";
export { SYNC_DOCUMENT_MAX_BYTES, createSyncDocument, type SyncDocument, type SyncDocumentOwner, type SyncDocumentStorage } from './sync-document.js';
export { syncTupleLocation } from './sync-location.js';
export { createSyncConflictState } from './sync-conflict.js';
export type { PluginSyncDeclaration, PluginSyncCollection, PluginSyncIdentity, PluginSyncSnapshot, PluginSyncSnapshotAdapter, PluginSyncBinding, PluginSyncContext } from "@molis-ai/molis-work-contracts/platform/plugin";
export { assertSandboxAgentDefinition, parsePluginPackageManifest, sandboxPromptId, sandboxRoleIdentity, sandboxAgentDeclarations } from "./sandbox-agent-declarations.js";
export { inspectActionDeclarations, isProjectReadQuery } from "./action-declarations.js";
export { extractActionDelegation } from "./action-delegation.js";
export { inspectActionCrossReferences } from "./action-cross-references.js";
/** Bounded line comparison. Its result and row types are in the contracts (modules/workspace-artifacts). */
export { DIFF_STEP_BUDGET, splitLines, joinLines, reconstructSides, compareTexts, textDiffRow, alignSplitRows } from "./text-diff.js";
/** A message's `{name}` values filled in, with `{count|one|other}` for a word that agrees with a number. */
export { fillMessage } from "./message-text.js";
export { sandboxLocaleProblems } from "./locale-declarations.js";
/**
 * Copied credentials masked in external text before it goes to a model or back on screen. Code colouring and rich text are
 * subpaths (`/highlight`, `/rich-text`), so an entry that does not use them loads neither the tokenizer nor the Markdown parser.
 */
export { redactSecrets } from "./redact-secrets.js";
export { questionAnswer } from "./question-answers.js";
export { QUESTION_REASK, questionDraftMaterial } from "./question-drafts.js";
/** A whole-page save of a list (questions, slides, columns, rows) that keeps what the page had not seen, instead of refusing or overwriting it. */
export { mergeUnseenItems, stampItems, type BothChanged, type ItemMergeInput, type ItemMergeResult, type StampedItem } from "./item-merge.js";
export { mergeLines, mergeLine, liveMarks, type LineMergeInput, type LineMergeResult, type OtherEditMark } from "./line-merge.js";
export { actionCardView, actionCardStatus, actionCardRunInFlight, trackActionCardRun, cardSubject, draftActionCard, runActionCard, dismissActionCard, sweepActionCard, type ActionCard, type ActionCardStatus, type ActionCardPorts, type ActionCardRefusal, type CardStore, type CardAuthority } from "./action-cards.js";
export { cardInputValues, instantIn, isTimeZone, wallClockIn, zonedParts } from "./card-values.js";
/** The rules of a question set and its answer, for a plugin that asks without an Agent run; the same verdicts as the Agent runtime's. */
export { QUESTION_LIMITS, questionProblems, questionSetFlaw } from "./question-rules.js";
export { sceneConfigurationActions } from "@molis-ai/molis-work-contracts/platform/actions";
export { localizeManifestActions, localizeManifestPermissions } from "./manifest-text.js";
export { createActionDefinition, defineAction, hostBoundSession, type ActionShape } from "./actions.js";
export { bindActionHandler, inputSchemaFor, type FlatUnion, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
/** The two binders: an HTTP route over an action, and an action over the local owner's personal state. A route answers a failure by its kind. */
export { PLUGIN_ROUTE_STREAM_LIMITS, bindPluginActionRoute, bindOwnerPluginAction, projectRouteFields } from "./routes.js";
export { subjectContextAction, subjectContextInput, subjectContextProblems, subjectContextText } from "./subject-context.js";
export { assembleWorkTerminalPrompt, workTerminalDeclarationFor, workTerminalDeclarationProblems } from "./work-terminal.js";
export { defineWorkTerminalPromptAction, isWorkTerminalPromptAction, workTerminalActions, WORK_TERMINAL_PATH, WORK_TERMINAL_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/actions";
export type { WorkTerminalObjectDeclaration, WorkTerminalPromptInput, WorkTerminalPromptView, WorkTerminalPanelRow } from "@molis-ai/molis-work-contracts/platform/actions";
export { PAGE_ROUTE_LIMITS, matchDeclaredPageRoute, matchPageRoute, pageRouteProblems, stageRequestParams, type DeclaredPageRouteMatch, type PageRouteMatch } from "./page-routes.js";
/** One error model: raise `ActionError`s whose codes your plugin declares once with `defineErrorCodes`; the Host's edge answers them by kind. */
export { ActionError, defineErrorCodes, type ActionErrorKind, type ActionErrorOptions } from "@molis-ai/molis-work-contracts/platform/actions";
export { actionErrorKind, actionHttpStatus, actionErrorBody, actionErrorResponse, actionErrorFromResponse, isCodedFailure, type ActionErrorBody, type ActionErrorBodyOptions } from "./errors.js";
export { defineSubjectContextAction, subjectContext, resolveActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
// A kind that can become a work item on the mainline names up to three of its own actions in its presentation declaration (`item`).
export { defineItemCreateAction, defineItemNextAction, defineItemRelatedAction, type WorkItemCreateInput, type WorkItemCreateResult, type WorkItemNextInput,
  type WorkItemNextResult, type WorkItemNextStep, type WorkItemRelatedInput, type WorkItemRelatedResult } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineSubjectOffersAction } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineActionUsagesAction, referencesAction, type ActionUsage, type ActionUsagesInput } from "@molis-ai/molis-work-contracts/platform/actions";
/** Reporting what your plugin's pack holds on the AI kit page (能力包): its prompts, roles and MCP, found by type, stamped as yours by the Host. */
export { defineKitReportAction, KIT_KINDS, KIT_TOOL_ORIGINS } from "@molis-ai/molis-work-contracts/platform/kit-report";
export type {
  KitAvailability, KitDeclared, KitKind, KitManageLink, KitMcpRef, KitMcpState, KitReport, KitReportInput, KitReportedEntry, KitRoleRef, KitToolOrigin, KitUsage, KitVersion,
} from "@molis-ai/molis-work-contracts/platform/kit-report";
export type { SubjectOffersInput, SubjectActionOffer, SubjectOfferChoice } from "@molis-ai/molis-work-contracts/platform/actions";
/** Putting what the person has in hand somewhere: declare `intake` (this command creates an Item) or `attach` (it adds to one) on the command itself. */
export type { ActionIntake, PersonIntake, DeliveredIntake, IntakeStart, ItemMaterial, PersonMaterial, DeliveredMaterial, ActionAttach, ItemAttachPosition } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineWorkEventsAction, withinWorkEventWindow, assertWorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
/** A project's background tasks: a read-only project query its panel and line ask; the Home reads `background_task` overview rows instead (V17). */
export { defineBackgroundTasksAction, defineTaskServesAction, TASK_SERVES_RELATION } from "@molis-ai/molis-work-contracts/platform/actions";
export { definePlacementRelationAction, PLACEMENT_RELATION_LIMITS, type PlacementRelationCandidates, type PlacementRelationCreateInput, type PlacementRelationOptions,
  type PlacementRelationResult, type PlacementRelationSubjectInput, type PlacementRelationTargetInput } from "@molis-ai/molis-work-contracts/platform/actions";
/** System search: list what your plugin can find (by version) and read it through your subject reader. */
export { defineSearchEntriesAction, bindSearchEntriesHandler, searchEntriesPage, searchText, searchRevisionOf, SEARCH_SOURCE_AUDIENCES } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineFileEntriesAction, defineFileContentAction, bindFileEntriesHandler, fileEntriesPage, fileContentOf, FILE_SOURCE_AUDIENCES, FILE_CONTENT_MAX_BYTES } from "@molis-ai/molis-work-contracts/platform/actions";
export type { FileEntry, FileContent, FileSourceKind } from "@molis-ai/molis-work-contracts/platform/actions";
/** Taking on work the Assistant hands over: publish all six roles at once; the Assistant calls them as the person at this computer. */
export { defineWorkExecutorAction, defineWorkExecutorActions, WORK_EXECUTOR_ROLES } from "@molis-ai/molis-work-contracts/platform/actions";
export type { WorkExecutorRole, WorkExecutorActionOptions, WorkExecutorCalls, WorkExecutorState, WorkExecutorSession, WorkExecutorRunControl } from "@molis-ai/molis-work-contracts/platform/actions";
export type { SearchEntry, SearchEntriesInput, SearchEntriesPage, SearchOpenTarget, SearchSourceKind } from "@molis-ai/molis-work-contracts/platform/actions";
/** Intelligent surfaces: the owner's values for the fields its presentation declaration shows, and the plugin's overview (`/presentation` has the checks). */
export { definePresentationValuesAction, bindPresentationValuesHandler, isPresentationValuesAction, definePresentationOverviewAction, PRESENTATION_VALUES_AUDIENCES } from "@molis-ai/molis-work-contracts/platform/presentation";
export type { PresentationValuesInput, PresentationValues, PresentationValueItem, PresentationOverview } from "@molis-ai/molis-work-contracts/platform/presentation";
export type { WorkEventWindow, WorkEvent, WorkEventCollection, OpenTarget, ObjectLinkPlace } from "@molis-ai/molis-work-contracts/platform/actions";
export { objectLink, objectLinkAt, objectLinkTemplate } from "@molis-ai/molis-work-contracts/platform/object-link";
export type { BackgroundTask, BackgroundTaskCollection, BackgroundTaskCommand, BackgroundTaskExecutor, BackgroundTaskPhrase, TaskServesBindInput, TaskServesInput, TaskServesResult, TaskServesRole } from "@molis-ai/molis-work-contracts/platform/actions";
export type { ActionSubject, ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
export type { ActionExecutionContext, ActionExecutionPolicy, ActionResultView, ActionResultPresentation, ActionDefinition, ActionCallContext, ActionHandlerBinding, ActionSceneDefinition, ActionSceneHandlerBinding,
  ActionSceneReference, ActionSceneBinding, ActionSceneTargetDefinition, ActionSceneTarget, ActionSceneConfigureOptions, ActionSceneClient } from "@molis-ai/molis-work-contracts/platform/actions";
export type {
  PluginManifest, PluginDefinition, PluginStartContext, PluginArtifactClient, PluginArtifactPublishInput, PluginConsumableFilter, PluginConsumableVersion, PluginPrivateStorage,
  PluginUiClient, PluginHostServices, PluginActionClient, PluginActionDirectory,
  PluginDatabase, PluginDatabaseReader, PluginDatabaseTransaction, PluginDatabaseDeclaration, PluginSqlValue, PluginSqlRow,
  PluginProjectDatabase, PluginProjectDatabaseTransaction, PluginJournalReader, PluginJournalWriter, PluginJournalEvent, PluginJournalAppend,
  PluginIdempotencyRecord, PluginIdempotencyPut,
  PluginScheduleClient, PluginScheduleWriter, PluginScheduleJob, PluginScheduleRegisterInput, PluginWakeupDeclaration,
  PluginModelClient, PluginModelRequest, PluginModelResult,
} from "@molis-ai/molis-work-contracts/platform/plugin";
/** The Host's text model for a plugin it runs itself: `context.services.model`, with the instructions the plugin registers (`PluginDefinition.instructions`). */
export { PLUGIN_MODEL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin";
export { defineInstructionPrompt, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
export type { InstructionPrompt, InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
export type { ArtifactReference, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
export type { UiPluginClientHost, UiClientScope, UiClientTranslate, UiRequest, UiContribution, UiContributionDeclaration, UiContributionDescriptor, UiRenderRequest, UiPageActions, UiPageView, UiPageWorkspaces, UiPageReviewQuery, UiPageReviewOutcome, UiPageReviews, UiPageDrafts, UiPageDialogs, UiPageMessage, UiPageMessages, UiPageFiles, UiTerminalCommand, UiTerminalEvent, UiTerminalView, UiTerminalMountOptions, UiPageTerminal, UiPageTaskGrants, UiTaskGrantsAreaState, UiConnectionNeedTarget, UiConnectionNeedOutcome, UiReturnNeed, UiReturnCarry, UiReturnOutcome, UiPageReturns } from "@molis-ai/molis-work-contracts/platform/ui";

import type {
  IntegrationProviderPort,
  PluginDefinition,
  PluginManifest,
  PluginIntegrationContribution,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationAccountPresentation, IntegrationBinding, SourcePresentation, SourcePresentationInput } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
export { checkedSourcePresentation, checkedSourcePresentationInput } from "./source-presentation.js";



export function definePlugin(definition: PluginDefinition): PluginDefinition {
  assertManifest(definition.manifest);
  return Object.freeze(definition);
}

/**
 * An integration plugin that polls a provider. It starts once; `createProvider` is asked again for every source's binding, so what
 * differs between sources (the connection they hold, their settings) arrives as references and a change needs no restart.
 */
export function definePollingIntegrationPlugin(input: {
  manifest: PluginManifest;
  createProvider(context: PluginStartContext, binding: IntegrationBinding): IntegrationProviderPort;
  /** How a source's account reads after a pull (the cursor it left); `null` keeps the source's label and configuration as they are. */
  presentAccount?(cursor: unknown, currentAccountLabel: string | null, binding: IntegrationBinding): IntegrationAccountPresentation | null;
  presentSource?(id: string, input: SourcePresentationInput): SourcePresentation | Promise<SourcePresentation>;
  now?: () => Date;
}): PluginDefinition {
  if (input.manifest.kind !== "integration") {
    throw pluginErrors.manifest_invalid("Polling Provider 必须声明为 Integration Plugin");
  }
  return definePlugin({
    manifest: input.manifest,
    async start(context) {
      return {
        kind: "integration",
        ...(input.presentSource ? { presentSource: input.presentSource } : {}),
        bind(binding) {
          const provider = input.createProvider(context, binding);
          return pollingIntegrationBinding({ manifest: input.manifest, provider, ...(input.now ? { now: input.now } : {}),
            ...(input.presentAccount ? { presentAccount: (cursor: unknown, label: string | null) => input.presentAccount!(cursor, label, binding) } : {}) });
        },
      };
    },
  });
}

/**
 * One source's driver and adapter over a polling provider: what `definePollingIntegrationPlugin` gives each binding, and what the Host
 * gives a sandboxed integration's source over the operations it calls in the sandbox (BL-530), so both read a pull the same way.
 */
export function pollingIntegrationBinding({ manifest, provider, presentAccount, now }: {
  manifest: PluginManifest;
  provider: IntegrationProviderPort;
  presentAccount?(cursor: unknown, currentAccountLabel: string | null): IntegrationAccountPresentation | null;
  now?: () => Date;
}): ReturnType<PluginIntegrationContribution["bind"]> {
  return {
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
        const mode = request.intent?.sync_mode === "rebuild_cursor"
          ? "rebuild_cursor"
          : "normal";
        const result = await provider.sync({ cursor: request.cursor, mode }, control);
        await control.beforeEffect(); control.current();
        if (!result.ok) {
          return {
            ok: false,
            mode: "live",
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
          cursor_after: structuredClone(result.cursor),
          events: result.items.map((item, index) => ({
            raw_event_id: `raw-event-${digest(`${manifest.plugin_uuid}\u0000${item.externalId}\u0000${JSON.stringify(item)}`)}`,
            provider_dedupe_id: item.externalId,
            occurred_at: normalizeDate(item.occurredAt, observedAt),
            observed_at: observedAt,
            payload: structuredClone(item) as unknown as Record<string, unknown>,
            ...(index === result.items.length - 1
              ? { cursor_after: structuredClone(result.cursor) }
              : {}),
          })),
        };
      },
    },
    signal_adapter: {
      adapter: {
        plugin_id: manifest.plugin_uuid,
        version: manifest.version,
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
            provider_plugin_version: manifest.version,
            project_id: source.project_id,
            source_id: source.source_id,
          },
        };
      },
    },
    ...(presentAccount ? { account: presentAccount } : {}),
  };
}

export function assertManifest(manifest: PluginManifest): void {
  try {
    parsePluginManifest(manifest);
  } catch (error) {
    if (error instanceof ActionError && Object.hasOwn(manifestFailures, error.code)) {
      throw manifestFailures[error.code as keyof typeof manifestFailures](error.message);
    }
    throw error;
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

function normalizeDate(value: string | undefined, fallback: string): string {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : fallback;
}

export { defineWorkflowContentActions, bindWorkflowContentHandlers } from "@molis-ai/molis-work-contracts/platform/actions";
export {
  defineObjectMoveAction, defineObjectCopyAction, bindObjectMoveHandler, bindHomeObjectMoveHandler, bindObjectCopyHandler, PERSONAL_SPACE_PROJECT_ID, type PlacementResult,
} from "@molis-ai/molis-work-contracts/platform/actions";
/** 「挂到…」 for any plugin's objects, and the summary MCP reads when a project resumes (contract-design §2.2, §5): what Goals declares, any author may. */
export { defineResumeSummaryAction } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * Reminders the person set in your plugin (a time on a to-do): the Host asks, about once a minute, which fall due in a window
 * and tells each one once; you keep no timer. Home scope, read-only.
 */
export { defineDueRemindersAction, assertDueReminderWindow, withinDueReminderWindow } from "@molis-ai/molis-work-contracts/platform/actions";
export type { DueReminderWindow, DueReminder, DueReminderCollection } from "@molis-ai/molis-work-contracts/platform/actions";
export { defineRunsOverviewAction, defineRunDecisionAction, assertRunsWindow, withinRunsWindow, runIsMissed, runHasExpired, runsExpiryBounds, runExpiredUntold, RUN_MISSED_GRACE_MS, RUN_MISSED_KEPT_MS } from "@molis-ai/molis-work-contracts/platform/actions";
export type { RunsWindow, RunsExpiryBounds, ScheduledRun, MissedRun, RunsOverview, RunDecision, RunDecided, RunDecisionChoice, RunNeed, RunsOwnerScope } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * Fragment offers: what your plugin can do with a selected word, range or blocks. Declare the finite choices statically and
 * prepare each one's complete input on request; preparing never writes and the chosen action runs only when the person clicks it.
 */
export { defineFragmentOffersAction, FRAGMENT_ANY_OBJECT, FRAGMENT_INTENTS, FRAGMENT_GRANULARITIES, FRAGMENT_ROLES } from "@molis-ai/molis-work-contracts/platform/actions";
export type { FragmentOffersInput, FragmentActionOffer, FragmentOfferChoice, FragmentTarget, FragmentGranularity, FragmentRole, FragmentIntent, FragmentApply } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * 成果库 helpers for a type your plugin produces (declared in the manifest's `artifacts.produces`): preview a version as a file,
 * pin the current object as a new version (`nextPinnedVersion` numbers it), compare a version with its object, start new work
 * from a version, list your objects that link to one, and name your objects behind the link kinds you declare (`artifacts.links`,
 * at most `ARTIFACT_LINK_SUBJECTS_BATCH` ids per call).
 */
export {
  defineArtifactPreviewAction, bindArtifactPreview,
  defineArtifactPinAction, nextPinnedVersion,
  defineArtifactCompareAction, bindArtifactCompare, sameArtifactFields, objectOrMissing,
  defineArtifactContinueAction, bindArtifactContinue,
  defineArtifactReferrersAction, linkedArtifactVersion, linksToArtifactVersion,
  defineArtifactLinkSubjectsAction, ARTIFACT_LINK_SUBJECTS_BATCH,
} from "@molis-ai/molis-work-contracts/platform/actions";
export type {
  ArtifactPreviewInput, ArtifactPinInput, ArtifactPinResult, ArtifactLineHead, ArtifactCompareInput, ArtifactCompareResult, ArtifactCompareState,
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

const manifestFailures = {
  "plugin.manifest_invalid": pluginErrors.manifest_invalid,
  "plugin.entrypoint_missing": pluginErrors.entrypoint_missing,
  "plugin.permission_invalid": pluginErrors.permission_invalid,
  "plugin.declaration_invalid": pluginErrors.declaration_invalid,
} as const;

export { decodeMaterialUpload, supportsMaterialExtension, MATERIAL_EXTENSIONS, MATERIAL_UPLOAD_MAX_BYTES } from "./material-upload.js";
export type { PluginMaterialsClient, PluginMaterialRequest, PluginMaterialSourceRequest, PluginLocalPageRequest, PluginOriginalRequest, PluginOriginalContent, PluginOriginalRangeRequest, PluginOriginalRangeContent, MaterialSourceContent } from "@molis-ai/molis-work-contracts/platform/plugin";
export type { MaterialSource, MaterialUpload, MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
export { type SyncMutation, type SyncEvent, type SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
export { type ProjectCopyAsset, type ProjectCopyReference, type ProjectCopyIdentity, type ProjectCopyOwner } from "@molis-ai/molis-work-contracts/services/placement";

export type { PluginAgentClient, PluginAgentRunInput, PluginAgentRunResult } from "@molis-ai/molis-work-contracts/platform/plugin";

export type { PluginInstallationClient, PluginInstallationProjects, PluginInstallationView } from "@molis-ai/molis-work-contracts/platform/plugin";

export type { PluginNotificationClient, PluginNotificationDelivery, PluginNotificationDeliveryReceipt, PluginNotificationInput, PluginNotificationReceipt } from "@molis-ai/molis-work-contracts/platform/plugin";
export { PLUGIN_NOTIFICATION_DELIVERY_ACTOR, PLUGIN_NOTIFICATION_DELIVERY_INPUT_SCHEMA, PLUGIN_NOTIFICATION_DELIVERY_RECEIPT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin";
export { arraySchema, nullableSchema, objectSchema } from "./action-schemas.js";
export { canonicalJsonText, canonicalJsonValue, compareCodeUnits, isRecord, parseJson } from "./json-value.js";
export { readFields, readRow } from "./portable-fields.js";

export { controlledConnectorFetch } from "./connector-call.js";

export type { PluginSyncClient, SyncAggregateDefinition, SyncAggregateRecords, SyncPortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';

export type { SyncTrackedTable, SyncKeyPart, PluginSyncCollectionDefinition, PluginSyncCollectionOwner, PluginSyncBusinessDatabase, PluginSyncOwnerContext } from '@molis-ai/molis-work-contracts/platform/plugin-sync';

export { syncAggregateDeclaration, parseSyncTracking, parseSyncAggregates } from './sync-schema.js';
export { syncSection, syncSectionsDeclaration, syncSectionsTracking } from './sync-sections.js';

export { readLocalizedMarkdown } from "./localized-markdown.js";
export {
  ATTENTION_DETAIL_MAX_BYTES, ATTENTION_ID_MAX_LENGTH, assertAttentionDetail, assertAttentionTransition, attentionDeclares, attentionDetailProblem,
  attentionEntries, attentionSyncBindings, checkAttentionEntry, isAttentionId, type AttentionEntriesWriter, type AttentionEntryCheck,
} from "./attention-entries.js";
export { checkOverviewRow, overviewRows, overviewEventWindowEnd, overviewColumns, type OverviewRowCheck, type OverviewRowsWriter } from "./overview-rows.js";
export { partitionDeclarationProblems, type PartitionDeclarationFields } from "./partition-declarations.js";
