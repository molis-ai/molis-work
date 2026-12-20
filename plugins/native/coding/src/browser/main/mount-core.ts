import { renderCodingContent } from "../../page/page-content.js";
import type { CodingSessionEntry } from "../../projection.js";
import { escapeHtml, format, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_SESSION_MARKS } from "../../session-marks.js";
import { roleNames } from "../subtask-words.js";
import { codingTranscript } from "../transcript.js";
import { changeTally } from "./change-tally.js";
import { codingHistoryFolds } from "./history-folds.js";
import type { CodingHost } from "./host.js";
import type { Page, Refs, State } from "./page.js";
import { readCurrent } from "./read.js";
import { api, status } from "./request.js";
import { mountResultsIndex } from "./results-index.js";
import { mountRoundHeights } from "./round-heights.js";

/** The words of a round's state, as the header, the directory and the facts name it. */
function phaseWords(_L: Page["readText"]): Record<string, string> {
  return {
    starting: uiText.text("coding.phase.starting"), running: uiText.text("coding.state.running"), compacting: uiText.text("coding.phase.compacting"), pausing: uiText.text("coding.phase.pausing"),
    paused: uiText.text("coding.state.paused"), "awaiting-input": uiText.text("coding.phase.awaiting-input"), "awaiting-review": uiText.text("coding.phase.awaiting-review"),
    completed: uiText.text("coding.state.done"), failed: uiText.text("coding.phase.failed"), stopped: uiText.text("coding.phase.stopped"), cancelled: uiText.text("coding.state.cancelled"),
    "reconcile-required": uiText.text("coding.phase.reconcile-required"),
  };
}

/** Everything the page remembers, empty: no session is chosen and nothing is read. `ports`, `follow`, `earlierWatch` and `roundSizes` are made by the caller. */
function emptyState(readText: Page["readText"]): Omit<State, "ports" | "follow" | "earlierWatch" | "roundSizes"> {
  return {
    ROLE_NAMES: roleNames(), SECTION_SHORT: {}, SESSION_STATE: sessionStateWords(readText),
    actionSelections: new Map(), adoptedConfigurations: new Map(), allRuns: [], answeredQuestions: new Set(), artifactRows: [], artifactTicket: 0,
    board: null, boardAsk: null, boardBeside: false, boardOffered: new Set(), changeItem: "", characterSelections: new Map(), characterSkills: new Map(), characterTitles: new Map(),
    checkpointBusy: false, checkpointKey: "", checkpointLoading: false,
    choiceDialogs: ["workspace", "goal", "writer-directories", "method", "mcp", "actions", "character", "delegate"], composerDrawn: "", composerSending: false, composerSendingSessions: new Set(),
    configurations: new Map(), creating: false, creatingCharacterSession: false, current: "", dialogueOffset: 0,
    directoryClaimed: false, directoryGroups: new Map(), directoryRows: new Map(), earlierFingerprint: "", earlierRuns: [],
    freshRuns: new Set(), freshSentText: new Set(),
    generation: 0, goalChoice: null, goalCursor: null, goalReading: 0, goalRows: [], goalSaving: false, goalTicket: 0,
    indexSignature: "", intent: "discuss", intents: [], indexed: [], itemTicket: 0, lastData: null, lastRun: null, live: null, liveCuts: 0, loading: false, readAgain: false, reading: Promise.resolve("gone"),
    materialSelections: new Map(), materialTicket: 0, mcpChoices: [], mcpSelections: new Map(), mcpSourceChoices: [], mcpSourceSelections: new Map(),
    methodChoices: [], methodSelections: new Map(), offeredApprovals: new Set(), offsets: new Map(), drawn: "",
    olderPlanEntries: [], olderSubagents: [], olderViews: new Map(), pageLoading: false, paintFrame: 0, phases: phaseWords(readText), planEntries: [],
    progressSaving: false, progressTicket: 0, progressView: null, questionDrafts: new Map(), queuedInputs: undefined, queuedKey: "",
    records: [], record: "", talkPlace: null, recovery: false, recoveryBusy: false, recoveryKey: "", recoveryLoading: false, renderedText: new WeakMap(),
    reportItem: "", reportOutput: null, reportRun: "", reportSaving: false, reportTicket: 0, reportTrigger: undefined, reviewsOf: "",
    runtimeSessionId: null, selectionTask: undefined, sending: false, sendingSessions: new Set(), sessionOnShow: false,
    state: { sessions: [], models: [], runtimes: [], workspaces: [] }, stateLoaded: false, stateNext: null, stateRead: null, statusKey: "",
    subagentGroups: [], viewSignal: undefined, windowRuns: [], workspaceId: "", worktree: null,
  };
}

/** The conversation's scroll has the page's one owner (design system molisFollow, VUX-26): only the reader stops the follow. */
function followConversation(page: Page) {
  const { lifetime, q, s, turns } = page;
  if (!window.molisFollow) throw new Error("The page has no scroll follower");
  s.follow = window.molisFollow(turns, { onChange: now => { q("[data-coding-latest]").hidden = Boolean(s.reportRun) || now === "following"; } });
  // Tab can reveal an earlier control before a pending refresh lands. Keep the place the browser chose.
  lifetime.listen(turns, "focusin", event => {
    if (s.follow.state === "following" && event.target instanceof HTMLElement && event.target.matches(":focus-visible")) {
      s.follow.restore(turns.scrollTop);
    }
  });
  lifetime.own(() => s.follow.dispose());
}

/** Makes the page of a Coding view: its markup found, its memory empty. Null when the view is gone or already mounted. */
export function createPage(host: CodingHost): Page | null {
  const { root } = host, lifetime = host.mountPluginClient(root);
  if (!lifetime) return null;
  const initial = host.view.initial.data as { sessions: readonly CodingSessionEntry[] } | undefined;
  if (!Array.isArray(initial?.sessions)) throw new Error("Coding directory unavailable");
  root.classList.add("mw-layout-primitives");
  root.dataset.workSurfaceLabel = uiText.text("coding.directory.name");
  root.dataset.codingWorkbench = "";
  root.dataset.characterRunTarget = "";
  root.dataset.codingPrefix = host.route("");
  root.innerHTML = renderCodingContent({
    project_id: host.projectId(), workspace_settings_href: host.route("/settings/workspaces"),
    face: "sessions", filter: "all", sessions: initial.sessions, tools: [], workspace_path: null,
    primitives: { escape: escapeHtml, text: uiText.text, icon: name => icon(name as Parameters<typeof icon>[0]), formatDate: value => format.date(value, "date") },
  });
  const directory = root.querySelector<HTMLElement>("[data-coding-directory]");
  if (!directory) throw new Error("Coding directory missing from page");
  const readText = uiText.text, q: Page["q"] = <Found extends Element = HTMLElement>(selector: string) => {
    const found = root.querySelector<Found>(selector);
    if (!found) throw new Error("missing part: " + selector);
    return found;
  };
  const s = emptyState(readText) as State, refs = {} as Refs;
  const page: Page = { host, readText, root, directory, lifetime, q, turns: q("[data-coding-turns]"), input: q<HTMLTextAreaElement>("[data-coding-input] .mw-composer__input"), s, refs };
  if (typeof host.surfaceFor === "function" && !host.surfaceFor("goal")) {
    const goalFace = directory.querySelector<HTMLElement>("[data-coding-face=goals]");
    if (goalFace) goalFace.hidden = true;
    const goalOpen = root.querySelector<HTMLElement>("[data-coding-goal-open]");
    if (goalOpen) goalOpen.hidden = true;
  }
  s.ports = { lifetime, translate: readText, q, api: (path, method, body, signal) => api(page, path, method, body, signal), current: () => s.current, status: (message, isError) => status(page, message, isError), refresh: () => readCurrent(page) };
  return page;
}

/** The first things the page sets up: the results index, the timeline pieces, the follow and the earlier-rounds watch. */
export function mountFoundations(page: Page) {
  const { readText, lifetime, s, turns } = page;
  s.viewSignal = undefined;
  mountResultsIndex(page);
  const { timeline, turnChanges } = codingTranscript({
    readText,
    changeTally: runId => changeTally(page, runId),
    canCommitDraft: typeof page.host.offerCommitDraft === "function",
  });
  page.refs.timeline = timeline;
  page.refs.turnChanges = turnChanges;
  lifetime.poll(() => page.refs.timeline.tick(turns), 1000);
  followConversation(page);
  page.refs.historyFolds = codingHistoryFolds(() => s.follow.release());
  lifetime.own(() => page.refs.historyFolds.reset());
  mountRoundHeights(page);
}

/** Use the same state keys on first paint and during updates. */
function sessionStateWords(readText: Page["readText"]): Record<keyof typeof CODING_SESSION_MARKS, string> {
  return { idle: readText("coding.state.idle"), running: readText("coding.state.running"), paused: readText("coding.state.paused"),
    "waiting-answer": readText("coding.state.waiting-answer"), "waiting-approval": readText("coding.state.waiting-approval"), failed: readText("coding.state.failed"),
    stopped: readText("coding.phase.stopped"), cancelled: readText("coding.state.cancelled"), "reconcile-required": readText("coding.session.reconcile"),
    queued: readText("coding.state.queued"), done: readText("coding.state.done") };
}
