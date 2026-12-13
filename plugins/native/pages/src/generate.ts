import { readPagesText } from "./ui-text-safe.js";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PAGES_PLUGIN_ID, type PagesBody, type PagesGenerationRecord } from "./contract.js";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, objectLink, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PagesStores } from "./store.js";
import { pagesErrors } from "./error.js";
import { blocksFromMarkdown } from "./paste-markdown.js";
import { MAX_BODY_CHARS, pagesBodyChars } from "./document.js";
import { pagesNodeJSON } from "./schema.js";

/** One of the appendix's words in the asker's language; where no language is in scope, the key, which names it in every language. */
const appendixWord = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? key;

const EMPTY_DRAFT = "pages.generate.empty-result";
const MISSING_MODEL = "pages.generate.missing-model";
const emptyDraft = () => readPagesText(EMPTY_DRAFT, "模型返回的文稿是空的");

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

export async function generatePagesFromMaterials(stores: PagesStores, caller: Pick<ActionExecutionContext, "beforeEffect" | "signal">, record: PagesGenerationRecord,
  complete?: (prompt: PromptCall) => Promise<PluginModelResult>) {
  const { signal } = caller;
  const existing = stores.read(store => store.generation(record.request_id));
  if (existing && existing.request_hash !== record.request_hash) throw pagesErrors.invalid("同一个请求的材料或要求已改变，请重新生成");
  if (existing?.status === "completed" && existing.document_id) return { document: stores.read(store => store.get(existing.document_id!)), replayed: true };
  signal?.throwIfAborted();
  // Preflight the same serialized content that will be saved, including links, escapes and the smallest non-empty answer.
  const materials = appendix(existing ?? record);
  if (pagesBodyChars({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }, ...materials] }) > MAX_BODY_CHARS) {
    throw pagesErrors.body_too_large("所选材料合起来超过一篇文档能存的大小，生成的文稿放不下全部原文，请减少所选条目");
  }
  const request = await stores.write(caller, store => store.beginGeneration(record));
  if (request.status === "completed" && request.document_id) return { document: stores.read(store => store.get(request.document_id!)), replayed: true };
  const releaseAttempt = () => { stores.read(store => store.releaseGenerationAttempt(request)); };
  const refusedEnds = async () => {
    try { signal?.throwIfAborted(); await caller.beforeEffect(); }
    catch (refused) { releaseAttempt(); throw refused; }
  };
  const fail = async (error: unknown): Promise<never> => {
    // Failure bookkeeping is also an effect. If the call was cancelled, lost authority, or the model binding
    // changed while running (S-18), it writes nothing; it only notes, in this process, that its attempt is over,
    // so a new call here can take the request over.
    if (isConfigurationChanged(error)) {
      releaseAttempt();
      throw error;
    }
    await refusedEnds();
    // Prologue may reject blank text before complete() returns. Keep the same coded error, receipt and guard.
    let reason: string | Pick<ActionError, "text_key" | "message">;
    if (error instanceof ActionError && error.code === "plugin.model_failed" && error.details?.reason === "agent.inference.empty") {
      error.message = emptyDraft();
      reason = { message: error.message, text_key: EMPTY_DRAFT };
    } else if (error instanceof ActionError && ((error.code === "pages.invalid" && error.text_key === EMPTY_DRAFT)
      || (error.code === "pages.unavailable" && error.text_key === MISSING_MODEL))) {
      reason = error;
    } else {
      reason = error instanceof Error ? error.message : "生成失败";
    }
    try {
      await stores.write(caller, store => store.failGeneration(request, reason));
    } catch (writeError) {
      releaseAttempt();
      throw writeError;
    }
    throw error;
  };
  let body: PagesBody;
  let result: PluginModelResult;
  try {
    if (!complete) throw pagesErrors.unavailable(
      readPagesText(MISSING_MODEL, "尚未配置写作模型，材料已保留。请配置模型后重试。"), undefined, { key: MISSING_MODEL });
    const prompt: PromptCall = {
      prompt_id: "pages.generate-from-materials",
      data: request.mode ? JSON.stringify({ mode: request.mode }) : request.instructions,
      materials: { source: "pages.generate-from-materials", title: request.title, inputs: request.inputs },
    };
    signal?.throwIfAborted();
    result = await complete(prompt);
    signal?.throwIfAborted();
    const output = result.text.trim();
    // However long, the document the model wrote is kept (113-6 ③ C5): only an empty answer has nothing to keep.
    if (!output) throw pagesErrors.invalid(emptyDraft(), undefined, { key: EMPTY_DRAFT });
    // Markdown is the model's format alone. Names, source labels and bodies are literal text nodes.
    const generated = blocksFromMarkdown(output)?.map(pagesNodeJSON)
      ?? output.split(/\n\n+/).map(text => ({ type: "paragraph", content: [{ type: "text", text }] }));
    body = { type: "doc", content: [...generated, ...materials] };
  } catch (error) { return fail(error); }
  // A rejected guard must not be caught as a model/storage failure and retried as another write.
  await refusedEnds();
  try {
    // The model's grant is checked again inside the write, so an answer received after it was withdrawn saves nothing.
    const document = await stores.write(caller, store => { result.validateResult(); return store.completeGeneration(request, body); });
    return { document, replayed: false };
  } catch (error) { return fail(error); }
}
