import { createHash } from "node:crypto";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { ProjectCopyIdentity } from "@molis-ai/molis-work-contracts/services/placement";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

const errors = defineErrorCodes("placement", { copy_scope: "invalid" });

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
    const hex = createHash("sha256").update(JSON.stringify(["molis.project-copy", 1, sourceSpaceId, targetSpaceId, operationId, ...parts])).digest("hex");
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
