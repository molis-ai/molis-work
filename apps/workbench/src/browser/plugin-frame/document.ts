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

export function frameDocumentMarkup(root: HTMLElement): string | null {
  const html: unknown = JSON.parse(root.querySelector(":scope > script[data-plugin-document]")?.textContent ?? "null");
  return typeof html === "string" ? html : null;
}

/** Match the actual surface and producer already bound to this root in either representation of the same shell. */
export function renderedFrameText(page: ParentNode, root: HTMLElement): string | null {
  const selectors = root.dataset.pluginContribution ? "[data-plugin-contribution]" : "[data-work-surface]";
  const keys = root.dataset.pluginContribution
    ? ["pluginOwner", "pluginContribution", "pluginSurface", "pluginSlot", "pluginProducer"] as const
    : ["workSurface"] as const;
  const matches = [...page.querySelectorAll<HTMLElement>(selectors)].filter(candidate =>
    !candidate.hasAttribute("data-pane-clone")
    && keys.every(key => candidate.dataset[key] === root.dataset[key]) && candidate.querySelector(":scope > script[data-plugin-document]"));
  if (matches.length !== 1) return null;
  return frameDocumentMarkup(matches[0]!);
}

const LEADING_LINK_PREFIX = /^\s*<link(?=\s|>|\/)/i;

/** Quote-aware leading `<link ...>` attribute parser so `>` or `rel=` inside another attribute value never misparses. */
function parseLeadingLinkTag(content: string, start: number): { full: string; attrs: Map<string, string>; end: number } | null {
  const slice = content.slice(start);
  const prefix = LEADING_LINK_PREFIX.exec(slice);
  if (!prefix) return null;
  let i = start + slice.indexOf("<") + 5;
  const attrs = new Map<string, string>();
  while (i < content.length) {
    while (i < content.length && /\s/.test(content[i]!)) i += 1;
    if (i >= content.length) return null;
    if (content[i] === ">") return { full: content.slice(start, i + 1), attrs, end: i + 1 };
    if (content[i] === "/" && content[i + 1] === ">") return { full: content.slice(start, i + 2), attrs, end: i + 2 };
    if (content[i] === "/") {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < content.length && !/[\s=/>]/.test(content[i]!)) i += 1;
    const name = content.slice(nameStart, i).toLowerCase();
    while (i < content.length && /\s/.test(content[i]!)) i += 1;
    let value = "";
    if (content[i] === "=") {
      i += 1;
      while (i < content.length && /\s/.test(content[i]!)) i += 1;
      const q = content[i];
      if (q === "\"" || q === "'") {
        i += 1;
        const valStart = i;
        while (i < content.length && content[i] !== q) i += 1;
        if (i >= content.length) return null;
        value = content.slice(valStart, i);
        i += 1;
      } else {
        const valStart = i;
        while (i < content.length && !/[\s>]/.test(content[i]!)) i += 1;
        value = content.slice(valStart, i);
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, value);
  }
  return null;
}

/**
 * Hoist contiguous leading same-origin `/assets/` plugin stylesheet `<link>` tags into `<head>` (102-1).
 * Only inspects leading `<link>` tags (as prepended by `renderPluginFrameSurface`), never body text or embedded JSON,
 * parses real HTML attributes (ignoring `data-rel`/`data-href` or values quoted inside other attributes), and rejects credentials.
 */
export function extractHeadStyleLinks(content: string, origin: string): { headLinks: string; bodyContent: string } {
  const headLinks: string[] = [];
  let cursor = 0;
  let keptLeading = "";
  while (cursor < content.length) {
    const found = parseLeadingLinkTag(content, cursor);
    if (!found) break;
    const { full, attrs, end } = found;
    cursor = end;
    const rel = attrs.get("rel")?.trim().toLowerCase();
    const rawHref = attrs.get("href")?.trim();
    if (rel !== "stylesheet" || !rawHref) {
      keptLeading += full;
      continue;
    }
    let resolved: URL;
    try {
      resolved = new URL(rawHref, origin);
    } catch {
      keptLeading += full;
      continue;
    }
    if (resolved.origin !== origin || resolved.username || resolved.password || !resolved.pathname.startsWith("/assets/")) {
      keptLeading += full;
      continue;
    }
    headLinks.push(`<link rel="stylesheet" href="${escape(resolved.href)}">`);
  }
  return { headLinks: headLinks.join(""), bodyContent: keptLeading + content.slice(cursor) };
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
  const content = page ? undefined : frameDocumentMarkup(root);
  if (content === null) throw new Error("Missing plugin document");
  const helpJson = root.querySelector(":scope > script[data-plugin-help]")?.textContent?.trim();
  const helpTag = helpJson ? `<script type="application/json" data-mw-help-declaration>${helpJson.replaceAll("<", "\\u003c")}</script>` : "";
  const settingsSlot = root.dataset.pluginSlot === "workbench.settings";
  const { headLinks, bodyContent } = content !== undefined ? extractHeadStyleLinks(content, origin) : {
    headLinks: page!.styles.map(name => `<link rel="stylesheet" href="${origin}/assets/molis-work-plugins/${encodeURIComponent(name)}.css">`).join(""),
    bodyContent: `<section data-ui-client-root data-work-surface="${escape(pack.id)}"${settingsSlot ? "" : ' class="desktop-work-surface plugin-stage-shell"'}></section>`,
  };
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
    + (document.querySelector("svg.icon-sprite")?.outerHTML ?? "") + bodyContent + helpTag + '<script src="' + script + '"></script></body></html>';
}
