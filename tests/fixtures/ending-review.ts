import { isKnowledgeOrganize, organizedCardFor } from "./knowledge-organize.js";
import { isMemoryExtract, MEMORY_EXTRACT_EMPTY } from "./memory-extract.js";
import { isWorkTitle, WORK_TITLE_ANSWER } from "./work-title.js";
import { CODING_SESSION_TITLE_ANSWER, isCodingSessionTitle } from "./coding-session-title.js";

/** The ending review's answer (D1②) for the claims a test wants it to find: the next step as the ending, a sentence per kind. */
export function reviewAnswer(claims: readonly string[]): string {
  const sentence = (kind: string) => claims.includes(kind) ? `（${kind} 的原句）` : "";
  return JSON.stringify({ last: claims.includes("will_do") ? "next_step" : "result", changed: sentence("changed"), kept: sentence("kept"), forgot: sentence("forgot"), button: sentence("button") });
}

/**
 * A stand-in for the ending review in tests that script a round's model: a review request is told apart by the review's
 * own instructions, and answered with the claims `judge` finds in what it was given (the ending and the facts).
 */
export function endingReviewAnswer(body: { system?: unknown; messages?: unknown }, judge: (given: string) => string[]): string | undefined {
  // Anthropic-shaped requests carry the instructions in `system`, OpenAI-shaped ones in a system message.
  const system = body.system ?? (Array.isArray(body.messages) ? body.messages.filter(message => (message as { role?: unknown } | null)?.role === "system") : "");
  const systemText = JSON.stringify(system);
  // The Host's other background call beside a round: a new work's automatic title. Answered here too, so a script spends no turn on it.
  if (isWorkTitle(systemText)) return WORK_TITLE_ANSWER;
  if (isCodingSessionTitle(systemText)) return CODING_SESSION_TITLE_ANSWER;
  if (!systemText.includes("在这一轮结束时对用户说的话") && !systemText.includes("at the end of this round")) return undefined;
  return reviewAnswer(judge(JSON.stringify(body.messages ?? [])));
}

/**
 * The same for a loopback model that reads the request body itself: the "nothing found" answer for a review request,
 * undefined for the round's own calls, so a scripted model answers a review without spending one of its turns.
 */
export function endingReviewReply(raw: string): string | undefined {
  if (!raw.startsWith("{")) return undefined;
  return endingReviewAnswer(JSON.parse(raw) as { system?: unknown; messages?: unknown }, () => []);
}

/**
 * For a loopback model that is the Home's configured model and scripts a round's turns in order: answers the Home's own model
 * work that is not the round's, so the script spends its turns only on the round's calls. That is the ending review ("nothing
 * found"), project knowledge's card for each piece it organizes in the background a moment after something in the project
 * changed (specs/project-knowledge §5), and background memory extraction after a completed turn (memory.extract, empty drafts), a new work's automatic title
 * (assistant.work-title), and an untitled Coding session's title once its first round started (coding.session-title). Undefined for the round's calls.
 */
export function asideReply(raw: string): string | undefined {
  return endingReviewReply(raw)
    ?? (isKnowledgeOrganize(raw) ? organizedCardFor(raw) : undefined)
    ?? (isMemoryExtract(raw) ? MEMORY_EXTRACT_EMPTY : undefined)
    ?? (isWorkTitle(raw) ? WORK_TITLE_ANSWER : undefined);
}

/**
 * For tests that script a round's model and do not look at its ending review: wraps the test's fetch double so each
 * review request is answered "nothing found" with `answer`, and the script and the request counts see only the round's
 * own calls.
 */
export function answeringEndingReviews<U, I extends RequestInit | undefined>(answer: (text: string) => Response, scripted: (url: U, init: I) => Promise<Response>): (url: U, init: I) => Promise<Response> {
  return async (url, init) => {
    const raw = typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    const review = endingReviewReply(raw) ?? (isWorkTitle(raw) ? WORK_TITLE_ANSWER : undefined);
    return review ? answer(review) : scripted(url, init);
  };
}
