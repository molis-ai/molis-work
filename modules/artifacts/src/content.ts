import { createHash } from "node:crypto";

import { canonicalJsonText, compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type {
  ArtifactJsonValue,
  ArtifactMetadata,
} from "@molis-ai/molis-work-contracts/modules/artifacts";

function normalizedValue(value: unknown): ArtifactJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Non-finite number in artifact data");
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(normalizedValue);
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("Expected a plain object in artifact data");
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([key, item]) => [key, normalizedValue(item)]),
    );
  }
  throw new TypeError("Artifact value is not JSON-serializable");
}

export function normalizeArtifactPayload(value: unknown): ArtifactJsonValue {
  return normalizedValue(value);
}

export function normalizeArtifactMetadata(value: unknown): ArtifactMetadata {
  const normalized = normalizedValue(value ?? {});
  if (!normalized || Array.isArray(normalized) || typeof normalized !== "object") {
    throw new TypeError("Artifact metadata must be a JSON object");
  }
  return normalized;
}

export function canonicalArtifactJson(value: ArtifactJsonValue): string {
  return canonicalJsonText(normalizedValue(value), "null");
}

export function artifactContentDigest(serializedContent: string): string {
  return `sha256:${createHash("sha256").update(serializedContent).digest("hex")}`;
}

export function artifactContentSize(serializedContent: string): number {
  return Buffer.byteLength(serializedContent, "utf8");
}
