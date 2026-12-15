import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
    mkdirSync(path.dirname(path.join(dir, filename)), { recursive: true });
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

test("lint:ci catches an interface list joined with a translated word, and leaves data joins alone (decision 97)", () => {
  for (const snippet of [
    'const a = names.join(t.text("common.list.separator"));',
    'const b = names.join(uiText("coding.list.joiner"));',
    'const c = names.join(globalThis.t.text("common.list.separator"));',
    'const d = names.join(readWorkbenchText("common.list.separator", locale));',
    'const sep = t.text("common.list.separator"); names.join(sep);',
    'function list(names) { const separator = uiText("coding.list.joiner"); return names.join(separator); }',
  ]) {
    const res = runCiLintOn(snippet);
    assert.equal(res.ok, false, snippet);
    assert.match(res.output, /molis\/no-hand-joined-ui-list/);
  }
  for (const snippet of [
    'const sep = t.text("common.list.separator"); const data = sep => names.join(sep);',
    'const sep = t.text("common.list.separator"); function data() { const sep = ","; return names.join(sep); }',
    'const sep = ","; names.join(sep);',
    'const e = keywords.join(", ");', 'const f = lines.join("\\n");', 'const g = t.text("x.list", { items: listArg(names) });']) assert.equal(runCiLintOn(snippet).ok, true, snippet);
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

test("lint:ci catches a handler that asserts its input and a hand-written input type", () => {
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
    "const a: ActionDefinition<Read> = { capability_id: id };",
    "const a = { capability_id: id } as ActionDefinition<Read>;",
    "const a = { capability_id: id } satisfies ActionDefinition<Read, Item>;",
    "const a = definition as sdk.ActionDefinition<Read>;",
    "const a = <ActionDefinition<Read>>definition;",
    "const a = bindActionHandler(definition, input => run(<Read>input));",
    "const a = bindActionHandler(definition, async (input: Read, caller) => run(input, caller));",
    "const a = sdk.createActionDefinition<Read, Item>(name, \"query\", metadata);",
    "const a = bindActionHandler(definition, (input: InferActionInput<typeof schema> & { oldKey?: string }) => input.oldKey ?? \"\");",
    "const a = { capability_id: id } as ActionDefinition<InferActionInput<typeof schema> & { oldKey?: string }, Item>;",
    "const a = bindOwnerPluginAction(context, definition, (input: Read) => run(input), [dependency]);",
    "const a = sdk.bindOwnerPluginAction(context, definition, function (input: Read, beforeWrite) { return run(input, beforeWrite); });",
    "const a = defineAction(definition, (context, input: Read) => run(input, context));",
    "const a = sdk.defineAction(definition, async function (context, input: Read) { return run(input, context); });",
    "const a = defineAction(definition, (_ctx, input: InferActionInput<typeof schema> & { old?: string }) => input);",
    "const a = { capability_id: id, handle: (caller, input: Read) => run(input, caller) };",
    "const a = { capability_id: id, handle: function (caller, input: Read) { return run(input, caller); } };",
    "const a = { capability_id: id, handle(caller, input: Read) { return run(input, caller); } };",
    "class Binding { async handle(caller, input: Read) { return run(input, caller); } }",
  ]) {
    const res = runCiLintOn(snippet);
    assert.equal(res.ok, false, snippet);
    assert.match(res.output, /molis\/no-handwritten-action-input/, snippet);
  }
  for (const clean of [
    "const a = bindActionHandler(definition, (input, caller) => store.update(input, caller.actor_id as Actor));",
    "const a = bindActionHandler(definition, async (_input, caller: Caller): Promise<Item> => store.read(caller));",
    "const a = { route_id: id, handle: request => list.map((row, index) => index as Place) };",
    "const a = createActionDefinition<InferActionInput<typeof readInput>, Item>(name, \"query\", metadata);",
    "const define = <O>() => <const S extends ActionSchema>(name: string, input_schema: S) => createActionDefinition<InferActionInput<S>, O>(name, \"query\", { input_schema });",
    "const a = createActionDefinition(name, \"query\", metadata);",
    "const a: ActionDefinition<InferActionInput<typeof readInput>> = { capability_id: id };",
    "const a = { capability_id: id } as ActionDefinition<unknown, Item>;",
    "const invoke = <I, O>(definition: ActionDefinition<I, O>, input: I) => actions.invoke(definition, input);",
    "const a = bindActionHandler(definition, (input: sdk.InferActionInput<typeof schema>) => run(input));",
    "const a = action satisfies sdk.ActionDefinition<sdk.InferActionInput<typeof schema>, string>;",
    "const a = bindOwnerPluginAction(context, definition, (input: unknown) => run(input));",
    "const a = bindOwnerPluginAction(context, definition, (input: InferActionInput<typeof schema>) => run(input));",
    "const a = bindOwnerPluginAction(context, definition, (input, beforeWrite) => run(input, beforeWrite));",
    "const a = defineAction(definition, (_ctx, input: unknown) => run(input));",
    "const a = defineAction(definition, (_ctx, input: sdk.InferActionInput<typeof schema>) => run(input));",
    "const a = defineAction(definition, (ctx: ActionExecutionContext, input) => run(input, ctx));",
    "const a = { capability_id: id, handle: (_caller: Caller, input: unknown) => run(input) };",
    "const a = { capability_id: id, handle(_caller: Caller, input: InferActionInput<typeof schema>) { return run(input); } };",
    "const a = { capability_id: id, handle(caller, input) { return run(input, caller); } };",
    "const server = { async handle(request: IncomingMessage, response: ServerResponse, url: URL) { return Boolean(request && response && url); } };",
  ]) assert.equal(runCiLintOn(clean).ok, true, clean);
  const contract = "export const a = { capability_id: id } as ActionDefinition<Read, Item>;";
  assert.equal(runCiLintOn(contract, "packages/contracts/src/sample.ts").ok, true, "a public contract keeps its interface by hand");
});
