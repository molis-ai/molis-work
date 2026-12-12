/**
 * Fetching a code-analysis tool on demand (Coding A4 的 Q5，用户 2026-10-28 定规则、第 31 批用户 2026-11-12 定本批实现：
 * 缺少时自动下载到平台管理的隔离目录).
 *
 * What this deliberately does **not** do: run package install scripts (`--ignore-scripts`), write into the project, the
 * global npm prefix or the person's environment, or reuse a half-installed directory. Every download goes into one
 * directory per `package@version` under the Home's own tools root, is verified by a marker written last, and is renamed
 * into place only when it is complete — a restart either finds a complete tool or starts over.
 */

import { spawn } from "node:child_process";
import { renameSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { hostChildEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import type { FindProgram } from "./readiness.js";
import { CheckCauseError, checkCauseOf } from "./check-cause.js";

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

// 生产配置必须显式 registry；这个默认值只给直接调用/测试。
const DEFAULT_REGISTRY = "https://registry.npmjs.org";
/** One path piece under the tools root: scoped package names and build versions must survive the trip. */
const SAFE_NAME = /^[a-z0-9@+][a-z0-9@+._-]*$/i;
const PACKAGE_NAME = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu;
const EXACT_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u;

/** A resolved tool: the absolute executable to start. */
export interface ResolvedTool {
  readonly command: string;
  readonly source: "installed" | "downloaded";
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

function directoryFor(options: ToolFetcherOptions, spec: ToolInstallSpec): string {
  if (!PACKAGE_NAME.test(spec.package) || !EXACT_VERSION.test(spec.version) || !SAFE_NAME.test(spec.bin)
    || !SAFE_NAME.test(spec.package.replace("/", "__"))) {
    throw new Error(`"${spec.package}@${spec.version}" is not a shape this Host installs: package, version and bin must be plain names`);
  }
  return path.join(options.toolsRoot, spec.package.replace("/", "__"), spec.version);
}

const binPath = (directory: string, bin: string) => path.join(directory, "node_modules", ".bin", bin);

async function installedAlready(directory: string, spec: ToolInstallSpec, options: ToolFetcherOptions): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(path.join(directory, "installed.json"), "utf8")) as { readonly package?: unknown; readonly version?: unknown; readonly bin?: unknown };
    if (marker.package !== spec.package || marker.version !== spec.version || marker.bin !== spec.bin
    || (marker as { readonly registry?: unknown }).registry !== (options.registry ?? DEFAULT_REGISTRY)) return false;
    await readFile(binPath(directory, spec.bin));
    return true;
  } catch { return false; }
}

/** The executable of a complete install already in the tools root, or undefined; never downloads (a restart's check, CLS-03). */
export async function installedTool(spec: ToolInstallSpec, options: Pick<ToolFetcherOptions, "toolsRoot" | "registry">): Promise<string | undefined> {
  const directory = directoryFor(options as ToolFetcherOptions, spec);
  return await installedAlready(directory, spec, options as ToolFetcherOptions) ? binPath(directory, spec.bin) : undefined;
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
  const key = JSON.stringify([directory, spec.bin, options.registry ?? DEFAULT_REGISTRY]);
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
  const registry = options.registry ?? DEFAULT_REGISTRY;
  const temporary = `${directory}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  try {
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
    throw new CheckCauseError(checkCauseOf(error), `could not install ${spec.package}@${spec.version}: ${(error as Error).message}; remove ${directory} and retry`);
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
    const child = spawn(npm, ["install", "--prefix", input.destination, "--no-save", "--ignore-scripts", "--no-audit", "--no-fund",
      "--registry", input.registry, `${input.package}@${input.version}`], {
      cwd: input.destination, stdio: ["ignore", "ignore", "pipe"], env, shell: false,
    });
    let stderr = "";
    const stop = () => { child.kill("SIGKILL"); };
    input.signal.addEventListener("abort", stop, { once: true });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-2_000); });
    child.once("error", reject);
    child.once("close", (code) => {
      input.signal.removeEventListener("abort", stop);
      if (input.signal.aborted) { reject(input.signal.reason); return; }
      if (code === 0) resolve(); else reject(new Error(`npm install exited ${String(code)}${stderr ? `: ${stderr.trim().split("\n").at(-1)}` : ""}`));
    });
  });
}
