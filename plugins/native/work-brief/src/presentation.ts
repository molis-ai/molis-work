import { t, textArgs, uiTextOrFallback } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindTitleDirectoryHandler, bindPresentationOverviewHandler, collectPagesSync, pageCaller, pageCursor, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, defineSearchEntriesAction, defineSubjectContextAction, searchText,
  type ActionHandlerBinding, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationDeclaration, type PresentationLede, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { briefReader, type BriefPorts } from "./briefs.js";
import { BRIEF_KIND, WORK_BRIEF_PLUGIN_ID, briefSubjectKey, type BriefRecord, type BriefVersion } from "./model.js";
import { KIND_NAME } from "./rhythm.js";
import { WORK_BRIEF_READ, workBriefActions, workBriefErrors } from "./store.js";

const values = definePresentationValuesAction("work-brief.presentation.values", [BRIEF_KIND], "简报显示字段", [...WORK_BRIEF_READ]);
const overview = definePresentationOverviewAction("work-brief.presentation.overview", "简报首页概况", [...WORK_BRIEF_READ]);
const subjectReader = defineSubjectContextAction("work-brief.subject.read", BRIEF_KIND, "brief", [...WORK_BRIEF_READ]);
const searchKinds = [{ kind: BRIEF_KIND, title: "Brief", title_text: { key: "work-brief.artifacts.type-title" }, surface: WORK_BRIEF_PLUGIN_ID, watchable: true } as const];
const listed = defineSearchEntriesAction("work-brief.search.entries", searchKinds, "briefs", [...WORK_BRIEF_READ]);
// The source announces its own changes (an empty policy), so the index trusts a listed revision until it is invalidated.
const entries = { ...listed, action: { ...listed.action, search_source: { kinds: searchKinds, refresh: {} } } };
export const WORK_BRIEF_SEARCH_ENTRIES = entries.capability_id;
const subject = { ...subjectReader, action: { ...subjectReader.action, scheduling: "concurrent" as const, execution: { cost: "none" as const } } };
export const workBriefPresentationActions = [values, overview, entries, subject];

/** How a brief shows as a chip, row or card elsewhere: its title, whether something in it waits for the person, when it was last made. */
export const workBriefPresentation = {
  objects: [{
    kind: BRIEF_KIND,
    fields: [{ key: "title", role: "title" }, { key: "state", role: "status" }, { key: "waiting", role: "summary" }, { key: "updated_at", role: "updated_at" }],
    status: { field: "state", map: { waiting: { ring: "answer", attention: "needs_decision" }, settled: { ring: "done" }, empty: { ring: "idle" } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "state", "waiting", "updated_at"] }, card: { fields: ["title", "state", "waiting", "updated_at"] },
      peek: { fields: ["title", "state", "waiting", "updated_at"] } },
    text: { lines: ["title", "state", "waiting", "updated_at"] },
  }],
  overview: { capability_id: overview.capability_id },
} as const satisfies PresentationDeclaration;

const count = (name: string, number: number) => [{ name, kind: "number" as const, number }];
const waitingIn = (version: BriefVersion | null) => version?.attention.length ?? 0;
/** A project's own brief has no title of its own: it shows under the plugin's words for it, in the reader's language. */
const titleOf = (brief: BriefRecord) => brief.title || { key: "work-brief.presentation.home-title" };

/** The words a reader gets: the sentences as stored, their readable bases by title. Stored values, never translated sentences. */
function contentOf(version: BriefVersion | null): string {
  if (!version) return "";
  return [...version.claims.map(claim => {
    const titles = claim.cites.filter(cite => cite.title).map(cite => cite.title);
    return `- ${claim.text}${titles.length ? ` [${titles.join("; ")}]` : ""}`;
  }),
    ...version.attention.map(item => `! ${item.why} (${item.subject.kind}:${item.subject.id})`), ...version.next.map(option => `> ${option.text}: ${option.why}`)].join("\n");
}

/**
 * The project's own brief as the head of the first page (`overview.lede`): its sentences as stored, the sources each stands on, and
 * one mark each: a source it stands on could not be read (`gap`), something it cites waits for the person (`yours`), or it differs
 * from the version before (`changed`). Under it the newest scheduled issue is one line. Before anything is written, one line that says so and
 * the words of the button to this page.
 */
function ledeOf(home: BriefRecord | null, version: BriefVersion | null, before: BriefVersion | null, latest: PresentationLede["latest"]): PresentationLede {
  // With an issue to read there is something here already, so nothing asks for a first one.
  if (!home || !version?.claims.length) return latest ? { label: { key: "work-brief.presentation.home-title" }, sentences: [], latest } : { label: { key: "work-brief.presentation.home-title" }, sentences: [],
    invite: { text: { key: "work-brief.presentation.invite" }, action: { key: "work-brief.presentation.invite-action" } } };
  const unread = new Set(version.sources.filter(row => row.read !== "ok" && row.read !== "none").map(row => row.plugin_id));
  const waiting = new Set(version.attention.map(item => briefSubjectKey(item.subject)));
  const was = before && new Map(before.claims.map(claim => [claim.claim_id, claim.text]));
  const changed = (id: string, text: string) => Boolean(was && was.get(id) !== text);
  const changedCount = version.claims.filter(claim => changed(claim.claim_id, claim.text)).length;
  return { label: changedCount ? { key: "work-brief.presentation.lede-label-changed", args: [...count("version", version.version), ...count("count", changedCount)] }
      : { key: "work-brief.presentation.lede-label", args: count("version", version.version) },
    subject: { kind: BRIEF_KIND, id: home.brief_id }, as_of: version.as_of, ...(latest ? { latest } : {}),
    sentences: version.claims.map(claim => {
      const sources = [...new Set(claim.cites.map(cite => cite.owner_plugin_id).filter(Boolean))];
      const mark = claim.cites.some(cite => cite.gap === "gone" || cite.gap === "unreadable" || unread.has(cite.owner_plugin_id)) ? "gap" as const
        : claim.cites.some(cite => waiting.has(briefSubjectKey(cite.subject))) ? "yours" as const : changed(claim.claim_id, claim.text) ? "changed" as const : undefined;
      return { text: claim.text, ...(sources.length ? { sources } : {}), ...(mark ? { mark } : {}) };
    }) };
}

/** The newest issue: which one it is, when it was written and its first sentence, or that nothing had changed. */
function latestOf(brief: BriefRecord | undefined, version: BriefVersion | null): PresentationLede["latest"] {
  if (!brief?.issue) return undefined;
  const name = KIND_NAME[brief.issue.kind], text = version?.claims[0]?.text;
  return { label: text ? { key: name } : { key: "work-brief.presentation.latest-quiet", args: textArgs({ name: t.text(name) }) }, at: brief.created_at, ...(text ? { text } : {}), subject: { kind: BRIEF_KIND, id: brief.brief_id } };
}

export function createPresentationHandlers(ports: Pick<BriefPorts, "read" | "directory">): ActionHandlerBinding[] {
  const { read } = ports;
  const open = (brief: BriefRecord) => ({ surface: WORK_BRIEF_PLUGIN_ID, id: brief.brief_id });
  return [
    bindPresentationValuesHandler(values, input => read(store => ({ items: input.subjects.map((item: ActionSubject): PresentationValueItem => {
      const brief = item.kind === BRIEF_KIND ? store.find(item.id) : null;
      if (!brief) return { subject: item, revision: "0", state: "deleted" };
      const waiting = waitingIn(store.version(brief));
      return { subject: item, revision: String(brief.revision), state: "ok", values: { title: titleOf(brief), state: !brief.current_version ? "empty" : waiting ? "waiting" : "settled",
        waiting: waiting ? { key: "work-brief.presentation.waiting", args: count("count", waiting) } : { key: "work-brief.presentation.nothing-waiting" }, updated_at: brief.updated_at } };
    }) }))),
    bindPresentationOverviewHandler(overview, 50, () => read(store => {
      const { count: total, waiting, topics } = store.overviewSummary();
      const home = store.home(), version = home && store.version(home);
      const before = home && version?.base_version ? store.version(home, version.base_version) : null;
      // The project's own brief and the newest issue are the head of the page, so neither is also listed among the page's objects.
      const [newest] = store.latestIssues();
      return { lede: ledeOf(home, version, before, latestOf(newest, newest ? store.version(newest) : null)), summary: !total ? newest ? { key: "work-brief.presentation.summary-latest", args: textArgs({ title: newest.title }) } : { key: "work-brief.presentation.empty" } : waiting ? { key: "work-brief.presentation.summary-waiting", args: count("count", waiting) }
        : { key: "work-brief.presentation.summary", args: count("count", total) },
        subjects: topics.map(id => ({ kind: BRIEF_KIND, id })), start: [] };
    })),
    bindTitleDirectoryHandler(workBriefActions.directoryList, () => read(store => {
      const briefs = collectPagesSync(cursor => store.list({ cursor }));
      // The list pins the home brief. Only that row needs moving to restore date order.
      const home = briefs[0];
      if (home?.scope === "home") {
        briefs.shift();
        const next = briefs.findIndex(brief => brief.updated_at <= home.updated_at);
        briefs.splice(next < 0 ? briefs.length : next, 0, home);
      }
      // One line for each rhythm, its newest issue: one a day would fill the list.
      return [{ rows: [...store.latestIssues(), ...briefs].map(brief => ({
        id: brief.brief_id, title: brief.title || t.text("work-brief.presentation.home-title"), kind: BRIEF_KIND,
        ...(waitingIn(store.version(brief)) ? { state: "waiting" as const } : {}),
      })) }];
    }), { states: ["waiting"] }),
    // Keyset over the library by id; the caller sees only the SDK's sealed position.
    bindActionHandler(entries, (input, caller) => read(store => {
      const cursor = pageCursor(["text"], pageCaller(caller), ["work-brief.search.entries"]);
      const page = store.searchable({ cursor: cursor.decode(input.cursor)?.[0] ?? null, page_size: input.limit });
      return { entries: page.items.map(brief => ({ subject: { kind: BRIEF_KIND, id: brief.brief_id }, revision: String(brief.revision), title: brief.title || uiTextOrFallback("Work Brief", () => t.text("work-brief.presentation.home-title")),
        summary: searchText(store.version(brief)?.claims.map(claim => claim.text).join(" ") ?? "", 400), updated_at: brief.updated_at, content: "context" as const, open: open(brief) })),
        next_cursor: page.next_cursor === null ? null : cursor.encode(page.next_cursor), collection_revision: store.searchRevision() };
    })),
    bindActionHandler(subject, async (input, caller) => {
      const stored = read(store => {
        const brief = store.find(input.subject_id);
        if (!brief) throw workBriefErrors.not_found("Brief not found", { key: "work-brief.error.not-found" }, { brief_id: input.subject_id });
        return { brief, version: store.version(brief) };
      });
      const visible = stored.version ? (await briefReader(ports.directory(), stored.version))(stored.version) : null;
      return subjectContextPage({ subject: { kind: BRIEF_KIND, id: stored.brief.brief_id }, revision: String(stored.brief.revision),
        title: stored.brief.title || uiTextOrFallback("Work Brief", () => t.text("work-brief.presentation.home-title")), content: contentOf(visible), open: open(stored.brief) }, input, caller);
    }),
  ];
}
