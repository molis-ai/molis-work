import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";

const say = globalThis.say;
const t = globalThis.t;

/** The page can retain an unbounded original refusal or question alongside its own stable words. */
export type IssueNote = string | { text: OwnedTextRef; models?: true };

export function issueNote(key: string, options?: { question?: string; models?: true }): IssueNote {
  const args = options?.question === undefined ? undefined : [{ kind: "text" as const, name: "question", text: options.question }];
  return { text: { owner: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", key, args }, models: options?.models };
}

export function issueNoteText(note: IssueNote | undefined, missingShots?: boolean): string {
  const body = typeof note === "string" ? note : note ? say.text(note.text) : "";
  return missingShots ? body + " " + t.text("issues.capture.unfinished-shots") : body;
}

export const issueNoteModels = (note?: IssueNote): boolean => typeof note === "object" && note?.models === true;
