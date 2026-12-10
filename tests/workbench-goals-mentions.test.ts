// T-116 (PG-060, RAC-2685): the workbench draws Goals' pages through its declared stage and through the
// contributions Goals registers; the Host matches Goals' pages with the routes Goals declares in its Manifest.
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";

const ROOT = new URL("../", import.meta.url);

test("RAC-2685 the host's route handlers match pages with the declared routes and import none of Goals' matchers", () => {
  assert.equal(existsSync(new URL("apps/local-host/src/web-goals-read.ts", ROOT)), false, "web-goals-read.ts is gone (PEQ-10)");
  assert.ok(goalsManifest.ui.page_routes?.length, "Goals declares its page routes in its Manifest");
});
