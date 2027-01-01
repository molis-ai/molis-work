import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import blockBridgeSource from "../src/browser/project-home-block-bridge.ts";
import { settingsEntries } from "../dist/browser/settings/assets.js";
import { UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT, UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import {
  CONTEXT_TOOLBAR_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, CRAFT_FINISH_CLIENT_SCRIPT,
  FEEDBACK_CLIENT_SCRIPT, MICRO_INTERACTION_CLIENT_SCRIPT, ON_DEMAND_HELP_CLIENT_SCRIPT,
  REFLOW_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT, SHOW_MORE_CLIENT_SCRIPT,
  STREAM_TEXT_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT,
  FIELD_FIT_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, INPUT_RECEIPTS_CLIENT_SCRIPT,
  INTERACTION_CLIENT_SCRIPT_TYPED_DATES, MEDIA_ZOOM_CLIENT_SCRIPT, OVERFLOW_FADE_CLIENT_SCRIPT,
  ROVING_FOCUS_CLIENT_SCRIPT, SELECT_MENU_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT,
  TIP_CLIENT_SCRIPT,
} from "@molis-ai/molis-work-design-system";

const compactor = fileURLToPath(new URL("../../../scripts/client-literals.mjs", import.meta.url));
const compactFile = file => execFileSync(process.execPath, [compactor, "--script", file], { stdio: "inherit" });

// Keep large bundles off the synchronous child-process pipes. The compactor's
// file mode also lets us process already emitted browser entries in place.
function compactClientScript(source) {
  using stage = mkdtempDisposableSync(join(tmpdir(), "molis-work-client-"));
  const file = join(stage.path, "client.js");
  writeFileSync(file, source);
  compactFile(file);
  return readFileSync(file, "utf8");
}

const DEFAULT_BROWSER = {
  bundle: true,
  format: "iife",
  platform: "browser",
  minify: true,
  charset: "utf8",
};

/**
 * All Workbench browser IIFE bundles consolidated into one esbuild worker process (102-1).
 * Some entries also need a banner/footer or an ES2022 target without legal comments.
 */
// The enclosing page supplies server data and shared UI factories. The exported
// function stays local to the expression and does not install a window namespace.
function factory(entry, name, output) {
  return {
    ...DEFAULT_BROWSER,
    entryPoints: ["src/" + entry + ".ts"],
    globalName: "page",
    banner: { js: "(() => {" },
    footer: { js: "return page." + name + "; })()" },
    outfile: output,
  };
}

// These documents already include STATE_RING_CLIENT_SCRIPT, independently of the frame's text tools.
const mountedRings = { conditions: ["molis-work-mounted-rings"] };
// Only for consumers in the workbench document. Its language head installs t, say and format before these run.
const workbenchTools = { conditions: ["molis-work-frame"] };
const BROWSER_BUNDLES = [
  ...[
    ["entry", "mountShell", "shell-client"],
    ["directory-width", "restoreWidth", "restore-width"],
    ["home-tool-keys", "bindToolKeys"],
    ["home-plugin", "mountHomePlugin"],
    ["home-side", "bindHomeSide"],
    ["side-view", "mountSideView"],
    ["side-enable", "bindEnable"],
    ["plugin-document", "mountDocument"],
  ].map(([file, name, output = file]) => ({ ...factory("browser/shell/" + file, name, "dist/" + output + ".js"), ...mountedRings })),
  ...["side-arrival", "settings-attention", "links-entry"].map(file => ({
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/shell/" + file + ".ts"],
    outfile: "dist/" + (file === "links-entry" ? "side-links" : file) + ".js",
  })),
  factory("browser/arrival/chooser", "startChooser", "dist/chooser-client.js"),
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/arrival/search.ts"], outfile: "dist/chooser-search.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/publishing/entry.ts"], outfile: "dist/publishing.js" },
  { ...DEFAULT_BROWSER, ...mountedRings, entryPoints: ["src/browser/contextual/make.ts"], outfile: "dist/make.js" },
  { ...DEFAULT_BROWSER, ...workbenchTools, entryPoints: ["src/browser/setup-save.ts"], outfile: "dist/setup-save.js" },
  { ...DEFAULT_BROWSER, ...mountedRings, entryPoints: ["src/browser/contextual/carry.ts"], outfile: "dist/carry.js" },
  { ...DEFAULT_BROWSER, ...mountedRings, entryPoints: ["src/browser/side-tools/discussion/note.ts"], outfile: "dist/note.js" },
  ...["skin", "bar", "specimen"].map(file => ({
    ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/" + file + ".ts"], outfile: "dist-board/board-" + file + "-client.js",
  })),
  factory("board/browser/assistant-frame", "startBoard", "dist-board/board-assistant-frame.js"),
  ...["controls", "help"].map((entry) => ({
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/side-tools/" + entry + ".ts"],
    outfile: "dist/side-" + entry + "-client.js",
  })),
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/onboarding/entry.ts"], outfile: "dist/context-onboarding-client.js" },
  ...["runtime", "plugins/frames"].map((entry) => ({
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/settings/" + entry + ".ts"],
    globalName: "page",
    banner: { js: "(() => {" },
    footer: { js: "return page.install; })()" },
    outfile: "dist/settings-" + entry.split("/").pop() + ".js",
  })),
  ...Object.entries(settingsEntries).map(([name, entry]) => ({
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/settings/" + entry + ".ts"],
    format: "esm",
    legalComments: "none",
    outfile: "dist/settings-" + name + "-client.js",
  })),
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/loader.ts"], outfile: "dist/settings-loader.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/sync/entry-loader.ts"], outfile: "dist/settings-sync-loader.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/sync/indicator.ts"], outfile: "dist/sync-indicator-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/skills.ts"], globalName: "molisSkillUI", outfile: "dist/settings-skills-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/authorizations/entry.ts"], outfile: "dist/settings-authorizations-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/capabilities/entry.ts"], outfile: "dist/capabilities-settings.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/capabilities/open.ts"], outfile: "dist/automation-open.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/capabilities/loader.ts"], outfile: "dist/capabilities-loader.js" },
  {
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/personal-account.ts"],
    outfile: "dist/scripts/personal-account-client.js",
    target: "es2022",
    legalComments: "none",
  },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/memory/loader.ts"], outfile: "dist/settings-memory-loader.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings/memory/entry.ts"], globalName: "molisWorkMemorySettings", outfile: "dist/settings-memory-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/knowledge/entry.ts"], outfile: "dist/knowledge-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/kit/entry.ts"], outfile: "dist/kit-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/kit/loader.ts"], outfile: "dist/kit-loader.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/work-records/entry.ts"], outfile: "dist/work-records-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/work-records/loader.ts"], outfile: "dist/work-records-loader.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/evaluation/entry.ts"], outfile: "dist/evaluation-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/evaluation/loader.ts"], outfile: "dist/evaluation-loader.js" },
  { ...DEFAULT_BROWSER, ...mountedRings, entryPoints: ["src/browser/characters/entry.ts"], outfile: "dist/characters-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/characters/loader.ts"], outfile: "dist/characters-loader.js" },
  { ...DEFAULT_BROWSER, ...mountedRings, entryPoints: ["src/browser/sessions/entry.ts"], outfile: "dist/sessions-client.js" },
  { ...DEFAULT_BROWSER, ...mountedRings, entryPoints: ["src/browser/memory/entry.ts"], outfile: "dist/memory-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/memory/loader.ts"], outfile: "dist/memory-loader.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/project-directories-entry.ts"], outfile: "dist/project-directories-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings-view-height.ts"], outfile: "dist/settings-view-height-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/conditions-frame.ts"], outfile: "dist-board/board-conditions-frame.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/conditions-section.ts"], outfile: "dist-board/board-conditions-section.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/collab-section.ts"], outfile: "dist-board/board-collab-section.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/service-connection-section.ts"], outfile: "dist-board/board-service-connection-section.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/environment-section.ts"], outfile: "dist-board/board-environment-section.js" },
  ...[
    ["settings/models/loader", "settings-models-loader"],
    ["settings/connectors/loader", "settings-connectors-loader"],
    ["settings/mcp-access", "settings-mcp-access"],
    ["settings/reread", "settings-reread"],
    ["settings/web-service", "settings-web-service"],
    ["onboarding/dismiss", "onboarding-dismiss"],
    ["onboarding/scene", "scene-onboarding"],
    ["arrival/same-origin", "account-same-origin"],
    ["shell/subscribe", "shell-subscribe"],
  ].map(([entry, name]) => ({
    ...DEFAULT_BROWSER, entryPoints: ["src/browser/" + entry + ".ts"], outfile: "dist/" + name + ".js",
  })),
  factory("browser/settings/judgment/entry", "mountRules", "dist/judgment-client.js"),
  factory("browser/settings/judgment/bootstrap", "installRules", "dist/judgment-bootstrap.js"),
  factory("browser/settings/home-model", "mountHomeSettings", "dist/home-model-settings.js"),
  factory("browser/arrival/login-mark", "showLoginMark", "dist/login-mark.js"),
  factory("browser/arrival/login", "bindLogin", "dist/login-entry.js"),
  factory("browser/language-pack", "installPack", "dist/language-pack-client.js"),
  factory("browser/appearance-head", "applyScopes", "dist/appearance-head-client.js"),
  factory("browser/plugin-frame/register", "register", "dist/plugin-register.js"),
  { ...DEFAULT_BROWSER, entryPoints: ["src/board/browser/work-line-frame.ts"], outfile: "dist-board/board-work-line-frame.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/account.ts"], outfile: "dist/account-client.js" },
  {
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/appearance-entry.ts"],
    target: "es2022",
    legalComments: "none",
    outfile: "dist/appearance-client.js",
  },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/owner-unavailable-copy.ts"], outfile: "dist/owner-unavailable-copy-client.js" },
  { ...DEFAULT_BROWSER, entryPoints: ["src/browser/settings-update.ts"], outfile: "dist/settings-update-client.js" },
  {
    ...DEFAULT_BROWSER,
    entryPoints: ["src/browser/language-entry.ts"],
    target: "es2022",
    outfile: "dist/language-client.js",
  },
  {
    ...DEFAULT_BROWSER,
    ...workbenchTools,
    entryPoints: ["src/browser/mainline-entry.ts"],
    globalName: "molisWorkMainline",
    target: "es2022",
    legalComments: "none",
    outfile: "dist/mainline-client.js",
  },
];

// Assemble one module so the frame, its controls and its lifecycle share a single scope in the browser bundle.
const frameControls = [
  MICRO_INTERACTION_CLIENT_SCRIPT, COPY_FEEDBACK_CLIENT_SCRIPT, FEEDBACK_CLIENT_SCRIPT,
  CRAFT_FINISH_CLIENT_SCRIPT, REFLOW_CLIENT_SCRIPT, SCROLL_FOLLOW_CLIENT_SCRIPT,
  SHOW_MORE_CLIENT_SCRIPT, STREAM_TEXT_CLIENT_SCRIPT, STATE_RING_CLIENT_SCRIPT,
  SELECT_MENU_CLIENT_SCRIPT, MEDIA_ZOOM_CLIENT_SCRIPT, DROP_ZONE_CLIENT_SCRIPT,
  "installComposerLoader();", OVERFLOW_FADE_CLIENT_SCRIPT, FIELD_FIT_CLIENT_SCRIPT,
  ROVING_FOCUS_CLIENT_SCRIPT, FLOATING_DETAILS_CLIENT_SCRIPT, TIP_CLIENT_SCRIPT,
  ON_DEMAND_HELP_CLIENT_SCRIPT,
].join("");
const frameProgram = `
  import { startFrame } from "./src/browser/plugin-frame/entry.ts";
  import { installComposerLoader, createTypedDateInteraction, createReceiptClient } from "@molis-ai/molis-work-design-system/browser";
  startFrame({
    lifecycle: (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT}),
    toolbar: (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), interaction: createTypedDateInteraction, receipts: createReceiptClient,
    installControls() { ${frameControls} }
  });
`;

// Phase 1: build all browser bundles + in-memory composite bundles concurrently in one esbuild service.
const richTextStubPlugin = {
  name: "rich-text-browser-stubs",
  setup(buildApi) {
    // The full reader, not the page's own (the `browser` condition), which is the one that asks for this parser.
    const richText = fileURLToPath(import.meta.resolve("@molis-ai/molis-work-plugin-sdk/rich-text"));
    buildApi.onResolve({ filter: /^@molis-ai\/molis-work-plugin-sdk\/rich-text$/ }, () => ({ path: richText }));
    // The SDK ships its parsers built in, for Node as for a page. This asset is a page's alone, so it takes them from where they come:
    // micromark with its decoder that asks the document, and no sanitizer, which `parseMarkdown` does not use.
    buildApi.onLoad({ filter: /[\\/]dist[\\/]parsers[\\/]markdown\.js$/ }, ({ path }) => ({ loader: "js", resolveDir: dirname(path),
      contents: 'export { compile, micromark, parse, postprocess, preprocess } from "micromark"; export { gfm, gfmHtml } from "micromark-extension-gfm";' }));
    buildApi.onLoad({ filter: /[\\/]dist[\\/]parsers[\\/]html\.js$/ }, () => ({ loader: "js",
      contents: 'export function sanitizeHtml() { throw new Error("The page\'s Markdown parser cleans nothing"); }' }));
    // `markdown.ts` already disables all GFM footnote syntax tokens; stub the footnote package in the shared browser parser.
    buildApi.onResolve({ filter: /^micromark-extension-gfm-footnote$/ }, () => ({ path: "stub", namespace: "gfm-footnote-stub" }));
    buildApi.onLoad({ filter: /.*/, namespace: "gfm-footnote-stub" }, () => ({
      contents: 'export const gfmFootnote = () => ({}); export const gfmFootnoteHtml = () => ({}); export const defaultBackLabel = () => "";',
      loader: "js",
    }));
  },
};
const richTextProgram = `
  import { parseMarkdown } from "@molis-ai/molis-work-plugin-sdk/rich-text";
  globalThis.molisFrameMarkdown = parseMarkdown;
`;
// The page around Studio's sandbox preview: the parent end of the frame's port, with the shared toast and lifecycle.
const sandboxPreviewProgram = `
  import { startSandboxPreview } from "./src/browser/plugin-frame/sandbox-preview.ts";
  ${FEEDBACK_CLIENT_SCRIPT}
  startSandboxPreview((${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})());
`;
const [, frameResult, homeResult, subtaskResult, richTextResult] = await Promise.all([
  Promise.all(BROWSER_BUNDLES.map((options) => build(options))),
  build({
    ...DEFAULT_BROWSER,
    ...mountedRings,
    stdin: { contents: frameProgram, resolveDir: process.cwd() },
    outfile: "dist/plugin-frame-client.js",
    write: false,
  }),
  build({
    ...DEFAULT_BROWSER,
    ...mountedRings,
    entryPoints: [fileURLToPath(new URL("../src/browser/project-home.ts", import.meta.url))],
    globalName: "molisWorkHomeView",
    // The opaque iframe cannot resolve the parent's pooled names. Minify its typed
    // function in its own scope, then include only the resulting source string.
    plugins: [{
      name: "home-block-bridge",
      setup(api) {
        api.onLoad({ filter: /[\\/]project-home-block-bridge\.ts$/ }, () => ({
          loader: "text", contents: compactClientScript(blockBridgeSource).trim(),
        }));
      },
    }],
    target: "es2022",
    legalComments: "none",
    write: false,
  }),
  build({
    ...factory("browser/assistant-subtasks", "installAssistantSubtasks", "dist/assistant-subtasks-bundle.js"),
    target: "es2022",
    legalComments: "none",
    write: false,
  }),
  build({
    ...DEFAULT_BROWSER,
    stdin: { contents: richTextProgram, resolveDir: process.cwd() },
    target: "es2022",
    legalComments: "none",
    plugins: [richTextStubPlugin],
    outfile: "dist/rich-text-client.js",
    write: false,
  }),
  build({
    ...DEFAULT_BROWSER,
    stdin: { contents: sandboxPreviewProgram, resolveDir: process.cwd() },
    outfile: "dist/sandbox-preview-client.js",
  }),
]);

const [frame] = frameResult.outputFiles;
writeFileSync(frame.path, compactClientScript(frame.text));
const [richText] = richTextResult.outputFiles;
writeFileSync(richText.path, compactClientScript(richText.text));

// Phase 2: import compiled dist modules AFTER all browser bundles exist on disk (`readFileSync` dependencies).
const [
  { workbenchClientSource },
  { ACCOUNT_CLIENT_SCRIPT, capabilitiesClientSource, CAPABILITY_ASSET_LOADER, AUTOMATION_RECOMMENDATIONS_LOADER },
] = await Promise.all([
  import("../dist/page-assets.js"),
  import("../dist/browser-assets.js"),
]);

// Phase 3: compact client scripts and assemble dist/workbench-client.js keeping UI_REQUEST_CLIENT_SCRIPT byte-for-byte first.
// The chooser embeds this program in each fresh document. Share bindings across
// its static programs at build time. Page data and the optional side panel stay separate.
const chooser = new URL("../dist/chooser-client.js", import.meta.url);
writeFileSync(chooser, compactClientScript(`(() => {
  ${COMPOSER_LOADER_CLIENT_SCRIPT}
  ${readFileSync(chooser, "utf8")}({ interaction: (${INTERACTION_CLIENT_SCRIPT_TYPED_DATES}), receipts: (${INPUT_RECEIPTS_CLIENT_SCRIPT}) });
  ${CAPABILITY_ASSET_LOADER}${AUTOMATION_RECOMMENDATIONS_LOADER}${ACCOUNT_CLIENT_SCRIPT}
})();`));

// Each deferred entry stays an independent program. Pool within its own functions, never across loads.
for (const asset of [
  "kit-client", "work-records-client", "evaluation-client", "sessions-client", "memory-client", "settings-memory-client",
  "mainline-client", "characters-client", "knowledge-client", "publishing", "make", "carry", "note", "setup-save", "side-arrival", "chooser-search",
]) {
  compactFile(fileURLToPath(new URL(`../dist/${asset}.js`, import.meta.url)));
}
writeFileSync(new URL("../dist/capabilities-client.js", import.meta.url), compactClientScript(capabilitiesClientSource()));

const source = workbenchClientSource();
if (!source.startsWith(UI_REQUEST_CLIENT_SCRIPT)) throw new Error("Workbench request bootstrap must be first");
const home = compactClientScript(homeResult.outputFiles[0].text);
const body = compactClientScript(source.slice(UI_REQUEST_CLIENT_SCRIPT.length));
writeFileSync(
  new URL("../dist/workbench-client.js", import.meta.url),
  UI_REQUEST_CLIENT_SCRIPT + home + body + compactClientScript(ACCOUNT_CLIENT_SCRIPT),
);

const subtask = subtaskResult.outputFiles[0].text;
writeFileSync(
  new URL("../dist/assistant-subtasks-bundle.js", import.meta.url),
  compactClientScript(`${subtask.trim()}({
    mountPluginClient: (${UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT})()
  });`),
);
