import { sameArtifactType } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { PERSON_ONLY_ITEM, type ArtifactsApplicationApi, type ArtifactVersionRecord, type ProcessItemRecord, type ProcessItemsApplicationApi } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { bindActionHandler, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionRegistryPort, type ActionSchema, type InferActionInput, type SyncActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginArtifactClient, PluginConsumableVersion, PluginManifest, PluginProcessItemClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { draftTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { filterInput, normalizeConsumableFilter, ownInput, pluginArtifactContracts, processInput, referenceInput, type PluginArtifactActionInput } from "./action-schema.js";
import { pluginArtifactErrors } from "./errors.js";
import { contentAssetOf, isOwnerKeptVersion, versionConsumptionCompatibility } from "./registration.js";

export interface PluginArtifactOperationsInput {
  api: ArtifactsApplicationApi;
  process: ProcessItemsApplicationApi;
  manifest: PluginManifest;
  project_id: string;
  actor_id: string;
  /** Who a process item records as written by: the original caller of the action this runs for, else `actor_id`. */
  author?: () => string | undefined;
  authorize(permission: "artifact:read" | "artifact:write"): void;
  /** Throws once the original caller of the action this runs for is cancelled or no longer authorized; asked right before a write. */
  assertCallerCurrent(): void;
  /** Whether the person is acting directly (`isDirectHuman`) in the call this runs for. Not given: never, so an item kept to them is refused. */
  personActs?(): boolean;
  assertInput(schema: ActionSchema, value: unknown): void;
  /** Reads the body of an asset-backed version (`contentAssetOf`) as this plugin: JSON when JSON, else bytes. */
  keptContent?(version: ArtifactVersionRecord): Promise<unknown>;
}

const UNCONSUMABLE = {
  artifact_unavailable: { message: "Version is unavailable", text_key: "workbench.artifacts.error.version-unavailable" },
  artifact_archived: { message: "Version is archived", text_key: "workbench.artifacts.error.archived" },
  consumer_missing: { message: "Plugin does not consume this type", text_key: "workbench.artifacts.error.incompatible" },
} as const;

function consumptionIssue(
  input: Pick<PluginArtifactOperationsInput, "actor_id">,
  manifest: Pick<PluginManifest, "artifacts" | "process_items">,
  value: ProcessItemRecord,
  kind: PluginConsumableVersion["kind"],
) {
  // A 成果 belongs to the Home's person; a process item still belongs to the recording actor.
  if (kind === "process_item" && value.owner_actor_id !== input.actor_id) return "denied";
  const compatibility = versionConsumptionCompatibility(value, kind === "artifact" ? manifest.artifacts.consumes : manifest.process_items?.consumes ?? []);
  return compatibility.reason === "compatible_consumer" ? null : compatibility.reason;
}

/**
 * Whether a stored version is the caller's own: the producer the Host stamped on it is this plugin (PG-107).
 * Pass `null` for `actor` on the 成果库, whose versions belong to the Home's person.
 */
function ownsRecord(
  value: Pick<ProcessItemRecord, "producer_plugin_id" | "owner_actor_id">,
  manifest: Pick<PluginManifest, "plugin_uuid">,
  actor: string | null,
): boolean {
  return value.producer_plugin_id === manifest.plugin_uuid && (actor === null || value.owner_actor_id === actor);
}

function summary(value: ProcessItemRecord | ArtifactVersionRecord, kind: PluginConsumableVersion["kind"], title: unknown): PluginConsumableVersion {
  return { ...referenceInput(value), artifact_id: value.artifact_id, version: value.version, kind, artifact_type_id: value.artifact_type_id,
    schema_version: value.schema_version, title: typeof title === "string" && title.trim().length > 0 ? title : null, producer_plugin_id: value.producer_plugin_id };
}

/**
 * Owner policy over the two stores; plugins read the 成果库 and record process items here, while fixing their own 成果
 * through `services.fixedVersions` (batch 111).
 */
export function createPluginArtifactOperations(input: PluginArtifactOperationsInput): {
  client: PluginArtifactClient & {
    produced(value: PluginArtifactActionInput<"read">): boolean;
    readOwn(value: PluginArtifactActionInput<"own">): ArtifactVersionRecord | null;
  };
  process: Omit<PluginProcessItemClient, "record"> & { record(value: PluginArtifactActionInput<"record">): ReturnType<PluginProcessItemClient["record"]> };
} {
  const { api, process, project_id, actor_id, author, authorize, assertCallerCurrent, personActs, assertInput, keptContent } = input;
  const boundActor = { actor_id };
  const { plugin_uuid, artifacts, process_items, permissions } = input.manifest;
  const manifest = structuredClone({ plugin_uuid, artifacts, process_items, permissions });
  const requirePermission = (permission: "artifact:read" | "artifact:write") => {
    if (!manifest.permissions.some(item => item.permission === permission)) throw pluginArtifactErrors.plugin_denied("Undeclared artifact permission", { key: "common.error.forbidden" });
    authorize(permission);
  };
  function checkInput<const K extends keyof typeof pluginArtifactContracts>(operation: K, value: unknown): asserts value is PluginArtifactActionInput<K> {
    assertInput(pluginArtifactContracts[operation].input, value);
  }
  const declares = (list: PluginManifest["artifacts"]["produces"] | undefined, value: Pick<PluginArtifactActionInput<"record">, "artifact_type_id" | "schema_version">) =>
    (list ?? []).some(type => sameArtifactType(type, value));
  const ownProcess = (value: ProcessItemRecord | null) => {
    if (value && !ownsRecord(value, manifest, actor_id)) throw pluginArtifactErrors.plugin_denied("Process item owner or producer mismatch", { key: "common.error.forbidden" });
    return value;
  };
  const bodyOf = async (record: ArtifactVersionRecord): Promise<unknown> => {
    if (contentAssetOf(record) === null || !keptContent) {
      throw pluginArtifactErrors.plugin_incompatible("Artifact body is unavailable", { key: isOwnerKeptVersion(record) ? "workbench.artifacts.error.owner-unavailable" : "workbench.artifacts.error.version-unavailable" });
    }
    const body = await keptContent(record);
    // A different call may have withdrawn the grant or changed this version while the bytes were read.
    requirePermission("artifact:read");
    const current = api.query.peekArtifactVersion
      ? api.query.peekArtifactVersion(project_id, record)
      : api.query.getArtifactVersion(project_id, record);
    if (!current || current.availability !== "available" || current.producer_plugin_id !== record.producer_plugin_id
      || current.content_ref !== record.content_ref || current.content_digest !== record.content_digest
      || current.artifact_type_id !== record.artifact_type_id || current.schema_version !== record.schema_version) {
      throw pluginArtifactErrors.plugin_incompatible(UNCONSUMABLE.artifact_unavailable.message, { key: UNCONSUMABLE.artifact_unavailable.text_key }, { reason: "artifact_unavailable" });
    }
    // The plugin that produced a version can still read its own archived content.
    if (current.lifecycle_state === "archived" && !ownsRecord(current, manifest, null)) {
      throw pluginArtifactErrors.plugin_incompatible(UNCONSUMABLE.artifact_archived.message, { key: UNCONSUMABLE.artifact_archived.text_key }, { reason: "artifact_archived" });
    }
    return body;
  };
  return { client: {
    read(value) {
      requirePermission("artifact:read");
      const reference = referenceInput(value);
      checkInput("read", reference);
      const item = process.query.getArtifactVersion(project_id, reference);
      const artifact = item ?? api.query.getArtifactVersion(project_id, reference);
      if (!artifact) return null;
      const problem = consumptionIssue(boundActor, manifest, artifact, item ? "process_item" : "artifact");
      if (problem === "denied") throw pluginArtifactErrors.plugin_denied("Cannot read another actor’s personal process item", { key: "common.error.forbidden" });
      if (problem) {
        const { message, text_key } = UNCONSUMABLE[problem];
        throw pluginArtifactErrors.plugin_incompatible(message, { key: text_key }, { reason: problem });
      }
      if (item?.metadata[PERSON_ONLY_ITEM] === true && !personActs?.()) {
        throw pluginArtifactErrors.plugin_denied("Process item is kept to the person acting directly", { key: "common.error.forbidden" }, { floor: "C-03" });
      }
      return artifact;
    },
    produced(value) {
      requirePermission("artifact:read");
      const reference = referenceInput(value);
      if (process.query.getArtifactVersion(project_id, reference)) return false;
      const pinned = api.query.peekArtifactVersion ? api.query.peekArtifactVersion(project_id, reference) : api.query.getArtifactVersion(project_id, reference);
      return pinned !== null && ownsRecord(pinned, manifest, null);
    },
    async content(value) {
      const own = this.produced(value) ? this.readOwn(referenceInput(value)) : null;
      if (own && own.availability !== "available") {
        throw pluginArtifactErrors.plugin_incompatible(UNCONSUMABLE.artifact_unavailable.message, { key: UNCONSUMABLE.artifact_unavailable.text_key }, { reason: "artifact_unavailable" });
      }
      if (own) return bodyOf(own);
      const record = this.read(value);
      if (!record) return null;
      return !("origin" in record) ? record.payload : bodyOf(record);
    },
    readOwn(value) {
      requirePermission("artifact:read");
      const reference = referenceInput(value);
      checkInput("own", reference);
      const pinned = api.query.getArtifactVersion(project_id, reference);
      if (pinned && !ownsRecord(pinned, manifest, null)) throw pluginArtifactErrors.plugin_denied("Artifact line belongs to another plugin", { key: "common.error.forbidden" });
      return pinned;
    },
    listConsumable(value) {
      requirePermission("artifact:read");
      const normalized = normalizeConsumableFilter(value);
      checkInput("list", normalized);
      const filter = filterInput(normalized), listed: PluginConsumableVersion[] = [];
      const walk = (query: ArtifactsApplicationApi["query"] | ProcessItemsApplicationApi["query"], types: PluginManifest["artifacts"]["consumes"], consume: (page: Array<ArtifactVersionRecord | ProcessItemRecord>) => void, owner?: string) => {
        if (!types.length) return;
        for (let offset = 0;; offset += 200) {
          requirePermission("artifact:read");
          const page = query.listArtifacts(project_id, { ...filter, supported_types: types, owner_actor_id: owner, lifecycle_state: "active", availability: "available", limit: 200, offset });
          consume(page);
          if (page.length < 200) return;
        }
      };
      walk(api.query, manifest.artifacts.consumes, page => {
        listed.push(...page.filter(value => !consumptionIssue(boundActor, manifest, value, "artifact")).map(value => summary(value, "artifact", "title" in value ? value.title : null)));
      });
      walk(process.query, manifest.process_items?.consumes ?? [], page => {
        listed.push(...page.filter(value => !consumptionIssue(boundActor, manifest, value, "process_item") && !(value.metadata[PERSON_ONLY_ITEM] === true && !personActs?.())).map(value => summary(value, "process_item", value.metadata.title)));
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
      if (api.query.latestArtifactVersion(project_id, projected.artifact_id)) throw pluginArtifactErrors.plugin_incompatible("Identifier already used by an artifact", { key: "common.error.invalid" });
      assertCallerCurrent();
      const register = process.commands.registerVersion as (
        registration: Parameters<typeof process.commands.registerVersion>[0],
        options?: { beforeCommit?: () => void },
      ) => ReturnType<typeof process.commands.registerVersion>;
      return register.call(process.commands, {
        ...projected, project_id, actor_id: author?.() ?? actor_id,
        producer: { plugin_id: manifest.plugin_uuid },
      }, { beforeCommit: assertCallerCurrent });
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

/**
 * Created by the trusted Host for one installation; authors receive only the returned clients.
 * Its calls run under `plugin_caller`, so they stop with the session.
 */
export function createPluginArtifactClient(input: Omit<PluginArtifactOperationsInput, "authorize"> & {
  actions: { registry: ActionRegistryPort; client: SyncActionClient; project_id: string };
  context: PluginStartContext;
  plugin_caller: HostPluginCaller;
  /** Whether what is read now answers a model, by the call the plugin's code runs in (`answersModel`). */
  forModel?(): Pick<ActionCallContext, "for_model">;
}): { client: PluginArtifactClient; process: PluginProcessItemClient; dispose(): void } {
  const { context, actor_id, manifest } = input;
  if (manifest.plugin_uuid !== context.plugin_id) {
    throw pluginArtifactErrors.plugin_denied("Artifact manifest and installation do not match", { key: "common.error.forbidden" });
  }
  const permissions = manifest.permissions.map(item => item.permission);
  const denied = (reason: string): ActionAvailability => {
    const error = pluginArtifactErrors.plugin_denied(reason, { key: "common.error.forbidden" });
    return { available: false, code: error.code, kind: error.kind, reason, text_key: error.text_key };
  };
  const available = (permission: string): ActionAvailability => {
    try { context.requireGrant(permission); return { available: true }; }
    catch { return denied("Artifact permission not granted"); }
  };
  const operations = createPluginArtifactOperations({
    api: input.api, process: input.process, manifest, project_id: input.project_id, actor_id,
    author: input.author, assertInput: input.assertInput, assertCallerCurrent: input.assertCallerCurrent, personActs: input.personActs,
    authorize: permission => context.requireGrant(permission), ...(input.keptContent ? { keptContent: input.keptContent } : {}),
  });
  const providerId = `sdk.artifacts.${context.install_id}`;
  const definitions: ActionDefinition[] = [], handlers: ActionHandlerBinding[] = [];
  function bind<I>(contract: ActionDefinition<I>, run: (value: I) => unknown) {
    const permission = contract.action.permissions[0]!;
    if (!permissions.includes(permission)) return;
    const definition = { ...contract, capability_id: `${providerId}.${contract.capability_id}`, provider_id: providerId };
    definitions.push(definition);
    handlers.push(bindActionHandler(definition, run, { execution: "sync", availability: () => available(permission) }));
    return definition;
  }
  const read = bind(actions.read, value => operations.client.read(value));
  const own = bind(actions.own, value => operations.client.readOwn(value));
  const recordItem = bind(actions.record, value => operations.process.record(value));
  const processHead = bind(actions.processHead, ({ artifact_id }) => operations.process.head(artifact_id));
  const processOwn = bind(actions.processOwn, value => operations.process.readOwn(value));
  const list = bind(actions.list, filter => operations.client.listConsumable(filter));
  const caller: ActionCallContext = {
    actor_id, project_id: input.actions.project_id, audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: input.plugin_caller.plugin_id }, host_plugin: input.plugin_caller,
    plugin_install_id: context.install_id, permissions, allowed_actions: definitions,
  };
  const pluginOwner = manifest.name_text !== undefined ? draftTextOwner(manifest) : null;
  const boundName = pluginOwner && manifest.name_text !== undefined ? tryOwnedTextRef(manifest.name_text, pluginOwner) : null;
  const pluginNameRef: OwnedTextRef = boundName
    ? ("literal" in boundName ? boundName : { ...boundName, fallback: boundName.fallback ?? manifest.name })
    : { literal: manifest.name };
  const dispose = definitions.length ? input.actions.registry.registerProvider({
    provider: {
      provider_id: providerId, title: `${manifest.name} · 成果`,
      title_text: { owner: "workbench", key: "workbench.provider.artifacts-plugin-sdk" },
      title_args: { plugin: pluginNameRef }, kind: "system", project_id: input.actions.project_id,
    },
    definitions,
    availability: call => call.actor_id === actor_id && call.plugin_install_id === context.install_id
      ? { available: true } : denied("Artifact client belongs to another installation or actor"),
    handlers,
  }) : () => {};
  const invoke = (definition: ActionDefinition | undefined, value: unknown) => {
    if (!definition) throw pluginArtifactErrors.plugin_denied("Undeclared artifact permission", { key: "common.error.forbidden" });
    context.requireGrant(definition.action.permissions[0]!);
    return input.actions.client.invokeSync({ ...caller, ...input.forModel?.() }, definition, value);
  };
  return { dispose, client: {
    read: value => invoke(read, referenceInput(value)) as ReturnType<PluginArtifactClient["read"]>,
    async content(value) {
      const reference = referenceInput(value);
      if (!read && !own) throw pluginArtifactErrors.plugin_denied("Undeclared artifact permission", { key: "common.error.forbidden" });
      context.requireGrant("artifact:read");
      const isOwn = operations.client.produced(reference);
      let record: unknown;
      try {
        record = invoke(isOwn ? own : read, reference);
      } catch (error) {
        if (!isOwn && (error as { code?: string } | null)?.code === "artifacts.plugin_incompatible" && operations.client.produced(reference)) {
          record = invoke(own, reference);
        } else {
          throw error;
        }
      }
      return record === null ? null : await operations.client.content(reference);
    },
    listConsumable: filter => invoke(list, normalizeConsumableFilter(filter)) as ReturnType<PluginArtifactClient["listConsumable"]>,
  }, process: {
    record: value => invoke(recordItem, processInput(value)) as ReturnType<PluginProcessItemClient["record"]>,
    head: artifactId => invoke(processHead, { artifact_id: artifactId }) as ReturnType<PluginProcessItemClient["head"]>,
    readOwn: value => invoke(processOwn, ownInput(value)) as ReturnType<PluginProcessItemClient["readOwn"]>,
  } };
}

function action<Operation extends keyof typeof pluginArtifactContracts>(operation: Operation, title: string, title_text: TextRef) {
  const read = operation !== "record", contract = pluginArtifactContracts[operation];
  return createActionDefinition<InferActionInput<typeof pluginArtifactContracts[Operation]["input"]>>(operation, read ? "query" : "local_write", {
    title, title_text, description: "Access artifacts using the current installation's type contract and producer identity.",
    audiences: ["plugin"], permissions: [read ? "artifact:read" : "artifact:write"], subject_kinds: ["artifact"],
    input_schema: contract.input, output_schema: contract.output, ...(operation === "read" || operation === "own" ? { input_subject: { id: "version_uuid" } } : {}),
  });
}

const actions = {
  read: action("read", "读取插件成果", { key: "workbench.capability-library.sdk-artifacts--read.title" }),
  own: action("own", "读取插件自己固定的版本", { key: "workbench.capability-library.sdk-artifacts--own.title" }),
  record: action("record", "记下插件过程项", { key: "workbench.capability-library.sdk-artifacts--record.title" }),
  processHead: action("process-head", "读取插件过程项的最新版本", { key: "workbench.capability-library.sdk-artifacts--process-head.title" }),
  processOwn: action("process-own", "读取插件自己的过程项", { key: "workbench.capability-library.sdk-artifacts--process-own.title" }),
  list: action("list", "列出插件可消费的固定版本", { key: "workbench.capability-library.sdk-artifacts--list.title" }),
};
