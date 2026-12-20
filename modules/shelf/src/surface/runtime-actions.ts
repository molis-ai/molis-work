import { ActionError, isArtifactDocumentAction, isArtifactPreviewAction, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput, type ActionSchema, type ActionAudience, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object, createActionDefinition, bindOwnerPluginAction, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ARTIFACT_REFERENCE_SCHEMA as reference, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { type ShelfArtifactPreview, type ShelfItemRecord, type ShelfSnapshot } from "../contract.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ShelfService } from "../index.js";
import { shelfErrors } from "../index.js";
import { checkedDocument, documentFromPreview, shelfCopyOf } from "./result-document.js";

const text = { type: "string" } as const;
const preview = { type: "object", properties: { title: text, text, fingerprint: text, source: { type: "object" } }, required: ["title", "text", "fingerprint", "source"] };
const SHARED: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
const ACTION_TEXT = {
  "results.list": ["shelf.action.results-list.title", "shelf.action.results-list.description"],
  "results.preview": ["shelf.action.results-preview.title", "shelf.action.results-preview.description"],
  "results.receive": ["shelf.action.results-receive.title", "shelf.action.results-receive.description"],
} as const;

const define = <O>() => <const S extends ActionSchema>(name: keyof typeof ACTION_TEXT, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  permissions: readonly string[], audiences: readonly ActionAudience[] = SHARED, scope: "home" | "project" = "project") => {
  const [titleKey, descriptionKey] = ACTION_TEXT[name];
  return createActionDefinition<InferActionInput<S>, O>(`shelf.${name}`, operation, { owner_only: true, title, description,
    title_text: { key: titleKey }, description_text: { key: descriptionKey },
    scope, scheduling: "concurrent", audiences, permissions, subject_kinds: ["shelf_item", "artifact"], input_schema: input, output_schema: output });
};

/** Results of the caller's project offered to Shelf (those their producers mark `copy_out`): read for the project each call is for (44B). */
export const shelfRuntimeActions = {
  results: define<{ results: { reference: ArtifactReference; version: number; title: string }[] }>()("results.list", "可接收的项目成果",
    "List project artifacts and intermediate results that can be added to the Shelf.", "query", object({}),
    object({ results: { type: "array", items: object({ reference, version: { type: "integer", minimum: 1 }, title: text }) } }), ["artifact:read"]),
  preview: define<ShelfArtifactPreview>()("results.preview", "预览项目成果", "Preview the text and fingerprint of a pinned artifact version before copying it to the Shelf.",
    "query", object({ reference }), preview, ["artifact:read"]),
  // The answer repaints the personal panel, clipboard history included, so only that panel receives.
  receive: define<{ item: ShelfItemRecord; snapshot: ShelfSnapshot }>()("results.receive", "把项目成果放进 Shelf",
    "按已预览的指纹把固定版本成果复制进置物架；成果变化时拒绝", "local_write", object({ reference, expected_fingerprint: { type: "string", minLength: 1 } }),
    { type: "object", required: ["item", "snapshot"] }, ["artifact:read", "storage:private", "shelf:read", "shelf:write", "actions:invoke"], ["user"]),
};
export const SHELF_RUNTIME_ACTIONS: readonly ActionDefinition[] = Object.values(shelfRuntimeActions);

/** What the artifact service refuses (a version that is not there) is the caller's mistake (400), not a failure of ours. */
const refused = async <T>(run: () => T | Promise<T>): Promise<T> => {
  try { return await run(); }
  catch (error) { throw error instanceof ActionError ? error : shelfErrors.invalid("Artifact service request failed", { key: "common.error.invalid" }); }
};

/**
 * Owner-bound: the results land in the local user's personal Shelf. The 成果库 read is the caller's project's (`services.artifacts` of a
 * Home-level part), and the producer's text comes through its declared document or preview role.
 */
export function shelfRuntimeActionHandlers(
  context: PluginStartContext,
  store: () => Pick<ShelfService, "admit"> & { snapshot(): ShelfSnapshot | Promise<ShelfSnapshot> },
): ActionHandlerBinding[] {
  const services = context.services, dependencies = services?.actions?.dependencies;
  // The version is read here, as this plugin; its text is discovered from the producer's declared document or preview role (Audit #10).
  // `projectId` is the caller's: Shelf has no project of its own.
  const controlOf = (caller: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) => ({
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    ...(caller.assert_authority_current ? { assert_authority_current: () => caller.assert_authority_current!() } : {}),
  });
  const read = async (ref: ArtifactReference, projectId: string | null | undefined, caller: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) => {
    const control = controlOf(caller);
    control.signal?.throwIfAborted();
    control.assert_authority_current?.();
    const record = await refused(() => services?.artifacts?.read(ref));
    if (!record || record.version_uuid !== ref.version_uuid || record.lifecycle_state !== "active" || record.availability !== "available") throw shelfErrors.unavailable("Artifact is archived, unavailable or missing", { key: "workbench.shelf.error.artifact-unavailable" });
    if (!dependencies || !projectId) throw shelfErrors.unavailable("Artifact intake needs a project and an action directory", { key: "common.error.invalid" });
    const views = await refused(() => dependencies.discover());
    control.signal?.throwIfAborted();
    control.assert_authority_current?.();
    const owned = views.filter(view => view.availability.available && view.provider.plugin_id === record.producer_plugin_id);
    const docAction = owned.find(view => isArtifactDocumentAction(view.action));
    if (docAction) {
      const document = checkedDocument(await refused(() => dependencies.invoke({ capability_id: docAction.capability_id, provider_id: docAction.provider.provider_id }, { reference: ref }, control)), ref);
      return shelfCopyOf(record, document, { project_id: projectId, project_path: `/projects/${encodeURIComponent(projectId)}` });
    }
    const previewAction = owned.find(view => isArtifactPreviewAction(view.action));
    if (previewAction) {
      const preview = await refused(() => dependencies.invoke<FileContent>({ capability_id: previewAction.capability_id, provider_id: previewAction.provider.provider_id }, { artifact: record }, control));
      return shelfCopyOf(record, documentFromPreview(record, preview), { project_id: projectId, project_path: `/projects/${encodeURIComponent(projectId)}` });
    }
    throw shelfErrors.unavailable("Artifact producer has no document reader", { key: "workbench.shelf.error.artifact-unreadable" });
  };
  return [
    bindOwnerPluginAction(context, shelfRuntimeActions.results, async (_input, _beforeWrite, caller) => {
      if (!dependencies || !caller.project_id) return { results: [] };
      // The list reads no body: the row's own title, and whether its producer declares a way to turn it into text. A version
      // that still will not read says so when it is previewed.
      const listed = services?.artifacts?.listConsumable() ?? [];
      if (!listed.length) return { results: [] };
      const readable = new Set((await refused(() => dependencies.discover())).filter(view => view.availability.available
        && (isArtifactDocumentAction(view.action) || isArtifactPreviewAction(view.action))).map(view => view.provider.plugin_id));
      return { results: listed.filter(row => readable.has(row.producer_plugin_id))
        .map(row => ({ reference: { version_uuid: row.version_uuid }, version: row.version, title: row.title || row.artifact_id })) };
    }),
    bindOwnerPluginAction(context, shelfRuntimeActions.preview, (input, _beforeWrite, caller) => read(input.reference, caller.project_id, caller)),
    // The owner binding confirms a command before it runs; the reads above wait on the producer, so the call is confirmed once more right before the write.
    bindOwnerPluginAction(context, shelfRuntimeActions.receive, async (input, beforeWrite, caller) => {
      const value = await read(input.reference, caller.project_id, { ...caller, beforeEffect: beforeWrite });
      if (input.expected_fingerprint !== value.fingerprint) throw shelfErrors.conflict("Artifact changed since preview", { key: "workbench.shelf.error.artifact-changed" });
      await beforeWrite();
      const shelf = store(), item = await shelf.admit({ filename: `${value.title}.md`, bytes: Buffer.from(value.text), mime: "text/markdown", artifact_source: value.source });
      return { item, snapshot: await shelf.snapshot() };
    }),
  ];
}
