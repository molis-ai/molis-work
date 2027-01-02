import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalJsonText, isIsoTimestamp, isRecord, sha256Json, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import { repositoryKey } from "@molis-ai/molis-work-contracts/platform/repository-key";
import { AGENT_REVIEW_KINDS, type AgentReviewRequest, type AgentSend, type ReviewDecisionSource, type ReviewDecisionRecord, type ReviewReference, mcpToolEffect, type AgentMcpToolFacts, type AgentReviewWords, type AgentToolReviewField } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import { resolve } from "node:path";
import { capability, handsToKey, subjectKeyOf, type EffectClass, type HandsTo, type PermissionCheckRequest, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { OwnedTextRef, TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { commandFileRules, downloadsDependencies, type CommandFile, type CommandFileSlot, type CommandPlanFacts } from "./command-rules.js";

export interface ReviewDecisionControl {
  beforeEffect(): void | Promise<void>;
  assertCurrent(): void;
}

/** The Node adapter owns encrypted bytes and CAS. The decision service owns their current schema. */
export interface ReviewDecisionStorage {
  read(id: string): Promise<unknown | undefined>;
  create(id: string, value: unknown, control: ReviewDecisionControl): Promise<void>;
  /** Multi-key writes require one guarded transaction. A single-key store cannot emulate it by looping. */
  createMany?(entries: readonly { id: string; value: unknown }[], control: ReviewDecisionControl): Promise<void>;
  /** Every decision on something the person was asked with no round and no execution of its own to bring it back (`asksAlone`). */
  aloneKeys?(): Promise<{ keys: readonly string[]; incomplete: boolean }>;
  withControl<T>(control: ReviewDecisionControl, work: () => Promise<T>): Promise<T>;
}

/** Frozen presentation permits history without a live gateway or workspace. It never restores an executor. */
export interface StoredReviewDecision { readonly record: ReviewDecisionRecord; readonly request: AgentReviewRequest }

export interface ReviewDecisionEntry extends StoredReviewDecision { readonly control: ReviewDecisionControl }

export type ReviewDecisionSave =
  | ({ readonly state: "committed" } & StoredReviewDecision)
  | ({ readonly state: "conflict" } & StoredReviewDecision)
  | { readonly state: "not-saved"; readonly error: unknown }
  | { readonly state: "unknown"; readonly error: unknown };

/** Only frozen execution facts belong here. Callers project out labels, clocks and mutable SDK state. */
export function reviewProposalVersion(proposal: unknown): string {
  const canonical = canonicalJsonText(proposal);
  if (canonical === undefined) throw agentErrors.review_unreadable("Cannot read the proposal to compute its version", { key: "common.error.unavailable" });
  return createHash("sha256").update(canonical).digest("hex");
}

/** The plugin on whose page a card that asks alone stands: whoever asks, but for one of the Assistant's that stands with the plugin that keeps the times (`letChosen`). */
export const cardPage = ({ operation, plugin_id }: Pick<AgentReviewRequest, "operation" | "plugin_id">): string => operation?.kind === "hand-work" && "asked_on" in operation && operation.asked_on || plugin_id;

/** The Host's own question, not a round's and not an operation with a ledger: the decision is all that is left of it once this process ends. */
export const asksAlone = ({ run, operation }: Pick<AgentReviewRequest, "run" | "operation">): boolean => run === null && (operation?.kind === "hand-work" || operation?.kind === "external-session");

/** Version is deliberately absent: one original operation cannot get a second decision under a new version key. */
export function reviewDecisionKey(reference: Pick<ReviewReference, "owner" | "id">): string {
  return reviewProposalVersion({ owner: reference.owner, id: reference.id });
}


const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

const revision = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const date = (value: unknown): boolean => text(value) && isIsoTimestamp(value);


function source(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === "person") return text(value.actor_id) && (value.handoff === undefined || value.handoff === true);
  if (value.kind === "policy") return text(value.owner) && text(value.id) && revision(value.revision) && text(value.set_by) && date(value.set_at);
  return false;
}

function reference(value: unknown): value is ReviewReference {
  return isRecord(value) && text(value.id) && text(value.version) && isRecord(value.owner)
    && value.owner.kind === "agent-review"
    && [value.owner.project_id, value.owner.plugin_id, value.owner.install_id].every(text);
}

function decision(value: unknown): value is ReviewDecisionRecord {
  return isRecord(value) && reference(value.reference) && (value.decision === "approve" || value.decision === "reject")
    && text(value.actor_id) && date(value.decided_at) && (value.note === null || typeof value.note === "string") && source(value.source)
    && (value.source && isRecord(value.source) && value.source.kind === "person" ? value.source.actor_id === value.actor_id : true);
}

function presentation(value: unknown, record: ReviewDecisionRecord): value is AgentReviewRequest {
  return isRecord(value) && value.review_id === record.reference.id && isDeepStrictEqual(value.reference, record.reference)
    && value.project_id === record.reference.owner.project_id && value.plugin_id === record.reference.owner.plugin_id
    && date(value.requested_at)
    && isRecord(value.document) && value.document.kind === value.kind
    // A plugin's declared operation is drawn as one of the two platform shapes, whatever kind it declared (batch 109-2).
    && text(value.kind) && (AGENT_REVIEW_KINDS as readonly string[]).includes(value.kind)
    && (value.run === null ? isRecord(value.operation) && text(value.operation.operation_id)
      : isRecord(value.run) && text(value.run.session_id) && text(value.run.run_id));
}

export const REVIEW_DECISION_SCHEMA_VERSION = 1;

interface SavedDecision extends StoredReviewDecision { schema: typeof REVIEW_DECISION_SCHEMA_VERSION; submission_id: string; write_id: string }

/** One immutable encrypted fact per original operation, including its provenance. Never replays delivery. */
export class ReviewDecisionStore {
  constructor(readonly storage: ReviewDecisionStorage) {}

  async #read(key: string, owner: Pick<ReviewReference, "owner" | "id">): Promise<SavedDecision | undefined> {
    const value = await this.storage.read(key);
    return value === undefined ? undefined : this.#saved(value, key, owner);
  }

  #saved(value: unknown, key: string, owner: Pick<ReviewReference, "owner" | "id">): SavedDecision {
    if (!isRecord(value) || value.schema !== REVIEW_DECISION_SCHEMA_VERSION || !text(value.submission_id) || !text(value.write_id) || !decision(value.record)
      || reviewDecisionKey(value.record.reference) !== key || !isDeepStrictEqual(value.record.reference.owner, owner.owner)
      || value.record.reference.id !== owner.id || !presentation(value.request, value.record)) throw agentErrors.review_unreadable("Stored review decision is unreadable", { key: "workbench.agent-review.error.decision-unreadable" });
    return { schema: REVIEW_DECISION_SCHEMA_VERSION, submission_id: value.submission_id, write_id: value.write_id, record: structuredClone(value.record), request: structuredClone(value.request) };
  }

  async read(owner: Pick<ReviewReference, "owner" | "id"> & Partial<Pick<ReviewReference, "version">>, submissionId?: string): Promise<StoredReviewDecision | undefined> {
    const saved = await this.#read(reviewDecisionKey(owner), owner);
    if (submissionId !== undefined && saved?.submission_id !== submissionId) return undefined;
    if (saved && owner.version !== undefined && saved.record.reference.version !== owner.version) throw agentErrors.review_version_changed("Stored decision does not match the proposal version", { key: "workbench.agent-review.error.decision-mismatch" });
    return saved && { record: saved.record, request: saved.request };
  }

  /** Read each Host decision by its actual index key. One unavailable record leaves the rest accessible. */
  async alone(): Promise<{ decisions: StoredReviewDecision[]; incomplete: boolean }> {
    const decisions: StoredReviewDecision[] = [];
    const index = await this.storage.aloneKeys?.();
    let incomplete = index?.incomplete ?? false;
    for (const key of index?.keys ?? []) {
      try {
        const value = await this.storage.read(key);
        const owner = (value as Partial<SavedDecision> | null)?.record?.reference;
        if (!owner) { incomplete = true; continue; }
        const { record, request } = this.#saved(value, key, owner);
        if (!asksAlone(request)) { incomplete = true; continue; }
        decisions.push({ record, request });
      } catch { incomplete = true; }
    }
    return { decisions, incomplete };
  }

  withControl<T>(control: ReviewDecisionControl, work: () => Promise<T>): Promise<T> { return this.storage.withControl(control, work); }

  async save(record: ReviewDecisionRecord, request: AgentReviewRequest, control: ReviewDecisionControl): Promise<ReviewDecisionSave> {
    return (await this.saveMany([{ record, request, control }]))[0]!;
  }

  async saveMany(entries: readonly ReviewDecisionEntry[], submissionId?: string): Promise<ReviewDecisionSave[]> {
    // A replay carries the same submission id. Only this writer's token can resolve a lost return as its own commit.
    const writeId = randomUUID(), results: ReviewDecisionSave[] = [];
    let pending = entries.flatMap(({ record, request, control }, index) => {
      if (!decision(record) || !presentation(request, record)) {
        results[index] = { state: "not-saved", error: agentErrors.review_unreadable("Review decision lacks a trusted owner or source", { key: "common.error.unavailable" }) };
        return [];
      }
      const value: SavedDecision = { schema: REVIEW_DECISION_SCHEMA_VERSION, submission_id: submissionId ?? writeId, write_id: writeId,
        record: structuredClone(record), request: structuredClone(request) };
      return [{ id: reviewDecisionKey(value.record.reference), value, control, index }];
    });
    let retriedConflict = false;
    while (pending.length) {
      // A guard can fail after another owner's asynchronous preparation. Abort that transaction and remove only its refusals.
      const refused = new Map<number, unknown>();
      const assertAccepted = () => { if (refused.size) throw refused.values().next().value; };
      const control: ReviewDecisionControl = {
        beforeEffect: async () => {
          await Promise.all(pending.map(async item => {
            try { await item.control.beforeEffect(); } catch (error) { refused.set(item.index, error); }
          }));
          assertAccepted();
        },
        assertCurrent: () => {
          for (const item of pending) {
            try { item.control.assertCurrent(); } catch (error) { refused.set(item.index, error); }
          }
          assertAccepted();
        },
      };
      try {
        if (pending.length === 1) await this.storage.create(pending[0]!.id, pending[0]!.value, control);
        else if (this.storage.createMany) await this.storage.createMany(pending.map(({ id, value }) => ({ id, value })), control);
        else throw agentErrors.capability_unavailable("Decision storage cannot commit multiple records atomically", { key: "common.error.invalid" });
        for (const { index, value } of pending) results[index] = { state: "committed", record: value.record, request: value.request };
        break;
      } catch (error) {
        await Promise.all(pending.map(async ({ index, id, value }) => {
          results[index] = await this.#readBack(id, value, refused.get(index) ?? error);
        }));
        const conflict = pending.some(({ index }) => results[index]!.state === "conflict");
        if (!refused.size && (!conflict || retriedConflict)) break;
        retriedConflict ||= conflict;
        pending = pending.filter(({ index }) => !refused.has(index) && results[index]!.state === "not-saved");
      }
    }
    return results;
  }

  async #readBack(key: string, saved: SavedDecision, error: unknown): Promise<ReviewDecisionSave> {
    try {
      const current = await this.#read(key, saved.record.reference);
      if (!current) return { state: "not-saved", error };
      return { state: isDeepStrictEqual(current, saved) ? "committed" : "conflict", record: current.record, request: current.request };
    } catch (readError) { return { state: "unknown", error: readError }; }
  }
}

/**
 * What a decision on one review allows, as its execution owner derived it from the original proposal when the review was asked
 * (105-1a): the UPS target a one-time grant, a lasting allow, a standing rule or the workspace tier is checked against. It is never
 * read back from the card, whose words and flags only present the same facts.
 */
export interface ReviewPermission {
  readonly scope: PermissionScope;
  readonly subject: PermissionSubject;
  readonly capability: string;
  readonly effect: EffectClass;
  readonly mcp?: { project: string; trust?: { serverId: string; identity: string } };
  /** An action of the business directory: whose it is, the one account it goes out from, and that it is an AI's, asked because nothing takes it back. */
  readonly action?: Required<Pick<PermissionCheckRequest, "provider_id" | "by_agent">> & Pick<PermissionCheckRequest, "object">;
  /**
   * Present when the person may keep this as a lasting allow, and the only case a standing rule or the workspace tier can answer it:
   * an eligible MCP tool or a command inside the Host boundary that names no extra access (S-22), in a round without an explicit work selection.
   */
  readonly lasting?: LastingAllow;
  /**
   * The same command with another file in place of the one it names (115-2): the rules that would cover it, the narrowest first, which is the
   * one a card offers. Each is a lasting allow of its own under its own capability; none is read from the card.
   */
  readonly files?: readonly (LastingAllow & { readonly capability: string; readonly slot: CommandFileSlot })[];
  /** Only downloads dependencies from the Host's package sources: the efficient workspace answers it, and it is never kept as an allow (S-22). */
  readonly download?: true;
  /** A step on a page served from this computer (Decision 138): answered by the efficient workspace, never kept as an allow (`localPagePermission`). */
  readonly local_page?: true;
  /** A write into the round's own read-write folder, answered by the folder (spec §5.9 item 38); never kept as an allow of its own. */
  readonly byFolder?: true;
  /** One of the person's checks (S-42): only the allow they gave by turning it on answers it, never the efficient workspace. */
  readonly standing_only?: true;
}

interface LastingAllow { readonly label: string; readonly coverage: Readonly<Record<string, unknown>> }

export const projectScope = (projectId: string): PermissionScope => ({ kind: "partition", partitionId: projectId });

const reviewSubject = (pluginId: string): PermissionSubject =>
  pluginId === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", pluginUuid: pluginId };

/**
 * A file the round writes into its own project folder (`dir:write:<folder>`). `byFolder` when the folder was read-write as the Host read it
 * for the round and the round has no explicit work selection: the folder answers the write, so it is not asked (spec §5.9 item 38, user
 * 2026-12-02 and 2026-12-15).
 */
export function folderWritePermission(owner: { project_id: string; plugin_id: string }, folderId: string, byFolder: boolean): ReviewPermission {
  return { scope: projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.dirWrite(folderId), effect: "local_write",
    ...(byFolder ? { byFolder: true as const } : {}) };
}

/** D-22. Keep only required names and their types, including nested required members. Optional fields never enter the key. */
function requiredShape(root: Record<string, unknown>) {
  // JSON Schema local references can be recursive. Include each required definition once, never the whole $defs catalog.
  const references = new Map<string, unknown>();
  let resolved = true;
  function visit(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(visit);
    if (!isRecord(schema)) return schema;
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const names = Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string").sort() : [];
    const ref = schema.$ref;
    if (typeof ref === "string" && ref !== "#" && !references.has(ref)) {
      references.set(ref, null);
      let target: unknown = ref.startsWith("#/") ? root : undefined;
      for (const part of ref.slice(2).split("/")) {
        let key: string;
        try { key = decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~"); }
        catch { target = undefined; break; }
        target = isRecord(target) && Object.hasOwn(target, key) ? target[key] : undefined;
      }
      if (target === undefined) resolved = false;
      else references.set(ref, visit(target));
    }
    return {
      type: Array.isArray(schema.type) ? [...schema.type].sort() : schema.type,
      required: names.map(name => [name, visit(properties[name])]),
      items: visit(schema.items), prefixItems: visit(schema.prefixItems),
      anyOf: visit(schema.anyOf), oneOf: visit(schema.oneOf), allOf: visit(schema.allOf), ref,
    };
  }
  const shape = visit(root);
  return { shape, references: [...references], resolved };
}

/** Settings and the review card must agree on which grants still apply after a server refresh. */
export function mcpToolTarget(facts: AgentMcpToolFacts) {
  const { server, tool, connection_identity: identity } = facts;
  const required = requiredShape(facts.input_schema);
  const digest = sha256CanonicalJson([identity, required]);
  return { key: capability.mcpTool(server, `${tool}#${digest}`), resolved: required.resolved };
}

export function mcpToolPermission(owner: { project_id: string; plugin_id: string }, facts: AgentMcpToolFacts,
  rulesAllowed: boolean, trustedRead: boolean): ReviewPermission {
  const { server, tool, scope, connection_identity: identity, annotations } = facts;
  const target = mcpToolTarget(facts);
  const effect = mcpToolEffect(annotations, trustedRead);
  // Sending out and deleting are asked every time until the person says "always" of this very tool (decision 143).
  const remember = rulesAllowed && target.resolved && effect !== "read";
  return { scope, subject: reviewSubject(owner.plugin_id), capability: target.key, effect,
    mcp: { project: owner.project_id, ...(effect === "read" ? { trust: { serverId: server, identity } } : {}) },
    ...(remember ? { lasting: { label: tool, coverage: { kind: "mcp-tool", server, tool } } } : {}) };
}

const isRepositoryKey = (value: string): boolean => (value.startsWith("http://") ? repositoryKey(value) : repositoryKey(`https://${value}`)) === value;

/** The key of an answer for a send to one repository from one account. */
export const repositoryFrom = (account: string, repository: string): string => JSON.stringify([account, repository]);
/** The repository an answer's key stands for, and whether it is for a push there, which goes out from no account; none for one that is for an account as a whole. */
export function repositoryOfAnswer(object: string): { readonly repository: string; readonly pushes: boolean } | undefined {
  if (object.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(object);
      if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string" && isRepositoryKey(parsed[1])) {
        return { repository: parsed[1], pushes: false };
      }
    } catch { /* fall through */ }
    return undefined;
  }
  return isRepositoryKey(object) ? { repository: object, pushes: true } : undefined;
}

/** What an answer for a send stands for: the account and, where the action says which repository its input names (`to_repository`), that one alone. None where the input does not say it or where a folder push goes through its own review. */
function sentTo({ action: { to_repository: to } }: ActionView, account: string | undefined, input: unknown): { object?: string; place?: string } | undefined {
  if (!to) return account === undefined ? {} : { object: account };
  if (account === undefined || "folder" in to) return undefined;
  const [owner, name] = [to.owner, to.name].map(field => isRecord(input) && typeof input[field] === "string" ? input[field] : ""), repository = owner && name ? repositoryKey(`https://${to.host}/${owner}/${name}`) : undefined;
  return repository === undefined ? undefined : { object: repositoryFrom(account, repository), place: repository };
}

/**
 * One action of the business directory (decision 143): "always allow" covers that action of that provider and, where it goes out from a connected
 * account, that account alone, or the one place it goes to from there (`sentTo`). One whose decision is a record of its owner's (`requires_trusted_decision`), or that has a review of its own, is
 * asked every time.
 */
export function actionReviewPermission(owner: { project_id: string; plugin_id: string }, view: ActionView, account: string | undefined, rulesAllowed: boolean, input?: unknown): ReviewPermission {
  const { action, capability_id, provider } = view, to = sentTo(view, account, input), object = to ? to.object : account, of = { provider_id: provider.provider_id, capability_id, ...(object === undefined ? {} : { object }), ...(to?.place === undefined ? {} : { place: to.place }) };
  return { scope: action.scope === "home" ? { kind: "home" } : projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.action(capability_id), effect: action.effect,
    action: { provider_id: of.provider_id, ...(object === undefined ? {} : { object }), by_agent: { undoable: false } },
    ...(rulesAllowed && to && !action.requires_trusted_decision && !action.agent_scenario?.review ? { lasting: { label: action.title, coverage: { kind: "action", ...of } } } : {}) };
}

/** The key a lasting allow of this is kept under: an action's names its provider, and the account it was given for. */
export const keptUnder = ({ action, capability: name }: ReviewPermission): string =>
  action ? capability.actionOf(action.provider_id, name.slice(capability.action("").length), action.object) : name;

/** One name for what may be answered with others of its kind; none for a proposal that has a review of its own, or whose owner decides it one by one. */
export const askedAlike = (permission: ReviewPermission | undefined): string | undefined =>
  permission?.lasting && (permission.action || permission.mcp) ? reviewProposalVersion([subjectKeyOf(permission.subject), keptUnder(permission)]) : undefined;

/** A command as the runtime published it for review (the SDK's `CommandReview`), with the round's original execution root. */
interface CommandFacts extends CommandPlanFacts {
  readonly timeoutMs: number;
  readonly escalate: boolean;
  readonly grants?: unknown;
}

/**
 * One exact command plan. Running outside the sandbox and the extra access it names are part of the key, so an allow of the plain
 * command never covers them (S-22); such a command has no `lasting`, and is approved for this once only, except that a dependency download is
 * answered by the efficient workspace. `file` is the one workspace file the command names (`commandFile`), which a rule may let change.
 */
export function commandPermission(owner: { project_id: string; plugin_id: string }, command: CommandFacts, rulesAllowed: boolean, file?: CommandFile): ReviewPermission {
  const digest = sha256Json([
    command.executable, command.argv, command.cwd, command.workspacePath ?? null, command.envAllowlist, command.timeoutMs,
    command.background === true, command.outlivesRun === true, command.escalate, command.grants ?? null,
  ]).slice(0, 32);
  const inBoundary = !command.escalate && command.grants === undefined;
  const coverage = { kind: "command", command: command.executable, args: [...command.argv], cwd: command.workspacePath ? resolve(command.workspacePath, command.cwd) : command.cwd || "." };
  const label = (argv: readonly string[]) => [command.executable, ...argv].join(" ").slice(0, 120);
  const files = inBoundary && rulesAllowed ? commandFileRules(command, file).map(rule => ({ ...rule, coverage: { ...coverage, file: rule.slot },
    label: label(command.argv.map((value, index) => index === rule.slot.argument ? `${rule.slot.directory}/*${rule.slot.suffix}` : value)) })) : [];
  return {
    scope: projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.exec(`cmd:${digest}`), effect: "exec",
    ...(inBoundary && rulesAllowed ? { lasting: { label: label(command.argv), coverage } } : {}),
    ...(files.length ? { files } : {}),
    ...(rulesAllowed && !command.escalate && downloadsDependencies(command, command.grants) ? { download: true as const } : {}),
  };
}

/**
 * Operating a site or an application (the original surface subject): the site's origin or the application's id is the subject, so
 * the grant covers that site or app for any AI in the Home. An upload sends a file out and is its own capability.
 */
export function surfacePermission(subject: { surface: string; action: string; scope: string }, appRulesAllowed: boolean): ReviewPermission | undefined {
  if (subject.surface === "browser") {
    let url: URL;
    try { url = new URL(subject.scope); } catch { return undefined; }
    if (url.protocol !== "http:" && url.protocol !== "https:" || url.origin !== subject.scope) return undefined;
    return { scope: { kind: "home" }, subject: { kind: "browser", origin: url.origin }, effect: "external_send",
      capability: subject.action === "upload" ? "operate:surface:upload" : capability.operateSurface };
  }
  if (subject.surface !== "desktop") return undefined;
  return { scope: { kind: "home" }, subject: { kind: "desktop_app", bundleId: subject.scope }, effect: "external_send",
    capability: appRulesAllowed ? capability.operateSurface : "operate:surface:once" };
}

/**
 * A step of a round on a page served from this computer, such as the one it is changing (Decision 138). It is under the same choice as the
 * commands that serve such a page: the project's efficient workspace answers it and the cautious tier asks (S-surface-round).
 */
export function localPagePermission(owner: { project_id: string; plugin_id: string }): ReviewPermission {
  return { scope: projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.exec("local-page"), effect: "exec", local_page: true };
}

/**
 * Handing a part of the work to another plugin, or to another AI tool on this computer (S-agent-handover): asked at every hand-out until the person
 * lets this plugin's AI, in this project, do it for good. Asked as something sent out, so nothing but that lasting allow ever answers it.
 */
export function handWorkPermission(owner: { project_id: string; plugin_id: string }, to: HandsTo): ReviewPermission {
  return { scope: projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.handWork(handsToKey(to)), effect: "external_send",
    lasting: { label: to.title, coverage: { kind: "hand-work", to: handsToKey(to) } } };
}

/** Whether the person lets it for good now. In the tick it is asked in: a withdrawn one lets nothing more out (C-09). */
export function mayHandWork(permissions: Pick<UnifiedPermissionService, "check">, owner: { project_id: string; plugin_id: string }, to: HandsTo): boolean {
  const { scope, subject, capability: name, effect } = handWorkPermission(owner, to);
  const decision = permissions.check({ scope, subject, capability: name, effect, caller: { principal: subject.kind === "plugin" ? { kind: "plugin", plugin_uuid: subject.pluginUuid } : { kind: "assistant" }, project_id: owner.project_id } });
  return decision.verdict === "allow" && decision.via === "persistent_grant";
}

/**
 * Sending to one repository (decision 143 ⑤): that action, for that repository alone, kept for the AI that asks. Only that lasting allow answers it. `place`:
 * the repository as the person reads it.
 */
export function sendPermission(project_id: string, { plugin_id, provider_id, capability_id, object, place }: AgentSend): ReviewPermission {
  return { scope: projectScope(project_id), subject: reviewSubject(plugin_id), capability: capability.action(capability_id), effect: "external_send",
    action: { provider_id, object, by_agent: { undoable: false } }, lasting: { label: place, coverage: { kind: "action", provider_id, capability_id, object, place } } };
}

/** Who answers no for the person in work a time they set gave out (`asksNobody`): the platform, in no rule of theirs. */
export const NOBODY_ASKED = "agent.nobody-asked";
export const nobodyAsked = (now: Date = new Date()): Extract<ReviewDecisionSource, { kind: "policy" }> => ({ kind: "policy", owner: NOBODY_ASKED, id: "scheduled-work", revision: 1, set_by: "molis-work", set_at: now.toISOString() });

/** Anything else a person approves once: the review kind itself, in the project the review belongs to. */
export function reviewKindPermission(request: { project_id: string; plugin_id: string; kind: string }): ReviewPermission {
  return { scope: projectScope(request.project_id), subject: reviewSubject(request.plugin_id), capability: capability.action(`review:${request.kind}`), effect: "external_send" };
}

export function reviewText(key: `workbench.assistant-review.${string}`, args?: TextArgs): OwnedTextRef {
  return { owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) };
}

const FIELD_KEYS = {
  "selection-scope": "workbench.assistant-review.field.selection-scope",
  "selected-content": "workbench.assistant-review.field.selected-content",
  "source": "workbench.assistant-review.field.source",
  "parent": "workbench.assistant-review.field.parent",
  "section": "workbench.assistant-review.field.section",
  "file-type": "workbench.assistant-review.field.file-type",
  site: "workbench.assistant-review.field.site",
  app: "workbench.assistant-review.field.app",
  action: "workbench.assistant-review.field.action",
  detail: "workbench.assistant-review.field.detail",
  warning: "workbench.assistant-review.field.warning",
  content: "workbench.assistant-review.field.content",
  effect: "workbench.assistant-review.field.effect",
  cost: "workbench.assistant-review.field.cost",
  "exact-arguments": "workbench.assistant-review.field.exact-arguments",
  capability: "workbench.assistant-review.field.capability",
  provider: "workbench.assistant-review.field.provider",
  arguments: "workbench.assistant-review.field.arguments",
  "hand-to": "workbench.assistant-review.field.hand-to",
  "hand-way": "workbench.assistant-review.field.hand-way",
  "hand-folder": "workbench.assistant-review.field.hand-folder",
  "hand-said": "workbench.assistant-review.field.hand-said",
  "hand-skill": "workbench.assistant-review.field.hand-skill",
  "hand-task": "workbench.assistant-review.field.hand-task",
  "hand-sends": "workbench.assistant-review.field.hand-sends",
  "hand-done": "workbench.assistant-review.field.hand-done",
  "hand-look": "workbench.assistant-review.field.hand-look",
  "hand-given": "workbench.assistant-review.field.hand-given",
  "hand-material": "workbench.assistant-review.field.hand-material",
  "hand-tool": "workbench.assistant-review.field.warning",
} as const;

type FieldBody = Pick<AgentToolReviewField, "format" | "subject" | "opens" | "reads">
  & ({ value: string; value_text?: AgentReviewWords } | { value?: never; value_text: AgentReviewWords });

/** A field labelled with the platform's word for what it is. */
export function reviewField(key: keyof typeof FIELD_KEYS, body: FieldBody): AgentToolReviewField {
  return { key, label_text: [reviewText(FIELD_KEYS[key])], ...body };
}

/**
 * An action's contract as a round froze it, in one string: its declaration and operation, keys in a fixed order. A suggestion
 * records it, and running the suggestion later compares it with the action as the directory offers it then.
 */
export function actionDigest(view: Pick<ActionView, "action" | "operation">): string {
  return sha256CanonicalJson({ operation: view.operation, action: view.action }, "omit");
}
