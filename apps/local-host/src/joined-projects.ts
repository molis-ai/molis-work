import { type ActionCallContext, type ActionExecutionContext, answersModel, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RelationProject } from "@molis-ai/molis-work-contracts/services/relations";
import type { JoinedProjects, MatterProject, RelationPorts } from "@molis-ai/molis-work-service-mainline";
import { joinedNow, type JoinedPorts, readerOf } from "./elsewhere.js";
import type { HostPersonEntry } from "./project-host-ports.js";

/**
 * The projects the person joined to their personal space, opened to be read there (122-3 ⑥, specs/work-mainline/contract-design.md §14): to have the
 * matters checked, when the person presses for it, and to show them again what that found. Which ones is the cross-space switch (D-13), asked again
 * by whoever is about to say or keep something of them. One that is asleep is left so (S-partition-wake-scope), and the reading does not count as
 * using the others. The caller made for each may only read: nothing in a project is changed from here (S-mainline-own-line).
 */
export interface JoinedProjectsPorts extends JoinedPorts { readonly host: () => Pick<HostPersonEntry, "projects" | "quietly" | "observeProjectActivity" | "actionClient" | "localPersonContext"> }

const NONE: JoinedProjects = { open: [], asleep: [], refused: [], withheld: [], still: async () => ({ joined: new Set(), withheld: new Set() }) };

export const joinedProjects = (ports: JoinedProjectsPorts): NonNullable<RelationPorts["joined"]> => async (caller, { only, model }, work) => {
  // The person themself, in their personal space, and never for a model unless they pressed for that.
  if (caller.project_id !== PERSONAL_SPACE_PROJECT_ID || readerOf(caller) !== "person" || answersModel(caller)) return work(NONE);
  const host = ports.host(), now = () => joinedNow(ports, caller, model ? "assistant" : "person"), { settings, joined, withheld: kept } = await now();
  const among = (ids: ReadonlySet<string>) => settings.projects.filter(({ project_id }) => ids.has(project_id) && (!only || only.has(project_id))).map(({ project_id, display_name }): RelationProject => ({ project_id, title: display_name }));
  const these = among(joined), withheld = among(kept);
  if (!these.length) return work({ ...NONE, withheld, still: now });
  return host.quietly(async () => {
    const hold = new AbortController(), open: MatterProject[] = [], asleep: RelationProject[] = [], refused: RelationProject[] = [];
    try {
      await Promise.all(these.map(async project => {
        const reference = host.projects().find(({ project_id, state }) => project_id === project.project_id && state === "ready");
        if (!reference) { asleep.push(project); return; }
        try {
          // Held while it is read, so that one about to go to sleep is either read or gone, never opened again for this.
          const lifetime = host.observeProjectActivity(reference, hold.signal), signal = AbortSignal.any([lifetime, ...(caller.signal ? [caller.signal] : [])]);
          const there: ActionCallContext = await host.localPersonContext(reference, signal);
          open.push({ project, client: host.actionClient(reference), caller: { ...there, query_only: true, allowed_effects: ["read"], beforeEffect: caller.beforeEffect, ...(caller.person_only ? { person_only: true as const } : {}) } as ActionExecutionContext });
        } catch { caller.signal?.throwIfAborted(); refused.push(project); }
      }));
      return await work({ open, asleep, refused, withheld, still: now });
    } finally { hold.abort(); }
  });
};
