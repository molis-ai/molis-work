// JSON files with a version: one current format, and anything else is refused, never converted (zero migration, decision 70). Temporary
// directories only. What each owner does with a file at another version or a damaged one is in tests/security-invariants-versioned-file.test.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { assertVersionedFileWritable, readVersionedFile, type VersionedFile } from "@molis-ai/molis-work-storage";

interface Settings { readonly version: number; readonly name: string; readonly size?: number }

const SETTINGS: VersionedFile<Settings> = {
  version: 3, field: "version",
  parse: value => { if (typeof (value as Settings).size !== "number") throw new Error("no size"); return value as Settings; },
};

const directory = (t: TestContext) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-versioned-file-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
};
const place = (home: string, relative: string, value: unknown) => {
  const file = join(home, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  chmodSync(file, 0o600);
  return file;
};
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("a reader sees what the file is and converts nothing", t => {
  const home = directory(t);
  assert.deepEqual(readVersionedFile(SETTINGS, join(home, "none.json")), { status: "absent" });
  assert.deepEqual(readVersionedFile(SETTINGS, join(place(home, "in-the-way", ""), "none.json")), { status: "absent" }, "a file where its directory should be");
  for (const [name, found] of [["older.json", 2], ["newer.json", 4]] as const) {
    const file = place(home, name, { version: found, name: "a" }), before = sha256(file);
    assert.deepEqual(readVersionedFile(SETTINGS, file), { status: "other_version", found }, name);
    assert.equal(sha256(file), before, `${name} is read, never written`);
  }
  assert.deepEqual(readVersionedFile(SETTINGS, place(home, "bad.json", "{")), { status: "unreadable" });
  assert.deepEqual(readVersionedFile(SETTINGS, place(home, "bare.json", { name: "a" })), { status: "unreadable" });
  assert.deepEqual(readVersionedFile(SETTINGS, place(home, "refused.json", { version: 3, name: "a" })), { status: "unreadable" }, "the owner's parse refuses it");
  const current = place(home, "current.json", { version: 3, name: "a", size: 1 });
  assert.deepEqual(readVersionedFile(SETTINGS, current), { status: "current", value: { version: 3, name: "a", size: 1 } });
});

test("a write may replace only a current file or none: another version or a damaged one is refused with the file as it was", t => {
  const home = directory(t);
  assert.doesNotThrow(() => assertVersionedFileWritable(SETTINGS, join(home, "none.json")));
  assert.doesNotThrow(() => assertVersionedFileWritable(SETTINGS, place(home, "current.json", { version: 3, name: "a", size: 1 })));
  for (const [name, value, found] of [["older.json", { version: 1, name: "a" }, 1], ["newer.json", { version: 9 }, 9], ["bad.json", "{", 0]] as const) {
    const file = place(home, join("conf", name), value), before = sha256(file);
    assert.throws(() => assertVersionedFileWritable(SETTINGS, file, home),
      { code: "storage.schema_version_mismatch", details: { path: join("conf", name), found, expected: 3 },
        ...found === 0
          ? { text_key: "workbench.storage.error.format-unreadable", text_args: { store: join("conf", name) } }
          : { text_key: "workbench.storage.error.version-mismatch", text_args: { store: join("conf", name), found, expected: 3 } } }, name);
    assert.equal(sha256(file), before, name);
  }
  assert.deepEqual(readdirSync(join(home, "conf")).sort(), ["bad.json", "newer.json", "older.json"], "and nothing is left beside them");
});

test("malformed UTF-8 inside a JSON string cannot be saved over, but a real replacement character stays intact", t => {
  const home = directory(t);
  const value = { version: 3, name: "文字\uFFFD", size: 1 };
  const path = place(home, "draft.json", value);
  assert.deepEqual(readVersionedFile(SETTINGS, path), { status: "current", value });
  const damaged = Buffer.concat([Buffer.from('{"version":3,"name":"文字'), Buffer.of(0xff), Buffer.from('","size":1}')]);
  writeFileSync(path, damaged);
  assert.deepEqual(readVersionedFile(SETTINGS, path), { status: "unreadable" });
  assert.throws(() => assertVersionedFileWritable(SETTINGS, path, home), {
    code: "storage.schema_version_mismatch", details: { path: "draft.json", found: 0, expected: 3 },
    text_key: "workbench.storage.error.format-unreadable", text_args: { store: "draft.json" },
  });
  assert.deepEqual(readFileSync(path), damaged);
});
