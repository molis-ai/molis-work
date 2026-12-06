import { arraySchema as array, createActionDefinition, nullableSchema, objectSchema as object, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, ACTION_SUBJECT_SCHEMA, bindActionHandler, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema,
  type ActionReference, type ActionSubject, type ActionSubjectContext, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginUiClient, PluginDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import { riskErrors } from "./error.js";
import { RISK_KIND } from "./identity.js";
import { type RiskEvent, type RiskLink, type RiskRecord, type RiskRow } from "./model.js";
import { archiveRiskReviews, createRiskReviewHandlers } from "./review.js";
import { RISK_PAGE, type RiskStore } from "./store.js";

const riskTopics = ["self", "home", "search"] as const;
const riskSubject = { id: "risk.risk_id", revision: "risk.revision" };
export const RISK_READ = ["risk:read"], RISK_WRITE = ["risk:read", "risk:write"];

const text = { type: "string" } as const;
const id = { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" } as const;
const revision = { type: "integer", minimum: 1 } as const;
const level = { enum: ["high", "medium", "low"] } as const;
const status = { enum: ["open", "mitigating", "accepted", "closed"] } as const;
const timestamp = { type: "string" } as const;
const reference = { type: "string", minLength: 1, pattern: "\\S" } as const;
const subject = object({ kind: reference, id: reference });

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
const SEARCH_QUERY: ActionReference = { capability_id: searchActions.query.capability_id, version: searchActions.query.version };

/** `define<Output>()(…)`: the input type comes from the schema, so no handler below writes an input type of its own. */
const define = <O>() => <const S extends ActionSchema>(name: string, version: number, title: string, description: string, operation: ActionShape,
  input: S, output: ActionSchema, extra: { concurrent?: true; result?: { id: string; revision?: string }; audiences?: ["user"]; invalidates?: readonly InvalidateTopic[] } = {}) => {
  const definition = createActionDefinition<InferActionInput<S>, O>(`risk.${name}`, operation, {
    title, description, audiences: extra.audiences ?? ["user", "agent", "workflow", "mcp", "plugin"], subject_kinds: [RISK_KIND], input_schema: input, output_schema: output,
    permissions: operation === "query" ? RISK_READ : RISK_WRITE, ...(extra.concurrent ? { scheduling: "concurrent" as const } : {}),
    ...(extra.invalidates && { invalidates: extra.invalidates }),
    ...(extra.result ? { result_subject: extra.result } : {}),
  }, version);
  return definition;
};

const pageFields = { cursor: nullableSchema(text), page_size: { type: "integer", minimum: 1 } } as const satisfies Record<keyof PageRequest, ActionSchema>;
const listInput = object({ status: { enum: ["open", "closed", "all"] }, impact: level, owner_name: text, keyword: text, linked: subject,
  unlinked: { type: "boolean" }, ...pageFields, page_size: { ...pageFields.page_size, maximum: RISK_PAGE.max } }, []);
const editable = { title: text, statement: text, impact: level, likelihood: level, treatment: text, owner_name: nullableSchema(text) } as const;

export const riskActions = {
  list: define<Page<RiskRow> & { owners: string[]; linked_kinds: string[] }>()("list", 1, "风险列表",
    `读当前项目的风险，默认只列未关闭的（status: open 含缓解中与已接受），可按标题、描述或处置里的关键词（keyword）、影响、负责人、关联的某项内容（linked：kind 与 id，如一个 Goal）、没关联任何内容（unlinked: true）或有关联（unlinked: false）筛；owners、linked_kinds 分别是本项目可选的负责人、已关联的对象类型。每页默认 ${RISK_PAGE.default} 条、最多 ${RISK_PAGE.max} 条，next_cursor 取下一页。`,
    "query", listInput, object({ items: array(row), owners: array(text), linked_kinds: array(text), next_cursor: nullableSchema(text) })),
  get: define<{ risk: RiskRecord; links: RiskLink[]; events: RiskEvent[] }>()("get", 1, "读取风险",
    "读一条风险的内容、关联内容和进展时间线（新的在前）。", "query", object({ risk_id: id }), object({ risk, links: array(link), events: array(event) })),
  create: define<{ risk: RiskRecord }>()("create", 1, "记一条风险",
    `在当前项目记一条风险：标题、描述、影响与可能性（high／medium／low），可带应对、负责人（自由文字）和关联内容（每一项先经它主人的读取器核对在、调用者读得到）。新风险是「打开」状态。`,
    "local_write", object({ ...editable, links: array(subject) }, ["title", "statement", "impact", "likelihood"]), changed,
    { concurrent: true, result: riskSubject, invalidates: riskTopics }),
  update: define<{ risk: RiskRecord }>()("update", 1, "修改风险",
    "改风险的字段，只改给出的，以最后一次保存为准；已关闭的风险以 risk.closed 拒绝，重新打开后再改。",
    "local_write", object({ risk_id: id, ...editable }, ["risk_id"]), changed, { result: riskSubject, invalidates: [] }),
  setStatus: define<{ risk: RiskRecord; review_left?: { task_id: string | null } }>()("status.set", 1, "改风险状态",
    "把风险改成打开、缓解中、已接受或已关闭，可附一句说明记进进展；关闭后这条风险的复查任务一并归档，没归档成的在 review_left 里返回（task_id 为 null 表示读不到它的复查）。",
    "local_write", object({ risk_id: id, status, note: text }, ["risk_id", "status"]),
    object({ risk, review_left: object({ task_id: nullableSchema(id) }) }, ["risk"]), { concurrent: true, result: riskSubject, invalidates: [] }),
  addLink: define<{ links: RiskLink[] }>()("links.add", 1, "给风险关联内容",
    "把一项内容（Goal、Coding 会话、Feed 消息、成果……，任何有读取器的种类）关联到风险；先用它主人的读取器核对它在、调用者读得到，已关联的不重复。",
    "local_write", object({ risk_id: id, subject }), object({ links: array(link) }), { concurrent: true, invalidates: [] }),
  removeLink: define<{ links: RiskLink[] }>()("links.remove", 1, "取消风险的关联",
    "去掉风险关联的一项内容；本来就没关联的不报错。", "local_write", object({ risk_id: id, subject }), object({ links: array(link) }), { concurrent: true, invalidates: [] }),
  addNote: define<{ risk_id: string; event: RiskEvent }>()("notes.add", 1, "记一笔风险进展",
    "在风险的进展时间线上记一笔人写的话，原话保存。", "local_write", object({ risk_id: id, text }), object({ risk_id: id, event }), { result: { id: "risk_id" }, invalidates: riskTopics }),
  findLinks: define<Page<RiskLinkCandidate>>()("links.find", 1, "查找可关联的内容",
    "给本人页面的选择框用：按关键词查本项目里本人读得到的内容，供关联或按关联筛选时挑选；给 kinds 时只查这几种内容，按游标翻页。别的调用方直接用项目搜索。",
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
  ui?: Pick<PluginUiClient, "invalidate">;
  now(): string;
}

export function createRiskActionHandlers(ports: RiskActionPorts): ActionHandlerBinding[] {
  const { read, write } = ports;
  const notify = (riskId: string) => ports.ui?.invalidate({ topics: riskTopics, subjects: [{ kind: RISK_KIND, id: riskId }] });
  async function writeChange<T>(caller: ActionExecutionContext, riskId: string,
    change: (store: RiskStore, tx: PluginDatabaseTransaction) => { value: T; changed: boolean }): Promise<T> {
    const { value, changed } = await write(caller, change);
    if (changed) notify(riskId);
    return value;
  }
  // Both ways of putting an object on a risk go through its owner's reader, as the caller; a missing or unreadable object is a
  // refusal, not a dead id stored in the link table.
  const checkSubject = async (linked: ActionSubject, caller: ActionCallContext): Promise<void> => {
    try { await ports.readSubject(linked, caller); }
    catch (error) {
      if (error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.dependency_missing"
        || error.code === "actions.missing" || error.code.endsWith(".not_found")))
        throw riskErrors.invalid("要关联的内容不存在或读不到", { subject: linked });
      throw error;
    }
  };
  return [
    bindActionHandler(riskActions.list, ({ page_size, cursor, ...filter }) => read(store => ({ ...store.list(filter, { page_size, cursor }), owners: store.owners(), linked_kinds: store.linkedKinds() }))),
    bindActionHandler(riskActions.get, ({ risk_id }) => read(store => ({ risk: store.get(risk_id), links: store.links(risk_id), events: store.events(risk_id) }))),
    bindActionHandler(riskActions.create, async ({ links, ...fields }, caller) => {
      for (const linked of links ?? []) await checkSubject(linked, caller);
      return write(caller, (store, tx) => ({ risk: store.create(tx, { ...fields, treatment: fields.treatment ?? "", owner_name: fields.owner_name ?? null,
        links: links ?? [] }, caller.actor_id, ports.now()) }));
    }),
    bindActionHandler(riskActions.update, ({ risk_id, ...changes }, caller) => writeChange(caller, risk_id, (store, tx) => {
      const previous = store.get(risk_id, tx);
      const risk = store.update(tx, risk_id, changes, caller.actor_id, ports.now());
      return { value: { risk }, changed: previous.revision !== risk.revision };
    })),
    bindActionHandler(riskActions.setStatus, async ({ risk_id, status: next, note }, caller) => {
      const { risk, closed, changed } = await write(caller, (store, tx) => {
        const previous = store.get(risk_id, tx);
        const risk = store.setStatus(tx, risk_id, next, note ?? null, caller.actor_id, ports.now());
        return { risk, closed: risk.status === "closed" && previous.status !== "closed", changed: previous.revision !== risk.revision };
      });
      // Once the close has committed: its reviews go too, so nothing wakes about a closed risk.
      const left = closed ? await archiveRiskReviews(ports, risk_id) : undefined;
      if (changed) notify(risk_id);
      return { risk, ...(left ? { review_left: left } : {}) };
    }),
    bindActionHandler(riskActions.addLink, async ({ risk_id, subject: linked }, caller) => {
      if (linked.kind === RISK_KIND && linked.id === risk_id) throw riskErrors.invalid("风险不能关联它自己");
      read(store => store.get(risk_id));
      await checkSubject(linked, caller);
      return writeChange(caller, risk_id, (store, tx) => {
        const changed = store.link(tx, risk_id, linked, caller.actor_id, ports.now());
        return { changed, value: { links: store.links(risk_id, tx) } };
      });
    }),
    bindActionHandler(riskActions.removeLink, ({ risk_id, subject: linked }, caller) => writeChange(caller, risk_id, (store, tx) => {
      const changed = store.unlink(tx, risk_id, linked, caller.actor_id, ports.now());
      return { changed, value: { links: store.links(risk_id, tx) } };
    })),
    bindActionHandler(riskActions.addNote, ({ risk_id, text: note }, caller) => write(caller, (store, tx) => ({ risk_id, event: store.addNote(tx, risk_id, note, caller.actor_id, ports.now()) }))),
    // The pickers search as the person: a page's own call of search only sees the sources this plugin consumes, the person sees all.
    bindActionHandler(riskActions.findLinks, async ({ query, kinds, cursor, page_size }) => {
      const { hits, next_cursor } = await ports.schedule<SearchQueryResponse>(SEARCH_QUERY, {
        query, scope: "project", cursor: cursor ?? null, limit: page_size ?? 8, ...(kinds?.length ? { kinds } : {}) });
      return { next_cursor, items: hits.map(hit => ({ kind: hit.subject.kind, id: hit.subject.id, label: hit.title, plugin_title: hit.plugin_title, snippet: hit.snippet })) };
    }),
    ...createRiskReviewHandlers(ports),
  ];
}
