import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareProbe, root, run } from "./fixtures/probe-repository.js";

test("129-2 the shipped and installed probe read, refresh and withdraw the same isolated views", { timeout: 600_000 }, () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "probe-page-"));
  try {
    const { repository } = prepareProbe(scratch);
    const first = "<b>Notebook</b>", both = [first, "Second"];
    for (const mode of ["shipped", "installed"]) {
      const home = path.join(scratch, mode);
      mkdirSync(home);
      const stdout = run(mode === "shipped" ? repository : root, process.execPath,
        ["tests/fixtures/probe-lifecycle.mjs", mode, scratch, "--page"], home);
      const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
      assert.deepEqual(result, { initial: [first], refreshed: both, side: both }, mode);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
