import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPluginMaterialsClient, runInPluginAction, type PluginMaterialsPort } from "@molis-ai/molis-work-plugin-runtime";
import { readOriginalFile, readOriginalRange, registerOriginalFile, releaseOriginalFile } from "@molis-ai/molis-work-service-materials";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { serviceAction } from "./fixtures/code-package-services.js";

async function clientFor(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "material-client-delivery-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const key = { plugin_id: "reader", install_id: "reader", project_id: "project", record_key: "one" };
  const file = join(home, "first.txt");
  writeFileSync(file, "original");
  await registerOriginalFile(home, key, file, async () => {});
  const permissions = ["materials:original", "materials:read"];
  const instance = { install_id: key.install_id, installation_generation: "1", project_id: key.project_id };
  const definition = serviceAction("material-read.probe", { permissions });
  const unused = async (): Promise<never> => { throw new Error("unused"); };
  const received: unknown[] = [];
  const port: PluginMaterialsPort = {
    readSource: unused,
    readDocuments: async (files, options) => { received.push([files, options.timeoutMs]); return unused(); },
    extract: async (source, options) => { received.push([source.file_name, source.blob, options.limits, options.ocrLanguages]); return unused(); },
    readOriginal: (record, options) => readOriginalFile(home, record, options),
    readOriginalRange: (record, options) => readOriginalRange(home, record, options),
    attach: async (_owner, upload, options) => { received.push([upload, options.expected_kind]); return unused(); },
    readAttachment: async (_owner, ref, request) => { received.push([ref, request.as]); return unused(); },
  };
  const client = createPluginMaterialsClient({ plugin_uuid: key.plugin_id, permissions: permissions.map(permission => ({ permission, reason: "test" })) },
    port, { ...instance, assertActive() {}, requireGrant() {} });
  const call = <T>(operation: () => Promise<T>, beforeEffect: () => Promise<void>) => runInPluginAction({
    ...instance, definition, caller: { audience: "user", actor_id: LOCAL_PERSON_ACTOR_ID, principal: { kind: "human", entry: "workbench" },
      project_id: key.project_id, permissions, beforeEffect },
  }, operation);
  return { client, call, received, release: () => releaseOriginalFile(home, key, async () => {}) };
}

for (const ranged of [false, true]) test(`release during the plugin's final caller check blocks a ${ranged ? "ranged" : "full"} read`, async t => {
  const { client, call, release } = await clientFor(t);
  let checks = 0;
  const run = () => ranged ? client.readOriginalRange!("one", { offset: 0, length: 2 }) : client.readOriginal!("one");
  await assert.rejects(call(run, async () => { if (++checks === 2) await release(); }), { code: "material.original.not_registered" });
  assert.equal(checks, 2);
});

test("the original file byte limit applies even if the plugin reuses its options", async t => {
  const { client, call } = await clientFor(t);
  const request = { maxBytes: 3 };
  await assert.rejects(call(() => client.readOriginal!("one", request), async () => { request.maxBytes = 8; }), { code: "material.original.too_large" });
});

test("attachment bytes and the image check belong to the submitted upload", async t => {
  const { client, call, received } = await clientFor(t);
  const file = { file_name: "a.png", data_base64: "YQ==" };
  const request: { expected_kind?: "image" } = { expected_kind: "image" };
  const expected = { ...file };
  await assert.rejects(call(() => client.attach!(file, request), async () => {
    file.file_name = "b.txt"; file.data_base64 = "Yg=="; delete request.expected_kind;
  }), { message: "unused" });
  assert.deepEqual(received, [[expected, "image"]]);
});

test("a plugin reusing an attachment request cannot redirect its earlier read", async t => {
  const { client, call, received } = await clientFor(t);
  const ref = { subject: { kind: "attachment", id: "first" }, pin: { mode: "current" as const, read_revision: "v1" } };
  const request = { as: "image" as "image" | "text" }, expected = structuredClone(ref);
  await assert.rejects(call(() => client.readAttachment!(ref, request), async () => {
    ref.subject.id = "second"; request.as = "text";
  }), { message: "unused" });
  assert.deepEqual(received, [[expected, "image"]]);
});

test("a document batch keeps the files and timeout selected before the action waited", async t => {
  const { client, call, received } = await clientFor(t);
  const files = [{ file_name: "a.txt", data_base64: "YQ==" }];
  const request = { timeoutMs: 1500 }, expected = structuredClone(files);
  await assert.rejects(call(() => client.readDocuments!(files, request), async () => {
    files[0]!.file_name = "changed.txt";
    files.push({ file_name: "extra.txt", data_base64: "Yg==" });
    request.timeoutMs = 5000;
  }), { message: "unused" });
  assert.deepEqual(received, [[expected, 1500]]);
});

test("extraction keeps the selected handle, name, language order and limits", async t => {
  const { client, call, received } = await clientFor(t);
  const first = blobFromBytes(Buffer.from("a")), source = { file_name: "a.txt", blob: first };
  const request = { limits: { maxCharacters: 100 }, ocrLanguages: ["zh", "ja"] };
  await assert.rejects(call(() => client.extract!(source, request), async () => {
    source.file_name = "b.txt"; source.blob = blobFromBytes(Buffer.from("b"));
    request.limits.maxCharacters = 5000; request.ocrLanguages.reverse();
  }), { message: "unused" });
  assert.deepEqual(received, [["a.txt", first, { maxCharacters: 100 }, ["zh", "ja"]]]);
});

test("cancelling a request in the final caller check stops delivery even if the options are reused", async t => {
  const { call, client } = await clientFor(t);
  const controller = new AbortController(), options = { signal: controller.signal };
  let checks = 0;
  await assert.rejects(call(() => client.readOriginal!("one", options), async () => {
    if (++checks === 2) {
      options.signal = new AbortController().signal;
      controller.abort();
    }
  }), { name: "AbortError" });
  const next = await call(() => client.readOriginal!("one", options), async () => {});
  assert.equal(Buffer.from(next.bytes).toString(), "original");
});
