import { UI_HOST_CLIENT_CODES, type UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { FrameScope } from "../plugin-frame/types.js";
import type { ReviewDecision } from "./decisions.js";
import type { ReviewMemory } from "./memory.js";

/** What one showing of the list lives with: the caller's view, and the mount that owns what is written from it. */
export interface ReviewControl { readonly lifetime: FrameScope; readonly signal: AbortSignal; readonly mounted: FrameScope }
/** One answer's own outcome: saved, or handed back with why. */
export interface ReviewResult { readonly review_id: string; readonly receipt?: AgentReviewReceipt; readonly code?: string; readonly reason?: unknown }
export interface ReviewListReply { readonly reviews: readonly unknown[]; readonly html: string; readonly omitted: number }
export interface ReviewRecoveryReply { readonly view: { readonly receipt: AgentReviewReceipt }; readonly html: string }
interface Page { route(path: string): string; headers(): Record<string, string>; decide?(input: ReviewDecision, signal: AbortSignal): Promise<{ receipt: AgentReviewReceipt }> }
interface SubmissionReply { readonly results?: readonly ReviewResult[]; readonly not_saved?: readonly { review_id: string; version: string }[] }

export const isAbort = (error: unknown) => (error as Partial<Error> | null)?.name === "AbortError";
const codeOf = (error: unknown) => (error as Partial<UiRequestFailure> | null)?.code;
/** A write whose reply was lost or unreadable: it may be saved. */
const isLost = (error: unknown) => { const code = codeOf(error); return code === UI_HOST_CLIENT_CODES.outcomeUnknown || code === UI_HOST_CLIENT_CODES.invalidResponse; };

export function reviewRequests(page: Page, memory: ReviewMemory) {
  const init = (control: ReviewControl, writes: boolean) => ({
    headers: page.headers(), scope: control.mounted, signal: writes ? control.lifetime.signal : control.signal, fallback: t.text("workbench.agent-review.unavailable"),
  });
  /** Everything but a decision. What is read belongs to this showing; what is written, to the page. */
  const ask = async <T>(path: string, control: ReviewControl, body?: object): Promise<T> => {
    const reply = await molisWorkRequest<T>(page.route(path), body ? { ...init(control, true), body } : init(control, false));
    control.lifetime.assertCurrent(body ? undefined : control.signal);
    return reply;
  };
  /** Asks what became of a submission instead of sending it again. A second transport failure leaves it unknown: the next attempt asks the same. */
  const lookup = async (items: readonly ReviewDecision[], key: string, lost: Error, control: ReviewControl): Promise<ReviewResult[]> => {
    const query = new URLSearchParams({ submission_key: key });
    for (const item of items) { memory.saveSubmission(item, key); query.append("review_id", item.review_id); }
    control.lifetime.assertCurrent();
    let saved: SubmissionReply;
    try { saved = await molisWorkRequest<SubmissionReply>(page.route("/api/agent/reviews?" + query), init(control, true)); }
    catch (error) { throw isAbort(error) ? error : lost; }
    if (!Array.isArray(saved?.results)) throw lost;
    const found = new Map((saved.results as (ReviewResult & { version?: string })[]).map(row => [row.review_id, row]));
    const missing = new Map((saved.not_saved ?? []).map(row => [row.review_id, row.version]));
    const results = items.map((item): ReviewResult => {
      const row = found.get(item.review_id), matched = row?.receipt && row.version === item.version;
      // Empty lookups can race a save. Only a receipt or a positive absence check ends the lookup.
      const absent = missing.get(item.review_id) === item.version;
      if ((matched || absent) && memory.submission(item) === key) memory.saveSubmission(item, null);
      return matched ? row : { review_id: item.review_id, code: codeOf(lost) ?? "", reason: absent ? t.text("workbench.agent-review.not-saved") : lost.message };
    });
    if (!results.some(row => row.receipt)) throw items.some(item => memory.submission(item)) ? lost : new Error(t.text("workbench.agent-review.not-saved"));
    return results;
  };
  /** Sends decisions under one key, or asks about the submission they already went out with. */
  const submit = async (items: readonly ReviewDecision[], control: ReviewControl, send: (key: string) => Promise<ReviewResult[]>): Promise<ReviewResult[]> => {
    const previous = items.map(memory.submission).find(Boolean);
    let results: ReviewResult[];
    if (previous) {
      const lost = Object.assign(new Error(t.text("common.error.outcome-unknown")), { code: UI_HOST_CLIENT_CODES.outcomeUnknown });
      results = await lookup(items.filter(item => memory.submission(item) === previous), previous, lost, control);
    } else {
      const key = crypto.randomUUID();
      try { results = await send(key); }
      catch (error) { if (!isLost(error)) throw error; results = await lookup(items, key, error as Error, control); }
    }
    control.lifetime.assertCurrent();
    return results;
  };
  const post = <T>(control: ReviewControl, key: string, body: object) => molisWorkRequest<T>(page.route("/api/agent/reviews/decide"), { ...init(control, true), body, key });
  return {
    ask,
    /** One decision. It returns only with a receipt; anything else is thrown. */
    async decide(input: ReviewDecision, control: ReviewControl): Promise<AgentReviewReceipt> {
      if (page.decide) {
        const { receipt } = await page.decide(input, control.lifetime.signal);
        control.lifetime.assertCurrent();
        return receipt;
      }
      const [result] = await submit([input], control, async key => [{ review_id: input.review_id, ...await post<{ receipt: AgentReviewReceipt }>(control, key, input) }]);
      return result!.receipt!;
    },
    /** A round's answers together: one outcome for each. */
    decideAll: (items: readonly ReviewDecision[], control: ReviewControl) =>
      submit(items, control, async key => [...(await post<{ results?: readonly ReviewResult[] }>(control, key, { items })).results ?? []]),
  };
}
export type ReviewRequests = ReturnType<typeof reviewRequests>;
