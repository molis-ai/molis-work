import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// docs/design/kit/build.mjs takes the shipped parts out of the built packages by name, and nothing else in the repository runs it: a part that
// is renamed or removed breaks it unseen. This runs it into a scratch folder. It does not compare with the committed kit.css and kit.js: those
// may lag behind the packages until the next prototype needs them (`build.mjs --check` tells).
test("the design kit script still finds every part it takes from the built packages", t => {
  const out = mkdtempSync(join(tmpdir(), "molis-design-kit-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  execFileSync(process.execPath, [fileURLToPath(new URL("../docs/design/kit/build.mjs", import.meta.url)), out], { stdio: ["ignore", "ignore", "pipe"] });
  assert.match(readFileSync(join(out, "kit.css"), "utf8"), /\.mw-process__line/);
  assert.match(readFileSync(join(out, "kit.js"), "utf8"), /window\.mwKitSprite = "/);
});
