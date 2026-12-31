import { ActionError, subjectContext, type ActionSubjectContext, answersModel, PERSONAL_SPACE_PROJECT_ID, pluginsBehind, requireSynchronous, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { elsewhereActions, PROJECT_KIND, type JoinedProjectNames, type ElsewhereLine, type ElsewhereProject, type ElsewhereReadRequest, type ElsewhereReadResult, type ProjectLine } from "@molis-ai/molis-work-contracts/services/project-line";
import { projectLineNow } from "@molis-ai/molis-work-app-workbench";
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
export interface JoinedPorts {
  readonly permissions: () => UnifiedPermissionService | undefined;
  readonly partitions: () => Promise<readonly { readonly project_id: string; readonly display_name: string }[]>;
}
export interface ElsewherePorts extends JoinedPorts {
  readonly home: string;
  readonly lines: () => Pick<ProjectLines, "live" | "readOpen">;
  /** Whether the person marked it as not for the AI, in a project that need not be open. */
  readonly keptFromAi?: (projectId: string, subject: ActionSubject) => boolean;
}

/** What the Assistant is told of a line: what it may read by itself, with no number, and never that something was left out. */
function forModel(line: ProjectLine, hidden: (subjects: readonly ActionSubject[], open: string | null | undefined) => boolean): ElsewhereLine {
  const told = ({ subjects, open }: Pick<ProjectLine["rows"][number], "subjects" | "open">) => subjects.length > 0 && !hidden(subjects, open?.id);
  // The names of what a step belongs to or follows, and its owner's words about it, are other objects' to give.
  // How the workbench should display an item belongs only to the person's link.
  const destination = (open: ProjectLine["rows"][number]["open"]) => open && { surface: open.surface, id: open.id, title: open.title };
  const now = line.now && told(line.now) ? { title: line.now.title, subjects: line.now.subjects.slice(0, 1), reason: line.now.reason, open: destination(line.now.open) } : null;
  const rows = line.rows.filter(told).map(({ title, subjects, way, open }) => ({ title, subjects: subjects.slice(0, 1), way, open: destination(open) }));
  return { read_at: line.read_at, past: null, now, rows, ...(line.partial ? { partial: true as const } : {}) };
}

/** Who may read, and where: the person or their own Assistant, for themselves, in the personal space. */
export const readerOf = (caller: ActionCallContext) => caller.project_id === PERSONAL_SPACE_PROJECT_ID && !pluginsBehind(caller).length && !caller.answers_plugins?.length ? overviewReaderKind(caller) : null;
const REFUSED = { reason: "Only the person and their own Assistant read other projects' work items, in the personal space", text_key: "common.error.forbidden" } as const;
export const elsewhereAvailability = (caller: ActionCallContext) => readerOf(caller) ? { available: true } as const : { available: false, code: "actions.forbidden", ...REFUSED } as const;

/** The projects as the cross-space switch stands now, and which of them are joined. The Assistant is also held to whatever else the person refused it there. */
export async function joinedNow(ports: JoinedPorts, caller: ActionCallContext, reader: "person" | "assistant", asks: string = elsewhereActions.read.capability_id) {
  const service = ports.permissions();
  if (!service) throw new ActionError("actions.service_unavailable", "Cross-space settings are unavailable", { text_key: "common.error.unavailable" });
  const settings = await readPersonalCrossSpaceSettings(service, await ports.partitions());
  const mayRead = (project_id: string) => reader === "person" || service.check({ scope: { kind: "partition", partitionId: project_id }, subject: { kind: "assistant" }, effect: "read", capability: capability.action(asks),
    caller: { principal: { kind: "assistant" }, project_id: PERSONAL_SPACE_PROJECT_ID, call_id: caller.call_id } }).verdict === "allow";
  const chosen = settings.enabled ? settings.projects.flatMap(({ project_id, enabled }) => enabled || settings.all_projects ? [project_id] : []) : [];
  return { settings, joined: new Set(chosen.filter(mayRead)), withheld: new Set(chosen.filter(id => !mayRead(id))) };
}

export async function readElsewhere(ports: ElsewherePorts, caller: ActionCallContext, request: ElsewhereReadRequest): Promise<ElsewhereReadResult> {
  const reader = readerOf(caller), model = answersModel(caller);
  if (!reader || request.all && (reader !== "person" || model)) throw new ActionError("actions.forbidden", REFUSED.reason, { text_key: REFUSED.text_key });
  const lines = ports.lines();
  let unread: ReadonlySet<string> = new Set();
  if (request.fresh) {
    const { settings, joined } = await joinedNow(ports, caller, reader);
    unread = await lines.readOpen(request.all ? new Set(settings.projects.map(({ project_id }) => project_id)) : joined);
  }
  // Asked after the reading: one taken out meanwhile is not told.
  const { settings, joined } = await joinedNow(ports, caller, reader);
  caller.signal?.throwIfAborted();
  requireSynchronous(caller.assert_authority_current?.());
  const { projects: kept } = readProjectArrival(ports.home), live = lines.live();
  const projects = settings.projects.filter(({ project_id }) => request.all || joined.has(project_id)).map(({ project_id, display_name }): ElsewhereProject => {
    const line = projectLineNow(kept[project_id]?.line), cards = model && line ? excludedKnowledgeCards(ports.home, project_id) : [];
    const hidden = (subjects: readonly ActionSubject[], open: string | null | undefined) => subjects.some(subject => ports.keptFromAi?.(project_id, subject))
      || cards.some(card => [...subjects.map(({ id }) => id), open].some(id => typeof id === "string" && isOrPart(id, card.id)));
    return { project_id, title: display_name, joined: joined.has(project_id), live: live.has(project_id), ...(unread.has(project_id) && live.has(project_id) ? { unread: true as const } : {}), line: line && model ? forModel(line, hidden) : line };
  });
  // The one they were in last stands first, as in the project list.
  const last = (id: string) => Date.parse(kept[id]?.last_opened_at ?? "") || 0;
  return { everything: settings.enabled && settings.all_projects, projects: projects.sort((a, b) => last(b.project_id) - last(a.project_id)),
    ...(reader === "person" ? { others: settings.projects.length - joined.size } : {}) };
}

/**
 * The names of the joined projects, for what works in the personal space: a plugin there whose rounds read their overviews, and the person's own
 * calls through it. What is in them stays with `readElsewhere` and the overview, neither of which a plugin may call.
 */
const inPersonalSpace = (caller: ActionCallContext) => caller.project_id === PERSONAL_SPACE_PROJECT_ID;
export const joinedNamesAvailability = (caller: ActionCallContext) => inPersonalSpace(caller) ? { available: true } as const : { available: false, code: "actions.forbidden", reason: "Joined projects are named in the personal space only", text_key: "common.error.forbidden" } as const;
export async function readJoinedNames(ports: JoinedPorts, caller: ActionCallContext): Promise<JoinedProjectNames> {
  const { settings, joined } = await joinedNow(ports, caller, "assistant");
  caller.signal?.throwIfAborted();
  requireSynchronous(caller.assert_authority_current?.());
  return { projects: settings.projects.filter(({ project_id }) => joined.has(project_id)).map(({ project_id, display_name }) => ({ project_id, title: display_name })) };
}
export async function readJoinedProject(ports: JoinedPorts, caller: ActionCallContext, id: string): Promise<ActionSubjectContext> {
  const found = (await readJoinedNames(ports, caller)).projects.find(({ project_id }) => project_id === id);
  if (!found) throw new ActionError("actions.missing", "This project is not joined to the personal space", { text_key: "common.error.not-found" });
  return subjectContext({ subject: { kind: PROJECT_KIND, id }, revision: found.title, title: found.title, content: "" });
}
