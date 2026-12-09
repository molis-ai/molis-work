import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bundlePluginProject } from "@molis-ai/molis-work-plugin-cli";
import { buildDraft } from "@molis-ai/molis-work-plugin-studio";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { DOM_EVENTS } from "@molis-ai/molis-work-contracts/platform/dom-events";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle, type PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { OBSERVATION_PROVIDER_ID, observationActions, type ObservationCoverageGetOutput } from "@molis-ai/molis-work-contracts/services/observation";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import {
  createActionDefinition,
  isSafePackagedSvgPath,
  manifestSvgIconPaths,
  parsePluginManifest,
  renderPluginIconImg,
  sanitizeSvgDataUri,
  sanitizeSvgIcon,
  svgIconToDataUri,
} from "@molis-ai/molis-work-plugin-sdk";
import {
  WORKBENCH_TEXT_OWNER,
  installTextForTest,
  parseLocalePack,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectDirectoryWords, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { readCodePackage, runningPluginDirectory } from "@molis-ai/molis-work-app-local-host";
import {
  clientPluginDirectory,
  dispatchFileHandler,
  manifestSettingsViews,
  matchFileHandlers,
  renderHomePluginPage,
  renderPluginRail,
  sanitizePluginDirectory,
} from "@molis-ai/molis-work-app-workbench";
import { codeBundle, NOTES_CLIENT, packageAuthor, withActionNamespace } from "./fixtures/code-package.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { openTestHome } from "./fixtures/test-home.js";

const PLUGIN_UUID = "9a4b7c1d-2e3f-4a5b-8c6d-1e2f3a4b5c6d";
const SECOND_UUID = "2b5c8d9e-3f4a-4b6c-9d7e-2f3a4b5c6d7e";

const CLEAN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><g transform="translate(1 1)"><path d="M3 12 L21 12" stroke="#1a2b3c" stroke-width="2" stroke-linecap="round" fill="none"/><circle cx="12" cy="12" r="4" fill="currentColor"/></g></svg>`;

function makeAction(capability_id: string, operation: "query" | "command" = "command") {
  return createActionDefinition(capability_id, operation === "query" ? "query" : "local_write", {
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    title: capability_id,
    description: `Action ${capability_id}`,
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: {} },
  });
}

function makeManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: PLUGIN_UUID,
    name: "Spreadsheet Lab",
    kind: "app",
    publisher: { publisher_id: "test-publisher" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [`${PLUGIN_UUID}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Spreadsheet" }],
    },
    ...overrides,
  };
}

function makeCodePayload(manifest: PluginManifest, extraFiles: Record<string, string> = {}): PluginPackagePayload {
  const files: Record<string, string> = {
    [PLUGIN_PACKAGE_FILES.manifest]: JSON.stringify(manifest),
    [PLUGIN_PACKAGE_FILES.entry]: "export default {};\n",
    ...extraFiles,
  };
  return {
    manifest,
    files: Object.entries(files).map(([path, content]) => ({
      path,
      content_base64: Buffer.from(content, "utf8").toString("base64"),
    })),
  };
}

function expectDeclarationRefusal(fn: () => unknown, detailPattern: RegExp): void {
  assert.throws(fn, (error: unknown) =>
    error instanceof ActionError
    && error.code === "plugin.declaration_invalid"
    && detailPattern.test(JSON.stringify({ message: error.message, details: error.details })),
  );
}

// ============================================================================
// 1. file_handlers (S07)
// ============================================================================

test("S07 file_handlers: validates valid declarations with Postel unknown-key tolerance and rejects invalid declarations", () => {
  const validManifest = makeManifest({
    actions: [makeAction("csv.import"), makeAction("csv.export")],
    file_handlers: [
      {
        extensions: [".csv", ".tsv"],
        mime_types: ["text/csv", "text/*"],
        preview_view: "main",
        import_action: "csv.import",
        export_action: "csv.export",
        ...({ future_priority_hint: 42 } as Record<string, unknown>),
      },
    ],
  });
  const parsed = parsePluginManifest(validManifest);
  assert.equal(parsed.file_handlers?.length, 1);

  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: ["csv"], preview_view: "main" }] })),
    /无效扩展名/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".CSV"], preview_view: "main" }] })),
    /无效扩展名/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ mime_types: ["not-a-mime"], preview_view: "main" }] })),
    /无效 MIME/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ preview_view: "main" }] })),
    /至少需要声明 extensions 或 mime_types/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"] }] })),
    /至少需要声明 preview_view、import_action 或 export_action/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"], preview_view: "missing-view" }] })),
    /未在 ui\.views 中声明/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"], import_action: "missing.action" }] })),
    /未在 actions 中声明/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"], export_action: "missing.export" }] })),
    /未在 actions 中声明/,
  );
});

test("S07 file_handlers: projects through directory and dispatches preview_view, import_action, and export_action", async () => {
  const manifestA = makeManifest({
    actions: [makeAction("csv.import"), makeAction("csv.export")],
    file_handlers: [
      {
        extensions: [".csv"],
        mime_types: ["text/csv"],
        preview_view: "main",
        import_action: "csv.import",
        export_action: "csv.export",
        ...({ unknown_extra: true } as Record<string, unknown>),
      },
    ],
  });
  const manifestB = makeManifest({
    plugin_uuid: SECOND_UUID,
    name: "Media Viewer",
    ui: {
      contributions: [`${SECOND_UUID}.gallery`],
      views: [{ view_id: "gallery", slot: "stage", title: "Gallery" }],
    },
    file_handlers: [{ mime_types: ["image/*"], preview_view: "gallery" }],
  });

  const running = runningPluginDirectory({
    enabledPluginIds: () => [PLUGIN_UUID, SECOND_UUID],
    state: () => ({ status: "running" }),
    manifest: (id) => (id === PLUGIN_UUID ? manifestA : manifestB),
  });
  assert.equal(running.length, 2);
  assert.deepEqual(running[0]?.file_handlers, [{
    extensions: [".csv"],
    mime_types: ["text/csv"],
    preview_view: "main",
    import_action: "csv.import",
    export_action: "csv.export",
  }]);

  const sanitized = sanitizePluginDirectory(running);
  const clientDir = clientPluginDirectory(sanitized);

  const csvMatches = matchFileHandlers(clientDir, { name: "Report.CSV", mime_type: "text/csv; charset=utf-8" });
  assert.equal(csvMatches.length, 1);
  assert.equal(csvMatches[0]?.surface_id, PLUGIN_UUID);
  assert.deepEqual(csvMatches[0]?.matched_by, ["extension", "mime_type"]);

  const imgMatches = matchFileHandlers(sanitized, { path: "/tmp/photo.webp", mime_type: "image/webp" }, "preview");
  assert.equal(imgMatches.length, 1);
  assert.equal(imgMatches[0]?.surface_id, SECOND_UUID);
  assert.equal(imgMatches[0]?.handler.preview_view, "gallery");
  assert.equal(matchFileHandlers(sanitized, { path: "/tmp/photo.webp", mime_type: "image/webp" }, "import").length, 0);

  const openedViews: Array<{ surfaceId: string; viewId: string; name?: string }> = [];
  const invokedActions: Array<{ pluginUuid: string; capabilityId: string; input: Record<string, unknown> }> = [];
  const ports = {
    openView(surfaceId: string, viewId: string, file: { name?: string }) {
      openedViews.push({ surfaceId, viewId, name: file.name });
    },
    async invokeAction(pluginUuid: string, capabilityId: string, input: Record<string, unknown>) {
      invokedActions.push({ pluginUuid, capabilityId, input });
      return { ok: true, capabilityId };
    },
  };

  const previewResult = await dispatchFileHandler(csvMatches[0]!, { name: "Report.CSV" }, ports);
  assert.equal(previewResult.dispatched, "preview_view");
  assert.deepEqual(openedViews, [{ surfaceId: PLUGIN_UUID, viewId: "main", name: "Report.CSV" }]);

  const importResult = await dispatchFileHandler(csvMatches[0]!, { name: "Report.CSV", content_base64: "YSxiCg==" }, ports, "import");
  assert.equal(importResult.dispatched, "import_action");
  assert.deepEqual(importResult.result, { ok: true, capabilityId: "csv.import" });

  const exportResult = await dispatchFileHandler(csvMatches[0]!, { name: "out.csv" }, ports, "export");
  assert.equal(exportResult.dispatched, "export_action");
  assert.deepEqual(exportResult.result, { ok: true, capabilityId: "csv.export" });
  assert.equal(invokedActions.length, 2);

  await assert.rejects(
    () => dispatchFileHandler(imgMatches[0]!, { name: "photo.webp" }, ports, "import"),
    /does not declare import_action/,
  );
});

// ============================================================================
// 2. ui.icon sanitized packaged SVG (S11 + strict C-03 & C-05)
// ============================================================================

test("C-03 isSafePackagedSvgPath: accepts clean package-relative .svg paths and rejects traversal/schemes/dotfiles", () => {
  assert.equal(isSafePackagedSvgPath("icon.svg"), true);
  assert.equal(isSafePackagedSvgPath("assets/icons/my_plugin-icon.v2.svg"), true);

  const badPaths = [
    "",
    ".svg",
    "icon.png",
    "icon.svg.txt",
    "../icon.svg",
    "assets/../../etc/passwd.svg",
    "./icon.svg",
    "/etc/icon.svg",
    "~/icon.svg",
    "C:/icon.svg",
    "assets\\icon.svg",
    ".hidden.svg",
    "assets/.secret/icon.svg",
    "assets//icon.svg",
    "icon.svg?v=1",
    "icon.svg#frag",
    "https://evil.example/icon.svg",
    "data:image/svg+xml,<svg/>",
    "assets/icon\u0000.svg",
    "assets/icon with space.svg",
  ];
  for (const candidate of badPaths) {
    assert.equal(isSafePackagedSvgPath(candidate), false, `expected ${JSON.stringify(candidate)} to be rejected`);
  }
});

test("C-05 SVG sanitizer: preserves pure geometric icons and unconditionally neutralizes adversarial XSS payloads", () => {
  const clean = sanitizeSvgIcon(CLEAN_SVG);
  assert.ok(clean);
  assert.ok(clean.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(clean.includes('<path d="M3 12 L21 12"'));
  assert.ok(clean.includes('<circle cx="12" cy="12" r="4" fill="currentColor"/>'));

  const dataUri = svgIconToDataUri(CLEAN_SVG);
  assert.ok(dataUri?.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(sanitizeSvgDataUri(dataUri), dataUri);

  const imgHtml = renderPluginIconImg(dataUri!);
  assert.ok(imgHtml.startsWith('<img class="mw-plugin-svg-icon" src="data:image/svg+xml;charset=utf-8,'));
  assert.equal(imgHtml.includes("<svg"), false, "rendered icon must NEVER be inline SVG DOM");

  // Mixed payloads: dangerous constructs MUST be stripped while safe geometric shape survives cleanly
  const mixedPayloads = [
    `<svg onload="alert(1)" onclick="evil()" viewBox="0 0 24 24"><script>alert(1)</script><circle cx="12" cy="12" r="8" onmouseover="evil()"/></svg>`,
    `<svg viewBox="0 0 24 24"><foreignObject width="24" height="24"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script><rect x="0" y="0" width="10" height="10"/></body></foreignObject><rect x="2" y="2" width="20" height="20"/></svg>`,
    `<svg viewBox="0 0 24 24"><iframe src="https://evil.example"></iframe><object data="javascript:alert(1)"></object><embed src="evil.swf"/><use href="https://evil.example/a.svg#x"/><use xlink:href="data:image/svg+xml,<svg/>"/><line x1="0" y1="0" x2="24" y2="24" stroke="black"/></svg>`,
    `<svg viewBox="0 0 24 24"><style>@import url("https://evil.example/a.css"); path { fill: url(javascript:alert(1)); }</style><a href="javascript:alert(1)" xlink:href="javascript:alert(2)"><path d="M0 0"/></a><polygon points="0,0 10,0 5,10" style="background:url(javascript:alert(1))" fill="url(#evil)" stroke="&#x6a;avascript:alert(1)"/></svg>`,
    `<svg viewBox="0 0 24 24"><animate attributeName="href" values="javascript:alert(1)" onbegin="alert(1)"/><set attributeName="onmouseover" to="alert(1)"/><polyline points="1,1 5,5 9,1" fill="none" stroke="java\tscript:alert(1)"/></svg>`,
  ];
  for (const raw of mixedPayloads) {
    const out = sanitizeSvgIcon(raw);
    assert.ok(out, `expected geometric fallback to remain after stripping attacks in: ${raw}`);
    assert.equal(/script|foreignobject|iframe|object|embed|use|style|animate|set|href|xlink|javascript:|data:|url\(|@import|on[a-z]+\s*=/iu.test(out), false,
      `sanitized output still contained unsafe token: ${out}`);
  }

  // Payloads that MUST fail closed (`null`)
  const hardRejectPayloads = [
    `<svg><script>const decoy = "<rect x='0' y='0' width='10' height='10'/>"; alert(1);</script></svg>`,
    `<svg><foreignObject><script>const x = "</foreignObject><circle cx='5' cy='5' r='5'/>";</script></foreignObject></svg>`,
    `<!DOCTYPE svg [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><svg><path d="M0 0"/></svg>`,
    `<?xml-stylesheet type="text/xsl" href="https://evil.example/x.xsl"?><svg><path d="M0 0"/></svg>`,
    `<svg><![CDATA[<script>alert(1)</script>]]><path d="M0 0"/></svg>`,
    `<svg><path d="M0 0"/>`, // unclosed tag
    `<svg><path d="M0 0"/></svg><path d="M1 1"/>`, // second root
    `<svg><script>alert(1)</script></svg>`, // no geometric shape
    `<svg>${"<g>".repeat(20)}<rect x="0" y="0" width="1" height="1"/>${"</g>".repeat(20)}</svg>`, // depth > 16
    `<svg>${"<rect x='0' y='0' width='1' height='1'/>".repeat(600)}</svg>`, // elements > 512
    `not svg at all`,
  ];
  for (const raw of hardRejectPayloads) {
    assert.equal(sanitizeSvgIcon(raw), null, `expected hard reject for payload: ${raw.slice(0, 80)}`);
  }

  // Defense-in-depth URI re-sanitization rejects tampered data URIs and non-SVG schemes
  assert.equal(sanitizeSvgDataUri("javascript:alert(1)"), null);
  assert.equal(sanitizeSvgDataUri("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeSvgDataUri(`data:image/svg+xml;charset=utf-8,${encodeURIComponent("<svg><script>alert(1)</script></svg>")}`), null);
  assert.equal(renderPluginIconImg(`data:image/svg+xml;charset=utf-8,${encodeURIComponent("<svg><script>alert(1)</script></svg>")}`), "");
});

test("S11 ui.icon packaged SVG: readCodePackage sanitizes on load, rejects missing/unsafe SVGs, and workbench renders ONLY <img>", () => {
  const svgManifest = makeManifest({
    ui: {
      icon: { svg_path: "assets/plugin-icon.svg", ...({ future_theme_hint: "mono" } as Record<string, unknown>) },
      contributions: [`${PLUGIN_UUID}.main`],
      views: [{ view_id: "main", slot: "navigator", title: "Custom Icon App" }],
    },
  });
  assert.deepEqual(manifestSvgIconPaths(svgManifest), ["assets/plugin-icon.svg"]);

  const maliciousSvg = `<svg onload="alert(1)" viewBox="0 0 24 24"><script>alert(1)</script><circle cx="12" cy="12" r="9" fill="#336699"/></svg>`;
  const pkg = readCodePackage(makeCodePayload(svgManifest, { "assets/plugin-icon.svg": maliciousSvg }));
  const uri = pkg.iconDataUris?.["assets/plugin-icon.svg"];
  assert.ok(uri && uri.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(decodeURIComponent(uri).includes("script"), false);
  assert.equal(decodeURIComponent(uri).includes("onload"), false);

  // Missing SVG file is refused with plugin.declaration_invalid
  expectDeclarationRefusal(
    () => readCodePackage(makeCodePayload(svgManifest)),
    /assets\/plugin-icon\.svg/,
  );

  // Script-only / XXE SVG file is refused with plugin.declaration_invalid
  expectDeclarationRefusal(
    () => readCodePackage(makeCodePayload(svgManifest, {
      "assets/plugin-icon.svg": `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg><rect x="0" y="0" width="10" height="10"/></svg>`,
    })),
    /C-05/,
  );

  // Traversal svg_path is refused at manifest validation (C-03)
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ ui: { icon: { svg_path: "../escape.svg" }, contributions: [] } })),
    /C-03/,
  );

  // Directory projection + workbench rail rendering uses ONLY <img>, never inline SVG DOM
  const projected = projectDirectoryWords(pkg.manifest, undefined, pkg.iconDataUris);
  assert.equal(projected.ui.icon_svg_data_uri, uri);

  const dirEntry: PluginDirectoryEntry = { id: PLUGIN_UUID, plugin_id: PLUGIN_UUID, chosen: false, ...projected };
  const sanitized = sanitizePluginDirectory([dirEntry]);
  const clientDir = clientPluginDirectory(sanitized);
  const clientEntry = clientDir.find(item => item.id === PLUGIN_UUID);
  assert.equal(clientEntry?.icon_svg_data_uri, uri);

  const workbenchPack = parseLocalePack(
    readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8"),
    { owner: WORKBENCH_TEXT_OWNER },
  );
  assert.equal(workbenchPack.ok, true);
  const restoreText = installTextForTest({ packs: [workbenchPack.ok ? workbenchPack.value : (() => { throw new Error("unreachable"); })()], locale: "en" });
  const railHtml = (() => {
    try {
      return renderPluginRail(
        { readText: v => v, escapeHtml: v => String(v), icon: name => `<svg data-sprite="${name}"></svg>` },
        [PLUGIN_UUID],
        sanitized,
      );
    } finally {
      restoreText();
    }
  })();
  assert.ok(railHtml.includes('<img class="mw-plugin-svg-icon" src="data:image/svg+xml;charset=utf-8,'), "rail must render packaged SVG via <img>");
  assert.equal(railHtml.includes("<script"), false);
  assert.equal(railHtml.includes("onload="), false);
});

// ============================================================================
// 3. toolbar_actions on ui.views[] (S11)
// ============================================================================

test("S11 toolbar_actions: validates string & TextRef labels, icons, action_id/event, and projects into client directory", () => {
  const manifest = makeManifest({
    actions: [makeAction("sheet.export")],
    ui: {
      contributions: [`${PLUGIN_UUID}.main`],
      locales: { default: "en", available: ["en"], text_prefix: "sheet" },
      views: [{
        view_id: "main",
        slot: "stage",
        title: "Sheet",
        toolbar_actions: [
          {
            id: "export-csv",
            label_text: { key: "sheet.toolbar.export" },
            icon: "download",
            action_id: "sheet.export",
            ...({ future_shortcut: "Mod+E" } as Record<string, unknown>),
          },
          {
            id: "toggle-grid",
            label_text: "Toggle Grid",
            icon: { svg_path: "assets/grid.svg" },
            event: "sheet:toggle-grid",
          },
        ],
      }],
    },
  });
  const parsed = parsePluginManifest(manifest);
  assert.equal(parsed.ui.views?.[0]?.toolbar_actions?.length, 2);
  assert.deepEqual(manifestSvgIconPaths(parsed), ["assets/grid.svg"]);

  const gridUri = svgIconToDataUri(CLEAN_SVG)!;
  const projected = projectDirectoryWords(
    parsed,
    (ref, original) => (ref.key === "sheet.toolbar.export" ? "Export CSV" : original),
    { "assets/grid.svg": gridUri },
  );
  const actions = projected.ui.views[0]?.toolbar_actions;
  assert.deepEqual(actions, [
    { id: "export-csv", label_text: "Export CSV", icon: "download", action_id: "sheet.export" },
    { id: "toggle-grid", label_text: "Toggle Grid", icon_svg_data_uri: gridUri, event: "sheet:toggle-grid" },
  ]);

  const entry: PluginDirectoryEntry = { id: PLUGIN_UUID, plugin_id: PLUGIN_UUID, chosen: false, ...projected };
  const clientDir = clientPluginDirectory(sanitizePluginDirectory([entry]));
  const clientEntry = clientDir.find(item => item.id === PLUGIN_UUID);
  assert.deepEqual(clientEntry?.view_toolbar_actions?.main, actions);

  // Validation refusals
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      ui: {
        contributions: [`${PLUGIN_UUID}.main`],
        views: [{
          view_id: "main", slot: "stage", title: "Sheet",
          toolbar_actions: [{ id: "dup", label_text: "A", event: "e1" }, { id: "dup", label_text: "B", event: "e2" }],
        }],
      },
    })),
    /重复/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      ui: {
        contributions: [`${PLUGIN_UUID}.main`],
        views: [{ view_id: "main", slot: "stage", title: "Sheet", toolbar_actions: [{ id: "noop", label_text: "Noop" }] }],
      },
    })),
    /action_id 或 event/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      ui: {
        contributions: [`${PLUGIN_UUID}.main`],
        views: [{ view_id: "main", slot: "stage", title: "Sheet", toolbar_actions: [{ id: "bad", label_text: "Bad", action_id: "undeclared.action" }] }],
      },
    })),
    /未在 actions 中声明/,
  );
});

// ============================================================================
// 4. Home plugin page TextRef toolbar resolution & DOM event registry
// ============================================================================

test("S11 home-plugin-page resolves TextRef toolbar_actions via locale.readText and DOM_EVENTS registers new cross-module events", () => {
  const registeredNames = new Set<string>(DOM_EVENTS.map(event => event.name));
  assert.equal(registeredNames.has("molis-work:open-file"), true);
  assert.equal(registeredNames.has("molis:toolbar-action"), true);

  const workbenchPack = parseLocalePack(
    readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8"),
    { owner: WORKBENCH_TEXT_OWNER },
  );
  assert.equal(workbenchPack.ok, true);
  const restoreText = installTextForTest({ packs: [workbenchPack.ok ? workbenchPack.value : (() => { throw new Error("unreachable"); })()], locale: "en" });
  try {
    const html = renderHomePluginPage(
      {
        project_plugin_id: PLUGIN_UUID,
        manifest: {
          plugin_uuid: PLUGIN_UUID,
          name: "Spreadsheet Lab",
          ui: {
            views: [{
              view_id: "main",
              slot: "stage",
              title: "Spreadsheet",
              toolbar_actions: [
                { id: "export-btn", label_text: { key: "sheet.toolbar.export" }, icon: "download", event: "sheet:export" },
                { id: "literal-btn", label_text: { literal: "Literal Label" }, event: "sheet:literal" },
              ],
            }],
          },
        },
      },
      "<div data-work-surface='main'></div>",
      null,
      "test-token",
      {
        htmlLang: () => "en",
        readText: ((key: string) => (key === "sheet.toolbar.export" ? "Export Sheet" : key)) as Parameters<typeof renderHomePluginPage>[4]["readText"],
      },
    );
    assert.ok(html.includes('"label_text":"Export Sheet"'), "TextRef key must be resolved via locale.readText");
    assert.ok(html.includes('"label_text":"Literal Label"'));
  } finally {
    restoreText();
  }
});

test("A3 + P0-07: CLI bundlePluginProject and Studio buildDraft both package declared SVG icons and agent skills cleanly", async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-1132-svg-pack-"));
  const out = join(dir, "studio-out");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const srcDir = join(dir, "plugin");
  await mkdir(join(srcDir, "src"), { recursive: true });
  await mkdir(join(srcDir, "assets"), { recursive: true });
  await mkdir(join(srcDir, "skills/helper"), { recursive: true });
  await mkdir(join(srcDir, "prompts"), { recursive: true });
  await writeFile(join(srcDir, "assets/icon.svg"), CLEAN_SVG, "utf8");
  await writeFile(join(srcDir, "assets/btn.svg"), CLEAN_SVG, "utf8");
  await writeFile(join(srcDir, "prompts/role.md"), "You are a helpful plugin agent.\n", "utf8");
  await writeFile(join(srcDir, "skills/helper/SKILL.md"), "---\nname: helper\ndescription: Helper skill\n---\nHelp cleanly.\n", "utf8");
  await writeFile(join(srcDir, "src/index.ts"), `export default { kind: "app", actions: {}, views: [] };\n`, "utf8");
  const manifest = makeManifest({
    name: "SVG Pack Test",
    agent: {
      prompts: [{ prompt_id: "role", version: 1 }],
      roles: [{ role_id: "role", name: "Role", workspace: "none" }],
      skills: [{
        skill_id: "helper",
        name: "Helper",
        summary: "Help",
        description: "Helper skill",
        body: "skills/helper/SKILL.md",
        tools: ["read"],
      }],
    },
    ui: {
      contributions: [`${PLUGIN_UUID}.main`],
      icon: { svg_path: "assets/icon.svg" },
      views: [{
        view_id: "main",
        slot: "stage",
        title: "Main",
        icon: { svg_path: "assets/icon.svg" },
        toolbar_actions: [{ id: "act", label_text: "Act", icon: { svg_path: "assets/btn.svg" }, event: "act" }],
      }],
    },
  });
  await writeFile(join(srcDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  // 1. CLI bundlePluginProject packs SVG icons + agent.skills and passes readCodePackage end-to-end.
  const cliBundle = await bundlePluginProject(srcDir);
  const cliPaths = new Set(cliBundle.payload.files.map(file => file.path));
  assert.ok(cliPaths.has("assets/icon.svg"), "CLI packs ui.icon svg_path");
  assert.ok(cliPaths.has("assets/btn.svg"), "CLI packs toolbar_actions svg_path");
  assert.ok(cliPaths.has("skills/helper/SKILL.md"), "CLI packs agent.skills body");
  const parsed = readCodePackage(cliBundle.payload);
  assert.ok(parsed.iconDataUris?.["assets/icon.svg"]?.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.ok(parsed.iconDataUris?.["assets/btn.svg"]?.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(parsed.agentSkillBodies?.length, 1);
  assert.equal(parsed.agentSkillBodies?.[0]?.entry_id, "helper");
  assert.ok(parsed.agentSkillBodies?.[0]?.body.includes("Help cleanly."));

  // 2. Studio buildDraft also copies declared SVG icons into its build outputs.
  const studioResult = await buildDraft({ root: srcDir, out });
  assert.equal(studioResult.ok, true, JSON.stringify(studioResult.errors));
  assert.ok(studioResult.outputs.includes("assets/icon.svg"), "Studio copies ui.icon svg_path");
  assert.ok(studioResult.outputs.includes("assets/btn.svg"), "Studio copies toolbar_actions svg_path");
  assert.ok(studioResult.outputs.includes("skills/helper/SKILL.md"), "Studio copies skills tree");
});

// ============================================================================
// 5. Runtime Manifest observation.coverage & settings views (host-02, ai-03)
// ============================================================================

test("ai-03 observation.coverage: parsePluginManifest accepts valid declarations with Postel tolerance and refuses spoofed/invalid entries", () => {
  const valid = makeManifest({
    observation: {
      coverage: [
        {
          fact: `${PLUGIN_UUID}.sync_step`,
          entries: ["plugin"],
          state: "complete",
          record_kind: "flow",
          ...({ future_bucket: "v2" } as Record<string, unknown>),
        },
        {
          fact: `${PLUGIN_UUID}.raw_body`,
          entries: ["plugin", "workbench"],
          state: "by_rule",
          reason: "content_not_kept",
        },
      ],
      ...({ future_hint: true } as Record<string, unknown>),
    },
  });
  const parsed = parsePluginManifest(valid);
  assert.equal(parsed.observation?.coverage?.length, 2);

  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: "action.call", entries: ["plugin"], state: "complete" }] },
    })),
    /前缀/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${SECOND_UUID}.spoof`, entries: ["plugin"], state: "complete" }] },
    })),
    /前缀/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: {
        coverage: [
          { fact: `${PLUGIN_UUID}.dup`, entries: ["plugin"], state: "complete" },
          { fact: `${PLUGIN_UUID}.dup`, entries: ["plugin"], state: "complete" },
        ],
      },
    })),
    /重复/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.no_entries`, entries: [], state: "complete" }] },
    })),
    /非空数组/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.bad_reason`, entries: ["plugin"], state: "complete", reason: "unexpected" }] },
    })),
    /complete/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.missing_reason`, entries: ["plugin"], state: "by_rule" }] },
    })),
    /reason/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.bad_kind`, entries: ["plugin"], state: "complete", record_kind: "invalid" as "flow" }] },
    })),
    /record_kind/,
  );
});

test("host-02 manifestSettingsViews: derives settings nav descriptors from runtime Manifest ui.views[slot=settings]", () => {
  const snapshotAction = createActionDefinition("lab.settings.snapshot", "query", {
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    title: "Read settings snapshot",
    description: "Read current settings snapshot",
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: {} },
  });
  const manifest = makeManifest({
    actions: [snapshotAction],
    ui: {
      contributions: [`${PLUGIN_UUID}.settings`],
      views: [{
        view_id: "settings",
        slot: "settings",
        title: "Lab Preferences",
        icon: "sparkles",
        order: 95,
        settings_data: { action: "lab.settings.snapshot" },
        settings_address: { query: ["tab"], hash: ["#general"] },
      }],
    },
  });
  const views = manifestSettingsViews(manifest);
  assert.equal(views.length, 1);
  assert.equal(views[0]?.section_id, PLUGIN_UUID);
  assert.equal(views[0]?.contribution_id, `${PLUGIN_UUID}.settings`);
  assert.equal(views[0]?.label, "Lab Preferences");
  assert.equal(views[0]?.icon, "sparkles");
  assert.equal(views[0]?.order, 95);
  assert.equal(views[0]?.settings_data_action?.capability_id, "lab.settings.snapshot");
  assert.deepEqual(views[0]?.address, { query: "tab", hash: "#general" });
});

test("host-02 & ai-03: externally installed plugins dynamically surface slot=settings views in settings nav/page and register manifest.observation.coverage at runtime", sandboxTimeout, async t => {
  const home = await openTestHome(t);
  const projectOne = await home.createProject("External Settings One");
  const projectTwo = await home.createProject("External Settings Two");

  const installIn = async (projectId: string, bundle: PluginPackageBundle) => {
    const base = `/projects/${encodeURIComponent(projectId)}/api/plugin-trust`;
    const preview = await home.web.post<{ preview_id: string }>(`${base}/install/preview`, { bundle });
    await home.web.post(`${base}/install/confirm`, { preview_id: preview.preview_id, consent: true });
    return base;
  };

  // External package #1: declarative `slot: "settings"` view + `settings_data` query + `observation.coverage` (flow)
  const settingsContributionId = `${PLUGIN_UUID}.settings`;
  const snapshotActionId = "extlab.settings.snapshot";
  const obsFact = `${PLUGIN_UUID}.sync_step`;
  const declarativeBundle = codeBundle(packageAuthor(), (files, manifest) => {
    withActionNamespace(files, manifest, "extlab.notes");
    manifest.actions = [
      ...(manifest.actions ?? []),
      createActionDefinition(snapshotActionId, "query", {
        audiences: ["user"],
        permissions: [],
        subject_kinds: [],
        title: "Snapshot",
        description: "Return live settings snapshot",
        input_schema: { type: "object", properties: {} },
        output_schema: { type: "object", properties: { mode: { type: "string" }, badge: { type: "string" } } },
      }),
    ];
    manifest.ui = {
      ...manifest.ui,
      contributions: [settingsContributionId],
      views: [{
        view_id: "settings",
        slot: "settings",
        title: "External Lab Settings",
        icon: "sparkles",
        order: 120,
        settings_data: { action: snapshotActionId },
        settings_address: { query: ["tab"], hash: ["#general"] },
      }],
    };
    manifest.observation = {
      coverage: [{ fact: obsFact, entries: ["plugin"], state: "complete", record_kind: "flow" }],
    };
    const descriptor = {
      contribution_id: settingsContributionId,
      kind: "settings-page",
      label: "External Lab Settings",
      surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }],
      slots: [],
    };
    files[PLUGIN_PACKAGE_FILES.entry] = `
export default {
  start() {
    return {
      kind: "app",
      views: [{
        descriptor: ${JSON.stringify(descriptor)},
        render: ({ model }) => '<section data-ext-settings="1" data-mode="' + String(model?.data?.mode ?? "") + '"><h1>' + String(model?.data?.badge ?? "") + '</h1></section>',
      }],
      actions: [
        { capability_id: "extlab.notes.list", version: 1, handle: () => [] },
        { capability_id: "extlab.notes.add", version: 1, handle: () => true },
        { capability_id: ${JSON.stringify(snapshotActionId)}, version: 1, handle: () => ({ mode: "strict", badge: "external-live-ok" }) },
      ],
    };
  },
};
`;
  }, { pluginId: PLUGIN_UUID, name: "External Lab" });

  // External package #2: packaged `client.mjs` with `slot: "settings"` (empty declarative render)
  const clientSettingsContributionId = `${SECOND_UUID}.settings`;
  const clientBundle = codeBundle(packageAuthor(), (files, manifest) => {
    withActionNamespace(files, manifest, "extclient.notes");
    manifest.ui = {
      ...manifest.ui,
      contributions: [clientSettingsContributionId],
      views: [{ view_id: "settings", slot: "settings", title: "Client Lab Settings", icon: "tune" }],
    };
    const descriptor = {
      contribution_id: clientSettingsContributionId,
      kind: "settings-page",
      label: "Client Lab Settings",
      surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }],
      slots: [],
    };
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace(
      "views: []",
      `views: [{ descriptor: ${JSON.stringify(descriptor)}, render: () => "" }]`,
    );
    files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT.replaceAll("fixture.notes.", "extclient.notes.");
  }, { pluginId: SECOND_UUID, name: "Client Lab" });

  const baseOne = await installIn(projectOne.project_id, declarativeBundle);
  await installIn(projectOne.project_id, clientBundle);

  // 1. Settings navigation lists BOTH externally installed slot="settings" plugins for projectOne
  const navRes = await fetch(`${home.origin}/settings/appearance?project=${encodeURIComponent(projectOne.project_id)}`);
  assert.equal(navRes.status, 200);
  const navHtml = await navRes.text();
  assert.ok(navHtml.includes(`/settings/${PLUGIN_UUID}?project=${encodeURIComponent(projectOne.project_id)}`), "declarative external settings view appears in settings navigation");
  assert.ok(navHtml.includes("External Lab Settings"), "settings navigation renders external view title");
  assert.ok(navHtml.includes(`/settings/${SECOND_UUID}?project=${encodeURIComponent(projectOne.project_id)}`), "client.mjs external settings view appears in settings navigation");
  assert.ok(navHtml.includes("Client Lab Settings"));

  // 2. Opening `/settings/<uuid>?project=<projectOne>` renders live declarative settings view + `settings_data` inside an opaque srcdoc frame
  const pageRes = await fetch(`${home.origin}/settings/${PLUGIN_UUID}?project=${encodeURIComponent(projectOne.project_id)}`);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /data-plugin-slot="workbench\.settings"/, "external settings view mounts in workbench.settings slot");
  assert.match(pageHtml, /\/assets\/molis-work-plugin-frame\.js/, "standalone settings loads plugin frame bridge");
  const docMatch = /<script type="application\/json" data-plugin-document>([\s\S]*?)<\/script>/u.exec(pageHtml);
  assert.ok(docMatch?.[1], "settings frame carries inert JSON payload");
  const framedDoc = JSON.parse(docMatch[1]) as string;
  assert.match(framedDoc, /data-ext-settings="1"/);
  assert.match(framedDoc, /data-mode="strict"/);
  assert.match(framedDoc, /external-live-ok/);

  // 2b. Opening a live workbench.settings page grant for the external plugin succeeds via POST /api/host/plugin-pages
  const settingsGrant = await home.web.post<{ page_id?: string; storage_scope?: string }>(
    `/projects/${encodeURIComponent(projectOne.project_id)}/api/host/plugin-pages`,
    {
      plugin_id: PLUGIN_UUID,
      mount: { contribution_id: settingsContributionId, surface: "settings", target_slot_id: "workbench.settings" },
    },
  );
  assert.ok(settingsGrant.page_id, "external plugin settings frame obtains a live workbench.settings page grant");
  assert.ok(settingsGrant.storage_scope);

  // 3. Opening client.mjs-backed external settings view mounts with `data-installed-plugin` + `data-plugin-page-source`
  const clientPageRes = await fetch(`${home.origin}/settings/${SECOND_UUID}?project=${encodeURIComponent(projectOne.project_id)}`);
  assert.equal(clientPageRes.status, 200);
  const clientPageHtml = await clientPageRes.text();
  assert.match(clientPageHtml, /data-plugin-slot="workbench\.settings"/);
  assert.ok(clientPageHtml.includes(`data-installed-plugin="${SECOND_UUID}"`), "client.mjs settings frame exposes installed owner");
  assert.ok(clientPageHtml.includes(`data-plugin-page-source="/projects/${encodeURIComponent(projectOne.project_id)}/plugins/${SECOND_UUID}?frame=workbench`), "client.mjs settings frame exposes projection page source");

  // 4. Project workbench settings drawer also lists externally installed slot="settings" views
  const workbenchRes = await fetch(`${home.origin}/projects/${encodeURIComponent(projectOne.project_id)}/`);
  assert.equal(workbenchRes.status, 200);
  const workbenchHtml = await workbenchRes.text();
  assert.ok(workbenchHtml.includes(`data-settings-section="${PLUGIN_UUID}"`), "in-workbench settings drawer includes external settings view");

  // 5. S-94 cross-project isolation: projectTwo does NOT list or open projectOne's external plugin settings
  const navTwoRes = await fetch(`${home.origin}/settings/appearance?project=${encodeURIComponent(projectTwo.project_id)}`);
  assert.equal(navTwoRes.status, 200);
  assert.equal((await navTwoRes.text()).includes(PLUGIN_UUID), false, "projectTwo settings nav does not leak projectOne's external plugin");
  const pageTwoRes = await fetch(`${home.origin}/settings/${PLUGIN_UUID}?project=${encodeURIComponent(projectTwo.project_id)}`);
  assert.equal(pageTwoRes.status, 404, "projectTwo cannot open projectOne's external settings view");

  // 6. Dynamic runtime observation.coverage: `observation.coverage.get` includes external plugin's flow fact + built-ins' manifest facts with zero restart
  const personCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    project_id: null,
    permissions: [],
  };
  const readCoverage = async () => await home.host.homeActionClient().invoke(
    personCaller,
    { capability_id: observationActions.coverageGet.capability_id, provider_id: OBSERVATION_PROVIDER_ID },
    { use: "lookback" },
  ) as ObservationCoverageGetOutput;

  const beforeUninstall = await readCoverage();
  const extCoverage = beforeUninstall.entries.find(entry => entry.fact === obsFact);
  assert.ok(extCoverage, "externally installed plugin's manifest.observation.coverage dynamically enters observation.coverage.get");
  assert.equal(extCoverage.owner, `plugin:${PLUGIN_UUID}`);
  assert.equal(extCoverage.state, "complete");
  assert.equal(extCoverage.kind, "flow", "record_kind: flow classifies external plugin facts as flow");
  assert.equal(extCoverage.scope_group, "flow");
  assert.ok(beforeUninstall.entries.some(entry => entry.fact.endsWith(".task_turn") && entry.owner.startsWith("plugin:")), "Schedule coverage remains active from manifest");
  assert.ok(beforeUninstall.entries.some(entry => entry.fact.endsWith(".step") && entry.kind === "flow"), "Workflows flow coverage remains active from manifest");

  // Uninstalling the external plugin dynamically removes its coverage entry without restarting the Host
  const overview = await home.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${baseOne}/overview`);
  const installedRow = overview.plugins.find(item => item.plugin_id === PLUGIN_UUID);
  assert.ok(installedRow?.uninstall_target);
  await home.web.post(`${baseOne}/installed/uninstall`, { plugin_id: PLUGIN_UUID, keep_data: false, target: installedRow.uninstall_target });
  const afterUninstall = await readCoverage();
  assert.equal(afterUninstall.entries.some(entry => entry.fact === obsFact), false, "uninstalled external plugin's observation coverage is dynamically dropped");
});
