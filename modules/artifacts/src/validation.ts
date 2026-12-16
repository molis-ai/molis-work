import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { ArtifactOrigin, ArtifactReference, ArtifactVersionRecord, RegisterArtifactVersionInput } from "@molis-ai/molis-work-contracts/modules/artifacts";

import { normalizeArtifactMetadata } from "./content.js";
import { artifactErrors } from "./errors.js";

/** Input checks shared by both stores, and the fields only the 成果库 records (artifact-positioning A1). */
export function normalizedMetadata(value: unknown): ArtifactVersionRecord["metadata"] {
  try {
    return normalizeArtifactMetadata(value);
  } catch (cause) {
    throw artifactErrors["artifacts.artifact.metadata_invalid"]("成果 metadata 必须是可往返的 JSON 对象", undefined, {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

export function requiredText(
  value: unknown,
  path: string,
): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw artifactErrors["artifacts.artifact.input_invalid"](`${path} 不能为空`, undefined, { path });
  return normalized;
}

export function libraryFields(value: unknown): Pick<ArtifactVersionRecord, "origin" | "title" | "media_type" | "trace"> {
  const input = value as Partial<RegisterArtifactVersionInput>;
  return { origin: originOf(input.origin), title: requiredText(input.title, "title"),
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
  throw artifactErrors["artifacts.artifact.origin_invalid"]("成果必须写明来源：固定下来的工作对象，或导入的文件");
}

function traceOf(value: unknown): ArtifactReference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw artifactErrors["artifacts.artifact.input_invalid"]("trace 必须是过程项引用的列表", undefined, { path: "trace" });
  return value.map((item: { version_uuid?: unknown } | null, index) => {
    if (!isUuid(item?.version_uuid)) throw artifactErrors["artifacts.artifact.input_invalid"](`trace[${index}] 要写过程项的版本编号`, undefined, { path: `trace[${index}].version_uuid` });
    return { version_uuid: item.version_uuid };
  });
}

function boundedText(value: unknown, path: string, limit: number): string {
  const text = requiredText(value, path);
  if (text.length > limit) throw artifactErrors["artifacts.artifact.input_invalid"](`${path} 不能超过 ${limit} 个字符`, undefined, { path });
  return text;
}

/** A real media type such as `text/markdown`; parameters are not part of what a 成果 records. */
function mediaType(value: unknown): string {
  const text = requiredText(value, "media_type").toLowerCase();
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(text)) {
    throw artifactErrors["artifacts.artifact.input_invalid"]("media_type 必须是 类型/子类型，例如 text/markdown", undefined, { path: "media_type" });
  }
  return text;
}

export function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw artifactErrors["artifacts.artifact.input_invalid"](`${path} 必须是正整数`, undefined, { path });
  }
  return Number(value);
}

export function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw artifactErrors["artifacts.artifact.input_invalid"](`${path} 必须是非负整数`, undefined, { path });
  }
  return Number(value);
}

export function normalizedDigest(value: unknown, path: string): string {
  const digest = requiredText(value, path).toLowerCase();
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    throw artifactErrors["artifacts.artifact.digest_invalid"](`${path} 必须是 sha256 digest`, undefined, { path });
  }
  return digest;
}
