import type {
  ShelfItemKind,
  ShelfRecipeAvailability,
  ShelfRecipeChoice,
  ShelfRecipeId,
  ShelfRecipeTone,
} from "./contract.js";

/**
 * DropAgent `RecipeCatalog` in Molis wording. Accepted kinds, output names,
 * network and the option rows are DropAgent's; only `.clip` / `.web` are
 * spelled with the Molis kind names.
 */
export interface ShelfRecipeSpec {
  readonly recipe: ShelfRecipeId;
  readonly label: string;
  readonly short_title: string;
  readonly blurb: string;
  readonly tone: ShelfRecipeTone;
  readonly accepts: readonly ShelfItemKind[];
  readonly output_file: string;
  readonly needs_network: boolean;
  readonly requires_agent: boolean;
  readonly minimum_count: number;
  readonly choice_label: string;
  readonly choice_hint: string;
  readonly choices: readonly ShelfRecipeChoice[];
  readonly default_choice: string;
}

const TEXTY: readonly ShelfItemKind[] = ["markdown", "text"];

export const SHELF_RECIPES: readonly ShelfRecipeSpec[] = [
  {
    recipe: "summarize",
    label: "总结文件",
    short_title: "总结",
    blurb: "提炼重点，生成摘要",
    tone: "slate",
    accepts: ["pdf", "image", ...TEXTY, "url", "website", "folder"],
    output_file: "summary.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: "篇幅",
    choice_hint: "",
    choices: [
      { id: "short", title: "短 · 200 字" },
      { id: "medium", title: "中 · 500 字" },
      { id: "long", title: "长 · 1000 字" },
      { id: "outline", title: "提纲" },
    ],
    default_choice: "medium",
  },
  {
    recipe: "extract_structure",
    label: "提取结构化信息",
    short_title: "提取",
    blurb: "提取要点、待办或结构化数据",
    tone: "blue",
    accepts: ["pdf", "image", ...TEXTY, "website"],
    output_file: "extracted.json",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: "抽取",
    choice_hint: "",
    choices: [
      { id: "points", title: "要点" },
      { id: "todos", title: "待办" },
      { id: "quotes", title: "引用与数据" },
      { id: "json", title: "全量 JSON" },
    ],
    default_choice: "json",
  },
  {
    recipe: "extract_text",
    label: "提取文字",
    short_title: "提取文字",
    blurb: "在本机提取 PDF 中可选择的文字",
    tone: "clay",
    // DropAgent extracts from a PDF or an image; a text file is already text.
    accepts: ["pdf", "image"],
    output_file: "pdf.md",
    needs_network: false,
    requires_agent: false,
    minimum_count: 1,
    choice_label: "语言",
    choice_hint: "本机识别，不发送",
    choices: [
      { id: "zh-en", title: "中英" },
      { id: "zh", title: "中文" },
      { id: "en", title: "English" },
    ],
    default_choice: "zh-en",
  },
  {
    recipe: "translate",
    label: "翻译并保留格式",
    short_title: "翻译",
    blurb: "译为指定语言，尽量保留格式",
    tone: "blue",
    accepts: [...TEXTY, "pdf", "website"],
    output_file: "translated.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: "译成",
    choice_hint: "源语言自动识别",
    choices: [
      { id: "zh", title: "中文" },
      { id: "en", title: "English" },
      { id: "ja", title: "日本語" },
      { id: "ko", title: "한국어" },
    ],
    default_choice: "zh",
  },
  {
    recipe: "redact",
    label: "敏感信息脱敏",
    short_title: "脱敏",
    blurb: "移除联系方式、证件等敏感信息",
    tone: "clay",
    accepts: [...TEXTY, "pdf", "website"],
    output_file: "redacted.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: "范围",
    choice_hint: "",
    choices: [
      { id: "contact", title: "联系方式" },
      { id: "ids", title: "金额证件" },
      { id: "all", title: "全套" },
    ],
    default_choice: "all",
  },
  {
    recipe: "to_markdown",
    label: "转换为 Markdown",
    short_title: "转 MD",
    blurb: "生成可编辑的 Markdown 文件",
    tone: "plum",
    accepts: ["pdf", "image", "url", ...TEXTY, "website"],
    output_file: "converted.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 1,
    choice_label: "版式",
    choice_hint: "",
    choices: [
      { id: "structure", title: "保结构" },
      { id: "body", title: "只要正文" },
      { id: "toc", title: "带目录" },
    ],
    default_choice: "structure",
  },
  {
    recipe: "combine",
    label: "整合多份材料",
    short_title: "整合",
    blurb: "将多份材料整理为一份文档",
    tone: "ochre",
    accepts: ["pdf", "image", ...TEXTY, "url", "website", "folder", "file"],
    output_file: "brief.md",
    needs_network: true,
    requires_agent: true,
    minimum_count: 2,
    choice_label: "篇幅",
    choice_hint: "",
    choices: [
      { id: "page", title: "一页" },
      { id: "full", title: "完整一份" },
    ],
    default_choice: "full",
  },
];

/**
 * A user's own action. It is not a bar recipe of its own: the name, the kinds
 * and the one-line instruction come from settings, and the output is named
 * after the material.
 */
export const SHELF_SHORTCUT_RECIPE: ShelfRecipeSpec = {
  recipe: "shortcut",
  label: "快捷动作",
  short_title: "快捷",
  blurb: "在副本上执行自定义指令",
  tone: "ochre",
  accepts: ["pdf", "image", "text", "markdown", "url", "website", "file", "folder"],
  output_file: "output.md",
  needs_network: true,
  requires_agent: true,
  minimum_count: 1,
  choice_label: "",
  choice_hint: "",
  choices: [],
  default_choice: "",
};

/** Bar order, DropAgent `RecipeID.barRecipes`. */
export const SHELF_RECIPE_ORDER: readonly ShelfRecipeId[] = SHELF_RECIPES.map((spec) => spec.recipe);

export function shelfRecipeSpec(recipe: ShelfRecipeId): ShelfRecipeSpec {
  if (recipe === "shortcut") return SHELF_SHORTCUT_RECIPE;
  const found = SHELF_RECIPES.find((spec) => spec.recipe === recipe);
  if (!found) throw new Error(`Shelf recipe ${recipe} 不存在`);
  return found;
}

export function shelfRecipeAccepts(recipe: ShelfRecipeId, kind: ShelfItemKind): boolean {
  return shelfRecipeSpec(recipe).accepts.includes(kind);
}

export function resolvedChoiceId(recipe: ShelfRecipeId, optionId: string | null | undefined): string {
  const spec = shelfRecipeSpec(recipe);
  if (optionId && spec.choices.some((choice) => choice.id === optionId)) return optionId;
  return spec.default_choice;
}

export function shelfRecipeOutputName(recipe: ShelfRecipeId, kind: ShelfItemKind, optionId?: string | null): string {
  if (recipe === "extract_structure" && resolvedChoiceId(recipe, optionId) !== "json") return "extracted.md";
  if (recipe !== "extract_text") return shelfRecipeSpec(recipe).output_file;
  if (kind === "pdf") return "pdf.md";
  return kind === "image" ? "ocr.md" : "extract.md";
}

export function shelfRecipeTitle(recipe: ShelfRecipeId, kind: ShelfItemKind): string {
  if (recipe !== "extract_text") return shelfRecipeSpec(recipe).label;
  if (kind === "pdf") return "提取 PDF 文字";
  return kind === "image" ? "提取图片文字" : "提取文字";
}

export function recipeAvailability(
  recipe: ShelfRecipeId,
  options: { available: boolean; reason: string | null },
): ShelfRecipeAvailability {
  const spec = shelfRecipeSpec(recipe);
  return {
    recipe: spec.recipe,
    available: options.available,
    label: spec.label,
    short_title: spec.short_title,
    blurb: spec.blurb,
    tone: spec.tone,
    reason: options.reason,
    accepts: spec.accepts,
    output_file: spec.output_file,
    needs_network: spec.needs_network,
    requires_agent: spec.requires_agent,
    minimum_count: spec.minimum_count,
    choice_label: spec.choice_label,
    choice_hint: spec.choice_hint,
    choices: spec.choices,
    default_choice: spec.default_choice,
  };
}

/** DropAgent `RecipeOutput`. Progress chatter is never a deliverable. */

/** SDK owns JSON syntax; Shelf owns deliverable meaning, output format and coverage presentation. */
export function finalizeShelfRecipeResult(recipe: ShelfRecipeId, optionId: string | null, text: string,
  decodeJson: (text: string) => { ok: true; value: unknown } | { ok: false }, coverage: readonly string[] = []): string {
  if (recipe === "extract_structure" && resolvedChoiceId(recipe, optionId) === "json") {
    const decoded = decodeJson(text);
    if (decoded.ok && decoded.value && typeof decoded.value === "object" && !Array.isArray(decoded.value)) return JSON.stringify(decoded.value, null, 2);
    // An answer that is not a JSON object is still the model's, paid for: kept as it came, for the person to read and fix (decision 70, D-34).
    return text;
  }
  // Whatever the model wrote is the deliverable, even a short note: the person judges it, Shelf does not guess (decision 70).
  return coverage.length ? `${text}\n\n---\n材料覆盖说明：\n${coverage.map(note => `- ${note}`).join("\n")}\n` : text;
}
