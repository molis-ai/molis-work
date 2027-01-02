import { decodeLinkComponent } from "@molis-ai/molis-work-contracts/platform/object-link";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { PROJECTS_CONTRACT_ID } from "@molis-ai/molis-work-contracts/modules/projects";
import { PARTITION_ENABLEMENT_SYNC_KIND } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { PLATFORM_ID_PREFIX } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { HostSurfaceRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PlatformShellTopic } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { shelfSurface } from "@molis-ai/molis-work-module-shelf/surface";
import type { SyncSelection } from "@molis-ai/molis-work-module-sync-replication";
import { studioSurface } from "@molis-ai/molis-work-plugin-studio/surface";
import { bindPlatformFrames } from "@molis-ai/molis-work-ui-host/platform-surfaces";
import { homeListeners } from "@molis-ai/molis-work-host-base";

// ── Host framed surfaces & hosted platform part routes ───────────────────────────────────────────────────────────────

const { framed } = bindPlatformFrames(studioSurface, shelfSurface);
export type HostSurface = HostSurfaceRegistration & { readonly package_name: string };
export const HOST_SURFACE_REGISTRATIONS: readonly HostSurface[] = framed.map(({ registration, package_name }) => ({
  ...registration, package_name,
}));

/** ShelfPart needs its shipped Manifest and sync binding before the plugin catalog is checked. */
export const SHELF_SURFACE = HOST_SURFACE_REGISTRATIONS.find(entry => entry.manifest === shelfSurface.manifest)!;

/** The platform parts the Host mounts itself and serves under `/api/platform/<name>/…`: Shelf (`ShelfPart`). */
const HOSTED_NAMES = new Set([SHELF_SURFACE.manifest.plugin_uuid.slice(PLATFORM_ID_PREFIX.length)]);

/**
 * A platform part the Host mounts (Shelf, 第 44B 批, 113-4) is addressed as `/api/platform/<name>/…`, under a project's path too; inside, the
 * Host routes it as its own id (`/api/plugins/system.<name>/…`). The inner spelling is not an address: from outside it is refused
 * (`null`), so a part is reached one way only. Every other path is returned unchanged.
 */
export function platformPartUrl(url: URL): URL | null {
  const inner = /^(\/projects\/[^/]+)?\/api\/plugins\/([^/]+)(?:\/|$)/u.exec(url.pathname);
  if (inner && decodeLinkComponent(inner[2]!).startsWith(PLATFORM_ID_PREFIX)) return null;
  const outer = /^(\/projects\/[^/]+)?\/api\/platform\/([a-z0-9-]+)(\/.*)$/u.exec(url.pathname);
  if (!outer || !HOSTED_NAMES.has(outer[2]!)) return url;
  const rewritten = new URL(url);
  rewritten.pathname = `${outer[1] ?? ""}/api/plugins/${PLATFORM_ID_PREFIX}${outer[2]}${outer[3]}`;
  return rewritten;
}

/** A platform part is in every project: no project adds, hides or removes it, so each project's route reaches it (S-34). */
export function isHostedPlatformPart(pluginId: string): boolean {
  return pluginId.startsWith(PLATFORM_ID_PREFIX) && HOSTED_NAMES.has(pluginId.slice(PLATFORM_ID_PREFIX.length));
}

// ── Home-wide shell change bus ───────────────────────────────────────────────────────────────────────────────────────

/**
 * That Home-wide state the shell itself shows may have changed: the Home's appearance, its sync status, a connection authorization
 * a page is waiting for. The owner says so here; the Host that holds the Home's page bus passes it to `GET /api/events` as one
 * `platform` frame, and each page reads that state again with its own authority (nothing is polled). The word carries only its topic,
 * and the project when the change is of one project's discussion.
 */
type Listener = (topic: PlatformShellTopic, project: string | null) => void;
/** One Home, however its path is spelled. */
const LISTENERS = homeListeners<Listener>("platform-changes");

/** `topic` may have changed in `home`, for `project` alone when one is named. Said synchronously after the owner's own write; the bus does the rest. */
export function platformChanged(home: string, topic: PlatformShellTopic, project: string | null = null): void {
  for (const listener of LISTENERS.of(home)) {
    try { listener(topic, project); } catch { /* one listener's fault stays its own; the write stands */ }
  }
}

/** Hear `home`'s platform changes; the returned function stops it. */
export const onPlatformChange = (home: string, listener: Listener): (() => void) => LISTENERS.add(home, listener);

// ── Platform sync collection catalog ─────────────────────────────────────────────────────────────────────────────────

/** Platform-owned stores retain their consent identities without impersonating Runtime plugins. */
export interface PlatformSyncCollection {
  readonly selection: SyncSelection;
  readonly title: string;
  readonly title_key: string;
  readonly owner: "artifacts" | "publishing" | "characters" | "project-approvals" | "project-guidance" | "acceptance"
    | "appearance" | "surfaces" | "home-layouts" | "home-pieces" | "prompt-overrides" | "blueprints" | "judgment-rules" | "person-settings" | "assistant-identity" | "attention";
  readonly store: "library" | "publishing" | "process" | "characters" | "approvals" | "guidance" | "acceptance"
    | "appearance" | "surfaces" | "home-layouts" | "home-pieces" | "prompt-overrides" | "blueprints" | "judgment-rules" | "person-settings" | "assistant-identity" | "attention";
}

/**
 * The project catalog. The Host declares `cascade_children` here, and only here: when the server permanently purges a
 * project's key it also purges every other collection's key filed under it. Plugin manifests cannot declare this.
 */
export const projectCatalogSyncSelection = { plugin_uuid: PROJECTS_CONTRACT_ID, collection_id: "projects",
  cascade_children: true } as const satisfies SyncSelection;
/** The person's partition enablement list (V4): its own kind, personal space included, filed under each partition for the server's purge. */
export const partitionEnablementSyncSelection = { plugin_uuid: PROJECTS_CONTRACT_ID, collection_id: PARTITION_ENABLEMENT_SYNC_KIND } as const satisfies SyncSelection;
export const projectApprovalSyncSelection = { plugin_uuid: "system.project-approvals", collection_id: "approvals" } satisfies SyncSelection;
export const publishingSyncSelection = { plugin_uuid: "system.publishing", collection_id: "publications" } satisfies SyncSelection;
/** The person's waiting list ("等你") and its history: the platform's own project collection, whichever plugin shows it (44B). */
export const attentionSyncSelection = { plugin_uuid: "system.attention", collection_id: "attention" } satisfies SyncSelection;

export const homeLayoutsSyncSelection = { plugin_uuid: "system.home-layouts", collection_id: "home_layouts" } satisfies SyncSelection;
export const homePiecesSyncSelection = { plugin_uuid: "system.home-pieces", collection_id: "home_pieces" } satisfies SyncSelection;

function personalConfiguration(
  owner: "appearance" | "surfaces" | "home-layouts" | "home-pieces" | "prompt-overrides" | "blueprints" | "judgment-rules" | "person-settings" | "assistant-identity",
  id: string, title: string, title_key: string,
): PlatformSyncCollection {
  return { owner, store: owner, title, title_key, selection: { plugin_uuid: "system." + owner, collection_id: id } };
}

export const PLATFORM_SYNC_COLLECTIONS: readonly PlatformSyncCollection[] = [
  { owner: "artifacts", store: "library", title: "Artifacts and pinned versions", title_key: "workbench.settings-sync.collection.artifacts-library", selection: { plugin_uuid: "system.artifacts", collection_id: "versions" } },
  { owner: "artifacts", store: "process", title: "Working materials and pinned versions", title_key: "workbench.settings-sync.collection.artifacts-process", selection: { plugin_uuid: "system.artifacts", collection_id: "process_items" } },
  // What went from the personal space to which project, and each project's references (batch 111-1). Not a choice of its own: it follows artifacts-library.
  { owner: "publishing", store: "publishing", title: "Publications and references", title_key: "workbench.settings-sync.collection.publishing", selection: publishingSyncSelection },
  { owner: "characters", store: "characters", title: "Roles", title_key: "workbench.settings-sync.collection.characters", selection: { plugin_uuid: CHARACTER_PLUGIN_ID, collection_id: "records" } },
  { owner: "project-approvals", store: "approvals", title: "Project approval records and rules", title_key: "workbench.settings-sync.collection.project-approvals", selection: projectApprovalSyncSelection },
  // A project's guidance (contract-design §9): Goals carried it in `project_goals` until batch 44.
  { owner: "project-guidance", store: "guidance", title: "Long-term project guidance", title_key: "workbench.settings-sync.collection.project-guidance", selection: { plugin_uuid: "system.project-guidance", collection_id: "guidance" } },
  // The platform's requirements and acceptance (contract-design §10.5): Goals carried a Goal's requirements in `project_goals` until batch 44.
  // It needs the approvals collection too: a decision made through the trusted-decision entry counts only once its record is here.
  { owner: "acceptance", store: "acceptance", title: "Requirements and approvals", title_key: "workbench.settings-sync.collection.acceptance", selection: { plugin_uuid: "system.acceptance", collection_id: "acceptance" } },
  personalConfiguration("appearance", "appearance", "Appearance preferences", "workbench.settings-sync.collection.appearance"),
  personalConfiguration("surfaces", "surfaces", "Surface compositions and layouts", "workbench.settings-sync.collection.surfaces"),
  personalConfiguration("home-layouts", "home_layouts", "My home layout", "workbench.settings-sync.collection.home-layouts"),
  // What the person put on it: pictures, drawings, blocks and cards. Not a choice of its own: it follows home-layouts.
  personalConfiguration("home-pieces", "home_pieces", "What I put on my home", "workbench.settings-sync.collection.home-pieces"),
  personalConfiguration("prompt-overrides", "prompt_overrides", "My prompt overrides", "workbench.settings-sync.collection.prompt-overrides"),
  personalConfiguration("blueprints", "blueprints", "My saved setups and scene drafts", "workbench.settings-sync.collection.blueprints"),
  personalConfiguration("judgment-rules", "judgment_rules", "Personal judgment rules", "workbench.settings-sync.collection.judgment-rules"),
  personalConfiguration("person-settings", "person_settings", "Portable plugin preferences", "workbench.settings-sync.collection.person-settings"),
  personalConfiguration("assistant-identity", "assistant_identity", "The Assistant's name and look", "workbench.settings-sync.collection.assistant-identity"),
  { owner: "attention", store: "attention", title: "Attention items and history", title_key: "workbench.settings-sync.collection.attention", selection: attentionSyncSelection },
];

/** Authoritative grouping of sync collections: platform-owned stores and project catalog vs plugin collections. */
export function isPlatformSyncSelection(selection: SyncSelection): boolean {
  for (const catalog of [projectCatalogSyncSelection, partitionEnablementSyncSelection])
    if (selection.plugin_uuid === catalog.plugin_uuid && selection.collection_id === catalog.collection_id) return true;
  return PLATFORM_SYNC_COLLECTIONS.some(
    entry => entry.selection.plugin_uuid === selection.plugin_uuid && entry.selection.collection_id === selection.collection_id,
  );
}
