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
import { pagesNodeJSON } from "./schema.js";

/** One of the appendix's words in the asker's language; where no language is in scope, the key, which names it in every language. */
const appendixWord = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? key;

const emptyDraft = () => readPagesText("pages.generate.empty-result", "模型返回的文稿是空的");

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
    if (error instanceof ActionError && error.code === "plugin.model_failed" && error.details?.reason === "agent.inference.empty") {
      error.message = emptyDraft();
    }
    try {
      await stores.write(caller, store => store.failGeneration(request, error instanceof Error ? error.message : "生成失败"));
    } catch (writeError) {
      releaseAttempt();
      throw writeError;
    }
    throw error;
  };
  let body: PagesBody;
  let result: PluginModelResult;
  try {
    if (!complete) throw pagesErrors.unavailable("尚未配置写作模型，材料已保留。请配置模型后重试。");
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
    if (!output) throw pagesErrors.invalid(emptyDraft());
    // The appendix after the model's text is Pages' own words, in the language of the person who asked; the materials' titles, labels and
    // bodies are put in as they are (decision 91).
    const appendix = request.inputs.map((item, index) => {
      const link = item.url && /^https?:\/\//.test(item.url) ? `\n[${appendixWord("pages.generate.appendix.open-package")}](${item.url.replaceAll("(", "%28").replaceAll(")", "%29")})` : "";
      const back = objectLink(request.project_id, { surface: item.entry_plugin_uuid, id: item.entry_id });
      const boundary = item.provenance.some(ref => ref.truncated === true) ? `\n${appendixWord("pages.generate.appendix.excerpt")}` : "";
      return `### ${appendixWord("pages.generate.appendix.material", { index: index + 1, title: item.title })}\n${appendixWord("pages.generate.appendix.source", { source: item.source_label, revision: String(item.revision) })}${boundary}${link}\n[${appendixWord(item.entry_plugin_uuid === PAGES_PLUGIN_ID ? "pages.generate.appendix.back-pages" : "pages.generate.appendix.back-inbox")}](${back})\n\n${item.body}`;
    }).join("\n\n");
    const markdown = `${output}\n\n---\n\n## ${appendixWord("pages.generate.appendix.heading")}\n\n${appendixWord("pages.generate.appendix.lead")}\n\n${appendix}`;
    const blocks = blocksFromMarkdown(markdown);
    body = { type: "doc", content: blocks
      ? blocks.map(pagesNodeJSON)
      : markdown.split(/\n\n+/).map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) };
  } catch (error) { return fail(error); }
  // A rejected guard must not be caught as a model/storage failure and retried as another write.
  await refusedEnds();
  try {
    // The model's grant is checked again inside the write, so an answer received after it was withdrawn saves nothing.
    const document = await stores.write(caller, store => { result.validateResult(); return store.completeGeneration(request, body); });
    return { document, replayed: false };
  } catch (error) { return fail(error); }
}
