import assert from "node:assert/strict";
import { buffer } from "node:stream/consumers";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialDocumentBatch, MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { createPluginMaterialsClient, type PluginMaterialsDispatch, type PluginMaterialsPort } from "@molis-ai/molis-work-plugin-runtime";
import { extractMaterial } from "@molis-ai/molis-work-service-materials";
// The built module, as the Host runs it: the call channel it asks through is the package's own.
import { pluginMaterialSource } from "../apps/local-host/dist/plugin-material-handle.js";
import { code, codePackageServices, SERVICES_PLUGIN_ID, serviceAction, servicesCode } from "./fixtures/code-package-services.js";

// S-60 for `services.materials` (PG-017 P2): an installed code package's own code, in its ExtensionHost worker, reads files it already holds
// through the Host's readers. The Host's own client is the gate, the one every plugin has: the Manifest's permission, the grant, and the running
// concurrent action of this installation that declares the permission. These tests assert its refusals with the plugin's code on the far side of
// the worker; a page on this machine and the Host's saved originals are S-65's, in tests/security-invariants-sandbox-local-original.test.ts.

const READ = serviceAction("example.sbx.read", { permissions: ["materials:read"] });
const TEXT = "# 标题\n正文";

const manifest = {
  plugin_uuid: SERVICES_PLUGIN_ID, name: "Materials probe",
  permissions: ["storage:private", "materials:read"].map(permission => ({ permission, reason: "probe" })),
};

const extraction = (text: string): MaterialExtraction => ({ text, title: undefined, extractor: "probe", pages: [{ number: 1, text, method: "text", confidence: null }],
  coverage: { status: "sufficient", truncated: undefined, processed_pages: 1, total_pages: 1, issues: [] } });
const batch = (): MaterialDocumentBatch => ({ documents: [{ name: "note.md", format: "markdown", content: "正文", coverage: { status: "sufficient", issues: [] } }], warnings: [] });

// The plugin's code: `extract` and `readDocuments` of a note it holds, in the action the test runs it in.
const CODE = servicesCode({
  "example.sbx.read": `
    const file_name = "note.md", bytes = new TextEncoder().encode(${JSON.stringify(TEXT)});
    if (input.method === "readDocuments") return services.materials.readDocuments([{ file_name, bytes }]);
    if (input.method === "busy") {
      await new Promise(resolve => setTimeout(resolve, 0));
      const read = services.materials.extract({ file_name, blob: { info: { size: bytes.byteLength }, async *stream() { yield bytes; } } });
      const until = Date.now() + 400; while (Date.now() < until);
      return { busy_until: Date.now(), text: (await read).text };
    }
    if (input.method === "busy_iterable") {
      // Busy only once the stream has been handed over, so what waits is the Host asking that stream for its iterator. A microtask, not a
      // timer: it runs as soon as the answer is sent and before the Host's next question is taken, which a timer may come after.
      let busy_until = 0;
      const stream = () => {
        queueMicrotask(() => { const until = Date.now() + 400; while (Date.now() < until); busy_until = Date.now(); });
        return { [Symbol.asyncIterator]() { let sent = false; return { next: async () => sent ? { done: true, value: undefined } : (sent = true, { done: false, value: bytes }), return: async () => ({ done: true, value: undefined }) }; } };
      };
      const { text } = await services.materials.extract({ file_name, blob: { info: { size: bytes.byteLength }, stream } });
      return { busy_until, text };
    }
    const blob = { info: { size: bytes.byteLength }, async *stream() { yield bytes.subarray(0, 5); yield bytes.subarray(5); } };
    return services.materials.extract({ file_name, blob }, { textFormat: "markdown" });`,
});

async function rig(t: TestContext) {
  const reads: Array<{ method: string; name: string; bytes?: Buffer; options: PluginMaterialsDispatch }> = [];
  const state: { granted: boolean; active: boolean; extract?: PluginMaterialsPort["extract"] } = { granted: true, active: true };
  const port: PluginMaterialsPort = {
    async extract(source, options) { if (state.extract) return state.extract(source, options); await options.beforeEffect(); reads.push({ method: "extract", name: source.file_name, bytes: await buffer(source.blob.stream()), options }); return extraction("正文"); },
    async readDocuments(files, options) { await options.beforeEffect(); reads.push({ method: "readDocuments", name: files[0]!.file_name, options }); return batch(); },
    async readSource() { throw new Error("not asked"); },
  };
  const client = createPluginMaterialsClient(manifest, port, { install_id: "install-sbx", installation_generation: "g1", project_id: "p",
    assertActive: () => { if (!state.active) throw new ActionError("actions.forbidden", "实例已停止", { text_key: "" }); },
    requireGrant: permission => { if (!state.granted) throw new ActionError("actions.forbidden", `没有 ${permission}`, { text_key: "" }); } });
  const { start } = await codePackageServices(t);
  const started = await start(CODE, { materials: client }, { project_id: "p" });
  const read = (options: { definition?: typeof READ; caller?: Partial<ActionExecutionContext>; outside?: boolean; method?: string } = {}) =>
    started.call("example.sbx.read", { method: options.method ?? "extract" }, { definition: options.definition ?? READ, caller: options.caller, outside: options.outside });
  return { reads, state, read };
}

test("S-60 RAC-235 RAC-237 the Host's own client refuses a read outside the plugin's concurrent action that declares the permission", { timeout: 60_000 }, async t => {
  const r = await rig(t);
  await assert.rejects(r.read({ outside: true }), code("plugin.materials_action_required"));
  await assert.rejects(r.read({ method: "readDocuments", definition: serviceAction("example.sbx.read", { permissions: ["materials:read"], scheduling: "serial" }) }), code("plugin.materials_action_not_concurrent"));
  await assert.rejects(r.read({ definition: serviceAction("example.sbx.read") }), code("plugin.materials_permission_undeclared"));
  await assert.rejects(r.read({ caller: { permissions: [] } }), code("actions.forbidden"), "a call that does not carry the permission reads nothing");
  assert.equal(r.reads.length, 0, "no refused read reached the Host's port");
  // The legal action reads, with the plugin's bytes and choices as it gave them.
  assert.equal((await r.read() as { text: string }).text, "正文");
  assert.equal(r.reads[0]!.bytes!.toString("utf8"), TEXT);
  assert.equal(r.reads[0]!.options.textFormat, "markdown");
  assert.deepEqual(await r.read({ method: "readDocuments" }), batch());
});

test("S-60 RAC-231 a stopped installation, a taken-back grant and a cancelled call read nothing through the client", { timeout: 60_000 }, async t => {
  const r = await rig(t);
  r.state.granted = false;
  await assert.rejects(r.read(), code("actions.forbidden"));
  r.state.granted = true; r.state.active = false;
  await assert.rejects(r.read(), code("actions.forbidden"));
  r.state.active = true;
  await assert.rejects(r.read({ caller: { beforeEffect: async () => { throw new ActionError("actions.forbidden", "这次调用已被撤销", { text_key: "" }); } } }), code("actions.forbidden"));
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(r.read({ caller: { signal: cancelled.signal } }), { name: "AbortError" });
  assert.equal(r.reads.length, 0, "nothing was read");
  // And once nothing is taken back it reads.
  assert.equal((await r.read() as { text: string }).text, "正文");
  assert.equal(r.reads.length, 1);
});

for (const [method, asking] of [["busy", "for its stream"], ["busy_iterable", "for its stream's iterator"]] as const) test(`S-60 the Host goes on working while a plugin that handed over its own file handle keeps its worker busy, asked ${asking}`, { timeout: 60_000 }, async t => {
  const r = await rig(t);
  let hostWorkedAt = Infinity;
  r.state.extract = (source, options) => {
    setTimeout(() => { hostWorkedAt = Date.now(); }, 20);
    return extractMaterial(pluginMaterialSource(source), { signal: options.signal });
  };
  const answer = await r.read({ method }) as { busy_until: number; text: string };
  assert.equal(answer.text, TEXT);
  assert.ok(answer.busy_until > 0, "the plugin was busy while its file was read");
  assert.ok(hostWorkedAt < answer.busy_until, `the Host stood still for ${hostWorkedAt - answer.busy_until} ms past the plugin's busy stretch`);
});
