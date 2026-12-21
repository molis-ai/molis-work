import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { issueActionHandlers, issuesActions } from "./actions.js";
import { issuesManifest, issuesSkills } from "./manifest.js";
import { promptBodies } from "./native-markdown.js";
import { IssueStore, createIssueSyncContent, issuesCollection, type IssueList } from "./store.js";
import { issuesUiContribution } from "./ui.js";

export function createIssuesPlugin(): PluginDefinition {
  return {
    manifest: issuesManifest,
    syncProjection: (_id, scope) => ({ records: issuesCollection(scope.projectId), content: createIssueSyncContent(scope) }),
    prompt_bodies: promptBodies,
    methods: issuesSkills,
    async start(context) {
      if (!context.actor_id || !context.services?.database) {
        throw new ActionError("actions.unredeemed", "Issue needs the plugin database service of its partition", { text_key: "common.error.unavailable" });
      }
      const store = new IssueStore(context.services.database, context.actor_id);
      const bodyRoute = <I, O>(def: ActionDefinition<I, O>) => bindPluginActionRoute(context, def, request => request.body as I);
      return {
        actions: issueActionHandlers(store, context.services.model),
        views: [issuesUiContribution],
        routes: [
          bodyRoute(issuesActions.prepare),
          bodyRoute(issuesActions.cancel),
          bodyRoute(issuesActions.nameDraft),
          bodyRoute(issuesActions.suggestName),
          bodyRoute(issuesActions.capture),
          bodyRoute(issuesActions.discard),
          bindPluginActionRoute(context, issuesActions.list, request => ({
            ...(request.query.type ? { type: request.query.type as IssueList["type"] } : {}),
            ...(request.query.id !== undefined ? { id: request.query.id } : {}),
            ...(request.query.page_size !== undefined ? { page_size: Number(request.query.page_size) } : {}),
            ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
          })),
          bindPluginActionRoute(context, issuesActions.read, request => ({ id: request.query.id ?? "" })),
          bodyRoute(issuesActions.create),
          bodyRoute(issuesActions.update),
          bodyRoute(issuesActions.delete),
        ],
      };
    },
  };
}
