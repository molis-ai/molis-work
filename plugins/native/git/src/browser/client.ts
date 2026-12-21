import { clearResultSelection, openKey, renewSelection } from "./result-selection.js";
import { readChangeId } from "../changes.js";
import { installBranches } from "./branches.js";
import { installConflicts } from "./conflicts.js";
import { installFormDrafts } from "./form-drafts.js";
import { installDiff } from "./diff.js";
import { installHistory } from "./history.js";
import { installList, openDirectoryItem, refresh } from "./list.js";
import { type GitPage, reading } from "./page.js";
import { installPager } from "./pager.js";
import { installPullRequest } from "./pull-request.js";
import { installSource, refreshPrepared } from "./source.js";

/** Reads through the plugin's declared routes; no Git process or approval lives in the browser. */
export function gitClient(page: GitPage): void {
  const { host, lifetime, refreshButton } = page;
  installHistory(page);
  installDiff(page);
  installConflicts(page);
  installFormDrafts(page);
  installSource(page);
  installBranches(page);
  installPullRequest(page);
  installPager(page);
  installList(page);
  lifetime.listen(host.root, "molis-work:select-item", event => {
    const id = (event as CustomEvent<{ itemId?: string | null }>).detail?.itemId;
    page.directoryItem = id ? readChangeId(id) : undefined;
    if (!page.directoryItem) return;
    event.preventDefault();
    // A tab that followed the page to this file names it back: it is open already.
    if (id === openKey(page)) page.directoryItem = undefined; else openDirectoryItem(page);
  });
  lifetime.listen(refreshButton, "click", () => void refresh(page));
  let pending = false;
  // A change notice waits for whatever is under way: what one of those is about to show is never replaced by a list read before it.
  const apply = () => {
    if (!pending || !lifetime.visible || page.working) return;
    pending = false;
    if (!page.initialRead && page.lastPrepared) return refreshPrepared(page);
    page.initialRead = false;
    return refresh(page);
  };
  page.whenIdle = () => { void apply(); };
  const changed = () => { pending = true; return apply(); };
  lifetime.whenVisible((signal) => {
    page.viewSignal = signal;
    renewSelection(page, signal);
    page.initialRead = true;
    void changed();
    return () => {
      page.directoryItem = undefined;
      page.generation++;
      if (!lifetime.alive) clearResultSelection(page);
      reading(page, false);
    };
  });
  lifetime.signal.addEventListener("abort", host.onRefresh(changed), { once: true });
}
