import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { workPartition } from "@molis-ai/molis-work-service-assistant";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import type { HostHomeParts, HostProjects } from "./project-host-ports.js";
import { currentLocale } from "./web-locale.js";

/** How often something was written in a project, as its own library, its plugins' and a sync tell it (`attentionChanged`). */
const written = new Map<string, number>();
const noteWritten = (projectId: string) => { written.set(projectId, (written.get(projectId) ?? 0) + 1); };
onAttentionChangeOf(projectId => { if (projectId !== null) noteWritten(projectId); });

/**
 * How an open project stands, in a word that changes once it is used or something is written there. What the Home reads of every open project
 * (the list's lines, the tasks under way) it reads again only where this changed: asking each of them at every look made each look cost more
 * with every project that was open. A reader says for itself what can change without either, as work under way does.
 */
export type ProjectStanding = (project: LocalHostProjectReference) => string;

type Host = Pick<HostProjects, "projectRest"> & Pick<HostHomeParts, "assistantStore">;
const standings = new WeakMap<Host, ProjectStanding>();

export function projectStandingOf(host: Host): ProjectStanding {
  let standing = standings.get(host);
  if (!standing) standings.set(host, standing = createProjectStanding(host));
  return standing;
}

function createProjectStanding(host: Host): ProjectStanding {
  const works = new Set<string>();
  let heard = false, unplaced = 0;
  // The Assistant keeps its conversations in the Home, and tells which of them changed, not where.
  const placeWorks = () => {
    const store = host.assistantStore?.();
    if (!store) return;
    if (!heard) { heard = true; store.onChange(workId => { works.add(workId); }); }
    for (const workId of works) try { noteWritten(workPartition(store.get(LOCAL_PERSON_ACTOR_ID, workId))); } catch { unplaced += 1; }
    works.clear();
  };
  return project => {
    placeWorks();
    return JSON.stringify([host.projectRest(project.storage_key).usedAt, written.get(project.project_id) ?? 0, unplaced, currentLocale()]);
  };
}
