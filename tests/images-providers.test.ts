import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { imagesActions as actions, imagesErrors, type ImageGeneration, type ImageProviderRequest } from "@molis-ai/molis-work-plugin-images";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { type PluginImageModel } from "@molis-ai/molis-work-contracts/platform/plugin";
import { imageRuntimeFixture } from "./fixtures/images-runtime.js";

// W5-01-IMGPORT-01: protocol requests contain no credentials and validate actual returned images.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const request: ImageProviderRequest = {
  model: { provider_id: "studio", model_id: "gpt-image-1.5" }, expected_revision: "fixed-revision",
  prompt: "一只纸雕狐狸\n  白い背景  🦊\n  Orange paper.", size: "1024x1024",
};
const inProcessProvider = { inference: false as const, provider: { origin: "https://images.example" } };

test("images: Host receives the original model, prompt, opaque revision and cancellation signal", async t => {
  const send = t.mock.fn<ImageGeneration>(async () => [{ bytes: PNG, mime: "image/png" }]);
  const f = await providerFixture(t, send);
  const done = await f.finish((await f.start()).id);
  assert.equal(send.mock.callCount(), 1);
  const [input, signal] = send.mock.calls[0]!.arguments;
  assert.deepEqual(input, request);
  assert.ok(signal instanceof AbortSignal);
  assert.equal(done.status, "succeeded");
  assert.equal(done.prompt, request.prompt, "the saved job keeps the exact prompt sent to the provider");
  assert.equal(done.images[0]?.mime_type, "image/png");
  assert.deepEqual(f.files.read(`assets/${done.images[0]!.filename}`), PNG);
});

test("images: Gemini selection and aspect ratio pass through without text emulation", async t => {
  const { size: _size, ...target } = request;
  const input = { ...target, model: { provider_id: "studio", model_id: "gemini-image" }, aspect_ratio: "16:9" };
  const send = t.mock.fn<ImageGeneration>(async () => [{ bytes: PNG }]);
  const f = await providerFixture(t, send);
  assert.equal((await f.finish((await f.start(input)).id)).status, "succeeded");
  assert.deepEqual(send.mock.calls[0]!.arguments[0], input);
});

// The public job stores the provider failure's reason code, never its words. Observe the real error factory as well to retain the exact code check.
async function expectProviderFailure(t: TestContext, f: Awaited<ReturnType<typeof providerFixture>>, reason: "no_image" | "invalid_image") {
  const before = f.files.list("assets");
  const raise = t.mock.method(imagesErrors, reason);
  try {
    const failed = await f.finish((await f.start()).id);
    assert.equal(failed.status, "failed");
    const error = raise.mock.calls[0]?.result;
    assert.ok(error);
    assert.equal(error.code, `images.${reason}`);
    assert.equal(failed.error, reason);
    assert.deepEqual(failed.images, []);
    assert.deepEqual(f.files.list("assets"), before);
  } finally { raise.mock.restore(); }
}

test("images: empty output and unsupported signatures never become saved assets", async t => {
  let output: Awaited<ReturnType<ImageGeneration>> = [];
  const f = await providerFixture(t, async () => output);
  const invalidPng = Buffer.from(PNG), invalidWebP = Buffer.from("RIFF____WEBP");
  invalidPng[12] = invalidPng[12]! | 0x80;
  invalidWebP[9] = invalidWebP[9]! | 0x80;
  for (const [images, reason] of [
    [[], "no_image"],
    [[{ bytes: Buffer.from("<svg onload='steal()' />") }], "invalid_image"],
    [[{ bytes: invalidPng }], "invalid_image"],
    [[{ bytes: invalidWebP }], "invalid_image"],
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
  await assert.rejects(cancelledClient.invoke(actions.start, { model: { provider_id: job.connection_id, model_id: job.model }, request_id: randomUUID(), prompt: request.prompt }), { name: "AbortError" });
  assert.equal(send.mock.callCount(), 1, "an already-aborted call never reaches the provider");
});

/** Exercise the installed Images actions with a controllable vendor. The host still owns grants, transactions and files. */
async function providerFixture(t: TestContext, generate: ImageGeneration, hooks: {
  signal?: AbortSignal;
  beforeEffect?(): void;
  beforeFile?(binding: { authorization_id: string; revision: string }): void;
} = {}) {
  const binding = { available: true, revision: request.expected_revision, authorization_id: "original-grant" };
  let models = (["gpt-image-1.5", "gemini-image"] as const).map((model_id, index): PluginImageModel => ({ provider_id: "studio", model_id, provider_name: "Studio", model_name: model_id,
    api_format: index ? "gemini-images" : "openai-images", available: true, is_default: !index }));
  let writes = 0, finished: Promise<unknown> | undefined;
  const runtime = await imageRuntimeFixture(t, { ...inProcessProvider, context(context) {
    if (context.project_id !== "project-a") return context;
    const services = context.services;
    assert.ok(services);
    const { background, database, ownerFiles } = services;
    return { ...context, services: { ...services,
      imageGeneration: {
        models: () => models, inspect: () => ({ ...binding }),
        async generate(input, options) { return { images: await generate(input, options!.signal!) }; },
      },
      background: { ...background!, async start(work, options) {
        const execution = await background!.start(control => work({ ...control,
          ...(hooks.signal ? { signal: AbortSignal.any([control.signal!, hooks.signal]) } : {}),
          beforeEffect: async () => { await control.beforeEffect(); hooks.beforeEffect?.(); },
        }), options);
        finished = execution.result;
        return execution;
      } },
      database: { ...database!, transaction: (apply, options) => database!.transaction(tx => { writes++; return apply(tx); }, options) },
      ownerFiles: { ...ownerFiles!, write: save => ownerFiles!.write(writer => { hooks.beforeFile?.(binding); return save(writer); }) },
    } };
  } });
  const ports = runtime.contexts.find(context => context.project_id === "project-a")!.services!;
  const client = runtime.client();
  return { runtime, binding, files: ports.ownerFiles!, db: { committed: () => writes },
    pickDefault(modelId: string) { models = models.map(model => ({ ...model, is_default: model.model_id === modelId })); },
    useFormat(api_format: PluginImageModel["api_format"]) {
      models = models.map(model => model.model_id === request.model.model_id ? { ...model, api_format } : model);
    },
    storedJob: (id: string) => ports.database!.get("SELECT * FROM jobs WHERE id = ?", [id]),
    async start(input = request) {
      const { job } = await client.invoke(actions.start, { request_id: randomUUID(), model: input.model, prompt: input.prompt,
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

for (const change of ["rename", "cancel", "revoke", "rekey-before-file"] as const) {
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
        if (change === "rekey-before-file") {
          binding.authorization_id = "new-grant";
          binding.revision = "rekeyed";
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
      if (change === "rekey-before-file") assert.equal(authorizationId, "new-grant");
      assert.deepEqual(stored, job);
      assert.equal(db.committed(), admittedWrites);
      assert.deepEqual(files.list("assets"), []);
    }
  });
}

// RAC-143 (folded from tests/images-plugin.e2e.test.ts):
// When an accepted POST /jobs returns malformed JSON (200 "not-json"), the shared molisWorkRequest parser raises
// `ui_host.invalid_response`, Images retains `pending: { request_id, fingerprint }` in sessionStorage, and an explicit
// retry sends the exact same request_id + body -> 1 persisted job, 1 provider call, and pending clears on confirmation.
test("RAC-143: accepted Images POST with malformed JSON keeps its pending key; retry confirms one job and one provider call", t => retryImage(t));
test("Images: a new default model cannot replace an unconfirmed generation on refresh or reload", t => retryImage(t, "default"));
test("Images: a model switching from size to aspect ratio cannot resubmit an unconfirmed generation", t => retryImage(t, "format"));

async function retryImage(t: TestContext, change?: "default" | "format") {
  const send = t.mock.fn<ImageGeneration>(async () => [{ bytes: PNG, mime: "image/png" }]);
  const f = await providerFixture(t, send);
  const client = f.runtime.client();

  const storage = new Map<string, string>();
  const draftKey = "molis-work-images-draft:project-a";
  type Node = {
    value: string; textContent: string; disabled: boolean; hidden: boolean; open: boolean; isConnected: boolean; lang: string;
    dataset: Record<string, string>; attrs: Record<string, string>;
    children: Node[] & { item(i: number): Node | null };
    classList: { toggle(k: string, v?: boolean): void; add(...k: string[]): void; remove(...k: string[]): void };
    listeners: Record<string, Array<(e: unknown) => void>>;
    setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void;
    addEventListener(type: string, fn: (e: unknown) => void): void;
    removeEventListener(type: string, fn: (e: unknown) => void): void;
    prepend(...children: Node[]): void; replaceChildren(...children: unknown[]): void; append(...children: unknown[]): void;
    insertBefore(child: Node, before: Node | null): Node; replaceWith(next: Node): void; remove(): void;
    querySelector(sel: string): Node | null; querySelectorAll(sel: string): Node[];
    closest(sel: string): Node | null; setCustomValidity(msg: string): void;
    reportValidity(): boolean;
  };
  const makeNode = (value = ""): Node => {
    const classes = new Set<string>();
    const children = Object.assign([] as Node[], { item(i: number) { return children[i] ?? null; } });
    const node: Node = {
      value, textContent: "", disabled: false, hidden: false, open: false, isConnected: true, lang: "zh",
      dataset: {}, attrs: {}, children, listeners: {},
      classList: {
        toggle(k, v) { if (v ?? !classes.has(k)) classes.add(k); else classes.delete(k); },
        add(...k) { k.forEach(x => classes.add(x)); },
        remove(...k) { k.forEach(x => classes.delete(x)); },
      },
      setAttribute(k, v) { node.attrs[k] = String(v); },
      getAttribute(k) { return Object.hasOwn(node.attrs, k) ? node.attrs[k]! : null; },
      removeAttribute(k) { delete node.attrs[k]; },
      addEventListener(type, fn) { (node.listeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) { node.listeners[type] = (node.listeners[type] || []).filter(x => x !== fn); },
      prepend(...nodes) { children.unshift(...nodes); }, replaceChildren() { children.length = 0; }, append() {},
      insertBefore(child) { children.push(child); return child; }, replaceWith() {}, remove() {},
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, setCustomValidity() {},
      reportValidity() { return true; },
    };
    return node;
  };
  const nodes = new Map<string, Node>();
  const getNode = (sel: string) => {
    let existing = nodes.get(sel);
    if (!existing) { existing = makeNode(); nodes.set(sel, existing); }
    return existing;
  };
  const root = makeNode();
  root.querySelector = sel => getNode(sel);
  root.querySelectorAll = () => [];

  const posts: Array<Record<string, unknown>> = [];
  const accepted: Array<{ status: number; id: string }> = [];
  const failures: Array<{ code?: string; status?: number }> = [];
  const prefix = `/projects/project-a/api/plugins/${builtinPluginUuid("images")}`;

  const postKeys: (string | null)[] = [];
  const mockFetch = async (input: string, init?: { method?: string; body?: string; headers?: HeadersInit }) => {
    const url = String(input), method = init?.method ?? "GET";
    if (method === "GET" && url.endsWith("/models")) {
      const data = await client.invoke(actions.models, {});
      return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (method === "GET" && url.includes("/jobs")) {
      const data = await client.invoke(actions.list, {});
      return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (method === "POST" && url.endsWith("/jobs")) {
      const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      posts.push(body);
      postKeys.push(new Headers(init?.headers).get("x-molis-work-idempotency-key"));
      const result = await client.invoke(actions.start, body as unknown as (typeof actions.start extends ActionDefinition<infer Input, unknown> ? Input : never));
      accepted.push({ status: 202, id: result.job.id });
      if (posts.length === 1) {
        return new Response("not-json", { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify(result), { status: 202, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  const sessionStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
  };
  const win: Record<string, unknown> = {
    fetch: mockFetch, Response, Headers, AbortController, AbortSignal, URL, URLSearchParams,
    crypto: { randomUUID },
    sessionStorage,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn: () => void) => { void fn; return 0; },
    clearTimeout() {},
    Option: class { dataset = {}; constructor(readonly text: string) {} },
    document: {
      documentElement: makeNode(),
      querySelector: () => null,
      addEventListener() {},
      createElement: () => makeNode(),
    },
    location: { origin: "http://127.0.0.1:4173", pathname: "/projects/project-a/" },
  };
  win.window = win;
  win.globalThis = win;
  const ctx = vm.createContext(win);
  vm.runInContext(pageTextScript("zh", "images"), ctx);
  vm.runInContext(UI_REQUEST_CLIENT_SCRIPT, ctx);
  const realRequest = (win as { molisWorkRequest: (...args: unknown[]) => Promise<unknown> }).molisWorkRequest;
  (win as { molisWorkRequest: (...args: unknown[]) => Promise<unknown> }).molisWorkRequest = Object.assign(async (...args: unknown[]) => {
    try { return await realRequest(...args); }
    catch (error) {
      failures.push({ code: (error as { code?: string }).code, status: (error as { status?: number }).status });
      throw error;
    }
  }, realRequest);

  const visibleCallbacks: Array<(signal: AbortSignal) => void> = [];
  const life = {
    alive: true,
    signal: new AbortController().signal,
    listen(target: Node | undefined, type: string, handler: (e: unknown) => void) { target?.addEventListener?.(type, handler); },
    own() {},
    whenVisible(cb: (signal: AbortSignal) => void) { visibleCallbacks.push(cb); },
    fetch: mockFetch,
    assertCurrent() {},
    abortSignal: () => new AbortController().signal,
  };
  const mount = vm.runInContext(pageClientScript("images"), ctx) as (host: unknown) => void;
  let refresh!: (event: { signal: AbortSignal; trigger: "manual" }) => Promise<void>;
  const open = async () => {
    nodes.clear();
    visibleCallbacks.length = 0;
    root.listeners = {};
    mount({
      root,
      pluginId: "9be7b865-e8f0-45b5-9a69-56d79237ad94",
      projectId: () => "project-a",
      pluginRoute: (path: string) => prefix + path,
      mountPluginClient: () => life,
      onRefresh: (read: typeof refresh) => { refresh = read; return () => {}; },
      loadMedia() {},
    });
    for (const cb of visibleCallbacks) cb(new AbortController().signal);
    // Wait for the first reads of the models and the jobs: the default model is picked.
    for (let tick = 0; tick < 20; tick++) await new Promise(resolve => setImmediate(resolve));
  };
  await open();
  getNode("[data-images-prompt]").value = "同一个请求只生成一次";
  getNode("[data-images-size]").value = "1024x1024";

  const submitForm = async () => {
    const handlers = getNode("[data-images-compose]").listeners.submit ?? [];
    assert.ok(handlers.length > 0, "compose submit listener registered");
    for (const h of handlers) h({ preventDefault() {} });
    for (let tick = 0; tick < 25; tick++) await new Promise(resolve => setImmediate(resolve));
  };

  if (change === "format") {
    const select = getNode("[data-images-model]");
    for (const listener of select.listeners.change ?? []) listener({ target: select });
  }
  await submitForm();
  const words = pageText("zh", "images");
  const note = getNode("[data-images-note]").textContent;
  assert.ok([words("common.request-client.we-can-t-tell-whether-finished-refresh-page"), words("images.compose.unconfirmed")]
    .some(message => message && note.includes(message)), note);
  const storedAfterFirst = JSON.parse(storage.get(draftKey) ?? "{}") as { pending?: { request_id: string; fingerprint: string } | null };
  assert.ok(storedAfterFirst.pending?.request_id && storedAfterFirst.pending?.fingerprint,
    "both retry credentials remain in sessionStorage after malformed 200 JSON");
  assert.deepEqual(failures, [{ code: "ui_host.invalid_response", status: 200 }],
    "the real shared molisWorkRequest JSON parser raises ui_host.invalid_response");
  assert.equal(getNode("[data-images-generate]").disabled, false, "generate button unlocks for explicit retry");

  if (change === "format") {
    const read = () => refresh({ signal: life.signal, trigger: "manual" });
    f.useFormat("gemini-images");
    await read();
    assert.equal(getNode("[data-images-generate]").disabled, true, "the old choice cannot silently drop the size");
    assert.equal(getNode("[data-images-model-reselect]").hidden, false);
    await open();
    await submitForm();
    assert.equal(posts.length, 1, "reloading and submitting an incompatible selection sends nothing");
    assert.equal(JSON.parse(storage.get(draftKey)!).pending.request_id, storedAfterFirst.pending.request_id);
    assert.equal(getNode("[data-images-size]").value, request.size);
    f.useFormat("openai-images");
    await read();
    assert.equal(getNode("[data-images-generate]").disabled, false);
    assert.equal(getNode("[data-images-model-reselect]").hidden, true);
  }
  if (change === "default") {
    f.pickDefault("gemini-image");
    const read = () => refresh({ signal: life.signal, trigger: "manual" });
    const selection = () => JSON.parse(getNode("[data-images-model]").value);
    await read();
    assert.deepEqual(selection(), [request.model.provider_id, request.model.model_id], "refresh keeps the original model");
    await open();
    assert.deepEqual(selection(), [request.model.provider_id, request.model.model_id], "the draft still names the model after reload");
    assert.equal(getNode("[data-images-prompt]").value, posts[0]!.prompt);
    assert.equal(getNode("[data-images-size]").value, request.size);
    assert.equal(getNode("[data-images-pending-note]").hidden, false);
    assert.equal(send.mock.callCount(), 1, "refresh and reload do not generate again");
  }
  await submitForm();
  assert.equal(posts.length, 2, "the person explicitly retries once");
  assert.deepEqual(posts[1], posts[0], "the retry keeps the exact original body and request_id");
  assert.equal(posts[0]!.request_id, storedAfterFirst.pending!.request_id);
  assert.ok(postKeys[0] && postKeys[1] && postKeys[0] !== postKeys[1], "each send has its own write key: the Host refuses one it has already served, and `request_id` is what names the job");
  assert.deepEqual(posts[0]!.model, request.model);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(posts[0]!).filter(([k]) => k !== "request_id"))), storedAfterFirst.pending!.fingerprint);
  assert.equal(accepted[0]!.status, 202);
  assert.deepEqual(accepted[1], accepted[0], "both accepted POSTs identify the same persisted job");
  const settled = await f.finish(accepted[0]!.id);
  assert.equal(settled.status, "succeeded");
  const history = await client.invoke(actions.list, {});
  assert.deepEqual(history.items.map(job => job.id), [accepted[0]!.id], "the server retains exactly one job");
  assert.equal(send.mock.callCount(), 1, "the image provider was called exactly once");
  const storedAfterRetry = JSON.parse(storage.get(draftKey) ?? "{}") as { pending?: unknown };
  assert.equal(storedAfterRetry.pending, null, "confirmed success clears the pending request");
  if (change === "default") {
    assert.equal(getNode("[data-images-pending-note]").hidden, true);
    assert.deepEqual(JSON.parse(getNode("[data-images-model]").value), ["studio", "gemini-image"], "a confirmed job releases the default");
  }
}
