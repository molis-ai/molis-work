import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import xtermCss from "@xterm/xterm/css/xterm.css";
import type { UiPageTerminal, UiTerminalView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PageTerminalOptions } from "./terminal/index.js";
import { terminalPalette } from "./terminal-palette.js";

/** Both terminal mounts use the same code role as the rest of the rendered document. */
export function terminalTypography(element: HTMLElement): { fontFamily: string; fontSize: number; lineHeight: number } {
  const style = getComputedStyle(element);
  return {
    fontFamily: style.getPropertyValue("--font-mono").trim() || "monospace",
    fontSize: Number.parseFloat(style.getPropertyValue("--type-code-size")) || 13,
    lineHeight: Number.parseFloat(style.getPropertyValue("--type-code-line-height")) || 1.3,
  };
}

/** Shared terminal presentation. Process creation and panel ownership stay on the server. */
export async function mountTerminalView(element: HTMLElement, options: PageTerminalOptions,
  connection: Pick<UiPageTerminal, "send" | "listen">): Promise<UiTerminalView> {
  if (!document.querySelector("[data-terminal-style]")) {
    const style = document.createElement("style"); style.dataset.terminalStyle = "";
    style.textContent = String(xtermCss); document.head.append(style);
  }
  const wrapper = document.createElement("div"); wrapper.className = "tui-xterm is-ready";
  if (!options.plain) wrapper.dataset.terminalSurface = "";
  wrapper.style.cssText = "width:100%;height:100%;min-height:0"; element.append(wrapper);
  const root = document.documentElement;
  const palette = () => terminalPalette(getComputedStyle(wrapper), root.dataset, options.plain === true);
  const term = new Terminal({ convertEol: false, ...terminalTypography(wrapper), scrollback: 8000, macOptionIsMeta: true,
    cursorBlink: true, minimumContrastRatio: options.plain ? 1 : 4.5, allowTransparency: options.plain === true, theme: palette() });
  const fitAddon = new FitAddon(); term.loadAddon(fitAddon); term.open(wrapper);
  let disposed = false, attached = false;
  const failed = (error: unknown) => {
    if (!disposed) {
      const fallback = (globalThis as { t?: { text(key: string): string } }).t?.text("common.error.unavailable") ?? "";
      const message = (globalThis as { molisWorkRequest?: { text?: (err: unknown, fb?: string) => string } }).molisWorkRequest?.text?.(error, fallback) ?? fallback;
      options.onEvent?.({ type: "error", panelId: options.panelId, message });
    }
  };
  const input = term.onData(data => { void connection.send({ type: "write", panelId: options.panelId, data }).catch(failed); });
  const unlisten = connection.listen(event => {
    if (disposed || "panelId" in event && event.panelId !== options.panelId) return;
    if (event.type === "data") term.write(event.data);
    else if (event.type === "spawned") { term.reset(); if (event.replay) term.write(event.replay); }
    options.onEvent?.(event);
  });
  const fit = () => {
    if (disposed || !element.clientWidth || !element.clientHeight) return;
    fitAddon.fit();
    if (attached) void connection.send({ type: "resize", panelId: options.panelId, cols: term.cols, rows: term.rows }).catch(failed);
  };
  const observer = new ResizeObserver(fit); observer.observe(element);
  const theme = () => { term.options.theme = palette(); };
  const appearance = () => { theme(); Object.assign(term.options, terminalTypography(wrapper)); fit(); };
  // Switching between auto and a pinned mode need not change the resolved
  // terminal theme. A plain terminal tracks the page even when a pin is set.
  const modes = new MutationObserver(theme);
  modes.observe(root, { attributes: true, attributeFilter: [options.plain ? "data-resolved-theme" : "data-terminal-theme"] });
  window.addEventListener("molis-work:terminal-theme-change", theme);
  window.addEventListener("molis-work:ui-environment-changed", appearance);
  const dispose = () => {
    if (disposed) return; disposed = true; attached = false;
    observer.disconnect(); modes.disconnect(); input.dispose(); unlisten();
    window.removeEventListener("molis-work:terminal-theme-change", theme);
    window.removeEventListener("molis-work:ui-environment-changed", appearance);
    term.dispose(); wrapper.remove();
  };
  try {
    if (element.clientWidth && element.clientHeight) fitAddon.fit();
    await connection.send({ type: "attach", panelId: options.panelId, cols: term.cols, rows: term.rows });
    attached = true;
  } catch (error) { dispose(); throw error; }
  return { focus: () => term.focus(), fit, dispose };
}
