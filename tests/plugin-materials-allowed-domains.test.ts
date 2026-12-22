import assert from "node:assert/strict";
import test from "node:test";
import type { ActionDefinition, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { createPluginMaterialsClient, runInPluginAction, type PluginMaterialsDispatch, type PluginMaterialsPort } from "@molis-ai/molis-work-plugin-runtime";

// BL-492: a plugin's `readSource` can be held to a list of exact domains (the reader's side is tested in tests/jelly-source-providers.test.ts).
// The client checks the list's shape before anything is read and hands it to the Host's reader as it is.

const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;

const manifest: PluginManifest = {
  plugin_uuid: "f9802a74-b0a2-461d-9da5-5c120a36b3fa", name: "Domains probe",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: ["storage:private", "materials:fetch"].map(permission => ({ permission, reason: "probe" })),
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
};

test("BL492-05 the plugin client passes a checked list to the Host's reader, and nothing leaves on a list it refuses", async () => {
  const dispatches: PluginMaterialsDispatch[] = [];
  const port: PluginMaterialsPort = {
    async extract() { throw new Error("not read"); }, async readDocuments() { throw new Error("not read"); },
    async readSource(url, options) { await options.beforeEffect(); dispatches.push(options); return { text: url, source_url: url, provider: "article", extractor: "probe", coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } }; },
  };
  const client = createPluginMaterialsClient(manifest, port, { install_id: "install-domains", installation_generation: "g1", project_id: null, assertActive() {}, requireGrant() {} });
  const definition: ActionDefinition = { capability_id: "example.domains.read", operation: "command", action: {
    title: "read", description: "probe", scope: "home", kind: "operation", effect: "local_write", subject_kinds: [], audiences: ["user"], permissions: ["materials:fetch"], scheduling: "concurrent",
    input_schema: { type: "object" } } };
  const caller = { permissions: ["materials:fetch"], audience: "user", principal: { kind: "human", entry: "workbench" }, signal: new AbortController().signal, beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const read = (request: Parameters<NonNullable<typeof client.readSource>>[1]) => runInPluginAction({ install_id: "install-domains", installation_generation: "g1", definition, caller }, () => client.readSource!("https://docs.example.com/a", request));
  await read({ allowedDomains: ["docs.example.com", "example.org"] });
  assert.deepEqual(dispatches.at(-1)!.allowedDomains, ["docs.example.com", "example.org"]);
  await read({});
  assert.equal(dispatches.at(-1)!.allowedDomains, undefined, "without a list the Host's reader is not narrowed");
  const manyDomains = ["a.example", ...Array.from({ length: 25 }, (_, i) => `h${i}.example.com`)];
  await read({ allowedDomains: manyDomains });
  assert.deepEqual(dispatches.at(-1)!.allowedDomains, manyDomains, "A5-1: no arbitrary 20-domain business count cap");
  const before = dispatches.length;
  for (const allowedDomains of [[], "docs.example.com", [1], ["Docs.Example.com"], ["docs.example.com", "docs.example.com"], ["localhost"], ["https://docs.example.com"], ["docs.example.com/path"],
    ["*.example.com"], ["127.0.0.1"], ["8.8.8.8"], ["docs.example.com:443"], ["docs.example.com."], ["a..example.com"], ["-bad.example.com"], [""], ["例子.com"], ["docs.example.com", null], { 0: "docs.example.com", length: 1 }]) {
    await assert.rejects(read({ allowedDomains } as never), code("plugin.materials_domains_invalid"), JSON.stringify(allowedDomains).slice(0, 60));
  }
  assert.equal(dispatches.length, before, "no refused list reached the Host's reader");
});

test("the plugin client hands every reading option to the Host, so a long PDF continues where the last window ended", async () => {
  const dispatches: PluginMaterialsDispatch[] = [];
  const port: PluginMaterialsPort = {
    async extract(source, options) {
      dispatches.push(options);
      return { text: source.file_name, extractor: "probe", coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } } as unknown as Awaited<ReturnType<PluginMaterialsPort["extract"]>>;
    },
    async readDocuments() { throw new Error("not read"); }, async readSource() { throw new Error("not read"); },
  };
  const reading: PluginManifest = { ...manifest, permissions: [{ permission: "materials:read", reason: "probe" }] };
  const client = createPluginMaterialsClient(reading, port, { install_id: "install-pages", installation_generation: "g1", project_id: null, assertActive() {}, requireGrant() {} });
  const definition: ActionDefinition = { capability_id: "example.pages.read", operation: "command", action: {
    title: "read", description: "probe", scope: "home", kind: "operation", effect: "local_write", subject_kinds: [], audiences: ["user"], permissions: ["materials:read"], scheduling: "concurrent",
    input_schema: { type: "object" } } };
  const caller = { permissions: ["materials:read"], audience: "user", principal: { kind: "human", entry: "workbench" }, signal: new AbortController().signal, beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  const request = { startPage: 201, limits: { maxPages: 200 }, timeoutMs: 5_000, textFormat: "markdown", pdfMode: "text", ocrLanguages: ["en"] } as const;
  await runInPluginAction({ install_id: "install-pages", installation_generation: "g1", definition, caller }, () => client.extract!({ file_name: "long.pdf", blob: blobFromBytes(new Uint8Array()) }, request));
  const { startPage, limits, timeoutMs, textFormat, pdfMode, ocrLanguages } = dispatches[0]!;
  assert.deepEqual({ startPage, limits, timeoutMs, textFormat, pdfMode, ocrLanguages }, request);
});
