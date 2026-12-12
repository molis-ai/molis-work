import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { comparePageKeys, pageFields, pageResult, pageWindow, finishPage } from "./pagination.js";
import { afterWrite, indexedTopics, notify, notifyingWrite, refreshMetadata } from "./refresh.js";
import { randomUUID } from "node:crypto";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { objectSchema as object, arraySchema as array, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, retainActionAuthority, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, bindArtifactCompare, objectOrMissing, sameArtifactFields, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type ActionDefinition, type ActionSchema, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { buildPptx, pptxFilename, PPTX_MIME_TYPE } from "./pptx.js";
import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { slidesFromMarkdown } from "./content-actions.js";
import { PPT_DRAFT_OUTLINE } from "./prompts.js";
import { PPT_ARTIFACT_TYPE_ID, PPT_ARTIFACT_SCHEMA_VERSION, PPT_PLUGIN_ID, PPT_PROJECT_PLUGIN_ID, deckContent, type PptOutline, type PptRecord, type PptSlideInput, PPT_SUBJECT_KIND, type PptSlide } from "./contract.js";
import type { promotePpt } from "./promote.js";
import type { PptStore, PptStores } from "./store.js";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPptSearchHandlers, pptSearchActions } from "./search.js";
import { pptArtifactPreview, pptArtifactPreviewHandler } from "./artifact-preview.js";
import { pptErrors } from "./error.js";

const text = { type: "string" }, id = { ...text, minLength: 1, pattern: "\\S" }, version = { type: "integer", minimum: 1 };
const color = { ...text, pattern: "^#[0-9a-fA-F]{6}$" };
const outlineSlide = { ...object({ title: text, bullets: array(text), notes: text }), additionalProperties: false };
const OUTLINE_OUTPUT: PluginModelSchemaOutput = { name: "ppt_outline", schema: {
  ...object({ title: text, slides: { ...array(outlineSlide), minItems: 1 } }), additionalProperties: false,
} };
const slideFields = { id: text, ...outlineSlide.properties, order: { type: "integer" } };
const slide = object({ ...slideFields, added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 }, copy_of: text }, Object.keys(slideFields));
const recordFields = { id, project_id: id, title: text, description: text, color_primary: color, color_background: color, color_text: color,
  slides: array(slide), created_at: text, updated_at: text, version, artifact_id: text, artifact_version: { type: "integer", minimum: 0 } };
const record = object({ ...recordFields, publication_pending: object({ version, source_version: version }) }, Object.keys(recordFields));
const changed = object({ presentation: record }), identity = { id };
const read = ["ppt:read"], write = ["ppt:read", "ppt:write"];
const outlineInput = object({ ...identity, read_version: version, text: { ...text, minLength: 1 }, page_id: { ...id, maxLength: 200 }, replace: { type: "boolean" } }, ["id"]);
type OutlineDocument = { id: string; title: string; updated_at: string | null };
type Identity = { id: string };
/** Exactly one source: pasted text, or a Pages document read with the caller's own authority. */
type OutlineInput = Identity & { read_version?: number; text?: string; page_id?: string; replace?: boolean };
type Edit = Identity & { read_version?: number; edited?: readonly string[]; title?: string; description?: string; color_primary?: string; color_background?: string; color_text?: string; slides?: readonly PptSlideInput[] };
const recordChange = { invalidates: indexedTopics, result_subject: { id: "presentation.id", revision: "presentation.version" } };
const commandRefresh: Readonly<Record<string, Pick<ActionDefinition["action"], "invalidates" | "result_subject">>> = {
  create: recordChange, outline: recordChange, outline_ai: recordChange, promote: recordChange,
  update: afterWrite, delete: afterWrite,
};
function define<I, O>(name: string, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]): ActionDefinition<I, O> {
  // An action that waits on a model discloses the cost and runs beside the serial queue, like Forms' AI drafting.
  return createActionDefinition<I, O>(`ppt.${name}`, operation, { title, description, ...commandRefresh[name], ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: [PPT_SUBJECT_KIND], input_schema: input, output_schema: output, permissions, ...(name === "outline_ai" || name === "promote" ? { scheduling: "concurrent" as const } : {}) });
}
const artifactPin = defineArtifactPinAction("ppt.artifacts.pin", PPT_SUBJECT_KIND, "演示稿", [...write, "artifact:write"]);

export const pptActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: pptArtifactPreview,
  /** Pins the current revision on the spot, for a Goal handing it in (A5); the same publication as `promote`. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, ...afterWrite, scheduling: "concurrent" as const } },
  /** Whether a pinned version still matches the ppt object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("ppt.artifacts.compare", "演示稿", read),
  /** 「从这一版继续」 (A4b): a new 演示稿 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: refreshMetadata(defineArtifactContinueAction("ppt.artifacts.continue", "演示稿", write, { item_kind: PPT_SUBJECT_KIND, artifact_types: [{ artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION }] }), afterWrite),
  list: define<PageRequest, Page<PptRecord> & { ai_available: boolean; ai_unavailable_reason: string | null }>("list", "演示稿列表", "按游标读取当前项目的演示稿及 AI 大纲可用性", "query", object(pageFields, []),
    object({ items: array(record), ...pageResult, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })),
  get: define<{ id: string }, { presentation: PptRecord }>("get", "读取演示稿", "读取幻灯片、配色、版本和发布状态；id 来自列表或创建结果", "query", object({ id }), changed),
  create: define<{ title?: string }, { presentation: PptRecord }>("create", "新建演示稿", "创建带一页空白幻灯片的演示稿", "local_write", object({ title: text }, []), changed),
  update: define<Edit, { presentation: PptRecord }>("update", "编辑演示稿", "替换指定字段或整组幻灯片。先读后改时带上读到的版本（read_version）和改过的幻灯片（edited）：别处在那之后加的、改的幻灯片会留下，同一页两边都改了就两份都留，另一份标为「另一处的修改」；只带 read_version 不带 edited 时，与存着的不同之处都算这次改的。", "local_write", object({ ...identity, read_version: version, edited: array(text), title: text, description: text, color_primary: color, color_background: color, color_text: color,
    slides: { ...array(object(slideFields, [])), minItems: 1 } }, ["id"]), changed),
  delete: define<Identity, { ok: true }>("delete", "删除演示稿", "删除当前项目演示稿，待恢复的成果发布需先完成", "destructive", object(identity, ["id"]), object({ ok: { const: true } })),
  export: define<Identity, { filename: string; mime_type: "application/json"; content: string }>("export", "导出演示稿 JSON", "返回已保存演示稿的完整 JSON、文件名和 MIME 类型；不是 PPTX", "query", object(identity, ["id"]), object({ filename: text, mime_type: { const: "application/json" }, content: text })),
  promote: define<Identity, { presentation: PptRecord; artifact: { artifact_id: string; version: number; version_uuid: string }; recovered: boolean }>("promote", "演示稿存为成果", "将当前幻灯片与配色固定为成果，演示稿仍可编辑", "local_write", object(identity, ["id"]), object({ presentation: record, artifact: object({ artifact_id: id, version, ...ARTIFACT_REFERENCE_SCHEMA.properties }), recovered: { type: "boolean" } }), [...write, "artifact:write"]),
  pptx: define<Identity, { filename: string; mime_type: typeof PPTX_MIME_TYPE; content_base64: string; slide_count: number }>("pptx", "导出 PowerPoint 文件",
    "按已保存的版本生成 .pptx（每页标题、要点、讲者备注与配色），PowerPoint、Keynote、WPS 可直接打开和放映；不含图片与图表", "query", object(identity, ["id"]),
    object({ filename: text, mime_type: { const: PPTX_MIME_TYPE }, content_base64: text, slide_count: { type: "integer", minimum: 1 } })),
  outline: define<OutlineInput, { presentation: PptRecord; slide_count: number }>("outline", "按文字生成大纲",
    "把一段要点或 Markdown 变成幻灯片：`#` 是演示稿标题，`##` 分页，列表成为要点，`>` 成为讲者备注；没有标题时每 6 条要点一页。也可以给 page_id 用一篇 Pages 文档的正文（以调用者自己的权限读取）。追加到现有页之后，或替换现有页；带上读到的版本 read_version，演示稿在那之后被改过时「替换」改为追加，两边都保留；本地处理，不调用模型", "local_write",
    outlineInput, object({ presentation: record, slide_count: { type: "integer", minimum: 1 } })),
  outlineAi: define<OutlineInput, { presentation: PptRecord; slide_count: number }>("outline_ai", "AI 整理成大纲",
    "让当前文字模型把一段文字或一篇 Pages 文档整理成幻灯片。回复不符合大纲结构时显示原文。带上读到的版本 read_version，演示稿在那之后被改过时，生成的页会追加到现有页之后。", "local_write",
    outlineInput, object({ presentation: record, slide_count: { type: "integer", minimum: 1 } }), [...write, "model:invoke"], { cost: "metered" }),
  outlinePages: define<PageRequest, Page<OutlineDocument> & { unavailable_reason: string | null }>("outline_pages", "可做成大纲的文档",
    "按游标列出当前项目里已装的文档内容站中可拿来生成大纲的文档（以调用者自己的权限按角色发现读取）；无可用内容站或无权读取时返回空列表与原因", "query", object(pageFields, []),
    object({ ...pageResult, items: array(object({ id, title: text, updated_at: { type: ["string", "null"] } })), unavailable_reason: { type: ["string", "null"] } }, ["items", "next_cursor", "unavailable_reason"]), read),
  /**
   * Where a deck lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a deck across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("ppt.placement.export", [PPT_SUBJECT_KIND], "演示稿", read),
  placementPut: refreshMetadata(defineObjectPutAction("ppt.placement.put", [PPT_SUBJECT_KIND], "演示稿", write), afterWrite),
  placementRemove: refreshMetadata(defineObjectRemoveAction("ppt.placement.remove", [PPT_SUBJECT_KIND], "演示稿", write), afterWrite),
  searchEntries: pptSearchActions.entries,
  files: pptSearchActions.files,
  subject: pptSearchActions.subject,
};
export const PPT_ACTION_PERMISSIONS = [...new Set(Object.values(pptActions).flatMap(definition => definition.action.permissions))];
export interface PptActionPorts extends PptStores {
  /** Whether the current text model can be asked; absent means no model in this environment. */
  modelAvailability?(): ActionAvailability;
  /** The full result, so the synchronous `validateResult()` can run inside the write transaction. */
  complete?(prompt: InstructedPrompt, options: { output: PluginModelSchemaOutput; signal?: AbortSignal; beforeDispatch?: () => Promise<void> }): Promise<PluginModelResult>;
  /** Pages documents through Pages' public content actions, with the caller's own authority; absent when Pages is not reachable. */
  listPages?(caller: ActionExecutionContext): Promise<OutlineDocument[]>;
  readPage?(pageId: string, caller: ActionCallContext): Promise<{ title: string; body: string }>;
  promote?(id: string, caller: ActionExecutionContext): ReturnType<typeof promotePpt>;
}
const isBlank = (deck: PptRecord) => deck.slides.length === 1 && !deck.slides[0]!.title && !deck.slides[0]!.bullets.length && !deck.slides[0]!.notes;
/**
 * Slides from an outline join the deck after its pages, or replace them; a deck that is still one blank page is simply filled.
 * `asked` is the version the caller read the deck at (or, without one, the version when the call began): a deck changed since — before
 * the call, or while the text or the model was awaited — is not replaced but added to, so edits the caller never saw and the new slides both stay.
 */
function applyOutline(store: PptStore, input: { id: string; replace?: boolean }, asked: number, outline: PptOutline): { presentation: PptRecord; slide_count: number } {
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
  const project = (caller: ActionCallContext) => { if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目"); return caller.project_id; };
  // The text an outline is made from: what was pasted, or a Pages document as Markdown with its title as the deck title.
  const outlineSource = async (input: OutlineInput, caller: ActionCallContext): Promise<string> => {
    if ((input.text === undefined) === (input.page_id === undefined)) throw pptErrors.invalid("请给出一段文字，或选一篇文档");
    if (input.text !== undefined) return input.text;
    if (!ports.readPage) throw new ActionError("actions.connection_required", "当前项目没有可用的文档内容站，无法读取文档");
    const page = await ports.readPage(input.page_id!, caller);
    const body = page.body.trim();
    return /^#\s/u.test(body) ? body : `# ${page.title}\n\n${body}`;
  };
  const modelAvailability = (): ActionAvailability => ports.modelAvailability ? ports.modelAvailability() : { available: false, code: "actions.connection_required", reason: t.text("ppt.actions.configure-model-first") };
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]): ActionHandlerBinding => ({ capability_id: definition.capability_id, handle: (caller, input) => handle(input as I, retainActionAuthority(caller, { capability_id: definition.capability_id, provider_id: PPT_PLUGIN_ID }, caller.beforeEffect)), ...(availability ? { availability } : {}) });
  const promote = (id: string, caller: ActionExecutionContext) => {
    project(caller);
    if (!ports.promote) throw pptErrors.unavailable("当前环境不能发出成果");
    return ports.promote(id, caller);
  };
  const changedWrite = notifyingWrite(ports);
  const publishable = () => ports.promote ? { available: true as const } : { available: false as const, code: "ppt.unavailable", kind: "conflict" as const, reason: "当前环境不能发出成果" };
  return [
    pptArtifactPreviewHandler,
    bind(pptActions.list, (input, caller) => {
      const ai = modelAvailability(), permitted = pptActions.outlineAi.action.permissions.every(p => caller.permissions.includes(p));
      return ports.read(store => ({ ...store.listPage(input), ai_available: ai.available && permitted,
        ai_unavailable_reason: !permitted ? t.text("ppt.actions.model-unavailable-permission") : ai.available ? null : ai.reason ?? t.text("ppt.actions.configure-model-first") }));
    }),
    bind(pptActions.get, (input) => ports.read(store => ({ presentation: store.get(input.id) }))),
    bind(pptActions.create, (input, caller) => ports.write(caller, store => ({ presentation: store.create(input) }))),
    bind(pptActions.update, (input, caller) => changedWrite(caller, store => ({ presentation: store.update(input.id, input) }))),
    bind(pptActions.delete, (input, caller) => changedWrite(caller, store => { store.delete(input.id); return { ok: true }; })),
    bind(pptActions.export, (input) => ports.read(store => {
      const presentation = deckContent(store.get(input.id));
      return { filename: (presentation.title || t.text("ppt.deck.untitled")).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") + ".json", mime_type: "application/json" as const, content: JSON.stringify(presentation, null, 2) };
    })),
    bind(pptActions.promote, async (input, caller) => await promote(input.id, caller), publishable),
    bind(pptActions.artifactPin, async (input, caller) => { const { artifact, recovered } = await promote(input.subject_id, caller); notify(ports, caller, input.subject_id); return { artifact: { version_uuid: artifact.version_uuid }, recovered }; }, publishable),
    bindArtifactContinue(pptActions.artifactContinue, [PPT_ARTIFACT_TYPE_ID], (artifact, caller) => changedWrite(caller, store => {
      const payload = (artifact.payload ?? {}) as Record<string, unknown>;
      const created = store.create({ title: typeof payload.title === "string" ? payload.title : artifact.title });
      // A version the editor cannot take leaves no empty 演示稿 behind.
      try { store.update(created.id, Object.fromEntries(["description", "color_primary", "color_background", "color_text", "slides"].filter(field => payload[field] !== undefined).map(field => [field, payload[field]]))); }
      catch (error) { store.delete(created.id); throw error; }
      return { surface: PPT_PROJECT_PLUGIN_ID, id: created.id, title: created.title };
    })),
    // A deck moved to another partition is not in this library: the 成果库 asks placement whether it moved (`artifact-library-http.ts`).
    // Slides are compared without the store's stamps, on the deck and on the version alike.
    bindArtifactCompare(pptActions.artifactCompare, PPT_ARTIFACT_TYPE_ID, id => objectOrMissing(() => ports.read(store => deckContent(store.get(id)))),
      (payload, object) => sameArtifactFields(pinnedDeckContent(payload), object, ["title", "description", "color_primary", "color_background", "color_text", "slides"])),
    bind(pptActions.pptx, (input) => ports.read(store => {
      const presentation = store.get(input.id);
      return { filename: pptxFilename(presentation.title || t.text("ppt.deck.untitled")), mime_type: PPTX_MIME_TYPE, content_base64: Buffer.from(buildPptx(presentation)).toString("base64"), slide_count: presentation.slides.length };
    })),
    bind(pptActions.outlinePages, async (input, caller) => {
      const { size, after } = pageWindow(input, pptErrors.invalid);
      const empty = { items: [], next_cursor: null };
      if (!ports.listPages) return { ...empty, unavailable_reason: t.text("ppt.actions.pages-unavailable") };
      let documents: OutlineDocument[];
      try { documents = await ports.listPages(caller); }
      catch (error) { (caller.execution_signal ?? caller.signal)?.throwIfAborted(); return { ...empty, unavailable_reason: error instanceof Error ? error.message : t.text("ppt.actions.pages-unreadable") }; }
      const key = (doc: OutlineDocument) => [doc.updated_at ?? "", doc.id] as const;
      const remaining = documents.filter(doc => !after || comparePageKeys(key(doc), after) > 0);
      remaining.sort((a, b) => comparePageKeys(key(a), key(b)));
      return { ...finishPage(remaining, size, key), unavailable_reason: null };
    }),
    bind(pptActions.outline, async (input, caller) => {
      const asked = input.read_version ?? ports.read(store => store.get(input.id)).version;
      const source = await outlineSource(input, caller);
      caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
      return ports.write(caller, store => applyOutline(store, input, asked, slidesFromMarkdown(source)));
    }),
    bind(pptActions.outlineAi, async (input, caller) => {
      const asked = input.read_version ?? ports.read(store => store.get(input.id)).version;
      const source = await outlineSource(input, caller);
      caller.signal?.throwIfAborted();
      if (!ports.complete) throw new ActionError("actions.connection_required", t.text("ppt.actions.configure-model-first"));
      const result = await ports.complete(instructed(PPT_DRAFT_OUTLINE, fencedMaterials({ text: source }, "PPT_" + randomUUID().replaceAll("-", ""))),
        { output: OUTLINE_OUTPUT, signal: caller.signal, beforeDispatch: caller.beforeEffect });
      caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
      return ports.write(caller, store => {
        result.validateResult();
        if (result.json_invalid) throw pptErrors.invalid(t.text("ppt.actions.invalid-outline") + "\n" + result.text);
        return applyOutline(store, input, asked, result.value as PptOutline);
      });
    }, () => modelAvailability()),
    bind(pptActions.placementExport, input => ports.read(store => store.exportRecord(input.subject.id))),
    bind(pptActions.placementPut, (input, caller) => {
      if (input.kind !== PPT_SUBJECT_KIND) throw pptErrors.invalid("这里只能放演示稿");
      return changedWrite(caller, store => {
        const presentation = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, project_id: presentation.project_id, revision: String(presentation.version) };
      });
    }),
    bind(pptActions.placementRemove, (input, caller) => changedWrite(caller, store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    ...createPptSearchHandlers(ports.read),
  ];
}

/**
 * A pinned version as this plugin's compare reads it (kept inside the plugin: no other package uses it): the store's merge stamps are bookkeeping, not content, so they are left out of
 * the version too (a version holds whatever its writer put there); anything else in it is compared as it is.
 */
function pinnedDeckContent(payload: unknown): unknown {
  const slides = payload && typeof payload === "object" ? (payload as { slides?: unknown }).slides : undefined;
  return Array.isArray(slides) && slides.every(slide => slide && typeof slide === "object") ? deckContent(payload as { slides: PptSlide[] }) : payload;
}
