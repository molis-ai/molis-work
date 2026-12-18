import { actionErrorKind, bindDirectoryListHandler, resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { randomUUID } from "node:crypto";
import { ActionError, actionErrorFromAvailability, DOCUMENT_GENERATION_ROLES, documentGenerationRoleOf, type ActionCallContext, type ActionClient, type ActionReference, type ActionView, type DocumentGenerationRole, type WorkflowItemRef, type WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { attentionEntryKey, attentionEntryOfKey, type PluginAttentionEntryReference } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { inboxErrors } from "./errors.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { INBOX_NEXT_SCENE_ID } from "./scene-options.js";
import type { InboxPagesGeneration, InboxPagesInputSnapshot, InboxPagesDocument } from "./pages-shapes.js";
import type { PluginDefinition, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createInboxActionHandlers, readInboxStageSubjects, type InboxActionEntry } from "./actions.js";
import { createInboxContentHandlers, inboxDirectoryListAction, type InboxContentPorts, type InboxBriefs, type InboxSourceBrief, type InboxItemBrief } from "./content-actions.js";
import { inboxEntryTitle, inboxOrigin, isActiveInboxStatus } from "./projection.js";
import { INBOX_PAGE_SIZE } from "./pagination.js";
import { createInboxPresentationHandlers } from "./presentation.js";
import { inboxManifest } from "./manifest.js";
import { createInboxPagesHandlers, recheckFeedSource } from "./pages.js";
import { createInboxRouteHandlers } from "./route-handlers.js";
import { InboxSceneBindings } from "./scene-bindings.js";
import { createInboxSceneRuntime, type InboxFeedContent } from "./scene-runtime.js";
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
/** A results-only caller can still read a provider when it cannot generate documents. */
async function documentListReference(discover: () => Promise<readonly ActionView[]>): Promise<ActionReference> {
  const views = await discover();
  try { return discoverDocumentGenerator(views)["generations.list"]; }
  catch (error) {
    const list = views.find(view => documentGenerationRoleOf(view.action) === "generations.list" && view.availability.available);
    if (!list) throw error;
    return { capability_id: list.capability_id, provider_id: list.provider.provider_id };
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

/** Inbox's two statements over the plugin's own transaction. */
const sqlOf = (tx: { get(sql: string, parameters?: readonly never[]): unknown; run(sql: string, parameters?: readonly never[]): { changes: number | bigint } }) => ({
  get: (statement: string, ...parameters: unknown[]) => tx.get(statement, parameters as never[]) ?? undefined,
  run: (statement: string, ...parameters: unknown[]) => tx.run(statement, parameters as never[]),
});

/**
 * Inbox as a Plugin Runtime plugin, one instance per project (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md). The
 * entries are Attention's and read and changed through `services.attention`; the next-step scene is its own (`services.scenes`,
 * `services.judgments`, the binding row in its own table); what Feed keeps arrives through Feed's public actions, and what Pages writes
 * through Pages', both by the action directory (`actions:delegate`) as the person or client that called.
 */
export function createInboxPlugin(): PluginDefinition {
  return { manifest: inboxManifest, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const projectId = context.project_id, services = context.services;
    const attention = services?.attention, database = services?.database, scenes = services?.scenes, judgments = services?.judgments, own = services?.actions, directory = own?.directory;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Inbox runs only inside a project", { text_key: "common.error.forbidden" });
    if (!services || !attention || !database?.journal || !scenes || !judgments || !own || !directory) throw new ActionError("actions.unredeemed", "Inbox needs attention, a journaled database, scenes, judgments and the action directory", { text_key: "common.error.unavailable" });
    const ask = <Output>(reference: ActionReference, input: unknown) => directory.invoke<Output>(reference, input);
    const feedMissing = (error: unknown) => error instanceof ActionError && (error.code === "actions.dependency_missing" || error.code === "actions.plugin_disabled");
    const recordOf = (entry: AttentionEntryRecord): InboxActionEntry => ({ ...entry, project_id: projectId, entry_key: attentionEntryKey(entry) });
    const listEntries = ({ cursor, page_size = INBOX_PAGE_SIZE }: PageRequest) => {
      const page = attention.listWaiting({ cursor, page_size });
      return { items: page.items.map(recordOf), next_cursor: page.next_cursor, ...(page.unavailable?.length && { partial: true }) };
    };
    const waitingEntries = () => {
      const items: InboxActionEntry[] = [];
      let cursor: string | null = null;
      do {
        const page = attention.listWaiting({ cursor, page_size: 200 });
        for (const item of page.items) items.push(recordOf(item));
        cursor = page.next_cursor;
      } while (cursor !== null);
      return items.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.entry_id.localeCompare(b.entry_id));
    };
    /** A notice after a commit: once the caller's access has ended the Host refuses it, and the committed write and its result stand. */
    const invalidate = (topics: readonly InvalidateTopic[], keys?: readonly string[]) => {
      try { services.ui.invalidate({ topics, ...(keys && { subjects: keys.map(id => ({ kind: "inbox_entry", id })) }) }); }
      catch { /* No notice for a caller whose access ended. */ }
    };
    const entryTopics = ["self", "search", "home", "mainline"] as const;
    /** The entry as Attention has it; one that is not Inbox's to show is `inbox.entry_not_found`, the code the pages and callers know. */
    const asInbox = (error: unknown): unknown =>
      error instanceof ActionError && error.code === "attention.entry_not_found" ? inboxErrors.entry_not_found("Inbox entry not found", { key: "inbox.error.entry-not-found" }) : error;
    /**
     * The entry by Inbox's key for it (`attentionEntryKey`: the owner's UUID and the owner's own id), read from that owner. The owner in the
     * key only says where to look: what this caller may read or change is the call's, and a key that is not one, or names an entry that is
     * not waiting there, is not found.
     */
    const entryOf = (entryKey: string): AttentionEntryRecord => {
      const reference = attentionEntryOfKey(entryKey);
      if (!reference) throw inboxErrors.entry_not_found("Invalid Inbox entry key", { key: "common.error.not-found" });
      try { return attention.getWaiting(reference); } catch (error) { throw asInbox(error); }
    };
    const bindings = new InboxSceneBindings({ get: (statement, ...parameters) => database.get(statement, parameters as never[]) ?? undefined,
      run: () => { throw new ActionError("actions.execution_failed", "Write attempted through the Inbox binding reader", { text_key: "common.error.internal" }); } });
    const subjects: ActionClient = { discover: () => directory.discover(), discoverOne: (_caller, reference) => directory.discoverOne(reference), invoke: (_caller, reference, input) => directory.invoke(reference, input) };
    const sceneRuntime = createInboxSceneRuntime({ projectId, scenes, judgments,
      bindings: {
        get: () => bindings.get(INBOX_NEXT_SCENE_ID),
        save: async (caller, binding, options) => {
          const changed = await database.transaction(() => caller.beforeEffect(), tx => {
            const store = new InboxSceneBindings(sqlOf(tx)), current = store.get(binding.scene_id);
            if (current && (options?.expected_revision === undefined || options.expected_revision === current.revision)
              && current.binding_id === binding.binding_id && current.scene_version === binding.scene_version && current.project_id === binding.project_id
              && current.enabled === binding.enabled && current.title === binding.title && current.href === binding.href
              && current.function.capability_id === binding.function.capability_id
              && current.function.provider_id === binding.function.provider_id) return false;
            store.save(binding, options?.expected_revision);
            return true;
          });
          if (changed) invalidate(["self", "home"]);
        },
      },
      judgmentActions: () => directory.discover(),
      entry: entryKey => { const entry = entryOf(entryKey), { owner_plugin_uuid, revision, status, reason, detail, subject_type, subject_id } = entry; return { entry_key: attentionEntryKey(entry), owner_plugin_uuid, revision, status, reason, detail, subject_type, subject_id }; },
      entries: () => waitingEntries().map(({ entry_key, owner_plugin_uuid, revision, status, reason, detail, subject_type, subject_id }) => ({ entry_key, owner_plugin_uuid, revision, status, reason, detail, subject_type, subject_id })),
      content: itemId => ask<InboxFeedContent>(FEED.content, { item_id: itemId }),
      recordEvent: async (caller, judgment) => {
        // The ledger has already committed this recommendation. The journal below owns a separate transaction.
        invalidate(["self", "home"], [judgment.subject.id]);
        await database.transaction(() => caller.beforeEffect(), tx => {
          tx.journal!.appendEvent({ eventId: `event-${randomUUID()}`, actorId: caller.audit_actor_id ?? caller.actor_id, type: "judgment_completed", objectType: "judgment",
            objectId: judgment.judgment_id, reason: judgment.outcome, payload: { judgment_id: judgment.judgment_id }, at: judgment.created_at });
        });
      } });
    const briefs = async (_caller: ActionCallContext, ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs> => {
      const items = new Map<string, InboxItemBrief>(), sources = new Map<string, InboxSourceBrief>();
      for (const [kind, all] of [["item_ids", ids.item_ids], ["source_ids", ids.source_ids]] as const) {
        for (let from = 0; from < all.length; from += BRIEF_BATCH) {
          // Without Feed installed the entries are still Inbox's to list; they just carry no names.
          const read = await ask<{ items: InboxItemBrief[]; sources: InboxSourceBrief[] }>(FEED.briefs, { [kind]: all.slice(from, from + BRIEF_BATCH) })
            .catch(error => { if (feedMissing(error)) return { items: [], sources: [] }; throw error; });
          for (const item of read.items) items.set(item.item_id, item);
          for (const source of read.sources) sources.set(source.source_id, source);
        }
      }
      return { items, sources };
    };
    const pagesForRequest = () => {
      let selected: Promise<DocumentGeneratorRefs> | undefined;
      const docGen = () => selected ??= directory.discover().then(discoverDocumentGenerator);
      return createInboxPagesHandlers({
        resultsChanged: keys => invalidate(["self"], keys),
        generation: async requestId => (await ask<{ record: InboxPagesGeneration | null }>((await docGen())["generations.get"], { request_id: requestId })).record,
        generations: async () => {
          // The provider pages its records; Inbox's results read every page under the same role reference.
          const list = await documentListReference(() => directory.discover());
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
          await caller.validate_permissions?.(["inbox:read"]);
          caller.signal?.throwIfAborted();
          const entry = entryOf(entryKey);
          if (entry.owner_plugin_uuid !== FEED_PLUGIN_ID || entry.subject_type !== "feed_item") throw inboxErrors.invalid("Document material must be a Feed item", { key: "inbox.error.original-required" });
          if (entry.status !== "open" && entry.status !== "in_progress") throw new ActionError("actions.subject_unavailable", "Document material refers to a closed Inbox entry", { text_key: "inbox.error.reopen-required" });
          const material = await ask<{ item_id: string; revision: number; title: string; body: string; url: string | null; source_label: string | null; provenance: unknown[] }>(FEED.material, { item_id: entry.subject_id });
          if (entryOf(entryKey).revision !== entry.revision) throw new ActionError("actions.offer_changed", "Inbox entry changed while reading document material", { text_key: "inbox.error.material-changed" });
          caller.signal?.throwIfAborted();
          // `entry_id` is the Pages snapshot's own field (its link back to the entry): Inbox puts its key there.
          return { entry_plugin_uuid: inboxManifest.plugin_uuid, entry_id: entryKey, item_id: material.item_id, revision: material.revision, title: material.title, body: material.body, url: material.url,
            source_label: material.source_label, captured_at: new Date().toISOString(), provenance: material.provenance } as InboxPagesInputSnapshot;
        },
        recheckSource: async (entryKey, caller) => {
          await caller.validate_permissions?.(["inbox:read"]);
          caller.signal?.throwIfAborted();
          const entry = entryOf(entryKey);
          if (entry.owner_plugin_uuid !== FEED_PLUGIN_ID || entry.subject_type !== "feed_item") throw inboxErrors.invalid("Source recheck requires a Feed item", { key: "inbox.error.original-required" });
          await recheckFeedSource(item_id => ask(FEED.material, { item_id }), entry.subject_id);
          caller.signal?.throwIfAborted();
        },
      });
    };
    const content: InboxContentPorts = {
      entries: waitingEntries, entry: entryOf, briefs,
      readSubject: async (subject, caller, owner) => (await resolveActionSubject(subjects, caller, subject, undefined, owner ? { plugin_id: owner } : undefined)).context,
      readFeed: id => ask<WorkflowPayload>(FEED.read, { item_id: id }),
      receiveFeed: input => ask<WorkflowItemRef>(FEED.receive, input),
      admit: async (itemId, caller) => {
        const manualEntry = () => attention.findForSubject({ owner_plugin_uuid: FEED_PLUGIN_ID, subject_type: "feed_item", subject_id: itemId })
          .find(entry => entry.reason === "manual");
        const before = manualEntry();
        const notifyChange = (current?: AttentionEntryRecord) => {
          if (current && (!before || before.entry_id !== current.entry_id || before.incarnation !== current.incarnation
            || before.revision !== current.revision || before.status !== current.status)) invalidate(entryTopics, [attentionEntryKey(current)]);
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
    const directoryList = bindDirectoryListHandler(inboxDirectoryListAction, async caller => {
      const entries = waitingEntries().filter(entry => isActiveInboxStatus(entry.status));
      const names = await stageSubjects(entries, caller);
      return [{ rows: entries.map((entry, index) => ({ id: entry.entry_key, title: inboxEntryTitle(entry, names[index]!.title, uiText.text) })) }];
    });
    const actions = [directoryList, ...createInboxActionHandlers({ ...sceneRuntime.ports,
      preparePages: (input, caller) => pagesForRequest().preparePages(input, caller),
      generatePages: (input, caller) => pagesForRequest().generatePages(input, caller),
      pagesResults: caller => pagesForRequest().pagesResults(caller),
      listEntries,
      entry: key => {
        try { return recordOf(entryOf(key)); }
        catch (error) { if (error instanceof ActionError && error.code === "inbox.entry_not_found") return undefined; throw error; }
      },
      stageSubjects,
      setStatus: async (entryKey, status, caller, seenRevision) => {
        const entry = entryOf(entryKey);
        // Reopening is admission too: an ignored item's entries stay closed until the person restores the item, and only Feed can say so.
        if ((status === "open" || status === "in_progress") && entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item") {
          const admission = await ask<{ admissible: boolean }>(FEED.admission, { item_id: entry.subject_id })
            .catch(error => { if (feedMissing(error)) throw inboxErrors.invalid("Feed is unavailable for the reopen check", { key: "inbox.error.reopen-unavailable" }); throw error; });
          if (!admission.admissible) throw inboxErrors.invalid("Cannot reopen an ignored Feed item", { key: "inbox.error.restore-message" });
        }
        await caller.beforeEffect();
        // The person's handling, recorded by the platform apart from the owner's row, as of the revision they acted on: the one the page showed
        // them when it says, else the one read now. On this machine the last action wins (spec slimming §5.8), and a later write of the owner's
        // is a new state, shown again.
        const current = entryOf(entryKey);
        // An owner switched off since that read has its entries gone from the write too: the same not-found as a read.
        const saved = await attention.setStatus({ owner_plugin_uuid: current.owner_plugin_uuid, entry_id: current.entry_id }, status, seenRevision ?? current.revision)
          .catch((error: unknown) => { throw asInbox(error); });
        return recordOf(saved);
      },
    }), ...createInboxContentHandlers(content), ...createInboxPresentationHandlers(content, sceneRuntime.ports.recommendations)];
    // The page's requests only adapt HTTP to the plugin's own actions, called as the person who made the request (their authority, not Inbox's).
    const routes = (inboxManifest.routes ?? []).map(({ route_id }) => ({ route_id, async handle(request: PluginRouteRequest) {
      const handlers = createInboxRouteHandlers({ actions: { discover: async () => [], discoverOne: async () => undefined, invoke: (definition, input) => own.invoke(definition, input, request.execution) } });
      return handlers[route_id]!({ params: request.params, request: { method: request.method as "GET" | "POST", pathname: request.pathname,
        query: new URLSearchParams(request.query), body: request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {} } });
    } }));
    return { views: [inboxUiContribution], actions, routes, action_scenes: [sceneRuntime.handler] };
  } };
}
