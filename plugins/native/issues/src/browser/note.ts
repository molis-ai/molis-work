import type { OwnedTextRef, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";

const say = globalThis.say;
const t = globalThis.t;

/** The page can retain an unbounded original refusal or question alongside its own stable words. */
export type IssueNote = string | { text: OwnedTextRef; models?: true; reply?: string };

export function issueNote(key: string, options?: { question?: string; models?: true; reply?: string }): IssueNote {
  const args = options?.question === undefined ? undefined : [{ kind: "text" as const, name: "question", text: options.question }];
  return { text: { owner: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", key, args }, models: options?.models, reply: options?.reply };
}

export function issueNoteText(note: IssueNote | undefined, missingShots?: boolean): string {
  const body = typeof note === "string" ? note : note ? say.text(note.text) : "";
  return missingShots ? body + " " + t.text("issues.capture.unfinished-shots") : body;
}

/** The Host translates the refusal. Keep the paid reply as data, including all whitespace. */
export function invalidNamingNote(error: unknown): IssueNote {
  const body = (error as UiRequestFailure).body as ActionErrorBody | null;
  const details = body?.details;
  const reply = details?.json_invalid === true && typeof details.text === "string" ? details.text : undefined;
  return issueNote("issues.naming.incomplete-answer", { reply });
}
