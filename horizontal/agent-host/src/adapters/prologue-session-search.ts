import type { Session, Runtime } from "@prologue/sdk";
import type { AgentFoundPassage, AgentRuntimeAdapter, AgentSaidInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { AgentSaidAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { SUPPLEMENT_READER } from "../run-prompts.js";
import { originalInputOf } from "./prologue-model-switch.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import { saidInStep, saidInTakenUp, takenUpAnswer } from "./prologue-questions.js";
import { sameSessionOwner, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";

/**
 * Finds words in one conversation, in what the person wrote and what the AI answered and in nothing else: a round's opening also holds what the
 * platform put there and what another AI passed on, which nobody said. Who said an opening is the Host's own record of it; a supplement's, the
 * runtime's receipt. A round under way is found in by its opening alone, and what a branch carried over only in the conversation it was said in:
 * the record of who said it is there.
 */
export function sessionSearchPort({ runtime, index }: { readonly runtime: Runtime; readonly index: SessionIndexStore }): NonNullable<AgentRuntimeAdapter["searchSession"]> {
  return async (owner, { text, session_id, stop }) => {
    const wanted = text.toLowerCase(), found: AgentFoundPassage[] = [], sessions = new Map<string, SessionIndex>();
    let unread = false;
    if (!wanted.trim()) return { passages: [], unread, stopped: false };
    // One that went on in a fresh session is all of them.
    for (let id: string | undefined = session_id; id && !sessions.has(id); ) {
      const one: SessionIndex | undefined = await index.read(id).catch(() => { unread = true; return undefined; });
      if (!one || !sameSessionOwner(one.owner, owner)) break;
      sessions.set(id, one);
      id = one.continues;
    }
    if (!sessions.size) return { passages: [], unread, stopped: false };
    for (const [session, one] of sessions) for (const attempt of one.attempts) {
      const said = attempt.original_input;
      if (said?.written_by !== "person" || !said.text.toLowerCase().includes(wanted)) continue;
      // Tried again, the same words belong to the latest round that took them.
      const run = [...one.attempts].reverse().find(other => other.run_id && !other.refused && refOf(other)?.input_id === said.ref.input_id)?.run_id;
      try {
        const original = run && originalInputOf(one, said.ref);
        if (original) found.push({ session_id: session, run_id: run, who: "person", inputs: [openingOf(said.ref)], at: original.occurred_at, text: original.text });
      } catch { unread = true; }
    }
    const report = await runtime.sessions.search({ text, sessions: [...sessions.values()].map(one => one.ref), roles: ["prompt", "assistant"], limit: Infinity, excerptChars: Infinity },
      { cancelled: () => stop?.() ?? false });
    unread ||= report.unreadable.length > 0;
    let stopped = report.cancelled;
    const answers = new Map<string, { session: string; run: (typeof report.hits)[number]["run"]; texts: string[]; asked?: true }>();
    for (const { session, run, role, excerpt } of report.hits) {
      const round = answers.get(run.id) ?? { session: session.id, run, texts: [] };
      answers.set(run.id, round);
      if (role === "assistant") round.texts.push(excerpt);
    }
    // A supplement too long for the model's text went to it by reference: its words are in its receipt alone, so every round is looked at, also of
    // the session it waited into. The search above has said which records cannot be read; one with nothing kept yet is not among them.
    if ([...sessions.values()].some(one => Object.values(one.supplements ?? {}).some(({ clauses }) => clauses.some(clause => clause.prompt_id === SUPPLEMENT_READER.prompt_id))))
      for (const [session, one] of sessions) for (const { run_id, refused } of one.attempts) if (run_id && !refused && !answers.has(run_id)) answers.set(run_id, { session, run: { kind: "run", id: run_id, revision: 1 }, texts: [], asked: true });
    const opened = new Map<string, Session | undefined>(), taken = new Set<string>();
    for (const { session, run, texts, asked } of answers.values()) {
      const one = sessions.get(session), attempt = one?.attempts.find(other => other.run_id === run.id);
      if (!one || !attempt) continue;
      if (stopped ||= stop?.() === true) break;
      try {
        if (!opened.has(session)) opened.set(session, await runtime.sessions.open(one.ref));
        const kept = opened.get(session), events = kept ? await readSdkRunEvents(kept, run) : [], began = refOf(attempt);
        const withdrawn = new Set(events.flatMap(event => event.type === "steer-withdrawn" ? [event.steerId] : [])), added: AgentSaidInput[] = [];
        // What they wrote on a card is an input too: where that is forgotten, the answer given on it is not found either.
        const written = (said: readonly AgentSaidAnswer[]) => said.map((one): AgentSaidInput => ({ session_id: session, kind: "answer", input_id: one.input_id }));
        for (const event of events) {
          if (event.type === "tool-result" && event.name === "ask-user") added.push(...written(saidInStep(event.text, one.heard_answers)));
          if (event.type !== "prompt" || event.role !== "user" || event.steerId === undefined || withdrawn.has(event.steerId)) continue;
          const answer = takenUpAnswer(event);
          if (answer === null) continue;
          const words = personalInputText(answer ?? event.text, { source: event.source === "app" ? "host" : event.source ?? "person", ...(event.original ? { original: event.original } : {}) });
          if (words === undefined) continue;
          const inputs: AgentSaidInput[] = [{ session_id: session, kind: "supplement", input_id: event.steerId }, ...answer === undefined ? [] : written(saidInTakenUp(event.text, one.heard_answers))];
          added.push(...inputs);
          if (taken.has(event.steerId) || event.acceptedAtMs === undefined || !words.toLowerCase().includes(wanted)) continue;
          taken.add(event.steerId);
          found.push({ session_id: session, run_id: run.id, who: "person", inputs, at: new Date(event.acceptedAtMs).toISOString(), text: words });
        }
        for (const answer of texts) found.push({ session_id: session, run_id: run.id, who: "ai", inputs: [...(began ? [openingOf(began)] : []), ...added], at: attempt.started_at, text: answer });
      } catch { unread ||= !asked; }
    }
    return { passages: found, unread, stopped };
  };
}

const refOf = (attempt: SessionIndex["attempts"][number]) => attempt.original_input?.ref ?? attempt.original_input_ref;
/** Sent in the session the reference names, which a round that went on in a later one still answers. */
const openingOf = ({ session_id, input_id }: { readonly session_id: string; readonly input_id: string }): AgentSaidInput => ({ session_id, kind: "original", input_id });
