import { createHash } from "node:crypto";
import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonText } from "./json-value.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The UUID a stored version has when none is given: worked out from its line, its number and the digest of its content, so it is the same wherever it is worked out. */
export function storedVersionUuid(library: boolean, artifactId: string, version: number, digest: string): string {
  return uuidFromDigest(sha256(["molis.stored-version", library ? "library" : "internal", artifactId, version, digest].join("\0")));
}

/** The UUID `services.processItems.record` keeps this JSON content under, for a plugin that has to name the version before it may write it. */
export function processItemVersionUuid({ artifact_id, version, payload }: { artifact_id: string; version: number; payload: unknown }): string {
  return storedVersionUuid(false, artifact_id, version, `sha256:${sha256(canonicalJsonText(payload, "null"))}`);
}
