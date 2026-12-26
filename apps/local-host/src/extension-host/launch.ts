/**
 * How the default ExtensionHost process starts: confined twice, so that plugin code in it can read its own code and nothing else, and can
 * neither write a file, open a connection, nor start a program (C-02, C-03, C-04, C-06).
 *
 * - Node's permission model, on every platform: `--permission` with reads allowed under the code roots only, workers allowed (one per
 *   plugin), no child processes, no addons, no writes.
 * - On macOS, Seatbelt around the whole process as well: no network, no file write, no fork, and reads limited to Node itself, its
 *   libraries and the code roots. It holds even where Node's own checks do not reach (an addon, a bug in Node).
 * - On Linux, a separate network namespace for every tier. The network tiers reach the Host forwarder through a mounted Unix socket.
 *
 * The environment is empty (`host-relay.ts`): the process inherits no variable, so no secret.
 *
 * The code roots are where platform and plugin code lives, and nothing else: `assertCodeRoots` refuses to start when one of them holds
 * or sits inside a place the Home keeps data or secrets in.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, promises as fs, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, parse, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { CREDENTIAL_PATH_RULES, isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { installationDataRoot } from "../product-home.js";
import { FORWARDER_SOCKET_ROOT_PREFIX, forwarderSocketRoot } from "./network-forwarder.js";

const execFileAsync = promisify(execFile);
const systemLibraryDirectories = ["/System/Library", "/usr/lib"];
const homebrewCellars = ["/opt/homebrew/Cellar", "/usr/local/Cellar"];

/** The bundled ExtensionHost (`extension-host.js`, `worker.js`), alone in its own directory: the build puts nothing else there. */
export const EXTENSION_HOST_DIRECTORY = fileURLToPath(new URL("../../dist/extension-host-process/", import.meta.url));

/**
 * The packages the release preinstalls (`preinstalled-packages.ts`: `<plugin_uuid>/<package_digest>/` and their list), alone in their own
 * directory: the build puts nothing else there.
 */
export const PREINSTALLED_PLUGINS_DIRECTORY = fileURLToPath(new URL("../../dist/preinstalled-plugins/", import.meta.url));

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
  /** The Home's already-listening network forwarder, the only outbound destination on macOS. */
  readonly forwarderPort?: number;
  /** The Home forwarder's Unix socket for Linux network tiers. */
  readonly forwarderSocket?: string;
  readonly home?: string;
  /** Linked projects whose existing credential files need Linux mount masks. */
  readonly workspaceRoots?: readonly string[];
}

/** The Linux sandbox every tier runs in: `bwrap` only (user decision 2026-12-12; `unshare -rn` cannot mask a path). */
export interface LinuxNetworkSandbox {
  readonly tool: "bwrap";
  readonly command: string;
}

const unavailable = (reason: string) => new ActionError("extension_host.runtime_unavailable",
  `Plugins cannot start with this Node.js installation. ${reason} Use the official Node.js build from nodejs.org and restart Molis Work.`,
  { kind: "unavailable", text_key: "workbench.extension-host.error.node-unavailable" });

const linuxSandboxUnavailable = (reason: string) => new ActionError("extension_host.runtime_unavailable",
  `Plugins cannot start on Linux without OS isolation. ${reason}`,
  { kind: "unavailable", text_key: "common.error.unavailable" });

/** The code roots of a Home: the ExtensionHost itself, the release's preinstalled packages, and the plugin packages the Home installed. */
export function extensionHostCodeRoots(home: string, directory = EXTENSION_HOST_DIRECTORY, preinstalled = PREINSTALLED_PLUGINS_DIRECTORY): string[] {
  return [directory, preinstalled, join(home, "plugin-packages")];
}

const within = (path: string, root: string) => {
  const step = relative(root, path);
  return step === "" || (step !== ".." && !step.startsWith(".." + sep) && !isAbsolute(step));
};

function canonicalRoot(target: string): string {
  try { return realpathSync(target); } catch { return normalize(target); }
}

/** Where each named entry of the C-03 list lives under the user's home, whether or not it exists yet. */
function homeCredentialPaths(userHome: string): string[] {
  return [...CREDENTIAL_PATH_RULES.exact, ...CREDENTIAL_PATH_RULES.nested].map(entry => join(userHome, entry));
}

/**
 * Every named credential path of the user's home and its other top-level credential files (including real `.env` files, excluding
 * `.env.example`/`.sample`/`.template` templates per C-03 `isCredentialPath`) that remain denied even when a plugin has approved
 * `local:files` (C-03 hard floor).
 */
export function protectedLocalRoots(installationRoot?: string, userHome = homedir()): string[] {
  const roots = homeCredentialPaths(userHome);
  if (installationRoot) roots.push(installationRoot);
  try {
    for (const entry of readdirSync(userHome)) {
      if (isCredentialPath(entry)) roots.push(join(userHome, entry));
    }
  } catch { /* unreadable userHome keeps static protected roots */ }
  return [...new Set(roots.map(canonicalRoot))];
}

/**
 * What a protected path leads to on disk, at its real path, with every link on the way followed here (bwrap cannot mount over a link, and
 * would refuse to start). Nothing when the path leads nowhere (no such file, a link to one, a circle): there is nothing to hide, like a
 * credential file made after the launch. Below a folder this Host may not enter (a `~/.config` left to root), nothing can be seen, so that
 * folder answers for it and is masked whole, as `linuxProtectedPaths` does: the person's own folder could be opened again by the plugin.
 */
function reachableProtected(path: string): { path: string; directory: boolean } | undefined {
  const root = parse(path).root;
  const names = (value: string) => value.split(sep).filter(name => name !== "" && name !== ".");
  const pending = names(path);
  let at = root, directory = true, links = 0;
  for (let name = pending.shift(); name !== undefined; name = pending.shift()) {
    if (!directory) return undefined;
    if (name === "..") { at = dirname(at); continue; }
    const next = join(at, name);
    let stat: ReturnType<typeof lstatSync>;
    try { stat = lstatSync(next, { throwIfNoEntry: false }); } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") return { path: at, directory: true };
      // A link to a name no file system keeps leads nowhere.
      if (code === "ENAMETOOLONG") return undefined;
      throw new ActionError("extension_host.runtime_unavailable", `Plugins cannot start: a protected path could not be checked (${code ?? "unknown"}).`,
        { kind: "unavailable", text_key: "common.error.unavailable" });
    }
    if (!stat) return undefined;
    if (stat.isSymbolicLink()) {
      // The number of links Linux itself follows in one path.
      if (++links > 40) return undefined;
      const target = readlinkSync(next);
      if (isAbsolute(target)) at = root;
      pending.unshift(...names(target));
      continue;
    }
    at = next;
    directory = stat.isDirectory();
  }
  return { path: at, directory };
}

/** Snapshot existing credential names in linked projects and in the code roots re-exposed by bwrap. Do not follow directory links. */
export async function linuxProtectedPaths(roots: readonly string[], protectedPaths: readonly string[]): Promise<string[]> {
  const paths = new Set(protectedPaths);
  const pending = roots.filter(isAbsolute).map(canonicalRoot);
  const visited = new Set<string>();
  while (pending.length) {
    const dir = pending.pop()!;
    if (visited.has(dir) || paths.has(dir)) continue;
    visited.add(dir);
    if (isCredentialPath(dir)) { paths.add(dir); continue; }
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      if (error.code === "EACCES" || error.code === "EPERM") { paths.add(dir); return []; }
      throw error;
    });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (isCredentialPath(path)) paths.add(canonicalRoot(path));
      else if (entry.isDirectory()) pending.push(path);
    }
  }
  return [...paths];
}

/**
 * Refuse code roots the plugin code must not read: one that is, or holds, or lies inside a place of secrets or data (the user's
 * credential paths such as `~/.ssh` or `~/.config/gcloud`, the Home itself and its stores), other than the plugin packages directory the
 * Home gives for code;
 * and one that is or holds a temporary directory, where every program leaves its scratch files. A root inside a temporary
 * directory stays allowed: that is where a Home made for a test or a preview keeps its plugin packages.
 *
 * An installed release lies inside the installation root (`runtime/`), so the Host's own two code directories are let through there:
 * these exact paths, taken from where this Host runs, never from a caller. Anything around them stays refused.
 */
export function assertCodeRoots(roots: readonly string[], forbidden: { readonly home?: string; readonly allowedInHome?: readonly string[] }): string[] {
  const home = forbidden.home ? installationDataRoot(forbidden.home) : undefined;
  const packages = forbidden.home && join(resolveHomeDirectory(forbidden.home), "plugin-packages");
  const allowed = (forbidden.allowedInHome ?? []).map(root => join(resolveHomeDirectory(dirname(root)), basename(root)));
  const shipped = [EXTENSION_HOST_DIRECTORY, PREINSTALLED_PLUGINS_DIRECTORY].map(root => resolveHomeDirectory(root));
  const refused = () => new ActionError("extension_host.code_root_refused", "A code root reaches a place of data or secrets", { text_key: "common.error.forbidden", kind: "forbidden" });
  if (allowed.some(root => !packages || !within(root, packages) || resolveHomeDirectory(root) !== root)) throw refused();
  const secrets = homeCredentialPaths(homedir()).map(canonicalRoot);
  const temporary = [...new Set([tmpdir(), "/tmp"].map(canonicalRoot))];
  return roots.map(root => {
    if (!isAbsolute(root)) throw new ActionError("extension_host.code_root_refused", "A code root must be an absolute path", { text_key: "common.error.invalid", kind: "invalid" });
    const path = resolveHomeDirectory(root);
    const refusal = secrets.find(secret => within(path, secret) || within(secret, path))
      ?? temporary.find(place => within(place, path))
      ?? (home && within(home, path) ? home : undefined)
      ?? (home && within(path, home) && !shipped.includes(path) && !allowed.some(place => within(path, place)) ? home : undefined);
    if (refusal || isCredentialPath(path)) throw refused();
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

/**
 * A class of every byte except `chars`. Seatbelt mis-compiles a negated class that lists neighbouring bytes one by one: after a repeated
 * prefix `[^./]` also matches `.`. Neighbours are therefore written as a range (`[^.-/]`), which it compiles correctly.
 */
function notIn(chars: string): string {
  const codes = [...new Set(Array.from(chars, char => char.codePointAt(0)!))].sort((a, b) => a - b);
  const write = (code: number) => (code === 0x5c ? "\\\\" : String.fromCodePoint(code));
  const parts: string[] = [];
  for (let start = 0, end = 0; start < codes.length; start = ++end) {
    while (codes[end + 1] === codes[end]! + 1) end += 1;
    parts.push(end === start ? write(codes[start]!) : `${write(codes[start]!)}-${write(codes[end]!)}`);
  }
  return `[^${parts.join("")}]`;
}

const separator = String.raw`[/\\]`;
// isCredentialPath drops empty and `.` segments, which a name holding backslashes can still spell out.
const between = `${separator}(\\.?${separator})*`;
const segment = `${notIn("/\\")}*`;
// isCredentialPath trims the whole path. Seatbelt matches UTF-8 bytes, so multi-byte whitespace characters are alternatives.
const space = `([ \t-\r]|${Array.from("\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff").join("|")})`;
const letterCases = (letter: string) => `${letter}${letter.toUpperCase()}`;
const fold = (word: string) => Array.from(word, letter => {
  if (letter === ".") return "\\.";
  if (letter === "k") return "([kK]|K)"; // Unicode lower-casing maps the Kelvin sign to k.
  return letter === letter.toUpperCase() ? letter : `[${letterCases(letter)}]`;
}).join("");

/** Match a segment that lacks a fixed prefix or suffix, using ERE constructs supported by Seatbelt. */
function withoutEdge(word: string, edge: "prefix" | "suffix"): string {
  const letters = Array.from(word);
  if (edge === "prefix") letters.reverse();
  let pattern = "";
  for (const letter of letters) {
    const mismatch = notIn(`/\\${letter === "." ? "." : letterCases(letter)}`);
    const alternatives = edge === "prefix"
      ? [mismatch + segment, fold(letter) + pattern]
      : [segment + mismatch, pattern + fold(letter)];
    pattern = `(${(pattern ? alternatives : alternatives.slice(0, 1)).join("|")})?`;
  }
  return pattern;
}

const regex = (pattern: string) => `(regex #"${pattern}")`;
const allSegments = (allowed: string[], last = "") => regex(`^(${separator}(${allowed.join("|")}))*${last}$`);

/** C-03 applies to every path segment. An allowed template or certificate in one segment cannot exempt a credential in another. */
export function seatbeltCredentialDenials(): string {
  const { exact, nested, suffixes, env, pem } = CREDENTIAL_PATH_RULES;
  const names = [...exact.map(fold), ...nested.map(entry => entry.split("/").map(fold).join(between)), ...suffixes.map(suffix => segment + fold(suffix))];
  // Renaming a folder above an entry of several segments (`.config` to `c`) would take what is in it off the list: those folders stay put; a plain file of that name does not.
  const holders = [...new Set(nested.flatMap(entry => entry.split("/").map((_, index, parts) => parts.slice(0, index).map(fold).join(between))))].filter(Boolean);
  const envTemplates = segment + `(${env.templateSuffixes.map(fold).join("|")})`;
  const publicPem = `(${[...pem.publicNames.map(fold), segment + fold(pem.publicMarker) + segment + fold(pem.suffix)].join("|")})`;
  const envAllowed = allSegments([withoutEdge(env.prefix, "prefix"), envTemplates], `(${separator}${envTemplates}${space}+)?`);
  const pemAllowed = allSegments([withoutEdge(pem.suffix, "suffix"), publicPem]);
  return [
    "(deny file-read* file-write*",
    `  ${regex(`${separator}(${names.join("|")})(${separator}|${space}*$)`)}`,
    `  (require-all ${regex(separator + fold(env.prefix))} (require-not ${envAllowed}))`,
    `  (require-all ${regex(fold(pem.suffix) + `(${separator}|$)`)} (require-not ${pemAllowed}))`,
    `  (require-all ${regex(fold(pem.suffix) + space + "+$")} (require-not ${regex(separator + publicPem + space + "+$")})))`,
    `(deny file-write-unlink (require-all (vnode-type DIRECTORY) ${regex(`${separator}(${holders.join("|")})$`)}))`,
  ].join("\n");
}

/** The Seatbelt profile. Every value is a Host-resolved absolute path; none comes from a plugin. */
export function seatbeltProfile(paths: {
  readonly node: string;
  readonly libraries: readonly string[];
  readonly roots: readonly string[];
  readonly localAccess?: LocalAccessPolicy;
  readonly forwarderPort?: number;
  readonly protectedPaths?: readonly string[];
  /** The program may start itself again, and end what it started; what it starts is held by this same profile. */
  readonly startsItself?: boolean;
  /** An empty folder made for this one start, the only place it may write. */
  readonly scratch?: string;
}): string {
  const literals = [paths.node, ...paths.libraries].map(file => `(literal ${JSON.stringify(file)})`).join(" ");
  const canonicalRoots = [...new Set(paths.roots.map(canonicalRoot))];
  const roots = canonicalRoots.map(root => `(subpath ${JSON.stringify(root)})`).join(" ");
  // A link into a folder the Host may not enter resolves to nothing here, yet the plugin, running as the person, could open that folder.
  const protectedCanonical = paths.protectedPaths?.length
    ? [...new Set(paths.protectedPaths.flatMap(path => {
      // One that cannot be checked (a network folder that went away) is denied where it stands; nothing is mounted here, so the start goes on.
      try { return [canonicalRoot(path), reachableProtected(path)?.path ?? canonicalRoot(path)]; } catch { return [canonicalRoot(path)]; }
    }))]
    : undefined;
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
        // C-03 hard floor: credential paths and the installation's data remain denied even when `local:files` is granted;
        // canonicalized code roots (`plugin-packages/`) stay readable immediately afterwards so symlinked paths (e.g. `/var` -> `/private/var`) match.
        ...(protectedCanonical?.length
          ? [`(deny file-read* file-write* ${protectedCanonical.map(p => `(subpath ${JSON.stringify(p)})`).join(" ")})`]
          : []),
        ...(ancestorMetadata.size
          ? [`(allow file-read-metadata ${[...ancestorMetadata].map(dir => `(literal ${JSON.stringify(dir)})`).join(" ")})`]
          : []),
        `(allow file-read* ${literals} ${roots})`,
        `(deny file-write* ${literals} ${roots})`,
        seatbeltCredentialDenials(),
      ].join("\n")
    : [
        `(allow file-read* ${literals} ${roots})`,
        `(allow file-read* ${systemLibraryDirectories.map(root => `(subpath "${root}")`).join(" ")} (literal "/dev/urandom") (literal "/dev/random") (literal "/"))`,
        "(allow file-read-metadata)",
        "(deny file-write*)",
        // No link may be made in it: the Host, which nothing holds, removes the folder by path while something the program left could still be there.
        ...(paths.scratch ? [canonicalRoot(paths.scratch)].map(own => `(allow file-read* file-write* (subpath ${JSON.stringify(own)}))
(deny file-write-create (require-all (vnode-type SYMLINK) (subpath ${JSON.stringify(own)})))`) : []),
      ].join("\n");
  let networkRules = "(deny network*)";
  if (paths.localAccess?.network) {
    const port = paths.forwarderPort;
    if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new ActionError("extension_host.runtime_unavailable", "The network tier requires a listening Host forwarder", { text_key: "common.error.unavailable", kind: "unavailable" });
    }
    networkRules += `\n(allow network-outbound (remote ip "localhost:${port}"))\n(deny network-inbound)`;
  }
  return `(version 1)
(deny default)
(allow process-exec (literal ${JSON.stringify(paths.node)}))
(${paths.startsItself ? "allow" : "deny"} process-fork)
(allow signal (target self)${paths.startsItself ? " (target children)" : ""})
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
    ...(localAccess?.network ? ["--use-env-proxy"] : []),
    "--disable-proto=throw", "--no-addons", join(directory, "extension-host.js"),
  ];
}

/**
 * Linux sandbox wrapper builder (tested on all platforms).
 * - Every tier runs under `bwrap` (user decision 2026-12-12): it isolates the network, hides where the machine keeps Unix sockets, brings
 *   up the sandbox's loopback for the network tiers' relay and masks C-03 paths for the files tiers. Without it, nothing starts.
 * - Under `bwrap` with `localAccess?.files`, masks every existing `C-03` protected directory with `--tmpfs <dir>` and every existing
 *   protected file with `--ro-bind /dev/null <file>`. Code roots are mounted read-only before their own credential masks.
 *   Linux mount masks cover concrete paths found at launch (see S-extension-host-isolation).
 */
export function linuxIsolatedLaunch(
  node: string,
  nodeArgs: readonly string[],
  directory: string,
  sandbox: LinuxNetworkSandbox | null,
  localAccess?: LocalAccessPolicy,
  options?: {
    readonly roots?: readonly string[];
    readonly protectedPaths?: readonly string[];
    readonly forwarderSocket?: string;
    /** Where every forwarder socket of this Host lives (`forwarderSocketRoot`): masked whole in a tier granted `local:files`. */
    readonly forwarderSocketRoot?: string;
    /** Where this machine's programs keep their sockets at run time (`linuxRuntimeDirectories`): masked whole in every tier. */
    readonly socketDirectories?: readonly string[];
    /**
     * The temporary directories (`linuxTemporaryDirectories`): masked whole in a tier without `local:files`; in a tier granted it, the
     * person's files there stay theirs to reach, and only the Molis Work forwarder socket directories inside them are masked.
     */
    readonly temporaryDirectories?: readonly string[];
    /** The person's linked projects: in a tier granted `local:files`, shown again (writable) where a socket directory mask covers them. */
    readonly workspaces?: readonly string[];
  },
): ExtensionHostLaunch {
  const needFsMask = Boolean(localAccess?.files);
  if (sandbox?.tool !== "bwrap") {
    throw linuxSandboxUnavailable(
      "Plugins on Linux run only under bubblewrap (bwrap) with unprivileged user namespaces enabled: it isolates the network, hides this machine's Unix sockets and masks installation data and credential paths.",
    );
  }
  const forwarderSocket = localAccess?.network ? options?.forwarderSocket : undefined;
  if (localAccess?.network && (!forwarderSocket || !isAbsolute(forwarderSocket))) {
    throw linuxSandboxUnavailable("The network tier requires a listening Host forwarder Unix socket.");
  }
  const rootBind = needFsMask ? ["--bind", "/", "/"] : ["--ro-bind", "/", "/"];
  const maskArgs: string[] = [];
  if (needFsMask) {
    const rawProtected = options?.protectedPaths?.length ? options.protectedPaths : protectedLocalRoots();
    const masked = new Map<string, boolean>();
    for (const protectedPath of rawProtected) {
      const found = reachableProtected(protectedPath);
      if (found) masked.set(found.path, found.directory);
    }
    const maskedDirs = [...masked].filter(([, isDir]) => isDir).map(([path]) => path);
    const maskedFiles = [...masked].filter(([, isDir]) => !isDir).map(([path]) => path);
    const exposedRoots = [...new Set((options?.roots ?? []).map(canonicalRoot))].filter(existsSync);
    const inCode = (path: string) => exposedRoots.some(root => within(path, root));
    for (const dir of maskedDirs.filter(dir => !inCode(dir))) maskArgs.push("--tmpfs", dir);
    for (const root of exposedRoots) maskArgs.push("--ro-bind", root, root);
    for (const dir of maskedDirs.filter(inCode)) maskArgs.push("--tmpfs", dir);
    for (const file of maskedFiles) {
      const hiddenByDir = maskedDirs.some(dir => within(file, dir) && (inCode(dir) || !inCode(file)));
      if (!hiddenByDir) maskArgs.push("--ro-bind", "/dev/null", file);
    }
  }
  const forwarderDir = forwarderSocket ? dirname(forwarderSocket) : undefined;
  // A plugin granted `local:files` writes as the person, and the person owns the sockets: hidden whole from it, they can be neither
  // removed nor replaced. The network tier then shows its own forwarder's directory again, read-only: connecting to a socket needs no
  // write to its file system, and a socket on a read-only mount cannot be unlinked or swapped.
  const socketRoot = needFsMask ? options?.forwarderSocketRoot : undefined;
  // A network namespace keeps no path-named Unix socket out, and Node's permission model does not either: a plugin that could reach
  // the person's session bus, a container daemon or a key agent could have it act outside the sandbox, network included (C-04,
  // C-06). Every tier hides where programs keep them; code roots inside those places (a test Home under the temporary directory) come
  // back read-only.
  const isDirectory = (dir: string) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  const temporaryDirs = [...new Set((options?.temporaryDirectories ?? []).map(canonicalRoot))].filter(isDirectory);
  // In a tier granted `local:files`, the temporary directories hold the person's files too: there, only the forwarder socket
  // directories of every Molis Work Host on this machine are hidden (those present at launch; this Host's own always is).
  const forwarderRootsInTemporary = needFsMask
    ? temporaryDirs.flatMap(dir => {
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && entry.name.startsWith(FORWARDER_SOCKET_ROOT_PREFIX))
          .map(entry => join(dir, entry.name));
      } catch { return []; }
    })
    : [];
  const socketDirs = [...new Set([...(options?.socketDirectories ?? []), ...(needFsMask ? forwarderRootsInTemporary : temporaryDirs)].map(canonicalRoot))]
    .filter(isDirectory);
  const runtimeMasks = socketDirs.flatMap(dir => ["--tmpfs", dir]);
  const underMask = (path: string) => existsSync(path) && socketDirs.some(dir => within(path, dir));
  const workspaceBack = needFsMask
    ? [...new Set((options?.workspaces ?? []).map(canonicalRoot))].filter(underMask).flatMap(path => ["--bind", path, path])
    : [];
  // A code root may not exist yet when the process starts: the confined tier starts with the Host for the built-in plugins, before any
  // package is installed into `plugin-packages`. Under a mask it would then stay hidden for good, so its nearest existing directory
  // below the mask is shown again instead (the Home, where a test keeps one under the temporary directory); as a bind, whatever is
  // installed later is there too. Nothing is made on disk, and Node's permission model still reads only the code roots.
  const shownAgain = (root: string): string | undefined => {
    const mask = socketDirs.find(dir => within(root, dir));
    if (!mask) return undefined;
    for (let path = root; path !== mask && within(path, mask); path = dirname(path)) if (isDirectory(path)) return path;
    return undefined;
  };
  const codeBack = [...new Set([...new Set([...(options?.roots ?? []), directory].map(canonicalRoot))]
    .map(shownAgain).filter((path): path is string => path !== undefined))]
    .flatMap(path => ["--ro-bind", path, path]);
  return {
    command: sandbox.command,
    args: [
      "--unshare-net",
      "--die-with-parent",
      "--unshare-pid",
      ...rootBind,
      "--dev", "/dev",
      "--proc", "/proc",
      ...runtimeMasks,
      ...workspaceBack,
      ...codeBack,
      ...maskArgs,
      ...(socketRoot ? ["--tmpfs", socketRoot] : []),
      ...(forwarderDir ? ["--ro-bind", forwarderDir, forwarderDir] : []),
      "--", node, ...nodeArgs,
      ...(forwarderSocket ? [`--forwarder-socket=${forwarderSocket}`] : []),
    ],
    cwd: directory,
  };
}

/** Existing directories among `candidates`, canonical, each once, an outer one standing for those inside it. */
function outermostDirectories(candidates: readonly (string | undefined)[]): string[] {
  const found = candidates
    .filter((path): path is string => typeof path === "string" && isAbsolute(path))
    .map(canonicalRoot)
    .filter(path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory());
  const unique = [...new Set(found)];
  return unique.filter(path => !unique.some(other => other !== path && within(path, other)));
}

/**
 * Where programs on this machine keep their path-named Unix sockets at run time: `/run`, with the person's `XDG_RUNTIME_DIR` (the
 * session bus, `docker.sock`, systemd, key agents). Sockets under the person's home directory are not covered: see
 * S-extension-host-isolation.
 */
export function linuxRuntimeDirectories(): string[] {
  return outermostDirectories(["/run", "/var/run", process.env.XDG_RUNTIME_DIR]);
}

/** The temporary directories, where key agents, display servers and other Molis Work Hosts keep sockets too: `/tmp`, `/var/tmp`, this Host's own. */
export function linuxTemporaryDirectories(): string[] {
  return outermostDirectories(["/tmp", "/var/tmp", tmpdir()]);
}

let linuxSandboxProbe: Promise<LinuxNetworkSandbox | null> | undefined;

async function detectLinuxNetworkSandbox(): Promise<LinuxNetworkSandbox | null> {
  if (linuxSandboxProbe) return linuxSandboxProbe;
  linuxSandboxProbe = (async () => {
    for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap"]) {
      if (!existsSync(candidate)) continue;
      try {
        await execFileAsync(candidate, [
          "--unshare-net", "--die-with-parent", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/true",
        ], { env: {}, timeout: 2_000, killSignal: "SIGKILL" });
        return { tool: "bwrap" as const, command: candidate };
      } catch { /* try next */ }
    }
    return null;
  })();
  return linuxSandboxProbe;
}

/**
 * Validate the roots before constructing either OS launch, so each caller gets the same installation boundary.
 * - On macOS (`darwin`): Seatbelt `sandbox-exec` + Node `--permission` + `--no-addons` + empty env (double confinement),
 *   protecting installation data and the shared C-03 credential paths under `local:files`.
 * - On Linux (`linux`, user approvals 2026-12-08 and 2026-12-12): every tier runs under `bwrap`, and without it fails closed with
 *   `extension_host.runtime_unavailable`.
 * - On all other platforms (e.g. `win32`): fails closed with `extension_host.unsupported_platform`.
 */
export async function extensionHostLaunch(
  codeRoots: readonly string[],
  directory = EXTENSION_HOST_DIRECTORY,
  options: ExtensionHostLaunchOptions = {},
): Promise<ExtensionHostLaunch> {
  const localAccess = options.localAccess?.files || options.localAccess?.network ? options.localAccess : undefined;
  if (localAccess?.files && !options.home) {
    throw new ActionError("extension_host.code_root_refused", "Local file access requires the Home whose installation the sandbox protects", { text_key: "common.error.forbidden", kind: "forbidden" });
  }
  const forbidden = options.home ? { home: options.home, allowedInHome: [join(options.home, "plugin-packages")] } : {};
  // Node permits reads from the working directory independently of --allow-fs-read.
  const roots = assertCodeRoots([...codeRoots, directory], forbidden);
  const cwd = roots.pop()!;
  const nodeArgs = confinedNodeArgs(roots, cwd, localAccess);
  const installationRoot = options.home && localAccess?.files ? installationDataRoot(options.home) : undefined;
  if (process.platform === "darwin") {
    const { node, libraries } = await inspectNodeRuntime(process.execPath);
    const protectedPaths = localAccess?.files ? protectedLocalRoots(installationRoot) : undefined;
    return {
      command: "/usr/bin/sandbox-exec",
      args: ["-p", seatbeltProfile({ node, libraries, roots, localAccess, protectedPaths, forwarderPort: options.forwarderPort }), node, ...nodeArgs],
      cwd,
    };
  }
  if (process.platform === "linux") {
    const node = await fs.realpath(process.execPath);
    const sandbox = await detectLinuxNetworkSandbox();
    const workspaces = options.workspaceRoots?.filter(root => !installationRoot || !within(canonicalRoot(root), installationRoot)) ?? [];
    const protectedPaths = localAccess?.files && sandbox?.tool === "bwrap"
      ? await linuxProtectedPaths([...roots, ...workspaces], protectedLocalRoots(installationRoot))
      : undefined;
    return linuxIsolatedLaunch(node, nodeArgs, cwd, sandbox, localAccess, {
      roots, protectedPaths, forwarderSocket: options.forwarderSocket, socketDirectories: linuxRuntimeDirectories(),
      temporaryDirectories: linuxTemporaryDirectories(), workspaces,
      // Every files tier hides the forwarder sockets, whether or not this Home has started a forwarder yet (`forwarderSocketRoot`).
      ...(localAccess?.files ? { forwarderSocketRoot: forwarderSocketRoot() } : {}),
    });
  }
  throw new ActionError("extension_host.unsupported_platform", "Plugins outside the Host need macOS or Linux", { text_key: "workbench.extension-host.error.platform", kind: "unavailable" });
}
