import { versionConsumptionCompatibility } from "./compatibility.js";
import { contentAssetOf, isOwnerKeptVersion } from "./owner-versions.js";
import type { ArtifactsApplicationApi, ProcessItemsApplicationApi, ProcessItemRecord, ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { artifactLineHeadOf, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginArtifactClient, PluginArtifactWriter, PluginProcessItemClient, PluginManifest, PluginConsumableVersion } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginArtifactErrors } from "./plugin-errors.js";
import { pluginArtifactContracts, referenceInput, ownInput, processInput, artifactInput, filterInput, normalizeConsumableFilter, type PluginArtifactActionInput } from "./plugin-action-contracts.js";

export interface PluginArtifactOperationsInput {
  api: ArtifactsApplicationApi;
  process: ProcessItemsApplicationApi;
  manifest: PluginManifest;
  project_id: string;
  actor_id: string;
  author?: () => string | undefined;
  authorize(permission: "artifact:read" | "artifact:write"): void;
  /** Throws once the original caller of the action this runs for is cancelled or no longer authorized; asked right before a write. */
  assertCallerCurrent(): void;
  assertInput(schema: ActionSchema, value: unknown): void;
  /**
   * Reads the body of a version that keeps it as an asset (its owner's, or the 成果库's own, `contentAssetOf`), as this plugin: JSON when the asset
   * is JSON, its bytes otherwise. Without it such a version has a record and no content to give.
   */
  keptContent?(version: ArtifactVersionRecord): Promise<unknown>;
}

const UNCONSUMABLE = {
  artifact_unavailable: { message: "Version is unavailable", text_key: "workbench.artifacts.error.version-unavailable" },
  artifact_archived: { message: "Version is archived", text_key: "workbench.artifacts.error.archived" },
  consumer_missing: { message: "Plugin does not consume this type", text_key: "workbench.artifacts.error.incompatible" },
} as const;

/**
 * Owner policy over the two stores; the trusted entry supplies identity, live authorization and the shared validator. `writer` is the same
 * policy for a write inside the plugin's own transaction (`PluginArtifactClient.join`): `permit` is the transaction's gate, asked before each
 * call and again right before the version is written, in place of the client's grant and caller checks, and `author` is who the version
 * records as written by once `permit` passed.
 */
export function createPluginArtifactOperations(input: PluginArtifactOperationsInput): {
  client: Omit<PluginArtifactClient, "publish"> & { publish(value: PluginArtifactActionInput<"publish">): ReturnType<PluginArtifactClient["publish"]>;
    /** Whether the 成果 this UUID names in this project was produced by this plugin (what `readOwn` reads); asked without a read of its own. */
    produced(value: PluginArtifactActionInput<"read">): boolean };
  process: Omit<PluginProcessItemClient, "record"> & { record(value: PluginArtifactActionInput<"record">): ReturnType<PluginProcessItemClient["record"]> };
  writer(permit: () => void, author: () => string): PluginArtifactWriter;
} {
  const { api, process, project_id, actor_id } = input;
  const access = { api, process, project_id, actor_id };
  const { plugin_uuid, artifacts, process_items, permissions } = input.manifest;
  const manifest = structuredClone({ plugin_uuid, artifacts, process_items, permissions });
  const declaresPermission = (permission: "artifact:read" | "artifact:write") => {
    if (!manifest.permissions.some(item => item.permission === permission)) throw pluginArtifactErrors.plugin_denied("Undeclared artifact permission", { key: "common.error.forbidden" });
  };
  const requirePermission = (permission: "artifact:read" | "artifact:write") => { declaresPermission(permission); input.authorize(permission); };
  function checkInput<const K extends keyof typeof pluginArtifactContracts>(operation: K, value: unknown): asserts value is PluginArtifactActionInput<K> {
    input.assertInput(pluginArtifactContracts[operation].input, value);
  }
  const declares = (list: PluginManifest["artifacts"]["produces"] | undefined, value: Pick<PluginArtifactActionInput<"record">, "artifact_type_id" | "schema_version">) =>
    (list ?? []).some(type => type.artifact_type_id === value.artifact_type_id && type.schema_version === value.schema_version);
  const unused = (other: ArtifactsApplicationApi | ProcessItemsApplicationApi, artifactId: string, what: string) => {
    if (other.query.latestArtifactVersion(project_id, artifactId)) throw pluginArtifactErrors.plugin_incompatible(`Identifier already used by ${what}`, { key: "common.error.invalid" });
  };
  const fixed = <T extends PluginArtifactActionInput<"record">>(value: T, author = input.author?.() ?? actor_id) => ({ ...value, project_id, actor_id: author,
    producer: { plugin_id: manifest.plugin_uuid, binding_signature: manifest.plugin_uuid },
    scope: "personal" as const });
  const ownProcess = (value: ProcessItemRecord | null) => {
    if (value && !ownsRecord(value, manifest, actor_id)) throw pluginArtifactErrors.plugin_denied("Process item owner or producer mismatch", { key: "common.error.forbidden" });
    return value;
  };
  const issue = (value: ProcessItemRecord, kind: PluginConsumableVersion["kind"]) => consumptionIssue(access, manifest, value, kind);
  /** Pins a version once it is valid, declared and not a process item's id; `current` is asked right before the write. */
  const publish = (value: PluginArtifactActionInput<"publish">, current: () => void, author?: () => string) => {
    const projected = artifactInput(value);
    checkInput("publish", projected);
    if (!declares(manifest.artifacts.produces, projected)) throw pluginArtifactErrors.plugin_incompatible("Undeclared artifact type or schema version", { key: "common.error.invalid" });
    unused(process, projected.artifact_id, "a process item");
    current();
    const register = api.commands.registerVersion as (
      registration: Parameters<typeof api.commands.registerVersion>[0],
      options?: { beforeCommit?: () => void },
    ) => ReturnType<typeof api.commands.registerVersion>;
    return register.call(api.commands, fixed(projected, author?.()), { beforeCommit: current });
  };
  const latestOwnArtifact = (artifactId: string) => {
    checkInput("head", { artifact_id: artifactId });
    const latest = api.query.latestArtifactVersion(project_id, artifactId);
    if (latest && !ownsRecord(latest, manifest, null)) throw pluginArtifactErrors.plugin_denied("Artifact line belongs to another plugin", { key: "common.error.forbidden" });
    return latest;
  };
  /** A 成果's body: in its record, or kept as an asset and read as this plugin; never handed over empty. */
  const bodyOf = async (record: ArtifactVersionRecord): Promise<unknown> => {
    if (contentAssetOf(record) === null) return record.payload;
    if (!input.keptContent) {
      throw pluginArtifactErrors.plugin_incompatible("Artifact body is unavailable", { key: isOwnerKeptVersion(record) ? "workbench.artifacts.error.owner-unavailable" : "workbench.artifacts.error.version-unavailable" });
    }
    return await input.keptContent(record);
  };
  const writer = (permit: () => void, author: () => string): PluginArtifactWriter => Object.freeze<PluginArtifactWriter>({
    head(artifactId) {
      declaresPermission("artifact:write");
      permit();
      const latest = latestOwnArtifact(artifactId);
      if (!latest) return null;
      return {
        ...artifactLineHeadOf(latest),
        origin_revision: latest.origin.kind === "pinned" ? latest.origin.revision : null,
      };
    },
    publish(value) { declaresPermission("artifact:write"); permit(); return publish(value, permit, author); },
  });
  return { writer, client: {
    publish(value) {
      requirePermission("artifact:write");
      return publish(value, input.assertCallerCurrent);
    },
    read(value) {
      requirePermission("artifact:read");
      const reference = referenceInput(value);
      checkInput("read", reference);
      // A UUID names a version in one store only. The process items are asked first: the 成果库 asks its owners about one it does not know.
      const item = process.query.getArtifactVersion(project_id, reference);
      const artifact = item ?? api.query.getArtifactVersion(project_id, reference);
      if (!artifact) return null;
      const problem = issue(artifact, item ? "process_item" : "artifact");
      if (problem === "denied") throw pluginArtifactErrors.plugin_denied("Cannot read another actor’s personal process item", { key: "common.error.forbidden" });
      if (problem) {
        const { message, text_key } = UNCONSUMABLE[problem];
        throw pluginArtifactErrors.plugin_incompatible(message, { key: text_key }, { reason: problem });
      }
      return artifact;
    },
    produced(value) {
      // As `read` does, the process items are asked first: the 成果库 asks its owners about a UUID it does not know.
      const reference = referenceInput(value);
      if (process.query.getArtifactVersion(project_id, reference)) return false;
      const pinned = api.query.getArtifactVersion(project_id, reference);
      return pinned !== null && ownsRecord(pinned, manifest, null);
    },
    // The content of a version the plugin may read (`read`: a type it consumes), or of one it produced itself in this project, which `readOwn`
    // already gives it (a version restored from a bundle is kept by the 成果库, no longer by its producer). Not of anyone else's version.
    async content(value) {
      // `readOwn` reads the 成果库 (never the process items), so what it answers is a 成果's record.
      const own = this.produced(value) ? this.readOwn(referenceInput(value)) as ArtifactVersionRecord | null : null;
      if (own && own.availability !== "available") {
        throw pluginArtifactErrors.plugin_incompatible(UNCONSUMABLE.artifact_unavailable.message, { key: UNCONSUMABLE.artifact_unavailable.text_key }, { reason: "artifact_unavailable" });
      }
      if (own) return bodyOf(own);
      const record = this.read(value);
      if (!record) return null;
      // Only a 成果 keeps its body as an asset (its owner's, or the 成果库's own); a process item always has its content in the record.
      if (!("origin" in record)) return record.payload;
      return bodyOf(record);
    },
    head(artifactId) {
      requirePermission("artifact:read");
      const latest = latestOwnArtifact(artifactId);
      return latest ? artifactLineHeadOf(latest) : null;
    },
    readOwn(value) {
      requirePermission("artifact:read");
      const own = ownInput(value);
      checkInput("own", own);
      const pinned = "version_uuid" in own ? api.query.getArtifactVersion(project_id, own) : api.query.getLineVersion(project_id, own.artifact_id, own.version);
      if (pinned && !ownsRecord(pinned, manifest, null)) throw pluginArtifactErrors.plugin_denied("Artifact line belongs to another plugin", { key: "common.error.forbidden" });
      return pinned;
    },
    listConsumable(value) {
      requirePermission("artifact:read");
      const normalized = normalizeConsumableFilter(value);
      checkInput("list", normalized);
      const filter = filterInput(normalized);
      // Filter declarations, availability, lifecycle and the caller's filter in SQL; only one bounded content page is held at a time.
      const listed: PluginConsumableVersion[] = [];
      const walk = (query: ArtifactsApplicationApi["query"] | ProcessItemsApplicationApi["query"], types: PluginManifest["artifacts"]["consumes"], consume: (page: Array<ArtifactVersionRecord | ProcessItemRecord>) => void, personalOwner?: string) => {
        if (!types.length) return;
        for (let offset = 0;; offset += 200) {
          requirePermission("artifact:read");
          const page = query.listArtifacts(project_id, { ...filter, supported_types: types, personal_owner_actor_id: personalOwner, lifecycle_state: "active", availability: "available", limit: 200, offset });
          consume(page);
          if (page.length < 200) return;
        }
      };
      walk(api.query, manifest.artifacts.consumes, page => {
        listed.push(...page.filter(value => !issue(value, "artifact")).map(value => summary(value, "artifact", "title" in value ? value.title : null)));
      });
      // A process item and a 成果 never share a version UUID (each store names its own), so the two lists cannot name one version twice.
      walk(process.query, manifest.process_items?.consumes ?? [], page => {
        listed.push(...page.filter(value => !issue(value, "process_item")).map(value => summary(value, "process_item", value.metadata.title)));
      }, actor_id);
      requirePermission("artifact:read");
      return listed;
    },
  }, process: {
    record(value) {
      requirePermission("artifact:write");
      const projected = processInput(value);
      checkInput("record", projected);
      if (!declares(manifest.process_items?.produces, projected)) throw pluginArtifactErrors.plugin_incompatible("Undeclared process item type or schema version", { key: "common.error.invalid" });
      unused(api, projected.artifact_id, "an artifact");
      input.assertCallerCurrent();
      const register = process.commands.registerVersion as (
        registration: Parameters<typeof process.commands.registerVersion>[0],
        options?: { beforeCommit?: () => void },
      ) => ReturnType<typeof process.commands.registerVersion>;
      return register.call(process.commands, fixed(projected), { beforeCommit: input.assertCallerCurrent });
    },
    head(artifactId) {
      requirePermission("artifact:read");
      checkInput("process-head", { artifact_id: artifactId });
      const latest = ownProcess(process.query.latestArtifactVersion(project_id, artifactId));
      return latest ? { version_uuid: latest.version_uuid, version: latest.version } : null;
    },
    readOwn(value) {
      requirePermission("artifact:read");
      const own = ownInput(value);
      checkInput("process-own", own);
      return ownProcess("version_uuid" in own ? process.query.getArtifactVersion(project_id, own) : process.query.getLineVersion(project_id, own.artifact_id, own.version));
    },
  } };
}

function consumptionIssue(input: Pick<PluginArtifactOperationsInput, "api" | "process" | "project_id" | "actor_id">,
  manifest: Pick<PluginManifest, "artifacts" | "process_items">, value: ProcessItemRecord, kind: PluginConsumableVersion["kind"]) {
  // Personal 成果 belongs to the Home's person; personal process items still belong to the recording actor.
  if (kind === "process_item" && value.scope === "personal" && value.owner_actor_id !== input.actor_id) {
    return "denied";
  }
  const compatibility = versionConsumptionCompatibility(value, kind === "artifact" ? manifest.artifacts.consumes : manifest.process_items?.consumes ?? []);
  return compatibility.reason === "compatible_consumer" ? null : compatibility.reason;
}

/**
 * Whether a stored version is the caller's own: the plugin ID and the producer binding it was recorded with both match
 * (PG-107). A personal process item also belongs to the actor that recorded it (`actor`);
 * pass `null` for the 成果库, whose personal versions belong to the Home's person, not to the recording actor.
 */
function ownsRecord(value: Pick<ProcessItemRecord, "producer_plugin_id" | "producer_binding_signature" | "scope" | "owner_actor_id">,
  manifest: Pick<PluginManifest, "plugin_uuid">, actor: string | null): boolean {
  return value.producer_plugin_id === manifest.plugin_uuid && value.producer_binding_signature === manifest.plugin_uuid
    && (actor === null || value.scope !== "personal" || value.owner_actor_id === actor);
}

function summary(value: ProcessItemRecord | ArtifactVersionRecord, kind: PluginConsumableVersion["kind"], title: unknown): PluginConsumableVersion {
  return { ...referenceInput(value), artifact_id: value.artifact_id, version: value.version, kind, artifact_type_id: value.artifact_type_id, schema_version: value.schema_version,
    title: typeof title === "string" && title.trim().length > 0 ? title : null, producer_plugin_id: value.producer_plugin_id };
}
