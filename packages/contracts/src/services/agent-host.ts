import type { AgentRuntimeAdapter, AgentRuntimeDescriptor, AgentRuntimeCapabilityMatrix } from "./agent-host-runtime.js";
import type { AgentReviewQueueApi } from "./agent-host-reviews.js";

export type { AgentOriginalInputRef, AgentOriginalInputDraft, AgentOriginalInput } from "./agent-inputs.js";
export type { ReviewReference, ReviewDecisionSource, ReviewDecisionRecord, ReviewNotice } from "../platform/placement-review-types.js";
export { readReviewNotice } from "../platform/placement-review-types.js";
export { AGENT_AUTHORIZATIONS_PROVIDER_ID, AUTHORIZATION_DEFAULTS, AUTHORIZATION_OWNERS, agentAuthorizationActions } from "./agent-authorizations.js";
export type { AuthorizationOwner, AuthorizationKey, AuthorizationFilter, AuthorizationEntry, AuthorizationDefault, AuthorizationDefaultKind,
  AuthorizationChange, AuthorizationList } from "./agent-authorizations.js";
export type { AgentSavedHistoryRun, AgentSavedHistoryView } from "./agent-host-run-view.js";
export type { AgentBoardDoneWhen, AgentBoardTaskState, AgentBoardHolder, AgentBoardAttempt, AgentBoardStepWork, AgentBoardTask, AgentConversationBoardView, AgentConversationBoardFrame,
  AgentConversationBoardCapability, AgentFollowedNews, AgentFollowedSession, AgentFollowedState, AgentFollowingConversation, AgentFollowedSessionsCapability } from "./agent-host-runtime.js";
// Declared by domain in the agent-host-*.ts files beside this one (W5-09); this subpath exports all of them.
export { agentRoundOver, endedOnUnknownWrite, AGENT_RUNTIME_CAPABILITIES, AGENT_STOP_CATEGORIES, defaultAgentRuntime, hostsAgentSessions, isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, resolveProjectRuntime, stoppedByPerson } from "./agent-host-runtime.js";
export type {
  AgentRuntimeCapability,
  AgentCapabilitySupport,
  AgentRuntimeCapabilityMatrix,
  AgentRuntimeDescriptor,
  ProjectRuntimeResolution,
  AgentRuntimeHealthStatus,
  AgentRuntimeHealth,
  AgentSessionRef,
  AgentRunRef,
  AgentParentAnswer,
  AgentRunPhase,
  AgentStopCategory,
  AgentRuntimeDiagnostics,
  AgentRuntimeAdapter,
  AgentSessionLifecycleCapability,
  AgentHandoffWrite,
  AgentConversationEnded,
  AgentFoundPassage, AgentSaidInput, AgentSessionRecord,
  AgentSessionWriteObservation,
  AgentSessionLifecycleView,
} from "./agent-host-runtime.js";
export { actionOfSource, actionSource, agentTextMaterialContent, onDemandTextMaterial, planTextMaterial, unreadMaterial, UNREAD_NOW, RUN_MATERIAL_BYTES, AGENT_TEXT_MATERIAL_CHARS, AGENT_INLINE_MATERIAL_TITLE_CHARS, AGENT_TEXT_MATERIAL_ID_CHARS, AGENT_READ_REVISION_CHARS, STOPPED_ROUND_MATERIAL_PREFIX, AGENT_REASONING_EFFORTS, isValidStoryPoints, parseAgentRunBudget,
  AGENT_INLINE_PICKS_MAX, AGENT_PICK_TEXT_CHARS, AGENT_PICK_HEAD_CHARS, AGENT_PICK_CHANGED_POLICIES, agentPickedMaterialKey, agentPickReadsMaterials } from "./agent-host-start.js";
export type {
  AgentActionReviewControl,
  AgentActionReviewAuthority,
  AgentWorkingDirectory,
  AgentWorkspace,
  AgentListedText, AgentTextMaterial,
  AgentOnDemandTextMaterial,
  AgentMaterialDeliveryMode, AgentMaterialUse,
  AgentMaterialChecklistItem,
  AgentMaterialOrigin,
  AgentImageMaterial,
  AgentPickedMaterial,
  AgentPickChangedPolicy,
  AgentMaterialsCheckRequest,
  AgentMaterialsCheckResult,
  AgentUnreadableMaterial,
  AgentFrozenSkill,
  AgentRoundSkill,
  AgentMcpToolRef,
  AgentMcpSourceRef,
  AgentReasoningEffort,
  AgentStoryPoints,
  AgentEstimateSource,
  AgentRunBudget,
  AgentExecutionPlan,
  AgentFrozenCharacter,
  AgentFrozenStart,
  AgentCreateSessionInput,
  AgentCreateSessionRequest,
  AgentChosenNow,
  AgentSessionNext,
  AgentSessionOwner,
  AgentFrozenSubagentRole,
  AgentDelegatedReview,
  AgentDelegatedWork,
  AgentPartWrite,
  AgentDelegatedRequirement,
  AgentDelegatedAcceptance,
  AgentDeliveryReport,
  AgentDelivery,
  AgentDelegation,
  AgentHandoutInput, AgentHandoutOriginal, AgentChosenTaker, AgentHandoutPermit, AgentToolPermit,
  AgentReportRange,
  AgentMemoryListing,
  AgentMemoryTools,
  AgentActionClient,
  AgentActionStep,
  AgentFrozenRole,
  AgentStartInput,
  AgentStartRequest,
  AgentMaterialCite,
} from "./agent-host-start.js";
export type {
  AgentProjectConversation,
  AgentProjectConversationOverlap,
  AgentProjectBoardCapability,
  AgentSessionMessage,
  AgentSessionMessagesCapability,
  AgentBackgroundTask,
  AgentBackgroundCapability,
  AgentStepOwner,
  AgentStepReportAuthor,
  AgentStepProgressSummary,
  AgentStepBoard,
  AgentBoardChange,
  AgentBoardChangeResult,
} from "./agent-host-runtime.js";
export type {
  AgentRunHandle,
  AgentKeptAnswerControl,
  AgentRunControl,
  AgentTurnKind,
  AgentTurnView,
  AgentPeerNotice,
  AgentPlatformNotice,
  AgentHostNotice,
  AgentHostNoteFacts,
  AgentRecoveredOperationOutcome,
  AgentToolActivityState,
  AgentToolActivityEnd,
  AgentStepUndo,
  AgentToolActivity,
  AgentCapabilityWords,
  CapabilityStepReader,
  AgentActivityKind,
  AgentRunSkillRead,
  AgentTokenCount,
  AgentUsageCoverage,
  AgentUsageCoverageField,
  AgentRunPicture,
  AgentRunUsage,
  AgentCommandOutputRef,
  AgentCommandOutput,
  AgentEvidenceCheck,
  AgentEvidenceCheckRequest,
  AgentRunView,
  AgentSurfaceWait,
  AgentNoBrowser,
  AgentRetryWait,
  AgentTurnChanges,
  AgentSessionView,
  AgentSessionStatus,
  AgentConversationPart,
  AgentSessionList,
  AgentSessionListed,
} from "./agent-host-run-view.js";
export { agentConversationRounds, AGENT_ACTIVITY_KINDS, AGENT_USAGE_COVERAGE_FIELDS, agentUsageFieldCoverage, capabilityStepName, combineAgentUsageCoverage, isMiswrittenCall, AGENT_HOST_NOTICES, AGENT_PEER_NOTICES, agentHostNoticeText, agentRoundMessages, personalSupplement, isAgentHostNotice, isAgentPeerNotice } from "./agent-host-run-view.js";
export { agentRunForOthers, agentRunPatch, applyAgentRunFrame, deepFreeze, freezeAgentRunView, PLUGIN_RUN_PICTURE_PATH } from "./agent-host-run-view.js";
export { AGENT_REVIEW_KINDS, AGENT_REVIEW_LATER_SCHEMA, AGENT_REVIEW_REMEMBER, type AgentReviewLaterAnswer, type AgentReviewLaterStep, type AgentReviewRemember, readReviewWords, refusedAsUnreadable } from "./agent-host-reviews.js";
export type { AgentRunListTail, AgentRunStreamFrame } from "./agent-host-run-view.js";
export type {
  AgentReviewKind,
  AgentTextReviewDocument,
  AgentCommandReviewDocument,
  AgentCommandGrants,
  AgentToolOperationReviewDocument,
  AgentToolReviewField,
  AgentReviewWords,
  AgentSend,
  AgentMcpReviewDocument,
  AgentRewindReviewDocument,
  AgentStepContinuationReviewDocument,
  AgentPluginReviewDocument,
  AgentPluginOperation,
  AgentReviewDocument,
  AgentReviewStatus,
  AgentReviewRequest,
  AgentReviewDecisionInput,
  AgentReviewDecisionAvailability,
  AgentReviewDecisions,
  AgentReviewRow,
  AgentReviewReceipt,
  AgentReviewObservation,
  AgentReviewRecoveryView,
  AgentReviewRecoveryInput,
  AgentReviewQueueApi,
  AgentReviewBatchInput,
  AgentReviewBatchResult,
  AgentWriteCheckCause,
  AgentWriteCheckError,
  AgentWriteChecks,
} from "./agent-host-reviews.js";
export { mcpToolEffect } from "./agent-host-ports.js";
export type {
  AgentValidatedMcpTool,
  AgentMcpToolFacts,
  McpToolAnnotations,
  AgentCheckpoint,
  AgentCheckpointsCapability,
  AgentSkillOwner,
  AgentMcpServerInput,
  AgentMcpServerView,
  AgentMcpLibrary,
  AgentMcpOperationControl,
  AgentMcpToolDescriptor,
  AgentMcpCallResult,
  AgentSubagentState,
  AgentSubagentRetrySource,
  AgentSubagentAttemptSummary,
  AgentSubagentBudgetView,
  AgentSubagentView,
  AgentSubagentConversation,
  AgentSubagentCommand,
  AgentSubagentControl,
  AgentSubagentRequestResult,
  AgentSubagentsCapability,
  AgentRecoveryReport,
  AgentStepOutcome,
  AgentScheduledTask,
  AgentScheduleCapability,
  AgentRecoveryCapability,
} from "./agent-host-ports.js";
export type { AgentStartExecution, AgentWorkSubject, AgentWorkLifetime, AgentRunCodeIntelligence, AgentRunInstructions } from "./agent-host-start.js";
export type { AgentMemoryFormationSlot, AgentMemoryFormationContext, AgentMemoryFormationInput, AgentMemoryExtractionUsage,
  AgentMemoryFormationResult, AgentMemoryDraftNote, AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemoryExtractor } from "./agent-host-memory.js";
export { agentOfferActions, type AgentActionOffer, type AgentOfferCard, type AgentOfferItem, type AgentOfferRunRequest, type AgentRunOffer } from "./agent-host-run-view.js";
export { AGENT_CHECK_LIMITS, AGENT_CHECK_MOMENTS, AGENT_CHECK_REASONS, AGENT_CHECK_STATES, MOLIS_HOOKS_FILE, brokenGuards, checkName, cutAtSpace, isCheckReceipt, standingCheckRuns, type AgentCheck, type AgentCheckFolder, type AgentCheckInput, type AgentCheckLast,
  type AgentCheckMoment, type AgentCheckOrigin, type AgentCheckPace, type AgentCheckProblem, type AgentCheckProblemCode, type AgentCheckReason, type AgentCheckRow, type AgentCheckRun, type AgentCheckScript, type AgentCheckState, type AgentCheckSteps,
  type AgentChecksAt, type AgentChecksCapability, type AgentChecksChange, type AgentChecksView, type AgentHeldCheck, type AgentRoundAsks, type AgentRoundChecks } from "./agent-host-checks.js";
export { childWork, commandEnd, delegated, didNotPass, editedPaths, lastSuccessfulCheck, leftRunning, namesItsObject, newestRun, roundChecks, stepsInOrder, trailOf, unsettledKey, unsettledWork, WorkStanding, type CommandCheck, type CommandStand, type CommandEnd, type HelperCommand, type OwnCheck, type RoundChecks, type TrailActivity, type TrailStep, type WorkAttempt, type WorkBefore, type WorkRound, type WriteRun } from "./agent-round-trail.js";
export { attemptsOf, changedFiles, helpedSince, leavesUnseen, lookedFrom, wasCutOff, worksIn, type EndedRound } from "./agent-unseen-work.js";
// Memory and documents through the runtime: declared beside this file, part of the same contract.
export { carriedMemories, memoryStorePlace } from "./agent-host-memory.js";
export type { AgentMemoryExecutionControl, AgentMemoryPageQuery, AgentMemoryPage, AgentMemoryEntry, AgentMemoryMeta, AgentMemoryCandidateEntry, AgentPinnedMemory, AgentMemoryDirectory, AgentRecalledMemory, AgentMemoryRecallFact, AgentMemoryUseReceipt, AgentMemoryCapability, AgentMemoryCandidateCapability,
  AgentMemoryCaller, AgentMemoryMutation, AgentMemoryChange, AgentMemoryPreviewMutation, AgentMemorySourceRef, AgentMemorySourceIdentity, AgentMemorySourceSnapshot, AgentMemorySourceRequest, AgentMemoryPromotionIdentity, AgentMemoryPromotionRequest, AgentMemoryPromotion, AgentMemoryScopePreview, AgentMemoryBatchPreview, AgentMemoryClearResult } from "./agent-host-memory.js";
export { agentSubagentCommandSchema, agentHostCapabilities } from "./agent-host-capabilities.js";

// ── agent-host-builder.ts ──

/** Serializable execution facts from the shared inference service; absent counts remain unknown. */
export interface BoundedInferenceReceipt {
  readonly run_ref: { readonly kind: "run"; readonly id: string; readonly revision: number };
  readonly state: "completed" | "failed" | "cancelled" | "tripped";
  readonly configuredModel: string;
  readonly reportedModels: readonly string[];
  /** Every send in order. The outer reference identifies the final Run. A context retry starts a new Run. */
  readonly attempts?: readonly (Readonly<{
    run_ref: BoundedInferenceReceipt["run_ref"];
    callId: string;
    /** Dispatch role only, without the address or the connection. */
    target: "primary" | "fallback" | "indeterminate";
    /** The original sequence within the logical model call. */
    sequence: number;
    kind: "first" | "retry" | "fallback";
    protocol: string;
    model: string;
    reportedModel?: string;
    usage: BoundedInferenceReceipt["usage"][number];
  }> & (
    | { readonly outcome: "completed" | "cancelled" }
    | { readonly outcome: "failed"; readonly failure: Readonly<{
      code: string; status?: number; retryable: boolean; dispatched: boolean; unanswered: boolean;
    }> }
  ))[];
  readonly usage: readonly {
    readonly promptIncludesCache?: boolean;
    readonly input: InferenceTokenCount; readonly output: InferenceTokenCount;
    readonly cacheRead: InferenceTokenCount; readonly cacheWrite: InferenceTokenCount;
    readonly cost: { readonly source: InferenceUsageSource; readonly amount?: number; readonly currency?: string };
  }[];
}

export type InferenceUsageSource = "reported" | "estimated" | "unknown";

export interface InferenceTokenCount { readonly source: InferenceUsageSource; readonly tokens?: number }

// ── agent-host.ts ──

export interface AgentHostApi {
  register(adapter: AgentRuntimeAdapter): void;
  descriptors(): AgentRuntimeDescriptor[];
  adapter(runtimeId: string): AgentRuntimeAdapter;
  matrix(runtimeIds: string[]): Array<{
    runtime_id: string;
    capabilities: AgentRuntimeCapabilityMatrix;
  }>;
  readonly reviews: AgentReviewQueueApi;
}

