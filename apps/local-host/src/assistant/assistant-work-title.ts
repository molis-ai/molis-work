import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { checkText } from "./assistant-service-shared.js";
import { ASSISTANT_WORK_TITLE } from "../agent-definitions/system-prompts.js";
import { registeredInstructionBody } from "../agent-definitions/instructions.js";
import { hostTextGeneration, type HostTextGeneration } from "../host-complete-text.js";
import { replyLanguagePrompt } from "../reply-language.js";
import type { WebLocale } from "../web-locale.js";

/** The longest name the person may give a work, and so the longest an automatic one may be. */
const TITLE_CHARS = 120;

/**
 * The person names a work: every conversation can be renamed (there is no main conversation named by who it is with). An automatic title never
 * replaces theirs. A local save, so the last name wins, also while a round is running (Decision 88 / D6): no revision is compared.
 */
export function renameWork(store: Pick<AssistantStore, "update">, actorId: string, workId: string, title: string): StoredWork {
  return store.update(actorId, workId, null, { title: checkText(title, "标题", TITLE_CHARS).trim(), renamed: true });
}

/** Asks the text model for a work's title; null when there is no model or no usable answer. */
export type AssistantWorkTitler = (request: string, control: { locale?: WebLocale; signal: AbortSignal }) => Promise<string | null>;

/**
 * The Home's titler: the registered `assistant.work-title` instruction (Settings › Prompts) with the reply language, the request as
 * fenced data, on the configured text model. A withdrawn model or a cancel drops the answer (C-09); an answer that is not one line
 * within the length the person may give is not used (it is not cut either).
 */
export function hostWorkTitler(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AssistantWorkTitler {
  return async (request, { locale, signal }) => {
    const generate = generation();
    if (!generate) return null;
    const instruction = registeredInstructionBody(homeDirectory, ASSISTANT_WORK_TITLE, ASSISTANT_WORK_TITLE.prompt_id);
    const system = locale ? `${instruction}\n\n${replyLanguagePrompt(locale).body}` : instruction;
    const result = await generate(fencedMaterials({ request }, `REQUEST_${randomUUID().replaceAll("-", "")}`), { system, signal, maxOutputTokens: "model-window" });
    result.validateResult();
    signal.throwIfAborted();
    const title = result.value.trim();
    return title && !/[\r\n]/.test(title) && title.length <= TITLE_CHARS ? title : null;
  };
}

/**
 * Writes an automatic title on a work in the background once it is created, never holding up the Send. It writes only while the work
 * still has the title it started with, the person has not renamed it and it is not put away; a cancel (`signal`) or a failure writes nothing.
 */
export function titleWork(store: Pick<AssistantStore, "get" | "update">, actorId: string, work: StoredWork, request: string, titler: AssistantWorkTitler,
  control: { locale?: WebLocale; signal: AbortSignal }, failed: (error: unknown) => void): void {
  const untouched = () => {
    let now: StoredWork;
    try { now = store.get(actorId, work.work_id); } catch (error) { if (error instanceof ActionError && error.code === "assistant.not_found") return null; throw error; }
    return now.title === work.title && !now.renamed && !now.archived ? now : null;
  };
  void titler(request, control).then(title => {
    control.signal.throwIfAborted();
    const now = title ? untouched() : null;
    if (title && now) store.update(actorId, work.work_id, now.revision, { title }, false);
  }).catch(error => { if (!control.signal.aborted) failed(error); });
}
