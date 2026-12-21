import { randomUUID } from "node:crypto";
import { ActionError, bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { PROMPT_HASH_PATTERN, promptErrors, type PromptOverridesFile, type PromptView } from "@molis-ai/molis-work-contracts/services/prompts";
import { compareChange, type DiffView } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPromptEditBody, type PromptEditor, type PromptRegister } from "@molis-ai/molis-work-service-prompts";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { promptEditor } from "./instructions.js";

// The person's prompt edits taken out and brought back (specs/capability-pack/contract-design.md §4.9): a file of their own data, never a
// package. Bringing it back is a preview, then a confirmation of the rows they pick; each row is saved the way the 「提示词」 page saves.

/** `default_changed`: written against another default than this Home ships. It can be brought back all the same, and then shows as “default updated”. */
type Status = "applicable" | "default_changed" | "prompt_missing" | "same";
interface PreviewRow { row_id: string; owner_id: string; prompt_id: string; title: string; status: Status; diff: DiffView }
interface HeldRow { key: string; body: string; base_hash: string; status: Status }
interface Held { actor_id: string; project_id: string | null; rows: Map<string, HeldRow> }
const FORMAT_VERSION = 1;
const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const file = { type: "object", required: ["format", "format_version", "exported_at", "overrides"], properties: {
  format: { const: "molis.prompt-overrides" }, format_version: { const: FORMAT_VERSION }, exported_at: { type: "string", maxLength: 64 },
  overrides: { type: "array", items: { type: "object", required: ["owner_id", "prompt_id", "title", "base_hash", "body"], properties: {
    owner_id: id, prompt_id: id, title: { type: "string" }, base_hash: { type: "string", pattern: PROMPT_HASH_PATTERN }, body: { type: "string", minLength: 1 } } } } } } as const;
const exportInput = { type: "object", properties: { keys: { type: "array", items: { type: "string", minLength: 1, maxLength: 420 } } } } as const;
const previewInput = { type: "object", required: ["file"], properties: { file } } as const;
const confirmInput = { type: "object", required: ["preview_id", "row_ids"], properties: { preview_id: id, row_ids: { type: "array", minItems: 1, items: id } } } as const;
const meta = { audiences: ["user"], subject_kinds: [], scope: "project", permissions: [] } as const;

export const promptOverrideActions = {
  export: { capability_id: "agent-definitions.prompt-overrides.export", operation: "query",
    action: { ...meta, kind: "query", effect: "read", title: "Export prompt overrides", title_text: { key: "workbench.prompt-overrides.export.title" },
      description: "Export the person's edited prompts as one file containing owner, prompt ID, default body hash, and edited body. Omit keys to export all overrides. User-only.",
      description_text: { key: "workbench.prompt-overrides.export.description" },
      input_schema: exportInput,
      output_schema: file } } as ActionDefinition<InferActionInput<typeof exportInput>, PromptOverridesFile>,
  preview: { capability_id: "agent-definitions.prompt-overrides.import.preview", operation: "query",
    action: { ...meta, kind: "query", effect: "read", title: "Preview prompt override import", title_text: { key: "workbench.prompt-overrides.import-preview.title" },
      description: "Compare each entry in a prompt override file with current prompts (applicable, default_changed, prompt_missing, or same) and return diffs without writing. Previews are single-use for the caller and project.",
      description_text: { key: "workbench.prompt-overrides.import-preview.description" },
      input_schema: previewInput,
      output_schema: { type: "object", required: ["preview_id", "rows"], properties: { preview_id: id, rows: { type: "array", items: {
        type: "object", required: ["row_id", "owner_id", "prompt_id", "title", "status", "diff"], properties: {
          row_id: id, owner_id: id, prompt_id: id, title: { type: "string" },
          status: { enum: ["applicable", "default_changed", "prompt_missing", "same"] }, diff: { type: "object" } } } } } } } } as ActionDefinition<InferActionInput<typeof previewInput>, { preview_id: string; rows: PreviewRow[] }>,
  confirm: { capability_id: "agent-definitions.prompt-overrides.import.confirm", operation: "command",
    action: { ...meta, kind: "operation", effect: "local_write", title: "Confirm prompt override import", title_text: { key: "workbench.prompt-overrides.import-confirm.title" },
      description: "Save selected applicable rows from a preview as the person's prompt overrides using the same path as the Prompts editor. Other rows are left untouched. Requires a direct user action.",
      description_text: { key: "workbench.prompt-overrides.import-confirm.description" },
      input_schema: confirmInput,
      output_schema: { type: "object", required: ["applied", "skipped"], properties: {
        applied: { type: "array", items: { type: "object", required: ["key", "revision"], properties: { key: { type: "string" }, revision: { type: "integer" } } } },
        skipped: { type: "array", items: { type: "object", required: ["row_id", "reason"], properties: { row_id: id, reason: id } } } } } } } as ActionDefinition<
    InferActionInput<typeof confirmInput>, { applied: Array<{ key: string; revision: number }>; skipped: Array<{ row_id: string; reason: string }> }>,
};

/**
 * The three actions over one register. Previews are held in memory for the person and project that made them, used once, with no clock:
 * a newer preview by the same person in the same project takes the place of the earlier one, so what is held never grows past one each.
 */
export function promptOverrideHandlers(prompts: () => PromptRegister, permissions: () => UnifiedPermissionService | undefined, now = () => Date.now()): ActionHandlerBinding[] {
  const held = new Map<string, Held>();
  const side = (key: string) => ({ workspace_id: "prompts", workspace_name: readWorkbenchText("workbench.prompt-overrides.workspace-name"), path: key, source_plugin_id: key.slice(0, key.indexOf("/")), content_version: 1 });
  const refuseInternal = (keys: readonly string[]) => {
    for (const key of keys) if (prompts().isInternal(key)) throw promptErrors.internal("Internal prompts cannot be imported", { key: "workbench.prompt-overrides.error.internal" }, { key });
  };
  /** Every picked prompt is one the caller may change, or none is brought back. */
  const refuseUneditable = (keys: readonly string[], by: PromptEditor) => {
    refuseInternal(keys);
    for (const key of keys) if (!by.mayEdit(key)) throw promptErrors.edit_not_allowed("Prompt edit permission denied", { key: "workbench.prompt-overrides.error.denied" }, { key });
  };
  const viewOf = (ownerId: string, promptId: string): PromptView | undefined =>
    prompts().has(ownerId, promptId) ? prompts().view(`${ownerId}/${promptId}`) : undefined;
  return [
    bindActionHandler(promptOverrideActions.export, input => {
      const wanted = input.keys && new Set(input.keys);
      return { format: "molis.prompt-overrides", format_version: FORMAT_VERSION, exported_at: new Date(now()).toISOString(),
        overrides: prompts().views().filter(view => view.user && (!wanted || wanted.has(view.key)))
          .map(view => ({ owner_id: view.owner_id, prompt_id: view.prompt_id, title: view.title, base_hash: view.user!.base_hash, body: view.body })) };
    }),
    bindActionHandler(promptOverrideActions.preview, (input, caller) => {
      const rows: PreviewRow[] = [], kept: Held["rows"] = new Map();
      refuseInternal(input.file.overrides.map(override => `${override.owner_id}/${override.prompt_id}`));
      for (const override of input.file.overrides) {
        if (!isPromptEditBody(override.body)) throw new ActionError("actions.input_invalid", "Empty prompt override", { text_key: "workbench.settings-prompts.prompt-cannot-be-empty-use-restore-default-go" });
        const key = `${override.owner_id}/${override.prompt_id}`, row_id = randomUUID(), view = viewOf(override.owner_id, override.prompt_id);
        const status: Status = !view ? "prompt_missing" : view.body === override.body ? "same" : view.default_hash !== override.base_hash ? "default_changed" : "applicable";
        rows.push({ row_id, owner_id: override.owner_id, prompt_id: override.prompt_id, title: view?.title ?? override.title, status,
          diff: compareChange(null, { before: side(key), after: side(key) }, { before: view?.body ?? "", after: override.body, created: !view }) });
        kept.set(row_id, { key, body: override.body, base_hash: override.base_hash, status });
      }
      const preview_id = randomUUID(), project_id = caller.project_id ?? null;
      for (const [earlier, value] of held) if (value.actor_id === caller.actor_id && value.project_id === project_id) held.delete(earlier);
      held.set(preview_id, { actor_id: caller.actor_id, project_id, rows: kept });
      return { preview_id, rows };
    }),
    bindActionHandler(promptOverrideActions.confirm, async (input, caller) => {
      if (!caller.user_action) throw new ActionError("actions.forbidden", "Prompt import requires a user action", { text_key: "workbench.prompt-overrides.error.personal" });
      const preview = held.get(input.preview_id);
      if (!preview || preview.actor_id !== caller.actor_id || preview.project_id !== (caller.project_id ?? null))
        throw promptErrors.overrides_preview_unknown("Prompt import preview is no longer valid", { key: "workbench.prompt-overrides.error.preview-expired" });
      const picked = new Map<string, { row_id: string; row: HeldRow }>();
      for (const row_id of input.row_ids) {
        const row = preview.rows.get(row_id);
        if (row?.status !== "applicable" && row?.status !== "default_changed")
          throw promptErrors.overrides_row_not_applicable("Prompt import row cannot be applied", { key: "workbench.prompt-overrides.error.inapplicable" }, { row_id, status: row?.status ?? "unknown" });
        const prior = picked.get(row.key)?.row;
        if (prior && (prior.body !== row.body || prior.base_hash !== row.base_hash))
          throw new ActionError("actions.input_invalid", "One edit per prompt allowed", { text_key: "workbench.prompt-overrides.error.duplicate" });
        picked.set(row.key, { row_id, row });
      }
      const keys = [...picked.keys()], by = promptEditor(caller, permissions());
      refuseUneditable(keys, by);
      held.delete(input.preview_id);
      await caller.beforeEffect();
      // Asked again after the wait, for every picked row, so a batch never stops halfway at a prompt that became internal, or no longer theirs to change, meanwhile.
      refuseUneditable(keys, by);
      const applied: Array<{ key: string; revision: number }> = [], skipped: Array<{ row_id: string; reason: string }> = [];
      for (const { row_id, row } of picked.values()) {
        // An edit made since the preview is replaced, as a save on the 「提示词」 page would. Which default it was written against is kept.
        try {
          applied.push({ key: row.key, revision: prompts().bringIn(row.key, { body: row.body, base_hash: row.base_hash }, by) });
        } catch (error) {
          if (error instanceof ActionError && (error.code === "prompts.internal" || error.code === "prompts.edit_not_allowed")) throw error;
          skipped.push({ row_id, reason: error instanceof ActionError ? error.code : "failed" });
        }
      }
      return { applied, skipped };
    }),
  ];
}
