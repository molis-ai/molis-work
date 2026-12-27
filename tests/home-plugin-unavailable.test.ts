import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { ShelfPart } from "@molis-ai/molis-work-app-local-host/testing";
import { readText, readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { ActionService } from "@molis-ai/molis-work-kernel";

test("D0304 D0308 ShelfPart reports no running record before ready and preserves a startup failure", async t => {
  const home = await mkdtemp(join(tmpdir(), "home-unavailable-")), actions = new ActionService(), original = new Error("private startup detail");
  const shelf = new ShelfPart({ home, actorId: "local-owner", registry: actions, client: actions,
    recordEnabledConsent: async () => { throw original; } });
  t.after(async () => { await shelf.close(); await rm(home, { recursive: true, force: true }); });
  installHostUiText();
  assert.deepEqual(shelf.records(), []);
  assert.equal(shelf.installation("system.shelf"), null);
  assert.equal(shelf.startFailure(), undefined);
  await assert.rejects(shelf.ready(), error => error === original);
  assert.equal(shelf.startFailure(), original);
  assert.deepEqual(shelf.records(), []);
  assert.equal(shelf.installation("system.shelf"), null);
});


test("D0308 the unavailable page has one translated alert, keeps the original file and never renders a backend reason", async () => {
  installHostUiText();
  const { renderOwnerUnavailablePage } = await import("@molis-ai/molis-work-app-workbench");
  const { desktopWorkbenchRendererPorts } = await import("@molis-ai/molis-work-app-desktop");
  // The page says why in its own words and gives the number to quote (upgrade-continuity U3 §2.3), never the store's message or code.
  for (const locale of ["en", "zh", "ja"] as const) for (const [reason, key] of [
    ["store_too_new", "workbench.owner-unavailable.store-too-new"],
    ["structure_mismatch", "workbench.owner-unavailable.structure-mismatch"],
    ["unreadable", "workbench.owner-unavailable.unreadable"],
  ] as const) {
    const html = runWithLocale(locale, () => renderOwnerUnavailablePage({ project: { project_id: "fixture", display_name: "Fixture" }, membership: { plugins: ["goals", "feed"].map(builtinPluginUuid) },
      card: { title: readWorkbenchText("workbench.owner-unavailable.block.home-plugin-ledger", locale), reason, diagnostic_id: "D-3F9A2C81", reload_href: "/projects/fixture/" } }, { readText, htmlLang: () => locale, desktop: desktopWorkbenchRendererPorts }));
    assert.equal((html.match(/role="alert"/g) ?? []).length, 1, reason);
    assert.doesNotMatch(html, /PRIVATE_FAILURE_BODY|storage\./u);
    assert.ok(html.includes(readWorkbenchText(key, locale)), reason);
    assert.equal(html.includes('href="/projects/fixture/"'), reason !== "store_too_new");
    assert.ok(html.includes(readWorkbenchText("workbench.owner-unavailable.copy-diagnostic", locale, [{ name: "id", kind: "text", text: "D-3F9A2C81" }])));
    assert.match(html, /data-copy-value="D-3F9A2C81"/u);
    assert.match(html, new RegExp(`data-stored-project-plugin="${builtinPluginUuid("feed")}"`));
    assert.doesNotMatch(html, /data-plugin-hidden/u);
  }
});
