import { ActionError, bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATIONS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/conversations";
import { createActionDefinition, redactSecrets, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { assistantErrors } from "./assistant-errors.js";
import type { CameOf } from "./assistant-inputs.js";
import { carriedIn, incognitoOnce, type rememberingOf } from "./assistant-remembering.js";
import type { ProactiveGate } from "./assistant-proactive.js";
import type { KeptSuggestion, ProactiveLooks } from "./assistant-proactive-looks.js";
import type { StoredWork } from "./assistant-store.js";

const time = { type: "string", minLength: 1, description: "An ISO 8601 date and time" } as const;
const input = { type: "object", properties: { since: time, until: time } } as const;
/** What the Assistant suggested by itself, for whoever reports on a period (decision 161 ④). */
export interface SuggestionListed {
  readonly suggestion_id: string; readonly said_at: string; readonly words: string;
  readonly answer: "started" | "dismissed" | "tomorrow" | "unanswered";
  /** Whether it ever stood before the person: one that was not seen was not turned down. */
  readonly seen: boolean;
  /** Only of one the person started. `conversation`: its name, where that may be told. */
  readonly came_of?: CameOf; readonly last_moved_at?: string; readonly conversation?: string;
}

/**
 * It tells of the person's conversations with the Assistant, so it asks for what reading those does: a round that writes for another plugin is
 * not given it (decision 137 ⑧), no plugin calls it, a conversation that is to use nothing from before is refused, and the name of one that
 * is or was incognito, or holds something the person had forgotten, is not told (S-conversations-search).
 */
export const suggestionListAction = withResultItems({ ...createActionDefinition<InferActionInput<typeof input>, { suggestions: SuggestionListed[] }>("assistant.suggestions.list", "query", {
  title: "List suggestions and what came of them",
  title_text: { key: "workbench.capability-library.system-assistant-rules--assistant-suggestions-list.title" }, description_text: { key: "workbench.capability-library.system-assistant-rules--assistant-suggestions-list.description" },
  description: "What the Assistant pointed out by itself in this project in a period, what the person answered, and for those they started how that conversation stands now: finished, under_way, waiting, open (stopped or with more to do), put_away (the person archived it unfinished) or gone. Only a started one that is finished is a result; one that was not started is none. One that is started and not finished is in every period since it was said, any other started one until it last moved. One with seen false never stood before the person, so leaving it unanswered says nothing of what they think of it. Without since it lists all that is kept.",
  audiences: ["agent"], plugin: false, permissions: [CONVERSATIONS_READ_PERMISSION], subject_kinds: [], input_schema: input,
  output_schema: { type: "object", required: ["suggestions"], properties: { suggestions: { type: "array", items: { type: "object", required: ["suggestion_id", "said_at", "words", "answer", "seen"], properties: {
    suggestion_id: { type: "string" }, said_at: { type: "string" }, words: { type: "string" }, answer: { enum: ["started", "dismissed", "tomorrow", "unanswered"] }, seen: { type: "boolean" },
    came_of: { enum: ["finished", "under_way", "waiting", "open", "put_away", "gone"] }, last_moved_at: { type: "string" }, conversation: { type: "string" } } } } } },
}), provider_id: "system.assistant.rules" }, { list: "suggestions", id: "suggestion_id", title: "words" });

const ANSWERED = { started: "started", declined: "dismissed", later: "tomorrow" } as const;

export interface SuggestionListPorts {
  readonly gate: Pick<ProactiveGate, "suggestions">; readonly looks: Pick<ProactiveLooks, "cameOf">;
  /** What the person chose for what is remembered of that conversation; nothing where that cannot be told. */
  remembering(work: StoredWork): ReturnType<typeof rememberingOf>;
  /** The conversation that asks. */
  asking(sessionId: string): StoredWork | undefined;
  /** The work of that id, where it is still there. */
  work(workId: string): StoredWork | undefined;
  /** Whether something said in one of these conversations rests in a memory the person had forgotten. */
  forgottenFrom(sessionIds: readonly string[], asking?: string): boolean;
}
/** The conversations it was held in, and those of the work it was handed on from: its name went along (S-conversations-search). */
function heldIn(work: StoredWork, of: SuggestionListPorts["work"]): string[] {
  const sessions = new Set<string>(), seen = new Set<string>();
  for (let one: StoredWork | undefined = work; one && !seen.has(one.work_id); one = one.handoff && of(one.handoff.source)) { seen.add(one.work_id); const id = carriedIn(one); if (id) sessions.add(id); }
  return [...sessions];
}
export function suggestionListRegistration(of: () => SuggestionListPorts): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  return { definitions: [suggestionListAction], handlers: [bindActionHandler(suggestionListAction, async ({ since, until }, caller) => {
    if (caller.project_id === null) throw assistantErrors.scope("Suggestions are read in a project", { key: "common.error.project-required" });
    const from = since === undefined ? -Infinity : Date.parse(since), to = until === undefined ? Infinity : Date.parse(until);
    if (Number.isNaN(from) || Number.isNaN(to)) throw assistantErrors.invalid("since and until are ISO 8601 times", { key: "common.error.invalid" });
    const { gate, looks, remembering, asking, work, forgottenFrom } = of(), asks = caller.runtime_session_id ? asking(caller.runtime_session_id) : undefined;
    if (asks && remembering(asks)?.no_earlier) throw new ActionError("actions.forbidden", "The person chose to use nothing from before in this conversation", { text_key: "workbench.conversations.error.nothing-earlier" });
    // A reminder of one that was started is no suggestion of its own, and one whose source is gone took its words along.
    const said = gate.suggestions<KeptSuggestion>(caller.project_id, false).filter(one => one.answer !== "withdrawn" && !one.body.unfinished && Date.parse(one.said_at) <= to);
    return { suggestions: (await Promise.all(said.map(async (one): Promise<SuggestionListed[]> => {
      const came = await looks.cameOf(one);
      // Said yesterday and finished today, it is part of today; one still waited for is part of every day until it is over.
      const over = !came || came.state === "finished" || came.state === "put_away" || came.state === "gone";
      if (over && Math.max(Date.parse(one.said_at), came?.work ? Date.parse(came.work.updated_at) : 0) < from) return [];
      const unnamed = !came?.work || incognitoOnce(remembering(came.work)) || forgottenFrom(heldIn(came.work, work), caller.runtime_session_id);
      return [{ suggestion_id: one.suggestion_id, said_at: one.said_at, words: one.body.words, answer: came ? "started" : one.answer === null || one.answer === "withdrawn" ? "unanswered" : ANSWERED[one.answer], seen: one.seen_at !== null || one.answer !== null || !!came,
        ...(came ? { came_of: came.state, ...(came.work ? { last_moved_at: came.work.updated_at, ...(unnamed ? {} : { conversation: redactSecrets(came.work.title) }) } : {}) } : {}) }];
    }))).flat() };
  })] };
}
