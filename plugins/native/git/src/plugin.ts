import { setTimeout } from "node:timers/promises";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  HOST_REVIEW_SETTLED_EVENT,
  HOST_WORKSPACE_CHANGED_EVENT,
  type HostReviewSettledPayload,
  type PluginContribution,
  type PluginDefinition,
  type PluginExecutionControl,
  type PluginEventDeliveryContext,
  type PluginRouteBinding,
  type PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { chunkedJsonRoute, createPluginRouteBinder, routePageQuery } from "@molis-ai/molis-work-plugin-sdk";
import { gitActions, isRemoteGitOperationAction } from "./action-definitions.js";
import { GIT_OPERATION_UPDATED_EVENT, type GitOperationUpdate, gitEventTypes } from "./events.js";
import { GIT_NOTES_JOB, GIT_PUSHES_JOB, gitManifest, gitUiContribution } from "./manifest.js";
import { gitActionHandlers } from "./actions.js";
import { FIX_ENTRY } from "./pull-fixes.js";
import { hearAgain, listening } from "./pull-notes.js";
import { gitPushNotices } from "./push-notices.js";
import { gitPlatform } from "./vcs.js";

/** The folder a page read names (page state), or none for the project's output. */
const named = (request: { query?: Record<string, string | undefined> }) =>
  request.query?.workspace_id ? { workspace_id: request.query.workspace_id } : {};

/** A whole number the page names in its address. Anything else is left for the action's own input check to refuse. */
const numbered = (request: { query?: Record<string, string | undefined> }, field: string) => Number(request.query?.[field] || NaN);

/** A list read's cursor and page size, as the page sent them; the record filters (`review_id`, `operation_id`) come along. */
const paged = (request: { query?: Record<string, string | undefined> }, filter?: "review_id" | "operation_id") => {
  const value = filter && request.query?.[filter];
  return {
    ...named(request),
    ...routePageQuery(request.query),
    ...(filter && value !== undefined ? { [filter]: value } : {}),
  };
};

function gitRoutes(context: PluginStartContext): PluginRouteBinding[] {
  const { route } = createPluginRouteBinder(context);
  const prepareLocal = route(gitActions.prepareOperation, request => request.body);
  const prepareRemote = route(gitActions.prepareRemoteOperation, gitActions.prepareOperation.capability_id, request => request.body);
  return [
    route(gitActions.state, request => paged(request)),
    route(gitActions.results, request => paged(request, "review_id")),
    route(gitActions.selectDiff, request => request.body),
    route(gitActions.prepareIndex, request => request.body),
    route(gitActions.saveResult, request => request.body),
    // Source control: the repository's state, the operations asked for, and a new one.
    route(gitActions.summary, named),
    route(gitActions.commitsTake, request => request.body),
    route(gitActions.signingRead, named),
    route(gitActions.signingSet, request => request.body),
    route(gitActions.signingKnown, request => ({ public_key: String(request.query?.public_key ?? "") })),
    route(gitActions.withdrawOperation, request => request.body),
    // Pull requests on GitHub, read through the GitHub plugin with the account the person chose for Git.
    route(gitActions.pullsList, named),
    route(gitActions.pullsRead, request => ({ ...named(request), number: numbered(request, "number") })),
    route(gitActions.pullsDiscussion, request => ({ ...named(request), number: numbered(request, "number") })),
    route(gitActions.pullsHandle, request => request.body),
    route(gitActions.pullsFile, request => ({ ...named(request), number: numbered(request, "number"), path: String(request.query?.path ?? ""), position: numbered(request, "position") })),
    route(gitActions.pullsCheck, request => ({ ...named(request), id: String(request.query?.id ?? "") })),
    chunkedJsonRoute(route(gitActions.pullsAsk, request => request.body)),
    route(gitActions.pullsSends, request => ({ ...named(request), ...(request.query?.number ? { number: numbered(request, "number") } : {}) })),
    route(gitActions.pullsCheckSend, request => request.body),
    route(gitActions.pullsFix, request => request.body),
    route(gitActions.pullsFixes, request => ({ ...named(request), number: numbered(request, "number") })),
    route(gitActions.pullsFixStop, request => request.body),
    route(gitActions.notesRead, () => ({})),
    route(gitActions.notesClose, () => ({})),
    route(gitActions.conflict, request => ({ path: String(request.query?.path ?? ""), ...named(request) })),
    route(gitActions.operations, request => paged(request, "operation_id")),
    chunkedJsonRoute({
      route_id: gitActions.prepareOperation.capability_id,
      handle: request => {
        const body = request.body as { operation?: { action?: unknown } } | null;
        return (isRemoteGitOperationAction(body?.operation?.action) ? prepareRemote : prepareLocal).handle(request);
      },
    }),
  ];
}

/**
 * Git as Plugin Runtime starts it.
 *
 * The Plugin never starts a process: it runs `git` only through the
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
      const readAgain = () => context.services?.ui.invalidate(), actions = context.services?.actions;
      const platform = gitPlatform(context), pushes = gitPushNotices(platform);
      // A delivery is no call of Git's own, and only a call can tell the person something or run git.
      const followPushes = async (delivery: PluginEventDeliveryContext, operation?: { kind: string; operation_id: string }) => {
        if (pushes.waiting(operation)) await context.services!.actions!.invoke(gitActions.pushesFollow, operation ? { operation } : {},
          { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect });
      };
      // A job kept here can run before the platform has registered what Git offers, and would find its own action missing.
      const offered = async (action: ActionReference, { signal }: PluginExecutionControl) => { for (let turns = 0; turns < 400 && !actions!.availability(action).available; turns++) await setTimeout(25, undefined, { signal }); };
      if (pushes.waiting()) context.services!.background?.keep(GIT_PUSHES_JOB, async control => { await offered(gitActions.pushesFollow, control); await actions!.invoke(gitActions.pushesFollow, {}, control); });
      // Git's times are let go while it is turned off, and a note may have come meanwhile: each start looks once, where that is turned on.
      context.services?.background?.keep(GIT_NOTES_JOB, async control => { if (!listening(context.services!.database!)) return; await offered(gitActions.notesWake, control); await actions!.invoke(gitActions.notesWake, { started: true }, control); });
      return {
        // Taken inside an action of Git's own, so that it is recorded and may reach the platform's services.
        onDue: async ({ entry_key }, delivery) => {
          const control: PluginExecutionControl = { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect };
          hearAgain(context.services!.database!, context.services!.due);
          if (entry_key === FIX_ENTRY || (await actions?.invoke(gitActions.notesCheck, {}, control))?.wake) await actions!.invoke(gitActions.notesWake, { started: false }, control);
          return {};
        },
        views: [gitUiContribution],
        routes: gitRoutes(context),
        actions: gitActionHandlers(context, platform, pushes),
        onUpstreamReady: (_inputs, delivery) => {
          delivery.beforeEffect();
          readAgain();
        },
        onUpstreamUnavailable: () => {
          readAgain();
        },
        onEvent: async (event, delivery) => {
          // A Run stopped or waits to be checked; a person-approved operation ran in the workspace, whoever asked
          // (`host.workspace.changed@1`, BL-379); or one Git asked for has run (`host.review.settled@1`, sent only to this
          // installation, S-54). Either way the working tree on screen may no longer be the one on disk.
          delivery.beforeEffect();
          if (event.event_type_id === HOST_REVIEW_SETTLED_EVENT) {
            const { workspace_id, operation_id, outcome, kind } = event.payload as HostReviewSettledPayload;
            // Files reads again on Git's own event, as before; publication checks this activation first.
            const update: GitOperationUpdate = { workspace_id, operation_id, outcome };
            context.services?.events?.publish({ event_type_id: GIT_OPERATION_UPDATED_EVENT, type_version: 1, payload: update });
            readAgain();
            return followPushes(delivery, { kind, operation_id });
          }
          readAgain();
          if (event.event_type_id === HOST_WORKSPACE_CHANGED_EVENT) await followPushes(delivery);
        },
      };
    },
    async stop(context: PluginStartContext): Promise<void> {
      await ports.onStop?.(context);
    },
  };
}
