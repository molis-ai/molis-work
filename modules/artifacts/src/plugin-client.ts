import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { draftTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginArtifactErrors } from "./plugin-errors.js";
import type {
  PluginArtifactClient, PluginArtifactWriter, PluginStartContext, PluginProcessItemClient,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type ActionRegistryPort, type SyncActionClient, type ActionCallContext, type ActionAvailability, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { createPluginArtifactOperations, type PluginArtifactOperationsInput } from "./plugin-operations.js";
import { pluginArtifactContracts, referenceInput, ownInput, processInput, artifactInput, normalizeConsumableFilter } from "./plugin-action-contracts.js";

/**
 * Created by the trusted Host for one installation; authors receive only the returned clients. Its calls run under the caller
 * the Host issued that same session (`plugin_caller`), so they stop with the session. `writer` is not an author's: the Host gives it
 * the plugin's transaction gate to make `join` (it does not go through the SDK actions, so a pin a rollback undid leaves no call row).
 */
export function createPluginArtifactClient(input: Omit<PluginArtifactOperationsInput, "authorize"> & {
  actions: { registry: ActionRegistryPort; client: SyncActionClient; project_id: string };
  context: PluginStartContext;
  plugin_caller: HostPluginCaller;
}): { client: PluginArtifactClient; process: PluginProcessItemClient; writer(permit: () => void, author: () => string): PluginArtifactWriter; dispose(): void } {
  const { context, actor_id } = input;
  const { manifest } = input;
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
  const operations = createPluginArtifactOperations({ api: input.api, process: input.process, manifest,
    project_id: input.project_id, actor_id, author: input.author, assertInput: input.assertInput, assertCallerCurrent: input.assertCallerCurrent,
    authorize: permission => context.requireGrant(permission), ...(input.keptContent ? { keptContent: input.keptContent } : {}) });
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
  const head = bind(actions.head, ({ artifact_id }) => operations.client.head(artifact_id));
  const own = bind(actions.own, value => operations.client.readOwn(value));
  const publish = bind(actions.publish, value => operations.client.publish(value));
  const recordItem = bind(actions.record, value => operations.process.record(value));
  const processHead = bind(actions.processHead, ({ artifact_id }) => operations.process.head(artifact_id));
  const processOwn = bind(actions.processOwn, value => operations.process.readOwn(value));
  const list = bind(actions.list, filter => operations.client.listConsumable(filter));
  const caller: ActionCallContext = { actor_id, project_id: input.actions.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: input.plugin_caller.plugin_id }, host_plugin: input.plugin_caller,
    plugin_install_id: context.install_id, permissions, allowed_actions: definitions };
  const pluginOwner = manifest.name_text !== undefined ? draftTextOwner(manifest) : null;
  const boundName = pluginOwner && manifest.name_text !== undefined ? tryOwnedTextRef(manifest.name_text, pluginOwner) : null;
  const pluginNameRef: OwnedTextRef = boundName
    ? ("literal" in boundName ? boundName : { ...boundName, fallback: boundName.fallback ?? manifest.name })
    : { literal: manifest.name };
  const dispose = definitions.length ? input.actions.registry.registerProvider({
    provider: { provider_id: providerId, title: `${manifest.name} · 成果`,
      title_text: { owner: "workbench", key: "workbench.provider.artifacts-plugin-sdk" },
      title_args: { plugin: pluginNameRef },
      kind: "system", project_id: input.actions.project_id },
    definitions,
    availability: call => call.actor_id === actor_id && call.plugin_install_id === context.install_id
      ? { available: true } : denied("Artifact client belongs to another installation or actor"),
    handlers,
  }) : () => {};
  const invoke = (definition: ActionDefinition | undefined, value: unknown) => {
    if (!definition) throw pluginArtifactErrors.plugin_denied("Undeclared artifact permission", { key: "common.error.forbidden" });
    // Also guards retained clients after a provider is replaced with the same stable identity.
    context.requireGrant(definition.action.permissions[0]!);
    return input.actions.client.invokeSync(caller, definition, value);
  };
  return { dispose, writer: operations.writer, client: {
    read: value => invoke(read, referenceInput(value)) as ReturnType<PluginArtifactClient["read"]>,
    // The record is asked for through the same recorded call as `read`, or as `readOwn` for a version this plugin produced; only then is the
    // content opened, under its own checks.
    async content(value) {
      const reference = referenceInput(value);
      return invoke(operations.client.produced(reference) ? own : read, reference) === null ? null : await operations.client.content(reference);
    },
    head: artifactId => invoke(head, { artifact_id: artifactId }) as ReturnType<PluginArtifactClient["head"]>,
    readOwn: value => invoke(own, ownInput(value)) as ReturnType<PluginArtifactClient["readOwn"]>,
    publish: value => invoke(publish, artifactInput(value)) as ReturnType<PluginArtifactClient["publish"]>,
    listConsumable: filter => invoke(list, normalizeConsumableFilter(filter)) as ReturnType<PluginArtifactClient["listConsumable"]>,
  }, process: {
    record: value => invoke(recordItem, processInput(value)) as ReturnType<PluginProcessItemClient["record"]>,
    head: artifactId => invoke(processHead, { artifact_id: artifactId }) as ReturnType<PluginProcessItemClient["head"]>,
    readOwn: value => invoke(processOwn, ownInput(value)) as ReturnType<PluginProcessItemClient["readOwn"]>,
  } };
}

/** Only the provider and the full capability id belong to an installation. */
function action<Operation extends keyof typeof pluginArtifactContracts>(operation: Operation, title: string, title_text: TextRef) {
  const read = operation !== "publish" && operation !== "record";
  const contract = pluginArtifactContracts[operation];
  return createActionDefinition<InferActionInput<typeof pluginArtifactContracts[Operation]["input"]>>(operation, read ? "query" : "local_write", {
    title, title_text, description: "使用当前安装实例的类型合同和生产者身份访问成果",
    audiences: ["plugin"], permissions: [read ? "artifact:read" : "artifact:write"], subject_kinds: ["artifact"],
    input_schema: contract.input, output_schema: contract.output,
  });
}

const actions = {
  read: action("read", "读取插件成果", { key: "workbench.capability-library.sdk-artifacts--read.title" }),
  head: action("head", "读取插件成果线的最新版本", { key: "workbench.capability-library.sdk-artifacts--head.title" }),
  own: action("own", "读取插件自己固定的版本", { key: "workbench.capability-library.sdk-artifacts--own.title" }),
  publish: action("publish", "发布插件成果", { key: "workbench.capability-library.sdk-artifacts--publish.title" }),
  record: action("record", "记下插件过程项", { key: "workbench.capability-library.sdk-artifacts--record.title" }),
  processHead: action("process-head", "读取插件过程项的最新版本", { key: "workbench.capability-library.sdk-artifacts--process-head.title" }),
  processOwn: action("process-own", "读取插件自己的过程项", { key: "workbench.capability-library.sdk-artifacts--process-own.title" }),
  list: action("list", "列出插件可消费的固定版本", { key: "workbench.capability-library.sdk-artifacts--list.title" }),
};
