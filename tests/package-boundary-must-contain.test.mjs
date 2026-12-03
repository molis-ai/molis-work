import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { actionContractCycleProblems } from "../scripts/gates/action-contract-cycle.mjs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkArtifactsOwnership, checkMigratedIntegrationOwnership, checkPrivateWorkContextOwnership, checkRuntimeHostOwnership,
  hasImportFrom, hasInCode, hasInText } from "../scripts/check-package-boundaries.mjs";
import { checkPluginPackageIntegrity } from "../scripts/gates/plugin-package-integrity.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const read = file => readFileSync(path.join(repository, file), "utf8");
const errorsOf = result => Array.isArray(result) ? result : result.errors;

const realReadFileSync = fs.readFileSync;
const repoUtf8Cache = new Map();
function cachedRepoRead(candidate, ...rest) {
  if (rest.length === 1 && rest[0] === "utf8") {
    const key = String(candidate);
    let cached = repoUtf8Cache.get(key);
    if (cached === undefined) {
      cached = realReadFileSync(candidate, "utf8");
      repoUtf8Cache.set(key, cached);
    }
    return cached;
  }
  return realReadFileSync(candidate, ...rest);
}

/** Runs one section's check on the real tree with one file's text replaced (the check is synchronous, so the swap lasts one call). */
function checkWith(check, file, text) {
  const previous = fs.readFileSync, target = path.join(repository, file);
  fs.readFileSync = (candidate, ...rest) => String(candidate) === target ? text : cachedRepoRead(candidate, ...rest);
  try { return errorsOf(check(repository)); } finally { fs.readFileSync = previous; }
}

const quoted = needle => JSON.stringify(needle);
const regexSource = needle => needle.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");
const templated = needle => needle.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");
/** The ways a text stands in for the code that is not there: gone, then written again where no code is. */
const stand = {
  "a line comment": needle => `\n// ${needle}\n`,
  "a block comment": needle => `\n/* ${needle} */\n`,
  "a string": needle => `\nconst standIn = ${quoted(needle)};\n`,
  "a regular expression": needle => `\nconst standIn = /${regexSource(needle)}/;\n`,
  "template text": needle => `\nconst standIn = \`${templated(needle)}\`;\n`,
};
const without = (source, needle) => source.split(needle).join("");

// One row for each way a "must contain" is read: a name or syntax (`code`), a text that is the content (`text`), an import (`import`),
// a pattern (`pattern`). The `needle` is in the file as it stands.
const ROWS = [
  { check: checkArtifactsOwnership, file: "modules/artifacts/src/index.ts", needle: "class ArtifactsModule", kind: "code" },
  { check: checkArtifactsOwnership, file: "modules/artifacts/src/repository.ts", needle: "export const ARTIFACT_TABLES", kind: "code" },
  { check: checkPrivateWorkContextOwnership, file: "modules/private-work-context/src/index.ts", needle: "createRuntimeContextModule", kind: "code" },
  { check: checkRuntimeHostOwnership, file: "horizontal/runtime-host/src/index.ts", needle: "MolisWorkPtyHost", kind: "code" },
  { check: checkArtifactsOwnership, file: "modules/artifacts/src/service.ts", needle: "artifacts.artifact.version_not_increasing", kind: "text" },
  { check: checkArtifactsOwnership, file: "modules/artifacts/src/repository.ts", needle: "PRIMARY KEY (artifact_id, version)", kind: "text" },
  { check: checkArtifactsOwnership, file: "tests/artifacts-module.test.ts", needle: "opaque content, scope and producer binding", kind: "text" },
  { check: checkRuntimeHostOwnership, file: "packages/contracts/src/services/runtime-host.ts", needle: 'maturity: "partial"', kind: "text" },
  { check: checkRuntimeHostOwnership, file: "apps/local-host/src/pty-socket.ts", needle: 'from "@molis-ai/molis-work-service-runtime-host"', kind: "import" },
  { check: checkRuntimeHostOwnership, file: "apps/local-host/src/web-request.ts", needle: 'from "@molis-ai/molis-work-service-runtime-host"', kind: "import" },
];

test("RAC-2010 the Artifacts, Private Work Context and Runtime Host checks accept the tree as it is", () => {
  for (const check of new Set(ROWS.map(row => row.check))) assert.deepEqual(errorsOf(check(repository)), [], check.name);
  for (const row of ROWS) assert.ok(read(row.file).includes(row.needle), `${row.file} has ${row.needle}`);
});

/** The three tests for each row of a table: taking the text out refuses; a code or import row refuses it written only where no code is; a text row also refuses a comment or a regular expression but takes a string. */
function defineRowTests(rows, [removed, standIns, content]) {
  for (const row of rows) {
    test(`${removed} ${row.check.name}: ${row.needle} in ${path.basename(row.file)} is a ${row.kind} requirement that taking it out refuses`, () => {
      assert.ok(checkWith(row.check, row.file, without(read(row.file), row.needle)).length > 0);
    });
  }

  for (const row of rows.filter(({ kind }) => kind !== "text")) {
    test(`${standIns} ${row.check.name}: ${row.needle} written only in a comment, a string, a regular expression or template text no longer stands in for the ${row.kind}`, () => {
      const source = without(read(row.file), row.needle);
      for (const [name, write] of Object.entries(stand)) {
        assert.ok(checkWith(row.check, row.file, source + write(row.needle)).length > 0, `${row.needle} as ${name}`);
      }
    });
  }

  for (const row of rows.filter(({ kind }) => kind === "text")) {
    test(`${content} ${row.check.name}: ${row.needle} is content, so a string or template that holds it counts and a comment or a regular expression does not`, () => {
      const source = without(read(row.file), row.needle);
      for (const name of ["a line comment", "a block comment", "a regular expression"]) {
        assert.ok(checkWith(row.check, row.file, source + stand[name](row.needle)).length > 0, `${row.needle} as ${name}`);
      }
      for (const name of ["a string", "template text"]) {
        // The text may be one that a string alone cannot hold (the quotes are part of it); only the ones a string can hold are tried.
        if (!row.needle.includes('"') && !row.needle.includes("${")) {
          assert.deepEqual(checkWith(row.check, row.file, source + stand[name](row.needle)), [], `${row.needle} as ${name}`);
        }
      }
    });
  }
}
defineRowTests(ROWS, ["RAC-2011", "RAC-2012", "RAC-2013"]);

const INTEGRATION = checkMigratedIntegrationOwnership;

/** A throwaway tree holding one plugin package (decision ②: the same install-package check for every plugin, none named). */
function pluginPackage(t, { manifest, files = ["dist", "manifest.json"], index } = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "plugin-package-integrity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "plugins/any-group/sample");
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  fs.writeFileSync(path.join(folder, "manifest.json"), typeof manifest === "string" ? manifest
    : JSON.stringify({ plugin_uuid: "0b6f5a52-4c1e-4f39-9d55-2f3f7c1d8a10", entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }], ...manifest }));
  fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "sample", files }));
  if (index !== undefined) fs.writeFileSync(path.join(folder, "src/index.ts"), index);
  return root;
}

test("QEA-67 every plugin package that ships a manifest.json passes the same install-package check, and the tree as it is passes", t => {
  assert.deepEqual(checkPluginPackageIntegrity(repository), []);
  assert.deepEqual(checkPluginPackageIntegrity(pluginPackage(t, { index: 'export const manifest = { plugin_uuid: "0b6f5a52-4c1e-4f39-9d55-2f3f7c1d8a10" };' })), []);
  const refused = (options, pattern) => assert.match(checkPluginPackageIntegrity(pluginPackage(t, options)).join("\n"), pattern);
  refused({ manifest: "{ not json" }, /manifest\.json: does not parse/u);
  refused({ manifest: { plugin_uuid: "" } }, /plugin_uuid must be a UUID/u);
  refused({ manifest: { plugin_uuid: "sample-plugin" } }, /plugin_uuid must be a UUID/u);
  refused({ manifest: { entrypoints: [] } }, /entrypoints must not be empty/u);
  refused({ files: ["dist"] }, /package\.json: files must include manifest\.json/u);
  refused({ index: 'export const manifest = { plugin_uuid: "5d0d8f3e-0f6b-4b7e-9a51-6c2b1f0e4d22" };' }, /src\/index\.ts: plugin_uuid differs from manifest\.json/u);
});
test("44C-2 PSD-08 the Host names no integration package outside the generated driver registry, and keeps no file of its own for one", () => {
  // A file the Host reads that names an integration package, in code or only in a comment, is refused; the generated registry is not.
  const file = "apps/local-host/src/connector-directory.ts";
  for (const line of ['import { drivers } from "@molis-ai/molis-work-integration-github/drivers";', "// see @molis-ai/molis-work-integration-gmail"]) {
    assert.ok(checkWith(INTEGRATION, file, `${read(file)}\n${line}\n`).some(error => error.startsWith(`${file}: the Host names an integration package`)), line);
  }
  assert.ok(checkWith(INTEGRATION, file, `${read(file)}\nconst u = "https://gmail.googleapis.com/gmail/v1";\n`).some(error => error.includes("provider's endpoint")));
  assert.match(read("apps/local-host/src/plugin-registry.generated.ts"), /@molis-ai\/molis-work-integration-github\/drivers/u);
  // The retired per-provider files cannot come back.
  for (const retired of ["apps/local-host/src/github-connector.ts", "apps/local-host/src/gmail-connector.ts"]) {
    const original = fs.existsSync, target = path.join(repository, retired);
    fs.existsSync = candidate => String(candidate) === target || original(candidate);
    try { assert.ok(errorsOf(INTEGRATION(repository)).some(error => error.startsWith(retired)), retired); }
    finally { fs.existsSync = original; }
  }
});

test("RAC-2014 an import is the statement, written with double quotes: the same words in a comment, a string or single quotes are not", () => {
  const specifier = "@molis-ai/molis-work-service-runtime-host", real = `import { x } from "${specifier}";\n`;
  assert.ok(hasImportFrom(real, specifier));
  assert.ok(hasImportFrom(`import type { x } from "${specifier}"\n`, specifier));
  assert.ok(hasImportFrom(`export * from "${specifier}";\n`, specifier));
  assert.ok(hasImportFrom(`import {\n  a,\n  b,\n} from "${specifier}";\n`, specifier));
  for (const text of [
    `// import { x } from "${specifier}";\n`,
    `/* import { x } from "${specifier}"; */\n`,
    `const text = 'import { x } from "${specifier}"';\n`,
    `const text = \`import { x } from "${specifier}"\`;\n`,
    `import { x } from '${specifier}';\n`,
    `import { x } from "${specifier}-other";\n`,
    `import "${specifier}";\n`,
    `const x = import("${specifier}");\n`,
    "",
  ]) assert.equal(hasImportFrom(text, specifier), false, text);
});

test("RAC-2016 code beside a literal still counts, and the code inside a template's ${ … } is code", () => {
  assert.equal(hasInCode('const name = "x"; this.createIntent(name);', "this.createIntent("), true);
  assert.equal(hasInCode("const text = `a ${this.createIntent(1)} b`;", "this.createIntent("), true);
  assert.equal(hasInCode("const text = `a ${\"this.createIntent(\"} b`;", "this.createIntent("), false);
  assert.equal(hasInCode("const text = /this\\.createIntent\\(/u; // this.createIntent(", "this.createIntent("), false);
  assert.equal(hasInText('const text = "artifacts.artifact.hash_mismatch";', "artifacts.artifact.hash_mismatch"), true);
  assert.equal(hasInText("const text = `CREATE TABLE IF NOT EXISTS ${t.identities}`;", "CREATE TABLE IF NOT EXISTS ${t.identities}"), true);
  assert.equal(hasInText("// artifacts.artifact.hash_mismatch\n/* artifacts.artifact.hash_mismatch */", "artifacts.artifact.hash_mismatch"), false);
  assert.equal(hasInText("const text = /artifacts.artifact.hash_mismatch/u;", "artifacts.artifact.hash_mismatch"), false);
});

test("RAC-2017 nothing is accepted that the plain text check refused: every helper needs the text to be in the file as well", () => {
  const files = ROWS.map(row => read(row.file));
  let seed = 20261029, tried = 0;
  const next = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  for (let round = 0; round < 60; round += 1) {
    const source = files[next(files.length)], start = next(Math.max(1, source.length - 40)), needle = source.slice(start, start + 3 + next(37));
    for (const has of [hasInCode, hasInText]) {
      if (has(source, needle)) assert.ok(source.includes(needle), needle);
      if (has(source.slice(0, start), needle)) assert.ok(source.slice(0, start).includes(needle), needle);
      tried += 1;
    }
  }
  assert.equal(tried, 120);
  // Blanking turns a comment into as many spaces as it is long, so a needle of spaces could be "found" where the file has a comment; the plain check on the file still refuses it.
  assert.equal(hasInCode("x/**/y", "x    y"), false);
  assert.equal(hasInText("x/**/y", "x    y"), false);
});

test("AC-07: an action protocol may import types from its public entry, but a static value cycle reports the path", t => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "action-contract-cycle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "packages/contracts");
  const source = path.join(dir, "src/platform");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "NodeNext", target: "ES2022", types: [] } }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@example/contracts", type: "module", exports: {
    "./platform/actions": { import: "./dist/platform/actions.js" },
  } }));
  fs.writeFileSync(path.join(source, "actions.ts"), 'export const identity = 1; export { read } from "./protocol.js"; export interface Context { id: string }');
  fs.writeFileSync(path.join(source, "protocol.ts"), 'export { read } from "./reader.js"; export { Context } from "./actions.js";');
  const reader = path.join(source, "reader.ts");
  // An unrelated cycle reachable from the entry, a lazy import and an erased type all stay admissible.
  fs.writeFileSync(path.join(source, "other.ts"), 'export { read } from "./reader.js";');
  fs.writeFileSync(reader, 'import { Context } from "@example/contracts/platform/actions"; export * from "./other.js"; export const read = (v: Context) => v.id; export const later = () => import("./actions.js");');
  assert.deepEqual(actionContractCycleProblems(root), []);
  for (const target of ["./actions.js", "@example/contracts/platform/actions"]) {
    fs.writeFileSync(reader, 'import { identity } from "' + target + '"; export const read = () => identity;');
    const [error] = actionContractCycleProblems(root);
    assert.match(error, /actions\.ts -> .*protocol\.ts -> .*reader\.ts -> .*actions\.ts$/u, target);
  }
});
