import type { AgentSubjectReader } from "@molis-ai/molis-work-service-agent-host";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, findSubjectReaders, type SubjectReaderOwnerFilter } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CharacterRoleCatalog, CharacterRoleResolution } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AgentMemoryExecutionControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryServicePorts } from "@molis-ai/molis-work-service-memory";
import type { memorySources } from "../memory/memory-sources.js";
import type { ExecutorHanded } from "./assistant-executor-input.js";
import type { AssistantAttachmentPort } from "./assistant-attachments.js";
import type { AssistantFollowUpPorts } from "./assistant-followups.js";
import type { AgentHost, AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import type { AgentSessionRef, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ActionCallContext, ActionSubjectContext, ActionView, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MaterialRef, MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { assistantRoundOpen, type AssistantWork, type AssistantWorkObject, type AssistantWorkState } from "@molis-ai/molis-work-contracts/services/assistant";
import type { WebLocale } from "../web-locale.js";
import type { AssistantRoundFactPorts } from "./assistant-directory.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillBodyReadResult, SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import type { RoleMaterial } from "../agent-definitions/agent-definitions.js";
import type { ScopedRole } from "../plugin-role-offers.js";
import type { SkillUse } from "../agent-definitions/skill-settings.js";

import type { StoredWork } from "./assistant-store.js";
import { assistantErrors } from "./assistant-errors.js";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import type { AssistantPersonDecision, PersonActions } from "./assistant-executor.js";
import type { AssistantMemorySourceRef } from "./assistant-inputs.js";
import type { AssistantLandingPorts } from "./assistant-landing.js";
import type { SentWithTurn } from "./assistant-turn-context.js";

/** What the Assistant's service and its collaborators share: the Host port, the runtime's name, and checks every one of them makes. */
export const RUNTIME = "prologue";

/** A hold stops automatic continuation immediately. It does not settle the active round (PWA-134). */
export function pendingAssistantControl(work: StoredWork, state: AssistantWorkState): AssistantWork["pending_control"] {
  if (work.executor.kind !== "assistant" || !assistantRoundOpen(state)) return;
  if (work.continuation_hold === "stopped") return "stopping";
  if (work.continuation_hold === "paused" && state !== "paused") return "pausing";
}

export interface AssistantServicePorts extends AssistantLandingPorts, AssistantRoundFactPorts, Pick<AssistantFollowUpPorts<StoredWork>, "pages"> {
  reminderSourceName?(pluginId: string, installId: string): string | undefined;
  /** Withdraw only unfinished setup requests owned by this work's session. */
  cancelSetups?(sessionId: string): void;
  setupMaterial?(work: StoredWork, offered: readonly ActionView[], previousWaitWithdrawn: boolean): AgentTextMaterial | undefined;
  /** The Home's conversation attachments, as the Assistant's: files the person brings, read once and kept by the platform. */
  attachments?: AssistantAttachmentPort;
  /** The Home's Agent Host, ready to run. */
  host(): Promise<AgentHost>;
  /** A draft in a Home whose runtime has been used can have a grant before its first round. */
  hostForDraftPermissions?(): Promise<AgentHost | undefined>;
  /** The language the person last used, read when a round no page started begins. Absent: such a round is told no language. */
  lastLocale?(): WebLocale;
  /** Names a new work with the text model, in the background (decision 91 rule 4). Absent: a work keeps the request it started with as its title. */
  workTitle?: import("./assistant-work-title.js").AssistantWorkTitler;
  /** `namedSkills` and `autoSkills` are the round's own (`skill_round`): the Skills the person named, and false for 「这次不用技能」. */
  /** `sent`: what the person sent with the turn this is for, and the files of it a tool may send on. Absent for anything that is no turn (a job looked up, a report read): nothing of the person's work is read then. */
  /** `origin`: a card the person pressed, or a round the Host started itself (`byHost`), which is not the person asking for anything. */
  authority(work: StoredWork, origin?: { source: "card" | "host" }, locale?: WebLocale, namedSkills?: readonly SkillSelection[], autoSkills?: boolean, categories?: ReadonlySet<string>, sent?: SentWithTurn & { readonly files?: readonly MaterialRef[] }): Promise<AgentStartAuthority>;
  /** How the person names a project, for the round's own description of where it runs. */
  projectTitle?(projectId: string): Promise<string | null>;
  /** The personal space, where a personal work runs (spec R15); the catalog creates it when it opens. */
  personalSpace(): Promise<LocalHostProjectReference>;
  /** IANA zone the person works in, so "tomorrow" means their tomorrow. */
  timeZone?: string;
  /** The Home directory owning these partitions, used to scope cached executor availability observations. */
  homeDirectory?: string;
  /** The person's own client in the work's partition, to drive the plugin that carries it as its page would; a dispatch's (a Send, a follow-up's round) is its own. */
  personActions?(work: Pick<StoredWork, "project_ref">, use?: "dispatch", handed?: ExecutorHanded, executorPluginId?: string): Promise<BoundActionClient>;
  /** The person's own actions in a work's scope. An effect carries the current workbench decision. */
  activityWords?(work: StoredWork, views: readonly ActionView[]): Promise<{
    titles: ReadonlyMap<ActionView, string>; providers: ReadonlyMap<ActionView, string>;
  }>;
  scopeActions?(work: Pick<StoredWork, "project_ref"> & Partial<Pick<StoredWork, "work_id">>, decision?: AssistantPersonDecision, signal?: AbortSignal): Promise<PersonActions>;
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
   * What a work may follow (specs/capability-pack/contract-design.md §2.2): the role material Plugins running in the work's scope offer,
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
  /** The platform memory of this Home (specs/archive/memory-system). Absent: the Assistant keeps and recalls nothing. */
  /** `editor`: the Assistant's own call context, whose edits the memory owner asks the permission service about (see memory-host `withExecution`). */
  memory?(...execution: [] | [control: AgentMemoryExecutionControl, bindChangeTarget: NonNullable<MemoryServicePorts["bindChangeTarget"]>, editor?: ActionCallContext]): MemoryService | undefined;
  memorySources?: Pick<ReturnType<typeof memorySources>, "check">;
  /** A round of a work finished: the platform memory may draw out what is worth keeping from the person's own words. */
  learnFromRound?(input: { work: StoredWork; said: string[]; run_id: string; sources: AssistantMemorySourceRef[] }): void;
  /** A live run, subagent, or work board changed: signal the Home's `/api/events` SSE stream so pages reread without polling. */
  onProgress?(): void;
}

/** The page acting for this request, bound to its own partition. */
export interface AssistantCaller {
  /** Only the workbench's own Send / answer can hold a folder. */
  holdFolder?(project: string, id: string): ReturnType<typeof import("./assistant-round-start.js").holdRoundFolder>;
  readonly allowConnectionChoice?: boolean;
  /** Attested by the protected send owner, never read from a business input. */
  original_input?: Omit<HostOfferedOriginalInput, "action">;
  project_ref: LocalHostProjectReference;
  /** The language of the page that sends, read at the Host's entry and never from the input. Absent: the round follows the language last used. */
  reply_locale?: WebLocale;
  /** Set by the discussion controller, never read from HTTP input. */
  thread_request?: string;
  /**
   * The comment's document and thread as their owner read them for this reply, recorded with the round. Set by the discussion controller,
   * never read from HTTP input: it is not text a page brings, so a Send's material budget does not count it, and the round gets it whole
   * through its per-round reader when too large to inline (`threadReplyMaterials`, decision 91).
   */
  thread_context?: import("@molis-ai/molis-work-contracts/services/assistant").AssistantMaterial;
  beforeStart?: () => Promise<void>;
  assertBeforeStart?: () => void;
}

/** Direct sends may omit the page. An existing work supplies its binding, and new Home work resolves the personal space. */
export type AssistantSendCaller = Omit<AssistantCaller, "project_ref"> & { project_ref?: LocalHostProjectReference; schedule_label?: string };
/** Internal round controls carry no authority to select an account. */
export type AssistantRoundControl = Pick<AssistantCaller, "beforeStart" | "assertBeforeStart" | "reply_locale">;

export const sessionRef = (work: StoredWork): AgentSessionRef => ({ session_id: work.session_id!, runtime_id: RUNTIME });

export function checkText(value: unknown, field: "message" | "title"): string {
  if (typeof value !== "string" || !value.trim()) throw assistantErrors.invalid("Required work text is empty", { key: field === "message" ? "workbench.assistant.error.message-empty" : "workbench.assistant.error.title-empty" });
  return value;
}

/** What a round is given as marked data, and what in it is told only once (marked told after the round has started). */
export interface RoundMaterials {
  deliveredJobs?: string[];
  deliveredDelegations?: string[];
  assertResults?: () => void;
  instructions?: readonly import("@molis-ai/molis-work-contracts/platform/model-prompts").OwnedPrompt[];
  knowledgeDispatch?: import("../knowledge-dispatch.js").KnowledgeDispatchControl; skillHandles?: ReadonlyMap<string, SkillSelection>; materials: AgentTextMaterial[]; told: { undos: string[]; unsettled: string[] } }

/** Read exactly one matching owner's snapshot. An ambiguous result is unavailable. A moved
 * object returns only the state, even when this person may read both projects. */
export async function readWorkSubject(projectId: string, actions: PersonActions, views: readonly ActionView[], kind: string, id: string,
  owner?: SubjectReaderOwnerFilter | AgentSubjectReader) {
  const exact = owner && "capability_id" in owner ? owner : undefined;
  const candidates = findSubjectReaders(views, kind, owner).filter(view => view.availability.available && (!exact ||
    view.capability_id === exact.capability_id && view.provider.kind === exact.kind && view.provider.plugin_id === exact.plugin_id
    && view.provider.plugin_install_id === exact.plugin_install_id));
  const found: Array<{ context: ActionSubjectContext; reader: AgentSubjectReader }> = [];
  let allMissing = candidates.length > 0;
  for (const { capability_id, provider } of candidates) {
    const { provider_id, kind: providerKind, plugin_id, plugin_install_id } = provider;
    try {
      const context = await actions.invoke({ capability_id, provider_id }, { subject_id: id }) as ActionSubjectContext;
      if (context.subject.kind !== kind || context.subject.id !== id) { allMissing = false; continue; }
      found.push({ context, reader: { capability_id, provider_id, kind: providerKind, plugin_id, plugin_install_id } });
    } catch (error) {
      if (exact) throw error;
      // Only a structured not_found kind or an owner's exact <owner>.not_found reason proves absence.
      if (actionErrorKind(error) !== "not_found" && !(error instanceof ActionError && !error.kind && error.code.endsWith(".not_found"))) allMissing = false;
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

/** The partition chosen at work creation (spec R15). */
export function workPartition(work: Pick<StoredWork, "scope">): PartitionId {
  return work.scope.project_id;
}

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
    const found = await actions.invoke({ capability_id: describe.capability_id, provider_id: describe.provider.provider_id },
      { object: { kind: subject.kind, id: subject.id, project_id: workPartition(work) } }) as
      { state: string; title: string; location: { title: string; kind: "personal" | "project"; project_id: string | null } | null };
    if (found.state !== "ok" || !found.location) return null;
    if (found.location.project_id === workPartition(work)) return null;
    return { title: found.title, to: { title: found.location.title, kind: found.location.kind } };
  } catch { return null; }
}
