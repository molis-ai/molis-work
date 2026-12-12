import { readPagesText as localized } from "./ui-text-safe.js";

export const PAGES_AI_STYLES = ["concise", "expand", "formal", "casual"] as const;
export const PAGES_AI_COMMANDS = [
  { id: "translate", label: "翻译" },
  { id: "rewrite", label: "改写", styles: PAGES_AI_STYLES },
  { id: "expand", label: "扩写" },
  { id: "continue", label: "续写" },
  { id: "outline", label: "大纲" },
  { id: "summarize", label: "总结" },
  { id: "explain", label: "解释" },
  { id: "bullets", label: "要点" },
  { id: "actions", label: "行动项" },
  { id: "reader", label: "读者视角" },
  { id: "coach", label: "写作教练" },
  { id: "counter", label: "提出反例与反驳" },
  { id: "compare", label: "比较异同（相同点、不同点、冲突）" },
  { id: "merge", label: "合并成一段连贯的文字" },
  { id: "translate_new", label: "整篇翻译成新文档" },
  { id: "proofread", label: "全文校对" },
] as const;

type PagesAiCommandId = (typeof PAGES_AI_COMMANDS)[number]["id"];
type PagesAiStyle = (typeof PAGES_AI_STYLES)[number];

export interface PagesAiResult {
  readonly text: string;
  readonly command: string;
  readonly style?: string;
  /** A “更短” rewrite that came back no shorter than the original: still offered, marked so the person can see it. */
  readonly not_shorter?: boolean;
}

const COMMAND_KEYS: Readonly<Record<PagesAiCommandId, string>> = {
  translate: "pages.offer.translate",
  rewrite: "pages.ai.rewrite",
  expand: "pages.offer.expand",
  continue: "pages.offer.continue",
  outline: "pages.offer.outline",
  summarize: "pages.offer.summarize",
  explain: "pages.offer.explain",
  bullets: "pages.offer.bullets",
  actions: "pages.offer.actions",
  reader: "pages.offer.reader",
  coach: "pages.offer.coach",
  counter: "pages.offer.counter",
  compare: "pages.offer.compare",
  merge: "pages.offer.merge",
  translate_new: "pages.offer.translate-new",
  proofread: "pages.offer.proofread",
};

const STYLE_KEYS: Readonly<Record<PagesAiStyle, string>> = {
  concise: "pages.ai.style-concise",
  expand: "pages.ai.style-expand",
  formal: "pages.ai.style-formal",
  casual: "pages.ai.style-casual",
};

const STYLE_LABEL: Record<PagesAiStyle, string> = {
  concise: "更短",
  expand: "更展开",
  formal: "更正式",
  casual: "更口语",
};

export function pagesAiCommandLabel(command: PagesAiCommandId, style?: PagesAiStyle): string {
  const found = PAGES_AI_COMMANDS.find((item) => item.id === command);
  const base = found ? localized(COMMAND_KEYS[found.id], found.label) : command;
  if (command === "rewrite" && style) return `${base} · ${localized(STYLE_KEYS[style], STYLE_LABEL[style])}`;
  return base;
}

export function actionItemsFromText(text: string): string[] {
  return text
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/u, "").trim())
    .filter(Boolean);
}
