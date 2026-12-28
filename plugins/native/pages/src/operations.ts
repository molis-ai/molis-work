import { ActionError, objectLink } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionExecutionContext, ArtifactPinResult, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_ARTIFACT_SCHEMA_VERSION, PAGES_ARTIFACT_TYPE_ID, PAGES_PLUGIN_ID, pagesBodyContent } from "./contract.js";
import type { PagesBody, PagesGenerationRecord, PagesRecord } from "./contract.js";
import { MAX_BODY_CHARS, generationErrors, generationWords, pagesBodyChars, pagesErrors, parsePagesBody } from "./document.js";
import type { GenerationFailure } from "./document.js";
import type { PluginFixedVersion, PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { PAGES_SUBJECT_KIND } from "./store-support.js";
import type { PendingGenerationSave } from "./store-support.js";
import type { PagesStores } from "./store.js";
import { pagesNodeJSON, pagesSchema } from "./schema.js";
import { nodesToMarkdown } from "./markdown.js";
import { blocksFromMarkdown } from "./written-markdown.js";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PagesAiRequest } from "./action-schema.js";
import { PAGES_ACTION_ITEMS_OUTPUT } from "./schema-attrs.js";
import type { PagesAiResult } from "./schema-attrs.js";
import { isDeepStrictEqual } from "node:util";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createActionDefinition, isActionError } from "@molis-ai/molis-work-plugin-sdk";
import { cutHead, exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ONBOARDING_DOCUMENTS_INPUT_SCHEMA, ONBOARDING_DOCUMENTS_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { OnboardingDocumentsInput, OnboardingDocumentsResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";

/** What a fixed version of a document holds: its title and body as they were (batch 111, kept by Pages itself). */
export interface PagesFixedContent extends Pick<PagesRecord, "title" | "body" | "template_key"> {}

/** A fixed Pages version's content, checked: what anything reading a version back (preview, compare, continue, diff) works from. */
export function pagesContentOf(value: unknown): PagesFixedContent {
  const content = value as { title?: unknown; body?: unknown; template_key?: unknown } | null;
  if (!content || typeof content.title !== "string" || !content.body) throw new ActionError("actions.subject_unavailable", "Fixed version has no valid title or body", { text_key: "common.error.not-found" });
  return { title: content.title, body: parsePagesBody(content.body), ...(typeof content.template_key === "string" ? { template_key: content.template_key } : {}) };
}

/** The document's fixed content without room-local collab checkpoint metadata. */
export function fixedPagesContent(record: PagesFixedContent): PagesFixedContent {
  const { room_checkpoint: _room, ...body } = record.body;
  return { title: record.title, body, ...(record.template_key ? { template_key: record.template_key } : {}) };
}

/**
 * Fixes a document as it reads now (batch 111): Pages reads it, `services.fixedVersions` keeps the version (bytes first, its record second)
 * and tells the 成果库. The document's own row is never written; its folder and Goal are not part of what is fixed.
 */
export async function pinPagesDocument(stores: PagesStores, fixed: PluginFixedVersionsClient, id: string): Promise<ArtifactPinResult> {
  // A version is read where this library is not (another space, another device), so it holds its pictures whole.
  const current = stores.read(store => store.whole(id));
  // Where this device stands in a shared room is not what the document says: kept, the same text would pin again each time someone typed.
  const { version, created } = await fixed.fix({ object_kind: PAGES_SUBJECT_KIND, object_id: id, artifact_type_id: PAGES_ARTIFACT_TYPE_ID,
    schema_version: PAGES_ARTIFACT_SCHEMA_VERSION, title: current.title, content: { json: fixedPagesContent(current) }, source_revision: String(current.version) });
  return { artifact: { version_uuid: version.version_uuid }, ordinal: version.ordinal, recovered: !created };
}

/** A version Pages fixed, read back whole; null when it is not one of this document's or is no Pages content. */
export async function readPagesFixedVersion(fixed: PluginFixedVersionsClient, id: string, versionUuid: string): Promise<PagesFixedVersion | null> {
  const version = fixed.get(versionUuid);
  if (!version || version.object_kind !== PAGES_SUBJECT_KIND || version.object_id !== id || version.withdrawn_at !== null) return null;
  const content = await pagesFixedContent(fixed, version);
  return content && { ...content, ordinal: version.ordinal, fixed_at: version.fixed_at };
}

/** A template the person published into this project, as its version says it. */
export interface PublishedPagesTemplate extends PagesFixedContent { readonly version_uuid: string; readonly ordinal: number; readonly template_key: string }

/** `unreadable`: how many published documents could not be read now, any of which may be a template. */
export interface PublishedPagesTemplates { readonly templates: readonly PublishedPagesTemplate[]; readonly unreadable: number }

/**
 * The templates among the documents published into this project. A version never changes, so each is read once per instance (`known`). One
 * withdrawn between the listing and the read is left out. One whose content is not on this device or is damaged is counted, so it neither
 * hides the others nor passes for a document that is no template.
 */
export async function publishedPagesTemplates(fixed: PluginFixedVersionsClient, known: Map<string, PublishedPagesTemplate | null>): Promise<PublishedPagesTemplates> {
  const published = fixed.published(PAGES_SUBJECT_KIND), offered = new Set(published.map(version => version.version_uuid)), templates: PublishedPagesTemplate[] = [];
  let unreadable = 0;
  for (const uuid of known.keys()) if (!offered.has(uuid)) known.delete(uuid);
  for (const { version_uuid, ordinal } of published) {
    if (!known.has(version_uuid)) {
      let content: PagesFixedContent;
      try { content = pagesContentOf(await fixed.readJson(version_uuid, PAGES_ARTIFACT_TYPE_ID)); }
      catch (error) {
        if (isActionError(error, "actions.not_found") || isActionError(error, "actions.forbidden")) continue;
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code !== "string" || !["storage.asset.", "actions.subject_unavailable", "pages."].some(kind => code.startsWith(kind))) throw error;
        unreadable += 1;
        continue;
      }
      known.set(version_uuid, content.template_key ? { ...content, version_uuid, ordinal: ordinal ?? 0, template_key: content.template_key } : null);
    }
    const template = known.get(version_uuid);
    if (template) templates.push(template);
  }
  return { templates, unreadable };
}

export async function pagesFixedContent(fixed: PluginFixedVersionsClient, version: PluginFixedVersion): Promise<PagesFixedContent | null> {
  if (version.artifact_type_id !== PAGES_ARTIFACT_TYPE_ID || version.schema_version !== PAGES_ARTIFACT_SCHEMA_VERSION) return null;
  return pagesContentOf(await fixed.readJson(version.version_uuid, PAGES_ARTIFACT_TYPE_ID));
}

interface ParagraphBlock {
  readonly index: number;
  readonly kind: string;
  readonly text: string;
  readonly content: string;
}

export type PagesParagraphDiffKind = "equal" | "modified" | "added" | "removed";

export interface PagesParagraphDiffEntry {
  readonly kind: PagesParagraphDiffKind;
  readonly before_index: number | null;
  readonly after_index: number | null;
  readonly block_kind: string;
  readonly before_text: string | null;
  readonly after_text: string | null;
}

export type PagesVersionChoice = Pick<PluginFixedVersion, "version_uuid" | "ordinal">;

export interface PagesVersionDiffResult {
  readonly page_id: string;
  readonly before_version: string;
  readonly after_version: string;
  readonly title_changed: boolean;
  readonly before_title: string;
  readonly after_title: string;
  readonly identical: boolean;
  readonly summary: Readonly<Record<PagesParagraphDiffKind, number>>;
  readonly paragraphs: readonly PagesParagraphDiffEntry[];
}

/** A fixed version's content, with its number and when it was fixed. */
export interface PagesFixedVersion extends PagesFixedContent {
  readonly ordinal: number;
  readonly fixed_at: string;
}

const MAX_LCS_PAIRS = 200_000;

export function extractPagesParagraphs(body: unknown): ParagraphBlock[] {
  // An unreadable fixed version must not appear to be an empty document in a comparison.
  const doc = pagesSchema.nodeFromJSON(body);
  if (doc.type !== pagesSchema.topNodeType) throw new RangeError("Fixed version root is not a document");
  const blocks: ParagraphBlock[] = [];
  doc.forEach((node, _offset, index) => {
    const text = nodesToMarkdown([node]).trim();
    if (text || node.type.name !== "paragraph" || node.content.size > 0) {
      blocks.push({ index: index + 1, kind: node.type.name, text, content: JSON.stringify(pagesBodyContent(node.toJSON())) });
    }
  });
  return blocks;
}

function sameBlock(before: ParagraphBlock, after: ParagraphBlock): boolean {
  return before.content === after.content;
}

/** Longest common subsequence of unchanged blocks. Ties skip a block from the earlier document first. */
function* equalAnchors(before: ParagraphBlock[], after: ParagraphBlock[]): Iterable<[number, number]> {
  if (!before.length || !after.length) return;
  const stride = after.length + 1;
  const lengths = new Uint32Array((before.length + 1) * stride);
  for (let left = before.length - 1; left >= 0; left--) {
    for (let right = after.length - 1; right >= 0; right--) {
      const cell = left * stride + right;
      lengths[cell] = sameBlock(before[left], after[right])
        ? 1 + lengths[cell + stride + 1]
        : Math.max(lengths[cell + stride], lengths[cell + 1]);
    }
  }
  let left = 0, right = 0;
  while (left < before.length && right < after.length) {
    const cell = left * stride + right;
    if (sameBlock(before[left], after[right])) {
      yield [left, right];
      left++;
      right++;
    } else if (lengths[cell + stride] >= lengths[cell + 1]) left++;
    else right++;
  }
}

export function comparePagesFixedVersions(input: {
  page_id: string;
  before_version: string;
  after_version: string;
  before: PagesFixedVersion;
  after: PagesFixedVersion;
}): PagesVersionDiffResult {
  const before = extractPagesParagraphs(input.before.body);
  const after = extractPagesParagraphs(input.after.body);
  const paragraphs: PagesParagraphDiffEntry[] = [];
  const summary = { equal: 0, modified: 0, added: 0, removed: 0 };
  const append = (left?: ParagraphBlock, right?: ParagraphBlock) => {
    const kind = !left ? "added" : !right ? "removed" : sameBlock(left, right) ? "equal" : "modified";
    summary[kind]++;
    paragraphs.push({ kind, block_kind: right?.kind ?? left!.kind, before_index: left?.index ?? null,
      after_index: right?.index ?? null, before_text: left?.text ?? null, after_text: right?.text ?? null });
  };
  let left = 0, right = 0;
  // Pair blocks within each gap between unchanged anchors, then emit any surplus as additions or removals.
  const appendGap = (endLeft: number, endRight: number) => {
    while (left < endLeft || right < endRight) append(left < endLeft ? before[left++] : undefined, right < endRight ? after[right++] : undefined);
  };
  if (before.length * after.length <= MAX_LCS_PAIRS) {
    for (const [anchorLeft, anchorRight] of equalAnchors(before, after)) {
      appendGap(anchorLeft, anchorRight);
      append(before[left++], after[right++]);
    }
  }
  appendGap(before.length, after.length);
  const title_changed = input.before.title !== input.after.title;
  return {
    page_id: input.page_id, before_version: input.before_version, after_version: input.after_version,
    before_title: input.before.title, after_title: input.after.title, title_changed,
    identical: !title_changed && !summary.modified && !summary.added && !summary.removed, summary, paragraphs,
  };
}

/** In how many places an edit changed a document: each run of changed blocks, and the title, is one. */
export function changedPlaces(before: Pick<PagesRecord, "id" | "title" | "body">, after: Pick<PagesRecord, "title" | "body">): number {
  const at = (record: Pick<PagesRecord, "title" | "body">) => ({ title: record.title, body: record.body, ordinal: 0, fixed_at: "" });
  const { paragraphs, title_changed } = comparePagesFixedVersions({ page_id: before.id, before_version: "before", after_version: "after", before: at(before), after: at(after) });
  return Number(title_changed) + paragraphs.filter((entry, index) => entry.kind !== "equal" && paragraphs[index - 1]?.kind !== entry.kind && (index === 0 || paragraphs[index - 1]!.kind === "equal")).length;
}

type Reply = Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated">;

/**
 * The writing assistant's request, kept apart from the pure helpers in `ai.ts`: the editor's browser bundle imports those, and this file
 * raises errors (the SDK is Node-only).
 */
export async function runPagesAi(
  request: PagesAiRequest,
  completeText?: (prompt: PromptCall, output?: typeof PAGES_ACTION_ITEMS_OUTPUT) => Promise<Reply>,
): Promise<PagesAiResult> {
  const text = request.text.trim();
  if (!completeText) throw new ActionError("actions.model_required", "Writing assistant has no text model", { text_key: "common.error.model-required" });
  const { command, style, target_language } = request;
  const actions = command === "actions";
  const translating = command === "translate" || command === "translate_new";
  if (target_language !== undefined) {
    if (!translating) throw pagesErrors.invalid("Only translation accepts a target language", { key: "pages.error.translation-only" });
    try { Intl.getCanonicalLocales(target_language); }
    catch { throw pagesErrors.invalid("Invalid translation target language tag", { key: "pages.error.translation-language" }); }
  }
  // Only an implicit translation target needs the Host's reply-language clause.
  const prompt_id = translating && target_language === undefined ? "pages.translate" : "pages.writing-assistant";
  const reply = await completeText({
    prompt_id, data: JSON.stringify({ command, style, target_language }),
    materials: { source: prompt_id, text },
  }, actions ? PAGES_ACTION_ITEMS_OUTPUT : undefined);
  const flags = { ...(reply.json_invalid ? { json_invalid: true as const } : {}), ...(reply.truncated ? { truncated: true as const } : {}) };
  if (actions && !reply.json_invalid) {
    const items = (reply.value as { items: string[] }).items;
    if (!items.length) throw pagesErrors.invalid("Writing assistant returned no action items", { key: "pages.error.no-action-items" });
    return { text: reply.text, command: request.command, items, ...flags };
  }
  const output = reply.text.trim();
  if (!output) throw pagesErrors.invalid("Writing assistant returned no text", { key: "pages.error.no-text" });
  // “更短” promises a shorter text. One that is not shorter is still the person's paid result: it comes back marked, and they decide.
  const notShorter = request.command === "rewrite" && request.style === "concise" && [...output].length >= [...text].length;
  return { text: output, command: request.command, style: request.style, ...(notShorter ? { not_shorter: true } : {}), ...flags };
}

/** One of the appendix's words in the asker's language; where no language is in scope, the key, which names it in every language. */
const appendixWord = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? key;

const EMPTY_DRAFT = "Writing model returned an empty draft";

function appendix(record: PagesGenerationRecord) {
  const paragraph = (text: string) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
  const heading = (level: number, text: string) => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
  const link = (key: string, href: string) => ({ type: "paragraph", content: [
    { type: "text", text: appendixWord(key), marks: [{ type: "link", attrs: { href } }] },
  ] });
  return [{ type: "horizontal_rule" }, heading(2, appendixWord("pages.generate.appendix.heading")),
    paragraph(appendixWord("pages.generate.appendix.lead")), ...record.inputs.flatMap((item, index) => {
      const page = item.entry_plugin_uuid === PAGES_PLUGIN_ID;
      const back = objectLink(record.project_id, { surface: item.entry_plugin_uuid, id: item.entry_id });
      return [
        heading(3, appendixWord("pages.generate.appendix.material", { index: index + 1, title: item.title })),
        paragraph(appendixWord("pages.generate.appendix.source", { source: item.source_label, revision: String(item.revision) })),
        ...(item.provenance.some(ref => ref.truncated === true) ? [paragraph(appendixWord("pages.generate.appendix.excerpt"))] : []),
        ...(item.url && /^https?:\/\//u.test(item.url) ? [link("pages.generate.appendix.open-package", item.url)] : []),
        link(page ? "pages.generate.appendix.back-pages" : "pages.generate.appendix.back-inbox", back),
        paragraph(item.body),
      ];
    })];
}

function isConfigurationChanged(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "actions.configuration_changed";
}

function draftBody(text: string, materials: ReturnType<typeof appendix>): PagesBody {
  // Markdown is the model's format alone. Names, source labels and bodies are literal text nodes.
  const output = text.trim();
  const generated = blocksFromMarkdown(output)?.map(pagesNodeJSON)
    ?? output.split(/\n\n+/).map(text => ({ type: "paragraph", content: [{ type: "text", text }] }));
  return { type: "doc", content: [...generated, ...materials] };
}

type GenerationCaller = Pick<ActionExecutionContext, "beforeEffect" | "signal">;

const fallbackPendingSaves = new WeakMap<PagesStores, Map<string, PendingGenerationSave>>();
function pendingSavesOf(stores: PagesStores): Map<string, PendingGenerationSave> {
  if (stores.pendingSaves) return stores.pendingSaves;
  let saves = fallbackPendingSaves.get(stores);
  if (!saves) {
    saves = new Map();
    fallbackPendingSaves.set(stores, saves);
  }
  return saves;
}

function forget(stores: PagesStores, requestId: string) {
  const saves = pendingSavesOf(stores);
  const pending = saves.get(requestId);
  if (pending) {
    saves.delete(requestId);
    pending.retry.release();
  }
}

// A different attempt can finish while this one waits for authority. Only the transaction knows which one wrote the document.
async function saveDraft(stores: PagesStores, request: PagesGenerationRecord, body: PagesBody,
  flags: PendingGenerationSave["flags"], result?: PluginModelResult) {
  let replayed = false;
  const document = await stores.write(store => {
    result?.validateResult();
    return store.completeGeneration(request, body, flags, () => { replayed = true; });
  });
  forget(stores, request.request_id);
  return { document, replayed };
}

async function retrySave(stores: PagesStores, record: PagesGenerationRecord, pending: PendingGenerationSave) {
  const original = pending.request;
  // Inbox's request hash identifies entries, not their content. Only the exact inputs can reuse the answer.
  if (original.title !== record.title || original.instructions !== record.instructions || original.mode !== record.mode
    || !isDeepStrictEqual(original.inputs, record.inputs)) throw generationErrors.changed();
  pending.saving = true;
  try {
    await pending.retry.recheck();
    const body = draftBody(pending.text, appendix(original));
    // The write rechecks this call. Check the failed receipt in that transaction without starting another attempt.
    return await saveDraft(stores, original, body, pending.flags);
  } finally { pending.saving = false; }
}

export async function generatePagesFromMaterials(stores: PagesStores, caller: GenerationCaller, record: PagesGenerationRecord,
  complete?: (prompt: PromptCall) => Promise<PluginModelResult>) {
  const { signal } = caller;
  const existing = stores.read(store => store.generation(record.request_id));
  if (existing && existing.request_hash !== record.request_hash) throw generationErrors.changed();
  if (existing?.status === "completed" && existing.document_id) {
    forget(stores, record.request_id);
    return { document: stores.read(store => store.get(existing.document_id!)), replayed: true };
  }
  signal?.throwIfAborted();
  const pending = pendingSavesOf(stores).get(record.request_id);
  if (pending) {
    // A second submission must not consume the check while the first one is waiting for authority.
    if (pending.saving) throw generationErrors.busy();
    if (pending.request.updated_at !== existing?.updated_at || pending.request.status !== existing.status) {
      forget(stores, record.request_id);
      throw generationErrors.superseded();
    }
    return retrySave(stores, record, pending);
  }
  // Preflight the same serialized content that will be saved, including links, escapes and the smallest non-empty answer.
  const materials = appendix(existing ?? record);
  if (pagesBodyChars({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }, ...materials] }) > MAX_BODY_CHARS) {
    throw pagesErrors.body_too_large("Source materials exceed the document limit", { key: "pages.error.materials-too-large" });
  }
  const request = await stores.write(store => store.beginGeneration(record));
  if (request.status === "completed" && request.document_id) return { document: stores.read(store => store.get(request.document_id!)), replayed: true };
  let answer: PendingGenerationSave | undefined;
  const releaseAttempt = () => { stores.read(store => store.releaseGenerationAttempt(request)); };
  const refusedEnds = async () => {
    try { signal?.throwIfAborted(); await caller.beforeEffect(); }
    catch (refused) { releaseAttempt(); throw refused; }
  };
  const fail = async (error: unknown, failure?: GenerationFailure): Promise<never> => {
    // Failure bookkeeping is also an effect. If the call was cancelled, lost authority, or the model binding
    // changed while running (S-18), it writes nothing; it only notes, in this process, that its attempt is over,
    // so a new call here can take the request over.
    if (isConfigurationChanged(error)) {
      releaseAttempt();
      throw error;
    }
    await refusedEnds();
    // Prologue may reject blank text before complete() returns. Keep the same coded error, receipt and guard.
    if (isActionError(error, "plugin.model_failed") && error.details?.reason === "agent.inference.empty") {
      Object.assign(error, { message: EMPTY_DRAFT, text_key: generationWords.empty });
      failure = "empty";
    } else if (isActionError(error, "pages.body_too_large")) failure = "too_large";
    // Any other failure is kept as one Pages says in words; its message stays for developers only.
    else failure ??= "failed";
    const message = error instanceof Error ? error.message : "Document generation failed";
    try {
      const failed = await stores.write(store => store.failGeneration(request, { failure, message, answer: answer?.flags }));
      if (answer && failed) answer.request = failed;
    } catch (writeError) {
      releaseAttempt();
      throw writeError;
    }
    throw error;
  };
  let result: PluginModelResult;
  try {
    if (!complete) return fail(new ActionError("actions.model_required", "Document generation has no text model",
      { text_key: "common.error.model-required" }), "missing");
    const prompt: PromptCall = {
      prompt_id: "pages.generate-from-materials",
      data: request.mode ? JSON.stringify({ mode: request.mode }) : request.instructions,
      materials: { source: "pages.generate-from-materials", title: request.title, inputs: request.inputs },
    };
    signal?.throwIfAborted();
    result = await complete(prompt);
  } catch (error) { return fail(error); }
  const { text, retry, json_invalid, truncated } = result;
  const flags = { json_invalid, truncated };
  if (!text.trim()) {
    retry?.release();
    return fail(pagesErrors.invalid(EMPTY_DRAFT, { key: generationWords.empty }), "empty");
  }
  if (retry) {
    answer = { request, text, retry, flags, saving: true };
    pendingSavesOf(stores).set(request.request_id, answer);
  }
  try {
    // A rejected guard must not be caught as a model/storage failure and retried as another write.
    await refusedEnds();
    try {
      const body = draftBody(text, materials);
      return await saveDraft(stores, request, body, flags, result);
    } catch (error) { return await fail(error); }
  } finally { if (answer) answer.saving = false; }
}

/**
 * Pages keeps a text the platform hands over as documents (specs/plugin-equal-standing/contract-design.md §2.5): onboarding's
 * materials and its summary, a project's automation report. The platform hands each one over by the `documents` intake and names no plugin. A long material is cut into parts here, as the Host cut it before: 400,000
 * units a part, a part whose body is too large halved until it fits. Part k of n is imported as `<request_id>:k` (one part keeps the id
 * itself) with the hash as given, so a retry finds the same documents and a document imported before this move is found again.
 */
export const pagesOnboardingDocuments = createActionDefinition<InferActionInput<typeof ONBOARDING_DOCUMENTS_INPUT_SCHEMA>, OnboardingDocumentsResult>("pages.onboarding.documents", "local_write", {
  title: "保存文档", description: "Save platform-supplied text (onboarding materials, summaries, or project suggestion reports) as documents. Splits long content into multiple documents; retrying returns the original documents.",
  audiences: ["user"], permissions: ["pages:write"], subject_kinds: [PAGES_SUBJECT_KIND], result_subject: false, invalidates: [],
  input_schema: ONBOARDING_DOCUMENTS_INPUT_SCHEMA, output_schema: ONBOARDING_DOCUMENTS_RESULT_SCHEMA,
  intake: { intake_id: "onboarding.documents", item_kind: PAGES_SUBJECT_KIND, accepts: [{ kind: "documents" }] },
});

const PART_UNITS = 400_000;

/** Where the part that starts at `offset` ends: at a line break in its second half, else at `size` units without splitting a character. */
function partEnd(text: string, offset: number, size: number): number {
  const end = Math.min(offset + size, text.length);
  const line = end < text.length ? text.lastIndexOf("\n", end - 1) : -1;
  return line >= offset + size / 2 ? line + 1 : cutHead(text, end).length;
}

function split(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let offset = 0; offset < text.length;) {
    const end = partEnd(text, offset, size);
    parts.push(text.slice(offset, end));
    offset = end;
  }
  return parts;
}

/** The bodies of a text: each part converted, a part too large for one document halved until it fits. */
function bodies(convert: (markdown: string) => PagesBody, text: string): PagesBody[] {
  const out: PagesBody[] = [];
  const add = (part: string): void => {
    let body: PagesBody | null = null;
    try { body = convert(part); }
    catch (error) { if ((error as { code?: unknown }).code !== "pages.body_too_large" || !exceedsCharacters(part, 1)) throw error; }
    if (body && pagesBodyChars(body) <= MAX_BODY_CHARS) { out.push(body); return; }
    const half = cutHead(part, Math.ceil(part.length / 2)).length;
    if (half === 0 || half === part.length) throw pagesErrors.body_too_large("One character exceeds the conversion limit", { key: "pages.error.body-too-large", args: { limit: MAX_BODY_CHARS } });
    add(part.slice(0, half)); add(part.slice(half));
  };
  for (const part of split(text, PART_UNITS)) add(part);
  return out;
}

/** A part's title: the whole name, then which part it is. */
function partTitle(title: string, part: number, parts: number): string {
  return title + (parts > 1 ? t.text("pages.onboarding.part-k-n", { k: part, n: parts }) : "");
}

/** What one call writes: the bodies of the text (an empty one is one blank paragraph) and the import of each as its own request. */
export async function importOnboardingDocuments(input: OnboardingDocumentsInput, ports: {
  convert(markdown: string): PagesBody;
  importPart(request_id: string, request_hash: string, document: { title: string; body: PagesBody }): Promise<{ id: string; title: string }>;
}): Promise<OnboardingDocumentsResult> {
  if (!input.title.trim()) throw pagesErrors.invalid("Onboarding material has no title", { key: "pages.error.material-title-required" });
  const parts = input.markdown ? bodies(ports.convert, input.markdown) : [{ type: "doc", content: [{ type: "paragraph" }] } as PagesBody];
  if (!parts.length) throw new ActionError("actions.input_invalid", "Onboarding material has no body to save", { text_key: "pages.error.material-empty" });
  const out: OnboardingDocumentsResult["parts"][number][] = [];
  for (const [index, body] of parts.entries()) {
    const request_id = input.request_id + (parts.length > 1 ? ":" + (index + 1) : "");
    const made = await ports.importPart(request_id, input.request_hash, { title: partTitle(input.title, index + 1, parts.length), body });
    out.push({ subject: { kind: PAGES_SUBJECT_KIND, id: made.id }, open: { surface: PAGES_PLUGIN_ID, id: made.id, title: input.title } });
  }
  return { parts: out };
}
