import { randomUUID } from "node:crypto";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { hostTextGeneration, hostTextOrigin, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { materialPrompt, promptRequest } from "./agent-definitions/instructions.js";
import { ASSISTANT_WORK_TITLE } from "./agent-definitions/system-prompts.js";
import { goingByHabits, nameInAnswer } from "./memory/memory-habits.js";
import type { AssistantWorkTitler } from "@molis-ai/molis-work-service-assistant";

/**
 * The one structured answer the `assistant.work-title` instruction asks for (CODE-QUALITY §8 R3): the title as its own field, and whether the
 * person will go on with the work once it is answered. What that means is said here too, since the instruction is the person's to rewrite; a
 * reply without it is still a title.
 */
const WORK_TITLE_SCHEMA = { type: "object", properties: { title: { type: "string" }, goes_on: { type: "boolean",
  description: "Whether something the person is carrying and brings up here is still open after this answer, whatever form they asked it in. Only asking about the work they have is false." } }, required: ["title"], additionalProperties: false } satisfies PrologueStructuredRequest["schema"];

/**
 * The Home's titler: the registered `assistant.work-title` instruction (Settings › Prompts) with the reply language, the request as
 * fenced data, on the configured text model, answered as structured output `{ title, goes_on }`. A withdrawn model or a cancel drops the answer
 * (C-09). The title is read only from the structured field, never picked out of the reply's text; an answer that does not fit the
 * structure is kept whole as the title and marked (`kept`), not discarded. A title has no length of its own (decision 91): nothing is cut.
 */
export function hostWorkTitler(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AssistantWorkTitler {
  return async (request, { locale, signal, actorId, projectId, workId }) => {
    const generate = generation();
    if (!generate) return null;
    const result = await goingByHabits(homeDirectory, { project_id: projectId ?? null }, async settle => {
      const prompt = materialPrompt(homeDirectory, ASSISTANT_WORK_TITLE, fencedMaterials({ request }, `REQUEST_${randomUUID().replaceAll("-", "")}`), undefined, locale, workId === undefined ? undefined : { kind: "assistant_work", id: workId });
      await settle(prompt);
      return generate(prompt.user, promptRequest(prompt, { signal, maxOutputTokens: "model-window",
        structured: { name: "work_title", schema: WORK_TITLE_SCHEMA },
        origin: hostTextOrigin({ ...(actorId ? { actor_id: actorId } : {}), ...(projectId !== undefined ? { project_id: projectId } : {}) }) }));
    }, signal, ({ structured, value }) => structured === undefined ? value : nameInAnswer(structured, value, "title"));
    result.validateResult();
    signal.throwIfAborted();
    const answer = result.structured as { title?: unknown; goes_on?: unknown } | undefined;
    const field = answer && typeof answer === "object" && typeof answer.title === "string" ? answer.title.trim() : "";
    const kept = result.kept ?? (result.structured === undefined ? "structure_invalid" : undefined);
    if (field) return { title: field, ...(kept ? { kept } : {}), ...(typeof answer?.goes_on === "boolean" ? { goes_on: answer.goes_on } : {}) };
    // No title field at all: the model's whole reply is kept as the title, edges trimmed, and marked; the person can rename it.
    const whole = result.structured === undefined ? result.value.trim() : "";
    return whole ? { title: whole, kept: kept ?? "structure_invalid" } : null;
  };
}
