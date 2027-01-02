import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openImagesDatabase } from "./fixtures/plugin-home-stores.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/materials";
import { PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL } from "@molis-ai/molis-work-plugin-runtime";
import { openSqliteConnection, readSqliteStore } from "@molis-ai/molis-work-storage";
import { ZipWriter } from "../apps/local-host/dist/zip-writer.js";
import { dataDoor, unpacked, unzipSync } from "./fixtures/data-out.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { library, money, moves, ONCE, SPENT, using, V2 } from "./fixtures/studio-money.js";

// Batch 114-4 (decision 70: an export holds the plugin's data whole): what a person gets when they take a plugin's data out. Who may not, and what is
// never in it, is tests/security-invariants-plugin-data.test.ts.

const slow = { timeout: 240_000 };
/** All of it, integers beyond what a number holds included. */
const held = (file: string) => readSqliteStore(file, db => JSON.stringify((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(({ name }) => { const rows = db.prepare(`SELECT * FROM "${name}"`); rows.setReadBigInts(true); return [name, rows.all()]; }), (_key, value: unknown) => typeof value === "bigint" ? `${value}n` : value));
const sql = (file: string, work: (db: ReturnType<typeof openSqliteConnection>) => void) => { const db = openSqliteConnection(file); try { work(db); } finally { db.close(); } };

test("114-4 a self-made and a built-in plugin come out alike: every row exactly and as a sheet, what is kept by key, the files, and the person's own library as it was", slow, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, file = library(f.home, id), door = dataDoor(f);
  sql(file, db => {
    db.exec("CREATE TABLE odd (n INTEGER, s TEXT, b BLOB, e TEXT); CREATE VIRTUAL TABLE found USING fts5(words); CREATE VIEW seen AS SELECT * FROM entries");
    db.prepare("INSERT INTO odd VALUES (?, ?, ?, NULL)").run(9007199254740993n, '=HYPERLINK("http://x","y")', Buffer.from([1, 2, 3]));
    db.prepare("INSERT INTO odd VALUES (-5, ?, NULL, '')").run('one, "two"\nthree 日本');
    db.prepare("INSERT INTO odd VALUES (1, '-12.5', NULL, '{\"base64\":\"AQI=\"}')").run();
    db.prepare("INSERT INTO found VALUES ('kept words')").run();
    db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL);
    db.prepare("INSERT INTO plugin_private_values (install_id, item_key, item_value) VALUES (?, 'view', '{\"by\":\"day\"}')").run(id);
  });
  mkdirSync(join(f.home, "projects", PERSONAL_SPACE_PROJECT_ID, "plugin-files", id, "receipts/五月"), { recursive: true });
  writeFileSync(join(f.home, "projects", PERSONAL_SPACE_PROJECT_ID, "plugin-files", id, "receipts/五月/车票.txt"), "ticket");
  const before = held(file), { body: { places, unopened } } = await door.places(id);
  assert.deepEqual([places.map(({ project_id, rows, files, earlier, unread }) => [project_id, rows, files, earlier, unread]), unopened], [[[PERSONAL_SPACE_PROJECT_ID, SPENT.length + 3 + 1 + 1, 1, undefined, undefined]], undefined]);
  const { made, file: zip } = await door.out({ plugin_id: id, spaces: [PERSONAL_SPACE_PROJECT_ID] });
  assert.match(made.filename, /^Money \d{4}-\d\d-\d\d\.zip$/u);
  assert.deepEqual([made.rows, made.files, made.places, made.unread, made.left_out], [SPENT.length + 5, 1, 1, [], 0]);
  const [space] = zip.about.spaces, at = space!.folder;
  assert.deepEqual(space!.tables.map(({ table, rows }) => [table, rows]), [["entries", SPENT.length], ["found", 1], ["odd", 3]], "no table of the platform's, no view and nothing behind the index");
  assert.deepEqual(zip.names, ["about.json", ...["data/entries.jsonl", "data/found.jsonl", "data/odd.jsonl", "data/values.jsonl", "entries.csv", "files/receipts/五月/车票.txt", "found.csv", "odd.csv"].map(name => `${at}/${name}`)].sort());
  assert.deepEqual(zip.rows(`${at}/data/entries.jsonl`), SPENT.map(([entry, title, amount, note]) => ({ id: entry, title, amount, note })));
  assert.deepEqual(zip.rows(`${at}/data/odd.jsonl`), [{ n: { integer: "9007199254740993" }, s: '=HYPERLINK("http://x","y")', b: { base64: "AQID" }, e: null }, { n: -5, s: 'one, "two"\nthree 日本', b: null, e: "" }, { n: 1, s: "-12.5", b: null, e: '{"base64":"AQI="}' }], "a text that looks like a mark stays a text");
  assert.equal(zip.text(`${at}/odd.csv`), '\ufeffn,s,b,e\r\n9007199254740993,"\'=HYPERLINK(""http://x"",""y"")",[3 bytes],\r\n-5,"one, ""two""\nthree 日本",,\r\n1,-12.5,,"{""base64"":""AQI=""}"\r\n', "no formula runs in a sheet, and a number stays one");
  assert.deepEqual(zip.rows(`${at}/data/values.jsonl`), [{ key: "view", value: '{"by":"day"}' }]);
  assert.equal(zip.text(`${at}/files/receipts/五月/车票.txt`), "ticket");
  assert.equal(held(file), before, "what they keep is as it was");

  const images = builtinPluginUuid("images");
  await addProjectPlugin(f.web, PERSONAL_SPACE_PROJECT_ID, images);
  const db = openImagesDatabase(f.home, PERSONAL_SPACE_PROJECT_ID);
  try { db.prepare(`INSERT INTO jobs (id,request_id,input_hash,connection_id,connection_name,api_format,model,prompt,size,aspect_ratio,status,images_json,error,created_at) VALUES ('job','request','digest','service','Test','openai-images','test','a boat','auto','1:1','completed','[]','','2027-01-02T00:00:00.000Z')`).run(); } finally { db.close(); }
  const shipped = (await door.out({ plugin_id: images, spaces: [PERSONAL_SPACE_PROJECT_ID] })).file, [there] = shipped.about.spaces;
  assert.equal((shipped.rows(`${there!.folder}/data/jobs.jsonl`)[0] as { prompt: string }).prompt, "a boat");
});

test("114-4 each chosen space is a folder of its own, the others are not in the file, and names that fall together stay apart", slow, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, door = dataDoor(f), one = await f.project("Trip: May/June", [id]), two = await f.project("Trip: May/June", [id]), left = await f.project("Home", [id]);
  for (const [index, space] of [one, two, left].entries()) await h.installed(id, "money.add", { id: `p${index}`, title: "Ferry", amount: 9 }, space);
  assert.deepEqual((await door.places(id)).body.places.map(({ rows }) => rows).sort(), [1, 1, 1, SPENT.length]);
  const { made, file } = await door.out({ plugin_id: id, spaces: [one.project_id, two.project_id, one.project_id] });
  assert.equal(made.places, 2, "one named twice is one");
  assert.deepEqual(file.about.spaces.map(({ folder, project_id, name }) => [folder, project_id, name]), [["Trip_ May_June", one.project_id, "Trip: May/June"], ["Trip_ May_June (2)", two.project_id, "Trip: May/June"]]);
  assert.deepEqual(file.about.spaces.map(({ folder }) => (file.rows(`${folder}/data/entries.jsonl`) as { id: string }[]).map(row => row.id)), [["p0"], ["p1"]]);
});

test("114-4 an earlier version's table of which every row came along is left out and said, unless it is asked for; one of which a row is missing is always in", slow, async t => {
  const h = await using(t), id = h.draft.plugin_uuid, { f } = h, door = dataDoor(f), spaces = [PERSONAL_SPACE_PROJECT_ID];
  const { code, manifest } = money({ schema: V2, table: "entries_2", partition: { moved: [ONCE] }, start: moves() });
  await h.built("Money", code, manifest, {}, h.draft);
  await h.install((await h.drafts.package(h.draft.build_uuid)).bundle);
  await h.installed(id, "money.list");
  const [place] = (await door.places(id)).body.places;
  assert.deepEqual([place!.rows, place!.earlier], [SPENT.length, SPENT.length]);
  const { made, file } = await door.out({ plugin_id: id, spaces }), [space] = file.about.spaces;
  assert.deepEqual([made.rows, made.left_out, space!.tables.map(({ table }) => table), space!.left_out], [SPENT.length, SPENT.length, ["entries_2"], [{ table: "entries", rows: SPENT.length }]]);
  const whole = await door.out({ plugin_id: id, spaces, earlier: true });
  assert.deepEqual([whole.made.rows, whole.made.left_out, whole.file.about.spaces[0]!.tables.map(({ table }) => table)], [2 * SPENT.length, 0, ["entries", "entries_2"]]);
  sql(library(f.home, id), db => { db.prepare("INSERT INTO entries (id, title, amount) VALUES ('late', 'Night boat', 24)").run(); });
  const held = await door.out({ plugin_id: id, spaces });
  assert.deepEqual([held.made.left_out, held.file.about.spaces[0]!.tables.map(({ table }) => table)], [0, ["entries", "entries_2"]], "a row that is nowhere else is not left behind without a word");
});

/** A plugin with so many rows more than the first ones. */
async function full(t: TestContext, rows: number) {
  const h = await using(t), id = h.draft.plugin_uuid;
  sql(library(h.f.home, id), db => { db.exec("BEGIN"); const add = db.prepare("INSERT INTO entries (id, title, amount, note) VALUES (?, ?, ?, ?)"); for (let index = 0; index < rows; index += 1) add.run(`x${index}`, `Entry ${index}`, index, "a note that says something about it"); db.exec("COMMIT"); });
  return { h, id, door: dataDoor(h.f), waiting: () => { const parent = tmpdir(), own = readdirSync(parent).filter(name => name.startsWith("molis-work-data-export-")); return own.flatMap(name => readdirSync(join(parent, name)).map(file => join(parent, name, file))); } };
}

test("114-4 thirty thousand rows are told of as they go, and one that is stopped leaves no file and nothing on the Shelf", slow, async t => {
  const { h, id, door, waiting } = await full(t, 30_000), spaces = [PERSONAL_SPACE_PROJECT_ID], before = new Set(waiting()), fresh = () => waiting().filter(file => !before.has(file));
  const { progress, made } = await door.take({ plugin_id: id, spaces });
  assert.equal(made?.rows, 30_000 + SPENT.length);
  assert.ok(progress.length > 20 && progress.every((part, index) => index === 0 || part >= progress[index - 1]!) && progress.at(-1) === 1, `${progress.length} steps, and never back`);
  assert.equal(unpacked(await door.onShelf(made.shelf_item_id!)).rows(`${unpacked(await door.onShelf(made.shelf_item_id!)).about.spaces[0]!.folder}/data/entries.jsonl`).length, 30_000 + SPENT.length);
  const shelf = async () => ((await (await h.f.request("/api/platform/shelf/")).json()) as { materials: unknown[] }).materials.length, there = await shelf(), stop = new AbortController();
  const response = await door.post("export", { plugin_id: id, spaces }, { signal: stop.signal }), reader = response.body!.getReader();
  await reader.read();
  stop.abort();
  await assert.rejects(reader.read(), { name: "AbortError" });
  for (let turn = 0; fresh().length && turn < 100; turn += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual([fresh(), await shelf()], [[], there]);
});

test("114-4 one too large for the Shelf waits for the page that asked, is fetched whole once, and is gone then", slow, async t => {
  const { h, id, door, waiting } = await full(t, 0), before = new Set(waiting()), folder = join(h.f.home, "projects", PERSONAL_SPACE_PROJECT_ID, "plugin-files", id);
  mkdirSync(folder, { recursive: true });
  // What does not get smaller in an archive.
  const film = Buffer.alloc(MATERIAL_FILE_MAX_BYTES + 1_000_000); let seed = 1; for (let index = 0; index < film.length; index += 4) { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; film.writeInt32LE(seed, index); }
  writeFileSync(join(folder, "film.bin"), film);
  const { made } = await door.take({ plugin_id: id, spaces: [PERSONAL_SPACE_PROJECT_ID] });
  assert.ok(made?.file_id && !made.shelf_item_id && made.size_bytes > MATERIAL_FILE_MAX_BYTES);
  const path = `${door.door}/file/${made.file_id}`, half = new AbortController(), cut = await h.f.request(path, { signal: half.signal });
  await cut.body!.getReader().read(); half.abort();
  let whole = await h.f.request(path);
  for (let turn = 0; whole.status !== 200 && turn < 100; turn += 1) { await new Promise(resolve => setTimeout(resolve, 50)); whole = await h.f.request(path); }
  assert.equal(whole.headers.get("content-disposition"), `attachment; filename*=UTF-8''${encodeURIComponent(made.filename)}`);
  const zip = unpacked(new Uint8Array(await whole.arrayBuffer()));
  assert.ok(Buffer.from(zip.bytes(`${zip.about.spaces[0]!.folder}/files/film.bin`)).equals(film));
  for (let turn = 0; waiting().some(file => !before.has(file)) && turn < 100; turn += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(waiting().filter(file => !before.has(file)), []);
  assert.equal((await h.f.request(path)).status, 404);
});

test("114-4 what cannot be read is named, and everything else comes out", slow, async t => {
  const { h, id, door } = await full(t, 20_000), file = library(h.f.home, id), spaces = [PERSONAL_SPACE_PROJECT_ID];
  sql(file, db => { db.exec("CREATE TABLE fine (id TEXT); INSERT INTO fine VALUES ('whole'); PRAGMA wal_checkpoint(TRUNCATE)"); });
  const bytes = readFileSync(file), page = bytes.readUInt16BE(16), pages = bytes.length / page;
  // Some pages in the middle of the large table.
  for (let index = Math.floor(pages / 2); index < Math.floor(pages / 2) + 8; index += 1) bytes.fill(0xff, index * page, (index + 1) * page);
  await h.f.host.withProject((await h.f.personal()).reference, () => undefined);
  writeFileSync(file, bytes);
  const { made, file: zip } = await door.out({ plugin_id: id, spaces }), [space] = zip.about.spaces, table = space!.tables.find(one => one.table === "entries");
  assert.equal(made.unread.length, 1);
  assert.deepEqual([made.unread[0]!.kind, made.unread[0]!.name, table?.broke_off], ["table", "entries", true]);
  assert.ok(table!.rows > 0 && table!.rows < 20_000 && zip.rows(`${space!.folder}/data/entries.jsonl`).length === table!.rows, `${table!.rows} rows came out`);
  assert.deepEqual(zip.rows(`${space!.folder}/data/fine.jsonl`), [{ id: "whole" }]);
});

test("114-4 the archive is one any computer opens: empty and large entries, names in any script, and more of them than the old form counts", slow, async t => {
  const folder = mkdtempSync(join(tmpdir(), "zip-writer-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const write = async (name: string, fill: (zip: ZipWriter) => Promise<void>) => { const path = join(folder, name), file = await open(path, "wx"); try { const zip = new ZipWriter(file, () => new Date(2027, 0, 2, 3, 4, 6)); await fill(zip); await zip.end(); } finally { await file.close(); } return path; };
  const few = await write("few.zip", async zip => {
    await zip.add("空.txt", []);
    await zip.add("a/b.txt", ["one ", Buffer.from("two")]);
    await assert.rejects(zip.add("broken.txt", (function* () { yield "half"; throw new Error("gone"); })()), /gone/u);
    await zip.add("large.txt", (function* () { for (let index = 0; index < 2_000; index += 1) yield "x".repeat(4_096); })());
  });
  const files = unzipSync(readFileSync(few));
  assert.deepEqual(Object.entries(files).map(([name, bytes]) => [name, bytes.length]), [["空.txt", 0], ["a/b.txt", 7], ["large.txt", 2_000 * 4_096]]);
  const many = await write("many.zip", async zip => { for (let index = 0; index < 65_600; index += 1) await zip.add(`${index}.txt`, [String(index)]); });
  for (const path of [few, many]) assert.match(execFileSync("python3", ["-I", "-c", "import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nprint(z.testzip(), len(z.namelist()), z.read(z.namelist()[-1])[:8])", path], { encoding: "utf8" }), path === few ? /^None 3 / : /^None 65600 b'65599'/);
});
