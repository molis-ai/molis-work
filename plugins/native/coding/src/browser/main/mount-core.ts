import { renderCodingContent } from "../../page/page-content.js";
import type { CodingSessionEntry } from "../../projection.js";
import { escapeHtml, format, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_SESSION_MARKS, codingUsageSummary } from "../../words.js";
import { roleNames, subagentGroups } from "../subagents.js";
import { changeTally, useProjectWorkspace } from "./workspace.js";
import { codingHistoryFolds, mountResultsIndex, mountRoundHeights } from "./results-index.js";
import { type CodingHost, api, status, controls, sessionPath, drawComposer, draftKey, showReviews } from "./helpers.js";
import type { Page, Refs, State } from "./page.js";
import { readCurrent } from "./read.js";
import { openChild } from "./board.js";
import { createCodingTimeline, type CodingChangeTally } from "../../page/timeline.js";
import { codingTimelineWords } from "../../page/timeline-words.js";
import { createCodingTurnChanges } from "../../page/turn-changes-client.js";
import { part, showFailure } from "../dom.js";
import { renderArtifacts, progressDraftKey, rememberProgressDraft, renderProgress } from "./goals.js";
import { rememberConfiguration, refreshState, configurationChanged } from "./configuration.js";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { codingDraft, codingInputs } from "../draft.js";
import { composerModels } from "../composer-model.js";
import { cooperationClient } from "../cooperation.js";
import { inputReceipts } from "../input-receipts.js";
import { stepReports } from "../steps.js";
import { planProgress } from "../plan-progress.js";
import { usageMeter } from "../usage-meter.js";
import { writerIntegration } from "../writers.js";
import { codingMentions } from "../mentions.js";
import { mountCodingComposer } from "./composer-mount.js";
import { renderRuns, select } from "./select.js";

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

// Merged from browser/transcript.ts
export function codingTranscript({ readText, changeTally, canCommitDraft }: {
  readText: Parameters<typeof codingTimelineWords>[0]; changeTally?: CodingChangeTally; canCommitDraft?: boolean;
}) {
  const timeline = createCodingTimeline(codingTimelineWords(readText), changeTally, { canCommitDraft });
  return { timeline, turnChanges: createCodingTurnChanges(readText) };
}

// Merged from browser/main/mount-forms.ts
const detailOf = <Detail>(event: Event): Detail | undefined => (event as CustomEvent<Detail | null>).detail ?? undefined;

/** The submit button of a form, and whether it is free to press: a pressed one is disabled until the request is over. */
const submitOf = (form: HTMLFormElement) => part<HTMLButtonElement>(form, "[type=submit]");

/** Which goal the session's next round is fixed to. */
async function saveGoal(page: Page) {
  const { lifetime, q, s } = page, button = q<HTMLButtonElement>("[data-coding-goal-save]");
  if (button.disabled || s.goalSaving) return;
  const id = s.current, ticket = s.goalTicket, choice = s.goalChoice;
  s.goalSaving = true;
  button.disabled = true;
  try {
    await api(page, sessionPath(id) + "/goal", "PUT", { goal_id: choice?.snapshot.goal.goal_id ?? null, expected_digest: choice?.digest });
    if (ticket === s.goalTicket && s.current === id) {
      q<HTMLDialogElement>("[data-coding-goal-dialog]").close();
      await readCurrent(page);
      status(page, uiText.text("coding.goal.saved"));
    }
  } catch (error) {
    if (!lifetime.alive) return;
    if (ticket === s.goalTicket) showFailure(q("[data-coding-goal-error]"), error);
  } finally {
    s.goalSaving = false;
    if (ticket === s.goalTicket) button.disabled = false;
  }
}

function listenGoal(page: Page) {
  const { lifetime, q, s } = page;
  lifetime.listen(q("[data-coding-goal-dialog]"), "cancel", event => {
    if (s.goalSaving) { event.preventDefault(); return; }
    s.goalTicket++;
    s.goalReading++;
  });
  lifetime.listen(q("[data-coding-goal-form]"), "submit", event => { event.preventDefault(); void saveGoal(page); });
}

/** Records the report's progress on its goal. */
async function saveProgress(page: Page) {
  const { lifetime, q, s } = page, view = s.progressView, current = view?.preview?.current;
  if (!view || !current || s.progressSaving || q<HTMLButtonElement>("[data-coding-progress-save]").disabled) return;
  rememberProgressDraft(page);
  const body = { summary: q<HTMLTextAreaElement>("[data-coding-progress-summary]").value, next_step: q<HTMLTextAreaElement>("[data-coding-progress-next]").value, based_on_cursor: current.state.goal_event_cursor };
  s.progressSaving = true;
  renderProgress(page);
  q("[data-coding-progress-status]").textContent = uiText.text("coding.progress.saving");
  try {
    const recorded = await api<NonNullable<NonNullable<typeof view.preview>["recorded"]>>(page, sessionPath(view.id, view.runId) + "/report/progress", "POST", body);
    if (s.progressView === view && view.preview) {
      view.preview.recorded = recorded;
      view.preview.current = null;
      try {
        sessionStorage.removeItem(progressDraftKey(page, view.id, view.runId));
      } catch {
        // The browser keeps no session storage here: nothing was kept to remove.
      }
    }
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.progressView === view) showFailure(q("[data-coding-progress-status]"), error, uiText.text("coding.progress.save-failed"));
  } finally {
    s.progressSaving = false;
    if (s.progressView === view) renderProgress(page);
  }
}

function listenProgress(page: Page) {
  const { lifetime, q, s } = page;
  lifetime.listen(q("[data-coding-progress-dialog]"), "cancel", event => {
    if (s.progressSaving) { event.preventDefault(); return; }
    rememberProgressDraft(page);
    s.progressTicket++;
    s.progressView = null;
  });
  for (const selector of ["[data-coding-progress-summary]", "[data-coding-progress-next]"]) {
    lifetime.listen(q(selector), "input", () => {
      rememberProgressDraft(page);
      q<HTMLButtonElement>("[data-coding-progress-save]").disabled = !s.progressView?.preview?.current || s.progressSaving || !q<HTMLTextAreaElement>("[data-coding-progress-summary]").value.trim();
    });
  }
  lifetime.listen(q("[data-coding-progress-form]"), "submit", event => { event.preventDefault(); void saveProgress(page); });
}

interface KnowledgePicked { readonly request_id?: string; readonly outcome?: string; readonly items?: { readonly ref: unknown; readonly title: string; readonly hint?: string }[] }

/** Materials are picked in the one picker of project materials (specs/project-knowledge PMAT-17, materials-ui-contract §3); the page holds it,
 *  this surface asks for it and keeps the whole confirmed choice, each piece by its exact reference, for the session that asked. A picker
 *  closed or taken over leaves what was chosen as it was. */
async function takeMaterials(page: Page, picked: KnowledgePicked) {
  const { input, lifetime, refs, s } = page, [owner, id, ticket] = String(picked.request_id || "").split(":");
  if (owner !== "coding" || id !== s.current || Number(ticket) !== s.materialTicket || picked.outcome !== "confirmed") return;
  const previous = s.materialSelections.get(id);
  const selection = (picked.items || []).map(item => ({ ref: item.ref, title: item.hint ? item.title + " · " + item.hint : item.title }));
  // Held before saving so an overlapping composer keystroke save cannot write the old materials back over this choice.
  s.materialSelections.set(id, selection);
  try {
    await refs.draft.save(id, refs.draft.local(id) ?? "", { materials: selection });
    if (s.current !== id) return;
    controls(page);
    input.focus();
    status(page, selection.length ? uiText.text("coding.material.chosen", { count: selection.length }) : uiText.text("coding.material.cleared"));
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.materialSelections.get(id) === selection) {
      if (previous === undefined) s.materialSelections.delete(id);
      else s.materialSelections.set(id, previous);
      if (s.current === id) controls(page);
    }
    status(page, { error });
  }
}

/** The MCP tools and sources chosen for the session's next round. */
async function saveMcp(page: Page, form: HTMLFormElement) {
  const { lifetime, q, refs, s } = page, button = submitOf(form);
  if (button.disabled) return;
  button.disabled = true;
  const id = s.current, previous = s.mcpSelections.get(id), previousSources = s.mcpSourceSelections.get(id);
  s.mcpSelections.set(id, structuredClone(s.mcpChoices));
  s.mcpSourceSelections.set(id, structuredClone(s.mcpSourceChoices));
  try {
    await refs.draft.saveChoices(id);
    q<HTMLDialogElement>("[data-coding-mcp-dialog]").close();
    controls(page);
    status(page, uiText.text("coding.mcp.saved"));
  } catch (error) {
    if (!lifetime.alive) return;
    s.mcpSelections.set(id, previous || []);
    s.mcpSourceSelections.set(id, previousSources || []);
    showFailure(q("[data-coding-mcp-error]"), error);
  } finally {
    button.disabled = false;
  }
}

/** The methods chosen for the session's next round. */
async function saveMethods(page: Page, form: HTMLFormElement) {
  const { input, lifetime, q, refs, s } = page, submit = submitOf(form);
  if (submit.disabled) return;
  submit.disabled = true;
  const id = s.current, selection = structuredClone(s.methodChoices), previous = s.methodSelections.get(id);
  // Held before the save goes, as MCP's are: a typing save the composer sends meanwhile carries them, not the old ones.
  s.methodSelections.set(id, selection);
  try {
    await refs.draft.saveChoices(id);
    q<HTMLDialogElement>("[data-coding-method-dialog]").close();
    controls(page);
    input.focus();
    status(page, uiText.text("coding.method.saved"));
  } catch (error) {
    if (!lifetime.alive) return;
    s.methodSelections.set(id, previous || []);
    showFailure(q("[data-coding-method-error]"), error);
  } finally {
    submit.disabled = false;
  }
}

/** The directory the session works in: an added path (confirmed by the person) or one of the project's. */
async function saveWorkspace(page: Page, form: HTMLFormElement) {
  const { host, lifetime, q, refs, s } = page, submit = submitOf(form), id = s.current;
  if (submit.disabled) return;
  submit.disabled = true;
  let mutated = false;
  let previousWorkspace = s.workspaceId;
  let previousWorktree = s.worktree;
  let previousConfig = s.configurations.get(id);
  try {
    const path = q<HTMLInputElement>("[data-coding-workspace-path]").value.trim();
    if (path && !q<HTMLInputElement>("[data-coding-workspace-confirm]").checked) throw new Error(uiText.text("coding.workspace.confirm-needed"));
    const chosen = path ? (await host.addWorkspace(path)).workspace_id : q<HTMLSelectElement>("[data-coding-workspace-choice]").value;
    if (!chosen) throw new Error(uiText.text("coding.workspace.choose-needed"));
    // Chosen for the session it was opened on: once another one is on show (the switch closed this dialog), nothing more is set.
    if (s.current !== id) return;
    await useProjectWorkspace(page, chosen);
    if (s.current !== id) return;
    previousWorkspace = s.workspaceId;
    previousWorktree = s.worktree;
    previousConfig = s.configurations.get(id);
    // Choosing a folder ends a worktree choice: the session's rounds run in the folder again.
    s.workspaceId = chosen;
    s.worktree = null;
    rememberConfiguration(page);
    mutated = true;
    await refs.draft.flush();
    q("[data-coding-workspace-error]").textContent = "";
    q<HTMLInputElement>("[data-coding-workspace-path]").value = "";
    q<HTMLInputElement>("[data-coding-workspace-confirm]").checked = false;
    q<HTMLDialogElement>("[data-coding-workspace-dialog]").close();
    controls(page);
    void refreshState(page).catch(() => undefined);
  } catch (error) {
    if (!lifetime.alive) return;
    if (mutated) {
      if (previousConfig === undefined) s.configurations.delete(id);
      else s.configurations.set(id, previousConfig);
      if (s.current === id) {
        s.workspaceId = previousWorkspace;
        s.worktree = previousWorktree;
        controls(page);
      }
    }
    showFailure(q("[data-coding-workspace-error]"), error);
  } finally {
    submit.disabled = false;
  }
}

function listenChoiceForms(page: Page) {
  const { directory, lifetime, q } = page;
  lifetime.listen(document, "molis-work:knowledge-picked", event => {
    const picked = detailOf<KnowledgePicked>(event);
    if (picked) void takeMaterials(page, picked);
  });
  const forms: [string, (page: Page, form: HTMLFormElement) => Promise<void>][] = [["[data-coding-mcp-form]", saveMcp], ["[data-coding-method-form]", saveMethods], ["[data-coding-workspace-form]", saveWorkspace]];
  for (const [selector, save] of forms) {
    const form = q<HTMLFormElement>(selector);
    lifetime.listen(form, "submit", event => { event.preventDefault(); void save(page, form); });
  }
  lifetime.listen(part(directory, "[data-coding-artifact-search]"), "input", () => renderArtifacts(page));
}

/** The dialogs of the page and the forms in them. */
export function mountForms(page: Page) {
  listenGoal(page);
  listenProgress(page);
  listenChoiceForms(page);
}

// Merged from browser/main/mount-composer.ts
/** Puts words in the composer for the person to send or change; text already there stays, with the new words after it. */
function prefill(page: Page, text: string, keep: boolean) {
  const { input, refs } = page;
  if (input.disabled) return;
  const next = keep && input.value.trim() ? input.value + "\n\n" + text : text;
  if (input.value !== next) {
    input.value = next;
    window.molisFit?.(input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  refs.composer.focus();
}

/** The composer's draft: what is typed and what the next round is given, saved to the session. */
function mountDraft(page: Page) {
  const { input, s } = page;
  page.refs.draft = codingDraft({
    lifetime: page.lifetime, input, current: () => s.current, onTheWay: id => page.refs.inputReceipts.onTheWay(id), key: id => draftKey(page, id),
    write: (id, body, premise) => page.refs.inputEditor.write(id, body, undefined, premise),
    premise: id => page.refs.inputEditor.premise(id),
    confirmed: id => page.refs.inputEditor.confirmed(id),
    choices: {
      action_tools: s.actionSelections, character: s.characterSelections, character_skill_ids: s.characterSkills, configuration: s.configurations, materials: s.materialSelections,
      mcp_sources: s.mcpSourceSelections, mcp_tools: s.mcpSelections, skills: s.methodSelections, question_drafts: s.questionDrafts,
    },
  });
}

/** The round's side of the page: its plan and the reports of a step, its subtasks in the results panel, the usage meter and the model controls. */
function mountRoundParts(page: Page) {
  const { readText, host, lifetime, q, refs, s } = page;
  refs.integrations = writerIntegration({ lifetime, translate: readText, q, api: s.ports.api, reviews: (box, workspace) => showReviews(page, box, [], null, workspace), status: s.ports.status });
  refs.stepReports = stepReports({ ...s.ports, prepareRework: reason => refs.plans.prepareStepRework(reason), receipts: host.receipts });
  refs.planProgress = planProgress({ ...s.ports, roleLabel: id => s.ROLE_NAMES[id], openStep: (runId, stepId) => refs.stepReports.open(s.current, runId, stepId), from: node => refs.inputReceipts.from(node), word: state => host.receipts.step(state) });
  refs.subagents = subagentGroups({
    openConversation: (_session, run, child) => openChild(page, run, child),
    ...s.ports, roleName: id => s.ROLE_NAMES[id] || id || "Agent", openIntegration: refs.integrations.open, usageSummary: usage => codingUsageSummary(usage, readText),
    explainFailure: child => refs.timeline.explainFailure(child),
    prepareRework: async (id, runId, child, notes) => {
      if (s.current !== id) return;
      const instruction = uiText.text("coding.rework.instruction", { subagent: child.subagent_id, run: runId, path: child.workspace_path ?? "", task: child.task, notes });
      await refs.draft.append(id, text => text.trim() ? text + "\n\n" + instruction : instruction, uiText.text("coding.rework.saved-not-added"));
    },
  });
  refs.usageMeter = usageMeter(s.ports);
  refs.composerModels = composerModels({
    q, lifetime, translate: readText, status: s.ports.status, changed: () => configurationChanged(page), redraw: () => drawComposer(page),
    switchModel: (run, model) => api(page, sessionPath(s.current) + "/control", "POST", { kind: "switch-model", run_id: run.ref.run_id, ...model }).then(() => readCurrent(page)),
  });
}

/** The session's cooperation (mail, background commands) and the receipts of the words sent to a round under way. */
function mountCooperation(page: Page) {
  const { readText, host, input, q, refs, root, s } = page;
  refs.cooperationUi = cooperationClient({
    ...s.ports,
    openSession: (id, title) => { host.openItem(CODING_PLUGIN_ID, id, title || ""); return select(page, id); },
    refreshSessions: () => refreshState(page),
    openArtifact: (reference, title) => host.openItem(CODING_PLUGIN_ID, "/artifacts/versions/" + reference.version_uuid, title || readText("coding.attach.material")),
    rounds: () => s.allRuns.map((run, index) => ({ run_id: run.ref.run_id, number: index + 1, phase: run.phase })),
    prefill: text => prefill(page, text, false), task: () => input.value,
    // The Host attached a taken delivery to the session's materials; the page's selection follows, or the next send would drop it.
    materialsChanged: async () => {
      const id = s.current, data = await api<{ materials?: unknown[] }>(page, "/sessions/" + encodeURIComponent(id) + "?window=1");
      if (id !== s.current) return;
      s.materialSelections.set(id, data.materials || []);
      controls(page);
    },
  });
  refs.inputReceipts = inputReceipts({
    api: s.ports.api, translate: readText, q, refresh: s.ports.refresh, show: () => { if (page.lifetime.alive && refs.draft.owns(s.current)) renderRuns(page, s.allRuns.slice(-1), s.allRuns); },
    find: <Found extends Element = HTMLElement>(selector: string) => root.querySelector<Found>(selector), receipts: host.receipts,
    landed: (sent, said) => { if (s.current === sent.id) status(page, said); },
  });
}

/** What `@` names in the composer: the workspace's files, folders and definitions, read through the session on show, and each one chosen as its exact reference. */
function mountMentions(page: Page) {
  const { readText, s } = page, base = () => "/sessions/" + encodeURIComponent(s.current);
  page.refs.mentions = codingMentions({
    translate: readText, workspace: () => s.workspaceId,
    files: (key, signal) => api(page, base() + "/files?workspace_id=" + encodeURIComponent(key), "GET", undefined, signal),
    symbols: (key, path, signal) => api(page, base() + "/symbols?workspace_id=" + encodeURIComponent(key) + "&path=" + encodeURIComponent(path), "GET", undefined, signal),
    pick: (key, entry, signal) => api(page, base() + "/pick?workspace_id=" + encodeURIComponent(key) + "&path=" + encodeURIComponent(entry.path) + "&kind=" + entry.kind, "GET", undefined, signal),
  });
}

/**
 * Makes the composer's side of the page: the draft first (the others save through it), then the round's parts and the cooperation,
 * and last the platform's composer itself, for no session until one is on show.
 */
export function mountComposerParts(page: Page) {
  mountDraft(page);
  mountInputEditor(page);
  mountRoundParts(page);
  mountCooperation(page);
  mountMentions(page);
  mountCodingComposer(page, "");
}

// Merged from browser/main/input-editor.ts
/** Keeps this window's editing premise separate from background reads. */
export function mountInputEditor(page: Page) {
  const { s, refs, input, root, q } = page;
  /** Copies this window could not read, by key: kept as they are (the notice says so) and said once. */
  const unreadable = new Map<string, string>(), reported = new Map<string, string>();
  const localQuestions = (id: string): Record<string, unknown> | undefined => {
    if (s.questionDrafts.has(id)) return s.questionDrafts.get(id);
    const key = draftKey(page, id) + ":questions";
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(key);
    } catch {
      return undefined;
    }
    if (raw === null) return undefined;
    try {
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid");
      return value as Record<string, unknown>;
    } catch {
      // The words the person left stay where they are, as the notice says; only this read goes without them. The notice
      // waits for the read that found them to finish drawing the session, which resets the status line.
      unreadable.set(key, raw);
      if (id === s.current && reported.get(key) !== raw) {
        reported.set(key, raw);
        queueMicrotask(() => { if (id === s.current) status(page, uiText.text("coding.input-editor.draft-unreadable"), true); });
      }
      return undefined;
    }
  };
  refs.inputEditor = codingInputs({
    ...s.ports, root, path: sessionPath, storageKey: id => draftKey(page, id),
    localDraft: refs.draft.local, localQuestions, note: q("[data-coding-input-status]"),
    editing: id => id === s.current && refs.draft.owns(id) && (document.activeElement === input || !!document.activeElement?.closest("[data-coding-question]") || q("[data-coding-input-status]").contains(document.activeElement)),
    replace: (id, value) => {
      const changed = JSON.stringify(localQuestions(id)) !== JSON.stringify(value.question_drafts);
      refs.draft.adopt(id, value.draft);
      s.questionDrafts.set(id, value.question_drafts);
      try {
        const key = draftKey(page, id) + ":questions";
        if (!unreadable.has(key) || sessionStorage.getItem(key) !== unreadable.get(key)) sessionStorage.setItem(key, JSON.stringify(value.question_drafts));
      } catch { /* The window still holds its copy. */ }
      if (id === s.current && refs.draft.owns(id)) {
        input.value = value.draft;
        window.molisFit?.(input);
        if (changed) {
          // A submitted card holds this window's answer and receipt independently of the saved draft.
          for (const form of root.querySelectorAll<HTMLElement & { ix?: { destroy(): void } }>("[data-coding-question]:not([data-busy],[data-refused])")) { form.ix?.destroy(); form.remove(); }
          if (s.lastData) renderRuns(page, s.lastData.runs);
        }
      }
    },
  });
}
