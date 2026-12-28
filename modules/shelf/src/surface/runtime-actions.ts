import { ActionError, isArtifactDocumentAction, isArtifactPreviewAction, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput, type ActionSchema, type ActionAudience, type FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_REFERENCE_SCHEMA as reference, type ArtifactReference, type FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { actionReferenceOf, objectSchema as object, createActionDefinition, bindOwnerPluginAction, withResultItems, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { ShelfArtifactPreview, ShelfItemRecord, ShelfSnapshot } from "../contract.js";
import { sha256 } from "../copy-tree.js";
import { shelfErrors, type ShelfService } from "../index.js";
import { isDirectShelfHuman } from "./search.js";

interface ResultDocument { reference: ArtifactReference; title: string; saved_at: string; markdown: string }

function documentFromPreview(record: Pick<FixedVersionRecord, "artifact_id" | "version_uuid" | "created_at" | "metadata">, preview: FileContent): ResultDocument {
  const markdown = preview.encoding === "utf8" ? preview.data : Buffer.from(preview.data, "base64").toString("utf8");
  const title = preview.title || (typeof record.metadata.title === "string" ? record.metadata.title : record.artifact_id);
  return { reference: { version_uuid: record.version_uuid }, title, saved_at: record.created_at, markdown };
}

function checkedDocument(value: unknown, expected: ArtifactReference): ResultDocument {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const ref = row.reference && typeof row.reference === "object" ? row.reference as Record<string, unknown> : {};
  if (!isUuid(ref.version_uuid) || typeof row.title !== "string" || typeof row.saved_at !== "string" || typeof row.markdown !== "string") {
    throw shelfErrors.invalid("Invalid artifact document response", { key: "common.error.invalid" });
  }
  if (ref.version_uuid !== expected.version_uuid) {
    throw shelfErrors.invalid("Artifact document version does not match the request", { key: "common.error.invalid" });
  }
  return { reference: { version_uuid: ref.version_uuid }, title: row.title, saved_at: row.saved_at, markdown: row.markdown };
}

function shelfCopyOf(
  record: Pick<FixedVersionRecord, "producer_plugin_id" | "content_digest" | "version_uuid">,
  document: ResultDocument,
  project: { project_id: string; project_path: string },
): ShelfArtifactPreview {
  if (document.reference.version_uuid !== record.version_uuid) {
    throw shelfErrors.invalid("Artifact document version does not match the request", { key: "common.error.invalid" });
  }
  const source = {
    project_id: project.project_id,
    project_path: project.project_path,
    reference: { version_uuid: record.version_uuid },
    producer_plugin_id: record.producer_plugin_id,
    content_hash: sha256(record.content_digest),
  };
  const text = document.markdown;
  return { title: document.title, text, source, fingerprint: sha256(JSON.stringify({ title: document.title, text, source })) };
}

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
  return createActionDefinition<InferActionInput<S>, O>(`shelf.${name}`, operation, {
    owner_only: true, title, description,
    title_text: { key: titleKey }, description_text: { key: descriptionKey },
    scope, scheduling: "concurrent", audiences, permissions, subject_kinds: ["shelf_item", "artifact"], input_schema: input, output_schema: output,
  });
};

/** The artifact stays as it was: what the command makes is one new item. */
const makesItem = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, subject_kinds: ["shelf_item"], result_subject: { id: "item.item_id" } } });

/** Results of the caller's project offered to Shelf (those their producers mark `copy_out`): read for the project each call is for (44B). */
export const shelfRuntimeActions = {
  results: withResultItems(define<{ results: { reference: ArtifactReference; version: number; title: string }[] }>()("results.list", "Available project artifacts",
    "List project artifacts and intermediate results that can be added to the Shelf.", "query", object({}),
    object({ results: { type: "array", items: object({ reference, version: { type: "integer", minimum: 1 }, title: text }) } }), ["artifact:read"]), { list: "results", id: "reference.version_uuid", title: "title" }),
  preview: define<ShelfArtifactPreview>()("results.preview", "Preview project artifact", "Preview the text and fingerprint of a fixed artifact version before copying it to the Shelf.",
    "query", object({ reference }), preview, ["artifact:read"]),
  // The answer repaints the personal panel, clipboard history included, so only that panel receives.
  receive: makesItem(define<{ item: ShelfItemRecord; snapshot: ShelfSnapshot }>()("results.receive", "Add project artifact to Shelf",
    "Copy a fixed artifact version into the Shelf using the previewed fingerprint; rejected if the artifact changed.", "local_write", object({ reference, expected_fingerprint: { type: "string", minLength: 1 } }),
    { type: "object", properties: { item: { type: "object", properties: { item_id: text }, required: ["item_id"] } }, required: ["item", "snapshot"] }, ["artifact:read", "storage:private", "shelf:read", "shelf:write", "actions:invoke"], ["user"])),
};
export const SHELF_RUNTIME_ACTIONS: readonly ActionDefinition[] = Object.values(shelfRuntimeActions);

const refused = async <T>(run: () => T | Promise<T>): Promise<T> => {
  try { return await run(); }
  catch (error) { throw error instanceof ActionError ? error : shelfErrors.invalid("Artifact service request failed", { key: "common.error.invalid" }); }
};

/** Owner-bound: results land in the local user's personal Shelf. */
export function shelfRuntimeActionHandlers(
  context: PluginStartContext,
  store: () => Pick<ShelfService, "admit"> & { snapshot(): ShelfSnapshot | Promise<ShelfSnapshot> },
): ActionHandlerBinding[] {
  const services = context.services, dependencies = services?.actions?.dependencies;
  const controlOf = (caller: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) => ({
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    ...(caller.assert_authority_current ? { assert_authority_current: () => caller.assert_authority_current!() } : {}),
  });
  const readableVersion = (ref: ArtifactReference) => {
    const record = services?.artifacts?.read(ref);
    if (!record || record.version_uuid !== ref.version_uuid || record.lifecycle_state !== "active" || record.availability !== "available") {
      throw shelfErrors.unavailable("Artifact is archived, unavailable or missing", { key: "shelf.error.artifact-unavailable" });
    }
    return record;
  };
  const read = async (ref: ArtifactReference, projectId: string | null | undefined, caller: Pick<ActionExecutionContext, "signal" | "beforeEffect" | "assert_authority_current">) => {
    const control = controlOf(caller);
    control.signal?.throwIfAborted();
    control.assert_authority_current?.();
    const record = await refused(() => readableVersion(ref));
    // The producer can change its copy policy while the action directory or the document is being read.
    const current = () => {
      control.signal?.throwIfAborted();
      control.assert_authority_current?.();
      const latest = readableVersion({ version_uuid: record.version_uuid });
      if (latest.producer_plugin_id !== record.producer_plugin_id || latest.content_digest !== record.content_digest)
        throw shelfErrors.conflict("Artifact changed during preview", { key: "shelf.error.artifact-changed" });
    };
    if (!dependencies || !projectId) throw shelfErrors.unavailable("Artifact intake needs a project and an action directory", { key: "common.error.invalid" });
    const views = await refused(() => dependencies.discover());
    current();
    const owned = views.filter(view => view.availability.available && view.provider.plugin_id === record.producer_plugin_id);
    const project = { project_id: projectId, project_path: `/projects/${encodeURIComponent(projectId)}` };
    const docAction = owned.find(view => isArtifactDocumentAction(view.action));
    if (docAction) {
      const document = checkedDocument(await refused(() => dependencies.invoke(actionReferenceOf(docAction), { reference: ref }, control)), ref);
      current();
      return shelfCopyOf(record, document, project);
    }
    const previewAction = owned.find(view => isArtifactPreviewAction(view.action));
    if (previewAction) {
      const previewResult = await refused(() => dependencies.invoke<FileContent>(actionReferenceOf(previewAction), { artifact: record }, control));
      current();
      return shelfCopyOf(record, documentFromPreview(record, previewResult), project);
    }
    throw shelfErrors.unavailable("Artifact producer has no document reader", { key: "shelf.error.artifact-unreadable" });
  };
  return [
    bindOwnerPluginAction(context, shelfRuntimeActions.results, async (_input, _beforeWrite, caller) => {
      if (!dependencies || !caller.project_id) return { results: [] };
      const readable = new Set((await refused(() => dependencies.discover())).filter(view => view.availability.available
        && (isArtifactDocumentAction(view.action) || isArtifactPreviewAction(view.action))).map(view => view.provider.plugin_id));
      caller.signal?.throwIfAborted();
      caller.assert_authority_current?.();
      const listed = services?.artifacts?.listConsumable() ?? [];
      return { results: listed.filter(row => readable.has(row.producer_plugin_id))
        .map(row => ({ reference: { version_uuid: row.version_uuid }, version: row.version, title: row.title || row.artifact_id })) };
    }),
    bindOwnerPluginAction(context, shelfRuntimeActions.preview, (input, _beforeWrite, caller) => read(input.reference, caller.project_id, caller)),
    bindOwnerPluginAction(context, shelfRuntimeActions.receive, async (input, beforeWrite, caller) => {
      if (!isDirectShelfHuman(caller)) throw shelfErrors.forbidden("Receiving into the personal Shelf requires its owner", { key: "shelf.error.sensitive-read" }, { floor: "C-03" });
      const value = await read(input.reference, caller.project_id, { ...caller, beforeEffect: beforeWrite });
      if (input.expected_fingerprint !== value.fingerprint) throw shelfErrors.conflict("Artifact changed since preview", { key: "shelf.error.artifact-changed" });
      await beforeWrite();
      const shelf = store(), item = await shelf.admit({ filename: `${value.title}.md`, bytes: Buffer.from(value.text), mime: "text/markdown", artifact_source: value.source },
        undefined, { signal: caller.signal, assertCurrent() {
          caller.assert_authority_current?.();
          // A queued Shelf write can outlive the producer's permission to copy this version.
          const source = value.source, latest = services?.artifacts?.read(source.reference);
          if (!latest || latest.availability !== "available" || latest.lifecycle_state !== "active" || latest.version_uuid !== source.reference.version_uuid) {
            throw shelfErrors.unavailable("Artifact is archived, unavailable or missing", { key: "shelf.error.artifact-unavailable" });
          }
          if (latest.producer_plugin_id !== source.producer_plugin_id || sha256(latest.content_digest) !== source.content_hash) {
            throw shelfErrors.conflict("Artifact changed since preview", { key: "shelf.error.artifact-changed" });
          }
        } });
      return { item, snapshot: await shelf.snapshot() };
    }),
  ];
}
