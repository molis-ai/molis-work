// After pnpm build: node scripts/bench-plugin-count.mjs [--count 45] [--rounds 5] [--profile]
// Both projects have the same packages installed. Only the number enabled changes.
// --profile samples CPU and heap for one pair by default and prints the directory holding both profiles.
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { prepareIsolatedTestEnv, testEnvironment } from "./ci-linux-probe/run.mjs";

const { values } = parseArgs({ options: { count: { type: "string", default: "45" }, rounds: { type: "string" }, profile: { type: "boolean" } } });
const count = Number(values.count), rounds = Number(values.rounds ?? (values.profile ? 1 : 5));
if (![count, rounds].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Expected positive integer --count and --rounds");
const ids = Array.from({ length: count }, (_, i) => "774ad666-8175-429b-aaa4-" + String(i).padStart(12, "0"));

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
    for (const enabled of i % 2 ? [count, 0] : [0, count]) {
      const isolated = await prepareIsolatedTestEnv(testEnvironment());
      try {
        const project = await child(isolated.env, { enabled });
        const row = await child(isolated.env, { enabled, project, profile: profiles && join(profiles, `${i}-${enabled}.json`) });
        console.log(JSON.stringify(row));
        if (row.running !== enabled || row.loaded !== 0) throw Error("Expected all enabled instances running and no fixture code loaded");
        rows.push(row);
      } finally { await isolated.cleanup(); }
    }
  }
  const summary = {};
  for (const key of ["ms", "treeMiB", "hostMiB", "heapMiB", "treeGrowthMiB", "heapGrowthMiB"]) {
    const [off, on] = [0, count].map(n => median(rows.filter(row => row.enabled === n), key));
    summary[key] = { off, on, added: on - off };
  }
  console.table(summary);
}

function fixture(plugin_uuid, i) {
  const capability_id = "bench" + i + ".read", service_id = "probe-" + i;
  const manifest = {
    plugin_uuid, name: "Probe " + i, publisher: { publisher_id: "Example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    actions: [{ capability_id, operation: "query", action: { title: "Read", description: "Fixture", scope: "project", audiences: ["user"],
      permissions: [], subject_kinds: [], kind: "query", effect: "read", input_schema: { type: "object", properties: {} }, output_schema: { type: "string" } } }],
    connection_services: [{ service_id, title: "Example " + i, group_id: "work", summary: "Example", auth_kind: "token",
      auth: { methods: [{ kind: "token", label: "Token" }] }, capabilities: [{ label: "Feed", fulfillment: "live" }], origins: ["https://api.example-feed.com"] }],
    integrations: [{ integration_id: service_id, kind: "source", service_id }],
  };
  const code = `export default { start() { return {
    actions: [{ capability_id: "${capability_id}", handle() { return "read"; } }],
    sources: { "${service_id}": () => ({
      connector_driver: { driver_id: "${service_id}", async health() { return { ok:true, status:"connected", message:"ok" }; },
        async poll() { return { ok:true, mode:"live", events:[] }; } },
      signal_adapter: { adapter: { plugin_id: "${plugin_uuid}" }, toSignalDraft() { return null; } }
    }) }
  }; } };`;
  const files = Object.entries({ "index.mjs": code, "manifest.json": JSON.stringify(manifest) })
    .map(([path, text]) => ({ path, content_base64: Buffer.from(text).toString("base64") }));
  return { manifest, files };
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

async function run({ enabled, project, profile }) {
  const { MolisWorkLocalHost, PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions, existingPartitionPluginHost,
    ExtensionHost, molisWorkHostProjectReference } = await import("@molis-ai/molis-work-app-local-host");
  const { withMolisWorkProjectCatalog } = await import("@molis-ai/molis-work-app-desktop");
  const homeDirectory = process.env.MOLIS_WORK_HOME;
  if (!project) {
    const { LOCAL_PERSON_ACTOR_ID } = await import("@molis-ai/molis-work-contracts/platform/actions");
    const host = new MolisWorkLocalHost({ homeDirectory, completeText: null });
    try {
      const withCatalog = host.configurePersonalPlanning(homeDirectory, withMolisWorkProjectCatalog);
      // Install in a separate project so the measured project starts with only the selected memberships.
      const setup = await withCatalog({ homeDirectory }, catalog => catalog.createProject({ display_name: "Setup", actor_id: LOCAL_PERSON_ACTOR_ID }));
      const client = host.actionClient(molisWorkHostProjectReference({ databasePath: setup.database_path, projectId: setup.project_id }));
      const caller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
        project_id: setup.project_id, permissions: PLUGIN_INSTALL_PERMISSIONS,
        user_action: { source: "management", conversation_ref: "bench:install", message_ref: "bench:confirm" } };
      for (const [i, id] of ids.entries()) {
        const { preview_id } = await client.invoke(caller, pluginInstallActions.preview, { bundle: { payload: fixture(id, i) } });
        await client.invoke(caller, pluginInstallActions.confirm, { preview_id, consent: true });
      }
      return await withCatalog({ homeDirectory }, async catalog => {
        const created = await catalog.createProject({ display_name: "Bench", actor_id: LOCAL_PERSON_ACTOR_ID });
        for (const plugin_id of ids.slice(0, enabled)) catalog.setProjectPlugin(created.project_id, LOCAL_PERSON_ACTOR_ID, {
          plugin_id, enabled: true, expected_revision: catalog.projectPluginMembershipWithRevision(created.project_id).revision,
        });
        return created;
      });
    } finally { await host.close(); }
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
    const { project_id } = project;
    const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project_id });
    const caller = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], project_id };
    const before = sample(), stop = profile && await startProfile(profile);
    const start = performance.now();
    const actions = await host.inspectActions(caller, ref);
    const ms = performance.now() - start;
    await new Promise(resolve => setImmediate(resolve));
    const after = sample();
    if (stop) await stop();
    const { assembly } = existingPartitionPluginHost(homeDirectory);
    const running = ids.filter(id => assembly.started(id, project_id)?.platform.supervisor.state(id)?.status === "running").length;
    const registered = actions.filter(row => ids.includes(row.provider.provider_id)).length;
    return { enabled, running, registered, loaded, ms, ...after, treeGrowthMiB: after.treeMiB - before.treeMiB, heapGrowthMiB: after.heapMiB - before.heapMiB };
  } finally { await host.close(); }
}

if (process.send) {
  const [input] = await once(process, "message");
  process.send(await run(input), () => process.exit(0));
} else await bench();
