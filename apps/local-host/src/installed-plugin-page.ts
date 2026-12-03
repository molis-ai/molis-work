import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { PLUGIN_PACKAGE_FILES, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readSnapshotFile } from "@molis-ai/molis-work-storage";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { usesPluginFieldWords } from "@molis-ai/molis-work-design-system";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import type { InstalledRelease } from "./installed-release.js";
import { installedInstanceOperations, installedVersion } from "./installed-release.js";
import { pluginPagesFor, type installedPageSelection } from "./plugin-page-authority.js";
import type { SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { assertStageInstallation } from "./installed-stage-identity.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { inDesignOrder } from "./installed-release-shape.js";
/** The signed release already selected by this instance, never a catalog lookup by name. Only signed packages are installed (47-1 B). */
function signed(release: InstalledRelease) {
  if (!release.packaged) throw new ActionError("actions.provider_changed", "插件的已安装版本已更改，请重新打开");
  return release.packaged;
}
const installedWords = (release: InstalledRelease) => signed(release).localePacks ?? null;

export function installedPluginWords(release: InstalledRelease) {
  return projectDirectoryWords(signed(release).manifest, directoryWordResolver(installedWords(release)));
}

/** Both the lazy workbench mount and the standalone carrier use the same proof, immutable view and call route. */
export function installedPluginPage(input: { home: string; actorId: string; projectId: string | null; prefix: string; release: InstalledRelease;
  /** This Host's control token, which keys the address of a code package's page code (`codeClientKey`). */
  controlToken: string;
  running(): PluginInstanceRecord | undefined; assertProject?(): Promise<void>; scope: "home" | "project";
  /** The installation the person saw, when the page was asked for one; a different one is refused, never substituted. */
  expected?: SurfaceInstallationRef;
  /** The exact signed release, with its declared object slots, a stage of the workbench drew. */
  selection?: ReturnType<typeof installedPageSelection> }) {
  const { release, projectId, prefix } = input, record = input.running();
  const unavailable = () => new ActionError("actions.provider_changed", "插件的已安装版本已更改，请重新打开");
  if (!record || record.state !== "running" || record.plugin_id !== release.pluginId || record.version !== installedVersion(release)
    || !release.packaged || record.publisher_signature !== release.packaged.manifest.publisher.signature) throw unavailable();
  if (input.expected) assertStageInstallation(input.scope, record, input.expected);
  const { install_id, installation_generation, manifest_digest } = record;
  const authorization = pluginPagesFor(input.home).open(release.pluginId, projectId, input.actorId, input.assertProject, input.selection ?? {
    install_id, installation_generation, project_id: input.scope === "home" ? null : projectId,
    assertCurrent() {
      const current = input.running();
      if (!current || current.state !== "running" || current.install_id !== install_id
        || current.installation_generation !== installation_generation || current.manifest_digest !== manifest_digest) throw unavailable();
    },
  });
  const call = prefix + "/api/plugins/" + release.pluginId + "/call";
  if (release.packaged.code) return { authorization, page: codePage(release, prefix, call, input.controlToken) };
  const { design } = release, words = installedWords(release);
  const view = { contract: design.contract, nodes: inDesignOrder(design, release.nodes), presentation: design.presentation,
    connected: installedInstanceOperations(release, input.scope).map(item => item.id), deriveFieldWords: usesPluginFieldWords(design.contract, words?.pack(words.default)) };
  return { authorization, page: { mode: "installed", plugin_id: release.pluginId, call, view } };
}

/**
 * A code package's page is its own `client.mjs`: the frame loads it as an ES module from the plugin's route, at the address that names the
 * exact file installed (its sha256) and carries this Host's key for it, and mounts its default export. A package without one has a page
 * with nothing of its own to draw.
 */
function codePage(release: InstalledRelease, prefix: string, call: string, controlToken: string) {
  const sha = release.packaged!.code!.clientSha256;
  return { mode: "code", plugin_id: release.pluginId, call, ...(sha ? { client: prefix + "/plugins/" + release.pluginId + "/" + PLUGIN_PACKAGE_FILES.client
    + "?v=" + sha + "&k=" + codeClientKey(controlToken, release.pluginId, sha) } : {}) };
}

/**
 * The key in the address of a plugin's page code, made from this Host's control token: only the workbench's own page read hands it out, so
 * another site, even from a sandboxed frame of its own (`Origin: null` too), cannot name the address, read the file, or learn that the
 * plugin is installed, however public the package's hash is (C-01).
 */
export function codeClientKey(controlToken: string, pluginId: string, sha256: string): string {
  return createHmac("sha256", controlToken).update("client.mjs\0" + pluginId + "\0" + sha256).digest("hex");
}

/**
 * Whether a request for a code package's `client.mjs` is the plugin frame loading it: the frame is a sandboxed srcdoc, so its origin is
 * opaque and its module import arrives with `Origin: null` as a script load. A web page loads with its own origin, and a plain fetch or
 * navigation is not a script load, so neither can read the file or learn whether the plugin is installed (C-01).
 */
export function codeClientRequest(headers: Readonly<Record<string, string | string[] | undefined>>): boolean {
  return headers.origin === "null" && headers["sec-fetch-dest"] === "script";
}

/**
 * The `client.mjs` an installed code package was installed with, when the address names its hash and carries this Host's key for it: read from the kept package and checked against the
 * hash its installation recorded, so the page runs the bytes that were verified and nothing put there since. Anything else is null.
 */
export function installedCodeClient(release: InstalledRelease, address: { version: string | null; key: string | null; controlToken: string }): Buffer | null {
  const sha = release.packaged?.code?.clientSha256;
  if (!sha || address.version !== sha || !address.key) return null;
  const expected = Buffer.from(codeClientKey(address.controlToken, release.pluginId, sha)), given = Buffer.from(address.key);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const bytes = readSnapshotFile(join(release.directory, PLUGIN_PACKAGE_FILES.client), 64 * 1024 * 1024);
  return createHash("sha256").update(bytes).digest("hex") === sha ? bytes : null;
}
