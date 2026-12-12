import { type Dirent, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { hasOnlyStorageOwnerFiles, type StorageOwner } from "@molis-ai/molis-work-storage";
import { LAUNCHER_NAMES, type InstallManifest } from "./home-contract.js";
import { launcherSource } from "./home-launcher.js";

export const installerDirectory = (home: string) => join(home, "run", "installer");

/** Only installation may recognize its own pre-start files. A regular Host still refuses a
 * non-empty Home without a ledger. Never follow links while classifying technical entries. */
export function isUninitializedInstall(home: string, embedded: InstallManifest | null, writer: StorageOwner, root: readonly Dirent[]): boolean {
  if (!root.every(entry => entry.isDirectory()) || !root.some(entry => entry.name === "run")) return false;

  // An empty CLI Home now contains just the writer's own bookkeeping. No other
  // file there (including a link) can be treated as a fresh installation.
  const run = join(home, "run");
  const directory = installerDirectory(home);
  if (!hasOnlyStorageOwnerFiles(directory, writer)) return false;
  const files = readdirSync(run, { withFileTypes: true }).filter(entry => entry.name !== basename(directory));
  if (!files.length) return root.length === 1;
  // BLIND-04 takes the instance lock before the optional socket and the child launch lock.
  if (!files.some(entry => entry.name === "desktop.lock")) return false;
  for (const entry of files) {
    if (entry.name === "desktop.sock" && entry.isSocket()) continue;
    if (entry.name !== "desktop.lock" && entry.name !== "desktop-install.lock") return false;
    const lock = lstatSync(join(run, entry.name));
    if (!lock.isFile() || lock.nlink !== 1 || lock.size !== 0) return false;
  }
  if (root.length === 1) return true;

  // The placeholder window is interactive during installation. Moving or zooming it
  // can save desktop.json before the Host exists. Its contents belong to the desktop.
  const config = root.some(entry => entry.name === "config")
    ? readdirSync(join(home, "config"), { withFileTypes: true }) : [];
  const settings = config.filter(entry => entry.name === "desktop.json");
  if (settings.length && (!settings[0].isFile() || lstatSync(join(home, "config", "desktop.json")).nlink !== 1)) return false;
  // The directly launched Host's standard streams are already open when it takes ownership.
  if (root.some(entry => entry.name === "logs") && readdirSync(join(home, "logs"), { withFileTypes: true }).some(entry =>
    !entry.isFile() || !["desktop-host.log", "desktop-host.log.1"].includes(entry.name))) return false;
  if (!embedded) return root.every(entry => ["run", "config", "logs"].includes(entry.name)) && config.length === settings.length;

  // Retrying a first launch can find the installer already finished but no user storage
  // created. readInstalledRelease has checked the current installation and release pair.
  // Anything beyond that exact footprint (including any prefs or storage metadata) vetoes it.
  const directories = ["run", "bin", "config", "logs", "projects", "releases"];
  if (root.length !== directories.length || !root.every(entry => directories.includes(entry.name))) return false;
  if (readdirSync(join(home, "projects")).length) return false;
  if (config.length !== settings.length + 1 || !config.some(entry => entry.name === "installation.json" && entry.isFile())) return false;
  const releases = readdirSync(join(home, "releases"), { withFileTypes: true });
  const program = join(home, embedded.release_path);
  if (releases.length !== 1 || releases[0].name !== basename(program) || !releases[0].isDirectory()) return false;
  if (!lstatSync(join(program, "release.json")).isFile()) return false;
  const bin = join(home, "bin");
  const launchers = readdirSync(bin, { withFileTypes: true });
  const kinds = Object.keys(LAUNCHER_NAMES) as (keyof typeof LAUNCHER_NAMES)[];
  return launchers.length === kinds.length && kinds.every(kind => {
    const name = LAUNCHER_NAMES[kind];
    return launchers.some(entry => entry.name === name && entry.isFile())
      && readFileSync(join(bin, name), "utf8") === launcherSource(kind, program, true);
  });
}
