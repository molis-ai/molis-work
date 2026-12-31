import { ActionError, subjectContext, type ActionSubjectContext, answersModel, PERSONAL_SPACE_PROJECT_ID, pluginsBehind, requireSynchronous, type ActionCallContext, type ActionSubject, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { elsewhereActions, PROJECT_KIND, type JoinedProjectNames, type ElsewhereLine, type ElsewhereProject, type ElsewhereReadRequest, type ElsewhereReadResult, type ProjectLine } from "@molis-ai/molis-work-contracts/services/project-line";
import { projectLineNow } from "@molis-ai/molis-work-app-workbench";
import { excludedKnowledgeCards, isOrPart } from "@molis-ai/molis-work-service-knowledge";
import { ASSISTANT_WORK_KIND } from "@molis-ai/molis-work-service-assistant";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import type { LinePlace, ToldConversations } from "./conversation-names.js";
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
  /** Which of these are conversations, and what their Assistant may be told those are called, by the rules a search for earlier ones goes by. Without it, none with the Assistant is told of. */
  readonly conversationNames?: (caller: ActionCallContext, asked: readonly LinePlace[]) => Promise<ToldConversations>;
}

type Step = ProjectLine["rows"][number] | NonNullable<ProjectLine["now"]>;
const stepsOf = (line: ProjectLine | null): Step[] => line ? [...(line.now ? [line.now] : []), ...line.rows] : [];
/** What a step is of, and what it opens where that is something else: a to-do a conversation asks about opens where it asks. */
function placesOf(project_id: string, step: Step): { readonly own?: LinePlace; readonly there?: LinePlace } {
  const { subjects: [subject], open } = step, resting = "way" in step && step.way.code === "resting", itself = open !== null && open.id === subject?.id;
  // In a matter the step goes by the matter's name, and what it opens still by its own.
  return { ...(subject ? { own: { project_id, kind: subject.kind, id: subject.id, title: itself ? open.title : step.title, resting, ...(itself ? { surface: open.surface } : {}) } } : {}), ...(open?.id && !itself ? { there: { project_id, surface: open.surface, id: open.id, title: open.title, resting: false } } : {}) };
}
const NONE_TOLD: ToldConversations = { unread: () => false, name: ({ kind, surface }) => (kind === undefined ? surface === "assistant" : kind === ASSISTANT_WORK_KIND) ? null : undefined };

/**
 * What the Assistant is told of a line: what it may read by itself, with no number, and never that something was left out. A conversation is there by
 * the name it may be told (`talks`), or not at all; something else that one asks about is there without the way to it. Where one could not be looked
 * at, the line is said not to be whole.
 */
function forModel(project_id: string, line: ProjectLine, hidden: (subjects: readonly ActionSubject[], open: string | null | undefined) => boolean, talks: ToldConversations): ElsewhereLine {
  let unread = false;
  const told = (step: Step): Pick<Step, "title" | "subjects" | "open"> | undefined => {
    const { title, subjects, open } = step, { own, there } = placesOf(project_id, step), name = own && talks.name(own), at = there && talks.name(there);
    if (!subjects.length || hidden(subjects, open?.id)) return undefined;
    unread ||= (name === null && talks.unread(own!)) || (at === null && talks.unread(there!));
    if (name === null) return undefined;
    // In a matter it goes by the matter's name: only its own is the conversation's to give.
    const its = typeof name === "string" && (step.item_id === undefined || step.matter !== undefined || title === open?.title) ? name : title;
    return { title: its, subjects: subjects.slice(0, 1), open: open && at === null ? null : open && { surface: open.surface, id: open.id, title: at ?? (there ? open.title : name ?? open.title) } };
  };
  // The names of what a step belongs to or follows, and its owner's words about it, are other objects' to give.
  const first = line.now && told(line.now), now = first ? { ...first, reason: line.now!.reason } : null;
  const rows = line.rows.flatMap(row => { const its = told(row); return its ? [{ ...its, way: row.way }] : []; });
  return { read_at: line.read_at, past: null, now, rows, ...(line.partial || unread ? { partial: true as const } : {}) };
}

/** Who may read, and where: the person or their own Assistant, for themselves, in the personal space. */
export const readerOf = (caller: ActionCallContext) => caller.project_id === PERSONAL_SPACE_PROJECT_ID && !pluginsBehind(caller).length && !caller.answers_plugins?.length ? overviewReaderKind(caller) : null;
const REFUSED = { reason: "Only the person and their own Assistant read other projects' work items, in the personal space", text_key: "common.error.forbidden" } as const;
export const elsewhereAvailability = (caller: ActionCallContext) => readerOf(caller) ? { available: true } as const : { available: false, code: "actions.forbidden", ...REFUSED } as const;

const elsewhereReference = { capability_id: elsewhereActions.read.capability_id, provider_id: elsewhereActions.read.provider_id! };

/** The projects as the cross-space switch stands now, and which of them are joined. The Assistant is also held to whatever else the person refused it there. */
export async function joinedNow(ports: JoinedPorts, caller: ActionCallContext, reader: "person" | "assistant", asks: ExactActionReference = elsewhereReference) {
  const service = ports.permissions();
  if (!service) throw new ActionError("actions.service_unavailable", "Cross-space settings are unavailable", { text_key: "common.error.unavailable" });
  const settings = await readPersonalCrossSpaceSettings(service, await ports.partitions());
  const mayRead = (project_id: string) => reader === "person" || service.check({ scope: { kind: "partition", partitionId: project_id }, subject: { kind: "assistant" }, effect: "read", capability: capability.action(asks.capability_id), provider_id: asks.provider_id,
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
  let { settings, joined } = await joinedNow(ports, caller, reader);
  const { projects: kept } = readProjectArrival(ports.home), lineOf = (id: string) => projectLineNow(kept[id]?.line);
  const asked = model ? [...joined].flatMap(id => stepsOf(lineOf(id)).flatMap(step => Object.values(placesOf(id, step)))) : [];
  const talks = asked.length && await ports.conversationNames?.(caller, asked) || NONE_TOLD;
  if (asked.length) ({ settings, joined } = await joinedNow(ports, caller, reader));
  caller.signal?.throwIfAborted();
  requireSynchronous(caller.assert_authority_current?.());
  const live = lines.live();
  const projects = settings.projects.filter(({ project_id }) => request.all || joined.has(project_id)).map(({ project_id, display_name }): ElsewhereProject => {
    const line = lineOf(project_id), cards = model && line ? excludedKnowledgeCards(ports.home, project_id) : [];
    const hidden = (subjects: readonly ActionSubject[], open: string | null | undefined) => subjects.some(subject => ports.keptFromAi?.(project_id, subject))
      || cards.some(card => [...subjects.map(({ id }) => id), open].some(id => typeof id === "string" && isOrPart(id, card.id)));
    return { project_id, title: display_name, joined: joined.has(project_id), live: live.has(project_id), ...(unread.has(project_id) && live.has(project_id) ? { unread: true as const } : {}), line: line && model ? forModel(project_id, line, hidden, talks) : line };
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
