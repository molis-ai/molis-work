import { ARTIFACT_REFERENCE_SCHEMA, type FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { bindActionHandler, type ActionCallContext, type ActionHandlerBinding, type ActionMetadata, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DIFF_CHANGESET_SCHEMA_VERSION, DIFF_CHANGESET_TYPE, CODING_CHANGESET_TYPE, parseCodingChangeSet, type TextDiff } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { chooseSnapshots, compareSnapshots, compareChangeSet, compareRunChangeSet, emptyDiff, type DiffInputGroup, type DiffSource, type DiffView } from "./comparison.js";
import { objectSchema as object, compareTexts, createActionDefinition, isActionError } from "@molis-ai/molis-work-plugin-sdk";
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
const groupOf = { enum: ["snapshots", "change-set", "git-change-set"] } as const;
const source = object({ group: groupOf, ready: boolean, pinned: { type: "array", items: text }, pinned_at: text }, ["group", "ready", "pinned"]);
const base = { kind: "query" as const, effect: "read" as const, scope: "project" as const, audiences: ["user", "agent", "workflow", "mcp"] as const, subject_kinds: ["text", "artifact"] };
const define = <O>() => <const S extends ActionSchema>(name: string, metadata: Omit<ActionMetadata, "input_schema" | "output_schema">, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(`diff.${name}`, "query", { ...metadata, input_schema: input, output_schema: output });
const stateInput = object({ reference: ARTIFACT_REFERENCE_SCHEMA,
  group: { ...groupOf, description: "Choose which pinned inputs to compare: snapshots for two file versions, change-set for a coding round, or git-change-set for one Git change. The default is the group selected in the project. See sources in the result for the groups that have content." },
  change_index: { ...count, description: "For a coding round, choose the file by zero-based index. The default is the first file. Omit for other kinds of saved diff." } }, []);
/** `sources` is left out when one fixed version was asked for by reference: the project's inputs have no part in it. */
interface DiffState { view: DiffView; sources?: readonly DiffSource[] }
export const diffActions = {
  state: define<DiffState>()("state", { ...base, audiences: [...base.audiences, "plugin"],
    title: "读取固定差异", title_text: { key: "diff.cap.state.title" },
    description: "Read the specified pinned artifact or the selected comparison inputs with their original versions, provenance and availability. Do not read live files from disk.", description_text: { key: "diff.cap.state.description" },
    permissions: ["artifact:read"],
  }, stateInput, object({ view, sources: { type: "array", items: source } }, ["view"])),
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
    bindActionHandler(diffActions.state, async (input, caller) => ({ view: viewFor(caller, await readState(context, input)), ...(input.reference ? {} : { sources: sourcesOf(context) }) })),
    bindActionHandler(diffActions.compare, ({ before, after }) => compareTexts(before, after)),
  ];
}
function viewFor(caller: ActionCallContext, view: DiffView): DiffView {
  if (caller.audience === "user" || caller.audience === "plugin") return view;
  const { display: _display, ...facts } = view;
  return facts;
}

const GROUP_PORTS: Readonly<Record<DiffInputGroup, readonly string[]>> = { snapshots: ["before", "after"], "change-set": ["changeset"], "git-change-set": ["git-changeset"] };
/** The fixed version a port holds, whichever group is selected: the platform checks the reference and the right to read it either way. */
function pinnedOn(context: PluginStartContext, port: string): FixedVersionRecord | null {
  const reference = context.services?.inputs?.reference(port);
  return reference ? context.services?.artifacts?.read(reference) ?? null : null;
}
/** Whether a group can show this version: the same condition `readState` puts on it. */
const shows = (group: DiffInputGroup, record: FixedVersionRecord | null): record is FixedVersionRecord =>
  record?.availability === "available" && (group !== "git-change-set" || record.lifecycle_state === "active");
function sourcesOf(context: PluginStartContext): DiffSource[] {
  return (Object.keys(GROUP_PORTS) as DiffInputGroup[]).map(group => {
    const held = GROUP_PORTS[group].flatMap(port => { const record = pinnedOn(context, port); return shows(group, record) ? [{ port, at: record.created_at }] : []; });
    return { group, ready: held.length === GROUP_PORTS[group].length, pinned: held.map(({ port }) => port),
      ...(held.length ? { pinned_at: held.map(({ at }) => at).sort().at(-1)! } : {}) };
  });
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
  const rethrowCoded = (error: unknown): void => {
    if ((error as { name?: string } | null)?.name === "AbortError") throw error;
    if (isActionError(error) && error.kind && error.kind !== "invalid") throw error;
  };
  if (input.reference) {
    try {
      const record = context.services?.artifacts?.read(input.reference);
      if (!record || ![DIFF_CHANGESET_TYPE, CODING_CHANGESET_TYPE].includes(record.artifact_type_id) || record.schema_version !== (record.artifact_type_id === DIFF_CHANGESET_TYPE ? DIFF_CHANGESET_SCHEMA_VERSION : 1)
        || record.availability !== "available" || record.lifecycle_state !== "active") throw diffErrors.invalid("Pinned diff is unavailable or incompatible", { key: "diff.error.choose-change" });
      const content = await contentOf(context, record);
      if (record.artifact_type_id === CODING_CHANGESET_TYPE) return compareRunChangeSet({ content: parseCodingChangeSet(content),
        source_plugin_id: record.producer_plugin_id, content_version: record.version }, undefined, input.change_index ?? 0);
      return compareChangeSet({ content, source_plugin_id: record.producer_plugin_id, content_version: record.version });
    } catch (error) { rethrowCoded(error); throw diffErrors.invalid("Cannot read the pinned diff", { key: "diff.error.choose-change" }); }
  }
  const inputs = context.services?.inputs, selected = inputs?.selectedGroup(), group = input.group ?? selected;
  if (!inputs || !group) return chooseSnapshots();
  const read = (port: string) => group === selected ? inputs.read(port) : pinnedOn(context, port);
  if (group === "change-set") {
    try {
      const record = read("changeset");
      if (!shows(group, record)) return emptyDiff("change-set");
      return compareRunChangeSet({ content: parseCodingChangeSet(await contentOf(context, record)), source_plugin_id: record.producer_plugin_id, content_version: record.version }, undefined, input.change_index ?? 0);
    } catch (error) { rethrowCoded(error); throw diffErrors.invalid("Cannot read the pinned run changes", { key: "diff.error.keep-conversation" }); }
  }
  if (group === "git-change-set") {
    try {
      const record = read("git-changeset");
      if (!shows(group, record)) return emptyDiff("git-change-set");
      return compareChangeSet({ content: await contentOf(context, record), source_plugin_id: record.producer_plugin_id, content_version: record.version });
    } catch (error) { rethrowCoded(error); throw diffErrors.invalid("Cannot read the pinned Git changes", { key: "diff.error.choose-change" }); }
  }
  if (group !== "snapshots") return chooseSnapshots();
  const records = [read("before"), read("after")].filter(record => record?.availability === "available");
  return compareSnapshots(await Promise.all(records.map(async record => ({
    content: await contentOf(context, record!), source_plugin_id: record!.producer_plugin_id, content_version: record!.version,
  }))));
}
