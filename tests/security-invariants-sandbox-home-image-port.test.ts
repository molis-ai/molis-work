import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginImageGenerationClient, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { forgetPluginImageBindings, MolisWorkLocalHost, pluginImageGenerationFor, pluginImageNamespace } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { MemoryPluginConsentLedger, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { IMAGE_PNG } from "./fixtures/images-runtime.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";

// BL-491 (S-60, S-91): the Host's side of a plugin's image connections, the same for every plugin. A plugin never writes the name its
// slots are bound under: the Host derives it from the plugin's UUID (32 hex digits of its SHA-256). The pinned-origin rule is the Host's:
// a connection reaches only the address the person used it at, and a plugin's code can neither be the first to use it nor move it.
// Pictures crossing to a plugin's code in the ExtensionHost are tests/security-invariants-sandbox-image-ranges.test.ts; the person's
// connection card is tests/security-invariants-connection-card.test.ts (S-91 images).

const PLUGIN = "671e70a3-14c9-4dd3-9705-e1e3fd09b5ce", OTHER = "b49535bf-bb33-4f4a-9f89-d0b4b26868d9";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const refused = (code: string) => (error: unknown) => (error as { code?: string } | undefined)?.code === code;
const IMAGE = { read_permission: "image:read", write_permission: "image:write", generate_permission: "image:generate" } as const;

/** A Manifest that declares image generation, with `permissions` declared (all four by default). */
function imageManifest(pluginId: string, options: { permissions?: readonly string[] } = {}): PluginManifest {
  const permissions = options.permissions ?? [IMAGE.read_permission, IMAGE.write_permission, IMAGE.generate_permission, "model:invoke"];
  return { plugin_uuid: pluginId, name: "image port", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], permissions: permissions.map(permission => ({ permission, reason: "probe" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    image_generation: IMAGE } as PluginManifest;
}

function platformHome(directory: string): Parameters<typeof pluginImageGenerationFor>[0] {
  return { directory, completeText: () => undefined, consents: new MemoryPluginConsentLedger(),
    assertStorageOwner: () => { throw new Error("no step here takes the Home's storage owner"); }, storedServiceAllows: () => undefined };
}

function startContext(pluginId: string, grants: readonly string[]): PluginStartContext {
  return { install_id: "image-port", installation_generation: "1", provider_id: "image-port", plugin_id: pluginId, deployment: "local",
    grants: [...grants], requireGrant: () => {} };
}

test("BL-491 RAC-2631 a plugin's image slots are bound under a name the Host derives from its UUID: 32 hex digits, the same each time, another for another plugin, never a plugin's UUID", () => {
  assert.match(pluginImageNamespace(PLUGIN), /^imageconn-[0-9a-f]{32}$/u);
  assert.equal(pluginImageNamespace(PLUGIN), pluginImageNamespace(PLUGIN));
  assert.notEqual(pluginImageNamespace(PLUGIN), pluginImageNamespace(OTHER));
  // Every other binding in `connectors.db` is under a plugin's UUID; a derived name cannot be one, so it never meets another plugin's binding.
  assert.doesNotMatch(pluginImageNamespace(PLUGIN), UUID);
});

test("BL-491 RAC-2631 a Manifest that declares image generation without each permission it names, or without model:invoke, is refused where it is used", () => {
  const home = platformHome(tmpdir());
  for (const missing of [IMAGE.read_permission, IMAGE.write_permission, IMAGE.generate_permission, "model:invoke"]) {
    const manifest = imageManifest(OTHER, { permissions: [IMAGE.read_permission, IMAGE.write_permission, IMAGE.generate_permission, "model:invoke"].filter(item => item !== missing) });
    const definition: PluginDefinition = { manifest, async start() { return { views: [], actions: [] }; } };
    assert.throws(() => pluginImageGenerationFor(home, definition, startContext(OTHER, []), manifest.image_generation, () => {}), refused("plugin.declaration_invalid"), missing);
  }
  const bare = { ...imageManifest(OTHER) }; delete (bare as { image_generation?: unknown }).image_generation;
  assert.equal(pluginImageGenerationFor(home, { manifest: bare, async start() { return { views: [], actions: [] }; } }, startContext(OTHER, []), undefined, () => {}), undefined,
    "a plugin that declares no image generation is given no client");
});

/** A Home with an inference owner and a provider on this machine, and the image client the Host builds for a plugin that declared generation. */
async function rig(t: test.TestContext) {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const home = await mkdtemp(join(tmpdir(), "plugin-image-port-"));
  const owner = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const requests: string[] = [];
  const provider = await httpsImageProvider(t, (request, response) => { requests.push(request.url ?? ""); request.resume(); response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ data: [{ b64_json: IMAGE_PNG }] })); });
  t.after(async () => {
    await provider.close(); await owner.close(); await rm(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache();
  });
  // Images-style generation reaches only keyed HTTPS services (decision 98): a real HTTPS server under the fixture's own CA and DNS.
  const origin = provider.origin, url = `${origin}/v1`;
  const manifest = imageManifest(PLUGIN);
  const definition: PluginDefinition = { manifest, async start() { return { views: [], actions: [] }; } };
  const grants = manifest.permissions.map(entry => entry.permission);
  const context = startContext(PLUGIN, grants);
  const client = pluginImageGenerationFor(platformHome(home), definition, context, manifest.image_generation, () => {});
  assert.ok(client, "a plugin that declared image generation is given the client");
  const account = (name: string, pinned?: string) => {
    const created = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: name, token: `image-${name}` }));
    if (pinned) withConnectorConnections(home, store => store.assertTarget(created.connection_id, "model-api", pinned));
    return created.connection_id;
  };
  const targetOf = (id: string) => withConnectorConnections(home, store => store.targetOrigin(id));
  const boundUnder = (namespace: string, slot = "main") => withConnectorConnections(home, store => store.binding("home", namespace, slot)?.connection_id ?? null);
  const bound = (slot = "main") => boundUnder(pluginImageNamespace(PLUGIN), slot);
  /** One call inside the plugin's own concurrent command, as the Runtime's scope of an installed action names it. */
  const inAction = <T>(work: (image: PluginImageGenerationClient) => Promise<T>, permissions: readonly string[] = grants,
    shape: { operation?: "command" | "query"; scheduling?: "serial" } = {}): Promise<T> => {
    const operation = shape.operation ?? "command";
    const action: ActionDefinition<null, null> = { capability_id: "generated.imageport.draw", operation, action: { title: "draw", description: "probe",
      kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "home",
      ...(shape.scheduling === "serial" ? {} : { scheduling: "concurrent" as const }), audiences: ["user"], permissions: [...permissions], subject_kinds: [], input_schema: { type: "null" }, output_schema: { type: "null" } } };
    const caller: ActionExecutionContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...permissions], signal: new AbortController().signal, beforeEffect: async () => {} };
    return runInPluginAction({ install_id: context.install_id, installation_generation: context.installation_generation, definition: action, caller }, () => work(client!));
  };
  return { home, origin, url, client: client!, grants, account, targetOf, bound, boundUnder, inAction, requests };
}

test("BL-491 RAC-2632 the Host's client binds and generates only through a connection already pinned to the origin the call names, and a refusal changes nothing", async t => {
  const r = await rig(t);
  const never = r.account("never"), elsewhere = r.account("elsewhere", "https://other.example.com"), pinned = r.account("pinned", r.origin);
  const tables = () => JSON.stringify([r.targetOf(never), r.targetOf(elsewhere), r.targetOf(pinned), r.bound()]);
  const before = tables();
  const unavailable = refused("host.image_connection_unavailable");
  await assert.rejects(r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, never)), unavailable, "bind: never pinned");
  await assert.rejects(r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, elsewhere)), unavailable, "bind: pinned elsewhere");
  assert.equal(tables(), before);
  // Bound by something other than the plugin (the person's own use of the namespace), a generate still needs the pin to match the call's origin.
  const namespace = pluginImageNamespace(PLUGIN);
  withConnectorConnections(r.home, store => store.bind({ scopeId: "home", pluginId: namespace, slotId: "main", serviceId: "model-api", connectionId: elsewhere }));
  // Each generate carries the revision the connection really has (asked first), so the only thing that can refuse it is the pin rule.
  const generate = async () => r.inAction(async image => {
    const state = await image.inspect({ slot_id: "main", base_url: r.url });
    return image.generate({ slot_id: "main", base_url: r.url, expected_revision: state.revision, protocol: "openai-images", model: "fixture", prompt: "一只猫" });
  });
  await assert.rejects(generate(), unavailable, "generate: pinned elsewhere");
  // Bound by the person's own use of the namespace to a connection nobody has used yet: generate must not be the first use, whatever address it names.
  withConnectorConnections(r.home, store => store.unbind("home", namespace, "main"));
  withConnectorConnections(r.home, store => store.bind({ scopeId: "home", pluginId: namespace, slotId: "main", serviceId: "model-api", connectionId: never }));
  await assert.rejects(generate(), unavailable, "generate: bound to a connection that was never pinned");
  assert.equal(r.targetOf(never), null, "generate did not pin it");
  withConnectorConnections(r.home, store => store.unbind("home", namespace, "main"));
  await assert.rejects(generate(), unavailable, "generate: nothing bound");
  assert.equal(tables(), before, "no refusal pinned, bound or moved a connection");
  assert.deepEqual(r.requests, [], "nothing was sent to the provider");
});

test("BL-491 RAC-2632 bind and unbind need a command, generate a concurrent action, and every address is HTTPS without credentials, query or fragment (this machine's plain HTTP too, decision 98)", async t => {
  const r = await rig(t);
  const pinned = r.account("pinned", r.origin);
  const query = { operation: "query" } as const, serial = { scheduling: "serial" } as const;
  await assert.rejects(r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned), undefined, query), refused("plugin.image_action_required"), "bind in a query");
  await assert.rejects(r.inAction(image => image.unbind("main"), undefined, query), refused("plugin.image_action_required"), "unbind in a query");
  assert.equal(r.bound(), null);
  for (const base_url of ["http://images.example.com/v1", "http://127.0.0.1:9/v1", "https://user:key@images.example.com/v1", "https://images.example.com/v1?key=1", "https://images.example.com/v1#x", "file:///v1", "not a url"]) {
    await assert.rejects(r.inAction(image => image.bind({ slot_id: "main", base_url }, pinned)), refused("host.image_target_invalid"), base_url);
  }
  assert.equal(r.bound(), null, "no refused bind bound anything");
  await r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned));
  const state = await r.inAction(async image => image.inspect({ slot_id: "main", base_url: r.url }));
  const request = { slot_id: "main", base_url: r.url, expected_revision: state.revision, protocol: "openai-images", model: "fixture", prompt: "一只猫" } as const;
  await assert.rejects(r.inAction(image => image.generate(request), undefined, serial), refused("plugin.image_concurrent_required"), "generate in a serial action");
  await assert.rejects(r.inAction(image => image.generate(request), r.grants.filter(item => item !== "model:invoke")), refused("plugin.image_permission_undeclared"), "generate without model:invoke");
  assert.deepEqual(r.requests, [], "nothing was sent to the provider");
});

test("BL-491 RAC-2655 a connection the person pinned is bound by the plugin and used to generate, and an action without the permission cannot even ask", async t => {
  const r = await rig(t);
  const pinned = r.account("pinned", r.origin);
  await r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned));
  assert.equal(r.bound(), pinned);
  const listed = await r.inAction(async image => image.connections());
  assert.equal(listed.find(item => item.connection_id === pinned)?.target_origin, r.origin);
  const state = await r.inAction(async image => image.inspect({ slot_id: "main", base_url: r.url }));
  assert.equal(state.available, true);
  const result = await r.inAction(image => image.generate({ slot_id: "main", base_url: r.url, expected_revision: state.revision, protocol: "openai-images", model: "fixture", prompt: "一只猫" }));
  assert.equal(Buffer.from(result.images[0]!.bytes).toString("base64"), IMAGE_PNG);
  assert.deepEqual(r.requests, ["/v1/images/generations"]);
  // Without the action's permission the Runtime's client refuses, before the port.
  await assert.rejects(r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned), []), refused("plugin.image_permission_undeclared"));
});

test("BL-491 RAC-2635 forgetting a plugin's image slots unbinds them all and keeps the person's accounts", async t => {
  const r = await rig(t);
  const pinned = r.account("pinned", r.origin);
  await r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned));
  await r.inAction(image => image.bind({ slot_id: "second", base_url: r.url }, pinned));
  withConnectorConnections(r.home, store => store.bind({ scopeId: "home", pluginId: pluginImageNamespace(OTHER), slotId: "main", serviceId: "model-api", connectionId: pinned }));
  forgetPluginImageBindings(r.home, PLUGIN);
  assert.equal(r.bound(), null);
  assert.equal(r.bound("second"), null);
  assert.equal(r.boundUnder(pluginImageNamespace(OTHER)), pinned, "another plugin's slot is not touched");
  assert.equal(r.targetOf(pinned), r.origin, "the account is the person's");
  const empty = await mkdtemp(join(tmpdir(), "plugin-no-connectors-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  forgetPluginImageBindings(empty, PLUGIN);
  assert.equal(existsSync(join(empty, "connectors")), false, "a Home that never had connectors gets none made");
  assert.equal(existsSync(join(empty, "home")), false, "a Home that never had connectors gets no home.db made");
});

test("C3-4: in-flight image generation aborts promptly on pull-only authority failure and connection disconnect without 200ms SQLite polling", async t => {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const home = await mkdtemp(join(tmpdir(), "plugin-image-monitor-"));
  const owner = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  let releaseResponse: (() => void) | undefined;
  let enteredRequest: (() => void) | undefined;
  const provider = await httpsImageProvider(t, (request, response) => {
    request.resume();
    enteredRequest?.();
    const finish = () => {
      if (response.writableEnded) return;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ b64_json: IMAGE_PNG }] }));
    };
    releaseResponse = finish;
  });
  t.after(async () => {
    releaseResponse?.();
    await provider.close(); await owner.close(); await rm(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache();
  });
  const origin = provider.origin, url = `${origin}/v1`;
  const manifest = imageManifest(PLUGIN);
  const definition: PluginDefinition = { manifest, async start() { return { views: [], actions: [] }; } };
  const grants = manifest.permissions.map(entry => entry.permission);
  const context = startContext(PLUGIN, grants);
  const client = pluginImageGenerationFor(platformHome(home), definition, context, manifest.image_generation, () => {})!;
  const created = withConnectorConnections(home, store => store.createToken({ serviceId: "model-api", displayName: "mon", token: "image-mon" }));
  withConnectorConnections(home, store => store.assertTarget(created.connection_id, "model-api", origin));
  const action: ActionDefinition<null, null> = { capability_id: "generated.imageport.draw", operation: "command", action: { title: "draw", description: "probe",
    kind: "operation", effect: "local_write", scope: "home", scheduling: "concurrent", audiences: ["user"], permissions: [...grants], subject_kinds: [],
    input_schema: { type: "null" }, output_schema: { type: "null" } } };
  const runIn = <T>(work: () => Promise<T>, assertCurrent?: () => void) => runInPluginAction({
    install_id: context.install_id, installation_generation: context.installation_generation, definition: action,
    caller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...grants], signal: new AbortController().signal, beforeEffect: async () => {}, ...(assertCurrent ? { assert_authority_current: assertCurrent } : {}) },
  }, work);

  await runIn(() => client.bind({ slot_id: "main", base_url: url }, created.connection_id));
  const state = await runIn(async () => client.inspect({ slot_id: "main", base_url: url }));

  // 1. Pull-only caller authority failure is caught by the 200ms in-memory monitor while the provider is still in flight.
  let pullAllowed = true;
  let pullChecks = 0;
  const reached1 = new Promise<void>(resolve => { enteredRequest = resolve; });
  const pending1 = runIn(
    () => client.generate({ slot_id: "main", base_url: url, expected_revision: state.revision, protocol: "openai-images", model: "fixture", prompt: "猫" }),
    () => { pullChecks += 1; if (!pullAllowed) throw Object.assign(new Error("revoked"), { code: "actions.forbidden" }); },
  );
  await reached1;
  pullAllowed = false;
  await assert.rejects(pending1, refused("actions.forbidden"));
  assert.ok(pullChecks >= 2, "monitor polls pure in-memory dispatch.assertCurrent()");
  releaseResponse?.();

  // 2. Disconnecting the connection in flight still aborts immediately via withConnectorRequest signal.
  const reached2 = new Promise<void>(resolve => { enteredRequest = resolve; });
  const pending2 = runIn(() => client.generate({ slot_id: "main", base_url: url, expected_revision: state.revision, protocol: "openai-images", model: "fixture", prompt: "猫" }));
  await reached2;
  withConnectorConnections(home, store => store.disconnect(created.connection_id));
  await assert.rejects(pending2, refused("connector.request.changed"));
  releaseResponse?.();
});
