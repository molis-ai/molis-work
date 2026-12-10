import { extractFencedMaterials } from "./fenced-materials.js";

/**
 * The Assistant names a new work with the Home's text model in the background (`assistant.work-title`, decision 91): a loopback
 * model that scripts a round's turns tells that request apart by the registered instruction's opening, in either shipped language,
 * and answers it without spending one of the round's turns.
 */
const OPENINGS = ["Write a short title for a piece of work the person just asked the assistant to do", "给用户刚交给助理的一件工作起一个简短的标题"];

export const WORK_TITLE = "测试工作";

export function isWorkTitle(raw: string): boolean {
  return OPENINGS.some(opening => raw.includes(opening));
}

/** A Coding session is named by a separate model call. Match its system instruction, independent of the user's message. */
export function codingSessionTitleReply(system: string): string | undefined {
  if (system.includes("Name a coding conversation from") || system.includes("给一段编码对话起名字")) {
    return JSON.stringify({ title: "编码测试会话" });
  }
  return undefined;
}

/**
 * For a loopback model whose tests find a work by what the person asked: the title it gives is the request itself, read from the
 * fenced data of the `assistant.work-title` call (decision 91 ④: the model names the work; this one names it by the request).
 * Undefined when `raw` is not that call.
 */
export function requestAsWorkTitle(raw: string): string | undefined {
  if (!isWorkTitle(raw)) return undefined;
  const strings = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  for (const text of strings(JSON.parse(raw))) {
    const request = (extractFencedMaterials(text)?.data as { request?: unknown } | undefined)?.request;
    if (typeof request === "string") return request;
  }
  return undefined;
}
