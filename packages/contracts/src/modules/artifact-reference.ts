import { UUID_PATTERN } from "../platform/uuid.js";

/**
 * One fixed version, named by its own UUID (batch 111): whichever line it is on, in whichever project, and whether the 成果库 stores it or
 * only indexes a version its owner keeps. Anything outside the 成果库 keeps this and reads the version back by it; the line and the number
 * shown next to it are facts of the version, not its name.
 */
export interface ArtifactReference {
  version_uuid: string;
}

/** The wire shape of an `ArtifactReference`. */
export const ARTIFACT_REFERENCE_SCHEMA = {
  type: "object", properties: { version_uuid: { type: "string", pattern: UUID_PATTERN } }, required: ["version_uuid"],
} as const;
