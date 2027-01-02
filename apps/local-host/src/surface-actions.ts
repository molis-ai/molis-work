import { webSurfaceSession, hostLog } from "@molis-ai/molis-work-host-base";
import { homeLayoutChanged, pluginPagesFor } from "./plugin-page-authority.js";
import { ActionError, READ_ONLY_EFFECTS, bindActionClient, bindActionHandler, narrowAllowedEffects, requireSynchronous, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration, type ActionSubjectContext, type ActionView, type SubjectContextRequest, type ActionDefinition, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { compileActionSchema, type RetainedActionDirectory } from "@molis-ai/molis-work-kernel";
import { CONTEXT_RELATION_TYPES } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { PLUGIN_ATTENTION_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { type PresentationBlockAnswer, type PresentationBlockInput, type PresentationOverviewPage, type PresentationValues, type PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import { readPresentationOverview, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { UiSlotDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { homeLayoutActions, surfaceCompositionActions, SURFACES_PROVIDER_ID, type SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { attentionSurfaceEntries } from "@molis-ai/molis-work-service-attention";
import { attentionIn } from "./attention-owners.js";
import { createHomeLayouts, createSurfaceCorrections, listBlocks, readBlocks, surfaceCandidates, SurfaceCompositionService, type SurfaceBlockPorts, type SurfaceComposePorts, type SurfaceCorrectPorts, type SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";
import type { PlacementHost } from "./placement-actions.js";
import { isMcpToolCapability } from "@molis-ai/molis-work-service-connectors";
import { installedPluginEntries } from "./installed-stage-identity.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { releaseHomePictures } from "./surface-home-pictures.js";
import { homeUsages } from "./surface-home-usages.js";
import { pluginReachDirectory } from "./effective-plugin-manifests.js";
import { projectPluginJudge, projectPluginPlatform, runningProjectPluginState } from "./project-plugin-state.js";
import { objectStageLocation, retainSurfaceDirectory, surfaceHomeDirectory, surfaceSampleFor, type SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

interface SurfaceHostPorts {
  store: LocalProjectDatabase;
  reference: LocalHostProjectReference;
  homeDirectory?: string;
  readCatalog: SurfaceHomeCatalogReader;
  client: ActionClient & { discoverRetained(caller: ActionExecutionContext): Promise<RetainedActionDirectory> };
  placement(): PlacementHost | undefined;
  now(): Date;
}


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
    const slots = contribution?.views?.flatMap(view => view.descriptor.slots) ?? [];
    return surfacePlugin(record, "project", manifest, slots);
  });
  return projectEntries;
}

/** What the project's surface provider registers, reserved from the Host's start (`platformActions()`). */
export const SURFACE_ACTION_DEFINITIONS: readonly ActionDefinition[] = [...Object.values(surfaceCompositionActions), ...Object.values(homeLayoutActions)];

export function surfaceActionProvider(ports: SurfaceHostPorts): ActionProviderRegistration {
  const { reference: { project_id: projectId }, store, client } = ports;
  const service = new SurfaceCompositionService();
  const forCall = (caller: ActionExecutionContext, slot?: SurfaceSlot["kind"]): SurfaceBlockPorts & SurfaceComposePorts & SurfaceCorrectPorts => {
    const needsAttention = slot === "attention" && caller.audience === "plugin";
    const sample = slot && caller.audience === "user" ? surfaceSampleFor(store, slot) : undefined;
    const current = () => {
      sample?.request?.assertCurrent();
      if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Caller project mismatch", { text_key: "common.error.forbidden" });
      if (!store.db.open) throw new ActionError("actions.host_closed", "Project runtime closed", { text_key: "workbench.local.error.project-closed" });
      caller.signal?.throwIfAborted();
      if (needsAttention && !caller.permissions.includes(PLUGIN_ATTENTION_READ_PERMISSION)) {
        throw new ActionError("actions.forbidden", "Plugin lacks attention read permission", { text_key: "workbench.surfaces.error.attention-permission" });
      }
      requireSynchronous(caller.assert_authority_current?.(undefined, needsAttention ? [PLUGIN_ATTENTION_READ_PERMISSION] : undefined));
    };
    const reader = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
    const read = <Input, Output>(view: ActionView, input: Input, signal: AbortSignal, assertCurrent: () => void) => {
      const invoke = (work: AbortSignal) => reader.invoke<Input, Output>({ ...view, ...actionReferenceOf(view) }, input, { ...caller, signal: work, assert_authority_current: assertCurrent });
      const session = webSurfaceSession(), id = view.provider.plugin_id, deadline = sample?.deadline;
      if (!ports.homeDirectory || !id || !deadline?.progressive || !session) return invoke(signal);
      const pages = pluginPagesFor(ports.homeDirectory), live = pages.refreshOwner(id, view.provider.project_id ?? null);
      if (!live) return invoke(signal);
      const check = () => { signal.throwIfAborted(); assertCurrent(); requireSynchronous(caller.assert_authority_current?.(actionReferenceOf(view), view.action.permissions)); };
      const query = JSON.stringify(input);
      return pages.events.slices.read(live.owner, "home", session, JSON.stringify([projectId, caller.actor_id, caller.locale, view.capability_id, query]), query,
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
          if (!entry) throw new ActionError("actions.provider_changed", "Subject installation changed", { text_key: "workbench.installed.error.changed" });
          sample.fallbacks.set(JSON.stringify([proof.subject.kind, proof.subject.id]), proof);
          return Boolean(objectStageLocation(entry, proof.open));
        },
      } : {}),
      ...(sample?.discussion ? { discussion: sample.discussion } : {}),
      ...(slot === "home" && caller.audience === "user" ? { homeLayouts: createHomeLayouts(store.db, caller) } : {}),
      ...(home ? { home: home.ports, homeLayout: () => createHomeLayouts(store.db, caller).read().layout } : {}),
      discover: async () => retainSurfaceDirectory(await client.discoverRetained(caller), sample),
      values: read<PresentationValuesInput, PresentationValues>,
      block: read<PresentationBlockInput, PresentationBlockAnswer>,
      subject: read<SubjectContextRequest, ActionSubjectContext>,
      corrections: createSurfaceCorrections(store.db, caller), now: () => ports.now().toISOString(),
      attention: onIncomplete => {
        const entries = attentionSurfaceEntries(attentionIn(store.db, ports.homeDirectory, projectId), undefined, onIncomplete);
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
      if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Caller project mismatch", { text_key: "common.error.forbidden" });
      if (!store.db.open) throw new ActionError("actions.host_closed", "Project runtime closed", { text_key: "workbench.local.error.project-closed" });
      assertCallerCurrent(caller);
    };
    current();
    return { layouts: createHomeLayouts(store.db, caller), control: { beforeEffect: caller.beforeEffect, current }, now: () => ports.now().toISOString() };
  };
  /** The home may be open in another tab, or beside the assistant that made this change: it draws what is kept before it saves over it. */
  const announced = async <Result>(written: Result | Promise<Result>): Promise<Result> => {
    const result = await written;
    if (ports.homeDirectory) homeLayoutChanged(ports.homeDirectory, projectId);
    return result;
  };
  const arranged = async <Result>(caller: ActionExecutionContext, written: Promise<Result>): Promise<Result> => {
    const result = await announced(written);
    if (ports.homeDirectory) releaseHomePictures(ports.homeDirectory, { actor_id: caller.actor_id, project_id: projectId }, () => createHomeLayouts(store.db, caller).pieces());
    return result;
  };
  return {
    provider: { provider_id: SURFACES_PROVIDER_ID, kind: "system", title: "操作面组合", title_text: { owner: "workbench", key: "workbench.provider.surfaces" }, project_id: projectId },
    definitions: SURFACE_ACTION_DEFINITIONS,
    handlers: [
      bindActionHandler(surfaceCompositionActions.compose, (input, caller) => service.compose(input, forCall(caller, input.slot.kind))),
      bindActionHandler(surfaceCompositionActions.correct, (input, caller) => {
        const corrected = service.correct(input, forCall(caller, input.slot.kind));
        return input.slot.kind === "home" ? announced(corrected) : corrected;
      }),
      bindActionHandler(surfaceCompositionActions.candidates, async (_input, caller) => {
        const own = bindActionClient(client, () => caller);
        const [views, { skills }] = await Promise.all([own.discover(), own.invoke({ ...skillCatalogActions.list, provider_id: SKILLS_PROVIDER_ID }, {})]);
        return { candidates: surfaceCandidates(views, skills, view => isMcpToolCapability(view.capability_id), { project_id: projectId }) };
      }),
      bindActionHandler(surfaceCompositionActions.blocks, async (_input, caller) => ({ blocks: await listBlocks(forCall(caller)) })),
      bindActionHandler(surfaceCompositionActions.readBlocks, async ({ blocks }, caller) => ({ results: await readBlocks(blocks, forCall(caller)) })),
      bindActionHandler(homeLayoutActions.read, (_input, caller) => layout(caller).layouts.read()),
      bindActionHandler(homeLayoutActions.save, (input, caller) => {
        if (!isDirectLocalPerson(caller) && input.pieces?.some(piece => piece.content.kind === "card" || piece.content.kind === "page")) {
          throw new ActionError("actions.forbidden", "Only the person can write card or page pieces to the home layout", { text_key: "common.error.forbidden" });
        }
        const { layouts, control, now } = layout(caller);
        return arranged(caller, layouts.save(input, control, now));
      }),
      bindActionHandler(homeLayoutActions.undo, (input, caller) => { const { layouts, control, now } = layout(caller); return arranged(caller, layouts.undo(control, now, input)); }),
      bindActionHandler(homeLayoutActions.usages, (input, caller) => {
        const home = ports.homeDirectory, manifest = home && input.plugin_id ? pluginReachDirectory(home).get(input.plugin_id)?.manifest : undefined;
        const on = manifest !== undefined && ports.readCatalog(catalog => projectPluginJudge(catalog, projectId, home)(manifest.plugin_uuid)) === true;
        return { usages: homeUsages(input, layout(caller).layouts, manifest && home ? { manifest, home, on } : undefined, caller.locale) };
      }),
      bindActionHandler(homeLayoutActions.reset, (_input, caller) => { const { layouts, control, now } = layout(caller); return arranged(caller, layouts.reset(control, now)); }),
    ],
  };
}

function retainCatalog(original: ReturnType<typeof surfaceHomeDirectory> | undefined, plugins: readonly SurfacePlugin[], sample: ReturnType<typeof surfaceSampleFor>) {
  if (!original || original.plugins.length !== plugins.length || !plugins.every((plugin, index) => original.plugins[index] === plugin))
    throw new ActionError("actions.provider_changed", "Presentation plugin directory missing", { text_key: "common.error.conflict" });
  if (sample) sample.catalogRetained = true;
  return original.assertCurrent;
}

function homePorts(host: SurfaceHostPorts, homeDirectory: string, sample: ReturnType<typeof surfaceSampleFor>,
  read: (view: ActionView, input: PageRequest, signal: AbortSignal, assertCurrent: () => void) => Promise<PresentationOverviewPage>) {
  let catalog: ReturnType<typeof surfaceHomeDirectory> | undefined;
  const ports: NonNullable<SurfaceComposePorts["home"]> = {
    overview: (view, signal, assertCurrent, wanted) => readPresentationOverview(page => read(view, page, signal, assertCurrent), signal, wanted),
    acceptsEmptyInput: view => compileActionSchema(view.action.input_schema)({}) === true,
    hiddenAboveLabel: count => ({ owner: "workbench", key: "workbench.home.hidden-above", args: [{ name: "count", kind: "number", number: count }] }),
    ...(sample?.deadline ? { deadline: sample.deadline } : {}),
    retainCatalog: plugins => retainCatalog(catalog, plugins, sample),
  };
  return { ports, catalog() {
    catalog = sample?.catalog ?? surfaceHomeDirectory({ ...host, homeDirectory });
    return catalog.plugins;
  } };
}
