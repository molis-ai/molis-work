import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginImageGenerationClient, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MolisWorkLocalHost, forgetPluginImageBindings, homeStores, pluginImageGenerationFor, pluginImageNamespace, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { MemoryPluginConsentLedger, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { IMAGE_PNG } from "./fixtures/images-runtime.js";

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
function imageManifest(pluginId: string, options: { store_name?: string; permissions?: readonly string[] } = {}): PluginManifest {
  const permissions = options.permissions ?? [IMAGE.read_permission, IMAGE.write_permission, IMAGE.generate_permission, "model:invoke"];
  return { plugin_uuid: pluginId, version: "1.0.0", name: "image port", kind: "app", publisher: { publisher_id: "example", signature: "probe-image" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], permissions: permissions.map(permission => ({ permission, reason: "probe" })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    image_generation: { store_name: options.store_name ?? "images", ...IMAGE } } as PluginManifest;
}

function platformHome(directory: string): Parameters<typeof pluginImageGenerationFor>[0] {
  return { directory, completeText: () => undefined, stores: homeStores(), consents: new MemoryPluginConsentLedger(),
    assertStorageOwner: () => { throw new Error("no step here takes the Home's storage owner"); } };
}

function startContext(pluginId: string, grants: readonly string[]): PluginStartContext {
  return { install_id: "image-port", installation_generation: "1", provider_id: "image-port", plugin_id: pluginId, version: "1.0.0", deployment: "local",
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
    const definition: PluginDefinition = { manifest, async start() { return { kind: "app", views: [], actions: [] }; } };
    assert.throws(() => pluginImageGenerationFor(home, definition, startContext(OTHER, []), manifest.image_generation, () => {}), refused("plugin.declaration_invalid"), missing);
  }
  const bare = { ...imageManifest(OTHER) }; delete (bare as { image_generation?: unknown }).image_generation;
  assert.equal(pluginImageGenerationFor(home, { manifest: bare, async start() { return { kind: "app", views: [], actions: [] }; } }, startContext(OTHER, []), undefined, () => {}), undefined,
    "a plugin that declares no image generation is given no client");
});

/** A Home with an inference owner and a provider on this machine, and the image client the Host builds for a plugin that declared generation. */
async function rig(t: test.TestContext, options: { store_name?: string } = {}) {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const home = await mkdtemp(join(tmpdir(), "plugin-image-port-"));
  const owner = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const requests: string[] = [];
  const provider = createServer((request, response) => { requests.push(request.url ?? ""); request.resume(); response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ data: [{ b64_json: IMAGE_PNG }] })); });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); await owner.close(); await rm(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache();
  });
  const address = provider.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`, url = `${origin}/v1`;
  const manifest = imageManifest(PLUGIN, options);
  const definition: PluginDefinition = { manifest, async start() { return { kind: "app", views: [], actions: [] }; } };
  const grants = manifest.permissions.map(entry => entry.permission);
  const context = startContext(PLUGIN, grants);
  const client = pluginImageGenerationFor(platformHome(home), definition, context, manifest.image_generation, () => {});
  assert.ok(client, "a plugin that declared image generation is given the client");
  const account = (name: string, pinned?: string) => {
    const created = withConnectorConnections(home, store => store.createToken({ serviceId: "image-api", displayName: name, token: `image-${name}` }));
    if (pinned) withConnectorConnections(home, store => store.assertTarget(created.connection_id, "image-api", pinned));
    return created.connection_id;
  };
  const targetOf = (id: string) => withConnectorConnections(home, store => store.targetOrigin(id));
  const boundUnder = (namespace: string, slot = "main") => withConnectorConnections(home, store => store.binding("home", namespace, slot)?.connection_id ?? null);
  const bound = (slot = "main") => boundUnder(pluginImageNamespace(PLUGIN), slot);
  /** One call inside the plugin's own concurrent command, as the Runtime's scope of an installed action names it. */
  const inAction = <T>(work: (image: PluginImageGenerationClient) => Promise<T>, permissions: readonly string[] = grants,
    shape: { operation?: "command" | "query"; scheduling?: "serial" } = {}): Promise<T> => {
    const operation = shape.operation ?? "command";
    const action: ActionDefinition<null, null> = { capability_id: "generated.imageport.draw", version: 1, operation, action: { title: "draw", description: "probe",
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
  withConnectorConnections(r.home, store => store.bind({ scopeId: "home", pluginId: namespace, slotId: "main", serviceId: "image-api", connectionId: elsewhere }));
  // Each generate carries the revision the connection really has (asked first), so the only thing that can refuse it is the pin rule.
  const generate = async () => r.inAction(async image => {
    const state = await image.inspect({ slot_id: "main", base_url: r.url });
    return image.generate({ slot_id: "main", base_url: r.url, expected_revision: state.revision, protocol: "openai-images", model: "fixture", prompt: "一只猫" });
  });
  await assert.rejects(generate(), unavailable, "generate: pinned elsewhere");
  // Bound by the person's own use of the namespace to a connection nobody has used yet: generate must not be the first use, whatever address it names.
  withConnectorConnections(r.home, store => store.unbind("home", namespace, "main"));
  withConnectorConnections(r.home, store => store.bind({ scopeId: "home", pluginId: namespace, slotId: "main", serviceId: "image-api", connectionId: never }));
  await assert.rejects(generate(), unavailable, "generate: bound to a connection that was never pinned");
  assert.equal(r.targetOf(never), null, "generate did not pin it");
  withConnectorConnections(r.home, store => store.unbind("home", namespace, "main"));
  await assert.rejects(generate(), unavailable, "generate: nothing bound");
  assert.equal(tables(), before, "no refusal pinned, bound or moved a connection");
  assert.deepEqual(r.requests, [], "nothing was sent to the provider");
});

test("BL-491 RAC-2632 bind and unbind need a command, generate a concurrent action, and every address is HTTPS or this machine's HTTP without credentials, query or fragment", async t => {
  const r = await rig(t);
  const pinned = r.account("pinned", r.origin);
  const query = { operation: "query" } as const, serial = { scheduling: "serial" } as const;
  await assert.rejects(r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned), undefined, query), refused("plugin.image_action_required"), "bind in a query");
  await assert.rejects(r.inAction(image => image.unbind("main"), undefined, query), refused("plugin.image_action_required"), "unbind in a query");
  assert.equal(r.bound(), null);
  for (const base_url of ["http://images.example.com/v1", "https://user:key@images.example.com/v1", "https://images.example.com/v1?key=1", "https://images.example.com/v1#x", "file:///v1", "not a url"]) {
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

test("BL-491 RAC-2631 what a declaration names does not move a plugin's slots: one that names another plugin's namespace still binds only under its own", async t => {
  const r = await rig(t, { store_name: pluginImageNamespace(OTHER) });
  const pinned = r.account("pinned", r.origin);
  await r.inAction(image => image.bind({ slot_id: "main", base_url: r.url }, pinned));
  assert.equal(r.bound(), pinned, "bound under the name derived from its own UUID");
  assert.equal(r.boundUnder(pluginImageNamespace(OTHER)), null, "never under the name it declared");
  assert.equal(r.boundUnder("images"), null);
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
  withConnectorConnections(r.home, store => store.bind({ scopeId: "home", pluginId: pluginImageNamespace(OTHER), slotId: "main", serviceId: "image-api", connectionId: pinned }));
  forgetPluginImageBindings(r.home, PLUGIN);
  assert.equal(r.bound(), null);
  assert.equal(r.bound("second"), null);
  assert.equal(r.boundUnder(pluginImageNamespace(OTHER)), pinned, "another plugin's slot is not touched");
  assert.equal(r.targetOf(pinned), r.origin, "the account is the person's");
  const empty = await mkdtemp(join(tmpdir(), "plugin-no-connectors-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  forgetPluginImageBindings(empty, PLUGIN);
  assert.equal(existsSync(join(empty, "connectors")), false, "a Home that never had connectors gets none made");
});
