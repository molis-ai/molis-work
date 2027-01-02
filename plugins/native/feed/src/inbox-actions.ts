import { DEFAULT_CONNECTION_SERVICE_CATEGORY, type ConnectionServiceCategory } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { objectSchema as closed, createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, retainActionAuthority, ActionError, type ActionAudience, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FeedApplication } from "./application.js";
import { admitToInbox, isIgnored } from "./application-support.js";
import type { FeedItemRecord, FeedSourceRecord } from "./projection.js";
import { feedItemBody, feedItemWhole, type FeedHydrate } from "./helpers.js";

/**
 * What the Inbox plugin asks of Feed (FI-6, specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §1.2.6): Feed's own facts
 * — whether an item may enter the Inbox, the readable material of an item, the names an entry is shown under, and admitting an item —
 * behind public actions, so the Inbox needs no Feed code and no Feed table. Inbox declares them in its Manifest and calls them through
 * `services.actions`; the platform adds nothing for them.
 */
const id = { type: "string", minLength: 1, maxLength: 200 } as const;
// R8 single-batch lookup RPC parameter bound for Inbox brief hydration (matches security-invariants-plugin-projects.test.ts).
const ids = { type: "array", items: id, maxItems: 200 } as const;
/** Reads reach whoever Inbox's own actions reach (a plugin calling reaches an agent action); the admitting command is the person's own add-to-Inbox and the workflow's hand-in, as delegated: a plugin run for the person reaches only what the person's own catalog lists, so a workflow-only audience would never be reachable from Inbox. */
const READERS: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];

export interface FeedAdmission { item_id: string; admissible: boolean; reason: "ignored" | null }
export interface FeedMaterial { item_id: string; revision: number; title: string; body: string; url: string | null; source_label: string | null;
  /** When the source says it was published (for an Atom entry that gives only an update time, that one). Null when no such date was kept, as
   * for what an account brings: the item's own times may be when it was fetched or last changed, so they are never given as this. */
  published_at: string | null; provenance: unknown[] }
/** What a judgment of an Inbox entry reads of its item: the text the person would read, with the retained materials' own text. */
export interface FeedContent { item_id: string; revision: number; title: string; summary: string | null; body: string | null; body_omitted: boolean; materials: Array<{ content: string | null; preview: string | null }> }
export interface FeedBriefs {
  items: Array<{ item_id: string; title: string; source_label: string | null; source_kind: string | null; category: ConnectionServiceCategory; summary: string; disposition: string }>;
  sources: Array<{ source_id: string; name: string; category: ConnectionServiceCategory }>;
}
export interface FeedAdmitted { owner_plugin_uuid: string; entry_id: string; status: string; revision: number; created: boolean }

const read = <O>() => <const S extends ActionSchema>(capability_id: string, title: string, description: string, input: S, output: ActionSchema, subjects: string[] = ["feed_item"]) => {
  return createActionDefinition<InferActionInput<S>, O>(capability_id, "query", { title, description,
    audiences: [...READERS], permissions: ["feed:read"], subject_kinds: subjects, input_schema: input, output_schema: output,
    ...((input.properties as Readonly<Record<string, unknown>> | undefined)?.item_id ? { input_subject: { id: "item_id" } } : {}) });
};

const command = <O>() => <const S extends ActionSchema>(capability_id: string, title: string, description: string, input: S, output: ActionSchema) => {
  return createActionDefinition<InferActionInput<S>, O>(capability_id, "local_write", { title, description, scheduling: "concurrent",
    invalidates: ["self", "search", "home", "mainline"],
    audiences: ["user", "workflow"], permissions: ["feed:read", "feed:write", "inbox:write"], subject_kinds: ["feed_item"], input_subject: { id: "item_id" }, input_schema: input, output_schema: output });
};

export const feedInboxActions = {
  admission: read<FeedAdmission>()("feed.items.admission", "Check Inbox eligibility",
    "Check whether the item may enter or re-enter Inbox. An ignored item must first be restored.",
    closed({ item_id: id }, ["item_id"]),
    closed({ item_id: { type: "string" }, admissible: { type: "boolean" }, reason: { type: ["string", "null"] } }, ["item_id", "admissible", "reason"])),
  material: read<FeedMaterial>()("feed.items.material", "Read item material",
    "Read the current original text of an item that has a body and has not been ignored, with the publication date kept from its source (the update time where a feed gives only that; null when none is kept, as for mail and other account items, which does not mean that the source gave none). The source must be valid and remain unchanged throughout the check.",
    closed({ item_id: id }, ["item_id"]),
    closed({ item_id: { type: "string" }, revision: { type: "integer" }, title: { type: "string" }, body: { type: "string" }, url: { type: ["string", "null"] },
      source_label: { type: ["string", "null"] }, published_at: { type: ["string", "null"] }, provenance: { type: "array" } }, ["item_id", "revision", "title", "body", "url", "source_label", "published_at", "provenance"])),
  content: read<FeedContent>()("feed.items.content", "Read item content",
    "Read the title, summary, body and retained material for Inbox to decide the next step. A body is optional and source availability is not checked. `body_omitted` says that the text was too large to read, so the summary is not all of it.",
    closed({ item_id: id }, ["item_id"]),
    closed({ item_id: { type: "string" }, revision: { type: "integer" }, title: { type: "string" }, summary: { type: ["string", "null"] }, body: { type: ["string", "null"] }, body_omitted: { type: "boolean" },
      materials: { type: "array", items: { type: "object", properties: { content: { type: ["string", "null"] }, preview: { type: ["string", "null"] } }, required: ["content", "preview"] } } },
      ["item_id", "revision", "title", "summary", "body", "body_omitted", "materials"])),
  briefs: read<FeedBriefs>()("feed.briefs.read", "Read item and source briefs",
    "Read the titles, source names and summaries of items and the names of sources by ID to label Inbox entries. Omit missing IDs and item bodies.",
    closed({ item_ids: ids, source_ids: ids }, []),
    closed({ items: { type: "array" }, sources: { type: "array" } }, ["items", "sources"]), ["feed_item", "source"]),
  admit: command<FeedAdmitted>()("feed.items.admit", "Admit item to Inbox",
    "Add a Feed item to Inbox, reopening it if already handled. Apply the current Inbox rule to decide the next step. Use this when Inbox hands off material for a workflow.",
    closed({ item_id: id }, ["item_id"]),
    closed({ owner_plugin_uuid: { type: "string" }, entry_id: { type: "string" }, status: { type: "string" }, revision: { type: "integer" }, created: { type: "boolean" } }, ["owner_plugin_uuid", "entry_id", "status", "revision", "created"])),
} as const;
export const FEED_INBOX_ACTIONS: readonly ActionDefinition[] = Object.values(feedInboxActions);

export interface FeedInboxActionPorts {
  /** The bodies of retained materials, decrypted. */
  hydrate: FeedHydrate;
  /** Whether the source's connection can still be used, as its owner checks it. */
  authorize(source: FeedSourceRecord): Promise<{ authorized: true } | { authorized: false; reason: string; text_key: string }>;
  /** Optional batched SQL reader for `feed.briefs.read` (avoids per-item material & ledger IPCs). */
  briefs?(ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<FeedBriefs> | FeedBriefs;
  /** Optional direct content reader for `feed.items.content` (skips unused goal-link ledger lookup). */
  readContentItem?(itemId: string): FeedItemRecord;
}

const notFound = (error: unknown): boolean => error instanceof ActionError && (error.code === "feed.item_not_found" || error.code === "feed.source_not_found");
const found = <T>(read: () => T): T[] => {
  try { return [read()]; } catch (error) { if (notFound(error)) return []; throw error; }
};
const sourceState = (source: FeedSourceRecord): string => JSON.stringify([source.config, source.status, source.enabled, source.credential_ref]);

export function createFeedInboxHandlers(feed: FeedApplication, board: string, ports: FeedInboxActionPorts): ActionHandlerBinding[] {
  return [
    bindActionHandler(feedInboxActions.admission, ({ item_id }) => {
      const item = feed.getFeedItem(board, item_id);
      const admissible = !isIgnored(item);
      return { item_id: item.item_id, admissible, reason: admissible ? null : "ignored" };
    }),
    bindActionHandler(feedInboxActions.material, async ({ item_id }, caller) => {
      caller.signal?.throwIfAborted();
      const original = feed.getFeedItem(board, item_id);
      // The source is answered for before the item: whoever rechecks a source before keeping a paid result (C-09) learns that it is gone
      // or no longer allowed even when the item was ignored meanwhile. Only then is an ignored item, or one with no body, not available.
      const sourceId = original.source_id;
      if (!sourceId) throw new ActionError("actions.source_unavailable", "Original material has no source", { text_key: "feed.error.source-not-found" });
      const source = feed.sources.get(board, sourceId);
      const authorization = await ports.authorize(source);
      if (!authorization.authorized) throw new ActionError("actions.source_unavailable", authorization.reason, { text_key: authorization.text_key });
      // The source changed while it was checked (paused, disconnected, reconfigured): what it allowed may no longer hold, so read again. The
      // item itself being edited meanwhile is no reason to refuse: the material returned is the item as it is now (spec slimming §5.8).
      const readable = () => {
        caller.signal?.throwIfAborted();
        const latest = feed.sources.get(board, sourceId), current = feed.getFeedItem(board, item_id);
        if (current.source_id !== sourceId || sourceState(latest) !== sourceState(source)) throw new ActionError("actions.offer_changed", "Source changed during authorization", { text_key: "feed.error.source-changed" });
        if (isIgnored(current)) throw new ActionError("actions.subject_unavailable", "Original message was ignored", { text_key: "feed.error.material-removed" });
        return current;
      };
      const item = await ports.hydrate(readable());
      readable(); // Reading retained bodies can outlast an ignore or a change of source.
      const body = feedItemBody(item);
      if (!body.trim()) throw new ActionError("actions.subject_unavailable", "Selected material has no readable body", { text_key: "feed.ui.message-has-no-displayable-body" });
      return { item_id: item.item_id, revision: item.revision, title: item.title, body: feedItemWhole(item), url: item.url ?? null, source_label: item.source_label ?? null,
        published_at: item.materials.find(material => material.published_at)?.published_at ?? null, provenance: item.materials.map(material => material.provenance) };
    }),
    bindActionHandler(feedInboxActions.content, async ({ item_id }) => {
      const item = await ports.hydrate(ports.readContentItem ? ports.readContentItem(item_id) : feed.getFeedItem(board, item_id));
      return { item_id: item.item_id, revision: item.revision, title: item.title, summary: item.summary ?? null, body: item.body ?? null, body_omitted: item.body_omitted,
        materials: item.materials.map(material => ({ content: material.content ?? null, preview: material.preview ?? null })) };
    }),
    bindActionHandler(feedInboxActions.briefs, async ({ item_ids = [], source_ids = [] }) => ports.briefs
      ? ports.briefs({ item_ids, source_ids })
      : ({
        items: item_ids.flatMap(itemId => found(() => feed.getFeedItem(board, itemId))).map(item => ({ item_id: item.item_id, title: item.title,
          source_label: item.source_label ?? null, source_kind: item.source_kind ?? null, category: DEFAULT_CONNECTION_SERVICE_CATEGORY, summary: item.summary ?? "", disposition: item.disposition })),
        sources: source_ids.flatMap(sourceId => found(() => feed.sources.get(board, sourceId))).map(source => ({ source_id: source.source_id, name: source.name, category: DEFAULT_CONNECTION_SERVICE_CATEGORY })),
      })),
    // Not `async`: admission runs synchronously inside the Runtime's write transaction so any throw rolls back cleanly.
    bindActionHandler(feedInboxActions.admit, ({ item_id }, caller) => {
      const { entry, created } = admitToInbox(feed, board, item_id, caller.delegated_audience ?? caller.audience);
      // Admission starts the Inbox next-step judgment with the handing-in caller's authority, and judges only the entry it admitted: the
      // action runs beside the project's queue while the model answers.
      return feed.flushPendingInboxJudgments([entry.entry_id], retainActionAuthority(caller, feedInboxActions.admit))
        .then(() => ({ owner_plugin_uuid: entry.owner_plugin_uuid, entry_id: entry.entry_id, status: entry.status, revision: entry.revision, created }));
    }),
  ];
}
