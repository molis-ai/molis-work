import { webSurfaceSession } from "./web-sessions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { ActionError, bindActionClient, bindActionHandler, requireSynchronous, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration, type ActionSubjectContext, type ActionView, type SubjectContextRequest, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { compileActionSchema, type RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import { CONTEXT_RELATION_TYPES } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { PLUGIN_ATTENTION_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { type PresentationOverviewPage, type PresentationValues, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import { readPresentationOverview } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { UiSlotDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { homeLayoutActions, surfaceCompositionActions, SURFACES_PROVIDER_ID, type SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { attentionSurfaceEntries } from "./attention-reader.js";
import { createHomeLayouts, createSurfaceCorrections, SurfaceCompositionService, type SurfaceComposePorts, type SurfaceCorrectPorts, type SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";
import type { HomePluginHost } from "./home-plugins.js";
import { hostLog } from "./host-log.js";
import type { PlacementHost } from "./placement-actions.js";
import { installedPluginEntries } from "./plugin-installation-directory.js";
import type { LocalProjectDatabase } from "./project-database.js";
import { projectPluginPlatform, runningProjectPluginState } from "./project-plugins.js";
import { objectStageLocation, surfaceHomeDirectory, type SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { surfaceSampleFor, retainSurfaceDirectory } from "./surface-read-sample.js";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

interface SurfaceHostPorts {
  store: LocalProjectDatabase;
  reference: LocalHostProjectReference;
  homeDirectory?: string;
  readCatalog: SurfaceHomeCatalogReader;
  client: ActionClient & { discoverRetained(caller: ActionExecutionContext): Promise<RetainedActionDirectory> };
  home(): HomePluginHost | undefined;
  placement(): PlacementHost | undefined;
  now(): Date;
}

const exact = (view: ActionView) => ({ capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id });

function surfacePlugin(record: PluginInstanceRecord, scope: SurfacePlugin["scope"], manifest: PluginManifest | undefined, slots: readonly UiSlotDescriptor[]): SurfacePlugin {
  // Without its Manifest in hand a plugin's words are bound by its UUID, the prefix of a plugin that declares no other (its declarations are not read either).
  return { plugin_id: record.plugin_id, text_owner: pluginTextOwner(manifest ?? { plugin_uuid: record.plugin_id }), install_id: record.install_id, scope,
    revision: JSON.stringify([record.manifest_digest, record.installation_generation]),
    state: record.state, presentation: manifest?.presentation, slots };
}

/** Read the installed records and their owners' running contributions; neither lookup opens or starts a platform. */
async function surfacePlugins(ports: SurfaceHostPorts, current: () => void): Promise<readonly SurfacePlugin[]> {
  const { store, reference: { project_id: projectId } } = ports;
  // Built-in and installed plugins run on the project's one platform (47-1 B).
  const project = await runningProjectPluginState(store, projectId);
  current();
  const projectEntries = installedPluginEntries(store.db).map(({ record, manifest }) => {
    const own = project && projectPluginPlatform(project, record.plugin_id);
    const platform = own?.supervisor.state(record.plugin_id)?.install_id === record.install_id ? own : undefined;
    const contribution = platform?.supervisor.contribution(record.plugin_id);
    const slots = contribution?.kind === "app" ? contribution.views?.flatMap(view => view.descriptor.slots) ?? [] : [];
    return surfacePlugin(record, "project", manifest, slots);
  });
  const home = ports.home();
  const homeEntries = home?.installations(true, true).filter(record => record.state !== "uninstalled")
    .map(record => surfacePlugin(record, "home", home.manifest(record.plugin_id), record.surface_slots ?? [])) ?? [];
  return [...projectEntries, ...homeEntries];
}

/** What the project's surface provider registers, reserved from the Host's start (`platformActions()`). */
export const SURFACE_ACTION_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(surfaceCompositionActions), ...Object.values(homeLayoutActions)];

export function surfaceActionProvider(ports: SurfaceHostPorts): ActionProviderRegistration {
  const { reference: { project_id: projectId }, store, client } = ports;
  const service = new SurfaceCompositionService();
  const forCall = (caller: ActionExecutionContext, slot?: SurfaceSlot["kind"]): SurfaceComposePorts & SurfaceCorrectPorts => {
    const needsAttention = slot === "attention" && caller.audience === "plugin";
    const sample = slot && caller.audience === "user" ? surfaceSampleFor(store, slot) : undefined;
    const current = () => {
      sample?.request?.assertCurrent();
      if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "调用上下文与项目不一致");
      if (!store.db.open) throw new ActionError("actions.host_closed", "项目运行环境已关闭");
      caller.signal?.throwIfAborted();
      if (needsAttention && !caller.permissions.includes(PLUGIN_ATTENTION_READ_PERMISSION)) {
        throw new ActionError("actions.forbidden", "插件没有读取等你条目的权限");
      }
      requireSynchronous(caller.assert_authority_current?.(undefined, needsAttention ? [PLUGIN_ATTENTION_READ_PERMISSION] : undefined));
    };
    const reader = bindActionClient(client, () => ({ ...caller, query_only: true, read_only_effects: true }));
    const read = <Input, Output>(view: ActionView, input: Input, signal: AbortSignal, assertCurrent: () => void) => {
      const invoke = (work: AbortSignal) => reader.invoke<Input, Output>({ ...view, ...exact(view) }, input, { ...caller, signal: work, assert_authority_current: assertCurrent });
      const session = webSurfaceSession(), id = view.provider.plugin_id, deadline = sample?.deadline;
      if (!ports.homeDirectory || !id || !deadline?.progressive || !session) return invoke(signal);
      const pages = pluginPagesFor(ports.homeDirectory), live = pages.refreshOwner(id, view.provider.project_id ?? null);
      if (!live) return invoke(signal);
      const check = () => { signal.throwIfAborted(); assertCurrent(); requireSynchronous(caller.assert_authority_current?.(exact(view), view.action.permissions)); };
      const query = JSON.stringify(input);
      return pages.events.slices.read(live.owner, "home", session, JSON.stringify([projectId, caller.actor_id, caller.locale, view.capability_id, view.version, query]), query,
        check, () => invoke(AbortSignal.any([signal, session, live.owner.lifetime.signal])), () => !deadline.active,
        revision => pages.events.late(live.owner, "home", session, projectId, revision));
    };
    const home = ports.homeDirectory && slot === "home" ? homePorts(ports, ports.homeDirectory, sample, read) : undefined;
    return {
      caller, current, beforeEffect: caller.beforeEffect, signal: sample?.request?.signal ?? caller.signal,
      catalog: home?.catalog ?? (() => sample?.catalog.plugins ?? surfacePlugins(ports, current)),
      ...(sample && !home ? { deadline: sample.deadline, retainCatalog: (plugins: readonly SurfacePlugin[]) => retainCatalog(sample.catalog, plugins, sample) } : {}),
      ...(sample ? {
        keepPosition: (forms, pin) => { sample.rules = { forms, pin }; },
        ...(slot === "discussion" ? { keepCurrentSubjects: subjects => {
          sample.currentSubjects = new Set(subjects.map(subject => JSON.stringify([subject.kind, subject.id])));
        } } : {}),
        keepFallback: proof => {
          const entry = sample.catalog.entries.find(item => item.plugin === proof.plugin);
          if (!entry) throw new ActionError("actions.provider_changed", "原对象的安装已变化");
          sample.fallbacks.set(JSON.stringify([proof.subject.kind, proof.subject.id]), proof);
          return Boolean(objectStageLocation(sample.catalog.entries, entry, proof.open));
        },
      } : {}),
      ...(sample?.discussion ? { discussion: sample.discussion } : {}),
      ...(home ? { home: home.ports } : {}),
      discover: async () => retainSurfaceDirectory(await client.discoverRetained(caller), sample),
      values: read<PresentationValuesInput, PresentationValues>,
      subject: read<SubjectContextRequest, ActionSubjectContext>,
      corrections: createSurfaceCorrections(store.db, caller), now: () => ports.now().toISOString(),
      attention: () => {
        const entries = attentionSurfaceEntries(store.db, ports.homeDirectory, projectId);
        if (sample) sample.attention = entries;
        return entries;
      },
      relations: candidates => (ports.placement()?.relationsFor(projectId, candidates) ?? []).flatMap(edge => {
        const { source, target, type, revision } = edge;
        if (!source.object_type || !target.object_type || (type !== CONTEXT_RELATION_TYPES.derived_from && type !== CONTEXT_RELATION_TYPES.copied_from)) return [];
        return [{ derived: { kind: source.object_type, id: source.id }, origin: { kind: target.object_type, id: target.id }, type, revision }];
      }),
      diagnostic: (event, details) => hostLog.warn("surfaces", event, undefined, details),
    };
  };
  // The person's home layout: theirs in this project, read and changed by them or the assistant working for them.
  const layout = (caller: ActionExecutionContext) => {
    const current = () => {
      if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "调用上下文与项目不一致");
      if (!store.db.open) throw new ActionError("actions.host_closed", "项目运行环境已关闭");
      caller.signal?.throwIfAborted();
      requireSynchronous(caller.assert_authority_current?.());
    };
    current();
    return { layouts: createHomeLayouts(store.db, caller), control: { beforeEffect: caller.beforeEffect, current }, now: () => ports.now().toISOString() };
  };
  return {
    provider: { provider_id: SURFACES_PROVIDER_ID, kind: "system", title: "操作面组合", title_text: { owner: "workbench", key: "workbench.provider.surfaces" }, project_id: projectId },
    definitions: SURFACE_ACTION_DEFINITIONS,
    handlers: [
      bindActionHandler(surfaceCompositionActions.compose, (input, caller) => service.compose(input, forCall(caller, input.slot.kind))),
      bindActionHandler(surfaceCompositionActions.correct, (input, caller) => service.correct(input, forCall(caller, input.slot.kind))),
      bindActionHandler(homeLayoutActions.read, (_input, caller) => layout(caller).layouts.read()),
      bindActionHandler(homeLayoutActions.save, (input, caller) => { const { layouts, control, now } = layout(caller); return layouts.save(input.layout, control, now); }),
      bindActionHandler(homeLayoutActions.undo, (_input, caller) => { const { layouts, control, now } = layout(caller); return layouts.undo(control, now); }),
      bindActionHandler(homeLayoutActions.reset, (_input, caller) => { const { layouts, control, now } = layout(caller); return layouts.reset(control, now); }),
    ],
  };
}

function retainCatalog(original: ReturnType<typeof surfaceHomeDirectory> | undefined, plugins: readonly SurfacePlugin[], sample: ReturnType<typeof surfaceSampleFor>) {
  if (!original || original.plugins.length !== plugins.length || !plugins.every((plugin, index) => original.plugins[index] === plugin))
    throw new ActionError("actions.provider_changed", "没有本次呈现的插件目录");
  if (sample) sample.catalogRetained = true;
  return original.assertCurrent;
}

function homePorts(host: SurfaceHostPorts, homeDirectory: string, sample: ReturnType<typeof surfaceSampleFor>,
  read: (view: ActionView, input: PageRequest, signal: AbortSignal, assertCurrent: () => void) => Promise<PresentationOverviewPage>) {
  let catalog: ReturnType<typeof surfaceHomeDirectory> | undefined;
  const ports: NonNullable<SurfaceComposePorts["home"]> = {
    overview: (view, signal, assertCurrent) => readPresentationOverview(page => read(view, page, signal, assertCurrent), signal),
    acceptsEmptyInput: view => compileActionSchema(view.action.input_schema)({}) === true,
    hiddenAboveLabel: count => ({ owner: "workbench", key: "workbench.home.hidden-above", args: [{ name: "count", kind: "number", number: count }] }),
    ...(sample?.deadline ? { deadline: sample.deadline } : {}),
    retainCatalog: plugins => retainCatalog(catalog, plugins, sample),
  };
  return { ports, catalog() {
    catalog = sample?.catalog ?? surfaceHomeDirectory({ ...host, homeDirectory, home: host.home() });
    return catalog.plugins;
  } };
}
