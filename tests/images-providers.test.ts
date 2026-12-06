import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { imagesActions as actions, imagesErrors, type ImageGeneration, type ImageProviderRequest } from "@molis-ai/molis-work-plugin-images";
import { imageRuntimeFixture } from "./fixtures/images-runtime.js";

// W5-01-IMGPORT-01: protocol requests contain no credentials and validate actual returned images.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const request: ImageProviderRequest = {
  protocol: "openai-images", base_url: "https://images.example/v1", model: "gpt-image-1.5",
  slot_id: "fef3481e-b8f4-4987-8017-799a490c9003", expected_revision: "fixed-revision",
  prompt: "一只纸雕狐狸", size: "1024x1024",
};
const inProcessProvider = { inference: false as const, provider: { origin: new URL(request.base_url).origin } };

test("images: Host receives the original model, prompt, opaque connection revision and cancellation signal", async t => {
  const send = t.mock.fn<ImageGeneration>(async () => [{ bytes: PNG, mime: "image/png" }]);
  const f = await providerFixture(t, send);
  const done = await f.finish((await f.start()).id);
  assert.equal(send.mock.callCount(), 1);
  const [input, signal] = send.mock.calls[0]!.arguments;
  assert.deepEqual(input, request);
  assert.equal(input.expected_revision, "fixed-revision");
  assert.equal(Object.hasOwn(input, "credential_ref"), false);
  assert.equal(Object.hasOwn(input, "resolveCredential"), false);
  assert.ok(signal instanceof AbortSignal);
  assert.equal(done.status, "succeeded");
  assert.equal(done.images[0]?.mime_type, "image/png");
  assert.deepEqual(f.files.read(`assets/${done.images[0]!.filename}`), PNG);
});

test("images: Gemini selection and aspect ratio pass through without text emulation", async t => {
  const { size: _size, ...target } = request;
  const input = { ...target, protocol: "gemini" as const, model: "gemini-image", aspect_ratio: "16:9" };
  const send = t.mock.fn<ImageGeneration>(async () => [{ bytes: PNG }]);
  const f = await providerFixture(t, send);
  assert.equal((await f.finish((await f.start(input)).id)).status, "succeeded");
  assert.deepEqual(send.mock.calls[0]!.arguments[0], input);
});

test("images: only HTTPS endpoints are accepted, with no credentials or secret-bearing query parameters; plain-HTTP loopback is refused too (decision 98)", async t => {
  const f = await imageRuntimeFixture(t, inProcessProvider);
  const client = f.client();
  const save = (base_url: string) => client.invoke(actions.saveConnection, { ...f.input, base_url });
  const { connection } = await save("https://example.com/v1/");
  assert.equal(connection.base_url, "https://example.com/v1");
  const before = await client.invoke(actions.connections, {});
  for (const url of ["http://localhost:8787/v1", "http://127.0.0.1:8787/v1", "http://[::1]:8787/v1", "http://example.com/v1", "https://user:pass@example.com/v1", "https://example.com?key=secret", "https://example.com/#fragment", "file:///tmp/image.png"]) {
    await assert.rejects(save(url));
  }
  assert.deepEqual(await client.invoke(actions.connections, {}), before);
});

// The public job stores the provider failure's message. Observe the real error factory as well to retain the exact code check.
async function expectProviderFailure(t: TestContext, f: Awaited<ReturnType<typeof providerFixture>>, reason: "no_image" | "invalid_image") {
  const before = f.files.list("assets");
  const raise = t.mock.method(imagesErrors, reason);
  try {
    const failed = await f.finish((await f.start()).id);
    assert.equal(failed.status, "failed");
    const error = raise.mock.calls[0]?.result;
    assert.ok(error);
    assert.equal(error.code, `images.${reason}`);
    assert.equal(failed.error, error.message);
    assert.deepEqual(failed.images, []);
    assert.deepEqual(f.files.list("assets"), before);
  } finally { raise.mock.restore(); }
}

test("images: empty output and unsupported signatures never become saved assets", async t => {
  let output: Awaited<ReturnType<ImageGeneration>> = [];
  const f = await providerFixture(t, async () => output);
  for (const [images, reason] of [
    [[], "no_image"],
    [[{ bytes: Buffer.from("<svg onload='steal()' />") }], "invalid_image"],
  ] as const) {
    output = images;
    await expectProviderFailure(t, f, reason);
  }
});

// 113-6 ③ C15: the pictures were paid for. A large one is kept, one the provider labelled with the wrong type is kept as what its
// bytes are, and one file that is not a picture is left out without taking the others with it. The magic-byte check stays.
test("C15 images: every real picture that came back is kept, however large or mislabelled; a file that is not one is left out alone", async t => {
  const huge = Buffer.alloc(20 * 1024 * 1024 + 1); PNG.copy(huge);
  let output: Awaited<ReturnType<ImageGeneration>> = [{ bytes: huge }];
  const f = await providerFixture(t, async () => output);
  const saved = await f.finish((await f.start()).id);
  assert.equal(f.files.read(`assets/${saved.images[0]!.filename}`)?.byteLength, huge.length);
  output = [{ bytes: PNG, mime: "image/jpeg" }, { bytes: Buffer.from("<svg onload='steal()' />") }, { bytes: PNG }];
  const mixed = await f.finish((await f.start()).id);
  assert.equal(mixed.status, "succeeded");
  assert.deepEqual(mixed.images.map(image => image.mime_type), ["image/png", "image/png"]);
  output = Array.from({ length: 8 }, () => ({ bytes: PNG }));
  const batch = await f.finish((await f.start()).id);
  assert.equal(batch.images.length, 8);
});

test("images: cancellation stops local waiting even if an injected execution port ignores it", async t => {
  const controller = new AbortController(), sent = Promise.withResolvers<AbortSignal>();
  const send = t.mock.fn<ImageGeneration>((_input, signal) => { sent.resolve(signal); return new Promise<never>(() => {}); });
  const f = await providerFixture(t, send, { signal: controller.signal });
  const cancelled = t.mock.method(imagesErrors, "cancelled");
  const job = await f.start(), signal = await sent.promise;
  assert.equal(signal.aborted, false);
  controller.abort();
  assert.equal(signal.reason, controller.signal.reason);
  assert.equal((await f.finish(job.id)).status, "interrupted");
  assert.equal(cancelled.mock.calls[0]?.result?.code, "images.cancelled");
  const cancelledClient = f.runtime.client("project-a", { signal: controller.signal });
  await assert.rejects(cancelledClient.invoke(actions.start, { connection_id: job.connection_id, request_id: randomUUID(), prompt: request.prompt }), { name: "AbortError" });
  assert.equal(send.mock.callCount(), 1, "an already-aborted call never reaches the provider");
});

/** Exercise the installed Images actions with a controllable vendor. The host still owns grants, transactions and files. */
async function providerFixture(t: TestContext, generate: ImageGeneration, hooks: {
  signal?: AbortSignal;
  beforeEffect?(): void;
  beforeFile?(binding: { authorization_id: string; revision: string }): void;
} = {}) {
  const binding = { connection_id: "account", available: true, has_key: true, revision: request.expected_revision, authorization_id: "original-grant" };
  let writes = 0, finished: Promise<unknown> | undefined;
  const unexpected = () => assert.fail("a generation does not change its binding or write through the read handle");
  const runtime = await imageRuntimeFixture(t, { ...inProcessProvider, context(context) {
    if (context.project_id !== "project-a") return context;
    const services = context.services;
    assert.ok(services);
    const { background, database, ownerFiles } = services;
    return { ...context, services: { ...services,
      imageGeneration: {
        connections: () => [], inspect: () => ({ ...binding }), bind: unexpected, unbind: unexpected,
        async generate(input, options) { return { revision: input.expected_revision, images: await generate(input, options!.signal!) }; },
      },
      background: { ...background!, async start(work, options) {
        const execution = await background!.start(control => work({ ...control,
          ...(hooks.signal ? { signal: AbortSignal.any([control.signal!, hooks.signal]) } : {}),
          beforeEffect: async () => { await control.beforeEffect(); hooks.beforeEffect?.(); },
        }), options);
        finished = execution.result;
        return execution;
      } },
      database: { ...database!, transaction: (guard, apply) => database!.transaction(guard, tx => { writes++; return apply(tx); }) },
      ownerFiles: { ...ownerFiles!, write: save => ownerFiles!.write(writer => { hooks.beforeFile?.(binding); return save(writer); }) },
    } };
  } });
  const ports = runtime.contexts.find(context => context.project_id === "project-a")!.services!;
  const client = runtime.client();
  return { runtime, binding, files: ports.ownerFiles!, db: { committed: () => writes },
    storedJob: (id: string) => ports.database!.get("SELECT * FROM jobs WHERE id = ?", [id]),
    async start(input = request) {
      const { connection } = await client.invoke(actions.saveConnection, {
        create_id: input.slot_id, name: "Studio", api_format: input.protocol, base_url: input.base_url, model: input.model,
      });
      const { job } = await client.invoke(actions.start, { request_id: randomUUID(), connection_id: connection.id, prompt: input.prompt,
        ...(input.size ? { size: input.size } : {}), ...(input.aspect_ratio ? { aspect_ratio: input.aspect_ratio } : {}) });
      return job;
    },
    async finish(id: string) {
      assert.ok(finished, "a generation was admitted to the background");
      await finished;
      return (await client.invoke(actions.get, { id })).job;
    },
  };
}

for (const change of ["rename", "cancel", "revoke", "rebind-before-file"] as const) {
  test(`B-I1 C-09: paid image storage after ${change} during generation`, async t => {
    const controller = new AbortController(), sent = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
    let permitted = true;
    const f = await providerFixture(t, async () => {
      sent.resolve();
      await reply.promise;
      return [{ bytes: PNG, mime: "image/png" }];
    }, {
      signal: controller.signal,
      beforeEffect() { if (!permitted) throw new Error("grant revoked"); },
      beforeFile(binding) {
        if (change === "rebind-before-file") {
          binding.authorization_id = "new-grant";
          binding.revision = "rebound";
        }
      },
    });
    const { db, files } = f;
    const accepted = await f.start();
    await sent.promise;
    const job = f.storedJob(accepted.id);
    assert.ok(job);
    const admittedWrites = db.committed();
    if (change === "rename") f.binding.revision = "edited";
    if (change === "cancel") controller.abort();
    if (change === "revoke") permitted = false;
    reply.resolve();
    const result = await f.finish(accepted.id);
    if (change === "rename") {
      assert.equal(result.status, "succeeded");
      assert.equal(result.images.length, 1);
      assert.deepEqual(files.read(`assets/${result.images[0]!.filename}`), PNG);
    } else {
      const outcome = result.status, authorizationId = f.binding.authorization_id, stored = f.storedJob(accepted.id);
      assert.equal(outcome, "interrupted");
      if (change === "rebind-before-file") assert.equal(authorizationId, "new-grant");
      assert.deepEqual(stored, job);
      assert.equal(db.committed(), admittedWrites);
      assert.deepEqual(files.list("assets"), []);
    }
  });
}
