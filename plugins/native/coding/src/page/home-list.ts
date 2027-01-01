import { escapeHtml, icon, formatDirectoryDate, renderButton, renderRails, t as uiText, type RailRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import { underWay, waitsOnPerson, type CodingSessionState } from "../projection.js";
import { CODING_SESSION_MARKS, sessionLabel, sessionTitleFor, type CodingForkOrigin, type CodingWay } from "../words.js";

/** A conversation as the front page lists it: what the page's first data has of it, and what the state read adds. */
export interface HomeSession {
  readonly session_id: string;
  readonly title: string;
  readonly untitled?: boolean;
  /** It branched off another conversation of the project (`words.ts`). */
  readonly forked_from?: CodingForkOrigin | null;
  readonly state: string;
  readonly updated_at: string;
  readonly goal_id?: string | null;
  readonly goal_title?: string | null;
  readonly archived?: boolean;
  readonly runtime_session_id?: string | null;
  readonly execution_state?: "active" | "archived" | null;
  readonly checkpoint_busy?: boolean;
  readonly background_unreadable?: boolean;
  readonly priority?: boolean;
  readonly steps?: { readonly mine?: number; readonly subtasks?: number; readonly unowned?: number };
  /** Nobody has begun it (`CodingSessionStore.unstarted`). */
  readonly unstarted?: "empty" | "words";
}

/** Today reads as a clock time, earlier days as a date. */
const when = (updated: string): string => formatDirectoryDate(updated, uiText, { clockToday: true });

const waits = (session: HomeSession) => Boolean(session.checkpoint_busy) || waitsOnPerson(session.state);
const going = (session: HomeSession) => !waits(session) && underWay(session.state);

/** What its line says after its name: only what its place in the list does not say already. */
function facts(session: HomeSession, all: readonly HomeSession[]): string[] {
  // The runtime's own record of it cannot be read, or a restore of it was cut off: nothing else is known for certain.
  if (session.runtime_session_id && session.execution_state === null) return [uiText.text("coding.session.lifecycle-unavailable")];
  if (!session.archived && session.execution_state === "archived") return [uiText.text("coding.session.lifecycle-incomplete")];
  if (session.archived) return [];
  if (session.unstarted) return [uiText.text("coding.home.unsent")];
  // Two under way for one goal may be doing the same thing twice.
  const from = session.forked_from && all.find(other => other.session_id === session.forked_from!.session_id);
  const twin = session.goal_id && going(session) ? all.find(other => other !== session && other.goal_id === session.goal_id && underWay(other.state)) : undefined;
  const { steps } = session, state = session.checkpoint_busy ? uiText.text("coding.session.rewind-pending")
    : ["running", "done", "idle"].includes(session.state) ? "" : sessionLabel(session.state as CodingSessionState);
  return [session.priority ? uiText.text("coding.session.priority") : "", state,
    steps?.mine ? uiText.text("coding.steps.mine", { count: steps.mine }) : "", steps?.subtasks ? uiText.text("coding.steps.subtasks", { count: steps.subtasks }) : "", steps?.unowned ? uiText.text("coding.steps.unowned", { count: steps.unowned }) : "",
    session.background_unreadable ? uiText.text("coding.session.background-unreadable") : "", twin ? uiText.text("coding.session.twin", { title: sessionTitleFor(twin) }) : session.goal_title ?? "",
    from ? uiText.text("coding.fork.from", { title: sessionTitleFor(from) }) : ""].filter(Boolean);
}

const row = (session: HomeSession, _at: number, all: readonly HomeSession[]): RailRow => {
  const said = facts(session, all), state = session.checkpoint_busy ? "verify" : session.archived ? undefined : CODING_SESSION_MARKS[session.state as CodingSessionState];
  const back = session.archived || session.execution_state === "archived", restore = uiText.text("coding.session.restore");
  return {
    ...(state && state !== "idle" ? { state: state as RailRow["state"] } : {}), name: sessionTitleFor(session), open: { "data-coding-session": session.session_id, title: sessionTitleFor(session) },
    ...(said.length ? { fact: said.join(" · ") } : {}), ...(waits(session) ? { fact_tone: "waiting" as const } : session.state === "failed" ? { fact_tone: "failed" as const } : {}), end: when(session.updated_at),
    ...(back ? { actions: renderButton({ label: restore, icon: "undo", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-coding-restore": session.session_id, title: restore } }) } : {}),
  };
};

/** The project's conversations: what waits on the person first, then what goes on by itself, then the rest, newest first. */
export function homeListHtml(sessions: readonly HomeSession[]): string {
  const rest = sessions.filter(session => !waits(session) && !going(session));
  return renderRails({ label: uiText.text("coding.directory.list"), groups: [
    { label: uiText.text("coding.home.waiting"), tone: "waiting", rows: sessions.filter(waits).map(row) },
    { label: uiText.text("coding.home.under-way"), rows: sessions.filter(going).map(row) },
    { label: uiText.text("coding.home.recent"), rows: rest.map(row) },
  ] });
}

export const archivedListHtml = (sessions: readonly HomeSession[]): string => sessions.length
  ? renderRails({ label: uiText.text("coding.directory.archived"), groups: [{ label: uiText.text("coding.directory.archived"), rows: sessions.map(row) }] })
  : `<p class="coding-home__none">${uiText("coding.home.none-archived")}</p>`;

/** One saved report, or the fixed changes of a round. */
export interface SavedResult { readonly title: string; readonly kind: string; readonly version: number; readonly saved_at: string; readonly file_count?: number; readonly archived?: boolean; readonly reference: { readonly version_uuid: string } }

export const savedListHtml = (results: readonly SavedResult[]): string => results.length
  ? renderRails({ label: uiText.text("coding.artifacts.label"), groups: [{ label: uiText.text("coding.artifacts.label"), rows: results.map(item => {
    // At narrow widths the secondary facts disappear. The version identifies which saved result the button opens.
    const name = uiText.text("coding.artifacts.version-title", { version: item.version, title: item.title });
    return {
      mark: item.kind === "changeset" ? "git-compare" as const : "file" as const, name, open: { "data-coding-artifact": item.reference.version_uuid, title: name }, end: when(item.saved_at),
      fact: [item.kind === "changeset" ? uiText.text("coding.artifacts.changeset", { count: item.file_count ?? 0 }) : uiText.text("coding.report.label"), ...(item.archived ? [uiText.text("coding.artifacts.archived")] : [])].join(" · "),
    };
  }) }] })
  : `<p class="coding-home__none">${uiText("coding.artifacts.none-yet")}</p>`;

/** Ways in for someone who has nothing to pick up here: each fills the box, and nothing starts by itself. */
const STARTERS = [
  { icon: "check", label: () => uiText("coding.starter.fix-tests"), prompt: () => uiText("coding.starter.fix-tests-prompt"), way: "execute" },
  { icon: "list", label: () => uiText("coding.starter.add-tests"), prompt: () => uiText("coding.starter.add-tests-prompt"), way: "execute" },
  { icon: "code", label: () => uiText("coding.starter.map-project"), prompt: () => uiText("coding.starter.map-project-prompt"), way: "discuss" },
] as const;

/** Where a conversation nobody has begun would work, as the project's folders say. */
export interface WelcomePlace { readonly name: string; readonly writes: boolean; readonly way: CodingWay; readonly worktree?: string }

/** What this page is for, and what it does without asking, said as it is. */
export function welcomeHtml(place: WelcomePlace | null, selected: boolean): string {
  const lede = !place ? uiText.text(selected ? "coding.workspace.unavailable" : "coding.welcome.no-folder") : place.writes ? uiText.text("coding.welcome.lede", { folder: place.name, read: uiText.text("coding.intent.discuss"), edit: uiText.text("coding.intent.execute") }) : uiText.text("coding.welcome.lede-reading", { folder: place.name });
  const title = place?.worktree ? uiText("coding.welcome.worktree", { folder: place.name }) : uiText("coding.session.new-title");
  const folder = place ? renderButton({ variant: "ghost", icon: "folder", label: place.worktree ? uiText.text("coding.welcome.files") : place.name,
    attrs: { "data-coding-env-action": "open-files", title: uiText.text("coding.welcome.files") } }) : "";
  const draft = !place?.writes ? lede : place.way === "execute" ? uiText.text("coding.welcome.write-scope")
    : place.way === "discuss" ? uiText.text("coding.welcome.read-scope")
    : uiText.text(place.way === "plan" ? "coding.palette.plan-hint" : "coding.palette.review-hint");
  return `<div class="coding-welcome" data-coding-welcome>
    <div class="coding-start-heading"><h2><span class="coding-start-empty">${uiText("coding.welcome.title")}</span><span class="coding-start-draft" title="${escapeHtml(place?.worktree ?? "")}">${title}</span></h2>
      <div class="coding-start-draft">${folder}</div></div>
    <p class="coding-start-empty">${escapeHtml(lede)}</p><p class="coding-start-draft">${escapeHtml(draft)}</p>
    <ul class="coding-start-empty" aria-label="${uiText("coding.welcome.examples")}">${STARTERS.map(one =>
      `<li><button type="button" class="mw-btn mw-btn--ghost" data-coding-prompt="${one.prompt()}" data-coding-prompt-way="${one.way}">${icon(one.icon)}<span>${one.label()}</span>${icon("chevron-right")}</button></li>`).join("")}</ul>
    ${place ? "" : renderButton({ variant: "secondary", icon: "plus", label: uiText.text("coding.home.folder"), attrs: { "data-coding-workspace-open": "" } })}</div>`;
}
