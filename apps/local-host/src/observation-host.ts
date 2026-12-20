import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { refusalExpected, type CallObserved } from "@molis-ai/molis-work-kernel";
import {
  findSubjectReader,
  isSubjectReader,
  retainActionAuthority,
  type ActionClient,
  type ActionExecutionContext,
  type ActionProviderRegistration,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, LocalHostStatus } from "@molis-ai/molis-work-contracts/platform/app-host";
import { OBSERVATION_PROVIDER_ID, observationActions, type ObservationService } from "@molis-ai/molis-work-contracts/services/observation";
import { createLazyFileSecretStore } from "@molis-ai/molis-work-storage";
import { OBSERVATION_HOME_TABLES, ObservationLayer, observationKeys, purgeObservationPluginFile, type CoveragePlanEntry, type ObservationEnvironment, type PluginPurge } from "@molis-ai/molis-work-service-observation";
import { forgetPluginQuestions } from "@molis-ai/molis-work-service-evaluation";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { PRODUCT_VERSION } from "./product-version.js";
import { WORK_RECORDS_PRIORITY, projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { observationShellDoor } from "./observation-shell-entry.js";
import { liveObservation, setLiveObservation } from "./observation-live.js";
import { modelBillingLookup } from "./model-price.js";
import type { ProjectVersionStores } from "./project-version-stores.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/**
 * The observation layer of the running Host (specs/observation-collection/contract-design.md §2): one per Home, in the process that runs the
 * actions. It records from the kernel's exit, gives each platform service a sink of its own, answers `observation.report@1`, and clears a
 * deleted project's records. Nothing here may fail or slow the work it records.
 */
export interface HostObservation {
  readonly layer: ObservationLayer;
  /** `system.observation` with `observation.report@1`, for the Host's one list of its own providers. */
  readonly provider: ActionProviderRegistration;
  /** The kernel's collection exit, for `CallReports.observed`. */
  readonly observed: CallObserved;
  sink(service: ObservationService): ReturnType<ObservationLayer["sink"]>;
  /** A project's runtime opened: record its data class (`"user"`). */
  projectOpened(projectId: string): Promise<void>;
  /** The person cleared a plugin's data on uninstall (§6). Never throws: a failure is the plugin's data left, which the next purge retries. */
  pluginPurged(purge: PluginPurge): void;
  close(): void;
}

/**
 * The person removed a plugin and chose to delete its data (or later discarded data they had kept): its records go, and the content of the
 * calls it answered or made (§6). `project_id`: a project-level installation, only that project's. An installation is also named
 * by the provider it answers as (`resolveActionProviderId`). The evaluation questions that hold its answers go too. Propagate failure so uninstall
 * retains its pending cleanup.
 */
export function observationPluginDataCleared(home: string, record: Pick<PluginInstanceRecord, "plugin_id" | "install_id" | "execution">, projectId?: string): void {
  const purge: PluginPurge = { plugin_id: record.plugin_id, install_ids: [record.install_id],
    provider_ids: [...new Set([record.install_id, resolveActionProviderId(record)])], ...(projectId ? { project_id: projectId } : {}) };
  const live = liveObservation(home);
  if (live) live.pluginPurged(purge);
  else purgeObservationPluginFile(home, purge, new Date().toISOString());
  // A question made from that work holds what its calls gave back (S-observation-records ⑬).
  forgetPluginQuestions(home, purge);
}

/** The entry of work a clock started (a fallen-due reminder or scheduled wakeup): the observation entry kind, not a plugin. */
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

/**
 * Collects runtime observation coverage declarations from shipped parts and all available installed plugins in this Home
 * (`PluginManifest.observation.coverage`, S22 / ai-03). Enforces per-plugin fact prefix isolation and deduplicates by `(owner, fact)`.
 */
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
        owner,
        fact: entry.fact,
        entries: entry.entries,
        state: entry.state,
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.record_kind ? { record_kind: entry.record_kind } : {}),
      });
      if (entry.record_kind === "flow") flowOwners.add(manifest.plugin_uuid);
    }
  };
  for (const manifest of effectivePluginManifests(undefined, home)) collect(manifest);
  return { extraCoverage, flowOwners };
}

export function createHostObservation(home: string, ports: HostObservationPorts = {}): HostObservation {
  const projects = new Map<string, "user">();
  let seenAnyProject = false;
  const defaultReadableProjects: NonNullable<ObservationEnvironment["readableProjects"]> = async () => {
    const catalogIds = await ports.catalogProjects?.();
    const open = ports.openProjects?.() ?? [];
    const closing = new Set(open.filter(project => project.state === "closing").map(project => project.project_id));
    if (catalogIds !== undefined) {
      return catalogIds.filter(id => !closing.has(id));
    }
    if (open.length > 0 || seenAnyProject) {
      return open.filter(project => project.state !== "closing").map(project => project.project_id);
    }
    return undefined;
  };
  const readableProjects = ports.readableProjects ?? ((ports.catalogProjects || ports.openProjects) ? defaultReadableProjects : undefined);
  const defaultResolveSubject: NonNullable<ObservationEnvironment["resolveSubject"]> = async (projectId, subject, caller) => {
    const live = readableProjects ? await readableProjects() : undefined;
    if (projectId !== null && live !== undefined && !live.includes(projectId)) return "missing";
    const openRef = projectId !== null
      ? (ports.openProjects?.() ?? []).find(project => project.project_id === projectId && project.state === "ready")
      : undefined;
    if (
      projectId !== null
      && (subject.kind === "artifact" || subject.kind === "artifacts" || subject.kind === "process_item" || subject.kind === "process_items")
    ) {
      if (!openRef || !ports.withOpenProject) return "unverified";
      const parsedVersion = subject.version !== undefined ? Number(subject.version) : NaN;
      if (subject.version !== undefined && (!Number.isInteger(parsedVersion) || parsedVersion <= 0)) return "unverified";
      const found = await ports.withOpenProject(openRef, runtime => {
        const store = subject.kind === "process_item" || subject.kind === "process_items"
          ? runtime.processItems.query
          : runtime.artifacts.query;
        // A version is named by its UUID; a line and a number (what a run may report it made) are looked up on the line.
        const record = subject.version !== undefined
          ? store.getLineVersion(projectId, subject.id, parsedVersion)
          : store.getArtifactVersion(projectId, { version_uuid: subject.id }) ?? store.latestArtifactVersion(projectId, subject.id);
        return record !== null && record.availability === "available";
      });
      if (found === null) return "unverified";
      return found ? "resolved" : "missing";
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
        // The owner reader returns its current revision. A recorded version that is not that revision
        // can no longer be checked through this reader; never report the current object as the old version.
        if (subject.version !== undefined && String(context.revision) !== String(subject.version)) return "unverified";
        return "resolved";
      }
      return resolvedContexts.length === 0 && allMissing ? "missing" : "unverified";
    } catch (error) {
      if (/not_found$/u.test(String((error as { code?: unknown }).code ?? ""))) return "missing";
      return "unverified";
    }
  };
  const resolveSubject = ports.resolveSubject ?? ((ports.actionClientFor || ports.withOpenProject) ? defaultResolveSubject : undefined);

  const env: ObservationEnvironment = {
    platformVersion: PRODUCT_VERSION,
    now: () => new Date(),
    projectClass: id => projects.get(id),
    ...(readableProjects ? { readableProjects } : {}),
    ...(resolveSubject ? { resolveSubject } : {}),
    // 75-A: a summary bills each model by the person's own prices, read once per summary from the one price table.
    modelBilling: () => modelBillingLookup(home),
  };
  const secrets = createLazyFileSecretStore(home);
  const automaticSecrets = createLazyFileSecretStore(home, { keychain: "cached" });
  const layer = new ObservationLayer({
    home,
    env,
    extraCoverage: () => runtimeObservationCoverage(home).extraCoverage,
    flowOwners: () => runtimeObservationCoverage(home).flowOwners,
    keys: hasEvidence => {
      const automatic = observationKeys(automaticSecrets, hasEvidence), explicit = observationKeys(secrets, hasEvidence);
      // Recording must not ask to unlock unrelated credentials. Explicit evidence reads retain the original access path.
      return { digest: automatic.digest, seal: automatic.seal, open: explicit.open };
    },
  });
  const bound = layer.actions(caller => { observationShellDoor.entryOf(caller); });
  let closed = false, stepDown = () => {};
  // The block's deletion step for the work records (OBSERVATION_HOME_TABLES.forgetProject), taken over to drop what waits in the queue first.
  const { id, label } = OBSERVATION_HOME_TABLES.forgetProject!;
  const disposeOwner = projectDeletedRegistrar(home).register({ id, label, priority: WORK_RECORDS_PRIORITY, survivesRebuild: false, alive: () => !closed,
    clear: projectId => { seenAnyProject = true; projects.delete(projectId); layer.clearProject(projectId); } });
  const host: HostObservation = {
    layer,
    provider: { provider: { provider_id: OBSERVATION_PROVIDER_ID, title: "工作记录", title_text: { owner: "workbench", key: "workbench.provider.observation" }, kind: "system" }, definitions: bound.definitions, handlers: bound.handlers },
    // A refusal its caller was looking for is not the person's work (the diagnostic log leaves it out the same way, §4).
    observed: (caller, action, observation) => {
      if (!observation.outcome.ok && observation.outcome.refused && refusalExpected(observation.outcome.code)) return;
      layer.observed(caller, action, observation);
    },
    sink: service => layer.sink(service),
    projectOpened: async projectId => {
      seenAnyProject = true;
      projects.set(projectId, "user");
    },
    pluginPurged: purge => {
      layer.purgePlugin(purge);
    },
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
