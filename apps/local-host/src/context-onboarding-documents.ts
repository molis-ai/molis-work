import { createHash } from "node:crypto";
import { SECRET_TOKEN_PATTERNS } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { selectedMailbox } from "./connectors/oauth.js";
import { readsWholeByKind, readWholeMaterial } from "./material-extraction.js";
import { includedContextFiles, sessionKeyOf } from "./context-onboarding-sources.js";
import {
  contextFailure, contextOnboardingErrors, diskFull, readStagedFile, stageContextText, stageContextUpload, unreadableReason,
  type ContextJourney, type ContextModelFailureKind, type ContextReadIssue, type ContextReference, type ContextSource, type ContextSourceKind, type HeldSecretMaterial, type ImportFile, type SecretSendDecision,
} from "./context-onboarding-store.js";

/** True when a file had no suffix the reader reads by kind and was accepted by content inspection (ONB-37). */
function isRecognizedByContent(filename: string): boolean {
  return !readsWholeByKind(filename);
}

/** Stable approval key bound to `(kind, path, sha256)` so a modified file never inherits an old raw-send approval (S-onboarding-secret-hold). */
function secretMaterialKey(kind: ContextSourceKind, filePath: string, sha256: string): string {
  return createHash("sha256").update(JSON.stringify(["secret-hold", kind, filePath, sha256])).digest("hex");
}

const SECRET_FILENAME_RE = /^(?:\.env(?:\.(?!(?:example|sample|template)$).+)?|.*\.(?:pem|key|p12|pfx|keystore|jks)|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|credentials.*\.json|service[-_]account.*\.json|client_secret.*\.json|secrets?\..+|(?:.*\b)?(?:tokens?|apikeys?|credentials)(?:[._-][a-z0-9_-]+)*\.(?:json|ya?ml|toml|ini|conf|cfg|properties|txt|env)|.*\.tfstate(?:\..+)?|.*\.tfvars|\.(?:npmrc|netrc|pypirc|pgpass)|auth\.json)$/iu;
const PEM_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu;
const SECRET_TOKEN_REPLACE_RE = new RegExp(SECRET_TOKEN_PATTERNS.map(({ pattern }) => pattern.source).join("|"), "gu");
const SECRET_ASSIGNMENT_RE = /(?:^|[\s,{:/])["']?([A-Za-z0-9_.-]*(?:API[_-]?KEY|SECRET[_-]?KEY|PRIVATE[_-]?KEY|ENCRYPTION[_-]?KEY|SIGNING[_-]?KEY|MASTER[_-]?KEY|ACCESS[_-]?KEY|CLIENT[_-]?SECRET|WEBHOOK[_-]?SECRET|JWT[_-]?SECRET|SESSION[_-]?SECRET|APP[_-]?SECRET|AUTH[_-]?SECRET|COOKIE[_-]?SECRET|NEXTAUTH[_-]?SECRET|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|AUTH[_-]?TOKEN|BEARER[_-]?TOKEN|SESSION[_-]?TOKEN|BOT[_-]?TOKEN|API[_-]?TOKEN|_authToken|_password|_auth|DATABASE_URL|REDIS_URL|MONGODB_URI|PASSWORD|PASSWD|DB_PASS)|(?:[A-Za-z0-9_.-]+[_.-])?(?:SECRET|PASS(?:WORD)?|TOKEN))["']?\s*(?:=|:)\s*(?:"([^"\r\n]{4,})"|'([^'\r\n]{4,})'|([^\s"',;}{()#]{4,})(?!\s*\())/gimu;
const CREDENTIAL_URI_RE = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/[^:\s/@]+:([^@\s/]{3,})@[^\s"']+/giu;
const NETRC_PASSWORD_RE = /\bmachine\s+\S+[\s\S]{0,160}?\bpassword\s+([^\s#\r\n]{4,})/giu;
const PGPASS_LINE_RE = /^[^:\s#]+:\d+:[^:\s]+:[^:\s]+:([^\s:#]{4,})$/gmu;
const CODE_MEMBER_ACCESS_RE = /^[a-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/u;

/**
 * Inspects a file's path and extracted text for credentials or secret material before anything is staged as readable text or sent
 * to a model (`ONB-37`, `C2`, `S-onboarding-secret-hold`). Never returns secret values — only variable/token labels.
 */
export function detectMaterialSecret(filePath: string, text: string): { reason: string; previewNames: string[] } | null {
  const filename = (filePath.split("/").at(-1) ?? filePath).trim();
  const names = new Set<string>();
  const byName = SECRET_FILENAME_RE.test(filename);
  if (PEM_KEY_RE.test(text)) names.add("PRIVATE_KEY");
  PEM_KEY_RE.lastIndex = 0;
  for (const { label, pattern } of SECRET_TOKEN_PATTERNS) {
    if (pattern.test(text)) names.add(label);
  }
  for (const match of text.matchAll(SECRET_ASSIGNMENT_RE)) {
    const keyName = match[1]?.trim() ?? "";
    const quotedValue = match[2] ?? match[3];
    const unquotedValue = match[4];
    const rawValue = (quotedValue ?? unquotedValue ?? "").trim();
    if (!keyName || !rawValue) continue;
    // The documented env template uses this exact sentinel. Token patterns above still hold independently.
    if (/^\.env\.(example|sample|template)$/u.test(filename) && rawValue === "your_api_key_here") continue;
    if (unquotedValue !== undefined && !byName) {
      if (/^(?:export|const|let|var|type|interface|function|return|await)\b/u.test(rawValue)) continue;
      if (CODE_MEMBER_ACCESS_RE.test(rawValue)) continue;
    }
    names.add(keyName.slice(0, 48));
    if (names.size >= 6) break;
  }
  if (CREDENTIAL_URI_RE.test(text)) names.add("DATABASE_URL");
  CREDENTIAL_URI_RE.lastIndex = 0;
  if (NETRC_PASSWORD_RE.test(text)) names.add("NETRC_PASSWORD");
  NETRC_PASSWORD_RE.lastIndex = 0;
  if (PGPASS_LINE_RE.test(text)) names.add("PGPASS_PASSWORD");
  PGPASS_LINE_RE.lastIndex = 0;
  if (!byName && names.size === 0) return null;
  const previewNames = [...names].slice(0, 6);
  const reason = previewNames.length > 3
    ? readWorkbenchText("workbench.context-onboarding.secret-hold.by-content-more", undefined, textArgs({ names: previewNames.slice(0, 3).join(", "), count: String(previewNames.length) }))
    : previewNames.length
      ? readWorkbenchText("workbench.context-onboarding.secret-hold.by-content", undefined, textArgs({ names: previewNames.join(", ") }))
      : readWorkbenchText("workbench.context-onboarding.secret-hold.by-filename", undefined, textArgs({ filename }));
  return { reason, previewNames };
}

/**
 * Redacts secret values while preserving variable, key, and structure names when the person picks "只发变量名（去掉值）" (`C2`).
 */
export function stripMaterialSecrets(text: string): string {
  let out = text.replace(PEM_KEY_RE, "[PRIVATE_KEY_REDACTED]");
  out = out.replace(SECRET_TOKEN_REPLACE_RE, "<REDACTED>");
  out = out.replace(CREDENTIAL_URI_RE, (full, pass: string) => full.replace(`:${pass}@`, ":<REDACTED>@"));
  // Only an exact standalone `<REDACTED>` marker is skipped; a value that merely starts with it is redacted (C-02).
  out = out.replace(/\b(password|account)\s+(?!<REDACTED>(?:$|[\s#\r\n]))([^\s#\r\n]+)/giu, "$1 <REDACTED>");
  out = out.replace(/^([^:\s#]+:\d+:[^:\s]+:[^:\s]+:)(?!<REDACTED>[ \t]*(?:#.*)?\r?$)([^\r\n#]+?)([ \t]*(?:#.*)?\r?)$/gmu, "$1<REDACTED>$3");
  out = out.replace(/^(\s*(?:\/\/[^\s=:]+:)?_(?:authToken|password|auth)\s*=\s*)(?!<REDACTED>[ \t]*(?:#.*)?\r?$)([^\r\n#]+?)([ \t]*(?:#.*)?\r?)$/gimu, "$1<REDACTED>$3");
  out = out.replace(SECRET_ASSIGNMENT_RE, (full, _keyName: string, q1?: string, q2?: string, unquoted?: string) => {
    const rawValue = (q1 ?? q2 ?? unquoted ?? "").trim();
    if (!rawValue) return full;
    const idx = full.lastIndexOf(rawValue);
    return idx >= 0 ? full.slice(0, idx) + "<REDACTED>" + full.slice(idx + rawValue.length) : full;
  });
  // Held secret files chosen for "strip" keep only variable/key/structure names: redact remaining quoted or scalar key-value assignments of any length.
  out = out.replace(/^(\s*(?:-\s+)?["']?[A-Za-z0-9_./@-]{1,96}["']?\s*(?:=|:)\s*)(["'])(?!<REDACTED>\2)([^"'\r\n]+)\2/gmu, "$1$2<REDACTED>$2");
  out = out.replace(/^(\s*(?:export\s+|-\s+)?[A-Za-z_][A-Za-z0-9_.-]{0,95}\s*(?:=|:)\s*)(?!<REDACTED>[ \t]*(?:,[ \t]*)?(?:#.*)?\r?$)(?![{[|>]\s*(?:#.*)?$)([^\s#'"{\[\r\n][^\r\n#]*?)(\s*(?:,\s*)?(?:#.*)?)$/gmu, "$1<REDACTED>$3");
  return out.trim() || "# Redacted configuration\n<REDACTED>";
}

type PreparedContextDocumentResult =
  | { reference: ContextReference }
  | { issue: ContextReadIssue }
  | { secret_hold: HeldSecretMaterial }
  | { excluded_secret: { key: string; path: string } };

function extractMaterialBody(
  filename: string,
  result: Awaited<ReturnType<typeof readWholeMaterial>>,
): { body: string; title: string } {
  if (materialFormatOf(filename)?.extractor === "pdf" && result.coverage.status !== "sufficient") {
    const missing = result.pages.find(page => !page.text);
    throw contextOnboardingErrors.invalid("Incomplete PDF text layer", result.text && missing
      ? { key: "workbench.material-native.issue.pdf-page-empty", args: { page: missing.number } }
      : { key: "workbench.context-onboarding.error.pdf-text" });
  }
  const body = result.text.trim();
  if (!body) throw contextOnboardingErrors.invalid("No readable document text", { key: "workbench.context-onboarding.error.no-text" });
  const title = result.title || filename.replace(/\.[^.]+$/u, "");
  return { body, title };
}

/**
 * One file read in full after the explicit start (no limits, user 2026-10-22): its bytes come from the journey's staging (or are staged
 * first), secret-like files are held before staging extracted text unless explicitly decided by the person (`S-onboarding-secret-hold`),
 * and a file that cannot be read is an issue of its own that never stops the others.
 */
export async function prepareContextDocument(
  home: string,
  journeyId: string,
  kind: ContextSourceKind,
  file: ImportFile,
  signal?: AbortSignal,
  secretDecisions?: Readonly<Record<string, SecretSendDecision>>,
  beforePublish?: () => void,
): Promise<PreparedContextDocumentResult> {
  signal?.throwIfAborted();
  try {
    if (file.failure) return { issue: { path: file.path, failure: file.failure, ...(file.reason_ref ? { reason_ref: file.reason_ref } : file.reason ? { reason: file.reason } : {}) } };
    if (file.reason_ref || file.reason || (file.staged === undefined && file.bytes === undefined)) throw contextOnboardingErrors.invalid("Missing input file", { key: "workbench.context-onboarding.couldn-t-read-file" });
    const original = file.bytes ? await stageContextUpload(home, journeyId, file.bytes, beforePublish) : null;
    const sha256 = original?.sha256 ?? file.staged!;
    const bytes = file.bytes ?? await readStagedFile(home, journeyId, sha256), filename = file.path.split("/").at(-1)!;
    const result = await readWholeMaterial({ file_name: filename, bytes }, signal);
    signal?.throwIfAborted();
    const { body, title } = extractMaterialBody(filename, result);
    const detected = detectMaterialSecret(file.path, body);
    let finalBody = body;
    let secretMode: "strip" | undefined;
    if (detected) {
      const sKey = secretMaterialKey(kind, file.path, sha256);
      const decision = secretDecisions?.[sKey];
      if (decision === "exclude") return { excluded_secret: { key: sKey, path: file.path } };
      if (decision !== "strip") {
        return {
          secret_hold: {
            key: sKey,
            kind,
            path: file.path,
            filename,
            sha256,
            size_bytes: bytes.length,
            reason: detected.reason,
            preview_names: detected.previewNames,
          },
        };
      }
      secretMode = "strip";
      finalBody = stripMaterialSecrets(body);
    }
    return await stageContextReference(home, journeyId, {
      kind,
      path: file.path,
      filename,
      sha256,
      size_bytes: bytes.length,
      title,
      finalBody,
      recognizedByContent: isRecognizedByContent(filename),
      ...(secretMode ? { secretMode } : {}),
    }, beforePublish);
  } catch (error) {
    signal?.throwIfAborted();
    return formatDocumentReadIssue(file.path, error);
  }
}

interface ContextReferenceDraft {
  kind: ContextSourceKind;
  path: string;
  filename: string;
  sha256: string;
  size_bytes: number;
  title: string;
  finalBody: string;
  recognizedByContent: boolean;
  secretMode?: "strip";
}

async function stageContextReference(
  home: string,
  journeyId: string,
  draft: ContextReferenceDraft,
  assertCurrent?: () => void,
): Promise<{ reference: ContextReference }> {
  // Both the initial read and a later decision on held content need the same session authority.
  const session = draft.kind === "sessions" ? sessionKeyOf(draft.path) : null;
  return {
    reference: {
      source_id: createHash("sha256").update(JSON.stringify(draft.secretMode ? [draft.kind, draft.path, draft.sha256, draft.secretMode] : [draft.kind, draft.path, draft.sha256])).digest("hex"),
      version: 1,
      label: "",
      title: draft.title,
      path: draft.path,
      ...(session ? { session_key: session } : {}),
      text: await stageContextText(home, journeyId, draft.finalBody, assertCurrent),
      original: { filename: draft.filename, mime: materialFormatOf(draft.filename)?.mime ?? "text/plain", sha256: draft.sha256, size_bytes: draft.size_bytes },
      ...(draft.recognizedByContent ? { recognized_by_content: true } : {}),
      ...(draft.secretMode ? { secret_mode: draft.secretMode } : {}),
    },
  };
}

function formatDocumentReadIssue(path: string, error: unknown): { issue: ContextReadIssue } {
  // A full disk is not this file's fault: the round stops and goes on at this file once there is room.
  if (diskFull(error)) throw error;
  return { issue: { path, failure: unreadableReason(error) ?? contextFailure(error) } };
}

export type PreparedHeldSecretInMemory =
  | { draft: ContextReferenceDraft & { secretMode: "strip" } }
  | { issue: ContextReadIssue };

/**
 * Reads and redacts/validates a held secret material in memory without writing to `texts/` on disk,
 * so `beforeEffect()` runs before any disk mutation (`AGENTS.md`, `S-onboarding-secret-hold`).
 */
export async function readHeldSecretMaterialInMemory(
  home: string,
  journeyId: string,
  held: HeldSecretMaterial,
  decision: "strip",
  signal?: AbortSignal,
): Promise<PreparedHeldSecretInMemory> {
  signal?.throwIfAborted();
  try {
    const bytes = await readStagedFile(home, journeyId, held.sha256);
    const filename = held.path.split("/").at(-1)!;
    const result = await readWholeMaterial({ file_name: filename, bytes }, signal);
    signal?.throwIfAborted();
    const { body, title } = extractMaterialBody(filename, result);
    const finalBody = stripMaterialSecrets(body);
    return {
      draft: {
        kind: held.kind,
        path: held.path,
        filename,
        sha256: held.sha256,
        size_bytes: bytes.length,
        title,
        finalBody,
        recognizedByContent: isRecognizedByContent(filename),
        secretMode: decision,
      },
    };
  } catch (error) {
    signal?.throwIfAborted();
    return formatDocumentReadIssue(held.path, error);
  }
}

export async function stagePreparedHeldSecretReference(
  home: string,
  journeyId: string,
  prepared: PreparedHeldSecretInMemory,
  assertCurrent: () => void,
): Promise<{ reference: ContextReference } | { issue: ContextReadIssue }> {
  if ("issue" in prepared) return prepared;
  return await stageContextReference(home, journeyId, prepared.draft, assertCurrent);
}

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
