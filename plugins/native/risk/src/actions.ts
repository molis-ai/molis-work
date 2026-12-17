import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, bindDirectoryListHandler, createActionDefinition, pageCaller, nullableSchema, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, ACTION_SUBJECT_SCHEMA, bindActionHandler, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema,
  type ActionReference, type ActionSubject, type ActionSubjectContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { createInput, id, level, listInput, pageFields, reference, subject, text, updateInput } from "./action-schema.js";
import { riskErrors } from "./error.js";
import { RISK_KIND } from "./identity.js";
import { type RiskEvent, type RiskLink, type RiskRecord, type RiskRow } from "./model.js";
import { createRiskReviewHandlers, deleteRiskReviews } from "./review.js";
import { RISK_PAGE_SIZE, type RiskStore } from "./store.js";

export const RISK_READ = ["risk:read"], RISK_WRITE = ["risk:read", "risk:write"];

const revision = { type: "integer", minimum: 1 } as const;
const status = { enum: ["open", "mitigating", "accepted", "closed"] } as const;
const timestamp = { type: "string" } as const;

const riskFields = { risk_id: id, title: text, statement: text, impact: level, likelihood: level,
  treatment: text, owner_name: nullableSchema(text), status, revision, created_by: id,
  created_at: timestamp, updated_at: timestamp, closed_at: nullableSchema(timestamp) } as const;
const risk = object(riskFields);
const row = object({ ...riskFields, links: array(ACTION_SUBJECT_SCHEMA) });
const link = object({ subject: ACTION_SUBJECT_SCHEMA, added_by: id, added_at: timestamp });
const event = object({ event_id: id, kind: { enum: ["created", "updated", "status", "note", "linked", "unlinked"] }, detail: { type: "object" }, actor_id: id, at: timestamp });
const changed = object({ risk });
const candidate = object({ kind: reference, id: reference, label: text, plugin_title: text, snippet: text });
/** The project's search, run as the caller (`actions:delegate`) so it reaches every source the person can read. */
const SEARCH_QUERY: ActionReference = { capability_id: searchActions.query.capability_id };

/** `define<Output>()(…)`: the input type comes from the schema, so no handler below writes an input type of its own. */
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape,
  input: S, output: ActionSchema, extra: { concurrent?: true; result?: "record" | "id"; audiences?: ["user"] } = {}) => {
  const definition = createActionDefinition<InferActionInput<S>, O>(`risk.${name}`, operation, {
    title, description, audiences: extra.audiences ?? ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: [RISK_KIND], input_schema: input, output_schema: output,
    ...(operation === "query" ? {} : { invalidates: ["view:overview", "view:record", "home", "search"] }),
    permissions: operation === "query" ? RISK_READ : RISK_WRITE, ...(extra.concurrent ? { scheduling: "concurrent" as const } : {}),
    ...(extra.result ? { result_subject: extra.result === "record" ? { id: "risk.risk_id", revision: "risk.revision" } : { id: "risk_id" } } : {}),
  });
  return definition;
};

export const riskActions = {
  directoryList: defineDirectoryListAction("risk.directory.list", RISK_READ),
  list: define<Page<RiskRow> & { owners: string[] }>()("list", "风险列表",
    `List project risks. The default open filter includes mitigating and accepted risks. Filter by keyword in title, statement or treatment, by impact, owner, linked object (kind and id) or link presence (unlinked). Results include owner choices. Default page_size is ${RISK_PAGE_SIZE}. Use next_cursor for the next page.`,
    "query", listInput, object({ items: array(row), owners: array(text), next_cursor: nullableSchema(text) })),
  get: define<{ risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] }>()("get", "读取风险",
    "Reads a risk’s details, linked items, and progress timeline with newest entries first.", "query", object({ risk_id: id }), object({ risk, links: array(link), events: array(event) })),
  create: define<{ risk: RiskRecord }>()("create", "记一条风险",
    "Create an open risk with title, statement, impact and likelihood (high, medium or low). Optionally include treatment, a free-text owner and linked items. Each owner checks existence and read access for its item.",
    "local_write", createInput, changed,
    { concurrent: true, result: "record" }),
  update: define<{ risk: RiskRecord }>()("update", "修改风险",
    "Update only the supplied fields. The latest save wins. A closed risk returns risk.closed and must be reopened before editing.",
    "local_write", updateInput, changed, { result: "record" }),
  // C-08: a close can permanently delete the Schedule task and its conversation.
  setStatus: define<{ risk: RiskRecord; review_left?: { task_id: string | null } }>()("status.set", "改风险状态",
    "Set status to open, mitigating, accepted or closed with an optional note. Setting closed, even again, attempts to permanently delete scheduled reviews and their conversations under the caller's permissions. Report review_left if present. A null task_id indicates a failed lookup. If Schedule is inaccessible, a review can remain even without review_left.",
    "destructive", object({ risk_id: id, status, note: text }, ["risk_id", "status"]),
    object({ risk, review_left: object({ task_id: nullableSchema(id) }) }, ["risk"]), { concurrent: true, result: "record" }),
  addLink: define<{ risk_id: string; links: RiskLink[] }>()("links.add", "给风险关联内容",
    "Link any item with an owner-provided reader after checking it exists and is accessible. A repeated link is not duplicated.",
    "local_write", object({ risk_id: id, subject }), object({ risk_id: id, links: array(link) }), { concurrent: true, result: "id" }),
  removeLink: define<{ risk_id: string; links: RiskLink[] }>()("links.remove", "取消风险的关联",
    "Removes a linked item from a risk. Succeeds quietly if it wasn’t linked.", "local_write", object({ risk_id: id, subject }), object({ risk_id: id, links: array(link) }), { concurrent: true, result: "id" }),
  addNote: define<{ risk_id: string; event: RiskEvent }>()("notes.add", "记一笔风险进展",
    "Record the person's exact words on the risk timeline.", "local_write", object({ risk_id: id, text }), object({ risk_id: id, event }), { result: "id" }),
  findLinks: define<Page<RiskLinkCandidate>>()("links.find", "查找可关联的内容",
    "Search accessible project items by keyword and optional kinds, with pagination. This is the person's picker for linking or filtering risks. Other callers use project search.",
    "query", object({ query: id, kinds: array(reference), ...pageFields }, ["query"]), object({ items: array(candidate), next_cursor: nullableSchema(text) }),
    { audiences: ["user"] }),
};

/** One thing the link pickers offer: what search found, said the same way for both searches. */
export interface RiskLinkCandidate { kind: string; id: string; label: string; plugin_title: string; snippet: string }

/** What the actions need of the plugin's start: its store for reads and for one transaction per write, and the readers of other kinds. */
export interface RiskActionPorts {
  read<T>(run: (store: RiskStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: RiskStore, transaction: PluginDatabaseTransaction) => T): Promise<T>;
  readSubject(subject: ActionSubject, caller: ActionCallContext): Promise<ActionSubjectContext>;
  /** Another plugin's or a platform service's action as the caller: Schedule's for a risk's reviews (review.ts), search for the link pickers. */
  schedule<Output>(reference: ActionReference, input: unknown): Promise<Output>;
  now(): string;
}

export function createRiskActionHandlers(ports: RiskActionPorts): ActionHandlerBinding[] {
  const { read, write } = ports;
  // Both ways of putting an object on a risk go through its owner's reader, as the caller; a missing or unreadable object is a
  // refusal, not a dead id stored in the link table.
  const checkSubject = async (linked: ActionSubject, caller: ActionCallContext): Promise<void> => {
    try { await ports.readSubject(linked, caller); }
    catch (error) {
      if (error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.dependency_missing"
        || error.code === "actions.missing" || error.code.endsWith(".not_found")))
        throw riskErrors.invalid("Linked subject is missing or unreadable", { key: "risk.error.link-unreadable" }, { subject: linked });
      throw error;
    }
  };
  return [
    bindDirectoryListHandler(riskActions.directoryList, () => read(store => [{
      rows: store.all().filter(risk => risk.status !== "closed").map(risk => ({ id: risk.risk_id, title: risk.title, kind: RISK_KIND })),
    }])),
    bindActionHandler(riskActions.list, ({ page_size, cursor, ...filter }, caller) => read(store => ({ ...store.list(filter, { page_size, cursor }, pageCaller(caller)), owners: store.owners() }))),
    bindActionHandler(riskActions.get, ({ risk_id }) => read(store => ({ risk: store.get(risk_id), links: store.links(risk_id), events: store.events(risk_id) }))),
    bindActionHandler(riskActions.create, async ({ links, ...fields }, caller) => {
      for (const linked of links ?? []) await checkSubject(linked, caller);
      return write(caller, (store, tx) => ({ risk: store.create(tx, { ...fields, treatment: fields.treatment ?? "", owner_name: fields.owner_name ?? null,
        links: links ?? [] }, caller.actor_id, ports.now()) }));
    }),
    bindActionHandler(riskActions.update, ({ risk_id, ...changes }, caller) => write(caller, (store, tx) => ({
      risk: store.update(tx, risk_id, changes, caller.actor_id, ports.now()) }))),
    bindActionHandler(riskActions.setStatus, async ({ risk_id, status: next, note }, caller) => {
      const risk = await write(caller, (store, tx) => store.setStatus(tx, risk_id, next, note ?? null, caller.actor_id, ports.now()));
      // The close commits first. Schedule access and deletion are separate checks under the same caller.
      const left = risk.status === "closed" ? await deleteRiskReviews(ports, risk_id) : undefined;
      return { risk, ...(left ? { review_left: left } : {}) };
    }),
    bindActionHandler(riskActions.addLink, async ({ risk_id, subject: linked }, caller) => {
      if (linked.kind === RISK_KIND && linked.id === risk_id) throw riskErrors.invalid("A risk cannot link to itself", { key: "risk.error.link-self" });
      read(store => store.get(risk_id));
      await checkSubject(linked, caller);
      return write(caller, (store, tx) => { store.link(tx, risk_id, linked, caller.actor_id, ports.now()); return { risk_id, links: store.links(risk_id, tx) }; });
    }),
    bindActionHandler(riskActions.removeLink, ({ risk_id, subject: linked }, caller) => write(caller, (store, tx) => {
      store.unlink(tx, risk_id, linked, caller.actor_id, ports.now());
      return { risk_id, links: store.links(risk_id, tx) };
    })),
    bindActionHandler(riskActions.addNote, ({ risk_id, text: note }, caller) => write(caller, (store, tx) => ({ risk_id, event: store.addNote(tx, risk_id, note, caller.actor_id, ports.now()) }))),
    // The pickers search as the person: a page's own call of search only sees the sources this plugin may read, the person sees all.
    bindActionHandler(riskActions.findLinks, async ({ query, kinds, cursor, page_size }) => {
      // search.query accepts at most 50 hits per call. Its cursor exposes every subsequent match.
      const result = await ports.schedule<SearchQueryResponse>(SEARCH_QUERY, { query, scope: "project", limit: Math.min(page_size ?? 8, 50),
        cursor: cursor ?? null, ...(kinds?.length ? { kinds } : {}) });
      return { items: result.hits.map(hit => ({ kind: hit.subject.kind, id: hit.subject.id, label: hit.title, plugin_title: hit.plugin_title, snippet: hit.snippet })), next_cursor: result.next_cursor };
    }),
    ...createRiskReviewHandlers(ports),
  ];
}
