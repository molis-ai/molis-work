import { type Dirent, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { InstallManifest } from "./home-contract.js";
import { launcherSource } from "./home-launcher.js";

/** Only installation may recognize its own pre-start files. A regular Host still refuses a
 * non-empty Home without a ledger. Never follow links while classifying technical entries. */
export function isUninitializedInstall(home: string, embedded: InstallManifest | null, root: readonly Dirent[]): boolean {
  if (!root.length) return true;
  if (!root.every(entry => entry.isDirectory()) || !root.some(entry => entry.name === "run")) return false;

  // BLIND-04 takes this empty lock before invoking the installer. The activation socket
  // is optional (e.g. when the Home path is too long for a Unix socket).
  const run = join(home, "run");
  const files = readdirSync(run, { withFileTypes: true });
  if (!files.some(entry => entry.name === "desktop.lock" && entry.isFile())) return false;
  if (files.some(entry => entry.name !== "desktop.lock" && !(entry.name === "desktop.sock" && entry.isSocket()))) return false;
  const lock = lstatSync(join(run, "desktop.lock"));
  if (!lock.isFile() || lock.nlink !== 1 || lock.size !== 0) return false;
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
  return launchers.length === 3 && launchers.every(entry => {
    const kind = entry.name === "molis-work" ? "cli" : entry.name === "molis-work-mcp" ? "mcp"
      : entry.name === "molis-work-web" ? "web" : undefined;
    return kind && entry.isFile() && readFileSync(join(bin, entry.name), "utf8") === launcherSource(kind, program, true);
  });
}
