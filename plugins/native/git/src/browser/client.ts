import { clearResultSelection } from "./result-selection.js";
import { installFormDrafts, offerCommitDraft, resetEditors } from "./form-drafts.js";
import { installDiff } from "./diff.js";
import { moreChanges, refresh } from "./list.js";
import { active, createPage, inFolder, reading, request, type GitPage } from "./page.js";
import { installResults, reloadSavedResults } from "./results.js";
import { afterDecision, installSource } from "./source.js";
import type { GitBrowser, GitHost, Selected } from "./types.js";

/** The enclosing frame may be visible while the borrowed Git panel in Coding is still closed. */
async function waitForPanel(page: GitPage, signal: AbortSignal): Promise<void> {
  if (signal.aborted || page.lifetime.visible && page.viewSignal && !page.viewSignal.aborted) return;
  let off = () => {}, wake = () => {};
  try {
    await new Promise<void>(resolve => {
      wake = resolve;
      signal.addEventListener("abort", wake, { once: true });
      off = page.lifetime.whenVisible(() => { wake(); });
    });
  } finally {
    off();
    signal.removeEventListener("abort", wake);
  }
}

/** A notification arriving during a local interaction is consumed once that interaction releases its UI. */
function waitForInteraction(page: GitPage, signal: AbortSignal): Promise<void> {
  const busy = () => page.busy || page.refreshButton.disabled || page.result.getAttribute("aria-busy") === "true"
    || page.resultSelection?.kind === "diff" && page.resultSelection.preparation.phase === "waiting";
  if (!busy() || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const resume = () => {
      if (!signal.aborted && busy()) return;
      page.resumeRefresh = undefined;
      signal.removeEventListener("abort", resume);
      resolve();
    };
    page.resumeRefresh = resume;
    signal.addEventListener("abort", resume, { once: true });
  });
}

/** Reads through the plugin's declared routes; no Git process or approval lives in the browser. */
export function gitClient(host: GitHost): GitBrowser | null {
  const page = createPage(host);
  if (!page) return null;
  const { lifetime, refreshButton } = page;
  let needsFirstRead = true;
  const currentReview = () => {
    const selection = page.resultSelection;
    if (selection?.kind === "review" || (selection?.kind === "diff" && selection.preparation.phase === "review")) return selection;
  };
  installResults(page);
  installDiff(page);
  installFormDrafts(page);
  installSource(page);
  lifetime.listen(page.changesMore, "click", () => void moreChanges(page));
  lifetime.listen(refreshButton, "click", () => void (host.refreshWorkspace ? host.refreshWorkspace() : refresh(page)));
  lifetime.whenVisible((signal) => {
    page.viewSignal = signal;
    // The same mounted result can display its review again, with a fresh identity for this visible period.
    const review = currentReview();
    if (review) page.resultSelection = { ...review, signal };
    if (needsFirstRead) { needsFirstRead = false; void refresh(page); }
    return () => {
      page.generation++; page.resultsTicket++;
      if (!lifetime.alive || !currentReview()) clearResultSelection(page);
      reading(page, false);
    };
  });
  lifetime.own(host.onRefresh(async event => {
    const { target } = event;
    if (event.signal.aborted || target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:changes")) return;
    const beforeFirstRead = needsFirstRead;
    await waitForPanel(page, event.signal);
    if (event.signal.aborted || !lifetime.visible || !page.viewSignal || page.viewSignal.aborted || beforeFirstRead && !needsFirstRead) return;
    const signal = AbortSignal.any([event.signal, page.viewSignal]);
    await waitForInteraction(page, signal);
    if (signal.aborted) return;
    const subjects = target?.subjects;
    const workspace = page.folder || page.workspace;
    if (!workspace || !subjects?.length || subjects.some(subject => {
      if (subject.kind === "git-directory-settings") return !page.folder || subject.id === workspace;
      if (subject.kind === "workspace") return subject.id === workspace;
      return subject.kind !== "git-selection" && subject.kind !== "git-result";
    })) {
      await refresh(page, signal);
      return;
    }
    if (subjects.some(subject => subject.kind === "git-selection" && subject.id === workspace)) {
      const epoch = page.generation;
      const state = await request<{ workspace: { workspace_id: string }; selected: Selected | null }>(page, inFolder("/state?part=selection", workspace), "GET", undefined, signal);
      if (!active(page, epoch, signal) || workspace !== page.workspace || state.workspace.workspace_id !== workspace) return;
      page.selected = state.selected;
      page.reopen.hidden = !page.selected;
    }
    const saved = subjects.filter(subject => subject.kind === "git-result").map(subject => subject.id);
    if (saved.length && page.resultSelection?.kind === "history") await reloadSavedResults(page, saved, signal);
  }));
  return {
    refresh: () => refresh(page),
    browse(id) { if (id === page.folder && id === page.workspace) return; clearResultSelection(page); resetEditors(page); page.folder = id; void refresh(page); },
    offerCommitDraft: (workspace, message) => offerCommitDraft(page, workspace, message),
    afterDecision: (outcome) => afterDecision(page, outcome),
    show(face) {
      page.directory.hidden = face !== "files";
      if (face !== "files") clearResultSelection(page);
    },
  };
}
