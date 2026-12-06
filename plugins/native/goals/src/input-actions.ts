import { createHash } from "node:crypto";
import { ActionError, bindActionHandler, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { finishPage, orderedCursor, pageFields, pageSchema, pageSize } from "./pagination.js";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { GoalEventApplication } from "./goal-event-application.js";
import type { GoalSourceReviewOffer } from "./contract/goal-entry-actions.js";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { MATERIALS_PINNED_MAX, MATERIAL_REF_SCHEMA, type MaterialRef, type MaterialsPinnedResult, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { GOAL_MATERIAL_SNAPSHOT_SOURCE, GOAL_PLUGIN_OBJECT_SOURCE, goalMaterialSnapshotRef, goalPluginObjectRef, parseGoalMaterialSnapshotRef, parseGoalPluginObjectRef,
  type GoalAcceptanceReading, type GoalInputBindingRecord, type GoalInputBindingsApi } from "./contract/goals.js";
import { CONTEXT_LEDGER_WRITE_PERMISSION, goalAction, goalActor, personAsked, usingServices } from "./action-contract.js";
import { text, identifier, boolean, object, nullable, enumeration, goalConfirmedInputSchema, goalEntryActions, type GoalConfirmedInput } from "./contract/goal-actions.js";
export type { GoalConfirmedInput } from "./contract/goal-actions.js";

/**
 * A Plugin object bound to a Goal, as callers see it: the owner's subject, the name it was bound under, and state. A live object may carry
 * the digest of what was read when it was bound (`snapshot_digest`, `sha256:<hex>`; null: the content was not checked). A version the
 * platform's materials service fixed carries its exact `ref`, restored now under the reader's authority; one the reader cannot read
 * (`readable: false`) names only the opaque version as its subject (kind `material_snapshot`), with no path and no text.
 */
export interface GoalBoundObject {
  binding_id: string;
  goal_id: string;
  subject: { kind: string; id: string };
  title: string;
  state: "proposed" | "confirmed" | "inactive";
  created_at: string;
  snapshot_digest?: string | null;
  ref?: MaterialRef;
  readable?: boolean;
}
const subject = object({ kind: identifier, id: identifier });
const bound = object({ binding_id: text, goal_id: text, subject, title: text, state: enumeration(["proposed", "confirmed", "inactive"]), created_at: text,
  snapshot_digest: nullable(text), ref: MATERIAL_REF_SCHEMA, readable: boolean }, ["binding_id", "goal_id", "subject", "title", "state", "created_at"]);
/** Bind a live object (with what was read of it, when known), or a version the platform's materials service fixed, by its exact reference. */
type GoalBindInput = { goal_id: string; subject: { kind: string; id: string }; title: string; read_revision?: string } | { goal_id: string; ref: MaterialRef; title?: string };
const bindInput = { oneOf: [
  object({ goal_id: identifier, subject, title: { ...identifier, maxLength: 200 }, read_revision: { ...identifier, maxLength: 200 } }, ["goal_id", "subject", "title"]),
  object({ goal_id: identifier, ref: MATERIAL_REF_SCHEMA, title: { ...identifier, maxLength: 200 } }, ["goal_id", "ref"]),
] };
/** What was read of a live object, kept as a digest only when it is the sha256 of its content; a size or nothing is not a check. */
const digestOf = (revision: string | undefined) => revision && /^[0-9a-f]{64}$/u.test(revision) ? `sha256:${revision}` : null;

const confirmed = goalConfirmedInputSchema;
/** How a confirmed source is kept in the Goal's input receipts: the receipt type, the prefix of the locator, the prefix of the receipt id. */
const CONFIRMED_SOURCES = { feed_item: { source_type: "feed_item", locator: "feed-item:", receipt: "binding-feed-" } } as const;

/** An action only the person can call: the other audiences never see it. */
function userOnly<Input, Output>(definition: ActionDefinition<Input, Output>): ActionDefinition<Input, Output> {
  return { ...definition, action: { ...definition.action, audiences: ["user"] } };
}

/** The kept source a receipt records, read back from its locator; null for a receipt of any other kind of source. */
function keptSource(record: GoalInputBindingRecord): GoalConfirmedInput["source"] | null {
  const kind = (Object.keys(CONFIRMED_SOURCES) as Array<keyof typeof CONFIRMED_SOURCES>)
    .find(key => record.source_type === CONFIRMED_SOURCES[key].source_type && record.source_ref.startsWith(CONFIRMED_SOURCES[key].locator));
  return kind ? { kind, id: record.source_ref.slice(CONFIRMED_SOURCES[kind].locator.length) } : null;
}
const confirmedView = (record: GoalInputBindingRecord, source: GoalConfirmedInput["source"]): GoalConfirmedInput => ({ binding_id: record.binding_id, goal_id: record.goal_id,
  source, name: record.input_name, snapshot_digest: record.snapshot_digest, state: record.state, created_at: record.created_at });

/**
 * Goals owns which materials a Goal is bound to (its input receipts). Binding a Plugin object records the owner's
 * subject; it neither copies nor moves the object, and releasing keeps the receipt as history (specs/archive/work-placement §3.2).
 */
export const goalsInputActions = {
  bind: usingServices(goalAction<GoalBindInput, { binding: GoalBoundObject; replayed: boolean }>("goals.inputs.bind", 1,
    "把资料关联到目标", "把一份资料（文档、演示稿、问卷、数据表、Shelf 材料等）记为目标的绑定资料；不复制、不移动原对象，重复关联返回原记录。也可以给平台资料固定下来的快照或选区的精确引用：目标先向资料服务核对这一版，只记它的 id 与版本", "local_write",
    bindInput, object({ binding: bound, replayed: boolean })), []),
  confirm: usingServices(goalEntryActions.inputsConfirm, [CONTEXT_LEDGER_WRITE_PERMISSION]),
  accept: userOnly(goalAction<{ goal_id: string; binding_id: string }, { binding: GoalConfirmedInput; replayed: boolean }>("goals.inputs.accept", 1,
    "认可待确认的输入", "用户本人认可一条由助理、Agent、工作流或外部工具提议的输入，把「待确认」记为「已确认」，摘要和理由不变；只有用户本人能调用；已确认的返回原记录，已移除的不能再认可", "local_write",
    object({ goal_id: identifier, binding_id: identifier }), object({ binding: confirmed, replayed: boolean }))),
  release: goalAction<{ goal_id: string; binding_id: string }, { released: boolean }>("goals.inputs.release", 1,
    "移除目标的输入", "结束一条输入（绑定的资料，或来源材料的输入）；原对象和原材料不受影响，记录保留为历史；已确认的来源输入只能由用户移除，其他调用者只能撤回待确认的提议", "local_write",
    object({ goal_id: identifier, binding_id: identifier }), object({ released: boolean })),
  list: usingServices(goalAction<PageRequest & { goal_id?: string | null; subject?: { kind: string; id: string } | null }, Page<GoalBoundObject>>("goals.inputs.list", 1,
    "目标的绑定资料", "列出目标绑定的插件资料，或某份资料绑定到了哪些目标；只含仍然有效的绑定。固定的平台资料按读取的人此刻的授权读回出处，读不了的只给版本", "query",
    object({ goal_id: nullable(identifier), subject: nullable(subject), ...pageFields }, []), pageSchema(bound)), []),
} as const;

/** Read through nonmatching bindings until there is a full page and one known successor. References are restored outside the read window. */
async function bindingPage<T extends Pick<GoalInputBindingRecord, "created_at" | "binding_id">>(
  request: PageRequest, read: (after: [string, string] | undefined, limit: number) => GoalInputBindingRecord[],
  select: (rows: GoalInputBindingRecord[]) => readonly T[] | Promise<readonly T[]>, signal?: AbortSignal, batchLimit = pageSize(request) + 1,
): Promise<Page<T>> {
  const position = orderedCursor(request.cursor, ["string", "string"]);
  let after: [string, string] | undefined = position ? [String(position[0]), String(position[1])] : undefined;
  const size = pageSize(request), matches: T[] = [];
  while (matches.length <= size) {
    signal?.throwIfAborted();
    const limit = Math.min(size + 1, batchLimit);
    const rows = read(after, limit);
    for (const match of await select(rows)) matches.push(match);
    signal?.throwIfAborted();
    if (rows.length < limit) break;
    const last = rows[rows.length - 1]!;
    after = [last.created_at, last.binding_id];
  }
  return finishPage(matches, size, item => JSON.stringify([item.created_at, item.binding_id]));
}

/** Candidates are confirmed live bindings whose owner can pin for this caller. */
export async function boundGoalObjects(request: PageRequest & { goal_id: string }, kinds: ReadonlySet<string>,
  read: (after: [string, string] | undefined, limit: number) => GoalInputBindingRecord[], signal?: AbortSignal) {
  const page = await bindingPage(request, read, rows => rows.flatMap(row => {
    const subject = row.state === "confirmed" && row.source_type === GOAL_PLUGIN_OBJECT_SOURCE ? parseGoalPluginObjectRef(row.source_ref) : null;
    return subject && kinds.has(subject.kind) ? [{ binding_id: row.binding_id, created_at: row.created_at, subject, title: row.input_name }] : [];
  }), signal);
  return { items: page.items.map(({ subject, title }) => ({ subject, title })), next_cursor: page.next_cursor };
}

/** What Goals asks of others for the input actions it runs in its own windows: the platform's materials service, as the caller. */
export interface GoalsInputPorts {
  /** Runs a synchronous body that only reads Goals' own rows. */
  read<T>(body: () => T): T;
  /** Runs a synchronous body that writes, in the one transaction the caller's authority is asked for first (`beforeEffect`). */
  write<T>(caller: ActionExecutionContext, body: () => T): Promise<T>;
  /** `materials.read` (head) of a reference, as the caller; asked outside any database window. */
  readMaterial(caller: ActionExecutionContext, ref: MaterialRef): Promise<MaterialsReadResult>;
  /** `materials.pinned`: what fixed versions stand for, as the caller; asked outside any database window. */
  pinned(caller: ActionExecutionContext, versions: readonly ArtifactReference[]): Promise<MaterialsPinnedResult>;
}

export function createGoalsInputActionHandlers(projectId: string, inputs: Pick<GoalInputBindingsApi, "list" | "register" | "deactivate" | "accept">, goalExists: (goalId: string) => boolean,
  ports: GoalsInputPorts): ActionHandlerBinding[] {
  const view = (record: GoalInputBindingRecord): GoalBoundObject | null => {
    const subjectRef = record.source_type === GOAL_PLUGIN_OBJECT_SOURCE ? parseGoalPluginObjectRef(record.source_ref) : null;
    if (subjectRef) return { binding_id: record.binding_id, goal_id: record.goal_id, subject: subjectRef, title: record.input_name, state: record.state, created_at: record.created_at,
      snapshot_digest: record.snapshot_digest };
    const version = record.source_type === GOAL_MATERIAL_SNAPSHOT_SOURCE ? parseGoalMaterialSnapshotRef(record.source_ref) : null;
    // Until it is read back, a fixed version names only itself: no path, no text.
    return version ? { binding_id: record.binding_id, goal_id: record.goal_id, subject: { kind: GOAL_MATERIAL_SNAPSHOT_SOURCE, id: record.source_ref }, title: record.input_name,
      state: record.state, created_at: record.created_at, snapshot_digest: record.snapshot_digest, readable: false } : null;
  };
  const active = () => inputs.list().map(view).filter((item): item is GoalBoundObject => !!item && item.state !== "inactive");
  const requireGoal = (goalId: string) => { if (!goalExists(goalId)) throw new ActionError("goals.not_found", "找不到这个目标"); };
  /** The fixed versions among `items`, read back as the caller: their exact reference and file, or left as they are when unreadable. */
  const restored = async (caller: ActionExecutionContext, items: GoalBoundObject[]): Promise<GoalBoundObject[]> => {
    const fixed = items.flatMap(item => { const version = item.subject.kind === GOAL_MATERIAL_SNAPSHOT_SOURCE ? parseGoalMaterialSnapshotRef(item.subject.id) : null; return version ? [version] : []; });
    if (!fixed.length) return items;
    const read = await ports.pinned(caller, fixed).catch(() => ({ items: [] }) as MaterialsPinnedResult);
    const byVersion = new Map(read.items.map(entry => [goalMaterialSnapshotRef(entry.version), entry]));
    return items.map(item => {
      const entry = item.subject.kind === GOAL_MATERIAL_SNAPSHOT_SOURCE ? byVersion.get(item.subject.id) : undefined;
      return entry?.ref ? { ...item, subject: { kind: entry.ref.subject.kind, id: entry.ref.subject.id }, ref: entry.ref, readable: true } : item;
    });
  };
  /** A fixed version, checked with the materials service as the caller before anything is written: it must be its own snapshot, readable now. */
  const bindFixed = async (caller: ActionExecutionContext, value: { goal_id: string; ref: MaterialRef; title?: string }) => {
    if (value.ref.pin.mode !== "snapshot") throw new ActionError("actions.input_invalid", "这里只收平台资料固定下来的版本；跟着原文的资料请按对象关联");
    ports.read(() => requireGoal(value.goal_id));
    const read = await ports.readMaterial(caller, value.ref);
    const version = value.ref.pin.version, locator = goalMaterialSnapshotRef(version);
    caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
    return ports.write(caller, () => {
      requireGoal(value.goal_id);
      const existing = active().find(item => item.goal_id === value.goal_id && item.subject.kind === GOAL_MATERIAL_SNAPSHOT_SOURCE && item.subject.id === locator);
      const shown = (item: GoalBoundObject) => ({ ...item, subject: { kind: value.ref.subject.kind, id: value.ref.subject.id }, ref: read.ref, readable: true });
      if (existing) return { binding: shown(existing), replayed: true };
      const record: GoalInputBindingRecord = { binding_id: crypto.randomUUID(), project_id: projectId, goal_id: value.goal_id, input_name: [...(value.title || read.title)].slice(0, 200).join(""),
        source_type: GOAL_MATERIAL_SNAPSHOT_SOURCE, source_ref: locator, snapshot_digest: read.read_revision, state: "confirmed",
        reason: "用户关联的固定资料", created_by: goalActor(caller).actor_id, created_at: new Date().toISOString() };
      inputs.register(record);
      return { binding: shown(view(record)!), replayed: false };
    });
  };
  return [
    { ...goalsInputActions.bind, handle: async (caller, input) => {
      const given = input as GoalBindInput;
      if ("ref" in given) return bindFixed(caller, given);
      const value = given;
      return ports.write(caller, () => {
        requireGoal(value.goal_id);
        const existing = active().find(item => item.goal_id === value.goal_id && item.subject.kind === value.subject.kind && item.subject.id === value.subject.id);
        if (existing) return { binding: existing, replayed: true };
        const record: GoalInputBindingRecord = { binding_id: crypto.randomUUID(), project_id: projectId, goal_id: value.goal_id, input_name: [...value.title].slice(0, 200).join(""),
          source_type: GOAL_PLUGIN_OBJECT_SOURCE, source_ref: goalPluginObjectRef(value.subject), snapshot_digest: digestOf(value.read_revision), state: "confirmed",
          reason: "用户关联的资料", created_by: goalActor(caller).actor_id, created_at: new Date().toISOString() };
        inputs.register(record);
        return { binding: view(record)!, replayed: false };
      });
    } },
    { ...goalsInputActions.confirm, handle: (caller, input) => {
      const value = input as { goal_id: string; source: { kind: "feed_item"; id: string }; name: string; snapshot_digest: string; reason: string };
      if (!goalExists(value.goal_id)) throw new ActionError("goals.not_found", "找不到这个目标");
      const kept = CONFIRMED_SOURCES[value.source.kind];
      const locator = `${kept.locator}${value.source.id}`;
      const view = (record: GoalInputBindingRecord) => confirmedView(record, { kind: value.source.kind, id: value.source.id });
      const existing = inputs.list().find(record => record.goal_id === value.goal_id && record.source_type === kept.source_type
        && record.source_ref === locator && record.state !== "inactive");
      const person = personAsked(caller, value.source.kind);
      // The person's confirmation is not answered with someone else's proposal as if it were settled: accepting it is its own step.
      if (existing?.state === "proposed" && person) throw new ActionError("goals.input_proposed", "这条来源已被提议为输入，等你认可；请在目标的输入里认可或移除它");
      if (existing) return { binding: view(existing), replayed: true };
      // The person decides what a Goal took as input, also through the source owner's action they called (`personAsked`); everyone else proposes.
      const record: GoalInputBindingRecord = { binding_id: `${kept.receipt}${crypto.randomUUID()}`, project_id: projectId, goal_id: value.goal_id,
        input_name: [...value.name].slice(0, 200).join(""), source_type: kept.source_type, source_ref: locator, snapshot_digest: value.snapshot_digest,
        state: person ? "confirmed" : "proposed",
        reason: value.reason, created_by: goalActor(caller).actor_id, created_at: new Date().toISOString() };
      inputs.register(record);
      return { binding: view(record), replayed: false };
    } },
    { ...goalsInputActions.accept, handle: (_caller, input) => {
      const value = input as { goal_id: string; binding_id: string };
      if (!goalExists(value.goal_id)) throw new ActionError("goals.not_found", "找不到这个目标");
      const find = () => inputs.list().find(item => item.binding_id === value.binding_id && item.goal_id === value.goal_id);
      const found = find(), source = found && keptSource(found);
      if (!found || !source) throw new ActionError("goals.not_found", "找不到这条输入");
      if (found.state === "inactive") throw new ActionError("goals.input_released", "这条输入已经移除，不能再认可");
      if (found.state === "proposed") {
        if (!inputs.accept) throw new ActionError("actions.unavailable", "当前环境不能认可输入");
        inputs.accept(found.binding_id);
      }
      // Read again: a call that came in between may have settled it the other way.
      const settled = find();
      if (!settled || settled.state === "inactive") throw new ActionError("goals.input_released", "这条输入已经移除，不能再认可");
      return { binding: confirmedView(settled, source), replayed: found.state !== "proposed" };
    } },
    { ...goalsInputActions.release, handle: (caller, input) => {
      const value = input as { goal_id: string; binding_id: string };
      const found = inputs.list().find(item => item.binding_id === value.binding_id && item.goal_id === value.goal_id);
      const bound = found?.source_type === GOAL_PLUGIN_OBJECT_SOURCE || found?.source_type === GOAL_MATERIAL_SNAPSHOT_SOURCE;
      if (!found || (!bound && !keptSource(found))) throw new ActionError("goals.not_found", "找不到这条输入");
      // The person decides what a Goal took as input: others withdraw what they proposed, and only the person takes off a confirmed one.
      if (!bound && found.state === "confirmed" && caller.audience !== "user") throw new ActionError("goals.input_confirmed", "已确认的输入只能由用户移除");
      if (!inputs.deactivate) throw new ActionError("actions.unavailable", "当前环境不能移除输入");
      return { released: inputs.deactivate(value.binding_id) };
    } },
    bindActionHandler(goalsInputActions.list, (request, caller) => bindingPage(request,
      (after, limit) => ports.read(() => inputs.list({ goal_id: request.goal_id, after, limit })),
      async rows => {
        const batch = rows.map(view).filter((item): item is GoalBoundObject => item !== null && item.state !== "inactive");
        const visible = await restored(caller, batch);
        return visible.filter(item => !request.subject || (item.subject.kind === request.subject.kind && item.subject.id === request.subject.id));
      }, caller.signal, MATERIALS_PINNED_MAX)),
  ];
}

/** Includes binding history so a file that returns to an earlier version can be reviewed again. */
function sourceReviewVersion(binding: GoalInputBindingRecord, latest: string): string {
  return createHash("sha256").update(JSON.stringify([binding.binding_id, binding.goal_id, binding.source_ref,
    binding.snapshot_digest, binding.reason, latest])).digest("hex");
}

interface GoalSourceReviewAudit extends Pick<GoalEventApplication, "recordNote" | "recordTrustedDecision"> {
  readAcceptance(caller: ActionExecutionContext, goalId: string): Promise<GoalAcceptanceReading | undefined>;
}

export function createGoalSourceReviewHandlers(projectId: string, inputs: GoalInputBindingsApi, goalExists: (goalId: string) => boolean,
  ports: Pick<GoalsInputPorts, "read" | "write" | "readMaterial">, currentDecision: () => ProjectTrustedDecision | undefined, audit: GoalSourceReviewAudit): ActionHandlerBinding[] {
  const stale = () => new ActionError("actions.conflict", "原文或这条引用已变化，请重新查看后再复核");
  const find = (goalId: string, bindingId: string, expectedOldDigest: string) => {
    const binding = inputs.list().find(row => row.binding_id === bindingId && row.goal_id === goalId && row.state === "confirmed");
    const ref = binding?.source_type === GOAL_PLUGIN_OBJECT_SOURCE ? parseGoalPluginObjectRef(binding.source_ref) : null;
    if (!binding || ref?.kind !== WORKSPACE_FILE_SUBJECT_KIND || !goalExists(goalId)) throw new ActionError("goals.not_found", "找不到待复核的来源引用");
    if (binding.snapshot_digest !== expectedOldDigest) throw stale();
    return { binding, ref };
  };
  return [
    bindActionHandler(goalEntryActions.inputsReviewSource, async ({ request_id, draft }, caller): Promise<GoalSourceReviewOffer> => {
      if (caller.user_action?.source !== "web") throw new ActionError("actions.forbidden", "请在目标页面复核这条来源");
      if (!isRecord(draft) || typeof draft.goal_id !== "string" || typeof draft.expected_old_digest !== "string"
        || typeof draft.observed_new_digest !== "string" || (draft.note !== undefined && typeof draft.note !== "string")) {
        throw new ActionError("actions.input_invalid", "请先查看原文的当前版本");
      }
      const { goal_id, expected_old_digest, observed_new_digest, note } = draft;
      const { binding, ref } = ports.read(() => find(goal_id, request_id, expected_old_digest));
      const read = await ports.readMaterial(caller, { subject: ref, pin: { mode: "current", read_revision: expected_old_digest.slice(7) } });
      if (!read.comparable || read.state !== "changed" || digestOf(read.read_revision) !== observed_new_digest) throw stale();
      const base = { goal_id, binding_id: binding.binding_id, expected_old_digest, observed_new_digest, ...(note ? { note } : {}) };
      const version = sourceReviewVersion(binding, observed_new_digest);
      return { target: { subject: { kind: "goal", id: goal_id }, version }, round_id: version,
        request: { summary: binding.input_name, requirements: [], approver: { kind: "person" }, expires_at: null, choices: [
          { id: "adopt_latest", label: { key: "common.source-review.adopt" }, accepts: [], returns: [], availability: { available: true } },
          { id: "remove", label: { key: "common.source-review.remove" }, accepts: [], returns: [], availability: { available: true } },
        ] }, commands: { adopt_latest: { ...base, decision: "adopt_latest" }, remove: { ...base, decision: "remove" } } };
    }),
    bindActionHandler(goalEntryActions.inputsReviewChange, async (input, caller) => {
      const acceptance = await audit.readAcceptance(caller, input.goal_id);
      return ports.write(caller, () => {
        const proof = currentDecision();
        if (proof?.source.entry.source !== "web") throw new ActionError("actions.forbidden", "请在目标页面复核这条来源");
        const { goal_id, binding_id, expected_old_digest, observed_new_digest, decision, note } = input;
        const { binding } = find(goal_id, binding_id, expected_old_digest);
        const target = proof.review.target;
        if (!observed_new_digest || target.subject.kind !== "goal" || target.subject.id !== goal_id
          || target.version !== sourceReviewVersion(binding, observed_new_digest)) throw stale();
        if (!inputs.acknowledgeSourceChange) throw new ActionError("actions.unavailable", "当前无法保存来源复核结果");
        const nextDigest = decision === "adopt_latest" ? observed_new_digest : null;
        const outcome = nextDigest ? "人工已复核来源变更" : "人工已移除来源引用";
        const reason = `${outcome}（${proof.decided_at}）${note ? "：" + note : ""}`;
        if (!inputs.acknowledgeSourceChange(binding_id, expected_old_digest, nextDigest, reason)) throw stale();
        // The approval is paired with immutable Goal history in this transaction. Its event scope grants no further action.
        const actor_id = proof.actor_id, actor_kind = "user" as const;
        const { conversation_ref, message_ref } = proof.source.entry;
        const { event_id } = audit.recordNote({ project_id: projectId, goal_id, actor_id, actor_kind, idempotency_key: proof.decision_id,
          body: binding.input_name });
        audit.recordTrustedDecision({ project_id: projectId, goal_id, idempotency_key: proof.decision_id, scope: { event_ids: [event_id] }, acceptance,
          authority: { actor_id, actor_kind, authority_source: "web", conversation_ref, message_ref },
          conclusion: `${reason}\n${binding.input_name} (${binding_id})\n${expected_old_digest} → ${observed_new_digest}` });
        return nextDigest ? { decision: "adopt_latest" as const, binding_id, snapshot_digest: nextDigest } : { decision: "remove" as const, binding_id };
      });
    }),
  ];
}
