import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { buildDraft, PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, StudioDrafts, type StudioBuildResult, type StudioDraft } from "@molis-ai/molis-work-plugin-studio";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { assistantAuthority, AssistantService, AssistantStore, installHostUiText, LocalHost } from "@molis-ai/molis-work-app-local-host";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";

// The Host registers these at load (apps/local-host/src/home-stores.ts); this file opens bare Homes, so it registers them itself.
registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

// The Studio's build is the draft's only way into a package (spec §5.5 pillar one). It keeps two floors and nothing else:
// C-10 (lifecycle scripts never run; a draft that declares them is only told so) and C-03 (nothing leaves the draft's real directory;
// its refusals, the draft folders' included, are in tests/security-invariants-plugin-studio-build.test.ts, row S-studio-build-contained).

function draft(files: Record<string, string>) {
  const base = mkdtempSync(join(tmpdir(), "molis-work-studio-build-"));
  const root = join(base, "draft"), out = join(base, "out");
  for (const [path, content] of Object.entries(files)) { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), content); }
  return { base, root, out, done: () => rmSync(base, { recursive: true, force: true }) };
}
const MINIMAL = {
  "manifest.json": JSON.stringify({ plugin_uuid: "00000000-0000-4000-8000-000000000001", name: "Sample" }),
  "src/index.ts": "export const ready: boolean = true;\n",
  "locales/en.json": "{}",
};

test("a minimal draft builds into index.js with its manifest and locales", async () => {
  const d = draft({ ...MINIMAL, "src/client.ts": "document.title = 'x';\n" });
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.deepEqual(result.outputs.sort(), ["client.js", "index.js", "locales/en.json", "manifest.json"]);
    assert.match(readFileSync(join(d.out, "index.js"), "utf8"), /ready/);
  } finally { d.done(); }
});

test("C-10: scripts a draft declares are never run and never reach the built output; the build only points them out", async () => {
  const d = draft({ ...MINIMAL, "package.json": JSON.stringify({ name: "x", scripts: { postinstall: "touch pwned", build: "touch pwned" } }) });
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, true);
    assert.ok(result.warnings.some(warning => warning.code === "package_scripts_not_run" && warning.text.includes("postinstall")));
    assert.equal(existsSync(join(d.root, "pwned")), false);
    assert.equal(existsSync(join(d.out, "package.json")), false);
    assert.equal(result.outputs.includes("package.json"), false);
  } finally { d.done(); }
});

test("C-10: a dependency's own lifecycle scripts never run during a build", async () => {
  const d = draft({ ...MINIMAL,
    "src/index.ts": "import { value } from 'dep';\nexport const v = value;\n",
    "node_modules/dep/package.json": JSON.stringify({ name: "dep", main: "index.js", scripts: { postinstall: "node -e \"require('fs').writeFileSync('ran','')\"", install: "touch ran" } }),
    "node_modules/dep/index.js": "exports.value = 1;\n" });
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.equal(result.ok, true);
    assert.equal(existsSync(join(d.root, "node_modules/dep/ran")), false);
    assert.equal(existsSync(join(d.root, "ran")), false);
  } finally { d.done(); }
});

test("Node builtins, with or without the node: prefix, and the platform packages are not escapes", async () => {
  const d = draft({ ...MINIMAL, "src/index.ts": "import fs from 'fs';\nimport { join } from 'node:path';\nimport { createActionDefinition } from '@molis-ai/molis-work-plugin-sdk';\nexport const v = [typeof fs, join('a', 'b'), typeof createActionDefinition];\n" });
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
  } finally { d.done(); }
});

test("drafts are the person's: rows in home.db, files under the Studio's owner folder in the personal partition; five actions create, list, read, build and delete them; a revoked build leaves the build before", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = join(realpathSync(home), "personal-space");
  try {
    const provider = pluginStudioActionProvider(home, () => partition);
    assert.deepEqual(provider.definitions.map(definition => [definition.capability_id, definition.action.scope]), [
      ["plugin_builder.drafts.create", "home"], ["plugin_builder.drafts.list", "home"], ["plugin_builder.drafts.get", "home"],
      ["plugin_builder.drafts.delete", "home"], ["plugin_builder.build", "home"]]);
    // Each action states what it does (113-3 W1-d): creating and building write this Home's own files, deleting cannot be undone.
    assert.deepEqual(provider.definitions.map(definition => [definition.operation, definition.action.effect]),
      [["command", "local_write"], ["query", "read"], ["query", "read"], ["command", "destructive"], ["command", "local_write"]]);
    // Every caller reaches every action, deleting too: a delete the person did not press asks them first (destructive, user 12-03).
    assert.deepEqual(provider.definitions.map(definition => definition.action.audiences), Array(5).fill(["user", "agent", "workflow", "mcp"]));
    type Answer = { draft: StudioDraft; drafts: StudioDraft[]; removed: boolean; errors: unknown[] };
    const call = async (index: number, input: unknown) => provider.handlers[index]!.handle({} as never, input) as Promise<Answer>;
    const { draft } = await call(0, { title: "Counter" });
    const owner = join(partition, "plugin-files", "plugin-studio");
    assert.equal(existsSync(join(home, "home", "home.db")), true);
    assert.equal(JSON.parse(readFileSync(join(owner, "drafts", draft.build_uuid, "manifest.json"), "utf8")).plugin_uuid, draft.plugin_uuid);
    assert.deepEqual((await call(1, {})).drafts.map((row: { build_uuid: string }) => row.build_uuid), [draft.build_uuid]);
    assert.equal((await call(2, { build_uuid: draft.build_uuid })).draft.plugin_uuid, draft.plugin_uuid);
    const built = await call(4, { build_uuid: draft.build_uuid });
    assert.deepEqual(built.errors, []);
    assert.equal(existsSync(join(owner, "builds", draft.build_uuid, "index.js")), true);
    // The build runs beside other calls and swaps its output in only after the call's last check: a revoked call leaves the build before.
    assert.equal(provider.definitions[4]!.action.scheduling, "concurrent");
    const before = readFileSync(join(owner, "builds", draft.build_uuid, "build-result.json"), "utf8");
    writeFileSync(join(owner, "drafts", draft.build_uuid, "src/index.ts"), "export const ready: boolean = ;\n");
    const revoked = { signal: new AbortController().signal, beforeEffect: async () => { throw new Error("revoked"); } };
    await assert.rejects(async () => provider.handlers[4]!.handle(revoked as never, { build_uuid: draft.build_uuid }), /revoked/);
    assert.equal(readFileSync(join(owner, "builds", draft.build_uuid, "build-result.json"), "utf8"), before);
    assert.equal(existsSync(join(owner, "builds", draft.build_uuid, "index.js")), true);
    assert.deepEqual(await call(3, { build_uuid: draft.build_uuid }), { removed: true });
    assert.equal(existsSync(join(owner, "drafts", draft.build_uuid)), false);
    assert.equal(existsSync(join(owner, "builds", draft.build_uuid)), false);
    assert.deepEqual(await call(3, { build_uuid: draft.build_uuid }), { removed: false });
    await assert.rejects(call(2, { build_uuid: draft.build_uuid }), (error: { code?: string }) => error.code === "plugin_builder.draft_missing");
    assert.deepEqual(new StudioDrafts(home, () => partition).list(), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a draft deleted while it builds gets no build: nothing is swapped in under builds/", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = join(realpathSync(home), "personal-space");
  try {
    const drafts = new StudioDrafts(home, () => partition);
    const { build_uuid } = await drafts.create("Counter");
    const built = join(partition, "plugin-files", "plugin-studio", "builds", build_uuid);
    assert.equal((await drafts.build(build_uuid)).ok, true);
    // The person deletes the draft while its build runs; the build reaches its last step after the delete.
    await assert.rejects(drafts.build(build_uuid, { beforeEffect: async () => { await drafts.remove(build_uuid); } }),
      (error: { code?: string }) => error.code === "plugin_builder.draft_missing");
    assert.equal(existsSync(built), false);
    assert.deepEqual(readdirSync(join(built, "..")).filter(name => name.includes(build_uuid)), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a build replaces the output whole: a failed rebuild leaves nothing installable from the build before", async () => {
  const d = draft({ ...MINIMAL, "locales/zh.json": "{}" });
  const files = () => readdirSync(d.out, { recursive: true }).map(String).sort();
  try {
    assert.equal((await buildDraft({ root: d.root, out: d.out })).ok, true);
    assert.deepEqual(files(), ["build-result.json", "index.js", "locales", "locales/en.json", "locales/zh.json", "manifest.json"]);
    // The entry stops compiling and a language file is removed: none of the earlier files stay.
    writeFileSync(join(d.root, "src/index.ts"), "export const ready: boolean = ;\n");
    rmSync(join(d.root, "locales/zh.json"));
    const failed = await buildDraft({ root: d.root, out: d.out });
    assert.equal(failed.ok, false);
    assert.ok(failed.errors.some(error => error.code === "compile" && error.file === "src/index.ts"));
    assert.deepEqual(files(), ["build-result.json", "locales", "locales/en.json", "manifest.json"]);
    assert.deepEqual(JSON.parse(readFileSync(join(d.out, "build-result.json"), "utf8")), failed);
    // A refusal before bundling leaves only its own result, too.
    symlinkSync(join(d.base, "elsewhere.ts"), join(d.root, "src/away.ts"));
    await assert.rejects(buildDraft({ root: d.root, out: d.out }), (error: { code?: string }) => error.code === "plugin_builder.build_path_escape");
    assert.deepEqual(files(), ["build-result.json"]);
    const refused = JSON.parse(readFileSync(join(d.out, "build-result.json"), "utf8")) as StudioBuildResult;
    assert.deepEqual([refused.ok, refused.errors.map(error => [error.code, error.file])], [false, [["path_escape", "src/away.ts"]]]);
    assert.deepEqual(readdirSync(d.base).filter(name => name.includes(".build-") || name.includes(".previous-")), []);
  } finally { d.done(); }
});

test("a cancelled or revoked build leaves the output as it was", async () => {
  const d = draft(MINIMAL);
  try {
    assert.equal((await buildDraft({ root: d.root, out: d.out })).ok, true);
    const before = readFileSync(join(d.out, "build-result.json"), "utf8");
    writeFileSync(join(d.root, "src/index.ts"), "export const ready: boolean = ;\n");
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(buildDraft({ root: d.root, out: d.out, signal: controller.signal }), { name: "AbortError" });
    assert.equal(readFileSync(join(d.out, "build-result.json"), "utf8"), before);
    assert.equal(existsSync(join(d.out, "index.js")), true);
    assert.deepEqual(readdirSync(d.base).filter(name => name.includes(".build-")), []);
    // A call revoked while it built: its beforeEffect refuses at the last step, and the output is still the earlier build.
    const revoked = new Error("revoked");
    await assert.rejects(buildDraft({ root: d.root, out: d.out, beforeEffect: () => { throw revoked; } }), error => error === revoked);
    assert.equal(readFileSync(join(d.out, "build-result.json"), "utf8"), before);
    assert.deepEqual(readdirSync(d.base).filter(name => name.includes(".build-")), []);
    // Stopped at any point — while copying, bundling or just before the swap — the call ends with the caller's own reason, never a
    // build error in its place, and the output stays the earlier build.
    for (let i = 0; i < 40; i++) writeFileSync(join(d.root, `src/extra-${i}.ts`), "export {};\n");
    for (let ticks = 0; ticks < 30; ticks++) {
      const stopping = new AbortController(), reason = new Error(`stopped after ${ticks}`);
      const call = buildDraft({ root: d.root, out: d.out, signal: stopping.signal });
      for (let tick = 0; tick < ticks; tick++) await new Promise(done => setImmediate(done));
      stopping.abort(reason);
      const settled = await call.then(() => undefined, (error: unknown) => error);
      if (settled === undefined) break;
      assert.equal(settled, reason);
      assert.equal(readFileSync(join(d.out, "build-result.json"), "utf8"), before);
    }
  } finally { d.done(); }
});

test("a draft's .git is not copied or read; node_modules installed as plain files builds", async () => {
  const d = draft({ ...MINIMAL, ".git/HEAD": "ref: refs/heads/main\n",
    "src/index.ts": "import { value } from 'dep';\nexport const v = value;\n",
    "node_modules/dep/package.json": JSON.stringify({ name: "dep", main: "index.js" }), "node_modules/dep/index.js": "exports.value = 1;\n" });
  // A FIFO inside .git would be refused anywhere else in the draft.
  execFileSync("mkfifo", [join(d.root, ".git/pipe")]);
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
  } finally { d.done(); }
});

async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

test("C-08 a draft delete the person did not press (the Assistant's) asks them first: refused on the direct route, nothing deleted until they approve", { timeout: 60_000 }, async t => {
  // The Assistant's rounds word their materials in the language they run in: the Host's text context, as a running Host has it.
  installHostUiText();
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-ask-"));
  const partition = join(realpathSync(home), "personal-space");
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  const unregister = local.actionRegistry().registerProvider(pluginStudioActionProvider(home, () => partition));
  const drafts = new StudioDrafts(home, () => partition);
  const { build_uuid } = await drafts.create("Counter");
  const source = join(partition, "plugin-files", "plugin-studio", "drafts", build_uuid);
  const remove = { capability_id: "plugin_builder.drafts.delete", version: 1, provider_id: PLUGIN_STUDIO_PROVIDER_ID, input: { build_uuid } };
  const script = [
    // The route that runs a change without asking is not open to a destructive one; the ordinary route asks the person.
    () => reply({ name: "change-reversible", input: remove }),
    () => reply({ name: "change-capability", input: remove }),
    () => reply(undefined, "已提交删除，等你确认。"),
  ];
  let turn = 0;
  t.mock.method(globalThis, "fetch", answeringEndingReviews(text => reply(undefined, text), async () => (script[turn++] ?? (() => reply(undefined, "删好了。")))()));
  const queue = new AgentReviewQueue(), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ app: { appId: "system.plugin-studio-ask-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://1.1.1.1/v1/messages", model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { pages: async () => ["home"], host: async () => host,
    authority: async work => assistantAuthority(local, work, () => store.disabledActions("web-user")),
    projectTitle: async () => "", timeZone: "Asia/Shanghai" }, "web-user");
  try {
    const sent = await service.send({ text: "把 Counter 这份插件草稿删掉", request_id: "studio-delete-1" }, {});
    const waiting = await until(async () => { const view = await service.read(sent.work.work_id); return view.reviews.length ? view : undefined; }, "the person's confirmation");
    assert.equal(waiting.rounds[0]!.activity[0]!.state, "failed", "the direct route is refused for a destructive action");
    assert.match(waiting.reviews[0]!.summary, /删除插件草稿/);
    assert.equal(existsSync(source), true, "nothing is deleted before the person confirms");
    assert.deepEqual(drafts.list().map(row => row.build_uuid), [build_uuid]);
    await service.outcomes.decide(sent.work.work_id, { review_id: waiting.reviews[0]!.review_id, version: waiting.reviews[0]!.version, decision: "approve" });
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "the round after approval");
    assert.equal(existsSync(source), false, "the person's approval deletes it");
    assert.deepEqual(drafts.list(), []);
  } finally { unregister(); service.continuations.close(); await adapter.close(); await local.close(); rmSync(home, { recursive: true, force: true }); }
});
