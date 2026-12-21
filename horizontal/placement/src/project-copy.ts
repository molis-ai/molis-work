import { createHash, randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { ProjectCopyAsset, ProjectCopyIdentity, ProjectCopyOwner, ProjectCopyReference } from "@molis-ai/molis-work-contracts/services/placement";
import { canonicalJsonText, compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

const errors = defineErrorCodes("placement", {
  copy_scope: "invalid",
  copy_journal_invalid: "invalid",
  copy_journal_scope: "forbidden",
  copy_journal_conflict: "conflict",
  copy_invalid: "invalid",
  copy_unavailable: "unavailable",
  copy_stale: "conflict",
  copy_limit: "invalid",
  copy_execution_invalid: "invalid",
  copy_execution_stale: "conflict",
});

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");
const exact = (value: object, keys: readonly string[]) => Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown, max = 240): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const unique = (values: readonly string[]) => new Set(values).size === values.length;

export interface ProjectCopyIdentityInput {
  readonly operationId: string;
  readonly sourceSpaceId: string;
  readonly targetSpaceId: string;
  readonly projects: readonly { readonly id: string; readonly title: string }[];
}

/** Pure mapping for a persisted operation identity. The journal owns its durable receipt. */
export function projectCopyIdentities(input: ProjectCopyIdentityInput) {
  const { operationId, sourceSpaceId, targetSpaceId } = input;
  const projects = new Map(input.projects.map(project => [project.id, project.title]));
  if (!operationId || operationId.length > 200 || !sourceSpaceId || !targetSpaceId || sourceSpaceId === targetSpaceId ||
    !projects.size || projects.size !== input.projects.length || [...projects].some(([id, title]) =>
      !id || id === PERSONAL_SPACE_PROJECT_ID || id.length > 80 || !title.trim())) {
    throw errors.copy_scope("Invalid copy operation, space or project identity", { key: "common.error.invalid" });
  }

  function uuid(parts: readonly string[]): string {
    const hex = sha256Hex(JSON.stringify(["molis.project-copy", 1, sourceSpaceId, targetSpaceId, operationId, ...parts]));
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-8" + hex.slice(13, 16) + "-a" + hex.slice(17, 20) + "-" + hex.slice(20, 32);
  }
  function project(id: string): string {
    if (id === PERSONAL_SPACE_PROJECT_ID) return id;
    if (!projects.has(id)) throw errors.copy_scope("Project is outside the confirmed copy selection", { key: "common.error.invalid" });
    return "project-" + uuid(["project", id]);
  }
  function forProject(id: string): ProjectCopyIdentity {
    return Object.freeze({
      sourceSpaceId, targetSpaceId, sourceProjectId: id, targetProjectId: project(id),
      targetTitle: id === PERSONAL_SPACE_PROJECT_ID ? t.text("workbench.index.personal-space") : projects.get(id)!,
      project,
      id(kind: string, sourceId: string, sourceProjectId = id) {
        if (typeof kind !== "string" || !kind || kind.length > 300 || typeof sourceId !== "string" || !sourceId || sourceId.length > 240 ||
          (sourceProjectId !== PERSONAL_SPACE_PROJECT_ID && !projects.has(sourceProjectId))) {
          throw errors.copy_scope("Object is outside the confirmed copy mapping", { key: "common.error.invalid" });
        }
        return "copy_" + uuid(["asset", kind, sourceProjectId, sourceId]);
      },
    });
  }
  return { project, forProject };
}

export interface ProjectCopyPlan {
  readonly operationId: string;
  readonly sourceSpaceId: string;
  readonly targetSpaceId: string;
  readonly fingerprint: string;
  readonly projects: readonly { readonly sourceId: string; readonly targetId: string; readonly title: string }[];
  readonly assets: readonly { readonly id: string; readonly targetKey: string; readonly targetHash: string }[];
}

export interface ProjectCopyReceipt {
  readonly plan: ProjectCopyPlan;
  readonly planHash: string;
  readonly attempt: string;
  readonly applied: readonly string[];
  readonly published: readonly string[];
  readonly state: "copying" | "complete";
}

interface Journal { format: 1; spaceId: string; operations: Record<string, ProjectCopyReceipt> }

export interface ProjectCopyJournal {
  get(operationId: string): ProjectCopyReceipt | null;
  list(): readonly ProjectCopyReceipt[];
  reserve(plan: ProjectCopyPlan): ProjectCopyReceipt;
  start(operationId: string, planHash: string): { readonly attempt: string; check(): void };
  applied(operationId: string, attempt: string, assetId: string): void;
  published(operationId: string, attempt: string, projectId: string): void;
  complete(operationId: string, attempt: string): ProjectCopyReceipt;
}

const operationOf = (journal: Journal, id: string): ProjectCopyReceipt | null =>
  Object.hasOwn(journal.operations, id) ? journal.operations[id]! : null;

function planValue(input: unknown, spaceId: string): ProjectCopyPlan {
  if (!isPlainObject(input) || !exact(input, ["operationId", "sourceSpaceId", "targetSpaceId", "fingerprint", "projects", "assets"])
    || !isText(input.operationId, 200) || !isText(input.sourceSpaceId) || input.targetSpaceId !== spaceId || input.sourceSpaceId === spaceId
    || !isHash(input.fingerprint) || !Array.isArray(input.projects) || input.projects.length < 1 || input.projects.length > 100 || !Array.isArray(input.assets)) {
    throw errors.copy_journal_invalid("Invalid copy plan or target space", { key: "common.error.invalid" });
  }
  const projects = input.projects.map(value => {
    if (!isPlainObject(value) || !exact(value, ["sourceId", "targetId", "title"]) || !isText(value.sourceId, 80)
      || value.sourceId === PERSONAL_SPACE_PROJECT_ID || !isText(value.targetId, 80) || value.targetId === value.sourceId
      || typeof value.title !== "string" || !value.title.trim()) {
      throw errors.copy_journal_invalid("Invalid copy plan project mapping", { key: "common.error.invalid" });
    }
    return { sourceId: value.sourceId, targetId: value.targetId, title: value.title };
  }).sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
  const assets = input.assets.map(value => {
    if (!isPlainObject(value) || !exact(value, ["id", "targetKey", "targetHash"]) || !isText(value.id, 2500) || !isText(value.targetKey, 2000) || !isHash(value.targetHash)) {
      throw errors.copy_journal_invalid("Invalid copy plan asset mapping", { key: "common.error.invalid" });
    }
    return { id: value.id, targetKey: value.targetKey, targetHash: value.targetHash };
  }).sort((a, b) => compareCodeUnits(a.id, b.id));
  if (!unique(projects.map(p => p.sourceId)) || !unique(projects.map(p => p.targetId)) || !unique(assets.map(a => a.id))) {
    throw errors.copy_journal_invalid("Duplicate identity in copy plan", { key: "common.error.invalid" });
  }
  return { operationId: input.operationId, sourceSpaceId: input.sourceSpaceId, targetSpaceId: spaceId, fingerprint: input.fingerprint, projects, assets };
}

const planHash = (plan: ProjectCopyPlan) => sha256Hex(JSON.stringify(plan));
const RETAINED_COMPLETE_RECEIPTS = 500;
const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;

function pruneCompletedReceipts(journal: Journal): void {
  const completed = Object.entries(journal.operations).filter(([, entry]) => entry.state === "complete").map(([id]) => id);
  const excess = completed.length - RETAINED_COMPLETE_RECEIPTS;
  if (excess > 0) {
    for (const id of completed.slice(0, excess)) delete journal.operations[id];
  }
  // If still above the on-disk file safety budget, roll off oldest completed receipts while keeping every in-flight 'copying' receipt.
  const remaining = excess > 0 ? completed.slice(excess) : completed;
  let index = 0;
  while (index < remaining.length && Buffer.byteLength(JSON.stringify(journal)) > MAX_JOURNAL_BYTES) {
    delete journal.operations[remaining[index++]!];
  }
}

function readJournal(raw: string | null, spaceId: string): Journal {
  if (raw === null) return { format: 1, spaceId, operations: {} };
  if (Buffer.byteLength(raw) > MAX_JOURNAL_BYTES) throw errors.copy_journal_invalid("Copy journal exceeds the read limit", { key: "common.error.invalid" });
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw errors.copy_journal_invalid("Copy journal is not valid JSON", { key: "common.error.invalid" }); }
  if (!isPlainObject(value) || !exact(value, ["format", "spaceId", "operations"]) || value.format !== 1 || value.spaceId !== spaceId || !isPlainObject(value.operations)) {
    throw errors.copy_journal_invalid("Unexpected copy journal format or space", { key: "common.error.invalid" });
  }
  const operations: Record<string, ProjectCopyReceipt> = {};
  for (const [id, entry] of Object.entries(value.operations)) {
    if (!isPlainObject(entry) || !exact(entry, ["plan", "planHash", "attempt", "applied", "published", "state"])
      || !isText(entry.attempt) || !isHash(entry.planHash)
      || !Array.isArray(entry.applied) || !entry.applied.every(a => isText(a, 2500)) || !unique(entry.applied)
      || !Array.isArray(entry.published) || !entry.published.every(p => isText(p, 80)) || !unique(entry.published)
      || !["copying", "complete"].includes(String(entry.state))) {
      throw errors.copy_journal_invalid("Invalid copy journal entry", { key: "common.error.invalid" });
    }
    const plan = planValue(entry.plan, spaceId);
    if (plan.operationId !== id || planHash(plan) !== entry.planHash
      || entry.applied.some(a => !plan.assets.some(asset => asset.id === a))
      || entry.published.some(p => !plan.projects.some(project => project.targetId === p))
      || (entry.published.length && entry.applied.length !== plan.assets.length)
      || (entry.state === "complete" && entry.published.length !== plan.projects.length)) {
      throw errors.copy_journal_invalid("Copy journal state contradicts the confirmed plan", { key: "common.error.invalid" });
    }
    Object.defineProperty(operations, id, {
      value: { plan, planHash: entry.planHash, attempt: entry.attempt, applied: entry.applied, published: entry.published, state: entry.state },
      enumerable: true, writable: true, configurable: true,
    });
  }
  return { format: 1, spaceId, operations };
}

/** Local metadata only: identities, hashes and stages; never source bodies, credentials or execution grants. */
export function createProjectCopyJournal(
  storage: { read(): string | null; compareAndSet(expected: string | null, value: string): boolean },
  targetSpaceId: string,
  authorize: () => void,
): ProjectCopyJournal {
  if (!isText(targetSpaceId)) throw errors.copy_journal_scope("Invalid copy target space", { key: "common.error.forbidden" });
  const load = () => { authorize(); const raw = storage.read(); authorize(); return { raw, journal: readJournal(raw, targetSpaceId) }; };
  const get = (id: string) => { const found = operationOf(load().journal, id); return found ? structuredClone(found) : null; };
  const list = () => Object.values(load().journal.operations).map(entry => structuredClone(entry));
  const change = <T>(mutate: (journal: Journal) => T): T => {
    const { raw, journal } = load(), result = mutate(journal), next = JSON.stringify(journal);
    readJournal(next, targetSpaceId);
    if (Buffer.byteLength(next) > MAX_JOURNAL_BYTES) throw errors.copy_journal_invalid("Copy journal exceeds the storage limit", { key: "common.error.invalid" });
    authorize();
    if (next !== raw && !storage.compareAndSet(raw, next)) throw errors.copy_journal_conflict("Concurrent copy journal update", { key: "workbench.placement.error.copy-progress-changed" });
    authorize();
    return structuredClone(result);
  };
  const requireAttempt = (journal: Journal, id: string, attempt: string) => {
    const receipt = operationOf(journal, id);
    if (!receipt || receipt.attempt !== attempt || receipt.state !== "copying") {
      throw errors.copy_journal_conflict("Copy attempt superseded", { key: "workbench.placement.error.copy-taken-over" });
    }
    return receipt;
  };
  return {
    get,
    list,
    reserve(input) {
      const plan = planValue(structuredClone(input), targetSpaceId), digest = planHash(plan);
      return change(journal => {
        const old = operationOf(journal, plan.operationId);
        if (old) {
          if (old.planHash !== digest) throw errors.copy_journal_conflict("Cannot replace the original copy plan", { key: "workbench.placement.error.copy-request-changed" });
          return old;
        }
        const receipt: ProjectCopyReceipt = { plan, planHash: digest, attempt: randomUUID(), applied: [], published: [], state: "copying" };
        Object.defineProperty(journal.operations, plan.operationId, { value: receipt, enumerable: true, writable: true, configurable: true });
        pruneCompletedReceipts(journal);
        return receipt;
      });
    },
    start(id, digest) {
      const attempt = randomUUID();
      change(journal => {
        const receipt = operationOf(journal, id);
        if (!receipt || receipt.planHash !== digest || receipt.state !== "copying") {
          throw errors.copy_journal_conflict("Copy plan is complete or its digest changed", { key: "common.error.conflict" });
        }
        journal.operations[id] = { ...receipt, attempt };
      });
      return {
        attempt,
        check() {
          const receipt = get(id);
          authorize();
          if (!receipt || receipt.attempt !== attempt || receipt.state !== "copying") {
            throw errors.copy_journal_conflict("Copy attempt superseded", { key: "workbench.placement.error.copy-taken-over" });
          }
        },
      };
    },
    applied(id, attempt, assetId) {
      change(journal => {
        const receipt = requireAttempt(journal, id, attempt);
        if (!receipt.plan.assets.some(asset => asset.id === assetId)) throw errors.copy_journal_scope("Asset is outside the confirmed copy plan", { key: "common.error.forbidden" });
        if (!receipt.applied.includes(assetId)) journal.operations[id] = { ...receipt, applied: [...receipt.applied, assetId].sort() };
      });
    },
    published(id, attempt, projectId) {
      change(journal => {
        const receipt = requireAttempt(journal, id, attempt);
        if (receipt.applied.length !== receipt.plan.assets.length || !receipt.plan.projects.some(project => project.targetId === projectId)) {
          throw errors.copy_journal_conflict("Publishing requires all assets and a confirmed target", { key: "workbench.placement.error.copy-incomplete" });
        }
        if (!receipt.published.includes(projectId)) journal.operations[id] = { ...receipt, published: [...receipt.published, projectId].sort() };
      });
    },
    complete(id, attempt) {
      return change(journal => {
        const receipt = requireAttempt(journal, id, attempt);
        if (receipt.applied.length !== receipt.plan.assets.length || receipt.published.length !== receipt.plan.projects.length) {
          throw errors.copy_journal_conflict("Project copy is incomplete", { key: "workbench.placement.error.copy-incomplete" });
        }
        return journal.operations[id] = { ...receipt, state: "complete" };
      });
    },
  };
}

export interface ProjectCopySource { readonly ownerId: string; readonly owner: ProjectCopyOwner }
export interface ProjectCopyPreviewInput {
  readonly sourceSpaceId: string;
  readonly projectIds: readonly string[];
  /** Only owners whose existing stores have been inspected; this list is not a whole-project coverage claim. */
  readonly sources: readonly ProjectCopySource[];
  authorize(): void;
}
export interface ProjectCopyBlocker { readonly reason: "owner_unavailable" | "missing" | "unselected_project"; readonly reference: ProjectCopyReference }
export interface ProjectCopyPreviewEntry { readonly ownerId: string; readonly projectId: string; readonly asset: ProjectCopyAsset }
export interface ProjectCopyPreviewView {
  readonly sourceSpaceId: string;
  readonly fingerprint: string;
  readonly projectIds: readonly string[];
  readonly assetCount: number;
  /** Owner-portable JSON bytes. This is not a cloud quota or a measurement of external files. */
  readonly savedBytes: number;
  readonly dependencies: readonly ProjectCopyReference[];
  readonly blockers: readonly ProjectCopyBlocker[];
}
export interface ProjectCopyPreview {
  readonly view: ProjectCopyPreviewView;
  /** Re-read all selected roots and typed dependencies before returning any saved body for import. */
  confirm(fingerprint: string): readonly ProjectCopyPreviewEntry[];
}

/**
 * Complete JSON only; no getters, implicit serialization, lost fields or executable values. Returns a plain copy built from the
 * descriptors it checked, so what is serialized is what was checked: a Proxy cannot answer the check and the read differently.
 */
function completeJsonCopy(value: unknown, depth = 0): unknown {
  if (depth > 100) throw errors.copy_limit("Copy payload exceeds the nesting limit", { key: "common.error.invalid" });
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    const descriptors = Object.getOwnPropertyDescriptors(value as object), keys = Reflect.ownKeys(descriptors), length = descriptors.length!.value as number;
    if (keys.length !== length + 1 || Object.keys(value).length !== length || keys.some(key => typeof key !== "string" || (key !== "length" && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length || !descriptors[key]?.enumerable || !Object.hasOwn(descriptors[key]!, "value"))))) {
      throw errors.copy_invalid("Invalid array in copy payload", { key: "common.error.invalid" });
    }
    return Array.from({ length }, (_, index) => completeJsonCopy(descriptors[String(index)]!.value, depth + 1));
  }
  if (value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
    if (keys.some(key => typeof key !== "string" || !descriptors[key]?.enumerable || !Object.hasOwn(descriptors[key]!, "value"))) {
      throw errors.copy_invalid("Copy payload contains non-JSON fields", { key: "common.error.invalid" });
    }
    return Object.fromEntries((keys as string[]).sort().map(key => [key, completeJsonCopy(descriptors[key]!.value, depth + 1)]));
  }
  throw errors.copy_invalid("Owner supplied a non-JSON copy payload", { key: "common.error.invalid" });
}

const canonical = (value: unknown): string => canonicalJsonText(completeJsonCopy(value), "null");
const referenceKey = (ref: ProjectCopyReference) => JSON.stringify([ref.kind, ref.projectId, ref.id]);

function checkedReference(input: ProjectCopyReference): ProjectCopyReference {
  if (!input || !exact(input, ["id", "kind", "projectId"]) || typeof input.kind !== "string" || input.kind.length > 240 || !input.kind.includes(":") || !isText(input.id) || !isText(input.projectId, 80)) {
    throw errors.copy_invalid("Invalid project copy reference", { key: "common.error.invalid" });
  }
  return { kind: input.kind, id: input.id, projectId: input.projectId };
}

function capture(input: ProjectCopyPreviewInput) {
  input.authorize();
  const projects = [...input.projectIds].sort();
  if (!input.sourceSpaceId || !input.sources.length || projects.length < 1 || projects.length > 100 || !unique(projects) || projects.some(id => !isText(id, 80) || id === PERSONAL_SPACE_PROJECT_ID)) {
    throw errors.copy_invalid("Invalid project copy selection", { key: "workbench.placement.error.copy-selection" });
  }
  const byKind = new Map<string, ProjectCopySource>(), byOwner = new Map<string, ProjectCopySource>();
  for (const source of input.sources) {
    if (!source.ownerId || byOwner.has(source.ownerId)) throw errors.copy_invalid("Missing or duplicate copy owner", { key: "common.error.invalid" });
    byOwner.set(source.ownerId, source);
    if (!source.owner.kinds.length) throw errors.copy_invalid("Copy owner declares no content kinds", { key: "common.error.invalid" });
    for (const kind of source.owner.kinds) {
      if (typeof kind !== "string" || !kind.startsWith(source.ownerId + ":") || kind.length === source.ownerId.length + 1 || byKind.has(kind)) {
        throw errors.copy_invalid("Invalid or duplicate copy content kind", { key: "common.error.invalid" });
      }
      byKind.set(kind, source);
    }
  }
  const entries = new Map<string, ProjectCopyPreviewEntry>(), queue: { source: ProjectCopySource; entry: ProjectCopyPreviewEntry }[] = [];
  const dependencies = new Map<string, ProjectCopyReference>(), blockers = new Map<string, ProjectCopyBlocker>();
  let savedBytes = 0;
  const add = (source: ProjectCopySource, projectId: string, asset: ProjectCopyAsset) => {
    if (!asset || !exact(asset, ["key", "value"]) || !isText(asset.key, 2000)) throw errors.copy_invalid("Invalid copy asset key", { key: "common.error.invalid" });
    const key = JSON.stringify([source.ownerId, asset.key]), body = canonical(asset.value), old = entries.get(key);
    if (old) {
      if (old.projectId !== projectId || canonical(old.asset.value) !== body) throw errors.copy_stale("Source changed while reading copy dependencies", { key: "workbench.placement.error.preview-changed" });
      return;
    }
    savedBytes += Buffer.byteLength(body);
    const entry = { ownerId: source.ownerId, projectId, asset: { key: asset.key, value: JSON.parse(body) as unknown } };
    entries.set(key, entry);
    queue.push({ source, entry });
  };
  // Snapshot every selected project, including empty ones, so additions invalidate confirmation too.
  for (const projectId of projects) {
    for (const source of [...byOwner.values()].sort((a, b) => compareCodeUnits(a.ownerId, b.ownerId))) {
      input.authorize();
      for (const asset of source.owner.snapshot(projectId)) add(source, projectId, asset);
      input.authorize();
    }
  }
  for (let index = 0; index < queue.length; index++) {
    const { source, entry } = queue[index]!;
    input.authorize();
    for (const raw of source.owner.references(structuredClone(entry.asset))) {
      const reference = checkedReference(raw), key = referenceKey(reference);
      if (dependencies.has(key)) continue;
      dependencies.set(key, reference);
      let reason: ProjectCopyBlocker["reason"] | null = null;
      if (reference.projectId !== PERSONAL_SPACE_PROJECT_ID && !projects.includes(reference.projectId)) reason = "unselected_project";
      const target = byKind.get(reference.kind);
      if (!reason && !target) reason = "owner_unavailable";
      if (reason) { blockers.set(key, { reason, reference }); continue; }
      input.authorize();
      const asset = target!.owner.read(reference);
      input.authorize();
      if (asset === null) { blockers.set(key, { reason: "missing", reference }); continue; }
      add(target!, reference.projectId, asset);
    }
  }
  input.authorize();
  const ordered = [...entries.values()].sort((a, b) => compareCodeUnits(JSON.stringify([a.ownerId, a.asset.key]), JSON.stringify([b.ownerId, b.asset.key])));
  const refs = [...dependencies.values()].sort((a, b) => compareCodeUnits(referenceKey(a), referenceKey(b)));
  const blocked = [...blockers.values()].sort((a, b) => compareCodeUnits(referenceKey(a.reference), referenceKey(b.reference)));
  const fingerprint = sha256Hex(canonical({
    format: 1, sourceSpaceId: input.sourceSpaceId, projects,
    owners: [...byOwner.values()].map(s => ({ id: s.ownerId, kinds: [...s.owner.kinds].sort() })).sort((a, b) => compareCodeUnits(a.id, b.id)),
    entries: ordered, dependencies: refs, blockers: blocked,
  }));
  return { entries: ordered, view: { sourceSpaceId: input.sourceSpaceId, fingerprint, projectIds: projects, assetCount: ordered.length, savedBytes, dependencies: refs, blockers: blocked } };
}

/** Generic dependency closure over owner ports. It neither opens stores nor creates projects. */
export function previewProjectCopy(input: ProjectCopyPreviewInput): ProjectCopyPreview {
  const authorize = input.authorize.bind(input);
  const scope = { sourceSpaceId: input.sourceSpaceId, projectIds: [...input.projectIds], sources: input.sources.map(source => ({ ownerId: source.ownerId, owner: source.owner })), authorize };
  const saved = capture(scope);
  // The returned view contains no source bodies and cannot mutate the saved confirmation state.
  return {
    get view() { return structuredClone(saved.view); },
    confirm(fingerprint) {
      authorize();
      if (fingerprint !== saved.view.fingerprint) throw errors.copy_stale("Copy preview fingerprint mismatch", { key: "workbench.placement.error.preview-changed" });
      if (saved.view.blockers.length) throw errors.copy_unavailable("Missing dependencies prevent project copy", { key: "workbench.placement.error.copy-blocked" });
      const current = capture(scope);
      if (current.view.fingerprint !== fingerprint) throw errors.copy_stale("Project or dependencies changed after preview", { key: "workbench.placement.error.preview-changed" });
      authorize();
      return structuredClone(saved.entries);
    },
  };
}

export interface ProjectCopyExecution extends ProjectCopyIdentityInput {
  readonly fingerprint: string;
  readonly preview: ProjectCopyPreview;
  readonly sources: readonly ProjectCopySource[];
  readonly journal: ProjectCopyJournal;
  authorize(): void;
  /** Final owner write checks MUST include this attempt fence, including the owner's transaction tail. */
  target(ownerId: string, check: () => void): { owner: ProjectCopyOwner; close(): void };
  /** Stage files/reservations without publishing a visible project. Must be idempotent and recheck after waits. */
  prepareProject(project: { sourceId: string; targetId: string; title: string }, check: () => void): Promise<void>;
  /** Publish only after every selected owner's data is saved. Retry must verify/adopt the same reserved project. */
  publishProject(project: { sourceId: string; targetId: string; title: string }, check: () => void): Promise<void>;
}

/** No cloud, policy, model or Runtime calls. An interrupted owner commit is replayed with the same identities. */
export async function executeProjectCopy(input: ProjectCopyExecution): Promise<ProjectCopyReceipt> {
  const authorize = input.authorize.bind(input), journal = input.journal, target = input.target.bind(input);
  const prepareProject = input.prepareProject.bind(input), publishProject = input.publishProject.bind(input);
  authorize();
  const operationId = input.operationId, sourceSpaceId = input.sourceSpaceId, targetSpaceId = input.targetSpaceId;
  const projects = input.projects.map(project => ({ ...project })), fingerprint = input.fingerprint;
  const maps = projectCopyIdentities({ operationId, sourceSpaceId, targetSpaceId, projects }), old = journal.get(operationId);
  if (old?.state === "complete") {
    const expected = projects.map(p => ({ sourceId: p.id, targetId: maps.project(p.id), title: p.title })).sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
    if (old.plan.sourceSpaceId !== sourceSpaceId || old.plan.targetSpaceId !== targetSpaceId || old.plan.fingerprint !== fingerprint || JSON.stringify(old.plan.projects) !== JSON.stringify(expected)) {
      throw errors.copy_execution_stale("Copy request differs from the completed plan", { key: "workbench.placement.error.copy-request-changed" });
    }
    authorize();
    return old;
  }
  const sources = new Map(input.sources.map(source => [source.ownerId, source.owner]));
  if (sources.size !== input.sources.length) throw errors.copy_execution_invalid("Duplicate copy source owner", { key: "common.error.invalid" });
  const entries = input.preview.confirm(fingerprint), confirmed = input.preview.view;
  if (confirmed.sourceSpaceId !== sourceSpaceId || confirmed.fingerprint !== fingerprint || JSON.stringify([...confirmed.projectIds].sort()) !== JSON.stringify(projects.map(p => p.id).sort())) {
    throw errors.copy_execution_stale("Confirmed space or projects differ from copy preview", { key: "workbench.placement.error.preview-changed" });
  }
  const assets = entries.map(entry => {
    const source = sources.get(entry.ownerId);
    if (!source) throw errors.copy_execution_invalid("Copy source owner is missing", { key: "common.error.invalid" });
    authorize();
    const asset = source.fork(entry.asset, maps.forProject(entry.projectId));
    return { ownerId: entry.ownerId, id: JSON.stringify([entry.ownerId, entry.asset.key]), asset };
  });
  const plan: ProjectCopyPlan = {
    operationId, sourceSpaceId, targetSpaceId, fingerprint,
    projects: projects.map(p => ({ sourceId: p.id, targetId: maps.project(p.id), title: p.title })),
    assets: assets.map(entry => ({ id: entry.id, targetKey: entry.asset.key, targetHash: sha256Hex(JSON.stringify(entry.asset)) })),
  };
  // Persist the full identity plan before opening a target or staging any project.
  authorize();
  const receipt = journal.reserve(plan), lease = journal.start(operationId, receipt.planHash);
  let active = true;
  const check = () => {
    if (!active) throw errors.copy_execution_stale("Copy attempt has ended", { key: "common.error.conflict" });
    authorize();
    lease.check();
    authorize();
  };
  const targets = new Map<string, ReturnType<ProjectCopyExecution["target"]>>();
  try {
    for (const entry of assets) {
      check();
      if (!targets.has(entry.ownerId)) targets.set(entry.ownerId, target(entry.ownerId, check));
    }
    for (const project of receipt.plan.projects) {
      check();
      await prepareProject(project, check);
      check();
    }
    // Owners enforce dependency presence. Repeat only declared dependency waits; all other refusals stop intact.
    let pending = [...assets], processed = 0;
    while (pending.length) {
      const waiting: typeof pending = [];
      let progress = false;
      for (const entry of pending) {
        if (processed++ % 20 === 0) { await setImmediate(); check(); }
        check();
        try {
          const owner = targets.get(entry.ownerId)!.owner;
          await owner.prepare?.(entry.asset);
          check();
          requireSynchronous(owner.apply(entry.asset), "Copy owner must commit synchronously");
        } catch (error) {
          if (error && typeof error === "object" && "details" in error && error.details && typeof error.details === "object" && "sync_waiting" in error.details && error.details.sync_waiting === true) {
            waiting.push(entry);
            continue;
          }
          throw error;
        }
        check();
        journal.applied(operationId, lease.attempt, entry.id);
        progress = true;
      }
      if (!progress) throw errors.copy_execution_stale("Project copy is waiting for dependencies", { key: "workbench.placement.error.copy-waiting" });
      pending = waiting;
    }
    for (const project of receipt.plan.projects) {
      check();
      await publishProject(project, check);
      check();
      journal.published(operationId, lease.attempt, project.targetId);
    }
    check();
    return journal.complete(operationId, lease.attempt);
  } finally {
    active = false;
    for (const target of targets.values()) target.close();
  }
}
