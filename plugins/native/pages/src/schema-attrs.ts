import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PagesBody } from "./contract.js";
import { dataPicture, isPictureRef } from "./picture-refs.js";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import type { DOMOutputSpec, Node } from "prosemirror-model";

/**
 * Read a Pages or shared `common.*` UI word when a UI text context is mounted for that key's prefix,
 * falling back cleanly during offline / headless exports where no Host text context is installed.
 */
export function readPagesText(key: string | undefined, fallback: string, args?: Record<string, string | number>): string {
  const resolved = key ? tryUiText(key, args) : undefined;
  if (resolved !== undefined) return resolved;
  return args ? fallback.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => (name in args ? String(args[name]) : match)) : fallback;
}

/** The text of an inline document reference, without putting a display name into its stored title. */
export function mentionTitle(node: Pick<Node, "attrs">): string {
  return String(node.attrs.title || readPagesText("pages.doc.untitled", "Untitled"));
}

export function inlineLeafText(type: string, attrs: Node["attrs"] = {}): string {
  return type === "hard_break" ? "\n" : type === "page_mention" ? "@" + mentionTitle({ attrs }) : "";
}

/** The body of a new, empty document. Kept apart from `document.ts`, which raises errors: the editor's browser bundle imports this one. */
export const EMPTY_PAGES_BODY: PagesBody = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** Writing tones, each backed by a design-system hue so both themes stay correct. */
export const PAGES_TONES = [
  { id: "gray", label: "pages.editor.gray" },
  { id: "brown", label: "pages.editor.brown" },
  { id: "orange", label: "pages.editor.orange" },
  { id: "yellow", label: "pages.editor.yellow" },
  { id: "green", label: "pages.editor.green" },
  { id: "blue", label: "pages.editor.blue" },
  { id: "purple", label: "pages.editor.purple" },
  { id: "pink", label: "pages.editor.pink" },
  { id: "red", label: "pages.editor.red" },
] as const;

const TONE_IDS = new Set<string>(PAGES_TONES.map((tone) => tone.id));

/** Keep tone attributes on the allowlist so a stored document can never inject its own colour. */
export function safePagesTone(value: unknown): string {
  const id = String(value ?? "").trim().toLowerCase();
  return TONE_IDS.has(id) ? id : "";
}

const CSS_TONES: Record<string, string> = {
  red: "red",
  blue: "blue",
  green: "green",
  yellow: "yellow",
  orange: "orange",
  purple: "purple",
  pink: "pink",
  gray: "gray",
  grey: "gray",
  brown: "brown",
  "rgb(255,0,0)": "red",
  "#ff0000": "red",
  "#f00": "red",
  "rgb(0,0,255)": "blue",
  "#0000ff": "blue",
  "rgb(255,255,0)": "yellow",
  "#ffff00": "yellow",
  "rgb(0,128,0)": "green",
  "#008000": "green",
};

/** Map a CSS colour name or a few common values onto the design-system tones. Anything else is dropped. */
export function toneFromCssColor(value: unknown): string {
  const named = safePagesTone(value);
  if (named) return named;
  const raw = String(value ?? "").trim().toLowerCase().replace(/\s+/gu, "");
  return Object.hasOwn(CSS_TONES, raw) ? CSS_TONES[raw]! : "";
}

/** Marks a callout can wear, drawn from the design-system sprite rather than emoji. */
export const PAGES_CALLOUT_ICONS = [
  { id: "info", label: "pages.editor.note-2" },
  { id: "idea", label: "pages.editor.idea" },
  { id: "alert", label: "pages.editor.heads-up" },
  { id: "risk", label: "pages.editor.risks" },
  { id: "check", label: "pages.editor.done" },
  { id: "star", label: "pages.editor.key-point" },
  { id: "flag", label: "pages.editor.flag" },
  { id: "target", label: "pages.editor.goal" },
  { id: "question", label: "pages.editor.question" },
  { id: "book", label: "pages.editor.reference" },
  { id: "zap", label: "pages.editor.action" },
  { id: "pin", label: "pages.editor.pinned" },
] as const;

const ICON_IDS = new Set<string>(PAGES_CALLOUT_ICONS.map((item) => item.id));

/** The mark four hues imply when no icon was chosen. */
const TONE_ICON: Record<string, string> = {
  cyan: "info",
  orange: "alert",
  green: "check",
  gray: "idea",
};

/** Resolve a callout tone to a palette hue; anything else is the default cyan. */
export function safePagesCalloutTone(value: unknown): string {
  return safePagesTone(String(value ?? "").trim().toLowerCase()) || "cyan";
}

/** Allowlist for an explicitly chosen icon; "" means "let the tone decide". */
export function safePagesCalloutIcon(value: unknown): string {
  const id = String(value ?? "").trim();
  return ICON_IDS.has(id) ? id : "";
}

/** The icon actually drawn: the chosen one, else the one this tone has always implied. */
export function calloutIconFor(icon: unknown, tone: unknown): string {
  return safePagesCalloutIcon(icon) || TONE_ICON[safePagesCalloutTone(tone)] || "info";
}

/** Languages a code block may declare. A curated set keeps the editor bundle honest. */
export const PAGES_CODE_LANGUAGES = [
  { id: "", label: "纯文本", textKey: "pages.editor.plain-text" },
  { id: "bash", label: "Shell" },
  { id: "css", label: "CSS" },
  { id: "go", label: "Go" },
  { id: "java", label: "Java" },
  { id: "javascript", label: "JavaScript" },
  { id: "json", label: "JSON" },
  { id: "markdown", label: "Markdown" },
  { id: "python", label: "Python" },
  { id: "rust", label: "Rust" },
  { id: "sql", label: "SQL" },
  { id: "typescript", label: "TypeScript" },
  { id: "xml", label: "HTML / XML" },
  { id: "yaml", label: "YAML" },
] as const;

const LANGUAGE_IDS = new Set<string>(PAGES_CODE_LANGUAGES.map((item) => item.id).filter(Boolean));

/** Aliases people actually type or paste, folded onto the grammar that handles them. */
const ALIASES: Record<string, string> = {
  js: "javascript", jsx: "javascript", mjs: "javascript", node: "javascript",
  ts: "typescript", tsx: "typescript",
  py: "python", py3: "python",
  sh: "bash", shell: "bash", zsh: "bash", console: "bash",
  html: "xml", svg: "xml", vue: "xml",
  yml: "yaml", golang: "go", rs: "rust", postgres: "sql", mysql: "sql", md: "markdown",
};

/** Resolve a stored or pasted language name to a registered grammar; anything else means plain text. */
export function safePagesLanguage(value: unknown): string {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (LANGUAGE_IDS.has(raw)) return raw;
  const alias = ALIASES[raw];
  return alias && LANGUAGE_IDS.has(alias) ? alias : "";
}

function taskStatusText(status: string): string {
  if (status === "doing") return readPagesText("pages.editor.doing", "进行中");
  if (status === "done") return readPagesText("pages.editor.done", "已完成");
  return readPagesText("pages.editor.todo", "待办");
}

/** The visible facts of an atomic card also belong in portable text and static HTML. */
export function cardText(node: Node): string[] {
  if (node.type.name === "page_ref") return [String(node.attrs.title || readPagesText("pages.editor.page-mention", "文档引用"))];
  if (node.type.name === "task_card") return [String(node.attrs.title || readPagesText("pages.editor.task", "任务")),
    [taskStatusText(String(node.attrs.status)), String(node.attrs.due || "")].filter(Boolean).join(" · "),
    String(node.attrs.description || "")].filter(Boolean);
  if (node.type.name === "event_card") return [String(node.attrs.title || readPagesText("pages.editor.event", "日程")), String(node.attrs.at || readPagesText("pages.editor.no-date", "没有日期"))];
  return [];
}

/** The document's cards that have a date, as the calendar block lists them wherever it cannot draw itself. */
export function datedCards(doc: Node): string[] {
  const dated: string[] = [];
  doc.descendants(node => {
    const at = node.type.name === "task_card" ? node.attrs.due : node.type.name === "event_card" ? node.attrs.at : "";
    if (at) dated.push(`${String(at)} · ${cardText(node)[0]}`);
  });
  return dated;
}

export function cardDom(node: Node, attrs: Record<string, string>): DOMOutputSpec {
  const [title, ...details] = cardText(node);
  return ["article", attrs, ["span", { class: "pages-card-mark", "aria-hidden": "true" }],
    ["span", { class: "pages-card-body" }, ["strong", title || ""], ...details.map(text => ["p", text] as DOMOutputSpec)]];
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const HAS_SCHEME = /^[a-z][\w+.-]*:/iu;
const BARE_DOMAIN = /^[\w-]+(\.[\w-]+)+([/?#].*)?$/u;

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg|avif)(?:$|[?#])/iu;
const MIN_IMAGE_WIDTH = 120;
const MAX_IMAGE_WIDTH = 1600;

/** An https image address, a picture the library keeps, or a png/jpeg/gif/webp carried whole. Scripts and svg data stay empty. */
export function safePagesImageSrc(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (isPictureRef(raw)) return raw;
  if (raw.startsWith("data:")) return dataPicture(raw) ? raw : "";
  const href = safePagesHref(raw);
  if (!href.startsWith("https:")) return "";
  try {
    const url = new URL(href);
    return IMAGE_EXT.test(url.pathname + url.search) ? href : "";
  } catch {
    return "";
  }
}

/** A local picture of a kind and size a document can hold. */
export function acceptedImageFile(file: { type: string; size: number }): boolean {
  return /^image\/(?:png|jpeg|gif|webp)$/u.test(file.type.trim().toLowerCase()) && file.size > 0 && file.size <= MATERIAL_FILE_MAX_BYTES;
}

/** A picture caption as the person typed it; only the blank ends are dropped. */
export function safePagesImageCaption(value: unknown): string {
  return String(value ?? "").trim();
}

/** Pixel width for an image block. Zero means the picture uses the full line. */
export function safePagesImageWidth(value: unknown): number {
  const raw = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.max(MIN_IMAGE_WIDTH, Math.min(MAX_IMAGE_WIDTH, Math.round(raw)));
}

/** File name shown when an image has no separate caption. */
export function imageAlt(src: string): string {
  if (src.startsWith("picture:") || src.startsWith("data:")) return readPagesText("pages.media.image", "Image");
  try {
    const name = decodeURIComponent(new URL(src).pathname.split("/").pop() || "");
    return name || src;
  } catch {
    return src;
  }
}

/** Plain click stays in the editor. Command-click or Control-click opens the link. */
export function linkClickOpens(event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  if (event.button !== 0 || event.shiftKey || event.altKey) return false;
  return event.metaKey || event.ctrlKey;
}

/** A bookmark name as typed or fetched, kept whole; only the blank ends are dropped. A long one is shortened in display only. */
export function safePagesBookmarkTitle(value: unknown): string {
  return String(value ?? "").trim();
}

/** Short label for a bookmark card: the site, or the address of a mailto link. */
export function bookmarkLabel(href: string): string {
  const safe = safePagesHref(href);
  if (!safe) return "";
  if (safe.startsWith("mailto:")) return safe.slice("mailto:".length);
  try {
    return new URL(safe).hostname.replace(/^www\./u, "");
  } catch {
    return safe;
  }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;

/** Normalize a user-supplied link target, dropping anything that is not a safe navigable URL. */
export function safePagesHref(value: unknown): string {
  const text = String(value ?? "");
  if (CONTROL_CHARS.test(text)) return "";
  const raw = text.trim();
  if (!raw || /\s/u.test(raw)) return "";
  if (raw.startsWith("#")) return raw;
  if (raw.startsWith("/")) return raw.startsWith("//") || raw.startsWith("/\\") ? "" : raw;
  const candidate = HAS_SCHEME.test(raw) ? raw : BARE_DOMAIN.test(raw) ? "https://" + raw : "";
  if (!candidate) return "";
  try {
    const url = new URL(candidate);
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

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
