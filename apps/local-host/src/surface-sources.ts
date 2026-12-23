import { ActionError, READ_ONLY_EFFECTS, bindActionClient, findSubjectReader, isSubjectReader, narrowAllowedEffects, requireSynchronous, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ImExcerptOrigin } from "@molis-ai/molis-work-contracts/services/im";
import { startSurfaceRead } from "@molis-ai/molis-work-service-surfaces";
import { matchingActions } from "./local-host-project-line.js";
import { homeReference, isSafeSurfaceReader } from "./surface-home-display.js";
import type { projectSurfaceContext } from "./surface-project-read.js";

export interface SurfaceSources {
  /** One for each object asked about, in that order. */
  readonly sources: readonly ImExcerptOrigin[];
  /** Throws once the authority it was read with is no longer whole. */
  current(): void;
}

const subjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);

/**
 * Where words come from: each object is read once by the one reader its kind has, with the person's own authority, and only its title is
 * kept. A plugin's object, a file of the project and an item of the Shelf are all asked the same way.
 */
export function projectSurfaceSources(project: ReturnType<typeof projectSurfaceContext>) {
  return (reference: LocalHostProjectReference, subjects: readonly ActionSubject[], signal: AbortSignal, assertSource: () => void): Promise<SurfaceSources | null> =>
    project(reference, signal, assertSource, async ({ caller, client, catalog, transport }) => {
      const deadline = startSurfaceRead(signal);
      const current = () => { requireSynchronous(transport.assert_authority_current?.()); catalog.assertCurrent(); };
      const late = () => new ActionError("actions.timeout", "Reading where the words came from timed out", { text_key: "common.error.timeout" });
      try {
        const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
        const kinds = new Set(subjects.map(subject => subject.kind));
        const views = await deadline.wait(matchingActions(client, caller, ({ action }) => isSubjectReader(action) && action.subject_kinds.some(kind => kinds.has(kind))));
        current();
        if (!views) throw late();
        const found = new Map<string, ImExcerptOrigin>(), jobs: { subject: ActionSubject; reader: ActionView }[] = [];
        for (const subject of new Map(subjects.map(subject => [subjectKey(subject), subject])).values()) {
          const reader = findSubjectReader(views, subject.kind);
          found.set(subjectKey(subject), { state: reader.found === "none" ? "none" : "gone" });
          if (reader.found === "one" && isSafeSurfaceReader(reader.view)) jobs.push({ subject, reader: reader.view });
        }
        // The smallest page of it: nothing of its text is wanted.
        await deadline.read(jobs, current, ({ subject, reader }, until) => read.invoke<{ subject_id: string; page_size: number }, ActionSubjectContext>(
          { ...reader, ...homeReference(reader) }, { subject_id: subject.id, page_size: 1 }, { ...transport, signal: until, assert_authority_current: current }),
        ({ subject }, answer) => {
          if (!("value" in answer) || subjectKey(answer.value.subject) !== subjectKey(subject)) return;
          found.set(subjectKey(subject), { state: "read", subject, title: answer.value.title.trim() });
        });
        current();
        if (!deadline.active) throw late();
        return { sources: subjects.map(subject => found.get(subjectKey(subject))!), current };
      } finally { deadline.dispose(); }
    });
}
