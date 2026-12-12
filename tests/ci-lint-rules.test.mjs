import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** A rule that so far only reminds in `pnpm lint`, run on its own. */
function runRuleOn(rule, code, folder = "src") {
  const dir = mkdtempSync(path.join(tmpdir(), "molis-lint-rule-"));
  try {
    cpSync(path.join(LINT_DIR, `${rule}.grit`), path.join(dir, `${rule}.grit`));
    writeFileSync(path.join(dir, "biome.json"), JSON.stringify({ root: true, vcs: { enabled: false }, plugins: [`./${rule}.grit`], linter: { rules: { preset: "none" } } }));
    mkdirSync(path.join(dir, folder), { recursive: true });
    const file = path.join(dir, folder, "sample.ts");
    writeFileSync(file, code);
    const { status, stdout, stderr } = spawnSync(BIOME, ["lint", "--config-path", dir, "--max-diagnostics=none", file], { encoding: "utf8" });
    return { ok: status === 0, output: `${stdout}\n${stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("no-handwritten-action-input catches a handler that asserts its input and a hand-written input type", () => {
  const rule = "no-handwritten-action-input";
  for (const snippet of [
    "const a = { capability_id: id, handle: (caller, input) => store.read((input as { id: string }).id) };",
    "const a = { ...definition, handle: async (_caller: Caller, input: unknown): Promise<Item> => { const { id } = input as Read; return store.read(id); } };",
    "const a = { handle(caller, input) { return run(input as Read); } };",
    "const a = { handle: function (caller, input) { return run(input as Read); } };",
    "class Binding { async handle(caller, input) { return run(input as Read); } }",
    "const a = bindActionHandler(definition, input => run(input as Read));",
    "const a = bindActionHandler(definition, async (input, caller) => run(input as unknown as Read, caller), { availability });",
    "const a = sdk.bindActionHandler(definition, function (input) { return run((input) as Read); });",
    "const a = bindOwnerPluginAction(context, definition, (input: unknown) => { const { id } = input as Read; return id; }, [dependency]);",
    "const a = defineAction(definition, async (context, input) => run(input as Read, context));",
    "const a = createActionDefinition<{ id: string }, Item>(name, \"query\", metadata);",
    "const define = <I, O>(name: string, metadata: Metadata) => createActionDefinition<I, O>(name, \"query\", metadata);",
    "const a = { capability_id: id } as ActionDefinition<Read, Item>;",
    "const a: ActionDefinition<Read, Item> = { capability_id: id };",
  ]) {
    const res = runRuleOn(rule, snippet);
    assert.equal(res.ok, false, snippet);
    assert.match(res.output, /molis\/no-handwritten-action-input/, snippet);
  }
  for (const clean of [
    "const a = bindActionHandler(definition, (input, caller) => store.update(input, caller.actor_id as Actor));",
    "const a = { route_id: id, handle: request => list.map((row, index) => index as Place) };",
    "const a = createActionDefinition<InferActionInput<typeof readInput>, Item>(name, \"query\", metadata);",
    "const define = <O>() => <const S extends ActionSchema>(name: string, input_schema: S) => createActionDefinition<InferActionInput<S>, O>(name, \"query\", { input_schema });",
    "const a = createActionDefinition(name, \"query\", metadata);",
    "const a = { capability_id: id } as ActionDefinition<unknown, Item>;",
    "const invoke = <I, O>(definition: ActionDefinition<I, O>, input: I) => actions.invoke(definition, input);",
  ]) assert.equal(runRuleOn(rule, clean).ok, true, clean);
  const contract = "export const a = { capability_id: id } as ActionDefinition<Read, Item>;";
  assert.equal(runRuleOn(rule, contract, "packages/contracts/src").ok, true, "a public contract keeps its interface by hand");
});
