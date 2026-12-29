import { ActionError, READ_ONLY_EFFECTS, bindActionClient, findSubjectReader, isSubjectReader, narrowAllowedEffects, requireSynchronous, type ActionSubject, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ImExcerptOrigin } from "@molis-ai/molis-work-contracts/services/im";
import { isPluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { startSurfaceRead } from "@molis-ai/molis-work-service-surfaces";
import { matchingActions } from "./local-host-project-line.js";
import { isSafeSurfaceReader } from "./surface-home-display.js";
import type { projectSurfaceContext } from "./surface-project-read.js";

export interface SurfaceSources {
  /** One for each object asked about, in that order. */
  readonly sources: readonly ImExcerptOrigin[];
  /** Throws once the authority it was read with is no longer whole, that of each reader it used included. */
  current(): void;
}

const subjectKey = (subject: ActionSubject) => JSON.stringify([subject.kind, subject.id]);
/**
 * Whether a failure says something about the object itself. An owner that has it but hands it to nobody now (a conversation put away) says
 * so itself; that its plugin has stopped, or has not started, is the platform's word about the plugin. Whatever else fails says nothing
 * about the object, and asking again may tell.
 */
const refused = (error: unknown, reader: ActionView) => {
  const kind = actionErrorKind(error);
  return kind === "forbidden" || kind === "not_found" || kind === "invalid"
    || kind === "unavailable" && error instanceof ActionError && error.recovery !== "retry"
      && (reader.provider.kind === "plugin" ? isPluginRaised(error) : !error.code.startsWith("actions."));
};

/**
 * Where words come from: each object is read once by the one reader its kind has, with the person's own authority, and only its title is
 * kept. A plugin's object, a file of the project and an item of the Shelf are all asked the same way, and each answers for itself: one
 * that is slow or refused keeps no other back.
 */
export function projectSurfaceSources(project: ReturnType<typeof projectSurfaceContext>) {
  return (reference: LocalHostProjectReference, subjects: readonly ActionSubject[], signal: AbortSignal, assertSource: () => void): Promise<SurfaceSources | null> =>
    project(reference, signal, assertSource, async ({ caller, client, catalog, transport, metadata }) => {
      const deadline = startSurfaceRead(signal), used = new Set<ActionView>();
      const whole = () => { requireSynchronous(transport.assert_authority_current?.()); catalog.assertCurrent(); };
      const allowed = (reader: ActionView) => requireSynchronous(caller.assert_authority_current?.(actionReferenceOf(reader), reader.action.permissions));
      try {
        const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
        const kinds = new Set(subjects.map(subject => subject.kind));
        const views = await deadline.wait(matchingActions(client, caller, ({ action }) => isSubjectReader(action) && action.subject_kinds.some(kind => kinds.has(kind))));
        whole();
        const found = new Map<string, ImExcerptOrigin>(), jobs: { subject: ActionSubject; reader: ActionView }[] = [];
        for (const subject of new Map(subjects.map(subject => [subjectKey(subject), subject])).values()) {
          const reader = views && findSubjectReader(views, subject.kind), key = subjectKey(subject);
          if (reader?.found === "one" && isSafeSurfaceReader(reader.view)) { found.set(key, { state: "unread" }); jobs.push({ subject, reader: reader.view }); }
          // A reader the person has switched off is still where these words could be looked up: only a kind that nobody reads has nowhere.
          else if (metadata.some(({ action }) => isSubjectReader(action) && action.subject_kinds.includes(subject.kind))) found.set(key, { state: views ? "gone" : "unread" });
          else found.set(key, { state: "none" });
        }
        // The smallest page of it: nothing of its text is wanted.
        await deadline.read(jobs, whole, ({ subject, reader }, until) => read.invoke<{ subject_id: string; page_size: number }, ActionSubjectContext>(
          { ...reader, ...actionReferenceOf(reader) }, { subject_id: subject.id, page_size: 1 }, { ...transport, signal: until, assert_authority_current: whole }),
        ({ subject, reader }, answer) => {
          if ("value" in answer) found.set(subjectKey(subject), subjectKey(answer.value.subject) === subjectKey(subject) ? { state: "read", subject, title: answer.value.title.trim() } : { state: "gone" });
          else if (refused(answer.error, reader)) found.set(subjectKey(subject), { state: "gone" });
        });
        whole();
        // Read a moment ago and not to be read any more: that is what the answer says.
        for (const { subject, reader } of jobs) if (found.get(subjectKey(subject))!.state === "read") try { allowed(reader); used.add(reader); } catch { found.set(subjectKey(subject), { state: "gone" }); }
        return { sources: subjects.map(subject => found.get(subjectKey(subject))!), current: () => { whole(); for (const reader of used) allowed(reader); } };
      } finally { deadline.dispose(); }
    });
}
