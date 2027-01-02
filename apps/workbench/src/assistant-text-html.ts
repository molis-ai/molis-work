import { type AssistantPendingReview, type AssistantSavedText, type AssistantWorkView, type AssistantReviewDisplay, type AssistantReviewField, type FormattedReviewField } from "@molis-ai/molis-work-contracts/services/assistant";
import { readReviewWords, type AgentReviewRemember, refusedAsUnreadable, type AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { OwnedTextRef, UiSayTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { citationHtml, citationOf, escapeHtml, listArg, textArgs, type Citation } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderFullChange, renderOpens, renderReads } from "./agent-review-diff.js";

export interface AssistantTextPorts {
  say(key: string, args?: Record<string, string | number>): string;
  objects: AssistantWorkView["objects"];
  materials?: readonly Pick<AssistantWorkView["rounds"][number]["materials"][number], "title" | "citation">[];
  /** Hears each citation as it is marked: which source, and which line of it. */
  cited?(citation: Citation): void;
  language(hint: string): string;
  tokens(text: string, language: string): Array<[string | null, string]>;
}

const LANGUAGE_NAME: Record<string, string> = {
  ts: "TypeScript", js: "JavaScript", json: "JSON", py: "Python", sh: "Shell", yaml: "YAML", html: "HTML", css: "CSS",
  go: "Go", rust: "Rust", java: "Java", c: "C", sql: "SQL", diff: "Diff", markdown: "Markdown",
};

/**
 * The pieces of a large code block as kinds and lengths: the kinds it uses, then one mark a piece, its kind's place in that
 * list ("-" for plain text) followed by its length in base 36, e.g. `keyword string|03.-1.12`. The page builds the
 * coloured nodes from the block's text by this map, so the tokenizer stays on the Host.
 */
export function assistantPaintMap(pieces: ReadonlyArray<[string | null, string]>): string {
  const kinds: string[] = [];
  const marks = pieces.map(([kind, value]) => {
    if (!kind) return "-" + value.length.toString(36);
    if (!kinds.includes(kind)) kinds.push(kind);
    return kinds.indexOf(kind).toString(36) + value.length.toString(36);
  });
  return kinds.join(" ") + "|" + marks.join(".");
}

export function assistantCodeHtml(code: string, hint: string, ports: AssistantTextPorts, original = false, closed = true): string {
  // The lines exactly as written, first and last included (VUX-33). Copy takes them from `data-code`, never from the coloured
  // DOM; a blank last line, which a line break at the end of <pre> would not show, is held open by a <br>.
  const text = String(code || "");
  const guessed = /^\s*[\[{]/.test(text) && /[\]}]\s*$/.test(text) ? "json" : /^\s*\$ /.test(text) ? "sh" : /^(@@|\+\+\+|---) /m.test(text) ? "diff" : "";
  const resolved = ports.language(hint || "");
  const language = (typeof resolved === "string" ? resolved : "") || guessed, lines = text.split(/\r\n|[\r\n]/).length;
  // A block past a slice goes out as its text and the map of its pieces; the page colours it a slice a frame (assistantPaintMap).
  // A lone CR keeps the ordinary body: the paint path builds its text from the raw source and has no <br> to show that line.
  const pieces = language && text.length <= 400000 ? ports.tokens(text, language) : null, paint = pieces && text.length > 16000 && !/\r(?!\n)/u.test(text) ? assistantPaintMap(pieces) : "";
  // HTML parsing normalizes literal CRs, including in attributes. Character references keep the source line endings; in the
  // body a lone CR also needs a <br>, because a browser draws that character as a space (the same rule as Coding and /rich-text).
  const cr = (value: string) => escapeHtml(value).replace(/\r(?!\n)/g, "&#13;<br>").replace(/\r/g, "&#13;");
  const source = escapeHtml(text).replace(/\r/g, "&#13;");
  const body = pieces && !paint ? pieces.map(([kind, value]) => kind ? `<span class="tok-${escapeHtml(kind)}">${cr(value)}</span>` : cr(value)).join("") : cr(text);
  const count = (key: string) => escapeHtml(ports.say(key, { n: lines }));
  // VUX-33: offer a fold for a long block only once its fence is complete.
  const foldable = closed && lines > 18;
  // One finished line for a shell is a command: the page can offer to put it at the prompt of the person's terminal.
  const command = closed && !original && ["sh", "bash", "shell"].includes(language) && Boolean(text.trim()) && !/\p{Cc}/u.test(text.trim());
  const html = `<figure class="assistant-code" data-lines="${lines}"${command ? " data-command" : ""}${foldable ? " data-folded" : ""} data-code="${source}"${paint ? ` data-paint="${escapeHtml(paint)}"` : ""}><figcaption class="assistant-code-head"><span class="assistant-code-lang">${escapeHtml(LANGUAGE_NAME[language] || hint || ports.say("workbench.assistant-code-grow.code"))}</span><span class="assistant-code-lines">${count("workbench.assistant-code-grow.lines")}</span><button class="assistant-code-copy" type="button">${escapeHtml(ports.say("common.control.copy"))}</button></figcaption><pre><code${original ? ' translate="no"' : ""}>${body}${text.endsWith("\n") ? "<br>" : ""}</code></pre>${foldable ? `<button class="assistant-code-more" type="button" aria-expanded="false">${count("workbench.assistant-code-grow.show-all-n-n")}</button>` : ""}</figure>`;
  return original ? html.replaceAll("\r", "&#13;") : html;
}

const BT = /* @__PURE__ */ String.fromCharCode(96);
const FORMATTING = /* @__PURE__ */ [BT + "[^" + BT + "]+" + BT, "\\*\\*[^*]+\\*\\*", "__[^_]+__", "~~[^~]+~~", "\\*[^*\\s][^*]*\\*", "(?<![\\w])_[^_\\s][^_]*_(?![\\w])"].join("|");
const INLINE = /* @__PURE__ */ [FORMATTING,
  "\\[[^\\]]+\\]\\([^)\\s]+\\)", "https?://[^\\s<>「」（）()，。；、]+", "「[^」]{1,80}」", "“[^”]{1,80}”", "\"[^\"\\n]{1,80}\""].join("|");
const link = (label: string, href: string): string => /^(https?:\/\/|mailto:)/i.test(href)
  ? `<a class="assistant-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>` : escapeHtml(label);

/** A local Markdown destination is authored as part of the link, never
 * inferred from its label. Only a host-issued line address in this very
 * answer becomes a marker. It grants no read or navigation capability. */
function inlineLink(label: string, href: string, ports: AssistantTextPorts) {
  const cited = ports.materials && citationOf(href, ports.materials.map(item => item.citation));
  if (!cited) return link(label, href);
  ports.cited?.(cited);
  const name = ports.materials![cited.index]!.title;
  return citationHtml(assistantInlineHtml(label, ports), cited, ports.say("workbench.assistant-source.preview", { name }));
}

function quotedWords(token: string, ports: AssistantTextPorts): string {
  const name = token.slice(1, -1);
  const named = ports.objects.flatMap((item, index) => item.title === name ? [index] : []);
  if (!named.length) return escapeHtml(token[0]!) + assistantInlineHtml(name, ports, true) + escapeHtml(token.at(-1)!);
  const index = named.find(at => ports.objects[at]!.open);
  const item = index === undefined ? undefined : ports.objects[index];
  if (!item?.open) return escapeHtml(token);
  const { subject, open } = item;
  // The same subject may be both input and result. An unavailable namesake still makes the title ambiguous.
  for (const at of named) {
    const other = ports.objects[at]!;
    if (other.subject.kind !== subject.kind || other.subject.id !== subject.id ||
      other.open && (other.open.surface !== open.surface || other.open.id !== open.id)) return escapeHtml(token);
  }
  // Streamed replies reuse unchanged buttons and their click listeners. A list index can outlive its destination.
  const target = JSON.stringify([subject.kind, subject.id, open.surface, open.id]);
  return `<button class="assistant-inline-object" type="button" data-assistant-object="${index}" data-assistant-target="${escapeHtml(target)}" aria-label="${escapeHtml(ports.say("workbench.assistant-notice.open-named", { title: name }))}">${escapeHtml(name)}</button>`;
}

export function assistantInlineHtml(text: string, ports: AssistantTextPorts, formattingOnly = false): string {
  let html = "", last = 0;
  for (const match of text.matchAll(new RegExp(formattingOnly ? FORMATTING : INLINE, "g"))) {
    html += escapeHtml(text.slice(last, match.index));
    const token = match[0], inside = (tag: string, edge: number) => `<${tag}>${assistantInlineHtml(token.slice(edge, -edge), ports, formattingOnly)}</${tag}>`;
    if (token.startsWith(BT)) html += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
    else if (token.startsWith("**") || token.startsWith("__")) html += inside("strong", 2);
    else if (token.startsWith("~~")) html += inside("s", 2);
    else if (token.startsWith("[")) { const at = token.indexOf("]("); html += inlineLink(token.slice(1, at), token.slice(at + 2, -1), ports); }
    else if (/^https?:/i.test(token)) html += link(token, token);
    else if (token.startsWith("「") || token.startsWith("“") || token.startsWith("\"")) {
      html += quotedWords(token, ports);
    } else html += inside("em", 1);
    last = match.index + token.length;
  }
  return html + escapeHtml(text.slice(last));
}

export const ASSISTANT_LIST_ITEM = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;

/**
 * Repairs `lines[index]` in place and returns it: a bullet missing its space next to another list item gets the space, so
 * later reads of the same line (block starts, list bodies) agree. Only prose is read this way, never a fence's text.
 */
export function assistantRepairListLine(lines: string[], index: number): string {
  const line = lines[index]!;
  const loose = /^(\s*)([-•])([^\s\-•].*)$/.exec(line);
  if (loose) {
    const neighbor = new RegExp("^\\s*\\" + loose[2] + "\\s+\\S");
    if ([lines[index - 1], lines[index + 1]].some(value => value !== undefined && neighbor.test(value))) {
      lines[index] = loose[1]! + loose[2]! + " " + loose[3];
    }
  }
  return lines[index]!;
}

interface ListItem { task: string | null; parts: Array<string | List>; }
interface List { ordered: boolean; start: number; items: ListItem[]; }
const listHtml = (list: List): string => {
  const tag = list.ordered ? "ol" : "ul";
  return `<${tag}${list.ordered && list.start > 1 ? ` start="${list.start}"` : ""}>${list.items.map(item => `<li${item.task === null ? "" : ` class="assistant-task${item.task === " " ? "" : " is-done"}"`}>${item.task === null ? "" : '<span class="assistant-task-box"></span>'}${item.parts.map(part => typeof part === "string" ? part : listHtml(part)).join("")}</li>`).join("")}</${tag}>`;
};

/** Keep the Assistant's indentation rules, including blank-separated items and indented continuation lines. */
export function assistantListHtml(lines: string[], start: number, ports: AssistantTextPorts): { html: string; end: number; count: number } {
  const roots: List[] = [], stack: Array<{ indent: number; list: List }> = [];
  let index = start, lastItem: ListItem | null = null;
  while (index < lines.length) {
    const line = assistantRepairListLine(lines, index);
    if (!line.trim()) { if (index + 1 < lines.length && ASSISTANT_LIST_ITEM.test(assistantRepairListLine(lines, index + 1))) { index += 1; continue; } break; }
    const match = ASSISTANT_LIST_ITEM.exec(line);
    if (!match) {
      if (lastItem && /^\s{2,}\S/.test(line)) { lastItem.parts.push("<br>" + assistantInlineHtml(line.trim(), ports)); index += 1; continue; }
      break;
    }
    const indent = match[1]!.replace(/\t/g, "  ").length, ordered = /\d/.test(match[2]!);
    while (stack.length && indent < stack[stack.length - 1]!.indent) stack.pop();
    let top = stack[stack.length - 1];
    if (!top || indent > top.indent) {
      const list: List = { ordered, start: Number(match[2]!.replace(/\D/g, "")), items: [] };
      if (top && lastItem) lastItem.parts.push(list); else roots.push(list);
      stack.push(top = { indent, list });
    }
    const task = /^\[( |x|X)\]\s+(.*)$/.exec(match[3]!);
    const item: ListItem = { task: task ? task[1]! : null, parts: [assistantInlineHtml(task ? task[2]! : match[3]!, ports)] };
    top.list.items.push(item); lastItem = item; index += 1;
  }
  return { html: roots.map(listHtml).join(""), end: index, count: roots.length };
}

const OPEN = '<div class="assistant-rich">';

/** Assistant-only Markdown projection, with the same block rules as its original browser renderer. */
export function renderAssistantTextHtml(text: string, ports: AssistantTextPorts): string {
  return `${OPEN}${blocks(text, ports)}</div>`;
}

/**
 * One active turn. The caller already holds everything it displayed; only the last
 * unclosed block stays here. Offsets count JS string units on both sides of the wire.
 * A replacement (including a changed set of object links) starts a fresh turn.
 */
export function streamAssistantText(ports: AssistantTextPorts) {
  let tail = "", sealed = 0, children = 0;
  return (delta: string) => {
    const from = sealed, keep = children, head = from ? "" : OPEN;
    const source = tail + delta;
    let consumed = 0, fixed = 0;
    const html = blocks(source, ports, (end, length, count) => { consumed = end; fixed = length; children = keep + count; });
    tail = source.slice(consumed);
    sealed += head.length + fixed;
    return { from, keep, open: OPEN.length, html: head + html + "</div>" };
  };
}

function blocks(text: string, ports: AssistantTextPorts, seal?: (end: number, htmlLength: number, children: number) => void): string {
  const source = String(text || "");
  // Only mixed or CR line endings need a separate record of the original separators.
  const parts = source.includes("\r") ? source.split(/(\r\n|[\r\n])/) : null;
  const lines = parts ? parts.filter((_, index) => index % 2 === 0) : source.split("\n");
  const openingFence = /^\s*(`{3,}|~{3,})(.*)$/;
  const isRule = (line: string) => /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
  const isTableAt = (at: number) => lines[at]!.includes("|") && at + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[at + 1]!);
  const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim());
  const startsBlock = (at: number) => openingFence.test(lines[at]!) || ASSISTANT_LIST_ITEM.test(assistantRepairListLine(lines, at)) || /^#{1,6}\s/.test(lines[at]!) || /^\s*>/.test(lines[at]!) || isRule(lines[at]!) || isTableAt(at);
  // List repair can change a line and look one line ahead. Count offsets before
  // repair. A trailing CR might still acquire its LF on the next packet.
  const offsets: number[] = [];
  if (seal) {
    let at = 0;
    for (const [i, line] of lines.entries()) { offsets.push(at); at += line.length + (parts?.[i * 2 + 1]?.length ?? 1); }
  }
  let index = 0, html = "", count = 0, atomic = true;
  while (index < lines.length) {
    const line = lines[index]!;
    // A heading, rule or closed fence is complete at its newline. Otherwise
    // leave the lookahead for lists and tables in the active suffix.
    if (seal && index && (atomic || index + 3 < lines.length) && !(offsets[index] === source.length && source.endsWith("\r"))) {
      seal(offsets[index]!, html.length, count);
    }
    if (!line.trim()) { index += 1; continue; }
    count++;
    atomic = true;
    const fence = openingFence.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const close = new RegExp("^\\s*" + mark[0] + "{" + mark.length + ",}\\s*$");
      const start = ++index;
      while (index < lines.length && !close.test(lines[index]!)) index += 1;
      const code = parts ? parts.slice(2 * start, 2 * index - 1).join("") : lines.slice(start, index).join("\n");
      html += assistantCodeHtml(code, fence[2]!.trim(), ports, false, index < lines.length);
      index += 1; continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const tag = heading[1]!.length <= 1 ? "h3" : heading[1]!.length === 2 ? "h4" : "h5";
      html += `<${tag} class="assistant-rich-heading">${assistantInlineHtml(heading[2]!.replace(/\s+#+\s*$/, ""), ports)}</${tag}>`; index += 1; continue;
    }
    if (isRule(line)) { html += "<hr>"; index += 1; continue; }
    atomic = false;
    if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index]!)) {
        if (quoted.length) quoted.push(parts?.[2 * index - 1] ?? "\n");
        quoted.push(lines[index]!.replace(/^\s*>\s?/, "")); index += 1;
      }
      // A quote that reaches the end can still be carrying the last line of an open fence.
      if (index === lines.length - 1 && lines[index] === "") quoted.push(parts?.[2 * index - 1] ?? "\n");
      html += `<blockquote>${blocks(quoted.join(""), ports)}</blockquote>`; continue;
    }
    if (isTableAt(index)) {
      const head = cells(line), aligns = cells(lines[index + 1]!).map(cell => cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : "");
      index += 2;
      const cell = (tag: string, value: string, at: number) => `<${tag}${aligns[at] ? ` style="text-align: ${aligns[at]};"` : ""}>${assistantInlineHtml(value, ports)}</${tag}>`;
      html += `<div class="assistant-table"><table><thead><tr>${head.map((value, at) => cell("th", value, at)).join("")}</tr></thead><tbody>`;
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim()) { html += `<tr>${cells(lines[index]!).map((value, at) => cell("td", value, at)).join("")}</tr>`; index += 1; }
      html += "</tbody></table></div>"; continue;
    }
    if (ASSISTANT_LIST_ITEM.test(assistantRepairListLine(lines, index))) { const list = assistantListHtml(lines, index, ports); html += list.html; count += list.count - 1; index = list.end; continue; }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim() && (!paragraph.length || !startsBlock(index))) {
      paragraph.push(assistantInlineHtml(lines[index]!, ports)); index += 1;
    }
    html += `<p>${paragraph.join("<br>")}</p>`;
    atomic = index < lines.length - 1 && !lines[index]!.trim();
  }
  return html;
}

/** Plain text, drawn by the SDK only for the Host-owned label. The owner's original can be arbitrarily long. */
export function renderAssistantSavedText(text: AssistantSavedText, read: UiSayTool["text"]): string {
  return "original" in text ? text.label ? read(text.label) + "\n" + text.original : text.original : read(text);
}

// R8 display catalog keyed by the review owner's document kind.
const REVIEW_KIND = {
  command: ["workbench.assistant-review.run-command", "terminal"],
  "text-edit": ["workbench.assistant-review.edit-file", "code"],
  "file-changes": ["workbench.assistant-review.edit-file", "code"],
  mcp: ["workbench.assistant-review.call-external-tool", "external"],
  operation: ["workbench.assistant-review.change-data", "edit"],
  "tool-operation": ["workbench.assistant-review.change-data", "edit"],
  rewind: ["workbench.assistant-review.change-data", "edit"],
} satisfies Record<Exclude<AssistantPendingReview["kind"], "step-continuation">, readonly [string, string]>;

const HAND_OVER_KIND = ["workbench.assistant-review.hand-over-kind", "external"] as const, TOOL_KIND = ["workbench.assistant-review.tool-kind", "external"] as const;

const escaped = (original: string) => escapeHtml(original).replaceAll("\r", "&#13;");
/** The page holds only the platform's dictionary. A plugin's word stays as the Host read it: read again there, it would fall back to English. */
const fixedWord = (ref: OwnedTextRef, words: string) => '<span' + ("key" in ref && ref.owner === "workbench" ? ' data-assistant-review-copy="' + escaped(JSON.stringify(ref)) + '"' : "") + ' translate="no">' + escaped(words) + '</span>';

type FieldParts = { readonly copy: (words: AgentReviewWords) => string; readonly say: (key: string) => string; readonly ports: AssistantTextPorts };
const fieldParts = (ports: AssistantTextPorts, read: UiSayTool["text"]): FieldParts => ({ ports,
  copy: words => words.map(word => typeof word === "string" ? '<span translate="no">' + escaped(word) + '</span>' : fixedWord(word, read(word))).join(""),
  say: key => fixedWord({ owner: "workbench", key }, ports.say(key)) });
const plainFieldsHtml = (fields: readonly AssistantReviewField[], { copy, say }: FieldParts) => {
  const plain = fields.filter(field => !field.format);
  return plain.length ? `<dl class="assistant-fields">${plain.map(field => `<dt>${copy(field.label)}</dt><dd>${field.reads !== undefined ? renderReads(String(field.value[0]), field.reads, say("workbench.assistant-review.read-whole"), escaped)
    : field.opens === undefined ? copy(field.value) : renderOpens(field.opens, String(field.value[0]), escaped)}</dd>`).join("")}</dl>` : "";
};
/** Code, text and changes as blocks, then the exact arguments folded. `drawn`: the changes stand somewhere else already. */
const codeFieldsHtml = (fields: readonly AssistantReviewField[], { copy, say, ports }: FieldParts, drawn = false) => {
  let html = "";
  for (const field of fields) {
    if (!field.format || field.format === "exact" || (drawn && field.format === "diff")) continue;
    html += `<div class="assistant-field-code"><p class="assistant-field-label">${copy(field.label)}</p>`;
    if (field.value) html += assistantCodeHtml(field.value, field.format, ports, true);
    html += "</div>";
  }
  const exact = fields.filter((field): field is FormattedReviewField => field.format === "exact");
  return exact.length ? html + `<details class="assistant-exact"><summary>${say("workbench.assistant-review.exact-arguments-capability")}</summary>${exact.map(field => `<p class="assistant-muted">${copy(field.label)}</p><pre><span translate="no">${escaped(field.value)}</span></pre>`).join("")}</details>` : html;
};
const reviewFields = (review: Pick<AssistantPendingReview, "fields">): readonly AssistantReviewField[] =>
  review.fields.map(field => field.format ? { label: [field.label], value: field.value, format: field.format } : { label: [field.label], value: [field.value] });

/** Which sub-task asks, above a card shown in the conversation that handed it out. `by`: the role or the plugin that does it; without one, the Assistant itself. */
export function renderAssistantAskedFromHtml({ work_id, title, by }: { work_id: string; title: string; by?: string }, read: UiSayTool["text"]): string {
  const word = by === undefined ? { owner: "workbench", key: "workbench.assistant-review.part-asks", args: textArgs({ title }) } : { owner: "workbench", key: "workbench.assistant-review.part-asks-by", args: textArgs({ title, by }) };
  return `<p class="assistant-muted" data-assistant-asked-from="${escaped(work_id)}">${fixedWord(word, read(word))}</p>`;
}

/** A write that left and whose answer never came: what it was, and the person's one word on whether it happened. */
export function renderAssistantUnsettledHtml(write: NonNullable<AssistantWorkView["unsettled_writes"]>[number], ports: AssistantTextPorts, read: UiSayTool["text"], display?: AssistantReviewDisplay): string {
  const parts = fieldParts(ports, read), { copy, say } = parts, fields = display?.fields ?? reviewFields(write);
  const answer = (said: "happened" | "not-happened", key: string) => `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-write-said="${said}">${say(key)}</button>`;
  return `<div class="assistant-card-head"><span class="assistant-card-kicker is-attention"><span class="assistant-state-ring" data-mw-state="verify" aria-hidden="true"></span>${say("workbench.agent-review.reconcile")}</span></div>`
    + `<p class="assistant-card-title">${copy(display?.summary ?? [write.summary])}</p><p class="assistant-muted">${say("workbench.agent-review.unknown-write")}</p>${plainFieldsHtml(fields, parts)}${codeFieldsHtml(fields, parts)}`
    + `<div class="assistant-card-actions">${answer("happened", "workbench.agent-review.happened")}${answer("not-happened", "workbench.agent-review.did-not-happen")}</div>`;
}

const keptWord = ({ hand_over, kind }: AssistantPendingReview, how: AgentReviewRemember) => hand_over ? "workbench.agent-review.hand-always"
  : how === "files" ? "workbench.agent-review.deck-always-files" : kind === "command" ? "workbench.agent-review.deck-always" : "workbench.assistant-review.allow-remember-tool";

/** The review owns the exact source words and the display role of each field. The browser only retitles fixed spans. */
export function renderAssistantReviewHtml(review: AssistantPendingReview, ports: AssistantTextPorts, read: UiSayTool["text"], display?: AssistantReviewDisplay): string {
  const parts = fieldParts(ports, read), { copy, say } = parts;
  const { approve, reject, keep = [] } = review.decisions;
  // Which files the last choice covers stands with the hint, which is drawn again as the choices change.
  const others = keep.includes("files") && review.same_files ? `<br>${say("workbench.agent-review.deck-always-files")}<br>${copy([{ owner: "workbench", key: "workbench.agent-review.deck-always-files-desc", args: textArgs({ directory: review.same_files.directory, suffix: review.same_files.suffix }) }])}` : "";
  // The page swaps this line when the decisions change (browser/assistant/review.ts), so it is always there, empty when the card already says why.
  const hint = (offered: string) => refusedAsUnreadable(approve) ? `<p class="assistant-card-hint" hidden></p>` : `<p class="assistant-card-hint">${approve.available ? say(offered) + others : fixedWord(approve.reason, read(approve.reason))}</p>`;
  // 「每步先问我」 (PWA-156): nothing is held but the step itself, so it asks to go on, not to run something.
  if (review.kind === "step-continuation") return `<div class="assistant-card-head"><span class="assistant-card-kicker is-attention"><span class="assistant-state-ring" data-mw-state="approval" aria-hidden="true"></span>${say("workbench.assistant-review.step-asks")}</span></div><p class="assistant-card-title">${copy([review.summary])}</p>`
    + review.fields.map(field => `<p class="assistant-muted">${copy([field.value])}</p>`).join("")
    + `<div class="assistant-card-actions">${approve.available ? `<button class="mw-btn mw-btn--primary mw-btn--sm" type="button" data-assistant-decision="approve">${say("workbench.assistant-review.step-go-on")}</button>` : ""}${reject.available ? `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-assistant-decision="reject">${say("workbench.assistant-review.step-not-now")}</button>` : ""}${approve.available && keep.includes("conversation") ? `<button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-assistant-decision="approve" data-assistant-remember="conversation">${say("workbench.agent-review.step-no-more")}</button>` : ""}</div>${hint(keep.includes("conversation") ? "workbench.agent-review.step-choose-hint" : "workbench.agent-review.step-continue-hint")}`;
  const { hand_over: handing } = review, [kind, kindIcon] = handing ? HAND_OVER_KIND : review.by_tool ? TOOL_KIND : REVIEW_KIND[review.kind];
  const fields = display?.fields ?? reviewFields(review);
  let html = `<div class="assistant-card-head"><span class="assistant-card-kicker is-attention"><span class="assistant-state-ring" data-mw-state="approval" aria-hidden="true"></span>${say("common.run-state.needs-decision")}</span><span class="assistant-card-badge"><span data-assistant-review-glyph="${kindIcon}"></span>${say(kind)}</span></div><p class="assistant-card-title">${copy(display?.summary ?? [review.summary])}</p>`;
  html += plainFieldsHtml(fields, parts);
  if (handing?.folders && approve.available) html += `<label class="mw-field"><span class="mw-field__label">${say("workbench.assistant-review.field.hand-folder")}</span><select class="mw-select" data-assistant-folder translate="no">${handing.folders.items.map(({ workspace_id, name }) => `<option value="${escaped(workspace_id)}"${workspace_id === handing.folders!.chosen ? " selected" : ""}>${escaped(name)}</option>`).join("")}</select></label>`;
  const pages = review.kind === "text-edit" ? fields.flatMap(field => field.format === "diff" ? [{ label: readReviewWords(field.label, read), value: field.value }] : []) : [];
  if (pages.length) {
    html += assistantCodeHtml(pages[0]!.value, "diff", ports, true);
    if (pages.length > 1) html += renderFullChange(pages, "full-change", escaped);
  }
  html += codeFieldsHtml(fields, parts, pages.length > 0);
  // Where a yes for this one time says nothing, the lasting one leads.
  const lasting = handing?.lasting_only === true;
  const choices = (approve.available && !lasting ? `<button class="mw-btn mw-btn--primary mw-btn--sm" type="button" data-assistant-decision="approve">${say(handing ? "workbench.agent-review.hand-once" : "workbench.assistant-review.allow-run")}</button>` : "")
    + (approve.available ? keep.map((how, index) => `<button class="mw-btn mw-btn--${lasting && index === 0 ? "primary" : "secondary"} mw-btn--sm" type="button" data-assistant-decision="approve" data-assistant-remember="${how}">${how === "sends" && handing?.sends ? copy([{ owner: "workbench", key: "workbench.agent-review.hand-always-sends", args: textArgs({ what: listArg(handing.sends.what.map(one => readReviewWords(one, read))) }) }]) : say(handing?.sends ? "workbench.agent-review.hand-always-in" : keptWord(review, how))}</button>`).join("") : "")
    + (reject.available ? `<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-assistant-decision="reject">${say(handing ? "workbench.agent-review.hand-no" : "workbench.agent-review.reject")}</button>` : "");
  if (handing?.sends && approve.available) return html + `<div class="assistant-card-actions">${choices}</div><p class="assistant-card-hint">${copy([{ owner: "workbench", key: "workbench.agent-review.hand-always-sends-desc", args: textArgs({ place: handing.sends.place }) }])}</p>`;
  return html + `<div class="assistant-card-actions">${choices}</div>${hint(!handing ? keep.includes("permanent") ? "workbench.assistant-review.decision-hint-keep" : "workbench.assistant-review.decision-hint" : keep.length ? "workbench.assistant-review.hand-over-hint" : "workbench.assistant-review.hand-over-folder-hint")}`;
}
