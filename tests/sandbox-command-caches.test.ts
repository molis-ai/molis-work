import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
