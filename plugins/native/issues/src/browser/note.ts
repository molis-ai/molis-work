import type { OwnedTextRef, UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";

const say = globalThis.say;
const t = globalThis.t;

/** The page can retain an unbounded original refusal or question alongside its own stable words. */
export type IssueNote = string | { text: OwnedTextRef; models?: true } | { reply: string; json_invalid?: true; truncated?: true };

export function issueNote(key: string, options?: { question?: string; models?: true }): IssueNote {
  const args = options?.question === undefined ? undefined : [{ kind: "text" as const, name: "question", text: options.question }];
  return { text: { owner: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", key, args }, models: options?.models };
}

export function issueNoteText(note: IssueNote | undefined, missingShots?: boolean): string {
  let body = "";
  if (typeof note === "string") body = note;
  else if (note && "text" in note) body = say.text(note.text);
  else if (note) body = note.truncated ? t.text("common.model.answer-truncated") : t.text("issues.naming.incomplete-answer");
  return missingShots ? body + " " + t.text("issues.capture.unfinished-shots") : body;
}

/** Keep the facts with the original reply so a restored capture uses the current language. */
export function invalidNamingNote(error: unknown): IssueNote {
  const body = (error as UiRequestFailure).body as ActionErrorBody | null;
  const details = body?.details;
  if (typeof details?.text !== "string") return issueNote("issues.naming.incomplete-answer");
  return { reply: details.text, ...(details.json_invalid === true ? { json_invalid: true } : {}),
    ...(details.truncated === true ? { truncated: true } : {}) };
}
