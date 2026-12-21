import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { selectedMailbox } from "./connectors/oauth.js";
import {
  readHeldSecretMaterialInMemory,
  stagePreparedHeldSecretReference,
  type PreparedHeldSecretInMemory,
} from "./context-onboarding-documents.js";
import { includedContextFiles } from "./context-onboarding-sources.js";
import type {
  ContextJourney,
  ContextModelFailureKind,
  ContextReference,
  ContextSource,
  HeldSecretMaterial,
  SecretSendDecision,
} from "./context-onboarding-store.js";

/** Classifies model/provider failures into actionable categories from structured facts (`ONB-41`, `C9`). */
export function classifyContextModelFailure(error: unknown, needsModel = false): ContextModelFailureKind {
  if (needsModel) return "auth";
  const rec = error && typeof error === "object"
    ? error as { code?: unknown; status?: unknown; statusCode?: unknown; name?: unknown; details?: { reason?: unknown }; recovery?: unknown; kind?: unknown }
    : null;
  const status = typeof rec?.status === "number" ? rec.status : typeof rec?.statusCode === "number" ? rec.statusCode : undefined;
  if (status === 401 || status === 403) return "auth";
  if (status === 429 || status === 402) return "rate_limit";
  const code = typeof rec?.details?.reason === "string" && rec.details.reason.startsWith("model_provider.") ? rec.details.reason : rec?.code;
  switch (code) {
    case "actions.model_required":
    case "model_provider.key_rejected":
    case "model_provider.permission_denied":
    case "model_provider.keyless_remote":
    case "invalid_api_key": return "auth";
    case "actions.rate_limited":
    case "model_provider.rate_limited":
    case "model_provider.quota_exhausted":
    case "rate_limit_exceeded":
    case "insufficient_quota": return "rate_limit";
    case "model_provider.response_invalid":
    case "MODEL_STRUCTURED_INVALID":
    case "agent.inference.empty": return "invalid_output";
    case "actions.timeout":
    case "model_provider.timed_out":
    case "ETIMEDOUT":
    case "UND_ERR_HEADERS_TIMEOUT": return "timeout";
    case "model_provider.unreachable":
    case "ECONNREFUSED":
    case "ENOTFOUND":
    case "ECONNRESET":
    case "EAI_AGAIN":
    case "ENETUNREACH": return "connection";
    case "onboarding.context.notes_not_shorter":
    case "model_provider.context_overflow":
    case "context_length_exceeded": return "context_limit";
  }
  if (rec?.name === "AbortError" || rec?.name === "TimeoutError" || rec?.kind === "timeout") return "timeout";
  if (rec?.kind === "rate_limited") return "rate_limit";
  if (rec?.recovery === "adjust_materials") return "context_limit";
  return "unknown";
}

function cleanReusedReference(ref: ContextReference): ContextReference {
  const copy = { ...ref };
  delete copy.duplicate_of;
  delete copy.used_in_summary;
  return copy;
}

/** Retains staged upload digests and unchanged already-read file references across scope edits (`ONB-36`, `ONB-40`, `C6`, `C7`). */
export function mergeSourceIncrementally(previous: ContextSource | undefined, next: ContextSource): ContextSource {
  if (!previous) {
    const firstDigests: Record<string, string> = { ...(next.staged_digests ?? {}) };
    for (const item of next.files ?? []) {
      if (item.staged) firstDigests[item.path] = item.staged;
    }
    return Object.keys(firstDigests).length ? { ...next, staged_digests: firstDigests } : next;
  }
  const mergedDigests: Record<string, string> = { ...(previous.staged_digests ?? {}), ...(next.staged_digests ?? {}) };
  for (const item of [...(previous.files ?? []), ...(next.files ?? [])]) {
    if (item.staged) mergedDigests[item.path] = item.staged;
  }
  for (const r of [...(previous.references ?? []), ...(previous.reused_references ?? [])]) {
    if (r.original?.sha256) mergedDigests[r.path] ??= r.original.sha256;
  }
  const prevMeta = new Map((previous.metadata?.files ?? []).map(f => [f.path, f]));
  if (next.metadata) {
    const nextMeta = new Map(next.metadata.files.map(f => [f.path, f]));
    for (const p of Object.keys(mergedDigests)) {
      const nf = nextMeta.get(p);
      const pf = prevMeta.get(p);
      if (!nf || (pf && (pf.size !== nf.size || pf.modified_ms !== nf.modified_ms))) {
        delete mergedDigests[p];
      }
    }
  }
  const withDigests = Object.keys(mergedDigests).length ? { ...next, staged_digests: mergedDigests } : next;
  const scope = (s: ContextSource) => JSON.stringify([s.path, s.files, s.text, s.url, s.service_id, s.connection_id, s.days, s.metadata?.files, s.excluded]);
  if (scope(previous) === scope(next)) {
    return { ...previous, ...withDigests };
  }
  if (next.kind === "browser" || next.kind === "mail" || (previous.path && next.path && previous.path !== next.path)) {
    return withDigests;
  }
  const knownRefs = [
    ...(previous.references ?? []),
    ...(previous.reused_references ?? []),
    ...(previous.reading?.references ?? []),
  ];
  if (!knownRefs.length) return withDigests;
  if (withDigests.metadata) {
    const targets = includedContextFiles(withDigests);
    const matched: ContextReference[] = [];
    let allMatched = targets.length > 0;
    for (const t of targets) {
      const digest = withDigests.staged_digests?.[t.path];
      const pf = prevMeta.get(t.path);
      const unchangedMeta = !pf || (pf.size === t.size && pf.modified_ms === t.modified_ms);
      const found = unchangedMeta ? knownRefs.find(r => r.path === t.path && (digest ? r.original.sha256 === digest : r.original.size_bytes === t.size)) : undefined;
      if (found) matched.push(cleanReusedReference(found));
      else allMatched = false;
    }
    const keptIssues = (previous.issues ?? []).filter(iss => targets.some(t => t.path === iss.path));
    const keptSecrets = (previous.held_secrets ?? []).filter(h => targets.some(t => t.path === h.path));
    if (allMatched && keptSecrets.length === 0 && keptIssues.length === 0) {
      return { ...withDigests, references: matched, issues: [], skipped: 0, files: undefined, reused_references: undefined };
    }
    if (matched.length > 0 || keptSecrets.length > 0) {
      return {
        ...withDigests,
        ...(matched.length > 0 ? { reused_references: matched } : {}),
        ...(keptSecrets.length > 0 ? { held_secrets: keptSecrets } : {}),
      };
    }
    return withDigests;
  }
  if (withDigests.files?.length) {
    const matched: ContextReference[] = [];
    let allMatched = true;
    for (const f of withDigests.files) {
      const found = f.staged ? knownRefs.find(r => r.path === f.path && r.original.sha256 === f.staged) : undefined;
      if (found) matched.push(cleanReusedReference(found));
      else allMatched = false;
    }
    if (allMatched) {
      return { ...withDigests, references: matched, issues: [], skipped: 0, files: undefined, reused_references: undefined };
    }
    if (matched.length > 0) return { ...withDigests, reused_references: matched };
  }
  return withDigests;
}

export function readScopePathTags(home: string, sources: readonly ContextSource[]): string[] {
  const out: string[] = [];
  for (const s of sources) {
    if (!s.selected) continue;
    if (s.kind === "mail") {
      if (s.connection_id || s.references?.length || s.issues?.length || s.held_secrets?.length) {
        const driver = selectedMailbox(home, s);
        const label = driver?.title ?? s.service_id ?? readWorkbenchText("workbench.context-onboarding.scope.mailbox-fallback");
        out.push(`mail:${readWorkbenchText("workbench.context-onboarding.scope.mail-window", undefined, textArgs({ label, days: String(s.days === 7 ? 7 : 30) }))}`);
      }
    } else if (s.kind === "browser") {
      if (s.text?.trim() || s.references?.length) {
        out.push(`browser:${readWorkbenchText("workbench.context-onboarding.source.browser-file")}`);
      }
    } else if (s.metadata) {
      for (const f of includedContextFiles(s)) out.push(`${s.kind}:${f.path}`);
    } else if (s.files?.length) {
      for (const f of s.files) out.push(`${s.kind}:${f.path}`);
    } else if (s.references?.length || s.held_secrets?.length || s.issues?.length) {
      const seen = new Set<string>();
      for (const p of [
        ...(s.references ?? []).map(r => r.path),
        ...(s.held_secrets ?? []).map(h => h.path),
        ...(s.issues ?? []).map(iss => iss.path),
      ]) {
        if (!p || seen.has(p)) continue;
        seen.add(p);
        out.push(`${s.kind}:${p}`);
      }
    }
  }
  return out;
}

/** Computes the incremental scope delta card payload (`ONB-40`, `ONB-42`, `C7`). */
export function computeScopeDelta(home: string, journey: ContextJourney): ContextJourney["scope_delta"] {
  const prev = journey.last_read_paths;
  if (!prev?.length) return null;
  const prevSet = new Set(prev);
  const current = readScopePathTags(home, journey.sources);
  const currSet = new Set(current);
  const stripKind = (tag: string) => tag.slice(tag.indexOf(":") + 1);
  const added = current.filter(t => !prevSet.has(t)).map(stripKind);
  const removed = prev.filter(t => !currSet.has(t)).map(stripKind);
  const reused = current.filter(t => prevSet.has(t)).length;
  if (!added.length && !removed.length && !journey.summary && !journey.stale_summary) return null;
  return {
    added: added.slice(0, 20),
    added_count: added.length,
    removed: removed.slice(0, 20),
    removed_count: removed.length,
    reused,
  };
}

/** Deduplicates identical extracted text across overlapping sources while tagging duplicate copies (`ONB-35`). */
export function deduplicateSelectedReferences(selectedSources: readonly ContextSource[]): ContextReference[] {
  const seenContent = new Map<string, ContextReference>();
  const unique: ContextReference[] = [];
  for (const source of selectedSources) {
    for (const ref of source.references ?? []) {
      // Identical transcripts from distinct selected sessions still have different owners and message positions.
      const contentDigest = `${ref.text.sha256}:${ref.secret_mode ?? ""}:${ref.session_positions ? ref.session_key : ""}`;
      const first = seenContent.get(contentDigest);
      if (first) {
        ref.duplicate_of = first.path;
        ref.label = first.label;
      } else {
        delete ref.duplicate_of;
        const labeled = { ...ref, label: "S" + (unique.length + 1) };
        ref.label = labeled.label;
        seenContent.set(contentDigest, labeled);
        unique.push(labeled);
      }
    }
  }
  return unique;
}

/** Prepares stripped material in memory without disk or store writes so cancelled callers leave zero trace (`S-onboarding-secret-hold`). */
export async function prepareHeldSecretDecision(
  home: string,
  journey: Readonly<ContextJourney>,
  secretKey: string,
  decision: SecretSendDecision,
  signal?: AbortSignal,
): Promise<{ readonly prepared?: PreparedHeldSecretInMemory }> {
  signal?.throwIfAborted();
  let heldItem: HeldSecretMaterial | undefined;
  for (const s of journey.sources) {
    heldItem = s.held_secrets?.find(h => h.key === secretKey) ?? s.reading?.held_secrets?.find(h => h.key === secretKey);
    if (heldItem) break;
  }
  if (!heldItem || decision === "exclude") return {};
  const prepared = await readHeldSecretMaterialInMemory(home, journey.id, heldItem, decision, signal);
  signal?.throwIfAborted();
  return { prepared };
}

export async function stageHeldSecretDecision(
  home: string,
  journeyId: string,
  prepared: PreparedHeldSecretInMemory,
  assertCurrent: () => void,
): Promise<Awaited<ReturnType<typeof stagePreparedHeldSecretReference>>> {
  return stagePreparedHeldSecretReference(home, journeyId, prepared, assertCurrent);
}

/** Commits a user's `strip` | `exclude` choice to a held secret material (`C2`, `S-onboarding-secret-hold`). */
export function commitHeldSecretDecision(
  journey: ContextJourney,
  secretKey: string,
  decision: SecretSendDecision,
  staged?: Awaited<ReturnType<typeof stagePreparedHeldSecretReference>>,
): void {
  journey.secret_decisions = { ...(journey.secret_decisions ?? {}), [secretKey]: decision };
  let heldSource: ContextSource | null = null;
  for (const s of journey.sources) {
    const idx = s.held_secrets?.findIndex(h => h.key === secretKey) ?? -1;
    if (idx >= 0 && s.held_secrets) {
      s.held_secrets.splice(idx, 1);
      if (!s.held_secrets.length) s.held_secrets = undefined;
      heldSource = s;
      break;
    }
    const rIdx = s.reading?.held_secrets?.findIndex(h => h.key === secretKey) ?? -1;
    if (rIdx >= 0 && s.reading?.held_secrets) {
      s.reading.held_secrets.splice(rIdx, 1);
      heldSource = s;
      break;
    }
  }
  if (!heldSource || decision === "exclude" || !staged) return;
  if ("reference" in staged) {
    if (heldSource.references) heldSource.references.push(staged.reference);
    else if (heldSource.reading) heldSource.reading.references.push(staged.reference);
    else heldSource.references = [staged.reference];
  } else if ("issue" in staged) {
    (heldSource.issues ??= []).push(staged.issue);
    heldSource.skipped = heldSource.issues.length;
  }
}
