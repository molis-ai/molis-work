import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentFoundPassage, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { originalInputOf, originalRunEvents } from "./prologue-model-switch.js";
import { sameSessionOwner, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";

/**
 * Finds words in conversations, in what the person wrote and what the AI answered and in nothing else: a round's opening also holds what the
 * platform put there and what another AI passed on, which nobody said. Who said an opening is the Host's own record of it; a supplement's, the
 * runtime's receipt. Rounds under way are found in by their opening alone.
 */
export function sessionSearchPort({ runtime, index }: { readonly runtime: Runtime; readonly index: SessionIndexStore }): NonNullable<AgentRuntimeAdapter["searchSessions"]> {
  return async (owner, { text, session_ids, stop }) => {
    const wanted = text.toLowerCase(), found: AgentFoundPassage[] = [], unread = new Set<string>();
    if (!wanted.trim() || !session_ids.length) return { passages: [], unread: [], stopped: false };
    /** Every session of the conversations asked for: one that went on in a fresh session is all of them. By the session, the conversation it is. */
    const sessions = new Map<string, { index: SessionIndex; conversation: string; branched: ReadonlySet<string> }>();
    for (const conversation of session_ids) {
      for (let id: string | undefined = conversation; id && !sessions.has(id) && !stop?.();) {
        let one: SessionIndex | undefined;
        try { one = await index.read(id); } catch { unread.add(conversation); }
        if (!one || !sameSessionOwner(one.owner, owner)) break;
        // The rounds a branch carried over were said in the conversation it left; they are found there while it is there.
        const left = one.forked_from && await index.read(one.forked_from.session).catch(() => undefined);
        sessions.set(id, { index: one, conversation, branched: new Set(left ? one.forked_from!.inherited : []) });
        id = one.continues;
      }
    }
    for (const [session_id, { index: one, conversation }] of sessions) for (const attempt of one.attempts) {
      const said = attempt.original_input;
      if (said?.written_by !== "person" || !said.text.toLowerCase().includes(wanted)) continue;
      // Tried again, the same words belong to the latest round that took them.
      const run = [...one.attempts].reverse().find(other => other.run_id && !other.refused && (other.original_input?.ref ?? other.original_input_ref)?.input_id === said.ref.input_id)?.run_id;
      const original = run && originalInputOf(one, said.ref);
      if (original) found.push({ conversation, session_id, run_id: run, who: "person", input: { kind: "original", input_id: said.ref.input_id }, at: original.occurred_at, text: original.text });
    }
    const report = await runtime.sessions.search({ text, sessions: [...sessions.values()].map(one => one.index.ref), roles: ["prompt", "assistant"], limit: Infinity, excerptChars: Infinity },
      { cancelled: () => stop?.() ?? false });
    for (const { session } of report.unreadable) unread.add(sessions.get(session.id)?.conversation ?? session.id);
    const prompted = new Map<string, { session: string; run: ExactRef<"run"> }>();
    for (const hit of report.hits) {
      const from = sessions.get(hit.session.id);
      if (!from || from.branched.has(hit.run.id)) continue;
      const attempt = from.index.attempts.find(one => one.run_id === hit.run.id);
      if (hit.role === "prompt") prompted.set(hit.run.id, { session: hit.session.id, run: hit.run });
      else if (attempt) {
        const asked = originalInputOf(from.index, attempt.original_input?.ref ?? attempt.original_input_ref);
        found.push({ conversation: from.conversation, session_id: hit.session.id, run_id: hit.run.id, who: "ai", ...(asked?.written_by === "person" ? { input: { kind: "original" as const, input_id: asked.ref.input_id } } : {}), at: attempt.started_at, text: hit.excerpt });
      }
    }
    const taken = new Set<string>();
    for (const { session, run } of prompted.values()) {
      if (stop?.()) break;
      const { index: one, conversation } = sessions.get(session)!;
      try {
        const opened = await runtime.sessions.open(one.ref), events = opened ? await originalRunEvents(opened, run) : [];
        const withdrawn = new Set(events.flatMap(event => event.type === "steer-withdrawn" ? [event.steerId] : []));
        for (const event of events) {
          if (event.type !== "prompt" || event.role !== "user" || event.steerId === undefined || withdrawn.has(event.steerId) || taken.has(event.steerId)) continue;
          const words = personalInputText(event.text, { source: event.source === "app" ? "host" : event.source ?? "person", ...(event.original ? { original: event.original } : {}) });
          if (words === undefined || !words.toLowerCase().includes(wanted) || event.acceptedAtMs === undefined) continue;
          taken.add(event.steerId);
          found.push({ conversation, session_id: session, run_id: run.id, who: "person", input: { kind: "supplement", input_id: event.steerId }, at: new Date(event.acceptedAtMs).toISOString(), text: words });
        }
      } catch { unread.add(conversation); }
    }
    return { passages: found, unread: [...unread], stopped: report.cancelled || stop?.() === true };
  };
}
