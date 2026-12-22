// The storage package's answers about a path (62-4B-2a): a Home's key never refuses, where `canonicalHomePath` (opening a store) and the
// strict walk a write goes through do.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { canonicalHomePath, homeKey, isPathInsideRoot, realPathThroughExisting } from "@molis-ai/molis-work-storage";

function folder(t: TestContext): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "molis-real-paths-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "real"));
  symlinkSync(join(root, "real"), join(root, "link"));
  return root;
}

test("one Home has one key through a link, before its folder is made and after", t => {
  const root = folder(t), home = join(root, "link", "home");
  const before = homeKey(home);
  assert.equal(before, join(root, "real", "home"));
  mkdirSync(home);
  assert.equal(homeKey(home), before);
  assert.equal(homeKey(join(root, "real", "home", "..", "home")), before);
});

test("a key is made for what cannot be read: a path below a file, or a loop of links", t => {
  const root = folder(t);
  writeFileSync(join(root, "file"), "");
  symlinkSync(join(root, "loop"), join(root, "loop"));
  assert.equal(homeKey(join(root, "file", "home")), join(root, "file", "home"));
  assert.equal(homeKey(join(root, "loop")), join(root, "loop"));
  assert.throws(() => canonicalHomePath(join(root, "loop")), { code: "ELOOP" });
});

test("another letter case names the same Home on a disk that does not tell them apart", t => {
  const root = folder(t), home = join(root, "real", "CaseHome");
  mkdirSync(home);
  const typed = join(root, "real", "casehome");
  if (!existsSync(typed)) return t.skip("this disk tells letter cases apart");
  assert.equal(homeKey(typed), home);
  // The strict walk keeps the case that was typed, so its result is never compared with a key.
  assert.equal(realPathThroughExisting(typed), typed);
});

test("a key is made below a folder that cannot be entered, where the strict walk refuses", t => {
  if (process.getuid?.() === 0) return t.skip("root reads every folder");
  const root = folder(t), closed = join(root, "real", "closed");
  mkdirSync(closed);
  chmodSync(closed, 0);
  try {
    assert.equal(homeKey(join(root, "link", "closed", "home")), join(closed, "home"));
    assert.throws(() => canonicalHomePath(join(closed, "home")), { code: "EACCES" });
    assert.throws(() => realPathThroughExisting(join(closed, "home")), { code: "EACCES" });
  } finally { chmodSync(closed, 0o700); }
});

test("C-03 the walk a write goes through follows links and throws on anything but a path not made yet", t => {
  const root = folder(t);
  writeFileSync(join(root, "file"), "");
  symlinkSync(join(root, "loop"), join(root, "loop"));
  assert.equal(realPathThroughExisting(join(root, "link", "new", "file.txt")), join(root, "real", "new", "file.txt"));
  assert.throws(() => realPathThroughExisting(join(root, "file", "below")), { code: "ENOTDIR" });
  assert.throws(() => realPathThroughExisting(join(root, "loop")), { code: "ELOOP" });
});

test("C-03 dangling symlinks at leaf or parent segments fail closed in canonicalHomePath, realPathThroughExisting, and isPathInsideRoot", t => {
  const root = folder(t);
  const partition = join(root, "real", "partition");
  const outside = join(root, "outside");
  mkdirSync(partition, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "existing-file"), "data");

  // Leaf dangling symlink pointing outside the partition root.
  const leafLink = join(partition, "dangling-leaf");
  symlinkSync(join(outside, "authorized_keys"), leafLink);

  // Parent directory dangling symlink pointing outside the partition root.
  const parentLink = join(partition, "dangling-dir");
  symlinkSync(join(outside, "missing-dir"), parentLink);
  const childThroughParentLink = join(parentLink, "nested", "payload.txt");

  // Dangling symlink whose target traverses an existing regular file (ENOTDIR from realpath).
  const enotdirLink = join(partition, "dangling-enotdir");
  symlinkSync(join(outside, "existing-file", "child"), enotdirLink);

  // Dangling symlink pointing to a missing path inside the partition root still fails closed.
  const internalDangling = join(partition, "dangling-internal");
  symlinkSync(join(partition, "not-yet-created"), internalDangling);

  const forbidden = { code: "actions.forbidden", text_key: "common.error.forbidden" };
  for (const target of [leafLink, childThroughParentLink, internalDangling]) {
    assert.throws(() => canonicalHomePath(target), forbidden);
    assert.throws(() => realPathThroughExisting(target), forbidden);
    assert.equal(isPathInsideRoot(partition, target), false);
  }
  assert.throws(() => canonicalHomePath(enotdirLink), forbidden);
  assert.throws(() => realPathThroughExisting(enotdirLink), { code: "ENOTDIR" });
  assert.equal(isPathInsideRoot(partition, enotdirLink), false);

  // A normal non-existent path inside the partition still resolves and passes containment.
  const normalMissing = join(partition, "future", "file.txt");
  assert.equal(canonicalHomePath(normalMissing), normalMissing);
  assert.equal(realPathThroughExisting(normalMissing), normalMissing);
  assert.equal(isPathInsideRoot(partition, normalMissing), true);
});
