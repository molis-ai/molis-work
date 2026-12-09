import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIOME = path.join(REPO_ROOT, "node_modules", ".bin", "biome");
const LINT_DIR = path.join(REPO_ROOT, "tooling", "gates", "lint");

function runCiLintOn(code, filename = "sample.ts") {
  const dir = mkdtempSync(path.join(tmpdir(), "molis-ci-lint-"));
  try {
    cpSync(LINT_DIR, path.join(dir, "lint"), { recursive: true });
    writeFileSync(path.join(dir, filename), code);
    try {
      const stdout = execFileSync(BIOME, ["lint", "--config-path", path.join(dir, "lint", "ci"), "--max-diagnostics=none", path.join(dir, filename)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { ok: true, output: stdout };
    } catch (error) {
      return { ok: false, output: `${error.stdout ?? ""}\n${error.stderr ?? ""}` };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("lint:ci catches window/globalThis/self confirm, alert, prompt", () => {
  for (const snippet of [
    'window.confirm("ok?");',
    'globalThis.alert("hi");',
    'self.prompt("name?");',
  ]) {
    const res = runCiLintOn(snippet);
    assert.equal(res.ok, false, snippet);
    assert.match(res.output, /molis\/no-window-dialog/);
  }
  assert.equal(runCiLintOn('host.confirm({ title: "ok" });').ok, true);
});

test("lint:ci catches declared legacy/compat/backfill names without false-positiving document.compatMode", () => {
  for (const snippet of [
    "const legacyReader = () => 1;",
    "function compatParse(x: string) { return x; }",
    "interface BackfillRow { id: string }",
    "export const legacy_id = 1;",
  ]) {
    const res = runCiLintOn(snippet);
    assert.equal(res.ok, false, snippet);
    assert.match(res.output, /molis\/no-compat-name/);
  }
  assert.equal(runCiLintOn("export const mode = document.compatMode;").ok, true);
});

test("lint:ci catches hardcoded locale literals in Intl.*Format and toLocale*String", () => {
  for (const snippet of [
    'new Intl.DateTimeFormat("zh-CN").format(new Date());',
    'new Intl.NumberFormat("ja-JP").format(42);',
    'new Date().toLocaleTimeString("zh-CN");',
    '(1234).toLocaleString("en-US");',
  ]) {
    const res = runCiLintOn(snippet);
    assert.equal(res.ok, false, snippet);
    assert.match(res.output, /molis\/no-hardcoded-locale-format/);
  }
  for (const clean of [
    'new Intl.DateTimeFormat(activeLocale).format(new Date());',
    'new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" }).format(new Date());',
    'new Date().toLocaleTimeString(locale);',
  ]) {
    assert.equal(runCiLintOn(clean).ok, true, clean);
  }
});
