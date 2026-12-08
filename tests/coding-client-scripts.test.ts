import assert from "node:assert/strict";
import test from "node:test";
import { CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-coding";

// The client ships as script text (one bundled factory covering the workbench, directory, subtask and settings srcdoc frames).
// A stray character there breaks the whole page — every plugin, not just Coding — so the script must at least parse.
test("every Coding client script is valid JavaScript", () => {
  // The factory is embedded as an expression (and mounts settings when [data-coding-settings] is present).
  assert.doesNotThrow(() => new Function(`return (${CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT});`), "CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT does not parse");
  assert.match(CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT, /data-coding-settings/u, "settings mounts inside the unified workbench srcdoc factory");
});
