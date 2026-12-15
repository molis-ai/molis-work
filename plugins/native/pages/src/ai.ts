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

export interface PagesAiResult {
  readonly text: string;
  readonly command: string;
  readonly style?: string;
  /** A “更短” rewrite that came back no shorter than the original: still offered, marked so the person can see it. */
  readonly not_shorter?: boolean;
  /** `actions` only: the model's structured list, one action per item, for the person to confirm before tasks are made. */
  readonly items?: readonly string[];
  /** `actions` only: the answer did not fit the list; `text` is all of it. */
  readonly json_invalid?: true;
  /** The answer stopped at the model's output limit; `text` (and `items`) hold what came back. */
  readonly truncated?: true;
}

/** The structure `actions` asks the model for (decision 90: the list comes from the model, never split out of its prose). */
export const PAGES_ACTION_ITEMS_OUTPUT = {
  name: "pages_action_items",
  schema: { type: "object", additionalProperties: false, required: ["items"],
    properties: { items: { type: "array", items: { type: "string", minLength: 1 } } } },
} as const;
