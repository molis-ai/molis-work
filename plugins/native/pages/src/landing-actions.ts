import { objectSchema as object, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type ItemAttachPosition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PagesRecord } from "./contract.js";
import { documentEnd, landPagesText, type PagesLandingMode, type PagesLandingWrite } from "./landing.js";
import type { PagesStores } from "./store.js";

/**
 * 「放进左边」 for Pages (specs/context-program §14, §21.8 step 4): three writes into the document open on the left, at
 * the landing it reported. Each is its own action with its own `attach`, one handler between them; each is taken back by
 * `pages.revert`, the same as an agent's `update`. The person sees the preview at the landing and confirms first.
 */
const id = { type: "string", minLength: 1, pattern: "\\S" };
const position = { type: "integer", minimum: 0 };
const input = { id, expected_version: { type: "integer", minimum: 1, description: "落点所属的文档版本；文档在此之后被改过时，文字改放到文末，不覆盖别人的改动" }, anchor: position, head: position,
  text: { type: "string", minLength: 1, description: "要放进文档的纯文字，一行一段" } };
const source = object({ title: { type: "string", minLength: 1 }, url: { type: "string", maxLength: 2000 } }, ["title"]);

type LandingInput = Omit<PagesLandingWrite, "mode"> & { id: string; expected_version: number };
type LandingOutput = { document: PagesRecord; change_id?: string };

function define(document: ActionSchema, mode: PagesLandingMode, verb: string, verbKey: string, describe: string, positions: readonly ItemAttachPosition[]): ActionDefinition<LandingInput, LandingOutput> {
  return createActionDefinition<LandingInput, LandingOutput>(`pages.landing.${mode}`, "local_write", { title: verb, description: describe,
    audiences: ["user", "workflow", "agent", "mcp"], permissions: ["pages:write"], subject_kinds: ["pages_document"],
    input_schema: object(mode === "quote" ? { ...input, source } : input), output_schema: object({ document, change_id: id }, ["document"]),
    invalidates: [], result_subject: { id: "document.id", revision: "document.version" },
    attach: { attach_id: mode, item_kind: "pages_document", positions, title: "文档", verb, verb_text: { key: verbKey }, describe, material_field: "text" },
    undo: { capability_id: "pages.revert", input: { change_id: "change_id" } } });
}

/** `document` is the schema of a Pages document, the same one every Pages action returns. */
export const definePagesLandingActions = (document: ActionSchema) => ({
  insert: define(document, "insert", "插入到光标处", "pages.attach.insert.verb", "把文字原样插入到打开的文档里光标所在处，没有光标就放在文末；不改动已有的文字", ["cursor", "end"]),
  replace: define(document, "replace", "替换选中的文字", "pages.attach.replace.verb", "用这段文字替换打开的文档里选中的那段文字", ["selection"]),
  quote: define(document, "quote", "作为引用插入", "pages.attach.quote.verb", "把文字作为引用块插入到打开的文档里光标处或文末，下方写明出处；适合别人的原话", ["cursor", "end"]),
});

export function createPagesLandingHandlers(actions: ReturnType<typeof definePagesLandingActions>, stores: PagesStores): ActionHandlerBinding[] {
  return Object.entries(actions).map(([mode, definition]) => ({
    capability_id: definition.capability_id, 
    handle: async (caller: ActionExecutionContext, value: unknown) => {
      const { id: pageId, expected_version, ...write } = value as LandingInput;
      if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目");
      // Cancelled or no longer allowed: nothing is written. The read, the check and the write are one step.
      return stores.write(caller, store => {
        const before = store.get(pageId);
        // The document changed after the landing was read: its positions no longer point where the person chose, and the
        // newer text is someone's work. Land at the end instead (a replace becomes an insert), so both are kept.
        const moved = before.version !== expected_version;
        const end = moved ? documentEnd(before.body) : 0;
        const landing = moved ? { ...write, anchor: end, head: end, mode: (mode === "replace" ? "insert" : mode) as PagesLandingMode } : { ...write, mode: mode as PagesLandingMode };
        const body = landPagesText(before.body, landing) as PagesRecord["body"];
        const document = store.update(pageId, { body });
        return before.version === document.version ? { document } : { document, change_id: store.keepChange(before, document) };
      });
    },
  }));
}
