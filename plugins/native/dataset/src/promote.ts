import { ActionError, nextPinnedVersion, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginArtifactClient, PluginDatabase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { DATASET_ARTIFACT_SCHEMA_VERSION, DATASET_ARTIFACT_TYPE_ID, datasetContent, type DatasetRecord } from "./contract.js";
import { fromRow } from "./store.js";
import { datasetManifest } from "./manifest.js";
import { datasetErrors } from "./error.js";

export async function promoteDataset(database: PluginDatabase, artifacts: PluginArtifactClient, partition: string, id: string, caller: ActionExecutionContext):
  Promise<{ dataset: DatasetRecord; artifact: { artifact_id: string; version: number; version_uuid: string }; recovered: boolean }> {
  return database.transaction(() => caller.beforeEffect(), tx => {
    const source = tx.get("SELECT * FROM datasets WHERE id = ?", [id]);
    if (!source) throw datasetErrors.not_found("找不到这张表");
    if (source.publication_pending_json !== null) throw new ActionError("actions.conflict", "原发布仍待恢复，请从原入口完成后再固定");
    const current = fromRow(source as Parameters<typeof fromRow>[0], partition);
    const artifactId = "dataset-" + id;
    const head = ownLine(() => artifacts.head(artifactId));
    const written = Math.max(current.artifact_version, head?.version ?? 0);
    if (written > 0) checkPreviousPin(ownLine(() => artifacts.readOwn({ artifact_id: artifactId, version: written })), id);
    const version = nextPinnedVersion({ recorded: current.artifact_version, pending: null, head });
    const { title, description, columns, rows } = datasetContent(current);
    const changes = { updated_at: new Date().toISOString() };
    const updated = tx.run(
      "UPDATE datasets SET artifact_id = ?, artifact_version = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ? AND publication_pending_json IS NULL",
      [artifactId, version, changes.updated_at, id, current.version],
    );
    if (Number(updated.changes) !== 1) throw datasetErrors.conflict("固定成果时数据表已变化，请重新读取");
    const { artifact: pinned } = artifacts.publish({ artifact_id: artifactId, version,
      artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION,
      content: { kind: "inline", payload: JSON.parse(JSON.stringify({ title, description, columns, rows })) },
      metadata: { dataset_id: id, title }, origin: { kind: "pinned", subject: { kind: "dataset", id }, revision: String(current.version) },
      // The library requires a title. Use the artifact ID for its registration and keep the empty title in the snapshot.
      title: title || artifactId, media_type: "application/json", supersedes_version: version > 1 ? version - 1 : null });
    const artifact = { artifact_id: pinned.artifact_id, version: pinned.version, version_uuid: pinned.version_uuid };
    return { dataset: { ...current, ...changes, artifact_id: artifact.artifact_id, artifact_version: artifact.version, version: current.version + 1 },
      artifact, recovered: false };
  });
}

function ownLine<T>(read: () => T): T {
  try { return read(); }
  catch (error) {
    if ((error as { code?: string }).code === "artifacts.plugin_denied") throw datasetErrors.publication_conflict("成果来源或类型不一致，原记录已保留");
    throw error;
  }
}

function checkPreviousPin(artifact: ReturnType<PluginArtifactClient["readOwn"]>, id: string): void {
  if (!artifact) return;
  if (artifact.artifact_type_id !== DATASET_ARTIFACT_TYPE_ID || artifact.schema_version !== DATASET_ARTIFACT_SCHEMA_VERSION
    || artifact.producer_binding_signature !== datasetManifest.plugin_uuid || artifact.content_kind !== "inline"
    || artifact.origin.kind !== "pinned" || artifact.origin.subject.kind !== "dataset" || artifact.origin.subject.id !== id)
    throw datasetErrors.publication_conflict("成果来源或类型不一致，原记录已保留");
  const snapshot = artifact.payload as Record<string, unknown> | null;
  if (!snapshot || typeof snapshot.title !== "string" || typeof snapshot.description !== "string"
    || !Array.isArray(snapshot.columns) || !Array.isArray(snapshot.rows))
    throw datasetErrors.publication_conflict("成果数据表内容不完整，原记录已保留");
}
