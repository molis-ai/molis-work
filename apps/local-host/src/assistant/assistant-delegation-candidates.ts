import { workReference } from "./assistant-service-shared.js";
import { type ActionCallContext, type ActionExecutionContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDeepStrictEqual } from "node:util";
import type { PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentDelegationActionChoice, AgentDelegationCandidate, AgentDelegationOperationScope, AgentDelegationScope } from "@molis-ai/molis-work-contracts/services/agent-host";
import { canonicalJsonText, isRecord, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { type ManifestTextResolver, providerTextOwner, type TextOwner, tryOwnedTextRef, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { MolisWorkLocalHost } from "../project-host.js";
import { directoryWordResolver } from "../ui-text-provider.js";
import { assistantActionOwners } from "./assistant-action-delegation.js";
import { actionKey, actionReference, assistantActionContext, assistantActionRows, assistantActionScope } from "./assistant-round-actions.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { assistantErrors } from "./assistant-errors.js";

type Owners = Awaited<ReturnType<typeof assistantActionOwners>>;
type Owner = NonNullable<ReturnType<Owners["owner"]>>;
type DisplayOperation = NonNullable<AgentDelegationCandidate["operations"]>[number];
type TargetValue = DisplayOperation["targets"][number]["values"][number];
type ScopeWord = (value?: TextRef) => string | undefined;
type Binding = { scope: AgentDelegationScope; operations?: readonly DisplayOperation[]; word?: ScopeWord };
type Candidate = Pick<AgentDelegationCandidate, "action" | "title" | "provider_title">;
type CandidateResolution = { candidate: Candidate; binding: Binding } | { unavailable: AgentDelegationCandidate };
type Target = { kind: string; id: string; field: string; assign(label: string): void };

class CandidateTargets {
  readonly #byKind = new Map<string, Owner | undefined>();
  readonly #read = new Map<Owner["reader"], Target[]>();
  readonly #checks = new Set<() => void>();
  constructor(private readonly owners: Owners) {}

  owner(kind: string) {
    if (!this.#byKind.has(kind)) this.#byKind.set(kind, this.owners.owner(kind));
    return this.#byKind.get(kind);
  }

  add(owner: Owner, targets: readonly Target[]): void {
    const rows = this.#read.get(owner.reader) ?? [];
    for (const target of targets) rows.push(target);
    this.#read.set(owner.reader, rows);
    this.#checks.add(owner.assertCurrent);
  }

  async read(host: MolisWorkLocalHost, context: ActionCallContext, work: StoredWork): Promise<void> {
    const project = workReference(work), client = host.actionClient(project, false);
    for (const [reader, rows] of this.#read) {
      const subjects = [...new Map(rows.map(({ kind, id }) => [JSON.stringify([kind, id]), { kind, id }])).values()];
      const fields = [...new Set(rows.map(row => row.field))];
      const properties = reader.action.input_schema.properties;
      const schema = isRecord(properties) && properties.subjects;
      const limit = isRecord(schema) && schema.maxItems;
      // Respect the owner's per-read bound (e.g. Pages). Every batch retains its original authority check.
      const batchSize = typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : subjects.length;
      const reference = actionReference(reader), caller = { ...context, permissions: reader.action.permissions, allowed_actions: [reference] };
      const values = new Map<string, PresentationValues["items"][number]>();
      for (let start = 0; start < subjects.length; start += batchSize) {
        const input = { subjects: subjects.slice(start, start + batchSize), fields };
        this.#checks.add(host.prepareActionReview(caller, reader, input, project).assertCurrent);
        const output = await client.invoke(caller, reference, input) as PresentationValues;
        for (const item of output.items) values.set(JSON.stringify([item.subject.kind, item.subject.id]), item);
      }
      for (const row of rows) {
        const item = values.get(JSON.stringify([row.kind, row.id])), title = item?.values?.[row.field];
        if (item?.state === "ok" && typeof title === "string" && title.trim()) row.assign(title);
      }
    }
  }

  assertCurrent(): void { for (const check of this.#checks) check(); }
}

function objectBinding(view: ActionView, choice: Extract<AgentDelegationActionChoice, { kind: "objects" }>, targets: CandidateTargets,
  identity: Omit<Extract<AgentDelegationScope, { kind: "action-objects" }>, "kind" | "operations">, word: ScopeWord): Binding | string {
  const declaration = view.action.delegation;
  if (!declaration || declaration === "confirmation-only") return "这项操作没有可选的对象范围";
  const operations: AgentDelegationOperationScope[] = [], display: DisplayOperation[] = [];
  const reads: Array<[Owner, Target[]]> = [];
  const targetByKey = new Map(declaration.targets.map(target => [target.key, target]));
  for (const row of choice.operations) {
    const operation = declaration.operations.find(item => item.key === row.key);
    if (!operation || row.targets.length !== operation.targets.length || new Set(row.targets.map(target => target.key)).size !== row.targets.length) return "范围必须完整列出这项操作的目标";
    const resolved: Array<[string, AgentDelegationOperationScope["targets"][string]]> = [], shown: DisplayOperation["targets"][number][] = [];
    for (const { key, ids } of row.targets) {
      const target = targetByKey.get(key);
      if (!target || !operation.targets.includes(key) || !ids.length || ids.some(id => id !== id.trim() || id === "*" || target.allowed_values && !target.allowed_values.includes(id))) return "这项操作不能授权给所选目标";
      const empty = ids.length === 1 && ids[0] === "";
      if (!empty && ids.includes("")) return "根目录或不关联需要单独选择";
      const emptyTitle = empty ? target.empty_title : undefined;
      const owner = empty ? undefined : targets.owner(target.kind), field = owner?.titleField();
      if (empty ? !word(emptyTitle) : !owner || !field) return "无法确认目标归属或名称";
      const values: Array<{ id: string; label: TargetValue["label"] }> = ids.map(id => ({ id, label: emptyTitle ?? "" }));
      if (owner && field) reads.push([owner, values.map(value => ({ kind: target.kind, id: value.id, field, assign: label => { value.label = label; } }))]);
      resolved.push([key, { owner: owner?.identity ?? null, ids }]);
      shown.push({ key, title: target.title, ...(target.title_text ? { title_text: target.title_text } : {}), values });
    }
    operations.push({ key: row.key, targets: Object.fromEntries(resolved) });
    display.push({ key: row.key, title: operation.title, ...(operation.title_text ? { title_text: operation.title_text } : {}), targets: shown });
  }
  for (const [owner, rows] of reads) targets.add(owner, rows);
  return { scope: { kind: "action-objects", ...identity, operations }, operations: display, word };
}

function scopeWords(owner: TextOwner | null, resolve: ManifestTextResolver): ScopeWord {
  return value => {
    const ref = value && owner && tryOwnedTextRef(value, owner);
    if (!ref || !("key" in ref)) return undefined;
    const title = resolve(ref, ref.fallback ?? UI_TEXT_UNAVAILABLE), actual = title.trim();
    return actual && actual !== UI_TEXT_UNAVAILABLE ? title : undefined;
  };
}

function displayOperations(operations: readonly DisplayOperation[], word: ScopeWord): DisplayOperation[] {
  return operations.map(({ title_text, ...operation }) => ({
    ...operation, title: word(title_text) ?? operation.title,
    targets: operation.targets.map(({ title_text, ...target }) => ({
      ...target, title: word(title_text) ?? target.title,
      values: target.values.map(({ id, label }) => ({ id, label: typeof label === "string" ? label : word(label) ?? UI_TEXT_UNAVAILABLE })),
    })),
  }));
}

/** Read the Assistant's real action directory once, and read names by target owner, without running the proposed action. */
export async function resolveAssistantDelegationChoices(host: MolisWorkLocalHost, store: AssistantStore, work: StoredWork,
  caller: ActionExecutionContext, choices: readonly AgentDelegationActionChoice[]) {
  const checks = new Set<() => void>(), scopes: AgentDelegationScope[] = [];
  const assertCurrent = () => { for (const check of checks) check(); };
  if (!choices.length) return { candidates: [], scopes, assertCurrent, displayCandidates: () => [] };
  const permissions = host.permissions?.service;
  if (!permissions) throw assistantErrors.authority("权限服务尚未装配，无法解析助理授权候选项");
  const base = assistantActionContext(work, { call_id: caller.call_id, locale: caller.locale, signal: caller.signal });
  const project = workReference(work);
  const metadata = await host.inspectPreparedActionMetadata(base, project);
  const context = assistantActionScope(base, assistantActionRows(metadata, base, store.disabledActions(work.actor_id), permissions));
  const catalog = await host.actionClient(project, false).discover(context);
  const owners = await assistantActionOwners(host, work, catalog), targets = new CandidateTargets(owners);
  const asked = new Map(catalog.map(view => [actionKey(actionReference(view)), view]));
  const confirmation = store.confirmAlways(work.actor_id);
  const resolve = async (choice: AgentDelegationActionChoice): Promise<CandidateResolution> => {
    const view = asked.get(actionKey(choice.action));
    const candidate = { action: choice.action, title: view?.action.title ?? "原操作", provider_title: view?.provider.title ?? "" };
    const unavailable = (reason: string): AgentDelegationCandidate => ({ ...candidate, state: "unavailable", reason });
    if (!view || view.operation !== "command" || view.action.effect === "read") return { unavailable: unavailable("这项改动目前无法授权给助理") };
    if (!view.availability.available) return { unavailable: unavailable(view.availability.reason) };
    if (confirmation.has(actionKey(choice.action)) || view.action.delegation === "confirmation-only") return { unavailable: unavailable("这项操作需要本人确认") };
    let inputJson: string | undefined;
    if (choice.kind === "exact" && view.action.delegation === undefined) {
      inputJson = canonicalJsonText(choice.input);
      if (!inputJson || !isDeepStrictEqual(JSON.parse(inputJson), choice.input)) return { unavailable: unavailable("无法核对完整操作参数") };
      if (redactSecrets(inputJson) !== inputJson) return { unavailable: unavailable("参数包含敏感内容，这项操作需要本人逐次确认") };
      try {
        const mcp = await host.connectorMcp?.holdTool(view);
        if (mcp) {
          const original = host.prepareActionReview({ ...context, permissions: view.action.permissions }, view, choice.input, project);
          const policy = store.policies.hold(work.actor_id, actionKey(choice.action), true);
          checks.add(() => {
            original.assertCurrent(); mcp.assertCurrent(); policy();
            if (store.disabledActions(work.actor_id).has(actionKey(choice.action)) || store.confirmAlways(work.actor_id).has(actionKey(choice.action)))
              throw assistantErrors.action_revoked("这项操作已关闭或改为每次确认");
          });
          return { candidate, binding: { scope: { ...mcp.scope, input_json: inputJson } } };
        }
      } catch { return { unavailable: unavailable("无法核对原连接与工具的授权范围") }; }
    }
    const provider = owners.installation(view.provider);
    if (!provider) return { unavailable: unavailable("无法确认原能力提供方的安装") };
    const identity = { action: actionReference(view) };
    const assertPolicy = store.policies.hold(work.actor_id, actionKey(identity.action), true);
    const registered = () => {
      const latest = host.inspectActionMetadata(base, project).find(row => actionKey(actionReference(row)) === actionKey(identity.action));
      if (latest?.action !== view.action || latest.provider !== view.provider) throw assistantErrors.action_revoked("原能力提供方已变化，请重新查看权限范围");
    };
    const fence = () => {
      assertPolicy(); registered();
      if (store.disabledActions(work.actor_id).has(actionKey(identity.action)) || store.confirmAlways(work.actor_id).has(actionKey(identity.action))) throw assistantErrors.action_revoked("这项操作已关闭或改为每次确认");
      provider.assertCurrent();
    };
    let binding: Binding | string;
    if (choice.kind === "objects") {
      const source = await provider.text();
      const word = scopeWords(providerTextOwner(view.provider), directoryWordResolver(source?.reader ?? null, caller.locale));
      binding = objectBinding(view, choice, targets, identity, word);
    }
    else if (inputJson === undefined) binding = "请使用这项操作声明的范围";
    else {
      try {
        const held = host.prepareActionReview({ ...context, permissions: view.action.permissions }, view, choice.input, project);
        checks.add(held.assertCurrent);
        binding = { scope: { kind: "action-exact", ...identity, input_json: inputJson } };
      } catch (error) { binding = error instanceof Error ? error.message : "无法核对完整操作参数"; }
    }
    if (typeof binding === "string") return { unavailable: unavailable(binding) };
    checks.add(fence);
    return { candidate, binding };
  };
  const resolved = await Promise.all(choices.map(resolve));
  await targets.read(host, context, work);
  checks.add(() => targets.assertCurrent());
  const candidates = resolved.map((row): AgentDelegationCandidate => {
    if ("unavailable" in row) return row.unavailable;
    if (row.binding.operations?.some(operation => operation.targets.some(target => target.values.some(value => value.label === "")))) {
      return { ...row.candidate, state: "unavailable", reason: "对象已删除或当前无法核对" };
    }
    scopes.push(row.binding.scope);
    const { scope, operations } = row.binding;
    return { ...row.candidate, state: "ready", ...(operations ? { operations } : {}),
      ...(scope.kind === "action-exact" || scope.kind === "mcp-exact" ? { exact_parameters: scope.input_json } : {}) };
  });
  assertCurrent();
  // The proposal digest uses the declaration and current object names. Localize those declarations only for display.
  const displayCandidates = () => candidates.map((candidate, index) => {
    const row = resolved[index]!;
    return candidate.operations && "binding" in row && row.binding.word
      ? { ...candidate, operations: displayOperations(candidate.operations, row.binding.word) }
      : candidate;
  });
  return { candidates, scopes, assertCurrent, displayCandidates };
}
