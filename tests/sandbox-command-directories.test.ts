import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandDirectories } from "@molis-ai/molis-work-service-agent-host/testing";

// Decision 98: what Work lets every sandboxed command use beyond its workspace — the toolchains on the PATH it hands over
// (read and run) and the package managers' caches (read and write) — never the home directory itself or anything the Host refuses.
test("sandboxed commands get the PATH's toolchain prefixes and the existing package caches, never home or a refused path", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "command-dirs-")));
  try {
    const home = join(scratch, "home"), store = join(scratch, "store");
    const nvm = join(home, ".nvm", "versions", "node", "v24", "bin"), local = join(home, ".local", "bin"), repo = join(scratch, "repo", ".git", "bin");
    for (const dir of [nvm, local, repo, store, join(home, "bin"), join(home, ".npm"), join(home, ".cargo", "registry")]) mkdirSync(dir, { recursive: true });
    const path = [nvm, local, join(home, "bin"), repo, "/usr/bin", "/bin", "relative/bin", join(scratch, "missing", "bin")].join(":");
    const { commandToolchains, commandCaches } = commandDirectories({ path, storageRoot: store, home, platform: "linux" });
    assert.deepEqual(commandToolchains, [join(home, ".nvm", "versions", "node", "v24"), join(home, ".local"), join(home, "bin")],
      "the parent of each bin entry, or the bin alone under home itself; no system prefix, .git tree, relative or missing entry");
    assert.deepEqual(commandCaches, [join(home, ".npm"), join(home, ".cargo", "registry")], "only the caches that exist");
    assert.deepEqual(commandDirectories({ path: undefined, storageRoot: store, home: join(scratch, "nobody"), platform: "darwin" }),
      { commandToolchains: [], commandCaches: [] });
    // The Host keeps toolchains and caches apart: a prefix holding a cache, or holding home, is narrowed to its bin.
    const cargo = join(home, ".cargo", "bin"), above = join(scratch, "bin");
    for (const dir of [cargo, above]) mkdirSync(dir, { recursive: true });
    const narrowed = commandDirectories({ path: [cargo, above, nvm].join(":"), storageRoot: store, home, platform: "linux" });
    assert.deepEqual(narrowed.commandToolchains, [cargo, above, join(home, ".nvm", "versions", "node", "v24")]);
    assert.ok(narrowed.commandCaches.includes(join(home, ".cargo", "registry")));
    // pnpm keeps its global programs in its home and its download store below it: only the store is a cache, and nothing on the
    // PATH is ever writable — not a cache that is a PATH entry, holds one or sits in one.
    const pnpmHome = join(home, ".local", "share", "pnpm"), pnpmStore = join(pnpmHome, "store");
    for (const dir of [pnpmStore, join(home, ".npm", "bin")]) mkdirSync(dir, { recursive: true });
    assert.ok(commandDirectories({ path: nvm, storageRoot: store, home, platform: "linux" }).commandCaches.includes(pnpmStore));
    const onPath = commandDirectories({ path: [pnpmHome, pnpmStore, join(home, ".npm", "bin")].join(":"), storageRoot: store, home, platform: "linux" });
    assert.ok(![pnpmHome, pnpmStore, join(home, ".npm")].some(dir => onPath.commandCaches.includes(dir)));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
