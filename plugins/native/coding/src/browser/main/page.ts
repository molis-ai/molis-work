import type { AgentLookAngle } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import type { StepWorkRead } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CodingPickedMaterial } from "../../materials.js";
import type { CodingImages } from "./goals.js";
import type { ComposerHandle, ComposerMention, ScrollFollower } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { codingComposerLabels, CodingWay } from "../../words.js";
import type { createCodingCodePaint } from "./code-paint.js";
import type { cardRenderer } from "../actions.js";
import type { CharacterRef } from "../composer-model.js";
import type { ChangesetClient } from "../changeset.js";
import type { CommandsClient } from "../draft.js";
import type { ComposerModels } from "../composer-model.js";
import type { SessionMailClient } from "../session-mail.js";
import type { InputEditor } from "../draft.js";
import type { CodingDraft } from "../draft.js";
import type { InputReceipts } from "../input-receipts.js";
import type { PlanPage } from "../plan-view.js";
import type { PlanEntry } from "../dom.js";
import type { SubagentGroup, SubagentGroups } from "../subagents.js";
import type { SubtaskRecord } from "../subagents.js";
import type { Lifetime, PagePorts, Query, Translate } from "../dom.js";
import type { UsageMeter } from "../usage-meter.js";
import type { WorktreeIntegration, Worktrees } from "../worktrees.js";
import type { CodingHost } from "./helpers.js";
import type {
  ArtifactRow, SessionRecord, GoalChoice, GoalSummary, McpSourceRef, ProgressView, SkillSelection, ReportOutput, RunView, SessionConfiguration, SessionData, StateRead,
} from "./shapes.js";

/** Everything the page remembers between one event and the next. */
export interface State {
  ROLE_NAMES: Record<string, string>;
  allRuns: RunView[];
  /** Whether each piece of work is looked over by another AI, as the person has it; absent until that is read. */
  looksWanted?: boolean;
  /** From which angles a round's work is to be looked at more closely, while the person picks them. */
  picking?: { readonly run_id: string; readonly picked: Set<AgentLookAngle> } | undefined;
  answeredQuestions: Set<string>;
  /** The saved results, once read for the fold on the front page. */
  artifactRows: ArtifactRow[] | null;
  artifactTicket: number;
  /** The task board of the session on show, as the page follows it (board.ts). */
  board: import("./board.js").BoardFollow | null;
  /** What the right column waits to hear, and what it already knows. */
  boardAsk: { readonly request_id: string; readonly known: string } | null;
  /** The right column shows this conversation's board. */
  boardBeside: boolean;
  /** The sessions whose board has been put beside them once. */
  boardOffered: Set<string>;
  /** The keyboard is on its way to this page; aborted once it came or a hand was on the page first (`focusWhenHere`). */
  keyboardDue: AbortController | null;
  /** The last press on a task (`openTask`); aborted by the next one and by a hand on the page, so an answer that comes late opens nothing over them. */
  taskPress: AbortController | null;
  changeItem: string;
  /** What is asked beside a conversation on this page (aside.ts), while it shows that. */
  aside: import("./aside.js").Aside | null;
  /** A branch is being made: one press, one branch. */
  forking: boolean;
  /** By branch: whether the rounds it was given are folded to one line. */
  forkFolds: Map<string, boolean>;
  /** By session: what was brought to its box from beside it, for the next words sent. */
  brought: Map<string, readonly CodingPickedMaterial[]>;
  /** The question about work on the same files is open: left unanswered with the conversation. */
  leaveOverlap: (() => void) | null;
  characterSelections: Map<string, CharacterRef | null>;
  characterSkills: Map<string, readonly string[]>;
  characterTitles: Map<string, string>;
  checkpointBusy: boolean;
  /** A write in this conversation's tree nobody knows the outcome of: its card stands at the end of the conversation until the person says. */
  unsettledWrite: boolean;
  /** The latest round as the person said what became of such a write: the way on stands at its end until another begins. */
  answeredAfter: string;
  checkpointKey: string;
  checkpointLoading: boolean;
  /** The dialogs that set the next round of the session on show; switching sessions closes them unsaved. */
  choiceDialogs: readonly string[];
  /** What the composer's bar was last drawn from (`controls`): drawn again only when it changed, so an open select is not closed under the person. */
  composerDrawn: string;
  /** The composer's own send is on its way: unlike a round started by another button, the person may go on writing. */
  /** Sessions currently sending from the composer, scoped per session so switching sessions never locks another. */
  composerSendingSessions?: Set<string>;
  prioritySaving?: Set<string>;
  configurations: Map<string, Partial<SessionConfiguration> | undefined>;
  creating: boolean;
  current: string;
  /** Where the conversation was when a report came over it; null while it followed its newest line. */
  dialogueOffset: number | null;
  /** The archived conversations read so far, and which of the two folds under the front page's list is open. */
  archived: { rows: SessionRecord[]; next_cursor: string | null; loading: boolean; read: boolean } | null;
  homeFold: "archived" | "saved" | null;
  earlierFingerprint: string;
  earlierRuns: RunView[];
  earlierWatch: IntersectionObserver;
  follow: ScrollFollower;
  /** Runs started from this view before switching sessions: their user opening is never folded (CUI-06). */
  freshRuns: Set<string>;
  /** What the memory block beside the page was last told is in front (`followMemory`). */
  memoryFollowed: string;
  /** Supplement texts just sent in this view before switching sessions: never folded (CUI-06). */
  freshSentText: Set<string>;
  generation: number;
  goalChoice: GoalChoice | null;
  goalCursor: string | null;
  goalReading: number;
  goalRows: GoalSummary[];
  goalSaving: boolean;
  goalTicket: number;
  indexSignature: string;
  /** How the next round works. */
  intent: CodingWay;
  /** Whether a round can change files with this session's runtime; null until that is read. */
  writes: boolean | null;
  indexed: HTMLElement[];
  itemTicket: number;
  lastData: SessionData | null;
  lastRun: RunView | null;
  /** The running round the page follows, or none. */
  live: import("./read.js").LiveRound | null;
  /** The look at an earlier round's work that is followed, beside the newest round. */
  lookFollowed?: { readonly run_id: string; stop: () => void } | null;
  /** How many times in a row the stream was cut before it gave anything. */
  liveCuts: number;
  loading: boolean;
  /** A read was asked for while one was under way: read again after it. */
  readAgain: boolean;
  /** The read under way, the one asked for during it included. */
  reading: Promise<import("./read.js").ReadEnd>;
  materialSelections: Map<string, readonly CodingPickedMaterial[]>;
  materialTicket: number;
  mcpSourceChoices: McpSourceRef[];
  mcpSourceSelections: Map<string, readonly McpSourceRef[]>;
  methodChoices: SkillSelection[];
  methodSelections: Map<string, readonly SkillSelection[]>;
  offeredApprovals: Set<string>;
  offsets: Map<string, number>;
  /** The session the conversation shows the rounds of: "" from choosing another until the first read of that one draws (select.ts). */
  drawn: string;
  removeTurnIndex?: () => void;
  olderPlanEntries: PlanEntry[];
  olderViews: Map<string, RunView>;
  pageLoading: boolean;
  paintFrame: number;
  planEntries: PlanEntry[];
  /** The plan is on show beside the conversation, and what it waits to hear. */
  planBeside: boolean;
  planAsk: { readonly request_id: string; readonly known: string } | null;
  /** An earlier plan the person opened, in place of the session's own. */
  planShown: import("./plan.js").PlanShown | null;
  /** The round whose plan is being taken in, so that it is asked for once. */
  /** The round that carries a plan out, being brought in from further back, or that there is none to bring. */
  planReach: { readonly run: string; over?: true } | null;
  planTaking: { readonly run: string; readonly done: Promise<unknown>; over?: true } | null;
  /** The plan a document was just asked of, until the platform says what it made. */
  planSaving: { readonly session: string; readonly run: string; readonly of: string } | null;
  ports: PagePorts;
  progressSaving: boolean;
  progressTicket: number;
  progressView: ProgressView | null;
  questionDrafts: Map<string, Record<string, unknown>>;
  queuedInputs: readonly import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInput[] | undefined;
  queuedKey: string;
  /** The records open beside the conversation, and the key of the one on show ("" the conversation itself) (records.ts). */
  records: import("./records.js").RecordTab[];
  record: string;
  /** What was done at the step whose record is on show, as last read for that handling of it. */
  stepWork: StepWorkRead<import("./step-verdict.js").ReadStep> | null;
  /** The step the person is writing what is wrong with, `""` for none. */
  stepSaying: string;
  /** Where the conversation was being read when a record took its place; null while it followed the newest line. */
  talkPlace: number | null;
  recovery: boolean;
  recoveryBusy: boolean;
  recoveryKey: string;
  recoveryLoading: boolean;
  renderedText: WeakMap<HTMLElement, string>;
  reportItem: string;
  reportOutput: ReportOutput | null;
  reportRun: string;
  reportSaving: boolean;
  reportTicket: number;
  reportTrigger: HTMLElement | undefined;
  /** Tells when a round of the conversation has been laid out (round-heights.ts). */
  roundSizes: ResizeObserver;
  /** The session last read here and its name, for its tab while the list does not have it. */
  read: { readonly id: string; readonly title: string; readonly version: string; /** Its Agent Host session; none before its first round. */ readonly conversation?: string } | null;
  /** What the approvals on show were last asked for (run-block.ts). */
  reviewsOf: string;
  /** The round whose card about the folder's checks has been answered, or had nothing to ask. */
  checksAnswered?: string;
  /** The round that went without a look at the page and whose card has been pressed. */
  lookAsked?: string;
  runtimeId: string | null;
  runtimeSessionId: string | null;
  selectionTask: Promise<unknown> | undefined;
  /** Sessions currently submitting a round or supplement, scoped per session so another session stays interactive. */
  sendingSessions?: Set<string>;
  sessionOnShow: boolean;
  state: StateRead;
  stateLoaded: boolean;
  stateNext: Promise<void> | null;
  stateRead: Promise<void> | null;
  statusKey: string;
  subagentGroups: SubagentGroup[];
  viewSignal: AbortSignal | undefined;
  windowRuns: RunView[];
  workspaceId: string;
  /** The Host's worktree of `workspaceId` the session's rounds run in, when the person chose one (「用于下一轮」); the folder stays the output. */
  worktree: WorktreeChoice | null;
}

/** A worktree the session's rounds run in: its id is what a round is started with, its path only says where. */
export interface WorktreeChoice { readonly worktree_id: string; readonly canonical_path: string }

/** The pieces the page is made of, each built once when the page mounts. */
export interface Refs {
  drawHome: () => void;
  changeReview: ChangesetClient;
  refreshFileChecks: (runs: readonly RunView[]) => void;
  codeSource: ReturnType<typeof createCodingCodePaint>["source"];
  commandsUi: CommandsClient;
  /** The platform's composer (unified-input-voice K4), mounted again for each session on show with that session's draft. */
  composer: ComposerHandle;
  /** The composer's pictures for the session on show (A3), or null when no session is. */
  images: CodingImages | null;
  /** Prompt commands (A2): the project's and the person's own, and the one chosen for the next send. */
  prompts?: import("./prompt-commands.js").PromptCommands;
  composerLabels?: ReturnType<typeof codingComposerLabels>;
  composerModels: ComposerModels;
  /** Draws what the next round is given as tags over the box (composer-mount.ts); set when a composer first mounts. */
  nextRound?: () => void;
  draft: CodingDraft;
  inputEditor: InputEditor;
  growCode: ReturnType<typeof createCodingCodePaint>["growCode"];
  inputReceipts: InputReceipts;
  integrations: WorktreeIntegration;
  mail: SessionMailClient;
  paintBlock: ReturnType<typeof createCodingCodePaint>["paintBlock"];
  paintRows: ReturnType<typeof createCodingCodePaint>["paintRows"];
  /** What `@` names in the composer: the workspace's files and their definitions (mentions.ts). */
  mentions: ((query: string, signal: AbortSignal) => Promise<readonly ComposerMention[]>) & { forget(): void };
  /** Opens the choice of the Character the next round is given. */
  openCharacter: () => void;
  /** The plan in the conversation's own tab. */
  plan: PlanPage;
  renderCards: ReturnType<typeof cardRenderer>;
  subagents: SubagentGroups;
  /** The subtask whose conversation a record tab shows. */
  subtaskRecord: SubtaskRecord;
  /** How each round reads: its one line, and under the answer what it changed, checked and could not settle. */
  roundView: import("./round-view.js").RoundView;
  usageMeter: UsageMeter;
  worktrees: Worktrees;
  /** The markers in answers and the list of sources after them (CUI-11). */
  citations: import("./report.js").Citations;
  /** Folds tall historical user turns (>300px) with until-found search support (CUI-06 / D-41). */
  historyFolds: import("./results-index.js").HistoryFolds;
  /** Late-bound callbacks wired in mount() to keep the browser/main module graph acyclic. */
  hooks: PageHooks;
}

export interface PageHooks {
  mountComposer(page: Page, id: string): void;
  applyConfiguration(page: Page): void;
  refreshState(page: Page): Promise<void>;
  retitle(page: Page, id: string, before: string | undefined, after: string): void;
  renderRuns(page: Page, runs: readonly RunView[], allRuns: readonly RunView[]): void;
  /** Draws rounds on show again without the rest of the page. */
  drawRounds(page: Page, runs: readonly RunView[]): void;
  drawRecords(page: Page): void;
  openRecord(page: Page, target: import("./records.js").RecordTarget, title: string, opts?: { readonly task?: string }): Promise<void>;
  showRecord(page: Page, key: string): void;
  followBoard(page: Page, session: import("./shapes.js").SessionRecord): void;
  surfaceChanged(page: Page, id: string): void;
  select(page: Page, id: string): Promise<unknown>;
  renderQuestions(page: Page, block: HTMLElement, run: RunView): void;
  stopRound(page: Page): void;
  openMcp(page: Page): void;
  promptCommands(page: Page): ReturnType<typeof import("./prompt-commands.js").promptCommands>;
}

/** What every function of the page is given: the Host's side, the page's markup, its memory and its pieces. */
export interface Page {
  readonly host: CodingHost;
  readonly readText: Translate;
  readonly root: HTMLElement;
  readonly lifetime: Lifetime;
  readonly q: Query;
  readonly turns: HTMLElement;
  readonly input: HTMLTextAreaElement;
  readonly s: State;
  /** Filled in as the page mounts; nothing reads a piece before the stage that makes it. */
  readonly refs: Refs;
}
