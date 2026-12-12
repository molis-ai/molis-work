import assert from "node:assert/strict";
import test from "node:test";
import { createLocalHostWorkbenchRenderer } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { renderToast } from "@molis-ai/molis-work-plugin-sdk/ui";

// DESIGN「Toasts」: one toast, `.mw-toast`, drawn by the design system. The Workbench's toast, a plugin's toast at the foot
// of its stage and a completion card are all it; a host says only where it sits.

test("every toast on a product page is the one toast", () => {
  const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
  const css = renderer.renderMolisWorkWorkbenchStylesheet();
  assert.match(css, /\.mw-toast \{[^}]*background: var\(--tip-bg, var\(--action\)\)/);
  assert.match(css, /@keyframes mw-toast-in \{ from \{ opacity: 0; transform: translateY\(12px\) scale\(\.97\); \} \}/);
  assert.doesNotMatch(css, /\.toast \{[^}]*translate\(-50%/, "the Workbench's toast is centred by inset, so its arrival cannot fight its placement");
});

test("renderToast marks success and failure and carries an action", () => {
  assert.match(renderToast({ message: "已保存", tone: "success" }), /class="mw-toast" data-slot="toast" role="status" data-mw-state="done"/);
  assert.match(renderToast({ message: "没有存上", tone: "danger" }), /class="mw-toast is-error"[^>]*data-mw-state="failed"/);
  assert.match(renderToast({ message: "已删除", action: { label: "撤销" } }), /<span>已删除<\/span><button type="button" class="mw-toast__action">撤销<\/button>/);
  assert.doesNotMatch(renderToast({ message: "已删除" }), /data-mw-state/);
});
