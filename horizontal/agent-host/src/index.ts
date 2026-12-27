import { eachListener } from "@molis-ai/molis-work-host-base";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { ASSIGNMENT, COMPACTION, TASKBOARD_PROMPT } from "./run-prompts.js";
import { ROLE_SKILLS_PROMPT, assembledSkills, roleSkillsMaterial } from "./run-prompts.js";
import { CHARACTER_IMPORT, CONTINUATION_RESUME, modelPersona, PARKED_ANSWER, REASK_QUESTION, SKILL_BINDINGS, STOPPED_ROUND } from "./run-prompts.js";
import { goneSources, skillSource, stoppedRoundMaterial } from "./start-materials.js";
import { HOST_MATERIALS } from "./rounds/openings.js";
import { randomUUID } from "node:crypto";
import { compareCodeUnits, sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { joinMaterialText, type MaterialText, type OwnedPrompt, type PromptDefinition, type PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";
import { PROJECT_GUIDANCE, REPLY_LANGUAGE, promptHash, promptKey } from "@molis-ai/molis-work-service-prompts";
import { modelDispatch, promptDispatch, type ChildPromptDispatch } from "./model-dispatch.js";
export type PromptMaterial = import("./model-dispatch.js").MaterialSpan & { readonly material_id: string };
/** A Host-supplied task may pass through an executor. No source field in its public request can create this proof. */
export interface TaskPromptDelivery {
  readonly text: string;
  readonly offset: number;
  readonly spans: readonly import("./model-dispatch.js").MaterialSpan[];
}
export { dispatchParts, modelDispatch } from "./model-dispatch.js";
export { readSavedAgentHistory, savedAgentHistoryView, type PrologueSavedHistoryPort } from './adapters/prologue-recovery.js';
import { trustedOriginalInput } from "./material-instructions.js";
import { attachedImages } from "./material-instructions.js";
import { withPickedMaterials, type AgentMaterialReaders } from "./start-materials.js";
import { type ChildInformation, childInformation } from "./delegation-facts.js";
export { deliverSubagentAnswer, factualQuestion, questionInformation, verifiedAnswer } from "./delegation-facts.js";
import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import { callerTells, newsHere } from "./dispatch/news.js";
export * from "./dispatch/index.js";
import { backgroundReturnGuard, sessionBinding, subagentExecution, waitedWith } from "./run-start.js";
import { keptFor, type PartKeeper } from "./dispatch/kept.js";
import { conversationAbove, conversationsAbove, type ConversationTree } from "./above.js";
import { PROLOGUE_RUNTIME_ID } from "./adapters/prologue.js";
import { within } from "./within.js";
import { takenFor } from "./dispatch/hand-over.js";
import { byPerson, nextOf, roundOfPart, workOfRounds } from "./dispatch/parts.js";
import type { PluginDispatches } from "./dispatch/plugin-scene.js";
import { askedNow } from "./dispatch/port.js";
import { agentErrors } from "./errors.js";
import { onDemandTextMaterial, planTextMaterial, parseAgentRunBudget, unreadMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { materialInstructions } from "./material-instructions.js";
import { conversationText } from "./material-instructions.js";
import type { AgentGoalCheckInput, AgentGoalCheckResult, AgentRoundMaterialsInput, AgentRoundMaterialsResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { turnContext } from "./turn-context.js";
import { ActionError, parseExactActionReferences, requireSynchronous, setOffByItself, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { importedCharacterInstructions } from "./run-prompts.js";
import type {
  AgentManifest,
  AgentPromptText,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionSkillRound, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { freezeRoundSkills, type AgentRoleSkillList, type AgentRoundSkillCatalog } from "./start-materials.js";
import type {
  AgentActionClient,
  AgentHostApi,
  AgentSessionRef,
  AgentRunHandle,
  AgentRunRef,
  AgentRunView,
  AgentRuntimeAdapter,
  AgentRuntimeCapabilityMatrix,
  AgentRuntimeDescriptor,
  AgentStartInput,
  AgentStartRequest,
  AgentSessionOwner,
  AgentSkillOwner,
  AgentFrozenCharacter,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CharacterChoiceRef, CharacterRoleRef } from "@molis-ai/molis-work-contracts/modules/characters";

import { AgentReviewQueue } from "./reviews.js";
import { freezeExecutionPlan, handsOut, STEP_TOOLS } from "./tool-catalog.js";
import {
  assertKnownRoleTools, assertMaySuggest, checkStartRole, checkStartSession, composeRolePrompts, missingRuntimeCapabilities,
  frozenActions, frozenGateway, frozenMcp, frozenCompaction, frozenSubagents, projectLayer, runDirectoriesOf, selectStartCharacter, startGuards, widensFrozen, worktreesFor,
  type ActionSource, type AgentHostWorktree, type AgentProjectGuidance,
} from "./run-start.js";

export { AgentReviewQueue, waitingPlace } from "./reviews.js";
export { askInQueue } from "./person-asks.js";
export { actionCancelledBeforeDispatch, asksEachTime } from "./adapters/prologue-action-invocation.js";
export { assertPluginReviewHeld, pluginOperationOf, type ReviewAuthority } from "./review-helpers.js";
export { mcpToolTarget } from "./review-decisions.js";
export type { ProloguePluginOperationPort } from "./adapters/prologue-plugin-operations.js";
export { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
export type { DelegationRefusal } from "./gateway-prompts.js";
export { GATEWAY_TOOLS } from "./gateway-prompts.js";
import { withRoundSkillHandles } from "./adapters/prologue-action-gateway.js";
export { withRoundSkillHandles };
export { fitsModelInput } from "./adapters/prologue-frozen.js";
export { COORDINATION_PROMPTS } from "./run-prompts.js";
export { SURFACE_PROMPTS } from "./run-prompts.js";
export { rolePromptDelivery } from "./adapters/prologue-model-switch.js";
export { promptBody, promptReadResult } from "./material-instructions.js";
export { hostSupplement, supplementMaterial, type RelayedWords } from "./material-instructions.js";
export { JUDGMENT_ANSWER, JUDGMENT_UNSURE, judgmentInput, judgmentResult, judgmentStructure, type AgentJudgment, type AgentJudgmentQuestion } from "./inference.js";
export { PARKED_ANSWER, ROLE_POINTER, TASK_POINTER, TEXT_MATERIAL_READER, RUN_PROMPTS, SKILL_BINDINGS, UNMARKED_IMAGES, READ_MATERIALS, CONTINUATION_RESUME } from "./run-prompts.js";
export { reviewText } from "./review-decisions.js";
export { isSkillSource, pickedTextMaterial, readPickedMaterials, saysArchived, saysNothing, skillSource, skillStands, type AgentMaterialReaders, type AgentPickFailure, type AgentPickRead, type AgentPickText, type AgentSubjectReader } from "./start-materials.js";
export type { AgentRoleSkillList, AgentRoundSkillCatalog } from "./start-materials.js";
export { roleWorksInFolder, type AgentHostWorktree } from "./run-start.js";
export { agentActions, capabilityDirectory, ROUND_CATALOGUE, roundCapabilities, roundRoles, roundDirectory, roundMethods, spaceText, unreadDirectory, subjectReaderDirectory, type RoundDirectoryId, type SpacePlugin, type SpacePlugins } from "./rounds/catalogue.js";
import { ROUND_CATALOGUE, roundCatalogue, type SpacePlugins } from "./rounds/catalogue.js";
import { type AgentDeclaration, completed, standingRole, withDefaults } from "./rounds/declaration.js";
export { mayGoOnAlone, withDefaults, type AgentConversationRules, type AgentDeclaration } from "./rounds/declaration.js";
export type { SuppliedWords } from "./agent-actions.js";
import { picksOf } from "./rounds/going-on.js";
export { goOn } from "./rounds/going-on.js";
import { roundLookups, roundMemory } from "./rounds/memory.js";
import { WORK_POLICIES } from "./run-prompts.js";
export { WORK_POLICIES };
export { ASSIGNMENT, TASKBOARD_PROMPT } from "./run-prompts.js";
export { ROLE_SKILLS_PROMPT } from "./run-prompts.js";
export { AGENT_RUNTIME, AGENT_TOOLS, changesFiles, SURFACE_TOOLS } from "./tool-catalog.js";
export { prologueModelConfiguration, prologueProtocolFor, type ModelWireTraits, type ResolvedModelSelection } from "./model-dispatch.js";
export { listProviderModels, type ListedModel, type ModelListSend } from "./model-list.js";
export { registerAgentHostCapabilities } from "./capability-registration.js";
export type { AsideMaterial } from "./capability-registration.js";
export { namedSkills, type TurnContextStarter } from "./turn-context.js";
export { sessionSubagentExecution, subagentExecution } from "./run-start.js";
export { reviewProposalVersion } from "./review-decisions.js";
export { WorkDelegationStore, workDelegationKey } from "./delegations.js";
export { PROLOGUE_RUNTIME_ID } from "./adapters/prologue.js";
export { describeManagedBillingTask, withManagedBillingTask, withManagedBillingPurpose } from "./adapters/prologue-billing-task.js";
export { createPrologueNodeAdapter } from "./adapters/prologue-node.js";
export { programWarden } from "./adapters/program-warden.js";
export { createMcpClient, MCP_PROGRAMS_HOME_STORE, mcpProgramFolders } from "./adapters/mcp-client.js";
export { onRoundStopped } from "./adapters/prologue-round-over.js";
export { runtimeFailureClass, usageFactDetail } from "./adapters/prologue-effects.js";
export { screenModelMaterial } from "./adapters/prologue-common.js";
export { boundReferenceKinds, type ReferenceKindCandidate, type ReferenceKindProblem, type ReferenceKindsFor } from "./adapters/prologue-model-switch.js";
export { resolveModelHostname } from "./adapters/node-model-dns.js";
export type { PrologueUsageReceipt } from "./adapters/prologue-stream.js";
export type { PrologueNodeAdapterOptions } from "./adapters/prologue-node.js";
export type { PrologueModelConfiguration } from "./adapters/prologue.js";

/** The round its calls are made for: what `AgentStartAuthority.actions` writes on them, each part the Host's own word. */
export interface AgentRoundCalls {
  /** Asked before each call: the round's role may still be used. */
  validate?: () => void | Promise<void>;
  session?: AgentSessionRef;
  /**
   * The round's frozen consumer and named list, written on the Host's own calls to `system.skills` for this round
   * (`ActionCallContext.skill_round`, specs/archive/capability-pack/contract-design.md §2.3) and on no other action's call.
   */
  skillRound?: ActionSkillRound;
  /** The round's memory recipe: its scene and bound spaces travel with its tool calls, so a memory action inside it is held to the same scene. */
  memory?: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory, "current_scene" | "spaces"> | null;
  /** Whose work the round is, and what set that off (`ActionCallContext.pieces_of_work`): all of it, none when empty, whatever call happens to have the round made. */
  pieces_of_work?: AgentStartAuthority["pieces_of_work"];
  /** How a plugin reads what the turn knows of the person's work (`ActionCallContext.context_reader`); a child started in the turn is given the same. */
  context?: import("@molis-ai/molis-work-contracts/platform/plugin-context").PluginContextReader;
}

/** A session names the role its rounds run as when it names one at all: that role must be the plugin's own. Where it works is each round's. */
function assertSessionCreation(input: import("@molis-ai/molis-work-contracts/services/agent-host").AgentCreateSessionRequest, authority: AgentStartAuthority): void {
  // A session is where the caller's declared roles run: a caller that declares none has nothing to run in one.
  if (!authority.manifest.roles.length) throw agentErrors.role_not_declared("Plugin declares no agent roles", { key: "common.error.invalid" });
  if (input.role_id !== undefined && !authority.manifest.roles.some(row => row.role_id === input.role_id)) throw agentErrors.role_not_declared(`Plugin did not declare role ${input.role_id}`, { key: "common.error.invalid" });
}

export interface AgentStartAuthority {
  childSlot?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["childSlot"];
  /**
   * The Host's word that the round may use the side panel's browser and the computer, under the person's own switches for them; no start
   * request can ask for it. It is asked again before each look and act (`AgentFrozenRole.side_panel`).
   */
  sidePanel?: () => boolean;
  /** Who starts this round: the person, or a job of the plugin with nobody there, which gets the side panel only as it goes on from a round that had it. */
  startedBy?: "person" | "job" | "telling";
  /** Nobody is there where the plugin has this round start. What the platform has go on from a wait is as the round that waited was, and what it starts for a part as the round that handed that out. */
  nobody_there?: true;
  /** Throws once the person does not let the plugin start rounds: asked beside `assertBeforeStart` for all that has it work, and never for a stop. */
  assertMayStart?(): void;
  /** The platform starts it, in a conversation it has go on (`AgentStartExecution.goes_on`). */
  goes_on?: AgentRunView["frozen"]["goes_on"];
  /** The person's pick of a role that round was put together with (`pickedSince`). Left out, it is the one there is as the start is asked for. */
  saw_pick?: string | null;
  /** The round answers one call of the plugin's (`services.agents`, a role that only reads or reports) and is all of it: it asks nobody, leaves nothing waiting, and nothing goes on from it. */
  one_call?: true;
  /** Whoever handed this round's work over tells the person these things of it itself (`frozen.caller_tells`). One that goes on from a wait, or takes up the answer to its question, has that from there. */
  caller_tells?: readonly import("@molis-ai/molis-work-contracts/platform/actions").WorkExecutorTelling[];
  /** Whose work the call that starts this round is for (`ActionCallContext.pieces_of_work`). Where it is for none, a round that goes on from another, or takes up the answer to its question, has that from there. */
  pieces_of_work?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["pieces_of_work"];
  /** The person gave the round's folder to it alone: what it hands out has none (S-assistant-round-folder). */
  folder_for_round_only?: true;
  /** Told the conversation of a start that was checked, before the round is given anything: what the Host holds of it is so by then. Failing ends the start. */
  conversationOpened?(sessionId: string): void;
  /** Throws once the person took one of these memories back from this round, which looked them up (`roundLookups`). */
  assertMemories?(round: { session_id: string; spaces: readonly string[]; for_plugin?: string; character?: { id: string; title: string } }, memoryIds: readonly string[]): void;
  /** What the person took back since the conversation's last round (`AgentToolActivity.undos`), with the session it goes on from. `told`: the round that hears of it has started. */
  undone?(session_ids: readonly string[]): { readonly title: string; readonly text: string; told(): void } | undefined;
  /** Original text from the protected Host entry/current Action, never a plugin's start DTO. */
  original_input?: Omit<import("@molis-ai/molis-work-contracts/platform/actions").HostOfferedOriginalInput, "action">;
  /** Starter-supplied page, selection, open object, or work subject for non-Assistant rounds (`turnContext`). */
  turn_context?: import("./turn-context.js").TurnContextStarter;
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
  assertBeforeDispatch?(purpose?: "stop-record"): void;
  /** Aborted synchronously on caller revocation or plugin disable to stop the live SDK run immediately (`C-09`). */
  revocationSignal?: AbortSignal;
  /** Told as the round is handed to the runtime, after every check made before the hand-off (`AgentStartExecution.handing`). */
  handing?(): void;
  /** Host-delivered child question pending IDs included in this round's opening materials, for durable delivery receipts. */
  delivered_questions?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["delivered_questions"];
  /** Stable work identity resolved by the protected work owner. The request carries no such authority. */
  delegation?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["delegation"];
  /** The original activation, used only after the runtime verified the session and selected role. */
  sessionInstallation?: {
    readonly generation: string;
    childSlot?(child: string, subject: NonNullable<AgentStartAuthority["delegation"]>["subject"], grant: {
      readonly version: string; assertCurrent(): void;
    }): ReturnType<NonNullable<AgentStartAuthority["childSlot"]>>;
  };
  /**
   * Reads one of the caller's own conversation attachments as a picture (its installation, its project or the Home), from the
   * platform's material service. Absent: the caller cannot bring pictures.
   */
  attachmentImage?(ref: import("@molis-ai/molis-work-contracts/platform/project-materials").MaterialRef): Promise<{ media_type: string; bytes: Uint8Array }>;
  /** Reads text the caller keeps for the round but did not send with it (`AgentStartExecution.readHeldText`). Only an in-process Host caller has one. */
  readHeldText?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["readHeldText"];
  /**
   * Reads the person's picks for the round (`AgentStartInput.materials`), and the picks it checks for a later one (`agent.materials.check`),
   * as the caller itself reads them: its own call, grants and installation, never the round's and never wider. Absent: the caller cannot
   * bring picks, and a start or check with any is refused.
   */
  materialReaders?: AgentMaterialReaders;
  /**
   * Reads a source again as the caller reads it now, for a text that repeats it (`AgentTextMaterial.quotes`): an answer says it still
   * stands, whatever it says; a refusal that it does not. Absent: no source can be asked for, and a text that repeats one goes.
   */
  sourceStands?(ref: import("@molis-ai/molis-work-contracts/platform/project-materials").MaterialRef): Promise<unknown>;
  /** Current runtime grants, resolved by Host; selecting a tool grants nothing. */
  /** The trusted guard must run again at dispatch, including after the Host queue. */
  /** The round's actions, as the Host grants them now. Without `round`, what the caller may do outside any round (a listing). */
  actions?(runtimeId: string, round?: AgentRoundCalls): Promise<AgentActionClient>;
  /** Host-bound: the role a new choice gets now (Characters refuses one turned off); browser/plugin-supplied bodies are never authority. */
  resolveCharacter?(choice: CharacterChoiceRef, actorId: string): AgentFrozenCharacter;
  /** Host-bound: a fixed version as it was saved, or a throw when it can no longer be read (member removed, original deleted). */
  readCharacter?(ref: CharacterRoleRef, actorId: string): AgentFrozenCharacter;
  /** The roles of the caller's space as they are now: what a round may hand a part of its work to. */
  roles?(): import("@molis-ai/molis-work-contracts/modules/characters").CharacterRoleCatalog;
  /** Host only: the round that handed this work out, as it was frozen. This one works within it (dispatch/plugin-scene.ts). */
  within?: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentFrozenStart, "host_tools" | "execution">;
  /** The space's plugins, as the round's catalogue names them. Given for a plugin's rounds; the Assistant still lists its own. Throws when they cannot be read now, as `connectedServices` does. */
  space?(): SpacePlugins;
  /** The services the person has a working account of, by service id: a service with none is not said to be in the space. */
  connectedServices?(): ReadonlySet<string>;
  /** The Plugin's own Agent block. A role outside it can never start. */
  manifest: AgentManifest;
  /**
   * The directories a round or session of this Plugin may work in without asking the Host again, already realpath-verified: the project's
   * read-write folders (batch 113 D-10, SSC-15). A folder the person set read-only is never among them; the Host's worktrees are read by `worktrees`.
   */
  authorizedDirectories: readonly string[];
  /** A single Host-checked read root for this start only. Never counts as an execution or stdio directory. */
  readFolder?: { canonical_path: string; workspace_id: string };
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
    /** Even a writable directory needs the person's decision on each proposed change, and on each run of the check they set to follow it. */
    review_each_change?: true;
  };
  /** The Host's own worktrees of the default directory, verified now: the only other places a round may work in. */
  worktrees?(): Promise<readonly AgentHostWorktree[]>;
  /**
   * Makes a read-write folder on disk if it is a default location not made yet (specs/shared-sources-and-surfaces §3 「碰磁盘的调用方」).
   * Called once a round or a stdio MCP server is to start in it, after its directory was checked; listing or reading makes
   * nothing. Absent, the folder is taken to be there.
   */
  prepareFolder?(canonicalPath: string): Promise<void>;
  /**
   * Prompt bodies shipped in the Plugin package. The Host composes the role's
   * prompts from these; an adapter never invents one.
   */
  prompts?: readonly PromptDefinition[];
  /** A Host-owned settings snapshot for one declared internal base. Never taken from the package or the start request. */
  base_settings?: { readonly declaration: PromptDefinition; readonly body: string };
  /** The shared Skill catalog for this round, bound by the Host (`system.skills`); absent, a round that chooses a Skill does not start. */
  skillCatalog?: AgentRoundSkillCatalog;
  /** Lists the Skills the round's role works with, read as the round's own `system.skills` calls are; absent, the round lists none. */
  roleSkills?: AgentRoleSkillList;
  /** Whose MCP servers a round of this Plugin may use: this project's, this Plugin's. */
  mcp_owner?: AgentSkillOwner;
  /**
   * Fixed directives for this start alone. Placed in the dynamic tail, before the language and never inherited by a child. One that comes
   * or goes there makes many services read the whole conversation again, so what goes with a task of the Host's own is `task_instruction`.
   */
  round_instructions?: readonly OwnedPrompt[];
  /** The Host wrote this round's task itself, as data (a wait that ended, a result handed back): what to do with it, said ahead of it in the same message. */
  task_instruction?: OwnedPrompt;
  /** Body locations from the Host's scoped reads. These never come from an AgentStartRequest. */
  prompt_materials?: readonly PromptMaterial[];
  executor_task?: TaskPromptDelivery;
  /**
   * The language this round replies in, with the language's own name. Only the Host gives it, like `call_id`: no start request carries a
   * language, so a Plugin cannot set it. The Agent Host says it in its one fixed sentence (`replyLanguageLine`), and the language is
   * written into the round's frozen record (`frozen.reply_locale`).
   */
  reply_language?: { locale: UiLanguageTag; name: string };
  /**
   * The platform memory for this run, recalled by the Host for this consumer (the switches and scopes are the Host's).
   * Absent or null: the run is given no memory.
   */
  memory?(task: string, context: { session_id: string; character?: { character_id: string; title: string } }): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory | null>;
}

/** The Home's prompt register, as a round reads it: the text each prompt runs with now, the person's version when they edited it. */
export interface AgentPromptResolver {
  /** `declared` is the calling installation's own declaration. A prompt its owner never registered is refused, declared or not. */
  inForce(ownerId: string, promptId: string, declared?: PromptDefinition): { readonly body: string; readonly use: PromptUse };
  recordUse(use: PromptUse, caller: string, call_id?: string): void;
}

/**
 * Agent Runtime registry and start authority.
 *
 * The Host decides what may run before any Runtime is asked: the role must be
 * declared, the Runtime must really support what that role needs, and the
 * directory must be one the Host authorized. An adapter reports facts and
 * executes approved work; it never widens its own authority.
 */
type Installation = Omit<import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionOwner, "actor_id">;
const installationKey = ({ project_id, plugin_id, install_id }: Installation) => JSON.stringify([project_id, plugin_id, install_id]);

export class AgentHost implements AgentHostApi {
  readonly #adapters = new Map<string, AgentRuntimeAdapter & { readonly delegations?: import("./delegations.js").WorkDelegationStore }>();
  readonly reviews: AgentReviewQueue;

  /** The Home's prompt register, read when a run starts. A Host without a register cannot run any prompt. */
  readonly #prompts: AgentPromptResolver | undefined;
  /** The project layer's source, read when a run starts. */
  readonly #projectGuidance: AgentProjectGuidance | undefined;
  readonly #parts: PartKeeper | undefined;
  readonly #keptFromAi: ((projectId: string, subject: ActionSubject) => boolean) | undefined;

  constructor(options: { prompts?: AgentPromptResolver; projectGuidance?: AgentProjectGuidance; /** Whether the person keeps this object of that project from AI now (`AgentStartExecution.keptFromAi`). */ keptFromAi?(projectId: string, subject: ActionSubject): boolean; /** Whom a round needs up for it (`dispatch/kept.ts`). */ parts?: PartKeeper } & (
    | { reviews: AgentReviewQueue; permissions?: import("@molis-ai/molis-work-contracts/platform/permissions").UnifiedPermissionService }
    | { reviews?: undefined; permissions: import("@molis-ai/molis-work-contracts/platform/permissions").UnifiedPermissionService })) {
    if (options?.reviews) {
      this.reviews = options.reviews;
      if (options.permissions) this.reviews.bindPermissions(options.permissions);
    } else {
      if (!options?.permissions) throw agentErrors.review_not_permitted("Agent host requires a permission service or a bound review queue", { key: "common.error.forbidden" });
      this.reviews = new AgentReviewQueue({ permissions: options.permissions });
    }
    this.#prompts = options.prompts;
    this.#projectGuidance = options.projectGuidance;
    this.#parts = options.parts;
    this.#keptFromAi = options.keptFromAi;
  }

  register(adapter: AgentRuntimeAdapter & {
    readonly delegations?: import("./delegations.js").WorkDelegationStore;
    bindChildPromptDispatch?(dispatch: ChildPromptDispatch): void;
  }): void {
    const runtimeId = adapter.descriptor.runtime_id;
    if (this.#adapters.has(runtimeId)) {
      throw agentErrors.runtime_duplicate(`Runtime ${runtimeId} is already registered`, { key: "common.error.invalid" });
    }
    // A child can continue after a restart, without starting its parent again. Keep the frozen version it actually sends.
    const register = this.#prompts;
    if (register) adapter.bindChildPromptDispatch?.((pluginId, role) => {
      const dispatch = promptDispatch(register, pluginId);
      modelPersona(role.execution, dispatch.select);
      dispatch.select(TASKBOARD_PROMPT);
      for (const { owner_id, prompt_id, layer, hash, user_revision, position } of role.prompts) {
        if (position === "round_tail") { dispatch.select(REPLY_LANGUAGE); continue; }
        // Only the separately owned project document uses a wrapper, the Agent Host's own (`projectLayer`). A plugin can declare its own project layer.
        if (layer === "project" && owner_id) {
          dispatch.add(register.inForce(owner_id, prompt_id, PROJECT_GUIDANCE).use);
          continue;
        }
        dispatch.add({ key: promptKey(owner_id ?? pluginId, prompt_id), hash, user_revision: user_revision ?? null });
      }
      return Object.assign(dispatch, { summary(promptId: string) {
        if (promptId === COMPACTION.prompt_id) return "";
        try {
          const { body, use } = register.inForce(pluginId, promptId);
          dispatch.add(use, promptId);
          return body;
        } catch (error) {
          // A plugin that has dropped its own words since leaves the platform's, as one that never declared any: the sub-task still goes on.
          if (error instanceof ActionError && error.code === "prompts.not_found") return "";
          throw error;
        }
      } });
    });
    this.#adapters.set(runtimeId, adapter);
  }

  descriptors(): AgentRuntimeDescriptor[] {
    return [...this.#adapters.values()]
      .map(adapter => structuredClone(adapter.descriptor))
      .sort((left, right) => compareCodeUnits(left.runtime_id, right.runtime_id));
  }

  /** Whether this runtime is up. */
  runs(runtimeId: string): boolean { return this.#adapters.has(runtimeId); }
  adapter(runtimeId: string): AgentRuntimeAdapter {
    const adapter = this.#adapters.get(runtimeId);
    if (!adapter) {
      throw agentErrors.runtime_unknown(`Runtime ${runtimeId} is not registered`, { key: "common.error.invalid" });
    }
    return adapter;
  }

  readonly #dispatches = new Map<string, PluginDispatches>();
  /** Host composition only: what the conversations of one running installation hand to each other, for as long as it runs. */
  bindDispatches(owner: Installation, dispatches: PluginDispatches, signal?: AbortSignal): void {
    const key = installationKey(owner);
    this.#dispatches.set(key, dispatches);
    signal?.addEventListener("abort", () => { if (this.#dispatches.get(key) === dispatches) this.#dispatches.delete(key); }, { once: true });
  }
  dispatches(owner: Installation): PluginDispatches | undefined { return this.#dispatches.get(installationKey(owner)); }

  /**
   * What there is to tell the person of that conversation now and is for whoever handed its work over to tell. As its plugin may go on with it, where
   * that is up; of one that sleeps or is off, by its record.
   */
  async newsForCaller(session: AgentSessionRef): Promise<WorkExecutorNews | null> {
    const adapter = this.adapter(session.runtime_id), { owner } = await adapter.readSession(session), scene = this.dispatches(owner);
    if (scene) return scene.newsForCaller(session.session_id);
    const told = await newsHere(adapter, owner.project_id, session.session_id), tells = told && (await adapter.read(told.run)).frozen.caller_tells;
    return tells && callerTells(told.news, tells) ? told.news : null;
  }

  readonly #hearing = new Set<(run: AgentRunRef) => void>();
  /** Told of each round a runtime took, whoever's conversation it is in. */
  hearBegun(listener: (run: AgentRunRef) => void): () => void { this.#hearing.add(listener); return () => { this.#hearing.delete(listener); }; }

  get #tree(): ConversationTree {
    const { subagents, collaboration } = this.#adapters.get(PROLOGUE_RUNTIME_ID) ?? {};
    return { subagents, boards: collaboration?.boards };
  }
  /** The conversation this one works for (`conversationAbove`), by what is loaded; `allAbove`: each of them, the nearest first. */
  above(session_id: string): string | undefined { return conversationAbove(this.#tree, session_id); }
  allAbove(session_id: string): Promise<string[]> { return conversationsAbove(this.#tree, session_id); }
  /** The trees that work for a conversation and hold it for a write nobody knows the outcome of (`AgentRuntimeAdapter.unsettledBelow`). */
  async unsettledBelow(session_id: string): Promise<readonly string[]> { return await this.#adapters.get(PROLOGUE_RUNTIME_ID)?.unsettledBelow?.({ runtime_id: PROLOGUE_RUNTIME_ID, session_id }) ?? []; }
  /** What the runtime has on record of a conversation: whose it is, what it is called and what that plugin's page knows it by. */
  conversation(session_id: string) { return this.#tree.boards?.handouts.session(session_id); }

  /** A part another plugin does is held for the person after its round: the one that handed it out, which tells them, is up to hear of it. */
  async heldThere({ project_id: space, plugin_id }: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionOwner, "project_id" | "plugin_id">, session: AgentSessionRef): Promise<void> {
    const boards = this.adapter(session.runtime_id).collaboration?.boards;
    if (!boards || !this.#parts || !(await takenFor(boards, session.session_id))?.round) return;
    (await keptFor(boards, this.#parts.keepUp, session.session_id, { space, plugin_id, part: true }))?.release();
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
  availableRoles(runtimeId: string, declared: AgentManifest) {
    const manifest = withDefaults(declared), adapter = this.adapter(runtimeId), capabilities = adapter.descriptor.capabilities;
    return manifest.roles.map(role => {
      const role_id = role.role_id;
      const unavailable = (reason: string, code = "agent.capability_unavailable", text_key = "workbench.agent-host.error.role-unsupported", text_args?: ActionError["text_args"]) =>
        ({ role_id, available: false as const, code, reason, text_key, ...(text_args ? { text_args } : {}) });
      try {
        assertKnownRoleTools(role, manifest);
      } catch (error) {
        if (error instanceof ActionError) return unavailable(error.message, error.code, error.text_key, error.text_args);
        return unavailable("Role validation failed");
      }
      if (role.host_tools.some(handsOut) && capabilities.subagents === "unsupported") return unavailable("Runtime does not support this collaboration mode");
      const missing = missingRuntimeCapabilities(adapter, role.host_tools);
      return missing.length === 0 ? { role_id, available: true as const } : unavailable(`Runtime ${runtimeId} lacks ${missing.join(", ")}`);
    });
  }

  async createSession(runtimeId: string, input: import("@molis-ai/molis-work-contracts/services/agent-host").AgentCreateSessionRequest, authority: AgentStartAuthority) {
    const adapter = this.adapter(runtimeId);
    assertSessionCreation(input, authority);
    await authority.beforeStart?.();
    requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous");
    return adapter.createSession(input, { beforeStart: authority.beforeStart, assertBeforeStart: authority.assertBeforeStart });
  }

  /** Compact one of the caller's conversations now, the way its rounds are: in the platform's words and the plugin's own prompt in force, when it declares one. */
  async compactConversation(session: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionRef, pluginId: string, given: AgentStartAuthority, signal?: AbortSignal) {
    const authority = completed(given), adapter = this.adapter(session.runtime_id), wanted = authority.manifest.conversation.full.prompt_id;
    const definition = authority.prompts?.find(prompt => prompt.kind === "agent" && prompt.prompt_id === wanted);
    const own = definition && this.#prompts?.inForce(pluginId, definition.prompt_id, definition);
    const compaction = frozenCompaction(adapter, { manifest: authority.manifest,
      prompts: own ? [{ prompt_id: definition.prompt_id, body: own.body, hash: own.use.hash }] : [] });
    if (!compaction || !adapter.conversation) throw agentErrors.capability_unavailable("Runtime does not compact conversations", { key: "common.error.invalid" });
    await authority.beforeStart?.();
    requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous");
    const dispatch = promptDispatch(this.#prompts, pluginId, authority.call_id);
    if (own) dispatch.add(own.use);
    return adapter.conversation.compact(session, { ...compaction, prompt: compaction.prompt.body }, { ...(signal && { signal }),
      ...(authority.revocationSignal && { revocationSignal: authority.revocationSignal }), assertBeforeDispatch: () => authority.assertBeforeDispatch?.(), goneSources: goneFor(authority, session.runtime_id),
      beforeDispatch: modelDispatch(async () => (await authority.beforeDispatch?.()) ?? (() => undefined), dispatch.sent, dispatch.select) });
  }

  mcpLibrary(runtimeId: string, authority: AgentStartAuthority) {
    const library = this.adapter(runtimeId).mcpLibrary;
    if (!authority.manifest.mcp || !authority.mcp_owner || !library) throw agentErrors.capability_unavailable("Plugin or runtime does not support MCP", { key: "common.error.invalid" });
    return { library, owner: authority.mcp_owner };
  }

  /** A round of this conversation, for another that goes on from it. One it does not have is refused before anything of it is read. */
  async #roundOf(runtimeId: string, session: AgentSessionRef, run: AgentRunRef): Promise<AgentRunView> {
    const adapter = this.adapter(runtimeId);
    if (run.session_id !== session.session_id || !(await adapter.readSession(session)).runs.some(({ run_id }) => run_id === run.run_id)) throw agentErrors.run_unknown("Round not found in this conversation", { key: "common.error.invalid" });
    return adapter.read(run);
  }

  /** The role of a round that names none: the one that was said for it, else the last round's; else the one a new conversation starts as. */
  async #standingRole(runtimeId: string, session: AgentSessionRef, declared: AgentDeclaration): Promise<string> {
    const adapter = this.adapter(runtimeId), last = (await adapter.readSession(session)).latest_run?.frozen.role_id, handouts = adapter.collaboration?.boards?.handouts;
    return standingRole(declared, handouts && nextOf(handouts, session.session_id)?.role_id, last)?.role_id ?? "";
  }

  /**
   * Check the Host's own preconditions, then hand the request to the Runtime.
   * Nothing reaches an adapter until the role, capability and directory all pass.
   */
  async start(
    runtimeId: string,
    asked: AgentStartInput & AgentSessionOwner,
    given: AgentStartAuthority,
  ): Promise<AgentRunHandle> {
    const authority = completed(given);
    const originalDispose = authority.disposeDispatch;
    let disposed = false;
    // The authority object stays the caller's own (its checks read live state, such as a Character switched off mid-start);
    // only this once-only release is wrapped, and it is handed to the Runtime on its own.
    let kept: Awaited<ReturnType<typeof keptFor>> | undefined;
    const disposeDispatch = () => { if (!disposed) { disposed = true; originalDispose?.(); } };
    try {
    // Whose words they are is settled before any Runtime is asked for anything (S-18); those of a round the person queued are read with it, below.
    if (!asked.queued_wait_id) trustedOriginalInput(asked, authority.original_input);
    const saw_pick = authority.saw_pick === undefined ? (await picksOf(this.adapter(runtimeId), asked.session.session_id))?.picked?.id : authority.saw_pick;
    const role_id = asked.role_id ?? await this.#standingRole(runtimeId, asked.session, authority.manifest);
    let request: AgentStartRequest = { ...asked, role_id };
    // Words the person queued were theirs when they typed them, whoever starts the round once its turn comes.
    const queued = request.queued_wait_id ? await this.adapter(runtimeId).projectBoard?.queuedWords(request.session.session_id) : undefined;
    request = { ...request, original_input: queued ?? trustedOriginalInput(request, authority.original_input), continued_from: request.continued_from && structuredClone(request.continued_from), budget: parseAgentRunBudget(request.budget), execution_plan: freezeExecutionPlan(request) };
    // The person's picks are read now, under the caller's own authority, and join its materials where it put them.
    const picked = await withPickedMaterials(request, authority.materialReaders, authority.revocationSignal);
    request = picked.request;
    // What runs is the registered prompt as the person left it: their version when they edited it, otherwise the
    // default. Same id either way — the frozen record says which, and no text widens what the role may do.
    const callId = authority.call_id;
    const resolve = this.#prompts, dispatch = promptDispatch(resolve, request.plugin_id, callId);
    const uses = new Map<string, PromptUse>(), roundPrompts = new Set<string>();
    // What the round is asked, before any words of the Host's own on it.
    const { task } = request, lead = authority.task_instruction ?? (authority.goes_on === "wait" ? CONTINUATION_RESUME : undefined);
    const led = (prompt: OwnedPrompt, given: MaterialText, material_id: string | null): MaterialText => {
      if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
      const { body, use } = resolve.inForce(prompt.owner_id, prompt.prompt_id, prompt);
      dispatch.tagMaterial(material_id, 0, body.length, use);
      return joinMaterialText(body, "\n\n", given);
    };
    const leadWith = (prompt: OwnedPrompt) => {
      const { text, material_notice_offsets } = led(prompt, { text: request.task, material_notice_offsets: request.material_notice_offsets }, null);
      request = { ...request, task: text, material_notice_offsets };
    };
    if (request.resume_answer && lead !== PARKED_ANSWER) leadWith(PARKED_ANSWER);
    if (request.reask) leadWith(REASK_QUESTION);
    if (lead) leadWith(lead);
    // What the starter gives of how things are now is marked, so that a round the platform starts after it goes by it still.
    const resolvedTextMaterials = materialInstructions(request, authority, resolve, dispatch)
      .map(item => item.told_once || item.this_round_only || item.unread !== undefined ? item : { ...item, stands: true as const });
    const settings = authority.base_settings;
    if (settings && (!authority.prompts?.includes(settings.declaration) || settings.declaration.kind !== "agent"
      || settings.declaration.class !== "internal" || settings.declaration.layer !== "base" || !settings.body.trim())) {
      throw promptErrors.invalid("Settings must belong to a declared internal Agent base", { key: "common.error.invalid" });
    }
    const resolvePart = (prompt: PromptDefinition, owner_id?: string): AgentPromptText => {
      const layer = prompt.layer ? { layer: prompt.layer } : {};
      const origin = owner_id ? { owner_id } : {};
      if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
      const { body, use } = resolve.inForce(owner_id ?? request.plugin_id, prompt.prompt_id, prompt);
      uses.set(use.key, use);
      // As with confirmed project guidance, charge the registered default and freeze the actual settings text for this round.
      if (owner_id === undefined && settings?.declaration === prompt) {
        return { prompt_id: prompt.prompt_id, body: settings.body, hash: promptHash(settings.body), ...layer };
      }
      return { ...origin, prompt_id: prompt.prompt_id, body, hash: use.hash, ...layer, ...(use.user_revision === null ? {} : { user_revision: use.user_revision }) };
    };
    const declared = authority.prompts?.filter(prompt => prompt.kind === "agent") ?? [];
    const guidance = this.#projectGuidance ? await this.#projectGuidance(request.project_id) : [];
    // The project's rules could not be read: the round says it lacks them instead of working as if there were none.
    if (!guidance) resolvedTextMaterials.push(unreadMaterial("project-guidance", "Project guidance"));
    const promptAuthority = { manifest: authority.manifest, project_prompts: projectLayer(guidance ?? []), reply_language: authority.reply_language,
      follows: new Set(declared.filter(p => p.reply_language === "follow").map(p => p.prompt_id)),
      policies: authority.manifest.work_policies ? WORK_POLICIES.map(p => resolvePart(p, p.owner_id)) : [],
      prompts: declared.map(prompt => resolvePart(prompt)), ...(resolve ? { assignment: resolvePart(ASSIGNMENT, ASSIGNMENT.owner_id) } : {}) };
    const adapter = this.adapter(runtimeId);
    if (authority.delegation && !this.workDelegations(runtimeId)) throw agentErrors.capability_unavailable("Runtime has no work delegation service", { key: "common.error.invalid" });
    const worktrees = await worktreesFor(authority, request.directory);
    const { role, place } = checkStartRole(adapter, runtimeId, request, authority, worktrees);
    const session = await adapter.readSession(request.session);
    checkStartSession(session, request, runtimeId);
    authority.conversationOpened?.(session.session.session_id);
    // A session that took a conversation over starts without its history: the round may read what was said and done before it.
    const { continues } = session;
    if (continues) resolvedTextMaterials.push(onDemandTextMaterial({ material_id: `conversation-${continues.session_id}`,
      title: "Earlier in this conversation", text: await conversationText(adapter, continues) }));
    const { delegation, childSlot } = sessionBinding(this, authority, session, role.role_id);
    const { character, execution, hostTools: heldTools } = selectStartCharacter(role, request, authority);
    // One of a single call of the plugin's ends with its answer: it leaves nothing waiting, and nobody opens it to answer a question there.
    const characterTools = authority.one_call ? heldTools.filter(tool => tool !== "board-wait" && tool !== "ask-user") : heldTools;
    if (request.background_wait_id && (request.queued !== "leave" || request.queued_wait_id || request.resume_answer || request.original_input || request.continued_from))
      throw agentErrors.capability_unavailable("A background return cannot take personal input", { key: "common.error.invalid" });
    const checkReturn = request.background_wait_id ? await backgroundReturnGuard(adapter, session, request.background_wait_id, childSlot) : undefined;
    if (checkReturn?.origin) request = { ...request, continued_from: checkReturn.origin };
    // A round of a plugin's conversation hands work to roles and is told what came back, whichever plugin it is (dispatch/plugin-scene.ts). One that
    // belongs to a single call has nobody to tell later.
    const { session_id } = session.session, handouts = adapter.collaboration?.boards?.handouts, asked_in = request.resume_answer?.run_id;
    const handed_from = handouts?.session(session_id)?.handed_from, stamped = authority.original_input;
    // What the Host itself had begin there is that, whatever the plugin says it goes on from: it cannot borrow a round of the person's for it.
    if (handed_from?.taken_as && stamped?.written_by === "host" && !request.original_input) {
      const { input_id, text, written_by, occurred_at } = stamped;
      request = { ...request, original_input: { input_id, text, written_by, occurred_at }, continued_from: undefined };
    }
    // In a conversation that was handed work, whose a round is goes by whose words are on record for it: one that takes up an answer goes on from the round that asked.
    if (handed_from && !request.original_input && !request.continued_from && session.runs.some(({ run_id }) => run_id === asked_in)) request = { ...request, continued_from: { session_id, run_id: asked_in! } };
    const opens = { original: request.original_input, from: request.continued_from?.run_id }, part = handouts !== undefined && roundOfPart(handouts, session_id, opens);
    // What another plugin's conversation handed over opens like what a role is handed (dispatch/plugin-scene.ts), whichever plugin starts it.
    if (part && !lead && request.original_input?.written_by === "host") leadWith(ASSIGNMENT);
    const handing = request.action_gateway ? await this.dispatches(session.owner)?.round(session.session, part, characterTools.some(handsOut) && !authority.one_call, () => questions) : undefined;
    if (handing) resolvedTextMaterials.push(...handing.materials);
    const undone = authority.undone?.([session_id, ...session.continues ? [session.continues.session_id] : []]);
    if (undone) resolvedTextMaterials.push(planTextMaterial({ told_once: true, material_id: HOST_MATERIALS.undone, title: undone.title, text: undone.text }));
    const done_when = handouts?.session(session_id)?.done_when;
    if (done_when !== undefined && !byPerson(handouts!, session_id, opens)) resolvedTextMaterials.push(planTextMaterial({ material_id: "done-when", title: "What counts as done", text: done_when }));
    // What whoever started it tells the person of what goes on from it stays theirs to tell: as a wait of it is over, also where the person did not let
    // it wait, or as it takes up an answer. One that the person has go on after it was over is theirs, and nobody follows it for whoever handed over the work before it.
    const caller_tells = authority.caller_tells ?? ((authority.goes_on || request.resume_answer) && request.continued_from && (await this.#roundOf(runtimeId, request.session, request.continued_from)).frozen.caller_tells);
    // So is whose work it is: what it changes was changed for that, however many rounds it takes (S-partition-wake-scope).
    const goes_with = authority.pieces_of_work?.length ? authority.pieces_of_work : handouts ? workOfRounds(handouts, session_id, authority.goes_on === "wait" ? await waitedWith(adapter, session, opens.from) : [opens.from ?? asked_in]) : [];
    // Whatever the plugin says such a round goes on from, or answers. One the person queued is theirs whenever its turn comes.
    const pieces_of_work = authority.nobody_there && authority.goes_on !== "wait" && !queued ? setOffByItself(goes_with) : goes_with;
    const { validateCharacter, assertBeforeStart: checkStart, beforeStart, beforeDispatch, assertBeforeDispatch } = startGuards(authority, character, request);
    const assertBeforeStart = () => { checkStart(); checkReturn?.check(); handing?.check(); };
    if (request.execution_plan && STEP_TOOLS.some(tool => !characterTools.includes(tool))) {
      throw agentErrors.role_execution_exceeded("Character does not allow plan reporting", { key: "workbench.agent-host.error.plan-tools" });
    }
    // A round going on from where an earlier one stopped is given the Host's own record of that round (continuation-facts.ts).
    if (request.resume === "from-stop") {
      const record = await stoppedRoundMaterial({ adapter, reviews: this.reviews }, request, session, characterTools.includes(SUBMIT_RESULT_TOOL) && Boolean(role.result_schema));
      resolvedTextMaterials.push(planTextMaterial({ ...record, ...led(STOPPED_ROUND, { text: record.text }, record.material_id) }));
    }
    // A round without a plan of its own keeps the board tools its role grants: it reads the project's board, and reads and
    // reports on steps handed to its session, even ones handed while it runs. The Host's board hook allows nothing else.

    // Freeze the role here, from the Plugin's own declarations, so the adapter
    // receives exactly what it is allowed to run instead of resolving it itself.
    // The round's Skills, in one catalog read (§3.4); who reads them is the round's consumer, the starting plugin's scene (§2.3).
    const skillConsumer = authority.skillCatalog?.consumer ?? "agent";
    const resolvedSkills = await freezeRoundSkills({ selected: request.skills ?? [], catalog: authority.skillCatalog, consumer: skillConsumer,
      unsupported: adapter.descriptor.capabilities.skills === "unsupported" });
    const skills = resolvedSkills.map(({ connections: _connections, resources: _resources, ...skill }) => skill);
    const bindings = resolvedSkills.flatMap(({ ref, connections, resources }) => connections || resources ? [{ ref, connections, resources }] : []);
    if (bindings.length) resolvedTextMaterials.push(planTextMaterial({
      material_id: HOST_MATERIALS.bindings, title: "Skill connections and resources",
      ...led(SKILL_BINDINGS, { text: JSON.stringify({ source: "skill-bindings", bindings }) }, HOST_MATERIALS.bindings), quotes: bindings.map(({ ref }) => skillSource(ref)),
    }));
    const actionRefs = parseExactActionReferences(request.action_tools ?? []);
    if (request.action_gateway && actionRefs.length) throw agentErrors.capability_unavailable("Action gateway and individual actions are mutually exclusive", { key: "common.error.invalid" });
    // The Skills the round's role works with (its declaration's, then its Character's): listed for the round to read when its task
    // needs one, under the same catalog rules as its own picks. A round the person asked to run without automatic Skills lists none.
    const assembled = assembledSkills(role.skills, character?.skills);
    const roleSkills = assembled.length && request.auto_skills !== false && authority.roleSkills
      ? (await authority.roleSkills(skillConsumer, assembled)).filter(entry => entry.assembled && entry.availability.available) : [];
    // The catalog reads the Host adds for them are not a Character's tool picks, so its tool list does not refuse them; the catalog decides each read.
    const roleSkillReads: ExactActionReference[] = [];
    if (roleSkills.length) {
      if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
      const listed = roleSkillsMaterial(roleSkills, resolve.inForce(ROLE_SKILLS_PROMPT.owner_id, ROLE_SKILLS_PROMPT.prompt_id, ROLE_SKILLS_PROMPT), dispatch.tagMaterial);
      resolvedTextMaterials.push(listed.material);
      if (!request.action_gateway) for (const ref of listed.actions) {
        if (!actionRefs.some(item => sameActionReference(item, ref))) { actionRefs.push(ref); roleSkillReads.push(ref); }
      }
    }
    assertMaySuggest(characterTools, execution);
    const memory = authority.memory ? await authority.memory(task, { session_id: session.session.session_id, ...(character ? { character: { character_id: character.character_id, title: character.title } } : {}) })
      .catch(() => { resolvedTextMaterials.push(unreadMaterial("memory", "Memory")); return null; }) : null;
    // What the round's own tool calls to `system.skills` read as: the frozen consumer and named list (§2.3). Only the Host's calls carry it,
    // and only where the composition asks for `system.skills`; a tool call into any other plugin's action never does (§2.6, S-skill-delegation).
    const skillRound: ActionSkillRound = { consumer: skillConsumer, named: structuredClone(authority.skillCatalog?.named ?? []),
      ...(assembled.length ? { assembled } : {}),
      // This round's number for the catalog's count of its own picks (SKL-02), and the person's 「这次不用技能」 when they asked for it.
      round: randomUUID(), ...(request.auto_skills === false ? { auto: false as const } : {}) };
    const context = turnContext({ adapter, request, session, character, picks: picked.picks, skillRound, replyLanguage: authority.reply_language?.locale, starter: authority.turn_context });
    const source: ActionSource = { adapter, runtimeId, authority, execution, validateCharacter, round: { session: session.session, skillRound, memory, context, pieces_of_work } };
    const actions = await frozenActions(source, actionRefs, character, roleSkillReads);
    let gateway = request.action_gateway ? await frozenGateway(source, character, characterTools.some(handsOut)) : undefined;
    if (gateway && handing?.delegate) gateway = { ...gateway, client: { ...gateway.client, delegate: handing.delegate } };
    // What a plugin's round may use, told by the platform: the caller declares nothing and lists nothing (decision 118).
    const catalogue = gateway && authority.space && resolve ? await roundCatalogue(gateway.client, { space: authority.space, connectedServices: () => authority.connectedServices?.() ?? new Set(), autoSkills: request.auto_skills !== false, operate: gateway.operate, roles: async () => handing?.roles?.(),
      known: [...authority.skillCatalog?.named ?? [], ...request.skills ?? []], instruction: resolve.inForce(ROUND_CATALOGUE.owner_id, ROUND_CATALOGUE.prompt_id, ROUND_CATALOGUE), tag: dispatch.tagMaterial }) : undefined;
    if (gateway && catalogue) {
      const kept = memory ? await roundMemory(gateway.client, session.owner.project_id || null) : undefined;
      gateway = { ...gateway, client: { ...withRoundSkillHandles(gateway.client, catalogue.handles), ...(kept ? { memory: kept } : {}) } };
      resolvedTextMaterials.unshift(...catalogue.materials);
    }
    const lookups = roundLookups(memory ? ids => authority.assertMemories?.({ session_id: session.session.session_id, spaces: memory.spaces, ...(memory.for_plugin ? { for_plugin: memory.for_plugin } : {}), ...(character ? { character: { id: character.character_id, title: character.title } } : {}) }, ids) : undefined);
    if (gateway?.client.memory) gateway = { ...gateway, client: { ...gateway.client, memory: lookups.through(gateway.client.memory) } };
    const { mcp, sources } = await frozenMcp(request, execution, character, characterTools, () => this.mcpLibrary(runtimeId, authority));
    // What the plugin gives each round to read, asked under the round's own grant. A failure costs the round that and says so, as with its catalogue; it stops nothing.
    const { conversation: rules } = authority.manifest;
    const materialsOf = ownAction<AgentRoundMaterialsInput, AgentRoundMaterialsResult>(source, request, rules.materials_action);
    // What the round it goes on from was for may be renewed where the person changed it themself since; else that round's own stands (S-continuation-start).
    const from = authority.goes_on && request.continued_from, held = materialsOf && from ? (await this.#roundOf(runtimeId, request.session, from)).frozen.text_materials
      .flatMap(({ must_hold, material_id: id, source_version_uuid: version_uuid }) => must_hold ? [{ id, ...(version_uuid ? { version_uuid } : {}) }] : []) : [];
    if (materialsOf) resolvedTextMaterials.push(...await within(MATERIALS_MS, signal => materialsOf({ session: session.session, role_id: role.role_id, task, ...(from ? { goes_on: { from, held } } : {}) }, signal))
      .then(({ materials }) => materials.map(({ id, title, text, material_notice_offsets, quotes, renews }, at) => renews && held.some(one => one.id === id)
        ? { ...planTextMaterial({ material_id: id, title, text, ...(material_notice_offsets ? { material_notice_offsets } : {}), source_version_uuid: renews.version_uuid, must_hold: true, ...(quotes ? { quotes } : {}) }), stands: true as const }
        : planTextMaterial({ material_id: `${HOST_MATERIALS.plugin}${id}${materials.findIndex(other => other.id === id) < at ? `.${at}` : ""}`, title, text, ...(quotes ? { quotes } : {}) })))
      .catch(() => [unreadMaterial(HOST_MATERIALS.plugin, "Materials from the plugin")]));
    const compaction = frozenCompaction(adapter, promptAuthority);
    const { subagents, hostTools } = frozenSubagents(adapter, role, execution, request, { ...promptAuthority, folder_for_round_only: authority.folder_for_round_only }, characterTools);
    const back = new Map([...checkReturn?.parts ?? [], ...handing?.returned ?? []].map(part => [part.child_run.run_id, part]));
    const questions: ChildInformation | undefined = back.size && subagents?.length && hostTools.includes("dispatch-subagent")
      ? await childInformation(this, authority, session, [...back.values()]) : undefined;
    // Each question wakes the conversation once, so a round it goes on with by itself has heard all of them. One the person starts has heard what it is told: in a mode that uses no helpers, the question is still to come.
    const heard = [...authority.delivered_questions ?? [], ...(handing ? askedNow(handing) : []).filter(id => authority.startedBy !== "person" || questions?.works.some(({ information }) => information.pending_id === id))];
    if (questions) resolvedTextMaterials.push(planTextMaterial({
      material_id: HOST_MATERIALS.questions, title: "Subtask information requests",
      text: JSON.stringify({ source: "subtask-questions", works: questions.works }),
    }));
    const directories = runDirectoriesOf(authority, place);
    const characterSkillIds = request.character_skill_ids === undefined ? undefined : [...request.character_skill_ids];
    if (characterSkillIds && !character?.import_snapshot && characterSkillIds.length) throw agentErrors.capability_unavailable("Imported skill selection requires a character with imported skills", { key: "workbench.agent-host.error.import-required" });
    const prompts = composeRolePrompts(role, promptAuthority);
    // Compaction has its own dispatch. A retry never spends a prompt twice.
    for (const prompt of prompts) {
      if (prompt.position === "round_tail") dispatch.select(REPLY_LANGUAGE);
      else if (prompt.layer === "project" && prompt.owner_id) {
        if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
        dispatch.add(resolve.inForce(prompt.owner_id, prompt.prompt_id, PROJECT_GUIDANCE).use);
      } else roundPrompts.add(promptKey(prompt.owner_id ?? request.plugin_id, prompt.prompt_id));
    }
    const tailAt = prompts.at(-1)?.position === "round_tail" ? prompts.length - 1 : prompts.length;
    const instructions = [...authority.round_instructions ?? []];
    if (character?.import_snapshot && !instructions.includes(CHARACTER_IMPORT)) instructions.push(CHARACTER_IMPORT);
    // What holds for every round of the role. What the Skills chosen for this one need is said with them.
    if (!instructions.includes(SKILL_BINDINGS) && (catalogue?.bindings
      || roleSkills.some(entry => entry.resources.length > 0 || entry.connector_categories.length > 0)
      || actions?.tools.some(view =>
        view.provider.provider_id === SKILLS_PROVIDER_ID && view.capability_id === skillCatalogActions.readBodies.capability_id))) {
      instructions.push(SKILL_BINDINGS);
    }
    const directives = instructions.map(part => {
      if (part.class !== "internal") throw promptErrors.invalid("A round directive must be internal", { key: "common.error.invalid" });
      const text = resolvePart(part, part.owner_id);
      roundPrompts.add(promptKey(part.owner_id, part.prompt_id));
      return { ...text, layer: "task" as const, position: "round_tail" as const };
    });
    prompts.splice(tailAt, 0, ...directives);
    for (const key of roundPrompts) {
      const use = uses.get(key);
      if (use) dispatch.add(use);
    }
    const compactionUse = compaction && uses.get(promptKey(compaction.prompt.owner_id ?? request.plugin_id, compaction.prompt.prompt_id));
    if (compactionUse) dispatch.add(compactionUse, compaction.prompt.prompt_id);
    const images = await attachedImages(request, authority);
    const checkGoal = ownAction<AgentGoalCheckInput, AgentGoalCheckResult>(source, request, rules.done.done_action);
    // The memories this run is given: the Host's recall for this consumer. A failed recall runs without memory, never stops the run.
    // Whoever the round needs is up until it is over, and one that is off lets no round of its part begin (C-09).
    if (this.#parts) kept = await keptFor(adapter.collaboration?.boards, this.#parts.keepUp, session.session.session_id, { space: request.project_id, plugin_id: request.plugin_id, part });
    await beforeStart();
    // Everything was checked: a default location not made yet is made now, before the Runtime is asked to run in it.
    if (place?.kind === "folder" && request.directory) await authority.prepareFolder?.(request.directory.canonical_path);
    assertBeforeStart();
    const handle = await adapter.start({
      ...request,
      ...(resolvedTextMaterials.length ? { text_materials: resolvedTextMaterials } : {}),
      ...(actionRefs.length || request.action_tools !== undefined || character?.action_tools ? { action_tools: actionRefs } : {}),
      mcp_tools: mcp,
      mcp_sources: sources,
      role: {
        role_id: role.role_id,
        ...(hostTools.includes(SUBMIT_RESULT_TOOL) && role.result_schema ? { result_schema: structuredClone(role.result_schema) } : {}),
        execution,
        ...(actions ? { actions } : {}),
        ...(gateway ? { action_gateway: gateway } : {}),
        ...(subagents ? { subagents } : {}),
        ...(directories ? { directories } : {}),
        // The person confirmed the default directory's instruction files (batch12-design §3.3): a round there, or in one of the Host's
        // worktrees of it, reads them as the project's; a round in another read-write folder does not (batch 113 D-10).
        ...(directories && authority.directories?.instructions_trusted === true
          && (directories.execution.kind === "worktree" || directories.execution.workspace_id === directories.default) ? { instructions_trusted: true as const } : {}),
        ...(character ? { character, character_instructions: importedCharacterInstructions(character, request.directory?.canonical_path, characterSkillIds) } : {}),
        ...(characterSkillIds === undefined ? {} : { character_skill_ids: characterSkillIds }),
        // A round for what another plugin handed over, its AI or a call of its own, has no side panel, like a role's (S-surface-round).
        ...(authority.sidePanel && !part && !(this.#parts?.sentFor?.(session_id) && !(handouts && byPerson(handouts, session_id, opens))) ? { side_panel: authority.sidePanel } : {}), ...(authority.startedBy ? { started_by: authority.startedBy } : {}), ...(authority.one_call ? { one_call: true as const } : {}),
        ...(caller_tells ? { caller_tells: [...caller_tells] } : {}),
        prompts: prompts.map((prompt) => ({ ...prompt })),
        ...(memory ? { memory: structuredClone(memory) } : {}),
        skills,
        ...(authority.reply_language ? { reply_locale: authority.reply_language.locale } : {}),
        ...(compaction ? { compaction } : {}),
        preferred: { reasoning_effort: rules.effort, max_output_tokens: rules.max_output_tokens, max_total_tokens: rules.max_total_tokens },
        stuck_after: rules.done.stuck_after,
        host_tools: hostTools,
      },
    }, { beforeStart, assertBeforeStart, childSlot, ...(questions && !handing?.delegate && { informChild: questions.inform }), beforeDispatch: modelDispatch(beforeDispatch, dispatch.sent, dispatch.select, {
      select: dispatch.selectMaterial, deferInstructions: dispatch.deferInstructions, taskSpans: dispatch.taskSpans, replay: dispatch.replay,
      inline() {
        dispatch.selectMaterial(null);
        for (const item of resolvedTextMaterials) if (!item.read_by_range) dispatch.selectMaterial(item.material_id);
      },
    }), assertBeforeDispatch: purpose => { assertBeforeDispatch(purpose); if (purpose !== "stop-record") lookups.assertCurrent(); }, disposeDispatch, ...(pieces_of_work.length ? { pieces_of_work } : {}), ...(authority.revocationSignal ? { revocationSignal: authority.revocationSignal } : {}), ...(authority.handing ? { handing: authority.handing } : {}),
      ...(authority.readHeldText ? { readHeldText: authority.readHeldText } : {}),
      goneSources: goneFor(authority, runtimeId), keptFromAi: subject => this.#keptFromAi?.(session.owner.project_id, subject) ?? false, ...(authority.goes_on ? { goes_on: authority.goes_on } : {}), ...(saw_pick ? { saw_pick } : {}),
      ...(heard.length ? { delivered_questions: heard } : {}),
      ...(gateway && subagents?.length ? { subagentGateway: subagentExecution(authority, runtimeId,
        { role_id: role.role_id, execution, host_tools: hostTools, character, pieces_of_work }, request, context, memory, lookups).subagentGateway } : {}),
      ...(delegation ? { delegation: structuredClone(delegation) } : {}),
      ...(checkGoal ? { checkGoal } : {}),
      ...(callId ? { call_id: callId } : {}), ...(images.length ? { images } : {}) });
    if (widensFrozen(handle, { request, role, execution, actionRefs, gateway, character, characterSkillIds, hostTools, mcp, sources, compaction, skills, replyLocale: authority.reply_language?.locale })) {
      await adapter.control(handle.ref, { kind: "cancel" });
      throw agentErrors.role_execution_exceeded("Runtime widened the frozen role, run cancelled", { key: "common.error.invalid" });
    }
    kept?.follow(adapter, handle.ref, error => { this.#parts!.failed(handle.ref.session_id, error); });
    // Not kept, it is told once more: nothing is lost by it.
    await handing?.started().catch(() => undefined);
    this.dispatches(session.owner)?.began(handle);
    // It runs by now: whoever cannot take that in changes nothing about it.
    eachListener("agent-host", "round_begun", this.#hearing, hear => hear(handle.ref));
    // Not kept, it is told once more.
    eachListener("agent-host", "undone_told", undone ? [undone] : [], one => { one.told(); });
    return handle;
    } catch (error) { kept?.release(); disposeDispatch(); throw error; }
  }
}

/** A query of the plugin's own that its declaration names, read as the round reads any action of the plugin's: under the round's grant, for the work it is for, as it is when asked. */
function ownAction<Input, Result>({ authority: { actions }, runtimeId, round: { session, pieces_of_work } }: ActionSource, { plugin_id }: AgentStartRequest, capability_id: string | undefined): ((input: Input, signal?: AbortSignal) => Promise<Result>) | undefined {
  if (!capability_id || !actions) return undefined;
  return async (input, signal) => await (await actions(runtimeId, { session, pieces_of_work })).invoke({ capability_id, provider_id: plugin_id }, input, signal) as Result;
}

const goneFor = (authority: Parameters<typeof goneSources>[0], runtimeId: string): import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["goneSources"] =>
  (quotes, during) => goneSources(authority, quotes, during ? REQUEST_MS : MATERIALS_MS, runtimeId, during);

/** How long a plugin has to say what a round is given to read, and an owner to say that a source stands. */
const MATERIALS_MS = 30_000;
/** How long a request of a round that works waits for an owner to say so: a plugin that restarts is back by then. */
const REQUEST_MS = 15_000;

export { PrologueInferenceError, inferenceServiceUnavailableReason, isDispatchRefusal, modelFailureReason } from "./inference.js";
export { TRANSCRIPTION_MAX_BYTES } from "./adapters/prologue-inference.js";
export { reportedTokenTotal, reportedPromptTotal, promptIncludesCache, checkPrologueLocalStructure } from "./inference.js";
export type { PrologueAttemptReceipt, PrologueTextInput, PrologueInputImage, PrologueTextResult, PrologueExecutionReceipt, PrologueStructuredRequest, PrologueTextProgress, PrologueInferenceClient } from "./inference.js";
