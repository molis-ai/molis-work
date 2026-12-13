import type { CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { roundTask, type CodingRunView } from "./rounds.js";
import { compareTexts } from "@molis-ai/molis-work-plugin-sdk";

/** A file change as unified-diff text, from the original review's before and after text, with three lines of context around each change. */
function fileDiff(review: { before_text: string | null; after_text: string }): string {
  const ops = compareTexts(review.before_text ?? "", review.after_text).ops, keep = new Set<number>();
  ops.forEach((op, index) => { if (op.kind !== "equal") for (let near = Math.max(0, index - 3); near <= Math.min(ops.length - 1, index + 3); near++) keep.add(near); });
  const lines: string[] = [];
  ops.forEach((op, index) => {
    if (!keep.has(index)) { if (lines.at(-1) !== "…") lines.push("…"); return; }
    lines.push((op.kind === "insert" ? "+ " : op.kind === "delete" ? "- " : "  ") + op.line.text);
  });
  return lines.join("\n");
}

/** The Host supplies oversized input as on-demand material. Keep every applied round of this workspace. */
export function commitDraftMaterial(input: { planTitle?: string; rounds: ReadonlyArray<{ number: number; run: CodingRunView; change: CodingChangeSet }> }): { material: string; rounds: number[] } {
  const round = ({ number, run, change }: { number: number; run: CodingRunView; change: CodingChangeSet }) => {
    const answer = run.turns.filter(turn => turn.kind === "assistant").at(-1)?.text.trim() ?? "";
    const files = change.files.filter(file => file.review.execution === "applied").map(file =>
      `#### ${file.path} (${file.kind}, +${file.added_lines} −${file.removed_lines})\n${fileDiff(file.review)}`);
    return [`### Round ${number}`, `Request: ${roundTask(run).trim()}`, `Conclusion: ${answer}`, "Changes:", ...files].join("\n");
  };
  const head = input.planTitle ? [`Plan: ${input.planTitle}`] : [];
  const included = input.rounds.map(entry => ({ number: entry.number, text: round(entry) }));
  return { material: [...head, ...included.map(entry => entry.text)].join("\n\n"), rounds: included.map(entry => entry.number) };
}

export const COMMIT_DRAFT_OUTPUT = {
  name: "coding_commit_message",
  schema: { type: "object", additionalProperties: false, required: ["title", "bullets"],
    properties: { title: { type: "string" }, bullets: { type: "array", items: { type: "string" } } } },
};

export interface CommitMessageDraft { title: string; bullets: string[] }

export function composeCommitMessage({ title, bullets }: CommitMessageDraft): string {
  return bullets.length ? [title, "", ...bullets.map(bullet => `- ${bullet}`)].join("\n") : title;
}
