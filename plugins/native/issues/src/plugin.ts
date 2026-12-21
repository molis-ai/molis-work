import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginRouteBinder, readPluginContext } from "@molis-ai/molis-work-plugin-sdk";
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
      const { actions, model } = context.services;
      // Where the person was is a note on the Issue: one that cannot be read now never costs them the Issue.
      const currentPage = async () => (actions && await readPluginContext(actions, "page").catch(() => null)) ?? null;
      const routes = createPluginRouteBinder(context);
      const bodyRoute = <I, O>(def: ActionDefinition<I, O>) => routes.route(def as ActionDefinition, (_request, fields) => fields as I);
      return {
        actions: issueActionHandlers(store, currentPage, model),
        views: [issuesUiContribution],
        routes: [
          bodyRoute(issuesActions.prepare),
          bodyRoute(issuesActions.cancel),
          bodyRoute(issuesActions.nameDraft),
          bodyRoute(issuesActions.suggestName),
          bodyRoute(issuesActions.capture),
          bodyRoute(issuesActions.discard),
          routes.route(issuesActions.list as ActionDefinition, request => ({
            ...(request.query.type ? { type: request.query.type as IssueList["type"] } : {}),
            ...(request.query.id !== undefined ? { id: request.query.id } : {}),
            ...routes.page(request),
          })),
          routes.route(issuesActions.read as ActionDefinition, request => ({ id: request.query.id ?? "" })),
          bodyRoute(issuesActions.create),
          bodyRoute(issuesActions.update),
          bodyRoute(issuesActions.delete),
        ],
      };
    },
  };
}
