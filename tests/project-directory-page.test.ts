import assert from "node:assert/strict";
import test from "node:test";

import { directoryPage } from "@molis-ai/molis-work-app-local-host/testing";

const DEFAULT_OUTPUT = "workspace-output-0123456789abcdef01234567";

// The settings page's route answers projects.directories.get@1 plus this drawing half; it is page-only, not an action contract.
test("the drawing half names the project's default location and whether it is made, as the route read them", () => {
  assert.deepEqual(directoryPage({ workspace_id: DEFAULT_OUTPUT, made: false }), { default_output_id: DEFAULT_OUTPUT, default_output_made: false });
  assert.deepEqual(directoryPage({ workspace_id: DEFAULT_OUTPUT, made: true }), { default_output_id: DEFAULT_OUTPUT, default_output_made: true });
});

test("the drawing half lists the folders a tool brought in only when there are some, as a copy", () => {
  const brought = ["ws-tool"];
  const page = directoryPage({ workspace_id: DEFAULT_OUTPUT, made: true, tool_brought_ids: brought });
  assert.deepEqual(page, { default_output_id: DEFAULT_OUTPUT, default_output_made: true, tool_brought_ids: ["ws-tool"] });
  assert.notEqual(page.tool_brought_ids, brought, "the route's list is copied, not handed on");
  assert.deepEqual(Object.keys(directoryPage({ workspace_id: DEFAULT_OUTPUT, made: true, tool_brought_ids: [] })).sort(), ["default_output_id", "default_output_made"]);
});
