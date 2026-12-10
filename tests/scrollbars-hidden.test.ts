import assert from "node:assert/strict";
import test from "node:test";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { createLocalHostWorkbenchRenderer } from "@molis-ai/molis-work-app-local-host";
import { HIDDEN_SCROLLBAR_STYLES } from "@molis-ai/molis-work-design-system";

// The product draws no scrollbar anywhere (user, 2026-10-21): one design-system rule hides them on every page and
// every region keeps scrolling. Under forced colours the system's bars come back, since the edge fade is off there.

test("the rule hides bars outside forced colours only", () => {
  assert.match(HIDDEN_SCROLLBAR_STYLES, /^@media not \(forced-colors:active\)\{/);
  assert.match(HIDDEN_SCROLLBAR_STYLES, /\*\{scrollbar-width:none\}/);
  assert.match(HIDDEN_SCROLLBAR_STYLES, /\*::-webkit-scrollbar\{display:none/);
});

test("every product document carries the rule", () => {
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const documents: Record<string, string> = {
    "workbench.css": renderer.renderMolisWorkWorkbenchStylesheet(),
    "arrival.css": renderer.renderMolisWorkArrivalStylesheet(),
    "settings.css": renderer.renderMolisWorkSettingsStylesheet(),
  };
  for (const [name, css] of Object.entries(documents)) assert.ok(css.includes(HIDDEN_SCROLLBAR_STYLES), `${name} hides scrollbars`);
});
