import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";

import { simulatedPrincipal } from "./fixtures/principals.js";
/**
 * Serial project or Home operations wait for each other. An action that waits on a model inside its handler must run
 * beside that queue (and commit only against what it read), or one slow reply stalls every other operation.
 * Exceptions are listed with the reason they may stay serial.
 */
const SERIAL_BY_DESIGN: Record<string, string> = {};
const configurationOnly = (id: string) => id.startsWith("scenes.enable:");

test("every action that waits on a model runs beside the serial queue unless it is listed with a reason", async () => {
  const home = await mkdtemp(join(tmpdir(), "action-model-scheduling-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "a.sqlite"), projectId: "a" });
  const found = new Map<string, string | undefined>();
  try {
    for (const audience of ["user", "agent", "workflow", "mcp", "plugin"] as const) {
      for (const [project, reference] of [["a", ref], [null, undefined]] as const) {
        for (const view of await host.inspectActions({ actor_id: "web-user", project_id: project, audience, principal: simulatedPrincipal(audience, "web-user"), permissions: [] }, reference)) {
          if ((view.action.execution?.cost === "metered" || view.capability_id === "feed.sources.sync" || view.action.permissions.some(permission => permission === "model:invoke" || permission === "functions:invoke")) && !configurationOnly(view.capability_id)) {
            assert.equal(view.action.execution?.cost, "metered", `${view.capability_id} must disclose its model use`);
            found.set(`${view.capability_id}`, view.action.scheduling);
          }
        }
      }
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
  assert.ok(found.size >= 10, "the directory must actually contain the model actions");
  const serial = [...found].filter(([, scheduling]) => scheduling !== "concurrent").map(([id]) => id).sort();
  assert.deepEqual(serial, Object.keys(SERIAL_BY_DESIGN).sort());
  assert.equal(found.get("images.jobs.start"), "concurrent", "Runtime background acceptance uses a concurrent model-authorized action");
});

test("real Native AI declarations reach the plugin capability catalog as metered", async () => {
  // The catalog a plugin, the assistant and MCP read is the action directory itself: what any audience is shown of an action.
  const home = await mkdtemp(join(tmpdir(), "native-execution-policy-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin" });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "a.sqlite"), projectId: "a" });
  try {
    for (const audience of ["user", "agent", "workflow", "mcp", "plugin"] as const) {
      const views = await host.inspectActions({ actor_id: "web-user", project_id: "a", audience, permissions: [], principal: simulatedPrincipal(audience) }, ref);
      for (const id of ["pages.ai", "pages.generate", "form.questions.draft", "dataset.columns.ai", "lingguang.conversation.message", "cognia.knowledge.query", "images.jobs.start"]) {
        const entries = views.filter(item => item.capability_id === id); assert.ok(entries.length, `${id} for ${audience}`);
        for (const entry of entries) assert.equal(entry.action.execution?.cost, "metered", `${id} for ${audience}`);
      }
      const history = views.filter(item => item.capability_id === "images.jobs.get"); assert.ok(history.length, `images.jobs.get for ${audience}`);
      for (const entry of history) assert.notEqual(entry.action.execution?.cost, "metered");
    }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});
