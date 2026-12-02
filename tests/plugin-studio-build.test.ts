import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { buildDraft, PLUGIN_STUDIO_HOME_TABLES, pluginStudioActionProvider, StudioDrafts, type StudioDraft } from "@molis-ai/molis-work-plugin-studio";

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
    assert.ok(result.warnings.some(warning => warning.file === "package.json" && warning.text.includes("postinstall")));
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

test("drafts are the person's: rows in home.db, files under the Studio's owner folder in the personal partition; five actions create, list, read, build and delete them", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-studio-home-"));
  const partition = join(realpathSync(home), "personal-space");
  try {
    const provider = pluginStudioActionProvider(home, () => partition);
    assert.deepEqual(provider.definitions.map(definition => [definition.capability_id, definition.action.scope]), [
      ["plugin_builder.drafts.create", "home"], ["plugin_builder.drafts.list", "home"], ["plugin_builder.drafts.get", "home"],
      ["plugin_builder.drafts.delete", "home"], ["plugin_builder.build", "home"]]);
    // Only the person deletes a draft until effect declarations tell a destructive call apart (113-3 W1-d).
    assert.deepEqual(provider.definitions.find(definition => definition.capability_id === "plugin_builder.drafts.delete")?.action.audiences, ["user"]);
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
    assert.deepEqual(await call(3, { build_uuid: draft.build_uuid }), { removed: true });
    assert.equal(existsSync(join(owner, "drafts", draft.build_uuid)), false);
    assert.equal(existsSync(join(owner, "builds", draft.build_uuid)), false);
    assert.deepEqual(await call(3, { build_uuid: draft.build_uuid }), { removed: false });
    await assert.rejects(call(2, { build_uuid: draft.build_uuid }), (error: { code?: string }) => error.code === "plugin_builder.draft_missing");
    assert.deepEqual(new StudioDrafts(home, () => partition).list(), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
