import type { PagesAiRequest, PagesGenerate } from "./action-schema.js";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FragmentActionOffer, FragmentOfferChoice, FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_PLUGIN_ID } from "./contract.js";
import { readPagesText as localized } from "./schema-attrs.js";

const OFFER_TITLE_KEYS: Readonly<Record<string, string>> = {
  explain: "pages.offer.explain",
  counter: "pages.offer.counter",
  reader: "pages.offer.reader",
  coach: "pages.offer.coach",
  expand: "pages.offer.expand",
  continue: "pages.offer.continue",
  actions: "pages.offer.actions",
  bullets: "pages.offer.bullets",
  summarize: "pages.offer.summarize",
  outline: "pages.offer.outline",
  concise: "pages.offer.concise",
  elaborate: "pages.offer.elaborate",
  formal: "pages.offer.formal",
  casual: "pages.offer.casual",
  translate: "pages.offer.translate",
  compare: "pages.offer.compare",
  merge: "pages.offer.merge",
  synthesize: "pages.offer.synthesize",
  proofread: "pages.offer.proofread",
  translate_new: "pages.offer.translate-new",
};

/**
 * Everything Pages offers for a document, its parts and several documents: the one list both the context row and the
 * writing menu show (specs/archive/contextual-interaction §6.4.1). Each `pages.ai` choice only proposes text; nothing is written
 * until the person accepts the preview. `object` (整篇) choices act on the whole document.
 */
const ai = { capability_id: "pages.ai" } as const;
const text = ["word", "range", "block"] as const;
const passages = ["range", "block", "blocks"] as const;

const choices: readonly FragmentOfferChoice[] = [
  { offer_id: "explain", title: "解释", intent: "understand", apply: "result", hint: "Explain the meaning, background and unstated assumptions of this word or passage.",
    hint_text: { key: "pages.offer.explain.hint" }, action: ai, granularities: [...text] },
  { offer_id: "counter", title: "提出反例", intent: "question", apply: "result", hint: "Challenge a claim with counterexamples, objections or risks.",
    hint_text: { key: "pages.offer.counter.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "reader", title: "读者视角", intent: "question", apply: "result", hint: "Flag points a reader may find unclear, unconvincing or unsupported.",
    hint_text: { key: "pages.offer.reader.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "coach", title: "写作教练", intent: "question", apply: "result", hint: "Suggest specific improvements to structure, reasoning and wording.",
    hint_text: { key: "pages.offer.coach.hint" }, action: ai, granularities: [...passages, "object"] },
  { offer_id: "expand", title: "展开论述", intent: "expand", apply: "insert_after", hint: "Develop a short claim or key point into a full argument.",
    hint_text: { key: "pages.offer.expand.hint" }, action: ai, granularities: ["range", "block"] },
  { offer_id: "continue", title: "接着写", intent: "expand", apply: "insert_after", hint: "Write the next paragraph in the flow of the current text.",
    hint_text: { key: "pages.offer.continue.hint" }, action: ai, granularities: ["range", "block"] },
  { offer_id: "actions", title: "拆成行动项", intent: "organize", apply: "insert_after", hint: "Turn a plan, arrangement or decision into actionable steps.",
    hint_text: { key: "pages.offer.actions.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "bullets", title: "提炼要点", intent: "organize", apply: "insert_after", hint: "Condense a longer passage into a few key points.",
    hint_text: { key: "pages.offer.bullets.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "summarize", title: "总结", intent: "organize", apply: "insert_after", hint: "Summarize this passage or the whole document in a few sentences.",
    hint_text: { key: "pages.offer.summarize.hint" }, action: ai, granularities: [...passages, "object"] },
  { offer_id: "outline", title: "列出大纲", intent: "organize", apply: "insert_after", hint: "Outline the structure as a hierarchy.",
    hint_text: { key: "pages.offer.outline.hint" }, action: ai, granularities: [...passages, "object"] },
  { offer_id: "concise", title: "改得更简洁", intent: "rewrite", apply: "replace", hint: "Remove redundancy without changing the meaning.",
    hint_text: { key: "pages.offer.concise.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "elaborate", title: "改得更展开", intent: "rewrite", apply: "replace", hint: "Express the same idea more fully and concretely.",
    hint_text: { key: "pages.offer.elaborate.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "formal", title: "改得更正式", intent: "rewrite", apply: "replace", hint: "Use wording suitable for a formal document or external communication.",
    hint_text: { key: "pages.offer.formal.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "casual", title: "改得更口语", intent: "rewrite", apply: "replace", hint: "Rewrite in natural, conversational language.",
    hint_text: { key: "pages.offer.casual.hint" }, action: ai, granularities: [...passages] },
  { offer_id: "translate", title: "翻译", intent: "rewrite", apply: "replace", hint: "Translate the selection into the current reply language.",
    hint_text: { key: "pages.offer.translate.hint" }, action: ai, granularities: [...text, "blocks"] },
  { offer_id: "compare", title: "比较异同", intent: "combine", apply: "result", hint: "Compare two or more passages or sources for agreements, differences and conflicts.",
    hint_text: { key: "pages.offer.compare.hint" }, action: ai, granularities: ["blocks", "objects"] },
  { offer_id: "merge", title: "合并成一段", intent: "combine", apply: "replace", hint: "Combine the passages into one coherent paragraph.",
    hint_text: { key: "pages.offer.merge.hint" }, action: ai, granularities: ["blocks"] },
  { offer_id: "synthesize", title: "合成新文档", intent: "combine", apply: "record", hint: "Combine findings from several sources into a new document. Keep the originals unchanged.",
    hint_text: { key: "pages.offer.synthesize-instructions" }, action: { capability_id: "pages.generate" }, granularities: ["objects"] },
  { offer_id: "proofread", title: "全文校对", intent: "rewrite", apply: "replace", hint: "Correct spelling, grammar and punctuation throughout the document and return the full corrected text.",
    hint_text: { key: "pages.offer.proofread.hint" }, action: ai, granularities: ["object"] },
  { offer_id: "translate_new", title: "整篇翻译成新文档", intent: "rewrite", apply: "result", hint: "Translate the whole document into the current reply language. On confirmation, save a new document and keep the original unchanged.",
    hint_text: { key: "pages.offer.translate-new.hint" }, action: ai, granularities: ["object"] },
];

export const PAGES_FRAGMENT_CHOICES: readonly FragmentOfferChoice[] = choices.map(choice => ({
  ...choice, title_text: { key: OFFER_TITLE_KEYS[choice.offer_id]! },
}));

const COMMAND: Readonly<Record<string, Pick<PagesAiRequest, "command" | "style">>> = {
  explain: { command: "explain" }, counter: { command: "counter" }, reader: { command: "reader" }, coach: { command: "coach" },
  expand: { command: "expand" }, continue: { command: "continue" }, actions: { command: "actions" }, bullets: { command: "bullets" },
  summarize: { command: "summarize" }, outline: { command: "outline" },
  concise: { command: "rewrite", style: "concise" }, elaborate: { command: "rewrite", style: "expand" },
  formal: { command: "rewrite", style: "formal" }, casual: { command: "rewrite", style: "casual" }, translate: { command: "translate" },
  compare: { command: "compare" }, merge: { command: "merge" }, proofread: { command: "proofread" }, translate_new: { command: "translate_new" },
};

/**
 * Prepare every applicable choice's complete input. For the whole document (`object`), `readDocumentText` gives its current
 * text from the provider's own store; nothing else is read, and nothing is written.
 */
export function preparePagesFragmentOffers(input: FragmentOffersInput, kind: string, providerId?: string, readDocumentText?: (id: string) => string | null): FragmentActionOffer[] {
  const { fragment } = input;
  if (fragment.object.kind !== kind) return [];
  const roles = fragment.targets.map(target => target.role);
  const parts = fragment.granularity === "objects"
    ? fragment.targets
    : fragment.targets.filter(target => target.text.trim());
  const joined = fragment.granularity === "object" ? readDocumentText?.(fragment.object.id) ?? fragment.targets[0]?.text ?? ""
    : parts.length > 1
      ? parts.map((target, index) => `[Part ${index + 1}]\n${target.text}`).join("\n\n")
      : parts[0]?.text ?? "";
  if (!joined.trim()) return [];
  // The review must name exactly the sources pages.generate will receive.
  const sources = fragment.granularity === "objects" ? fragment.targets.filter(target => target.ref).slice(0, 20) : [];
  return PAGES_FRAGMENT_CHOICES.filter(choice => (!choice.granularities || choice.granularities.includes(fragment.granularity))
    && (!choice.roles || fragment.granularity === "object" || roles.some(role => role && choice.roles!.includes(role)))
    && (choice.offer_id !== "synthesize" || sources.length > 0))
    .map(choice => ({
      offer_id: choice.offer_id,
      title: localized(OFFER_TITLE_KEYS[choice.offer_id]!, choice.title),
      action: { ...choice.action, ...(providerId ? { provider_id: providerId } : {}) },
      input: choice.offer_id === "synthesize" ? synthesizeInput(input.request_id, sources)
        : { id: fragment.object.id, ...COMMAND[choice.offer_id], text: joined },
      // Several documents in hand have no place to write back to: the card says which ones it works on.
      ...(fragment.granularity === "objects" ? { summary: objectsSummary(choice.offer_id, choice.offer_id === "synthesize" ? sources : fragment.targets, fragment.targets.length) } : {}),
      ...(choice.offer_id === "synthesize" ? { editable: ["title", "instructions"] } : {}),
    }));
}

function objectsSummary(offerId: string, targets: FragmentOffersInput["fragment"]["targets"], total: number): string {
  const untitled = localized("pages.doc.untitled", "无标题");
  const names = listArg(targets.map(target => uiText.text("pages.offer.item-name", { title: target.ref?.title || untitled })));
  if (targets.length < total) return uiText.text("pages.offer.synthesize-subset", { count: targets.length, total, names });
  return uiText.text(offerId === "synthesize" ? "pages.offer.synthesize-summary" : "pages.offer.compare-summary", { count: targets.length, names });
}

/** `pages.generate` input for several selected documents: their current text as snapshots, one stable request per selection. */
function synthesizeInput(requestId: string, sources: FragmentOffersInput["fragment"]["targets"]): PagesGenerate {
  const inputs = sources.map(target => {
    const parsedVersion = Number(target.ref!.version);
    const revision = Number.isInteger(parsedVersion) && parsedVersion >= 1 ? parsedVersion : 1;
    return {
      entry_plugin_uuid: PAGES_PLUGIN_ID, entry_id: target.ref!.id, item_id: target.ref!.id, revision, title: target.ref!.title ?? "",
      body: target.text, url: null, source_label: localized("pages.directory.name", "Pages"), captured_at: new Date(0).toISOString(),
      provenance: [{ kind: target.ref!.kind, id: target.ref!.id, version: target.ref!.version ?? null, selected_as: "context-actions", snapshot_scope: "selection" }],
    };
  });
  const titles = inputs.map(item => item.title).filter(Boolean);
  const title = titles.length
    ? uiText.text("pages.offer.synthesize-title", { titles: listArg(titles.slice(0, 3)) })
    : localized("pages.offer.synthesize-untitled", "综合文稿");
  return { request_id: requestId, request_hash: requestId, inputs, title, mode: "synthesize", instructions: "" };
}
