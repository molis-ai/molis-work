import { gitClient } from "./client.js";
import { gitRequests } from "./request.js";
import type { GitBrowser, GitFactoryHost, GitHost } from "./types.js";
import { renderGitStage } from "./workbench.js";
import { mountDirectory } from "./directory.js";

/** The ports Git needs on its own isolated `srcdoc` page. */
function ports(host: GitFactoryHost, openResult: () => void, closeResult: () => void, browser: () => GitBrowser | null): GitHost {
  return { ...host, ...gitRequests(host), openResult, closeResult,
    showReviews: (element, refs, sessionId, workspaceId, _query, control) => host.reviews.show(element, { runIds: refs.map(ref => ref.run_id), sessionId, workspaceId },
      { signal: control.signal, onDecision: state => browser()?.afterDecision?.({ workspaceId, sessionId, state }) }) };
}

/** Git on its own page: the root keeps whether a result is open, and a link to another plugin opens that plugin. */
function onOwnPage(host: GitFactoryHost, root: HTMLElement): GitBrowser | null {
  const lifetime = host.mountPluginClient(root);
  if (!lifetime) return null;
  renderGitStage(host);
  lifetime.listen(root, "click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-companion-open]");
    if (button) host.openPlugin?.(button.dataset.companionOpen ?? "");
  });
  const browser: GitBrowser | null = gitClient({ ...ports(host, () => { root.dataset.companionDetail = "true"; }, () => { root.dataset.companionDetail = "false"; }, () => browser), root });
  return browser;
}

/** Mounts Git on its own isolated `srcdoc` page (`C-10`). */
export function mountGit(host: GitFactoryHost): GitBrowser | null {
  const root = host.root;
  if (!(root instanceof HTMLElement)) return null;
  if (host.mount?.target_slot_id === "workbench.directory") { mountDirectory(host); return null; }
  return onOwnPage(host, root);
}
