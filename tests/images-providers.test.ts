import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ImageJob } from "../plugins/native/images/src/contract.js";
import { generateProviderImages, normalizeImageBaseUrl, type ImageProviderRequest } from "../plugins/native/images/src/providers.js";
import { runImageJob } from "../plugins/native/images/src/service-job.js";
import { IMAGES_DATABASE, ImagesStore } from "../plugins/native/images/src/store.js";
import { IMAGES_OWNER_FILES } from "../plugins/native/images/src/owner-files.js";
import { openPluginOwnerFiles } from "../apps/local-host/src/plugin-owner-files.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

// W5-01-IMGPORT-01: protocol requests contain no credentials and validate actual returned images.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const request: ImageProviderRequest = {
  protocol: "openai-images", base_url: "https://images.example/v1", model: "gpt-image-1.5",
  slot_id: "image-fixture", expected_revision: "fixed-revision",
  prompt: "一只纸雕狐狸", size: "1024x1024", aspect_ratio: "",
};

test("images: Host receives the original model, prompt, opaque connection revision and cancellation signal", async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const images = await generateProviderImages(request, signal, async (input, observedSignal) => {
    calls++;
    assert.equal(input, request);
    assert.equal(observedSignal, signal);
    assert.equal(input.expected_revision, "fixed-revision");
    assert.equal(Object.hasOwn(input, "credential_ref"), false);
    assert.equal(Object.hasOwn(input, "resolveCredential"), false);
    return [{ bytes: PNG, mime: "image/png" }];
  });
  assert.equal(calls, 1);
  assert.equal(images[0]?.mime, "image/png");
  assert.deepEqual(images[0]?.bytes, PNG);
});

test("images: Gemini selection and aspect ratio pass through without text emulation", async () => {
  const input = { ...request, protocol: "gemini" as const, model: "gemini-image", size: "", aspect_ratio: "16:9" };
  await generateProviderImages(input, new AbortController().signal, async (observed) => {
    assert.deepEqual(observed, input);
    return [{ bytes: PNG }];
  });
});

test("images: only HTTPS endpoints are accepted, with no credentials or secret-bearing query parameters; plain-HTTP loopback is refused too (decision 98)", () => {
  assert.equal(normalizeImageBaseUrl("https://example.com/v1/"), "https://example.com/v1");
  for (const url of ["http://localhost:8787/v1", "http://127.0.0.1:8787/v1", "http://[::1]:8787/v1", "http://example.com/v1", "https://user:pass@example.com/v1", "https://example.com?key=secret", "https://example.com/#fragment", "file:///tmp/image.png"]) assert.throws(() => normalizeImageBaseUrl(url));
});

test("images: empty output, unsupported signatures and MIME mismatches never become saved assets", async () => {
  for (const [outputs, code] of [
    [[], "images.no_image"],
    [[{ bytes: Buffer.from("<svg onload='steal()' />") }], "images.invalid_image"],
    [[{ bytes: PNG, mime: "image/jpeg" }], "images.invalid_image"],
  ] as const) await assert.rejects(generateProviderImages(request, new AbortController().signal, async () => outputs), { code });
});

test("images: bounds and magic-byte checks remain enforced after the Host returns, and every returned image is kept (B2 I1)", async () => {
  const large = Buffer.alloc(10 * 1024 * 1024); PNG.copy(large);
  assert.equal((await generateProviderImages(request, new AbortController().signal, async () => [{ bytes: large }]))[0]!.bytes.length, large.length);
  const huge = Buffer.alloc(20 * 1024 * 1024 + 1); PNG.copy(huge);
  await assert.rejects(generateProviderImages(request, new AbortController().signal, async () => [{ bytes: huge }]), { code: "images.response_too_large" });
  assert.equal((await generateProviderImages(request, new AbortController().signal, async () => Array.from({length:8}, () => ({bytes:PNG})))).length, 8);
});

test("images: cancellation stops local waiting even if an injected execution port ignores it", async () => {
  const controller = new AbortController();
  const pending = generateProviderImages(request, controller.signal, () => new Promise(() => {}));
  controller.abort();
  await assert.rejects(pending, { code: "images.cancelled" });
  await assert.rejects(generateProviderImages(request, controller.signal, async () => assert.fail("aborted call dispatched")), { name: "AbortError" });
});

for (const change of ["rename", "cancel", "revoke", "rebind-before-file"] as const) {
  test(`B-I1 C-09: paid image storage after ${change} during generation`, async t => {
    const home = mkdtempSync(join(tmpdir(), "images-paid-")), files = openPluginOwnerFiles(home, IMAGES_OWNER_FILES);
    const db = memoryPluginDatabase(IMAGES_DATABASE.schema);
    t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
    const now = new Date().toISOString(), connection = { id: request.slot_id, name: "Studio", model: request.model,
      api_format: request.protocol, base_url: request.base_url, created_at: now, updated_at: now };
    const job: ImageJob = { id: "original-job", project_id: "p", request_id: "paid-once", connection_id: connection.id, connection_name: connection.name,
      api_format: connection.api_format, model: connection.model, prompt: request.prompt, size: "", aspect_ratio: "", status: "running",
      images: [], error: "", created_at: now, finished_at: null };
    const unexpected = () => assert.fail("a generation does not change its binding or write through the read handle");
    const reader = new ImagesStore({ get: db.get, all: db.all, run: unexpected, savepoint: unexpected }, "p");
    const controller = new AbortController();
    let permitted = true;
    const control = { signal: controller.signal, async beforeEffect() { if (!permitted) throw new Error("grant revoked"); } };
    const write: Parameters<typeof runImageJob>[0]["write"] = (guard, apply) => db.transaction(guard.beforeEffect, tx => {
      guard.assert_authority_current?.();
      return apply(new ImagesStore(tx, "p"));
    });
    await write(control, store => store.insertJob(job, "input", [job.id]));
    const admittedWrites = db.committed();
    const binding = { connection_id: "account", available: true, has_key: true, revision: "initial", authorization_id: "original-grant" };
    let revision = binding.revision, authorizationId = binding.authorization_id;
    const sent = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
    const result = runImageJob({ job, connection, binding, control, current() {}, unchanged() {}, read: () => reader.getJob(job.id), write,
      files: { ...files, rootPath: () => home, write: async save => {
        // The provider has returned. The same account is bound again while the file service obtains write access.
        if (change === "rebind-before-file") { authorizationId = "new-grant"; revision = "rebound"; }
        return save(files);
      } },
      imageGeneration: { inspect: () => ({ ...binding, revision, authorization_id: authorizationId }), connections: () => [], bind: unexpected, unbind: unexpected,
        async generate() { sent.resolve(); await reply.promise; return { revision: binding.revision, images: [{ bytes: PNG, mime: "image/png" }] }; } },
    });
    await sent.promise;
    if (change === "rename") revision = "edited";
    if (change === "cancel") controller.abort();
    if (change === "revoke") permitted = false; // Only the platform's asynchronous beforeEffect reports this loss.
    reply.resolve();
    const outcome = await result, stored = reader.getJob(job.id);
    if (change === "rename") {
      assert.equal(outcome, "recorded");
      assert.equal(stored.status, "succeeded");
      assert.equal(stored.images.length, 1);
      assert.deepEqual(files.read(`assets/${stored.images[0]!.filename}`), PNG);
    } else {
      assert.equal(outcome, "interrupted");
      if (change === "rebind-before-file") assert.equal(authorizationId, "new-grant");
      assert.deepEqual(stored, job);
      assert.equal(db.committed(), admittedWrites);
      assert.deepEqual(files.list("assets"), []);
    }
  });
}
