import { execFileSync, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireLight, acquireSlot } from "./machine-slot.mjs";
import { createTestReader } from "./ci-linux-probe/select.mjs";
import { prepareIsolatedTestEnv, testArguments } from "./ci-linux-probe/run.mjs";

// node scripts/run-tests.mjs [options] [files…]       without files: every test file, the `.mjs` boundary checks included
//   --jobs <n>              files at once (default: MOLIS_WORK_TEST_JOBS, else 1 locally or half the cores up to 6 in CI)
//   --browser-jobs <n>      of those, browser files at once (default: MOLIS_WORK_TEST_BROWSER_JOBS, else 2)
//   --timeout-seconds <n>   ceiling per file in coordinator mode (default 1200; passing it on a single file enables coordinator mode)
//   --verbose               print every file's output, not only the failing ones'
//   --retries <n>           run a failed file again in its slot, up to n more times (default 0; passing >0 on a single file enables coordinator mode);
//                           one that then passes is listed as flaky and does not fail the run (the CI full suite uses 1)
//   --bail                  stop at the first file that fails (after its retries, run at once): nothing more starts and the files
//                           still running are stopped; the CI full suite uses it, so a red shard ends early
//   --shard <k>/<n>         the k-th of n parts of the list, dealt by how long the files take (tests/ci-shard-weights.json, see
//                           scripts/run-tests/shard.mjs; CI spreads one list over n jobs: the same list in each job gives each
//                           file to exactly one of them)
//   --skip-macos-only       exclude files explicitly requiring macOS; platform guards select cases inside mixed files.
//   --with-macos-cases      add every tests/ file with a test only macOS runs to the files given (or run only those when none are
//                           given): one declaring `// @requires-platform darwin`, or one whose cases include some skipped unless on
//                           darwin (hasMacOnlyCases in scripts/ci-linux-probe/select.mjs, which the security-invariants gate reads
//                           the same way), so the macOS job runs them without a hand-kept list.
//   --fail-on-all-skipped   treat a file whose every test case skipped (0/N executed) as a failure instead of a pass
//   --exclude-gate-meta     leave out CI/gate/health/runner self-tests (scripts/run-tests/strata.mjs) before --shard picks.
//   --exclude-visual-audit  leave out the full-screen VUX crawl tests (scripts/run-tests/strata.mjs) before --shard picks.
//   --exclude-live-model    leave out the live-model evaluations, whose every case needs a model key (scripts/run-tests/strata.mjs).
//   --allow-long            run locally even when the files are expected to take more than 30 minutes (refused otherwise, before
//                           queuing: a run that long holds a machine slot while every other checkout waits)
// Any other `--` option is handed to `node --test` (e.g. `--test-name-pattern=…`).
// One file: one `node --test` process, as before. Several files: each file runs alone in its own process with its own
// MOLIS_WORK_HOME and secret store (this script again, with that one file), several at once (scripts/run-tests/pool.mjs).
// Each file also gets its own TMPDIR, removed when it ends, whatever its result; a test that writes something to look at afterwards
// writes it to MOLIS_WORK_TEST_OUTPUT (default: the temporary directory of whoever runs this).
// Heavy local batches (4+ files, any browser test, sharded runs, or `--gate-rules`) share the global machine slot
// with builds and health checks. Under Decision 85 (T0 fast loop), 1..3 explicit non-browser unit test files without `--shard` or
// `--gate-rules` skip that queue so inner-loop tests finish in seconds, a few at a time per checkout (machine-slot.mjs acquireLight).
// --gate-rules <JSON> runs the selected CI self-tests. An empty string requests the complete gate suite.
const USAGE = "usage: run-tests.mjs [--jobs <n>] [--browser-jobs <n>] [--timeout-seconds <n>] [--verbose] [--retries <n>] [--bail] [--fail-on-all-skipped] [--shard <k>/<n>] [--skip-macos-only] [--with-macos-cases] [--gate-rules <JSON>] [--exclude-gate-meta] [--exclude-visual-audit] [--exclude-live-model] [--allow-long] [node --test options] [files…]";
const die = (message) => { console.error(`run-tests: ${message}\n${USAGE}`); process.exit(2); };
const whole = (name, value, least) => {
  const number = Number(value);
  if (value === undefined || String(value).trim() === "" || !Number.isInteger(number) || number < least) die(`${name} needs a whole number of at least ${least}, not "${value}"`);
  return number;
};

const options = {
  jobs: undefined,
  browserJobs: undefined,
  timeoutSeconds: 1200,
  hasExplicitTimeout: false,
  verbose: false,
  retries: 0,
  bail: false,
  failOnAllSkipped: false,
  shard: undefined,
  skipMacosOnly: false,
  withMacosCases: false,
  excludeGateMeta: false,
  gateRules: undefined,
  excludeVisualAudit: false,
  excludeLiveModel: false,
  allowLong: false,
};
const targets = [], testArgs = [];
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  const [name, inline] = args[index].split(/=(.*)/s);
  const value = () => inline ?? args[++index];
  if (name === "--jobs") options.jobs = whole(name, value(), 1);
  else if (name === "--browser-jobs") options.browserJobs = whole(name, value(), 1);
  else if (name === "--timeout-seconds") {
    options.timeoutSeconds = whole(name, value(), 1);
    options.hasExplicitTimeout = true;
  }
  else if (name === "--verbose") options.verbose = true;
  else if (name === "--retries") options.retries = whole(name, value(), 0);
  else if (name === "--skip-macos-only") options.skipMacosOnly = true;
  else if (name === "--with-macos-cases") options.withMacosCases = true;
  else if (name === "--exclude-gate-meta") options.excludeGateMeta = true;
  else if (name === "--gate-rules") options.gateRules = value() ?? die("--gate-rules needs a selection");
  else if (name === "--exclude-visual-audit") options.excludeVisualAudit = true;
  else if (name === "--exclude-live-model") options.excludeLiveModel = true;
  else if (name === "--bail") options.bail = true;
  else if (name === "--fail-on-all-skipped") options.failOnAllSkipped = true;
  else if (name === "--allow-long") options.allowLong = true;
  else if (name === "--shard") {
    const shard = /^(\d+)\/(\d+)$/.exec(value() ?? "");
    if (!shard || Number(shard[1]) < 1 || Number(shard[1]) > Number(shard[2])) die(`--shard needs <k>/<n> with 1 <= k <= n, not "${args[index]}"`);
    options.shard = { index: Number(shard[1]) - 1, count: Number(shard[2]) };
  }
  else if (name.startsWith("--")) testArgs.push(args[index]);
  else targets.push(args[index]);
}
if (options.gateRules !== undefined && targets.length) die("--gate-rules takes its files from the gate suite");
if (options.withMacosCases && (options.skipMacosOnly || options.gateRules !== undefined)) die("--with-macos-cases takes neither --skip-macos-only nor --gate-rules");
if (options.withMacosCases) {
  const { hasMacOnlyCases } = await import("./ci-linux-probe/select.mjs");
  const given = new Set(targets.map(file => resolve(file)));
  const declared = [];
  for (const file of (await readdir("tests")).filter(name => /\.test\.(ts|mjs)$/.test(name)).sort().map(name => `tests/${name}`)) {
    if (!given.has(resolve(file)) && hasMacOnlyCases(await readFile(file, "utf8"))) declared.push(file);
  }
  console.log(`run-tests: added ${declared.length} files with macOS-only tests to ${targets.length} given`);
  targets.push(...declared);
  if (!targets.length) {
    console.log("run-tests: 0 of 0 files passed (no applicable files)");
    process.exit(0);
  }
}
const label = targets.length ? targets.join(", ").slice(0, 90) : (options.gateRules === undefined ? "all tests" : "gate self-tests");
const fromEnvironment = (name, fallback) => process.env[name] === undefined ? fallback : whole(name, process.env[name], 1);
const defaultJobs = process.env.CI === "true" ? Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2))) : 1;
const jobs = options.jobs ?? fromEnvironment("MOLIS_WORK_TEST_JOBS", defaultJobs);
const browserJobs = Math.min(jobs, options.browserJobs ?? fromEnvironment("MOLIS_WORK_TEST_BROWSER_JOBS", 2));
const root = fileURLToPath(new URL("..", import.meta.url));
const reader = createTestReader(root);
const testPath = file => relative(root, resolve(file)).split("\\").join("/");
const isBrowser = file => reader.classify(testPath(file)).marks.includes("browser");
// A local run that would hold a machine slot for more than LONG_RUN_MINUTES keeps every other checkout waiting that long (one
// run of 892 files held a slot for over two hours): refuse it before queuing unless --allow-long says it is meant. The estimate
// uses the durations this checkout recorded, else the CI shard weights, else a guess. CI, shards, gate self-tests and 1..3 files
// are exempt.
const LONG_RUN_MINUTES = 30;
if (process.env.CI !== "true" && !options.allowLong && !options.shard && options.gateRules === undefined && (targets.length === 0 || targets.length > 3)) {
  const { durationsFile, plan, readDurations } = await import("./run-tests/pool.mjs");
  const { readWeights } = await import("./run-tests/shard.mjs");
  const planned = targets.length ? targets : (await readdir("tests")).filter(name => /\.test\.(ts|mjs)$/.test(name)).map(name => `tests/${name}`);
  const entries = planned.map(file => ({ file: testPath(file), browser: isBrowser(file) }));
  const minutes = Math.round(plan(entries, readDurations(durationsFile(root)), readWeights(root)).reduce((sum, entry) => sum + entry.expected, 0) / jobs / 60);
  if (minutes > LONG_RUN_MINUTES) {
    console.error(`run-tests: ${planned.length} files would take about ${minutes} min at ${jobs} at a time, holding a machine slot that long while other checkouts wait (more than ${LONG_RUN_MINUTES} min is refused locally). Run the tests your change needs (node scripts/affected-tests.mjs --run), leave the full suite to CI (docs/system/PARALLEL-DEVELOPMENT.md section 7), or pass --allow-long if this run is really meant.`);
    process.exit(2);
  }
}
// Decision 85 (T0 fast loop): 1..3 explicit non-browser unit test files without sharding skip the heavy queue, so inner-loop
// test runs finish in seconds without queueing behind builds or suites in other worktrees. acquireLight lets only a few such runs
// go at once per checkout and per machine; a further one (a loop starting single files in parallel) queues like a heavy batch.
const isLightweightT0 = targets.length > 0 && targets.length <= 3 && !options.shard && options.gateRules === undefined
  && targets.every(file => !isBrowser(file));
if (isLightweightT0) await acquireLight("test", { label });
else await acquireSlot("test", { label });
if (!targets.length) {
  const files = (await readdir("tests")).filter(name => /\.test\.(ts|mjs)$/.test(name)).sort().map(name => `tests/${name}`);
  if (!files.length) die("no test files found in tests/");
  if (options.gateRules === undefined) targets.push(...files);
  else {
    const { gateRuleFiles } = await import("./run-tests/strata.mjs");
    targets.push(...gateRuleFiles(files, options.gateRules));
  }
}
if (options.skipMacosOnly) {
  const { isMacOnlyTest } = await import("./ci-linux-probe/select.mjs");
  const kept = targets.filter(file => !isMacOnlyTest(root, resolve(file)));
  console.log(`run-tests: left out ${targets.length - kept.length} macOS-only files of ${targets.length}`);
  targets.splice(0, targets.length, ...kept);
}
if (options.excludeGateMeta || options.excludeVisualAudit || options.excludeLiveModel) {
  const { isGateMetaTest, isLiveModelTest, isVisualAuditTest } = await import("./run-tests/strata.mjs");
  const repoPath = (file) => relative(root, resolve(file));
  if (options.excludeGateMeta) {
    const kept = targets.filter((file) => !isGateMetaTest(repoPath(file)));
    console.log(`run-tests: left out ${targets.length - kept.length} gate-meta files of ${targets.length}`);
    targets.splice(0, targets.length, ...kept);
  }
  if (options.excludeVisualAudit) {
    const kept = targets.filter((file) => !isVisualAuditTest(repoPath(file)));
    console.log(`run-tests: left out ${targets.length - kept.length} visual-audit files of ${targets.length}`);
    targets.splice(0, targets.length, ...kept);
  }
  if (options.excludeLiveModel) {
    const kept = targets.filter((file) => !isLiveModelTest(repoPath(file)));
    console.log(`run-tests: left out ${targets.length - kept.length} live-model files of ${targets.length}`);
    targets.splice(0, targets.length, ...kept);
  }
}
// Empty filters must never reach a bare node --test. Empty shards already exit in the planner.
if (!targets.length && !options.shard) {
  if (options.failOnAllSkipped) die("no applicable files after filtering. Run macOS-only files on macOS.");
  console.log("run-tests: 0 of 0 files passed (no applicable files)");
  process.exit(0);
}
if (options.shard) {
  const { index, count } = options.shard;
  const { planShards, readWeights, describeShards } = await import("./run-tests/shard.mjs");
  const plan = planShards(targets, { count, jobs, browserJobs }, readWeights(root), testPath, isBrowser);
  console.log(`run-tests: ${describeShards(plan.loads)}`);
  const mine = plan.executionOrder[index];
  if (!mine.length) { console.log(`run-tests: shard ${index + 1}/${count} of ${targets.length} files has no file`); process.exit(0); }
  targets.splice(0, targets.length, ...mine);
}

// CIP-17: the Linux Full runner has a host Rust compiler, but the native gate also compiles scratch crates for WASM.
// Use the selected files after filtering and sharding, including an explicitly requested file on a manual dispatch.
const nativeToolchain = process.env.MOLIS_WORK_FULL_NATIVE_TOOLCHAIN;
if (nativeToolchain && targets.some(file => relative(root, resolve(file)) === "tests/native-checks.test.mjs")) {
  console.log(`run-tests: preparing Rust ${nativeToolchain} for native-checks.test.mjs`);
  execFileSync("rustup", ["toolchain", "install", nativeToolchain, "--profile", "minimal", "--component", "clippy", "--component", "rustfmt", "--target", "wasm32-unknown-unknown"], { stdio: "inherit" });
  process.env.RUSTUP_TOOLCHAIN = nativeToolchain;
}

// A one-file shard, or a single file with an explicit timeout, retries, or --fail-on-all-skipped, still needs the coordinator's summary and verdict.
if (targets.length > 1 || options.shard || options.retries > 0 || options.hasExplicitTimeout || options.failOnAllSkipped) {
  const { runParallel } = await import("./run-tests/pool.mjs");
  process.exitCode = await runParallel(root, targets, { jobs, browserJobs, timeoutSeconds: options.timeoutSeconds, testArgs, verbose: options.verbose, retries: options.retries, bail: options.bail, inOrder: Boolean(options.shard), failOnAllSkipped: options.failOnAllSkipped });
} else {
  // Test processes, including spawned web servers, inherit an isolated credential
  // home. Production's Keychain selection and existing ciphertext stay untouched.
  const isolated = await prepareIsolatedTestEnv(process.env);
  try {
    const child = spawn(process.execPath, [...testArguments(testArgs), ...targets], {
      stdio: "inherit",
      env: isolated.env,
    });
    const interrupt = () => child.kill("SIGINT");
    const terminate = () => child.kill("SIGTERM");
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", terminate);
    try {
      process.exitCode = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : 143)));
      });
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
    }
  } finally {
    await isolated.cleanup().catch((error) => console.error(`run-tests: ${isolated.temporary} could not be removed: ${error.message}`));
  }
}
