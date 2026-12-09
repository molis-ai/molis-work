import { randomUUID } from "node:crypto";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { agentBodyIn } from "@molis-ai/molis-work-contracts/platform/model-prompts";
export {readSavedAgentHistory,savedAgentHistoryView,type PrologueSavedHistoryPort,type SavedHistoryOwner} from './adapters/prologue-saved-history.js';
import { trustedOriginalInput } from "./original-inputs.js";
import { attachedImages } from "./run-images.js";
import { subagentExecution } from "./subagent-authority.js";
import { agentErrors } from "./errors.js";
import { AGENT_TEXT_MATERIAL_CHARS, parseAgentRunBudget } from "@molis-ai/molis-work-contracts/services/agent-host";
import { parseExactActionReferences, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { importedCharacterInstructions } from "./character-import.js";
import type {
  AgentManifest,
  AgentPromptText,
  AgentSkillDefinition,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionSkillRound } from "@molis-ai/molis-work-contracts/platform/actions";
import { freezeRoundSkills, type AgentRoundSkillCatalog, type AgentSkillSource } from "./round-skills.js";
import type {
  AgentActionClient,
  AgentSessionOwner,
  AgentHostApi,
  AgentSessionRef,
  AgentRunHandle,
  AgentRuntimeAdapter,
  AgentRuntimeCapabilityMatrix,
  AgentRuntimeDescriptor,
  AgentStartRequest,
  AgentSkillOwner,
  AgentTextMaterial,
  AgentFrozenCharacter,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CharacterRoleRef, PersonalCharacterRef, ProjectCharacterMemberRef } from "@molis-ai/molis-work-contracts/modules/characters";

import { AgentReviewQueue } from "./reviews.js";
import { freezeExecutionPlan, STEP_TOOLS } from "./execution-plan.js";
import {
  assertBusinessRole, assertInferenceRole, assertKnownRoleTools, assertMaySuggest, checkStartRole, checkStartSession, composeRolePrompts, EXECUTION_CAPABILITIES,
  frozenActions, frozenGateway, frozenMcp, frozenSidePrompts, frozenSubagents, placeOf, roleExecution, runDirectoriesOf, selectStartCharacter, startGuards, widensFrozen, worktreesFor,
  type AgentHostWorktree,
} from "./run-start.js";

export { AgentReviewQueue, assertPluginReviewHeld, isPluginOperationReview, pluginOperationOf, type RecoveryObserver, type ReviewAuthority } from "./reviews.js";
export type { PluginOperationIntent, ProloguePluginOperationPort } from "./adapters/prologue-plugin-operations.js";
export { isValidStoryPoints } from "./execution-plan.js";
export { applyUnknownCommandOutcomes, computeWeightedStepBoardProgress } from "./adapters/prologue-plan-progress.js";
export { pinnedMaterialRevisions } from "./adapters/prologue-action-tools.js";
export { assertPinnedMaterialResult, prologueActionGateway, resolveSkillHandleInput, withPinnedKnowledgeRevision, withRoundSkillHandles } from "./adapters/prologue-action-gateway.js";
export { effectiveContextWindow, effectiveCompactionAboveTokens, windowOutputCeiling } from "./adapters/prologue-frozen.js";
export { SUBAGENT_DEFAULT_MAX_ATTEMPTS } from "./adapters/prologue-subagents.js";
export { createPrologueImageIntake } from "./adapters/prologue-images.js";
export { takeImagesIn } from "./adapters/prologue-run-start.js";
export { attachedImages, UNMARKED_IMAGES_NOTE } from "./run-images.js";
export { presentToolReview, reviewField, reviewPresentation, reviewText, type ReviewWord, type ReviewWords } from "./review-presentation.js";
export type { AgentRoundSkillCatalog, AgentSkillSource } from "./round-skills.js";
export type { AgentHostWorktree } from "./run-start.js";
export { emptyCapabilityMatrix } from "./capabilities.js";
export { TASKBOARD_PROMPT, TASKBOARD_PROMPT_OWNER } from "./taskboard-prompt.js";
export { AGENT_RUNTIME, AGENT_TOOLS, isAgentTool, RUNTIME_TOOLS_NOT_OFFERED, worksOnBoard, type AgentToolEntry } from "./tool-catalog.js";
export {
  PrologueCredentialBridge,
  prologueAcceptsProtocol,
  prologueProtocolFacts,
  type PrologueCredentialHost,
} from "./adapters/prologue-node.js";
export {
  createModelConfigurationPort,
  prologueModelConfiguration,
  prologueProtocolFor,
  type ModelSelectionPort,
  type ResolvedModelSelection,
} from "./model-configuration.js";
export { fetchModelList, listProviderModels, modelListErrors, modelListRequest, readModelList, type ListedModel, type ModelListSend } from "./model-list.js";
export { registerAgentHostCapabilities } from "./capability-registration.js";
export { subagentExecution } from "./subagent-authority.js";
export { waitForSubagentChange } from "./subagent-wait.js";
export { runViewVersion } from "./run-wait.js";
export { actionDigest } from "./action-digest.js";
export { ReviewDecisionStore, reviewProposalVersion, reviewDecisionKey, type ReviewDecisionControl, type ReviewDecisionStorage, type ReviewDecisionSave, type StoredReviewDecision } from "./review-decisions.js";
export { WorkDelegationStore, workDelegationKey, type WorkDelegationStorage, type WorkDelegationGrant, type WorkDelegationChange, type WorkDelegationInvalidation } from "./delegations.js";
export { actionDelegationMatches, delegationScopesNarrow } from "./delegation-scopes.js";
export type { WorkDelegationPermission } from "./delegation-permissions.js";
export type { WorkDelegationCancellation } from "./delegation-cancellations.js";
export type {
  AgentCapabilityPorts,
  AgentCapabilityRegistrar,
} from "./capability-registration.js";
export { PrologueAgentAdapter, PROLOGUE_RUNTIME_ID } from "./adapters/prologue.js";
export { createPrologueNodeAdapter, SUBAGENT_DEFAULT_TURNS } from "./adapters/prologue-node.js";
export { actionCancelledBeforeDispatch } from "./adapters/prologue-action-reviews.js";
export { createCommandDispatchGuard } from "./adapters/prologue-dispatch.js";
export { observeRun, type RoundObserver, type RunObservationStart } from "./adapters/prologue-run-observation.js";
export { createPrologueSurfaces, surfaceRules } from "./adapters/prologue-surfaces.js";
export { createCollaborationHost, createContinuationStarts } from "./adapters/prologue-collaboration.js";
export { deliverDesktopAct } from "./adapters/desktop-act-delivery.js";
export { screenModelMaterial } from "./adapters/prologue-screening.js";
export { projectQuestion, answerProblems } from "./adapters/prologue-questions.js";
export { boundReferenceKinds, type ReferenceKindCandidate, type ReferenceKindProblem, type ReferenceKindsFor } from "./adapters/prologue-reference-kinds.js";
export { resolveModelHostname, resolveSystemAddressRecords } from "./adapters/node-model-dns.js";
export { PrologueApprovalBridge } from "./adapters/prologue-approvals.js";
export {
  applyRunEvent,
  classifyPrologueStopReason,
  closeInterruptedPrologueStream,
  emptyPrologueStreamState,
  prologuePhaseOf,
  settleProloguePending,
} from "./adapters/prologue-stream.js";
export type {
  PrologueApprovalWaiting,
  PrologueControlState,
  PrologueEvent,
  PrologueStopCategory,
  PrologueStreamState,
  PrologueUsageReceipt,
} from "./adapters/prologue-stream.js";
export type {
  MirrorPendingInput,
  ProloguePending,
  ProloguePendingPort,
  ProloguePendingState,
  PrologueApprovalBridgeOptions,
} from "./adapters/prologue-approvals.js";
export type { PrologueNodeAdapterOptions } from "./adapters/prologue-node.js";
export { registerWriteChecks, writeCheckKey } from "./adapters/prologue-write-checks.js";
export { codeIntelligenceReadiness, type FindProgram } from "./code-intelligence/readiness.js";
export { BUILTIN_LANGUAGE_SERVERS, createCodeIntelligence, ensureTool, languageServersFrom, languageServerSettings, type CodeIntelligence, type LanguageServerSettings, type LanguageServerSpec, type ToolInstallSpec } from "./code-intelligence/index.js";
export type {
  PrologueAdapterOptions,
  PrologueAdapterPorts,
  PrologueControlPort,
  PrologueModelConfiguration,
  PrologueRunPort,
  PrologueRunTiming,
  PrologueRuntimePort,
  PrologueStartInput,
} from "./adapters/prologue.js";

function assertSessionCreation(adapter: AgentRuntimeAdapter, input: import("@molis-ai/molis-work-contracts/services/agent-host").AgentCreateSessionRequest, authority: AgentStartAuthority,
  worktrees: readonly AgentHostWorktree[]): void {
  if (input.workspace === "none") {
    const role = authority.manifest.roles.find(row => row.role_id === input.role_id);
    if (!role) throw agentErrors.role_not_declared("无工作区会话需要插件声明的推理角色");
    assertInferenceRole(role, authority.manifest);
    if (!adapter.descriptor.supports_workspace_none) throw agentErrors.capability_unavailable("当前运行时尚未接通无工作区推理");
    if (input.directory !== undefined || !input.actor_id?.trim()) throw agentErrors.directory_unauthorized("无工作区会话不能携带目录且必须有明确用户归属");
  } else if (input.workspace === "business") {
    const role = authority.manifest.roles.find(row => row.role_id === input.role_id);
    if (!role) throw agentErrors.role_not_declared("业务会话需要已声明的业务角色");
    assertBusinessRole(role, authority.manifest);
    if (!adapter.descriptor.supports_workspace_business) throw agentErrors.capability_unavailable("当前运行时尚未接通无目录的业务执行");
    if (input.directory !== undefined || !input.actor_id?.trim()) throw agentErrors.directory_unauthorized("业务会话不能携带目录且必须有明确用户归属");
  } else placeOf(input.directory, authority, worktrees, "这个目录没有被授权给当前项目");
}

function sessionDelegation(owner: AgentSessionOwner, session: AgentSessionRef, role: string, generation: string): NonNullable<AgentStartAuthority["delegation"]> {
  return { session_owner_id: owner.project_id, subject: { kind: "work", actor_id: owner.actor_id, project_id: owner.project_id,
    work: { owner_id: owner.plugin_id, id: session.session_id }, executor: { plugin_id: owner.plugin_id, install_id: owner.install_id,
      installation_generation: generation, role_id: role } } };
}

export interface AgentStartAuthority {
  /** Original text from the protected Host entry/current Action, never a plugin's start DTO. */
  original_input?: Omit<import("@molis-ai/molis-work-contracts/platform/actions").HostOfferedOriginalInput, "action">;
  /**
   * The number of the operation that starts this round (`ActionCallOrigin`). Only the Host gives it; nothing in a request is read for it.
   * The adapter writes it into the round's frozen record as `frozen.call_id` (not a tool call's id); it is not sent to Prologue.
   */
  call_id?: string;
  /** Original invocation guard, after all asynchronous preparation and before starting the Runtime. */
  beforeStart?(): void | Promise<void>;
  /** Final check in the same synchronous segment as accepting a session or Run. */
  assertBeforeStart?(): void;
  /** Recheck installation/material authority at real dispatch, without retaining a completed invocation. */
  beforeDispatch?(): void | (() => void) | Promise<void | (() => void)>;
  /** Host-only lifetime transferred to the actual accepted Run. */
  disposeDispatch?(): void;
  /** Persistent owner fence, synchronous with an approval save or SDK answer. */
  assertBeforeDispatch?(): void;
  /** Aborted synchronously on caller revocation or plugin disable to stop the live SDK run immediately (`C-09`). */
  revocationSignal?: AbortSignal;
  /** Told as the round is handed to the runtime, after every check made before the hand-off (`AgentStartExecution.handing`). */
  handing?(): void;
  /** Stable work identity resolved by the protected work owner. The request carries no such authority. */
  delegation?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["delegation"];
  /** The original activation, used only after the runtime verified the session and selected role. */
  sessionInstallation?: { readonly generation: string };
  /**
   * Reads one of the caller's own conversation attachments as a picture (its installation, its project or the Home), from the
   * platform's material service. Absent: the caller cannot bring pictures.
   */
  attachmentImage?(ref: import("@molis-ai/molis-work-contracts/platform/project-materials").MaterialRef): Promise<{ media_type: string; bytes: Uint8Array }>;
  /** Current runtime grants, resolved by Host; selecting a tool grants nothing. */
  /** The trusted guard must run again at dispatch, including after the Host queue. */
  /**
   * The round's actions. `skillRound` is the round's frozen consumer and named list, written on the Host's own calls to `system.skills`
   * for this round (`ActionCallContext.skill_round`, specs/capability-pack/contract-design.md §2.3) — `frozenActions`/`frozenGateway`
   * hand it on, and the Host must not write it on any other action's call. `memory` is the round's memory recipe: its scene and class
   * restrictions travel with the round's tool calls so a memory action inside the round is held to the same scene.
   */
  actions?(runtimeId: string, validate?: () => void | Promise<void>, session?: AgentSessionRef, skillRound?: ActionSkillRound,
    memory?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory | null): Promise<AgentActionClient>;
  /** Host-bound: the role a new choice gets now (Characters refuses one turned off); browser/plugin-supplied bodies are never authority. */
  resolveCharacter?(choice: PersonalCharacterRef | ProjectCharacterMemberRef, actorId: string): AgentFrozenCharacter;
  /** Host-bound: a fixed version as it was saved, or a throw when it can no longer be read (member removed, original deleted). */
  readCharacter?(ref: CharacterRoleRef, actorId: string): AgentFrozenCharacter;
  /** The Plugin's own Agent block. A role outside it can never start. */
  manifest: AgentManifest;
  /**
   * The directories a round or session of this Plugin may work in without asking the Host again, already realpath-verified: the project's
   * read-write folders (batch 113 D-10, SSC-15). A folder the person set read-only is never among them; the Host's worktrees are read by `worktrees`.
   */
  authorizedDirectories: readonly string[];
  /** The project's folders as the Host read them for this call: what a round freezes as `RunDirectories`, and which folders are read-only. */
  directories?: {
    revision: string;
    /** The project's default working directory: where a round that names no folder works, and whose worktrees the Host keeps. */
    default: { workspace_id: string; canonical_path: string };
    folders: readonly { workspace_id: string; canonical_path: string; access: import("@molis-ai/molis-work-contracts/modules/projects").DirectoryAccess }[];
    /**
     * The project is trusted to give a round its repository's instruction files (`ProjectDirectories.instructions.trusted`, read with
     * the folders). Only the Host gives it, like `reply_language`: no start request carries it (S-project-instructions-trust).
     */
    instructions_trusted: boolean;
  };
  /** The Host's own worktrees of the default directory, verified now: the only other places a round (a writing child among them) may work in. */
  worktrees?(): Promise<readonly AgentHostWorktree[]>;
  /**
   * Makes a read-write folder on disk if it is a default location not made yet (specs/shared-sources-and-surfaces §3 「碰磁盘的调用方」).
   * Called once a session, a round or a stdio MCP server is to start in it, after its directory was checked; listing or reading makes
   * nothing. Absent, the folder is taken to be there.
   */
  prepareFolder?(canonicalPath: string): Promise<void>;
  /**
   * Prompt bodies shipped in the Plugin package. The Host composes the role's
   * prompts from these; an adapter never invents one.
   */
  prompts?: readonly AgentPromptText[];
  /** The Plugin's own `agent.skills` bodies, registered with its installation; a round reads them without any I/O. */
  skills?: readonly AgentSkillDefinition[];
  /** The Plugin's own installation as a `SkillSelection` names it: a reference with these parts and a declared `agent.skills` entry is its own. */
  skill_source?: AgentSkillSource;
  /** The shared Skill catalog for this round, bound by the Host (`system.skills`); absent, only the Plugin's own Skills can be frozen. */
  skillCatalog?: AgentRoundSkillCatalog;
  /** Whose MCP servers a round of this Plugin may use: this project's, this Plugin's. */
  mcp_owner?: AgentSkillOwner;
  /**
   * The project's own instructions, from a source the Host owns — today the
   * confirmed project guidance. Absent means this project has stated none,
   * which is different from stating an empty one and is shown differently.
   */
  project_prompts?: readonly AgentPromptText[];
  /**
   * The language this round replies in, and the words the Host chose to say so. Only the Host gives it, like `call_id`: no start request
   * carries a language, so a Plugin cannot set it. The words are composed with the role's prompts, and the language is written into the
   * round's frozen record (`frozen.reply_locale`), so the record names both.
   */
  reply_language?: { locale: UiLanguageTag; prompt: AgentPromptText };
  /**
   * The platform memory for this run, recalled by the Host for this consumer (the switches and scopes are the Host's).
   * Absent or null: the run is given no memory.
   */
  memory?(task: string, context?: { character?: { character_id: string; title: string } }): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory | null>;
}

/**
 * Agent Runtime registry and start authority.
 *
 * The Host decides what may run before any Runtime is asked: the role must be
 * declared, the Runtime must really support what that role needs, and the
 * directory must be one the Host authorized. An adapter reports facts and
 * executes approved work; it never widens its own authority.
 */
const MAX_TEXT_MATERIAL_TITLE_CHARS = 2_000;

/**
 * Fit a resolved instruction prompt + material payload within the material character budget
 * (`maxChars`, defaulting to `AGENT_TEXT_MATERIAL_CHARS`) without silent truncation: whenever
 * catalog items or text must be cut to fit, append an explicit `[omitted: ...]` notice so the
 * model knows what was omitted (ai-07 / P1-10).
 */
export function fitInstructionMaterialText(
  material: AgentTextMaterial,
  resolvedBody: string,
  maxChars = AGENT_TEXT_MATERIAL_CHARS,
): { title: string; text: string; omitted_items?: number; omitted_chars?: number } {
  const trimmed = resolvedBody.trim();
  const nl = trimmed.indexOf("\n");
  const firstLine = nl > 0 ? trimmed.slice(0, nl).trim() : "";
  const useFirstLineAsTitle = nl > 0 && firstLine.length > 0 && firstLine.length <= MAX_TEXT_MATERIAL_TITLE_CHARS;
  const title = (useFirstLineAsTitle ? firstLine : material.title).slice(0, MAX_TEXT_MATERIAL_TITLE_CHARS);
  let instructions = useFirstLineAsTitle ? trimmed.slice(nl + 1).trimStart() : trimmed;
  const sourced = "source_artifact_id" in material || "source_version" in material;
  const headerLength = JSON.stringify(
    sourced
      ? { title, artifact_id: material.source_artifact_id, version: material.source_version }
      : { title, material_id: material.material_id },
  ).length;
  const maxText = Math.max(0, maxChars - headerLength - 2);
  let payload = material.text;
  let omittedItems = 0;
  let omittedChars = 0;
  let cutNotice = "";
  const joinParts = () => [instructions, cutNotice, payload].filter(part => part.length > 0).join("\n\n");
  if (joinParts().length > maxText) {
    // When payload is a JSON array (e.g. Coding's auto-skill catalog), trim trailing items cleanly and record exact omitted count.
    if (payload.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(payload);
        if (Array.isArray(parsed)) {
          const noticeFor = (omitted: number) =>
            omitted > 0 ? `[omitted: ${omitted} of ${parsed.length} catalog entries were cut to fit the ${maxChars}-char context budget]` : "";
          const worstNotice = noticeFor(parsed.length);
          const reservedForInstructionsAndNotice = (instructions ? instructions.length + 2 : 0) + (worstNotice ? worstNotice.length + 2 : 0);
          const availableForPayload = maxText - reservedForInstructionsAndNotice;
          if (availableForPayload >= 2) {
            const kept: unknown[] = [];
            for (const item of parsed) {
              const candidate = JSON.stringify([...kept, item]);
              const nextNotice = noticeFor(parsed.length - (kept.length + 1));
              const projected = (instructions ? instructions.length + 2 : 0) + (nextNotice ? nextNotice.length + 2 : 0) + candidate.length;
              if (projected > maxText) break;
              kept.push(item);
            }
            omittedItems = parsed.length - kept.length;
            cutNotice = noticeFor(omittedItems);
            payload = JSON.stringify(kept);
          } else {
            // Very long user override: keep at least the first catalog entry when it fits, noting both trimmed instructions and omitted entries.
            const minimal = parsed.length > 0 ? JSON.stringify([parsed[0]]) : "[]";
            omittedItems = Math.max(0, parsed.length - (parsed.length > 0 ? 1 : 0));
            const baseNotice = `[omitted: instructions truncated and ${omittedItems} of ${parsed.length} catalog entries cut to fit the ${maxChars}-char context budget]`;
            const overhead = baseNotice.length + 4 + minimal.length;
            if (overhead < maxText) {
              const keepInstr = maxText - overhead;
              omittedChars = Math.max(0, instructions.length - keepInstr);
              instructions = instructions.slice(0, keepInstr).trimEnd();
              cutNotice = baseNotice;
              payload = minimal;
            } else {
              const plainNotice = `[omitted: ${instructions.length} instruction chars and ${parsed.length} catalog entries cut to fit context budget]`;
              const keepInstr = Math.max(0, maxText - plainNotice.length - 2);
              omittedChars = Math.max(0, instructions.length - keepInstr);
              omittedItems = parsed.length;
              instructions = instructions.slice(0, keepInstr).trimEnd();
              cutNotice = plainNotice.slice(0, Math.max(0, maxText - instructions.length - (instructions ? 2 : 0)));
              payload = "";
            }
          }
        }
      } catch {
        // Non-JSON payload falls through to explicit truncation below.
      }
    }
    if (joinParts().length > maxText) {
      const rawInstructions = instructions;
      const rawPayload = payload;
      const totalBefore = rawInstructions.length + rawPayload.length;
      const noticeTemplate = (cut: number) => `[omitted: ${cut} characters were cut to fit the ${maxChars}-char context budget]`;
      const reserve = noticeTemplate(totalBefore).length + 2;
      const budgetForBody = Math.max(0, maxText - reserve);
      if (rawInstructions.length >= budgetForBody) {
        instructions = rawInstructions.slice(0, budgetForBody).trimEnd();
        payload = "";
      } else {
        const remaining = budgetForBody - rawInstructions.length - (rawInstructions ? 2 : 0);
        payload = remaining > 0 ? rawPayload.slice(0, remaining) : "";
      }
      omittedChars = Math.max(1, totalBefore - instructions.length - payload.length);
      cutNotice = noticeTemplate(omittedChars);
      if (joinParts().length > maxText) {
        cutNotice = cutNotice.slice(0, Math.max(0, maxText - instructions.length - payload.length - 4));
      }
    }
  }
  const combined = joinParts();
  return {
    title,
    text: combined,
    ...(omittedItems > 0 ? { omitted_items: omittedItems } : {}),
    ...(omittedChars > 0 ? { omitted_chars: omittedChars } : {}),
  };
}

/** Looks up the text a registered prompt runs with now. Returns the prompt unchanged when the person has not edited it. */
export interface AgentPromptResolver {
  effective(ownerId: string, prompt: AgentPromptText, locale?: string): AgentPromptText;
  /** Optional registered instruction resolver for materials declaring `instruction_prompt_id` within the calling plugin's owner namespace. */
  instruction?(ownerId: string, promptId: string, caller: string, locale?: string, deferUse?: (record: () => void) => void): { body: string; version: number; user_revision: number | null };
}

export class AgentHost implements AgentHostApi {
  readonly #adapters = new Map<string, AgentRuntimeAdapter & { readonly delegations?: import("./delegations.js").WorkDelegationStore }>();
  readonly reviews: AgentReviewQueue;

  /** The person's edits of registered prompts, looked up when a run starts. Absent means every prompt runs as shipped. */
  readonly #prompts: AgentPromptResolver | undefined;

  constructor(options:
    | { reviews: AgentReviewQueue; prompts?: AgentPromptResolver; permissions?: import("@molis-ai/molis-work-contracts/platform/permissions").UnifiedPermissionService }
    | { reviews?: undefined; prompts?: AgentPromptResolver; permissions: import("@molis-ai/molis-work-contracts/platform/permissions").UnifiedPermissionService }) {
    if (options?.reviews) {
      this.reviews = options.reviews;
      if (options.permissions) this.reviews.bindPermissions(options.permissions);
    } else {
      if (!options?.permissions) throw agentErrors.review_not_permitted("AgentHost 需要 UnifiedPermissionService 或已绑定权限服务的审查队列");
      this.reviews = new AgentReviewQueue({ permissions: options.permissions });
    }
    this.#prompts = options.prompts;
  }

  register(adapter: AgentRuntimeAdapter & { readonly delegations?: import("./delegations.js").WorkDelegationStore }): void {
    const runtimeId = adapter.descriptor.runtime_id;
    if (this.#adapters.has(runtimeId)) {
      throw agentErrors.runtime_duplicate(`Agent Runtime ${runtimeId} 已注册`);
    }
    this.#adapters.set(runtimeId, adapter);
  }

  descriptors(): AgentRuntimeDescriptor[] {
    return [...this.#adapters.values()]
      .map((adapter) => structuredClone(adapter.descriptor))
      .sort((left, right) => compareCodeUnits(left.runtime_id, right.runtime_id));
  }

  adapter(runtimeId: string): AgentRuntimeAdapter {
    const adapter = this.#adapters.get(runtimeId);
    if (!adapter) {
      throw agentErrors.runtime_unknown(`没有注册 Agent Runtime ${runtimeId}`);
    }
    return adapter;
  }

  /** Host composition only. The same runtime owner serves both decisions and management. */
  workDelegations(runtimeId: string) { return this.#adapters.get(runtimeId)?.delegations; }

  matrix(runtimeIds: string[]): Array<{
    runtime_id: string;
    capabilities: AgentRuntimeCapabilityMatrix;
  }> {
    return runtimeIds.map((runtimeId) => ({
      runtime_id: runtimeId,
      capabilities: structuredClone(this.adapter(runtimeId).descriptor.capabilities),
    }));
  }

  /**
   * Roles this Runtime can actually carry, with a reason for each one it cannot.
   * The product shows an unavailable role as unavailable instead of hiding it.
   */
  availableRoles(runtimeId: string, manifest: AgentManifest): Array<{
    role_id: string;
    available: boolean;
    reason?: string;
  }> {
    const capabilities = this.adapter(runtimeId).descriptor.capabilities;
    return manifest.roles.map((role) => {
      try { assertKnownRoleTools(role, manifest); } catch (error) { return { role_id: role.role_id, available: false, reason: (error as Error).message }; }
      if (role.workspace === "none") {
        try { assertInferenceRole(role, manifest); } catch (error) { return { role_id: role.role_id, available: false, reason: (error as Error).message }; }
        if (!this.adapter(runtimeId).descriptor.supports_workspace_none) return { role_id: role.role_id, available: false, reason: "当前运行时尚未接通无工作区推理" };
      }
      if (role.workspace === "business") {
        try { assertBusinessRole(role, manifest); } catch (error) { return { role_id: role.role_id, available: false, reason: (error as Error).message }; }
        if (!this.adapter(runtimeId).descriptor.supports_workspace_business) return { role_id: role.role_id, available: false, reason: "当前运行时尚未接通无目录的业务执行" };
      }
      if (role.subagent_workspaces && (!this.adapter(runtimeId).subagents?.workspaces || !manifest.subagents?.parent_role_ids.includes(role.role_id)) || manifest.subagents?.parent_role_ids.includes(role.role_id) && capabilities.subagents === "unsupported") return { role_id: role.role_id, available: false, reason: "当前运行时尚未接通这个协作方式" };
      const missing = EXECUTION_CAPABILITIES[roleExecution(role)]
        .filter((capability) => capabilities[capability] === "unsupported");
      return missing.length === 0
        ? { role_id: role.role_id, available: true }
        : {
          role_id: role.role_id,
          available: false,
          reason: `${runtimeId} 不支持 ${missing.join("、")}`,
        };
    });
  }

  async createSession(runtimeId: string, input: import("@molis-ai/molis-work-contracts/services/agent-host").AgentCreateSessionRequest, authority: AgentStartAuthority) {
    const adapter = this.adapter(runtimeId);
    const worktrees = input.workspace === "none" || input.workspace === "business" ? [] : await worktreesFor(authority, input.directory);
    assertSessionCreation(adapter, input, authority, worktrees);
    await authority.beforeStart?.();
    // Every check passed: a default location not made yet is made now, before the Runtime is asked to open a session in it.
    if (input.directory && authority.authorizedDirectories.includes(input.directory.canonical_path)) await authority.prepareFolder?.(input.directory.canonical_path);
    requireSynchronous(authority.assertBeforeStart?.(), "最终授权检查必须同步完成");
    return adapter.createSession(input, { beforeStart: authority.beforeStart, assertBeforeStart: authority.assertBeforeStart });
  }

  mcpLibrary(runtimeId: string, authority: AgentStartAuthority) {
    const library = this.adapter(runtimeId).mcpLibrary;
    if (!authority.manifest.mcp || !authority.mcp_owner || !library) throw agentErrors.capability_unavailable("当前插件或运行时尚未接通 MCP");
    return { library, owner: authority.mcp_owner };
  }

  /**
   * Check the Host's own preconditions, then hand the request to the Runtime.
   * Nothing reaches an adapter until the role, capability and directory all pass.
   */
  async start(
    runtimeId: string,
    request: AgentStartRequest,
    authority: AgentStartAuthority,
  ): Promise<AgentRunHandle> {
    const originalDispose = authority.disposeDispatch;
    let disposed = false;
    // The authority object stays the caller's own (its checks read live state, such as a Character switched off mid-start);
    // only this once-only release is wrapped, and it is handed to the Runtime on its own.
    const disposeDispatch = () => { if (!disposed) { disposed = true; originalDispose?.(); } };
    try {
    request = { ...request, original_input: trustedOriginalInput(request, authority.original_input), continued_from: request.continued_from && structuredClone(request.continued_from), budget: parseAgentRunBudget(request.budget), execution_plan: freezeExecutionPlan(request) };
    // What runs is the registered prompt as the person left it: their version when they edited it, otherwise the
    // default. Same id and version either way — the frozen record says which, and no text widens what the role may do.
    const locale = authority.reply_language?.locale, resolve = this.#prompts;
    const recordMaterialInstructionUses: Array<() => void> = [];
    const resolvedTextMaterials = request.text_materials?.map(material => {
      if (!material.instruction_prompt_id) return material;
      const { instruction_prompt_id, ...rest } = material;
      if (!resolve?.instruction) {
        throw agentErrors.capability_unavailable("当前运行时未提供提示词登记服务，无法解析材料指令");
      }
      const resolved = resolve.instruction(
        request.plugin_id,
        instruction_prompt_id,
        `agent:${request.plugin_id}`,
        locale,
        record => { recordMaterialInstructionUses.push(record); },
      );
      const fitted = fitInstructionMaterialText(material, resolved.body);
      return { ...rest, title: fitted.title, text: fitted.text };
    });
    const promptAuthority = { manifest: authority.manifest, project_prompts: authority.project_prompts,
      reply_language: authority.reply_language, prompts: authority.prompts?.map(({ body_by_locale, ...prompt }) => {
        const declaration = { ...prompt, ...(body_by_locale ? { body_by_locale } : {}) };
        return resolve ? resolve.effective(request.plugin_id, declaration, locale) : { ...prompt, body: agentBodyIn(declaration, locale) };
      }) };
    const adapter = this.adapter(runtimeId);
    if (authority.delegation && !this.workDelegations(runtimeId)) throw agentErrors.capability_unavailable("当前运行时没有工作授权服务");
    const worktrees = request.workspace === "none" || request.workspace === "business" ? [] : await worktreesFor(authority, request.directory, request.subagent_workspaces?.length);
    const { role, execution, workspace, place } = checkStartRole(adapter, runtimeId, request, authority, worktrees);
    const session = await adapter.readSession(request.session);
    checkStartSession(session, request, runtimeId, workspace);
    const delegation = authority.delegation ?? (workspace === "required" && authority.sessionInstallation && this.workDelegations(runtimeId)
      ? sessionDelegation(session.owner, session.session, role.role_id, authority.sessionInstallation.generation) : undefined);
    const { character, hostTools: characterTools } = selectStartCharacter(role, request, authority);
    const { validateCharacter, assertBeforeStart, beforeStart, beforeDispatch, assertBeforeDispatch } = startGuards(authority, character, request);
    if (request.execution_plan && STEP_TOOLS.some(tool => !characterTools.includes(tool))) {
      throw agentErrors.role_execution_exceeded("当前角色未开放计划回报工具，请调整角色或取消角色选择后执行计划");
    }
    // A round without a plan of its own keeps the board tools its role grants: it reads the project's board, and reads and
    // reports on steps handed to its session, even ones handed while it runs. The Host's board hook allows nothing else.

    // Freeze the role here, from the Plugin's own declarations, so the adapter
    // receives exactly what it is allowed to run instead of resolving it itself.
    // The round's Skills, in one catalog read (§3.4); who reads them is the round's consumer, set by its role's workspace (§2.3).
    const skillConsumer = workspace === "required" ? authority.skillCatalog?.workspaceConsumer ?? "agent" : "agent";
    const skills = await freezeRoundSkills({ selected: request.skills ?? [], manifest: authority.manifest, own: authority.skills ?? [],
      locale: authority.reply_language?.locale, source: authority.skill_source, catalog: authority.skillCatalog, consumer: skillConsumer, hostTools: characterTools,
      unsupported: adapter.descriptor.capabilities.skills === "unsupported" });
    const actionRefs = parseExactActionReferences(request.action_tools ?? []);
    if (request.action_gateway && actionRefs.length) throw agentErrors.capability_unavailable("能力网关与逐项能力不能同时使用");
    assertMaySuggest(characterTools, execution);
    const memory = authority.memory ? await authority.memory(request.task, character ? { character: { character_id: character.character_id, title: character.title } } : {}).catch(() => null) : null;
    // What the round's own tool calls to `system.skills` read as: the frozen consumer and named list (§2.3). Only the Host's calls carry it,
    // and only where the composition asks for `system.skills`; a tool call into any other plugin's action never does (§2.6, S-skill-delegation).
    const skillRound: ActionSkillRound = { consumer: skillConsumer, named: structuredClone(authority.skillCatalog?.named ?? []),
      // This round's number for the catalog's count of its own picks (SKL-02), and the person's 「这次不用技能」 when they asked for it.
      round: randomUUID(), ...(request.auto_skills === false ? { auto: false as const } : {}) };
    const source = { adapter, runtimeId, authority, session: session.session, validateCharacter, execution, skillRound, memory };
    const actions = await frozenActions(source, actionRefs, character);
    const gateway = request.action_gateway ? await frozenGateway(source, workspace) : undefined;
    const { mcp, sources } = await frozenMcp(request, execution, character, characterTools, () => this.mcpLibrary(runtimeId, authority));
    const { compaction, endingReview } = frozenSidePrompts(adapter, promptAuthority);
    const { subagents, childWorkspaces, hostTools } = frozenSubagents(adapter, role, execution, request, promptAuthority, characterTools, worktrees);
    const directories = runDirectoriesOf(authority, place);
    const characterSkillIds = request.character_skill_ids === undefined ? undefined : [...request.character_skill_ids];
    if (characterSkillIds && !character?.import_snapshot && characterSkillIds.length) throw new Error("请先选择包含导入 Skills 的 Character");
    const prompts = composeRolePrompts(role, promptAuthority);
    const images = await attachedImages(request, authority);
    // The memories this run is given: the Host's recall for this consumer. A failed recall runs without memory, never stops the run.
    await beforeStart();
    // Everything was checked: a default location not made yet is made now, before the Runtime is asked to run in it.
    if (place?.kind === "folder" && request.directory) await authority.prepareFolder?.(request.directory.canonical_path);
    assertBeforeStart();
    const handle = await adapter.start({
      ...request,
      ...(resolvedTextMaterials ? { text_materials: resolvedTextMaterials } : {}),
      ...(actionRefs.length || request.action_tools !== undefined || character?.action_tools ? { action_tools: actionRefs } : {}),
      mcp_tools: mcp,
      mcp_sources: sources,
      role: {
        ...(workspace === "none" ? { workspace: "none" as const } : workspace === "business" ? { workspace: "business" as const } : {}),
        role_id: role.role_id,
        execution,
        ...(actions ? { actions } : {}),
        ...(gateway ? { action_gateway: gateway } : {}),
        ...(subagents ? { subagents } : {}),
        ...(childWorkspaces ? { subagent_workspaces: childWorkspaces } : {}),
        ...(directories ? { directories } : {}),
        // The person confirmed the default directory's instruction files (batch12-design §3.3): a round there, or in one of the Host's
        // worktrees of it, reads them as the project's; a round in another read-write folder does not (batch 113 D-10).
        ...(directories && authority.directories?.instructions_trusted === true
          && (directories.execution.kind === "worktree" || directories.execution.workspace_id === directories.default) ? { instructions_trusted: true as const } : {}),
        ...(character ? { character, character_instructions: importedCharacterInstructions(character, request.directory?.canonical_path, characterSkillIds) } : {}),
        ...(characterSkillIds === undefined ? {} : { character_skill_ids: characterSkillIds }),
        prompts: prompts.map((prompt) => ({ ...prompt })),
        ...(memory ? { memory: structuredClone(memory) } : {}),
        skills,
        ...(authority.reply_language ? { reply_locale: authority.reply_language.locale } : {}),
        ...(compaction ? { compaction } : {}), ...(endingReview ? { ending_review: { prompt: endingReview } } : {}),
        host_tools: hostTools,
      },
    }, { beforeStart, assertBeforeStart, beforeDispatch, assertBeforeDispatch, disposeDispatch, ...(authority.revocationSignal ? { revocationSignal: authority.revocationSignal } : {}), ...(authority.handing ? { handing: authority.handing } : {}),
      ...(workspace === "business" && subagents?.length ? { subagentGateway: subagentExecution(authority, runtimeId,
        { role_id: role.role_id, execution, host_tools: hostTools, character }, request).subagentGateway } : {}),
      ...(delegation ? { delegation: structuredClone(delegation) } : {}),
      ...(authority.call_id ? { call_id: authority.call_id } : {}), ...(images.length ? { images } : {}) });
    if (widensFrozen(handle, { request, role, execution, workspace, actionRefs, gateway, character, characterSkillIds, childWorkspaces, hostTools, mcp, sources, compaction, skills, replyLocale: authority.reply_language?.locale })) {
      await adapter.control(handle.ref, { kind: "cancel" });
      throw agentErrors.role_execution_exceeded(`Runtime 返回的角色权限与 Manifest 冻结的不一致，已取消该 Run`);
    }
    for (const record of recordMaterialInstructionUses) record();
    return handle;
    } catch (error) { disposeDispatch(); throw error; }
  }
}

export { PrologueInferenceError, inferenceServiceUnavailableReason, isDispatchRefusal } from "./inference.js";
export { reportedTokenTotal, reportedPromptTotal, promptIncludesCache, decodePrologueJsonOutput, checkPrologueLocalStructure } from "./inference.js";
export { readKeptJson } from "./kept-json.js";
export type { PrologueCredentialInput, PrologueProbeInput, PrologueTextInput, PrologueInputImage, PrologueTextResult, PrologueExecutionReceipt, PrologueRunRef, PrologueStructuredRequest, PrologueTextProgress, PrologueImageInput, PrologueImageOutputLimits, PrologueTypeSafeInput, PrologueInferenceClient } from "./inference.js";
export type { PrologueMemoryOptions } from "./adapters/prologue-memory-authority.js";
