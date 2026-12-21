import { gitClient } from "./client.js";
import { gitRequests } from "./request.js";
import type { GitFactoryHost } from "./types.js";
import { createPage, type GitPage } from "./page.js";
import { afterDecision } from "./source.js";
import { renderGitStage } from "./workbench.js";

/** Mount one contribution for this frame. The main view owns the draft and the pinned result. */
export function mountGit(host: GitFactoryHost): void | null {
  const { root } = host;
  if (!(root instanceof HTMLElement)) return null;
  const scope = host.mountPluginClient(root);
  if (!scope) return null;
  renderGitStage(host);
  const page: GitPage = createPage({
    ...host,
    ...gitRequests(host),
    showReviews: (element, workspaceId, signal) => host.reviews.show(element, { runIds: [], workspaceId, limit: 1 },
      { signal, onDecision: () => afterDecision(page, workspaceId) }),
  }, scope);
  gitClient(page);
}
