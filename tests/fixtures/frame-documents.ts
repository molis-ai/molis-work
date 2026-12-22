import assert from "node:assert/strict";
import { browserModule } from "./workbench-browser-module.js";

/** Only the shell's own tools and settings may contribute markup. */
export function platformDocuments(html: string): string[] {
  return [...html.matchAll(/<script type="application\/json" data-platform-content>(.*?)<\/script>/gs)].map(match => {
    const content = JSON.parse(match[1]!);
    assert.equal(typeof content.markup, "string");
    return content.markup;
  });
}

const frame = browserModule("plugin-frame/frame-io", {
  location: { origin: "http://127.0.0.1:4173" }, URL,
  document: { documentElement: { lang: "zh", dataset: { theme: "light" }, hasAttribute: () => false }, querySelector: () => null },
});

/** Pass the actual carrier through the same page reader and srcdoc assembly as the browser. */
export function frameDocumentFor(surface: string, bundle: string, styleFeatures: readonly string[] = [], style?: string): string {
  const scripts = new Map([...surface.matchAll(/<script type="application\/json" (data-[a-z-]+)>(.*?)<\/script>/gs)]
    .map(match => [`:scope > script[${match[1]}]`, { textContent: match[2] }]));
  const root = {
    dataset: { pluginSlot: /data-plugin-slot="([^"]+)"/.exec(surface)?.[1] ?? "workbench.main" },
    querySelector: (selector: string) => scripts.get(selector),
  };
  return frame.frameDocument(root, { id: bundle, bundle, styleFeatures }, "challenge", undefined, undefined, frame.framePage(root), style);
}
