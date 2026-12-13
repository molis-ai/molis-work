import { ActionError, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction,
  type PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { bindPresentationOverviewHandler, actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import type { InboxActionPorts } from "./actions.js";
import { briefsOf, sameInboxEntry, type InboxContentPorts } from "./content-actions.js";
import { inboxOrigin } from "./projection.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { inboxPresentation } from "./ui.js";

const values = definePresentationValuesAction("inbox.presentation.values", ["inbox_entry"], "Inbox 事项显示字段", ["inbox:read"]);
const overview = definePresentationOverviewAction(inboxPresentation.overview.capability_id, "Inbox 首页概况", ["inbox:read"]);
export const inboxPresentationActions = [values, overview];

type ContentEntry = ReturnType<InboxContentPorts["entry"]>;
const REASON_KEYS = {
  artifact_out_failed: "inbox.presentation.artifact_out_failed",
  goal_decision: "inbox.presentation.goal_decision",
  manual: "inbox.presentation.manual",
  source_fault: "inbox.presentation.source_fault",
  source_rule: "inbox.presentation.source_rule",
} as const;

const isOpen = (entry: ContentEntry) => entry.status === "open" || entry.status === "in_progress";
const originUnavailable = (error: unknown) => {
  const kind = actionErrorKind(error);
  return kind === "forbidden" || kind === "not_found" || error instanceof ActionError && error.code === "actions.dependency_missing";
};
const noItem = (subject: ActionSubject, state: "forbidden" | "deleted"): PresentationValueItem => ({ subject, revision: "0", state });
const entryAt = (ports: InboxContentPorts, id: string): ContentEntry | undefined => {
  try { return ports.entry(id); }
  catch (error) {
    if (error instanceof ActionError && error.code === "inbox.entry_not_found") return undefined;
    throw error;
  }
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
  if (nonEmpty.length > 1) {
    const currentByKey = new Map(ports.entries().map(entry => [attentionEntryKey(entry), entry]));
    return nonEmpty.filter(result => {
      const current = currentByKey.get(attentionEntryKey(result.entry));
      return Boolean(current && isOpen(current) && sameInboxEntry(current, result.entry));
    });
  }
  return nonEmpty.filter(result => {
    const current = entryAt(ports, attentionEntryKey(result.entry));
    return Boolean(current && isOpen(current) && sameInboxEntry(current, result.entry));
  });
}

export function createInboxPresentationHandlers(ports: InboxContentPorts, recommendations?: InboxActionPorts["recommendations"]) {
  return [
    bindPresentationValuesHandler(values, async (input, caller) => {
      const subjects = input.subjects.filter(subject => subject.kind === "inbox_entry");
      let entries: ContentEntry[];
      if (subjects.length > 1) {
        const byKey = new Map(ports.entries().map(entry => [attentionEntryKey(entry), entry]));
        entries = subjects.flatMap(subject => { const entry = byKey.get(subject.id); return entry && isOpen(entry) ? [entry] : []; });
      } else {
        entries = subjects.flatMap(subject => { const entry = entryAt(ports, subject.id); return entry && isOpen(entry) ? [entry] : []; });
      }
      const readable = new Map((await visibleEntries(ports, caller, entries, input.fields.includes("judgment") ? recommendations : undefined))
        .map(result => [attentionEntryKey(result.entry), result]));
      return { items: subjects.map((subject): PresentationValueItem => {
        const found = readable.get(subject.id);
        if (!found) return noItem(subject, entries.some(entry => attentionEntryKey(entry) === subject.id) ? "forbidden" : "deleted");
        const { entry, title, origin, judgment } = found;
        return { subject, revision: String(entry.revision), state: "ok", values: { title, status: entry.status, updated_at: entry.updated_at,
          ...(origin ? { origin } : {}),
          ...(Object.hasOwn(REASON_KEYS, entry.reason) ? { summary: { key: REASON_KEYS[entry.reason as keyof typeof REASON_KEYS] } } : {}),
          ...(judgment ? { judgment: { label: { key: "inbox.presentation.judgment" } } } : {}) } };
      }) };
    }),
    bindPresentationOverviewHandler(overview, 50, async (_input, caller) => {
      const entries = ports.entries().filter(isOpen).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.entry_id.localeCompare(b.entry_id));
      const readable = (await visibleEntries(ports, caller, entries)).slice(0, 5);
      return { summary: { key: readable.length ? "inbox.presentation.summary" : "inbox.presentation.empty" },
        subjects: readable.map(({ entry }) => ({ kind: "inbox_entry", id: attentionEntryKey(entry) })), start: [] };
    }),
  ];
}
