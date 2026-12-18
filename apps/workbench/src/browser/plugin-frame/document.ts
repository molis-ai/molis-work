import { escapeHtml as escape } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FramePageSource } from "../../plugin-frame.js";
import type { FramePack } from "./types.js";
import { appearanceRef, type AppearanceProjection } from "../appearance-view.js";

interface FramePage extends FramePageSource {
  readonly module?: boolean;
  readonly styles: readonly string[];
}

export function framePage(root: HTMLElement): FramePage | undefined {
  const source = root.querySelector(":scope > script[data-plugin-initial]");
  return source ? JSON.parse(source.textContent) : undefined;
}

interface PlatformContent {
  readonly markup: string;
  readonly styles: readonly string[];
}

function platformContent(root: HTMLElement): PlatformContent {
  const source = root.querySelector(":scope > script[data-platform-content]");
  if (!source) throw new Error("Missing frame content");
  return JSON.parse(source.textContent);
}

/**
 * The frame's CSP: it permits the registered bundle (or the code package's own module, at its exact path), its declared static dependencies
 * and the shared composer on demand, so a frame cannot load another plugin's page code. No child network. The one nested frame it may hold
 * is a `blob:` document the page made itself (a PDF it was handed, shown in place); that document keeps this frame's sandbox and policy, so
 * it runs no script of its own (C-10).
 */
export function framePolicy(origin: string, pack: Pick<FramePack, "bundle" | "assets" | "static">, module?: string): string {
  const script = origin + "/assets/molis-work-plugin-frame.js";
  // A code package's page is its own module at its exact address, in place of a registered bundle; nothing wider is let in.
  // A source expression has no query: the module's exact path (matched with any query) is let in.
  const page = pack.static ? null : module ? new URL(module).origin + new URL(module).pathname : origin + "/assets/molis-work-plugins/" + encodeURIComponent(pack.bundle) + ".js";
  const sources = pack.static ? [script] : [script, origin + "/assets/molis-work-composer.js", origin + "/desktop/pty-client.js", ...(page ? [page] : []), ...pack.assets.map(path => new URL(path, origin).href)];
  return "default-src 'none'; script-src " + sources.join(" ") + "; style-src 'unsafe-inline' " + origin + "/assets/; font-src " + origin
    + "/assets/; img-src data: blob: " + origin + "/assets/; connect-src 'none'; frame-src blob:; object-src 'none'; base-uri 'none'; form-action 'none'";
}

export function frameDocument(root: HTMLElement, pack: FramePack, challenge: string, appearance?: AppearanceProjection, module?: string, page?: FramePage): string {
  const origin = location.origin;
  const script = origin + "/assets/molis-work-plugin-frame.js", policy = framePolicy(origin, pack, module);
  const helpJson = root.querySelector(":scope > script[data-plugin-help]")?.textContent?.trim();
  const helpTag = helpJson ? `<script type="application/json" data-mw-help-declaration>${helpJson.replaceAll("<", "\\u003c")}</script>` : "";
  const settingsSlot = root.dataset.pluginSlot === "workbench.settings";
  const { styles, markup } = page ? {
    styles: page.styles,
    markup: `<section data-ui-client-root data-work-surface="${escape(pack.id)}"${settingsSlot ? "" : ' class="desktop-work-surface plugin-stage-shell"'}></section>`,
  } : platformContent(root);
  const headLinks = styles.map(name => `<link rel="stylesheet" href="${origin}/assets/molis-work-plugins/${encodeURIComponent(name)}.css">`).join("");
  const dataset = document.documentElement.dataset;
  const device = [["theme", dataset.theme], ["resolved-theme", dataset.resolvedTheme], ["density", dataset.density],
    ["terminal-theme", dataset.terminalTheme], ["resolved-terminal-theme", dataset.resolvedTerminalTheme], ["window-active", dataset.windowActive]];
  const snapshot = appearance?.snapshot;
  const appearanceAttrs = snapshot ? [["ui-skin", appearanceRef(snapshot.skin)], ["ui-font", appearanceRef(snapshot.font.scheme)],
    ["ui-mono", appearanceRef(snapshot.font.mono)]] : [];
  const attributes = [...device, ...appearanceAttrs].map(([name, value]) => value ? ` data-${name}="${escape(value)}"` : "").join("")
    + (document.documentElement.hasAttribute("data-craft-still") ? " data-craft-still" : "");
  const sheet = appearance?.stylesheet ? `<link rel="stylesheet" data-ui-appearance-sheet href="${escape(new URL(appearance.stylesheet, origin).href)}">` : "";
  const featureLinks = (pack.styleFeatures ?? [])
    .map(feature => `<link rel="stylesheet" href="${escape(origin + "/assets/molis-work-plugins/feature-" + encodeURIComponent(feature) + ".css")}">`)
    .join("");
  // Until a restored page receives its visibility message, leave the workbench loading ring visible through the frame.
  const baseCss = settingsSlot
    ? "html{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color:var(--ink)}body{margin:0;width:100%;height:100%;box-sizing:border-box;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:36px clamp(24px,4vw,56px) 48px;background:transparent;color:var(--ink);container:plugin-stage / inline-size}body>:is([data-work-surface],[data-ui-client-root]){position:relative;width:100%;max-width:760px;height:auto;min-width:0;margin-inline:0}body[hidden],body>:is([data-work-surface],[data-ui-client-root])[hidden]{display:none}"
    : "html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--surface);color:var(--ink)}html:has(>body[hidden]),body[hidden]{background:transparent}body{container:plugin-stage / inline-size}body>:is([data-work-surface],[data-ui-client-root]){position:relative;width:100%;height:100%;min-width:0}body[hidden],body>:is([data-work-surface],[data-ui-client-root])[hidden]{display:none}";
  return '<!doctype html><html lang="' + escape(document.documentElement.lang) + '"' + attributes + '><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
    + escape(policy) + '"><meta name="molis-work-frame-parent" content="' + escape(origin) + '"><meta name="molis-work-frame-mount" content="' + escape(challenge)
    + '"><link rel="stylesheet" href="' + origin + '/assets/molis-work-plugin-base.css">' + sheet + '<style>' + baseCss + '</style>' + featureLinks + headLinks + '</head><body class="' + (settingsSlot ? 'settings-page project-preferences-page' : 'immersive-workbench') + '">'
    + (document.querySelector("svg.icon-sprite")?.outerHTML ?? "") + markup + helpTag + '<script src="' + script + '"></script></body></html>';
}
