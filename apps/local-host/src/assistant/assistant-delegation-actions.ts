import type { HostPersonEntry } from "../project-host-ports.js";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, bindActionHandler, requireSynchronous, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext, type ActionProviderRegistration, actionReasonForModel, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { AGENT_DELEGATIONS_PROVIDER_ID, agentDelegationActions, type AgentDelegationGrantInput, type AgentDelegationModeInput, type AgentDelegationNarrowInput, type AgentDelegationProjection, type AgentDelegationProposal, type AgentDelegationScope, type AgentDelegationSelection, type AgentDelegationState, type AgentDelegationSubject, type AgentDelegationUpdateInput, type AgentDelegationWorkChoice, type AgentDelegationActionChoice, type AgentDelegationCandidate, type AgentDelegationOperationScope } from "@molis-ai/molis-work-contracts/services/agent-host";
import { reviewProposalVersion, workDelegationKey, type WorkDelegationStore } from "@molis-ai/molis-work-service-agent-host";
import { assistantWorkPermission } from "./assistant-work-permissions.js";
import { assistantErrors, unavailableWords } from "./assistant-errors.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { workReference } from "./assistant-service-shared.js";
import { isDeepStrictEqual } from "node:util";
import type { PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { canonicalJsonText, isRecord, redactSecrets, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { type ManifestTextResolver, providerTextOwner, type TextOwner, t, tryOwnedTextRef, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { resolveActionLibraryWords } from "../action-words.js";
import { projectActionLocaleReaders } from "../web-mcp-action-settings.js";
import { directoryWordResolver } from "../ui-text-provider.js";
import { assistantActionOwners, assistantActionContext, assistantActionRows, assistantActionScope } from "./assistant-round-actions.js";
import { actionKey } from "./change-undos.js";

interface Ports {
  readonly host: HostPersonEntry;
  readonly works: () => AssistantStore;
  readonly permissions: () => Promise<WorkDelegationStore | undefined>;
}

const currentSelection = (state?: AgentDelegationState): AgentDelegationSelection | undefined =>
  state?.selections.find(row => row.id === state.selection_id);

function projection(store: WorkDelegationStore, subject: AgentDelegationSubject, state?: AgentDelegationState): AgentDelegationProjection {
  const row = currentSelection(state);
  return { storage_version: state?.storage_version ?? 0, lifecycle: state?.lifecycle ?? "open", cancellation_pending: store.cancellationPending(subject), selection: row ? {
    id: row.id, revision: row.revision, mode: row.mode, expires_at: row.expires_at, revoked_at: row.revoked_at,
  } : null };
}

function workAccess(ports: Ports, input: AgentDelegationWorkChoice, caller: ActionExecutionContext, prepare = false) {
  // The person through a Host entry that names their act (the settings page's work-permission entry), never a bare page call.
  const user = caller.audience === "user" && isDirectHuman(caller) && caller.user_action !== undefined;
  const agent = prepare && input.lifetime === "work" && caller.audience === "agent" && caller.principal.kind === "assistant"
    && caller.audit_actor_id === "assistant:" + input.work_id && !!caller.runtime_session_id;
  if (caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.delegated_by || !(user || agent)) throw assistantErrors.scope("Caller cannot manage work permissions", { key: "common.error.forbidden" });
  const owner = ports.works(), work = owner.get(caller.actor_id, input.work_id);
  const subject = assistantWorkPermission(work)?.subject;
  if (!subject || work.archived || work.delegated_by?.taken_back_at || subject.project_id !== caller.project_id || agent && caller.runtime_session_id !== work.session_id) {
    throw assistantErrors.scope("Work permission owner mismatch", { key: "common.error.forbidden" });
  }
  const key = workDelegationKey(subject);
  const assertCurrent = () => {
    caller.signal?.throwIfAborted();
    requireSynchronous(caller.assert_authority_current?.(), "Final authority check must be synchronous");
    const latest = owner.get(caller.actor_id, input.work_id), original = assistantWorkPermission(latest);
    if (!original || latest.archived || latest.delegated_by?.taken_back_at || workDelegationKey(original.subject) !== key || agent && caller.runtime_session_id !== latest.session_id) {
      throw assistantErrors.scope("Work permission owner changed", { key: "workbench.assistant.error.permissions-changed" });
    }
  };
  const selected: AgentDelegationSubject = input.lifetime === "work" ? subject : {
    kind: "ongoing", actor_id: subject.actor_id, project_id: subject.project_id, executor: subject.executor,
  };
  return { owner, work, subject: selected, assertCurrent };
}

async function originalPermissions(ports: Ports) {
  const store = await ports.permissions();
  if (!store) throw assistantErrors.executor_unavailable("Executor permission store unavailable", { key: "common.error.invalid" });
  return store;
}

async function proposal(ports: Ports, input: AgentDelegationProposal, caller: ActionExecutionContext, readOnly = false) {
  const access = workAccess(ports, input, caller, readOnly), store = await originalPermissions(ports);
  const state = await store.read(access.subject);
  const resolved = await resolveAssistantDelegationChoices(ports.host, access.owner, access.work, caller, input.choices);
  const assertCurrent = () => { access.assertCurrent(); resolved.assertCurrent(); };
  assertCurrent();
  const candidate_digest = reviewProposalVersion({ subject: access.subject, version: state?.storage_version ?? 0, choices: input.choices,
    scopes: resolved.scopes, candidates: resolved.candidates });
  return { store, state, access, subject: access.subject, resolved, candidate_digest, assertCurrent };
}

async function prepare(ports: Ports, input: AgentDelegationProposal, caller: ActionExecutionContext) {
  const held = await proposal(ports, structuredClone(input), caller, true);
  const candidates = caller.audience === "user" ? await held.resolved.displayCandidates() : held.resolved.modelCandidates();
  held.assertCurrent();
  return { ...projection(held.store, held.subject, held.state), candidate_digest: held.candidate_digest, candidates };
}

function changeControl(caller: ActionExecutionContext, assertCurrent: () => void) {
  return { beforeEffect: async () => { await caller.beforeEffect(); assertCurrent(); }, assertCurrent };
}

async function grant(ports: Ports, offered: AgentDelegationGrantInput, caller: ActionExecutionContext) {
  const input = structuredClone(offered), held = await proposal(ports, input, caller);
  const seen = projection(held.store, held.subject, held.state);
  if (input.expected_version !== seen.storage_version || input.candidate_digest !== held.candidate_digest) {
    throw new ActionError("actions.conflict", "Permissions or selected targets changed", { text_key: "workbench.assistant.error.targets-changed", details: { current: seen } });
  }
  if (input.mode === "automatic" ? !input.choices.length || input.choices.length !== held.resolved.scopes.length : input.choices.length !== 0) {
    throw assistantErrors.invalid("Incomplete permission selection", { key: "workbench.assistant.error.scope-required" });
  }
  const next = { mode: input.mode, expected_version: input.expected_version, scopes: held.resolved.scopes, expires_at: input.expires_at };
  const control = changeControl(caller, () => { held.assertCurrent(); held.access.owner.permissionTransitions.assertWorkPermissionTransitionFree(input.work_id); });
  const saved = held.state?.lifecycle === "ended"
    ? await held.store.reopen(held.subject, next, control) : await held.store.grant(held.subject, next, control);
  return projection(held.store, held.subject, saved);
}

export function keptScopes(current: readonly AgentDelegationScope[], selection: AgentDelegationNarrowInput["keep"]): AgentDelegationScope[] {
  const missing = () => assistantErrors.invalid("Selection exceeds the original grant", { key: "workbench.assistant.error.original-scope" });
  if (new Set(selection.map(row => row.scope_index)).size !== selection.length) throw missing();
  return selection.map(row => {
    const scope = current[row.scope_index];
    if (!scope) throw missing();
    if (!row.operations) return scope;
    if (scope.kind !== "action-objects" || new Set(row.operations.map(operation => operation.row_index)).size !== row.operations.length) throw missing();
    return { ...scope, operations: row.operations.map(operation => {
      const old = scope.operations[operation.row_index];
      if (!old || new Set(operation.targets.map(target => target.key)).size !== operation.targets.length) throw missing();
      return { key: old.key, targets: Object.fromEntries(operation.targets.map(({ key, ids }) => {
        if (!Object.hasOwn(old.targets, key)) throw missing();
        return [key, { owner: old.targets[key]!.owner, ids }];
      })) };
    }) };
  });
}

async function change(ports: Ports, offered: AgentDelegationUpdateInput | AgentDelegationModeInput | AgentDelegationNarrowInput, caller: ActionExecutionContext, operation: "change" | "settle" = "change") {
  const input = structuredClone(offered), held = workAccess(ports, input, caller), store = await originalPermissions(ports);
  const state = await store.read(held.subject), row = currentSelection(state);
  const control = changeControl(caller, () => { held.assertCurrent(); held.owner.permissionTransitions.assertWorkPermissionTransitionFree(input.work_id); });
  // Only `grant` retains strict `storage_version` CAS (Decision 88 / P1-06). Narrowing, revoking, tightening mode, and settling
  // apply against the active selection's live state (still enforcing `row.id` match and strict scope-subset / mode-rank rules).
  if (!state || !row || row.id !== input.id) {
    throw new ActionError("actions.conflict", "Work permissions changed", { text_key: "workbench.assistant.error.permissions-changed", details: { current: projection(store, held.subject, state) } });
  }
  const token = { expected_version: state.storage_version, id: row.id, revision: row.revision };
  if (operation === "settle") return projection(store, held.subject, await store.settle(held.subject, { token, control }));
  if (!("mode" in input)) return projection(store, held.subject, await store.revoke(held.subject, token, control));
  const { scopes, expires_at } = "keep" in input ? { scopes: keptScopes(row.scopes, input.keep), expires_at: input.expires_at }
    : { scopes: row.scopes, expires_at: row.expires_at };
  return projection(store, held.subject, await store.narrow(held.subject, token, { scopes, expires_at, mode: input.mode }, control));
}

export function assistantDelegationProvider(ports: Ports): ActionProviderRegistration {
  const { prepare: read, grant: save, narrow, revoke, mode, settle } = agentDelegationActions;
  return { provider: { provider_id: AGENT_DELEGATIONS_PROVIDER_ID, kind: "system", title: "工作权限", title_text: { owner: "workbench", key: "workbench.provider.agent-delegations" } }, definitions: Object.values(agentDelegationActions),
    handlers: [bindActionHandler(read, (input, caller) => prepare(ports, input, caller)), bindActionHandler(save, (input, caller) => grant(ports, input, caller)),
      bindActionHandler(narrow, (input, caller) => change(ports, input, caller)), bindActionHandler(revoke, (input, caller) => change(ports, input, caller)),
      bindActionHandler(mode, (input, caller) => change(ports, input, caller)), bindActionHandler(settle, (input, caller) => change(ports, input, caller, "settle"))] };
}

type Owners = Awaited<ReturnType<typeof assistantActionOwners>>;

type Owner = NonNullable<ReturnType<Owners["owner"]>>;

type DisplayOperation = NonNullable<AgentDelegationCandidate["operations"]>[number];

type TargetValue = DisplayOperation["targets"][number]["values"][number];

type ScopeWord = (value?: TextRef) => string | undefined;

type Binding = { scope: AgentDelegationScope; operations?: readonly DisplayOperation[]; word?: ScopeWord };

type Candidate = Pick<AgentDelegationCandidate, "action" | "title" | "provider_title">;

const explanations = {
  "scope-unavailable": () => t.text("workbench.authorization.candidate.scope-unavailable"),
  "incomplete-scope": () => t.text("workbench.authorization.candidate.incomplete-scope"),
  "invalid-target": () => t.text("workbench.authorization.candidate.invalid-target"),
  "separate-selection": () => t.text("workbench.authorization.candidate.separate-selection"),
  "unknown-target": () => t.text("workbench.authorization.candidate.unknown-target"),
  "action-unavailable": () => t.text("workbench.authorization.candidate.action-unavailable"),
  "confirmation-required": () => t.text("workbench.authorization.candidate.confirmation-required"),
  "unverified-parameters": () => t.text("workbench.authorization.candidate.unverified-parameters"),
  "sensitive-parameters": () => t.text("workbench.authorization.candidate.sensitive-parameters"),
  "connection-unverified": () => t.text("workbench.authorization.candidate.connection-unverified"),
  "provider-unverified": () => t.text("workbench.authorization.candidate.provider-unverified"),
  "declared-scope-required": () => t.text("workbench.authorization.candidate.declared-scope-required"),
};

type Refusal = { reason: string; explain: () => string };

const refusal = (reason: keyof typeof explanations): Refusal => ({ reason, explain: explanations[reason] });

type CandidateResolution = { candidate: Candidate } & ({ binding: Binding } | Refusal);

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

  async read(host: HostPersonEntry, context: ActionCallContext, work: StoredWork): Promise<void> {
    const project = workReference(work), client = host.actionClient(project, false);
    for (const [reader, rows] of this.#read) {
      const subjects = [...new Map(rows.map(({ kind, id }) => [JSON.stringify([kind, id]), { kind, id }])).values()];
      const fields = [...new Set(rows.map(row => row.field))];
      const properties = reader.action.input_schema.properties;
      const schema = isRecord(properties) && properties.subjects;
      const limit = isRecord(schema) && schema.maxItems;
      // Respect the owner's per-read bound (e.g. Pages). Every batch retains its original authority check.
      const batchSize = typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : subjects.length;
      const reference = actionReferenceOf(reader), caller = { ...context, permissions: reader.action.permissions, allowed_actions: [reference] };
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
  identity: Omit<Extract<AgentDelegationScope, { kind: "action-objects" }>, "kind" | "operations">, word: ScopeWord): Binding | Refusal {
  const declaration = view.action.delegation;
  if (!declaration || declaration === "confirmation-only") return refusal("scope-unavailable");
  const operations: AgentDelegationOperationScope[] = [], display: DisplayOperation[] = [];
  const reads: Array<[Owner, Target[]]> = [];
  const targetByKey = new Map(declaration.targets.map(target => [target.key, target]));
  for (const row of choice.operations) {
    const operation = declaration.operations.find(item => item.key === row.key);
    if (!operation || row.targets.length !== operation.targets.length || new Set(row.targets.map(target => target.key)).size !== row.targets.length) return refusal("incomplete-scope");
    const resolved: Array<[string, AgentDelegationOperationScope["targets"][string]]> = [], shown: DisplayOperation["targets"][number][] = [];
    for (const { key, ids } of row.targets) {
      const target = targetByKey.get(key);
      if (!target || !operation.targets.includes(key) || !ids.length || ids.some(id => id !== id.trim() || id === "*" || target.allowed_values && !target.allowed_values.includes(id))) return refusal("invalid-target");
      const empty = ids.length === 1 && ids[0] === "";
      if (!empty && ids.includes("")) return refusal("separate-selection");
      const emptyTitle = empty ? target.empty_title : undefined;
      const owner = empty ? undefined : targets.owner(target.kind), field = owner?.titleField();
      if (empty ? !word(emptyTitle) : !owner || !field) return refusal("unknown-target");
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
export async function resolveAssistantDelegationChoices(host: HostPersonEntry, store: AssistantStore, work: StoredWork,
  caller: ActionExecutionContext, choices: readonly AgentDelegationActionChoice[]) {
  const checks = new Set<() => void>(), scopes: AgentDelegationScope[] = [];
  const assertCurrent = () => { for (const check of checks) check(); };
  if (!choices.length) return { candidates: [], scopes, assertCurrent, displayCandidates: async () => [], modelCandidates: () => [] };
  const permissions = host.permissions?.service;
  if (!permissions) throw assistantErrors.authority("Assistant candidate permission service missing", { key: "common.error.invalid" });
  const base = assistantActionContext(work, { call_id: caller.call_id, locale: caller.locale, signal: caller.signal });
  const project = workReference(work);
  const metadata = await host.inspectPreparedActionMetadata(base, project);
  const context = assistantActionScope(base, assistantActionRows(metadata, base, store.disabledActions(work.actor_id), permissions));
  const catalog = await host.actionClient(project, false).discover(context);
  const installed = await host.projectActionInstallations(project), owners = await assistantActionOwners({ projectActionInstallations: async () => installed, homeActionInstallations: host.homeActionInstallations }, work, catalog), targets = new CandidateTargets(owners);
  const asked = new Map(catalog.map(view => [actionKey(actionReferenceOf(view)), view]));
  const confirmation = store.confirmAlways(work.actor_id);
  const resolve = async (choice: AgentDelegationActionChoice): Promise<CandidateResolution> => {
    const view = asked.get(actionKey(choice.action));
    const candidate = { action: choice.action, title: view?.action.title ?? choice.action.capability_id, provider_title: view?.provider.title ?? "" };
    if (!view || view.operation !== "command" || view.action.effect === "read") return { candidate, ...refusal("action-unavailable") };
    if (!view.availability.available) {
      const blocked = view.availability;
      return { candidate, reason: actionReasonForModel(view.provider, blocked), explain: () => unavailableWords(blocked) };
    }
    if (confirmation.has(actionKey(choice.action)) || view.action.delegation === "confirmation-only") return { candidate, ...refusal("confirmation-required") };
    let inputJson: string | undefined;
    if (choice.kind === "exact" && view.action.delegation === undefined) {
      inputJson = canonicalJsonText(choice.input);
      if (!inputJson || !isDeepStrictEqual(JSON.parse(inputJson), choice.input)) return { candidate, ...refusal("unverified-parameters") };
      if (redactSecrets(inputJson) !== inputJson) return { candidate, ...refusal("sensitive-parameters") };
      if (view.provider.kind === "mcp" || host.connectorMcp?.hasTool(view)) return { candidate, ...refusal("confirmation-required") };
    }
    const provider = owners.installation(view.provider);
    if (!provider) return { candidate, ...refusal("provider-unverified") };
    const identity = { action: actionReferenceOf(view) };
    const assertPolicy = store.policies.hold(work.actor_id, actionKey(identity.action), true);
    const registered = () => {
      const latest = host.inspectActionMetadata(base, project).find(row => actionKey(actionReferenceOf(row)) === actionKey(identity.action));
      if (latest?.action !== view.action || latest.provider !== view.provider) throw assistantErrors.action_revoked("Action or provider changed", { key: "workbench.assistant.error.action-changed" });
    };
    const fence = () => {
      assertPolicy(); registered();
      if (store.disabledActions(work.actor_id).has(actionKey(identity.action)) || store.confirmAlways(work.actor_id).has(actionKey(identity.action))) throw assistantErrors.action_revoked("Action disabled or confirmation required", { key: "workbench.assistant.error.action-restricted" });
      provider.assertCurrent();
    };
    let binding: Binding | Refusal;
    if (choice.kind === "objects") {
      const source = await (view.provider.project_id ? installed : host.homeActionInstallations)?.text({ plugin_id: provider.pluginId, install_id: provider.installId });
      const word = scopeWords(providerTextOwner(view.provider), directoryWordResolver(source?.reader ?? null, caller.locale));
      binding = objectBinding(view, choice, targets, identity, word);
    }
    else if (inputJson === undefined) binding = refusal("declared-scope-required");
    else {
      try {
        const held = host.prepareActionReview({ ...context, permissions: view.action.permissions }, view, choice.input, project);
        checks.add(held.assertCurrent);
        binding = { scope: { kind: "action-exact", ...identity, input_json: inputJson } };
      } catch { binding = refusal("unverified-parameters"); }
    }
    if ("reason" in binding) return { candidate, ...binding };
    checks.add(fence);
    return { candidate, binding };
  };
  const resolved = await Promise.all(choices.map(resolve));
  await targets.read(host, context, work);
  checks.add(() => targets.assertCurrent());
  const candidates = resolved.map((row): AgentDelegationCandidate => {
    if ("reason" in row) return { ...row.candidate, state: "unavailable", reason: row.reason };
    if (row.binding.operations?.some(operation => operation.targets.some(target => target.values.some(value => value.label === "")))) {
      return { ...row.candidate, state: "unavailable", reason: "target-unavailable" };
    }
    scopes.push(row.binding.scope);
    const { scope, operations } = row.binding;
    return { ...row.candidate, state: "ready", ...(operations ? { operations } : {}),
      ...(scope.kind === "action-exact" ? { exact_parameters: scope.input_json } : {}) };
  });
  assertCurrent();
  // Hash the same owner declarations, original object names and parameter data for both audiences.
  // Neither display translations nor the model projection may redefine the grant.
  const views = candidates.map(({ action }) => asked.get(actionKey(action)));
  const displayCandidates = async (): Promise<AgentDelegationCandidate[]> => {
    const selected = [...new Set(views.filter(view => view !== undefined))];
    const words = resolveActionLibraryWords(selected, { host, projectReaders: await projectActionLocaleReaders(host, project), locale: caller.locale });
    assertCurrent();
    return candidates.map((candidate, index) => {
      const row = resolved[index]!, view = views[index];
      const title = view ? words.titles.get(view) ?? candidate.title : t.text("workbench.authorization.candidate.original-action");
      const provider_title = view ? words.providers.get(view) ?? candidate.provider_title : candidate.provider_title;
      if (candidate.state === "unavailable") return { ...candidate, title, provider_title,
        reason: "explain" in row ? row.explain() : t.text("workbench.authorization.candidate.target-unavailable") };
      return { ...candidate, title, provider_title, ...(candidate.operations && "binding" in row && row.binding.word
        ? { operations: displayOperations(candidate.operations, row.binding.word) } : {}) };
    });
  };
  const modelCandidates = (): AgentDelegationCandidate[] => candidates.map(({ action, state, reason, operations }, index) => ({
    action, state, title: views[index]?.action.description ?? action.capability_id, provider_title: action.provider_id,
    ...(reason !== undefined ? { reason } : {}),
    ...(operations ? { operations: operations.map(({ key, title, targets }) => ({
      key, title, targets: targets.map(({ key, title, values }) => ({ key, title, values })),
    })) } : {}),
  }));
  return { candidates, scopes, assertCurrent, displayCandidates, modelCandidates };
}
