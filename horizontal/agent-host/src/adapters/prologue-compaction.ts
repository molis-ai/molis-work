import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createPrologueError, decodeJsonOutput, MAX_COMPACTION_SUMMARY_BYTES, utf8ByteLength, wrapGeneratedSummary, type ContextCompactionExcerpt, type ContextCompactionRecord, type ContextCompactor, type Run, type Runtime, type StartRunInput } from "@prologue/sdk";
import { windowOutputCeiling } from "./prologue-frozen.js";
import { readKeptJson } from "../kept-json.js";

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

/**
 * The selection the model's answer holds, read as far as it goes (decision 70: an answer that came back is kept). Models sometimes fence
 * it, put prose around it or are cut off by their output tokens: the object starting with its "selections" key is read from wherever it
 * starts, and a cut-off one is closed after its last complete pick. Each pick that names real parts is copied from the original; an end
 * past the record's last part is read as its last part; a pick that names nothing real is skipped, the way the SDK skips one. Only an
 * answer that carries no selection record, or whose picks all name nothing real, is refused: there is nothing in it to keep.
 */
export function compactionSelection(text: string, older: readonly ContextCompactionRecord[]): { excerpts: ContextCompactionExcerpt[] } {
  const at = text.search(/\{\s*"selections"\s*:/u);
  const read = readKeptJson(at >= 0 ? text.slice(at) : text);
  if (!read) throw invalid("整理结果不是有效的选择记录");
  const value = read.value;
  if (!value || typeof value !== "object" || !("selections" in value) || !Array.isArray(value.selections)) throw invalid("整理结果缺少原文选择");
  const excerpts: ContextCompactionExcerpt[] = [];
  let refused: string | undefined;
  for (const item of value.selections as unknown[]) {
    const { record, startPart, endPart } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (typeof record !== "number" || !Number.isSafeInteger(record) || record < 0 || record >= older.length
      || typeof startPart !== "number" || !Number.isSafeInteger(startPart) || startPart < 1
      || typeof endPart !== "number" || !Number.isSafeInteger(endPart) || endPart < startPart) { refused ??= "原文选择范围无效"; continue; }
    const original = parts(older[record]!.text);
    // An empty record has nothing to keep: a pick on it selects nothing and invents nothing, so it is dropped.
    if (!original.length) continue;
    if (startPart > original.length) { refused ??= `原文选择超出记录范围：记录 ${record} 只有 ${original.length} 个片段，返回了 ${startPart}–${endPart}`; continue; }
    excerpts.push({ record, text: original.slice(startPart - 1, Math.min(endPart, original.length)).join("") });
  }
  // Picks that all name nothing real are no choice of "nothing new to keep"; nor is a cut-off record that got no pick in before its end.
  if (!excerpts.length && (refused || read.cut)) throw invalid(refused ?? "整理结果在选出原文前就断了");
  return { excerpts };
}

/**
 * An answer in prose instead of a selection: kept as the summary (decision 70), marked as the model's own words, and fitted to what the
 * SDK takes for one (`MAX_COMPACTION_SUMMARY_BYTES` once wrapped; the cut is marked too, as the SDK's own summarizer marks it).
 */
function keptCompactionSummary(text: string): string {
  const summary = `${KEPT_PROSE_NOTE}\n${text.trim()}`;
  const overhead = utf8ByteLength(wrapGeneratedSummary(""));
  if (overhead + utf8ByteLength(summary) <= MAX_COMPACTION_SUMMARY_BYTES) return summary;
  const room = MAX_COMPACTION_SUMMARY_BYTES - overhead - utf8ByteLength(SUMMARY_CUT_NOTE);
  let bytes = 0, cut = 0;
  for (const character of summary) {
    const size = utf8ByteLength(character);
    if (bytes + size > room) break;
    bytes += size; cut += character.length;
  }
  return `${summary.slice(0, cut)}${SUMMARY_CUT_NOTE}`;
}

/** Words, not a selection record: no "selections" key anywhere, and not a bare JSON value either (that carries no words to keep). */
function answeredInProse(text: string): boolean {
  if (/"selections"\s*:/u.test(text)) return false;
  const whole = decodeJsonOutput(text, { allowCodeFence: true });
  return !whole.ok || typeof whole.value === "string";
}

const KEPT_PROSE_NOTE = "[The compaction model answered in its own words instead of choosing original excerpts; they are kept as given and may leave things out.]";
const SUMMARY_CUT_NOTE = "\n…[summary truncated]";

function invalid(message: string) { return createPrologueError("CONTEXT_COMPACTION_INVALID", message); }

/** The person or the parent Run stopped: a cancel, not a bad answer (C-09). Nothing that arrives afterwards is kept. */
function cancelledCompaction(reason: unknown) {
  const error = createPrologueError("CANCELLED", "上下文整理已取消");
  if (reason !== undefined) Object.defineProperty(error, "cause", { value: reason, enumerable: false });
  return error;
}

/**
 * Tool-free selection, frozen to the parent model. No history store. An answer that came back is kept (decision 70): its usable picks,
 * or, when it is prose, its words as a marked summary. One format repair is asked only when the answer is a selection record with
 * nothing usable in it. A cancel stays a cancel (C-09): it ends the wait and nothing that arrives afterwards is kept.
 */
export function createPrologueCompactor(input: {
  runtime: Pick<Runtime, "sessions">;
  connection: Pick<StartRunInput, "protocol" | "endpoint" | "model" | "credentialRef" | "promptCache">;
  prompt: string;
  /** Output token ceiling derived from the parent model's context window (`windowOutputCeiling`), replacing the old 4096 cap. */
  maxOutputTokens?: number;
}): ContextCompactor {
  // Copy the connection now: later settings changes must not alter this Run.
  const connection = { ...input.connection }, prompt = input.prompt, maxOutputTokens = input.maxOutputTokens ?? windowOutputCeiling(undefined);
  return async request => {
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
      let repair: { error: string; previous_output: string } | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (cancelled()) throw stopped();
        run = undefined; cancelling = undefined;
        run = await session.startRun({ ...connection, params: { maxOutputTokens }, messages: [
          { role: "system", text: prompt },
          { role: "user", text: JSON.stringify({ instructions: request.instructions ?? [], retained: request.retained ?? [],
            older: request.older.map((record, index) => ({ record: index, role: record.role, source: record.source, origin: record.origin,
              partCount: parts(record.text).length, parts: parts(record.text).map((text, index) => ({ part: index + 1, text })) })) }) },
          // A repair carries only facts, what the check found and the previous output, as data under the fixed notice (S-13);
          // how to answer one is the registered compaction prompt's.
          ...(repair ? [{ role: "user" as const, text: fencedMaterials(repair, "MATERIALS_" + randomUUID()) }] : []),
        ] });
        if (cancelled()) { await cancel(); throw stopped(); }
        const output = await collectSelection(run, request.signal, cancel, request.reportUsage);
        if (cancelled()) throw stopped();
        try { return compactionSelection(output, request.older); }
        catch (error) {
          if (answeredInProse(output)) return keptCompactionSummary(output);
          if (attempt === 1) throw error;
          repair = { error: error instanceof Error ? error.message : "原文坐标无效", previous_output: output };
        }
      }
      throw invalid("整理结果无法纠正");
    } finally { request.signal?.removeEventListener("abort", onAbort); }
  };
}

function collectSelection(run: Run, signal: AbortSignal | undefined, cancel: () => Promise<void>, reportUsage: Parameters<ContextCompactor>[0]["reportUsage"]): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "", done = false, off = () => {};
    let recorded: Promise<void> = Promise.resolve();
    const finish = (error?: Error) => {
      if (done) return;
      done = true; off(); signal?.removeEventListener("abort", abort);
      void (error ? cancel().catch(() => {}) : Promise.resolve()).then(() => recorded)
        .then(() => error ? reject(error) : resolve(text), reject);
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
      else if (event.type === "failed" || event.type === "cancelled") finish(invalid("整理模型调用未完成"));
      // An answer stopped by its output tokens is still the answer that came: what it holds is read as far as it goes.
      else if (event.type === "completed") finish(text.trim() ? undefined : invalid("整理模型没有返回内容"));
    });
    // subscribe can replay an already settled SDK Run synchronously.
    if (done) off();
    else if (signal?.aborted) abort();
  });
}
