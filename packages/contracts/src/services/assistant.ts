import type { ActionRecovery } from "../platform/action-errors-and-client.js";
import type { RecurrenceTiming } from "../platform/recurrence.js";
import type { Page } from "../platform/refresh.js";
import type { AssistantSubtaskBinding, AssistantMemoryCandidate, AssistantRoundMemory, AssistantCard, AssistantWorkCard, AssistantPreparedCard, AssistantActivity, AssistantPendingReview, AssistantRoundResult } from "./assistant-parts.js";
import type { CharacterChoiceRef, CharacterRoleRef } from "../modules/characters.js";
import type { ModelThinking } from "./models.js";
import type { MaterialRef } from "../platform/project-materials.js";
import type { SkillRef, SkillSelection } from "./agent-definitions.js";
import type { SkillCatalogEntry, SkillPick } from "./skills.js";
import type { DirectoryReadOrigin } from "../platform/plugin-directory.js";
import type { OwnedTextRef } from "../platform/ui-surface-types.js";
import type { AgentReviewWords, AgentMaterialUse, AgentRetryWait, AgentRunPhase, AgentRunPicture, AgentRunUsage, AgentSurfaceWait, AgentUsageCoverage, AgentRuntimeDiagnostics, AgentTurnView } from "./agent-host.js";
import type { AgentPendingQuestion, AgentQuestionReask } from "./agent-interaction.js";
import type { AgentInputSend, AgentQueuedInput, AgentSteerMode } from "./agent-inputs.js";
import type { PartitionId } from "../platform/partition-scope.js";
import type { MemoryConversation, MemoryKept } from "./memory.js";

export type { AssistantRoundChange, AssistantStreamFrame } from "./assistant-parts.js";
export { subtaskSegment, subtaskOfSegment, type AssistantSubtaskBinding, type AssistantSubtaskRef, type AssistantSubtaskCommand, type AssistantSubtaskReview, type AssistantSubtaskView, type AssistantRequestResult } from "./assistant-parts.js";
export type { AssistantWorkCard, AssistantWorkCardItem } from "./assistant-parts.js";
export type { AssistantMemory, AssistantMemoryCandidate, AssistantRoundMemory } from "./assistant-parts.js";
export type { AssistantCard, AssistantCardChoice, AssistantPreparedCard } from "./assistant-parts.js";
export { assistantChildActivity, type AssistantChanges, type AssistantActivity, type AssistantActivityFailure, type AssistantRoundResult } from "./assistant-parts.js";
/** An effect held for the person's decision in this work, exactly as the Runtime will execute it. */
export type { AssistantPendingReview } from "./assistant-parts.js";
export type { AssistantRecovery } from "./assistant-parts.js";

/** The identity the Assistant's sessions are owned by. It is a system module, not an installed Plugin. */
export const ASSISTANT_PLUGIN_ID = "system.assistant";
export const ASSISTANT_INSTALL_ID = "system";

/** What a work is doing, as the person can act on it. Derived from the real run, never from model prose. */
export type AssistantWorkState =
  | "idle"
  | "queued"
  | "running"
  /** Its rounds are over and it waits for something other than the person: the next round begins by itself once that is here. */
  | "waiting"
  | "waiting-input"
  | "waiting-review"
  | "paused"
  | "completed"
  | "failed"
  | "stopped"
  | "needs-check"
  /** The Host could not read the run's state this time (the runtime did not answer); not a check the person owes. */
  | "unreadable";

/**
 * What each state means for the rest of the Host, in one place (the entries that hand over, follow up, archive, resume, notify and
 * count a work read these instead of listing states each):
 * - `round_open`: a round is still open: running, paused, or stopped on the person's answer or review.
 * - `resumes`: the work goes on without the person starting it anew: the runtime takes it up again when the Host restarts, too.
 * - `waits_on_person`: nothing goes on until the person acts: an answer, a review, or a check of an interrupted round.
 * - `unknown`: the state could not be read, so nothing may assume the round is over: hand-over, archive and a follow-up wait.
 */
export const ASSISTANT_WORK_STATE_TRAITS: Readonly<Record<AssistantWorkState, { readonly round_open: boolean; readonly resumes: boolean; readonly waits_on_person: boolean; readonly unknown: boolean }>> = /* @__PURE__ */ Object.freeze({
  idle: { round_open: false, resumes: false, waits_on_person: false, unknown: false },
  queued: { round_open: true, resumes: true, waits_on_person: false, unknown: false },
  running: { round_open: true, resumes: true, waits_on_person: false, unknown: false },
  waiting: { round_open: false, resumes: true, waits_on_person: false, unknown: false },
  "waiting-input": { round_open: true, resumes: true, waits_on_person: true, unknown: false },
  "waiting-review": { round_open: true, resumes: true, waits_on_person: true, unknown: false },
  paused: { round_open: true, resumes: false, waits_on_person: false, unknown: false },
  completed: { round_open: false, resumes: false, waits_on_person: false, unknown: false },
  failed: { round_open: false, resumes: false, waits_on_person: false, unknown: false },
  stopped: { round_open: false, resumes: false, waits_on_person: false, unknown: false },
  "needs-check": { round_open: false, resumes: false, waits_on_person: true, unknown: false },
  unreadable: { round_open: false, resumes: false, waits_on_person: false, unknown: true },
});

const traitsOf = (state: string | null | undefined) => state && Object.hasOwn(ASSISTANT_WORK_STATE_TRAITS, state) ? ASSISTANT_WORK_STATE_TRAITS[state as AssistantWorkState] : undefined;
/** A round is still open (`round_open`); an unknown state is not. */
export const assistantRoundOpen = (state: string | null | undefined): boolean => traitsOf(state)?.round_open === true;
/** The work goes on by itself, after a restart too (`resumes`). */
export const assistantStateResumes = (state: string | null | undefined): boolean => traitsOf(state)?.resumes === true;
/** Nothing goes on until the person acts (`waits_on_person`). */
export const assistantWaitsOnPerson = (state: string | null | undefined): boolean => traitsOf(state)?.waits_on_person === true;
/** The round stopped to ask the person something (an answer or a review): open and waiting on them. */
export const assistantAsksPerson = (state: string | null | undefined): boolean => assistantRoundOpen(state) && assistantWaitsOnPerson(state);
/** The state could not be read (`unknown`): nothing may treat the work as settled. */
export const assistantStateUnknown = (state: string | null | undefined): boolean => traitsOf(state)?.unknown === true;
/** Under way: a round is open or one begins by itself later, the person still has to act on it, or its state could not be read. Such a work is not settled. */
export const assistantUnderWay = (state: string | null | undefined): boolean => assistantCanStop(state) || assistantWaitsOnPerson(state) || assistantStateUnknown(state);
/** There is something to stop: a round is open, or the work waits and goes on by itself. */
export const assistantCanStop = (state: string | null | undefined): boolean => assistantRoundOpen(state) || assistantStateResumes(state);

/** The surface a work, message or material came from. Data about the screen, never an instruction. */
export interface AssistantSurfaceRef {
  /** e.g. a plugin's project key, or `home`. */
  surface: string;
  plugin_id?: string;
  /** What the person saw it called. */
  title?: string;
}

/**
 * How a surface tells the Assistant what the person is looking at: the root element of a plugin surface carries the
 * `data-assistant-context` attribute with an `AssistantSurfaceContext` as JSON, and keeps it current. The Assistant reads it when the person
 * focuses the composer; nothing is sent until they send, and every item stays visible and removable before that.
 */
export interface AssistantSurfaceContext {
  plugin_id: string;
  /** What the person calls this surface, e.g. "Pages". */
  surface_title?: string;
  object?: AssistantObjectRef;
  /** The AI conversation that stands open, by its Agent Host session: the browser panel shows that conversation's page beside it. */
  conversation_id?: string;
  /** What stands open, by the id it is opened with, when that is not the object's: one day of a repeating entry, or something that is no object of its own. */
  open_id?: string;
  /** The object has edits not saved yet. */
  unsaved?: boolean;
  /** Those edits are kept as a draft and come back by themselves: leaving or reloading the page loses nothing, so the workbench does not ask first. */
  draft_kept?: boolean;
  /** The unsaved content itself, bounded, when the surface can give it; it is a draft, never the saved version. */
  draft_text?: string;
}

/**
 * Both directions of "the other entry changed this", as window events on the same page:
 * - the Assistant raises `ASSISTANT_EFFECT_EVENT` after it changed something through a plugin's capability, so the
 *   plugin's surface re-reads that object (keeping the person's unsaved edits);
 * - a surface raises `ASSISTANT_SURFACE_CHANGED_EVENT` after the person changed an object the Assistant may be showing,
 *   e.g. a Coding session's mode or a new round from Coding's own input, so the Assistant re-reads its work.
 * Neither carries the change itself; each side reads its owner again.
 */
export const ASSISTANT_EFFECT_EVENT = "molis:assistant-effect";
export const ASSISTANT_SURFACE_CHANGED_EVENT = "molis:assistant-surface-changed";

/**
 * A plugin page tells the Assistant something (spec 8.3). What happens depends on the purpose, never on wording:
 * - `background`: context for the next round the person starts here; nothing is sent, no model runs.
 * - `change`: an object changed; works that relate to it read it again. Not a request.
 * - `suggest`: a request the person may send — offered to put into the input, never sent by itself.
 * - `delegate`: the person just asked the page to hand this to the Assistant. It starts only right after a real user
 *   gesture on the page; otherwise it becomes a suggestion. A repeat of the same `message_id` starts nothing.
 * - `reply`: a plugin hands a result back to a work; the object is linked as that work's result (read from its owner).
 * A plugin cannot claim the person's consent in the message itself.
 */
export const ASSISTANT_MESSAGE_EVENT = "molis:assistant-message";
export type AssistantMessagePurpose = "background" | "change" | "suggest" | "delegate" | "reply";
export interface AssistantPluginMessage {
  message_id: string;
  purpose: AssistantMessagePurpose;
  /** The surface speaking, as the person knows it; the shell writes it, with `plugin_id` from the frame, over a page's own. */
  source: { surface: string; title?: string; plugin_id?: string };
  /** The object it concerns (for change, reply, and what a suggestion or delegation is about). */
  object?: { kind: string; id: string; title?: string; version?: number | string | null };
  /** For suggest/delegate: the request in the person's words. For background: what the page shows now. */
  text?: string;
  /** Text and titles the page brings to the Assistant in full. */
  materials?: Array<{ title: string; text: string; url?: string }>;
  /** For reply (and to continue a work on delegate): the work it belongs to. */
  work_id?: string;
  /** For suggest, after a real user gesture on the page: an action the page already prepared exactly (the capability and
   * its full input), to be shown as a card in a work. It is checked against what the Assistant may use there now and runs
   * only when the person clicks it; no model round starts. Without a gesture it is an ordinary suggestion. */
  card?: AssistantPreparedCard;
  /** Suggest (PG-057): a comment thread under `object` to answer; only the person's press on 「让助理回复」 starts the reply. */
  thread?: { thread_id: string; message_id: string; draft?: { text: string; revision: string } };
}

/**
 * What a page of the workbench gives for a new conversation that hands to somebody: whom, the words to go on from, and what it is about. The person
 * looks it over and sends it. `personal`: they are the person's own, which only their personal space has.
 */
export const ASSISTANT_HAND_EVENT = "molis:assistant-hand";
export interface AssistantHandTo {
  name: AssistantNamed; text?: string; personal?: true;
  about?: Pick<AssistantPluginMessage, "source" | "object" | "materials">;
}

/**
 * GET /api/assistant/works/:work_id/materials/:material_id — one material a round brought, with its text, for a preview.
 * The work view leaves texts out to stay small. `url`: where it came from, when it was a web page (to open it again).
 */
export interface AssistantMaterialText {
  material_id: string;
  kind: AssistantMaterial["kind"];
  title: string;
  text?: string;
  truncated?: boolean;
  url?: string;
  original_available?: true;
  source?: AssistantSurfaceRef;
  object?: AssistantObjectRef;
  draft?: boolean;
}

/** POST /api/assistant/cards: the card a page prepared, placed in a work (the given one, or a new one in this scope). */
export interface AssistantPageCardInput {
  /** The page message's id: the same message places its card once. */
  message_id: string;
  source: { surface: string; title?: string };
  card: AssistantPreparedCard;
  /** An existing work in this scope; omitted starts a new work named after the card. */
  work_id?: string;
  /** For a new work; defaults to the current project, or personal work outside one. */
  scope?: PartitionId;
}

/** An object a surface shows, by its owner's identity and version. */
export interface AssistantObjectRef {
  kind: string;
  id: string;
  version?: string | number;
  title?: string;
}

/** Display only. If two sources would have the same label, use their positions
 * in the round. Reads and citations always keep their material IDs. */
export function assistantMaterialVersion(materials: readonly Pick<AssistantMaterial, "title" | "object">[], index: number): string | undefined {
  const item = materials[index], version = item?.object?.version;
  if (version === undefined || String(version) === "") return;
  if (!materials.some((other, i) => i !== index && other.title === item.title && other.object?.version !== undefined
    && String(other.object.version) === String(version))) return String(version);
}

/**
 * What the current surface says the person is looking at, captured when they send.
 *
 * Supplied by the page, so it is a claim about the screen: the Host passes it to the model as marked data and reads
 * objects again through their owners before acting on them.
 */
export interface AssistantContextSnapshot {
  source: AssistantSurfaceRef;
  object?: AssistantObjectRef;
  /** The selected text, whole as the page read it (decision 91); `truncated`: the page could read only part of the selection. */
  selection?: { text: string; truncated?: boolean };
  /** The object has edits not yet saved: a selection or excerpt from it is a draft, not the saved version. */
  unsaved?: boolean;
  /**
   * Where something would be put in the object open on the left, as its owner page reported it (`SurfaceLanding` in
   * services/contextual), bounded. Sent only while that object goes with the Send and the person kept it on the strip. A
   * claim like the rest: the Host reads the object again from its owner first and drops the landing when it cannot.
   */
  landing?: AssistantLanding;
  captured_at: string;
}

/** The part of a landing a round is told: which object, where in it, and the text around that place. */
export interface AssistantLanding {
  plugin_id: string;
  object: { kind: string; id: string; title?: string };
  position: "cursor" | "selection" | "end" | "object";
  /** The headings above the place, outermost first. */
  heading_path?: string[];
  /** Bounded text just before and after the place; for `selection`, the text that is selected, whole (decision 91). */
  before?: string;
  after?: string;
  selected?: string;
}
/** A material the person put into this message, or one the page offered and they kept. */
export interface AssistantMaterial {
  /** Issued only by the host for this round's source text. A Markdown fragment
   * addresses a 1-based line in that edition. Neither field confers read access. */
  citation?: { anchor: string; lines: number };
  material_id: string;
  kind: "selection" | "object" | "text" | "file" | "image" | "method";
  title: string;
  /**
   * For an object the person picked: with “@” from the system search, the hit it came from; from the project knowledge
   * picker (specs/project-knowledge PMAT-17), the piece itself. Either is only a pointer: the Host checks it again with its
   * owner and reads the text itself before the round (a piece through `knowledge.read`, as the person).
   */
  reference?: { hit_id: string } | { subject: { kind: string; id: string } } | { material: MaterialRef };
  /** For `method`: the Skill or role material the person chose with “/” for this round; the Host reads its body from its owner. */
  method?: AssistantMethodSelection & { name?: string; plugin_title?: string; effective?: "default" | "user"; user_revision?: number | null };
  /** For `image`: the picture the person added, kept by the platform's material service as a conversation attachment (only its reference here). */
  image?: { attachment: MaterialRef; media_type: string; byte_length: number };
  file_attachment?: MaterialRef;
  /** For a document the Host read: how many pages it has, as the reader counted them. */
  pages?: number;
  /** How many parts its text is delivered in, and the whole text's length, when it is longer than one part. */
  chunks?: number;
  total_chars?: number;
  /** The reader took only part of the source. The page words these facts at display time; the title stays the file name. */
  truncated?: boolean;
  /** In a work's view: an image whose bytes are no longer kept (removed, or brought before attachments were kept); it cannot be shown or sent again. */
  expired?: boolean;
  /**
   * In a work's view, once the round is over: what became of it. Absent when the round's record does not follow it (what a later message
   * brought, a role, a method), and when it was not read then but may have been since, by a later round or whoever a part was handed to.
   */
  use?: AgentMaterialUse;
  /** True when the person added it themselves; false when it came from the current page and they left it in. */
  explicit: boolean;
  source?: AssistantSurfaceRef;
  object?: AssistantObjectRef;
  /** Verbatim text the model may read, bounded. */
  text?: string;
  /** For a web page brought along: where it came from (an http or https address), stored when it was brought, to open it again. */
  url?: string;
  /** From unsaved edits: the saved object says something else. */
  draft?: boolean;
  /** What the Host read of the person's own terminal in this conversation when they sent: how many lines, and how many secrets it took out first. Never from a page. */
  terminal?: { lines: number; secrets?: number; /** The person keeps it from the Assistant: nothing was read. */ hidden?: true;
    /** The message that brought it into a round already running, as its turn names it (`steer.key`). */ input?: string };
}
/**
 * Who does a work: the Assistant, for every conversation of its own, or for a part it handed to another plugin that plugin's own Agent
 * (decision 129). Which of the two is settled as it begins. The part is then that plugin's session, driven through the six actions of the
 * work-executor protocol it publishes, and its own page shows the same session. The plugin is kept by `plugin_id` and found again in the
 * project's action directory at each call; if it is gone the call is refused, never moved to another.
 */
export type AssistantExecutor =
  | { kind: "assistant" }
  | { kind: "plugin"; plugin_id: string; title: string; session_id: string | null;
      /** The Agent Host session its rounds run in, once that plugin said which: whether anything goes on there is read from it, that plugin being up or not. */
      runtime_session_id?: string };

/** A part that waits for its turn: what it will begin with, which no round of it shows yet, and what it waits for. */
export interface AssistantPartInLine {
  /** The person's own words it goes with, each as they wrote it. */
  person_said?: readonly string[];
  brief: string;
  /** Another part is changing the same folder, and this one begins once that is over. `title`: absent where it is no part of this person's Assistant. Absent altogether: it waits for room. */
  behind?: { title?: string };
}

/** Which of the two a part was with as the person opened it (`AssistantSubtaskBinding`). */
export type AssistantExecutorChoice = { kind: "assistant" } | { kind: "plugin"; plugin_id: string };

/** One message kept beside a draft. `id` is its send's request id, when it had one. */
export interface AssistantHeldDraft { id: string; text: string }

export interface AssistantWork {
  /** This work replies into an owner-held discussion; its scope cannot become global. */
  reply_target?: AssistantReplyTarget;
  work_id: string;
  executor: AssistantExecutor;
  revision: number;
  title: string;
  scope: { kind: "project"; project_id: PartitionId };
  /** Display name of the selected partition, when available. */
  scope_title?: string;
  /** Where the person started it. */
  origin: AssistantSurfaceRef | null;
  state: AssistantWorkState;
  /** Requested while the round is still active. Only the runtime can confirm paused or stopped. */
  pending_control?: "pausing" | "stopping";
  /** The Prologue session carrying this work; null until its first round. */
  session_id: string | null;
  /** Unsent text for this work. Never sent, never read by a model. */
  draft: string;
  /** Advances on every draft write, independently of other work changes. */
  draft_revision: number;
  /** Whole messages newer words displaced from `draft` before they were known to have been sent. Never read by a model. */
  held_drafts?: AssistantHeldDraft[];
  created_at: string;
  updated_at: string;
  archived: boolean;
  /** One the Assistant had with itself, as a look it took (decision 141): in no list and no search, opened only from what names it, and the person's own once they speak there. */
  unlisted?: true;
  /** Stable role choice for the next round onward. Host pins the version. Personal work selects an original. */
  character?: AssistantCharacter;
  /** Set on a work another work delegated: which one, what it was asked to deliver, optional originating Character label (3C #22), and (`taken_back_at`) when the person took this part back into it (it stopped; what it made stays). */
  delegated_by?: { work_id: string; title: string; acceptance: string; taken_back_at?: string; origin_character?: { character_id: string; title: string } };
  /** The person keeps this conversation's terminal from the Assistant (decision 111); unset, the Assistant reads what is new in it when the person sends. */
  terminal_hidden?: true;
  /** When this work belongs to a project work item (specs/work-mainline §4.3, MLN-16); immutable once created, omitted for whole-project or personal work. */
  work_item_id?: string;
  serves?: Array<{ kind: string; id: string }>; line_event?: true; // On a background task: the events on the work line it is done for (the `serves` relation), and whether it is an event in its own right.
}

/** A role as the person chose it: one of their originals, a member of this project or a role one of its plugins brings. Never a version. */
export type AssistantCharacterRef = CharacterChoiceRef;
/** The chosen role with its title, and whose it is (its original, or the plugin's role itself, `characterIdOf`): its memories are keyed by it, per project. */
export interface AssistantCharacter { ref: AssistantCharacterRef; title: string; character_id: string }

/** One round the person started, with the run's own facts. */
export interface AssistantRoundChecks {
  /** `failed`: it did not pass. `not-run`: it could not say. `broke`: one before a step failed by itself, and the step went on. */
  readonly amiss: readonly { readonly check_id: string; readonly name: string; readonly state: "failed" | "not-run" | "broke"; readonly reason?: import("./agent-host-checks.js").AgentCheckReason; readonly exit_code?: number; readonly output?: string }[];
  /** The repository's that the person had not turned on by then: none of them ran. */
  readonly unseen?: number;
  /** What commands changed was not looked at, and why. */
  readonly blind?: NonNullable<import("./agent-host-checks.js").AgentRoundChecks["blind"]>;
}

export interface AssistantRound {
  folder?: AssistantFolder;
  run_id: string;
  /** Echo only the accepted opening's client submission, never a textual match. */
  submission_id?: string;
  /** Who ran it: the Assistant, or the plugin's Agent the work was handed to. */
  executor?: "assistant" | "plugin";
  /** The role that really carried this round, with the version frozen at its start when the runtime still has the run; absent when the Assistant itself did. */
  character?: AssistantCharacter;
  /** What the person sent this round. */
  text: string;
  /** Set when `text` is not the person's: a timed round, the round a work goes on in when its sub-tasks came back, or the brief of a part another AI handed over. */
  written_by?: "host";
  /** On such a brief: the person's own words it was handed out for, each as they wrote it. */
  person_said?: readonly string[];
  /** It went on by itself from the round before (a command it waited for had ended, say): the person said nothing new in it. */
  goes_on?: true;
  /** What it had waited for and is here, where the round is told of that (120-4). */
  arrived?: readonly AssistantArrival[];
  /** What woke this same conversation: a background child, or only what it waited for to appear or change (`arrived`). The Host opening is context for that, not another request. */
  trigger?: "subtask-update" | "arrived";
  materials: Array<Pick<AssistantMaterial, "material_id" | "kind" | "title" | "explicit" | "draft" | "source" | "object" | "citation" | "expired" | "terminal" | "truncated" | "use" | "file_attachment" | "reference">>;
  context: AssistantContextSnapshot | null;
  started_at: string;
  phase: AgentRunPhase | "unknown";
  turns: AgentTurnView[];
  activity: AssistantActivity[];
  /** The pictures the round took of a page for the person, oldest first; each is read at `GET /api/assistant/works/:work_id/rounds/:run_id/pictures/:picture_id`. */
  pictures?: readonly AgentRunPicture[];
  /** What this round created or changed. A result of the work that no round names has no known round: it is shown as the work's, never put under a round by its time, title or place. */
  made?: AssistantRoundResult[];
  /** What the person's checks of the round's folder found amiss, or did not look at; nothing when all of them passed. */
  checks?: AssistantRoundChecks;
  /** The relations between the person's matters this round told them of (`relations.find`): the page draws each as it stands now. */
  relations?: readonly string[];
  awaiting_input: readonly AgentPendingQuestion[];
  /** What of the person's the round waits to use, and for whom (`AgentRunView.surface_wait`). */
  surface_wait?: AgentSurfaceWait;
  usage?: AgentRunUsage;
  /**
   * The model this round really ran on, as the runtime froze it at its start (`model_id`), the one its calls went to after
   * the person switched (`now`) and the window it was packed against. Absent for
   * a round the runtime has no record of. Choosing another model for the next round never changes this.
   */
  model?: { model_id: string; now?: string; window_tokens?: number };
  stop_reason?: string;
  /** Why it stopped without reading the person's language: "person" for the person's own stop, "host" for a Host/runtime stop. */
  stop_reason_code?: "person" | "host";
  /** It was stopped because reply after reply moved nothing forward: the same words again would only bring the same. */
  stuck?: true;
  /** While a model call of this round waits to try again: when and why, as the runtime said (the page counts down to it). */
  retry_wait?: AgentRetryWait;
  ended_at: string | null;
  /** The Skills this round used (SKL-11): the person's, then those it read by itself. Empty: none. Absent: a plugin's Agent ran it, or no record. */ skills?: SkillPick[];
  /** The memories this round was given, and the ones that matched but did not fit (specs/archive/memory-system §7.3). Deleted ones are not listed. */
  memories_used?: { used: AssistantRoundMemory[]; omitted: Array<AssistantRoundMemory & { reason: "budget" | "limit" }>;
    uncertain?: AssistantRoundMemory[]; unverified?: true; recording_error?: "memory.receipt_unrecorded" };
}

/**
 * How a work relates to an object, as Context Ledger edges the Assistant owns. The object itself, its content and its
 * current revision stay with its owner; the edge keeps only the reference and the revision at the time.
 */
export const ASSISTANT_RELATIONS = {
  /** The object the work was started from. */
  origin: "assistant.work.origin",
  /** An object the person put into a round, at the revision it had then. */
  material: "assistant.work.material",
  /** An object the work created or changed, at the revision it produced. */
  result: "assistant.work.result",
  /** A professional Agent's session that carries (part of) the work, e.g. a Coding session. */
  session: "assistant.work.session",
} as const;
export type AssistantRelation = keyof typeof ASSISTANT_RELATIONS;

/**
 * An object a work is related to, read again from its owner: where it is now, and whether it changed since the work
 * last recorded it (the person edited it, something else did, or it is gone).
 */
export interface AssistantWorkObject {
  relation: AssistantRelation;
  subject: { kind: string; id: string };
  title: string;
  /** The revision the work recorded; null when it recorded only the identity. */
  recorded_revision: string | null;
  /** The owner's revision now; null when it cannot be read. */
  current_revision: string | null;
  /**
   * `current` — as recorded; `changed` — the owner has a newer revision (for a result: someone changed what the work
   * produced); `missing` — the owner no longer has it; `unavailable` — it cannot be read now (plugin off, no access);
   * `moved` — the person moved it elsewhere (another project or their personal space): named, not read across.
   */
  state: "current" | "changed" | "missing" | "unavailable" | "moved";
  /** For `moved`: where it is now, in words the person reads. */
  moved_to?: { title: string; kind: "personal" | "project" };
  recorded_at: string;
  /** Where the person opens it. */
  open?: { surface: string; id: string };
}

/**
 * Where a work runs and what it can reach and call (specs/visual-ui-experience VUX-08/09), for its side groups 工作环境 and
 * 连接与工具: read from each owner when asked (`GET /api/assistant/works/<id>/surroundings`), kept nowhere. A part its owner
 * could not answer says so in its `problem` instead of failing the rest.
 */
export interface AssistantWorkSurroundings {
  environment: {
    scope: { kind: "project"; project_id: string; title: string | null };
    /** For a work a plugin carries: its session's directory. */
    executor?: { workspace: { name: string; path: string } | null; problem?: string };
  };
  /** The person's connections, each as its own status says: set up, signed in, and whether its tools can be called. */
  connections: AssistantWorkConnection[];
  connections_problem?: string;
  /** What this work's executor can call now: the Assistant's actions by provider, and the ones that cannot run with their owner's reason. A plugin that carries the work keeps its own tools. */
  tools: { executor: "assistant" | "plugin"; callable: Array<{ provider: string; count: number }>; unavailable: Page<{ title: string; provider: string; reason: string }>; problem?: string };
  read_at: string;
}
export interface AssistantWorkConnection {
  connection_id: string;
  title: string;
  account: string | null;
  state: "connected" | "needs-authorization" | "failed" | "disconnected" | "unchecked" | "incomplete" | "off";
  /** Whether its tools can be called now (`none-discovered`: none found yet). */
  tools: "callable" | "partial" | "blocked" | "none-discovered";
}

/** A work that relates to an object, for the object's own page ("this document belongs to …"). */
export interface AssistantRelatedWork {
  work_id: string;
  title: string;
  state: AssistantWorkState;
  relation: AssistantRelation;
  recorded_revision: string | null;
  updated_at: string;
  /** The latest round with a step that made the object or acted on it, to open the conversation there (`molis:assistant-open`); absent when none did. */
  acted_in?: string;
  /** Its name is still the words the person opened it with. They are the conversation's own: a plugin is told so and given an empty `title`. */
  unnamed?: true;
}

export type AssistantHandoffFact = { kind: "request" | "later" | "history" | "decision" | "file" | "todo" | "correction" | "approval" | "unknown"; text: string };
export function requiredHandoffFact({ kind }: AssistantHandoffFact) {
  return kind === "correction" || kind === "approval" || kind === "unknown";
}
export interface AssistantHandoffPreview { revision: string; facts: AssistantHandoffFact[]; busy: boolean }
export interface AssistantHandoffChoice { revision: string; omit: number[] }

export interface AssistantHandoffCheck {
  title: string;
  state: "pending" | "completed" | "failed";
}

/** One change of a work, with where its memory is used now. */
export type AssistantMemoryChange = MemoryKept;

/** The person's terminal in a conversation while it runs: the panel a page attaches to. */
export interface AssistantTerminal { panel_id: string }

/** A question asked below a work, in the round that asked it. */
export type AssistantDelegatedQuestion = AgentPendingQuestion & { delegated_from: { work_id: string; run_id: string } };

/** One object that appeared or changed, by what it is called, and nothing of what is in it. */
export interface AssistantWaitedObject {
  readonly kind: string;
  readonly id: string;
  readonly title?: string;
  /** The icon its service shows such a thing with; one of a plugin has that of its kind. */
  readonly icon?: string;
  readonly at: string;
  /** How the person sees it: read from its owner (`GET …/works/:work_id/waited`), a file of the project, or another AI tool's session. None: it has nothing to see. */
  readonly opens?: "read" | "file" | "session";
}

/** What a round began with that the conversation had waited for. */
export interface AssistantArrival extends AssistantWaitedObject {
  /** `came`: it appeared. `changed`: one that was there is as it was waited for. `gone`: that one was deleted. */
  readonly what: "came" | "changed" | "gone";
  /** Where it stands, in its service's own word. */
  readonly stands?: string;
  /** The person said that it is the one. */
  readonly picked?: true;
}

/** What came of one thing a conversation waits for. */
export interface AssistantWaitedChange {
  change_id: string;
  since: string;
  /** What was looked at and was not it, latest last; `unsure`: nobody could tell. */
  looked: readonly (AssistantWaitedObject & { readonly unsure?: true })[];
  /** What came and was not looked at yet, those it could be told the names of by name. */
  came: readonly AssistantWaitedObject[];
  /** It is here: what was found to be it, or the person said is. */
  here?: AssistantWaitedObject;
  /** Why they were not: no text model is set up, the call did not succeed, they cannot be read now; or nothing is heard until the person sees to the account (`cut_off`, and of what). */
  problem?: "no_model" | "failed" | "unreadable" | "cut_off";
  cut_off?: "account" | "thing";
  /** The outside service it is heard from, by its name. */
  service?: string;
  /** What the one thing is called, where it is one, and where it stands, in its service's own word. */
  title?: string;
  stands?: string;
}

/** Something a conversation waits for that comes about without the person. */
export interface AssistantWaitView {
  wait_id: string;
  /** The step of its task board that waits. */
  node_id: string;
  /** In the conversation's own words. */
  reason: string;
  since: string;
  until?: string;
  /** `here`: it is here, and the conversation goes on in a moment. `paused`: it is here, and what runs by itself is held back. `expired`: its time ran out. `unread`: it is here, and the person said something no round has read. `blocked`: it did not go on by itself (`note`). */
  stands: "waiting" | "here" | "paused" | "expired" | "unread" | "blocked";
  /** Given up, or with its time run out, it can be had wait for the same again. */
  returns?: true;
  note?: string;
  changes: readonly AssistantWaitedChange[];
}

export interface AssistantWorkView {
  terminal?: AssistantTerminal;
  /** 「每步先问我」 (PWA-156): once a step is finished, the work asks the person before it starts the next. Absent: this work has no such switch, or it cannot be read now. */
  ask_each_step?: boolean;
  /** 「完成条件」: what the person wrote down as done for this conversation, as they typed it; empty while they wrote none. Absent: this work has no such line (a part of another one, a comment's reply, a plugin's conversation, an archived one), or it cannot be read now. How far it is comes with the board. */
  done_when?: string;
  /** 无痕 of this work's conversation. Absent: it has no such switch (a comment's reply), or this Home keeps no memory. */
  remembering?: MemoryConversation;
  /** Receipt order is stable. The page can name a position, never an arbitrary effect. */
  handoff_checks?: AssistantHandoffCheck[];
  handoff?: AssistantHandoffFact[];
  /** Read-only link to the source of withdrawn approvals, never supplied to the model. */
  handoff_source?: string;
  withdrawn_reviews?: Pick<AssistantPendingReview, "review_id" | "version" | "run_id" | "summary">[];
  /** Writes of this conversation and its sub-tasks nobody knows the outcome of: nothing else is written until the person says of each whether it happened. */
  unsettled_writes?: Pick<AssistantPendingReview, "review_id" | "version" | "run_id" | "summary" | "fields">[];
  /** Original SDK dispatches, separate from delegated Works; read failure is never an empty child list. */
  sdk_subtasks?: { children: import("./agent-host.js").AgentSubagentView[] } | { error: string };
  work: AssistantWork;
  /** The latest rounds; the Assistant's earlier ones are read a page at a time (`earlier_rounds`), none is dropped. */
  rounds: AssistantRound[];
  /**
   * More of the Assistant's own rounds come before the first one here: `GET /api/assistant/works/:work_id/rounds?before=<this>`
   * reads the page before it (`AssistantRoundsPage`). Absent: these are all of them.
   */
  earlier_rounds?: string;
  reviews: AssistantPendingReview[];
  /** What its sub-tasks wait for the person's yes on. Each is decided in the sub-task that asks (`delegated_from`), never as this work's own. */
  delegated_reviews?: AssistantPendingReview[];
  /** What its sub-tasks, and the helpers of its own rounds, ask that is the person's to answer. No round of this work waits for it: each is answered where it was asked (`delegated_from`). */
  delegated_questions?: AssistantDelegatedQuestion[];
  cards: AssistantCard[];
  /** The cards of several things, each with the round it answered. */
  work_cards?: AssistantWorkCard[];
  /** The objects this work started from, used, produced and handed to, as their owners have them now: a page of them, then any other that a round shown here made or was given. */
  objects: AssistantWorkObject[];
  /** Continue reading the work’s related objects from their owners. */
  objects_next_cursor?: string;
  /** Whom the person named with their last words and nothing was given to, once all that came of those words is over. */
  not_handed?: readonly AssistantNamed[];
  /** Only steps observed on this parent's board and still held by the delegated session. */
  delegated?: Array<{ work_id: string; steps?: readonly { task_id: string; session_id: string }[]; title: string; /** Who does it, where that is not the Assistant itself: the plugin it went to, or the role it was given to. */ by?: { readonly title: string; readonly plugin?: true; /** Another AI tool on this computer, and the session it works in once there is one: that is where the part is seen, as no work here is it. */ readonly tool?: { readonly entry_id: string; readonly session_key?: string; /** Whoever is at work in its folder, which it waits for: one at a time changes a folder. */ readonly behind?: string; /** Why it did not get done, in words. */ readonly problem?: string } }; state: AssistantWorkState; follow_ups: number; taken_back?: boolean; created_at: string; serves?: Array<{ kind: string; id: string }>; line_event?: true }>; // Sub-tasks this work handed to works of their own (its task board): each one's state and follow-ups, when it was handed out, and where it stands on the work line (as on the work itself).
  /** What another AI found in the code of its parts, each under the answer it came back to. */
  looks?: AssistantPartLook[];
  /** Timed rounds the person asked this work to run. */
  scheduled?: AssistantFollowUp[];
  /** What it waits for, the longest first. */
  waits?: AssistantWaitView[];
  /** Changes still running at their owner when a round stopped or ran out of time, and what the owner finally did. */
  unsettled?: AssistantUnsettledChange[];
  /** Changes of this work that say how they are undone: each can be taken back once, by the person. */
  undoable?: AssistantUndoable[];
  /** What this work suggests keeping, waiting for the person. Null means this section could not be read; absent means none. */
  memory_candidates?: AssistantMemoryCandidate[] | null;
  /** What this work kept, replaced or forgot in the platform memory; an automatic one can be undone (`POST /api/memory/changes/<id>/undo`). */
  memory_changes?: AssistantMemoryChange[];
  /** Background work this work started in plugins, and how each stands. */
  jobs?: AssistantBackgroundJob[];
  /**
   * What this work used, as the runtime reported its finished rounds and the calls made for it outside any (input plus output tokens; its sub-tasks counted
   * with it, and a sub-task shows its delegating work's total). `unreported_rounds` of the
   * `rounds` were not fully reported by the provider: `tokens` leaves out what they did not report, and marks estimated portions in `coverage`.
   */
  usage?: AssistantUsageTotals & { tokens: number };
  /** Why the work cannot run now, when it cannot (no model, a busy session…), with one next step. */
  problem?: { message: string; action?: string; recovery?: ActionRecovery };
  /**
   * What waits in the work's own session for its next round (specs/ai-input-receipts §4.4, D31), read only while none of its
   * rounds is live. Absent: not read this time (a round is live, or a plugin runs the work); `[]`: read, and nothing waits.
   */
  queued_inputs?: AgentQueuedInput[];
}

/** GET /api/assistant/works/:work_id/rounds?before=<run_id>: the page of the Assistant's own rounds before that round, oldest first. */
export interface AssistantRoundsPage {
  rounds: AssistantRound[];
  /** As `AssistantWorkView.looks`, of these rounds. */
  looks?: AssistantPartLook[];
  /** The objects these rounds made or were given, as their owners have them now. */
  objects: AssistantWorkObject[];
  /** Where the page before this one ends, as in `AssistantWorkView.earlier_rounds`; absent at the work's first round. */
  earlier_rounds?: string;
}

/** Project membership and access are read at send. No path is accepted from the composer. */
export interface AssistantFolder {
  workspace_id: string;
  name: string;
  access: "read" | "read_write" | null;
  /** On a round: the default folder, given because the person named none. */
  default?: true;
  /** On a round: the name of the other folder the conversation was in before it. Files made there are not in this one. */
  before?: string;
}

/** Reserved structured ask-user id, declared by the Assistant work prompt (62-1A). */
export const PROJECT_FOLDER_QUESTION = "project-folder";
export function folderQuestion(questions?: readonly import("./agent-interaction.js").AgentQuestion[]) {
  const one = questions?.length === 1 ? questions[0] : undefined;
  return one?.id === PROJECT_FOLDER_QUESTION && one.type === "text" && !one.required ? one : undefined;
}

/**
 * Somebody the person named with @ for one message, by the name they saw. `id`: a role's, as the roles directory has it, `plugin:<uuid>` for a
 * plugin that takes work, whose ways their words choose between, or `tool:<entry>` for another AI tool on this computer. It lets nothing happen by itself (S-agent-handover).
 */
export interface AssistantNamed { id: string; title: string }

/**
 * What another AI found in the code a part of this work was about (115-8), as it stands now: a review the person had asked for, or what was still left when the
 * part's own work had been looked over. `run_id`: the round it came back to, under whose answer it stands. `by`: who did the part, and who can put it right.
 */
export interface AssistantPartLook { run_id: string; work_id: string; by?: AssistantNamed; look: import("./agent-second-look.js").AgentSecondLook }
/** The person's word on one finding of a part: to leave it as it is, or that it is to be put right after all. */
export interface AssistantPartLookWord { part_id: string; finding: string; waived: boolean }

/** One row of what @ offers: a role that works here, a plugin that takes work or a tool on this computer, each once. */
export interface AssistantNameable extends AssistantNamed {
  plugin?: true;
  tool?: true;
  /** Why it can take nothing now, in words. It can still be named: the Assistant says so and offers a way on. */
  problem?: string;
}

export interface AssistantSendInput extends Pick<AgentInputSend, "about"> {
  workspace_id?: string;
  /** The child conversation never silently redirects to a newer execution or starts from a plain supplement. */
  subtask?: { binding: AssistantSubtaskBinding; operation: "send" | "continue" };
  /** Omitted starts a new work. */
  work_id?: string;
  for_event?: { kind: string; id: string }; // For a new work said in an event's tab: the event on the person's work line it is done for (the Host reads the line as the person).
  /** For a new project-scoped work: the work item id on this project's mainline (verified via `system.mainline`). */
  work_item_id?: string;
  /** For a new work: 无痕 from its first message on. An existing work keeps its own. */
  remembering?: MemoryConversation;
  /** For a new work: what counts as done, as the person typed it. */
  done_when?: string;
  /** The role whose instructions this and later rounds follow (null: none); omitted keeps the work's choice (a new work takes the effective default). */
  character?: AssistantCharacterRef | null;
  /** A new work defaults to the page's partition. An existing work keeps its own. */
  scope?: PartitionId;
  text: string;
  /** Whom the person named for this message, each once. */
  hand_to?: AssistantNamed[];
  context?: AssistantContextSnapshot;
  materials?: AssistantMaterial[];
  /**
   * For a new work: the external session handoff this Send starts, by its id; `title` names what is carried, in the person's language. The
   * Host adds what the handoff keeps and refuses a Send that is not the start it waits for, so a page cannot claim its content.
   */
  session_handoff?: { handoff_id: string; title: string };
  /** On a new work, the explicit material whose object the person handed over to start it. This only records the origin. */
  origin_material_id?: string;
  /**
   * The page sets this on words it wrote itself rather than the person: a canned note, or a request a plugin's page sends for them without showing it first.
   * The Host then does not count the round as something the person said (memory's 「你说过」, what learning draws on). Over HTTP only "page" is accepted: the
   * rounds the Host writes (a timed one) and the Assistant writes (a sub-task's brief) are marked by Host code, never claimed from outside.
   */
  written_by?: "page";
  /**
   * With `written_by: "page"`: the round of this work the person had the workbench go on with (done again with other Skills, looked at again
   * once they handed the browser back). As with a re-ask, it is in the default folder when that round was, and otherwise in the one the person
   * chose for that round, until they have spoken again.
   */
  goes_on_run?: string;
  /** Only continue if `goes_on_run` is still the latest round and has ended. Never steer or queue these page words. */
  only_if_last?: true;
  /** With `written_by: "page"`: the person pressed 「接着做」 on the work's board. Their own act, though the words are the page's: it goes on with a work they stopped. */
  board_go_on?: true;
  /** With `board_go_on`: the person has it go on now, and not wait for that any more. The round begins with giving it up, and is told of it. */
  gives_up_wait?: string;
  /** The running or queued turn the user addressed. Never retarget an in-flight input at a different turn. */
  steer_run_id?: string;
  /**
   * How a supplement reaches the round under way (specs/ai-input-receipts §4.1; specs/unified-input-voice §4): `next-boundary`
   * (补充) when absent, `interrupt` (打断并改向) or `after-run` (下一轮再做). Only for an existing work's supplement: refused
   * (`assistant.invalid`) on a new work or for an unknown mode. `interrupt` and `after-run` never start
   * a round: when the round has ended they wait in its session for the next one (outcome `queued`); a work with no round yet
   * refuses them (`assistant.state`).
   */
  delivery?: AgentSteerMode;
  /** A new turn for a closed question on an idle work. It never steers, answers or queues behind another round. */
  reask?: AgentQuestionReask;
  /** `false`: 「这次不用技能」 (SKL-11) — the round this Send starts picks no Skill by itself; named ones still go. That round only; no setting changes. */ auto_skills?: false;
  /** Identifies the content of this attempt when recovering a lost Send with the same request_id. Echoed only for the attempt that claimed it. */
  submission_id?: string;
  /** Draft revision paired with the text read or saved by the page. A delayed Send cannot replace a newer saved draft. */
  draft_revision?: number;
  /** One per press of Send. A repeat returns the first outcome and starts nothing. */
  request_id: string;
}

/** Receipt shared by messages and explicit subtask question actions. A chat message never answers a question. */
export interface AssistantSendResult {
  /** Identifies the explicit question action that owns an answer receipt. */
  question_request?: { operation: "answer" | "resume-answer"; binding: AssistantSubtaskBinding; pending_id: string; fingerprint: string };
  /** The content attempt that won request_id, when the caller supplied one; replays and read-only checks preserve it. */
  submission_id?: string;
  /** Revision produced by this Send's own clear. The returned work may already reflect another edit. */
  cleared_draft_revision?: number;
  work: AssistantWork;
  outcome: "started" | "steered" | "queued" | "answered" | "repeated";
  run_id?: string;
}

/** What the page asks of a work's latest round: pause, resume or stop it, or take back a supplement no model has seen (§4.3). */
export type AssistantControl = (
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "stop"; keep_connections?: boolean; reply_run_id?: string }
  | { kind: "stop-following"; node_id: string }
  | { kind: "withdraw"; run_id: string; input_id: string }) & { subtask?: AssistantSubtaskBinding; request_id?: string };

/** What one provider contributes for the Assistant (read from the action directory), and the gaps that limit it. */
export interface AssistantContribution {
  provider_id: string;
  title: string;
  plugin_id?: string;
  /** Actions offered to agents; how many only read; how many change something. */
  actions: number;
  reads: number;
  changes: number;
  /** Object kinds the Assistant can read back from their owner (a subject reader). */
  readable_kinds: string[];
  /** Changes that say which object they produced, of a kind that can be read back, so a work can keep a relation to it. */
  linked_changes: number;
  /** Takes part in global search. */
  searchable: boolean;
  gaps: Array<{ area: "context" | "results" | "capabilities"; text: string }>;
}

/**
 * Something about a work worth the person's attention, raised by the Host from what really happened — a round that
 * failed, a decision it waits on, a round that finished while they were elsewhere, a result a plugin handed back. It
 * never starts anything, so a notice cannot cause another notice.
 */
/** Background work a round or a card started in a plugin (a research run…), followed until it ends. */
export interface AssistantBackgroundJob {
  job_id: string;
  /** This follow-up step, unique even when different providers return the same job id. */
  node_id: string;
  work_id: string;
  /** The capability that started it, as the person reads it. */
  title: string;
  state: "running" | "completed" | "failed" | "unknown";
  started_at: string;
  ended_at?: string;
  /** Set when a suggestion card started it. */
  card_id?: string;
}

/** What the Assistant's own rounds used today (as the runtime reported them). */
export interface AssistantTokenUsage {
  input: number;
  output: number;
  cached_input: number;
  /** Numeric fields hold known subtotals. Never present an unknown subtotal as a reported zero. */
  coverage: Record<"input" | "output" | "cached_input", AgentUsageCoverage>;
}

export interface AssistantUsageTotals extends AssistantTokenUsage {
  rounds: number;
  unreported_rounds: number;
}

export interface AssistantUsage {
  /**
   * Today in the person's time zone: the reported tokens of finished rounds, and of calls made for a conversation outside any round, which are not among `rounds`.
   * Cached input is shown apart and not counted.
   * `unreported_rounds` of the `rounds` were not fully reported by the provider, so the sums describe only known portions, never a 0 in
   * place of an unknown.
   */
  today: AssistantUsageTotals;
}

/**
 * What the person chose with “/” for one round (specs/archive/capability-pack/contract-design.md §2.2): a Skill of the shared catalog by its exact
 * reference, or a running Plugin's role material by the Plugin's id (its `plugin_uuid`) and the role's id. Nothing else names a method.
 */
export type AssistantMethodSelection =
  | { kind: "skill"; ref: SkillSelection }
  | { kind: "role"; plugin_id: string; role_id: string };

/**
 * What a work in this scope may follow: a Skill the shared catalog (`skills.catalog.list@1`) offers the Assistant here, or the role
 * material of a Plugin running here.
 */
export type AssistantMethod =
  | { kind: "skill"; skill: SkillCatalogEntry }
  | (Extract<AssistantMethodSelection, { kind: "role" }> & { plugin_title: string; name: string; summary: string });

export const DIRECTORY_NOTICE_KEYS = {
  read: {
    person: "workbench.assistant-directory.read-person",
    agent: "workbench.assistant-directory.read-agent",
    workflow: "workbench.assistant-directory.read-workflow",
    mcp: "workbench.assistant-directory.read-mcp",
    background: "workbench.assistant-directory.read-background",
  },
  denied: {
    person: "workbench.assistant-directory.denied-person",
    agent: "workbench.assistant-directory.denied-agent",
    workflow: "workbench.assistant-directory.denied-workflow",
    mcp: "workbench.assistant-directory.denied-mcp",
    background: "workbench.assistant-directory.denied-background",
  },
  incomplete: {
    person: "workbench.assistant-directory.incomplete-person",
    agent: "workbench.assistant-directory.incomplete-agent",
    workflow: "workbench.assistant-directory.incomplete-workflow",
    mcp: "workbench.assistant-directory.incomplete-mcp",
    background: "workbench.assistant-directory.incomplete-background",
  },
} as const satisfies Record<string, Record<DirectoryReadOrigin, string>>;

type AssistantTextKey = Extract<OwnedTextRef, { readonly key: string }>;
/** Host words stay a bound key; an original refusal, receipt or other text is kept without a display length limit. */
export type AssistantSavedText = AssistantTextKey | { readonly original: string; readonly label?: AssistantTextKey };
/**
 * A standing request the person gave a work: at a time (once, daily or weekly) the Assistant starts a round of it with
 * these words. It runs only while Molis Work runs on this computer; a time missed while it was not running is
 * reported, never replayed late.
 */
/**
 * A change the round had sent to its owner that had not answered when the round stopped or ran out of time. The Host
 * keeps listening: `pending` until the owner answers, then whether it happened. Never re-sent.
 */
/** A change the person can take back: its owner said how (the action's `undo`), and the Host kept the exact input. */
export interface AssistantUndoable {
  undo_id: string;
  /** The change as the person reads it: provider · title. */
  title: string;
  state: "available" | "undone" | "failed";
  created_at: string;
  undone_at?: string;
  /** What it was done to, and in which round; absent when the change names no object or no round. `change`: whether this very step made the object
   * or edited it, so taking it back removes the one or the other; absent when the action does not tell. */
  made?: { run_id: string; kind: string; id: string; change?: "created" | "updated" };
  /** The platform put this new conversation in the open work item it belongs to by itself (decision 151): said where it was asked, by the name the item had. */
  put_in?: { item_id: string; name: string };
  /** Why taking it back did not work, in the owner's words. */
  detail?: string;
  /** The owner's capability that takes it back: once it has, the owner's page rereads, as after the change itself. */
  capability_id?: string;
}

export interface AssistantUnsettledChange {
  change_id: string;
  work_id: string;
  /** The step it was, in its round; absent when the runtime did not say. */
  step?: { run_id: string; call_id: string };
  /** The capability as the person reads it: provider · title. */
  title: string;
  started_at: string;
  state: "pending" | "completed" | "failed" | "not-run";
  settled_at?: string;
  /** The owner's words for a failure, bounded. */
  detail?: string;
}

export interface AssistantFollowUp {
  followup_id: string;
  work_id: string;
  label: string;
  text: string;
  /** The platform's rule and the clock it is read on; null runs once. */
  repeat: RecurrenceTiming | null;
  /** The next time it is due (ISO); absent once it has none left. */
  next_at?: string;
  time_zone: string;
  enabled: boolean;
  created_at: string;
  last?: { due_at: string; at: string; outcome: "started" | "missed" | "skipped" | "failed"; detail?: AssistantSavedText };
}

/**
 * The developer diagnostics page: the execution runtime's own account, and the Assistant's latest rounds with the exact
 * identities and versions they ran with. Identifiers live here so the conversation never has to show them.
 */
export interface AssistantDiagnostics {
  runtime: AgentRuntimeDiagnostics | null;
  rounds: AssistantRoundDiagnostics[];
}

/** One round as a developer traces it: what it froze at its start, what it was given and why, and where it stopped. */
export interface AssistantRoundDiagnostics {
  work_id: string;
  work_title: string;
  project_id: string;
  session_id: string | null;
  run_id: string;
  started_at: string;
  ended_at: string | null;
  phase: AgentRunPhase | "unknown";
  /** The runtime's own reason, not rewritten for the person. */
  stop_reason: string | null;
  /** Why it stopped without reading the person's language. */
  stop_reason_code?: "person" | "host";
  /** Frozen at the start; null when the runtime no longer has the run. */
  frozen: {
    model_id: string;
    role: { id: string };
    execution: string;
    character: { ref: CharacterRoleRef; title: string } | null;
    prompts: Array<{ prompt_id: string; hash: string; layer: string; user_revision?: number }>;
    thinking?: ModelThinking;
  } | null;
  /** What the round was given, and whether the person added it or it came from the page. */
  materials: Array<{ kind: AssistantMaterial["kind"]; title: string; explicit: boolean; draft?: boolean; object?: AssistantObjectRef;
    method?: AssistantMaterial["method"] }>;
  usage: AssistantTokenUsage | null;
  /** Calls that failed or whose outcome is not known, with the tool's own name and summary. */
  failures: Array<{ tool: string; target: string; state: "failed" | "unknown"; summary: string;
    /** The runtime's own words for the failure, bounded; when a summary only names a generic code, the rule that refused the call and its reason are here. */
    detail?: string }>;
}

/** Immutable destination of a discussion work. The owner provides context and stores the final reply. */
export interface AssistantReplyTarget {
  provider_id: string;
  subject_kind: string;
  subject_id: string;
  thread_id: string;
  title: string;
}
/** A person explicitly includes an unsaved object draft; the owner validates its base revision. */
export interface AssistantThreadDraft {
  text: string;
  revision: string;
}

export interface AssistantThreadContext {
  title: string;
  revision: string;
  /** The document and its comment thread as the owner reads them, whole: long text is available to the round by range (decision 91). */
  text: string;
  message: { message_id: string; body: string; request_id: string };
}
/** Set only by the Host after reading this work's completed run; not an action input. */
export interface AssistantReplyDelivery {
  target: AssistantReplyTarget;
  message_id: string;
  request_id: string;
  work_id: string;
  run_id: string;
  body: string;
}

/** One of the Assistant's own methods (the Host lists them as its content), as a role's `skills` or an instruction's names it. */
export const assistantMethod = (skill_id: "project-materials" | "connecting-services" | "skill-authoring" | "space-setup" | "noticing"): SkillRef =>
  ({ source: { kind: "plugin", plugin_id: ASSISTANT_PLUGIN_ID }, skill_id });

/** A review as the Assistant's card shows it: a field in the words a review document carries, or a text of its own format. */
export interface FormattedReviewField { readonly label: AgentReviewWords; readonly value: string; readonly format: "sh" | "diff" | "json" | "exact" }
export type AssistantReviewField =
  | { readonly label: AgentReviewWords; readonly value: AgentReviewWords; readonly format?: undefined; /** A text of this title that can be long: opened in full. */ readonly opens?: string;
      /** The value is a title alone: what that text says is asked for as the person opens it (`works/:id/reviews/:review/text`). */ readonly reads?: string }
  | FormattedReviewField;
export interface AssistantReviewDisplay { readonly summary: AgentReviewWords; readonly fields: readonly AssistantReviewField[] }
