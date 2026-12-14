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
    assert.deepEqual(commandToolchains, [join(home, ".nvm", "versions", "node", "v24"), join(home, ".local")],
      "the parent of each bin entry; not home itself, a system prefix, a .git tree, a relative or a missing entry");
    assert.deepEqual(commandCaches, [join(home, ".npm"), join(home, ".cargo", "registry")], "only the caches that exist");
    assert.deepEqual(commandDirectories({ path: undefined, storageRoot: store, home: join(scratch, "nobody"), platform: "darwin" }),
      { commandToolchains: [], commandCaches: [] });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
