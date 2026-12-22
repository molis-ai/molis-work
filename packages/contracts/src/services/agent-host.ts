import type { AgentRuntimeAdapter, AgentRuntimeDescriptor, AgentRuntimeCapabilityMatrix } from "./agent-host-runtime.js";
import type { AgentReviewQueueApi } from "./agent-host-reviews.js";
import type { PluginModelSchemaOutput } from "../platform/plugin-host-specs.js";

export type { AgentOriginalInputRef, AgentOriginalInputDraft, AgentOriginalInput } from "./agent-inputs.js";
export type { ReviewReference, ReviewDelegationReference, ReviewDecisionSource, ReviewDecisionRecord, ReviewNotice } from "../platform/placement-review-types.js";
export { readReviewNotice } from "../platform/placement-review-types.js";
export type { AgentDelegationMode, AgentDelegationExecutor, AgentDelegationSubject, AgentDelegationTargetOwner, AgentDelegationOperationScope,
  AgentActionDelegationScope, AgentExactDelegationScope, AgentDelegationScope, AgentDelegationSelection, AgentDelegationState } from "./agent-delegation-types.js";
export { AGENT_DELEGATIONS_PROVIDER_ID, agentDelegationActions } from "./agent-delegation-types.js";
export { AGENT_AUTHORIZATIONS_PROVIDER_ID, AUTHORIZATION_OWNERS, agentAuthorizationActions } from "./agent-delegation-types.js";
export type { AuthorizationOwner, AuthorizationStatus, AuthorizationChangeKind, AuthorizationKey, AuthorizationFilter, AuthorizationEntry,
  AuthorizationDetail, AuthorizationChange, AuthorizationList } from "./agent-delegation-types.js";
export type { AgentDelegationActionChoice, AgentDelegationCandidate, AgentDelegationWorkChoice, AgentDelegationProposal, AgentDelegationGrantInput,
  AgentDelegationNarrowInput, AgentDelegationUpdateInput, AgentDelegationModeInput, AgentDelegationToken, AgentDelegationProjection,
  AgentDelegationPreparation } from "./agent-delegation-types.js";
export type {AgentSavedHistoryMessage,AgentSavedHistoryRun,AgentSavedHistoryView} from './agent-delegation-types.js';
export type { AgentBoardTaskState, AgentBoardHolder, AgentBoardAttempt, AgentBoardTask, AgentConversationBoardView, AgentConversationBoardFrame,
  AgentConversationBoardCapability, AgentFollowedSession, AgentFollowedState, AgentFollowingConversation, AgentFollowedSessionsCapability } from "./agent-host-runtime.js";
// Declared by domain in the agent-host-*.ts files beside this one (W5-09); this subpath exports all of them.
export { AGENT_RUNTIME_CAPABILITIES, AGENT_STOP_CATEGORIES, defaultAgentRuntime, hostsAgentSessions, isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, resolveProjectRuntime } from "./agent-host-runtime.js";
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
  AgentSessionWriteObservation,
  AgentSessionLifecycleView,
} from "./agent-host-runtime.js";
export { agentTextMaterialContent, onDemandTextMaterial, planTextMaterial, RUN_MATERIAL_BYTES, AGENT_TEXT_MATERIAL_CHARS, AGENT_INLINE_MATERIAL_TITLE_CHARS, AGENT_TEXT_MATERIAL_ID_CHARS, AGENT_READ_REVISION_CHARS, STOPPED_ROUND_MATERIAL_PREFIX, AGENT_REASONING_EFFORTS, isValidStoryPoints, parseAgentRunBudget,
  AGENT_PICKED_MATERIALS_MAX, AGENT_INLINE_PICKS_MAX, AGENT_PICK_TEXT_CHARS, AGENT_PICK_HEAD_CHARS, AGENT_PICK_CHANGED_POLICIES, agentPickedMaterialKey, agentPickReadsMaterials } from "./agent-host-start.js";
export type {
  AgentActionReviewControl,
  AgentActionReviewAuthority,
  AgentWorkingDirectory,
  AgentWorkspace,
  AgentTextMaterial,
  AgentOnDemandTextMaterial,
  AgentMaterialDeliveryMode,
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
  AgentSessionOwner,
  AgentFrozenSubagentRole,
  AgentSubagentWorkspace,
  AgentDelegatedWork,
  AgentDelegatedRequirement,
  AgentDelegatedAcceptance,
  AgentDeliveryReport,
  AgentDelivery,
  AgentDelegation,
  AgentReportRange,
  AgentMemoryTools,
  AgentActionClient,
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
  AgentMessageAttachment,
  AgentPeopleMessageInput,
  AgentPeopleMessageAction,
  AgentSessionMessagesCapability,
  AgentBackgroundTask,
  AgentBackgroundCapability,
  AgentStepOwner,
  AgentStepReportAuthor,
  AgentStepProgressSummary,
  AgentStepBoard,
  AgentStepAmendment,
} from "./agent-host-runtime.js";
export type {
  AgentRunHandle,
  AgentRunControl,
  AgentTurnKind,
  AgentTurnView,
  AgentPeerNotice,
  AgentPlatformNotice,
  AgentHostNotice,
  AgentRecoveredOperationOutcome,
  AgentToolActivityState,
  AgentToolActivityEnd,
  AgentToolActivity,
  AgentActivityKind,
  AgentRunSkillRead,
  AgentTokenCount,
  AgentUsageCoverage,
  AgentRunUsage,
  AgentCommandOutputRef,
  AgentWriteCheckResult,
  AgentCommandOutput,
  AgentEvidenceCheck,
  AgentEvidenceCheckRequest,
  AgentTodoItem,
  AgentRunView,
  AgentRetryWait,
  AgentTurnChanges,
  AgentSessionView,
  AgentSessionStatus,
} from "./agent-host-run-view.js";
export { AGENT_ACTIVITY_KINDS, AGENT_HOST_NOTICES, AGENT_PEER_NOTICES, agentHostNoticeText, isAgentHostNotice, isAgentPeerNotice } from "./agent-host-run-view.js";
export { agentRunPatch, applyAgentRunFrame, freezeAgentRunView } from "./agent-host-run-view.js";
export { AGENT_REVIEW_KINDS, readReviewWords } from "./agent-host-reviews.js";
export type { AgentRunListTail, AgentRunStreamFrame } from "./agent-host-run-view.js";
export type {
  AgentReviewKind,
  AgentTextReviewDocument,
  AgentCommandReviewDocument,
  AgentCommandGrants,
  AgentToolOperationReviewDocument,
  AgentToolReviewField,
  AgentReviewWords,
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
  AgentScheduledTask,
  AgentScheduleCapability,
  AgentRecoveryCapability,
} from "./agent-host-ports.js";
export type { AgentStartExecution, AgentRunCodeIntelligence, AgentRunInstructions } from "./agent-host-start.js";
export type { AgentMemoryFormationSlot, AgentMemoryFormationContext, AgentMemoryFormationInput, AgentMemoryExtractionUsage,
  AgentMemoryFormationResult, AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemoryExtractor } from "./agent-host-memory.js";
export { agentOfferActions, type AgentActionOffer, type AgentOfferRunRequest, type AgentRunOffer } from "./agent-host-run-view.js";
export { agentWriteCheckerActions, type AgentWriteChecker, type AgentWriteCheckerList, type SavedAgentWriteChecker, type AgentWriteCheckerSave, type AgentWriteCheckerStore, type AgentWriteCheckNote } from "./agent-host-reviews.js";
// Memory and documents through the runtime: declared beside this file, part of the same contract.
export type { AgentMemoryClassPolicy, AgentMemoryExecutionControl, AgentMemoryPageQuery, AgentMemoryPage, AgentMemoryEntry, AgentMemoryMeta, AgentMemoryCandidateEntry, AgentPinnedMemory, AgentRecalledMemory, AgentMemoryRecallFact, AgentMemoryUseReceipt, AgentMemoryCapability, AgentMemoryCandidateCapability,
  AgentMemoryCaller, AgentMemoryMutation, AgentMemoryChange, AgentMemoryPreviewMutation, AgentMemorySourceRef, AgentMemorySourceIdentity, AgentMemorySourceSnapshot, AgentMemorySourceRequest, AgentMemoryPromotionIdentity, AgentMemoryPromotionRequest, AgentMemoryPromotion, AgentMemoryScopePreview, AgentMemoryBatchPreview, AgentMemoryClearResult } from "./agent-host-memory.js";
export { agentSubagentCommandSchema, agentHostCapabilities, type AgentHostCapabilityId } from "./agent-host-capabilities.js";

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

/** What to draft: the registered instruction that says so, and the material it is drawn from. */
export interface AgentDraftTextRequest {
  /** Registered instruction owned by the trusted calling Plugin. It says what to draft. */
  prompt: string;
  material: string;
  model_selection?: { provider_id: string; model_id: string };
  /**
   * With `{ schema }` the Host requests structured output according to protocol ability (decision Q7) and hands the decoded
   * answer over as `value` (JSON `null` is valid). When no valid structured value is returned, the paid answer is still kept
   * in `text` with `json_invalid` (decision 70). The default is "text".
   */
  output?: "text" | PluginModelSchemaOutput;
}

export interface AgentDraftTextResult {
  text: string;
  /** The model reached its output limit. The available text is kept, even for a structured request. */
  truncated: boolean;
  /** With a schema, the decoded answer that fits it. */
  value?: unknown;
  /** With a schema, a paid answer that failed the check is kept in `text` (decision 70). */
  json_invalid?: true;
  /** Tokens the call used, when the provider reported them. */
  usage: { input: number; output: number } | null;
}
