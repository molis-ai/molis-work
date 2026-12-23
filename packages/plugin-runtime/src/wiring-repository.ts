import type { ArtifactReference, ArtifactVersionRecord, FixedVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import {
  portTypeKey,
  requiredPorts,
  type PluginInputGroupSelectionRecord,
  type PluginInputPortView,
  type PluginInputSourceCandidate,
  type PluginManifest,
  type PluginPortArtifactBindingRecord,
  type PluginPortBindingRecord,
  type PluginPortOutputRecord,
  type PluginUpstreamUnavailableReason,
  type PluginWiringRepository,
  type PluginWiringView,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SystemOutputSource } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginHostLifecycle } from "./lifecycle.js";
import type { PluginArtifactReaderPort, PluginWiringPeers } from "./wiring.js";

export interface PluginWiringDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
    run(...parameters: unknown[]): unknown;
  };
}

function key(...parts: string[]): string {
  return parts.join("\u0000");
}

function withSavepoint(db: PluginWiringDatabase, name: string, run: () => void): void {
  db.exec(`SAVEPOINT ${name}`);
  try {
    run();
    db.exec(`RELEASE SAVEPOINT ${name}`);
  } catch (error) {
    try { db.exec(`ROLLBACK TO SAVEPOINT ${name}`); } catch { /* preserve original error */ }
    try { db.exec(`RELEASE SAVEPOINT ${name}`); } catch { /* preserve original error */ }
    throw error;
  }
}

/** Reference repository for tests and project-less reference runs. */
export class MemoryPluginWiringRepository implements PluginWiringRepository {
  readonly #bindings = new Map<string, PluginPortBindingRecord>();
  readonly #fixed = new Map<string, PluginPortArtifactBindingRecord>();
  readonly #groups = new Map<string, PluginInputGroupSelectionRecord>();
  readonly #outputs = new Map<string, PluginPortOutputRecord>();

  listBindings(projectId: string, targetPluginId?: string): PluginPortBindingRecord[] {
    return [...this.#bindings.values()]
      .filter((record) => record.project_id === projectId
        && (targetPluginId === undefined || record.target_plugin_id === targetPluginId))
      .map((record) => ({ ...record }))
      .sort((left, right) => compareCodeUnits(left.target_plugin_id, right.target_plugin_id)
        || compareCodeUnits(left.target_port, right.target_port));
  }

  getBinding(
    projectId: string,
    targetPluginId: string,
    targetPort: string,
  ): PluginPortBindingRecord | null {
    const record = this.#bindings.get(key(projectId, targetPluginId, targetPort));
    return record ? { ...record } : null;
  }

  saveBinding(record: PluginPortBindingRecord): void {
    const port = key(record.project_id, record.target_plugin_id, record.target_port);
    this.#fixed.delete(port);
    this.#bindings.set(port, { ...record });
  }

  getArtifactBinding(projectId: string, targetPluginId: string, targetPort: string): PluginPortArtifactBindingRecord | null {
    const record = this.#fixed.get(key(projectId, targetPluginId, targetPort));
    return record ? { ...record } : null;
  }

  saveArtifactBinding(record: PluginPortArtifactBindingRecord): void {
    const port = key(record.project_id, record.target_plugin_id, record.target_port);
    this.#bindings.delete(port);
    this.#fixed.set(port, { ...record });
  }

  deleteBinding(projectId: string, targetPluginId: string, targetPort: string): void {
    this.#bindings.delete(key(projectId, targetPluginId, targetPort));
    this.#fixed.delete(key(projectId, targetPluginId, targetPort));
  }

  deleteBindingsForPlugin(projectId: string, pluginId: string): void {
    for (const [mapKey, record] of [...this.#bindings]) {
      if (record.project_id !== projectId) continue;
      if (record.target_plugin_id === pluginId || record.source_plugin_id === pluginId) {
        this.#bindings.delete(mapKey);
      }
    }
    for (const [mapKey, record] of [...this.#fixed]) {
      if (record.project_id === projectId && record.target_plugin_id === pluginId) this.#fixed.delete(mapKey);
    }
  }

  getInputGroup(projectId: string, pluginId: string): PluginInputGroupSelectionRecord | null {
    const record = this.#groups.get(key(projectId, pluginId));
    return record ? { ...record } : null;
  }

  saveInputGroup(record: PluginInputGroupSelectionRecord): void {
    this.#groups.set(key(record.project_id, record.plugin_id), { ...record });
  }

  listInputGroups(projectId: string): PluginInputGroupSelectionRecord[] {
    return [...this.#groups.values()]
      .filter((record) => record.project_id === projectId)
      .map((record) => ({ ...record }));
  }

  getOutput(projectId: string, pluginId: string, port: string): PluginPortOutputRecord | null {
    const record = this.#outputs.get(key(projectId, pluginId, port));
    return record ? { ...record } : null;
  }

  listOutputs(projectId: string): PluginPortOutputRecord[] {
    return [...this.#outputs.values()]
      .filter((record) => record.project_id === projectId)
      .map((record) => ({ ...record }));
  }

  saveOutput(record: PluginPortOutputRecord): void {
    this.#outputs.set(key(record.project_id, record.plugin_id, record.port), { ...record });
  }

  deleteOutputsForPlugin(projectId: string, pluginId: string): void {
    for (const [mapKey, record] of [...this.#outputs]) {
      if (record.project_id === projectId && record.plugin_id === pluginId) {
        this.#outputs.delete(mapKey);
      }
    }
  }
}

/** The port wiring tables, as one current schema; the host composes them into the project database baseline. */
export const PLUGIN_WIRING_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS plugin_port_bindings (
      project_id TEXT NOT NULL,
      target_plugin_id TEXT NOT NULL,
      target_port TEXT NOT NULL,
      source_plugin_id TEXT NOT NULL,
      source_port TEXT NOT NULL,
      origin TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, target_plugin_id, target_port)
    );
    CREATE TABLE IF NOT EXISTS plugin_port_artifact_bindings (
      project_id TEXT NOT NULL,
      target_plugin_id TEXT NOT NULL,
      target_port TEXT NOT NULL,
      version_uuid TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, target_plugin_id, target_port)
    );
    CREATE TABLE IF NOT EXISTS plugin_input_groups (
      project_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_id)
    );
    CREATE TABLE IF NOT EXISTS plugin_port_outputs (
      project_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      port TEXT NOT NULL,
      version_uuid TEXT,
      invalidated_reason TEXT,
      scope_key TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, plugin_id, port)
    );
`;

/**
 * Durable wiring owned by Plugin Runtime: who is connected to whom, which input
 * group the user picked, and each output port's current version.
 */
export class SqlitePluginWiringRepository implements PluginWiringRepository {
  constructor(private readonly db: PluginWiringDatabase) {}

  listBindings(projectId: string, targetPluginId?: string): PluginPortBindingRecord[] {
    const rows = targetPluginId === undefined
      ? this.db.prepare(`SELECT * FROM plugin_port_bindings WHERE project_id = ?
          ORDER BY target_plugin_id, target_port`).all(projectId)
      : this.db.prepare(`SELECT * FROM plugin_port_bindings WHERE project_id = ? AND target_plugin_id = ?
          ORDER BY target_port`).all(projectId, targetPluginId);
    return rows.map((row) => ({ ...(row as PluginPortBindingRecord) }));
  }

  getBinding(
    projectId: string,
    targetPluginId: string,
    targetPort: string,
  ): PluginPortBindingRecord | null {
    const row = this.db.prepare(`SELECT * FROM plugin_port_bindings
      WHERE project_id = ? AND target_plugin_id = ? AND target_port = ?`)
      .get(projectId, targetPluginId, targetPort) as PluginPortBindingRecord | undefined;
    return row ? { ...row } : null;
  }

  saveBinding(record: PluginPortBindingRecord): void {
    withSavepoint(this.db, "plugin_wiring_save_binding", () => {
      this.db.prepare(`DELETE FROM plugin_port_artifact_bindings WHERE project_id = ? AND target_plugin_id = ? AND target_port = ?`)
        .run(record.project_id, record.target_plugin_id, record.target_port);
      this.db.prepare(`INSERT INTO plugin_port_bindings (
        project_id, target_plugin_id, target_port, source_plugin_id, source_port, origin, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (project_id, target_plugin_id, target_port) DO UPDATE SET
        source_plugin_id = excluded.source_plugin_id, source_port = excluded.source_port,
        origin = excluded.origin, updated_at = excluded.updated_at`).run(
        record.project_id,
        record.target_plugin_id,
        record.target_port,
        record.source_plugin_id,
        record.source_port,
        record.origin,
        record.created_at,
        record.updated_at,
      );
    });
  }

  getArtifactBinding(projectId: string, targetPluginId: string, targetPort: string): PluginPortArtifactBindingRecord | null {
    const row = this.db.prepare(`SELECT * FROM plugin_port_artifact_bindings
      WHERE project_id = ? AND target_plugin_id = ? AND target_port = ?`)
      .get(projectId, targetPluginId, targetPort) as PluginPortArtifactBindingRecord | undefined;
    return row ? { ...row } : null;
  }

  saveArtifactBinding(record: PluginPortArtifactBindingRecord): void {
    withSavepoint(this.db, "plugin_wiring_save_artifact_binding", () => {
      this.db.prepare(`DELETE FROM plugin_port_bindings WHERE project_id = ? AND target_plugin_id = ? AND target_port = ?`)
        .run(record.project_id, record.target_plugin_id, record.target_port);
      this.db.prepare(`INSERT INTO plugin_port_artifact_bindings (project_id, target_plugin_id, target_port, version_uuid, actor_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (project_id, target_plugin_id, target_port) DO UPDATE SET
          version_uuid = excluded.version_uuid, actor_id = excluded.actor_id, created_at = excluded.created_at`).run(
        record.project_id, record.target_plugin_id, record.target_port, record.version_uuid, record.actor_id, record.created_at);
    });
  }

  deleteBinding(projectId: string, targetPluginId: string, targetPort: string): void {
    withSavepoint(this.db, "plugin_wiring_delete_binding", () => {
      for (const table of ["plugin_port_bindings", "plugin_port_artifact_bindings"]) {
        this.db.prepare(`DELETE FROM ${table} WHERE project_id = ? AND target_plugin_id = ? AND target_port = ?`)
          .run(projectId, targetPluginId, targetPort);
      }
    });
  }

  deleteBindingsForPlugin(projectId: string, pluginId: string): void {
    withSavepoint(this.db, "plugin_wiring_delete_plugin_bindings", () => {
      this.db.prepare(`DELETE FROM plugin_port_bindings
        WHERE project_id = ? AND (target_plugin_id = ? OR source_plugin_id = ?)`)
        .run(projectId, pluginId, pluginId);
      this.db.prepare("DELETE FROM plugin_port_artifact_bindings WHERE project_id = ? AND target_plugin_id = ?").run(projectId, pluginId);
    });
  }

  getInputGroup(projectId: string, pluginId: string): PluginInputGroupSelectionRecord | null {
    const row = this.db.prepare("SELECT * FROM plugin_input_groups WHERE project_id = ? AND plugin_id = ?")
      .get(projectId, pluginId) as PluginInputGroupSelectionRecord | undefined;
    return row ? { ...row } : null;
  }

  saveInputGroup(record: PluginInputGroupSelectionRecord): void {
    this.db.prepare(`INSERT INTO plugin_input_groups (project_id, plugin_id, group_id, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (project_id, plugin_id) DO UPDATE SET
        group_id = excluded.group_id, updated_at = excluded.updated_at`).run(
      record.project_id,
      record.plugin_id,
      record.group_id,
      record.updated_at,
    );
  }

  listInputGroups(projectId: string): PluginInputGroupSelectionRecord[] {
    return this.db.prepare("SELECT * FROM plugin_input_groups WHERE project_id = ? ORDER BY plugin_id")
      .all(projectId)
      .map((row) => ({ ...(row as PluginInputGroupSelectionRecord) }));
  }

  getOutput(projectId: string, pluginId: string, port: string): PluginPortOutputRecord | null {
    const row = this.db.prepare(`SELECT * FROM plugin_port_outputs
      WHERE project_id = ? AND plugin_id = ? AND port = ?`)
      .get(projectId, pluginId, port) as PluginPortOutputRecord | undefined;
    return row ? { ...row } : null;
  }

  listOutputs(projectId: string): PluginPortOutputRecord[] {
    return this.db.prepare("SELECT * FROM plugin_port_outputs WHERE project_id = ? ORDER BY plugin_id, port")
      .all(projectId)
      .map((row) => ({ ...(row as PluginPortOutputRecord) }));
  }

  saveOutput(record: PluginPortOutputRecord): void {
    this.db.prepare(`INSERT INTO plugin_port_outputs (
      project_id, plugin_id, port, version_uuid, invalidated_reason, scope_key, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (project_id, plugin_id, port) DO UPDATE SET
      version_uuid = excluded.version_uuid,
      invalidated_reason = excluded.invalidated_reason, scope_key = excluded.scope_key,
      updated_at = excluded.updated_at`).run(
      record.project_id,
      record.plugin_id,
      record.port,
      record.version_uuid,
      record.invalidated_reason,
      record.scope_key,
      record.updated_at,
    );
  }

  deleteOutputsForPlugin(projectId: string, pluginId: string): void {
    this.db.prepare("DELETE FROM plugin_port_outputs WHERE project_id = ? AND plugin_id = ?")
      .run(projectId, pluginId);
  }
}

// ── Wiring input resolution (formerly wiring-input.ts) ─────────────────────

/** A version a port can hand on: still readable and not archived. Its content is read by its reference (`services.artifacts.content`). */
export function usableVersion(record: FixedVersionRecord | null): boolean {
  return Boolean(record && record.availability === "available" && record.lifecycle_state === "active");
}

export function acceptsLibraryVersion(manifest: PluginManifest, record: ArtifactVersionRecord): boolean {
  return manifest.artifacts.consumes.some(type => type.artifact_type_id === record.artifact_type_id && type.schema_version === record.schema_version);
}

/** Resolve the selected exact version once for status, references and the wiring view. A fixed binding never falls through. */
export function resolvePortInput(input: {
  projectId: string;
  manifest: PluginManifest;
  port: string;
  repository: PluginWiringRepository;
  artifacts: PluginArtifactReaderPort;
  /** The platform's producers: a version on their output must be one they wrote, under the signature they hold now. */
  systemSources?: readonly SystemOutputSource[];
}): { scope: string | null; record: FixedVersionRecord | null; reason?: PluginUpstreamUnavailableReason & { text_key?: string } } {
  const { projectId, manifest, port, repository, artifacts } = input;
  let system: SystemOutputSource | undefined;
  const pluginId = manifest.plugin_uuid;
  const fixed = repository.getArtifactBinding(projectId, pluginId, port);
  const unavailable = (code: PluginUpstreamUnavailableReason["code"], message: string, words?: { text_key: string }) => ({
    scope: null, record: null, reason: { binding_id: `${pluginId}:${port}`, code, message, ...words },
  });
  let reference: ArtifactReference | null = fixed ? { version_uuid: fixed.version_uuid } : null;
  let scope: string | null = null;
  if (!reference) {
    const binding = repository.getBinding(projectId, pluginId, port);
    const output = binding ? repository.getOutput(projectId, binding.source_plugin_id, binding.source_port) : null;
    if (!output || output.version_uuid === null) return { scope, record: null };
    if (output.invalidated_reason !== null) return unavailable("source_invalidated", output.invalidated_reason);
    reference = { version_uuid: output.version_uuid };
    scope = output.scope_key;
    system = binding ? input.systemSources?.find(source => source.plugin_id === binding.source_plugin_id) : undefined;
  }
  const library = artifacts.library?.(reference) ?? null;
  const record = fixed ? library : library ?? artifacts.read(reference);
  const declared = manifest.ports?.inputs.find(candidate => candidate.port === port);
  if (!record || record.version_uuid !== reference.version_uuid || !usableVersion(record) || (library !== null && (!declared
    || library.artifact_type_id !== declared.artifact_type_id || library.schema_version !== declared.schema_version
    || !acceptsLibraryVersion(manifest, library)))) {
    return unavailable("content_unavailable", `Input ${port} is no longer readable`,
      fixed ? { text_key: "workbench.plugin-runtime.error.version-unavailable" } : { text_key: "workbench.plugin-runtime.error.input-unavailable" });
  }
  // A platform source's version carries its registration and, when it is someone's own, its owner (BSH-05): a record another producer
  // wrote, under an old signature, or of a type the port does not read is not this source's output, whatever the output row says.
  if (system && (record.producer_plugin_id !== system.plugin_id || record.producer_binding_signature !== system.signature
    || !declared || record.artifact_type_id !== declared.artifact_type_id || record.schema_version !== declared.schema_version
    || !system.process_items.some(type => type.artifact_type_id === record.artifact_type_id && type.schema_version === record.schema_version))) {
    return unavailable("content_unavailable", `Input ${port} does not match its registered producer`, { text_key: "workbench.plugin-runtime.error.input-unavailable" });
  }
  return { scope, record };
}

// ── Wiring view projection (formerly wiring-view.ts) ───────────────────────

/** Every enabled plugin's output port that offers this type, except the consumer's own. */
function candidatesFor(
  input: { projectId: string; lifecycle: PluginHostLifecycle; repository: PluginWiringRepository; systemSources?: readonly SystemOutputSource[]; peers?: PluginWiringPeers },
  artifactTypeId: string,
  schemaVersion: number,
  excludePluginId: string,
): PluginInputSourceCandidate[] {
  const wanted = portTypeKey(artifactTypeId, schemaVersion);
  const candidates: PluginInputSourceCandidate[] = [];
  // The platform's producers offer their outputs to every project, before the running plugins' (never listed among plugins).
  const sources = [...(input.systemSources ?? []).map(source => ({ pluginId: source.plugin_id, name: source.name, outputs: source.outputs })),
    ...input.lifecycle.enabledPluginIds().map(pluginId => {
      const manifest = input.lifecycle.manifest(pluginId);
      return { pluginId, name: manifest?.name ?? pluginId, outputs: manifest?.ports?.outputs ?? [] };
    }),
    // The plugins the partition's other instances run, as sources alike.
    ...(input.peers?.enabledPluginIds() ?? []).filter(pluginId => !input.lifecycle.manifest(pluginId)).map(pluginId => {
      const manifest = input.peers!.manifest(pluginId);
      return { pluginId, name: manifest?.name ?? pluginId, outputs: manifest?.ports?.outputs ?? [] };
    })];
  for (const { pluginId, name, outputs } of sources) {
    if (pluginId === excludePluginId) continue;
    for (const output of outputs) {
      if (portTypeKey(output.artifact_type_id, output.schema_version) !== wanted) continue;
      const record = input.repository.getOutput(input.projectId, pluginId, output.port);
      candidates.push({
        source_plugin_id: pluginId,
        source_port: output.port,
        title: `${name} · ${output.port}`,
        availability: record === null || record.version_uuid === null
          ? "waiting"
          : record.invalidated_reason !== null
            ? "unavailable"
            : "ready",
      });
    }
  }
  return candidates;
}

/** What each enabled consumer's input ports are given right now: another plugin's output, a fixed 成果 version, or nothing. */
export function buildWiringView(input: {
  projectId: string;
  lifecycle: PluginHostLifecycle;
  repository: PluginWiringRepository;
  artifacts: PluginArtifactReaderPort;
  selectedGroup(pluginId: string): string | undefined;
  systemSources?: readonly SystemOutputSource[];
  peers?: PluginWiringPeers;
}): PluginWiringView {
  const { projectId, lifecycle, repository } = input;
  const plugins = lifecycle.enabledPluginIds()
    .map((pluginId) => {
      const manifest = lifecycle.manifest(pluginId);
      if (!manifest) return null;
      const inputs = manifest.ports?.inputs ?? [];
      const selected = input.selectedGroup(pluginId);
      const required = new Set(requiredPorts(manifest.ports, selected));
      const ports: PluginInputPortView[] = inputs.map((port) => {
        const candidates = candidatesFor(input, port.artifact_type_id, port.schema_version, pluginId);
        const optional = port.optional === true || !required.has(port.port);
        const fixed = repository.getArtifactBinding(projectId, pluginId, port.port);
        const resolved = resolvePortInput({ projectId, manifest, port: port.port, repository, artifacts: input.artifacts, systemSources: input.systemSources });
        const reason = resolved.reason?.text_key ? tryUiText(resolved.reason.text_key) : resolved.reason?.message;
        if (fixed) {
          const readable = resolved.record !== null;
          return {
            port: port.port, artifact_type_id: port.artifact_type_id, schema_version: port.schema_version, optional,
            state: readable ? "selected" : "unavailable", origin: "user",
            artifact: { version_uuid: fixed.version_uuid },
            ...(reason !== undefined ? { reason } : {}), candidates,
          };
        }
        const binding = repository.getBinding(projectId, pluginId, port.port);
        const output = binding
          ? repository.getOutput(projectId, binding.source_plugin_id, binding.source_port)
          : null;
        const state: PluginInputPortView["state"] = binding === null
          ? (candidates.length > 1 ? "ambiguous" : "missing")
          : output === null || output.version_uuid === null
            ? "missing"
            : output.invalidated_reason !== null || resolved.record === null
              ? "unavailable"
              : "selected";
        return {
          port: port.port,
          artifact_type_id: port.artifact_type_id,
          schema_version: port.schema_version,
          optional,
          state,
          ...(binding
            ? {
              origin: binding.origin,
              source: {
                source_plugin_id: binding.source_plugin_id,
                source_port: binding.source_port,
              },
            }
            : {}),
          ...(reason !== undefined ? { reason } : {}),
          candidates,
        };
      });
      return {
        plugin_id: pluginId,
        title: manifest.name,
        enabled: true,
        ports,
        groups: (manifest.ports?.input_groups ?? [])
          .map((group) => ({ group_id: group.group_id, title: group.title })),
        ...(selected === undefined ? {} : { selected_group: selected }),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  return { project_id: projectId, plugins };
}
