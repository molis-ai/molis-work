/**
 * Finding and fetching language-server tools (Coding A4, Q5, CLS-01～03, decision 51).
 *
 * Readiness checks only what is already installed (on this machine or complete in this Home's tools root) and never
 * downloads or starts a server. Fetching installs into an isolated `package@version` directory without running package
 * scripts (`--ignore-scripts`), writes its completion marker last, and renames into place only when complete.
 */

import { accessSync, constants, renameSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import type { AgentRunCodeIntelligence } from "@molis-ai/molis-work-contracts/services/agent-host";
import { signalProgram, startProgram } from "@molis-ai/molis-work-host-base";
import { CheckCauseError, checkCauseOf, type LanguageServerSpec } from "./lsp-client.js";

/**
 * How a program name becomes a file on this machine: an absolute path names itself, a bare name is looked up on the absolute entries of
 * the search path (C-06). The Host hands it in (`resolveLocalExecutable`); null when there is no such program.
 */
export type FindProgram = (name: string) => string | null;

/** Where a language server comes from when it is not installed: an npm package at an exact version, and the bin it ships. */
export interface ToolInstallSpec {
  readonly package: string;
  readonly version: string;
  readonly bin: string;
}

interface InstallInput extends Pick<ToolInstallSpec, "package" | "version"> {
  readonly registry: string;
  readonly destination: string;
  readonly signal: AbortSignal;
}

export interface ToolFetcherOptions {
  /** The Home's own tools root, e.g. `<Home>/tools/language-servers`; never the project and never a global prefix. */
  readonly toolsRoot: string;
  /**
   * Whether the person has allowed downloads at all. **This switch is the download's authorization** (the person's own
   * `language-servers.json`), not a plugin's install grant and not the Agent's task network permission; the OS's own
   * network rules still apply underneath. It is off unless the person writes `downloads: "allow"`.
   */
  readonly allow: () => boolean | Promise<boolean>;
  readonly registry?: string;
  /** The install itself, injected so the decision, caching and cleanup can be tested without a network. */
  readonly install?: (input: InstallInput) => Promise<void>;
  readonly signal?: AbortSignal;
  /** The authorized install has started. A tool invocation can now collect its result after dispatch. */
  readonly onInstallStarted?: () => void;
  /** Finds `npm` for the default install; the Host's `resolveLocalExecutable`. */
  readonly findProgram: FindProgram;
}

/** A resolved tool: the absolute executable to start. */
export interface ResolvedTool {
  readonly command: string;
  readonly source: "installed" | "downloaded";
}

// 生产配置必须显式 registry；这个默认值只给直接调用/测试。
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
/** One path piece under the tools root: scoped package names and build versions must survive the trip. */
const SAFE_NAME = /^[a-z0-9@+][a-z0-9@+._-]*$/i;
export const PACKAGE_NAME = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu;
export const EXACT_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u;

/** R8 catalog data: a file at the top of a directory that says which language it is written in, as the extension its server is found by. */
const MARKERS: Readonly<Record<string, string>> = {
  "tsconfig.json": ".ts", "jsconfig.json": ".js", "package.json": ".js",
  "pyproject.toml": ".py", "setup.py": ".py", "requirements.txt": ".py", "Pipfile": ".py",
  "Cargo.toml": ".rs", "go.mod": ".go",
};
/** R8 catalog data: conventional source directories; only the top of each is read, so a large tree costs a few directory listings. */
const SOURCE_DIRECTORIES = ["", "src", "lib", "app", "cmd", "pkg"] as const;

const registryOf = (options: Pick<ToolFetcherOptions, "registry">) => options.registry ?? DEFAULT_REGISTRY;
const binPath = (directory: string, bin: string) => path.join(directory, "node_modules", ".bin", bin);

function executable(file: string): boolean {
  try { accessSync(file, constants.X_OK); return statSync(file).isFile(); }
  catch { return false; }
}

/** Resolves when a shared install has been dispatched to the package manager. */
export function installStartNotice() {
  let notify!: () => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  return { started, notify };
}

interface Download {
  readonly controller: AbortController;
  readonly started: Promise<void>;
  readonly result: Promise<ResolvedTool>;
  callers: number;
}
const inFlight = new Map<string, Download>();

function directoryFor(options: Pick<ToolFetcherOptions, "toolsRoot" | "registry">, spec: ToolInstallSpec): string {
  if (!PACKAGE_NAME.test(spec.package) || !EXACT_VERSION.test(spec.version) || !SAFE_NAME.test(spec.bin)
    || !SAFE_NAME.test(spec.package.replace("/", "__"))) {
    throw new Error(`"${spec.package}@${spec.version}" is not a shape this Host installs: package, version and bin must be plain names`);
  }
  return path.join(options.toolsRoot, spec.package.replace("/", "__"), spec.version);
}

async function installedAlready(directory: string, spec: ToolInstallSpec, options: Pick<ToolFetcherOptions, "toolsRoot" | "registry">): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(path.join(directory, "installed.json"), "utf8")) as {
      readonly package?: unknown;
      readonly version?: unknown;
      readonly bin?: unknown;
      readonly registry?: unknown;
    };
    if (marker.package !== spec.package || marker.version !== spec.version || marker.bin !== spec.bin
      || marker.registry !== registryOf(options)) return false;
    await readFile(binPath(directory, spec.bin));
    return true;
  } catch { return false; }
}

/** The executable of a complete install already in the tools root, or undefined; never downloads (a restart's check, CLS-03). */
async function installedTool(spec: ToolInstallSpec, options: Pick<ToolFetcherOptions, "toolsRoot" | "registry">): Promise<string | undefined> {
  const directory = directoryFor(options, spec);
  return await installedAlready(directory, spec, options) ? binPath(directory, spec.bin) : undefined;
}

/**
 * The tool at `spec`, from the isolated tools root, downloading it once if it is not there yet.
 *
 * The same `package@version` is fetched once at a time per process; a second caller waits for the first instead of
 * racing it into the same directory.
 */
export async function ensureTool(spec: ToolInstallSpec, options: ToolFetcherOptions): Promise<ResolvedTool> {
  const directory = directoryFor(options, spec);
  const signal = options.signal;
  signal?.throwIfAborted();
  const installed = await installedAlready(directory, spec, options);
  signal?.throwIfAborted();
  if (installed) return { command: binPath(directory, spec.bin), source: "installed" };
  if (!(await options.allow())) {
    throw new CheckCauseError("missing", `no ${spec.package} is installed and downloads are off; allow them in language-servers.json to fetch ${spec.package}@${spec.version}`);
  }
  signal?.throwIfAborted();
  const key = JSON.stringify([directory, spec.bin, registryOf(options)]);
  let work = inFlight.get(key);
  if (!work || work.controller.signal.aborted) {
    const controller = new AbortController();
    const { started, notify } = installStartNotice();
    const result = download(spec, options, directory, controller.signal, notify).finally(() => {
      if (inFlight.get(key)?.controller === controller) inFlight.delete(key);
    });
    work = { controller, started, result, callers: 0 };
    inFlight.set(key, work);
  }
  const shared = work;
  shared.callers++;
  return new Promise<ResolvedTool>((resolve, reject) => {
    if (options.onInstallStarted) void shared.started.then(options.onInstallStarted).catch(reject);
    const cancel = () => {
      if (--shared.callers === 0) shared.controller.abort(signal!.reason);
      else reject(signal!.reason);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    shared.result.then(value => signal?.aborted ? reject(signal.reason) : resolve(value), reject).finally(() => {
      signal?.removeEventListener("abort", cancel);
    });
  });
}

async function download(spec: ToolInstallSpec, options: ToolFetcherOptions, directory: string, signal: AbortSignal, started: () => void): Promise<ResolvedTool> {
  const registry = registryOf(options);
  const temporary = `${directory}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    // Another caller may have finished and left inFlight during our disk or permission check.
    // Recheck while we own this key. Both callers saw a missing tool, but only the installer signals dispatch.
    if (await installedAlready(directory, spec, options)) {
      signal.throwIfAborted();
      return { command: binPath(directory, spec.bin), source: "downloaded" };
    }
    await mkdir(path.dirname(directory), { recursive: true });
    await rm(temporary, { recursive: true, force: true });
    await mkdir(temporary, { recursive: true });
    signal.throwIfAborted();
    const install = options.install ?? (input => npmInstall(input, options.findProgram));
    const installation = install({ package: spec.package, version: spec.version, registry, destination: temporary, signal });
    started();
    await installation;
    signal.throwIfAborted();
    // The marker is written **last**, so a directory that has one is complete; anything else is rebuilt.
    await writeFile(path.join(temporary, "installed.json"), JSON.stringify({ package: spec.package, version: spec.version, bin: spec.bin, registry }) + "\n", "utf8");
    signal.throwIfAborted();
    await rm(directory, { recursive: true, force: true });
    signal.throwIfAborted();
    renameSync(temporary, directory);
    return { command: binPath(directory, spec.bin), source: "downloaded" };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    signal.throwIfAborted();
    // The cause stays the one it was thrown with (no npm here is `missing`); any other install failure is `failed`.
    throw new CheckCauseError(checkCauseOf(error), `Could not install ${spec.package}@${spec.version}`, { cause: error });
  }
}

/**
 * `npm install` into the isolated directory only: **no scripts**, no audit, no fund, exact version, explicit registry.
 * The Host's own variables never reach the package manager either (`hostChildEnvironment`, S-103).
 */
async function npmInstall(input: InstallInput, findProgram: FindProgram): Promise<void> {
  const npm = findProgram("npm");
  if (npm === null) throw new CheckCauseError("missing", "npm is not on this machine");
  const env = hostChildEnvironment(process.env);
  input.signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = startProgram(npm, ["install", "--prefix", input.destination, "--no-save", "--ignore-scripts", "--no-audit", "--no-fund",
      "--registry", input.registry, `${input.package}@${input.version}`], {
      cwd: input.destination, stdio: "ignore", env,
    });
    const stop = () => { signalProgram(child, "SIGKILL"); };
    input.signal.addEventListener("abort", stop, { once: true });
    child.once("error", reject);
    child.once("close", (code) => {
      input.signal.removeEventListener("abort", stop);
      if (input.signal.aborted) { reject(input.signal.reason); return; }
      if (code === 0) resolve(); else reject(new Error(`npm install exited ${String(code)}`));
    });
  });
}

// --- Readiness & discovery ---

/** The extensions the directory's files and markers name, in the order first seen. */
async function extensionsIn(listFiles: (sub: string) => Promise<readonly string[]>): Promise<string[]> {
  const found = new Set<string>();
  for (const sub of SOURCE_DIRECTORIES) {
    for (const name of await listFiles(sub)) {
      const marker = sub === "" ? MARKERS[name] : undefined;
      if (marker !== undefined) found.add(marker);
      const extension = path.extname(name).toLowerCase();
      if (extension.length > 1) found.add(extension);
    }
  }
  return [...found];
}

/** R8 catalog data: the language a server's id names, with React variants under their language: one row per language the person knows. */
const languageOf = (spec: LanguageServerSpec, extension: string) => (spec.languageId ?? extension.slice(1)).replace(/react$/u, "");

export async function codeIntelligenceReadiness(input: {
  readonly servers: readonly LanguageServerSpec[];
  readonly tools?: { readonly root: string; readonly registry?: string };
  readonly findProgram: FindProgram;
} & ({ readonly rootPath: string } | { readonly listFiles: (sub: string) => Promise<readonly string[]> })): Promise<AgentRunCodeIntelligence> {
  const rows = new Map<string, LanguageServerSpec>();
  const listFiles = "listFiles" in input ? input.listFiles : async (sub: string) => {
    const entries = await readdir(path.join(input.rootPath, sub), { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => entry.isFile()).map(entry => entry.name);
  };
  for (const extension of await extensionsIn(listFiles)) {
    const spec = input.servers.find(one => one.extensions.includes(extension));
    if (spec === undefined) continue;
    const language = languageOf(spec, extension);
    if (!rows.has(language)) rows.set(language, spec);
  }
  // R8 catalog data: TypeScript's server reads JavaScript too: a TypeScript project shows one row, not two for the same program.
  const typescript = rows.get("typescript"), javascript = rows.get("javascript");
  if (typescript !== undefined && javascript?.command === typescript.command) rows.delete("javascript");
  const languages: AgentRunCodeIntelligence["languages"] = [];
  // By language, so a round reads the same however the folder lists its files.
  for (const [language, spec] of [...rows].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const found = await installedLanguageServer(spec, input.findProgram, input.tools);
    languages.push(found ? { language, command: spec.command, state: "ready", source: found.source } : { language, command: spec.command, state: "missing" });
  }
  return { languages };
}

/** Discovery is shared with the picker. This path never calls the installer. */
export async function installedLanguageServer(spec: LanguageServerSpec, findProgram: FindProgram, tools?: { root: string; registry?: string }) {
  const local = findProgram(spec.command);
  if (local) return { command: local, source: "this_machine" as const };
  const tool = spec.install && tools && await installedTool(spec.install, { toolsRoot: tools.root, registry: tools.registry }).catch(() => undefined);
  return tool && executable(tool) ? { command: tool, source: "tools" as const } : undefined;
}
