/** Integration tests drive the Node adapter with controlled SDK events and receipts through this entry. */
export { createNodeRuntime } from "./adapters/prologue-node-port.js";
export { createConversationBoards } from "./adapters/prologue-conversation-board.js";
export { createBoardChanges } from "./adapters/prologue-board-changes.js";
export { conversationBoardView } from "./adapters/prologue-board-view.js";
export { placeOf, shape } from "./adapters/prologue-confirmed-plan.js";
export { boardFocus, boardFocusText } from "./adapters/prologue-plan-progress.js";
export { executionReminders, queuedForLater } from "./adapters/prologue-execution-reminders.js";
export { projectHostInput } from "./adapters/prologue-inputs.js";
export { queuedInput } from "./adapters/prologue-recovery.js";
export { supplementContext, supplementIdentity, type SupplementContext } from "./material-instructions.js";
export { createRoundState, type NodeHost } from "./adapters/prologue-node-kit.js";
export { createPendingPort, restoreReviewHistory } from "./adapters/prologue-review-documents.js";
export { saidSinceLastRound } from "./adapters/prologue-unknown-writes.js";
export { createSessionMessages, sessionsReach } from "./adapters/prologue-messages.js";
export { attachStartedRound, roundHandle, watchRoundLifecycle } from "./adapters/prologue-round-lifecycle.js";
export { watchReplyIds } from "./adapters/prologue-reply-ids.js";
export { SourceLinks } from "./adapters/prologue-source-links.js";
export { createPrologueConditionCheckers } from "./adapters/prologue-checkers.js";
export { createWorkGraphs } from "./adapters/prologue-work-graphs.js";
export { createWorkWaits } from "./adapters/prologue-work-graphs.js";
export { commandCaches } from "./adapters/prologue-write-checks.js";
export { fileInCode, looseScripts, runsPackageScript, scriptPathsNow } from "./checks/command-line.js";
export { openCommandBoundary } from "./adapters/command-boundary-probe.js";
export { waitForRunChange, runViewVersion } from "./run-wait.js";
export { prologueEffects } from "./adapters/prologue-effects.js";
export { conversationRoot, createRoundResourceExpiry, ROUND_RESOURCE_KEPT_BYTES, ROUND_RESOURCE_WINDOW_MS } from "./adapters/prologue-round-setup.js";
export { parentsFirst, purgeConversations } from "./adapters/prologue-recovery.js";
export { createSessionIndexStore, type SessionIndex } from "./adapters/prologue-session-index.js";
export { roundOpenings, toldBefore, withdrawTold } from "./adapters/prologue-openings.js";
export { commandFile } from "./command-rules.js";
export { createRoundNetwork, followNetworkCommands } from "./adapters/prologue-network.js";
export { actionReviewPermission, commandPermission, folderWritePermission, surfacePermission, type ReviewPermission } from "./review-decisions.js";
export { applyUnknownCommandOutcomes, computeWeightedStepBoardProgress } from "./adapters/prologue-plan-progress.js";
export { pinnedMaterialRevisions } from "./adapters/prologue-action-tools.js";
export { prologueActionGateway } from "./adapters/prologue-action-gateway.js";
export { assertPinnedMaterialResult, resolveSkillHandleInput, withPinnedKnowledgeRevision } from "./adapters/prologue-action-invocation.js";
export { effectiveContextWindow, effectiveCompactionAboveTokens, observationRetention } from "./adapters/prologue-frozen.js";
export { SUBAGENT_DEFAULT_MAX_ATTEMPTS } from "./adapters/prologue-subagents.js";
export { createPrologueImageIntake } from "./adapters/prologue-images.js";
export { takeImagesIn } from "./adapters/prologue-run-start.js";
export { attachedImages } from "./material-instructions.js";
export { reviewField } from "./review-decisions.js";
export { checkPickedMaterials, goneSources, pickedTextMaterials, skillMaterials, withPickedMaterials } from "./start-materials.js";
export { emptyCapabilityMatrix } from "./tool-catalog.js";
export { agentToolActivityKind, isAgentTool, RUNTIME_TOOLS_NOT_OFFERED, worksOnBoard } from "./tool-catalog.js";
export { PrologueCredentialBridge, prologueAcceptsProtocol, prologueProtocolFacts, type PrologueCredentialHost } from "./adapters/prologue-node.js";
export { createModelConfigurationPort } from "./model-dispatch.js";
export { fetchModelList, modelListRequest, readModelListPage, type ModelListTransport } from "./model-list.js";
export { waitForSubagentChange } from "./run-wait.js";
export { actionDigest } from "./review-decisions.js";
export { ReviewDecisionStore, reviewDecisionKey, type ReviewDecisionControl, type ReviewDecisionStorage } from "./review-decisions.js";
export type { WorkLifetimeStorage } from "./work-lifetimes.js";
export { PrologueAgentAdapter, type PrologueControlPort, type PrologueRunPort, type PrologueRunTiming, type PrologueRuntimePort } from "./adapters/prologue.js";
export { createCommandDispatchGuard } from "./adapters/prologue-approvals.js";
export { observeRun, type RunObservationStart } from "./adapters/prologue-effects.js";
export { RUN_EVENT_RECORDING, type RecordedRunEvent } from "./adapters/prologue-effects.js";
export { createPrologueSurfaces, surfaceRules } from "./adapters/prologue-surfaces.js";
export { createCollaborationHost, createContinuationStarts, roundsAlone, stoppedByPerson } from "./adapters/prologue-collaboration.js";
export { deliverDesktopAct } from "./adapters/prologue-surface-review-words.js";
export { projectQuestion, answerProblems } from "./adapters/prologue-questions.js";
export { REFERENCE_KIND_LIMITS } from "./adapters/prologue-model-switch.js";
export { PrologueApprovalBridge, type ProloguePending, type ProloguePendingPort, type ProloguePendingState } from "./adapters/prologue-approvals.js";
export { applyToolFailures, closeInterruptedPrologueStream, settleProloguePending, type ToolFailureRecords } from "./adapters/prologue-stream-helpers.js";
export {
  applyRunEvent,
  emptyPrologueStreamState,
  prologuePhaseOf,
  type PrologueEvent,
  type PrologueStreamState,
} from "./adapters/prologue-stream.js";
export { registerWriteChecks, writeCheckKey } from "./adapters/prologue-write-checks.js";
export { unsettledNow } from "./checks/before-stopping.js";
export { createLandedLook } from "./checks/landed-look.js";
export type { PrologueRunRef } from "./inference.js";
export type { PrologueMemoryOptions } from "./adapters/prologue-memory-authority.js";
export { symbolReplies } from "./adapters/prologue-symbol-tools.js";
export { isProtectedWorkspacePath } from "./adapters/prologue-common.js";
export { asChosen, materialOpening, nextRound, pickedSince } from "./rounds/going-on.js";
