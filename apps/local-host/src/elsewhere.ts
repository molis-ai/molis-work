import { ActionError, answersModel, PERSONAL_SPACE_PROJECT_ID, pluginsBehind, requireSynchronous, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ElsewhereProject, ElsewhereReadRequest, ElsewhereReadResult, ProjectLine } from "@molis-ai/molis-work-contracts/services/project-line";
import { excludedKnowledgeCards, isOrPart } from "@molis-ai/molis-work-service-knowledge";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import { readPersonalCrossSpaceSettings } from "./personal-access-http.js";
import { readProjectArrival } from "./project-arrival.js";
import type { ProjectLines } from "./project-lines.js";

/**
 * The matters of other projects as the personal space sees them (122-3 ⑤, decision 128 ④). Which projects is the person's own cross-space switch
 * (D-13), asked again as the answer is given; there is no second one. What is said of a project is the line kept for the project list, so
 * nothing here opens a project or wakes one, and nothing of another project can be changed from here.
 */
export interface ElsewherePorts {
  readonly home: string;
  readonly permissions: () => UnifiedPermissionService | undefined;
  readonly partitions: () => Promise<readonly { readonly project_id: string; readonly display_name: string }[]>;
  readonly lines: () => Pick<ProjectLines, "live" | "readOpen">;
  /** Whether the person marked it as not for the AI, in a project that need not be open. */
  readonly keptFromAi?: (projectId: string, subject: ActionSubject) => boolean;
}

/** What the Assistant is told of a line: what it may read by itself, and never that there is more. */
function forModel(line: ProjectLine, hidden: (subjects: readonly ActionSubject[], open: string | null | undefined) => boolean): ProjectLine {
  const told = ({ subjects, open }: Pick<ProjectLine["rows"][number], "subjects" | "open">) => subjects.length > 0 && !hidden(subjects, open?.id);
  // The names of what a step belongs to or follows, and its owner's words about it, are other objects' to give.
  const now = line.now && told(line.now) ? { title: line.now.title, subjects: line.now.subjects.slice(0, 1), reason: line.now.reason, open: line.now.open } : null;
  const rows = line.rows.filter(told).map(({ title, subjects, way, open }) => ({ title, subjects: subjects.slice(0, 1), way, open })), asked = [...(now ? [now.reason] : []), ...rows.flatMap(({ way }) => way.code === "waiting" ? [way.reason] : [])];
  return { read_at: line.read_at, waiting: asked.filter(({ code }) => code === "asked" || code === "stuck").length, yours: asked.length, past: null, now, rows, ...(line.partial ? { partial: true as const } : {}) };
}

export async function readElsewhere(ports: ElsewherePorts, caller: ActionCallContext, request: ElsewhereReadRequest): Promise<ElsewhereReadResult> {
  const reader = overviewReaderKind(caller), service = ports.permissions();
  if (caller.project_id !== PERSONAL_SPACE_PROJECT_ID || !reader || pluginsBehind(caller).length || caller.answers_plugins?.length || request.all && reader !== "person")
    throw new ActionError("actions.forbidden", "Only the person and their own Assistant read other projects' work items, in the personal space", { text_key: "common.error.forbidden" });
  if (!service) throw new ActionError("actions.service_unavailable", "Cross-space settings are unavailable", { text_key: "common.error.unavailable" });
  const joinedNow = async () => {
    const settings = await readPersonalCrossSpaceSettings(service, await ports.partitions());
    return { settings, joined: new Set(settings.enabled ? settings.projects.flatMap(({ project_id, enabled }) => enabled || settings.all_projects ? [project_id] : []) : []) };
  };
  const lines = ports.lines();
  if (request.fresh) {
    const { settings, joined } = await joinedNow();
    await lines.readOpen(request.all ? new Set(settings.projects.map(({ project_id }) => project_id)) : joined);
  }
  // Asked after the reading: one taken out meanwhile is not told.
  const { settings, joined } = await joinedNow();
  caller.signal?.throwIfAborted();
  requireSynchronous(caller.assert_authority_current?.());
  const { projects: kept } = readProjectArrival(ports.home), live = lines.live(), model = answersModel(caller);
  const projects = settings.projects.filter(({ project_id }) => request.all || joined.has(project_id)).map(({ project_id, display_name }): ElsewhereProject => {
    const line = kept[project_id]?.line ?? null, cards = model && line ? excludedKnowledgeCards(ports.home, project_id) : [];
    const hidden = (subjects: readonly ActionSubject[], open: string | null | undefined) => subjects.some(subject => ports.keptFromAi?.(project_id, subject))
      || cards.some(card => [...subjects.map(({ id }) => id), open].some(id => typeof id === "string" && isOrPart(id, card.id)));
    return { project_id, title: display_name, joined: joined.has(project_id), live: live.has(project_id), line: line && model ? forModel(line, hidden) : line };
  });
  // The one they were in last stands first, as in the project list.
  const last = (id: string) => Date.parse(kept[id]?.last_opened_at ?? "") || 0;
  return { everything: settings.enabled && settings.all_projects, projects: projects.sort((a, b) => last(b.project_id) - last(a.project_id)),
    ...(reader === "person" ? { others: settings.projects.length - joined.size } : {}) };
}
