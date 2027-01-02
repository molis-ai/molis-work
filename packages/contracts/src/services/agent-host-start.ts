import type { MaterialNotices } from "../platform/model-prompts.js";
import { isNonEmptyString } from "../platform/json.js";
import { isUuid } from "../platform/uuid.js";
import { MAX_TIMER_MS } from "../platform/timer.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "./assistant-budgets.js";
import type { UiLanguageTag } from "../platform/ui-surface-types.js";
import { ActionError } from "../platform/action-errors-and-client.js";
import type { ActionSkillRound, ActionCallOrigin, ActionReference, ActionSubject, ExactActionReference, ActionView } from "../platform/actions.js";
import type { ArtifactReference } from "../modules/artifacts.js";
import type { ModelThinking } from "./models.js";
import type { MaterialRef } from "../platform/project-materials.js";
import { WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "../modules/workspace-artifacts.js";
import type { CharacterRoleSnapshot, CharacterTaskSelection } from "../modules/characters.js";
import type { RunDirectories } from "../modules/projects.js";
import type { AgentRoleDeclaration, AgentRoleExecution, AgentPromptLayer, AgentPromptText } from "../platform/plugin-agent.js";
import type { SkillSelection } from "./agent-definitions.js";
import type { AgentActionOffer, AgentOfferCard } from "./agent-host-run-view.js";
import type { AgentRecalledMemory } from "./agent-host-memory.js";
import type { AgentSessionRef } from "./agent-host-runtime.js";

/** Host-owned, in-memory: authority checks, and the call number the Host gave the round (never from a Plugin payload). */
export interface AgentStartExecution extends ActionCallOrigin {
  /** The pieces of work the round is for, and what set those off (`ActionCallContext.pieces_of_work`): kept with the round for those that go on from it, and never told to its plugin. */
  pieces_of_work?: readonly import("../platform/actions.js").PieceOfWork[];
  beforeStart?(): void | Promise<void>;
  /** Original invocation's synchronous fence; only the start/accept phase uses it, never background dispatch. */
  assertBeforeStart?(): void;
  /** Live owner authority beyond startup; an optional same-call synchronous fence only tightens this check at transport. */
  beforeDispatch?(): void | (() => void) | Promise<void | (() => void)>;
  /** Only the Host can bind the exact factual questions that woke this parent. Never plugin input. */
  informChild?(sender: import("./agent-host-runtime.js").AgentRunRef, workId: string, pendingId: string, facts: readonly string[], signal?: AbortSignal): Promise<{ basis: string[] }>;
  /** Local Host owns one background budget across sessions and installations. The SDK owns the child and its run. */
  childSlot?(session: string): Promise<{
    readonly reservation: string;
    /** Recheck the issuing authority without acquiring another execution slot. */
    assertCurrent(): void;
    waiting(): boolean;
    enter(): Promise<() => void>;
    suspend(): void;
    release(): void;
  }>;
  /** Release Host-only selected material controls at rejection or actual Run termination. */
  disposeDispatch?(): void;
  /** Bind a gateway round's real child before its first Run freezes tools; re-resolve on an explicit continuation. */
  subagentGateway?(role: AgentFrozenSubagentRole, session: AgentSessionRef): Promise<NonNullable<AgentFrozenRole["action_gateway"]>>;
  /** Whether the person trusts the instruction files of this folder now (S-project-instructions-trust): only the default folder's, or one of its worktrees'. */
  trustsInstructions?(canonicalPath: string): Promise<boolean>;
  /** Current declaration and execution ceiling, checked again at the child's actual dispatch. */
  assertSubagent?(role: Pick<AgentFrozenSubagentRole, "role_id" | "execution" | "host_tools">): void;
  /** The plugin's own check of the conversation's goal (`agent.conversation.done.done_action`), called with this round's grant. */
  checkGoal?(input: import("./agent-conversations.js").AgentGoalCheckInput, signal: AbortSignal): Promise<import("./agent-conversations.js").AgentGoalCheckResult>;
  /** Has another AI look over what the round's work changed, before it reaches the person (`agent.conversation.second_look`). Absent: nobody does. */
  secondLook?: import("./agent-second-look.js").AgentLooker;
  /** Why a result the round hands in does not stand, in words for the model; otherwise, where something of it is kept beside the round's own record, how: asked for once the round may still write (C-09). */
  refuseResult?(result: Record<string, unknown>, run: import("./agent-host-runtime.js").AgentRunRef): Promise<string | { keep(): Promise<void> } | undefined>;
  /** Same owner check at the final write/answer boundary; must outlive the start invocation. */
  assertBeforeDispatch?(purpose?: "stop-record"): void;
  /** Aborted synchronously on caller revocation or plugin disable to stop the live SDK run immediately (`C-09`). */
  revocationSignal?: AbortSignal;
  /**
   * Called once, synchronously, as the round is handed to the runtime: every check the Host makes before handing it over (model,
   * pictures, role, session, the guards above) has passed. Not called means the round was not taken in; called means it may have
   * been: any refusal after it, the Host's (its effects admission, its dispatch guards) or the runtime's, leaves the outcome unknown.
   * Every `AgentRuntimeAdapter` must call it before it starts a round: one that starts a round without calling it is read as "not
   * taken in", and the caller lets the same request be sent again.
   */
  handing?(): void;
  /**
   * The pictures of `image_materials`, read by the Host for the caller from its attachments (by `material_id`), never from a payload.
   * The runtime takes them in for this Run.
   */
  images?: ReadonlyArray<{ material_id: string; bytes: Uint8Array }>;
  /**
   * Reads text the caller keeps and named to the round by id without sending it, each time the model asks for it with the round text
   * reader. The caller answers from what it holds now, with the sources it repeats: undefined means there is nothing to read under that id any more. Never persisted
   * with the round, and never given to a child.
   */
  readHeldText?(id: string, signal: AbortSignal): Promise<{ text: string; quotes?: readonly MaterialRef[] } | undefined>;
  /** The platform has the conversation go on and gives the round nothing itself: what the one it goes on from was given of how things are (`AgentTextMaterial.stands`) is given to it still. */
  goes_on?: AgentFrozenStart["goes_on"];
  /** The person's pick of a role that this start was made with at hand (`AgentConversationRecord.picked`): one they make while it is under way is for the round after it. */
  saw_pick?: string;
  /**
   * Which of these sources the caller can no longer read: deleted, archived, kept from it now, or its owner is off. Asked as a round
   * starts, of what earlier rounds of the conversation were told (`AgentTextMaterial.quotes`). Absent: none of them can be. `during` a round,
   * before each of its requests, an owner that does not say is waited for, a while, and then its source is gone; `archived`: being so does not count.
   */
  goneSources?(quotes: readonly MaterialRef[], during?: "any" | "archived"): Promise<readonly MaterialRef[]>;
  /** Whether the person keeps this from AI now: the platform's own record, looked up at once. */
  keptFromAi?(subject: ActionSubject): boolean;
  /** Host-delivered child question pending IDs included in this round's opening materials, for durable delivery receipts. */
  delivered_questions?: readonly string[];
  /** The work owner's exact subject for this Run, supplied only by the trusted Host. */
  work?: {
    readonly subject: AgentWorkSubject;
    /** The narrower role this one round of the conversation runs as, where it is not the subject's own (a round nobody is there for only reads). The lifetime stays the conversation's. */
    readonly round_role_id?: string;
    /** Runtime ownership key for a personal session, whose work project is null. */
    readonly session_owner_id: string;
  };
}

/** One piece of an Agent's work: whom it is for, who does it, and its owner's own id for it. Its owner verifies the original session on every run; a work may precede its first session. */
export interface AgentWorkSubject {
  readonly actor_id: string;
  readonly project_id: string | null;
  readonly executor: { readonly plugin_id: string; readonly install_id: string; readonly installation_generation: string; readonly role_id: string };
  readonly work: { readonly owner_id: string; readonly id: string };
}

/** How long a work goes on: `epoch` names one stretch of it, from its beginning or the person's going on with it to its end. */
export interface AgentWorkLifetime {
  readonly subject: AgentWorkSubject;
  readonly version: number;
  readonly epoch: string;
  readonly lifecycle: "open" | "ending" | "ended";
  readonly ended_at: string | null;
  readonly ended_reason: string | null;
}

/** An authorized directory. The Host resolves and verifies it; the Plugin never passes a raw path. */
export interface AgentWorkingDirectory {
  /** Only a read root, even for a role that can operate on business data. */
  read_only?: true;
  canonical_path: string;
  realpath_verified: boolean;
}

/**
 * The folder a round works in, when it is given one: authorized by the Host when the round starts and frozen with it. A round without
 * one has no folder at all (no process cwd fallback); the same session may be given a folder in a later round.
 */
export interface AgentWorkspace { directory?: AgentWorkingDirectory }

/** A material read out of one fixed version names it by the version's UUID (batch 111). */
type AgentMaterialSource =
  | { source_version_uuid: string }
  | { source_version_uuid?: never };

export type AgentMaterialDeliveryMode = "full" | "clipped" | "on-demand";

/**
 * What a finished round's own record says became of a material it was given: a reply cites it; the AI opened it; it went by reference and was
 * never opened; only its beginning was given and the AI never read on; the whole of it was given, which says nothing of whether it helped.
 */
export type AgentMaterialUse = "cited" | "opened" | "unopened" | "clipped" | "given";

export interface AgentMaterialChecklistItem {
  material_id?: string;
  title: string;
  subject?: ActionSubject;
  material_ref?: MaterialRef;
  source_version_uuid?: string;
  read_revision?: string;
  delivery: AgentMaterialDeliveryMode;
  total_chars?: number;
  delivered_chars?: number;
}

/** Where an answer may cite a material (91-4 CUI-11): the address its first line has without `-L1`, and how many lines its text has. */
export interface AgentMaterialCite { anchor: string; lines: number }

/**
 * Where a piece the person chose came from, kept with the round that received it (materials-ui-contract §2): the exact reference,
 * a live one carrying the revision read for this round, and that revision. A round from before they were kept has neither, and
 * says the source version was not recorded; it is never guessed from the file as it is now.
 */
export interface AgentMaterialOrigin {
  /** Set by the Host on a pick it gave a citation address (a plugin's `materials_cite`, the Assistant's own); the address grants nothing. */
  cite?: AgentMaterialCite;
  subject?: ActionSubject;
  material_ref?: MaterialRef;
  read_revision?: string;
  delivery?: AgentMaterialDeliveryMode;
  total_chars?: number;
  delivered_chars?: number;
  overflow_materials?: AgentMaterialChecklistItem[];
}

/** A text kept in the conversation that a list offers by `id`. `nth`: which one it is of those of the same title in that list, where there are more. */
export interface AgentListedText { readonly id: string; readonly title: string; readonly nth?: number }

export type AgentTextMaterial = MaterialNotices & {
  material_id: string;
  title: string;
  /** Verbatim text the model may read. Frozen before the Run starts. */
  text: string;
  /** Offer this immutable original by range for this run, outside the initial model context. */
  read_by_range?: true;
  /**
   * The sources whose content this text repeats, each as it is read again. What a round is told stays in the conversation, so once the
   * caller can no longer read one of them the Host takes the text out of it, with the summaries made from it. A picked piece names itself; what an action listed names that action too (`actionSource`).
   */
  quotes?: readonly MaterialRef[];
  /** It only names what it quotes, with a title or a line on each: the work records do not say that the round was given them. */
  lists?: true;
  /**
   * When a round under way gives this text up with one of its `quotes`. Always as soon as the person keeps one from AI. Left out: also once one can
   * no longer be read. `archived`: it was archived already as the round began, which alone does not take it. `never`: the rest waits for the
   * next round, for what nobody could read again to begin with, and for what says how many things stand: a directory, how a session goes.
   */
  during_round?: "archived" | "never";
  /**
   * Told once and true for good: what the person sent with this message, a result, a letter. A later round does not give it again and it still
   * stands. Any other material is how things are now: give it every round it holds, and the first round without it is told it no longer does.
   */
  told_once?: true;
  /**
   * Lent to this round alone: no later one is sent it, and it is taken back before the next one starts. Say it only of what may not stay, because
   * the next round then reads the steps of this one at full price and what the model thought is dropped.
   */
  this_round_only?: true;
  /**
   * Set by the Host on what whoever started the round gave of how things are now: the platform has the conversation go on from it with that,
   * as far as it can still be read (`AgentStartExecution.goes_on`). No plugin says it.
   */
  stands?: true;
  /**
   * What the round is for, as a Goal is, given of how things are now: a round the platform has go on from this one never goes on without it. Once a source of it
   * can no longer be read, that round is refused and waits for the person. Left out, the round goes on without the text.
   */
  must_hold?: true;
  /**
   * This text says that something could not be read for this round: what goes under this material id, all its parts with it. What the
   * conversation was told under it stands as it was, for a failed read is no ending.
   */
  unread?: string;
  /**
   * The texts this list offers the round's reader (`AgentStartExecution.readHeldText`), each by the id the list gives it and the name the person knows it
   * by. Kept with the round, so a step that read one says which, also once the conversation is opened again.
   */
  listed_texts?: readonly AgentListedText[];
  /**
   * Optional registered instruction prompt ID owned by the calling plugin (`request.plugin_id`). When set, the Agent
   * Host resolves the effective prompt (user override or declared default) at run start, prepends it whole ahead of `text`
   * (the material keeps its own `title`), and records a use only on dispatch with that instruction. A reference
   * alone does not count. Prompt and text are never cut:
   * past one material (`AGENT_TEXT_MATERIAL_CHARS`) they go as several parts in order, `<material_id>.<n>` titled
   * `<title> (<n>/<count>)`, split only between whole characters. A requested range read, a generated label
   * beyond the title or id limit or a collision with a supplied id keeps the original id and title and uses
   * the round text reader. A workspace without that reader cannot accept this delivery.
   */
  instruction_prompt_id?: string;
} & AgentMaterialSource & AgentMaterialOrigin;

/** Whole, run-local data available through a material read, outside the initial prompt. */
export type AgentOnDemandTextMaterial = Pick<AgentTextMaterial, "material_id" | "title" | "text" | "material_notice_offsets"> & { delivery: "on-demand" };

/** The runtime's UTF-8 resource allocation limits for one item and one batch. */
export const RUN_MATERIAL_BYTES = { item: 32 * 1024 * 1024, batch: 128 * 1024 * 1024, minimumPerResource: 4 * 1024 } as const;

/**
 * A picture the person brought, as a conversation attachment of the caller (`services/materials` `ConversationAttachment`): only
 * its reference. The Host reads the bytes for the caller from the platform's material service when the Run starts, so the picture
 * is still there after a restart; the model sees it in the Run it is attached to, and only there.
 */
export interface AgentImageMaterial {
  material_id: string;
  title: string;
  attachment: MaterialRef;
  media_type: string;
}

/**
 * A piece the person picked for a round in the shared picker (materials-ui-contract §2): its exact reference and the title they saw it
 * by. Only the reference is read; a title is never the material. A file of the project's folders may name whole lines of it
 * (`range.line`, `range.length`) or one definition in it (`range.anchor`, its name, at `range.line`); a folder of them
 * (`WORKSPACE_FOLDER_SUBJECT_KIND`) is read as its listing.
 */
export interface AgentPickedMaterial {
  ref: MaterialRef;
  title: string;
  /**
   * What the round does with this pick when its file changed since it was picked, over the request's own (`materials_changed`): a pick
   * the person named as the file as it is when they send is `read-latest`.
   */
  changed?: AgentPickChangedPolicy;
}

/** How many picks travel with their text; the rest go as one on-demand list, each pinned to the revision checked at the start. */
export const AGENT_INLINE_PICKS_MAX = 30;
/** One inline pick's text, so its envelope stays under the runtime's 20,000 for a text resource; the rest is read on demand. */
export const AGENT_PICK_TEXT_CHARS = 12_000;
/** A pick past the inline ones is only checked: `knowledge.read` reads no less than this. */
export const AGENT_PICK_HEAD_CHARS = 200;

/** One pick, as the person's page and the Host both name it: the same reference is the same pick. */
export const agentPickedMaterialKey = (ref: MaterialRef): string => JSON.stringify([ref.subject.kind, ref.subject.id, ref.pin, ref.range ?? null]);

/**
 * Whether a pick is read through the materials service (`materials.read`): a file or folder of the project's folders, a quote or a
 * snapshot. Any other piece goes through its owner's reader (`knowledge.read` for a plugin). Every reader of a pick, and of one again
 * when its citation is opened, goes by this.
 */
export const agentPickReadsMaterials = (ref: MaterialRef): boolean =>
  ref.subject.kind === WORKSPACE_FILE_SUBJECT_KIND || ref.subject.kind === WORKSPACE_FOLDER_SUBJECT_KIND || ref.pin.mode === "snapshot";

/**
 * What a caller does with a live pick whose source changed after the person picked it, as the materials service reports it (`state:
 * "changed"`). Each caller declares its own: `refuse` names it as `changed` (Coding, C13); `read-latest` takes the latest revision and pins
 * the round to it (the Assistant, Decision 70 / S-composer-source-call ④).
 */
export type AgentPickChangedPolicy = "refuse" | "read-latest";
export const AGENT_PICK_CHANGED_POLICIES: readonly AgentPickChangedPolicy[] = ["refuse", "read-latest"];

/**
 * A plugin's check of picks it carries for a later round (`agent.materials.check`): each read now as the plugin reads it, the first
 * `inline` with their text as that round will read them, the rest by their head. Nothing is kept but each pick's reader and revision.
 */
export interface AgentMaterialsCheckRequest {
  materials: AgentPickedMaterial[];
  changed: AgentPickChangedPolicy;
  inline: number;
}
/** Each checked pick as a supplement carries it (`agentInputActions.send` `materials`): its reader and the revision it was read at. */
export interface AgentMaterialsCheckResult { materials: import("./agent-inputs.js").AgentInputMaterial[] }

/**
 * A pick the round could not read, listed in `details.failed_materials` of `agent.material_unreadable`, so the page can name it and let
 * the person drop or replace it without losing the draft or the other picks. `index` is its place in `AgentStartInput.materials`, `key`
 * its `agentPickedMaterialKey`. `changed`: a live pick whose file changed after the person picked it. `error_code` is the reader's own.
 */
export interface AgentUnreadableMaterial {
  index: number;
  key: string;
  title: string;
  failure_kind: "not_found" | "forbidden" | "changed" | "unavailable";
  error_code?: string;
  version_uuid?: string;
}

/** Default SDK inline budget including the source header (R8, §9 Q1). Long originals can travel by reference. */
export const AGENT_TEXT_MATERIAL_CHARS = DEFAULT_ASSISTANT_BUDGETS.untrustedChars;
/** R8 protocol catalog: maximum size of the round text reader's material identifier. */
export const AGENT_TEXT_MATERIAL_ID_CHARS = 240;
/** The longest revision a text material may name as the one it was read at (`read_revision`). */
export const AGENT_READ_REVISION_CHARS = 200;
export const AGENT_INLINE_MATERIAL_TITLE_CHARS = 2_000;
/** The Host's record of a stopped round, given to the round that resumes it (`resume: "from-stop"`): this, then that round's run id. */
export const STOPPED_ROUND_MATERIAL_PREFIX = "stopped-round-";

const inlineMaterialHeader = (material: AgentTextMaterial) => JSON.stringify(material.source_version_uuid !== undefined
  ? { title: material.title, version_uuid: material.source_version_uuid }
  : { title: material.title, material_id: material.material_id });

/** The material stays whole and run-local; the prompt carries only its pointer and the model reads it with the range reader. */
export function onDemandTextMaterial(material: AgentTextMaterial): AgentTextMaterial {
  return { ...material, read_by_range: true, delivery: "on-demand", total_chars: material.text.length, delivered_chars: 0 };
}

/** Said of what could not be read for a round: a failed read is no ending. */
export const UNREAD_NOW = { unavailable: true, told_before: "stands" } as const;

/** What a round is told instead of something that could not be read for it: what goes under the material id `under` (`AgentTextMaterial.unread`). */
export const unreadMaterial = (under: string, title: string): AgentTextMaterial =>
  ({ material_id: `${under}:unread`, title, text: JSON.stringify(UNREAD_NOW), unread: under });

const ACTION_SOURCE = "action";
/** What an action listed, among the sources a text repeats (`AgentTextMaterial.quotes`): it stands while an Agent may call that action. */
export const actionSource = ({ capability_id, provider_id }: ExactActionReference): MaterialRef =>
  ({ subject: { kind: ACTION_SOURCE, id: JSON.stringify([provider_id, capability_id]) }, pin: { mode: "current", read_revision: capability_id } });
export function actionOfSource({ subject }: MaterialRef): ExactActionReference | undefined {
  if (subject.kind !== ACTION_SOURCE) return undefined;
  const [provider_id, capability_id] = JSON.parse(subject.id) as [string, string];
  return { capability_id, provider_id };
}

/** Keep a material whole through the range reader when its header and verbatim body exceed the inline budget. */
export function planTextMaterial(material: AgentTextMaterial, maxChars = AGENT_TEXT_MATERIAL_CHARS): AgentTextMaterial {
  checkTextMaterial(material);
  if (material.read_by_range || (material.title.length <= AGENT_INLINE_MATERIAL_TITLE_CHARS
    && inlineMaterialHeader(material).length + 2 + material.text.length <= maxChars)) return material;
  return onDemandTextMaterial(material);
}

function checkTextMaterial(material: AgentTextMaterial): void {
  if (!material || typeof material.title !== "string" || !isNonEmptyString(material.material_id, AGENT_TEXT_MATERIAL_ID_CHARS) || typeof material.text !== "string") {
    throw new ActionError("actions.input_invalid", "Invalid text material ID, title or body", { kind: "invalid", text_key: "common.error.invalid" });
  }
  if ("source_version_uuid" in material && !isUuid(material.source_version_uuid)) {
    throw new ActionError("actions.input_invalid", "Invalid text material version UUID", { kind: "invalid", text_key: "common.error.invalid" });
  }
  const badSubj = material.subject !== undefined && (!material.subject || typeof material.subject !== "object" || !isNonEmptyString(material.subject.kind, 200) || !isNonEmptyString(material.subject.id, 16_584));
  if (badSubj || (material.material_ref !== undefined && (!material.material_ref || typeof material.material_ref !== "object")) || (material.read_revision !== undefined && !isNonEmptyString(material.read_revision, AGENT_READ_REVISION_CHARS))) {
    throw new ActionError("actions.input_invalid", "Invalid material reference or read revision", { kind: "invalid", text_key: "common.error.invalid" });
  }
}

/** Metadata and verbatim body share one data resource, never a role/system prompt. */
export function agentTextMaterialContent(material: AgentTextMaterial, maxChars = AGENT_TEXT_MATERIAL_CHARS): string {
  checkTextMaterial(material);
  if (!material.read_by_range && material.title.length > AGENT_INLINE_MATERIAL_TITLE_CHARS) throw new ActionError("actions.input_invalid", "Inline material title exceeds its length limit", { kind: "invalid", text_key: "common.error.invalid" });
  if (material.read_by_range === true) return JSON.stringify({ material_id: material.material_id,
    // The title says what the material is, so the model can choose whether to read it; an over-long one stays in the read.
    ...(material.title.length <= AGENT_INLINE_MATERIAL_TITLE_CHARS ? { title: material.title } : {}),
    tool: "read-round-text", units: material.title.length + 2 + material.text.length, layout: ["title", "\n\n", "text"] });
  const header = inlineMaterialHeader(material);
  const content = `${header}\n\n${material.text}`;
  if (content.length > maxChars) throw new ActionError("agent.material_too_large", "Inline material and source exceed the character limit", { kind: "too_large", text_key: "workbench.agent-host.error.material-limit", text_args: { limit: maxChars } });
  return content;
}

/** A Skill a round was frozen with (`AgentRunView.frozen.skills`), without its body (specs/archive/capability-pack/contract-design.md §2.5). */
export interface AgentFrozenSkill {
  ref: SkillSelection;
  name: string;
  /** Declared, only a description; what the round could use is `host_tools`. */
  tools: string[];
  /** It was in the round's frozen named list. */
  named: boolean;
}

/** A frozen Skill with the exact body the Host read for the round. Host composition only; the body is never in the run's record. */
export interface AgentRoundSkill extends AgentFrozenSkill {
  body: string;
}

export interface AgentMcpToolRef {
  server: string;
  tool: string;
  /** The tool's shape as chosen: execution refuses it once the service offers another shape, and the person chooses again. */
  version: string;
  server_label?: string;
  /** Pins the endpoint and launch configuration independently of credential freshness and tool schema. */
  configuration_version: number;
}

/** Explicit access to the documents of a configured MCP service, without its external tools. */
export type AgentMcpSourceRef = Pick<AgentMcpToolRef, "server" | "configuration_version" | "server_label">;

/** How much the model may think for a round: quick, balanced or deep (the provider's own low / medium / high). */
export type AgentReasoningEffort = "low" | "medium" | "high";

export const AGENT_REASONING_EFFORTS: readonly AgentReasoningEffort[] = ["low", "medium", "high"];

/**
 * A story-point estimate: any finite positive number. Which numbers a planner or a person may pick (a Fibonacci scale, say) is the plugin's
 * own rule; the platform checks only the shape its weighted progress needs (batch 113 A-63, decision 70: the platform does not validate
 * business values).
 */
export type AgentStoryPoints = number;
export type AgentEstimateSource = "agent" | "human";

export function isValidStoryPoints(value: unknown): value is AgentStoryPoints {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export interface AgentRunBudget {
  max_turns?: number;
  max_output_tokens?: number;
  max_total_tokens?: number;
  max_duration_ms?: number;
  /** Optional Host/session cap narrowing the model's context window (CHO-08). */
  context_window_tokens?: number;
}

/** Runtime limits are explicit positive safe integers; omitted values keep SDK defaults. */
export function parseAgentRunBudget(value: AgentRunBudget | undefined): AgentRunBudget | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ActionError("actions.input_invalid", "Invalid agent run budget", { text_key: "common.error.invalid" });
  const budget: AgentRunBudget = {};
  for (const field of ["max_turns", "max_output_tokens", "max_total_tokens", "max_duration_ms", "context_window_tokens"] as const) {
    const limit = value[field];
    if (limit === undefined) continue;
    if (!Number.isSafeInteger(limit) || limit < 1 || field === "max_duration_ms" && limit > MAX_TIMER_MS) throw new ActionError("actions.input_invalid", `Invalid agent run budget limit: ${field}`, { text_key: "common.error.invalid" });
    budget[field] = limit;
  }
  return budget;
}

/** Ordered steps supplied by the caller from its immutable confirmed Artifact. */
export interface AgentExecutionPlan {
  source: ArtifactReference;
  title: string;
  /** `depends_on` names earlier steps this one waits for; absent, a step waits for the one before it. */
  steps: Array<{
    id: string;
    title: string;
    acceptance: string;
    depends_on?: string[];
    parent_id?: string;
    story_points?: AgentStoryPoints | null;
    estimate_source?: AgentEstimateSource;
    estimate_reason?: string;
  }>;
}

/**
 * The role reference, instructions and tools admitted for this Run. Each later Run reads the current role when it starts.
 * `project_id` identifies the member's project and is null for a personal original.
 */
export type AgentFrozenCharacter = CharacterRoleSnapshot;

/** What a round recorded of the repository's instruction files it was given (`frozen.instructions`). */
export interface AgentRunInstructions {
  trusted: boolean;
  files: Array<{ path: string; chars: number; truncated: boolean; sha256: string }>;
}

/**
 * What a round found of code understanding for its directory (`frozen.code_intelligence`, Coding A4, CLS-01～03): each language its
 * directory uses, the program that understands it, and whether that program is here. Checked once when the round starts; nothing is
 * downloaded for it. A language that is `missing` is not checked this round, which is not the same as having no errors.
 */
export interface AgentRunCodeIntelligence {
  /** The person's language-servers file could not be used; no language was checked. */
  problem?: string;
  languages: Array<{
    /** A language id such as `typescript`, `python`, `rust`, `go`. */
    language: string;
    /** The program that understands it, as configured (a bare name or a path). */
    command: string;
    state: "ready" | "missing";
    /** Where a ready one was found: on this machine, or complete in this Home's own tools folder. */
    source?: "this_machine" | "tools";
  }>;
}

interface AgentFrozenStartFields {
  /** Body-free reference to the original text, not the assembled model task. */
  original_input?: import("./agent-inputs.js").AgentOriginalInputRef;
  /** Canonical earlier Run of this Session supplying the original input. */
  continued_from?: import("./agent-host-runtime.js").AgentRunRef;
  action_tools?: ExactActionReference[];
  /** The run used the Host's action gateway (see AgentStartRequest.action_gateway). */
  action_gateway?: true;
  /** Exact imported Skill ids used by this Run; the full Character snapshot remains immutable. */
  character_skill_ids?: string[];
  execution_plan?: AgentExecutionPlan;
  /** The earlier round of this session whose unfinished plan (its cells on the conversation's board) this Run continues, instead of a new plan. */
  continues_plan_of?: string;
  /**
   * Where the round works, as the project's folders were when it started (specs/shared-sources-and-surfaces §3): this says where,
   * never whether. Present on a round in a directory; a view shows it beside the project's folders now.
   */
  directories?: RunDirectories;
  /** Authoritative fixed Character content and source at start, never looked up for history. */
  character?: AgentFrozenCharacter;
  role_id: string;
  execution: AgentRoleExecution;
  provider_id?: string;
  model_id: string;
  /** Host-frozen context selection policy, absent when not wired for this runtime. */
  compaction?: { prompt_id: string; hash: string; above_tokens: number };
  /**
   * The window this Run was packed against (the model's own, narrowed only by an explicit budget cap), and whether the provider's input
   * count already includes cached prompt tokens. `stated_window_tokens` is recorded when a budget cap narrowed the model's stated window;
   * `window_unknown` is set when neither model metadata nor an explicit budget cap supplied a window size, so the runtime used its conservative fallback (CHO-08).
   * `compact_at_percent` is the person's compaction rate for this model, when they set one; it wins over the Agent's own line.
   */
  model_context?: { window_tokens: number; prompt_includes_cache: boolean; stated_window_tokens?: number; window_unknown?: true; compact_at_percent?: number };
  /** Present when the model was asked to think before answering (the provider's setting when the Run started): adaptive, or a budget. */
  thinking?: ModelThinking;
  /** The reasoning effort every model call of this Run was sent with; absent when none was chosen. */
  reasoning_effort?: AgentReasoningEffort;
  /**
   * Exactly the prompts this Run was frozen with, layer included.
   *
   * The layer travels so a surface can show *who* said each part — product,
   * Plugin role, or project. Without it the list is a flat set of ids that
   * nobody can attribute, which is the state this used to be in.
   */
  prompts: Array<{ prompt_id: string; owner_id?: string; hash: string; layer: AgentPromptLayer;
    /** Present when the run used the person's edit of this prompt (its revision) instead of the default. */
    user_revision?: number }>;
  skills: AgentFrozenSkill[];
  /** The person asked for this round without Skills of the model's own choosing. */
  auto_skills?: false;
  /** The platform started it, as the conversation went on: what it waited for was over (`wait`), or a question of a round that had ended was answered (`answer`). Its plugin hears of it from this (`AgentSessionStatus.goes_on_runs`). */
  goes_on?: "wait" | "answer";
  /** The round answers one call of its plugin's (`services.agents`, a role that only reads or reports) and is all of it: nothing goes on from it by itself, and it is no conversation the person opens. */
  one_call?: true;
  /**
   * The platform has the plugin's conversation do this work (`agent.conversation.takes_work`, `services.agents`), and whoever asked for it tells the person these things
   * of it itself, and of what goes on from it as a wait is over or its question is answered (`goes_on`: that round has it from this one); the platform tells the
   * rest, and a round the person starts or has go on after it was over. Absent on every other round.
   */
  caller_tells?: import("../platform/work-schedule-types.js").WorkExecutorTelling[];
  /** The language the round was told to reply in (`AgentStartAuthority.reply_language`); absent when it was told none. */
  reply_locale?: UiLanguageTag;
  /**
   * The execution reminders this round may be given (62-4B-1f). Absent on a round the runtime started without them.
   */
  execution_reminders?: import("./agent-execution-reminders.js").AgentExecutionReminders;
  /**
   * The repository's own instruction files this round was given, written once after it started from what the runtime packed
   * (specs/coding-harness-optimization/batch12-design.md §3.6): whether the Host trusted the project, and each file's path, the
   * packed length, whether it was cut, and the hash of the packed text. Absent on a round without a directory, on a round from
   * before this was recorded, and when recording failed; a round that read none while trusted has `files: []`.
   */
  instructions?: AgentRunInstructions;
  /** Code understanding for the round's directory (Coding A4); absent on a round that has none and on rounds from before this was recorded. */
  code_intelligence?: AgentRunCodeIntelligence;
  mcp_tools: AgentMcpToolRef[];
  mcp_sources?: AgentMcpSourceRef[];
  host_tools: string[];
  text_materials: Array<{ material_id: string; title?: string } & Pick<AgentTextMaterial, "must_hold" | "listed_texts"> & AgentMaterialSource & AgentMaterialOrigin>;
  /** Images the model was shown in this Run (references only: the caller's attachments, read again to show them). */
  image_materials?: Array<{ material_id: string; title: string; media_type: string; attachment: MaterialRef }>;
  budget: AgentRunBudget | null;
}

export type AgentFrozenStart = AgentFrozenStartFields & AgentWorkspace & ActionCallOrigin;

/** Who a session or a round is for: the project, plugin installation and person. The Host fills it in from the call, never from a plugin's input. */
export interface AgentSessionOwner {
  project_id: string;
  plugin_id: string;
  install_id: string;
  actor_id: string;
}

/** The role the person picked for a conversation (`agent.conversation.character.set`), with these of its Skills; null: none. What the platform has go on there works as that one, where they picked it since the round that waited or asked began. */
export type AgentChosenNow = Required<Pick<AgentStartInput, "character">> & Pick<AgentStartInput, "character_skill_ids">;

/** What a plugin asks a session to be created with (`agent.session.create`). Where its rounds work is each round's own choice. */
export interface AgentCreateSessionInput { title: string; role_id?: string; /** What the plugin's page knows it by, as a round says it (`AgentStartInput.session_item`): so that it is known before its first one. */ session_item?: string }

/** The Host's request to a runtime: the plugin's input and who it is for, from the call. Host and adapters only. */
export type AgentCreateSessionRequest = AgentCreateSessionInput & AgentSessionOwner & {
  /** The folder its first round works in, when that is said before there is a round. */
  directory?: AgentWorkingDirectory;
  /** What counts as done for the work it was opened for, in words: told to each of its rounds but one the person opens in their own words. */
  done_when?: string;
  /** The conversation whose AI asked for the work it is opened for: what the person chose for that one holds here as for a branch of it (`AgentHandoutsPort.answersTo`). */
  asked_in?: string | undefined;
  /** It is made only for another AI to look over the work of this conversation (`AgentSecondLook`): no conversation of anybody's. */
  looks_over?: string | undefined;
};

/**
 * How a conversation's next round starts, as long as `after` is the latest one somebody started (null: nobody did yet). Those it went on with by
 * itself in between leave it standing: they are of the work before. The one somebody starts next uses it, and says it from then on.
 */
export interface AgentSessionNext { after: string | null; role_id?: string; directory?: AgentWorkingDirectory }

/**
 * The role as the Host froze it, taken from the Plugin's own declarations.
 *
 * An adapter receives this and never invents a prompt, a version or a wider
 * execution level: prompt bodies belong to the Plugin package, and the Host is
 * the only place allowed to decide what a Run is permitted to do.
 */
export interface AgentFrozenSubagentRole {
  /** `HELPER_ROLE_ID` is the platform's own: the one a dispatch that names no Character gets, and the only one that reads memory as its parent does. */
  role_id: string; name: string; execution: AgentRoleExecution;
  prompts: Array<AgentPromptText & { position?: "after_character" | "round_tail" }>; host_tools: string[];
}

/**
 * Sub-tasks a round hands to separate works of the same person and scope (the Host's delegation, where the
 * runtime has no sub-agents of its own). Each delegated work is a real work with its own session: its changes still
 * wait for the person's confirmation, and it cannot delegate further.
 */
/** One thing a delegated work's result must satisfy, as the delegating round states it. The Host numbers them r1, r2, … in order. */
export interface AgentDelegatedRequirement {
  statement: string;
  expected?: string;
  /** The person must look at this one themselves. Left out, no approval step is added for it. */
  requires_person?: boolean;
}

/**
 * Where a delegated work's requirements stand, as the platform found it (`modules/acceptance`): which delivered version, what
 * was verified and what the person decided. Never the work's own word: a check that rests only on what the work said is not verified.
 */
export interface AgentDelegatedAcceptance {
  /** The delivered version these findings are about; null while the work has reported none. */
  version: string | null;
  counts: { total: number; verified: number; needs_person: number; accepted: number; satisfied: number };
  /** `reported`: the work reported a check of this item on the version it stands on. `person`: `pending` whenever the item waits for the person — asked of them, or delivered without a machine check. */
  items: Array<{ id: string; statement: string; reported: boolean; verified: boolean; gap: string | null; person: "accepted" | "returned" | "pending" | "not_needed"; returned_because?: string }>;
}

/** What a delegated work reports when it hands its result back: what changed and, requirement by requirement, what it checked and saw. */
export interface AgentDeliveryReport {
  summary: string;
  /** From the second delivery on: the requirements this round changed anything for. The rest keep what was found and decided. */
  touched?: string[];
  checks: Array<{ requirement_id: string; verdict: "supports" | "contradicts"; method: string; observed: string; hands_on?: boolean;
    artifacts?: ArtifactReference[]; command_call_ids?: string[] }>;
}

/** A delegated work with requirements records its delivery through this, on its own object and as itself; the Host names the object and the round. */
export interface AgentDelivery {
  /** Authoritative standing and number of checks actually recorded. The tool owns the model-facing explanation. */
  report(input: AgentDeliveryReport, signal?: AbortSignal): Promise<readonly [standing: AgentDelegatedAcceptance, recorded: number]>;
}

/**
 * A write a part sent and got no answer for: which kind of write it was (an action and whose it is, a command, a file change), and what the person has said
 * became of it. `unknown`: they have not. What it was to write stays with the part.
 */
export interface AgentPartWrite {
  readonly write: string;
  readonly outcome: "unknown" | "happened" | "not-happened";
}

export interface AgentDelegatedWork {
  /** The original board attempt whose terminal state this receipt conveys. */
  result_run_id?: string;
  /** Still-open facts the assigning session may supply. Decisions stay in the person's own channel. */
  information?: { pending_id: string; prompt: string; fields?: readonly Pick<import("./agent-interaction.js").AgentQuestion,
    "prompt" | "type" | "min" | "max" | "integer" | "unit">[]; choices?: readonly { field: number; labels: string[]; allow_other: boolean }[] };
  work_id: string;
  title: string;
  /** The work's state: running, waiting-input/-review (on the person), completed, failed, stopped… */
  state: string;
  /** Its latest reply, shortened. */
  reply?: string;
  /** What it sent and got no answer for. Until the person has said of one, nobody does it again. */
  writes?: readonly AgentPartWrite[];
  /** Objects it produced or changed, as their owners name them. */
  results?: Array<{ kind: string; id: string; revision: string | null }>;
  /** Follow-ups sent to it so far; the Host refuses more than the limit. */
  follow_ups: number;
  /** The person took this part back into the delegating work: it is finished there, not followed up here. */
  taken_back?: boolean;
  /** As it is handed out or called back: what the person attached that did not go along (`AgentHandoutOriginal.left_out`). */
  left_out?: readonly string[];
  /** What the delegating round should make of this state, in words (set when the person took it back, and with a `review`). */
  note?: string;
  /** Its requirements and where each stands, when it was handed any. */
  requirements?: AgentDelegatedAcceptance;
  review?: AgentDelegatedReview;
}

/**
 * Another AI looked its code over: how many findings are left, of how many files, and what nobody could establish. The person sees the findings themselves
 * under the answer the result came back to (115-8).
 */
export interface AgentDelegatedReview { readonly left: number; readonly files: number; readonly unverified: readonly string[] }

export interface AgentReportRange {
  /** Omitted: to the end of the report. */
  work_id: string; request_id: string; run_id: string; offset: number; length?: number;
}

/** What a part is handed: everything of it goes to whoever does it. `requirements`: what the result must satisfy, item by item. */
export interface AgentHandoutInput {
  title: string; brief: string; acceptance: string; materials?: Array<{ title: string; text: string }>;
  requirements?: AgentDelegatedRequirement[];
}

/**
 * What goes along with a part as the person gave it: their words, whole, and what they named or attached with them. The Host puts it in from its own
 * record. The Agent that hands the part out neither writes it nor can say that words of its own are the person's.
 */
export interface AgentHandoutOriginal {
  /** Each thing they said for it, oldest first, by what the runtime knows it as: what opened the round, and what they added while it ran. */
  readonly said: ReadonlyArray<{ readonly input_id: string; readonly text: string }>;
  /** `at`: where the scene keeps it, which looks once more whether it may still be read before the part begins. `text`: absent where it stays with its owner, and only goes along as the part begins. */
  readonly materials?: ReadonlyArray<{ readonly input_id: string; readonly title: string; readonly text?: string; readonly at: string }>;
  readonly skills?: ReadonlyArray<{ readonly input_id: string; readonly title: string; readonly ref: SkillSelection }>;
  /** By title, what they attached that cannot go along: a picture, a file without text, one that may not be read any more. */
  readonly left_out?: readonly string[];
}

/** The person's yes to a part going to another plugin: who takes it, in which folder, and whether it holds for this one alone. `original`: what they were shown goes along. Made by `permit` and used by the call it was made for. */
export interface AgentHandoutPermit { readonly role: string; readonly plugin_id: string; readonly tool?: never; readonly workspace_id: string | null; readonly once: boolean; readonly original?: AgentHandoutOriginal }
/** The same for a part that goes to another AI tool on this computer (`tool`, an entry of the external tool registry). It always works in a folder. */
export interface AgentToolPermit { readonly role: string; readonly tool: string; readonly plugin_id?: never; readonly workspace_id: string; readonly once: boolean; readonly original?: AgentHandoutOriginal }

export interface AgentDelegation {
  /** Its parts take requirements item by item and a place on the work line (`start`); absent, the tool does not offer them. */
  readonly itemized?: true;
  inform?(workId: string, pendingId: string, facts: readonly string[], signal?: AbortSignal): Promise<{ basis: string[] }>;
  /**
   * What a part asks for information (`ask-user`, purpose `information`) this conversation may settle in its own words (`inform`), where what it was given does not say. It
   * is kept as its answer, never as the person's. Absent, it may only quote. What a part asks of the person is theirs either way.
   */
  readonly decides?: true;
  /** Whoever works here hands a part only to a member of its own team, by its role's id: one that names none is refused, never done by somebody who is no member. */
  readonly members?: true;
  /**
   * `role`: one of the roles offered this round (its id); the part is then done as exactly that role, else as the scene's own.
   * `for_event`: the event on the work line it is done for; `track`: it becomes an event of its own (specs/work-line §5). Neither: it belongs to no event.
   * `requirements`: what the result must satisfy, item by item; they are hung on the sub-task's own object and the person can go through them (specs/proactive-assistant §7.3.1).
   */
  start(input: AgentHandoutInput & { role?: string; permit?: AgentHandoutPermit | AgentToolPermit; for_event?: { kind: string; id: string }; track?: true; /** The model's call this is. */ call_id?: string }, signal?: AbortSignal): Promise<AgentDelegatedWork>;
  /** The delegated works (all or selected). An explicit wait ends on the first return, queue, pause, question or review. */
  status(input: { work_ids?: string[]; wait_ms?: number }, signal?: AbortSignal): Promise<AgentDelegatedWork[]>;
  /** One page of a terminal report from a person's accepted request in this work's own child. */
  readReport?(range: AgentReportRange, signal?: AbortSignal): Promise<{ text: string; next: number | null }>;
  /** Tell a delegated work what to fix or add (its next round); bounded per work. */
  follow_up(workId: string, text: string, signal?: AbortSignal, permit?: AgentHandoutPermit | AgentToolPermit, call_id?: string): Promise<AgentDelegatedWork>;
  /**
   * What the person has said since the part was last given anything of theirs goes to it as they wrote it: into the round it is at work in, or beside its
   * assignment while that waits for its turn. Nothing else does while it is at work, so a caller names the part and adds no words. Refused where nothing of the
   * part's own is under way that could take it in: it is kept for the part then, and goes along with its next `follow_up`. Absent, a part is told more once it has ended.
   */
  pass_on?(workId: string, signal?: AbortSignal, call_id?: string): Promise<AgentDelegatedWork>;
  /**
   * Whether this part may go where its role works. Undefined for one that is done here, which needs nobody's yes. For another plugin's or another tool, what the
   * person lets for good, else what they say now: the round waits for them. Asked before anything is written, so a round stopped meanwhile left
   * nothing half done. It is given all that `start` is, so the person reads what goes. `folder`: the one the person named, when they did. With `work_id`, a part that is asked to do more.
   */
  permit?(input: AgentHandoutInput & { role: string; folder?: string } | { work_id: string; text: string }, signal?: AbortSignal): Promise<AgentHandoutPermit | AgentToolPermit | undefined>;
  stop(workId: string, signal?: AbortSignal): Promise<AgentDelegatedWork>;
  /** The same for a round whose role changes nothing: a part goes only to a role another plugin declares to read only, and is told more, answered or stopped only while it works so there. Absent, such a round hands nothing on. */
  looking?(): AgentDelegation;
  /** It is that one (`looking`). */
  readonly looks?: true;
  /**
   * The same for a round nobody is there for, which changes nothing itself: it hands on to the one plugin the person chose beforehand and to nobody
   * else, and only while they let work go there for good. It asks nobody. What it hands out has its folder there to itself, and where it has none begins once what
   * an earlier round of the same `line` handed out is over.
   */
  chosen?(to: AgentChosenTaker): AgentDelegation;
  /** It is that one (`chosen`): the person gave it to this round itself, so the round has it whatever its role leaves out. */
  readonly chose?: true;
}

/** Whom the person chose, before there was a round, to do what has to be changed. `workspace_id`: which of its folders, where it has several. */
export interface AgentChosenTaker { readonly plugin_id: string; readonly workspace_id?: string; readonly line: string }

/**
 * Memory receipts carry a closed outcome key in `note`. The gateway supplies and tracks the
 * corresponding internal instruction for the next send. Human-readable diagnostics stay with the owner.
 * A round's own memory tools follow its read and formation permissions. `remember` and `forget` rest on the person's own words and wishes, so a delegated work, whose only words are the delegating work's brief, gets neither.
 */
interface AgentMemoryToolControl {
  /** One trusted invocation, generated by the executor, never the model's tool-call id or arguments. */
  readonly operation_id: string;
  /** The actual tool/Run cancellation, retained through formal storage and ledger commits. */
  readonly signal: AbortSignal;
}
/**
 * What an AI is given of the person's memories: first the directory, one line for each card with something it may read here and `places`,
 * the cards it may keep something on; then, for a card or words it names, the memories themselves.
 */
export interface AgentMemoryListing {
  directory?: { cards: import("./memory-cards.js").MemoryCardLine[]; unfiled: number; places?: import("./memory-cards.js").MemoryCardPlace[] };
  items: Array<{ memory_id: string; used_in: import("./memory.js").MemoryUsedIn; text: string; version?: number; /** The situation it is limited to, in a few words. */ when?: string; noted_at?: string; check_first?: true; conflicts_with?: string[]; other_work?: true }>;
}
export interface AgentMemoryTools {
  /**
   * Passed through the platform's write gate (specs/archive/memory-system §6.2); it throws with the reason when the write is refused
   * (switched off, refused). What the person asks to keep is kept, a password included (user decision 61); `memory.erase` takes it out again. It is recorded as the person's own words (“you said”) only when `text` is the whole of one message they typed in this work, as the Host saved it, apart from case, width, spacing, quotation-mark style and one sentence mark at the very end (nothing else: a superscript, a ligature or an invisible character is not a space or the plain form). A paraphrase, a part of a message, words of two messages joined, a project's name put in: not theirs. It is left as the Assistant's suggestion for them to accept: the result then has an empty `memory_id`, the suggestion's `candidate_id`, and the `memoryCandidate` receipt (D32). The judgement is against the saved message, never against `said`, which is only a pointer, and what is kept is the saved message as they wrote it, not the text given here. A duplicate reports whether the existing item is active, disabled or expired.
   */
  remember?(input: { text: string; said: string; /** Only for the Character carrying this work. */ for_character?: boolean; kind?: "preference" | "convention" | "fact" | "experience"; /** The card it goes on, from `list-memories`. */ card_id?: string; replaces?: string;
    /** A future ISO time when the person said it holds only for a while (today, this week…): kept short-term until then. Absent: long-term. */
    expires_at?: string }, control: AgentMemoryToolControl): Promise<{ memory_id: string; note?: "memoryCandidate" | "memoryIncognito" | "memoryWaits" | "memoryDuplicate" | "memoryDisabled" | "memoryExpired"; candidate_id?: string; /** Where it is used, or would be once they accept it: a card may have what is put on it used everywhere. */ used_in?: import("./memory.js").MemoryUsedIn }>;
  /** What is kept and in effect. A round's own look-up answers with everything but the words, which `hand_over` brings; a sub-task's answers with them. */
  list(control: AgentMemoryToolControl, asked?: { card_id?: string; query?: string; asked_for?: boolean }): Promise<AgentMemoryListing>;
  /**
   * Has the runtime put the words of these before the model. They are in no tool's answer, which would stay in the conversation: it asks again
   * before each request whether they may be read, and leaves out one the person took back. `given`: with this call; `above`: the request before it
   * had them. The runtime does not bring the rest: they are kept for another plugin's work or limited to one, there is no more room for them, or one
   * it already carries has just changed. Those the look-up answers with. Absent for a sub-task: the runtime carries no memory for it.
   */
  hand_over?(memoryIds: readonly string[], signal: AbortSignal): Promise<{ given: readonly string[]; above: readonly string[] }>;
  /** Told which ones this round was handed, for the rounds of its conversation after it. */
  opened?(memoryIds: readonly string[]): void;
  /** Told which ones an answer had the words of: a long list goes out a page at a time. */
  shown?(memoryIds: readonly string[]): void;
  /** Switches one off (not a delete: the person can switch it on again or delete it in settings), as the Assistant's change. */
  forget?(memoryId: string, control: AgentMemoryToolControl): Promise<{ forgotten: boolean; note?: "memoryForgotten" }>;
  /**
   * Takes one passage (a password, a key) out of one memory for good, on the person's asking: their asking is the consent (user decision 61).
   * The memory keeps everything else under a new id with the passage as ••••; the old one, its versions and its ledger copies are purged. The
   * one permission check of every memory edit decides it for the Assistant's own call. Absent where `forget` is, and where `erase_unasked` stands in its place.
   */
  erase?(input: { memory_id: string; passage: string }, control: AgentMemoryToolControl): Promise<{ erased: boolean; memory_id?: string; text?: string; note?: "memoryErased" | "memoryErasedUnrecorded" }>;
  /** In place of `erase` in a round that did not begin with a message the person typed: the tool is listed all the same, so the tools stand from one round to the next, and refuses every call. */
  erase_unasked?: true;
  /** Suggest keeping something the person did not ask for: a candidate only, until they accept it. Absent: this round may not suggest. */
  propose?(input: { text: string; why: string; applies: string; card_id?: string;
    /** A card to make with it, in the category of the card `beside`. */
    new_card?: { beside: string; name: string; keeps: string; open_when: string } }, control: AgentMemoryToolControl): Promise<{ candidate_id: string; note: "memorySuggested" }>;
}

/** Original proposal authority; it never carries the later approver's transport lifetime. */
export interface AgentActionReviewControl {
  readonly accountSelection?: import("../platform/actions.js").ServiceSelection;
  readonly reviewedAccount?: import("../platform/actions.js").ActionCallContext["reviewed_account"];
  beforeEffect(): void | Promise<void>; assertCurrent(): void;
}

/** The Host's original installed provider, resolved with the original action registration. */
export interface AgentActionReviewAuthority extends AgentActionReviewControl {
  /** A direct MCP tool's own facts, for the permission service. Absent for every other action. */
  mcpTool?(): Promise<import("./agent-host-ports.js").AgentMcpToolFacts & { confirmationRequired(): boolean }>;
}

/** A single report tool bound to the launching installation and run. Its input cannot name a target. */
export interface AgentRoundReport {
  view: ActionView;
  submit(input: unknown, signal: AbortSignal): Promise<unknown>;
}

/** Which tool call an action is made for, and the round it belongs to, as the runtime has them: a subtask's call belongs to the round that started the subtask. `run_id` is absent when the runtime names no run. */
export interface AgentActionStep { readonly call_id: string; readonly run_id?: string }

export interface AgentActionClient {
  discover(): Promise<readonly ActionView[]>;
  /** Point-lookup of one action without listing the full directory. */
  discoverOne?(reference: ActionReference): Promise<ActionView | undefined>;
  /** Host-only. Only the launching read-only round binds this tool. Child rounds receive their own ordinary action clients. */
  bindRoundReport?(): Promise<AgentRoundReport>;
  /** Who reads this round's replies: absent, the person; `work`, the work that handed this one over (a delegated work reports to it). */
  reader?: "work";
  /** Delegate sub-tasks to separate works (see AgentDelegation). Absent: this round cannot delegate. */
  delegate?: AgentDelegation;
  /** Report what this work delivers against the requirements it was handed (see AgentDelivery). Absent: it was handed none. */
  deliver?: AgentDelivery;
  /** Authorized memory tools for the person (see AgentMemoryTools). Absent: this round has no memory tools. */
  memory?: AgentMemoryTools;
  /** Record a proposal for the person; validated against the current capability. Absent: this caller takes none. */
  offer?(offer: AgentActionOffer, signal?: AbortSignal): Promise<{ offer_id: string }>;
  /** Record several things as one card. `left_out` are the places in `items` of what this person cannot be shown or offered here; without `offer_id` too little was left and there is no card. Absent: this caller keeps no such card. */
  offerCard?(card: AgentOfferCard, signal?: AbortSignal): Promise<{ offer_id?: string; left_out: number[] }>;
  /** Validate an input exactly as dispatch will, running nothing; throws the contract's own error. */
  check?(reference: ExactActionReference, input: unknown): Promise<void>;
  /** This round names Skills by the handles its own list gives them, so a refused Skill read is explained by the handle and not by the contract. */
  readonly skillHandles?: true;
  /** Pin the selected original registration and grant while forming a review, before waiting for a decision. `call`: the one it is for, and whether its round still goes on. */
  prepareReview?(view: ActionView, input: unknown, automaticPolicy?: "reversible", call?: { readonly step: AgentActionStep; assertCurrent(): void }): Promise<AgentActionReviewAuthority>;
  /**
   * Whether this change may run without the person's confirmation. For the Assistant: it declares how it is undone, its undo is offered
   * now, and the person has not set it to confirm each time. For a platform Agent's own workspace: it reaches nothing outside that. Absent:
   * every change is confirmed.
   */
  direct?(view: ActionView): boolean;
  /** `false`: nothing this round calls is put to the person, so it is offered no tool that would wait for their confirmation. */
  readonly confirms?: false;
  invoke(reference: ExactActionReference, input: unknown, signal?: AbortSignal,
    memorySelection?: { assert_current(): void }, review?: AgentActionReviewControl,
    holdRead?: ActionSkillRound["hold_read"], step?: AgentActionStep): Promise<unknown>;
  /**
   * Trusted Host composition only: the frozen model's text budget for the `auto` Skills this round reads of its own choice
   * (`skillAutoChars` of its context window, user decision D-15). The client writes it into the `skill_round.auto_chars` of its
   * later calls. Absent, or never called because the window is not known: the round reads no Skill of its own choice. A gateway
   * subagent's client keeps it; the child is budgeted from the window of the model it runs on when it is bound.
   */
  budgetSkills?(autoChars: number): void;
  /** Host-verified selections delivered by a supplement, only in the round that actually took it. */
  includeSkills?(named: readonly SkillSelection[], categories: readonly string[]): void;
}

export interface AgentFrozenRole {
  result_schema?: AgentRoleDeclaration["result_schema"];
  /** Trusted Host composition only: what this run may read of the person's memory, and what of it the run starts with. */
  memory?: AgentRecalledMemory;
  /** Trusted Host composition only. `operate` lets the gateway request changes; reads are always allowed. */
  action_gateway?: { client: AgentActionClient; operate: boolean; report?: AgentRoundReport };
  /** Trusted Host composition only: how a round without the gateway opens the cards of `memory.directory`. It looks up and does nothing else. */
  memory_lookup?: AgentMemoryTools;
  /** Trusted Host composition only. Never serialized into run history. */
  actions?: { tools: ActionView[]; client: AgentActionClient };
  character_skill_ids?: string[];
  /**
   * Trusted Host composition only: the round may use the side panel's browser and the computer (specs/archive/side-panel), under the person's
   * switches; a round that may not operate only looks. Asked again before each look and act: false once the person took the permission back.
   */
  side_panel?: () => boolean;
  /** Trusted Host composition only: it would have the side panel, had the person not taken the plugin's permission for it back (`AgentRunView.no_browser`). */
  side_panel_off?: true;
  /** The round answers one call of its plugin's (`frozen.one_call`). */
  one_call?: true;
  /** Trusted Host composition only: `frozen.caller_tells`. */
  caller_tells?: import("../platform/work-schedule-types.js").WorkExecutorTelling[];
  /**
   * Who starts the round: the person, or a job of the plugin with nobody there: with `side_panel`, only as it goes on from a round that had it.
   * `telling`: the Host, only to tell the person something in their conversation. It neither counts among the rounds the session went on in by itself nor begins that count again.
   */
  started_by?: "person" | "job" | "telling";
  /** Trusted Host composition only: where the round works, frozen into its record (`directories`). */
  directories?: RunDirectories;
  subagents?: AgentFrozenSubagentRole[];
  character?: AgentFrozenCharacter;
  /** Instructions from the selected Character, including the imported files chosen for this round. */
  character_instructions?: string;
  role_id: string;
  execution: AgentRoleExecution;
  /** Separate selection prompt: never composed into the executing role. */
  compaction?: { prompt: AgentPromptText; window_ratio: number; keep_ratio?: number };
  /** What the plugin declares for a round where neither its request nor the person's settings say. The adapter drops what the model cannot take. */
  preferred?: Pick<AgentStartInputFields, "reasoning_effort"> & Pick<AgentRunBudget, "max_output_tokens" | "max_total_tokens">;
  /** Replies in a row that moved nothing on before the round stops and says so. */
  stuck_after?: number;
  /**
   * The Host assigns project and task prompts to the slot after the selected Character. The reply language is `round_tail`: the
   * round's own word, sent at the tail of the round's dynamic system part, never inside the cached instructions (decision 92 ⑤).
   */
  prompts: Array<AgentPromptText & { position?: "after_character" | "round_tail" }>;
  /** Exact Skill bodies resolved by the Host, never accepted from the request. */
  skills?: AgentRoundSkill[];
  /** The language the Host told the round to reply in; its words are among `prompts`. */
  reply_locale?: UiLanguageTag;
  /** Trusted Host composition only: the round may read the repository's own instruction files (`AgentStartAuthority.directories`). */
  instructions_trusted?: true;
  /** Host tool names this role may call. */
  host_tools: string[];
}

interface AgentStartInputFields extends MaterialNotices {
  /** Ask a closed question again using the attached, unconfirmed draft. Never confers authority or proves personal input. */
  reask?: true;
  /** Require this exact queued answer from the ended Run through acceptance. Only an explicit queued: "carry"
   * also consumes the rest of the Session queue. A subtask continuation requests just [queued_input_id]. */
  resume_answer?: { run_id: string; pending_id: string; queued_input_id: string };
  /** Host-proven original text before assembly. Mutually exclusive with continued_from; person requires Host authority. */
  original_input?: import("./agent-inputs.js").AgentOriginalInputDraft;
  /** Reuse the original input of this exact Run in the same Session, without creating a new personal statement. */
  continued_from?: import("./agent-host-runtime.js").AgentRunRef;
  /**
   * `from-stop`: this round goes on from where `continued_from` (required, and ended) stopped. The Host gives the round its own record
   * of that round as one English data material (`STOPPED_ROUND_MATERIAL_PREFIX` + its run id) and a fixed instruction on using it;
   * the task stays the caller's words and never carries the record.
   */
  resume?: "from-stop";
  action_tools?: ExactActionReference[];
  /**
   * Instead of one tool per action, the Host's gateway — find the actions in scope, run a read, or request a change (held for review,
   * and only for a role that may operate). The action directory is read at every call, so installing, upgrading or switching off an
   * action takes effect at once. Exclusive with `action_tools`. A round a plugin starts (`agent.run.start`) that says neither has it;
   * `false`, or `action_tools` with the actions it is held to, leaves it out.
   */
  action_gateway?: boolean;
  /** Explicit subset of the selected Character's imported Skills. Empty uses rules only. */
  character_skill_ids?: string[];
  execution_plan?: AgentExecutionPlan;
  /**
   * Continue the unfinished plan of this earlier round in the same session: its cells on the conversation's board. The plan
   * must be exactly the one that round was frozen with; a person's inserted and skipped steps carry over because the cells do.
   */
  continue_plan_of?: string;
  /** The wait this round was queued behind (see queueProjectRound); the round takes its cell over when it starts. Refused
   * (`agent.queue_given_up`) when that wait was given up or already started a round. */
  queued_wait_id?: string;
  /** Automatic pickup of this SDK child wait. Requires the original child's execution grant and leaves personal input queued. */
  background_wait_id?: string;
  /** The supplements waiting in this session that the round takes (agent-inputs); none when absent, unless the session says `auto`. */ queued?: import("./agent-inputs.js").AgentQueuedInputs;
  /** The session's name as the person sees it, for the project's list of work under way. */
  session_title?: string;
  /**
   * The plugin's own id of what this conversation is on its page, where that is not the session's: what the platform tells the person of the conversation
   * opens it there (`open.id` of a notification). It means nothing else to the platform, names nothing of another plugin's and lets nobody at anything.
   */
  session_item?: string;
  /**
   * The role chosen for the task, as a stable choice (an original, a member of this project, or the Assistant itself); never a
   * version. The Host pins the version: a session keeps the version its earlier round froze for the same choice, and a new choice
   * is resolved by Characters now, which refuses one that is turned off.
   */
  character?: CharacterTaskSelection | null;
  session: AgentSessionRef;
  /** The assembled task for this Run; it may contain Host-derived text and is not proof of personal authorship. */
  task: string;
  /** One of the plugin's own roles. Absent: the one the conversation's last round ran as, or the one it declares for a new conversation. */
  role_id?: string;
  /** A configured provider/model selected for this run, resolved by the Host. */
  model_selection?: { provider_id: string; model_id: string };
  /** Refused unless the selected model is marked as taking a reasoning effort. */
  reasoning_effort?: AgentReasoningEffort;
  text_materials?: AgentTextMaterial[];
  /**
   * The pieces the person picked for this round, by exact reference. The Host reads each as the
   * round starts, under the caller's own authority and never wider (`AgentStartAuthority.materialReaders`), and adds them to
   * `text_materials`; one it cannot read refuses the round with `agent.material_unreadable` before anything is sent.
   */
  materials?: AgentPickedMaterial[];
  /** Where the read picks go in `text_materials`: before its entry at this index (absent: before all of them). */
  materials_at?: number;
  /** What the caller does with a live pick whose file changed since it was picked (absent: `refuse`), unless the pick says its own (`changed`). */
  materials_changed?: AgentPickChangedPolicy;
  /**
   * The answer cites the picks (91-4 CUI-11). Each pick that travels with its text is addressed `#ref-<name>-<n>`, n its place among
   * `materials` from 1 and the name taken from the picks and the revisions read: the same texts keep their addresses in every round, and
   * an address never names two texts. Its header gives the model its
   * first line's address and how many lines it has, and the round's frozen material records the address as `cite`. Absent: none is.
   */
  materials_cite?: boolean;
  /** Images for the model to see in this Run; refused when the selected model is marked as not seeing images. */
  image_materials?: AgentImageMaterial[];
  /**
   * Exact references to Skills of the shared catalog (`skills.catalog.list@1`), once each. What to load, not who named them: a `manual` Skill is read only if the Host's frozen named list for
   * this round has it (specs/archive/capability-pack/contract-design.md §3.1).
   */
  skills?: SkillSelection[];
  /** `false`: the person asked for this round without automatic Skills; only those in `skills` can be read (`skill_round.auto`). */
  auto_skills?: false;
  mcp_tools?: AgentMcpToolRef[];
  mcp_sources?: AgentMcpSourceRef[];
  budget?: AgentRunBudget;
}

/** What a plugin asks a Run to be started with (`agent.run.start`): no identity, no role; the Host adds both. */
export type AgentStartInput = AgentStartInputFields & AgentWorkspace;

/** The Host's request to a runtime: the plugin's input, who it is for (from the call) and the role the Host froze. Host and adapters only. */
export type AgentStartRequest = AgentStartInput & AgentSessionOwner & {
  role_id: string;
  /**
   * Filled in by the Host before the adapter is called. Absent only on a direct
   * adapter call, which an adapter must refuse rather than guess around.
   */
  role?: AgentFrozenRole;
};
