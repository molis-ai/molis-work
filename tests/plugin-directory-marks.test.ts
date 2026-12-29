import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { BUILTIN_PLUGIN_REGISTRY, PREINSTALLED_LIST, pagePluginDirectory, runningPluginDirectory, type DirectorySource } from "@molis-ai/molis-work-app-local-host/testing";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";

installHostUiText();

// W5-02 B1 (specs/archive/repository-anti-corruption/slices/w5-02-registry.md §3.0 Q3): which built-in is 常开 and what
// a plugin brings along are the Host's facts. It writes them on the directory the page is drawn with, from its own registration; the
// page only reads them, and what the page sends back is never read as one of them.

test("RAC-711 the Host marks each built-in from its own registration: what it brings along, and 常开 only from what this Home agreed to", () => {
  const market = pagePluginDirectory();
  assert.deepEqual(market.map(entry => entry.plugin_id), PREINSTALLED_LIST.map(entry => entry.manifest.plugin_uuid), "every built-in, in the registration's order");
  assert.ok(market.every(entry => !Object.hasOwn(entry, "personal")), "the market exposes the current member contract");
  for (const entry of market) {
    const companions = BUILTIN_PLUGIN_REGISTRY.companions(entry.plugin_id);
    assert.deepEqual(entry.companions ?? [], companions, `${entry.plugin_id} brings along what the registration says`);
    if (companions.length === 0) assert.equal("companions" in entry, false, "no empty mark");
  }
  assert.deepEqual(market.find(entry => entry.plugin_id === builtinPluginUuid("feed"))?.companions, [builtinPluginUuid("inbox")]);
});

test("RAC-711 a running plugin can use a build-owned directory key and its relationships only with the build's own Manifest", () => {
  // Feed is a built-in that brings Inbox along (no built-in is personal since batch 108): the mark a running copy may carry.
  const feed = PREINSTALLED_LIST.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("feed"))!;
  const manifests = new Map<string, ReturnType<DirectorySource["manifest"]>>([
    [feed.manifest.plugin_uuid, feed.manifest],
    ["36c0caec-8f06-4e7a-b6a8-e3842d06334e", { plugin_uuid: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", name: "Notes", publisher: { publisher_id: "Example" }, ui: { views: [] } } as ReturnType<DirectorySource["manifest"]>],
  ]);
  const source = (author: string): DirectorySource => ({
    enabledPluginIds: () => [...manifests.keys()],
    state: () => ({ status: "running" }),
    manifest: id => id === feed.manifest.plugin_uuid ? { ...feed.manifest, publisher: { publisher_id: author } } : manifests.get(id),
  });
  const [builtin, other] = runningPluginDirectory(source(feed.manifest.publisher!.publisher_id));
  assert.deepEqual([builtin!.plugin_id, "chosen" in builtin!, builtin!.companions], [builtinPluginUuid("feed"), false, [builtinPluginUuid("inbox")]]);
  assert.deepEqual([other!.plugin_id, "chosen" in other!, "personal" in other!, "companions" in other!], ["36c0caec-8f06-4e7a-b6a8-e3842d06334e", false, false, false]);
  // A different declaration at the build-owned UUID cannot take its directory entry.
  assert.ok(!runningPluginDirectory(source("Another author")).some(entry => entry.plugin_id === feed.manifest.plugin_uuid));
});

test("RAC-710 forged marks are dropped: changes still bring companions and take plugins out, and a platform part is no plugin to remove", { timeout: 60_000 }, async t => {
  const { origin, request, project } = await serveHomeRuntime(t), here = await project("页面改过的标记");
  const plugins = `/api/settings/projects/${encodeURIComponent(here.project_id)}/plugins`;
  const revision = () => projectPluginRevisionAt(origin, here.project_id);
  // The page's marks are dropped before the change (W1-b): the Host decides companions and membership from the registration alone.
  const change = async (method: "POST" | "DELETE", plugin_id: string, forged: object) =>
    request(plugins, { method, body: { plugin_id, expected_revision: await revision(), ...forged } });

  // The page claims Feed is personal and brings nothing along; the Host adds Inbox with it, as its registration says.
  const added = await change("POST", builtinPluginUuid("feed"), { personal: true, companions: [] });
  assert.equal(added.status, 200);
  const membership = await added.json() as { plugins: string[] };
  assert.ok(membership.plugins.includes(builtinPluginUuid("feed")) && membership.plugins.includes(builtinPluginUuid("inbox")), "Inbox comes along whatever the page says");
  assert.equal(Object.hasOwn(membership, "hidden"), false);

  // No built-in is personal since batch 108: whatever the page claims, taking Feed out takes it out.
  const removed = await change("DELETE", builtinPluginUuid("feed"), { personal: true });
  assert.equal(removed.status, 200);
  const after = await removed.json() as { plugins: string[] };
  assert.ok(!after.plugins.includes(builtinPluginUuid("feed")));
  assert.equal(Object.hasOwn(after, "hidden"), false);

  // Shelf is a platform part (44B): whatever the page claims, there is no project plugin of that name to remove.
  const forged = await change("DELETE", "shelf", { personal: true });
  assert.notEqual(forged.status, 200);
  assert.equal((await forged.json() as { code?: string }).code, "actions.input_invalid");
});
