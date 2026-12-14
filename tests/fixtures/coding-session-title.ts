import { pluginPromptBody } from "./prompt-body.js";

/**
 * Coding names a session still under its untitled marker with the Home's text model, in the background once a round has started
 * (`coding.session-title`, decision 91 ④). A loopback model that scripts a round's turns tells that request apart by the registered
 * instruction's opening line, and answers it without spending one of the round's turns. The opening is
 * read from the shipped prompt file, so a wording change there needs nothing here.
 */
const OPENING = pluginPromptBody("coding", "coding.session-title").split("\n")[0]!.trim();

export const CODING_SESSION_TITLE = "测试会话";

export function isCodingSessionTitle(raw: string): boolean {
  return raw.includes(OPENING);
}

/** The structured answer the title schema asks for: one JSON object, `{"title": "..."}`. */
export const CODING_SESSION_TITLE_ANSWER = JSON.stringify({ title: CODING_SESSION_TITLE });
