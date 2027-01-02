import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { ConnectionServiceCategory } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { DEFAULT_CONNECTION_SERVICE_CATEGORY } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { bindPresentationOverviewHandler, bindSearchEntriesHandler, actionErrorKind, workflowStartPage, subjectContextPage, passageDraft } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, defineSubjectContextAction, defineSearchEntriesAction, defineWorkEventsAction, assertWorkEventWindow, searchRevisionOf, searchText, type SearchEntry, type ActionSubject, type ActionSubjectContext, ActionError, bindWorkflowContentHandlers, defineWorkflowContentActions, defineFragmentOffersAction, FRAGMENT_ANY_OBJECT, type ActionAvailability, type ActionCallContext, type FragmentActionOffer, type FragmentOffersInput,
  type ActionExecutionContext, type WorkflowPayload, type WorkflowReceiveInput, type WorkflowItemRef, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction, type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { attentionEntryKey, type PluginAttentionEntryRecord } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { format, t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_PLUGIN_ID, GOALS_PLUGIN_ID, INBOX_PLUGIN_ID } from "./identity.js";
import { inboxOrigin, inboxStatusLabel, isActiveInboxStatus, isInboxFeedItem, isInboxSourceFault, sortWaitingEntries } from "./projection.js";
import { entryOrUndefined, invalidateAfterCommit, type InboxActionPorts } from "./actions.js";
import { inboxPresentation } from "./ui.js";

const workflowActions = defineWorkflowContentActions({ id: "inbox", title: "Inbox", icon: "inbox", subject_kind: "inbox_entry",
  read_permissions: ["inbox:read", "feed:read"], write_permissions: ["inbox:write", "feed:write", "feed:read"], receive_scheduling: "concurrent" });
export const inboxContentActions = { ...workflowActions, receive: invalidateAfterCommit(workflowActions.receive) };

/**
 * 「放进收件箱」 for what the person has in hand (119-2): the same delivery a workflow makes through `receive`, as an entry of its own, since
 * what the platform delivers carries no words for a person. Leaving it in the list is not undone by dismissing it (Feed keeps the
 * item), so no undo is declared and none is offered.
 */
const INBOX_CAPTURE_INTAKE = "inbox";
const { workflow_content: _station, intake: _delivered, input_type: _input, output_type: _output, ...delivery } = workflowActions.receive.action;
export const inboxCaptureActions = {
  capture: invalidateAfterCommit({ ...workflowActions.receive, capability_id: "inbox.capture", action: { ...delivery, title: "添加到收件箱",
    description: "Keep a passage or a matter in Inbox to look at later, before deciding what to do with it. Use a to-do for something already known to need doing. Reuse request_id when retrying.",
    audiences: ["user", "agent", "mcp"], result_subject: { id: "subject.id" }, result_view: { summary: "Added to Inbox", summary_text: { owner: INBOX_PLUGIN_ID, key: "inbox.action-result.added" }, title_pointer: "/title" },
    intake: { intake_id: INBOX_CAPTURE_INTAKE, item_kind: "inbox_entry", title: "Inbox", verb: "添加到收件箱", verb_text: { key: "inbox.intake.capture.verb" }, material_field: "body",
      describe: "Material or a matter to look at later, before deciding what to do with it. Use other destinations for something already known to need doing, or for a passing idea.",
      examples: ["Keep this for next week's review", "Deal with this customer's feedback later"], prepare: { capability_id: "inbox.intake.offers" } } } }),
  /** The input of 「放进收件箱」 for a passage from anywhere; no choices of its own, so it is only the `prepare` of `capture`. */
  offers: defineFragmentOffersAction("inbox.intake.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以放进收件箱", ["inbox:read"], []),
};

export function prepareInboxIntakeOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const draft = passageDraft(input);
  return draft ? [{ offer_id: INBOX_CAPTURE_INTAKE, title: uiText.text("inbox.intake.capture.verb"), action: { capability_id: "inbox.capture" },
    input: { title: draft.title, body: draft.text, ...(draft.source ? { source: draft.source } : {}), request_id: input.request_id }, editable: ["title", "body"] }] : [];
}

export const inboxDirectoryListAction = defineDirectoryListAction("inbox.directory.list", ["inbox:read"]);
/** What an entry says comes from Feed for a message (its name and summary), so reading either names Feed's permission too: whoever goes without that is given neither. */
const ENTRY_READ = ["inbox:read", "feed:read"];
export const inboxSubjectAction = defineSubjectContextAction("inbox.subject.read", "inbox_entry", "Inbox item", ENTRY_READ);
/** System search: open entries by title, reason and source. The related material's body stays with its owner (Feed keeps it encrypted). */
const searchEntries = defineSearchEntriesAction("inbox.search.entries", [{ kind: "inbox_entry", title: "Inbox item", title_text: { key: "inbox.search.item-title" }, surface: INBOX_PLUGIN_ID, glyph: "inbox" }], "Inbox items", ENTRY_READ);
/** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
export const inboxSearchEntriesAction = { ...searchEntries, action: { ...searchEntries.action, search_source: { ...searchEntries.action.search_source!, refresh: { revalidate_on_visible: true } } } };
export const inboxWorkEventsAction = defineWorkEventsAction("inbox.events", ["inbox_entry"], "Inbox events", ["inbox:read", "feed:read"], ["attention-created"]);

const presentationValues = definePresentationValuesAction("inbox.presentation.values", ["inbox_entry"], "收件箱事项显示字段", ["inbox:read"]);
const presentationOverview = definePresentationOverviewAction(inboxPresentation.overview.capability_id, "收件箱首页概况", ["inbox:read"]);
export const inboxPresentationActions = [presentationValues, presentationOverview];

const REASON_KEYS = {
  artifact_out_failed: "inbox.presentation.artifact_out_failed",
  goal_decision: "inbox.presentation.goal_decision",
  manual: "inbox.presentation.manual",
  source_fault: "inbox.presentation.source_fault",
  source_rule: "inbox.presentation.source_rule",
} as const;

type ContentEntry = Omit<AttentionEntryRecord, "project_id"> & Pick<PluginAttentionEntryRecord, "asks">;

/** What Feed shows an item an entry points at (`feed.briefs.read`): its name and where it came from, never its text. */
export interface InboxItemBrief { item_id: string; title: string; source_label: string | null; source_kind: string | null; category: ConnectionServiceCategory; summary: string; disposition: string }
export interface InboxSourceBrief { source_id: string; name: string; category: ConnectionServiceCategory }
export interface InboxBriefs { items: ReadonlyMap<string, InboxItemBrief>; sources: ReadonlyMap<string, InboxSourceBrief> }

/** The items and sources the open entries point at, asked of Feed once for all of them. */
export async function briefsOf(ports: InboxContentPorts, caller: ActionCallContext, entries: readonly ContentEntry[]): Promise<InboxBriefs> {
  const item_ids = [...new Set(entries.filter(isInboxFeedItem).map(entry => entry.subject_id))];
  const source_ids = [...new Set(entries.filter(isInboxSourceFault).map(entry => entry.subject_id))];
  return ports.briefs(caller, { item_ids, source_ids });
}
const openEntries = (ports: InboxContentPorts) => ports.entries({ active: true }).filter(entry => isActiveInboxStatus(entry.status));

export interface InboxContentPorts {
  /** Every entry of the Inbox; with `active`, those already handled may be left out. */
  entries(only?: { active: boolean }): readonly ContentEntry[];
  entry(id: string): ContentEntry;
  /** Feed's names for the items and sources asked about; one that Feed no longer has is left out. */
  briefs(caller: ActionCallContext, ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs>;
  readSubject?(subject: ActionSubject, caller: ActionCallContext, owner?: string): Promise<ActionSubjectContext>;
  readFeed(id: string, caller: ActionCallContext): Promise<WorkflowPayload>;
  receiveFeed(input: WorkflowReceiveInput, caller: ActionCallContext): Promise<WorkflowItemRef>;
  /** Whether Feed is there to hold what is put in: without it 「放进收件箱」 is not offered, instead of failing once it is chosen. */
  receiveAvailability(): ActionAvailability;
  /** The item's entry, open and judged: Feed adds it, or reopens the one that was done or dismissed (`feed.items.admit`); who added it is Feed's reading of the caller. */
  admit(itemId: string, caller: ActionExecutionContext): Promise<{ owner_plugin_uuid: string; entry_id: string }>;
}
export const sameInboxEntry = (current: ContentEntry, previous: ContentEntry) => current.revision === previous.revision
  && current.owner_plugin_uuid === previous.owner_plugin_uuid && current.subject_type === previous.subject_type
  && current.subject_id === previous.subject_id && current.status === previous.status;

function createInboxHomeEventsHandler(ports: InboxContentPorts) {
  return bindActionHandler(inboxWorkEventsAction, async (window, caller) => {
    assertWorkEventWindow(window);
    const entries = openEntries(ports);
    const { items, sources } = await briefsOf(ports, caller, entries);
    const events = await Promise.all(entries.map(async (entry): Promise<WorkEvent | null> => {
      let related;
      try { related = await ports.readSubject?.(inboxOrigin(entry), caller, entry.owner_plugin_uuid); } catch { /* Retain the entry when its owner is unavailable. */ }
      // What the related object is attached to, by each owner's own title (any plugin's object, a Goal among them).
      const attached = related?.attached_to ?? [];
      let goalLabel = attached.length ? format.list.text(attached.map(subject => subject.id)) : uiText.text("inbox.work-event.attached-home");
      if (attached.length && ports.readSubject) {
        const titles = await Promise.all(attached.map(async subject => {
          try { return (await ports.readSubject!(subject, caller)).title; } catch { return subject.id; }
        }));
        goalLabel = format.list.text(titles);
      }
      const key = attentionEntryKey(entry), current = ports.entry(key);
      if (current.revision !== entry.revision || !isActiveInboxStatus(current.status)) return null;
      const sourceFault = isInboxSourceFault(entry), feed = isInboxFeedItem(entry);
      const goal = entry.owner_plugin_uuid === GOALS_PLUGIN_ID && entry.subject_type === "goal_decision";
      const item = feed ? items.get(entry.subject_id) : undefined, source = sourceFault ? sources.get(entry.subject_id) : undefined;
      const title = source ? uiText.text("inbox.ui.source-source-needs-attention", { source: source.name })
        : related?.title || item?.title || uiText.text("inbox.work-event.untitled");
      const sourceLabel = feed
        ? item?.source_label || uiText.text("inbox.work-event.source")
        : sourceFault
          ? source?.name || uiText.text("inbox.work-event.source")
          : goal
            ? uiText.text("inbox.work-event.source")
            : related?.open?.surface || "Molis Work";
      const target = source ? { kind: "group" as const, surface: FEED_PLUGIN_ID, id: source.source_id, title: source.name, label: uiText.text("inbox.work-event.view-source") }
        : related?.open ? { kind: "item" as const, surface: related.open.surface, id: related.open.id, title: related.title, label: uiText.text("inbox.work-event.open-item") }
        : { kind: "item" as const, surface: INBOX_PLUGIN_ID, id: key, title, label: uiText.text("inbox.work-event.view-item") };
      return { event_kind: "attention-created", event_id: "inbox:" + key, subject: { kind: "inbox_entry", id: key }, occurred_at: entry.created_at, placement: "active",
        category: (sourceFault ? source?.category : item?.category) ?? DEFAULT_CONNECTION_SERVICE_CATEGORY,
        title, summary: sourceFault ? uiText.text("inbox.work-event.source-needs-attention") : entry.asks === "needs_decision" ? uiText.text("inbox.work-event.waiting-decision") : item?.summary || sourceLabel,
        content: sourceFault && typeof entry.detail?.user_action === "string" ? entry.detail.user_action
          : related?.content || uiText.text("inbox.work-event.original-unavailable"),
        facts: [[uiText.text("inbox.work-event.fact-from"), sourceLabel], [uiText.text("inbox.work-event.fact-state"), inboxStatusLabel(entry.status, uiText.text)],
          [uiText.text("inbox.work-event.fact-attached"), goalLabel]],
        // What its owner says it asks: a decision or an acceptance has stopped for the person, and so has what failed; a message put here to look at has not.
        ...(entry.asks ? { state: entry.asks === "failed" ? "failed" as const : "answer" as const } : {}), needs_attention: true, open: target };
    }));
    return { source: { surface: INBOX_PLUGIN_ID, title: uiText.text("inbox.directory.name"), icon: "inbox" }, events: events.filter((event): event is WorkEvent => event !== null) };
  });
}

export function createInboxContentHandlers(ports: InboxContentPorts) {
  const receive = async (input: WorkflowReceiveInput, caller: ActionExecutionContext): Promise<WorkflowItemRef> => {
    // A Feed item handed on is taken as itself; other content becomes a Feed item first, so an entry always stands for one.
    const itemId = input.source_ref?.kind === "feed_item" ? input.source_ref.id : (await ports.receiveFeed(input, caller)).subject.id;
    const entry = await ports.admit(itemId, caller);
    return { subject: { kind: "inbox_entry", id: attentionEntryKey(entry) }, title: input.title };
  };
  return [createInboxHomeEventsHandler(ports), bindActionHandler(inboxCaptureActions.capture, receive, { availability: () => ports.receiveAvailability() }),
    bindActionHandler(inboxCaptureActions.offers, input => ({ offers: prepareInboxIntakeOffers(input) })), ...bindWorkflowContentHandlers(inboxContentActions, {
    list: async (request, caller) => {
      const entries = openEntries(ports), { items, sources } = await briefsOf(ports, caller, entries);
      return workflowStartPage(entries.flatMap(entry => {
        if (isInboxFeedItem(entry)) {
          const item = items.get(entry.subject_id);
          return item ? [{ item_id: attentionEntryKey(entry), title: item.title, caption: item.source_label || (tryUiText("inbox.ui.other-source") ?? "Other source"), at: entry.updated_at }] : [];
        }
        if (isInboxSourceFault(entry)) {
          const source = sources.get(entry.subject_id);
          return source ? [{ item_id: attentionEntryKey(entry), title: uiText.text("inbox.ui.source-source-needs-attention", { source: source.name }), caption: uiText.text("inbox.projection.source-needs-manual-recovery"), at: entry.updated_at }] : [];
        }
        return [];
      }), request, 100, caller);
    },
    read: async ({ item_id }, caller) => {
      const entry = ports.entry(item_id);
      if (isInboxFeedItem(entry)) return ports.readFeed(entry.subject_id, caller);
      if (isInboxSourceFault(entry)) {
        const source = (await briefsOf(ports, caller, [entry])).sources.get(entry.subject_id);
        if (!source) throw new ActionError("actions.missing", "Inbox entry source not found", { text_key: "inbox.ui.original-source-unavailable" });
        const detail = typeof entry.detail?.message === "string" ? entry.detail.message : "";
        return { title: uiText.text("inbox.ui.source-source-needs-attention", { source: source.name }), body: detail || uiText.text("inbox.ui.source-recovery", { source: source.name }), source: source.name };
      }
      throw new ActionError("actions.input_invalid", "Inbox entry has no body to hand off", { text_key: "inbox.error.no-handoff-content" });
    },
    receive,
  }), bindSearchEntriesHandler(inboxSearchEntriesAction, async caller => {
    const entries = openEntries(ports), { items, sources } = await briefsOf(ports, caller, entries);
    return entries.map((entry): SearchEntry => {
      const item = isInboxFeedItem(entry) ? items.get(entry.subject_id) : undefined;
      const source = isInboxSourceFault(entry) ? sources.get(entry.subject_id) : undefined;
      const title = item?.title ?? (source ? uiText.text("inbox.ui.source-source-needs-attention", { source: source.name }) : typeof entry.detail?.title === "string" ? entry.detail.title : (tryUiText("inbox.search.item-title") ?? "Inbox item"));
      const reasonLabel = Object.hasOwn(REASON_KEYS, entry.reason) ? (tryUiText(REASON_KEYS[entry.reason as keyof typeof REASON_KEYS]) ?? entry.reason) : entry.reason;
      const summary = searchText([reasonLabel, item?.source_label, item?.summary, typeof entry.detail?.message === "string" ? entry.detail.message : ""].filter(Boolean).join(" · "), 600);
      const key = attentionEntryKey(entry);
      return { subject: { kind: "inbox_entry", id: key }, revision: searchRevisionOf([String(entry.revision), entry.status, title, summary]), title, summary,
        updated_at: entry.updated_at, content: "summary", open: { surface: INBOX_PLUGIN_ID, id: key } };
    });
  }), bindActionHandler(inboxSubjectAction, async (input, caller) => {
    const entry = ports.entry(input.subject_id);
    if (!isActiveInboxStatus(entry.status)) throw new ActionError("actions.subject_unavailable", "Inbox entry was already handled", { kind: "conflict", text_key: "inbox.error.entry-handled" });
    if (!ports.readSubject) throw new ActionError("actions.service_unavailable", "Inbox subject reader is unavailable", { text_key: "common.error.unavailable" });
    const related = await ports.readSubject(inboxOrigin(entry), caller, entry.owner_plugin_uuid);
    const key = attentionEntryKey(entry), current = ports.entry(key);
    if (!sameInboxEntry(current, entry)) throw new ActionError("actions.subject_changed", "Inbox entry changed during the subject read", { text_key: "inbox.error.entry-changed" });
    return subjectContextPage({ subject: { kind: "inbox_entry", id: key }, revision: `${entry.revision}:${related.revision}`,
      title: related.title, content: related.content, truncated: related.truncated, open: { surface: INBOX_PLUGIN_ID, id: key }, ...(related.attached_to ? { attached_to: related.attached_to } : {}) }, input, caller);
  })];
}

const originUnavailable = (error: unknown) => {
  const kind = actionErrorKind(error);
  return kind === "forbidden" || kind === "not_found" || error instanceof ActionError && error.code === "actions.dependency_missing";
};
const lookupEntries = (ports: InboxContentPorts, keys: readonly string[]) => {
  if (keys.length > 1) {
    const byKey = new Map(ports.entries().map(entry => [attentionEntryKey(entry), entry]));
    return (key: string) => byKey.get(key);
  }
  return (key: string) => entryOrUndefined(() => ports.entry(key));
};

async function visibleEntries(ports: InboxContentPorts, caller: ActionCallContext, entries: readonly ContentEntry[],
  recommendations?: InboxActionPorts["recommendations"]) {
  const [briefs, suggested] = await Promise.all([
    briefsOf(ports, caller, entries).catch(error => {
      if (!originUnavailable(error)) throw error;
      return { items: new Map(), sources: new Map() } satisfies Awaited<ReturnType<typeof briefsOf>>;
    }),
    recommendations?.(caller, new Set(entries.map(attentionEntryKey))).catch(error => {
      if (!originUnavailable(error)) throw error;
      return { judgments: [] };
    }),
  ]);
  const results = await Promise.all(entries.map(async entry => {
    const origin = inboxOrigin(entry);
    const feed = entry.owner_plugin_uuid === FEED_PLUGIN_ID;
    const item = feed && origin.kind === "feed_item" ? briefs.items.get(origin.id) : undefined;
    const source = feed && origin.kind === "source" ? briefs.sources.get(origin.id) : undefined;
    const related = !feed ? await ports.readSubject?.(origin, caller, entry.owner_plugin_uuid).catch(error => {
      if (originUnavailable(error)) return undefined;
      throw error;
    }) : undefined;
    if (!item && !source && !related || item?.disposition === "archived") return undefined;
    const judgment = suggested?.judgments.some(record => record.subject.id === attentionEntryKey(entry) && record.outcome === "ok" && (record.recommended_actions?.length || record.suggested_behavior_ids.length) > 0);
    return { entry, title: item?.title ?? source?.name ?? related?.title, origin: item?.source_label ?? source?.name, judgment };
  }));
  await caller.validate_permissions?.(["inbox:read"]);
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  const nonEmpty = results.filter((result): result is NonNullable<typeof result> => result !== undefined);
  const currentOf = lookupEntries(ports, nonEmpty.map(result => attentionEntryKey(result.entry)));
  return nonEmpty.filter(result => {
    const current = currentOf(attentionEntryKey(result.entry));
    return Boolean(current && isActiveInboxStatus(current.status) && sameInboxEntry(current, result.entry));
  });
}

export function createInboxPresentationHandlers(ports: InboxContentPorts, recommendations?: InboxActionPorts["recommendations"]) {
  return [
    bindPresentationValuesHandler(presentationValues, async (input, caller) => {
      const subjects = input.subjects.filter(subject => subject.kind === "inbox_entry");
      const currentOf = lookupEntries(ports, subjects.map(subject => subject.id));
      const entries = subjects.flatMap(subject => { const entry = currentOf(subject.id); return entry && isActiveInboxStatus(entry.status) ? [entry] : []; });
      const readable = new Map((await visibleEntries(ports, caller, entries, input.fields.includes("judgment") ? recommendations : undefined))
        .map(result => [attentionEntryKey(result.entry), result]));
      return { items: subjects.map((subject): PresentationValueItem => {
        const found = readable.get(subject.id);
        if (!found) return { subject, revision: "0", state: entries.some(entry => attentionEntryKey(entry) === subject.id) ? "forbidden" : "deleted" };
        const { entry, title, origin, judgment } = found;
        return { subject, revision: String(entry.revision), state: "ok", values: { title, status: entry.status, updated_at: entry.updated_at,
          ...(origin ? { origin } : {}),
          ...(Object.hasOwn(REASON_KEYS, entry.reason) ? { summary: { key: REASON_KEYS[entry.reason as keyof typeof REASON_KEYS] } } : {}),
          ...(judgment ? { judgment: { label: { key: "inbox.presentation.judgment" } } } : {}) } };
      }) };
    }),
    bindPresentationOverviewHandler(presentationOverview, 50, async (_input, caller) => {
      const entries = sortWaitingEntries(openEntries(ports));
      const readable = await visibleEntries(ports, caller, entries);
      return { summary: { key: readable.length ? "inbox.presentation.summary" : "inbox.presentation.empty" },
        subjects: readable.map(({ entry }) => ({ kind: "inbox_entry", id: attentionEntryKey(entry) })), start: [] };
    }),
  ];
}
