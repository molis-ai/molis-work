import "./fixtures/host-provisions-source.js";
import { agentPrompt, declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { bundlePluginProject } from "@molis-ai/molis-work-plugin-cli";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { packageManifest } from "./fixtures/code-package.js";
import { AGENT_STUDIO_STYLES, buildDraft, PLUGIN_STUDIO_HOME_TABLES, PLUGIN_STUDIO_PERMISSIONS, outOfReach, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActionProvider, StudioDrafts, type StudioBuildResult, type StudioDraft } from "@molis-ai/molis-work-plugin-studio";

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

test("a minimal draft builds into index.mjs with its manifest and locales", async () => {
  const d = draft({ ...MINIMAL, "src/client.ts": "document.title = 'x';\n" });
  try {
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.deepEqual(result.outputs.sort(), ["client.mjs", "index.mjs", "locales/en.json", "manifest.json"]);
    assert.match(readFileSync(join(d.out, "index.mjs"), "utf8"), /ready/);
  } finally { d.done(); }
});

test("what cannot go into a package is said by the file it is, and nothing is left out without a word", async () => {
  const codes = async (files: Record<string, string>, change?: (root: string) => void) => {
    const d = draft({ ...MINIMAL, ...files });
    change?.(d.root);
    try {
      const { errors, warnings } = await buildDraft({ root: d.root, out: d.out });
      assert.ok(!JSON.stringify([errors, warnings]).includes(d.base) && existsSync(join(d.out, "build-result.json")));
      return [...errors, ...warnings].map(({ code, file }) => [code, file]);
    } finally { d.done(); }
  };
  assert.deepEqual(await codes({ "client.css": "" }), [["stylesheet_invalid", "client.css"]]);
  assert.deepEqual(await codes({}, root => writeFileSync(join(root, "client.css"), Buffer.from([0x2e, 0xff]))), [["stylesheet_invalid", "client.css"]]);
  assert.deepEqual(await codes({ "theme.css": ".a {}" }, root => symlinkSync(join(root, "theme.css"), join(root, "client.css"))), [["stylesheet_invalid", "client.css"]]);
  assert.deepEqual(await codes({ "index.mjs": "export default 1;" }), [["entry_shadowed", "src/index.ts"]]);
  assert.deepEqual(await codes({}, root => { rmSync(join(root, "src/index.ts")); symlinkSync(join(root, "src/gone.ts"), join(root, "src/index.ts")); }), [["compile", "src/index.ts"]]);
  assert.deepEqual(await codes({ "src/index.ts": "const { escapeHtml } = require(\"@molis-ai/molis-work-plugin-sdk/ui\");\nexport default escapeHtml(\"a\");\n" }), []);
  assert.deepEqual(await codes({ "src/index.ts": "import held from \"./held.bin\";\nexport default held;\n", "src/held.bin": "x" }), [["compile", "src/index.ts"]]);
  assert.deepEqual(await codes({ "src/client.ts": "import \"./theme.css\";\n", "src/theme.css": ".a { color: red; }\n" }), [["compile", "src/client.ts"]]);
  assert.deepEqual(await codes({ "src/client.ts": "import styles from \"./theme.module.css\";\nconsole.log(styles);\n", "src/theme.module.css": ".a { color: red; }\n" }), [["compile", "src/client.ts"]]);
});

// Batch 113 X-3: a code package carries its Agent prompts as `prompts/<prompt_id>.md` (S-105), so the build copies them as written; a link is not.
test("a draft's Agent prompt bodies go into the build as written, and a link among them does not", async () => {
  const d = draft({ ...MINIMAL, "prompts/reviewer.md": "逐条审阅。", "prompts/reviewer.en.md": "Review each item.", "prompts/notes.txt": "not a prompt" });
  try {
    symlinkSync(join(d.root, "prompts/reviewer.md"), join(d.root, "prompts/linked.md"));
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.outputs.sort(), ["index.mjs", "locales/en.json", "manifest.json", "prompts/reviewer.en.md", "prompts/reviewer.md"]);
    assert.equal(readFileSync(join(d.out, "prompts/reviewer.md"), "utf8"), "逐条审阅。");
  } finally { d.done(); }
});

test("SLIM-20 K1 the Studio build action returns localized warnings and persists their locations and text references", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = () => join(realpathSync(home), "projects", "personal");
  const packs: UiLocalePack[] = ["en", "ja"].map(lang => JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${lang}.json`, import.meta.url), "utf8")));
  const restore = installTextForTest({ packs, locale: "en" });
  try {
    const drafts = new StudioDrafts(home, partition);
    const { build_uuid } = await drafts.create("Notes");
    const folders = drafts.folders(build_uuid);
    // RAC-2637 / S-105: each ignored Agent field points the author to its own location.
    const agent = { execution: "custom", roles: [{ role_id: "review", name: "Review", grants: "all" }],
      subagents: { parent_role_ids: ["review"], budget: 0, roles: [{ role_id: "check", name: "Check", sandbox: "off" }] } };
    const start = JSON.parse(readFileSync(join(folders.draft, "manifest.json"), "utf8"));
    // Without the page a draft starts with, nothing of it is told what changed.
    const manifest = { ...start, ui: { locales: start.ui.locales, contributions: [] }, agent, prompts: [agentPrompt("review", "custom"), ...declarationsOf([agentPrompt("check", "")])], actions: [
      { capability_id: "sample.save", operation: "command", action: { invalidates: ["unlisted"] } },
    ] };
    writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest));
    writeFileSync(join(folders.draft, "src/client.ts"), "export function changed(host: { invalidate(): void }) { host.invalidate(); }");
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, partition));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS], locale: "ja" };
    const result = await service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.build" }, { build_uuid }) as StudioBuildResult;
    assert.equal(result.ok, true);
    assert.deepEqual(result.errors, []);
    const saved: StudioBuildResult = JSON.parse(readFileSync(join(folders.build, "build-result.json"), "utf8"));
    assert.deepEqual(saved.warnings.flatMap(item => "message" in item && "path" in item ? [[item.code, item.file, item.path]] : []), [
      ...["prompts[0].body", "agent.execution", "agent.roles[0].grants", "agent.subagents.budget", "agent.subagents.roles[0].sandbox"]
        .map(path => ["unknown-agent-field", "manifest.json", path]),
      ["unknown-invalidate-topic", "manifest.json", "actions[0].action.invalidates[0]"],
      ["invalidate-without-receiver", "client.mjs", "client.mjs"],
    ]);
    assert.deepEqual(result.warnings, saved.warnings.map(item => "message" in item && item.message && "key" in item.message ? { ...item, text: packs[1]!.messages[item.message.key] } : item));
    for (const item of saved.warnings) if ("message" in item) assert.equal(Object.hasOwn(item, "text"), false);
    assert.deepEqual(JSON.parse(readFileSync(join(folders.build, "manifest.json"), "utf8")), manifest);
    // An unfinished manifest still builds; a best-effort advisory read cannot turn into an install or build check.
    writeFileSync(join(folders.draft, "src/index.ts"), "export default {};");
    writeFileSync(join(folders.draft, "manifest.json"), "{");
    assert.equal((await drafts.build(build_uuid, {})).ok, true);
  } finally { restore(); rmSync(home, { recursive: true, force: true }); }
});

test("3b one-click install: the latest build packages as a standard code package under the draft's own UUID; nothing built is refused", async () => {
  const { readCodePackage } = await import("../apps/local-host/src/code-package.js");
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-package-"));
  const partition = () => join(realpathSync(home), "projects", "personal");
  try {
    const drafts = new StudioDrafts(home, partition);
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, partition));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
    const pack = (build_uuid: string) => service.invoke(person, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: "plugin_builder.package" }, { build_uuid }) as
      Promise<{ bundle: PluginPackageBundle; build_ok: boolean }>;
    const draft = await drafts.create("Notes"), folders = drafts.folders(draft.build_uuid);
    await assert.rejects(pack(draft.build_uuid), { code: "plugin_builder.package_unbuilt", text_key: "workbench.plugin-studio.error.build-first" });
    assert.equal((await drafts.build(draft.build_uuid, {})).ok, true);
    const replacement = folders.build + "-next";
    cpSync(folders.build, replacement, { recursive: true });
    // Hold publication between its two renames. Even if the report could not be opened, this draft had a build.
    const duringPublish = drafts.package(draft.build_uuid);
    renameSync(folders.build, folders.build + "-held");
    await assert.rejects(duringPublish, { code: "plugin_builder.package_changed", text_key: "workbench.plugin-studio.error.package-changed" });
    renameSync(folders.build + "-held", folders.build);
    const inFlight = drafts.package(draft.build_uuid);
    renameSync(folders.build, folders.build + "-old");
    renameSync(replacement, folders.build);
    await assert.rejects(inFlight, { code: "plugin_builder.package_changed", text_key: "workbench.plugin-studio.error.package-changed" });
    const starter = readCodePackage((await pack(draft.build_uuid)).bundle.payload);
    assert.equal(starter.manifest.entrypoints[0]?.entrypoint, "./index.mjs");
    // A finished Manifest, where the author typed another UUID: the package still carries the draft's, so installing the draft again
    // replaces the same plugin (decision 71).
    writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify({ ...packageManifest("studio-author"), actions: [], plugin_uuid: "00000000-0000-4000-8000-0000000000aa" }));
    rmSync(join(folders.draft, "locales"), { recursive: true });
    assert.equal((await drafts.build(draft.build_uuid, {})).ok, true);
    const first = await pack(draft.build_uuid);
    assert.equal(first.build_ok, true);
    assert.equal(first.bundle.payload.manifest.plugin_uuid, draft.plugin_uuid);
    const files = new Map(first.bundle.payload.files.map(file => [file.path, Buffer.from(file.content_base64, "base64").toString("utf8")]));
    assert.deepEqual([...files.keys()].sort(), ["client.mjs", "index.mjs", "manifest.json"]);
    assert.equal(JSON.parse(files.get("manifest.json")!).plugin_uuid, draft.plugin_uuid);
    assert.equal(files.has("build-result.json"), false, "the build's report is not part of the package");
    // The same reader every installed package goes through takes it as it is.
    const read = readCodePackage(first.bundle.payload);
    assert.equal(read.manifest.plugin_uuid, draft.plugin_uuid);
    // A draft may contain the author's notes next to the bodies it declares.
    const prompt = instructionPrompt("review", "Check the report.");
    const manifest = { ...first.bundle.payload.manifest, prompts: declarationsOf([prompt]) };
    writeFileSync(join(folders.draft, "manifest.json"), JSON.stringify(manifest));
    mkdirSync(join(folders.draft, "prompts"), { recursive: true });
    writeFileSync(join(folders.draft, "prompts/review.md"), prompt.body);
    writeFileSync(join(folders.draft, "prompts/notes.md"), "Private draft notes");
    const cli = await bundlePluginProject(folders.draft);
    assert.equal((await drafts.build(draft.build_uuid, {})).ok, true);
    const studio = (await pack(draft.build_uuid)).bundle;
    for (const payload of [cli.payload, studio.payload]) {
      assert.deepEqual(payload.files.map(file => file.path).sort(), ["client.mjs", "index.mjs", "manifest.json", "prompts/review.md"]);
      assert.equal(readCodePackage(payload).promptBodies.review, prompt.body);
    }
    assert.equal(readFileSync(join(folders.draft, "prompts/notes.md"), "utf8"), "Private draft notes");
    const extra = { path: "prompts/notes.md", content_base64: Buffer.from("notes").toString("base64") };
    assert.throws(() => readCodePackage({ ...studio.payload, files: [...studio.payload.files, extra] }), { code: "plugin.declaration_invalid" });

    // One that fails takes nothing away: what is installed is the last one that worked.
    writeFileSync(join(folders.draft, "src/client.ts"), "this is not typescript(");
    const broken = await drafts.build(draft.build_uuid, {});
    assert.equal(broken.ok, false);
    const again = await pack(draft.build_uuid);
    assert.equal(again.build_ok, true);
    assert.deepEqual(again.bundle, studio);
  } finally { rmSync(home, { recursive: true, force: true }); }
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

const EVERY = ["user", "agent", "workflow", "mcp"];

test("drafts are the person's: rows in home.db, files under the Studio's owner folder in the personal partition; five actions create, list, read, build and delete them; a revoked build leaves the build before", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = join(realpathSync(home), "projects", "personal");
  try {
    const provider = pluginStudioActionProvider(home, () => partition);
    // The drafts' own five come first; the conversation, sandbox and settings actions follow (tests/plugin-studio-{agent,sandbox,settings}.test.ts).
    const own = provider.definitions.slice(0, 5);
    assert.ok(provider.definitions.every(definition => definition.action.scope === "home"));
    assert.deepEqual(own.map(definition => definition.capability_id), [
      "plugin_builder.drafts.create", "plugin_builder.drafts.list", "plugin_builder.drafts.get", "plugin_builder.drafts.delete", "plugin_builder.build"]);
    // Each action states what it does (113-3 W1-d): creating and building write this Home's own files, deleting cannot be undone.
    assert.deepEqual(own.map(definition => [definition.operation, definition.action.effect]),
      [["command", "local_write"], ["query", "read"], ["query", "read"], ["command", "destructive"], ["command", "local_write"]]);
    // Only the person deletes a draft until other callers are asked first (P3 check() step 5); the rest reach every caller.
    assert.deepEqual(own.map(definition => definition.action.audiences),
      [EVERY, EVERY, EVERY, ["user"], EVERY].map(audiences => [...audiences]));
    type Answer = { draft: StudioDraft; drafts: StudioDraft[]; removed: boolean; errors: unknown[] };
    const call = async (index: number, input: unknown) => provider.handlers[index]!.handle({ signal: new AbortController().signal, beforeEffect: async () => {} } as never, input) as Promise<Answer>;
    const { draft } = await call(0, { title: "Counter" });
    const owner = join(partition, "plugin-files", "plugin-studio");
    assert.equal(existsSync(join(home, "home", "home.db")), true);
    assert.equal(JSON.parse(readFileSync(join(owner, "drafts", draft.build_uuid, "manifest.json"), "utf8")).plugin_uuid, draft.plugin_uuid);
    assert.deepEqual((await call(1, {})).drafts.map((row: { build_uuid: string }) => row.build_uuid), [draft.build_uuid]);
    assert.equal((await call(2, { build_uuid: draft.build_uuid })).draft.plugin_uuid, draft.plugin_uuid);
    const built = await call(4, { build_uuid: draft.build_uuid });
    assert.deepEqual(built.errors, []);
    assert.equal(existsSync(join(owner, "builds", draft.build_uuid, "index.mjs")), true);
    // The build runs beside other calls and swaps its output in only after the call's last check: a revoked call leaves the build before.
    assert.equal(provider.definitions[4]!.action.scheduling, "concurrent");
    const before = readFileSync(join(owner, "builds", draft.build_uuid, "build-result.json"), "utf8");
    writeFileSync(join(owner, "drafts", draft.build_uuid, "src/index.ts"), "export const ready: boolean = ;\n");
    const revoked = { signal: new AbortController().signal, beforeEffect: async () => { throw new Error("revoked"); } };
    await assert.rejects(async () => provider.handlers[4]!.handle(revoked as never, { build_uuid: draft.build_uuid }), /revoked/);
    assert.equal(readFileSync(join(owner, "builds", draft.build_uuid, "build-result.json"), "utf8"), before);
    assert.equal(existsSync(join(owner, "builds", draft.build_uuid, "index.mjs")), true);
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
  const partition = join(realpathSync(home), "projects", "personal");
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
    assert.deepEqual(files(), ["build-result.json", "index.mjs", "index.mjs.map", "locales", "locales/en.json", "locales/zh.json", "manifest.json"]);
    // The entry stops compiling and a language file is removed: none of the earlier files stay.
    writeFileSync(join(d.root, "src/index.ts"), "export const ready: boolean = ;\n");
    rmSync(join(d.root, "locales/zh.json"));
    const failed = await buildDraft({ root: d.root, out: d.out });
    assert.equal(failed.ok, false);
    assert.ok(failed.errors.some(error => error.code === "compile" && error.file === "src/index.ts" && error.text_key === "workbench.plugin-studio.error.compile"));
    assert.deepEqual(files(), ["build-result.json", "locales", "locales/en.json", "manifest.json"]);
    assert.deepEqual(JSON.parse(readFileSync(join(d.out, "build-result.json"), "utf8")), failed);
    // A refusal before bundling leaves only its own result, too.
    symlinkSync(join(d.base, "elsewhere.ts"), join(d.root, "src/away.ts"));
    await assert.rejects(buildDraft({ root: d.root, out: d.out }), { code: "plugin_builder.build_path_escape", text_key: "workbench.plugin-studio.error.external-link" });
    assert.deepEqual(files(), ["build-result.json"]);
    const refused = JSON.parse(readFileSync(join(d.out, "build-result.json"), "utf8")) as StudioBuildResult;
    assert.deepEqual([refused.ok, refused.errors.map(error => [error.code, error.file, error.text_key])], [false, [["path_escape", "src/away.ts", "workbench.plugin-studio.error.external-link"]]]);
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
    assert.equal(existsSync(join(d.out, "index.mjs")), true);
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

test("only the person deletes a draft today: an Agent, a workflow step and an external AI tool are refused, and the draft stays as it was", async () => {
  // The user decided (12-03) these callers may delete once each delete asks the person first. Today a workflow step and an MCP or gateway
  // client would run a destructive action at once (an MCP client holds every permission-free system action without a grant), so deleting
  // opens only when the unified ask (113-3 P3, check() step 5) lands; this pins the refusal until then.
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = join(realpathSync(home), "projects", "personal");
  try {
    const service = new ActionService();
    service.registerProvider(pluginStudioActionProvider(home, () => partition));
    const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: simulatedPrincipal("user"), permissions: [...PLUGIN_STUDIO_PERMISSIONS] };
    const reference = (capability_id: string) => ({ provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id });
    const { draft: created } = await service.invoke(person, reference("plugin_builder.drafts.create"), { title: "Counter" }) as { draft: StudioDraft };
    const source = join(partition, "plugin-files", "plugin-studio", "drafts", created.build_uuid, "manifest.json");
    for (const audience of ["agent", "workflow", "mcp"] as const) {
      await assert.rejects(service.invoke({ ...person, actor_id: audience === "mcp" ? "runtime:some-tool" : person.actor_id, audience, principal: simulatedPrincipal(audience, "runtime:some-tool") },
        reference("plugin_builder.drafts.delete"), { build_uuid: created.build_uuid }), (error: { code?: string }) => error.code === "actions.missing" || error.code === "actions.forbidden", audience);
      assert.deepEqual(new StudioDrafts(home, () => partition).list().map(row => row.build_uuid), [created.build_uuid], audience);
      assert.equal(existsSync(source), true, audience);
    }
    assert.deepEqual(await service.invoke(person, reference("plugin_builder.drafts.delete"), { build_uuid: created.build_uuid }), { removed: true });
    assert.equal(existsSync(source), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("P0-07: buildDraft packages skills/<id>/SKILL.md and nested references while skipping symlinks (C-03)", async () => {
  const d = draft({
    ...MINIMAL,
    "skills/helper/SKILL.md": "---\nname: helper\ndescription: Helps the user.\n---\nFollow the checklist.\n",
    "skills/helper/references/guide.md": "# Guide\n",
  });
  try {
    symlinkSync(join(d.root, "skills/helper/SKILL.md"), join(d.root, "skills/helper/linked.md"));
    const result = await buildDraft({ root: d.root, out: d.out });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.ok(result.outputs.includes("skills/helper/SKILL.md"));
    assert.ok(result.outputs.includes("skills/helper/references/guide.md"));
    assert.equal(result.outputs.includes("skills/helper/linked.md"), false);
    assert.match(readFileSync(join(d.out, "skills/helper/SKILL.md"), "utf8"), /Follow the checklist/);
  } finally { d.done(); }
});

test("P0-08: AGENT_STUDIO_STYLES defines all 7 promised as-* @keyframes and respects prefers-reduced-motion", () => {
  const required = ["as-arrive", "as-click", "as-pop", "as-rise", "as-shimmer", "as-wired", "as-wiring"] as const;
  for (const name of required) {
    assert.match(AGENT_STUDIO_STYLES, new RegExp(`@keyframes\\s+${name}\\b`, "u"), `missing @keyframes ${name}`);
    assert.match(AGENT_STUDIO_STYLES, new RegExp(`animation:[^;}]*\\b${name}\\b`, "u"), `nothing moves by ${name}`);
  }
  assert.match(AGENT_STUDIO_STYLES, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/u);
});

test("114-1 a build carries its version by content, says what the compiler said, and stops on interface words that are missing", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-words-"));
  try {
    const drafts = new StudioDrafts(home, () => join(realpathSync(home), "projects", "personal")), { build_uuid, plugin_uuid } = await drafts.create("Reading {list}");
    const folder = drafts.folders(build_uuid).draft, build = () => drafts.build(build_uuid);
    const first = await build();
    assert.deepEqual(first.errors, [], "a new draft builds as it is, also with a brace in its name");
    assert.equal(drafts.version(build_uuid), first.version);
    assert.equal((await build()).version, first.version, "the same draft built again is the same version");
    writeFileSync(join(folder, "src/index.ts"), "export default { async start() { return {}; }, };\nexport const changed = 1;\n");
    assert.notEqual((await build()).version, first.version);

    const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
    assert.equal(manifest.name, "Reading {list}");
    // A language called by its region alone is found by no interface, so its author is told while it still builds.
    const words = JSON.parse(readFileSync(join(folder, "locales/en.json"), "utf8"));
    writeFileSync(join(folder, "locales/zh-CN.json"), JSON.stringify({ ...words, locale: "zh-CN" }));
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({ ...manifest, ui: { ...manifest.ui, locales: { ...manifest.ui.locales, available: ["en", "zh-CN"] } } }));
    const named = await build();
    assert.deepEqual([named.errors, named.warnings.filter(({ code }) => code === "interface_text").map(({ file }) => file)], [[], ["locales/zh-CN.json"]]);
    writeFileSync(join(folder, "manifest.json"), JSON.stringify({ ...manifest, summary: "x", summary_text: { key: `${plugin_uuid}.summary` } }));
    const missing = await build();
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some(item => item.code === "interface_text" && item.text_key === "workbench.plugin-studio.error.interface-text" && item.detail?.includes(`${plugin_uuid}.summary`)), JSON.stringify(missing.errors));
    assert.equal(drafts.version(build_uuid), null, "a build with errors is no version to check");

    writeFileSync(join(folder, "src/index.ts"), "export default {\n  async start( { return {}; },\n};\n");
    const broken = (await build()).errors.find(item => item.code === "compile");
    assert.ok(broken?.detail && !broken.detail.includes(home), JSON.stringify(broken));
    assert.equal(broken.file, "src/index.ts");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("114-1 a new draft names itself in its own words", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-named-"));
  try {
    const drafts = new StudioDrafts(home, () => join(realpathSync(home), "projects", "personal")), { build_uuid, plugin_uuid } = await drafts.create("书单");
    const folder = drafts.folders(build_uuid).draft;
    assert.deepEqual(JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")).name_text, { key: `${plugin_uuid}.name` });
    assert.equal(JSON.parse(readFileSync(join(folder, "locales/en.json"), "utf8")).messages[`${plugin_uuid}.name`], "书单");
    assert.deepEqual((await drafts.build(build_uuid)).errors, []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("decision 155: the build says where the person's Assistant is left out, and nothing where an action is open or a decision is the person's", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-open-"));
  try {
    const drafts = new StudioDrafts(home, () => join(realpathSync(home), "projects", "personal")), { build_uuid } = await drafts.create("Units"), file = join(drafts.folders(build_uuid).draft, "manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as object;
    const told = async (audiences?: string[] | null) => {
      const action = { title: "Convert", description: "Convert a length", kind: "query", effect: "read", scope: "project", ...(audiences ? { audiences } : {}), permissions: [], subject_kinds: [], input_schema: { type: "object", properties: {} } };
      writeFileSync(file, JSON.stringify({ ...manifest, actions: audiences === null ? [] : [{ capability_id: "units.convert", operation: "query", action }] }));
      return (await drafts.build(build_uuid)).warnings.filter(({ code }) => code === "assistant_left_out").map(({ text }) => text);
    };
    assert.match((await told(["user"])).join(), /^Only the person can use units\.convert/u);
    assert.match((await told(null)).join(), /^The page is all there is/u);
    assert.deepEqual([await told(), await told(["user", "agent"]), await told(["agent"])], [[], [], []]);
    assert.deepEqual(drafts.description(build_uuid)!.manifest.actions![0]!.action.audiences, ["agent"]);
    const own = (capability_id: string, more: object) => ({ capability_id, operation: "command", action: { audiences: ["user"], ...more } });
    const asked = [own("a.approve", { requires_trusted_decision: true, trusted_decision_request: { capability_id: "a.pending" } }), own("a.pending", {}), own("a.reply", { thread_source: { role: "reply", subject_kind: "note" } }),
      own("a.take", { intake: { intake_id: "take", item_kind: "code", accepts: [{ kind: "code_root" }] } }), own("a.part", { input_type: "platform.part" })];
    assert.deepEqual(outOfReach({ actions: asked, ui: { contributions: [] } } as never), [], "what the platform asks for, and a decision with what it is made from, are the person's");
    assert.match(outOfReach({ actions: [...asked, own("a.jot", { intake: { intake_id: "jot", item_kind: "note" } })], ui: { contributions: [] } } as never).join(), /^Only the person can use a\.jot:/u);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
