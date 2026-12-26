import { agentHostNoticeText, isAgentPeerNotice, type AgentPeerNotice, type AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderRichText, type RichTextOptions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { codingText } from "../words.js";

const NOTICE_KEYS = {
  "peer-update": "coding.subtask.notice.peer-update",
  "subagent-input": "coding.subtask.notice.subagent-input",
  "task-unavailable": "coding.subtask.notice.task-unavailable",
} as const satisfies Record<AgentPeerNotice, string>;

/**
 * After the SDK compacts context, earlier replies reach the model labelled "[retained assistant …]" or "[historical … run:…]",
 * and it sometimes opens its answer with one or several of them. They are the SDK's bookkeeping, not something said to the
 * person; only labels at the very start are dropped.
 */
// Prologue emits these display labels for compacted context. Removing them only affects presentation.
const COMPACTION_LABELS = /^(?:[^\S\n]*\[(?:retained|historical) [^\]\n]*\][^\S\n]*\n?)+/;

/**
 * Where the last block of `text` that can still change starts, looking from `from` (a place this returned before). A blank line outside
 * a code fence closes what came before it, unless the next line goes on with a list (or may yet, once it is typed out) or is indented
 * under one. `whole`: outside a fence there is raw HTML or a link's definition, whose meaning reaches across paragraphs.
 */
function openFrom(text: string, from: number): { readonly open: number; readonly whole: boolean } {
  let at = from, open = from, fence = "", indent = 0, blank = false, whole = false;
  while (at < text.length) {
    const next = text.indexOf("\n", at), line = text.slice(at, next < 0 ? text.length : next);
    const [, lead = "", mark = "", rest = ""] = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (!fence) {
      whole ||= /^ {0,3}(?:<[a-z!/?]|\[[^\]\n]+\]:)/i.test(line);
      if (blank && /^(?!(?:[-*+]|\d+[.)]?)(?:\s|$))\S/.test(line)) open = at;
      if (mark && !(mark[0] === "`" && rest.includes("`"))) { fence = mark; indent = lead.length; }
    } else if (mark[0] === fence[0] && mark.length >= fence.length && lead.length <= indent + 3 && !rest.trim()) fence = "";
    blank = !fence && !line.trim();
    if (next < 0) break;
    at = next + 1;
  }
  return { open, whole };
}

/**
 * The rich text of a reply as it is being written: a paragraph that is closed is parsed once and kept, and each time only the open end is
 * parsed again, so a long reply costs no more per update than a short one. A finished reply is drawn whole (`renderRichText`). So is one
 * with raw HTML or a link's definition in it: what those say reaches across paragraphs. `options` say which links are citations.
 */
export function writtenHtml(options: RichTextOptions = {}): (text: string) => string {
  let closed = "", html = "", whole = false;
  return text => {
    if (!text.startsWith(closed)) { closed = html = ""; whole = false; }
    const found = whole ? null : openFrom(text, closed.length);
    if (!found || found.whole) { whole = true; return renderRichText(text, options); }
    const { open } = found;
    if (open > closed.length) { html += renderRichText(text.slice(closed.length, open), options); closed = text.slice(0, open); }
    return html + renderRichText(text.slice(open), options);
  };
}

/** A turn's rich text. `write` draws a reply still being written (`writtenHtml`); without it the turn is drawn whole. */
export function turnHtml(turn: { kind: string; text: string } & Pick<AgentTurnView, "notice" | "recovered" | "history" | "other_session">, write: (text: string) => string = renderRichText) {
  // The person's request and later additions are searchable as typed, including Markdown and literal angle brackets.
  if (turn.kind === "user") return turn.text ? `<p>${escapeHtml(turn.text)}</p>` : "";
  if (turn.kind === "notice" && !turn.text) {
    // A notice is a sentence of ours with names in it, not Markdown: a title keeps its own characters.
    const words = isAgentPeerNotice(turn.notice) ? codingText(NOTICE_KEYS[turn.notice]) : agentHostNoticeText(turn, codingText);
    return words ? `<p>${escapeHtml(words).replaceAll("\n", "<br>")}</p>` : "";
  }
  return write(turn.kind === "assistant" ? turn.text.replace(COMPACTION_LABELS, "") : turn.text);
}

/** A round's report: its body goes through the shared Markdown path; this only frames it and says which round it came from. */
export function reportHtml(report: { title: string; body_markdown: string; run_id: string }) {
  return `<article class="coding-report" data-coding-report="${escapeHtml(report.run_id)}">
    <header class="coding-report-head">
      <h1>${escapeHtml(report.title)}</h1>
      <p class="coding-report-source">${escapeHtml(uiText.text("coding.report.source", { run: report.run_id }))}</p>
    </header>
    <div class="coding-report-body mw-prose">${renderRichText(report.body_markdown)}</div>
  </article>`;
}
