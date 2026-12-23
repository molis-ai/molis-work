import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";

// specs/archive/repository-anti-corruption/slices/platform-local-tools-home-scope.md, PG-112: the command-line tools a plugin looks for on this
// machine are declared in its Manifest (`local_tools`) and nowhere else.

const TOOLS = { tools: [{ tool_id: "alpha", binaries: ["alpha-cli", "alpha"] }], directories: ["~/.alpha/bin", "/opt/tools/bin"], custom_executables: true };
const manifest = (local_tools: unknown, permissions = ["storage:private", "local-tools:read"]) => ({
  plugin_uuid: "7666c891-51ca-4799-b220-61b7d8c30921", name: "Tools",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: permissions.map(permission => ({ permission, reason: "找工具" })),
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
  ...(local_tools === undefined ? {} : { local_tools }),
});

test("RAC-731 the Manifest's local_tools declare named tools with bare file names, plain directories, and the permission the Manifest holds", () => {
  assert.deepEqual(parsePluginManifest(manifest(TOOLS)).local_tools, TOOLS);
  assert.equal(parsePluginManifest(manifest(undefined)).local_tools, undefined);
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ tool_id: `tool-${index}`, binaries: ["x"] }));
  const expanded = { ...TOOLS, tools: [...many(33), { tool_id: "extra", binaries: ["a", "b", "c", "d", "e"] }], directories: Array.from({ length: 25 }, (_, index) => `/opt/${index}`) };
  assert.deepEqual(parsePluginManifest(manifest(expanded)).local_tools, expanded);
  const japanese = { ...TOOLS, tools: [{ tool_id: "viewer", binaries: ["查看器"] }], directories: ["~/文書/bin"] };
  assert.deepEqual(parsePluginManifest(manifest(japanese)).local_tools, japanese);
  const long = { ...TOOLS, tools: [{ tool_id: "tool-" + "a".repeat(65), binaries: ["查看器" + "a".repeat(65)] }], directories: ["~/" + "project/".repeat(40) + "文書"] };
  assert.deepEqual(parsePluginManifest(manifest(long)).local_tools, long);
  for (const [declared, mentions, permissions] of [
    [[], /local_tools must be an object/u],
    [{ ...TOOLS, spawn: true }, /Unknown fields in local_tools: spawn/u],
    [{ ...TOOLS, tools: [] }, /local_tools\.tools must be a non-empty array/u],
    [{ ...TOOLS, tools: [{ tool_id: "Alpha", binaries: ["a"] }] }, /tool_id must start with a lowercase letter/u],
    [{ ...TOOLS, tools: [{ tool_id: "a", binaries: ["x"] }, { tool_id: "a", binaries: ["y"] }] }, /Duplicate tool_id in local_tools\.tools: a/u],
    [{ ...TOOLS, tools: [{ tool_id: "a", binaries: [] }] }, /binaries must be a non-empty array of bare filenames without paths/u],
    [{ ...TOOLS, tools: [{ tool_id: "a", binaries: ["bin/a"] }] }, /binaries must be a non-empty array of bare filenames without paths/u],
    [{ ...TOOLS, tools: [{ tool_id: "a", binaries: ["../a"] }] }, /binaries must be a non-empty array of bare filenames without paths/u],
    [{ ...TOOLS, tools: [{ tool_id: "a", binaries: ["a"], args: ["--help"] }] }, /may only declare tool_id and binaries/u],
    [{ ...TOOLS, directories: ["relative/bin"] }, /local_tools\.directories must start with/u],
    [{ ...TOOLS, directories: ["~/../etc"] }, /local_tools\.directories must start with/u],
    [{ ...TOOLS, directories: ["/opt/$(id)/bin"] }, /local_tools\.directories must start with/u],
    [{ ...TOOLS, custom_executables: false }, /custom_executables must be true/u],
    [TOOLS, /requires declaring local-tools:read in permissions/u, ["storage:private"]],
  ] as const) assert.throws(() => parsePluginManifest(manifest(declared, permissions as string[] | undefined)), declarationRefusal(mentions, "plugin.manifest_invalid"), JSON.stringify(declared));
});

test("RAC-731 Shelf stages materials and runs no terminal Agent, so its Manifest looks for no local tools", () => {
  const shelf = HOST_FRAMED_SURFACES.find(entry => entry.manifest.plugin_uuid === "system.shelf")!;
  assert.equal("local_tools" in shelf.manifest, false);
  assert.ok(!shelf.manifest.permissions.some(entry => entry.permission === "local-tools:read"), "Shelf no longer asks to read this machine's tools");
});
