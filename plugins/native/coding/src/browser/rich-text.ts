import type { AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { renderCodingReport } from "./cards.js";
import { codingText } from "../words.js";

const NOTICE_KEYS = {
  "peer-update": "coding.subtask.notice.peer-update",
  "subagent-input": "coding.subtask.notice.subagent-input",
  "task-unavailable": "coding.subtask.notice.task-unavailable",
} as const satisfies Record<NonNullable<AgentTurnView["notice"]>, string>;

/**
 * After the SDK compacts context, earlier replies reach the model labelled "[retained assistant …]" or "[historical … run:…]",
 * and it sometimes opens its answer with one or several of them. They are the SDK's bookkeeping, not something said to the
 * person; only labels at the very start are dropped.
 */
// Prologue emits these display labels for compacted context. Removing them only affects presentation.
const COMPACTION_LABELS = /^(?:[^\S\n]*\[(?:retained|historical) [^\]\n]*\][^\S\n]*\n?)+/;

/** A digest opening has its own round record. Leave the original text and fingerprint untouched. */
export function turnHtml(turn: { kind: string; text: string; notice?: AgentTurnView["notice"] }, opening: boolean) {
  if (opening) return "";
  const text = turn.kind === "notice" && !turn.text && turn.notice ? codingText(NOTICE_KEYS[turn.notice]) : turn.text;
  return renderRichText(turn.kind === "assistant" ? text.replace(COMPACTION_LABELS, "") : text);
}

export function reportHtml(report: { title: string; body_markdown: string; run_id: string }) {
  return renderCodingReport({ title: report.title, run_id: report.run_id, body_html: renderRichText(report.body_markdown),
    primitives: { escape: value => escapeHtml(String(value)), icon: name => icon(name as Parameters<typeof icon>[0]), text: codingText, formatDate: value => value } });
}
