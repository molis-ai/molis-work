import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactOrigin, ArtifactReference, ArtifactVersionRecord, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";

import { normalizeArtifactMetadata } from "./content.js";
import { artifactErrors } from "./errors.js";

/** Input checks shared by both stores, and the fields only the 成果库 records (artifact-positioning A1). */
export function normalizedMetadata(value: unknown): ArtifactVersionRecord["metadata"] {
  try {
    return normalizeArtifactMetadata(value);
  } catch (cause) {
    throw artifactErrors.metadata_invalid("Artifact metadata is not a JSON object", { key: "common.error.invalid" }, {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

export function requiredText(
  value: unknown,
  path: string,
  words: ActionErrorText = { key: "common.error.invalid" },
): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw artifactErrors.input_invalid(`Missing required artifact field: ${path}`, words, { path });
  return normalized;
}

export function libraryFields(value: unknown): Pick<ArtifactVersionRecord, "origin" | "title" | "media_type" | "trace"> {
  const input = value as Partial<RegisterArtifactVersionInput>;
  return { origin: originOf(input.origin), title: requiredText(input.title, "title", { key: "workbench.artifacts.error.title-required" }),
    media_type: mediaType(input.media_type), trace: traceOf(input.trace) };
}

function originOf(value: unknown): ArtifactOrigin {
  const origin = value as Partial<ArtifactOrigin> | null | undefined;
  if (origin?.kind === "pinned") {
    const subject = (origin as { subject?: { kind?: unknown; id?: unknown } }).subject;
    return { kind: "pinned", subject: { kind: requiredText(subject?.kind, "origin.subject.kind"),
      id: requiredText(subject?.id, "origin.subject.id") },
      revision: boundedText((origin as { revision?: unknown }).revision, "origin.revision", 200) };
  }
  if (origin?.kind === "imported") {
    return { kind: "imported", file_name: boundedText((origin as { file_name?: unknown }).file_name, "origin.file_name", 255) };
  }
  throw artifactErrors.origin_invalid("Artifact lacks a pinned or imported origin", { key: "common.error.invalid" });
}

function traceOf(value: unknown): ArtifactReference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw artifactErrors.input_invalid("Artifact trace must be an array", { key: "common.error.invalid" }, { path: "trace" });
  return value.map((item: { version_uuid?: unknown } | null, index) => {
    if (!isUuid(item?.version_uuid)) throw artifactErrors.input_invalid(`Invalid process item version UUID at trace[${index}]`, { key: "common.error.invalid" }, { path: `trace[${index}].version_uuid` });
    return { version_uuid: item.version_uuid };
  });
}

function boundedText(value: unknown, path: "origin.file_name" | "origin.revision", limit: number): string {
  const words = path === "origin.file_name"
    ? { key: "workbench.artifacts.error.filename-limit", args: { max: limit } }
    : { key: "common.error.invalid" };
  const text = requiredText(value, path, words);
  if (text.length > limit) throw artifactErrors.input_invalid(`Artifact field ${path} exceeds ${limit} characters`, words, { path });
  return text;
}

/** A real media type such as `text/markdown`; parameters are not part of what a 成果 records. */
function mediaType(value: unknown): string {
  const text = requiredText(value, "media_type").toLowerCase();
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(text)) {
    throw artifactErrors.input_invalid("Invalid artifact media type", { key: "common.error.invalid" }, { path: "media_type" });
  }
  return text;
}

export function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw artifactErrors.input_invalid(`Expected a positive integer at ${path}`, { key: "common.error.invalid" }, { path });
  }
  return Number(value);
}

export function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw artifactErrors.input_invalid(`Expected a nonnegative integer at ${path}`, { key: "common.error.invalid" }, { path });
  }
  return Number(value);
}

export function normalizedDigest(value: unknown, path: string): string {
  const digest = requiredText(value, path).toLowerCase();
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    throw artifactErrors.digest_invalid(`Expected a SHA-256 digest at ${path}`, { key: "common.error.invalid" }, { path });
  }
  return digest;
}
