// After pnpm build: node scripts/bench-plugin-count.mjs [--rounds 5] [--profile]
// Cold Host with personal space open, then one project. Each sample runs in its own process and Home.
// --profile samples CPU and heap for one pair by default and prints the directory holding both profiles.
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { prepareIsolatedTestEnv, testEnvironment } from "./ci-linux-probe/run.mjs";

const { values } = parseArgs({ options: { rounds: { type: "string" }, profile: { type: "boolean" } } });
const rounds = Number(values.rounds ?? (values.profile ? 1 : 5));
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error("Expected positive integer --rounds");
const ids = JSON.parse(readFileSync(new URL("../apps/local-host/dist/preinstalled-plugins/preinstalled.json", import.meta.url), "utf8")).plugins
  .filter(entry => entry.manifest.runtime?.scope === "home").map(entry => entry.manifest.plugin_uuid);

async function child(env, input) {
  const worker = fork(import.meta.filename, process.argv.slice(2), { env, execArgv: ["--expose-gc"] });
  let result;
  worker.on("message", value => { result = value; });
  worker.send(input);
  const [code] = await once(worker, "exit");
  if (code || !result) throw Error("Benchmark child failed");
  return result;
}

function median(rows, key) {
  const sorted = rows.map(row => row[key]).sort((a, b) => a - b);
  return (sorted[Math.floor((rounds - 1) / 2)] + sorted[Math.floor(rounds / 2)]) / 2;
}

async function bench() {
  const profiles = values.profile && mkdtempSync(join(tmpdir(), "plugin-count-"));
  if (profiles) console.log("Profiles", profiles);
  const rows = [];
  for (let i = 0; i < rounds; i++) {
    const isolated = await prepareIsolatedTestEnv(testEnvironment());
    try {
      const partitions = await child(isolated.env, {});
      const row = await child(isolated.env, { ...partitions, profile: profiles && join(profiles, `${i}.json`) });
      console.log(JSON.stringify(row));
      if (!ids.length || row.personal !== ids.length || row.project !== ids.length || row.loaded) throw Error("Expected every personal-scope plugin running without loading code");
      rows.push(row);
    } finally { await isolated.cleanup(); }
  }
  console.table(Object.fromEntries(Object.keys(rows[0]).map(key => [key, median(rows, key)])));
}

function sample() {
  global.gc();
  global.gc();
  const { rss, heapUsed } = process.memoryUsage();
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).trim().split("\n")
    .map(line => line.trim().split(/\s+/, 4)).filter(row => !/(^|\/)ps$/.test(row[3]));
  const family = new Set([String(process.pid)]);
  for (const pid of family) for (const [id, parent] of rows) if (parent === pid) family.add(id);
  return { treeMiB: rows.reduce((sum, [id, , kb]) => sum + (family.has(id) ? Number(kb) / 1024 : 0), 0),
    hostMiB: rss / 2 ** 20, heapMiB: heapUsed / 2 ** 20 };
}

async function startProfile(file) {
  const { Session } = await import("node:inspector/promises");
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.start");
  await session.post("HeapProfiler.startSampling", { samplingInterval: 2048 });
  return async () => {
    const { profile: cpu } = await session.post("Profiler.stop");
    const { profile: heap } = await session.post("HeapProfiler.stopSampling");
    session.disconnect();
    writeFileSync(file, JSON.stringify({ cpu, heap }));
  };
}

async function run({ project, personal, profile }) {
  const app = performance.now();
  const { MolisWorkLocalHost } =
    await import("@molis-ai/molis-work-app-local-host");
  const { existingPartitionPluginHost, ExtensionHost, molisWorkHostProjectReference, homeIntegrationRegistry } =
    await import("@molis-ai/molis-work-app-local-host/testing");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const homeDirectory = process.env.MOLIS_WORK_HOME;
  if (!project) {
    await new MolisWorkLocalHost({ homeDirectory, completeText: null }).close();
    return withMolisWorkProjectCatalog({ homeDirectory }, async catalog => ({
      personal: await catalog.ensurePersonalSpace(),
      project: await catalog.createProject({ display_name: "Bench", actor_id: "test-user" }),
    }));
  }
  const load = ExtensionHost.prototype.load;
  let loaded = 0;
  ExtensionHost.prototype.load = function (...args) {
    if (ids.includes(args[2].plugin_uuid)) loaded++;
    return load.apply(this, args);
  };
  const host = new MolisWorkLocalHost({ homeDirectory, completeText: null });
  try {
    host.configurePersonalPlanning(homeDirectory, withMolisWorkProjectCatalog);
    const open = ({ project_id, database_path }) => host.inspectActions({
      actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id,
    }, molisWorkHostProjectReference({ databasePath: database_path, projectId: project_id }));
    await open(personal);
    await homeIntegrationRegistry(homeDirectory);
    const startMs = performance.now() - app;
    const before = sample(), stop = profile && await startProfile(profile);
    const start = performance.now();
    await open(project);
    const ms = performance.now() - start;
    await new Promise(resolve => setImmediate(resolve));
    const after = sample();
    if (stop) await stop();
    const { assembly } = existingPartitionPluginHost(homeDirectory);
    const running = partition => ids.filter(id => assembly.started(id, partition.project_id)?.platform.supervisor.state(id)?.status === "running").length;
    return { personal: running(personal), project: running(project), loaded, startMs, ms, startHeapMiB: before.heapMiB,
      ...after, treeGrowthMiB: after.treeMiB - before.treeMiB, hostGrowthMiB: after.hostMiB - before.hostMiB, heapGrowthMiB: after.heapMiB - before.heapMiB };
  } finally { await host.close(); }
}

if (process.send) {
  const [input] = await once(process, "message");
  process.send(await run(input), () => process.exit(0));
} else await bench();
