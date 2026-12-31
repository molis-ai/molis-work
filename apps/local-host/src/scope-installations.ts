import { isDeepStrictEqual } from "node:util";
import { ActionError, actionErrorFromAvailability, answersModel, bindActionHandler, PERSONAL_SPACE_PROJECT_ID as ACTION_PERSONAL_SPACE_ID, pluginsBehind, type ActionCallContext, type ActionProviderRegistration, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { KitSource } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { capability, permissionScopeKey, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  OVERVIEW_KINDS, OVERVIEW_PROVIDER_ID, OVERVIEW_SUMMARY_FIELDS, overviewReadAction,
  type OverviewKind, type OverviewReadResult, type PluginInstanceRecord, type PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { skillErrors } from "@molis-ai/molis-work-contracts/services/skills";
import type { PluginHostLifecycle } from "@molis-ai/molis-work-plugin-runtime";
import { overviewReaderKind, type OverviewGrant } from "@molis-ai/molis-work-service-search";
import { pluginNameWords, pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { overviewRowsFor, type HomeOverviewPartition, type HomeOverviewSource } from "./home-overview.js";
import { hasPackage, isPersonalSkillPack, sameInstalledRelease } from "./installed-release.js";
import { activationMatchesInstallation, installedPluginEntries, type InstalledPluginEntry } from "./installed-stage-identity.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { activePermissionService } from "./permission-host.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { personalSpaceMembershipOf, readPartitionPluginMembershipSet } from "./project-plugin-state.js";
import { installedHomePlugins, installedPluginsInProject, personalSpacePluginRows, readHomeInstallRecords, type ProjectPluginHost } from "./project-plugin-ports.js";
import { runningProjectPluginPlatforms } from "./project-plugin-state.js";
import { directoryWordResolver, installationText } from "./ui-text-provider.js";

/** One installation a call's scope reaches: the Home's, or the calling project's, with a check that it is still the one read. */
export interface ScopeInstallation extends InstalledPluginEntry {
  scope: "home" | "project";
  /** A partition member can be enabled in the kit while its runtime is asleep. */
  kitEnabled: boolean;
  /** The captured installation still holds (its identity and state); throws `not_current` otherwise. */
  assertCurrent(): void;
  readLocalePacks(): PluginTextReader | null;
}

/** Installation identity, including its current state, is rechecked after any asynchronous permission check. */
function currentInstallation(record: PluginInstanceRecord, current: () => PluginInstanceRecord | null): () => void {
  const identity = (value: PluginInstanceRecord) => [value.install_id, value.installation_generation, value.plugin_id,
    value.manifest_digest, value.package_digest, value.state, value.grants];
  const expected = identity(record);
  return () => {
    const now = current();
    if (!now || !isDeepStrictEqual(identity(now), expected)) {
      throw skillErrors.read_refused("Skill installation changed", { key: "workbench.unavailable-plugin-stage.installation-changed" }, { reason: "not_current" });
    }
  };
}

/**
 * The words of an installation: its running instance's, else the package its row runs (`installationText`), the same for every plugin. A
 * partition may list its installation without running it there, so a running instance alone would leave its name and summary unread.
 */
function currentWords(record: PluginInstanceRecord, supervisors: readonly (PluginHostLifecycle | undefined)[], home?: string): PluginTextReader | null {
  for (const supervisor of supervisors) {
    const source = supervisor?.activeInstance?.(record.plugin_id)?.source?.();
    if (source && activationMatchesInstallation(record, source)) return pluginTextReader(source.activation);
  }
  return installationText(record, home);
}

/**
 * The installations a call reaches, read once: the Home's and, with a project, the project's. A project installation shadows the same
 * UUID's Home installation. The Skill catalog and the AI kit's reporters read the same list.
 */
type ScopeSnapshot = { reference?: LocalHostProjectReference; installations: ScopeInstallation[] };

export async function scopeInstallations(source: ProjectPluginHost, caller: ActionCallContext): Promise<ScopeSnapshot> {
  return scopeInstallationsFor(source, caller.project_id);
}

/** Scope installations for either a project (`projectId` non-null) or the personal Home (`projectId` null/undefined). */
export async function scopeInstallationsFor(source: ProjectPluginHost, projectId?: string | null): Promise<ScopeSnapshot> {
  const reference = projectId ? source.host.projects().find(project => project.project_id === projectId) : undefined;
  if (projectId && !reference) throw new ActionError("actions.scope_mismatch", "Missing current project", { text_key: "common.error.forbidden" });
  const home = source.options.homeDirectory;
  const homeRows = reference ? installedHomePlugins(home) : personalSpacePluginRows(home);
  const projectRows = reference ? await installedPluginsInProject(source, reference.project_id) : [];
  return collectInstallations(source, homeRows, reference, projectRows);
}

/** Recommendations reuse the catalog's installation readers without preparing a project or loading the action directory. */
export async function observedScopeInstallations(source: ProjectPluginHost, reference: LocalHostProjectReference): Promise<ScopeSnapshot> {
  let rows: InstalledPluginEntry[] = [];
  try { rows = installedHomePlugins(source.options.homeDirectory); } catch { /* A Home install table that cannot be read offers nothing here. */ }
  return collectInstallations(source, rows, reference);
}

function livePartitionRecord(source: ProjectPluginHost, reference: LocalHostProjectReference | undefined, installId: string): PluginInstanceRecord | null {
  if (!reference || source.ownerClosing?.() || source.host.lifecycle() !== "running") return null;
  const open = source.host.projects().find(row => row.project_id === reference.project_id);
  if (!open || open.state !== "ready") return null;
  const runtime = source.host.openRuntimes().find(item => item.project_id === reference.project_id);
  if (!runtime || !runtime.store.db.open) return null;
  try { return pluginInstallRecords(runtime.store.db).get(installId); }
  catch { return null; }
}

async function collectInstallations(
  source: ProjectPluginHost,
  homeRows: InstalledPluginEntry[],
  reference?: LocalHostProjectReference,
  preparedProjectRows?: InstalledPluginEntry[],
): Promise<ScopeSnapshot> {
  const project = reference ? await source.host.withExistingRuntime(reference, async runtime => {
    // Built-in and installed plugins run on the project's one platform (47-1 B).
    const platforms = await runningProjectPluginPlatforms(runtime.store, runtime.project_id);
    const supervisors = platforms.map(platform => platform.supervisor);
    const rows = preparedProjectRows ?? installedPluginEntries(runtime.store.db);
    return { rows, supervisors };
  }) : null;
  const homeDir = source.options.homeDirectory;
  // A personal Skill pack runs in the partition as a member of every partition, and is the person's (user decision 2026-11-28): its scope is the Home's.
  const projectInstallations: ScopeInstallation[] = (project?.rows ?? []).map((row): ScopeInstallation => ({
    ...row,
    scope: isPersonalSkillPack(row.manifest) ? "home" : "project",
    kitEnabled: row.record.state === "running",
    readLocalePacks: () => currentWords(row.record, project!.supervisors, homeDir),
    assertCurrent: currentInstallation(row.record, () => livePartitionRecord(source, reference, row.record.install_id)),
  }));
  // A personal Skill pack runs in the partitions, not in the Home's own host (user decision 2026-11-28): a Home-level read takes its verified
  // Manifest from its kept package, so the person's own Skills are offered without a project too.
  // At Home scope (no project), partition-run plugins (built-in and installed alike) belong to the personal space (`personal`): their durable
  // Home install row stays `installed` (batch 109-3), so we reflect their actual membership, switch-off (`disabled_at`), startup failure, and
  // live personal runtime state without waking a closed partition or special-casing any plugin.
  const personalRef = !reference ? source.host.projects().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID) : undefined;
  const personalLive = personalRef ? await source.host.withExistingRuntime(personalRef, async runtime => {
    const platforms = await runningProjectPluginPlatforms(runtime.store, runtime.project_id);
    return {
      rows: new Map(installedPluginEntries(runtime.store.db).map(row => [row.record.install_id, row])),
      supervisors: platforms.map(platform => platform.supervisor),
    };
  }) : null;
  const personalMembership = !reference
    ? await readPartitionPluginMembershipSet(homeDir, PERSONAL_SPACE_PROJECT_ID)
    : { state: "unknown" as const };
  const partitionHost = existingPartitionPluginHost(homeDir);
  const projectHomeRecord = (record: PluginInstanceRecord, live: PluginInstanceRecord | null, manifest?: PluginManifest): {
    record: PluginInstanceRecord; manifest?: PluginManifest; kitEnabled: boolean;
  } | undefined => {
    const personalSkill = isPersonalSkillPack(manifest);
    if (reference) {
      if (!personalSkill) return undefined;
      const offered = personalSkill && record.state === "installed" ? { ...record, state: "running" as const } : record;
      return { record: offered, manifest, kitEnabled: offered.state === "running" };
    }
    const status = personalSpaceMembershipOf(record, { membership: personalMembership, isPersonalSkill: personalSkill });
    if (!status) return undefined;
    if (status.disabled) return { record: { ...record, state: "disabled" }, manifest, kitEnabled: false };
    const state = record.state === "installed" && live && sameInstalledRelease(record, live) && record.package_digest === live.package_digest ? live.state : record.state;
    const kitEnabled = !partitionHost?.failure(record.plugin_id, PERSONAL_SPACE_PROJECT_ID)
      && (state === "running" || (state === "installed" && (personalMembership.state === "known" || personalSkill)));
    // Personal content skills are offered even with their partition closed. Other packages retain their Home lifecycle for skill reads.
    const offered = personalSkill && record.state === "installed" && kitEnabled ? { ...record, state: "running" as const } : record;
    return { record: offered, manifest, kitEnabled };
  };
  const readHomeRecord = (installId: string, manifest?: PluginManifest): PluginInstanceRecord | null => {
    const live = !reference ? livePartitionRecord(source, personalRef, installId) : null;
    let now: PluginInstanceRecord | null = null;
    try { now = homeDir ? readHomeInstallRecords(homeDir).find(record => record.install_id === installId) ?? null : null; } catch { now = null; }
    if (!now || now.state === "uninstalled") return null;
    return projectHomeRecord(now, live, manifest)?.record ?? null;
  };
  const homeInstallations: Array<readonly [string, ScopeInstallation]> = [];
  for (const row of homeRows) {
    const liveRow = !reference ? personalLive?.rows.get(row.record.install_id) : undefined;
    const projected = projectHomeRecord(row.record, liveRow?.record ?? null, row.manifest);
    if (!projected) continue;
    homeInstallations.push([row.record.install_id, {
      ...row,
      record: projected.record,
      manifest: projected.manifest,
      kitEnabled: projected.kitEnabled,
      scope: "home" as const,
      readLocalePacks: () => currentWords(row.record, personalLive?.supervisors ?? [], homeDir),
      assertCurrent: currentInstallation(projected.record, () => readHomeRecord(row.record.install_id, projected.manifest)),
    }]);
  }
  // Shelf is a fixed platform part with no plugin-runtime.db row (113-4 ①, S-34): include it while live so its prompts and display words stay in the AI kit.
  const shelf = source.shelf();
  const shelfRecord = shelf?.installation(shelf.record.install_id);
  if (shelf && shelfRecord) {
    homeInstallations.push([shelfRecord.install_id, {
      record: shelfRecord,
      manifest: shelf.manifest,
      kitEnabled: true,
      scope: "home" as const,
      readLocalePacks: () => currentWords(shelfRecord, [shelf.lifecycle], homeDir),
      assertCurrent: currentInstallation(shelfRecord, () => shelf.installation(shelfRecord.install_id)),
    }]);
  }
  const installations = new Map<string, ScopeInstallation>([
    ...homeInstallations,
    ...projectInstallations.map(row => [row.record.install_id, row] as const),
  ]);
  // Decision 67: in a partition, a catalog plugin that partition has not enabled offers nothing there. Its installation is the Home's, so
  // without this its methods, roles and Agent declarations would be listed in every partition; the judgement is the one actions use
  // (`projectPluginReach`), read now. Packages outside the catalog are not its to judge (`undefined`) and stay. A Host with no project catalog
  // has no partition plugins to enable, so nothing there is the catalog's to judge either.
  const reaches = reference && source.localHost ? await source.localHost.projectPluginReach(reference.project_id).catch((error: unknown) => {
    if (errorCode(error) === "host.catalog_unavailable") return undefined;
    throw error;
  }) : undefined;
  return {
    reference,
    installations: [...installations.values()].filter(
      row => (hasPackage(row.record) && row.record.state === "disabled") || reaches?.(row.record.plugin_id) !== false,
    ),
  };
}

/**
 * Installations taken off with their data kept, in the call's scope: the AI kit shows each as a header with the way back (§4.4).
 * Read from the install records, which keep them; nothing of what they held is read.
 */
export async function keptUninstalled(source: ProjectPluginHost, reference: LocalHostProjectReference | undefined): Promise<PluginInstanceRecord[]> {
  const kept = (records: readonly PluginInstanceRecord[]) => records.filter(record => record.state === "uninstalled" && record.retain_private_data);
  const home = kept(installedHomePlugins(source.options.homeDirectory).map(row => row.record));
  const project = reference ? await source.host.withRuntime(reference, runtime => kept(pluginInstallRecords(runtime.store.db).list())) : [];
  return [...home, ...project];
}

/** The install record supplies the identity and publisher shown in the kit. */
export function kitPluginSource(record: PluginInstanceRecord, manifest: PluginManifest | undefined, title = manifest?.name ?? record.plugin_id): Extract<KitSource, { kind: "plugin" }> {
  return {
    kind: "plugin",
    plugin_id: record.plugin_id,
    title,
    install_id: record.install_id,
    publisher_label: manifest?.publisher?.publisher_id ?? record.publisher_id,
  };
}

// An installation that does not run here (the Home row of a plugin that runs in the partitions) has no live Manifest; it is named by the declaration it was installed with, which the build
// registered when the digests match (the same source its words come from), and by its UUID only when neither is there.
export function kitPluginWords({ manifest, record, readLocalePacks }: ScopeInstallation, locale?: string): { name: string; summary?: string } {
  return manifest ? pluginNameWords(manifest, directoryWordResolver(readLocalePacks(), locale)) : { name: record.plugin_id };
}

/** Where the overview read looks: the Home and its partitions now, with Personal Space cross-space permissions read live on every call. */
export interface OverviewReadPorts {
  source(): HomeOverviewSource | undefined;
  partitions(): Promise<readonly HomeOverviewPartition[]>;
  /** Optional fallback when no Home `UnifiedPermissionService` is registered (unit tests). */
  grants?(): readonly OverviewGrant[];
}

const privateOverview = {
  available: false,
  code: "actions.forbidden",
  reason: "Overview requires the person or their authorized assistant",
  text_key: "workbench.overview.error.private",
} as const;
const PERSONAL_SCOPE_KEY = permissionScopeKey({ kind: "partition", partitionId: ACTION_PERSONAL_SPACE_ID });
const PERSONAL_SUBJECT_KEY = `space:${ACTION_PERSONAL_SPACE_ID}`;

/** Who may read: the person, or the assistant acting for them; a project Agent, MCP client, workflow, plugin or delegated call may not. */
function overviewAvailability(caller: ActionCallContext) {
  const reader = overviewReaderKind(caller);
  // What a plugin of a project had an Agent do is given to that project: other projects are read for one in the personal space alone, and only for the one
  // that opened the conversation. Another that is given what comes of it may not read them itself (C-11).
  if (reader === "assistant" && (pluginsBehind(caller).length && caller.project_id !== ACTION_PERSONAL_SPACE_ID || (caller.answers_plugins?.length ?? 0) > (caller.project_id === ACTION_PERSONAL_SPACE_ID ? 1 : 0))) return privateOverview;
  if (reader !== null) return { available: true } as const;
  return privateOverview;
}

/**
 * Computes the partitions the personal assistant may read right now from `UnifiedPermissionService` (D-13, C-11):
 * - Personal space's own partition is same-space.
 * - Any other project requires `space:cross` AND (`space:use:<projectId>` OR `space:use:all`) on `partition:personal`.
 * - Tick grants all summary fields permanently until the person revokes it (`C-09`).
 */
function assistantCrossSpaceGrants(
  permissions: UnifiedPermissionService,
  caller: ActionCallContext,
  partitions: readonly HomeOverviewPartition[],
): readonly OverviewGrant[] {
  const grants: OverviewGrant[] = [];
  for (const partition of partitions) {
    const decision = permissions.check({
      scope: { kind: "partition", partitionId: partition.project_id },
      subject: { kind: "assistant" },
      caller: { principal: { kind: "assistant" }, project_id: ACTION_PERSONAL_SPACE_ID, call_id: caller.call_id },
      capability: capability.action(overviewReadAction.capability_id),
      effect: "read",
    });
    if (decision.verdict === "allow") grants.push({ partition_id: partition.project_id, fields: OVERVIEW_SUMMARY_FIELDS });
  }
  return grants;
}

const TIME_FIELDS = ["due_at", "remind_at", "starts_at", "ends_at", "occurred_at", "started_at", "updated_at"] as const;
/** The same instants on the clock of this computer: a model reads the day off the text, and a to-do due that day is the next one in UTC west of it. */
const localInstant = (iso: string): string => {
  const at = new Date(iso), away = -at.getTimezoneOffset(), size = Math.abs(away), two = (value: number) => String(Math.trunc(value)).padStart(2, "0");
  return Number.isNaN(at.getTime()) ? iso : `${new Date(at.getTime() + away * 60_000).toISOString().slice(0, 19)}${away < 0 ? "-" : "+"}${two(size / 60)}:${two(size % 60)}`;
};
const inLocalTime = (row: OverviewReadResult["items"][number]): OverviewReadResult["items"][number] =>
  ({ ...row, fields: { ...row.fields, ...Object.fromEntries(TIME_FIELDS.flatMap(name => { const value = (row.fields as Record<string, unknown>)[name]; return typeof value === "string" ? [[name, localInstant(value)]] : []; })) } });

/**
 * `overview.read@1` (specs/unified-partition-plugins §6.1, D-13): the person reads every partition's overview; the personal
 * assistant only what the person ticked under Personal Space › Space Settings (`space:cross` + `space:use:<id|all>` in
 * `UnifiedPermissionService`), intersected with the partitions readable now. Checked before the read and again before delivery,
 * and turning off the cross-space switch aborts an in-flight read immediately (C-09). Dormant partitions stay closed.
 */
export function overviewReadProvider(ports: OverviewReadPorts): ActionProviderRegistration {
  return {
    provider: { provider_id: OVERVIEW_PROVIDER_ID, kind: "system", title: "跨项目总览", title_text: { owner: "workbench", key: "workbench.provider.overview" } },
    definitions: [overviewReadAction],
    handlers: [{
      ...bindActionHandler(overviewReadAction, async (input, caller): Promise<OverviewReadResult> => {
        const reader = overviewReaderKind(caller), allowed = overviewAvailability(caller);
        if (reader === null || !allowed.available) throw actionErrorFromAvailability(privateOverview);
        const source = ports.source();
        if (!source) return { items: [], next_cursor: null };
        const kinds = (input.kinds?.length ? input.kinds : [...OVERVIEW_KINDS]).filter((kind): kind is OverviewKind => (OVERVIEW_KINDS as readonly string[]).includes(kind));
        const permissions = activePermissionService(source.home);
        const revocation = reader === "assistant" && permissions ? new AbortController() : undefined;
        const stopRevoked = reader === "assistant" && permissions
          ? permissions.onRevoked(event => {
            if (event.scopeKey === PERSONAL_SCOPE_KEY && event.subjectKey === PERSONAL_SUBJECT_KEY && event.capability === capability.spaceCross) {
              revocation?.abort(new ActionError("actions.forbidden", "Personal cross-space access disabled", { text_key: "workbench.overview.error.cross-space" }));
            }
          })
          : undefined;
        const effectiveSignal = revocation
          ? (caller.signal ? AbortSignal.any([caller.signal, revocation.signal]) : revocation.signal)
          : caller.signal;
        const effectiveCaller: ActionCallContext = effectiveSignal ? { ...caller, signal: effectiveSignal } : caller;
        try {
          effectiveCaller.signal?.throwIfAborted();
          const partitions = await ports.partitions();
          effectiveCaller.signal?.throwIfAborted();
          const read = await overviewRowsFor(
            source,
            effectiveCaller,
            partitions,
            () => reader === "assistant"
              ? (permissions ? assistantCrossSpaceGrants(permissions, effectiveCaller, partitions) : (ports.grants?.() ?? []))
              : [],
            { cursor: input.cursor, page_size: input.page_size, kinds },
            { recheckPartitions: () => ports.partitions() },
          );
          effectiveCaller.signal?.throwIfAborted();
          let items = read?.items ?? [];
          let next_cursor = read?.next_cursor ?? null;
          // If AI-exclusion filtering emptied this page while more rows remain, advance to the next non-empty page without skipping rows.
          if (read && (reader === "assistant" || answersModel(effectiveCaller))) {
            while (!items.length && next_cursor !== null) {
              effectiveCaller.signal?.throwIfAborted();
              const page = read.currentPage({ cursor: next_cursor });
              items = page.items;
              next_cursor = page.next_cursor;
            }
          }
          if (reader === "assistant" || answersModel(effectiveCaller)) items = items.map(inLocalTime);
          const named = new Set(items.map(row => row.partition_id));
          return { items, next_cursor, spaces: partitions.filter(({ project_id }) => named.has(project_id)).map(({ project_id, display_name }) => ({ partition_id: project_id, title: display_name })), ...(read?.updating && { updating: true }), ...(read?.unavailable?.length && { incomplete: true }) };
        } finally {
          stopRevoked?.();
        }
      }),
      availability: overviewAvailability,
    }],
  };
}
