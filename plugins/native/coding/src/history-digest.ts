import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { CodingDraftResult } from "./route-actions.js";
import { personalSupplement, roundTaskText, type CodingRunView } from "./rounds.js";
import { planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingRefusalText } from "./words.js";
import { activeLeafSteps } from "./active-steps.js";

/**
 * Carrying a long session forward once its history no longer fits.
 *
 * The runtime replays every earlier round verbatim, tool output included, and refuses to start once that no longer
 * fits the model's window. A digest round starts without the replay: its task opens with an account of each earlier
 * round and says plainly that tool output was not carried, so the model rereads a file instead of recalling it.
 *
 * The account is written by the model from the rounds' own records (the person approved the cost): what the session is
 * for, what was done and decided, what was rejected, what is left. It builds on the summary the latest digest round
 * already carried rather than rereading every round, and the Host's own facts — which files changed, how the latest
 * round ended — travel beside it, so a slip in the summary cannot hide them. When the model cannot write it, the
 * Host's record-based digest stands in and the page says so. Nothing is stored beside the rounds themselves.
 *
 * What the person added while rounds ran and is still in force travels in all three, in their own words and with the
 * round and input it came from, so neither the summary nor the record-based digest can drop one (spec ai-input-receipts §20).
 */

/**
 * A round that started from the digest of earlier rounds carries it ahead of its own request. These headings are for
 * the model to read; what each part is, Coding keeps in the round's record (rounds.ts), never by finding them again.
 */
export const HISTORY_DIGEST_MARKER = "[Earlier conversation summary]\n";
const HISTORY_DIGEST_TASK_HEAD = "\n\n[Current turn task]\n";
/** Past this share of the window, replaying the session leaves a round too little room for its own work (decisions 70 and 84: 75–80%). */
export const HISTORY_DIGEST_RATIO = 0.8;
const LIMIT = 24_000;
/** Size budget for the selected history that the summary is written from. */
const MATERIAL_LIMIT = 58_000;
/** The person's standing supplements; past this the oldest give way, named by input, never silently. */
const STANDING_LIMIT = 16_000;
const PHASE: Record<string, string> = { completed: "completed", failed: "failed", stopped: "stopped", cancelled: "cancelled", "reconcile-required": "needs reconciliation" };

const clip = (text: string, size: number) => {
  const flat = text.trim();
  return cutWithEllipsis(flat, size, { prefixLength: size });
};
/**
 * The person's words are never cut (decision 91): a digest quotes a request or supplement whole when it fits, and
 * otherwise says where it is whole — in the material every digest round carries (`earlierWordsMaterial`). The words the
 * model reads around them are the model's, in English; the person's own stay as they wrote them.
 */
export const EARLIER_WORDS_TITLE = "The person's words in earlier rounds, in full";
/**
 * Where a reader finds words too long to quote here. `carried`: the reader has the material (a digest round); the model
 * writing the summary does not, so it is told the words reach the next round whole instead (`historySummaryMaterial`).
 */
const wordsAre = (carried: boolean) => carried ? `in full in the material "${EARLIER_WORDS_TITLE}"`
  : `not included here; the round after this summary carries them in full in the material "${EARLIER_WORDS_TITLE}", so refer to them rather than restate them`;
const quote = (text: string, room: number, carried: boolean) => text.length <= room ? text : `(the person's words, ${text.length} characters, ${wordsAre(carried)})`;

/** Only complete, directly quoted passages retain coordinates. A model-written summary is a new text. */
function paragraphs(parts: readonly (string | MaterialText)[]): MaterialText {
  return joinMaterialText(...parts.flatMap((part, i) => i ? ["\n\n", part] : [part]));
}

/** Every earlier round's request and supplements, whole, for the model to read when the digest points to them. */
export function earlierWordsMaterial(runs: readonly CodingRunView[]): AgentTextMaterial | null {
  if (!runs.length) return null;
  const supplements = standingSupplements(runs);
  const sections = runs.flatMap((run, index) => [`## Round ${index + 1}`, joinMaterialText("Request:\n", roundTaskText(run)),
    ...supplements.filter(turn => turn.round === index + 1).map(turn => `Supplement (input ${turn.input_id}):\n${turn.text}`)]);
  return planTextMaterial({ material_id: `coding-earlier-words-${runs.at(-1)!.ref.run_id}`, title: EARLIER_WORDS_TITLE, ...paragraphs(sections) });
}

const changedFiles = (run: AgentRunView) =>
  [...new Set(run.activity.filter(item => item.activity_kind === "file-change" && item.state === "completed" && item.target).map(item => item.target!))];

function commandReceiptEnd(item: AgentRunView["activity"][number]): "ok" | "failed" | "unknown" | null {
  if (item.activity_kind !== "command") return null;
  if (item.state === "failed") return "failed";
  if (item.state !== "completed") return "unknown";
  if (typeof item.command_end === "number") return item.command_end === 0 ? "ok" : "failed";
  return item.command_end === "timed-out" ? "failed" : "unknown";
}

function roundVerificationFacts(run: AgentRunView): {
  failedCommands: string[];
  unknownCommands: string[];
  staleAfterEdit: boolean;
  unfinishedSteps: string[];
} {
  const failedCommands: string[] = [];
  const unknownCommands: string[] = [];
  let lastPassIndex = -1;
  let lastEditIndex = -1;
  run.activity.forEach((item, idx) => {
    if (item.activity_kind === "file-change" && item.state === "completed") lastEditIndex = idx;
    const end = commandReceiptEnd(item);
    if (end === "ok") lastPassIndex = idx;
    else if (end === "failed") failedCommands.push(clip(item.target || item.name, 140));
    else if (end === "unknown") unknownCommands.push(clip(item.target || item.name, 140));
  });
  const staleAfterEdit = lastEditIndex >= 0 && lastPassIndex >= 0 && lastEditIndex > lastPassIndex;
  const unfinishedSteps = activeLeafSteps(run.step_board?.nodes ?? [])
    .filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state))
    .map(node => `${node.title ? `"${node.title}"` : node.id} (${node.unknown_outcome ? "needs-reconciliation" : node.state})`);
  return { failedCommands, unknownCommands, staleAfterEdit, unfinishedSteps };
}

function round(run: CodingRunView, number: number, detailed: boolean, carried: boolean): MaterialText {
  const asked = roundTaskText(run), answer = [...run.turns].reverse().find(turn => turn.kind === "assistant")?.text ?? "";
  const files = changedFiles(run);
  const verify = roundVerificationFacts(run);
  const phaseLabel = run.phase === "completed"
    ? (verify.unknownCommands.length ? "round ended, results pending verification" : verify.unfinishedSteps.length ? "round ended, plan incomplete" : PHASE.completed)
    : (PHASE[run.phase] ?? run.phase);
  const limit = detailed ? 1500 : 300;
  const request = asked.text.length <= limit ? asked : quote(asked.text, limit, carried);
  const lines: string[] = [];
  if (answer.trim()) lines.push(`- Conclusion: ${clip(answer, detailed ? 3000 : 600)}`);
  if (files.length) lines.push(`- Changed files: ${files.slice(0, 20).join(", ")}${files.length > 20 ? ` (+${files.length - 20} more; ${files.length} total)` : ""}`);
  const commands = (items: string[]) => items.slice(0, 8).join(" | ") + (items.length > 8 ? ` (+${items.length - 8} more)` : "");
  if (verify.failedCommands.length) lines.push(`- Failed commands: ${commands(verify.failedCommands)}`);
  if (verify.unknownCommands.length) lines.push(`- Unknown command outcomes (needs verification, not completed): ${commands(verify.unknownCommands)}`);
  if (verify.staleAfterEdit) lines.push(`- Verification note: files were edited after the last passing check; the earlier check is stale`);
  if (verify.unfinishedSteps.length) lines.push(`- Unfinished plan steps: ${verify.unfinishedSteps.slice(0, 10).join(", ")}${verify.unfinishedSteps.length > 10 ? ` (+${verify.unfinishedSteps.length - 10} more; ${verify.unfinishedSteps.length} total)` : ""}`);
  if (run.phase !== "completed" && run.stop_reason) lines.push(`- Stop reason: ${clip(run.stop_reason, 200)}`);
  return joinMaterialText(`Round ${number} (${phaseLabel})\n- Request: `, request, lines.length ? "\n" + lines.join("\n") : "");
}

/**
 * The supplements still in force, from the runs' own input records: those the model took in (applied) or replied with
 * (read). Withdrawn ones are out; unread ones are not lost but ride into the next round from the session's queue, so
 * listing them here would claim the model saw them. The Host's notes and turns without an input record are not the
 * person's supplements. A supplement carried into a later round counts by its latest state, in the order first sent.
 */
function standingSupplements(runs: readonly AgentRunView[]): Array<{ round: number; input_id: string; text: string }> {
  const latest = new Map<string, { round: number; input_id: string; text: string; state: string }>();
  runs.forEach((run, index) => {
    for (const turn of run.turns) {
      if (!turn.steer) continue;
      const text = personalSupplement(turn) ?? latest.get(turn.steer.id)?.text;
      if (text?.trim()) latest.set(turn.steer.id, { round: index + 1, input_id: turn.steer.id, text, state: turn.steer.state });
    }
  });
  return [...latest.values()].filter(entry => entry.state === "applied" || entry.state === "read").map(({ state: _state, ...entry }) => entry);
}

/** The standing supplements as the person's words, quoted with their source; the oldest give way first, named. */
function standingSection(runs: readonly AgentRunView[], carried: boolean): string {
  const entries = standingSupplements(runs);
  if (!entries.length) return "";
  let lines = entries.map(entry => `- Round ${entry.round} supplement (input ${entry.input_id}): ${entry.text.length <= STANDING_LIMIT / 2 ? `"${entry.text}"` : quote(entry.text, 0, carried)}`);
  const left: string[] = [];
  while (lines.length > 1 && lines.reduce((sum, line) => sum + line.length + 1, 0) > STANDING_LIMIT) { left.push(entries[left.length]!.input_id); lines = lines.slice(1); }
  return [`Standing supplements from the person (verbatim, in send order; later supplements supersede earlier conflicts):`,
    ...(left.length ? [`- ${left.length} earlier supplements are not written out here for space (the person's words are ${wordsAre(carried)}): inputs ${left.join(", ")}`] : []), ...lines].join("\n");
}

/** The digest of every earlier round, newest in most detail, fitted to a fixed size by shortening the oldest first. */
/** A digest round's text: the account of earlier rounds, then the round's own request. */
const withDigest = (account: MaterialText, task: string | MaterialText) =>
  joinMaterialText(HISTORY_DIGEST_MARKER, account, HISTORY_DIGEST_TASK_HEAD, task);

export function codingHistoryDigest(runs: readonly CodingRunView[], task: string): string {
  return withDigest(recordsAccount(runs), task).text;
}

/** The Host's own record-based account of every earlier round, newest in most detail, fitted by shortening the oldest first. */
function recordsAccount(runs: readonly CodingRunView[]): MaterialText {
  const head = `Host record-based account of the first ${runs.length} rounds in this session. Raw tool output is not carried into this round: reread files when you need their contents rather than relying on memory. For modified files, trust the current workspace.`;
  const detailed = new Set(runs.slice(-3)), standing = standingSection(runs, true);
  let parts = runs.map((run, index) => round(run, index + 1, detailed.has(run), true));
  let omitted = 0;
  const size = () => head.length + standing.length + parts.reduce((sum, part) => sum + part.text.length + 2, 0);
  // Oldest rounds give way first: to one line pointing at their words, then left out with a count, never silently and never cut.
  for (let index = 0; size() > LIMIT && index < parts.length - 3; index++) parts[index] = { text: `Round ${index + 1} (${runs[index]!.phase}): its request is ${wordsAre(true)}.` };
  while (size() > LIMIT && parts.length > 3) { parts = parts.slice(1); omitted++; }
  return paragraphs([head, ...(standing ? [standing] : []), ...(omitted ? [`${omitted} earlier rounds are left out here (what the person said in them is ${wordsAre(true)}).`] : []), ...parts]);
}

/** The account a digest round carried ahead of its own request, as Coding recorded it when the round started. */
const carriedDigest = (run: CodingRunView): string | null => run.round?.digest?.account ?? null;

/**
 * What the summary is written from: the summary the latest digest round carried (it covers every round before that
 * one), what the person added that is still in force (from every round), then each round from there on — the request,
 * the conclusion, the files it changed and how it ended. Oldest rounds are shortened, then left out with a count, when
 * it runs long; the supplements come before the rounds so no cut reaches them.
 */
export function historySummaryMaterial(runs: readonly CodingRunView[]): string {
  let from = 0, previous: string | null = null;
  for (let index = runs.length - 1; index > 0; index--) {
    const carried = carriedDigest(runs[index]!);
    if (carried) { from = index; previous = carried; break; }
  }
  const later = runs.slice(from);
  let parts = later.map((run, index) => round(run, from + index + 1, true, false).text);
  let omitted = 0;
  const head = previous ? `Previous summary (covering rounds 1–${from}):\n${clip(previous, 24_000)}` : "", standing = standingSection(runs, false);
  const size = () => head.length + standing.length + parts.reduce((sum, part) => sum + part.length + 2, 0);
  for (let index = 0; size() > MATERIAL_LIMIT && index < parts.length - 3; index++) parts[index] = round(later[index]!, from + index + 1, false, false).text;
  // Whole rounds give way, never a cut through the middle of what the person said.
  while (size() > MATERIAL_LIMIT && parts.length > 1) { parts = parts.slice(1); omitted++; }
  return [head, standing, ...(omitted ? [`${omitted} later rounds omitted.`] : []), ...parts].filter(Boolean).join("\n\n");
}

/** The model's summary as the digest a round carries, with the Host's own facts beside it. */
export function summaryDigest(runs: readonly CodingRunView[], summary: string, task: string): string {
  return withDigest(modelAccount(runs, summary), task).text;
}

/** The model's summary as the account a round carries, with the Host's own facts beside it. */
function modelAccount(runs: readonly CodingRunView[], summary: string): MaterialText {
  const head = `Model-written summary of the first ${runs.length} rounds in this session, followed by Host-verified facts; when they differ, trust the Host's facts. Raw tool output is not carried into this round: reread files when you need their contents rather than relying on memory. For modified files, trust the current workspace.`;
  const files = [...new Set(runs.flatMap(changedFiles))];
  const facts = [
    `Host-verified facts:`,
    files.length ? `- Files changed in rounds 1–${runs.length}: ${files.slice(0, 60).join(", ")}${files.length > 60 ? ` (+${files.length - 60} more; ${files.length} total)` : ""}` : `- No files changed in rounds 1–${runs.length}`,
    "- Latest round:",
  ].join("\n");
  const latest = joinMaterialText(facts, "\n", round(runs.at(-1)!, runs.length, true, true));
  const standing = standingSection(runs, true);
  return paragraphs([head, summary, latest, ...(standing ? [standing] : [])]);
}

export interface HistoryDigest extends MaterialText {
  /** The account of earlier rounds alone, kept with the round so a later digest builds on it. */
  account: string;
  /** How many earlier rounds it covers. */
  rounds: number;
  source: "model" | "records";
  truncated: boolean;
  usage?: { input: number; output: number };
  problem?: string;
}

/**
 * The digest a round carries: the model's summary, or the Host's own record-based one when the model cannot write it.
 * The model answers beside the project's queue, perhaps minutes later. `beforeWrite` runs once it has, however it answered
 * (a summary, or a failure such as the timeout) and before anything is recorded: a call withdrawn meanwhile (cancelled,
 * revoked, stopped) ends there instead of falling back to the record-based digest and going on to start the round.
 */
export async function writeHistoryDigest(runs: readonly CodingRunView[], task: MaterialText, draft: (material: string) => Promise<CodingDraftResult>,
  beforeWrite: () => Promise<void>, recordUsage: (usage: { input: number; output: number }) => void): Promise<HistoryDigest> {
  // Keep the visible account (also the seed for a future summary) free of injected evidence.
  // The actual dispatch retains complete quoted material and its original attribution.
  const told = (make: (source: readonly CodingRunView[]) => MaterialText) => {
    const sent = make(runs);
    const account = sent.material_notice_offsets?.length
      ? make(runs.map(run => run.round?.model_origin ? { ...run, round: { ...run.round, model_origin: undefined } } : run)) : sent;
    return { account: account.text, rounds: runs.length, ...withDigest(sent, task) };
  };
  const fromRecords = (error: unknown): HistoryDigest => ({ ...told(recordsAccount), source: "records", truncated: false, problem: codingRefusalText(error, "coding.error.digest-failed") });
  let answer: CodingDraftResult | undefined, failure: unknown;
  try { answer = await draft(historySummaryMaterial(runs)); } catch (error) { failure = error; }
  await beforeWrite();
  if (!answer) return fromRecords(failure);
  try {
    if (answer.usage) recordUsage(answer.usage);
    return { ...told(source => modelAccount(source, answer.text)), source: "model", truncated: answer.truncated, ...(answer.usage ? { usage: answer.usage } : {}) };
  } catch (error) { return fromRecords(error); }
}

export type HistoryDigestReason =
  | { code: "requested" }
  | { code: "compaction-failed" }
  | { code: "context-ratio"; percent: number }
  | { code: "context-budget-exceeded" };

/** Whether the next round should start from a digest, and why, from what the latest round left in the window. */
export function nextHistoryMode(latest: AgentRunView | undefined, requested: boolean): { history: "session" | "digest"; reason?: HistoryDigestReason } {
  if (!latest) return { history: "session" };
  if (requested) return { history: "digest", reason: { code: "requested" } };
  // Replaying the same history would ask for the same compaction again; the digest does not need one.
  if (latest.phase === "failed" && latest.stop_category === "compaction-failed") return { history: "digest", reason: { code: "compaction-failed" } };
  const window = latest.frozen.model_context?.window_tokens, used = latest.usage.context?.tokens;
  if (window && used !== undefined && used > window * HISTORY_DIGEST_RATIO) return { history: "digest", reason: { code: "context-ratio", percent: Math.round(used / window * 100) } };
  return { history: "session" };
}
