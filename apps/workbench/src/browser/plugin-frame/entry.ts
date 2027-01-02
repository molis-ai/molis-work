import { mount } from "../contextual/pane.js";
import { sharedSurfaces } from "../contextual/api.js";
import type { MakeToolbar } from "../contextual/view.js";
import type { ShellUi } from "../shell/ports.js";
import { mountFrame } from "./parent.js";
import { startChild } from "./child.js";
import { frameAssets } from "./frame-assets.js";
import type { FrameConfig } from "./types.js";

interface FrameUi {
  toolbar: MakeToolbar;
  interaction: ReturnType<typeof globalThis.molisFrameUi>["interaction"];
  receipts: ShellUi["receipts"];
  lifecycle(): ShellUi["mountPluginClient"];
  installControls(): void;
}

export function startFrame(ui: FrameUi) {
  // CSP-safe delegated progress & <output> sync for SDK renderSlider() inside plugin frames (no inline oninput).
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "range" || target.dataset.slot !== "slider") return;
    const min = Number(target.min || 0), max = Number(target.max || 100), span = max - min;
    target.style.setProperty("--slider-progress", `${span === 0 ? 0 : ((Number(target.value) - min) / span) * 100}%`);
    const output = target.closest(".mw-slider-field")?.querySelector("output");
    if (output) output.value = target.value;
  });
  sharedSurfaces();
  globalThis.molisFrameUi = () => {
    ui.installControls();
    return {
      surfaceFocus: (host) => mount(host, ui.toolbar),
      mountPluginClient: ui.lifecycle(),
      interaction: ui.interaction,
      receipts: ui.receipts(globalThis.t.text),
      toolbar: ui.toolbar,
    };
  };
  globalThis.molisPluginFrames = { mount: mountFrame, assets: frameAssets, child: startChild };
  const parentOrigin = document.querySelector<HTMLMetaElement>('meta[name="molis-work-frame-parent"]')?.content;
  const challenge = document.querySelector<HTMLMetaElement>('meta[name="molis-work-frame-mount"]')?.content;
  if (parent !== window && parentOrigin && challenge) {
    // Only this srcdoc holds the local end. A later document in the same WindowProxy cannot receive the connection.
    const hello = new MessageChannel();
    const connect = (event: MessageEvent<{ type?: string; config: FrameConfig }>) => {
      if (event.data?.type !== "molis:plugin-connect" || event.data.config?.origin !== parentOrigin || event.ports.length !== 1) return;
      hello.port1.close();
      const port = event.ports[0]!;
      void startChild(port, event.data.config).catch((error) => port.postMessage({ type: "failed", message: globalThis.molisWorkRequest?.text(error, globalThis.t?.text("common.error.unavailable")) ?? globalThis.t?.text("common.error.unavailable") ?? "" }));
    };
    hello.port1.addEventListener("message", connect);
    hello.port1.start();
    parent.postMessage({ type: "molis:plugin-mount", challenge }, parentOrigin, [hello.port2]);
  }
}
