import assert from "node:assert/strict";
import test from "node:test";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { resolvePluginActivation } from "@molis-ai/molis-work-plugin-runtime";

function manifest(input: {
  id: string;
  provides?: string[];
  requires?: Array<{ capability_id: string; optional?: boolean }>;
  inputs?: Array<{ port: string; type: string; version: number; optional?: boolean }>;
  outputs?: Array<{ port: string; type: string; version: number }>;
}): PluginManifest {
  const requires = (input.requires ?? []).map((requirement) => ({
    capability_id: requirement.capability_id,
    ...(requirement.optional === undefined ? {} : { optional: requirement.optional }),
    reason: "测试依赖",
  }));
  return {
    plugin_uuid: input.id,
    name: input.id,
    kind: "app",
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [],
    capabilities: {
      provides: input.provides ?? [],
    },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ports: {
      inputs: (input.inputs ?? []).map((port) => ({
        port: port.port,
        artifact_type_id: port.type,
        schema_version: port.version,
        ...(port.optional === undefined ? {} : { optional: port.optional }),
      })),
      outputs: (input.outputs ?? []).map((port) => ({
        port: port.port,
        artifact_type_id: port.type,
        schema_version: port.version,
      })),
    },
    ...(requires.length > 0 ? { requires } : {}),
  };
}

test("providers activate before the Plugins that require them", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({ id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", requires: [{ capability_id: "projects.read.v1" }] }),
      manifest({ id: "c11f5a02-6db0-417c-bb7d-d044d26829cc", provides: ["projects.read.v1"] }),
    ],
  });
  assert.deepEqual(resolution.order, ["c11f5a02-6db0-417c-bb7d-d044d26829cc", "4195638c-0ef3-4d89-9f95-e97baad5e8c8"]);
  assert.deepEqual(resolution.blocked, []);
  assert.deepEqual(resolution.diagnostics, []);
});

test("an unsatisfied required Capability blocks only its own Plugin and names the contract", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({ id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", requires: [{ capability_id: "projects.read.v1" }] }),
      manifest({ id: "4d58cf59-d69d-4fb8-8bfe-246a66520f93" }),
    ],
  });
  assert.deepEqual(resolution.blocked, ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"]);
  assert.deepEqual(resolution.order, ["4d58cf59-d69d-4fb8-8bfe-246a66520f93"]);
  const missing = resolution.diagnostics.find((item) => item.code === "plugin.capability_missing");
  assert.equal(missing?.plugin_id, "4195638c-0ef3-4d89-9f95-e97baad5e8c8");
  assert.equal(missing?.contract, "projects.read.v1");
});

test("an optional Capability degrades instead of blocking", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({
        id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
        requires: [{ capability_id: "git.workspace.v1", optional: true }],
      }),
    ],
  });
  assert.deepEqual(resolution.blocked, []);
  assert.deepEqual(resolution.order, ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"]);
  assert.equal(resolution.diagnostics[0]?.code, "plugin.capability_optional_missing");
});

test("Host-provided Capabilities satisfy requirements without adding an ordering edge", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({ id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", requires: [{ capability_id: "artifacts.read.v1" }] }),
    ],
    hostCapabilities: [{ capability_id: "artifacts.read.v1" }],
  });
  assert.deepEqual(resolution.order, ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"]);
  assert.deepEqual(resolution.diagnostics, []);
});

test("a different Capability ID or legacy @N suffix is an unsatisfied requirement, not a silent match", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({ id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", requires: [{ capability_id: "projects.write" }] }),
      manifest({ id: "c11f5a02-6db0-417c-bb7d-d044d26829cc", provides: ["projects.read"] }),
    ],
  });
  assert.deepEqual(resolution.blocked, ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"]);
  assert.equal(resolution.diagnostics[0]?.contract, "projects.write");

  const suffixed = resolvePluginActivation({
    manifests: [
      manifest({ id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", requires: [{ capability_id: "projects.read" }] }),
      manifest({ id: "c11f5a02-6db0-417c-bb7d-d044d26829cc", provides: ["projects.read@2"] }),
    ],
  });
  assert.deepEqual(suffixed.blocked, ["4195638c-0ef3-4d89-9f95-e97baad5e8c8"]);
  assert.equal(suffixed.diagnostics[0]?.contract, "projects.read");
});

test("a dependency cycle blocks its members with a named diagnostic and spares the rest", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({ id: "1a6a9aa2-dd86-4bf8-84d9-1a7e5c10cd98", provides: ["a.v1"], requires: [{ capability_id: "b.v1" }] }),
      manifest({ id: "6b36f1b1-6cc8-42da-9e60-9e8b02029dd6", provides: ["b.v1"], requires: [{ capability_id: "a.v1" }] }),
      manifest({ id: "ad9f0a39-4223-4122-9901-c0b02dbe75a1" }),
    ],
  });
  assert.deepEqual(resolution.order, ["ad9f0a39-4223-4122-9901-c0b02dbe75a1"]);
  assert.deepEqual(resolution.blocked, ["1a6a9aa2-dd86-4bf8-84d9-1a7e5c10cd98", "6b36f1b1-6cc8-42da-9e60-9e8b02029dd6"]);
  assert.ok(resolution.diagnostics.some((item) => item.code === "plugin.dependency_cycle"));
});

test("a blocked provider blocks the Plugins that required it", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({ id: "1a6a9aa2-dd86-4bf8-84d9-1a7e5c10cd98", requires: [{ capability_id: "missing.v1" }], provides: ["a.v1"] }),
      manifest({ id: "6b36f1b1-6cc8-42da-9e60-9e8b02029dd6", requires: [{ capability_id: "a.v1" }] }),
    ],
  });
  assert.deepEqual(resolution.order, []);
  assert.deepEqual(resolution.blocked, ["1a6a9aa2-dd86-4bf8-84d9-1a7e5c10cd98", "6b36f1b1-6cc8-42da-9e60-9e8b02029dd6"]);
});

test("ports never create ordering edges, and an unproducible required input is reported", () => {
  const resolution = resolvePluginActivation({
    manifests: [
      manifest({
        id: "b146d5da-fb05-4e3a-9e7a-1b1038f79ceb",
        inputs: [{ port: "change-set", type: "coding.change-set", version: 1 }],
        outputs: [{ port: "selection", type: "diff.selection", version: 1 }],
      }),
      manifest({
        id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
        inputs: [{ port: "selection", type: "diff.selection", version: 1 }],
        outputs: [{ port: "change-set", type: "coding.change-set", version: 1 }],
      }),
    ],
  });
  assert.deepEqual(resolution.blocked, []);
  assert.equal(resolution.order.length, 2);
  assert.deepEqual(resolution.diagnostics, []);

  const unsatisfiable = resolvePluginActivation({
    manifests: [
      manifest({
        id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
        inputs: [
          { port: "project", type: "projects.project", version: 1 },
          { port: "files", type: "files.selection", version: 1, optional: true },
        ],
      }),
    ],
  });
  assert.deepEqual(unsatisfiable.blocked, []);
  assert.deepEqual(
    unsatisfiable.diagnostics.map((item) => [item.code, item.contract]),
    [["plugin.port_type_unsatisfiable", "projects.project@1"]],
  );
});
