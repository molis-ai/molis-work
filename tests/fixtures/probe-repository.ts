import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PROBE = "plugins/native/probe";
const GENERATED = ["apps/local-host/src/plugin-registry.generated.ts", "apps/workbench/src/builtin-plugins.ts"];
const MANIFESTS = ["apps/local-host/package.json", "apps/workbench/package.json", "package.json"];

/** A copy of the checkout without its Git data; on macOS a clone of each file (APFS), elsewhere a copy-on-write copy where the disk can. */
function copyRepository(target: string) {
  mkdirSync(target);
  for (const entry of readdirSync(root).filter(name => name !== ".git")) {
    if (process.platform === "darwin") execFileSync("cp", ["-cR", path.join(root, entry), path.join(target, entry)]);
    else execFileSync("cp", ["-a", "--reflink=auto", path.join(root, entry), path.join(target, entry)]);
  }
}
/** Each tracked path's content (a symbolic link by where it points; a submodule is a directory and is not read). */
function digestOf(file: string) {
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) return `link:${readlinkSync(file)}`;
  return stat.isFile() ? createHash("sha256").update(readFileSync(file)).digest("hex") : "directory";
}
const digests = (repository: string, files: readonly string[]) => new Map(files.map(file => [file, digestOf(path.join(repository, file))]));
function hostEsbuildBinary(): string | undefined {
  if (process.env.ESBUILD_BINARY_PATH) return process.env.ESBUILD_BINARY_PATH;
  const req = createRequire(import.meta.url);
  const pkg = `@esbuild/${process.platform}-${process.arch}`;
  const bin = process.platform === "win32" ? "esbuild.exe" : "bin/esbuild";
  try {
    return createRequire(req.resolve("esbuild")).resolve(`${pkg}/${bin}`);
  } catch { return undefined; }
}
const ESBUILD_BINARY_PATH = hostEsbuildBinary();
export function run(repository: string, command: string, args: readonly string[], home?: string) {
  const result = spawnSync(command, args, { cwd: repository, encoding: "utf8", timeout: 240_000,
    env: { ...process.env, ...(home ? { MOLIS_WORK_HOME: home } : {}), CI: process.env.CI ?? "", ...(ESBUILD_BINARY_PATH ? { ESBUILD_BINARY_PATH } : {}) } });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
export const build = (repository: string, project: string) => run(repository, process.execPath, [path.join(repository, "node_modules/typescript/bin/tsc"), "-p", `${project}/tsconfig.json`]);

export function buildProbe(repository: string, file: string) {
  run(repository, process.execPath, ["scripts/build-builtin-plugins.mjs"]);
  run(repository, process.execPath, [PROBE + "/prepare-package.mjs"]);
  run(repository, process.execPath, ["tooling/plugin-cli/bin/molis-work-plugin.mjs", "pack", PROBE, file]);
}

export function prepareProbe(scratch: string) {
  const repository = path.join(scratch, "repo");
  copyRepository(repository);
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  const before = digests(repository, tracked);
  cpSync(path.join(root, "examples/probe-plugin"), path.join(repository, PROBE), { recursive: true });
  run(repository, process.execPath, ["scripts/generate-plugin-registry.mjs"]);
  run(repository, "pnpm", ["install", "--offline", "--frozen-lockfile=false", "--config.confirmModulesPurge=false"]);
  const changed = [...digests(repository, tracked)].filter(([file, digest]) => before.get(file) !== digest).map(([file]) => file).sort();
  assert.deepEqual(changed, [...GENERATED, ...MANIFESTS, "pnpm-lock.yaml"].sort(),
    "outside the probe's package only the generator's two files, the three manifests and the lockfile change");
  run(repository, process.execPath, ["scripts/generate-plugin-registry.mjs", "--check"]);
  const initial = path.join(scratch, "initial.json");
  build(repository, PROBE);
  for (const project of ["apps/workbench", "apps/local-host"]) build(repository, project);
  buildProbe(repository, initial);
  return { initial, repository };
}
