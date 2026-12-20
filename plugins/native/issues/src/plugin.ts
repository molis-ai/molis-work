import { issuesCollection } from "./replication.js";
import { createIssueSyncContent } from "./sync-content.js";
import { bindPluginActionRoute, readPluginContext } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { issueActionHandlers, issuesActions } from "./actions.js";
import type { IssueCapture, IssueCreate, IssueDelete, IssueDiscard, IssueDraft, IssueList, IssueNamingInput, IssueUpdate } from "./action-schema.js";
import { issuesManifest } from "./manifest.js";
import { IssueStore } from "./store.js";
import { issuesUiContribution } from "./ui.js";
import { issuesSkills } from "./skills.js";
import { promptBodies } from "./native-markdown.js";

export function createIssuesPlugin(): PluginDefinition {
  return { manifest: issuesManifest,
    syncProjection: (_id, scope) => ({ records: issuesCollection(scope.projectId), content: createIssueSyncContent(scope) }),
    prompt_bodies: promptBodies, methods: issuesSkills, async start(context) {
    if (!context.actor_id || !context.services?.database) throw new Error("Issue needs the plugin database service of its partition");
    const store = new IssueStore(context.services.database, context.actor_id), { actions, model } = context.services;
    // Where the person was is a note on the Issue: one that cannot be read now never costs them the Issue.
    const currentPage = async () => (actions && await readPluginContext(actions, "page").catch(() => null)) ?? null;
    return { actions: issueActionHandlers(store, currentPage, model), views: [issuesUiContribution], routes: [
      bindPluginActionRoute(context, issuesActions.prepare, request => request.body as IssueDraft),
      bindPluginActionRoute(context, issuesActions.cancel, request => request.body as { draft_id: string }),
      bindPluginActionRoute(context, issuesActions.nameDraft, request => request.body as { draft_id: string }),
      bindPluginActionRoute(context, issuesActions.suggestName, request => request.body as IssueNamingInput),
      bindPluginActionRoute(context, issuesActions.capture, request => request.body as IssueCapture),
      bindPluginActionRoute(context, issuesActions.discard, request => request.body as IssueDiscard),
      bindPluginActionRoute(context, issuesActions.list, request => ({
        ...(request.query.type ? { type: request.query.type as IssueList["type"] } : {}),
        ...(request.query.id !== undefined ? { id: request.query.id } : {}),
        ...(request.query.page_size !== undefined ? { page_size: Number(request.query.page_size) } : {}),
        ...(request.query.cursor !== undefined ? { cursor: request.query.cursor } : {}),
      })),
      bindPluginActionRoute(context, issuesActions.read, request => ({ id: request.query.id ?? "" })),
      bindPluginActionRoute(context, issuesActions.create, request => request.body as IssueCreate),
      bindPluginActionRoute(context, issuesActions.update, request => request.body as IssueUpdate),
      bindPluginActionRoute(context, issuesActions.delete, request => request.body as IssueDelete),
    ] };
  } };
}
