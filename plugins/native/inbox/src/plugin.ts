import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { actionErrorKind, bindDirectoryListHandler, resolveActionSubject, actionReferenceOf, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, actionErrorFromAvailability, DOCUMENT_GENERATION_ROLES, documentGenerationRoleOf, type ActionCallContext, type ActionClient, type ActionReference, type ActionView, type DocumentGenerationRole, type WorkflowItemRef, type WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AttentionEntryRecord, AttentionStatus } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { attentionEntryKey, attentionEntryOfKey, type PluginAttentionEntryRecord, type PluginAttentionEntryReference } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PluginDefinition, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { FEED_PLUGIN_ID } from "./identity.js";
import { createInboxActionHandlers, createInboxPagesHandlers, createInboxRouteHandlers, entryOrUndefined, inboxErrors, INBOX_PAGE_SIZE, isFeedMissingError, readInboxEntries, readInboxStageSubjects, recheckFeedSource, type InboxActionEntry, type InboxHandled, type InboxPagesDocument, type InboxPagesGeneration, type InboxPagesInputSnapshot } from "./actions.js";
import { createInboxContentHandlers, createInboxPresentationHandlers, inboxDirectoryListAction, type InboxBriefs, type InboxContentPorts, type InboxItemBrief, type InboxSourceBrief } from "./content-actions.js";
import { INBOX_VIEWS, INBOX_VIEW_KEYS, inInboxView, inboxEntryReason, inboxEntrySource, inboxEntryTitle, inboxOrigin, inboxSearchText, isActiveInboxStatus, isInboxFeedItem, sortWaitingEntries } from "./projection.js";
import { inboxManifest } from "./manifest.js";
import { createInboxJudgments, readInboxJudgmentSlot, restoreInboxJudgmentSlot, saveInboxJudgmentSlot, type InboxFeedContent, type InboxJudgmentEntry } from "./judgments.js";
import { inboxUiContribution } from "./ui.js";

/**
 * What Inbox asks of the other plugins, by the id and version they publish it under: Feed's facts (whether an item may come back, its text,
 * its names, admitting it) and the Pages actions that write a document. Inbox reaches them through the action directory as the caller of
 * the action it is running, so each one is judged by that caller's own authority, never by Inbox's.
 */
const FEED = {
  admission: { capability_id: "feed.items.admission" }, material: { capability_id: "feed.items.material" },
  content: { capability_id: "feed.items.content" }, briefs: { capability_id: "feed.briefs.read" },
  admit: { capability_id: "feed.items.admit" },
  read: { capability_id: "feed.content.read" }, receive: { capability_id: "feed.content.receive" },
} as const satisfies Record<string, ActionReference>;

type DocumentGeneratorRefs = Record<DocumentGenerationRole, ActionReference>;
type Ask = <Output>(reference: ActionReference, input: unknown) => Promise<Output>;
type Invalidate = (topics: readonly InvalidateTopic[], keys?: readonly string[]) => void;

/** A results-only caller can still read a provider when it cannot generate documents. */
async function documentListReference(discover: () => Promise<readonly ActionView[]>): Promise<ActionReference> {
  const views = await discover();
  try { return discoverDocumentGenerator(views)["generations.list"]; }
  catch (error) {
    const list = views.find(view => documentGenerationRoleOf(view.action) === "generations.list" && view.availability.available);
    if (!list) throw error;
    return actionReferenceOf(list);
  }
}

/** Select the whole document protocol once for a request, including its replay and failure receipts. */
function discoverDocumentGenerator(views: readonly ActionView[]): DocumentGeneratorRefs {
  const byProvider = new Map<string, Partial<Record<DocumentGenerationRole, ActionView>>>();
  for (const view of views) {
    const role = documentGenerationRoleOf(view.action);
    if (!role) continue;
    const group = byProvider.get(view.provider.provider_id) ?? {};
    group[role] = view;
    byProvider.set(view.provider.provider_id, group);
  }
  let unavailable: ActionView | undefined;
  for (const group of byProvider.values()) {
    if (!DOCUMENT_GENERATION_ROLES.every(role => group[role])) continue;
    const blocked = DOCUMENT_GENERATION_ROLES.map(role => group[role]!).find(view => !view.availability.available);
    if (!blocked) {
      return Object.fromEntries(DOCUMENT_GENERATION_ROLES.map(role => [role, {
        capability_id: group[role]!.capability_id,
        provider_id: group[role]!.provider.provider_id,
      }])) as DocumentGeneratorRefs;
    }
    unavailable ??= blocked;
  }
  if (unavailable && !unavailable.availability.available) throw actionErrorFromAvailability(unavailable.availability);
  throw new ActionError("actions.dependency_missing", "No document generation provider in this project", { text_key: "inbox.error.generator-unavailable" });
}

/** Feed answers at most this many ids at once. */
const BRIEF_BATCH = 200;
const ENTRY_TOPICS = ["self", "search", "home", "mainline"] as const;

/** Inbox's two statements over the plugin's own transaction. */
const sqlOf = (tx: { get(sql: string, parameters?: readonly never[]): unknown; run(sql: string, parameters?: readonly never[]): { changes: number | bigint } }) => ({
  get: (statement: string, ...parameters: unknown[]) => tx.get(statement, parameters as never[]) ?? undefined,
  run: (statement: string, ...parameters: unknown[]) => tx.run(statement, parameters as never[]),
});

const judgedEntryOf = (entry: AttentionEntryRecord & { entry_key?: string }): InboxJudgmentEntry => ({
  entry_key: entry.entry_key ?? attentionEntryKey(entry),
  owner_plugin_uuid: entry.owner_plugin_uuid,
  status: entry.status,
  reason: entry.reason,
  detail: entry.detail,
  subject_type: entry.subject_type,
  subject_id: entry.subject_id,
});

function createBriefsReader(ask: Ask) {
  return async (_caller: ActionCallContext, ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs> => {
    const items = new Map<string, InboxItemBrief>(), sources = new Map<string, InboxSourceBrief>();
    for (const [kind, all] of [["item_ids", ids.item_ids], ["source_ids", ids.source_ids]] as const) {
      for (let from = 0; from < all.length; from += BRIEF_BATCH) {
        // Without Feed installed the entries are still Inbox's to list; they just carry no names.
        const read = await ask<{ items: InboxItemBrief[]; sources: InboxSourceBrief[] }>(FEED.briefs, { [kind]: all.slice(from, from + BRIEF_BATCH) })
          .catch(error => { if (isFeedMissingError(error)) return { items: [], sources: [] }; throw error; });
        for (const item of read.items) items.set(item.item_id, item);
        for (const source of read.sources) sources.set(source.source_id, source);
      }
    }
    return { items, sources };
  };
}

function createPagesPortFactory(ask: Ask, discover: () => Promise<readonly ActionView[]>, entryOf: (key: string) => AttentionEntryRecord, invalidate: Invalidate) {
  const feedMaterialEntry = async (entryKey: string, caller: ActionCallContext) => {
    await caller.validate_permissions?.(["inbox:read"]);
    caller.signal?.throwIfAborted();
    const entry = entryOf(entryKey);
    if (!isInboxFeedItem(entry)) throw inboxErrors.invalid("Document material must be a Feed item", { key: "inbox.error.original-required" });
    return entry;
  };
  return () => {
    let selected: Promise<DocumentGeneratorRefs> | undefined;
    const docGen = () => selected ??= discover().then(discoverDocumentGenerator);
    return createInboxPagesHandlers({
      resultsChanged: keys => invalidate(["self"], keys),
      generation: async requestId => (await ask<{ record: InboxPagesGeneration | null }>((await docGen())["generations.get"], { request_id: requestId })).record,
      generations: async () => {
        // The provider pages its records; Inbox's results read every page under the same role reference.
        const list = await documentListReference(discover);
        const records: InboxPagesGeneration[] = [];
        let cursor: string | null = null;
        do {
          const page: Page<InboxPagesGeneration> = await ask<Page<InboxPagesGeneration>>(list, { cursor });
          records.push(...page.items);
          cursor = page.next_cursor;
        } while (cursor !== null);
        return records;
      },
      readDocument: async id => (await ask<{ document: InboxPagesDocument }>((await docGen())["document.get"], { id })).document,
      generate: async input => ask((await docGen()).generate, { ...input, inputs: [...input.inputs] }),
      generateReference: async () => (await docGen()).generate,
      readMaterial: async (entryKey, caller): Promise<InboxPagesInputSnapshot> => {
        const entry = await feedMaterialEntry(entryKey, caller);
        if (!isActiveInboxStatus(entry.status)) throw new ActionError("actions.subject_unavailable", "Document material refers to a closed Inbox entry", { text_key: "inbox.error.reopen-required" });
        const material = await ask<{ item_id: string; revision: number; title: string; body: string; url: string | null; source_label: string | null; provenance: unknown[] }>(FEED.material, { item_id: entry.subject_id });
        if (entryOf(entryKey).revision !== entry.revision) throw new ActionError("actions.offer_changed", "Inbox entry changed while reading document material", { text_key: "inbox.error.material-changed" });
        caller.signal?.throwIfAborted();
        // `entry_id` is the Pages snapshot's own field (its link back to the entry): Inbox puts its key there.
        return { entry_plugin_uuid: inboxManifest.plugin_uuid, entry_id: entryKey, item_id: material.item_id, revision: material.revision, title: material.title, body: material.body, url: material.url,
          source_label: material.source_label, captured_at: new Date().toISOString(), provenance: material.provenance } as InboxPagesInputSnapshot;
      },
      recheckSource: async (entryKey, caller) => {
        const entry = await feedMaterialEntry(entryKey, caller);
        await recheckFeedSource(item_id => ask(FEED.material, { item_id }), entry.subject_id);
        caller.signal?.throwIfAborted();
      },
    });
  };
}

/**
 * Inbox as a Plugin Runtime plugin, one instance per project (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md). The
 * entries are Attention's and read and changed through `services.attention`; which rule recommends a next step is its own (the slot in
 * its own table, asked through `services.judgments`); what Feed keeps arrives through Feed's public actions, and what Pages writes
 * through Pages', both by the action directory (`actions:delegate`) as the person or client that called.
 */
export function createInboxPlugin(): PluginDefinition {
  return { manifest: inboxManifest, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const projectId = context.project_id, services = context.services;
    const attention = services?.attention, database = services?.database, judgments = services?.judgments, own = services?.actions, directory = own?.directory;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Inbox runs only inside a project", { text_key: "common.error.forbidden" });
    if (!services || !attention || !database?.journal || !judgments || !own || !directory) throw new ActionError("actions.unredeemed", "Inbox needs attention, a journaled database, judgments and the action directory", { text_key: "common.error.unavailable" });
    const ask: Ask = (reference, input) => directory.invoke(reference, input);
    const recordOf = <Entry extends AttentionEntryRecord>(entry: Entry): InboxActionEntry & Entry => ({ ...entry, project_id: projectId, entry_key: attentionEntryKey(entry) });
    const listEntries = ({ cursor, page_size = INBOX_PAGE_SIZE }: PageRequest, active = false) => {
      const page = attention.listWaiting({ cursor, page_size, ...(active && { active }) });
      return { items: page.items.map(recordOf), next_cursor: page.next_cursor, ...(page.unavailable?.length && { partial: true }) };
    };
    const waitingEntries = (active = false) => {
      const { entries, partial } = readInboxEntries(request => listEntries(request, active), 200);
      return { entries: sortWaitingEntries(entries), partial };
    };
    /** A notice after a commit: once the caller's access has ended the Host refuses it, and the committed write and its result stand. */
    const invalidate: Invalidate = (topics, keys) => {
      try { services.ui.invalidate({ topics, ...(keys && { subjects: keys.map(id => ({ kind: "inbox_entry", id })) }) }); }
      catch { /* No notice for a caller whose access ended. */ }
    };
    /** The entry as Attention has it; one that is not Inbox's to show is `inbox.entry_not_found`, the code the pages and callers know. */
    const asInbox = (error: unknown): unknown =>
      error instanceof ActionError && error.code === "attention.entry_not_found" ? inboxErrors.entry_not_found("Inbox entry not found", { key: "inbox.error.entry-not-found" }) : error;
    const entryOf = (entryKey: string): PluginAttentionEntryRecord => {
      const reference = attentionEntryOfKey(entryKey);
      if (!reference) throw inboxErrors.entry_not_found("Invalid Inbox entry key", { key: "common.error.not-found" });
      try { return attention.getWaiting(reference); } catch (error) { throw asInbox(error); }
    };
    const readSlotSql = { get: (statement: string, ...parameters: unknown[]) => database.get(statement, parameters as never[]) ?? undefined };
    const subjects: ActionClient = { discover: () => directory.discover(), discoverOne: (_caller, reference) => directory.discoverOne(reference), invoke: (_caller, reference, input) => directory.invoke(reference, input) };
    const judging = createInboxJudgments({ projectId, judgments,
      slot: {
        get: () => readInboxJudgmentSlot(readSlotSql),
        save: async (caller, slot) => {
          const change = await database.transaction(tx => {
            const sql = sqlOf(tx), before = readInboxJudgmentSlot(sql);
            return saveInboxJudgmentSlot(sql, slot) ? { before, revision: readInboxJudgmentSlot(sql)!.revision } : null;
          }, { before: caller.beforeEffect });
          if (change) invalidate(["self", "home"]);
          return change;
        },
        restore: async (caller, change) => {
          await database.transaction(tx => restoreInboxJudgmentSlot(sqlOf(tx), change), { before: caller.beforeEffect });
          invalidate(["self", "home"]);
        },
      },
      entry: entryKey => judgedEntryOf(entryOf(entryKey)),
      entries: () => waitingEntries().entries.map(judgedEntryOf),
      content: itemId => ask<InboxFeedContent>(FEED.content, { item_id: itemId }),
      recordEvent: async (caller, judgment) => {
        // The ledger has already committed this recommendation. The journal below owns a separate transaction.
        invalidate(["self", "home"], [judgment.subject.id]);
        await database.transaction(tx => {
          tx.journal!.appendEvent({ eventId: `event-${randomUUID()}`, actorId: caller.audit_actor_id ?? caller.actor_id, type: "judgment_completed", objectType: "judgment",
            objectId: judgment.judgment_id, reason: judgment.outcome, payload: { judgment_id: judgment.judgment_id }, at: judgment.created_at });
        });
      } });
    const briefs = createBriefsReader(ask);
    const pagesForRequest = createPagesPortFactory(ask, () => directory.discover(), entryOf, invalidate);
    const content: InboxContentPorts = {
      entries: only => waitingEntries(only?.active).entries, entry: entryOf, briefs,
      readSubject: async (subject, caller, owner) => (await resolveActionSubject(subjects, caller, subject, undefined, owner ? { plugin_id: owner } : undefined)).context,
      readFeed: id => ask<WorkflowPayload>(FEED.read, { item_id: id }),
      receiveFeed: input => ask<WorkflowItemRef>(FEED.receive, input),
      receiveAvailability: () => own.availability(FEED.receive),
      admit: async (itemId, caller) => {
        const manualEntry = () => attention.findForSubject({ owner_plugin_uuid: FEED_PLUGIN_ID, subject_type: "feed_item", subject_id: itemId }).find(entry => entry.reason === "manual");
        const before = manualEntry();
        const notifyChange = (current?: AttentionEntryRecord) => {
          if (current && (!before || before.entry_id !== current.entry_id || before.incarnation !== current.incarnation
            || before.revision !== current.revision || before.status !== current.status)) invalidate(ENTRY_TOPICS, [attentionEntryKey(current)]);
        };
        let saved: PluginAttentionEntryReference;
        try { saved = await ask<PluginAttentionEntryReference>(FEED.admit, { item_id: itemId }); }
        catch (error) {
          // Feed can commit the admission before a follow-up judgment fails. Only announce a change still readable by this caller.
          const kind = actionErrorKind(error);
          if (!caller.signal?.aborted && kind !== "cancelled" && kind !== "forbidden") {
            try { await caller.beforeEffect(); notifyChange(manualEntry()); }
            catch { /* Keep the admission error when the caller can no longer verify the entry. */ }
          }
          throw error;
        }
        notifyChange(attention.getWaiting(saved));
        return saved;
      },
    };
    const stageSubjects = (entries: readonly InboxActionEntry[], caller: ActionCallContext) => {
      // Discover once per read, and only for non-Feed subjects.
      let discovered: readonly ActionView[] | Promise<readonly ActionView[]> | undefined;
      const directoryOnce = () => (discovered ??= subjects.discover(caller));
      return readInboxStageSubjects(entries, { briefs: ids => briefs(caller, ids),
        feedAvailability: () => own.availability(FEED.briefs),
        subject: async entry => (await resolveActionSubject(subjects, caller, inboxOrigin(entry), await directoryOnce(), { plugin_id: entry.owner_plugin_uuid })).context,
      });
    };
    const directoryList = bindDirectoryListHandler(inboxDirectoryListAction, async (caller, input) => {
      const selected = input.filters?.find(filter => filter.id === "status")?.value;
      const view = INBOX_VIEWS.find(value => value === selected) ?? "open";
      const { entries: waiting, partial } = waitingEntries(view === "open");
      const entries = waiting.filter(entry => inInboxView(entry.status, view));
      const names = await stageSubjects(entries, caller);
      const search = input.search?.trim().toLocaleLowerCase();
      const rows = entries.flatMap((entry, index) => {
        const subject = names[index]!;
        const title = inboxEntryTitle(entry, subject.title, uiText.text);
        if (search) {
          const reason = inboxEntryReason(entry, uiText.text);
          const source = inboxEntrySource(entry, subject.source_label, uiText.text);
          if (!inboxSearchText(title, reason, source).includes(search)) return [];
        }
        return [{ id: entry.entry_key, title }];
      });
      // Keep readable matches. An incomplete search cannot establish that nothing matches.
      if (partial && !rows.length) throw new ActionError("actions.service_unavailable", "Inbox sources could not all be read", { text_key: "inbox.ui.partial-load" });
      return { sections: [{ rows }], partial, tools: {
        page: "open",
        search: { key: "inbox.ui.search" },
        add: { label: { key: "inbox.ui.new-from-sentence" }, target: "intake", id: "inbox" },
        filters: [{ id: "status", label: { key: "inbox.ui.views-label" },
          choices: INBOX_VIEWS.map(value => ({ value, label: { key: INBOX_VIEW_KEYS[value] } })) }],
      } };
    });
    /** Reopening is admission too: an ignored item's entries stay closed until the person restores the item, and only Feed can say so. */
    const assertReopens = async (entry: AttentionEntryRecord, status: AttentionStatus) => {
      if (!isActiveInboxStatus(status) || !isInboxFeedItem(entry)) return;
      const admission = await ask<{ admissible: boolean }>(FEED.admission, { item_id: entry.subject_id })
        .catch(error => { if (isFeedMissingError(error)) throw inboxErrors.invalid("Feed is unavailable for the reopen check", { key: "inbox.error.reopen-unavailable" }); throw error; });
      if (!admission.admissible) throw inboxErrors.invalid("Cannot reopen an ignored Feed item", { key: "inbox.error.restore-message" });
    };
    const handled = ({ status, revision, handling }: PluginAttentionEntryRecord): InboxHandled => ({ status, revision, handled_at: handling?.at ?? null });
    const handle = (entry: AttentionEntryRecord, status: AttentionStatus, seenRevision: number) =>
      attention.setStatus({ owner_plugin_uuid: entry.owner_plugin_uuid, entry_id: entry.entry_id }, status, seenRevision).catch((error: unknown) => { throw asInbox(error); });
    const actions = [directoryList, ...createInboxActionHandlers({ ...judging,
      preparePages: (input, caller) => pagesForRequest().preparePages(input, caller),
      generatePages: (input, caller) => pagesForRequest().generatePages(input, caller),
      pagesResults: caller => pagesForRequest().pagesResults(caller),
      listEntries,
      entry: key => entryOrUndefined(() => recordOf(entryOf(key))),
      stageSubjects,
      setStatus: async (entryKey, status, seenRevision) => {
        await assertReopens(entryOf(entryKey), status);
        const current = entryOf(entryKey);
        const saved = await handle(current, status, seenRevision ?? current.revision);
        return { entry: recordOf(saved), ...(current.status === saved.status ? {} : { before: current.status, after: handled(saved) }) };
      },
      undoStatus: async ({ entry_key: entryKey, status, after }) => {
        await assertReopens(entryOf(entryKey), status);
        const current = entryOf(entryKey);
        if (!isDeepStrictEqual(handled(current), after)) throw inboxErrors.conflict("Inbox entry changed after the change being undone", { key: "inbox.error.undo-changed" });
        // A closed entry opens first; only an open one can be in progress.
        if (status === "in_progress" && !isActiveInboxStatus(current.status)) await handle(current, "open", current.revision);
        return recordOf(await handle(current, status, current.revision));
      },
    }), ...createInboxContentHandlers(content), ...createInboxPresentationHandlers(content, judging.recommendations)];
    // The page's requests only adapt HTTP to the plugin's own actions, called as the person who made the request (their authority, not Inbox's).
    const routes = (inboxManifest.routes ?? []).map(({ route_id }) => ({ route_id, async handle(request: PluginRouteRequest) {
      const handlers = createInboxRouteHandlers({ actions: { discover: async () => [], discoverOne: async () => undefined, invoke: (definition, input) => own.invoke(definition, input, request.execution) } });
      return handlers[route_id]!({ params: request.params, request: { method: request.method as "GET" | "POST", pathname: request.pathname,
        query: new URLSearchParams(request.query), body: isRecord(request.body) ? request.body : {} } });
    } }));
    return { views: [inboxUiContribution], actions, routes };
  } };
}
