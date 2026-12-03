import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SandboxEffects, SandboxIdentity, SandboxJson, SandboxOperationContract, SandboxSdkMethod } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import type { MaterialDocumentBatch, MaterialExtraction } from "@molis-ai/molis-work-contracts/services/materials";
import { createPluginMaterialsClient, runInPluginAction, type PluginMaterialsDispatch, type PluginMaterialsPort } from "@molis-ai/molis-work-plugin-runtime";
import { assertEffects, DEFAULT_SANDBOX_LIMITS, SandboxBroker, sandboxServicesFor } from "@molis-ai/molis-work-plugin-sandbox";

// S-60 for `services.materials` (PG-017 P2): a sandboxed plugin reads files it already holds through the Host's readers, over the broker. Two
// gates in series: the broker asks the operation's declared and approved `materials: ["read"]` and the shape of the request, then the Host's own
// client asks what it asks every plugin (the Manifest's permission, the grant, the running concurrent action that declares the permission). What
// reaches the network (a page from the web) has no method on the broker; a page on this machine and the Host's saved originals are S-65's, in
// tests/security-invariants-sandbox-local-original.test.ts. These tests assert the refusals, with the real client behind the broker.

const PLUGIN_ID = "9a5b3332-2a32-4bdf-a398-c3d0cfb77936";
const IDENTITY: SandboxIdentity = { projectId: "p", installationId: "install-sbx", pluginId: PLUGIN_ID, namespace: "installed" };
const code = (expected: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === expected;
const READ: SandboxEffects = { materials: ["read"] };
const FETCH: SandboxEffects = { materials: ["fetch"], networkDomains: ["docs.example.com", "cdn.example.com"] };
const PAGE = "https://docs.example.com/guide?page=2";
const FILE = { file_name: "note.md", data_base64: Buffer.from("# 标题\n正文").toString("base64") };
const ALL_METHODS_MANIFEST_PERMISSIONS = ["storage:private", "materials:read", "materials:fetch", "materials:fetch_local", "materials:original"];

const manifest: PluginManifest = {
  plugin_uuid: PLUGIN_ID, version: "1.0.0", name: "Sandbox materials probe", kind: "app",
  publisher: { publisher_id: "example", signature: "probe-sbxmaterials" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: ALL_METHODS_MANIFEST_PERMISSIONS.map(permission => ({ permission, reason: "probe" })),
  capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
};

const operation = (kind: "query" | "command", effects: SandboxEffects): SandboxOperationContract =>
  ({ id: "read", kind, ...(kind === "command" ? { effect: "local_write" as const } : {}), input: { type: "null" }, output: { type: "null" }, errors: [], effects, examples: [] });

/** What a Host reader answers for a Markdown note: optional fields left `undefined`, the way the Host's own results are. */
const extraction = (text: string): MaterialExtraction => ({ text, title: undefined, extractor: "probe", pages: [{ number: 1, text, method: "text", confidence: null }],
  coverage: { status: "sufficient", truncated: undefined, processed_pages: 1, total_pages: 1, issues: [] } });
const batch = (): MaterialDocumentBatch => ({ documents: [{ name: "note.md", format: "markdown", content: "正文", coverage: { status: "sufficient", issues: [], truncated: undefined } }], warnings: [] });

interface Rig {
  readonly reads: Array<{ method: string; name: string; bytes?: Buffer; options: PluginMaterialsDispatch }>;
  readonly state: { granted: boolean; active: boolean; abort: AbortController; reply: () => MaterialExtraction };
  inAction<T>(run: () => T, options?: { concurrent?: boolean; permissions?: string[] }): T;
  call(op: SandboxOperationContract, method: SandboxSdkMethod, args: SandboxJson[], options?: { grants?: SandboxEffects; where?: "action" | "outside" | "serial" | "unpermitted"; guard?: () => Promise<void> }): Promise<SandboxJson>;
}

function rig(services: "materials" | "none" = "materials"): Rig {
  const reads: Rig["reads"] = [], state = { granted: true, active: true, abort: new AbortController(), reply: () => extraction("正文") };
  // The port has every member a Host with all four permissions would give; the broker is what keeps the plugin to the readers of bytes.
  const port: PluginMaterialsPort = {
    async extract(source, options) { await options.beforeEffect(); reads.push({ method: "extract", name: source.file_name, bytes: Buffer.from(source.bytes), options }); return state.reply(); },
    async readDocuments(files, options) { await options.beforeEffect(); reads.push({ method: "readDocuments", name: files[0]!.file_name, options }); return batch(); },
    imageTextAvailable: () => true,
    async readSource(url, options) {
      await options.beforeEffect(); reads.push({ method: "readSource", name: url, options });
      return { text: "page", source_url: url, provider: "article", extractor: "probe", coverage: { status: "sufficient", processed_pages: 1, total_pages: 1, issues: [] } };
    },
    async readLocalPage(url, options) { reads.push({ method: "readLocalPage", name: url, options }); throw new Error("the sandbox reached the local page reader"); },
    async claimOriginal(_key, path, options) { reads.push({ method: "claimOriginal", name: path, options }); },
    async readOriginal(key, options) { reads.push({ method: "readOriginal", name: key.record_key, options }); return new Uint8Array(); },
    async releaseOriginal(key, options) { reads.push({ method: "releaseOriginal", name: key.record_key, options }); },
  };
  const client = createPluginMaterialsClient(manifest, port, { install_id: "install-sbx", installation_generation: "g1", project_id: "p",
    assertActive: () => { if (!state.active) throw new ActionError("actions.forbidden", "实例已停止"); },
    requireGrant: permission => { if (!state.granted) throw new ActionError("actions.forbidden", `没有 ${permission}`); } });
  const storage = { get: () => null, set: () => {}, delete: () => false, compareAndSet: () => true };
  const action = (concurrent: boolean, permissions: string[]): ActionDefinition => ({ capability_id: "example.sbx.read", version: 1, operation: "command", action: {
    title: "read", description: "probe", scope: "project", kind: "operation", effect: "local_write", subject_kinds: [], audiences: ["user", "agent", "workflow", "mcp", "plugin"],
    permissions, ...(concurrent ? { scheduling: "concurrent" as const } : {}), input_schema: { type: "object" } } });
  const caller = { permissions: ["materials:read", "materials:fetch"], audience: "user", principal: { kind: "human", entry: "workbench" }, signal: state.abort.signal, beforeEffect: async () => {} } as ActionExecutionContext;
  const inAction = <T>(run: () => T, options: { concurrent?: boolean; permissions?: string[] } = {}): T =>
    runInPluginAction({ install_id: "install-sbx", installation_generation: "g1", definition: action(options.concurrent ?? true, options.permissions ?? ["materials:read", "materials:fetch"]), caller }, run);
  return {
    reads, state, inAction,
    async call(op, method, args, options = {}) {
      const broker = new SandboxBroker(IDENTITY, options.grants ?? READ, sandboxServicesFor({ storage, ...(services === "materials" ? { materials: client } : {}) }), DEFAULT_SANDBOX_LIMITS);
      const run = () => broker.invoke(op, state.abort.signal, method, args, options.guard);
      if (options.where === "outside") return run();
      return inAction(run, options.where === "serial" ? { concurrent: false } : options.where === "unpermitted" ? { permissions: [] } : {});
    },
  };
}

test("S-60 RAC-235 a read of bytes needs materials: read in the operation's effects and in the person's approval, and a request of a plain shape", async () => {
  const r = rig();
  assert.deepEqual(await r.call(operation("command", READ), "materials.readDocuments", [[FILE], {}]), JSON.parse(JSON.stringify(batch())));
  assert.deepEqual(await r.call(operation("command", READ), "materials.extract", [FILE, { textFormat: "markdown", ocrLanguages: ["zh-Hans", "en-US"], timeoutMs: 5000 }]), JSON.parse(JSON.stringify(extraction("正文"))));
  const before = r.reads.length;
  // Not declared by the operation, not approved by the person, or approved for something else.
  for (const method of ["materials.readDocuments", "materials.extract", "materials.imageTextAvailable"] as const) {
    const args: SandboxJson[] = method === "materials.imageTextAvailable" ? [] : method === "materials.extract" ? [FILE, {}] : [[FILE], {}];
    await assert.rejects(r.call(operation("command", {}), method, args), code("sandbox.not_authorized"), method);
    await assert.rejects(r.call(operation("command", READ), method, args, { grants: {} }), code("sandbox.not_authorized"), method);
    await assert.rejects(r.call(operation("command", READ), method, args, { grants: { connections: ["github"] } }), code("sandbox.not_authorized"), method);
  }
  // The shape: two arguments, a file of a name and base64 bytes and nothing else, choices of the four the plugin has and nothing else.
  const refused: Array<[SandboxSdkMethod, SandboxJson[]]> = [
    ["materials.extract", []], ["materials.extract", [FILE]], ["materials.extract", [FILE, {}, 1]], ["materials.extract", ["note.md", {}]], ["materials.extract", [null, {}]], ["materials.extract", [[FILE], {}]],
    ["materials.extract", [{ file_name: "note.md" }, {}]], ["materials.extract", [{ ...FILE, path: "/etc/hosts" }, {}]], ["materials.extract", [{ file_name: "", data_base64: "" }, {}]],
    ["materials.extract", [{ file_name: "a\nb.md", data_base64: FILE.data_base64 }, {}]], ["materials.extract", [{ ...FILE, data_base64: "YR==" }, {}]], ["materials.extract", [{ ...FILE, data_base64: "not base64!" }, {}]],
    ["materials.extract", [{ ...FILE, data_base64: 1 }, {}]],
    ["materials.extract", [FILE, { limits: { maxBytes: 1 } }]], ["materials.extract", [FILE, { allowModelDownload: true }]], ["materials.extract", [FILE, { onProgress: true }]], ["materials.extract", [FILE, { signal: true }]],
    ["materials.extract", [FILE, { textFormat: "html" }]], ["materials.extract", [FILE, { pdfMode: 1 }]], ["materials.extract", [FILE, { ocrLanguages: [] }]], ["materials.extract", [FILE, { ocrLanguages: ["fr"] }]], ["materials.extract", [FILE, { ocrLanguages: "en-US" }]],
    ["materials.extract", [FILE, { timeoutMs: 0 }]], ["materials.extract", [FILE, { timeoutMs: 31 * 60_000 }]], ["materials.extract", [FILE, { timeoutMs: "5" }]], ["materials.extract", [FILE, []]],
    ["materials.readDocuments", []], ["materials.readDocuments", [[FILE]]], ["materials.readDocuments", [[], {}]], ["materials.readDocuments", [FILE, {}]], ["materials.readDocuments", [Array.from({ length: 101 }, () => FILE), {}]],
    ["materials.readDocuments", [[{ ...FILE, extra: 1 }], {}]], ["materials.readDocuments", [[FILE], { textFormat: "text" }]], ["materials.readDocuments", [[FILE], { limits: {} }]], ["materials.readDocuments", [[FILE], { timeoutMs: -1 }]],
    ["materials.imageTextAvailable", [1]],
  ];
  for (const [method, args] of refused) await assert.rejects(r.call(operation("command", READ), method, args), code("sandbox.invalid_request"), `${method} ${JSON.stringify(args).slice(0, 80)}`);
  assert.equal(r.reads.length, before, "no refused read reached the Host's port");
});

test("S-60 RAC-235 the plugin's bytes reach the reader decoded and its choices as given, and nothing of the Host's own options is the plugin's", async () => {
  const r = rig();
  await r.call(operation("command", READ), "materials.extract", [FILE, { textFormat: "markdown", pdfMode: "ocr", ocrLanguages: ["zh-Hant", "ja-JP", "zh-Hant"], timeoutMs: 7000 }]);
  const read = r.reads.at(-1)!;
  assert.equal(read.bytes!.toString("utf8"), "# 标题\n正文");
  assert.equal(read.options.textFormat, "markdown");
  assert.equal(read.options.pdfMode, "ocr");
  assert.deepEqual(read.options.ocrLanguages, ["zh-Hant", "ja-JP"]);
  assert.equal(read.options.timeoutMs, 7000);
  assert.equal(Object.hasOwn(read.options, "allowModelDownload"), false, "no model download exists to ask for");
  assert.equal(read.options.limits, undefined, "the Host's own limits stand");
  assert.ok(read.options.signal instanceof AbortSignal);
});

test("S-60 RAC-235 an answer crosses as plain JSON, and one larger than the channel is refused, not cut", async () => {
  const r = rig();
  const answer = await r.call(operation("command", READ), "materials.extract", [FILE, {}]) as { [key: string]: SandboxJson };
  assert.equal(Object.hasOwn(answer, "title"), false, "a field the Host left undefined is not on the wire");
  assert.deepEqual(Object.keys(answer.coverage as object).sort(), ["issues", "processed_pages", "status", "total_pages"]);
  r.state.reply = () => extraction("字".repeat(300_000));
  await assert.rejects(r.call(operation("command", READ), "materials.extract", [FILE, {}]), code("sandbox.response_too_large"));
  assert.equal(await r.call(operation("query", READ), "materials.imageTextAvailable", [], { where: "outside" }), true, "a fact about the machine is asked outside any action");
});

test("S-60 RAC-235 RAC-237 the Host's own client refuses a read outside the plugin's concurrent action that declares the permission, and a service the Host did not build answers service_unavailable", async () => {
  const r = rig();
  await assert.rejects(r.call(operation("command", READ), "materials.extract", [FILE, {}], { where: "outside" }), code("plugin.materials_action_required"));
  await assert.rejects(r.call(operation("command", READ), "materials.readDocuments", [[FILE], {}], { where: "serial" }), code("plugin.materials_action_not_concurrent"));
  await assert.rejects(r.call(operation("command", READ), "materials.extract", [FILE, {}], { where: "unpermitted" }), code("plugin.materials_permission_undeclared"));
  assert.equal(r.reads.length, 0);
  const none = rig("none");
  await assert.rejects(none.call(operation("command", READ), "materials.extract", [FILE, {}]), code("sandbox.service_unavailable"));
  await assert.rejects(none.call(operation("command", READ), "materials.imageTextAvailable", []), code("sandbox.service_unavailable"));
});

test("S-93 RAC-235 a page read needs materials: fetch and the page's host in the operation's approved network domains, and reads only from those hosts", async () => {
  const r = rig();
  const outside = await r.call(operation("query", FETCH), "materials.readSource", [PAGE], { grants: FETCH, where: "outside" }).catch(error => error);
  assert.equal((outside as { code?: string }).code, "plugin.materials_action_required", "the Host's client still asks for the plugin's own concurrent action");
  const page = await r.call(operation("command", FETCH), "materials.readSource", [PAGE], { grants: FETCH }) as { text: string; source_url: string };
  assert.deepEqual([page.text, page.source_url], ["page", PAGE]);
  assert.deepEqual(r.reads.at(-1)!.options.allowedDomains, ["docs.example.com", "cdn.example.com"], "the read may contact the operation's approved hosts and no others");
  const before = r.reads.length;
  const both: SandboxEffects = { ...FETCH, materials: ["read", "fetch"] };
  // Not declared, not approved, the host not in both lists, or approved for something else.
  await assert.rejects(r.call(operation("command", {}), "materials.readSource", [PAGE], { grants: FETCH }), code("sandbox.not_authorized"));
  await assert.rejects(r.call(operation("command", READ), "materials.readSource", [PAGE], { grants: both }), code("sandbox.not_authorized"), "read is not fetch");
  await assert.rejects(r.call(operation("command", FETCH), "materials.readSource", [PAGE], { grants: { materials: ["fetch"] } }), code("sandbox.not_authorized"), "the host is not approved");
  await assert.rejects(r.call(operation("command", FETCH), "materials.readSource", [PAGE], { grants: { networkDomains: FETCH.networkDomains } }), code("sandbox.not_authorized"), "fetch is not approved");
  await assert.rejects(r.call(operation("command", { materials: ["fetch"], networkDomains: ["docs.example.com"] }), "materials.readSource", ["https://cdn.example.com/a"], { grants: FETCH }), code("sandbox.not_authorized"), "the host is not declared");
  await assert.rejects(r.call(operation("command", FETCH), "materials.readSource", ["https://evil.example/"], { grants: FETCH }), code("sandbox.not_authorized"));
  // The address: https, no credentials, no port of its own, nothing but a string.
  for (const args of [[], [PAGE, {}], [1], ["not a url"], ["http://docs.example.com/"], ["https://user:pass@docs.example.com/"], ["https://docs.example.com:8443/"], ["file:///etc/hosts"], ["https://127.0.0.1/"]] as SandboxJson[][]) {
    await assert.rejects(r.call(operation("command", FETCH), "materials.readSource", args, { grants: FETCH }), error => ["sandbox.invalid_request", "sandbox.not_authorized"].includes((error as { code?: string }).code ?? ""), JSON.stringify(args));
  }
  const many = Array.from({ length: 21 }, (_, i) => `h${i}.example.com`), crowded: SandboxEffects = { materials: ["fetch"], networkDomains: many };
  await assert.rejects(r.call(operation("command", crowded), "materials.readSource", ["https://h0.example.com/"], { grants: crowded }), code("sandbox.invalid_request"));
  assert.equal(r.reads.length, before, "no refused read reached the Host's port");
  const none = rig("none");
  await assert.rejects(none.call(operation("command", FETCH), "materials.readSource", [PAGE], { grants: FETCH }), code("sandbox.service_unavailable"));
  // A query may not declare a page read; the contract names `read`, `fetch`, `fetch_local` and `original` and nothing else.
  for (const access of ["read", "fetch", "fetch_local", "original"]) assert.doesNotThrow(() => assertEffects({ materials: [access] }), access);
  assert.throws(() => assertEffects({ materials: ["write"] }), code("sandbox.invalid_contract"));
});

test("S-93 RAC-235 a machine's own pages and the Host's saved originals are not a page read: their methods need their own effects, and a read has no method for what it is not", async () => {
  const r = rig();
  for (const method of ["materials.fetch", "materials.original", "materials.fetch_local"]) {
    await assert.rejects(r.call(operation("command", READ), method as never, ["https://example.com/", {}]), code("sandbox.invalid_request"), method);
    await assert.rejects(r.call(operation("command", {}), method as never, ["https://example.com/", {}]), code("sandbox.not_authorized"), `${method} without the effect`);
  }
  assert.equal(r.reads.length, 0, "none of them reached the Host's port");
});

test("S-60 RAC-231 a stopped installation, a taken-back grant and a cancelled call read nothing through the broker", async () => {
  const r = rig();
  const read = () => r.call(operation("command", READ), "materials.extract", [FILE, {}]);
  r.state.granted = false;
  await assert.rejects(read(), code("actions.forbidden"));
  r.state.granted = true; r.state.active = false;
  await assert.rejects(read(), code("actions.forbidden"));
  assert.equal(r.reads.length, 0);
  r.state.active = true;
  await assert.rejects(r.call(operation("command", READ), "materials.extract", [FILE, {}], { guard: async () => { throw new ActionError("actions.forbidden", "这次调用已被撤销"); } }), code("actions.forbidden"));
  const cancelled = rig(); cancelled.state.abort.abort();
  await assert.rejects(cancelled.call(operation("command", READ), "materials.extract", [FILE, {}]));
  assert.equal(cancelled.reads.length, 0);
  assert.equal(r.reads.length, 0);
  // And once nothing is taken back it reads.
  assert.equal((await read() as { text: string }).text, "正文");
  assert.equal(r.reads.length, 1);
});
