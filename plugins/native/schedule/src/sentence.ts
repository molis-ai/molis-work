import { actionAvailabilityForCaller, actionErrorFromAvailability, bindActionHandler, type ActionAvailability, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall, PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelRequest, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createActionDefinition, instantIn, nextRecurrenceTimes, nullableSchema as nullable, objectSchema as object, recurrenceProblem, recurrenceRuleSchema, recurrenceTimingSchema, type InferActionInput, type RecurrenceTiming } from "@molis-ai/molis-work-plugin-sdk";
import { addLocalDays, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { handTo, text, type ScheduleHand } from "./shared.js";

export const schedulePrompts: readonly PromptDeclaration[] = [
  { prompt_id: "schedule.sentence.read", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "schedule.agent-prompt.sentence-read.title" }, purpose: { key: "schedule.agent-prompt.sentence-read.purpose" }, used_by: [{ key: "schedule.agent-prompt.sentence-read.used-by-1" }] },
];

const day = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const, clock = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } as const;
const sentenceInput = object({ text: { type: "string", minLength: 1, pattern: "\\S", description: "The person's own sentence: when, and what to do." } });
const reply = object({ title: text, what: text, once: nullable(object({ date: day, time: clock })), repeat: nullable(object({ rule: recurrenceRuleSchema, time: clock })), hand_to: nullable(text), unclear: nullable(text) });
/** What a sentence was read as, for the person to look over before anything is kept. Neither a date nor a rule: it was not told when. */
export interface ScheduleSentence {
  readonly title: string;
  readonly instructions: string;
  readonly once: { readonly date: string; readonly time: string } | null;
  readonly repeat: RecurrenceTiming | null;
  /** The plugin that is to make the changes, where the sentence asks for some. */
  readonly hand_to: ScheduleHand | null;
  readonly unclear: string | null;
}
export const scheduleSentenceAction = createActionDefinition<InferActionInput<typeof sentenceInput>, ScheduleSentence>("schedule.sentence.read", "query", {
  title: "识别定时任务和时间", description: "Use the default text model to identify the task name, instructions, and schedule in a sentence. This action does not create a task.",
  audiences: ["user"], permissions: ["schedule:read", "model:invoke"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, input_schema: sentenceInput,
  output_schema: object({ title: text, instructions: text, once: nullable(object({ date: text, time: text })), repeat: nullable(recurrenceTimingSchema), hand_to: nullable(handTo), unclear: nullable(text) }),
});

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const named = (date: string) => `${date} ${WEEKDAYS[new Date(`${date}T12:00:00`).getDay()]}`;

export type ScheduleModelCall = (prompt: PromptCall, options: Omit<PluginModelRequest, "output"> & { output: PluginModelSchemaOutput }) => Promise<PluginModelResult>;
/** One call, no retry: what does not come back in shape is a sentence that was not understood, and the person writes it in the form. */
export function scheduleSentenceHandler(ports: { readonly complete?: ScheduleModelCall; availability(): ActionAvailability; now(): number;
  /** Who can make changes now. */
  takers(caller: ActionExecutionContext): Promise<readonly { readonly plugin_id: string; readonly title: string; readonly problem?: string }[]> }): ActionHandlerBinding {
  return bindActionHandler(scheduleSentenceAction, async (input, caller) => {
    if (!ports.complete) throw actionErrorFromAvailability(ports.availability() as Extract<ActionAvailability, { available: false }>);
    const now = new Date(ports.now()), today = localDate(now), time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    // A list that cannot be read only leaves the plugin for the person to choose.
    const takers = (await ports.takers(caller).catch(() => [])).filter(one => !one.problem);
    const prompt: PromptCall = { prompt_id: "schedule.sentence.read", data: "", materials: { source: "schedule.sentence", now: `${named(today)} ${time}`,
      days: Array.from({ length: 21 }, (_, ahead) => named(addLocalDays(today, ahead))).join("\n"), takers: takers.map(({ plugin_id, title }) => `${plugin_id} ${title}`).join("\n") || "none", text: input.text } };
    const answer = await ports.complete(prompt, { signal: caller.signal, output: { schema: reply, name: "schedule_sentence" } });
    await caller.beforeEffect();
    const unread: ScheduleSentence = { title: "", instructions: input.text, once: null, repeat: null, hand_to: null, unclear: null };
    if (answer.json_invalid || answer.truncated) return unread;
    const read = answer.value as InferActionInput<typeof reply>, unclear = read.unclear?.trim() || null,
      // What is kept is what the person wrote (decision 91): words of the model's own are not taken, the whole sentence is.
      said = read.what.trim(), copied = said && input.text.includes(said) ? said : "", what = { title: read.title.trim(), instructions: copied || input.text, hand_to: takers.some(one => one.plugin_id === read.hand_to) ? { plugin_id: read.hand_to! } : null, unclear };
    if (read.once && !read.repeat) {
      const at = instantIn(read.once.date, read.once.time, undefined);
      if (at && Date.parse(at) > now.getTime()) return { ...what, once: read.once, repeat: null };
    }
    if (read.repeat && !read.once && !recurrenceProblem(read.repeat.rule, today)) {
      const repeat = { rule: read.repeat.rule, start: today, time: read.repeat.time, time_zone: null };
      if (nextRecurrenceTimes(repeat, now.getTime()).length) return { ...what, once: null, repeat };
    }
    return { ...unread, ...what };
  }, { availability: caller => actionAvailabilityForCaller(caller, ports.availability()) });
}
