import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandCaches } from "@molis-ai/molis-work-service-agent-host/testing";

// Decision 99 ⑧: sandboxed commands read and run the whole disk; beyond their workspace and temporary directory they write only
// the package managers' caches that exist — never home itself, the Host's store, or anything on the PATH.
test("sandboxed commands may write the existing package caches, never home, the store or a PATH entry", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "command-caches-")));
  try {
    const home = join(scratch, "home"), store = join(scratch, "store");
    for (const dir of [store, join(home, ".npm"), join(home, ".cargo", "registry")]) mkdirSync(dir, { recursive: true });
    assert.deepEqual(commandCaches({ path: "/usr/bin:/bin", storageRoot: store, home, platform: "linux" }).commandCaches,
      [join(home, ".npm"), join(home, ".cargo", "registry")], "only the caches that exist");
    assert.deepEqual(commandCaches({ path: undefined, storageRoot: store, home: join(scratch, "nobody"), platform: "darwin" }), { commandCaches: [] });
    // pnpm keeps its global programs in its home and its download store below it: only the store is a cache, and nothing on the
    // PATH is ever writable — not a cache that is a PATH entry, holds one or sits in one.
    const pnpmHome = join(home, ".local", "share", "pnpm"), pnpmStore = join(pnpmHome, "store");
    for (const dir of [pnpmStore, join(home, ".npm", "bin")]) mkdirSync(dir, { recursive: true });
    assert.ok(commandCaches({ path: "/usr/bin", storageRoot: store, home, platform: "linux" }).commandCaches.includes(pnpmStore));
    const onPath = commandCaches({ path: [pnpmHome, pnpmStore, join(home, ".npm", "bin")].join(":"), storageRoot: store, home, platform: "linux" });
    assert.ok(![pnpmHome, pnpmStore, join(home, ".npm")].some(dir => onPath.commandCaches.includes(dir)));
    // P1-01: uncreated PATH entries below a cache and case-folded macOS PATH entries still block the cache.
    const darwinCache = join(home, "Library", "Caches", "pnpm");
    mkdirSync(darwinCache, { recursive: true });
    const missingBin = join(home, ".npm", "future-bin");
    const loweredDarwin = join(home, "library", "caches", "pnpm");
    const blocked = commandCaches({ path: [missingBin, loweredDarwin].join(":"), storageRoot: store, home, platform: "darwin" });
    assert.ok(!blocked.commandCaches.includes(join(home, ".npm")), "non-existent PATH child still blocks ~/.npm");
    assert.ok(!blocked.commandCaches.includes(darwinCache), "case-folded macOS PATH entry still blocks Library/Caches/pnpm");
    // C-03 P1-2: cache symlinks resolving into Work C-03 `.key` directories or NTFS stream paths are never writable.
    const keyHome = join(scratch, "key-home");
    const keyDir = join(scratch, "tls.key");
    const adsDir = join(scratch, ".env::$DATA");
    mkdirSync(keyHome, { recursive: true });
    mkdirSync(keyDir, { recursive: true });
    mkdirSync(adsDir, { recursive: true });
    symlinkSync(keyDir, join(keyHome, ".npm"));
    symlinkSync(adsDir, join(keyHome, ".cargo"));
    mkdirSync(join(adsDir, "registry"), { recursive: true });
    const refusedCaches = commandCaches({ path: "/usr/bin:/bin", storageRoot: store, home: keyHome, platform: "linux" });
    assert.deepEqual(refusedCaches.commandCaches, [], "symlinks to .key and .env::$DATA directories must be excluded from writable caches");
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
