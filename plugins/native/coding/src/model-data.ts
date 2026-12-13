import { fencedMaterialText, type MaterialNotices, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** The Host supplies the role and resolves any instruction. This envelope carries only the source and its data. */
export function codingData(source: string, data: unknown): MaterialText {
  return fencedMaterialText({ source, data });
}

/** Only pass the coordinates, never other fields from a saved round or an incoming action. The Host checks the actual text. */
export function noticeFields(offsets: unknown): MaterialNotices {
  if (offsets === undefined) return {};
  if (!Array.isArray(offsets) || offsets.some(at => !Number.isSafeInteger(at) || at < 0)) throw new TypeError("Invalid material notice offsets");
  return offsets.length ? { material_notice_offsets: offsets } : {};
}

/** A checked, marked task starts with the request, followed by evidence. Never scan its contents. */
export function requestWords(input: MaterialText): string {
  const end = input.material_notice_offsets?.[0];
  return end === undefined ? input.text : input.text.slice(0, end).trimEnd();
}

export type CodingTask = MaterialNotices & { readonly task: string };
export function taskFields(value: MaterialText): CodingTask {
  return { task: value.text, ...noticeFields(value.material_notice_offsets) };
}
