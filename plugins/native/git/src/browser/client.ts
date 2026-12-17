import { clearResultSelection } from "./result-selection.js";
import { readChangeId } from "../changes.js";
import { installFormDrafts, resetEditors } from "./form-drafts.js";
import { installDiff } from "./diff.js";
import { moreChanges, openDirectoryItem, refresh } from "./list.js";
import { createPage, reading } from "./page.js";
import { installResults } from "./results.js";
import { afterDecision, installSource, refreshPrepared } from "./source.js";
import type { GitBrowser, GitHost } from "./types.js";

const uiText = globalThis.t;

/** Reads through the plugin's declared routes; no Git process or approval lives in the browser. */
export function gitClient(host: GitHost): GitBrowser | null {
  const page = createPage(host);
  if (!page) return null;
  const { lifetime, refreshButton, notice, result, list } = page;
  const currentReview = () => {
    const selection = page.resultSelection;
    if (selection?.kind === "review" || (selection?.kind === "diff" && selection.preparation.phase === "review")) return selection;
  };
  installResults(page);
  installDiff(page);
  installFormDrafts(page);
  installSource(page);
  lifetime.listen(host.root, "molis-work:select-item", event => {
    const id = (event as CustomEvent<{ itemId?: string | null }>).detail?.itemId;
    page.directoryItem = id ? readChangeId(id) : undefined;
    if (!page.directoryItem) return;
    event.preventDefault();
    openDirectoryItem(page);
  });
  lifetime.listen(page.changesMore, "click", () => void moreChanges(page));
  lifetime.listen(refreshButton, "click", () => void (host.refreshWorkspace ? host.refreshWorkspace() : refresh(page)));
  let pending = false;
  const apply = () => {
    if (!pending || !lifetime.visible || page.busy || page.resultSelection?.kind === "diff" && page.resultSelection.preparation.phase === "waiting"
      || result.getAttribute("aria-busy") === "true" || refreshButton.disabled && !page.initialRead) return;
    pending = false;
    if (!page.initialRead && page.lastPrepared) return refreshPrepared(page);
    page.initialRead = false;
    return refresh(page);
  };
  const changed = () => { pending = true; return apply(); };
  lifetime.whenVisible((signal) => {
    page.viewSignal = signal;
    // The same mounted result can display its review again, with a fresh identity for this visible period.
    const review = currentReview();
    if (review) page.resultSelection = { ...review, signal };
    page.initialRead = true;
    reading(page, true);
    notice.textContent = uiText.text("git.list.reading-workspace");
    const observer = new MutationObserver(() => { void apply(); });
    const options = { subtree: true, attributes: true, attributeFilter: ["disabled", "aria-busy", "hidden"] };
    observer.observe(page.directory, options); observer.observe(result, options);
    void changed();
    return () => {
      observer.disconnect();
      page.directoryItem = undefined;
      page.generation++; page.resultsTicket++;
      if (!lifetime.alive || !currentReview()) clearResultSelection(page);
      reading(page, false);
      list.setAttribute("aria-busy", "false");
    };
  });
  const stopRefresh = host.onRefresh?.(changed);
  if (stopRefresh) lifetime.signal.addEventListener("abort", stopRefresh, { once: true });
  return {
    refresh: () => refresh(page),
    browse(id) { if (id === page.folder && id === page.workspace) return; clearResultSelection(page); resetEditors(page); page.folder = id; void refresh(page); },
    afterDecision: (outcome) => afterDecision(page, outcome),
    show(face) {
      page.directory.hidden = face !== "files";
      if (face !== "files") clearResultSelection(page);
    },
  };
}
