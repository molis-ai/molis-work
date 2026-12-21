import {
  HOST_REVIEW_SETTLED_EVENT,
  type HostReviewSettledPayload,
  type PluginContribution,
  type PluginDefinition,
  type PluginRouteBinding,
  type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPluginActionRoute, chunkedJsonRoute } from "@molis-ai/molis-work-plugin-sdk";
import { gitActions } from "./action-definitions.js";
import { GIT_OPERATION_UPDATED_EVENT, type GitOperationUpdate, gitEventTypes } from "./events.js";
import { gitManifest, gitUiContribution } from "./manifest.js";
import { gitActionHandlers } from "./actions.js";

/** The folder a page read names (page state), or none for the project's output. */
const named = (request: { query?: Record<string, string | undefined> }) =>
  request.query?.workspace_id ? { workspace_id: request.query.workspace_id } : {};

/** A list read's cursor and page size, as the page sent them; the record filters (`review_id`, `operation_id`) come along. */
const paged = (request: { query?: Record<string, string | undefined> }, filter?: "review_id" | "operation_id") => {
  const query = request.query ?? {}, value = filter && query[filter];
  return {
    ...named(request),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.page_size !== undefined ? { page_size: Number(query.page_size) } : {}),
    ...(filter && value !== undefined ? { [filter]: value } : {}),
  };
};

function gitRoutes(context: PluginStartContext): PluginRouteBinding[] {
  return [
    bindPluginActionRoute(context, gitActions.state, request => paged(request)),
    bindPluginActionRoute(context, gitActions.results, request => paged(request, "review_id")),
    bindPluginActionRoute(context, gitActions.selectDiff, request => request.body),
    bindPluginActionRoute(context, gitActions.prepareIndex, request => request.body),
    bindPluginActionRoute(context, gitActions.saveResult, request => request.body),
    // Source control: the repository's state, whether a PR can be opened, the operations asked for, and a new one.
    bindPluginActionRoute(context, gitActions.summary, named),
    bindPluginActionRoute(context, gitActions.prSupport, named),
    bindPluginActionRoute(context, gitActions.conflict, request => ({ path: String(request.query?.path ?? ""), ...named(request) })),
    bindPluginActionRoute(context, gitActions.operations, request => paged(request, "operation_id")),
    chunkedJsonRoute(bindPluginActionRoute(context, gitActions.prepareOperation, request => request.body)),
  ];
}

/**
 * Git as Plugin Runtime starts it.
 *
 * The Plugin never starts a process: it runs `git` and `gh` only through the
 * platform's restricted executor (`services.vcs`), and writes only inside the
 * execution of a review a person approved (`services.reviews`). That is what
 * keeps a surface that merely *shows* a change set from being a place where
 * work can be committed.
 */
export interface GitPluginPorts {
  onStop?(context: PluginStartContext): void | Promise<void>;
}

export function createGitPlugin(ports: GitPluginPorts = {}): PluginDefinition {
  return {
    manifest: gitManifest,
    event_types: gitEventTypes,
    async start(context: PluginStartContext): Promise<PluginContribution> {
      // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
      // Git's own pages read the working tree again (PG-061). Only from a delivery: Git keeps no timer or listener that could
      // call it once this activation has stopped (BL-411).
      const readAgain = () => context.services?.ui.invalidate();
      return {
        views: [gitUiContribution],
        routes: gitRoutes(context),
        actions: gitActionHandlers(context),
        onUpstreamReady: (_inputs, delivery) => {
          delivery.beforeEffect();
          readAgain();
        },
        onUpstreamUnavailable: () => {
          readAgain();
        },
        onEvent: (event, delivery) => {
          // A Run wrote, or invalidated what it had prepared; a person-approved operation ran in the workspace, whoever asked
          // (`host.workspace.changed@1`, BL-379); or one Git asked for has run (`host.review.settled@1`, sent only to this
          // installation, S-54). Either way the working tree on screen may no longer be the one on disk.
          delivery.beforeEffect();
          if (event.event_type_id === HOST_REVIEW_SETTLED_EVENT) {
            const { workspace_id, operation_id, outcome } = event.payload as HostReviewSettledPayload;
            // Files reads again on Git's own event, as before; publication checks this activation first.
            const update: GitOperationUpdate = { workspace_id, operation_id, outcome };
            context.services?.events?.publish({ event_type_id: GIT_OPERATION_UPDATED_EVENT, type_version: 1, payload: update });
          }
          readAgain();
        },
      };
    },
    async stop(context: PluginStartContext): Promise<void> {
      await ports.onStop?.(context);
    },
  };
}
