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
import { existsSync, lstatSync, promises as fs, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog } from "../host-log.js";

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

/**
 * Approved `local_access` capabilities resolved from `UnifiedPermissionService` (`local:files` / `local:network`).
 * Unapproved or undeclared plugins always run with neither flag (strictly confined, zero file writes, zero network).
 */
export interface LocalAccessPolicy {
  readonly files?: boolean;
  readonly network?: boolean;
}

export interface ExtensionHostLaunchOptions {
  readonly localAccess?: LocalAccessPolicy;
  readonly home?: string;
}

export interface LinuxNetworkSandbox {
  readonly tool: "bwrap" | "unshare";
  readonly command: string;
}

const unavailable = (reason: string) => new ActionError("extension_host.runtime_unavailable",
  `Plugins cannot start with this Node.js installation. ${reason} Use the official Node.js build from nodejs.org and restart Molis Work.`,
  { kind: "unavailable" });

/** The code roots of a Home: the ExtensionHost itself, the shipped built-in plugin bundles, and the plugin packages the Home installed. */
export function extensionHostCodeRoots(home: string, directory = EXTENSION_HOST_DIRECTORY, builtins = BUILTIN_PLUGINS_DIRECTORY): string[] {
  return [directory, builtins, join(home, "plugin-packages")];
}

const within = (path: string, root: string) => {
  const step = relative(root, path);
  return step === "" || (step !== ".." && !step.startsWith(".." + sep) && !isAbsolute(step));
};

function canonicalRoot(target: string): string {
  try { return realpathSync(target); } catch { return normalize(target); }
}

/** Directories that remain denied even when a plugin has approved `local:files` (C-03 hard floor). */
function protectedLocalRoots(home?: string): string[] {
  const roots = [join(homedir(), ".ssh"), join(homedir(), ".aws"), join(homedir(), ".gnupg")];
  if (home) roots.push(home);
  return [...new Set(roots.map(canonicalRoot))];
}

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
export function seatbeltProfile(paths: {
  readonly node: string;
  readonly libraries: readonly string[];
  readonly roots: readonly string[];
  readonly localAccess?: LocalAccessPolicy;
  readonly protectedPaths?: readonly string[];
}): string {
  const literals = [paths.node, ...paths.libraries].map(file => `(literal ${JSON.stringify(file)})`).join(" ");
  const canonicalRoots = [...new Set(paths.roots.map(canonicalRoot))];
  const roots = canonicalRoots.map(root => `(subpath ${JSON.stringify(root)})`).join(" ");
  const protectedCanonical = paths.protectedPaths?.length ? [...new Set(paths.protectedPaths.map(canonicalRoot))] : undefined;
  // Node's ESM loader `lstat`s ancestor directories along a code root (e.g. `<home>` on the way to `<home>/plugin-packages/...`).
  // Allow only `file-read-metadata` on those exact ancestor directories while keeping directory listings, file reads, stats of
  // sibling entries, and all writes inside protected roots denied (`C-03`).
  const ancestorMetadata = new Set<string>();
  if (paths.localAccess?.files && protectedCanonical?.length) {
    for (const root of canonicalRoots) {
      for (let dir = dirname(root); ; dir = dirname(dir)) {
        if (protectedCanonical.some(p => within(dir, p))) ancestorMetadata.add(dir);
        if (dir === dirname(dir)) break;
      }
    }
  }
  const fileRules = paths.localAccess?.files
    ? [
        "(allow file-read*)",
        "(allow file-write*)",
        // C-03 hard floor: secret directories and the Molis Work Home remain denied even when `local:files` is granted;
        // canonicalized code roots (`plugin-packages/`) stay readable immediately afterwards so symlinked paths (e.g. `/var` -> `/private/var`) match.
        ...(protectedCanonical?.length
          ? [`(deny file-read* file-write* ${protectedCanonical.map(p => `(subpath ${JSON.stringify(p)})`).join(" ")})`]
          : []),
        ...(ancestorMetadata.size
          ? [`(allow file-read-metadata ${[...ancestorMetadata].map(dir => `(literal ${JSON.stringify(dir)})`).join(" ")})`]
          : []),
        `(allow file-read* ${literals} ${roots})`,
      ].join("\n")
    : [
        `(allow file-read* ${literals} ${roots})`,
        `(allow file-read* ${systemLibraryDirectories.map(root => `(subpath "${root}")`).join(" ")} (literal "/dev/urandom") (literal "/dev/random") (literal "/"))`,
        "(allow file-read-metadata)",
        "(deny file-write*)",
      ].join("\n");
  const networkRules = paths.localAccess?.network
    ? [
        // macOS Seatbelt SBPL `(remote ip ...)` only accepts `*` or `localhost` (rejects IPv4 literals like 169.254.169.254);
        // keep outbound allowed with inbound denied here while Host/SSRF layers enforce cloud-metadata blocking.
        "(allow network-outbound)",
        "(deny network-inbound)",
      ].join("\n")
    : "(deny network*)";
  return `(version 1)
(deny default)
(allow process-exec (literal ${JSON.stringify(paths.node)}))
(deny process-fork)
(allow signal (target self))
(allow sysctl-read)
(allow mach-lookup (global-name "com.apple.system.logger"))
${fileRules}
${networkRules}
`;
}

/** Node's own confinement of the ExtensionHost: reads under `roots` only (or user files when `local:files` is granted), one worker per plugin, nothing else. */
export function confinedNodeArgs(roots: readonly string[], directory = EXTENSION_HOST_DIRECTORY, localAccess?: LocalAccessPolicy): string[] {
  const fsArgs = localAccess?.files
    ? ["--allow-fs-read=*", "--allow-fs-write=*"]
    : roots.map(root => `--allow-fs-read=${root}`);
  return [
    "--permission", ...fsArgs, "--allow-worker", "--disable-warning=SecurityWarning",
    "--disable-proto=throw", "--no-addons", join(directory, "extension-host.js"),
  ];
}

/**
 * Pure Linux sandbox wrapper builder (tested on all platforms).
 * - When `!localAccess?.network` and a Linux namespace tool (`bwrap` or `unshare`) is available, isolates network (`--unshare-net` / `-rn`).
 * - When `sandbox?.tool === "bwrap"` and `localAccess?.files` is granted with `protectedPaths`, masks every existing `C-03` protected directory
 *   (`~/.ssh`, `~/.aws`, `~/.gnupg`, `<home>`) with `--tmpfs` (or `/dev/null` for files) and re-exposes canonical `roots` read-only, matching macOS Seatbelt.
 */
export function linuxIsolatedLaunch(
  node: string,
  nodeArgs: readonly string[],
  directory: string,
  sandbox: LinuxNetworkSandbox | null,
  localAccess?: LocalAccessPolicy,
  options?: { readonly roots?: readonly string[]; readonly protectedPaths?: readonly string[] },
): ExtensionHostLaunch {
  if (!sandbox) return { command: node, args: nodeArgs, cwd: directory };
  const needNetIsolation = !localAccess?.network;
  const protectedCanonical = localAccess?.files && options?.protectedPaths?.length
    ? [...new Set(options.protectedPaths.map(canonicalRoot))]
    : [];
  const needFsMask = sandbox.tool === "bwrap" && protectedCanonical.length > 0;
  if (!needNetIsolation && !needFsMask) return { command: node, args: nodeArgs, cwd: directory };
  if (sandbox.tool === "bwrap") {
    const rootBind = localAccess?.files ? ["--bind", "/", "/"] : ["--ro-bind", "/", "/"];
    const maskArgs: string[] = [];
    if (needFsMask) {
      for (const protectedPath of protectedCanonical) {
        if (!existsSync(protectedPath)) continue;
        try {
          if (lstatSync(protectedPath).isDirectory()) maskArgs.push("--tmpfs", protectedPath);
          else maskArgs.push("--ro-bind", "/dev/null", protectedPath);
        } catch { /* unreadable path stays inaccessible */ }
      }
      const canonicalRoots = [...new Set((options?.roots ?? []).map(canonicalRoot))];
      for (const root of canonicalRoots) {
        if (protectedCanonical.some(p => within(root, p)) && existsSync(root)) {
          maskArgs.push("--ro-bind", root, root);
        }
      }
    }
    return {
      command: sandbox.command,
      args: [
        ...(needNetIsolation ? ["--unshare-net"] : []),
        "--die-with-parent",
        ...rootBind,
        "--dev", "/dev",
        "--proc", "/proc",
        ...maskArgs,
        "--", node, ...nodeArgs,
      ],
      cwd: directory,
    };
  }
  if (!needNetIsolation) return { command: node, args: nodeArgs, cwd: directory };
  return {
    command: sandbox.command,
    args: ["-rn", "--", node, ...nodeArgs],
    cwd: directory,
  };
}

let linuxSandboxProbe: Promise<LinuxNetworkSandbox | null> | undefined;

async function detectLinuxNetworkSandbox(): Promise<LinuxNetworkSandbox | null> {
  if (linuxSandboxProbe) return linuxSandboxProbe;
  linuxSandboxProbe = (async () => {
    for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap"]) {
      if (!existsSync(candidate)) continue;
      try {
        await execFileAsync(candidate, ["--unshare-net", "--ro-bind", "/", "/", "--", "/bin/true"], { env: {}, timeout: 2_000, killSignal: "SIGKILL" });
        return { tool: "bwrap" as const, command: candidate };
      } catch { /* try next */ }
    }
    for (const candidate of ["/usr/bin/unshare", "/bin/unshare"]) {
      if (!existsSync(candidate)) continue;
      try {
        await execFileAsync(candidate, ["-rn", "--", "/bin/true"], { env: {}, timeout: 2_000, killSignal: "SIGKILL" });
        return { tool: "unshare" as const, command: candidate };
      } catch { /* try next */ }
    }
    hostLog.warn("plugins", "linux_network_sandbox_unavailable", new Error("Neither bwrap --unshare-net nor unshare -rn is permitted in this Linux environment; running with Node --permission confinement only."));
    return null;
  })();
  return linuxSandboxProbe;
}

/**
 * The command that starts the ExtensionHost confined, reading only `roots` (checked with `assertCodeRoots` first).
 * - On macOS (`darwin`): Seatbelt `sandbox-exec` + Node `--permission` + `--no-addons` + empty env (double confinement).
 * - On Linux (`linux`, user approval #19, 2026-12-06): `bwrap --unshare-net` / `unshare -rn` (when available and network not granted)
 *   + Node `--permission` + `--no-addons` + empty env so Linux runs the same confined ExtensionHost process as macOS.
 * - On all other platforms (e.g. `win32`): fails closed with `extension_host.unsupported_platform`.
 */
export async function extensionHostLaunch(
  roots: readonly string[],
  directory = EXTENSION_HOST_DIRECTORY,
  options: ExtensionHostLaunchOptions = {},
): Promise<ExtensionHostLaunch> {
  const localAccess = options.localAccess?.files || options.localAccess?.network ? options.localAccess : undefined;
  const nodeArgs = confinedNodeArgs(roots, directory, localAccess);
  if (process.platform === "darwin") {
    const { node, libraries } = await inspectNodeRuntime(process.execPath);
    const protectedPaths = localAccess?.files ? protectedLocalRoots(options.home) : undefined;
    return {
      command: "/usr/bin/sandbox-exec",
      args: ["-p", seatbeltProfile({ node, libraries, roots, ...(localAccess ? { localAccess } : {}), ...(protectedPaths ? { protectedPaths } : {}) }), node, ...nodeArgs],
      cwd: directory,
    };
  }
  if (process.platform === "linux") {
    const node = await fs.realpath(process.execPath);
    const sandbox = !localAccess?.network || localAccess?.files ? await detectLinuxNetworkSandbox() : null;
    const protectedPaths = localAccess?.files ? protectedLocalRoots(options.home) : undefined;
    return linuxIsolatedLaunch(node, nodeArgs, directory, sandbox, localAccess, { roots, ...(protectedPaths ? { protectedPaths } : {}) });
  }
  throw new ActionError("extension_host.unsupported_platform", "Plugins outside the Host need macOS or Linux", { kind: "unavailable" });
}
