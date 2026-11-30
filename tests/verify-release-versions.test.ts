import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath } from "node:url";

// docs/releases/POLICY.md: one product version, written in the root package.json and carried by a fixed set of files.
// The script is run against this repository (it must pass), and each rule is mutation-verified on a small scratch
// tree: one violation makes it fail and name the place, the unmutated tree passes.
const script = fileURLToPath(new URL("../scripts/verify-release-versions.mjs", import.meta.url));
const repository = fileURLToPath(new URL("..", import.meta.url));
const scratch: string[] = [];
let root = "";

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [script, "--root", root, ...args], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
};
const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
const edit = (file: string, from: string, to: string) => {
  const text = readFileSync(path.join(root, file), "utf8");
  assert.ok(text.includes(from), `${file} does not contain ${from}`);
  writeFileSync(path.join(root, file), text.replace(from, to));
};
const rmSyncFile = (file: string) => rmSync(path.join(root, file), { force: true });
const failsWith = (result: { code: number | null; out: string }, ...fragments: string[]) => {
  assert.equal(result.code, 1, result.out);
  for (const fragment of fragments) assert.ok(result.out.includes(fragment), `${fragment}\n--\n${result.out}`);
};

const VERSION = "1.2.3";

// A scratch repository that satisfies every rule; the tests break one thing at a time.
const buildFixture = () => {
  put("package.json", JSON.stringify({ name: "root", version: VERSION }));
  put("pnpm-workspace.yaml", "# comment\npackages:\n  - 'apps/*'\n  - 'server'\n\noverrides:\n  x: 1\n");
  put("apps/alpha/package.json", JSON.stringify({ name: "alpha", version: "0.0.0", private: true }));
  put("server/package.json", JSON.stringify({ name: "server", version: "0.0.0", private: true }));
  put("apps/desktop/src-tauri/tauri.conf.json", JSON.stringify({ productName: "Molis Work", version: VERSION }));
  put("apps/desktop/src-tauri/Cargo.toml", `[package]\nname = "molis-work-desktop"\nversion = "${VERSION}"\n\n[dependencies]\nserde = { version = "1" }\n\n[dependencies.other]\nversion = "7"\n`);
  put("apps/desktop/src-tauri/Cargo.lock", `[[package]]\nname = "other"\nversion = "7.0.0"\n\n[[package]]\nname = "molis-work-desktop"\nversion = "${VERSION}"\ndependencies = [\n "other",\n]\n`);
  put("apps/local-host/src/product-version.ts", `export const PRODUCT_VERSION = "${VERSION}";\n`);
  put(`docs/releases/v${VERSION}.md`, "# notes\n");
  put("docs/releases/CHANGELOG.md", `# Changelog\n\n## [Unreleased]\n\n## [${VERSION}] - 2026-01-01\n\n## [1.2.2] - 2025-12-01\n`);
};

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "molis-release-versions-"));
  scratch.push(root);
  buildFixture();
});
after(() => { for (const directory of scratch) rmSync(directory, { recursive: true, force: true }); });

test("this repository: the version sources agree", () => {
  const result = spawnSync(process.execPath, [script, "--root", repository], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const version = (JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8")) as { version: string }).version;
  assert.equal(result.stdout.split("\n")[0], `Molis Work release version sources agree: ${version}`);
});

test("a consistent scratch tree passes, and the tag may be v<version>", () => {
  const plain = run();
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, new RegExp(`release version sources agree: ${VERSION}`));
  assert.match(plain.out, /2 workspace packages are private 0\.0\.0/);
  assert.equal(run("--tag", `v${VERSION}`).code, 0);
  assert.equal(run(`--tag=v${VERSION}`).code, 0);
  put("apps/local-host/src/product-version.ts", `export const PRODUCT_VERSION = /* a note */ "${VERSION}";\n`);
  assert.equal(run().code, 0, "a comment before the constant's literal is allowed");
});

test("every place that carries the product version must equal it", () => {
  const carriers: Array<[string, string, string]> = [
    ["apps/desktop/src-tauri/tauri.conf.json", `"version":"${VERSION}"`, '"version":"9.9.9"'],
    ["apps/desktop/src-tauri/Cargo.toml", `version = "${VERSION}"`, 'version = "9.9.9"'],
    ["apps/desktop/src-tauri/Cargo.lock", `name = "molis-work-desktop"\nversion = "${VERSION}"`, 'name = "molis-work-desktop"\nversion = "9.9.9"'],
    ["apps/local-host/src/product-version.ts", `PRODUCT_VERSION = "${VERSION}"`, 'PRODUCT_VERSION = "9.9.9"'],
  ];
  for (const [file, from, to] of carriers) {
    buildFixture();
    edit(file, from, to);
    failsWith(run(), `${file}: product version`, `but package.json is ${VERSION}`);
  }
});

// The Host's code announces the product version in several places (Feed's User-Agent and app version, the search runtime's app
// version, the MCP client version, the Codex transport's client version). They all import PRODUCT_VERSION, so the release check
// reads one line; a literal beside it would be a carrier the check does not know. Scoped to the two source trees that announce the
// Host's identity, so another package's own "1.0.0" is not mistaken for the product version.
test("this repository: the Host's code spells the product version only in product-version.ts", () => {
  const version = (JSON.parse(readFileSync(path.join(repository, "package.json"), "utf8")) as { version: string }).version;
  const quoted = new RegExp(`["'\`]${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`);
  const walk = (directory: string): string[] => readdirSync(path.join(repository, directory), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? (entry.name === "node_modules" || entry.name === "dist" ? [] : walk(`${directory}/${entry.name}`))
      : /\.[cm]?[tj]s$/.test(entry.name) ? [`${directory}/${entry.name}`] : []);
  const spelled = ["apps/local-host/src", "horizontal/runtime-host/src"].flatMap(walk)
    .filter(file => file !== "apps/local-host/src/product-version.ts" && quoted.test(readFileSync(path.join(repository, file), "utf8")));
  assert.deepEqual(spelled, [], `these files spell out ${version}; import PRODUCT_VERSION from apps/local-host/src/product-version.ts (or take the version as an option from the Host) so the release check has one line to read`);
});

test("a carrier that cannot be read counts as a mismatch, not as a pass", () => {
  rmSyncFile("apps/desktop/src-tauri/Cargo.toml");
  failsWith(run(), "apps/desktop/src-tauri/Cargo.toml: the file is missing");
  buildFixture();
  put("apps/desktop/src-tauri/tauri.conf.json", "{ not json");
  failsWith(run(), "apps/desktop/src-tauri/tauri.conf.json: not valid JSON");
  buildFixture();
  put("apps/local-host/src/product-version.ts", `export const PRODUCT_VERSION = String(${VERSION.split(".")[0]});\n`);
  failsWith(run(), "apps/local-host/src/product-version.ts: the product version is not found");
  buildFixture();
  put("package.json", JSON.stringify({ name: "root", version: "one" }));
  failsWith(run(), "package.json: version \"one\" is not MAJOR.MINOR.PATCH");
});

test("a tag other than v<package version> fails", () => {
  failsWith(run("--tag", "v9.9.9"), `tag v9.9.9 is not v${VERSION}`);
  failsWith(run("--tag", VERSION), `tag ${VERSION} is not v${VERSION}`);
});

test("workspace packages are private and stay 0.0.0", () => {
  put("apps/alpha/package.json", JSON.stringify({ name: "alpha", version: "1.0.0", private: true }));
  failsWith(run(), "apps/alpha/package.json: workspace packages stay 0.0.0, found 1.0.0");
  put("apps/alpha/package.json", JSON.stringify({ name: "alpha", version: "0.0.0" }));
  failsWith(run(), "apps/alpha/package.json: workspace packages are private");
  put("apps/alpha/package.json", JSON.stringify({ name: "alpha", version: "0.0.0", private: true }));
  put("apps/beta/package.json", JSON.stringify({ name: "beta", version: "0.0.1", private: true }));
  failsWith(run(), "apps/beta/package.json: workspace packages stay 0.0.0");
});

test("a workspace pattern the check cannot expand is refused, not skipped", () => {
  put("pnpm-workspace.yaml", "packages:\n  - 'apps/**'\n  - 'server'\n");
  failsWith(run(), "pnpm-workspace.yaml: pattern apps/** is not supported by this check");
});

test("the current version needs release notes and a CHANGELOG section, [Unreleased] first", () => {
  rmSyncFile(`docs/releases/v${VERSION}.md`);
  failsWith(run(), `docs/releases/v${VERSION}.md: release notes for ${VERSION} are missing`);
  buildFixture();
  put("docs/releases/CHANGELOG.md", "# Changelog\n\n## [Unreleased]\n\n## [1.2.2] - 2025-12-01\n");
  failsWith(run(), `no [${VERSION}] section`);
  buildFixture();
  put("docs/releases/CHANGELOG.md", `# Changelog\n\n## [${VERSION}] - 2026-01-01\n\n## [Unreleased]\n`);
  failsWith(run(), "the first section must be [Unreleased], found [1.2.3]");
  buildFixture();
  rmSyncFile("docs/releases/CHANGELOG.md");
  failsWith(run(), "docs/releases/CHANGELOG.md: the file is missing");
});

test("every finding is listed in one run, not only the first", () => {
  edit("apps/desktop/src-tauri/Cargo.toml", `version = "${VERSION}"`, 'version = "9.9.9"');
  put("apps/alpha/package.json", JSON.stringify({ name: "alpha", version: "2.0.0", private: true }));
  rmSyncFile(`docs/releases/v${VERSION}.md`);
  failsWith(run(), "Cargo.toml: product version 9.9.9", "workspace packages stay 0.0.0", "release notes");
});

test("an unusable command line exits 2, not 0 or 1", () => {
  for (const args of [["--unknown"], ["--tag"], ["--root"], ["--tag", "--root", root]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2, `${args.join(" ")}\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /usage: verify-release-versions\.mjs/);
  }
});
