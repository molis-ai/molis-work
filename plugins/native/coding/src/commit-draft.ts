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

/** How many of the latest rounds that changed files a commit message is drafted from. */
export const COMMIT_DRAFT_ROUNDS = 6;
const LIMIT = 58_000, PER_FILE = 4_000;

/**
 * The plan, the person's requests, conclusions, and applied diffs. The person's requests go whole (decision 91): past the
 * size the oldest rounds give way first, then the diffs of the round left, never a cut through what the person asked.
 */
export function commitDraftMaterial(input: { planTitle?: string; rounds: ReadonlyArray<{ number: number; run: CodingRunView; change: CodingChangeSet }> }): { material: string; rounds: number[] } {
  const clip = (text: string, max: number) => text.length > max ? text.slice(0, max) + "\n… (rest omitted)" : text;
  const round = ({ number, run, change }: { number: number; run: CodingRunView; change: CodingChangeSet }, diffs = true) => {
    const answer = run.turns.filter(turn => turn.kind === "assistant").at(-1)?.text.trim() ?? "";
    const files = change.files.filter(file => file.review.execution === "applied").map(file =>
      `#### ${file.path} (${file.kind}, +${file.added_lines} −${file.removed_lines})${diffs ? `\n${clip(fileDiff(file.review), PER_FILE)}` : ""}`);
    return [`### Round ${number}`, `Request: ${roundTask(run).trim()}`, `Conclusion: ${clip(answer, 500)}`, "Changes:", ...files].join("\n");
  };
  const head = input.planTitle ? [`Plan: ${input.planTitle}`] : [];
  const included = input.rounds.map(entry => ({ number: entry.number, text: round(entry) }));
  const joined = () => [...head, ...included.map(entry => entry.text)].join("\n\n");
  while (included.length > 1 && joined().length > LIMIT) included.shift();
  if (included.length && joined().length > LIMIT) included[0]!.text = round(input.rounds.at(-1)!, false);
  return { material: joined(), rounds: included.map(entry => entry.number) };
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
