#!/usr/bin/env node
// Refresh committed shard weights from stable successful CI / Full suite jobs. No private runner cache decides file ownership.
// node scripts/ci-shard-weights.mjs <run-id...> [--write]
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isMainScript } from "./script-paths.mjs";
import { planShards, describeShards, readTable, WEIGHTS_FILE, MACOS_WEIGHTS_FILE } from "./run-tests/shard.mjs";
import { createTestReader, isMacOnlyTest } from "./ci-linux-probe/select.mjs";
import { securityList, macosList, LEGS, JOBS } from "./ci-test-selection.mjs";
import { readPlan } from "./ci-product-subset/plan.mjs";

const execFileAsync = promisify(execFile);
/** Use the regular matrix, not the single-runner only_files branch. Refuse an unfamiliar shape before writing weights. */
function fullShardCount(root) {
  const workflow = readFileSync(path.join(root, ".github/workflows/full-suite.yml"), "utf8");
  const matrices = [...workflow.matchAll(/^ +shard: +\$\{\{ *fromJSON\(.*\|\| *'(\[[\d, ]+\])'\) *\}\} *\r?$/gm)];
  const shards = matrices.length === 1 ? JSON.parse(matrices[0][1]) : [];
  if (!shards.length || shards.some((number, index) => number !== index + 1)) throw new Error("cannot read the standard Full shard matrix in full-suite.yml");
  return shards.length;
}

/** CIP-08: a bail retry can print an ordinary ok line; remove every file mentioned by a retry/failure anywhere in the log. */
export function stableTimings(log) {
  const clean = log.replace(/\u001b\[[0-9;]*m/g, "");
  const unstable = new Set();
  const seen = {};
  for (const line of clean.split("\n")) {
    const file = /tests\/[^\s]+\.test\.(?:ts|mjs)/.exec(line)?.[0];
    if (file && /\[retry \d+\]|\[attempt \d+ failed\]|\[\d+\/\d+\] +(?:FAIL|TIMEOUT|ERROR|SKIP|stop)/i.test(line)) unstable.add(file);
    const match = /\[\d+\/\d+\] +(?:ok|pass) +(tests\/\S+) +(\d+(?:\.\d+)?)s(?:\s+(\d+)\/\d+ tests)?/.exec(line);
    if (match && !line.includes("no summary") && Number(match[2]) > 0 && match[3] !== "0") seen[match[1]] = Math.max(1, Math.round(Number(match[2])));
  }
  return Object.fromEntries(Object.entries(seen).filter(([file]) => !unstable.has(file)));
}

export function mergeWeights(previous, seen, exists) {
  return Object.fromEntries(Object.entries({ ...previous, ...seen }).filter(([file]) => exists(file)).sort(([a], [b]) => a.localeCompare(b)));
}

function reportPlans(root, table, macosTable) {
  const all = readdirSync(path.join(root, "tests")).filter((file) => /\.test\.(ts|mjs)$/.test(file)).map((file) => `tests/${file}`);
  const reader = createTestReader(root);
  const marked = (file) => ({ file, browser: reader.classify(file).marks.includes("browser") });
  const full = all.filter(file => !isMacOnlyTest(root, file)).map(marked);
  const packageJson = readFileSync(path.join(root, "package.json"), "utf8");
  const security = securityList(packageJson, all).map(marked);
  const product = readPlan(root).entries;
  const macos = macosList(packageJson, all, (file) => readFileSync(path.join(root, file), "utf8")).map(marked);
  for (const [name, entries, count, jobs, browserJobs, separateBrowser, weights, timed = weights] of [
    ["Security", security, LEGS.security, JOBS.security, 1, false, table], ["Product", product, LEGS.product, JOBS.product, 1, true, table], ["Full", full, fullShardCount(root), 3, 1, false, table],
    ["macOS", macos, LEGS.macos, JOBS.macos, JOBS.macos, false, { ...table, ...macosTable }, macosTable],
  ]) {
    const plan = planShards(entries, { count, jobs, browserJobs, separateBrowser, aloneOf: (entry) => entry.alone === true }, weights, (entry) => entry.file, (entry) => entry.browser);
    console.log(`${name}: ${entries.length} files, ${entries.filter((entry) => timed[entry.file]).length} timed; ${describeShards(plan.loads)}`);
  }
}

const ghOutput = async (...parts) => (await execFileAsync("gh", parts, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })).stdout;

export async function refreshWeights(root, args, gh = ghOutput) {
  const write = args.includes("--write"), runIds = args.filter((arg) => /^\d+$/.test(arg));
  if (!runIds.length || args.some((arg) => !runIds.includes(arg) && arg !== "--write")) {
    console.error("usage: ci-shard-weights.mjs <run-id...> [--write]");
    return 2;
  }
  const targets = [];
  for (const runId of runIds) {
    const jobs = JSON.parse(await gh("run", "view", runId, "--json", "jobs")).jobs
      .filter((job) => /^(Security invariants|Product subset|Full suite) \(/.test(job.name) && job.conclusion === "success");
    for (const job of jobs) targets.push({ runId, job });
  }
  // A macOS job runs cases Linux skips, so its timings go only to the macOS table and never into the Linux median.
  const macos = (job) => /\(macOS /.test(job.name);
  const samples = { linux: new Map(), macos: new Map() };
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const { runId, job } = targets[cursor++];
      const timings = stableTimings(await gh("run", "view", runId, "--log", "--job", String(job.databaseId)));
      const into = samples[macos(job) ? "macos" : "linux"];
      for (const [file, seconds] of Object.entries(timings)) into.set(file, [...(into.get(file) ?? []), seconds]);
      const step = job.steps?.find((step) => ["Run this shard", "Security invariants", "Security invariants (macOS)", "Run the product subset"].includes(step.name));
      const seconds = step?.startedAt && step?.completedAt ? (Date.parse(step.completedAt) - Date.parse(step.startedAt)) / 1000 : null;
      console.log(`${job.name}: ${Object.keys(timings).length} stable files; actual test step ${seconds ?? "unknown"} s`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, targets.length)) }, worker));
  if (!samples.linux.size && !samples.macos.size) throw new Error(`run(s) ${runIds.join(", ")} have no stable timed files in successful CI or Full suite jobs`);
  const median = (map) => Object.fromEntries([...map].map(([file, values]) => [file, values.sort((a, b) => a - b)[Math.floor(values.length / 2)]]));
  const exists = (file) => existsSync(path.join(root, file));
  const tables = {};
  for (const [kind, file] of [["linux", WEIGHTS_FILE], ["macos", MACOS_WEIGHTS_FILE]]) {
    const seen = median(samples[kind]);
    tables[kind] = { file, sorted: mergeWeights(readTable(root, file), seen, exists) };
    console.log(`${kind}: ${samples[kind].size} files timed by run(s) ${runIds.join(", ")}, ${Object.keys(tables[kind].sorted).length} in ${file}`);
    console.log(`  slowest stable files: ${Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, seconds]) => `${name} ${seconds}s`).join(", ")}`);
  }
  reportPlans(root, tables.linux.sorted, tables.macos.sorted);
  if (write) for (const kind of ["linux", "macos"]) {
    if (!samples[kind].size) continue;
    writeFileSync(path.join(root, tables[kind].file), `${JSON.stringify(tables[kind].sorted, null, 1)}\n`);
    console.log(`wrote ${tables[kind].file}`);
  }
  return 0;
}

if (isMainScript(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  refreshWeights(root, process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => { console.error(`ci-shard-weights: ${error.message}`); process.exitCode = 1; });
}
