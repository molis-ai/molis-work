import type { ITheme } from "@xterm/xterm";

export function terminalPalette(style: Pick<CSSStyleDeclaration, "getPropertyValue" | "color">,
  appearance: DOMStringMap, plain: boolean): ITheme {
  const role = (name: string) => style.getPropertyValue("--" + name).trim();
  const mode = appearance.terminalTheme;
  const pinned = !plain && (mode === "light" || mode === "dark");
  const dark = (pinned ? mode : appearance.resolvedTheme) === "dark";
  const ink = plain ? style.color : role(pinned ? "terminal-ink" : "ink");
  const paper = role(pinned ? "terminal" : "paper");
  const muted = role(pinned ? "terminal-muted" : "muted");
  // xterm adjusts bright fills against the opaque terminal surface. In plain
  // mode its canvas is transparent, so use the page's text-safe hues directly.
  const bright = (hue: string) => role("hue-" + hue + (plain ? "" : "-fill"));
  return {
    background: plain ? "rgba(0, 0, 0, 0)" : paper, foreground: ink, cursor: ink, cursorAccent: paper,
    selectionBackground: role(pinned ? "terminal-selection" : "accent-soft"),
    selectionInactiveBackground: role(pinned ? "terminal-border" : "rail"),
    black: dark ? (plain ? muted : paper) : ink, brightBlack: muted,
    white: dark ? ink : (plain ? muted : paper), brightWhite: dark || plain ? ink : paper,
    red: role("hue-red"), green: role("hue-green"), yellow: role("hue-yellow"),
    blue: role("hue-blue"), magenta: role("hue-purple"), cyan: role("hue-cyan"),
    brightRed: bright("red"), brightGreen: bright("green"), brightYellow: bright("yellow"),
    brightBlue: bright("blue"), brightMagenta: bright("purple"), brightCyan: bright("cyan"),
  };
}
