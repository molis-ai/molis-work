import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import xtermCss from "@xterm/xterm/css/xterm.css";
import type { UiPageTerminal, UiTerminalView } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PageTerminalOptions } from "./terminal/index.js";

const LIGHT = {
  background: "#ffffff",
  foreground: "#222326",
  cursor: "#222326",
  cursorAccent: "#ffffff",
  selectionBackground: "#eef0fb",
  selectionInactiveBackground: "#eceef0",
  black: "#222326",
  red: "#b03d45",
  green: "#2d7a5a",
  yellow: "#8a6d12",
  blue: "#5e6ad2",
  magenta: "#7f5eb0",
  cyan: "#3d6f78",
  white: "#d0d6e0",
  brightBlack: "#6b6f76",
  brightRed: "#eb5757",
  brightGreen: "#4cb782",
  brightYellow: "#e2b203",
  brightBlue: "#8b93f1",
  brightMagenta: "#a78bda",
  brightCyan: "#4db7c9",
  brightWhite: "#f3f4f5",
};
const DARK = {
  background: "#0f1011",
  foreground: "#f7f8f8",
  cursor: "#f7f8f8",
  cursorAccent: "#0f1011",
  selectionBackground: "#262848",
  selectionInactiveBackground: "#23252a",
  black: "#0f1011",
  red: "#ee858c",
  green: "#6bc49a",
  yellow: "#e0c56a",
  blue: "#8b93f1",
  magenta: "#c0a0ea",
  cyan: "#86c0c7",
  white: "#d0d1d3",
  brightBlack: "#8a8f98",
  brightRed: "#eb5757",
  brightGreen: "#4cb782",
  brightYellow: "#e2b203",
  brightBlue: "#a8aef5",
  brightMagenta: "#a78bda",
  brightCyan: "#4db7c9",
  brightWhite: "#f7f8f8",
};
export const terminalPalette = () => document.documentElement.dataset.resolvedTerminalTheme === "light" ? LIGHT : DARK;

/** The page's own ink on no ground of its own, following the page's theme (`PageTerminalOptions.plain`). */
function plainPalette(element: HTMLElement) {
  const ink = getComputedStyle(element).color, paper = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() || "#ffffff";
  return { ...(document.documentElement.dataset.resolvedTheme === "dark" ? DARK : LIGHT), background: "rgba(0, 0, 0, 0)", foreground: ink, cursor: ink, cursorAccent: paper,
    scrollbarSliderBackground: "rgba(128, 128, 128, .22)", scrollbarSliderHoverBackground: "rgba(128, 128, 128, .36)", scrollbarSliderActiveBackground: "rgba(128, 128, 128, .5)" };
}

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
  wrapper.style.cssText = "width:100%;height:100%;min-height:0"; element.append(wrapper);
  const palette = () => options.plain ? plainPalette(wrapper) : terminalPalette();
  const term = new Terminal({ convertEol: false, ...terminalTypography(wrapper), scrollback: 8000, macOptionIsMeta: true,
    cursorBlink: true, allowTransparency: options.plain === true, theme: palette() });
  const fitAddon = new FitAddon(); term.loadAddon(fitAddon); term.open(wrapper);
  let disposed = false, attached = false;
  const failed = (error: unknown) => {
    if (!disposed) options.onEvent?.({ type: "error", panelId: options.panelId, message: error instanceof Error ? error.message : String(error) });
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
  window.addEventListener("molis-work:terminal-theme-change", theme);
  window.addEventListener("molis-work:ui-environment-changed", appearance);
  const dispose = () => {
    if (disposed) return; disposed = true; attached = false;
    observer.disconnect(); input.dispose(); unlisten();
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
