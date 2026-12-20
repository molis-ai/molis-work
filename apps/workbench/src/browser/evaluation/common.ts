import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  EvaluationRoundQuestion, EvaluationSetId, EvaluationStep, EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../failure-toast.js";

const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };

export const readText = globalThis.t.text;
export const esc = escapeHtml;

/** One of the evaluation's actions, as the page's own (`/api/evaluation/*`, evaluation/http.ts in the Host). */
export function callEvaluation<T>(path: string, body: object = {}, signal?: AbortSignal): Promise<T> {
  return page.molisWorkRequest("/api/evaluation/" + path, { body, fallback: readText("workbench.settings-evaluation.load-failed"), ...(signal ? { signal } : {}) }) as Promise<T>;
}

export function callObservation<T>(path: string, body: object = {}): Promise<T> {
  return page.molisWorkRequest("/api/observation/" + path, { body, fallback: readText("workbench.settings-evaluation.load-failed") }) as Promise<T>;
}

/** What went wrong, in the dictionary's words, on the page's toast. */
export const showFailure = (error: unknown) => toastFailure(error, readText("workbench.settings-evaluation.load-failed"));

/** The shipped sets by name, each word written out in full (decision 97). */
export const SET_NAMES: Readonly<Record<EvaluationSetId, { readonly name: string; readonly about: string }>> = {
  board: { name: "workbench.settings-evaluation.set-board", about: "workbench.settings-evaluation.set-board-about" },
  report: { name: "workbench.settings-evaluation.set-report", about: "workbench.settings-evaluation.set-report-about" },
  tool: { name: "workbench.settings-evaluation.set-tool", about: "workbench.settings-evaluation.set-tool-about" },
  proof: { name: "workbench.settings-evaluation.set-proof", about: "workbench.settings-evaluation.set-proof-about" },
};

/** A question's title: a shipped one's in the reader's language, the person's own as they wrote it. */
export const titleOf = (question: Pick<EvaluationRoundQuestion, "title" | "title_text">): string =>
  question.title_text ? globalThis.say.text(question.title_text) : question.title;

/** The mark before a question or a step: right, wrong, or nothing can be said. A verdict not settled yet has none. */
export function mark(verdict: EvaluationVerdict | null): string {
  if (verdict === "passed") return `<span class="ev-mark ev-mark--ok" role="img" aria-label="${esc(readText("workbench.settings-evaluation.mark-right"))}">${icon("check")}</span>`;
  if (verdict === "failed") return `<span class="ev-mark ev-mark--no" role="img" aria-label="${esc(readText("workbench.settings-evaluation.mark-failed"))}">${icon("x")}</span>`;
  if (verdict === "unknown") return `<span class="ev-mark ev-mark--na" role="img" aria-label="${esc(readText("workbench.settings-evaluation.mark-cannot-tell"))}">?</span>`;
  return `<span class="ev-mark" aria-hidden="true">·</span>`;
}

/** A step's own outcome as a verdict: done, not done, or not known. */
export const stepVerdict = (step: Pick<EvaluationStep, "outcome">): EvaluationVerdict => step.outcome === "succeeded" ? "passed" : step.outcome === "unknown" ? "unknown" : "failed";

/** More right, more wrong or the same, as a count of questions. */
export function delta(after: number, before: number): string {
  if (after === before) return `<span class="ev-low">${esc(readText("workbench.settings-evaluation.delta-same"))}</span>`;
  const words = readText(after > before ? "workbench.settings-evaluation.delta-more-right" : "workbench.settings-evaluation.delta-more-wrong", { count: { kind: "number", number: Math.abs(after - before), style: "decimal" } });
  return `<span class="ev-delta ev-delta--${after > before ? "up" : "down"}">${esc(words)}</span>`;
}

export const number = (value: number) => ({ kind: "number" as const, number: Number(value) || 0, style: "decimal" as const });

export const when = (iso: string | null | undefined, style: "month-day" | "datetime" = "datetime"): string => {
  if (!iso) return "";
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? readText("common.generated.formatted", { value: { kind: "date", at: at.toISOString(), style } }) : iso;
};

/** How many seconds, written the way the reader counts them. */
export const seconds = (ms: number | null): string => ms === null ? "–" : readText("workbench.settings-evaluation.seconds", { count: number(Math.round(ms / 1000)) });

/** How many tokens, in the reader's large numbers. */
export const tokens = (count: number): string => readText("common.generated.formatted", { value: { kind: "number", number: count, style: "compact" } });

export const percent = (part: number, whole: number): string => whole ? readText("common.generated.formatted", { value: { kind: "number", number: part / whole, style: "percent" } }) : "–";
