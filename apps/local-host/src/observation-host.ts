import {
  findSubjectReader, isSubjectReader, retainActionAuthority,
  type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  OBSERVATION_PROVIDER_ID, observationActions,
  type ObservationDetail, type ObservationEvidenceInput, type ObservationService, type ObservationSubject,
} from "@molis-ai/molis-work-contracts/services/observation";
import { currentCallId, refusalExpected, type CallObserved } from "@molis-ai/molis-work-kernel";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { forgetPluginQuestions } from "@molis-ai/molis-work-service-evaluation";
import {
  OBSERVATION_HOME_TABLES, ObservationLayer, observationKeys, purgeObservationPluginFile,
  type CoveragePlanEntry, type ObservationEnvironment, type PluginPurge,
} from "@molis-ai/molis-work-service-observation";
import { createLazyFileSecretStore } from "@molis-ai/molis-work-storage";
import { invalidateExecutorOffers } from "./work-executor.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { modelBillingLookup } from "@molis-ai/molis-work-service-models";
import { observationShellDoor } from "./observation-http.js";
import { liveObservation, setLiveObservation } from "./observation-live.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { PRODUCT_VERSION } from "./product-version.js";
import { WORK_RECORDS_PRIORITY, projectDeletedRegistrar } from "./project-deleted-hooks.js";
import type { ProjectVersionStores } from "./project-version-stores.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

// ---- Observation host lifecycle & ports ----

export interface HostObservation {
  readonly layer: ObservationLayer;
  readonly provider: ActionProviderRegistration;
  readonly observed: CallObserved;
  sink(service: ObservationService): ReturnType<ObservationLayer["sink"]>;
  projectOpened(projectId: string): Promise<void>;
  pluginPurged(purge: PluginPurge): void;
  close(): void;
}

export function observationPluginDataCleared(home: string, record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "execution">, projectId?: string): void {
  const purge: PluginPurge = { plugin_id: record.plugin_id, install_ids: [record.install_id],
    provider_ids: [...new Set([record.install_id, resolveActionProviderId(record)])], ...(projectId ? { project_id: projectId } : {}) };
  const live = liveObservation(home);
  if (live) live.pluginPurged(purge);
  else purgeObservationPluginFile(home, purge, new Date().toISOString());
  forgetPluginQuestions(home, purge);
}

export const CLOCK_ENTRY = "schedule";

export interface HostObservationPorts {
  readonly catalogProjects?: () => Promise<readonly string[] | undefined>;
  readonly openProjects?: () => LocalHostStatus["projects"];
  readonly withOpenProject?: <T>(reference: LocalHostProjectReference, fn: (runtime: ProjectVersionStores) => T | Promise<T>) => Promise<T | null>;
  readonly actionClientFor?: (reference?: LocalHostProjectReference) => ActionClient;
  readonly readableProjects?: ObservationEnvironment["readableProjects"];
  readonly resolveSubject?: ObservationEnvironment["resolveSubject"];
}

export function hostObservationPorts(
  homeDirectory: string,
  localHost: { actionClient(reference: LocalHostProjectReference): ActionClient; homeActionClient(): ActionClient },
  host: { projects(): LocalHostStatus["projects"]; withExistingRuntime<T>(reference: LocalHostProjectReference, fn: (runtime: ProjectVersionStores) => T | Promise<T>): Promise<T | null> },
  catalogRunner: () => LocalWebCatalogRunner | undefined,
): HostObservationPorts {
  return {
    catalogProjects: () => {
      const runner = catalogRunner();
      return runner ? runner({ homeDirectory }, catalog => catalog.listPartitions().map(project => project.project_id)) : Promise.resolve(undefined);
    },
    openProjects: () => host.projects(),
    withOpenProject: (reference, fn) => host.withExistingRuntime(reference, fn),
    actionClientFor: reference => reference ? localHost.actionClient(reference) : localHost.homeActionClient(),
  };
}

export function runtimeObservationCoverage(home: string): {
  readonly extraCoverage: readonly CoveragePlanEntry[];
  readonly flowOwners: ReadonlySet<string>;
} {
  const extraCoverage: CoveragePlanEntry[] = [];
  const flowOwners = new Set<string>();
  const seenFacts = new Set<string>();
  const collect = (manifest: PluginManifest | undefined) => {
    const entries = manifest?.observation?.coverage;
    if (!manifest || !entries?.length) return;
    const owner = `plugin:${manifest.plugin_uuid}`;
    const prefix = `${manifest.plugin_uuid}.`;
    for (const entry of entries) {
      if (typeof entry?.fact !== "string" || !entry.fact.startsWith(prefix) || !Array.isArray(entry.entries) || !entry.entries.length) continue;
      const key = `${owner}\u0000${entry.fact}`;
      if (seenFacts.has(key)) continue;
      seenFacts.add(key);
      extraCoverage.push({
        owner, fact: entry.fact, entries: entry.entries, state: entry.state,
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.record_kind ? { record_kind: entry.record_kind } : {}),
      });
      if (entry.record_kind === "flow") flowOwners.add(manifest.plugin_uuid);
    }
  };
  for (const manifest of effectivePluginManifests(undefined, home)) collect(manifest);
  return { extraCoverage, flowOwners };
}

function createSubjectResolver(
  ports: HostObservationPorts,
  readableProjects: ObservationEnvironment["readableProjects"],
): NonNullable<ObservationEnvironment["resolveSubject"]> {
  return async (projectId, subject, caller) => {
    const live = readableProjects ? await readableProjects() : undefined;
    if (projectId !== null && live !== undefined && !live.includes(projectId)) return "missing";
    const openRef = projectId !== null
      ? (ports.openProjects?.() ?? []).find(project => project.project_id === projectId && project.state === "ready")
      : undefined;
    if (projectId !== null && (subject.kind === "artifact" || subject.kind === "artifacts" || subject.kind === "process_item" || subject.kind === "process_items")) {
      if (!openRef || !ports.withOpenProject) return "unverified";
      const parsedVersion = subject.version !== undefined ? Number(subject.version) : NaN;
      if (subject.version !== undefined && (!Number.isInteger(parsedVersion) || parsedVersion <= 0)) return "unverified";
      const found = await ports.withOpenProject(openRef, runtime => {
        const store = subject.kind === "process_item" || subject.kind === "process_items" ? runtime.processItems.query : runtime.artifacts.query;
        const record = subject.version !== undefined
          ? store.getLineVersion(projectId, subject.id, parsedVersion)
          : store.getArtifactVersion(projectId, { version_uuid: subject.id }) ?? store.latestArtifactVersion(projectId, subject.id);
        return record !== null && record.availability === "available";
      });
      return found === null ? "unverified" : found ? "resolved" : "missing";
    }
    if (!ports.actionClientFor || !caller) return "unverified";
    try {
      const client = ports.actionClientFor(openRef);
      const scopedCaller = caller.project_id === projectId ? caller : { ...caller, project_id: projectId };
      const origin = (scopedCaller as Partial<ActionExecutionContext>).current_action ?? { ...observationActions.recordsQuery, provider_id: OBSERVATION_PROVIDER_ID };
      const nested = retainActionAuthority(scopedCaller, origin);
      const views = await client.discover(nested);
      let resolvedKind = subject.kind;
      let lookup = findSubjectReader(views, resolvedKind);
      if (lookup.found === "none") {
        const providerReaders = views.filter(view =>
          isSubjectReader(view.action)
          && view.action.subject_kinds.length === 1
          && (view.provider.plugin_id === subject.kind || view.provider.provider_id === subject.kind || view.capability_id.startsWith(`${subject.kind}.`)),
        );
        if (providerReaders.length === 1) {
          resolvedKind = providerReaders[0]!.action.subject_kinds[0]!;
          lookup = findSubjectReader(views, resolvedKind);
        }
      }
      if (lookup.found !== "one" && lookup.found !== "ambiguous") return "unverified";
      const candidates = lookup.found === "one" ? [lookup.view] : lookup.views;
      const resolvedContexts: Array<{ revision: string }> = [];
      let allMissing = true;
      for (const view of candidates) {
        try {
          const { context } = await resolveActionSubject(client, nested, { kind: resolvedKind, id: subject.id }, views, { provider_id: view.provider.provider_id });
          resolvedContexts.push(context);
        } catch (error) {
          if (!/not_found$/u.test(String((error as { code?: unknown }).code ?? ""))) allMissing = false;
        }
      }
      if (resolvedContexts.length === 1) {
        const context = resolvedContexts[0]!;
        if (subject.version !== undefined && String(context.revision) !== String(subject.version)) return "unverified";
        return "resolved";
      }
      return resolvedContexts.length === 0 && allMissing ? "missing" : "unverified";
    } catch (error) {
      if (/not_found$/u.test(String((error as { code?: unknown }).code ?? ""))) return "missing";
      return "unverified";
    }
  };
}

export function createHostObservation(home: string, ports: HostObservationPorts = {}): HostObservation {
  const projects = new Map<string, "user">();
  let seenAnyProject = false;
  const defaultReadableProjects: NonNullable<ObservationEnvironment["readableProjects"]> = async () => {
    const catalogIds = await ports.catalogProjects?.();
    const open = ports.openProjects?.() ?? [];
    const closing = new Set(open.filter(project => project.state === "closing").map(project => project.project_id));
    if (catalogIds !== undefined) return catalogIds.filter(id => !closing.has(id));
    if (open.length > 0 || seenAnyProject) return open.filter(project => project.state !== "closing").map(project => project.project_id);
    return undefined;
  };
  const readableProjects = ports.readableProjects ?? ((ports.catalogProjects || ports.openProjects) ? defaultReadableProjects : undefined);
  const resolveSubject = ports.resolveSubject ?? ((ports.actionClientFor || ports.withOpenProject) ? createSubjectResolver(ports, readableProjects) : undefined);

  const env: ObservationEnvironment = {
    platformVersion: PRODUCT_VERSION,
    now: () => new Date(),
    projectClass: id => projects.get(id),
    ...(readableProjects ? { readableProjects } : {}),
    ...(resolveSubject ? { resolveSubject } : {}),
    modelBilling: () => modelBillingLookup(home),
  };
  const secrets = createLazyFileSecretStore(home);
  const automaticSecrets = createLazyFileSecretStore(home, { keychain: "cached" });
  let closed = false, stepDown = () => {};
  const layer = new ObservationLayer({
    home,
    env,
    extraCoverage: () => runtimeObservationCoverage(home).extraCoverage,
    flowOwners: () => runtimeObservationCoverage(home).flowOwners,
    onSettingsChanged: () => { if (!closed) platformChanged(home, "observation"); },
    keys: hasEvidence => {
      const automatic = observationKeys(automaticSecrets, hasEvidence), explicit = observationKeys(secrets, hasEvidence);
      return { digest: automatic.digest, seal: automatic.seal, open: explicit.open };
    },
  });
  const bound = layer.actions(caller => { observationShellDoor.entryOf(caller); });
  const { id, label } = OBSERVATION_HOME_TABLES.forgetProject!;
  const disposeOwner = projectDeletedRegistrar(home).register({ id, label, priority: WORK_RECORDS_PRIORITY, survivesRebuild: false, alive: () => !closed,
    clear: projectId => { seenAnyProject = true; projects.delete(projectId); layer.clearProject(projectId); } });
  const host: HostObservation = {
    layer,
    provider: { provider: { provider_id: OBSERVATION_PROVIDER_ID, title: "工作记录", title_text: { owner: "workbench", key: "workbench.provider.observation" }, kind: "system" }, definitions: bound.definitions, handlers: bound.handlers },
    observed: (caller, action, observation) => {
      if (!observation.outcome.ok && observation.outcome.refused && refusalExpected(observation.outcome.code)) return;
      layer.observed(caller, action, observation);
    },
    sink: service => layer.sink(service),
    projectOpened: async projectId => { seenAnyProject = true; projects.set(projectId, "user"); },
    pluginPurged: purge => { layer.purgePlugin(purge); },
    close: () => {
      if (closed) return;
      closed = true;
      stepDown();
      disposeOwner();
      layer.close();
    },
  };
  stepDown = setLiveObservation(home, host);
  return host;
}

// ---- Directory & MCP grant change observation records ----

export type GrantChangedBy = ActionCallContext | { readonly host_reason: string };

export interface GrantChange {
  readonly fact: "grants.directory" | "grants.mcp";
  readonly change: "granted" | "revoked" | "changed";
  readonly project_id: string | null;
  readonly subjects: readonly ObservationSubject[];
  readonly detail: ObservationDetail;
  readonly evidence?: readonly ObservationEvidenceInput[];
}

export function recordGrantChanges(home: string, by: GrantChangedBy, changes: readonly GrantChange[]): void {
  if (!changes.length) return;
  invalidateExecutorOffers(home);
  const live = liveObservation(home);
  const layer = live ? undefined : new ObservationLayer({
    home,
    env: { platformVersion: PRODUCT_VERSION, now: () => new Date(), projectClass: () => undefined },
    keys: has => observationKeys(createLazyFileSecretStore(home), has),
  });
  try {
    const sink = (live ?? layer!).sink("grants"), call_id = currentCallId();
    for (const change of changes) {
      const host = "host_reason" in by ? by.host_reason : undefined;
      const context = by as ActionCallContext;
      const recorder = host === undefined ? sink.bind({ ...context, project_id: change.project_id, ...(!context.call_id && call_id ? { call_id } : {}) })
        : sink.bind({ kind: "background", entry: "host", actor_id: "host", project_id: change.project_id, ...(call_id ? { call_id } : {}) });
      recorder.record({ fact: change.fact, outcome: "succeeded", stage: change.change, subjects: change.subjects,
        ...(change.evidence ? { evidence: change.evidence } : {}), detail: host === undefined ? change.detail : { ...change.detail, reason: host } });
    }
  } catch (error) { hostLog.warn("observation", "grant_record_failed", error); }
  finally { try { layer?.close(); } catch (error) { hostLog.warn("observation", "grant_store_close_failed", error); } }
}
