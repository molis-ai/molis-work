import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ToolbarActionEvent } from "@molis-ai/molis-work-contracts/platform/ui";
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
  matchFileHandlers,
  renderPluginRail,
  sanitizePluginDirectory,
} from "@molis-ai/molis-work-app-workbench";
import { childToolbarActions, pageToolbarActions } from "../apps/workbench/src/browser/plugin-frame/toolbar-actions.js";
import type { FrameDown, FrameScope } from "../apps/workbench/src/browser/plugin-frame/types.js";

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
// 4. Workbench toolbar_actions rendering + plugin-frame bridge dispatch
// ============================================================================

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListener>>();
  addEventListener(name: string, listener: EventListener): void {
    let set = this.listeners.get(name);
    if (!set) { set = new Set(); this.listeners.set(name, set); }
    set.add(listener);
  }
  removeEventListener(name: string, listener: EventListener): void {
    this.listeners.get(name)?.delete(listener);
  }
  dispatchEvent(event: Event): boolean {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) listener(event);
    return !event.defaultPrevented;
  }
}

class FakeElement extends FakeEventTarget {
  readonly tagName: string;
  className = "";
  type = "";
  textContent = "";
  src = "";
  alt = "";
  draggable = true;
  disabled = false;
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }
  prepend(...nodes: FakeElement[]): void {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i]!;
      node.parentElement = this;
      this.children.unshift(node);
    }
  }
  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
}

function makeFakeScope(): FrameScope {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  return {
    get alive() { return !controller.signal.aborted; },
    visible: true,
    signal: controller.signal,
    fetch: async () => { throw new Error("unused"); },
    assertCurrent() { if (controller.signal.aborted) throw new Error("aborted"); },
    own(cleanup) { cleanups.push(cleanup); return cleanup; },
    listen(target, name, callback) {
      target.addEventListener(name, callback);
      const off = () => target.removeEventListener(name, callback);
      cleanups.push(off);
      return off;
    },
    observe(observer) { return observer; },
    frame(callback) { callback(); return 0; },
    whenVisible() { return () => {}; },
    dispose() {
      if (controller.signal.aborted) return;
      controller.abort();
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

test("S11 plugin-frame bridge: pageToolbarActions renders header buttons with <img> SVG and dispatches event + action_id to child", async () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevReq = (globalThis as Record<string, unknown>).molisWorkRequest;

  const fakeWindow = new FakeEventTarget();
  const dispatchedWindowEvents: ToolbarActionEvent[] = [];
  fakeWindow.addEventListener("molis:toolbar-action", (event) => {
    dispatchedWindowEvents.push((event as CustomEvent<ToolbarActionEvent>).detail);
  });

  const actionCalls: Array<{ path: string; body: unknown; headers: Record<string, string> }> = [];
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).molisWorkRequest = async (path: string, init: { body: unknown; headers: Record<string, string> }) => {
    actionCalls.push({ path, body: init.body, headers: init.headers });
    return { ok: true };
  };

  try {
    const parentScope = makeFakeScope();
    const childScope = makeFakeScope();
    const childBridge = childToolbarActions(childScope);
    const receivedByHandler: ToolbarActionEvent[] = [];
    const unsubscribe = childBridge.onToolbarAction(ev => { receivedByHandler.push(ev); });

    const posted: FrameDown[] = [];
    const fakePort = {
      postMessage(msg: FrameDown) {
        posted.push(msg);
        if (msg.type === "toolbar-action") childBridge.receive(msg);
      },
    } as unknown as MessagePort;

    const root = new FakeElement("section");
    root.dataset.workSurfaceLabel = "Spreadsheet";
    const gridUri = svgIconToDataUri(CLEAN_SVG)!;
    let isReady = false;

    const toolbar = pageToolbarActions({
      root: root as unknown as HTMLElement,
      port: fakePort,
      scope: parentScope,
      pack: {
        plugin_id: PLUGIN_UUID,
        toolbarActions: [
          { id: "toggle-grid", label_text: "Toggle Grid", icon_svg_data_uri: gridUri, event: "sheet:toggle-grid" },
          { id: "run-export", label_text: "Export", icon: "download", action_id: "sheet.export" },
        ],
      },
      pageId: "page-grant-123",
      route: (path) => `/projects/p1${path}`,
      ready: () => isReady,
    });

    assert.equal(root.dataset.hasPluginToolbar, "true");
    assert.equal(root.children.length, 1);
    const header = root.children[0]!;
    assert.equal(header.tagName, "HEADER");
    assert.equal(header.getAttribute("role"), "toolbar");
    assert.equal(header.children.length, 2);

    const [eventBtn, actionBtn] = header.children as [FakeElement, FakeElement];
    // Disabled before ready; clicks before ready are ignored
    assert.equal(eventBtn.disabled, true);
    eventBtn.dispatchEvent(new Event("click"));
    assert.equal(posted.length, 0);

    // SVG icon rendered ONLY via <img>
    assert.equal(eventBtn.children[0]?.tagName, "IMG");
    assert.equal(eventBtn.children[0]?.src, gridUri);
    assert.equal(eventBtn.children[1]?.textContent, "Toggle Grid");

    // Sprite icon rendered via <svg><use href="#icon-download">
    assert.equal(actionBtn.children[0]?.tagName, "SVG");
    assert.equal(actionBtn.children[0]?.children[0]?.getAttribute("href"), "#icon-download");

    // Enable after child ready
    isReady = true;
    toolbar.enable();
    assert.equal(eventBtn.disabled, false);
    assert.equal(actionBtn.disabled, false);

    // Click event button -> bridges over MessagePort to both host.onToolbarAction and window event
    eventBtn.dispatchEvent(new Event("click"));
    assert.deepEqual(receivedByHandler, [{ id: "toggle-grid", event: "sheet:toggle-grid" }]);
    assert.deepEqual(dispatchedWindowEvents, [{ id: "toggle-grid", event: "sheet:toggle-grid" }]);

    // Click action_id button -> calls /api/host/plugin-page-actions with x-molis-plugin-page and notifies child
    actionBtn.dispatchEvent(new Event("click"));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(actionCalls, [{
      path: "/projects/p1/api/host/plugin-page-actions",
      body: { reference: { capability_id: "sheet.export" }, input: {} },
      headers: { "x-molis-plugin-page": "page-grant-123" },
    }]);
    assert.deepEqual(receivedByHandler[1], { id: "run-export", action_id: "sheet.export" });
    assert.equal(actionBtn.disabled, false);

    // Unsubscribe and dispose clean up cleanly
    unsubscribe();
    parentScope.dispose();
    childScope.dispose();
    assert.equal(root.children.length, 0);
    assert.equal(root.dataset.hasPluginToolbar, undefined);
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevReq === undefined) delete (globalThis as Record<string, unknown>).molisWorkRequest;
    else (globalThis as Record<string, unknown>).molisWorkRequest = prevReq;
  }
});
