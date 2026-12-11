import { readFileSync } from "node:fs";

/**
 * Coding names a session still under its untitled marker with the Home's text model, in the background once a round has started
 * (`coding.session-title`, decision 91 ④). A loopback model that scripts a round's turns tells that request apart by the registered
 * instruction's opening line, in either shipped language, and answers it without spending one of the round's turns. The openings are
 * read from the shipped prompt files, so a wording change there needs nothing here.
 */
const OPENINGS = ["coding.session-title.md", "coding.session-title.en.md"]
  .map(name => readFileSync(new URL(`../../plugins/native/coding/prompts/${name}`, import.meta.url), "utf8").trim().split("\n")[0]!.trim());

export const CODING_SESSION_TITLE = "测试会话";

export function isCodingSessionTitle(raw: string): boolean {
  return OPENINGS.some(opening => raw.includes(opening));
}

/** The structured answer the title schema asks for: one JSON object, `{"title": "..."}`. */
export const CODING_SESSION_TITLE_ANSWER = JSON.stringify({ title: CODING_SESSION_TITLE });
