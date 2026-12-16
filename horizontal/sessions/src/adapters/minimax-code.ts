import { sessionsErrors as errors } from "@molis-ai/molis-work-contracts/services/sessions";
import type { AdapterDiscoveryBatch, AdapterReadOutput, AdapterSourceContext, ExternalSessionSourceAdapter } from "../ports.js";
import {
  buildCliResumeTarget,
  extractJsonlMetadata,
  isValidNativeId,
  findJsonlSessionFile,
  paginateAndSearchTranscript,
  parseMessageJsonlLines,
  readJsonlLines,
  walkFilesUnderRoot,
  withFileTranscriptCache,
  discoveryCursor,
  nextDiscoveryCursor,
} from "./shared.js";

const DISCOVERY_BATCH_SIZE = 50;
const DISCOVERY_SCAN_BYTES = 2 * 1024 * 1024;
// Decision 90, C-02/C-03: exact credential filenames veto reads during discovery and history lookup.
const CREDENTIAL_FILES = new Set(["auth.jsonl", "auth-token.jsonl", "credential.jsonl", "credentials.jsonl", "token.jsonl", "tokens.jsonl"]);

function isMinimaxSessionFile(_relative: string, fileName: string): { candidate: boolean; stem: string } {
  if (!fileName.endsWith(".jsonl") || CREDENTIAL_FILES.has(fileName.toLowerCase())) {
    return { candidate: false, stem: "" };
  }
  return { candidate: true, stem: fileName.slice(0, -".jsonl".length) };
}

export const minimaxCodeAdapter: ExternalSessionSourceAdapter = {

  async discoverPage(context: AdapterSourceContext, cursor: string | null, signal: AbortSignal, alreadyRead: number): Promise<AdapterDiscoveryBatch> {
    if (!context.root) return { sessions: [], skipped_count: 0, next_cursor: null, total: 0 };
    const walked = await walkFilesUnderRoot(context.ports, context.root, signal, 4);
    const candidates = walked.files.filter(item => isMinimaxSessionFile(item.relative, item.entry.name).candidate);
    const previous = discoveryCursor(cursor, alreadyRead);
    const startOffset = previous.offset;
    const batch = candidates.slice(startOffset, startOffset + DISCOVERY_BATCH_SIZE);

    let skippedCount = startOffset === 0 ? walked.skipped : 0;
    let unsupportedVersionFiles = 0;
    const sessions = [];

    for (const item of batch) {
      signal.throwIfAborted();
      const { stem } = isMinimaxSessionFile(item.relative, item.entry.name);
      if (!isValidNativeId(stem)) {
        skippedCount++;
        continue;
      }
      try {
        const stream = await context.ports.files.open(context.root, item.relative, signal);
        const { lines } = await readJsonlLines(stream, signal, DISCOVERY_SCAN_BYTES);
        const meta = extractJsonlMetadata(lines, item.entry.mtime_ms);
        if (meta.validJsonCount === 0) {
          skippedCount++;
          continue;
        }
        if (!meta.hasSessionContent) {
          if (meta.unsupportedVersionCount > 0) unsupportedVersionFiles++;
          skippedCount++;
          continue;
        }
        const nativeId = meta.sessionId && isValidNativeId(meta.sessionId) ? meta.sessionId : stem;
        sessions.push({
          native_id: nativeId,
          title: meta.title,
          directory: meta.cwd,
          last_activity_at: meta.lastActivityAt,
          activity: "unknown" as const,
          forked_from_native_id: meta.forkedFrom,
          return_target: buildCliResumeTarget(context.tool, nativeId),
        });
      } catch (error) {
        if (signal.aborted) throw error;
        skippedCount++;
      }
    }

    return {
      sessions,
      skipped_count: skippedCount,
      next_cursor: nextDiscoveryCursor(previous, batch.length, candidates.length, sessions.length, unsupportedVersionFiles, "MiniMax Code"),
      total: candidates.length,
    };
  },

  async readHistory(context, nativeId, input, signal): Promise<AdapterReadOutput> {
    if (!context.root || !isValidNativeId(nativeId)) {
      throw errors.not_found("Missing session root or invalid native session ID", { key: "common.error.not-found" });
    }
    const matched = await findJsonlSessionFile(
      context.ports,
      context.root,
      nativeId,
      isMinimaxSessionFile,
      signal,
      4,
    );
    if (!matched) {
      throw errors.not_found("External session not found", { key: "workbench.sessions.error.not-found" });
    }
    const root = context.root;
    const relative = matched.relative;
    const parsed = await withFileTranscriptCache(context.ports, root, relative, signal, async () => {
      const stream = await context.ports.files.open(root, relative, signal);
      const { lines, stopped } = await readJsonlLines(stream, signal);
      return parseMessageJsonlLines(lines, stopped);
    });
    return paginateAndSearchTranscript(parsed, input);
  },
};
