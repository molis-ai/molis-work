// 129-6 ②: the release's preinstalled packages enter the install table like any other package, worked out from the list and the rows alone.
import assert from "node:assert/strict";
import test from "node:test";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginManifestDigest, UNINSTALL_PENDING } from "@molis-ai/molis-work-plugin-runtime";
import { preinstallPlan } from "../apps/local-host/dist/preinstall-reconcile.js";

const A = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a01", B = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a02", C = "1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a03";
const manifest = (plugin_uuid: string, name = "Listed"): PluginManifest => ({ plugin_uuid, name, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } });
const entry = (plugin_uuid: string, digest: string, name?: string) => ({ plugin_uuid, package_digest: digest.repeat(64), manifest: manifest(plugin_uuid, name) });
const row = (plugin_id: string, extra: Partial<PluginInstanceRecord> = {}): PluginInstanceRecord => ({
  install_id: plugin_id, installation_generation: "g", plugin_id, publisher_id: "", manifest_digest: pluginManifestDigest(manifest(plugin_id)), deployment: "local",
  selected_entrypoint: "./index.mjs", grants: [], execution: "sandbox", state: "installed", recovery_count: 0, last_error_code: null,
  installed_at: "2026-12-18T00:00:00.000Z", updated_at: "2026-12-18T00:00:00.000Z", uninstalled_at: null, retain_private_data: true, ...extra,
});
const kinds = (steps: ReturnType<typeof preinstallPlan>) => steps.map(step => [step.kind, "entry" in step ? step.entry.plugin_uuid : step.record.plugin_id]);
const none = () => false;

test("129-6 a first launch installs every listed package", () => {
  assert.deepEqual(kinds(preinstallPlan([entry(A, "a"), entry(B, "b")], [], none)), [["install", A], ["install", B]]);
});

test("129-6 a row already running the listed package is left as it is; other content of a listed UUID is replaced in place", () => {
  const list = [entry(A, "a"), entry(B, "b"), entry(C, "c", "Renamed")];
  const rows = [row(A, { package_digest: "a".repeat(64) }), row(B, { package_digest: "0".repeat(64) }),
    // The same package digest with another Manifest, and a row with no package (one written before the release listed its packages).
    row(C, { package_digest: "c".repeat(64) })];
  assert.deepEqual(kinds(preinstallPlan(list, rows, none)), [["same", A], ["replace", B], ["replace", C]]);
  assert.deepEqual(kinds(preinstallPlan([entry(B, "b")], [row(B)], none)), [["replace", B]], "a row with no package digest is other content");
});

test("129-6 what the person uninstalled stays uninstalled across releases, an unfinished uninstall included", () => {
  const list = [entry(A, "a"), entry(B, "b")];
  const rows = [row(A, { state: "uninstalled", package_digest: "0".repeat(64) }), row(B, { state: "uninstalled", last_error_code: UNINSTALL_PENDING })];
  assert.deepEqual(kinds(preinstallPlan(list, rows, none)), [["uninstalled", A], ["uninstalled", B]]);
});

test("129-6 a package the Home keeps on a UUID a later release ships is someone else's: it is never replaced", () => {
  const steps = preinstallPlan([entry(A, "a")], [row(A, { package_digest: "f".repeat(64) })], id => id === A);
  assert.deepEqual(kinds(steps), [["conflict", A]]);
});

test("129-6 a preinstalled package the release no longer lists is withdrawn; installed packages and uninstalled rows are not", () => {
  const rows = [row(A, { package_digest: "a".repeat(64) }), row(B, { package_digest: "b".repeat(64) }), row(C, { package_digest: "c".repeat(64), state: "uninstalled" }),
    row("1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a04"), row("1d2c7a52-4ab6-4b8b-9a4f-0d7c1f6f0a05", { install_id: "other", package_digest: "e".repeat(64) })];
  assert.deepEqual(kinds(preinstallPlan([], rows, id => id === B)), [["withdrawn", A]],
    "B is a package the Home keeps, C was uninstalled, the fourth has no package and the fifth is not an installation of its UUID");
});
