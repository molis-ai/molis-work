import { composePrompt, fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { COMPACTION, KEPT_PROSE_NOTE, SUMMARY_CUT_NOTE } from "../run-prompts.js";
import { fencedMaterialText, MATERIALS_NOTICE, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createPrologueError, MAX_COMPACTION_SUMMARY_BYTES, utf8ByteLength, wrapGeneratedSummary, type ContextCompactionExcerpt, type ContextCompactionRecord, type ContextCompactor, type Run, type Runtime, type StartRunInput } from "@prologue/sdk";
import { locallyChecked, structuredRoute, toolFreeInstructions } from "./prologue-structured-answer.js";

interface SelectionAnswer { selections: { record: number; startPart: number; endPart: number }[] }
const coordinate = { type: "integer" } as const;
const SELECTION_SCHEMA = { type: "object", required: ["selections"], properties: {
  selections: { type: "array", items: { type: "object", required: ["record", "startPart", "endPart"],
    properties: { record: coordinate, startPart: coordinate, endPart: coordinate } } },
} } as const;

/** The model selects coordinates; only the Host copies bytes from the original. */
function parts(text: string): string[] {
  const result: string[] = [];
  let part = "", count = 0, previous = "";
  // Session replay wraps tool output in JSON. Keep escaped newlines verbatim,
  // but make their paragraphs independently selectable. Bound single-line
  // minified data too, without breaking a Unicode code point.
  for (const character of text) {
    part += character; count++;
    if (character === "\n" || previous === "\\" && character === "n" || count >= 1024) {
      result.push(part); part = ""; count = 0;
    }
    previous = character;
  }
  if (part) result.push(part);
  return result;
}

type SelectionIssue = { code: "invalid_range" } | { code: "start_out_of_range"; record: number; partCount: number; startPart: number; endPart: number };

/** A repair receives coordinates, never a localized exception or a copy of an unexpected runtime error. */
function checkSelection(answer: SelectionAnswer, older: readonly ContextCompactionRecord[]): { excerpts: ContextCompactionExcerpt[] } | { error: SelectionIssue } {
  const excerpts: ContextCompactionExcerpt[] = [];
  let refused: SelectionIssue | undefined;
  for (const { record, startPart, endPart } of answer.selections) {
    if (record < 0 || record >= older.length || startPart < 1 || !Number.isSafeInteger(endPart) || endPart < startPart) {
      refused ??= { code: "invalid_range" }; continue;
    }
    const original = parts(older[record]!.text);
    // An empty record has nothing to keep: a pick on it selects nothing and invents nothing, so it is dropped.
    if (!original.length) continue;
    if (startPart > original.length) {
      refused ??= { code: "start_out_of_range", record, partCount: original.length, startPart, endPart };
      continue;
    }
    excerpts.push({ record, text: original.slice(startPart - 1, Math.min(endPart, original.length)).join("") });
  }
  // Picks that all name nothing real are no choice of "nothing new to keep".
  return !excerpts.length && refused ? { error: refused } : { excerpts };
}

/** At the end of the single repair attempt, fail with a diagnostic for the person. */
export function compactionSelection(answer: SelectionAnswer, older: readonly ContextCompactionRecord[]): { excerpts: ContextCompactionExcerpt[] } {
  const result = checkSelection(answer, older);
  if ("excerpts" in result) return result;
  const { error } = result;
  throw invalid(error.code === "invalid_range" ? "原文选择范围无效"
    : `原文选择超出记录范围：记录 ${error.record} 只有 ${error.partCount} 个片段，返回了 ${error.startPart}–${error.endPart}`);
}

/**
 * An answer in prose instead of a selection: kept as the summary (decision 70), marked as the model's own words, and fitted to what the
 * SDK takes for one (`MAX_COMPACTION_SUMMARY_BYTES` once wrapped; the cut is marked too, as the SDK's own summarizer marks it).
 */
function keptCompactionSummary(text: string, notices?: Set<OwnedPrompt>): string {
  notices?.add(KEPT_PROSE_NOTE);
  const summary = `${KEPT_PROSE_NOTE.body}\n${text}`;
  const overhead = utf8ByteLength(wrapGeneratedSummary(""));
  if (overhead + utf8ByteLength(summary) <= MAX_COMPACTION_SUMMARY_BYTES) return summary;
  notices?.add(SUMMARY_CUT_NOTE);
  const suffix = `\n${SUMMARY_CUT_NOTE.body}`;
  const room = MAX_COMPACTION_SUMMARY_BYTES - overhead - utf8ByteLength(suffix);
  let bytes = 0, cut = 0;
  for (const character of summary) {
    const size = utf8ByteLength(character);
    if (bytes + size > room) break;
    bytes += size; cut += character.length;
  }
  return `${summary.slice(0, cut)}${suffix}`;
}

function invalid(message: string) { return createPrologueError("CONTEXT_COMPACTION_INVALID", message); }

/** The person or the parent Run stopped: a cancel, not a bad answer (C-09). Nothing that arrives afterwards is kept. */
function cancelledCompaction(reason: unknown) {
  const error = createPrologueError("CANCELLED", "上下文整理已取消");
  if (reason !== undefined) Object.defineProperty(error, "cause", { value: reason, enumerable: false });
  return error;
}

/**
 * Tool-free selection, frozen to the parent model. No history store. An answer that came back is kept (decision 70): its usable picks,
 * or, when it does not fit the schema, its words as a marked summary. One repair is asked only when the answer is a selection record with
 * nothing usable in it. A cancel stays a cancel (C-09): it ends the wait and nothing that arrives afterwards is kept.
 */
export function createPrologueCompactor(input: {
  runtime: Pick<Runtime, "sessions">;
  connection: Pick<StartRunInput, "protocol" | "endpoint" | "model" | "credentialRef" | "promptCache">;
  prompt: string;
  selectPrompt?(prompt: OwnedPrompt): void;
  /** Prepared for the parent only if the SDK accepts this candidate. */
  summaryNotices?: Set<OwnedPrompt>;
  /** Optional output token ceiling from the round budget or per-model configuration. Absent leaves sizing to the provider/protocol default. */
  maxOutputTokens?: number;
}): ContextCompactor {
  // Copy the connection now: later settings changes must not alter this Run.
  const connection = { ...input.connection }, maxOutputTokens = input.maxOutputTokens;
  const prompt = composePrompt(fillPrompt(COMPACTION.body, { bytes: MAX_COMPACTION_SUMMARY_BYTES }), input.prompt);
  const route = structuredRoute(connection.protocol, { schema: SELECTION_SCHEMA, name: "compaction_selection" }, { tool: false });
  const params = { ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}), ...route.params };
  return async request => {
    input.summaryNotices?.clear();
    const cancelled = () => request.signal?.aborted === true;
    const stopped = () => cancelledCompaction(request.signal?.reason);
    if (cancelled()) throw stopped();
    const session = await input.runtime.sessions.create({ ephemeral: true });
    if (cancelled()) throw stopped();
    let run: Run | undefined, cancelling: Promise<void> | undefined;
    const cancel = () => run ? cancelling ??= Promise.resolve().then(() => run!.cancel()) : Promise.resolve();
    const onAbort = () => { void cancel().catch(() => {}); };
    request.signal?.addEventListener("abort", onAbort);
    try {
      if (cancelled()) throw stopped();
      // Freeze one history payload for both attempts. Its records include untrusted tool output.
      const history = fencedMaterialText({
        instructions: request.instructions ?? [], retained: request.retained ?? [],
        older: request.older.map(({ role, source, origin, text }, record) => {
          const segments = parts(text);
          return { record, role, source, origin, partCount: segments.length, parts: segments.map((text, index) => ({ part: index + 1, text })) };
        }),
      });
      let repair: { error: SelectionIssue; previous_output: string } | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (cancelled()) throw stopped();
        run = undefined; cancelling = undefined;
        input.selectPrompt?.(COMPACTION);
        input.selectPrompt?.(MATERIALS_NOTICE);
        run = await session.startRun({ ...connection, ...(Object.keys(params).length ? { params } : {}), messages: [
          ...toolFreeInstructions(prompt, route),
          { role: "user", text: history.text },
          // A repair carries only facts, what the check found and the previous output, as data under the fixed notice (S-13);
          // how to answer one is the registered compaction prompt's.
          ...(repair ? [{ role: "user" as const, text: fencedMaterialText(repair).text }] : []),
        ] });
        if (cancelled()) { await cancel(); throw stopped(); }
        const { text, answer } = await collectSelection(run, request.signal, cancel, request.reportUsage);
        if (cancelled()) throw stopped();
        if (!answer) return keptCompactionSummary(text, input.summaryNotices);
        if (repair) return compactionSelection(answer, request.older);
        const choice = checkSelection(answer, request.older);
        if ("excerpts" in choice) return choice;
        repair = { error: choice.error, previous_output: text };
      }
      throw invalid("整理结果无法纠正");
    } finally { request.signal?.removeEventListener("abort", onAbort); }
  };
}

function collectSelection(run: Run, signal: AbortSignal | undefined, cancel: () => Promise<void>, reportUsage: Parameters<ContextCompactor>[0]["reportUsage"]): Promise<{ text: string; answer?: SelectionAnswer }> {
  return new Promise((resolve, reject) => {
    let text = "", done = false, off = () => {};
    let recorded: Promise<void> = Promise.resolve();
    const finish = (error?: Error, answer?: SelectionAnswer) => {
      if (done) return;
      done = true; off(); signal?.removeEventListener("abort", abort);
      void (error ? cancel().catch(() => {}) : Promise.resolve()).then(() => recorded)
        .then(() => error ? reject(error) : resolve({ text, answer }), reject);
    };
    const abort = () => finish(cancelledCompaction(signal?.reason));
    signal?.addEventListener("abort", abort);
    off = run.subscribe(event => {
      if (done) return;
      if (signal?.aborted) { abort(); return; }
      if (event.type === "usage-recorded") {
        recorded = recorded.then(() => reportUsage?.({ callId: event.callId, receipt: event.receipt }));
        void recorded.catch(error => finish(error instanceof Error ? error : invalid("整理用量无法保存")));
      } else if (event.type === "text-delta") text += event.text;
      else if (event.type === "tool-call") finish(invalid("整理请求不能调用工具"));
      // Prologue can report a schema failure after delivering the entire paid answer.
      else if (event.type === "completed" || (event.type === "failed" && event.error.code === "MODEL_STRUCTURED_INVALID")) {
        const checked = event.type === "completed" ? locallyChecked(text, SELECTION_SCHEMA) : undefined;
        finish(text.trim() ? undefined : invalid("整理模型没有返回内容"), checked?.value as SelectionAnswer | undefined);
      } else if (event.type === "failed" || event.type === "cancelled") finish(invalid("整理模型调用未完成"));
    });
    // subscribe can replay an already settled SDK Run synchronously.
    if (done) off();
    else if (signal?.aborted) abort();
  });
}
