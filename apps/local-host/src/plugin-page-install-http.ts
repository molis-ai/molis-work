import type { PluginArtifactReadView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { randomUUID } from "node:crypto";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { SKILL_LIMITS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import {
  ActionError,
  defineErrorCodes,
  type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { onHeldHomeSqliteReleased } from "@molis-ai/molis-work-storage";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import { homeKey } from "./permission-host.js";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";
import { pluginInstallActions } from "./plugin-install-actions.js";
import type { PluginInstallConfirmResult } from "./plugin-install-service.js";
import type { WebRequestContext } from "./web-route-table.js";

// 原处的安装单的宿主路由 (specs/plugin-builder-upgrade/spec.md §7.0, S-package-install-sheet). Only the trusted shell calls it, with the outer
// document's `x-molis-context-page` (the transport guard refuses the child's `x-molis-plugin-page`). A page hands the shell a package;
// the shell asks here what installing it means and, on the person's own press in the sheet, installs it. Both are the install provider's
// own actions (`plugins.install.preview@1`, `plugins.install.confirm@1`, S-84) made as the person: the package is verified there, and
// nothing a page says is taken for what it may do. The page's authority fences every call; a page that has closed installs nothing.

/** [L5-02] The package travels base64 inside the JSON body, so this body limit (`SKILL_LIMITS.packageBytes`, 64 MiB) is what bounds it. */
export const PAGE_INSTALL_MAX_BYTES = SKILL_LIMITS.packageBytes;

export const pageInstallErrors = defineErrorCodes("host.package_install", {
  preview_unknown: "not_found",
});

const MAX_SHEETS = 64;

/** What the route remembers of a preview it made: the page and project whose sheet asked (per-Home 64-entry FIFO, no wall-clock TTL under Decision 70). */
interface Sheet {
  page_id: string;
  project_id: string;
  home: boolean;
}
const homeSheets = new Map<string, Map<string, Sheet>>();
const homelessSheets = new WeakMap<object, Map<string, Sheet>>();
onHeldHomeSqliteReleased((covers) => {
  for (const key of homeSheets.keys()) {
    if (covers(key)) homeSheets.delete(key);
  }
});

function sheetsForContext(context: WebRequestContext, create: boolean): { sheets: Map<string, Sheet> | undefined; dropIfEmpty(): void } {
  const configuredHome = context.serverOptions.homeDirectory;
  if (configuredHome) {
    const key = homeKey(configuredHome);
    let bucket = homeSheets.get(key);
    if (!bucket && create) {
      bucket = new Map();
      homeSheets.set(key, bucket);
    }
    return {
      sheets: bucket,
      dropIfEmpty: () => {
        if (bucket && bucket.size === 0 && homeSheets.get(key) === bucket) homeSheets.delete(key);
      },
    };
  }
  let bucket = homelessSheets.get(context.localHost);
  if (!bucket && create) {
    bucket = new Map();
    homelessSheets.set(context.localHost, bucket);
  }
  return { sheets: bucket, dropIfEmpty: () => {} };
}

/** One permission as the sheet draws it: what the package asks, and whether this version is the first to ask. Confirming grants every one (install means grant). */
export interface PageInstallPermission {
  permission: string;
  reason: string;
  fresh: boolean;
}

/** What only the trusted shell reads (never the frame): the package as the Host verified it, and how it stands against what is installed. */
export interface PageInstallView {
  preview_id: string;
  plugin_id: string;
  name: string;
  /** Other content of this UUID is installed: confirming replaces it. */
  replacing: boolean;
  replacing_author?: string;
  /** An earlier uninstall of this UUID left kept data or agreements in force that this other content takes over. */
  takes_over_uninstalled?: { data_kept: boolean; agreements_kept: boolean };
  /** The same bytes are installed in another space: confirming adds that installation here and asks for nothing again. */
  installed_elsewhere?: true;
  runtime_scope: "home" | "project";
  /** Author display text from the Manifest. */
  publisher: { label: string };
  already_installed: boolean;
  permissions: PageInstallPermission[];
  artifact_reads?: readonly PluginArtifactReadView[];
  jobs: Array<{ reason: string }>;
  /** The package's own code reads and writes this computer's files or goes online by itself, and why (Manifest `local_access`). */
  local_access?: { files: boolean; network: boolean; reason: string };
  /** Present when the Manifest declares `supersedes` pointing at an existing installed predecessor (P1-08). */
  predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  /** An integration package's services off the platform's request table, by name, with the exact addresses each reaches with the
   * person's connected account and in an upgrade the ones it adds (C7): the same the settings page's sheet lists. */
  origins?: Array<{ title: string; origins: string[]; added?: string[] }>;
  auth_pins?: Array<{ title: string; method: string; addresses: string[]; added?: string[] }>;
  /** The Agent prompts the package brings, by title with the opening of each body, and in an upgrade each one's change: the same the
   * settings page's sheet lists under 带来的角色说明. Publisher text. */
  agent_prompts?: Array<{ prompt_id: string; title: string; excerpt: string; body?: string; change?: "added" | "body_changed" | "removed" }>;
}

/** The person's own action client for one press in the sheet: stamped as theirs (S-58), fenced by the page at every authority check and effect. */
const sheetClient = (
  context: WebRequestContext,
  project: LocalHostProjectReference,
  page: ReturnType<typeof trustedPluginPage>["page"],
): Promise<BoundActionClient> =>
  pageOwnerClient(context, project, page, {
    user_action: {
      source: "web",
      conversation_ref: `web:${project.project_id}`,
      message_ref: `web:request:${randomUUID()}`,
    },
  });

/** `POST /api/host/plugin-page-install`: preview the package a page handed the shell, or install the one the person just confirmed in the sheet. */
export async function pagePackageInstall(
  context: WebRequestContext,
  reference: LocalHostProjectReference | undefined,
  body: Record<string, unknown>,
): Promise<PageInstallView | (PluginInstallConfirmResult & { open_surface?: string })> {
  const { page, project } = trustedPluginPage(context, reference);
  const pageId = String(context.request.headers["x-molis-context-page"]);
  const keys = Object.keys(body ?? {});
  await page.beforeEffect();
  if (
    body?.operation === "preview" &&
    keys.length === 2 &&
    isRecord(body.bundle)
  ) {
    const client = await sheetClient(context, project, page);
    const shown = await client.invoke(pluginInstallActions.preview, { bundle: body.bundle });
    const home = shown.runtime_scope === "home";
    const { plugins } = home
      ? await client.invoke(pluginInstallActions.homeInstalled, {})
      : await client.invoke(pluginInstallActions.installed, {});
    const installed = plugins.find(
      (row) =>
        row.plugin_id === shown.preview.plugin_id &&
        row.state !== "uninstalled",
    );
    const { sheets } = sheetsForContext(context, true);
    if (sheets!.size >= MAX_SHEETS) sheets!.delete(sheets!.keys().next().value!);
    sheets!.set(shown.preview_id, {
      page_id: pageId,
      project_id: project.project_id,
      home,
    });
    return {
      preview_id: shown.preview_id,
      already_installed: shown.already_installed && Boolean(installed),
      plugin_id: shown.preview.plugin_id,
      name: shown.name,
      replacing: shown.replacing,
      ...(shown.replacing_author !== undefined ? { replacing_author: shown.replacing_author } : {}),
      ...(shown.takes_over_uninstalled ? { takes_over_uninstalled: shown.takes_over_uninstalled } : {}),
      ...(shown.already_installed && !installed ? { installed_elsewhere: true as const } : {}),
      runtime_scope: shown.runtime_scope,
      publisher: { label: shown.publisher.publisher_id },
      permissions: shown.preview.permissions.map((row) => ({
        permission: row.permission,
        reason: row.reason,
        fresh: Boolean(installed) && !installed?.permissions.some((item) => item.permission === row.permission),
      })),
      // The package's own use of this computer's files and network is agreed on the same sheet (spec §3.4), one row each.
      ...(shown.local_access ? { local_access: shown.local_access } : {}),
      ...(shown.predecessor ? { predecessor: shown.predecessor } : {}),
      // The addresses an integration reaches with the person's account are on this sheet too, by service name (never its id).
      ...(shown.auth_pins?.length ? { auth_pins: shown.auth_pins } : {}),
      ...(shown.origins?.length ? { origins: shown.origins.map(({ title, origins, added }) => ({ title, origins, ...(added ? { added } : {}) })) } : {}),
      artifact_reads: shown.preview.artifact_reads,
      jobs: shown.preview.jobs.map((job) => ({ reason: job.reason })),
      // What its Agent prompts tell the AI is on this sheet too, as on the settings page's (title and the opening of each body).
      ...(shown.agent_prompts?.length ? { agent_prompts: shown.agent_prompts.map(({ prompt_id, title, excerpt, body, change }) => ({ prompt_id, title, excerpt, body, ...(change ? { change } : {}) })) } : {}),
    };
  }
  if (
    body?.operation === "confirm" &&
    typeof body.preview_id === "string" &&
    (body.inherit_predecessor_grants === undefined || typeof body.inherit_predecessor_grants === "boolean") &&
    keys.every((key) => ["operation", "preview_id", "inherit_predecessor_grants"].includes(key))
  ) {
    const { sheets, dropIfEmpty } = sheetsForContext(context, false);
    const sheet = sheets?.get(body.preview_id);
    // The preview is the one this page's sheet showed the person, in this project and Home; another Home's, another page's, or one that has lapsed, installs nothing.
    if (!sheet || sheet.page_id !== pageId || sheet.project_id !== project.project_id)
      throw pageInstallErrors.preview_unknown("Install preview expired or belongs to a different page or project", { key: "workbench.plugin-page.error.preview-expired" });
    sheets!.delete(body.preview_id);
    dropIfEmpty();
    const preview_id = body.preview_id;
    const client = await sheetClient(context, project, page);
    await page.beforeEffect();
    const done = await client.invoke(pluginInstallActions.confirm, {
      preview_id,
      consent: true,
      ...(body.inherit_predecessor_grants === true ? { inherit_predecessor_grants: true } : {}),
    });
    // Where the installed plugin opens, for the sheet's own 「打开」: the shell's, never told to the page.
    const release = sheet.home
      ? undefined
      : await context.localHost
          .withProject(project, (runtime) =>
            currentInstalledPluginHost(runtime.store, runtime.project_id)?.releaseFor(done.plugin_id),
          )
          .catch(() => undefined);
    return {
      ...done,
      ...(release ? { open_surface: release.pluginId } : {}),
    };
  }
  throw new ActionError("actions.input_invalid", "Invalid install sheet request", { text_key: "common.error.invalid" });
}
