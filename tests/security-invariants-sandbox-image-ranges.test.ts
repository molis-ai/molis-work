import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginImageGenerationDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginImageGenerationClient, type PluginImageGenerationPort } from "@molis-ai/molis-work-plugin-runtime";
import { SERVICES_PLUGIN_ID, code, codePackageServices, serviceAction, servicesCode } from "./fixtures/code-package-services.js";

// BL-918 (specs/visual-ui-experience/work-items/batch27-sandbox-recovery/spec.md, S-60): a plugin's generated pictures reach its own code in
// the ExtensionHost as bytes, whole, through the Host's one image client, and only while the call that asked lasts. The Host's port and its
// pinned-origin rule (RAC-2632) are tests/security-invariants-sandbox-home-image-port.test.ts; the agent-host adapter's cap before any buffer
// is tests/prologue-inference-native.test.ts.

const KiB = 1024, MiB = 1024 * KiB;
const DECLARATION: PluginImageGenerationDeclaration = { read_permission: "image:read", write_permission: "image:write", generate_permission: "image:generate" };
const PERMISSIONS = ["image:read", "image:write", "image:generate", "model:invoke"];
const MANIFEST = { plugin_uuid: SERVICES_PLUGIN_ID, permissions: PERMISSIONS.map(permission => ({ permission, reason: "probe" })) };
const ADDRESS = "https://images.example.com/v1";
const REQUEST = { slot_id: "main", base_url: ADDRESS, expected_revision: "r1", protocol: "openai-images", model: "img-1", prompt: "一只猫" };
/** Distinct bytes per picture, so a picture cut, joined or swapped cannot pass for the right one. */
const picture = (size: number, seed: number) => { const bytes = new Uint8Array(size); for (let i = 0; i < size; i++) bytes[i] = (i * 31 + seed * 7) & 0xff; return bytes; };
const checksum = (bytes: Uint8Array) => { let sum = 0; for (const byte of bytes) sum = (sum * 31 + byte) >>> 0; return sum; };

/** The plugin's code: one generate, then it tells the Host (through `probe.delivered`) what it got, and returns it. */
const CODE = servicesCode({ draw: `
  const result = await services.imageGeneration.generate(input);
  const got = { revision: result.revision, images: result.images.map(image => ({ bytes: ArrayBuffer.isView(image.bytes), size: image.bytes.byteLength, sum: sum(image.bytes), mime: image.mime ?? null })) };
  await services.probe.delivered(got);
  return got;` }, "const sum = bytes => { let value = 0; for (const byte of bytes) value = (value * 31 + byte) >>> 0; return value; };");

/** A port the test holds: it answers `inspect` with the current revision and `generate` with the pictures, after `hold` if one is set. */
async function rig(t: test.TestContext, sizes: readonly number[]) {
  const packages = await codePackageServices(t);
  let binding = { connection_id: "c1", authorization_id: "grant-1", revision: "r1" };
  let active = true, pause: Promise<void> | undefined, reached: (() => void) | undefined;
  const generated: string[] = [], delivered: unknown[] = [];
  const port: PluginImageGenerationPort = {
    templates: () => [],
    connections: () => [],
    inspect: () => ({ ...binding, available: true, has_key: true }),
    bind: () => {}, unbind: () => {},
    generate: async () => {
      generated.push("generate"); reached?.(); await pause;
      return { images: sizes.map((size, index) => ({ bytes: picture(size, index), mime: "image/png" })), revision: "r1" };
    },
  };
  const gate = { install_id: "install-sbx", installation_generation: "g1", requireGrant: () => {},
    assertActive: () => { if (!active) throw new ActionError("actions.forbidden", "the installation stopped", { text_key: "" }); } };
  const imageGeneration = createPluginImageGenerationClient(MANIFEST, port, gate, DECLARATION);
  const started = await packages.start(CODE, { imageGeneration, probe: { delivered: (value: unknown) => { delivered.push(value); } } });
  const definition = serviceAction("draw", { permissions: PERMISSIONS, scheduling: "concurrent" });
  return {
    started, generated, delivered,
    draw: (caller: { signal?: AbortSignal; assert_authority_current?: () => void } = {}) => started.call("draw", REQUEST, { definition, caller }),
    /** Hold the next generate until the returned `open`; `at` settles once the Host's port is asked. */
    hold() {
      let open!: () => void;
      pause = new Promise<void>(resolve => { open = resolve; });
      const at = new Promise<void>(resolve => { reached = resolve; });
      return { at, open: () => { open(); pause = undefined; reached = undefined; } };
    },
    rebind: (id: string, revision: string) => { binding = { connection_id: id, authorization_id: `grant-${revision}`, revision }; },
    stop: () => { active = false; },
  };
}

test("BL-918 B27-IMG-01 a generated picture reaches the plugin's code whole: every picture, byte for byte, as bytes, from one generation", async t => {
  const sizes = [1 * MiB + 3, 700 * KiB, 4];
  const r = await rig(t, sizes);
  const expected = { revision: "r1", images: sizes.map((size, index) => ({ bytes: true, size, sum: checksum(picture(size, index)), mime: "image/png" })) };
  assert.deepEqual(await r.draw(), expected);
  assert.deepEqual(r.delivered, [expected]);
  assert.deepEqual(r.generated, ["generate"], "one generation for the whole result");
});

test("BL-918 B27-IMG-04 a picture is delivered only while its call lasts: cancelled, revoked, stopped or a changed connection while it is made, the plugin's code gets nothing", async t => {
  const r = await rig(t, [600 * KiB]);
  // Cancelled while the provider works.
  const cancel = new AbortController();
  let held = r.hold(), pending = r.draw({ signal: cancel.signal });
  await held.at; cancel.abort(); held.open();
  await assert.rejects(pending, (error: unknown) => (error as { name?: string }).name === "AbortError", "cancelled");
  // The person's invocation no longer allows it.
  let allowed = true;
  held = r.hold(); pending = r.draw({ assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); } });
  await held.at; allowed = false; held.open();
  await assert.rejects(pending, code("actions.forbidden"), "revoked");
  // The connection changed under it: the picture is of a connection that is no longer the one bound.
  held = r.hold(); pending = r.draw();
  await held.at; r.rebind("c2", "r2"); held.open();
  await assert.rejects(pending, code("plugin.image_connection_changed"), "changed connection");
  // Changing it back does not deliver the dropped picture; the next call is a new generation.
  r.rebind("c1", "r1");
  // The installation stopped.
  held = r.hold(); pending = r.draw();
  await held.at; r.stop(); held.open();
  await assert.rejects(pending, code("actions.forbidden"), "stopped");
  assert.deepEqual(r.delivered, [], "the plugin's code got no picture from any of them");
  assert.equal(r.generated.length, 4);
});

test("BL-918 B27-IMG-04 the plugin's worker ended while the provider works: the call fails and nothing is delivered after", async t => {
  const r = await rig(t, [700 * KiB]);
  const held = r.hold(), pending = r.draw();
  await held.at; r.started.unload(); held.open();
  await assert.rejects(pending, { code: "extension_host.plugin_stopped" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(r.delivered, []);
});
