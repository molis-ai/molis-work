#!/usr/bin/env node
// Runs `tooling/types/tsconfig.tests.json` in disjoint alphabetical child `tsc` shards so each
// process exits and frees its heap well below Node's default ~4 GiB V8 limit (avoiding OOM
// without requiring NODE_OPTIONS). Keeps `tooling/types/tsconfig.tests.json` as the single source
// of truth for compilerOptions, shared `files`, `include`, and `exclude`.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = path.join(ROOT, "tooling/types/tsconfig.tests.json");
const TSC_BIN = path.join(ROOT, "node_modules/typescript/bin/tsc");

const parsedShards = Number.parseInt(process.env.MOLIS_WORK_TYPECHECK_SHARDS ?? "4", 10);
const SHARD_COUNT = Number.isInteger(parsedShards) && parsedShards >= 1 ? parsedShards : 4;

const raw = ts.readConfigFile(CONFIG_PATH, ts.sys.readFile);
if (raw.error) {
  console.error(ts.formatDiagnostic(raw.error, {
    getCanonicalFileName: f => f,
    getCurrentDirectory: () => ROOT,
    getNewLine: () => "\n",
  }));
  process.exit(2);
}

const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, path.dirname(CONFIG_PATH));
if (parsed.errors.length > 0) {
  console.error(ts.formatDiagnosticsWithColorAndContext(parsed.errors, {
    getCanonicalFileName: f => f,
    getCurrentDirectory: () => ROOT,
    getNewLine: () => "\n",
  }));
  process.exit(2);
}

const testsPrefix = `${path.join(ROOT, "tests")}${path.sep}`;
const sharedFiles = [];
const testFiles = [];
for (const file of parsed.fileNames) {
  const resolved = path.resolve(file);
  if (resolved.startsWith(testsPrefix)) testFiles.push(resolved);
  else sharedFiles.push(resolved);
}
testFiles.sort();

const shardSize = Math.ceil(testFiles.length / SHARD_COUNT);
const tempDir = mkdtempSync(path.join(tmpdir(), "molis-typecheck-tests-"));
const typeRoots = [path.join(ROOT, "node_modules/@types")];
let failed = false;

try {
  for (let i = 0; i < SHARD_COUNT; i++) {
    const slice = testFiles.slice(i * shardSize, (i + 1) * shardSize);
    if (slice.length === 0) continue;
    const shardConfig = path.join(tempDir, `tsconfig.shard-${i + 1}.json`);
    writeFileSync(shardConfig, JSON.stringify({
      extends: CONFIG_PATH,
      compilerOptions: { typeRoots },
      include: [],
      exclude: [],
      files: [...sharedFiles, ...slice],
    }));
    const start = Date.now();
    const result = spawnSync(process.execPath, [TSC_BIN, "-p", shardConfig, "--noEmit"], {
      cwd: ROOT,
      stdio: "inherit",
    });
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    if (result.status !== 0) {
      console.error(`typecheck:tests shard ${i + 1}/${SHARD_COUNT} (${slice.length} test files) failed with exit ${result.status ?? result.signal} in ${elapsed}s`);
      failed = true;
    } else {
      console.log(`typecheck:tests shard ${i + 1}/${SHARD_COUNT} (${slice.length} test files) passed in ${elapsed}s`);
    }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

if (failed) process.exit(1);
