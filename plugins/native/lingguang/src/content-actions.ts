import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { LingguangSparkSummary } from "./contract.js";
import { bindWorkflowContentHandlers, defineWorkflowContentActions, ActionError, type ActionDefinition, type ActionExecutionContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { lingguangActions } from "./actions.js";

const content = defineWorkflowContentActions({ id: "lingguang", title: "灵光", icon: "idea", create: true, subject_kind: "lingguang_spark",
  read_permissions: ["lingguang:read"], write_permissions: ["lingguang:write"] });

// The delegated spark creation announces the one committed write.
export const lingguangContentActions = { ...content,
  create: { ...content.create!, action: { ...content.create!.action, invalidates: [] } },
  receive: { ...content.receive, action: { ...content.receive.action, invalidates: [] } },
};

/** The content protocol translates to the same business actions as HTTP and MCP. */
export function createLingguangContentHandlers(actions: BoundActionClient) {
  const invoke = async <I, O>(definition: ActionDefinition<I, O>, input: I, caller: ActionExecutionContext): Promise<O> => {
    const authority = caller.retainAuthority?.([definition]);
    if (!authority) throw new ActionError("actions.unredeemed", "Lingguang cannot verify authority for the content handoff", { text_key: "common.error.unavailable" });
    await authority();
    return actions.invoke(definition, input, { ...caller,
      beforeEffect: async () => { await caller.beforeEffect(); await authority(); },
      assert_authority_current: () => { caller.assert_authority_current?.(); authority.assertCurrent(); },
    });
  };
  const ref = (spark: { id: string; title: string }) => ({ subject: { kind: "lingguang_spark", id: spark.id }, title: spark.title || t.text("lingguang.untitled") });
  return bindWorkflowContentHandlers(lingguangContentActions, {
    // Read every kept spark through the business action, then page in the workflow station's own order and position.
    list: async (request, caller) => {
      const items = [];
      let cursor: string | null = null;
      do {
        const page: Page<LingguangSparkSummary> = await invoke(lingguangActions.list, { cursor }, caller);
        for (const spark of page.items) items.push({ item_id: spark.id, title: spark.title || t.text("lingguang.untitled"), caption: t.text("lingguang.directory.name"), at: spark.updated_at });
        cursor = page.next_cursor;
      } while (cursor !== null);
      return workflowStartPage(items, request, 100, caller);
    },
    read: async ({ item_id }, caller) => {
      const { spark } = await invoke(lingguangActions.get, { id: item_id }, caller);
      return { title: spark.title || t.text("lingguang.untitled"), body: spark.body, source: t.text("lingguang.directory.name") };
    },
    create: async ({ title, request_id }, caller) => ref((await invoke(lingguangActions.create, { title, body: "", ...(request_id ? { request_id } : {}) }, caller)).spark),
    // One delivery is one spark: a retried handoff returns the spark it created the first time.
    receive: async ({ title, body, request_id }, caller) => ref((await invoke(lingguangActions.create, { title, body, request_id }, caller)).spark),
  });
}
