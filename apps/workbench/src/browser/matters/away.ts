import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { ElsewhereLine, ElsewhereProject, ElsewhereReadResult, ProjectLineRow } from "@molis-ai/molis-work-contracts/services/project-line";
import type { Relation } from "@molis-ai/molis-work-contracts/services/relations";
import { mergeInOrder, reasonOrder, wayOrder, type WorkPath, type WorkPathAhead, type WorkPathNow, type WorkPathReason, type WorkPathStep } from "@molis-ai/molis-work-contracts/services/work-line";
import { format, listArg, localDate, renderButton, t, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hrefFor } from "../../arrival/project-line.js";
import { type AwayGroupView, type AwayRowView, type AwaySceneView, type PathNowView, type PathRowView, renderSceneChoice } from "../../matters-parts.js";
import { dayWithin, dayWords, leadOf, ownReason, whyWords } from "../../matters-words.js";
import type { MattersHost } from "./ports.js";

/**
 * The matters of other projects on the personal space's line (122-3 ⑤, specs/work-mainline/contract-design.md §12). Which projects is the person's
 * cross-space switch, the one the settings have. They stand among the person's own by the same rule, each with its project's name, to be looked at:
 * what is done about one is done in its project. Nothing of this is kept here, and nothing in a project is changed from here.
 */
const AWAY = "away", SWITCH = "/api/settings/personal/cross-space";
/** A burst of changes ends first. Each read asks every plugin of every joined project that is open, so one where much goes on has them read no more often than this. */
const SETTLES_MS = 700, AT_MOST_EVERY_MS = 60_000;
type LineStep = NonNullable<ElsewhereLine["now"]> | ProjectLineRow;
/** The next moment at which what stands here says something else by itself: the time of something comes, or the day is over. */
export const turnsAt = (steps: readonly LineStep[], now: number): number => Math.min(new Date(now).setHours(24, 0, 0, 0), ...steps.flatMap(step => {
  const way = "way" in step ? step.way : undefined, reason = "reason" in step ? step.reason : way?.code === "waiting" ? way.reason : undefined;
  return [way, reason, reason?.code === "turn" ? reason.of : undefined].flatMap(one => one && "at" in one && one.at && one.at.length > 10 && Date.parse(one.at) > now ? [Date.parse(one.at)] : []);
}));
interface Away { readonly key: string; readonly project: ElsewhereProject; readonly step: LineStep }
export const isAway = (step: Pick<WorkPathStep, "subject">): boolean => step.subject.kind === AWAY;

const reasonOf = (step: LineStep): WorkPathReason | undefined => "reason" in step ? step.reason : step.way.code === "waiting" ? step.way.reason : undefined;
/** Something under way when the line was kept is under way now only where the project is open. */
const comesOf = ({ project, step }: Away): WorkPathAhead["way"] | undefined => "reason" in step || step.way.code === "waiting" || step.way.code === "resting" || step.way.code === "running" && !project.live ? undefined : step.way;
const stepsOf = (project: ElsewhereProject): Away[] => (project.line ? [...(project.line.now ? [project.line.now] : []), ...project.line.rows] : [])
  .map(step => ({ key: JSON.stringify([AWAY, project.project_id, ...step.subjects.slice(0, 1).flatMap(({ kind, id }) => [kind, id])]), project, step }));

/** One that is told of with another matter and is on no row here: it gets one, and opens what was read in it. `onRow`: whether the page has a row for a step. */
const told = ({ a, b, read }: Relation, projects: readonly ElsewhereProject[], known: ReadonlyMap<string, Away>, onRow: (away: Away) => boolean): Away[] => [a, b].flatMap(({ item_id, title, project: its }) => {
  const project = its && projects.find(one => one.project_id === its.project_id), open = read?.parts.find(part => part.item_id === item_id), steps = [...known.values()].filter(({ step }) => step.item_id === item_id);
  if (!project || steps.some(onRow)) return [];
  return steps.length ? steps.slice(0, 1) : [{ key: JSON.stringify([AWAY, project.project_id, "work_item", item_id]), project, step: { title, subjects: [{ kind: "work_item", id: item_id }], way: { code: "resting" }, open: open?.open ? { ...open.open, title: open.subject.title } : null, item_id } }];
});

/** Why there is less of a project than there is, or how old it is: none was ever kept, it does not answer now, or what stands is from before. */
type Standing = "unread" | "reading" | "failed" | "stale" | "kept" | "now";
const standingOf = ({ line, live, unread }: ElsewhereProject): Standing => line ? unread ? "stale" : live ? "now" : "kept" : !live ? "unread" : unread ? "failed" : "reading";
const STANDING = { unread: "workbench.matters.away-unread", reading: "workbench.matters.away-reading", failed: "workbench.matters.away-failed", stale: "workbench.matters.away-stale", kept: "workbench.matters.away-kept" } as const;
/** Beside the other projects', with its name. One that is being read says nothing yet. */
const STANDING_NAMED = { unread: "workbench.matters.away-unread-named", failed: "workbench.matters.away-failed-named", stale: "workbench.matters.away-stale-named", kept: "workbench.matters.away-kept-named" } as const;
const standingWords = (project: ElsewhereProject): string[] => { const its = standingOf(project); return its === "now" ? [] : [t.text(STANDING[its], { when: project.line ? dayWithin(project.line.read_at) : "" })]; };

function projectMark(project: ElsewhereProject): string {
  const { joined, line } = project;
  if (joined) return t.text("workbench.matters.away-is-joined");
  if (!line) return t.text("workbench.matters.away-not-read");
  if (line.partial) return t.text("workbench.matters.away-partial");
  if (standingOf(project) !== "now") return t.text("workbench.matters.away-last-read");
  return line.yours ? t.text("workbench.matters.away-yours", { n: line.yours }) : t.text("workbench.matters.away-none");
}

function projectStatus(project: ElsewhereProject, empty: boolean): string[] {
  if (project.line?.partial) return [t.text("workbench.project-line.part-not-read")];
  return empty && standingOf(project) === "now" ? [t.text("workbench.matters.clear")] : [];
}

/** `choosing`: the person has every project before them, not only those that are joined. */
export function createAway(host: Pick<MattersHost, "call" | "projectId" | "toast" | "heardElsewhere">, inView: () => boolean, choosing: () => boolean, changed: () => void) {
  const personal = host.projectId === PERSONAL_SPACE_PROJECT_ID;
  let read: ElsewhereReadResult | undefined, known = new Map<string, Away>(), besides = new Map<string, Away>(), watching = false, timer = 0, turning = 0, askedAt = -Infinity, turn = 0, latest: Promise<boolean> = Promise.resolve(false), ready = !personal, opening = false;
  /** What the person went past here, and what it said then: it stands behind the rest until it says something else. Only this window's. */
  const passed = new Map<string, string>(), said = ({ step }: Away) => JSON.stringify([step.title, reasonOf(step)]);
  const joined = () => read?.projects.filter(project => project.joined) ?? [];
  const take = (next: ElsewhereReadResult, fresh: boolean) => {
    // What was kept is answered without asking anyone: one that did not answer the last time it was asked still has not.
    const silent = new Set(fresh ? [] : read?.projects.flatMap(({ project_id, unread }) => unread ? [project_id] : []));
    read = { ...next, projects: next.projects.map(project => project.live && silent.has(project.project_id) ? { ...project, unread: true } : project) };
    // One that is open and was never kept is only now being read: what it has may go before everything here.
    ready ||= fresh || !joined().some(project => standingOf(project) === "reading"); known = new Map(joined().flatMap(stepsOf).map(away => [away.key, away]));
    for (const [key, words] of passed) { const now = known.get(key); if (!now || said(now) !== words) passed.delete(key); }
    untilTurn(); changed();
    // What an open project did not say is asked for again, until it does.
    if (fresh && joined().some(({ live, unread }) => live && unread)) soon(AT_MOST_EVERY_MS);
  };
  const look = async (): Promise<boolean> => {
    askedAt = Date.now();
    const mine = ++turn, all = opening || choosing(), ask = async (fresh: boolean) => { const next = await host.call<ElsewhereReadResult>("/api/mainline/elsewhere/read", { fresh, ...(all ? { all } : {}) }); if (mine === turn) take(next, fresh); };
    try { await ask(false); }
    catch (error) {
      if (mine !== turn) return latest;
      if (opening) host.toast(error, true);
      if (!ready) { ready = true; changed(); }
      soon(AT_MOST_EVERY_MS);
      return false;
    }
    // Asked again meanwhile: that answer is the one that counts.
    if (mine !== turn) return latest;
    // What was kept stands then, and is said to be: none of the open ones answered.
    void ask(true).catch(() => { if (mine === turn && read) take({ ...read, projects: read.projects.map(project => project.live ? { ...project, unread: true } : project) }, true); });
    return true;
  };
  /** Answers once what was kept is here; what the open projects say now follows by itself. A failure leaves what stands, and is said to whoever pressed for it. */
  const now = (): Promise<boolean> => personal ? latest = look() : latest;
  const again = () => {
    if (inView() && !document.hidden) void now();
    // Something stands over it: what changed is read once it is before the person. A page in the background is read again as it comes back.
    else if (!document.hidden) soon(AT_MOST_EVERY_MS);
  };
  // Nothing is read on a beat: only once something changed, a time came or a read failed.
  function soon(least = SETTLES_MS): void {
    if (watching) timer ||= window.setTimeout(() => { timer = 0; again(); }, Math.max(least, askedAt + AT_MOST_EVERY_MS - Date.now()));
  }
  function untilTurn(): void {
    clearTimeout(turning);
    turning = watching && known.size ? window.setTimeout(again, turnsAt([...known.values()].map(({ step }) => step), Date.now()) - Date.now() + 1_000) : 0;
  }
  if (personal) host.heardElsewhere(projectId => { if (projectId === null || !read || read.projects.some(project => project.project_id === projectId)) soon(); });
  // The switch is the settings' own: whatever is allowed or taken back there holds here at once, also while the settings cover the page.
  if (personal) window.addEventListener("molis:authorization-changed", () => { if (turn) void now(); });
  const at = (key: string) => known.get(key) ?? besides.get(key), href = (key: string) => { const away = at(key); return away && hrefFor(away.project.project_id, away.step); };

  return {
    personal, now, again,
    /** Once it is known what the joined projects have, or that it cannot be read: until then, what stands first is only the person's own. */
    ready: () => ready,
    /** Reads every project for the person who is about to choose. False when there is none to show them, or a press before this one is still on its way. */
    async open(): Promise<boolean> { if (opening) return false; opening = true; try { return await now(); } finally { opening = false; } },
    /** The page is in view: what the open projects say is read again once it changed. */
    watch(on: boolean): void { const was = watching; watching = personal && on; if (!watching) { clearTimeout(timer); timer = 0; } if (was !== watching) untilTurn(); },
    read: () => read,
    pass(step: WorkPathNow): void { const away = known.get(step.key); if (away) { passed.delete(step.key); passed.set(step.key, said(away)); } },
    /** Opens it in its project; false when it is one of this page's own. */
    go(key: string): boolean { const to = href(key); if (to) location.assign(to); return to !== undefined; },
    /** The person's own line with the joined projects' on it. */
    into(path: WorkPath): WorkPath {
      if (!known.size) return path;
      const place = (away: Away): Omit<WorkPathStep, "item_id"> => ({ key: away.key, subject: { kind: AWAY, id: away.key }, title: away.step.title, asks: [] }), all = [...known.values()];
      const theirs = all.flatMap((away): WorkPathNow[] => { const reason = reasonOf(away.step); return reason ? [{ ...place(away), reason }] : []; });
      const coming = all.flatMap((away): WorkPathAhead[] => { const way = comesOf(away); return way ? [{ ...place(away), way }] : []; });
      const line = mergeInOrder(path.now, theirs.filter(({ key }) => !passed.has(key)), (a, b) => reasonOrder(a.reason, b.reason));
      return { ...path, now: [...line, ...[...passed.keys()].flatMap(key => theirs.filter(step => step.key === key))], ahead: mergeInOrder(path.ahead, coming, (a, b) => wayOrder(a.way, b.way)) };
    },
    /** What stands before the person when it is another project's: why, and the way there. */
    stage(step: WorkPathNow): PathNowView | undefined {
      const away = known.get(step.key);
      if (!away) return undefined;
      const { project, step: its } = away, own = ownReason(step.reason), since = own && "since" in own ? own.since : undefined, source = "reason" in its ? its.source : undefined;
      const press = (what: string, label: string, variant: "primary" | "secondary") => renderButton({ variant, size: "sm", label, attrs: { [what]: step.key } });
      return { key: step.key, state: "now", project: project.title, lead: leadOf(step.reason), why: whyWords(step.reason, "reason" in its ? its.said : undefined, its.matter, its.other, its.matter ?? its.title), title: its.title, canPutOff: false,
        ...(since ? { when: localDate(new Date(since)) === localDate(new Date()) ? format.date(since, "time") : dayWords(since) } : {}),
        ...(source ? { source: { icon: source.icon as PluginIconName, plugin: source.title, title: its.open?.title ?? its.title } } : {}),
        actions: press("data-mt-go", t.text("workbench.matters.away-go", { project: project.title }), "primary") + press("data-mt-pass", t.text("workbench.matters.next-one"), "secondary") };
    },
    /** What a row of the line says of one: its project, and what it waits for. */
    row(key: string): Pick<PathRowView, "of"> & { readonly note?: string } | undefined {
      const away = at(key);
      if (!away) return undefined;
      const { step, project } = away;
      return { of: project.title, ...("way" in step && step.way.code === "after" ? { note: step.other ? t.text("workbench.matters.waits-for", { name: step.other }) : "" } : {}) };
    },
    /** The matter a row is of. */
    matterOf: (key: string): string | undefined => at(key)?.step.item_id,
    /** Which project's one is, by the name it has there; only of those that are on the page. */
    nameOf(id: string): { readonly title: string; readonly project: string } | undefined { const away = [...known.values(), ...besides.values()].find(({ step }) => step.item_id === id); return away && { title: away.step.matter ?? away.step.title, project: away.project.title }; },
    /** The relation that is drawn now. Those of its two that are on no row get one: the face that lists every matter has all that is known, the line only what comes to the person or goes on. */
    tell(relation: Relation | undefined, face: "line" | "all"): readonly { readonly key: string; readonly title: string }[] { besides = new Map((relation ? told(relation, joined(), known, away => face === "all" || reasonOf(away.step) !== undefined || comesOf(away) !== undefined) : []).map(away => [away.key, away])); return [...besides.values()].map(({ key, step }) => ({ key, title: step.title })); },
    /** Two of them, or one and a matter of this space's own, have something to be compared. */
    count: (): number => joined().length,
    /** Which are joined, to tell when that changed. */
    which: (): string => joined().map(({ project_id }) => project_id).sort().join(" "),
    /** The joined projects, by whether they are open. */
    joinedBy: (live: boolean): string[] => joined().filter(project => project.live === live).map(({ title }) => title),
    /** The joined projects on the face that lists every matter, one group each. */
    groups: (): AwayGroupView[] => joined().map(project => {
      const { line, title } = project, rows = [...stepsOf(project), ...[...besides.values()].filter(away => away.project.project_id === project.project_id && !known.has(away.key))].map((away): AwayRowView => {
        const { key, step } = away, reason = reasonOf(step), way = comesOf(away), own = reason && ownReason(reason);
        return { key, title: reason ? step.matter ?? step.title : step.title, note: reason ? step.matter ? step.title : "" : way?.code === "after" && step.other ? t.text("workbench.matters.waits-for", { name: step.other }) : "",
          state: reason ? "you" : way?.code === "running" ? "running" : "", meta: reason ? own && "at" in own ? dayWords(own.at) : leadOf(reason) : way?.code === "running" ? way.who : way && "at" in way && way.at ? dayWords(way.at) : "" };
      });
      const more = line ? (line.yours ?? 0) - rows.filter(({ state }) => state === "you").length : 0;
      return { id: project.project_id, name: title, rows, notes: [
        ...projectStatus(project, !rows.length), ...(more > 0 ? [t.text("workbench.matters.away-more", { n: more, project: title })] : []),
        ...standingWords(project)] };
    }),
    /** What the line says of them at its end: how old what is not open is. */
    notes: (): string[] => joined().flatMap(project => {
      const { title, line } = project, its = standingOf(project), nothing = its === "now" || its === "reading" || its === "kept" && !line!.now && !line!.rows.length;
      return [...(line?.partial ? [t.text("workbench.matters.away-partial-named", { project: title })] : []), ...(nothing ? [] : [t.text(STANDING_NAMED[its], { project: title, when: line ? dayWithin(line.read_at) : "" })])];
    }),
    joinedWords(): string {
      const names = joined().map(({ title }) => title);
      return !names.length ? "" : names.length > 3 ? t.text("workbench.matters.away-joined-count", { n: names.length }) : t.text("workbench.matters.away-joined", { projects: listArg(names) });
    },
    /** The projects as they stand at the front: what each has now, and what joining it means. */
    scene(on: string): AwaySceneView {
      const projects = read?.projects ?? [], first = ({ line }: ElsewhereProject) => line?.now ?? line?.rows[0];
      const says = projects.map(project => {
        const { line, title } = project, its = first(project), reason = its && reasonOf(its), own = reason && ownReason(reason), way = its && "way" in its && its.way.code !== "waiting" && its.way.code !== "resting" ? its.way : undefined;
        const since = own && ("at" in own ? own.at : "since" in own ? own.since : undefined), when = since ? dayWords(since) : way && "at" in way && way.at ? dayWords(way.at) : "", others = line ? line.rows.filter(row => row !== its).map(row => row.title) : [];
        return { id: project.project_id, caption: [reason ? leadOf(reason) : "", when].filter(Boolean).join(" · "), first: its?.title ?? "", lines: [
          ...projectStatus(project, !its), ...(others.length ? [t.text("workbench.matters.away-also", { titles: listArg(others.map(title => t.text("workbench.matters.away-title", { title }))) })] : []),
          ...standingWords(project),
          t.text(!project.joined ? "workbench.matters.away-adds" : read!.everything ? "workbench.matters.away-everything" : "workbench.matters.away-added", { project: title })] };
      });
      const at = projects.find(project => project.project_id === on), press = (what: string, label: string) => renderSceneChoice(what, label), settings = press("settings", t.text("workbench.matters.away-settings"));
      return { says, names: projects.map(project => ({ id: project.project_id, name: project.title, on: project.project_id === on, joined: project.joined, mark: projectMark(project) })),
        actions: !at ? "" : !at.joined ? renderButton({ variant: "primary", size: "sm", label: t.text("workbench.matters.away-join", { project: at.title }), attrs: { "data-mt-scene": "join" } }) + settings : (read!.everything ? "" : press("leave", t.text("workbench.matters.away-leave"))) + settings };
    },
    /** There is a project to join, or one is. */
    any: (): boolean => Boolean(read && (read.projects.length || read.others)),
    /** The same switch as in the settings. One that joins joins alone: with the switch off, what was ticked before does not come back with it. */
    async join(projectId: string, on: boolean): Promise<boolean> {
      try { await molisWorkRequest(SWITCH, { method: "POST", body: on ? { join: projectId } : { project_id: projectId, project_enabled: false } }); }
      catch (error) { host.toast(error, true); return false; }
      if (read) take({ ...read, projects: read.projects.map(project => project.project_id === projectId ? { ...project, joined: on } : project) }, false);
      // Everyone who shows what is allowed reads it again, this page too.
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      return true;
    },
  };
}
export type AwayMatters = ReturnType<typeof createAway>;
