import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { readSqliteStore } from "@molis-ai/molis-work-storage";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person } from "./fixtures/home-sandbox.js";
import { type Press, pressed, presses, rowOf } from "./fixtures/plugin-replace-killed-process.js";
import { library, money, moves, ONCE, SPENT, using, V2 } from "./fixtures/studio-money.js";

// Batch 114-4 ③ (S-plugin-earlier-version): the process really ends, by SIGKILL, before each write that lasts as a version takes another one's place, as the person
// goes back, and as they clear what is left. Opened again it is wholly the one or the other, nothing of theirs is lost or there twice, and the press can be made again.

const CHILD = fileURLToPath(new URL("./fixtures/plugin-replace-killed-process.ts", import.meta.url)), AT_ONCE = 3, ALL = SPENT.map(([id]) => id);
const run = (...given: string[]) => new Promise<{ signal: string | null; stdout: string; stderr: string }>(done => {
  execFile(process.execPath, ["--import", "tsx", CHILD, ...given], (error, stdout, stderr) => done({ signal: (error as { signal?: string } | null)?.signal ?? null, stdout, stderr }));
});

/** A Home in which the second version is about to take the first one's place, or has. */
async function seeded(t: TestContext, press: Press) {
  const h = await using(t), id = h.draft.plugin_uuid, { code, manifest } = money({ schema: V2, table: "entries_2", partition: { moved: [ONCE] }, start: moves(), permissions: ["connections:use"] });
  await h.built("Money", code, manifest, {}, h.draft);
  const { bundle } = await h.drafts.package(h.draft.build_uuid), root = realpathSync(await mkdtemp(join(tmpdir(), "molis-plugin-killed-"))), file = join(root, "bundle.json");
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(file, JSON.stringify(bundle));
  if (press !== "replace") { await h.install(bundle); await h.installed(id, "money.list"); }
  await h.f.host.close();
  const copy = async (name: string) => { const to = join(root, name); await cp(h.f.home, to, { recursive: true }); return to; };
  return { id, bundle, file, copy };
}

for (const press of presses) test(`a process killed anywhere in a ${press} leaves it wholly the one or the other, with all that was there`, { timeout: 600_000 }, async t => {
  const { id, bundle, file, copy } = await seeded(t, press), whole = await run(await copy("whole"), id, press, "0", file);
  assert.equal(whole.signal, null, whole.stderr);
  const { moments } = JSON.parse(whole.stdout) as { moments: number };
  assert.ok(moments >= 1, `${moments} moments`);
  const look = async (at: number) => {
    const home = await copy(`at-${at}`), where = `killed before write ${at} of ${moments}`, killed = await run(home, id, press, String(at), file);
    // What the Host notes beside it is not the same number of writes each time: one that came to its end had fewer.
    if (killed.signal === null) { assert.ok((JSON.parse(killed.stdout || "{}") as { moments?: number }).moments! < at, `${where}: ${killed.stderr}`); return; }
    assert.equal(killed.signal, "SIGKILL", `${where}: ${killed.stderr}`);
    const f = await serveHomeRuntime(t, { homeDirectory: home }), personal = await f.personal(), client = f.host.actionClient(personal.reference), caller = { ...person(PERSONAL_SPACE_PROJECT_ID), permissions: ["money:read", "money:write"] };
    const packages = new PluginPackageStore(home), record = packages.record(id)!, rows = (table: string) => readSqliteStore(library(home, id), db => db.prepare(`SELECT id FROM ${table} ORDER BY id`).all().map(row => row.id));
    // What the record names can be read, what it does not name is no more than left over.
    packages.installed(record);
    if (record.previous) packages.bundleOf(id, record.previous.package_digest);
    const shown = await client.invoke(caller, { provider_id: id, capability_id: "money.list" }, {}) as { items: { id: string }[] };
    assert.deepEqual(shown.items.map(one => one.id), ALL.slice(0, 2), where);
    const second = (await rowOf(f, id)).permissions.some(({ permission }) => permission === "connections:use");
    if (second) assert.deepEqual(rows("entries_2"), ALL, where);
    // An agreement that was not written is not taken for given: the row asks for it.
    const row = await rowOf(f, id), held = f.host.permissions!.service.holdsService({ plugin_uuid: id, space: PERSONAL_SPACE_PROJECT_ID, permission: "connections:use", effect: "external_send" });
    if (second) assert.equal(held, row.unagreed_permissions === undefined, where);
    if (press !== "clear") assert.deepEqual(rows("entries"), ALL, where);
    else if (record.previous) assert.deepEqual(rows("entries"), ALL, `${where}: the way back is open`);
    // Pressed again, it comes to its end.
    const done = press === "clear" ? rows("entries").length === 0 && !record.previous : press === "back" ? record.went_back === "is" : second;
    if (!done) await (await pressed(f, id, press, bundle))();
    const settled = packages.record(id)!;
    assert.deepEqual(press === "clear" ? [settled.previous, rows("entries"), rows("entries_2")] : [settled.previous !== undefined, settled.went_back], press === "clear" ? [undefined, [], ALL] : [true, press === "back" ? "is" : undefined], where);
    if (!done) assert.deepEqual(readdirSync(join(home, "plugin-packages", id)).sort(), [settled.package_digest, settled.previous?.package_digest].filter(Boolean).sort(), `${where}: nothing is left over`);
    await f.host.close();
  };
  const waiting = Array.from({ length: moments }, (_, index) => index + 1);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let at = waiting.shift(); at !== undefined; at = waiting.shift()) await look(at); }));
});
