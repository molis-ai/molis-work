import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertCodeRoots, closePluginStudioSandbox, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch, pluginStudioSandboxFor } from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_STUDIO_HOME_TABLES, StudioDrafts } from "@molis-ai/molis-work-plugin-studio";
import { registerHomeTables } from "@molis-ai/molis-work-storage";
import { writeHandbookPlugin } from "./fixtures/handbook-plugin.js";

registerHomeTables(PLUGIN_STUDIO_HOME_TABLES);

// The development handbook is all a member of the Studio has to go by, so what it shows as a whole plugin is one: taken from the chapter as
// it is written, it builds without a warning, starts, and its page and actions work.
test("114-1 the handbook's complete plugin builds as it is written and runs in the Studio's sandbox", { timeout: 60_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-handbook-"))), data = realpathSync(mkdtempSync(join(tmpdir(), "molis-studio-handbook-data-")));
  mkdirSync(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  const host = new ExtensionHost({ launch: process.platform === "win32" ? { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY } : await extensionHostLaunch(roots), silenceMs: 5_000 });
  const sandbox = pluginStudioSandboxFor(home, { extensionHost: async () => host, dataRoot: data }), drafts = new StudioDrafts(home, () => join(home, "projects", "personal"));
  t.after(async () => { await closePluginStudioSandbox(home); await host.stop(); for (const folder of [home, data]) rmSync(folder, { recursive: true, force: true }); });

  const draft = await drafts.create("Reading list"), folders = drafts.folders(draft.build_uuid);
  writeHandbookPlugin(folders.draft, draft.plugin_uuid);
  const built = await drafts.build(draft.build_uuid);
  assert.deepEqual([built.errors, built.warnings], [[], []]);
  assert.deepEqual(drafts.description(draft.build_uuid)!.manifest.actions!.map(({ action }) => action.audiences), [["user", "agent"], ["user", "agent"]], "what it says nothing of is open to the Assistant too");

  const of = { build_uuid: draft.build_uuid, plugin_uuid: draft.plugin_uuid, build: folders.build, locale: "en" }, call = async (capability_id: string, input: object) => sandbox.invoke(of, { capability_id: `reading.books.${capability_id}`, input });
  assert.equal((await sandbox.preview(of)).ok, true);
  assert.deepEqual((await call("list", {})).output, { books: [], next_cursor: null });
  assert.equal((await call("add", { title: " " })).error?.code, "actions.input_invalid");
  for (let at = 1; at <= 31; at++) assert.equal((await call("add", { title: `Book ${at}` })).ok, true);
  type List = { books: { title: string }[]; next_cursor: string | null };
  const first = (await call("list", {})).output as List, rest = (await call("list", { cursor: first.next_cursor })).output as List;
  assert.equal(first.books.length, 30);
  assert.equal(rest.next_cursor, null);
  assert.equal(new Set([...first.books, ...rest.books].map(({ title }) => title)).size, 31, "every book once, over two pages");
});
