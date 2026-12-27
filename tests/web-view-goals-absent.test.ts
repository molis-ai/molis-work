import assert from "node:assert/strict";
import test from "node:test";
import { cachedMolisWorkWebView } from "@molis-ai/molis-work-app-local-host/testing";

// ac-trust N3 (review of T7+T3b, RAC-400) + PEQ-03/PEQ-07: the platform WebView itself carries no Goals fields and
// never calls Goals; Goals stage data is read only through declared stage reads when "goals" is among the shown plugins.

const options = { databasePath: "/nonexistent/project.sqlite", projectId: "project-one" };

test("RAC-400 a project without Goals draws a generic WebView with no Goals fields and does not read Goals", async () => {
  const view = cachedMolisWorkWebView(new Map(), options);
  assert.equal("goals" in view, false, "platform WebView carries no Goals list");
  assert.equal("snapshot" in view, false, "platform WebView carries no Goals BoardSnapshot");
});
