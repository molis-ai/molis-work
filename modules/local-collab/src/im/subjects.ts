import { actionSubjectKey, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { ImError, textInput } from "../errors.js";

function invalidSubjects() { return new ImError("im.invalid_subjects", "Invalid message subject references", 400, { text_key: "common.error.invalid" }); }

export function messageSubjects(value: unknown): ActionSubject[] {
  if (!Array.isArray(value)) throw invalidSubjects();
  const result: ActionSubject[] = [];
  const seen = new Set<string>();
  for (const reference of value) {
    if (!isRecord(reference) || Object.keys(reference).length !== 2
      || !validIdentity(reference.kind, 200) || !validIdentity(reference.id, 512)) throw invalidSubjects();
    const subject = { kind: reference.kind, id: reference.id }, key = actionSubjectKey(subject);
    if (!seen.has(key)) { seen.add(key); result.push(subject); }
  }
  return result;
}

const validIdentity = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && value.trim().length > 0 && !value.includes("\u0000");

/** `carries`: the message brings objects or quoted words, and then needs none of its own. */
export function messageBody(value: unknown, carries: boolean, field: "first" | "message"): string {
  if (carries && typeof value === "string" && !value.trim()) return "";
  return textInput(value, field);
}
