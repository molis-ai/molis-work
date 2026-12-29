import { readBranchId, readChangeId, readFolderId, readHandoverId, readPullId } from "../changes.js";
import { installConflicts, installDiff, openConflict, openDiff, stageFiles } from "./diff.js";
import { installFormDrafts } from "./form-drafts.js";
import { openHandover } from "./handover.js";
import { installHistory } from "./history.js";
import { home, installList, installPager, openDirectoryItem, paintPager, refresh, showFolder } from "./list.js";
import { clearResultSelection, createPage, gitRequests, inItem, openKey, reading, renewSelection, type GitPage } from "./page.js";
import { afterDecision, clearOutcome, installBranches, installSource, loadSource, openReview, paintFoot, paintSource, prepare, refreshPrepared, refusedElsewhere, remember, settleFocus } from "./source.js";
import type { GitFactoryHost } from "./types.js";
import { installPullRequest, openPullRequest, paintPullRequest } from "./pull-create.js";
import { installPulls, leavePull, readPulls, showPull, paintWaiting } from "./pulls.js";
import { installSigning } from "./signing.js";
import { renderGitStage } from "./workbench.js";

/** Wire cross-view callbacks once, mount all listeners, and bind visibility & refresh lifecycle. */
function gitClient(page: GitPage): void {
  const { host, lifetime, refreshButton } = page;
  page.hooks = {
    paintPager: () => paintPager(page),
    paintFoot: () => paintFoot(page),
    paintSource: () => paintSource(page),
    refresh: () => refresh(page),
    loadSource: epoch => loadSource(page, epoch),
    openDiff: (path, side, options) => openDiff(page, path, side, options),
    openConflict: (path, options) => openConflict(page, path, options),
    openPullRequest: source => openPullRequest(page, source),
    paintPullRequest: () => { paintPullRequest(page); paintWaiting(page); },
    openReview: (source, back) => openReview(page, source, back),
    refreshPrepared: only => refreshPrepared(page, only),
    stageFiles: (action, paths, item) => stageFiles(page, action, paths, item),
    prepare: (operation, title, source, revision) => prepare(page, operation, title, source, revision),
    clearOutcome: () => clearOutcome(page),
    refusedElsewhere: (title, error) => refusedElsewhere(page, title, error),
    remember: (prepared, workspace) => remember(page, prepared, workspace),
    settleFocus: () => settleFocus(page),
    readPulls: asked => void readPulls(page, asked),
  };
  installHistory(page);
  installDiff(page);
  installConflicts(page);
  installFormDrafts(page);
  installSource(page);
  installBranches(page);
  installPullRequest(page);
  installPager(page);
  installList(page);
  installPulls(page);
  installSigning(page);
  lifetime.listen(host.root, "molis-work:select-item", event => {
    const { itemId, intent } = (event as CustomEvent<{ itemId?: string | null; intent?: string }>).detail ?? {}, { id, folder } = itemId ? readFolderId(itemId) : {};
    const handing = id ? readHandoverId(id) : undefined;
    if (handing !== undefined) { event.preventDefault(); openHandover(page, handing, intent === "restore"); return; }
    const pull = id ? readPullId(id) : undefined, branch = id ? readBranchId(id) : undefined, there = branch !== undefined && page.folder === branch.workspace_id;
    showFolder(page, branch?.workspace_id ?? folder);
    // Where a push that did not go through leads: the list of that branch's folder, with the way to push at its foot.
    if (branch) {
      event.preventDefault();
      // The workbench says what its tab holds again at any press in the page: that closes nothing the person has just opened.
      if (intent === "restore" && there) return;
      page.directoryItem = undefined; page.reopen = null;
      leavePull(page);
      if (inItem(page)) home(page);
      host.recordSelected?.(id!, branch.branch);
      return;
    }
    if (pull !== undefined) { event.preventDefault(); page.directoryItem = undefined; page.reopen = null; if (inItem(page)) home(page); void showPull(page, pull); return; }
    page.directoryItem = id ? readChangeId(id) : undefined;
    if (!page.directoryItem) return;
    leavePull(page);
    event.preventDefault();
    if (id === openKey(page)) page.directoryItem = undefined; else openDirectoryItem(page);
  });
  lifetime.listen(refreshButton, "click", () => { void refresh(page); page.hooks.readPulls(true); });
  let pending = false;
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

/** Mount one contribution for this frame. The main view owns the draft and the pinned result. */
export function mountGit(host: GitFactoryHost): void | null {
  host.bindDirectoryPage?.({ capability_id: "git.directory.list", title: globalThis.t.text("git.directory.name") });
  const { root } = host;
  if (!(root instanceof HTMLElement)) return null;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  renderGitStage(host);
  const page: GitPage = createPage({
    ...host,
    ...gitRequests(host),
    showReviews: (element, workspaceId, signal, only) => host.reviews.show(element, { runIds: [], workspaceId, limit: only ? 0 : 1 },
      { signal, onDecision: () => afterDecision(page, workspaceId) }),
  }, scope);
  gitClient(page);
}
