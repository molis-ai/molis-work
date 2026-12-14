import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { ActionError, SERVICE_REFUSAL_KEYS, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_PROVIDER_ID, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { artifactOriginalPath, importedFileOf } from "@molis-ai/molis-work-module-artifacts";
import { ARTIFACT_SUBJECT_KIND, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { attachmentInfo, readConversationAttachment } from "../material-attachments.js";
import { pinnedFile } from "../system-materials-actions.js";
import type { ProjectVersionStores } from "../project-version-stores.js";

function denied(): never {
  throw new ActionError("service.forbidden", "Choose an available file for this delivery", { text_key: SERVICE_REFUSAL_KEYS.forbidden });
}

export function materialOwner(caller: ActionCallContext) {
  const plugin = caller.host_plugin;
  return caller.selected_files?.owner ?? { plugin_id: plugin?.plugin_id ?? MATERIALS_PROVIDER_ID,
    install_id: plugin?.install_id ?? caller.actor_id, project_id: caller.project_id ?? null };
}

/** Resolve only a held, immutable file. The worker has neither the bytes nor a path it can open. */
export function selectedUpload(home: string, caller: ActionCallContext, direct: boolean, input: unknown,
  stores: () => ProjectVersionStores | undefined) {
  if (!isRecord(input)) denied();
  const selected = caller.selected_files?.refs;
  const material = "subject" in input ? structuredClone(input) as unknown as MaterialRef : undefined;
  if (material?.range) denied();
  if (!direct || selected) {
    if (!selected?.some(ref => isDeepStrictEqual(ref, material) ||
      !ref.range && ref.pin.mode === "fixed" && isDeepStrictEqual(ref.pin.version, input))) denied();
  }
  if (material?.pin?.mode === "current") {
    const owner = materialOwner(caller);
    const info = attachmentInfo(home, owner, material);
    if (!info || info.ref.pin.mode !== "current" || !isDeepStrictEqual(info.ref, material)) denied();
    return {
      name: info.title, bytes: info.byte_length, sha256: info.ref.pin.read_revision,
      current() {
        const now = attachmentInfo(home, owner, material);
        if (!now || now.title !== info.title || now.byte_length !== info.byte_length) denied();
      },
      async read(signal: AbortSignal) {
        const result = await readConversationAttachment(home, owner, material, { as: "original", signal });
        return result.original ?? denied();
      },
    };
  }
  if (material && material.pin?.mode !== "fixed" && material.pin?.mode !== "snapshot") denied();
  const snapshot = material?.pin.mode === "snapshot";
  const reference = material ? material.pin.version : input as unknown as ArtifactReference;
  const project = caller.project_id;
  if (!project || !isUuid(reference?.version_uuid)) denied();
  if (snapshot ? !caller.permissions.includes("workspace:read") :
    !caller.permissions.includes("artifact:read") && !caller.permissions.includes("artifacts:read")) denied();
  const artifact = !material || material.subject?.kind === ARTIFACT_SUBJECT_KIND;
  if (artifact ? material && (snapshot || material.subject.id !== reference.version_uuid) : material.subject?.kind !== WORKSPACE_FILE_SUBJECT_KIND) denied();
  const version = () => {
    const store = stores();
    const saved = snapshot ? undefined : store?.artifacts.query.getArtifactVersion(project, reference);
    const record = snapshot ? store?.processItems.query.getArtifactVersion(project, reference) : saved;
    if (!record || record.project_id !== project) denied();
    return { record, saved };
  };
  const { record, saved } = version();
  const { content, selection } = pinnedFile(caller, record, artifact ? null : material.subject.id, snapshot);
  const current = () => {
    const { record: now } = version();
    if (now.content_digest !== record.content_digest || now.availability !== "available" || now.lifecycle_state !== "active") denied();
  };
  if (selection) denied();
  if (content) return inline(content.path.at(-1)!, Buffer.from(content.text), current);
  if (!artifact || saved?.origin.kind !== "imported") denied();
  const file = importedFileOf(saved);
  if (!file) denied();
  const { filename, stored } = file;
  if (!stored) return inline(filename, file.bytes, current);
  return { name: filename, bytes: stored.size_bytes, sha256: stored.sha256, current,
    async read(signal: AbortSignal) {
      const bytes = await readFile(artifactOriginalPath(home, project, stored.sha256), { signal });
      if (bytes.length !== stored.size_bytes || createHash("sha256").update(bytes).digest("hex") !== stored.sha256) denied();
      return bytes;
    } };
}

function inline(name: string, data: Buffer, current: () => void) {
  return { name, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), current, async read() { return data; } };
}
