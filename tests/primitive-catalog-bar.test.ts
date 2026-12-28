import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { BUILDER_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { HOST_FRAMED_SURFACES, renderPluginFrameSurface, renderStagePage } from "@molis-ai/molis-work-app-workbench";
import { pluginMarketCards, railEntries, renderPlatformFrameSurface } from "@molis-ai/molis-work-app-workbench/testing";
import { renderMolisWorkBarSpecimen, renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { uiHelpDeclarationProblems } from "@molis-ai/molis-work-plugin-sdk/ui";

// The platform's words, as the Host installs them when it starts: pages say stable keys (`t`) as well as `L`.
installHostUiText();

// W5-06 PG-060，RAC-80～84：底栏样张用 Host 提供的发行目录画插件格。样例项目只启用声明为骨干的插件，
// 其余可添加的插件显示灰格。
// PG-077 / BL-177: the platform Artifact and Sessions tiles are always available to open and have no Plugin membership toggle.

// The backbone is what the Manifests declare (`rail: "core"`, W5-02 PG-074), the plugins a new project starts with, before any
// personal plugin is added.
const BACKBONE = PAGE_REGISTRATIONS.filter(entry => entry.manifest.ui.views?.some(view => view.slot === "navigator" && view.rail === "core"))
  .map(entry => entry.manifest.plugin_uuid);
const studio = HOST_FRAMED_SURFACES.find(entry => entry.manifest.plugin_uuid === BUILDER_PLUGIN_ID);
assert.ok(studio, "the build registers the Plugin Studio surface");

const tiles = (html: string) => [...html.matchAll(/data-plugin-tile="([^"]+)"/g)].map(match => match[1]!);
const toggles = (html: string) => [...html.matchAll(/data-plugin-toggle="([^"]+)"[^>]*data-state="(added|available)"/g)]
  .map(match => ({ id: match[1]!, state: match[2]! as "added" | "available" }));

test("RAC-80/81: the bar specimen draws the plugin directory with the sample project's plugins bright and the rest grey", () => {
  const catalog = pagePluginDirectory();
  const core = railEntries(catalog.map(entry => entry.plugin_id), catalog).filter(entry => entry.rail === "core");
  assert.deepEqual(core.map(entry => entry.id).sort(), [...BACKBONE].sort(), "the directory carries every declared core view");
  const html = renderMolisWorkBarSpecimen(undefined, "zh", catalog);
  const states = toggles(html);
  const bright = states.filter(toggle => toggle.state === "added").map(toggle => toggle.id);
  const grey = states.filter(toggle => toggle.state === "available").map(toggle => toggle.id);
  const enabled = new Set(BACKBONE);
  const directory = pluginMarketCards(catalog).map(card => card.id);

  assert.ok(BACKBONE.length > 0, "the Manifests declare a backbone");
  for (const id of BACKBONE) assert.ok(bright.includes(id), `${id} is the backbone and stays bright`);
  for (const id of bright) assert.ok(enabled.has(id), `${id} is bright because the sample project has it enabled`);
  // The plugin studio is the platform's framed surface (47-1 C), in every project: the rail never draws it as a tile, and the
  // panel carries it as its own row (renderPickerExtend), read from its declaration.
  assert.ok(!tiles(html).includes(studio.manifest.plugin_uuid), "the plugin studio is not a rail tile");
  assert.match(html, new RegExp(`data-plugin-id="${studio.manifest.plugin_uuid}"[^>]*data-work-surface-open="${BUILDER_PLUGIN_ID}"`), "the studio is the picker's 创作台 button");
  for (const id of enabled) if (directory.includes(id)) assert.ok(bright.includes(id), `${id} is an enabled directory plugin and is drawn bright`);
  assert.deepEqual(grey.slice().sort(), directory.filter(id => !enabled.has(id)).sort(),
    "the grey cells are exactly the directory's plugins the sample project has not added");
  assert.ok(bright.length > 0 && grey.length > 0, "both states are visible");
  assert.match(html, /class="plugin-rail-tile is-available[^"]*" data-plugin-tile="/, "a grey tile carries the not-added class");
  assert.ok(!tiles(html).includes("memory"), "the personal memory page has no tile in the plugin picker");
  assert.ok(!directory.includes("memory"), "memory stays out of the plugin market");
  assert.ok(!states.some(toggle => toggle.id === "memory"), "memory has no plugin membership control");
  const surfaces = ["artifacts", "sessions"];
  for (const surface of surfaces) {
    assert.deepEqual(tiles(html).filter(id => id === surface), [surface], `the platform ${surface} surface is present once`);
    assert.equal(directory.includes(surface), false, `the platform ${surface} surface is not in the Plugin market`);
    assert.doesNotMatch(html, new RegExp(`data-plugin-toggle="${surface}"`), `the platform ${surface} surface cannot be added or removed as a Plugin`);
    assert.match(html, new RegExp(`class="plugin-rail-tile" data-plugin-tile="${surface}"`), `the platform ${surface} surface is available to open, not a grey unavailable Plugin`);
    assert.match(html, new RegExp(`data-plugin-id="${surface}"[^>]*data-work-surface-open="${surface}"`), `the ${surface} tile opens the existing platform work surface`);
  }
  for (const id of tiles(html).filter(id => !surfaces.includes(id))) assert.ok(bright.includes(id) || grey.includes(id), `${id} is drawn as bright or grey`);
});

test("VUX-55 VUX-56: the component board renders the 4 Batch 03 on-demand help specimens in zh and en", () => {
  for (const lang of ["zh-CN", "en"] as const) {
    const html = renderMolisWorkPrimitiveCatalog((key) => key, lang);
    assert.match(html, /id="on-demand-help"/, `${lang}: has on-demand help section`);
    assert.match(html, /href="#on-demand-help"/, `${lang}: indexed in catalog sidebar`);
    assert.match(html, /class="mw-facts"/, `${lang}: pre-action facts block`);
    assert.match(html, /mw-fact-row--ok/, `${lang}: ready fact row`);
    assert.match(html, /mw-fact-row--warn/, `${lang}: missing fact row`);
    assert.match(html, /mw-fact-row--out/, `${lang}: external-send fact row`);
    assert.match(html, /class="mw-help-content"/, `${lang}: help content block`);
    assert.match(html, /mw-help-section is-highlighted/, `${lang}: highlighted help section`);
    assert.match(html, /class="mw-help-tip"/, `${lang}: skippable first-visit tip`);
    assert.match(html, /aria-expanded="true"/, `${lang}: expanded button specimen`);
    assert.match(html, /aria-pressed="true"/, `${lang}: pressed button specimen`);
  }
});

test("VUX-55 VUX-58: every native built-in plugin manifest declares valid bilingual ui.help with all zh/en keys", () => {
  const wbZh = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")).messages as Record<string, unknown>;
  const wbEn = JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8")).messages as Record<string, unknown>;
  // The platform's own framed surfaces (the studio, 47-1 C; Shelf, 44B) declare their help the same way.
  const declared = [...PAGE_REGISTRATIONS, ...HOST_FRAMED_SURFACES];
  assert.ok(declared.length >= 22, `expected at least 22 built-in plugins and platform surfaces, got ${declared.length}`);
  const readKey = (ref: unknown): string[] => (ref && typeof ref === "object" && "key" in ref && typeof (ref as { key?: unknown }).key === "string") ? [(ref as { key: string }).key] : [];
  for (const entry of declared) {
    const help = entry.manifest.ui.help;
    assert.ok(help && help.topics.length > 0, `${entry.manifest.ui.locales!.text_prefix!}: manifest.ui.help must be declared`);
    assert.deepEqual(uiHelpDeclarationProblems(entry.manifest), [], `${entry.manifest.ui.locales!.text_prefix!}: ui.help must pass SDK validation`);
    const surfacePackage = ({ "plugin-builder": "horizontal/plugin-studio", shelf: "modules/shelf" } as Record<string, string>)[entry.manifest.ui.locales!.text_prefix!];
    const locales = HOST_FRAMED_SURFACES.includes(entry as typeof HOST_FRAMED_SURFACES[number]) ? `../${surfacePackage}/locales` : `../plugins/native/${entry.manifest.ui.locales!.text_prefix!}/locales`;
    const zhPath = new URL(`${locales}/zh.json`, import.meta.url);
    const enPath = new URL(`${locales}/en.json`, import.meta.url);
    const zh = JSON.parse(readFileSync(zhPath, "utf8")).messages as Record<string, unknown>;
    const en = JSON.parse(readFileSync(enPath, "utf8")).messages as Record<string, unknown>;
    for (const topic of help.topics) {
      const keys = [
        ...readKey(topic.title),
        ...readKey(topic.first_visit_tip),
        ...topic.sections.flatMap((section) => [
          ...readKey(section.heading),
          ...readKey(section.body),
          ...readKey(section.summary),
          ...(section.items ?? []).flatMap(readKey),
        ]),
      ];
      for (const key of keys) {
        const hasZh = key.startsWith("common.") ? Object.hasOwn(wbZh, key) : Object.hasOwn(zh, key);
        const hasEn = key.startsWith("common.") ? Object.hasOwn(wbEn, key) : Object.hasOwn(en, key);
        assert.ok(hasZh, `${entry.manifest.ui.locales!.text_prefix!}: missing zh key ${key}`);
        assert.ok(hasEn, `${entry.manifest.ui.locales!.text_prefix!}: missing en key ${key}`);
      }
    }
  }
});

test("VUX-55 VUX-59 (B2): installed frames do not inherit plugin-builder help and third-party manifest.ui.help flows through renderStagePage", () => {
  const installedHtml = renderPluginFrameSurface({
    id: "app-1", title: "Generated App", bundle: BUILDER_PLUGIN_ID,
    installed: { owner: "studio.demo", page: "/projects/p/plugins/studio.demo?frame=workbench" },
  });
  assert.doesNotMatch(installedHtml, /data-plugin-help|data-mw-help-declaration/u, "installed plugin frame must not inherit plugin-builder ui.help");
  // 47-1 C: the studio is the platform's framed surface, not a catalog plugin, and its own frame still carries the help its Manifest declares.
  const studioHtml = renderPlatformFrameSurface({
    id: BUILDER_PLUGIN_ID, title: "Plugin Studio", pluginId: studio.manifest.plugin_uuid,
  }, '<main class="as-page"></main>');
  assert.match(studioHtml, /<script type="application\/json" data-plugin-help>/u, "the studio frame carries its declared help");
  assert.ok(studioHtml.includes(JSON.stringify(studio.manifest.ui.help).replaceAll("<", "\\u003c")), "the help is the studio Manifest's own");

  const thirdPartyManifest: PluginManifest = {
    ...PAGE_REGISTRATIONS[0]!.manifest,
    plugin_uuid: "e42a248e-ffe9-4b66-b598-5f81b7937cea",
    name: "Vendor Tracker",
    ui: {
      contributions: ["vendor.tracker.stage"],
      views: [{ view_id: "stage", slot: "stage", title: "Tracker", contribution_id: "vendor.tracker.stage" }],
      help: {
        default_topic: "page",
        topics: [{
          id: "page",
          title: { key: "tracker.help.title" },
          sections: [{ id: "what", heading: { key: "common.help.section-what" }, body: { key: "tracker.help.what" } }],
        }],
      },
    },
  };
  const rendered = renderStagePage(
    thirdPartyManifest,
    {
      descriptor: {
        contribution_id: "vendor.tracker.stage",
        kind: "primary-page",
        label: "Tracker",
        slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
      },
    },
    { projection: "/projects/fixture/plugins/selected?frame=workbench", title: "Tracker" },
  );
  assert.match(rendered.html, /<script type="application\/json" data-plugin-help>/u, "non-builtin manifest.ui.help flows through renderStagePage as a sibling help payload");
  assert.match(rendered.html, /tracker\.help\.title/u, "non-builtin help topic keys are preserved verbatim");
  assert.doesNotMatch(rendered.html, /data-plugin-initial>[^<]*data-mw-help-declaration/u, "plugin owner document markup stays untouched");
});
