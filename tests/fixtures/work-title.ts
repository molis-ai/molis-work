import { extractFencedMaterials } from "./fenced-materials.js";
import { platformPromptBody } from "./prompt-body.js";

/**
 * The Assistant names a new work with the Home's text model in the background (`assistant.work-title`, decision 91): a loopback
 * model that scripts a round's turns tells that request apart by the registered instruction's opening,
 * and answers it without spending one of the round's turns.
 */
const OPENING = platformPromptBody("assistant.work-title").split("\n")[0]!;

export const WORK_TITLE_ANSWER = JSON.stringify({ title: "测试工作" });

export function isWorkTitle(raw: string): boolean {
  return raw.includes(OPENING);
}

/**
 * For a loopback model whose tests find a work by what the person asked: the title it gives is the request itself, read from the
 * fenced data of the `assistant.work-title` call (decision 91 ④: the model names the work; this one names it by the request).
 * Undefined when `raw` is not that call. `belongs`: the work item it says the request belongs to, by name, where the call was given one so called.
 */
export function requestAsWorkTitle(raw: string, belongs?: string): string | undefined {
  if (!isWorkTitle(raw)) return undefined;
  const strings = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  for (const text of strings(JSON.parse(raw))) {
    const { request, open_work_items = {} } = (extractFencedMaterials(text)?.data ?? {}) as { request?: unknown; open_work_items?: Record<string, string> };
    const work_item = Object.keys(open_work_items).find(number => open_work_items[number] === belongs);
    if (typeof request === "string") return JSON.stringify({ title: request, ...(work_item ? { work_item } : {}) });
  }
  return undefined;
}
