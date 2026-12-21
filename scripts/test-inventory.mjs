// Print the current test collections without executing a test. Multiple memberships are intentional.
import { rustTestSource } from "./rust-test-source.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverPackages, listFiles } from "./affected-tests/repository.mjs";
import { readmeTests } from "./affected-tests/select.mjs";
import { isMacOnlyTest, selectTests } from "./ci-linux-probe/select.mjs";
import { parseList } from "./ci-product-subset/plan.mjs";
import { securityList } from "./ci-test-selection.mjs";
import { isGateMetaTest, isLiveModelTest, isLiveOptInTest, isVisualAuditTest } from "./run-tests/strata.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = file => readFileSync(path.join(root, file), "utf8");
const files = listFiles(root).sort();
const roots = selectTests(root);
const rootNames = roots.map(entry => entry.file);
const pkg = read("package.json");
const security = new Set(securityList(pkg, rootNames));
const product = new Set(parseList(read("tests/ci-product-subset.txt")).entries.map(entry => entry.file));
const scripts = JSON.parse(pkg).scripts;
const serverGlobs = scripts["test:server"].split(/\s+/).filter(token => token.startsWith("server/tests/"));
const contractGlobs = scripts["test:contracts"].split(/\s+/).filter(token => token.startsWith("tests/"));
const rows = [];
for (const { file, marks } of roots) {
  const suites = [];
  if (security.has(file)) suites.push("security");
  if (product.has(file)) suites.push("product");
  if (contractGlobs.some(glob => path.matchesGlob(file, glob))) suites.push("contracts");
  if (isGateMetaTest(file)) suites.push("gate");
  if (isVisualAuditTest(file)) suites.push("visual");
  const live = isLiveOptInTest(file) || isLiveModelTest(file);
  if (live) suites.push("live");
  const platform = live ? "Live (opt-in)" : isMacOnlyTest(root, file) ? "macOS" : "Linux Full";
  rows.push([file, platform, suites.join(","), marks.join(",")]);
}

const authCommands = new Set([...read(".github/workflows/ci.yml").matchAll(/^\s*node (scripts\/[^\s]+\.test\.mjs)\s*$/gm)].map(match => match[1]));
// Direct, single-file node commands in these jobs run outside the root test shards.
const directTests = source => new Set([...source.matchAll(/^[ \t]*(?:run:\s*)?(?:\w+=\S+\s+)*node(?:\s+--[\w-]+)*\s+--test\s+(\S+\.test\.[cm]js)\s*$/gm)].map(match => match[1]));
const full = read(".github/workflows/full-suite.yml"), fullTests = directTests(full);
const roadmap = read(".github/workflows/roadmap-board-sync.yml"), roadmapTests = directTests(roadmap);
const roadmapPython = [...roadmap.matchAll(/^\s*python3\s+(?:-B\s+)?-m unittest discover -s (\S+) -p ['"]([^'"]+)['"]\s*$/gm)]
  .map(([, directory, pattern]) => path.posix.join(directory, pattern));
const workerScripts = JSON.parse(read("examples/personal-sync-tools/package.json")).scripts;
const workerGlobs = workerScripts.test.split(/\s+/).filter(token => token.startsWith("../../apps/")).map(token => token.slice(6));
const desktopGlobs = (workerScripts["test:desktop-im"] ?? "").split(/\s+/)
  .filter(token => token.endsWith(".test.mjs")).map(token => path.posix.join("examples/personal-sync-tools", token));
const rootSet = new Set(rootNames);
for (const file of files) {
  if (rootSet.has(file)) continue;
  if (rustTestSource(file, read) !== null) {
    rows.push([file, "Rust", "native-checks", ""]);
    continue;
  }
  if (workerGlobs.some(glob => path.matchesGlob(file, glob))) rows.push([file, "Worker WASM + D1/R2 (Miniflare)", "Full,personal-sync-tools", ""]);
  else if (serverGlobs.some(glob => path.matchesGlob(file, glob))) {
    if (fullTests.has(file)) rows.push([file, "Server WASM + D1/R2 doubles (SQLite/Map)", "Full,pnpm test:server", ""]);
    else rows.push([file, "Server (manual)", "pnpm test:server", ""]);
  } else if (desktopGlobs.some(glob => path.matchesGlob(file, glob))) {
    const suites = ["personal-sync-tools:test:desktop-im"];
    if (/^\s*run:\s*npm run test:desktop-im\s*$/m.test(full)) suites.unshift("Full");
    rows.push([file, "Worker WASM + browser", suites.join(","), "browser"]);
  } else if (roadmapTests.has(file)) rows.push([file, "Node + rendered roadmap", "roadmap-board-sync", ""]);
  else if (roadmapPython.some(glob => path.matchesGlob(file, glob))) rows.push([file, "Python unittest", "roadmap-board-sync", ""]);
  else if (file === "tests/npm-distribution-smoke.mjs") rows.push([file, "npm install", "release smoke", ""]);
  else if (file === "tests/fixtures/visual-capture.mts")
    rows.push([file, "screenshot", "visual", "browser"]);
  else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) {
    let entry = "unmapped";
    if (file.startsWith("specs/archive/")) entry = "archived";
    else if (file.startsWith("packages/test-kit/tests/")) entry = "boundary:test";
    else if (authCommands.has(file)) entry = "account-login";
    else if (/^scripts\/account-[^/]+\.test\.mjs$/.test(file)) entry = "Auth integration (manual)";
    rows.push([file, entry, "", ""]);
  }
}

if (process.argv.length > 2) throw new Error("usage: node scripts/test-inventory.mjs");
// The same README declarations used by affected-tests identify the packages that request this test.
const requestedBy = new Map();
for (const pkg of discoverPackages(root, files)) {
  const { mustRun, ui, extras } = readmeTests(root, pkg);
  for (const file of new Set([...mustRun, ...ui, ...extras.flatMap(extra => extra.tests)])) {
    if (!requestedBy.has(file)) requestedBy.set(file, []);
    requestedBy.get(file).push(pkg.dir);
  }
}
console.log("file\texecution\tcollections\tprobe_hints\tpackage_readmes");
for (const row of rows) console.log([...row, (requestedBy.get(row[0]) ?? []).sort().join(",")].join("\t"));
