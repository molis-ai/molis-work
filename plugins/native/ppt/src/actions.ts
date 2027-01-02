import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { InvalidateTopic, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ARTIFACT_PIN_INPUT_SCHEMA, type ArtifactPinResult, actionAvailabilityForCaller, actionAvailabilityReason, ACTION_REFERENCE_SCHEMA, ActionError, bindActionHandler, bindArtifactCompare, bindArtifactContinue, bindArtifactPreview, bindWorkflowContentHandlers, defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactPinAction, defineArtifactPreviewAction, defineFileEntriesAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkflowContentActions, isFixedArtifact, objectOrMissing, retainActionAuthority, sameArtifactFields, searchText, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type InferActionInput, type WorkflowPictures } from "@molis-ai/molis-work-contracts/platform/actions";
import { arraySchema as array, bindTitleDirectoryHandler, bindFileEntriesHandler, bindSearchEntriesHandler, callerProject, collectPagesSync, compareTupleKeys, createActionDefinition, onlyTakesBack, finishMappedPage, isActionError, modelAvailabilityOf, objectSchema as object, PAGE_REQUEST_PROPERTIES, pageWindow, subjectContextPage, workflowStartPage, type ActionShape, withResultItems, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { buildPptx, pptxFilename, PPTX_MIME_TYPE } from "./pptx.js";
import { choiceOf, sameFigures, type ChartReading, type PptCharts } from "./charts.js";
import { PPT_ARTIFACT_SCHEMA_VERSION, PPT_ARTIFACT_TYPE_ID, PPT_PLUGIN_ID, PPT_SUBJECT_KIND, deckContent, isBlank, type OutlineDocument, type PptChart, type PptChartState, type PptFixedDeck, type PptOutline, type PptRecord } from "./contract.js";
import { DEFAULT_PAGE_SIZE, outlineDocumentKey } from "./outline-helpers.js";
import { chartWords } from "./words.js";
import { chartFigure, chartLabel, chartMeasure } from "./visuals.js";
import { color, createInput, fixedDeckContent, id, identity, outlineSlide, pptErrors, slideFields, text, updateInput, version, type PptStore, type PptStores } from "./store.js";

const indexedTopics = ["self", "search"] as const;
const afterWrite = { invalidates: [] } as const;
const read = ["ppt:read"], write = ["ppt:read", "ppt:write"];
const deckTitle = (title: string) => title || t.text("ppt.deck.untitled");

function refreshMetadata<I, O>(definition: ActionDefinition<I, O>, metadata: Pick<ActionDefinition["action"], "invalidates" | "result_subject">): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, ...metadata } };
}

/** `objects: "same"`: only something kept beside the deck moved on, such as a version that was pinned. */
function notify(stores: PptStores, targetId: string, topics: readonly InvalidateTopic[] = indexedTopics, objects?: "same"): void {
  // The notice comes after the commit: once the caller's access has ended the Host refuses it, and the write and its result stand.
  try { stores.ui?.invalidate({ topics, subjects: [{ kind: PPT_SUBJECT_KIND, id: targetId }], ...(objects ? { objects } : {}) }); }
  catch { /* No notice for a caller whose access ended. */ }
}

/** Each of these commands affects one root object. Only a successful commit publishes the recorded change. */
function notifyingWrite(stores: PptStores, topics: readonly InvalidateTopic[] = indexedTopics): PptStores["write"] {
  return async run => {
    let changedId: string | undefined;
    const result = await stores.write(store => run(store.recording(changed => { changedId = changed; })));
    if (changedId !== undefined) notify(stores, changedId, topics);
    return result;
  };
}

/** A deck is a workflow content station: it hands its outline on as Markdown and turns Markdown it receives into slides. */
const station = defineWorkflowContentActions({ id: "ppt", title: "演示稿", icon: "image", create: { title: "演示稿", title_text: { key: "ppt.create.kind-title" } }, subject_kind: PPT_SUBJECT_KIND,
  read_permissions: read, write_permissions: write });
/** A station always makes a new deck, and its shared answer names no version: it is taken back only while the deck is as it was made. */
const stationMade = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> =>
  ({ ...definition, action: { ...definition.action, undo: { capability_id: "ppt.restore", input: { id: "subject.id" } } } });
export const pptContentActions = {
  ...station,
  receive: stationMade(refreshMetadata(station.receive, afterWrite)),
  create: stationMade(refreshMetadata(station.create!, { invalidates: indexedTopics, result_subject: { id: "subject.id" } })),
};

/**
 * The deck as an outline: one `##` per slide, its bullets, its chart as a table, notes as a quote. A picture goes with its bytes only where
 * it is shown (`pictures`); a reader of text gets its words.
 */
export function pptMarkdown(record: PptOutline & { description: string; slides: readonly Partial<Pick<PptFixedDeck["slides"][number], "image" | "chart">>[] }, pictures = false): string {
  const lines = [`# ${record.title}`];
  if (record.description) lines.push("", record.description);
  for (const slide of record.slides) {
    lines.push("", `## ${slide.title}`);
    for (const bullet of slide.bullets) lines.push(`- ${bullet}`);
    if (slide.image) lines.push("", `![${slide.image.alt.replace(/[[\]\r\n]+/gu, " ")}]${pictures ? `(data:${slide.image.media_type};base64,${slide.image.data})` : ""}`);
    if (slide.chart) lines.push("", ...chartTable(slide.chart));
    if (slide.notes) lines.push("", ...slide.notes.split(/\r?\n/u).map(line => `> ${line}`));
  }
  return lines.join("\n") + "\n";
}

function chartTable(chart: PptChart): string[] {
  const words = chartWords(), cell = (value: string) => value.replace(/\|/gu, "\\|").replace(/\s*[\r\n]+\s*/gu, " ");
  return [`${chart.title.trim() ? `**${chart.title}** · ` : ""}${chartMeasure(chart, words)}`, "", `| ${cell(chart.source.group.title)} | ${cell(chart.source.value?.title ?? words.rows)} |`, "| --- | ---: |",
    ...chart.points.map(point => `| ${cell(chartLabel(point, words))} | ${chartFigure(point.value, words)} |`)];
}

/**
 * Slides from an outline someone hands over (a document, a spark): `#`/`##` headings start slides, list items and
 * short lines become bullets, quotes become speaker notes. Without headings, paragraphs are grouped six bullets a slide.
 * Only the line's own marker (heading `#`, list `-`/`1.`, task `[ ]`, quote `>`) is read as structure; the text after it is kept as written.
 * The title is the outline's `#` heading, else `fallbackTitle`; empty when neither has one, and the store then names the deck as untitled.
 */
export function slidesFromMarkdown(markdown: string, fallbackTitle = ""): PptOutline {
  const clean = (value: string) => value.trim();
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  let title = "";
  const slides: { title: string; bullets: string[]; notes: string[]; headed: boolean }[] = [];
  let current: { title: string; bullets: string[]; notes: string[]; headed: boolean } | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^(#{1,3})(?:\s+(.*))?$/u.exec(line);
    if (heading) {
      const headingText = clean(heading[2] ?? "");
      if (heading[1] === "#" && !title && !slides.length) { title = headingText; continue; }
      current = { title: headingText, bullets: [], notes: [], headed: true };
      slides.push(current);
      continue;
    }
    if (!current) { current = { title: "", bullets: [], notes: [], headed: false }; slides.push(current); }
    if (line.startsWith(">")) { current.notes.push(clean(line.replace(/^>\s?/u, ""))); continue; }
    const bullet = clean(line.replace(/^([-*+]|\d+[.)])\s+/u, "").replace(/^\[[ xX]\]\s+/u, ""));
    if (!bullet) continue;
    if (!current.headed && current.bullets.length >= 6) { current = { title: "", bullets: [], notes: [], headed: false }; slides.push(current); }
    current.bullets.push(bullet);
  }
  const chosen = slides.filter(slide => slide.title || slide.bullets.length || slide.notes.length);
  if (!chosen.length) throw pptErrors.invalid("Outline source has no slide content", { key: "ppt.outline.empty-text" });
  return { title: title || fallbackTitle,
    slides: chosen.map(slide => ({ title: slide.title, bullets: slide.bullets, notes: slide.notes.join("\n") })) };
}

export function createPptContentHandlers(stores: PptStores): ActionHandlerBinding[] {
  const receive = notifyingWrite(stores);
  const made = (deck: PptRecord) => ({ subject: { kind: PPT_SUBJECT_KIND, id: deck.id }, title: deckTitle(deck.title) });
  return bindWorkflowContentHandlers(pptContentActions, {
    list: (request, caller) => stores.read(store => workflowStartPage(store.list().map(deck => ({ item_id: deck.id, title: deckTitle(deck.title), caption: t.text("ppt.slides.count", { count: deck.slides.length }), at: deck.updated_at })), request, 100, caller)),
    read: ({ item_id }) => stores.read(store => { const deck = store.fixed(item_id); return { title: deckTitle(deck.title), body: pptMarkdown(deck), source: t.text("ppt.create.kind-title") }; }),
    receive: ({ title, body, request_id }) => receive(store => {
      const outline = slidesFromMarkdown(body, title);
      return made(store.receive(request_id, outline.title, outline.slides));
    }),
    create: ({ title, request_id }) => stores.write(store => made(store.createOnce(title, request_id))),
  });
}

const subjectReader = defineSubjectContextAction("ppt.subject.read", PPT_SUBJECT_KIND, "presentation", read);
const searchEntries = defineSearchEntriesAction("ppt.search.entries", [{ kind: PPT_SUBJECT_KIND, title: "Presentation", title_text: { key: "ppt.create.kind-title" }, surface: PPT_PLUGIN_ID, glyph: "note", watchable: true }], "presentations", read);

/** PPT's part in the system search: title, description and every slide's title, bullets and notes. */
const pptSearchActions = {
  /** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
  entries: { ...searchEntries, action: { ...searchEntries.action, search_source: { ...searchEntries.action.search_source!, refresh: { revalidate_on_visible: true } } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each deck; its preview is the outline `subject` reads. */
  files: defineFileEntriesAction("ppt.files.entries", [{ kind: PPT_SUBJECT_KIND, title: "演示稿", surface: PPT_PLUGIN_ID }], "演示稿", read),
};

function pptSearchContent(presentation: PptRecord): string {
  return [presentation.description, ...[...presentation.slides].sort((a, b) => a.order - b.order)
    .map(slide => [slide.title, ...slide.bullets, slide.image?.alt, ...(slide.chart ? chartTable(slide.chart) : []), slide.notes].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n");
}

function createPptSearchHandlers(withStore: <T>(run: (store: PptStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindFileEntriesHandler(pptSearchActions.files, () => withStore(store => store.list().map(presentation => ({
      subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: deckTitle(presentation.title), folder: [],
      media_type: "text/markdown", size: null, updated_at: presentation.updated_at, open: { surface: PPT_PLUGIN_ID, id: presentation.id } })))),
    bindSearchEntriesHandler(pptSearchActions.entries, () => withStore(store => store.list().map(presentation => ({
      subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: deckTitle(presentation.title), summary: searchText(presentation.description, 400),
      updated_at: presentation.updated_at, content: "context" as const, open: { surface: PPT_PLUGIN_ID, id: presentation.id } })))),
    bindActionHandler(pptSearchActions.subject, (input, caller) => withStore(store => {
      let presentation: PptRecord;
      try { presentation = store.get(input.subject_id); }
      catch (error) {
        if (errorCode(error) === "ppt.not_found") throw pptErrors.not_found("Presentation subject not found", { key: "ppt.error.not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: deckTitle(presentation.title),
        content: pptSearchContent(presentation), open: { surface: PPT_PLUGIN_ID, id: presentation.id } }, input, caller);
    })),
  ];
}

const outlineSchema = {
  ...object({ title: text, slides: { ...array(outlineSlide), minItems: 1 } }), additionalProperties: false,
} as const;
const OUTLINE_OUTPUT: PluginModelSchemaOutput = { name: "ppt_outline", schema: outlineSchema };
const { image: _image, chart: _chart, ...slideWords } = slideFields;
const storedSlide = { ...slideWords, order: { type: "integer" } } as const;
const nullableFigure = { type: ["string", "null"] } as const, chartColumn = object({ key: text, title: text });
const chartFields = { points: array(object({ label: text, value: nullableFigure, rest: { type: "integer", minimum: 1 } }, ["label", "value"])), total: nullableFigure,
  source: object({ table: object({ provider_id: id, item_id: id, title: text }), group: chartColumn, value: { anyOf: [{ type: "null" }, chartColumn] } }, ["group", "value"]), taken_at: text } as const;
const pixels = { type: "integer", minimum: 1 } as const;
const slide = object({ ...storedSlide, image: object({ id, alt: text, width: pixels, height: pixels }), chart: object({ title: text, ...chartFields }), added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 }, copy_of: text }, Object.keys(storedSlide));
const recordFields = { id, project_id: id, title: text, description: text, color_primary: color, color_background: color, color_text: color,
  slides: array(slide), created_at: text, updated_at: text, version };
const record = object(recordFields);
const fixedOrdinal = { type: "integer", minimum: 0 } as const;
const revision = { ...version, description: "The deck's new version, which ppt.restore takes back. Absent when nothing changed." } as const;
const changed = object({ presentation: record, revision }, ["presentation"]);
type Changed = { presentation: PptRecord; revision?: number };
const pageSource = { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } as const;
const outlineInput = { ...object({ ...identity, read_version: version, text: { ...text, minLength: 1 },
  page_id: { ...id, maxLength: 200 }, page_source: pageSource, replace: { type: "boolean" } }, ["id"]),
  oneOf: [{ required: ["text"] }, { required: ["page_id"] }],
  not: { required: ["text", "page_source"] },
} as const;
/** Select a single source. Only the local write also accepts the outline just reviewed. */
type OutlineInput = InferActionInput<typeof outlineInput>;
// The local write can take the exact slides already reviewed, without sending the material to the model again.
const applyInput = { ...outlineInput, properties: { ...outlineInput.properties, draft: outlineSchema },
  oneOf: [...outlineInput.oneOf, { required: ["draft"] }],
  not: { anyOf: [outlineInput.not, { required: ["draft", "page_source"] }] },
} as const;
const deckResult = { result_subject: { id: "presentation.id", revision: "presentation.version" } } as const;
const takenBack = { undo: { capability_id: "ppt.restore", input: { id: "presentation.id", version: "revision" } } } as const;
const recordChange = { invalidates: indexedTopics, ...deckResult }, deckChange = { ...afterWrite, ...deckResult, ...takenBack };
const pageRequest = object(PAGE_REQUEST_PROPERTIES, []);
/** One table column a chart can use, and the choice of table a chart is drawn from. */
const tableChoice = { provider_id: id, item_id: id, group_by: id, value: { type: ["string", "null"], minLength: 1 } } as const;
const documentPage = object({ next_cursor: PAGE_REQUEST_PROPERTIES.cursor, items: array(object({ id, title: text, updated_at: { type: ["string", "null"] }, page_source: pageSource, provider_title: text })), unavailable_reason: { type: ["string", "null"] } }, ["items", "next_cursor", "unavailable_reason"]);
/** Picture bytes are for the page that shows or places them; a model would only be handed long Base64. */
const forPeople = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, audiences: ["user", "workflow"] } });
const commandRefresh: Readonly<Record<string, Pick<ActionDefinition["action"], "invalidates" | "result_subject" | "undo">>> = {
  create: { ...recordChange, result_subject: { ...deckResult.result_subject, made: true }, ...takenBack }, outline: { ...recordChange, ...takenBack }, outline_ai: recordChange,
  update: deckChange, "images.add": deckChange, "charts.set": deckChange,
  delete: { ...afterWrite, undo: { capability_id: "ppt.restore", input: { id: "presentation_id", version: "version" } } }, restore: { ...afterWrite, result_subject: false },
  // The same figures read again leave the deck as it was: a refresh says a new version only when it wrote one.
  "charts.refresh": { ...afterWrite, ...takenBack, result_subject: { id: "presentation.id", revision: "revision" } },
};
/** The figures of a chart are another plugin's table, and an outline or a picture comes out of its document. */
const READS_OTHERS = new Set(["preview", "preview_ai", "outline", "outline_ai", "outline_pages", "images.sources", "charts.tables", "charts.read", "charts.set", "charts.check", "charts.refresh"]);
/** They wait for a model, another plugin or the version store, so they do not hold the project's queue. */
const CONCURRENT = new Set(["preview", "preview_ai", "outline", "outline_ai", "charts.set", "charts.refresh"]);
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]) =>
  // An action that waits on a model or cross-plugin read discloses cost (when metered) and runs beside the serial queue.
  createActionDefinition<InferActionInput<S>, O>(`ppt.${name}`, operation, { title, description, ...commandRefresh[name], ...(READS_OTHERS.has(name) ? { reads_project: true as const } : {}), ...(name === "delete" ? { deletes: true as const, removes_subject: true as const } : {}), ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: [PPT_SUBJECT_KIND], input_schema: input, output_schema: output, permissions, ...(CONCURRENT.has(name) ? { scheduling: "concurrent" as const } : {}) });
const artifactPin = defineArtifactPinAction("ppt.artifacts.pin", PPT_SUBJECT_KIND, "演示稿", [...write, "artifact:write"]);
/** The shared pin, plus the version the person saw: the figures they were shown are the ones kept, or nothing is. */
const pinInput = { ...ARTIFACT_PIN_INPUT_SCHEMA, properties: { ...ARTIFACT_PIN_INPUT_SCHEMA.properties, read_version: version } } as const;

export const pptActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: defineArtifactPreviewAction("ppt.artifacts.preview", "演示稿", read),
  /** Pins the current revision on the spot: the page's own save, a Goal handing it in (A5), an agent or an outside client. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, ...afterWrite, scheduling: "concurrent" as const, input_schema: pinInput,
    description: artifactPin.action.description + " With read_version, pin only if the deck is still at that version." } } as ActionDefinition<InferActionInput<typeof pinInput>, ArtifactPinResult>,
  /** Whether a pinned version still matches the ppt object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("ppt.artifacts.compare", "演示稿", read),
  /** 「从这一版继续」 (A4b): a new 演示稿 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: refreshMetadata(defineArtifactContinueAction("ppt.artifacts.continue", "演示稿", write, { item_kind: PPT_SUBJECT_KIND, artifact_types: [{ artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION }] }), afterWrite),
  list: withResultItems(define<Page<PptRecord & { fixed_ordinal: number }> & { ai_available: boolean; ai_unavailable_reason: string | null }>()("list", "演示稿列表", "Page through presentations and their latest fixed version numbers. Check whether AI outlines are available. A fixed_ordinal of zero means no fixed version.", "query", object(PAGE_REQUEST_PROPERTIES, []),
    object({ items: array(object({ ...recordFields, fixed_ordinal: fixedOrdinal })), next_cursor: PAGE_REQUEST_PROPERTIES.cursor, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })), { list: "items", id: "id", title: "title" }),
  get: define<{ presentation: PptRecord; fixed_ordinal: number }>()("get", "读取演示稿", "Read a presentation’s slides, colors and edit version. The separate fixed_ordinal identifies the latest fixed version, or zero if none.", "query", object({ id }), object({ presentation: record, fixed_ordinal: fixedOrdinal })),
  create: define<Changed>()("create", "新建演示稿", "Create a presentation with one blank slide.", "local_write", createInput, changed),
  update: define<Changed>()("update", "编辑演示稿", "Update specific fields or replace the slides. To duplicate a slide at the current read_version, add a new entry with duplicate_from set to the source slide ID. A slide keeps its picture and chart when image and chart are left out; null removes them. Supply read_version and the IDs of edited slides to keep concurrent changes. When both sides edited a slide, keep both copies. With read_version alone, every difference counts as an edit.", "local_write", updateInput, changed),
  delete: define<{ ok: true; presentation_id: string; version: number; title: string }>()("delete", "删除演示稿", "Delete the editable presentation. ppt.restore brings it back within 30 days, with the presentation_id and version returned here. Its fixed versions remain in Artifacts. For a new presentation, pass discard_version from creation to refuse deletion after changes.", "local_write", object({ ...identity, discard_version: version }, ["id"]), object({ ok: { const: true }, presentation_id: id, version, title: text })),
  restore: onlyTakesBack(define<{ presentation?: PptRecord }>()("restore", "撤销对演示稿的改动", "Take back the last change of a presentation, its creation or its deletion, with its id and the version that change returned. Refused when the presentation changed since. Without version, only a creation is taken back. Returns nothing when taking back its creation deleted it.", "local_write", object({ ...identity, version }, ["id"]), object({ presentation: record }, []))),
  export: define<{ filename: string; mime_type: "application/json"; content: string }>()("export", "导出演示稿 JSON", "Return the saved presentation as JSON with its filename and MIME type. Use ppt.pptx for a PowerPoint file.", "query", object(identity, ["id"]), object({ filename: text, mime_type: { const: "application/json" }, content: text })),
  pptx: define<{ filename: string; mime_type: typeof PPTX_MIME_TYPE; content_base64: string; slide_count: number }>()("pptx", "导出 PowerPoint 文件",
    "Export the saved presentation as a Base64 PowerPoint file with slide titles, bullets, speaker notes, colors, pictures and charts. Charts carry the figures the deck shows now; refresh them first for newer ones.", "query", object(identity, ["id"]),
    object({ filename: text, mime_type: { const: PPTX_MIME_TYPE }, content_base64: text, slide_count: { type: "integer", minimum: 1 } })),
  preview: forPeople(define<PptOutline>()("preview", "预览大纲", "Preview local slides from text or one readable document without changing the deck.",
    "query", outlineInput, outlineSchema, write)),
  previewAi: forPeople(define<PptOutline>()("preview_ai", "用 AI 预览大纲", "Send text or one readable document to the configured model and return the slide outline without changing the deck.",
    "query", outlineInput, outlineSchema, [...write, "model:invoke"], { cost: "metered" })),
  outline: define<Changed & { slide_count: number }>()("outline", "按文字生成大纲",
    "Make slides locally from text or a document, or apply the reviewed outline in draft. Pass the document's id as page_id together with its page_source from ppt.outline_pages. Only a single available reader permits page_id alone. A leading # heading supplies a title only for an untitled deck. Other #, ## and ### headings start slides. Lists become bullets and quotes become speaker notes. Without headings, group six points per slide. Append by default. A requested replacement appends instead if the deck changed since read_version.", "local_write",
    applyInput, object({ presentation: record, slide_count: { type: "integer", minimum: 1 }, revision }, ["presentation", "slide_count"])),
  outlineAi: define<{ presentation: PptRecord; slide_count: number }>()("outline_ai", "AI 整理成大纲",
    "Send pasted text or one readable document to the configured text model. Pass the document's id as page_id together with its page_source from ppt.outline_pages. Only a single available reader permits page_id alone. Append the new slides unless replacement was requested and the deck is still current. Pass read_version to protect concurrent edits. An invalid outline returns the full reply and leaves the deck unchanged.", "local_write",
    outlineInput, object({ presentation: record, slide_count: { type: "integer", minimum: 1 } }), [...write, "model:invoke"], { cost: "metered" }),
  outlinePages: define<Page<OutlineDocument> & { unavailable_reason: string | null }>()("outline_pages", "可做成大纲的文档",
    "Page through documents available for an outline under the caller’s permissions. Use id and page_source together to select a document. If no document provider is available or access is missing, return an empty list and the reason.", "query", object(PAGE_REQUEST_PROPERTIES, []),
    documentPage, read),
  imageSources: define<DocumentPage>()("images.sources", "可取图片的文档", "Page through documents whose embedded pictures can be put on a slide, under the caller’s permissions. If there are none, return an empty list and the reason.", "query", pageRequest, documentPage, read),
  imagesIn: forPeople(define<WorkflowPictures>()("images.document", "读取文档里的图片", "Read the pictures embedded in one document from ppt.images.sources, as Base64 with their captions. linked counts the ones shown from a web address, which are not fetched.", "query",
    object({ page_id: { ...id, maxLength: 200 }, page_source: pageSource }, ["page_id"]), object({ title: text, pictures: array(object({ alt: text, media_type: text, data: text })), linked: { type: "integer", minimum: 0 } }), read)),
  addImage: define<Changed>()("images.add", "给幻灯片放图片", "Put a PNG, JPEG or GIF picture on one slide, replacing its picture. Send the bytes as Base64 and say in alt what it shows. Turn a JPEG that is upright only by its EXIF data before sending it. The bytes are kept with the deck.", "local_write",
    object({ ...identity, slide_id: id, data_base64: id, alt: text }, ["id", "slide_id", "data_base64"]), changed),
  readImage: forPeople(define<{ media_type: string; data_base64: string }>()("images.read", "读取幻灯片图片", "Read one picture of a deck as Base64 with its media type. image_id is the id in the slide's image.", "query",
    object({ id, image_id: id }), object({ media_type: text, data_base64: text }), read)),
  chartTables: define<DocumentPage>()("charts.tables", "可做图表的数据表", "Page through tables a chart can be drawn from, under the caller’s permissions. For a chart use the item's id as item_id and page_source.provider_id as provider_id. If there are none, return an empty list and the reason.", "query",
    pageRequest, documentPage, read),
  readChart: define<ChartReading>()("charts.read", "预览图表数据", "Read a table's columns, and with group_by, a column key, the figures a chart would show: the rows counted or the numeric column value added up for each value of that column. Changes nothing.", "query",
    object(tableChoice, ["provider_id", "item_id"]), object({ title: text, columns: array(object({ key: text, title: text, numeric: { type: "boolean" } })), chart: { anyOf: [{ type: "null" }, object(chartFields)] } }), read),
  setChart: define<Changed>()("charts.set", "给幻灯片放图表", "Draw a chart on one slide from a table, replacing its chart. group_by is the column whose values become the bars; value is the numeric column to add up, or null to count rows. The figures are read once and stay until ppt.charts.refresh.", "local_write",
    object({ ...identity, slide_id: id, ...tableChoice, title: text }, ["id", "slide_id", "provider_id", "item_id", "group_by"]), changed),
  checkCharts: define<{ charts: { slide_id: string; state: PptChartState }[] }>()("charts.check", "核对图表数据", "Compare every chart of a deck with its table without changing the deck. current: they agree. changed: the table has newer figures. missing: the table or a column is gone. stopped: its plugin cannot be asked. unread: reading failed. detached: the chart came from a fixed version or a copy without its table.", "query",
    object({ id }), object({ charts: array(object({ slide_id: text, state: { enum: ["current", "changed", "missing", "stopped", "unread", "detached"] } })) }), read),
  refreshCharts: define<Changed>()("charts.refresh", "刷新图表数据", "Read the latest figures for one slide's chart, or for every chart of the deck without slide_id. Titles, words and layout stay. Fixed versions keep the figures they were fixed with.", "local_write",
    object({ ...identity, slide_id: id }, ["id"]), changed),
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

type DocumentPage = Page<OutlineDocument> & { unavailable_reason: string | null };

export interface PptActionPorts extends PptStores {
  /** Whether the current text model can be asked; absent means no model in this environment. */
  modelAvailability?(): ActionAvailability;
  /** The full result, so the synchronous `validateResult()` can run inside the write transaction. */
  complete?(prompt: PromptCall, options: { output: PluginModelSchemaOutput; signal?: AbortSignal; beforeDispatch?: () => Promise<void> }): Promise<PluginModelResult>;
  /** Discover and read content with the caller's own authority. */
  listPages?(caller: ActionExecutionContext): Promise<OutlineDocument[]>;
  readPage?(pageId: string, caller: ActionCallContext, source?: OutlineDocument["page_source"]): Promise<{ title: string; body: string }>;
  /** The documents that can hand out their pictures, and the pictures of one. */
  listPictureSources?(caller: ActionExecutionContext): Promise<OutlineDocument[]>;
  readPictures?(pageId: string, source?: OutlineDocument["page_source"]): Promise<WorkflowPictures>;
  /** The tables a chart can be drawn from, and their figures. */
  listTables?(caller: ActionExecutionContext): Promise<OutlineDocument[]>;
  charts?: PptCharts;
  fixed?: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "latest">;
}

/** A deck with the version this call wrote. */
function written(store: PptStore, presentation: PptRecord): Changed {
  const revision = store.wrote.get(presentation.id);
  return { presentation, ...(revision === undefined ? {} : { revision }) };
}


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

/** One page of what other plugins offer, newest first; `none` when nothing offers it, `unreadable` when asking failed. */
async function listed(list: PptActionPorts["listPages"], input: InferActionInput<typeof pageRequest>, caller: ActionExecutionContext, none: string, unreadable: string): Promise<DocumentPage> {
  const { size, after } = pageWindow(input, DEFAULT_PAGE_SIZE, ["string", "string"] as const, reason => {
    throw pptErrors.invalid(reason === "page_size" ? "Page size is not a safe integer" : "Page cursor is not valid", { key: "common.error.invalid" });
  });
  const empty = { items: [], next_cursor: null };
  if (!list) return { ...empty, unavailable_reason: none };
  let documents: OutlineDocument[];
  try { documents = await list(caller); }
  catch (error) {
    (caller.execution_signal ?? caller.signal)?.throwIfAborted();
    return { ...empty, unavailable_reason: isActionError(error, "actions.forbidden") ? none : unreadable };
  }
  const key = (doc: OutlineDocument) => [doc.updated_at ?? "", outlineDocumentKey(doc)] as const;
  const remaining = documents.filter(doc => !after || compareTupleKeys(key(doc), after, true) > 0);
  remaining.sort((a, b) => compareTupleKeys(key(a), key(b), true));
  return { ...finishMappedPage(remaining, size, key), unavailable_reason: null };
}

const titled = ({ points, total, source, taken_at }: Omit<PptChart, "title">, title: string): PptChart => ({ title, points, total, source, taken_at });
/** What a chart is called until the person names it: what it adds up, by what. */
const defaultChartTitle = ({ source }: Omit<PptChart, "title">): string => t.text("ppt.chart.default-title", { value: source.value?.title ?? t.text("ppt.chart.rows"), group: source.group.title });

/** The data file: the deck with each picture's bytes in place, and of a chart its figures and columns, without which table they are from. */
function exportedDeck(deck: PptRecord, fixed: PptFixedDeck) {
  return { ...deck, slides: deck.slides.map(({ image: _image, chart, ...slide }, index) => {
    const image = fixed.slides[index]!.image;
    return { ...slide, ...(image ? { image } : {}), ...(chart ? { chart: { title: chart.title, points: chart.points, total: chart.total, taken_at: chart.taken_at, group: chart.source.group.title, value: chart.source.value?.title ?? null } } : {}) };
  }) };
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
  const readVersion = (input: OutlineInput) => {
    const current = ports.read(store => store.get(input.id)).version;
    return input.read_version ?? current;
  };
  const draftWithModel = async (input: OutlineInput, source: string, caller: ActionExecutionContext) => {
    caller.signal?.throwIfAborted();
    if (!ports.complete) throw new ActionError("actions.model_required", "No text model for the slide outline", { text_key: "common.error.model-required" });
    const result = await ports.complete({ prompt_id: "ppt.draft-outline", data: "", materials: { source: input.page_id === undefined ? "text" : "page", text: source } },
      { output: OUTLINE_OUTPUT, signal: caller.signal, beforeDispatch: caller.beforeEffect });
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    return () => {
      result.validateResult();
      // An outline that does not fit is refused with the whole answer kept; one cut short says so (the shared error words), not a bad format.
      if (result.json_invalid) throw pptErrors.invalid(result.truncated ? "The slide outline reached the model output limit." : "The model returned an invalid slide outline.",
        { key: result.truncated ? "common.error.model-output-truncated" : "ppt.actions.invalid-outline" },
        { json_invalid: true, text: result.text, ...(result.truncated ? { truncated: true } : {}) });
      return result.value as PptOutline;
    };
  };
  const modelAvailability = (): ActionAvailability => ports.modelAvailability?.() ?? modelAvailabilityOf(undefined, "No text model for the slide outline");
  const withAuthority = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>, availability?: ActionHandlerBinding["availability"]) =>
    bindActionHandler(definition, (input, caller) => handle(input, retainActionAuthority(caller,
      { capability_id: definition.capability_id, provider_id: PPT_PLUGIN_ID }, caller.beforeEffect)), availability ? { availability } : undefined);
  const { fixed } = ports;
  const kept = fixed && ((uuid: string) => fixed.readJson(uuid, PPT_ARTIFACT_TYPE_ID));
  const pin = async ({ subject_id: targetId, read_version: seen }: InferActionInput<typeof pinInput>, caller: ActionExecutionContext): Promise<ArtifactPinResult> => {
    callerProject(caller);
    if (!fixed) throw pptErrors.unavailable("Cannot pin a presentation without the fixed version service", { key: "ppt.error.fixed-unavailable" });
    const { presentation, content } = ports.read(store => ({ presentation: store.get(targetId), content: store.fixed(targetId) }));
    if (seen !== undefined && presentation.version !== seen) throw pptErrors.seen_changed("The deck changed after the caller read it", { key: "ppt.error.seen-changed" });
    const { version: pinned, created } = await fixed.fix({ object_kind: PPT_SUBJECT_KIND, object_id: targetId, source_revision: String(presentation.version),
      artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION,
      title: presentation.title, content: { json: content } });
    if (created) notify(ports, targetId, ["self"], "same");
    return { artifact: { version_uuid: pinned.version_uuid }, ordinal: pinned.ordinal, recovered: !created };
  };
  const changedWrite = notifyingWrite(ports);
  const charts = (): PptCharts => {
    if (!ports.charts) throw pptErrors.chart_source_stopped("No plugin offers tables for a chart", { key: "ppt.chart.no-tables" });
    return ports.charts;
  };
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "ppt.unavailable", kind: "conflict" as const,
    reason: "Cannot pin a presentation without the fixed version service", text_key: "ppt.error.fixed-unavailable" };
  return [
    bindArtifactPreview(pptActions.artifactPreview, PPT_ARTIFACT_TYPE_ID, (artifact, value) => {
      const deck = fixedDeckContent(value);
      return { media_type: "text/markdown", text: pptMarkdown({ ...deck, title: deck.title || artifact.title || t.text("ppt.deck.untitled") }, true) };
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
    withAuthority(pptActions.get, ({ id: deckId }) => ({ presentation: ports.read(store => store.get(deckId)),
      fixed_ordinal: fixed?.latest(PPT_SUBJECT_KIND, [deckId]).get(deckId)?.ordinal ?? 0 })),
    withAuthority(pptActions.create, (input) => ports.write(store => written(store, store.create(input)))),
    withAuthority(pptActions.update, (input) => changedWrite(store => written(store, store.update(input.id, input)))),
    withAuthority(pptActions.delete, (input) => changedWrite(store => { const { title } = store.get(input.id); return { ok: true, presentation_id: input.id, version: store.delete(input.id, input.discard_version), title }; })),
    withAuthority(pptActions.restore, (input) => changedWrite(store => { const presentation = store.restore(input.id, input.version); return presentation ? { presentation } : {}; })),
    withAuthority(pptActions.export, input => ports.read(store => {
      const presentation = exportedDeck(deckContent(store.get(input.id)), store.fixed(input.id));
      return { filename: deckTitle(presentation.title).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") + ".json", mime_type: "application/json" as const, content: JSON.stringify(presentation, null, 2) };
    })),
    withAuthority(pptActions.artifactPin, pin, publishable),
    bindArtifactContinue(pptActions.artifactContinue, [PPT_ARTIFACT_TYPE_ID], (artifact, _caller, value, requestId) => {
      if (!isFixedArtifact(artifact))
        throw pptErrors.invalid("Continuing a presentation requires a fixed version", { key: "ppt.error.fixed-required" });
      const deck = fixedDeckContent(value);
      return changedWrite(store => {
        const copy = store.copyDeck(deck, requestId, artifact.version_uuid);
        return { surface: PPT_PLUGIN_ID, id: copy.id, title: copy.title };
      });
    }, kept),
    bindArtifactCompare(pptActions.artifactCompare, PPT_ARTIFACT_TYPE_ID,
      deckId => objectOrMissing(() => ports.read(store => store.fixed(deckId))),
      (value, current) => sameArtifactFields(fixedDeckContent(value), current, ["title", "description", "color_primary", "color_background", "color_text", "slides"]), undefined, kept),
    withAuthority(pptActions.pptx, input => ports.read(store => {
      const presentation = store.get(input.id);
      return { filename: pptxFilename(deckTitle(presentation.title)), mime_type: PPTX_MIME_TYPE, content_base64: Buffer.from(buildPptx({ ...store.fixed(input.id), updated_at: presentation.updated_at })).toString("base64"), slide_count: presentation.slides.length };
    })),
    withAuthority(pptActions.outlinePages, (input, caller) => listed(ports.listPages, input, caller, t.text("ppt.actions.pages-unavailable"), t.text("ppt.actions.pages-unreadable"))),
    withAuthority(pptActions.imageSources, (input, caller) => listed(ports.listPictureSources, input, caller, t.text("ppt.image.no-documents"), t.text("ppt.actions.pages-unreadable"))),
    withAuthority(pptActions.imagesIn, async ({ page_id, page_source }) => {
      if (!ports.readPictures) throw new ActionError("actions.unavailable", "No document hands out its pictures", { text_key: "ppt.image.no-documents" });
      return ports.readPictures(page_id, page_source);
    }),
    withAuthority(pptActions.addImage, (input) => changedWrite(store => written(store, store.addPicture(input.id, input.slide_id, input.data_base64, input.alt ?? "")))),
    withAuthority(pptActions.readImage, input => ports.read(store => { const { media_type, data } = store.picture(input.id, input.image_id); return { media_type, data_base64: data }; })),
    withAuthority(pptActions.chartTables, (input, caller) => listed(ports.listTables, input, caller, t.text("ppt.chart.no-tables"), t.text("ppt.chart.tables-unreadable"))),
    withAuthority(pptActions.readChart, (input, caller) => charts().read(input, caller.signal)),
    withAuthority(pptActions.setChart, async ({ id: deckId, slide_id, title, ...choice }, caller) => {
      const { chart } = await charts().read(choice, caller.signal);
      return changedWrite(store => written(store, store.setCharts(deckId, new Map([[slide_id, { chart: titled(chart!, title?.trim() || defaultChartTitle(chart!)) }]]))));
    }),
    withAuthority(pptActions.checkCharts, async ({ id: deckId }, caller) => {
      const slides = ports.read(store => store.get(deckId)).slides.flatMap(({ id, chart }) => chart ? [{ id, chart }] : []);
      const compared: { slide_id: string; state: PptChartState }[] = [];
      for (const { id, chart } of slides) compared.push({ slide_id: id, state: ports.charts ? await ports.charts.compare(chart, caller.signal) : "stopped" });
      return { charts: compared };
    }),
    withAuthority(pptActions.refreshCharts, async ({ id: deckId, slide_id }, caller) => {
      const deck = ports.read(store => store.get(deckId)), slides = deck.slides.flatMap(({ id, chart }) => chart && (!slide_id || id === slide_id) ? [{ id, chart }] : []);
      if (slide_id && !slides.length) throw pptErrors.not_found("The slide has no chart", { key: "ppt.error.slide-gone" });
      const fresh = new Map<string, { chart: PptChart; expected: PptChart }>();
      for (const { id, chart } of slides) {
        const choice = choiceOf(chart);
        if (!choice && !slide_id) continue;
        if (!choice) throw pptErrors.chart_source_missing("The chart came without its table", { key: "ppt.chart.detached-refresh" });
        const now = (await charts().read(choice, caller.signal)).chart!;
        // The same figures read again leave the slide, and what is fixed from it, as they are.
        if (!sameFigures(now, chart)) fresh.set(id, { chart: titled(now, chart.title), expected: chart });
      }
      // A chart changed while its figures were read keeps that change, so nothing may be written.
      return fresh.size ? changedWrite(store => written(store, store.setCharts(deckId, fresh))) : { presentation: deck };
    }),
    withAuthority(pptActions.preview, async (input, caller) => {
      readVersion(input);
      const source = await outlineSource(input, caller);
      caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
      return slidesFromMarkdown(source);
    }),
    withAuthority(pptActions.previewAi, async (input, caller) => {
      readVersion(input);
      const source = await outlineSource(input, caller);
      const validated = await draftWithModel(input, source, caller);
      return validated();
    }, caller => actionAvailabilityForCaller(caller, modelAvailability())),
    withAuthority(pptActions.outline, async (input, caller) => {
      const asked = readVersion(input);
      const draft = input.draft ?? slidesFromMarkdown(await outlineSource(input, caller));
      caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
      return ports.write(store => {
        const { presentation, slide_count } = applyOutline(store, input, asked, draft);
        return { ...written(store, presentation), slide_count };
      });
    }),
    withAuthority(pptActions.outlineAi, async (input, caller) => {
      const asked = readVersion(input);
      const source = await outlineSource(input, caller);
      const validated = await draftWithModel(input, source, caller);
      return ports.write(store => applyOutline(store, input, asked, validated()));
    }, caller => actionAvailabilityForCaller(caller, modelAvailability())),
    withAuthority(pptActions.placementExport, input => ports.read(store => store.exportRecord(input.subject.id))),
    withAuthority(pptActions.placementPut, (input) => {
      if (input.kind !== PPT_SUBJECT_KIND) throw pptErrors.invalid("Placement expected a presentation", { key: "common.error.invalid" });
      return changedWrite(store => {
        const presentation = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, project_id: presentation.project_id, revision: String(presentation.version) };
      });
    }),
    withAuthority(pptActions.placementRemove, (input) => changedWrite(store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bindTitleDirectoryHandler(pptActions.directoryList, () => ports.read(store => [{
      // The page keeps sub-second edits in order; the search listing rounds to seconds.
      rows: collectPagesSync(cursor => store.listPage({ cursor })).map(deck => ({ id: deck.id, title: deckTitle(deck.title), kind: PPT_SUBJECT_KIND })),
    }])),
    ...createPptSearchHandlers(ports.read),
  ];
}
