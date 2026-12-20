import { isDeepStrictEqual } from "node:util";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PAGES_PLUGIN_ID, type PagesBody, type PagesGenerationRecord } from "./contract.js";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isActionError } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, objectLink, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PagesStores } from "./store.js";
import type { PendingGenerationSave } from "./store-generations.js";
import { generationErrors, generationWords, type GenerationFailure, pagesErrors } from "./error.js";
import { blocksFromMarkdown } from "./paste-markdown.js";
import { MAX_BODY_CHARS, pagesBodyChars } from "./document.js";
import { pagesNodeJSON } from "./schema.js";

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

function forget(stores: PagesStores, requestId: string) {
  const pending = stores.pendingSaves.get(requestId);
  if (pending) {
    stores.pendingSaves.delete(requestId);
    pending.retry.release();
  }
}

// A different attempt can finish while this one waits for authority. Only the transaction knows which one wrote the document.
async function saveDraft(stores: PagesStores, caller: GenerationCaller, request: PagesGenerationRecord, body: PagesBody,
  flags: PendingGenerationSave["flags"], result?: PluginModelResult) {
  let replayed = false;
  const document = await stores.write(caller, store => {
    result?.validateResult();
    return store.completeGeneration(request, body, flags, () => { replayed = true; });
  });
  forget(stores, request.request_id);
  return { document, replayed };
}

async function retrySave(stores: PagesStores, caller: GenerationCaller, record: PagesGenerationRecord, pending: PendingGenerationSave) {
  const original = pending.request;
  // Inbox's request hash identifies entries, not their content. Only the exact inputs can reuse the answer.
  if (original.title !== record.title || original.instructions !== record.instructions || original.mode !== record.mode
    || !isDeepStrictEqual(original.inputs, record.inputs)) throw generationErrors.changed();
  pending.saving = true;
  try {
    await pending.retry.recheck();
    const body = draftBody(pending.text, appendix(original));
    // write awaits this caller's beforeEffect. Check the failed receipt in that transaction without starting another attempt.
    return await saveDraft(stores, caller, original, body, pending.flags);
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
  const pending = stores.pendingSaves.get(record.request_id);
  if (pending) {
    // A second submission must not consume the check while the first one is waiting for authority.
    if (pending.saving) throw generationErrors.busy();
    if (pending.request.updated_at !== existing?.updated_at || pending.request.status !== existing.status) {
      forget(stores, record.request_id);
      throw generationErrors.superseded();
    }
    return retrySave(stores, caller, record, pending);
  }
  // Preflight the same serialized content that will be saved, including links, escapes and the smallest non-empty answer.
  const materials = appendix(existing ?? record);
  if (pagesBodyChars({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }, ...materials] }) > MAX_BODY_CHARS) {
    throw pagesErrors.body_too_large("Source materials exceed the document limit", { key: "pages.error.materials-too-large" });
  }
  const request = await stores.write(caller, store => store.beginGeneration(record));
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
      const failed = await stores.write(caller, store => store.failGeneration(request, { failure, message, answer: answer?.flags }));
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
    stores.pendingSaves.set(request.request_id, answer);
  }
  try {
    // A rejected guard must not be caught as a model/storage failure and retried as another write.
    await refusedEnds();
    try {
      const body = draftBody(text, materials);
      return await saveDraft(stores, caller, request, body, flags, result);
    } catch (error) { return await fail(error); }
  } finally { if (answer) answer.saving = false; }
}
