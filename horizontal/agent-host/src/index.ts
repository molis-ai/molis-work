import { COMPACTION_PAGE, modelPersona, TASKBOARD_PROMPT } from "./run-prompts.js";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { OwnedPrompt, PromptDefinition, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PROJECT_GUIDANCE, REPLY_LANGUAGE, promptKey } from "@molis-ai/molis-work-service-prompts";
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
import type { AgentMaterialReaders } from "./start-materials.js";
export { deliverSubagentAnswer, factualQuestion, questionInformation, verifiedAnswer } from "./delegation-facts.js";
import type { WorkExecutorNews } from "@molis-ai/molis-work-contracts/platform/actions";
import { callerTells, newsHere } from "./dispatch/news.js";
export { withParts } from "./dispatch/part-view.js";
export { PluginDispatches, type OwnCall, type OwnControl, type OwnTold, type PluginDispatchPorts } from "./dispatch/plugin-scene.js";
export { Dispatches } from "./dispatch/dispatch.js";
export { eachRound, givenIn, letChosen, openPart, openThere, permitWork, replyIn, rolesFor, standing, standingThere, stopThere, takenFor, workDeclined, takenState, type There } from "./dispatch/hand-over.js";
export { endLeftGoing } from "./dispatch/left-going.js";
export { askedNow, tellsOf } from "./dispatch/port.js";
export type { KeepUp, PartKeeper } from "./dispatch/kept.js";
export { followFolders } from "./dispatch/folders.js";
export { isOutside, OutsideParts, type OutsidePorts } from "./dispatch/outside.js";
export { partsOfTurnedOff, type TurnedOffPorts } from "./dispatch/turned-off.js";
export type { DispatchConversation, DispatchFacts, DispatchInput, DispatchPermission, DispatchPlace, DispatchScene, DispatchSends, DispatchTaken, DispatchTaker, DispatchTakers, HandedBackNow, OutsideEnd, OutsideMessage, OutsideTool, OutsideTools } from "./dispatch/port.js";
export { callerTells, helpersAtWork, roundDoneKey } from "./dispatch/news.js";
export { cameAlone, cameOf, followUps, partSteps, personsOwn, theirOwn, workHanded, worksFor } from "./dispatch/parts.js";
export { conversationOfJob, followedJobKey, jobToFollow, type JobToFollow, withReportedJobs } from "./followed-jobs.js";
export { handedTo, partReply, questionReceipt, unsupportedFact } from "./dispatch/returns.js";
export { catalogueRoles, nameableRoles, namesRole, outsideRole, toolOfRole, type DispatchRole, type RolePlaces } from "./dispatch/roles.js";
export { DispatchSlots } from "./dispatch/slots.js";
export { pluginReferenceKinds, projectReferenceKinds, type DeclaredReference } from "./plugin-reference-kinds.js";
export { drawReviewDocument, drawReviewWords } from "./review-plugin-words.js";
export { waitForSubagent } from "./subagent-queue.js";
export { PROLOGUE_APP_ID } from "./app-identity.js";
export { sessionGone } from "./errors.js";
import { keptFor, type PartKeeper } from "./dispatch/kept.js";
import { conversationAbove, conversationsAbove, loadAbove, type ConversationTree } from "./above.js";
import { PROLOGUE_RUNTIME_ID } from "./adapters/prologue.js";
import { takenFor } from "./dispatch/hand-over.js";
import { nextOf } from "./dispatch/parts.js";
import type { OutsideParts } from "./dispatch/outside.js";
import type { PluginDispatches } from "./dispatch/plugin-scene.js";
import { agentErrors } from "./errors.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  AgentManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionSkillRound, ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRoleSkillList, AgentRoundSkillCatalog } from "./start-materials.js";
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
  AgentSessionOwner,
  AgentSkillOwner,
  AgentFrozenCharacter,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CharacterChoiceRef, CharacterRoleRef } from "@molis-ai/molis-work-contracts/modules/characters";

import { AgentReviewQueue } from "./reviews.js";
import { handsOut } from "./tool-catalog.js";
import {
  assertKnownRoleTools, missingRuntimeCapabilities,
  frozenCompaction,
  type AgentHostWorktree, type AgentProjectGuidance,
} from "./run-start.js";
import { goneFor, launchAgentRun } from "./run-launch.js";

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
export { CONVERSATION_ASIDE, PARKED_ANSWER, ROLE_POINTER, TASK_POINTER, TEXT_MATERIAL_READER, RUN_PROMPTS, SKILL_BINDINGS, UNMARKED_IMAGES, READ_MATERIALS, CONTINUATION_RESUME } from "./run-prompts.js";
export { actionWords } from "./adapters/prologue-gateway-review.js";
export { cardPage, mayHandWork, nobodyAsked, repositoryFrom, repositoryOfAnswer, reviewText, sendPermission } from "./review-decisions.js";
export { isSkillSource, pickedTextMaterial, readPickedMaterials, saysArchived, saysNothing, skillSource, skillStands, standsInKnowledge, type AgentMaterialReaders, type AgentPickFailure, type AgentPickRead, type AgentPickText, type AgentSubjectReader } from "./start-materials.js";
export type { AgentRoleSkillList, AgentRoundSkillCatalog } from "./start-materials.js";
export { roleWorksInFolder, type AgentHostWorktree } from "./run-start.js";
export { agentActions, capabilityDirectory, ROUND_CATALOGUE, roundCapabilities, roundRoles, roundDirectory, roundMethods, spaceText, unreadDirectory, subjectReaderDirectory, type RoundDirectoryId, type SpacePlugin, type SpacePlugins } from "./rounds/catalogue.js";
import type { SpacePlugins } from "./rounds/catalogue.js";
import { type AgentDeclaration, completed, standingRole, withDefaults } from "./rounds/going-on.js";
export { goOn, HOST_MATERIALS, mayGoOnAlone, roundMemory, withDefaults, type AgentConversationRules, type AgentDeclaration } from "./rounds/going-on.js";
export type { SuppliedWords } from "./agent-actions.js";
import { WORK_POLICIES } from "./run-prompts.js";
export { WORK_POLICIES };
export { ASSIGNMENT, PERSON_SAID, PERSON_SINCE, TASKBOARD_PROMPT } from "./run-prompts.js";
export { ROLE_SKILLS_PROMPT } from "./run-prompts.js";
export { AGENT_RUNTIME, AGENT_TOOLS, changesFiles, SURFACE_TOOLS } from "./tool-catalog.js";
export { prologueModelConfiguration, prologueProtocolFor, type ModelWireTraits, type ResolvedModelSelection } from "./model-dispatch.js";
export { listProviderModels, type ListedModel, type ModelListSend } from "./model-list.js";
export { registerAgentHostCapabilities } from "./capability-registration.js";
export type { AsideMaterial, AsideMeans } from "./capability-registration.js";
export { namedSkills, type TurnContextStarter } from "./turn-context.js";
export { sessionSubagentExecution, subagentExecution } from "./run-start.js";
export { reviewProposalVersion } from "./review-decisions.js";
export { WorkLifetimes, workLifetimeKey, type HeldWork } from "./work-lifetimes.js";
export { PROLOGUE_RUNTIME_ID } from "./adapters/prologue.js";
export { describeManagedBillingTask, withManagedBillingTask, withManagedBillingPurpose } from "./adapters/prologue-billing-task.js";
export { changeArrivedChecker, externalSessionChecker, type OwnedConditionChecker } from "./adapters/prologue-checkers.js";
export { createPrologueNodeAdapter } from "./adapters/prologue-node.js";
export { programWarden } from "./adapters/program-warden.js";
export { createMcpClient, MCP_PROGRAMS_HOME_STORE, mcpProgramFolders } from "./adapters/mcp-client.js";
export { actionReaches } from "./adapters/prologue-network.js";
export { onRoundStopped } from "./adapters/prologue-round-over.js";
export { runtimeFailureClass, usageFactDetail } from "./adapters/prologue-effects.js";
export { screenModelMaterial } from "./adapters/prologue-common.js";
export { subjectInUse } from "./adapters/prologue-action-invocation.js";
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
  memory?: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory, "current_scene" | "spaces" | "skipped"> & { character?: { id: string; title: string } } | null;
  /** Whose work the round is, and what set that off (`ActionCallContext.pieces_of_work`): all of it, none when empty, whatever call happens to have the round made. */
  pieces_of_work?: AgentStartAuthority["pieces_of_work"];
  /** For a child: the conversation of the round that sent it off, which the runtime may not keep yet. */
  sent_from?: string;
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
  /** The round would have it, had the person not taken the plugin's permission for it back. */
  sidePanelOff?: true;
  /** Who starts this round: the person, or a job of the plugin with nobody there, which gets the side panel only as it goes on from a round that had it. */
  startedBy?: "person" | "job" | "telling";
  /** Nobody is there where the plugin has this round start. What the platform has go on from a wait is as the round that waited was, and what it starts for a part as the round that handed that out. */
  nobody_there?: true;
  /** Throws once the person does not let the plugin start rounds: asked beside `assertBeforeStart` for all that has it work, and never for a stop. */
  assertMayStart?(): void;
  /** Whether the person has the plugin's work looked over by another AI now (`AgentSecondLookDeclaration.setting`). Absent: yes. */
  looksWanted?(): boolean;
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
  /** Throws once the person took one of these memories back from this round, which looked them up (`roundLookups`). */
  assertMemories?(round: { session_id: string; spaces: readonly string[]; for_plugin?: string; character?: { id: string; title: string } }, memoryIds: readonly string[]): void;
  /** Told which memories a round of this conversation was handed when it looked them up: its next rounds are given them too. */
  openedMemories?(round: { session_id: string }, memoryIds: readonly string[]): void;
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
  /** Why a result this round hands in does not stand (`AgentStartExecution.refuseResult`). */
  refuseResult?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["refuseResult"];
  /** Told as the round is handed to the runtime, after every check made before the hand-off (`AgentStartExecution.handing`). */
  handing?(): void;
  /** Host-delivered child question pending IDs included in this round's opening materials, for durable delivery receipts. */
  delivered_questions?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["delivered_questions"];
  /** Stable work identity resolved by the protected work owner. The request carries no such authority. */
  work?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution["work"];
  /** The original activation, used only after the runtime verified the session and selected role. */
  sessionInstallation?: {
    readonly generation: string;
    childSlot?(child: string, subject: NonNullable<AgentStartAuthority["work"]>["subject"], held: {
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
  /** Why there are none, where that is the plugin's own doing: it does not declare that it reads the project's files (decision 127). Thrown for a round that asks for a folder. */
  noFolderFor?(): ActionError;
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
    /** Even a writable directory needs the person's decision on each proposed change, and on each run of a check of theirs: what works there was not started in their own words. */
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
  /** The host resolves the active consumer and partition. No start request can supply this list. */
  sceneSkills?: ActionSkillRound["assembled"];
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
   * What this run may read of the platform memory, as the Host settles it for this consumer (the switches and scopes are the Host's).
   * Absent or null: the run is given no memory.
   */
  memory?(context: { session_id: string; character?: { character_id: string; title: string } }): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory | null>;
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
  readonly #adapters = new Map<string, AgentRuntimeAdapter & { readonly workLifetimes?: import("./work-lifetimes.js").WorkLifetimes }>();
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
    readonly workLifetimes?: import("./work-lifetimes.js").WorkLifetimes;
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
        if (promptId === COMPACTION_PAGE.prompt_id) return "";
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

  #outside: OutsideParts | undefined;
  /** Host composition only: what the other AI tools on this computer do for any conversation of this Home. */
  bindOutside(parts: OutsideParts): void { this.#outside = parts; }
  get outside(): OutsideParts | undefined { return this.#outside; }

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
  loadAbove(session_id: string): Promise<void> { return loadAbove(this.#tree, session_id); }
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
  workLifetimes(runtimeId: string) { return this.#adapters.get(runtimeId)?.workLifetimes; }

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
    const projectId = this.#keptFromAi ? (await adapter.readSession(session)).owner.project_id : undefined;
    await authority.beforeStart?.();
    requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous");
    const dispatch = promptDispatch(this.#prompts, pluginId, authority.call_id);
    if (own) dispatch.add(own.use);
    return adapter.conversation.compact(session, { ...compaction, prompt: compaction.prompt.body }, { ...(signal && { signal }),
      ...(authority.revocationSignal && { revocationSignal: authority.revocationSignal }), assertBeforeDispatch: () => authority.assertBeforeDispatch?.(), goneSources: goneFor(authority, session.runtime_id),
      ...(projectId !== undefined ? { keptFromAi: subject => this.#keptFromAi!(projectId, subject) } : {}),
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
  start(
    runtimeId: string,
    asked: AgentStartInput & AgentSessionOwner,
    given: AgentStartAuthority,
  ): Promise<AgentRunHandle> {
    return launchAgentRun({
      host: this,
      reviews: this.reviews,
      prompts: this.#prompts,
      projectGuidance: this.#projectGuidance,
      parts: this.#parts,
      keptFromAi: this.#keptFromAi,
      hearing: this.#hearing,
      roundOf: (id, session, run) => this.#roundOf(id, session, run),
      standingRole: (id, session, declared) => this.#standingRole(id, session, declared),
    }, runtimeId, asked, given);
  }
}

export { PrologueInferenceError, inferenceServiceUnavailableReason, isDispatchRefusal, modelFailureReason } from "./inference.js";
export { TRANSCRIPTION_MAX_BYTES } from "./adapters/prologue-inference.js";
export { reportedTokenTotal, reportedPromptTotal, promptIncludesCache, checkPrologueLocalStructure } from "./inference.js";
export type { PrologueAttemptReceipt, PrologueTextInput, PrologueInputImage, PrologueTextResult, PrologueExecutionReceipt, PrologueStructuredRequest, PrologueTextProgress, PrologueInferenceClient } from "./inference.js";
export { projectCommands, PROJECT_COMMAND_FILES, type ProjectCommand } from "./checks/project-commands.js";
