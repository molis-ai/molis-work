import { ARTIFACT_REFERENCE_SCHEMA, type FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { bindActionHandler, type ActionCallContext, type ActionHandlerBinding, type ActionMetadata, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DIFF_CHANGESET_SCHEMA_VERSION, DIFF_CHANGESET_TYPE, CODING_CHANGESET_TYPE, parseCodingChangeSet, type TextDiff } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { chooseSnapshots, compareSnapshots, compareChangeSet, compareRunChangeSet, emptyDiff, type DiffView } from "./comparison.js";
import { objectSchema as object, compareTexts, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { diffErrors } from "./errors.js";

const text = { type: "string" } as const, version = { type: "integer", minimum: 1 }, count = { type: "integer", minimum: 0 } as const, boolean = { type: "boolean" };
const side = object({ workspace_id: text, workspace_name: text, path: text, source_plugin_id: text, content_version: version });
const row = object({ kind: { enum: ["equal", "delete", "insert"] }, before_number: version, after_number: version, text, ending: text }, ["kind", "text", "ending"]);
const view = object({ phase: { enum: ["waiting", "unavailable", "ready"] }, mode: { enum: ["unified", "split"] },
  display: object({ message: OWNED_TEXT_REF_SCHEMA, recovery: OWNED_TEXT_REF_SCHEMA, metadata: { type: "array", items: OWNED_TEXT_REF_SCHEMA } }, []),
  group: { enum: [null, "snapshots", "change-set", "git-change-set"] }, message: text, recovery: text,
  coarse: boolean, identical: boolean, metadata_changes: { type: "array", items: text }, empty: boolean, created: boolean, removed: boolean,
  mismatch: boolean, partial: boolean, before: side, after: side, rows: { type: "array", items: row },
  files: { type: "array", items: object({ path: text, kind: { enum: ["added", "modified", "deleted"] }, added_lines: count, removed_lines: count }) } },
  ["phase", "mode", "group", "message", "coarse", "identical", "empty", "created", "removed", "mismatch", "partial", "rows", "files"]);
const base = { kind: "query" as const, effect: "read" as const, scope: "project" as const, audiences: ["user", "agent", "workflow", "mcp"] as const, subject_kinds: ["text", "artifact"] };
const define = <O>() => <const S extends ActionSchema>(name: string, metadata: Omit<ActionMetadata, "input_schema" | "output_schema">, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(`diff.${name}`, "query", { ...metadata, input_schema: input, output_schema: output });
const stateInput = object({ reference: ARTIFACT_REFERENCE_SCHEMA, change_index: { ...count, description: "For a coding round, choose the file by zero-based index. The default is the first file. Omit for other kinds of saved diff." } }, []);
interface DiffState { view: DiffView }
export const diffActions = {
  state: define<DiffState>()("state", { ...base, audiences: [...base.audiences, "plugin"],
    title: "读取固定差异", title_text: { key: "diff.cap.state.title" },
    description: "Read the specified pinned artifact or the selected comparison inputs with their original versions, provenance and availability. Do not read live files from disk.", description_text: { key: "diff.cap.state.description" },
    permissions: ["artifact:read"],
  }, stateInput, object({ view })),
  compare: define<TextDiff>()("compare", { ...base,
    title: "比较两段文本", title_text: { key: "diff.cap.compare.title" },
    description: "Compare two supplied texts line by line, preserving line endings. If the calculation budget is exceeded, return a full deletion and insertion. Neither modify files nor save an artifact.", description_text: { key: "diff.cap.compare.description" },
    permissions: [],
  }, object({ before: { type: "string" }, after: { type: "string" } }),
    object({ identical: boolean, empty: boolean, coarse: boolean,
      ops: { type: "array", items: { oneOf: [
        object({ kind: { const: "equal" }, line: object({ text, ending: text }), before: version, after: version }),
        object({ kind: { const: "delete" }, line: object({ text, ending: text }), before: version }),
        object({ kind: { const: "insert" }, line: object({ text, ending: text }), after: version }),
      ] } } })),
};
export const DIFF_ACTIONS = Object.values(diffActions);
export function diffActionHandlers(context: PluginStartContext): ActionHandlerBinding[] {
  return [
    bindActionHandler(diffActions.state, async (input, caller) => stateFor(caller, await readState(context, input))),
    bindActionHandler(diffActions.compare, ({ before, after }) => compareTexts(before, after)),
  ];
}
function stateFor(caller: ActionCallContext, view: DiffView): DiffState {
  if (caller.audience === "user" || caller.audience === "plugin") return { view };
  const { display: _display, ...facts } = view;
  return { view: facts };
}
/**
 * A fixed version's content: a process item carries it in its record; a 成果's record holds none (its owner keeps the body, or the 成果库 does,
 * batch 111-3b), so it is read for this call through `services.artifacts.content`, under the same checks as the record.
 */
async function contentOf(context: PluginStartContext, record: FixedVersionRecord): Promise<unknown> {
  if (!("origin" in record)) return record.payload;
  const artifacts = context.services?.artifacts;
  if (!artifacts) throw diffErrors.invalid("Artifact content is unavailable", { key: "diff.error.choose-change" });
  return await artifacts.content({ version_uuid: record.version_uuid });
}

async function readState(context: PluginStartContext, input: InferActionInput<typeof stateInput>): Promise<DiffView> {
  if (input.reference) {
    try {
      const record = context.services?.artifacts?.read(input.reference);
      if (!record || ![DIFF_CHANGESET_TYPE, CODING_CHANGESET_TYPE].includes(record.artifact_type_id) || record.schema_version !== (record.artifact_type_id === DIFF_CHANGESET_TYPE ? DIFF_CHANGESET_SCHEMA_VERSION : 1)
        || record.availability !== "available" || record.lifecycle_state !== "active") throw diffErrors.invalid("Pinned diff is unavailable or incompatible", { key: "diff.error.choose-change" });
      const content = await contentOf(context, record);
      if (record.artifact_type_id === CODING_CHANGESET_TYPE) return compareRunChangeSet({ content: parseCodingChangeSet(content),
        source_plugin_id: record.producer_plugin_id, content_version: record.version }, undefined, input.change_index ?? 0);
      return compareChangeSet({ content, source_plugin_id: record.producer_plugin_id, content_version: record.version });
    } catch { throw diffErrors.invalid("Cannot read the pinned diff", { key: "diff.error.choose-change" }); }
  }
  const inputs = context.services?.inputs;
  if (inputs?.selectedGroup() === "change-set") {
    try {
      const record = inputs.read("changeset");
      if (!record || record.availability !== "available") return emptyDiff("change-set");
      return compareRunChangeSet({ content: parseCodingChangeSet(await contentOf(context, record)), source_plugin_id: record.producer_plugin_id, content_version: record.version }, undefined, input.change_index ?? 0);
    } catch { throw diffErrors.invalid("Cannot read the pinned run changes", { key: "diff.error.keep-conversation" }); }
  }
  if (inputs?.selectedGroup() === "git-change-set") {
    try {
      const record = inputs.read("git-changeset");
      if (!record || record.availability !== "available" || record.lifecycle_state !== "active") return emptyDiff("git-change-set");
      return compareChangeSet({ content: await contentOf(context, record), source_plugin_id: record.producer_plugin_id, content_version: record.version });
    } catch { throw diffErrors.invalid("Cannot read the pinned Git changes", { key: "diff.error.choose-change" }); }
  }
  if (inputs?.selectedGroup() !== "snapshots") return chooseSnapshots();
  const records = [inputs.read("before"), inputs.read("after")].filter(record => record?.availability === "available");
  return compareSnapshots(await Promise.all(records.map(async record => ({
    content: await contentOf(context, record!), source_plugin_id: record!.producer_plugin_id, content_version: record!.version,
  }))));
}
