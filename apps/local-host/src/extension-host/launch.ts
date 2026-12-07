/**
 * How the ExtensionHost process starts: confined twice, so that plugin code in it can read its own code and nothing else, and can
 * neither write a file, open a connection, nor start a program (C-02, C-03, C-04, C-06).
 *
 * - Node's permission model, on every platform: `--permission` with reads allowed under the code roots only, workers allowed (one per
 *   plugin), no child processes, no addons, no writes.
 * - On macOS, Seatbelt around the whole process as well: no network, no file write, no fork, and reads limited to Node itself, its
 *   libraries and the code roots. It holds even where Node's own checks do not reach (an addon, a bug in Node).
 *
 * The environment is empty (`host-relay.ts`): the process inherits no variable, so no secret.
 *
 * The code roots are where platform and plugin code lives, and nothing else: `assertCodeRoots` refuses to start when one of them holds
 * or sits inside a place the Home keeps data or secrets in.
 */
import { execFile } from "node:child_process";
import { promises as fs, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

const execFileAsync = promisify(execFile);
const systemLibraryDirectories = ["/System/Library", "/usr/lib"];
const homebrewCellars = ["/opt/homebrew/Cellar", "/usr/local/Cellar"];

/** The bundled ExtensionHost (`extension-host.js`, `worker.js`), alone in its own directory: the build puts nothing else there. */
export const EXTENSION_HOST_DIRECTORY = fileURLToPath(new URL("../../dist/extension-host-process/", import.meta.url));

/** The bundled built-in plugins (`<plugin_uuid>/index.mjs`), alone in their own directory: the build puts nothing else there. */
export const BUILTIN_PLUGINS_DIRECTORY = fileURLToPath(new URL("../../dist/builtin-plugins/", import.meta.url));

/**
 * `cwd` is the ExtensionHost's own directory, a code root: Node lets a worker read under the process's working directory whatever
 * `--allow-fs-read` says, so the working directory must be somewhere the plugin code may read anyway.
 */
export interface ExtensionHostLaunch { readonly command: string; readonly args: readonly string[]; readonly cwd: string }

const unavailable = (reason: string) => new ActionError("extension_host.runtime_unavailable",
  `Plugins cannot start with this Node.js installation. ${reason} Use the official Node.js build from nodejs.org and restart Molis Work.`,
  { kind: "unavailable" });

/** The code roots of a Home: the ExtensionHost itself, the shipped built-in plugin bundles, and the plugin packages the Home installed. */
export function extensionHostCodeRoots(home: string, directory = EXTENSION_HOST_DIRECTORY, builtins = BUILTIN_PLUGINS_DIRECTORY): string[] {
  return [directory, builtins, join(home, "plugin-packages")];
}

const within = (path: string, root: string) => {
  const step = relative(root, path);
  return step === "" || (!step.startsWith("..") && !isAbsolute(step));
};

/**
 * Refuse code roots the plugin code must not read: one that is, or holds, or lies inside a place of secrets or data (the user's
 * `~/.ssh`, `~/.aws`, `~/.gnupg`, the Home itself and its stores), other than the plugin packages directory the Home gives for code;
 * and one that is or holds a temporary directory, where every program leaves its scratch files. A root inside a temporary
 * directory stays allowed: that is where a Home made for a test or a preview keeps its plugin packages.
 */
export function assertCodeRoots(roots: readonly string[], forbidden: { readonly home?: string; readonly allowedInHome?: readonly string[] }): string[] {
  const real = (path: string) => { try { return realpathSync(path); } catch { return normalize(path); } };
  const home = forbidden.home ? real(forbidden.home) : undefined;
  const allowed = (forbidden.allowedInHome ?? []).map(real);
  const secrets = [join(homedir(), ".ssh"), join(homedir(), ".aws"), join(homedir(), ".gnupg")].map(real);
  const temporary = [...new Set([tmpdir(), "/tmp"].map(real))];
  return roots.map(root => {
    const path = real(root);
    if (!isAbsolute(path)) throw new ActionError("extension_host.code_root_refused", "A code root must be an absolute path", { kind: "invalid" });
    const refusal = secrets.find(secret => within(path, secret) || within(secret, path))
      ?? temporary.find(place => within(place, path))
      ?? (home && within(home, path) ? home : undefined)
      ?? (home && within(path, home) && !allowed.some(place => within(path, place)) ? home : undefined);
    if (refusal) throw new ActionError("extension_host.code_root_refused", "A code root reaches a place of data or secrets", { kind: "forbidden" });
    return path;
  });
}

function inHomebrewLib(file: string, cellar: string): boolean {
  return file.startsWith(cellar + "/") && /^[^/]+\/[^/]+\/lib\//u.test(file.slice(cellar.length + 1));
}

/** The loader can report symlinks and run paths containing "..". Only canonical files go into the profile. */
async function resolveNodeLibraries(node: string, images: readonly string[]): Promise<string[]> {
  const nodeDirectory = dirname(node);
  const bin = basename(nodeDirectory) === "bin";
  const keg = dirname(nodeDirectory);
  const formula = dirname(keg);
  const cellar = dirname(formula);
  const customHomebrew = bin && basename(cellar) === "Cellar" && /^node(?:@\d+)?$/u.test(basename(formula));
  const cellars = customHomebrew ? [...homebrewCellars, cellar] : homebrewCellars;
  const libraries = new Set<string>();
  for (const image of images) {
    const path = normalize(image);
    if (path === node || systemLibraryDirectories.some(root => path.startsWith(root + "/"))) continue;
    const file = await fs.realpath(image).catch(() => undefined);
    if (!file) throw unavailable("A required Node.js library could not be found.");
    const fromNode = dirname(file) === nodeDirectory || (bin && dirname(file) === join(keg, "lib"));
    if (extname(file) !== ".dylib" || (!fromNode && !cellars.some(root => inHomebrewLib(file, root)))
      || !(await fs.stat(file).catch(() => undefined))?.isFile()) {
      throw unavailable("A required Node.js library is outside the supported runtime locations.");
    }
    libraries.add(file);
  }
  return [...libraries];
}

/** Ask dyld through a clean Node process which libraries Node loads. Needs no developer tools. */
async function inspectNodeRuntime(executable: string): Promise<{ node: string; libraries: string[] }> {
  let node: string;
  let images: unknown;
  try {
    node = await fs.realpath(executable);
    const { stdout } = await execFileAsync(node, ["--no-addons", "-p",
      "process.report.excludeEnv = true; process.report.excludeNetwork = true; JSON.stringify(process.report.getReport().sharedObjects)"],
    { env: {}, timeout: 3_000, killSignal: "SIGKILL", maxBuffer: 128 * 1024 });
    images = JSON.parse(stdout);
  } catch {
    throw unavailable("Node.js or one of its libraries could not be loaded in a clean environment.");
  }
  if (!Array.isArray(images) || !images.includes(node) || !images.every((path: unknown): path is string => typeof path === "string" && isAbsolute(path))) {
    throw unavailable("The Node.js runtime could not report its loaded libraries.");
  }
  return { node, libraries: await resolveNodeLibraries(node, images) };
}

/** The Seatbelt profile. Every value is a Host-resolved absolute path; none comes from a plugin. */
export function seatbeltProfile(paths: { readonly node: string; readonly libraries: readonly string[]; readonly roots: readonly string[] }): string {
  const literals = [paths.node, ...paths.libraries].map(file => `(literal ${JSON.stringify(file)})`).join(" ");
  const roots = paths.roots.map(root => `(subpath ${JSON.stringify(root)})`).join(" ");
  return `(version 1)
(deny default)
(allow process-exec (literal ${JSON.stringify(paths.node)}))
(deny process-fork)
(allow signal (target self))
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger"))
(allow file-read* ${literals} ${roots})
(allow file-read* ${systemLibraryDirectories.map(root => `(subpath "${root}")`).join(" ")} (literal "/dev/urandom") (literal "/dev/random") (literal "/"))
(allow file-read-metadata)
(deny network*)
(deny file-write*)
`;
}

/** Node's own confinement of the ExtensionHost: reads under `roots` only, one worker per plugin, nothing else. */
export function confinedNodeArgs(roots: readonly string[], directory = EXTENSION_HOST_DIRECTORY): string[] {
  return [
    "--permission", ...roots.map(root => `--allow-fs-read=${root}`), "--allow-worker", "--disable-warning=SecurityWarning",
    "--disable-proto=throw", "--no-addons", join(directory, "extension-host.js"),
  ];
}

/**
 * The command that starts the ExtensionHost confined, reading only `roots` (checked with `assertCodeRoots` first).
 * - On macOS (`darwin`): Seatbelt `sandbox-exec` + Node `--permission` + `--no-addons` + empty env (double confinement).
 * - On Linux (`linux`, user approval #19, 2026-12-06): Node `--permission` + `--no-addons` + empty env so Linux CI runs the
 *   exact same single ExtensionHost process as macOS.
 * - On all other platforms (e.g. `win32`): fails closed with `extension_host.unsupported_platform`.
 */
export async function extensionHostLaunch(roots: readonly string[], directory = EXTENSION_HOST_DIRECTORY): Promise<ExtensionHostLaunch> {
  if (process.platform === "darwin") {
    const { node, libraries } = await inspectNodeRuntime(process.execPath);
    return { command: "/usr/bin/sandbox-exec", args: ["-p", seatbeltProfile({ node, libraries, roots }), node, ...confinedNodeArgs(roots, directory)], cwd: directory };
  }
  if (process.platform === "linux") {
    const node = await fs.realpath(process.execPath);
    return { command: node, args: confinedNodeArgs(roots, directory), cwd: directory };
  }
  throw new ActionError("extension_host.unsupported_platform", "Plugins outside the Host need macOS or Linux", { kind: "unavailable" });
}
