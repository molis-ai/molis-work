import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { checkText, workPartition } from "./assistant-service-shared.js";
import { ASSISTANT_WORK_TITLE } from "../agent-definitions/system-prompts.js";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { hostTextGeneration, type HostTextGeneration } from "../host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "../host-text-observation.js";
import type { WebLocale } from "../web-locale.js";

/** The one structured answer the `assistant.work-title` instruction asks for (CODE-QUALITY §8 R3): the title as its own field. */
const WORK_TITLE_SCHEMA = { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false } satisfies PrologueStructuredRequest["schema"];

/**
 * The person names a work: every conversation can be renamed (there is no main conversation named by who it is with). An automatic title never
 * replaces theirs. A local save, so the last name wins, also while a round is running (Decision 88 / D6): no revision is compared.
 */
export function renameWork(store: Pick<AssistantStore, "update">, actorId: string, workId: string, title: string): StoredWork {
  return store.update(actorId, workId, null, { title: checkText(title, "title").trim(), renamed: true, title_kept: undefined });
}

/**
 * A title the text model wrote. `kept` marks an answer that is not all it was asked to be (decision 70: the prompt's `title` field did not
 * come back as asked, or the reply was cut off): it is still the work's title, as the model wrote it, and the mark is stored beside it.
 */
export interface DraftedWorkTitle { readonly title: string; readonly kept?: StoredWork["title_kept"] }

/** Asks the text model for a work's title; null when there is no model or the model wrote nothing. */
export type AssistantWorkTitler = (request: string, control: { locale?: WebLocale; signal: AbortSignal; actorId?: string; projectId?: string | null }) => Promise<DraftedWorkTitle | null>;

/**
 * The Home's titler: the registered `assistant.work-title` instruction (Settings › Prompts) with the reply language, the request as
 * fenced data, on the configured text model, answered as structured output `{ title }`. A withdrawn model or a cancel drops the answer
 * (C-09). The title is read only from the structured field, never picked out of the reply's text; an answer that does not fit the
 * structure is kept whole as the title and marked (`kept`), not discarded. A title has no length of its own (decision 91): nothing is cut.
 */
export function hostWorkTitler(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AssistantWorkTitler {
  return async (request, { locale, signal, actorId, projectId }) => {
    const generate = generation();
    if (!generate) return null;
    const prompt = materialPrompt(homeDirectory, ASSISTANT_WORK_TITLE, fencedMaterials({ request }, `REQUEST_${randomUUID().replaceAll("-", "")}`), undefined, locale);
    const onReceipt = observeHostTextUsage(homeDirectory, hostTextOrigin({ ...(actorId ? { actor_id: actorId } : {}), ...(projectId !== undefined ? { project_id: projectId } : {}) }), ASSISTANT_WORK_TITLE.prompt_id);
    const result = await generate(prompt.user, promptRequest(prompt, { signal, maxOutputTokens: "model-window",
      structured: { name: "work_title", schema: WORK_TITLE_SCHEMA }, ...(onReceipt ? { onReceipt } : {}) }));
    result.validateResult();
    signal.throwIfAborted();
    const answer = result.structured as { title?: unknown } | undefined;
    const field = answer && typeof answer === "object" && typeof answer.title === "string" ? answer.title.trim() : "";
    const kept = result.kept ?? (result.structured === undefined ? "structure_invalid" : undefined);
    if (field) return { title: field, ...(kept ? { kept } : {}) };
    // No title field at all: the model's whole reply is kept as the title, edges trimmed, and marked; the person can rename it.
    const whole = result.structured === undefined ? result.value.trim() : "";
    return whole ? { title: whole, kept: kept ?? "structure_invalid" } : null;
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
  void titler(request, { ...control, actorId, projectId: workPartition(work) }).then(drafted => {
    control.signal.throwIfAborted();
    const now = drafted ? untouched() : null;
    if (drafted && now) store.update(actorId, work.work_id, now.revision, { title: drafted.title, title_kept: drafted.kept }, false);
  }).catch(error => { if (!control.signal.aborted) failed(error); });
}
