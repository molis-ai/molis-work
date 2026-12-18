import { CODING_SESSION_TITLE_ANSWER, isCodingSessionTitle } from "./coding-session-title.js";
import { isKnowledgeOrganize, organizedCardFor } from "./knowledge-organize.js";
import { isMemoryExtract, MEMORY_EXTRACT_EMPTY } from "./memory-extract.js";
import { isWorkTitle, WORK_TITLE_ANSWER } from "./work-title.js";

/**
 * A loopback model that scripts a round's turns in order also gets the Host's own calls beside the round. These tell them apart by
 * the registered instructions and answer them, so the script spends its turns only on the round's calls.
 */

/** A new work's or an untitled Coding session's automatic title; undefined for every other call. */
export function titleReply(raw: string): string | undefined {
  return isWorkTitle(raw) ? WORK_TITLE_ANSWER : isCodingSessionTitle(raw) ? CODING_SESSION_TITLE_ANSWER : undefined;
}

/**
 * Every call the Home's configured model gets beside a round: a title, project knowledge's card for each piece it organizes a moment
 * after something in the project changed (specs/project-knowledge §5), and memory extraction after a completed turn (no drafts).
 */
export function asideReply(raw: string): string | undefined {
  return titleReply(raw)
    ?? (isKnowledgeOrganize(raw) ? organizedCardFor(raw) : undefined)
    ?? (isMemoryExtract(raw) ? MEMORY_EXTRACT_EMPTY : undefined);
}

/** Wraps a test's fetch double so a title request is answered with `answer`, and the script and the request counts see only the round's own calls. */
export function answeringTitles<U, I extends RequestInit | undefined>(answer: (text: string) => Response, scripted: (url: U, init: I) => Promise<Response>): (url: U, init: I) => Promise<Response> {
  return async (url, init) => {
    const title = titleReply(typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "");
    return title ? answer(title) : scripted(url, init);
  };
}
