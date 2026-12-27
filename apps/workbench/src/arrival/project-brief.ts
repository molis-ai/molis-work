import { runStateText, t as uiText, renderButton, renderSkeleton } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The project brief: what the project list says about one project, as the line under the names (docs/design/whole-product, 项目入口):
 * one sentence on where it stands, and what waits for the person there. Read through the same public readers Home uses (the
 * progress a plugin publishes, the Home events), so a number here is the number there. What no reader gives is not shown: the
 * brief never fills a gap with a guess.
 */

/** One item of the progress a plugin publishes in its resume summary (`progress`, M2), whichever plugin that is. */
export interface BriefProgressItem {
  item_id: string;
  title: string;
  work_status: "open" | "completed" | "cancelled";
  next_hint: string;
  updated_at: string;
}

/** A thing Home would show, from whichever plugin offers it. */
export interface BriefEvent {
  event_id: string;
  /** The Host matched this event to its source declaration and the recent window. */
  recent: boolean;
  title: string;
  summary: string;
  occurred_at: string;
  scheduled_at?: string;
  placement: "occurred" | "active" | "today";
  /** It has stopped for the person: it is in `waiting`, and not said twice. */
  waiting: boolean;
  /** Where opening it goes: a plugin's page, or one item on it. */
  open: { surface: string; id: string | null; title: string } | null;
  source_title: string;
}

/** One thing that has stopped for the person. */
export interface BriefWaiting { title: string; caption: string; since: string; open: BriefEvent["open"] }

export interface ProjectBriefInput {
  project_id: string;
  personal: boolean;
  /** When the person last opened it from this Home. */
  opened_at: string | null;
  description: string | null;
  /** Empty when no plugin publishes progress here, or what is published has no items; null when it could not be read. */
  progress: readonly BriefProgressItem[] | null;
  /** Null when Home's events could not be read. */
  events: readonly BriefEvent[] | null;
  /** What has stopped for the person there, as the head of the line counts it (`mainlineActions.waiting`); null when it could not be read. */
  waiting: readonly BriefWaiting[] | null;
  /** One line on where the item in play stands (its recorded progress, or why it exists), read for that item alone. */
  current_id?: string;
  current_detail?: string | null;
  now: string;
}

/** The one sentence, decided: what the project is on, or the nearest thing to it that was read. */
type BriefLine =
  | { kind: "current"; title: string; detail: string | null }
  | { kind: "all-done"; total: number }
  | { kind: "next"; title: string }
  | { kind: "recent"; title: string; at: string }
  | { kind: "description"; text: string }
  /** Read, and nothing to tell: it says how to begin and claims nothing about what is in there. */
  | { kind: "begin" };

interface BriefWait { title: string; caption: string; open: BriefEvent["open"] }

/** What the brief says, decided. The names read the summary; the line under them renders the rest. */
export interface ProjectBriefModel {
  project_id: string;
  personal: boolean;
  now: string;
  line: BriefLine;
  waits: BriefWait[];
  /** Some reader did not answer, so what is said may not be all there is. */
  partial: boolean;
  summary: ProjectBriefSummary;
}

/** The part of the brief a name in the list shows. */
export interface ProjectBriefSummary {
  project_id: string;
  /** How many things wait for the person there. */
  waiting: number;
  opened_at: string | null;
  /** Read in part only: it does not take the place of a whole reading that was kept. */
  partial: boolean;
}

/** The item being worked: of the open ones, the one touched last. The same rule decides what the brief reads further about. */
export function currentBriefItem(progress: readonly BriefProgressItem[]): BriefProgressItem | null {
  return progress.filter(item => item.work_status === "open").sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0] ?? null;
}

const WAIT_LIMIT = 3;

function briefLine(input: ProjectBriefInput): BriefLine | null {
  const live = (input.personal ? [] : input.progress ?? []).filter(item => item.work_status !== "cancelled");
  const focused = live.find(item => item.item_id === input.current_id && item.work_status === "open");
  const current = focused ?? currentBriefItem(live);
  if (current) return { kind: "current", title: current.title, detail: (focused && input.current_detail) || current.next_hint || null };
  const quiet = (input.events ?? []).filter(event => !event.waiting).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  // Of what has a day, the nearest; then what is under way, the latest first.
  const day = (event: BriefEvent) => event.scheduled_at === undefined ? Infinity : Date.parse(event.scheduled_at);
  const ahead = quiet.filter(event => event.placement !== "occurred").sort((a, b) => day(a) === day(b) ? 0 : day(a) - day(b))[0];
  if (ahead) return { kind: "next", title: ahead.title };
  if (live.length) return { kind: "all-done", total: live.length };
  const last = quiet.find(event => event.recent);
  if (last) return { kind: "recent", title: last.title, at: last.occurred_at };
  if (input.description) return { kind: "description", text: input.description };
  return input.events && input.progress ? { kind: "begin" } : null;
}

/** Decide what the brief says from what the readers returned. Pure. Null when what was read says nothing and something was not read: that is a failed read, not a quiet project. */
export function composeProjectBrief(input: ProjectBriefInput): ProjectBriefModel | null {
  const line = briefLine(input);
  if (!line) return null;
  const partial = !input.events || !input.progress || !input.waiting;
  const waiting = [...input.waiting ?? []].sort((a, b) => b.since.localeCompare(a.since));
  return {
    project_id: input.project_id, personal: input.personal, now: input.now, line, partial,
    waits: waiting.slice(0, WAIT_LIMIT).map(({ title, caption, open }) => ({ title, caption, open })),
    summary: {
      project_id: input.project_id, opened_at: input.opened_at, partial,
      waiting: waiting.length,
    },
  };
}

interface ProjectBriefPrimitives {
  escapeHtml(value: unknown): string;
  dateTimeLocale(): string;
}

/** The brief's two reading aids that depend on the clock: how long ago, and which day. */
export function createBriefTime({ dateTimeLocale }: Pick<ProjectBriefPrimitives, "dateTimeLocale">, nowIso: string) {
  const now = new Date(nowIso);
  const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  return {
    /** “2 小时前”, or the date once it is more than a week ago. */
    ago(iso: string | null): string {
      const at = iso ? new Date(iso) : null;
      if (!at || !Number.isFinite(at.getTime())) return "";
      const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / 60_000));
      if (minutes < 1) return uiText.text("workbench.project-brief.just-now");
      if (minutes < 60) return uiText.text("workbench.project-brief.n-min-ago", { n: minutes });
      if (minutes < 60 * 24 && dayKey(at) === dayKey(now)) return uiText.text("workbench.project-brief.n-h-ago", { n: Math.round(minutes / 60) });
      const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
      if (dayKey(at) === dayKey(yesterday)) return uiText.text("workbench.project-brief.yesterday");
      if (minutes < 60 * 24 * 7) return uiText.text("workbench.project-brief.n-n-ago", { n: Math.round(minutes / (60 * 24)) });
      return new Intl.DateTimeFormat(dateTimeLocale(), { month: "short", day: "numeric" }).format(at);
    },
    /** “昨天 22:14” or “9月29日”. */
    when(iso: string): string {
      const at = new Date(iso);
      if (!Number.isFinite(at.getTime())) return "";
      const clock = new Intl.DateTimeFormat(dateTimeLocale(), { hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
      const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
      if (dayKey(at) === dayKey(now)) return uiText.text("workbench.project-brief.today-time", { time: clock });
      if (dayKey(at) === dayKey(yesterday)) return uiText.text("workbench.project-brief.yesterday-time", { time: clock });
      return new Intl.DateTimeFormat(dateTimeLocale(), { month: "long", day: "numeric" }).format(at);
    },
  };
}

export function createWorkbenchProjectBriefRenderer(primitives: ProjectBriefPrimitives) {
  const { escapeHtml } = primitives;

  /** A project's link into its own page: its Home, or one plugin's page and the item on it. */
  const hrefFor = (projectId: string, open: BriefEvent["open"]): string => {
    const base = `/projects/${encodeURIComponent(projectId)}/`;
    if (!open) return base;
    const params = new URLSearchParams({ openPlugin: open.surface });
    if (open.id) { params.set("openItem", open.id); params.set("openTitle", open.title); }
    return `${base}?${params.toString()}`;
  };

  const say = (text: string, more = "", aside = false) => `<p class="credits-say"${aside ? " data-aside" : ""}><span>${escapeHtml(text)}</span>${more}</p>`;
  const again = () => renderButton({ variant: "ghost", size: "sm", label: uiText.text("common.control.retry"), attrs: { "data-act": "retry-brief" } });

  function sentence({ line, personal, now }: ProjectBriefModel): string {
    switch (line.kind) {
      case "current": return line.detail ? uiText.text("workbench.project-brief.on-title-detail", { title: line.title, detail: line.detail }) : uiText.text("workbench.project-brief.on-title", { title: line.title });
      case "all-done": return uiText.text("workbench.project-brief.all-n-n-done", { n: line.total });
      case "next": return uiText.text("workbench.project-brief.next-title", { title: line.title });
      case "recent": return uiText.text("workbench.project-brief.recent-title", { title: line.title, when: createBriefTime(primitives, now).when(line.at) });
      case "description": return line.text;
      case "begin": return uiText.text(personal ? "workbench.project-brief.material-work-that-doesn-t-belong-any-project" : "workbench.project-brief.begin-here");
    }
  }

  function renderProjectBrief(model: ProjectBriefModel): string {
    const waits = model.waits.map(wait => `<a class="credits-wait" href="${escapeHtml(hrefFor(model.project_id, wait.open))}" data-act="enter-item"><i aria-hidden="true"></i><span class="mw-sr-only">${escapeHtml(runStateText("awaiting-review"))}</span><strong>${escapeHtml(wait.title)}</strong><small>${escapeHtml(wait.caption)}</small></a>`).join("");
    return say(sentence(model)) + (waits ? `<div class="credits-waits">${waits}</div>` : "") + (model.partial ? say(uiText.text("workbench.project-brief.part-not-read"), again(), true) : "");
  }

  /** Before the brief arrives: a quiet placeholder of the sentence's own height. It is not read out; the sentence is, once it comes. */
  const renderProjectBriefLoading = () => `<p class="credits-say" aria-busy="true"><span class="credits-reading">${renderSkeleton()}</span></p>`;

  /** The brief that could not be read says so in its own place, and offers the retry. The project still opens. */
  const renderProjectBriefError = () => say(uiText.text("workbench.project-arrival-http.can-t-read-project-summary-right-now"), again());

  return { renderProjectBrief, renderProjectBriefLoading, renderProjectBriefError };
}
