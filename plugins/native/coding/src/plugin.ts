import { syncBindings } from "./sync-binding.js";
import { HOST_AGENT_CONTINUATION_READY_EVENT, type HostAgentContinuationReadyPayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginAppContribution,
  PluginDefinition,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";

import { codingEventTypes } from "./events.js";
import { createCodingPresentationHandlers } from "./presentation.js";
import { codingManifest } from "./manifest.js";
import { codingSkills } from "./skills.js";
import { codingPrompts } from "./roles.js";
import { codingSettingsContribution, codingUiView } from "./ui.js";
import { CodingSessionStore, toDirectoryEntries } from "./store.js";
import { codingSurface } from "./routes.js";
import { codingGoalTitles } from "./goal-titles.js";
import { codingArtifactPreviewHandler } from "./artifact-preview.js";
import { codingResultDocumentHandler } from "./results-document.js";
import { codingBackgroundTasksHandler } from "./home-background.js";
import { codingWorkEventsHandler } from "./work-events.js";
import { CODING_INSTRUCTIONS } from "./prompts.js";

/**
 * Coding as something Plugin Runtime starts, isolated, rather than something
 * the build wires in.
 *
 * `start` asks for the grants the Manifest declared instead of assuming them:
 * a Host that did not grant `artifact:write` fails activation here, loudly,
 * rather than at the first attempt to publish a change set.
 */

export interface CodingPluginPorts {
  /** Called on stop so the Plugin can release what it opened. */
  onStop?(context: PluginStartContext): void | Promise<void>;
}

export function createCodingPlugin(ports: CodingPluginPorts = {}): PluginDefinition {
  return {
    manifest: codingManifest,
    event_types: codingEventTypes,
    agent_prompts: codingPrompts,
    agent_skills: codingSkills,
    instructions: CODING_INSTRUCTIONS,
    async start(context: PluginStartContext): Promise<PluginAppContribution> {
      for (const permission of codingManifest.permissions) {
        context.requireGrant(permission.permission);
      }
      // The session tables are Coding's own library in this partition (`databases.partition`), lent as `services.database`.
      // Without it nothing here can keep a session, so the plugin does not start.
      const database = context.services?.database;
      if (!database) throw new Error("宿主没有提供插件库（services.database），Coding 无法保存会话，不能启动");
      // The directory draws at once and cannot wait for an action, so the titles it shows are the ones the routes last read from Goals
      // (goal-titles.ts); the routes and the directory share this one cache.
      // A session row changed, by a page's command or a background job (a round followed, a wake, an observation): open Coding pages,
      // the background-work overview and, when its time or state moved, search read that session again. After a stop or revocation
      // the service refuses, and nothing rereads (C-09).
      const sessionChanged = (id: string, indexed: boolean) => {
        try { context.services?.ui.invalidate({ topics: indexed ? ["self", "overview", "search"] : ["self", "overview"], subjects: [{ kind: "coding_session", id }] }); }
        catch { /* No page of a stopped installation reads again. */ }
      };
      const sessions = new CodingSessionStore(database, sessionChanged), goalTitles = codingGoalTitles(context);
      const surface = codingSurface(context, sessions, goalTitles);
      // No round survives the Home process: what the Home lists as under way from before this Home Host started was cut off
      // (home-background.ts). Stopping and starting Coding again is not a restart: it stops only this activation's background jobs
      // (the follower and the wake loop, PG-038, S-52), while the round itself stays in the Home-level agent host. The platform stamps
      // `host_started_at` from the Home Host instance (BL-540), so Coding never reads `process`.
      if (!context.host_started_at) throw new Error("宿主没有提供启动时刻（host_started_at），Coding 无法判断后台中断边界");
      const startedAt = context.host_started_at;
      return {
        kind: "app",
        // Only the running instance syncs: received saved histories are checked by the agent service it is lent, which the passive
        // path (`partitionSync`) does not have, so Coding offers none and a partition without it running waits for its next start.
        sync: syncBindings(context),
        // The page's session directory is read from this store at render, not by the Host from Coding's tables.
        views: [codingUiView(() => toDirectoryEntries(sessions.list(context.project_id ?? ""), goalTitles.known)), codingSettingsContribution],
        routes: surface.routes,
        actions: [...surface.actions, ...createCodingPresentationHandlers(context.project_id ?? "", sessions, context.actor_id), codingArtifactPreviewHandler, codingResultDocumentHandler(context), codingBackgroundTasksHandler(context, sessions, startedAt), codingWorkEventsHandler(context, sessions)],
        // A wait one of this installation's sessions was waiting on is over and it may go on: the Host tells only this
        // installation (`host.agent.continuation.ready@1`), and Coding starts the session's next round itself (wake-loop.ts).
        onEvent: (event, delivery) => {
          if (event.event_type_id !== HOST_AGENT_CONTINUATION_READY_EVENT) return;
          delivery.beforeEffect();
          surface.continuationReady(event.payload as HostAgentContinuationReadyPayload);
        },
      };
    },
    // The rounds' followers and the wake loop are the activation's jobs: the platform stops them before this runs (PG-038).
    async stop(context: PluginStartContext): Promise<void> {
      await ports.onStop?.(context);
    },
    async health(context: PluginStartContext): Promise<{ ok: boolean; message: string }> {
      // Honest about the one thing that decides whether a Run can start at all.
      const capabilities = context.services?.actions;
      return capabilities === undefined
        ? { ok: false, message: "宿主没有提供能力入口，起不了 Run" }
        : { ok: true, message: "就绪" };
    },
  };
}
