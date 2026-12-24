import { type CodingHost, controls, drawComposer, renderMethods, api, sessionPath, status, sessionSending, showReviews } from "./helpers.js";
import { mountBoard, followBoard } from "./board.js";
import { readCurrent, loadEarlier } from "./read.js";
import { mountRecords, drawRecords, openRecord, showRecord } from "./records.js";
import { openCodingItem, select, renderRuns, surfaceChanged } from "./select.js";
import { mountComposerParts, createPage, mountFoundations, mountForms } from "./mount-core.js";
import { mountComposer, mountRefresh } from "./mount-submit.js";
import { mountFilesFace, paintDiffs } from "./results-index.js";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { part } from "../dom.js";
import { renderGoalFace, renderGoalRows, renderArtifacts, returnFromChange } from "./goals.js";
import { applyConfiguration, refreshState, rememberConfiguration, retitle } from "./configuration.js";
import { showRoundDetails } from "../../page/timeline.js";
import { onClick } from "./click.js";
import { mountCodingComposer, stopRound } from "./composer-mount.js";
import { bindSkillRedo, openMcp } from "./click-round.js";
import { promptCommands } from "./prompt-commands.js";
import { renderQuestions } from "./questions.js";
import { renderDirectory, noteChangeTally } from "./workspace.js";
import type { Page } from "./page.js";
import type { SessionConfiguration } from "./shapes.js";
import { createCitations, closeReport } from "./report.js";
import { createCodingCodePaint } from "./code-paint.js";
import { actionsClient } from "../actions.js";
import { changesetClient } from "../changeset.js";
import { characterChoice } from "../composer-model.js";
import { plansClient } from "../plans.js";
import { followPull, mountPullStrip } from "./pull-strip.js";
import { writerDirectories } from "../writers.js";

/**
 * Mounts Coding's page on the root the workbench made: the markup is found, the page's memory made, then its parts built in the
 * order they lean on each other (the draft first, as the others save through it) and its events, forms and reading started last.
 */
export function mountCoding(host: CodingHost): void {
  const page = createPage(host);
  if (!page) return;
  page.refs.hooks = {
    mountComposer: mountCodingComposer, applyConfiguration, refreshState, retitle,
    renderRuns: (...drawn) => { renderRuns(...drawn); void followPull(page); }, drawRecords, openRecord, showRecord, followBoard, surfaceChanged, select,
    renderQuestions, stopRound, openMcp, promptCommands,
  };
  mountFoundations(page);
  page.refs.filesFace = mountFilesFace(page);
  mountComposerParts(page);
  mountBoard(page);
  mountRecords(page);
  mountWork(page);
  mountSessionEvents(page);
  mountControlEvents(page);
  mountForms(page);
  mountPullStrip(page);
  mountComposer(page);
  mountRefresh(page);
}

// Merged from browser/main/mount-events.ts
/** What a CustomEvent carries; the page reads it by shape, since an event made in another window is not an `instanceof CustomEvent` here. */
const detailOf = <Detail>(event: Event): Detail | undefined => (event as CustomEvent<Detail | null>).detail ?? undefined;

interface SelectDetail { readonly itemId?: string | null }
interface AssistantEffectDetail { readonly capability_id?: unknown; readonly session_id?: unknown }
interface CharacterCodingDetail { readonly character_id: string; readonly title: string; readonly task?: string; readonly skill_ids?: string[]; readonly workspace_id?: string }

/** A tab of Coding is chosen or closed: the page shows that session, or the directory again. */
function listenSelect(page: Page) {
  const { lifetime, refs, root, s } = page;
  lifetime.listen(root, "molis-work:select-item", event => {
    const detail = detailOf<SelectDetail>(event), itemId = detail?.itemId;
    event.preventDefault();
    root.dataset.codingDetail = String(Boolean(itemId));
    s.sessionOnShow = Boolean(itemId);
    drawComposer(page);
    if (itemId) { void openCodingItem(page, itemId).catch(error => status(page, { error })); return; }
    renderGoalFace(page);
    void refs.draft.flush().catch(error => status(page, { error }));
  });
}

/** The bottom Assistant can carry this same session through Coding's own actions. When it changes the session's settings or
 *  starts a round, the page takes what is saved, so its next save cannot write the old choice back. */
function listenAssistant(page: Page) {
  const { readText, lifetime, s } = page;
  lifetime.listen(window, "molis:assistant-effect", event => {
    const detail = detailOf<AssistantEffectDetail>(event) ?? {};
    if (typeof detail.capability_id !== "string" || !detail.capability_id.startsWith("coding.") || !s.current || detail.session_id !== s.current) return;
    const id = s.current;
    void api<{ configuration?: SessionConfiguration }>(page, sessionPath(id) + "?window=1").then(data => {
      if (s.current !== id || !data.configuration) return;
      const before = s.configurations.get(id)?.intent;
      s.configurations.set(id, { ...s.configurations.get(id), ...data.configuration });
      applyConfiguration(page);
      controls(page);
      if (before !== data.configuration.intent) status(page, readText("coding.intent.changed-by-assistant", { intent: s.intents.find(item => item.value === s.intent)?.label || data.configuration.intent }));
    }).catch(() => {
      // The saved choice could not be read: the full read below shows whatever the session holds.
    });
    void readCurrent(page);
  });
}

/** A Character brings a task to Coding: a session is made for it with the Character and the task saved, never started by itself. */
async function bringCharacter(page: Page, selected: CharacterCodingDetail) {
  const { readText, host, refs, s } = page;
  const result = await api<{ session: { session_id: string } }>(page, "/sessions", "POST", { title: selected.title }), id = result.session.session_id;
  // Persist the selected role and task before navigation; never start a paid run automatically.
  await page.refs.inputEditor.write(id, { draft: selected.task || "", character: { kind: "personal", character_id: selected.character_id }, character_skill_ids: selected.skill_ids || [] }, 0);
  page.refs.draft.remember(id, selected.task || "");
  page.s.questionDrafts.set(id, {});
  await refreshState(page);
  host.openItem(CODING_PLUGIN_ID, id, selected.title);
  await select(page, id);
  if (selected.workspace_id) {
    s.workspaceId = selected.workspace_id;
    s.worktree = null;
    rememberConfiguration(page);
    await refs.draft.flush();
    await refreshState(page);
  }
  refs.composer.focus();
  status(page, readText("coding.character.brought-in"));
}

function listenCharacter(page: Page) {
  const { lifetime, s } = page;
  lifetime.listen(window, "molis-work:character-run-open", event => {
    const selected = detailOf<CharacterCodingDetail>(event);
    if (s.creatingCharacterSession || !selected?.character_id) return;
    s.creatingCharacterSession = true;
    void bringCharacter(page, selected)
      .catch(error => status(page, { error, context: uiText.text("coding.character.session-failed") }))
      .finally(() => { s.creatingCharacterSession = false; });
  });
}

/** What reaches the page from outside: its tabs, the Assistant, a Character and the earlier rounds scrolled to. */
export function mountSessionEvents(page: Page) {
  const { s, turns } = page;
  s.earlierWatch = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void loadEarlier(page); }, { root: turns, rootMargin: "900px 0px 0px 0px" });
  page.lifetime.own(() => s.earlierWatch.disconnect());
  listenSelect(page);
  listenAssistant(page);
  s.creatingCharacterSession = false;
  listenCharacter(page);
}

/** The page's own controls: every click on it, the searches, the settings of the next round. */
export function mountControlEvents(page: Page) {
  const { directory, lifetime, q, root, s, turns } = page;
  lifetime.listen(root, "click", event => { void onClick(page, event as MouseEvent); });
  bindSkillRedo(page);
  // The browser's own find reached a round's folded details: they open as they do from their chevron, and stay so.
  lifetime.listen(turns, "beforematch", event => {
    const footer = event.target instanceof Element ? event.target.closest<HTMLElement>(".coding-run-footer") : null;
    if (footer) showRoundDetails(footer, true);
  });
  // Isolate step focus decoration to the focused step row, never leaking to nested or outer steps (CUI-04).
  lifetime.listen(turns, "focusin", event => {
    if (event.target instanceof Element) event.target.closest<HTMLElement>("[data-mw-step]")?.setAttribute("data-step-focus", "");
  });
  lifetime.listen(turns, "focusout", event => {
    const row = event.target instanceof Element && event.target.closest("[data-mw-step]");
    if (!row) return;
    const related = (event as FocusEvent).relatedTarget;
    const release = () => { if (!row.contains(document.activeElement)) row.removeAttribute("data-step-focus"); };
    if (related === null) queueMicrotask(release);
    else if (!(related instanceof Node) || !row.contains(related)) row.removeAttribute("data-step-focus");
  });
  lifetime.listen(part(directory, "[data-coding-search]"), "input", () => renderDirectory(page));
  // Late growth (a review card loading, a group opening) keeps a following reader at the newest line.
  lifetime.observe(new MutationObserver(() => { if (!s.reportRun) s.follow.pin(); }), turns, { childList: true, subtree: true, characterData: true });
  lifetime.listen(q("[data-coding-method-search]"), "input", () => renderMethods(page));
  lifetime.listen(q("[data-coding-goal-search]"), "input", () => renderGoalRows(page));
}

// Merged from browser/main/mount-work.ts
/** The split of a directory into worktrees: who works where, and which directory the next round uses. */
function mountWriterDirectories(page: Page) {
  const { readText, lifetime, q, refs, s } = page;
  refs.writerDirectories = writerDirectories({
    lifetime, translate: readText, q, api: s.ports.api, reviews: (box, parent) => { page.root.dataset.codingResults = "true"; return showReviews(page, box, [], null, parent); }, current: () => s.current, workspace: () => s.workspaceId,
    workspaceLabel: () => s.state.workspaces.find(item => item.workspace_id === s.workspaceId)?.canonical_path || s.workspaceId, status: s.ports.status,
    assignments: () => s.configurations.get(s.current)?.writer_assignments || [],
    saveAssignments: async (owner, parent, assignments) => {
      if (owner !== s.current || parent !== s.workspaceId) throw new Error(uiText.text("coding.error.split-changed"));
      rememberConfiguration(page);
      const previous = s.configurations.get(s.current);
      s.configurations.set(s.current, { ...previous, writer_assignments: assignments });
      try {
        await refs.draft.flush();
        status(page, uiText.text("coding.worktrees.split-saved"));
      } catch (error) {
        if (!lifetime.alive) return;
        s.configurations.set(owner, previous);
        throw error;
      }
    },
    // The session's next rounds run in the Host's worktree of its folder; the folder, and what the embedded Files and Git show, stay as they are.
    select: async (owner, parent, worktree) => {
      if (owner !== s.current || parent !== s.workspaceId) throw new Error(uiText.text("coding.error.worktree-changed"));
      const previous = s.worktree;
      s.worktree = { worktree_id: worktree.worktree_id, canonical_path: worktree.canonical_path };
      rememberConfiguration(page);
      try {
        await refs.draft.flush();
      } catch (error) {
        if (!lifetime.alive) return;
        if (s.current === owner) {
          s.worktree = previous;
          rememberConfiguration(page);
        }
        throw error;
      }
      await refreshState(page);
      status(page, uiText.text("coding.worktrees.used-next"));
    },
    removed: async (owner, parent, id) => {
      if (owner !== s.current || parent !== s.workspaceId) return;
      if (s.worktree?.worktree_id === id) s.worktree = null;
      const previous = s.configurations.get(owner);
      s.configurations.set(owner, { ...previous, writer_assignments: (previous?.writer_assignments ?? []).filter(row => row.worktree_id !== id) });
      rememberConfiguration(page);
      await refs.draft.flush();
      await refreshState(page);
    },
    chosen: () => s.worktree?.worktree_id,
    // Opened for the session it was asked on; the dialog reads where the session ran from the Host.
    integrate: (owner, worktreeId) => { if (owner === s.current) void refs.integrations.openWorktree(owner, worktreeId); },
  });
}

/** Starts a round that carries out a revision of the session's plan. */
async function executePlan(page: Page, revision: number, versionUuid: string) {
  const { readText, refs, s } = page;
  if (!s.current || sessionSending(page, s.current) || s.recovery || s.checkpointBusy) throw new Error(readText("coding.error.busy"));
  const id = s.current, [provider_id, model_id] = JSON.parse(refs.composerModels.value() || "[]") as [string, string];
  const intent = s.intent === "parallel" ? "parallel" : "execute";
  const request = {
    plan_revision: revision, plan_version_uuid: versionUuid, intent, provider_id, model_id, ...refs.composerModels.effort(), workspace_id: s.workspaceId, ...(s.worktree ? { worktree_id: s.worktree.worktree_id } : {}),
    ...(intent === "parallel" ? { writer_assignments: structuredClone(s.configurations.get(id)?.writer_assignments || []) } : {}),
    // The session's Skills, and the same list in the naming envelope: on Coding's own page, resending them is the person naming them (§2.3).
    skills: structuredClone(s.methodSelections.get(id) || []), named_skills: structuredClone(s.methodSelections.get(id) || []), materials: structuredClone(s.materialSelections.get(id) || []), character: structuredClone(s.characterSelections.get(id) ?? null),
    character_skill_ids: s.characterSkills.get(id), action_tools: structuredClone(s.actionSelections.get(id) || []), mcp_tools: structuredClone(s.mcpSelections.get(id) || []),
    mcp_sources: structuredClone(s.mcpSourceSelections.get(id) || []),
  };
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    await refs.draft.flush();
    await api(page, sessionPath(id) + "/runs", "POST", request);
    await refreshState(page);
    if (id === s.current) await readCurrent(page);
  } finally {
    s.sendingSessions?.delete(id);
    controls(page);
  }
}

/** The plan and the review of a round's changes: each opens in the results panel, and the review's remarks go to the draft. */
function mountReview(page: Page) {
  const { readText, input, lifetime, q, refs, root, s } = page;
  refs.plans = plansClient({ ...s.ports, execute: (revision, uuid) => executePlan(page, revision, uuid) });
  refs.changeReview = changesetClient({
    lifetime, translate: readText, root, q, api: s.ports.api, current: () => s.current, closeReport: () => closeReport(page), returnToTask: () => returnFromChange(page),
    onRunOpen: () => { s.changeItem = ""; s.reportItem = ""; renderArtifacts(page); },
    // Reading a round's changes also tells how many lines it added and removed: its line in the conversation says so from then on.
    onRead: (runId, files, netGroups) => {
      // The reader reads again on every switch of file or layout: the conversation redraws only when the count changed.
      const run = noteChangeTally(page, s.current, runId, files, netGroups) && s.allRuns.find(item => item.ref.run_id === runId);
      if (run) renderRuns(page, [run], s.allRuns);
    },
    appendDraft: task => refs.draft.append(s.current, text => text.endsWith(task) ? text : (text ? text + "\n\n" : "") + task,
      uiText.text("coding.feedback.still-loading")),
    focusDraft: () => { returnFromChange(page); input.focus(); status(page, uiText.text("coding.feedback.added")); },
  });
}

/** What the round's choices are made with: the Host's actions as operation cards, and the Character. */
function mountChoices(page: Page) {
  const { readText, host, lifetime, q, refs, s } = page;
  s.materialTicket = 0;
  const actions = actionsClient({
    ...s.ports, selections: s.actionSelections, save: refs.draft.saveChoices, controls: () => controls(page), interaction: (node, options) => host.interaction(node, options),
    make: tag => document.createElement(tag), sessionPath, readCurrent: () => readCurrent(page), intent: () => s.intent,
  });
  refs.renderCards = actions.renderCards;
  refs.openActions = actions.open;
  refs.openCharacter = characterChoice({
    ...s.ports, lifetime, translate: readText, q, selections: s.characterSelections, titles: s.characterTitles, skillSelections: s.characterSkills, save: refs.draft.saveChoices, controls: () => controls(page),
  }).open;
}

/** Colours the code the conversation shows, and keeps the diffs in the page coloured as they grow. */
function mountCodePaint(page: Page) {
  const { lifetime, refs, root, s } = page, paint = createCodingCodePaint();
  refs.paintBlock = paint.paintBlock;
  refs.growCode = paint.growCode;
  refs.paintRows = paint.paintRows;
  refs.codeSource = paint.source;
  s.paintFrame = 0;
  lifetime.observe(new MutationObserver(() => {
    if (s.paintFrame) return;
    s.paintFrame = lifetime.frame(() => { s.paintFrame = 0; paintDiffs(page, root); });
  }), root, { childList: true, subtree: true });
}

/** Makes the parts that act on the session's work: its directories, plan, review, choices and coloured code. */
export function mountWork(page: Page) {
  page.refs.citations = createCitations(page);
  mountWriterDirectories(page);
  mountReview(page);
  mountChoices(page);
  mountCodePaint(page);
}
