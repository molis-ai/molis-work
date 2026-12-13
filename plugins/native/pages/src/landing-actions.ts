import { callerProject, objectSchema as object, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, type InferActionInput, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type ItemAttachPosition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PagesRecord } from "./contract.js";
import { id, landingInput, quoteInput, type PagesLanding } from "./action-schema.js";
import { documentEnd, landPagesText } from "./landing.js";
import type { PagesStores } from "./store.js";

/**
 * 「放进左边」 for Pages (specs/context-program §14, §21.8 step 4): three writes into the document open on the left, at
 * the landing it reported. Each is its own action with its own `attach`, one handler between them; each is taken back by
 * `pages.revert`, the same as an agent's `update`. The person sees the preview at the landing and confirms first.
 */
type LandingOutput = { document: PagesRecord; change_id?: string };

const define = <O>() => <const S extends ActionSchema>(document: ActionSchema, mode: PagesLanding["mode"], input: S, verb: string, verbKey: string, describe: string, positions: readonly ItemAttachPosition[]) =>
  createActionDefinition<InferActionInput<S>, O>(`pages.landing.${mode}`, "local_write", { title: verb, description: describe,
    audiences: ["user", "workflow", "agent", "mcp"], permissions: ["pages:write"], subject_kinds: ["pages_document"],
    input_schema: input, output_schema: object({ document, change_id: id }, ["document"]),
    invalidates: [], result_subject: { id: "document.id", revision: "document.version" },
    attach: { attach_id: mode, item_kind: "pages_document", positions, title: "文档", verb, verb_text: { key: verbKey }, describe, material_field: "text" },
    undo: { capability_id: "pages.revert", input: { change_id: "change_id" } } });

/** `document` is the schema of a Pages document, the same one every Pages action returns. */
export const definePagesLandingActions = (document: ActionSchema) => ({
  insert: define<LandingOutput>()(document, "insert", landingInput, "插入到光标处", "pages.attach.insert.verb", "Insert the text as written at the cursor in the open document or at the end if there is no cursor. Preserve existing text.", ["cursor", "end"]),
  replace: define<LandingOutput>()(document, "replace", landingInput, "替换选中的文字", "pages.attach.replace.verb", "Replace the selected passage in the open document with this text.", ["selection"]),
  quote: define<LandingOutput>()(document, "quote", quoteInput, "作为引用插入", "pages.attach.quote.verb", "Insert a quote block at the cursor or at the end of the open document, with attribution below it. Use for someone else's exact words.", ["cursor", "end"]),
});

export function createPagesLandingHandlers(actions: ReturnType<typeof definePagesLandingActions>, stores: PagesStores): ActionHandlerBinding[] {
  const land = async (input: PagesLanding, caller: ActionExecutionContext) => {
    callerProject(caller);
    // Cancelled or no longer allowed: nothing is written. The read, the check and the write are one step.
    return stores.write(caller, store => {
      const before = store.get(input.id);
      // The document changed after the landing was read: its positions no longer point where the person chose, and the
      // newer text is someone's work. Land at the end instead (a replace becomes an insert), so both are kept.
      let landing = input;
      if (before.version !== input.expected_version) {
        const end = documentEnd(before.body);
        landing = { ...input, anchor: end, head: end, ...(input.mode === "replace" ? { mode: "insert" as const } : {}) };
      }
      const body = landPagesText(before.body, landing) as PagesRecord["body"];
      const document = store.update(input.id, { body });
      return before.version === document.version ? { document } : { document, change_id: store.keepChange(before, document) };
    });
  };
  return [
    bindActionHandler(actions.insert, (input, caller) => land({ ...input, mode: "insert" }, caller)),
    bindActionHandler(actions.replace, (input, caller) => land({ ...input, mode: "replace" }, caller)),
    bindActionHandler(actions.quote, (input, caller) => land({ ...input, mode: "quote" }, caller)),
  ];
}
