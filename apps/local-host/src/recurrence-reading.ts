import { randomUUID } from "node:crypto";
import { bindActionHandler, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { assertJsonMatches, recurrenceProblem } from "@molis-ai/molis-work-plugin-sdk";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { RECURRENCE_READ } from "./agent-definitions/system-prompts.js";
import { hostTextGeneration, hostTextOrigin, observeHostTextUsage, textModelRequired, type HostTextGeneration } from "@molis-ai/molis-work-service-models";

const UNREAD: RecurrenceReading = { rule: null, time: null, unclear: null };

/** The answer as the editor may use it: a rule of the wrong shape, one no date meets, or a time no clock shows is a sentence that was not understood. */
function readingOf(value: unknown, start: string): RecurrenceReading {
  try { assertJsonMatches(recurrenceReadAction.action.output_schema as unknown as JsonSchema, value, (_kind, reason) => { throw new TypeError(reason); }); } catch { return UNREAD; }
  const reading = value as RecurrenceReading, time = reading.time !== null && /^([01]?\d|2[0-3]):[0-5]\d$/u.test(reading.time) ? reading.time.padStart(5, "0") : null;
  return (reading.rule && recurrenceProblem(reading.rule, start)) || (reading.time !== null && time === null) ? { ...UNREAD, unclear: reading.unclear } : { ...reading, time };
}

/** `recurrence.read` on the person's default text model: one call, no retry and no other model. */
export function recurrenceReadHandler(home: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory: home })): ActionHandlerBinding {
  return bindActionHandler(recurrenceReadAction, async (input, caller) => {
    const generate = generation();
    if (!generate) throw textModelRequired();
    const prompt = preparePrompt(home, { ...RECURRENCE_READ, data: fencedMaterials({ sentence: input.text, start: input.start }, `MATERIALS_${randomUUID().replaceAll("-", "")}`) });
    const onReceipt = observeHostTextUsage(home, hostTextOrigin(), RECURRENCE_READ.prompt_id);
    const reply = await generate(prompt.user, promptRequest(prompt, {
      structured: { name: "repeat_rule", schema: recurrenceReadAction.action.output_schema as never }, maxOutputTokens: "model-window",
      ...(caller.signal ? { signal: caller.signal } : {}), beforeDispatch: () => caller.beforeEffect(), ...(onReceipt ? { onReceipt } : {}) }));
    // A withdrawn model or connection, or the person's cancel, drops the answer (C-09).
    reply.validateResult();
    return readingOf(reply.structured, input.start);
  // The editor draws its sentence line only when this can be called.
  }, { availability: () => generation() ? { available: true } : { available: false, code: "actions.model_required", kind: "unavailable", reason: "No usable text model", text_key: "common.error.model-required" } });
}
