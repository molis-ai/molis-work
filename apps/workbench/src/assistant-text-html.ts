import { DIRECTORY_NOTICE_KEYS, type AssistantNotice, type AssistantSavedText } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiSayTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { assistantCodeHtml, assistantInlineHtml, assistantListHtml, assistantRepairListLine, ASSISTANT_LIST_ITEM, type AssistantTextPorts } from "./assistant-text-parts.js";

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

/** The stored owner and facts are the same in any language. Self-contained with the saved text reader for the browser. */
export function renderAssistantNoticeText(notice: AssistantNotice, read: UiSayTool["text"], saved: typeof renderAssistantSavedText, directory: typeof DIRECTORY_NOTICE_KEYS): string {
  const { text, directory_origin: origin, additional_count: count } = notice;
  if (notice.kind === "directory-read") {
    if (!origin || !("key" in text) || !Object.values(directory).some(keys => Object.hasOwn(keys, origin) && keys[origin] === text.key))
      return read({ owner: "workbench", key: "workbench.assistant-directory.invalid" });
    return read(text);
  }
  if (notice.kind === "material" && count && count > 0 && "key" in text)
    return read({ ...text, key: text.key === "workbench.assistant-notice.material"
      ? "workbench.assistant-notice.material-more" : "workbench.assistant-notice.material-untitled-more", args: [...(text.args ?? []), { name: "count", kind: "number", number: count }] });
  if ("key" in text && text.owner === "workbench" && text.key === "workbench.assistant-notice.followup-missed")
    return read({ ...text, args: text.args?.map(arg => arg.name === "at" && arg.kind === "date" ? { ...arg, style: "datetime-with-seconds" } : arg) });
  return saved(text, read);
}
