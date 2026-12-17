import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { comparePageKeys, outlineDocumentKey, pageFields, pageResult, pageWindow, finishPage } from "./pagination.js";
import { afterWrite, indexedTopics, notify, notifyingWrite, refreshMetadata } from "./refresh.js";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindDirectoryListHandler, collectPagesSync, callerProject, objectSchema as object, arraySchema as array, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { actionAvailabilityForCaller, actionAvailabilityReason, ACTION_REFERENCE_SCHEMA, ActionError, bindActionHandler, retainActionAuthority, defineArtifactPreviewAction, bindArtifactPreview, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, isFixedArtifact, bindArtifactCompare, objectOrMissing, sameArtifactFields, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type ActionDefinition, type ActionSchema, type InferActionInput, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { buildPptx, pptxFilename, PPTX_MIME_TYPE } from "./pptx.js";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { pptMarkdown, slidesFromMarkdown } from "./content-actions.js";
import { PPT_ARTIFACT_TYPE_ID, PPT_ARTIFACT_SCHEMA_VERSION, PPT_PLUGIN_ID, deckContent, type OutlineDocument, type PptOutline, type PptRecord, PPT_SUBJECT_KIND } from "./contract.js";
import { createInput, id, identity, text, updateInput, version, color, outlineSlide, slideFields } from "./action-schema.js";
import { fixedDeckContent, type PptStore, type PptStores } from "./store.js";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPptSearchHandlers, pptSearchActions } from "./search.js";
import { pptErrors } from "./error.js";

const OUTLINE_OUTPUT: PluginModelSchemaOutput = { name: "ppt_outline", schema: {
  ...object({ title: text, slides: { ...array(outlineSlide), minItems: 1 } }), additionalProperties: false,
} };
const storedSlide = { ...slideFields, order: { type: "integer" } } as const;
const slide = object({ ...storedSlide, added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 }, copy_of: text }, Object.keys(storedSlide));
const recordFields = { id, project_id: id, title: text, description: text, color_primary: color, color_background: color, color_text: color,
  slides: array(slide), created_at: text, updated_at: text, version };
const record = object(recordFields);
const fixedOrdinal = { type: "integer", minimum: 0 } as const;
const changed = object({ presentation: record });
const read = ["ppt:read"], write = ["ppt:read", "ppt:write"];
const pageSource = { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } as const;
const outlineInput = { ...object({ ...identity, read_version: version, text: { ...text, minLength: 1 },
  page_id: { ...id, maxLength: 200 }, page_source: pageSource, replace: { type: "boolean" } }, ["id"]),
  oneOf: [{ required: ["text"] }, { required: ["page_id"] }],
  not: { required: ["text", "page_source"] },
} as const;
/** Exactly one source: pasted text, or a document read with the caller's own authority. */
type OutlineInput = InferActionInput<typeof outlineInput>;
const recordChange = { invalidates: indexedTopics, result_subject: { id: "presentation.id", revision: "presentation.version" } };
const commandRefresh: Readonly<Record<string, Pick<ActionDefinition["action"], "invalidates" | "result_subject">>> = {
  create: recordChange, outline: recordChange, outline_ai: recordChange, promote: afterWrite,
  update: afterWrite, delete: afterWrite,
};
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]) => {
  // An action that waits on a model or cross-plugin read discloses cost (when metered) and runs beside the serial queue.
  return createActionDefinition<InferActionInput<S>, O>(`ppt.${name}`, operation, { title, description, ...commandRefresh[name], ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: [PPT_SUBJECT_KIND], input_schema: input, output_schema: output, permissions, ...(name === "outline" || name === "outline_ai" || name === "promote" ? { scheduling: "concurrent" as const } : {}) });
};
const artifactPin = defineArtifactPinAction("ppt.artifacts.pin", PPT_SUBJECT_KIND, "演示稿", [...write, "artifact:write"]);

export const pptActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: defineArtifactPreviewAction("ppt.artifacts.preview", "演示稿", read),
  /** Pins the current revision on the spot, for a Goal handing it in (A5); the same publication as `promote`. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, ...afterWrite, scheduling: "concurrent" as const } },
  /** Whether a pinned version still matches the ppt object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("ppt.artifacts.compare", "演示稿", read),
  /** 「从这一版继续」 (A4b): a new 演示稿 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: refreshMetadata(defineArtifactContinueAction("ppt.artifacts.continue", "演示稿", write, { item_kind: PPT_SUBJECT_KIND, artifact_types: [{ artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION }] }), afterWrite),
  list: define<Page<PptRecord & { fixed_ordinal: number }> & { ai_available: boolean; ai_unavailable_reason: string | null }>()("list", "演示稿列表", "Page through presentations and their latest fixed version numbers. Check whether AI outlines are available. A fixed_ordinal of zero means no fixed version.", "query", object(pageFields, []),
    object({ items: array(object({ ...recordFields, fixed_ordinal: fixedOrdinal })), ...pageResult, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })),
  get: define<{ presentation: PptRecord; fixed_ordinal: number }>()("get", "读取演示稿", "Read a presentation’s slides, colors and edit version. The separate fixed_ordinal identifies the latest fixed version, or zero if none.", "query", object({ id }), object({ presentation: record, fixed_ordinal: fixedOrdinal })),
  create: define<{ presentation: PptRecord }>()("create", "新建演示稿", "Create a presentation with one blank slide.", "local_write", createInput, changed),
  update: define<{ presentation: PptRecord }>()("update", "编辑演示稿", "Update specific fields or replace the slides. Supply read_version and the IDs of edited slides to keep concurrent changes. When both sides edited a slide, keep both copies. With read_version alone, every difference counts as an edit.", "local_write", updateInput, changed),
  delete: define<{ ok: true }>()("delete", "删除演示稿", "Delete the editable presentation. Its fixed versions remain in Artifacts.", "destructive", object(identity, ["id"]), object({ ok: { const: true } })),
  export: define<{ filename: string; mime_type: "application/json"; content: string }>()("export", "导出演示稿 JSON", "Return the saved presentation as JSON with its filename and MIME type. Use ppt.pptx for a PowerPoint file.", "query", object(identity, ["id"]), object({ filename: text, mime_type: { const: "application/json" }, content: text })),
  promote: define<{ presentation: PptRecord; artifact: ArtifactReference; ordinal: number; recovered: boolean }>()("promote", "演示稿存为成果", "Pin the current slides and color theme without changing the editable presentation. If the content matches the latest unwithdrawn version, reuse it. Return artifact.version_uuid and the display ordinal.", "local_write", object(identity, ["id"]), object({ presentation: record, artifact: ARTIFACT_REFERENCE_SCHEMA, ordinal: version, recovered: { type: "boolean" } }), [...write, "artifact:write"]),
  pptx: define<{ filename: string; mime_type: typeof PPTX_MIME_TYPE; content_base64: string; slide_count: number }>()("pptx", "导出 PowerPoint 文件",
    "Export the saved presentation as a Base64 PowerPoint file with slide titles, bullets, speaker notes and colors. Images and charts are excluded.", "query", object(identity, ["id"]),
    object({ filename: text, mime_type: { const: PPTX_MIME_TYPE }, content_base64: text, slide_count: { type: "integer", minimum: 1 } })),
  outline: define<{ presentation: PptRecord; slide_count: number }>()("outline", "按文字生成大纲",
    "Make slides locally from text or a document. Pass the document's id as page_id together with its page_source from ppt.outline_pages. Only a single available reader permits page_id alone. A leading # heading supplies a title only for an untitled deck. Other #, ## and ### headings start slides. Lists become bullets and quotes become speaker notes. Without headings, group six points per slide. Append by default. A requested replacement appends instead if the deck changed since read_version.", "local_write",
    outlineInput, object({ presentation: record, slide_count: { type: "integer", minimum: 1 } })),
  outlineAi: define<{ presentation: PptRecord; slide_count: number }>()("outline_ai", "AI 整理成大纲",
    "Send pasted text or one readable document to the configured text model. Pass the document's id as page_id together with its page_source from ppt.outline_pages. Only a single available reader permits page_id alone. Append the new slides unless replacement was requested and the deck is still current. Pass read_version to protect concurrent edits. An invalid outline returns the full reply and leaves the deck unchanged.", "local_write",
    outlineInput, object({ presentation: record, slide_count: { type: "integer", minimum: 1 } }), [...write, "model:invoke"], { cost: "metered" }),
  outlinePages: define<Page<OutlineDocument> & { unavailable_reason: string | null }>()("outline_pages", "可做成大纲的文档",
    "Page through documents available for an outline under the caller’s permissions. Use id and page_source together to select a document. If no document provider is available or access is missing, return an empty list and the reason.", "query", object(pageFields, []),
    object({ ...pageResult, items: array(object({ id, title: text, updated_at: { type: ["string", "null"] }, page_source: pageSource, provider_title: text })), unavailable_reason: { type: ["string", "null"] } }, ["items", "next_cursor", "unavailable_reason"]), read),
  /**
   * Where a deck lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a deck across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("ppt.placement.export", [PPT_SUBJECT_KIND], "演示稿", read),
  placementPut: refreshMetadata(defineObjectPutAction("ppt.placement.put", [PPT_SUBJECT_KIND], "演示稿", write), afterWrite),
  placementRemove: refreshMetadata(defineObjectRemoveAction("ppt.placement.remove", [PPT_SUBJECT_KIND], "演示稿", write), afterWrite),
  searchEntries: pptSearchActions.entries,
  directoryList: defineDirectoryListAction("ppt.directory.list", read),
  files: pptSearchActions.files,
  subject: pptSearchActions.subject,
};
export const PPT_ACTION_PERMISSIONS = [...new Set(Object.values(pptActions).flatMap(definition => definition.action.permissions))];
export interface PptActionPorts extends PptStores {
  /** Whether the current text model can be asked; absent means no model in this environment. */
  modelAvailability?(): ActionAvailability;
  /** The full result, so the synchronous `validateResult()` can run inside the write transaction. */
  complete?(prompt: PromptCall, options: { output: PluginModelSchemaOutput; signal?: AbortSignal; beforeDispatch?: () => Promise<void> }): Promise<PluginModelResult>;
  /** Discover and read content with the caller's own authority. */
  listPages?(caller: ActionExecutionContext): Promise<OutlineDocument[]>;
  readPage?(pageId: string, caller: ActionCallContext, source?: OutlineDocument["page_source"]): Promise<{ title: string; body: string }>;
  fixed?: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "latest">;
}
const isBlank = (deck: PptRecord) => deck.slides.length === 1 && !deck.slides[0]!.title && !deck.slides[0]!.bullets.length && !deck.slides[0]!.notes;
/**
 * Slides from an outline join the deck after its pages, or replace them; a deck that is still one blank page is simply filled.
 * `asked` is the version the caller read the deck at (or, without one, the version when the call began): a deck changed since — before
 * the call, or while the text or the model was awaited — is not replaced but added to, so edits the caller never saw and the new slides both stay.
 */
function applyOutline(store: PptStore, input: OutlineInput, asked: number, outline: PptOutline): { presentation: PptRecord; slide_count: number } {
  const current = store.get(input.id);
  const replace = input.replace === true && current.version === asked;
  const kept = replace || isBlank(current) ? [] : current.slides.map(slide => ({ id: slide.id, title: slide.title, bullets: slide.bullets, notes: slide.notes }));
  // The store assigns IDs and revision stamps to new slides. Only outline content goes into the write.
  const slides = [...kept, ...outline.slides.map(({ title, bullets, notes }) => ({ title, bullets, notes }))];
  const named = !current.title && outline.title;
  const presentation = store.update(input.id, { slides, ...(named ? { title: outline.title } : {}) });
  return { presentation, slide_count: outline.slides.length };
}

export function createPptActionHandlers(ports: PptActionPorts): ActionHandlerBinding[] {
  // The text an outline is made from: what was pasted, or a document as Markdown with its title as the deck title.
  const outlineSource = async (input: OutlineInput, caller: ActionCallContext): Promise<string> => {
    if (input.text !== undefined) return input.text;
    if (!ports.readPage) throw new ActionError("actions.unavailable", "No document reader for the outline", { text_key: "ppt.actions.pages-unavailable" });
    const page = await ports.readPage(input.page_id!, caller, input.page_source);
    const body = page.body.trim();
    return /^#\s/u.test(body) ? body : `# ${page.title}\n\n${body}`;
  };
  const modelAvailability = (): ActionAvailability => ports.modelAvailability?.() ?? {
    available: false, code: "actions.model_required", reason: "No text model for the slide outline", text_key: "common.error.model-required",
  };
  const withAuthority = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]) =>
    bindActionHandler(definition, (input, caller) => handle(input, retainActionAuthority(caller,
      { capability_id: definition.capability_id, provider_id: PPT_PLUGIN_ID }, caller.beforeEffect)), availability ? { availability } : undefined);
  const { fixed } = ports;
  const kept = fixed && ((uuid: string) => fixed.readJson(uuid, PPT_ARTIFACT_TYPE_ID));
  const promote = async (id: string, caller: ActionExecutionContext) => {
    callerProject(caller);
    if (!fixed) throw pptErrors.unavailable("Cannot pin a presentation without the fixed version service", { key: "ppt.error.fixed-unavailable" });
    await caller.beforeEffect();
    const presentation = ports.read(store => store.get(id));
    const { version, created } = await fixed.fix({ object_kind: PPT_SUBJECT_KIND, object_id: id, source_revision: String(presentation.version),
      artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION,
      title: presentation.title, content: { json: fixedDeckContent(presentation) } });
    if (created) notify(ports, caller, id, ["self"]);
    return { presentation, artifact: { version_uuid: version.version_uuid }, ordinal: version.ordinal, recovered: !created };
  };
  const changedWrite = notifyingWrite(ports);
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "ppt.unavailable", kind: "conflict" as const,
    reason: "Cannot pin a presentation without the fixed version service", text_key: "ppt.error.fixed-unavailable" };
  return [
    bindArtifactPreview(pptActions.artifactPreview, PPT_ARTIFACT_TYPE_ID, (artifact, value) => {
      const deck = fixedDeckContent(value);
      return { media_type: "text/markdown", text: pptMarkdown({ ...deck, title: deck.title || artifact.title || t.text("ppt.deck.untitled") }) };
    }, kept),
    withAuthority(pptActions.list, (input, caller) => {
      const ai = modelAvailability(), permitted = pptActions.outlineAi.action.permissions.every(p => caller.permissions.includes(p));
      const page = ports.read(store => store.listPage(input));
      const versions = fixed?.latest(PPT_SUBJECT_KIND, page.items.map(item => item.id));
      const items = page.items.map(item => ({ ...item, fixed_ordinal: versions?.get(item.id)?.ordinal ?? 0 }));
      const access: ActionAvailability = permitted ? ai : { available: false, code: "actions.forbidden",
        reason: "Caller lacks permission to generate an AI outline", text_key: "ppt.actions.model-unavailable-permission" };
      const reason = caller.audience === "user" && !access.available && access.text_key
        ? tryUiText(access.text_key, access.text_args) ?? null : actionAvailabilityReason(caller, access);
      return { ...page, items, ai_available: access.available, ai_unavailable_reason: reason };
    }),
    withAuthority(pptActions.get, ({ id }) => ({ presentation: ports.read(store => store.get(id)),
      fixed_ordinal: fixed?.latest(PPT_SUBJECT_KIND, [id]).get(id)?.ordinal ?? 0 })),
    withAuthority(pptActions.create, (input, caller) => ports.write(caller, store => ({ presentation: store.create(input) }))),
    withAuthority(pptActions.update, (input, caller) => changedWrite(caller, store => ({ presentation: store.update(input.id, input) }))),
    withAuthority(pptActions.delete, (input, caller) => changedWrite(caller, store => { store.delete(input.id); return { ok: true }; })),
    withAuthority(pptActions.export, (input) => ports.read(store => {
      const presentation = deckContent(store.get(input.id));
      return { filename: (presentation.title || t.text("ppt.deck.untitled")).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") + ".json", mime_type: "application/json" as const, content: JSON.stringify(presentation, null, 2) };
    })),
    withAuthority(pptActions.promote, (input, caller) => promote(input.id, caller), publishable),
    withAuthority(pptActions.artifactPin, async (input, caller) => {
      const { artifact, recovered } = await promote(input.subject_id, caller);
      return { artifact, recovered };
    }, publishable),
    bindArtifactContinue(pptActions.artifactContinue, [PPT_ARTIFACT_TYPE_ID], (artifact, caller, value, requestId) => {
      if (!isFixedArtifact(artifact))
        throw pptErrors.invalid("Continuing a presentation requires a fixed version", { key: "ppt.error.fixed-required" });
      const deck = fixedDeckContent(value);
      return changedWrite(caller, store => {
        const copy = store.copyDeck(deck, requestId, artifact.version_uuid);
        return { surface: PPT_PLUGIN_ID, id: copy.id, title: copy.title };
      });
    }, kept),
    bindArtifactCompare(pptActions.artifactCompare, PPT_ARTIFACT_TYPE_ID,
      id => objectOrMissing(() => ports.read(store => fixedDeckContent(store.get(id)))),
      (value, current) => sameArtifactFields(fixedDeckContent(value), current, ["title", "description", "color_primary", "color_background", "color_text", "slides"]), undefined, kept),
    withAuthority(pptActions.pptx, (input) => ports.read(store => {
      const presentation = store.get(input.id);
      return { filename: pptxFilename(presentation.title || t.text("ppt.deck.untitled")), mime_type: PPTX_MIME_TYPE, content_base64: Buffer.from(buildPptx(presentation)).toString("base64"), slide_count: presentation.slides.length };
    })),
    withAuthority(pptActions.outlinePages, async (input, caller) => {
      const { size, after } = pageWindow(input, pptErrors.invalid);
      const empty = { items: [], next_cursor: null };
      if (!ports.listPages) return { ...empty, unavailable_reason: t.text("ppt.actions.pages-unavailable") };
      let documents: OutlineDocument[];
      try { documents = await ports.listPages(caller); }
      catch (error) {
        (caller.execution_signal ?? caller.signal)?.throwIfAborted();
        return { ...empty, unavailable_reason: error instanceof ActionError && error.code === "actions.forbidden"
          ? t.text("ppt.actions.pages-unavailable") : t.text("ppt.actions.pages-unreadable") };
      }
      const key = (doc: OutlineDocument) => [doc.updated_at ?? "", outlineDocumentKey(doc)] as const;
      const remaining = documents.filter(doc => !after || comparePageKeys(key(doc), after) > 0);
      remaining.sort((a, b) => comparePageKeys(key(a), key(b)));
      return { ...finishPage(remaining, size, key), unavailable_reason: null };
    }),
    withAuthority(pptActions.outline, async (input, caller) => {
      const asked = input.read_version ?? ports.read(store => store.get(input.id)).version;
      const source = await outlineSource(input, caller);
      caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
      return ports.write(caller, store => applyOutline(store, input, asked, slidesFromMarkdown(source)));
    }),
    withAuthority(pptActions.outlineAi, async (input, caller) => {
      const asked = input.read_version ?? ports.read(store => store.get(input.id)).version;
      const source = await outlineSource(input, caller);
      caller.signal?.throwIfAborted();
      if (!ports.complete) throw new ActionError("actions.model_required", "No text model for the slide outline", { text_key: "common.error.model-required" });
      const result = await ports.complete({ prompt_id: "ppt.draft-outline", data: "", materials: { source: input.page_id === undefined ? "text" : "page", text: source } },
        { output: OUTLINE_OUTPUT, signal: caller.signal, beforeDispatch: caller.beforeEffect });
      caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
      return ports.write(caller, store => {
        result.validateResult();
        // An outline that does not fit is refused with the whole answer kept; one cut short says so (the shared error words), not a bad format.
        if (result.json_invalid) throw pptErrors.invalid(result.truncated ? "The slide outline reached the model output limit." : "The model returned an invalid slide outline.",
          { key: result.truncated ? "common.error.model-output-truncated" : "ppt.actions.invalid-outline" },
          { json_invalid: true, text: result.text, ...(result.truncated ? { truncated: true } : {}) });
        return applyOutline(store, input, asked, result.value as PptOutline);
      });
    }, caller => actionAvailabilityForCaller(caller, modelAvailability())),
    withAuthority(pptActions.placementExport, input => ports.read(store => store.exportRecord(input.subject.id))),
    withAuthority(pptActions.placementPut, (input, caller) => {
      if (input.kind !== PPT_SUBJECT_KIND) throw pptErrors.invalid("Placement expected a presentation", { key: "common.error.invalid" });
      return changedWrite(caller, store => {
        const presentation = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, project_id: presentation.project_id, revision: String(presentation.version) };
      });
    }),
    withAuthority(pptActions.placementRemove, (input, caller) => changedWrite(caller, store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bindDirectoryListHandler(pptActions.directoryList, () => ports.read(store => [{
      // The page keeps sub-second edits in order; the search listing rounds to seconds.
      rows: collectPagesSync(cursor => store.listPage({ cursor })).map(deck => ({ id: deck.id, title: deck.title || t.text("ppt.deck.untitled"), kind: PPT_SUBJECT_KIND })),
    }])),
    ...createPptSearchHandlers(ports.read),
  ];
}
