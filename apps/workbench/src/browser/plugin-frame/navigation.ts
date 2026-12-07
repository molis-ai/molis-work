import type { FrameConfig, FrameDown, FrameScope, FrameUp } from "./types.js";

export function isMacPlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  if (typeof nav.userAgentData?.platform === "string" && nav.userAgentData.platform.length > 0) return nav.userAgentData.platform === "macOS";
  return /Mac|iPhone|iPad|iPod/.test(nav.platform || "");
}

const KEY_DESCRIPTOR: Record<string, { key: string; code: string }> = {
  Backslash: { key: "\\", code: "Backslash" },
  BracketLeft: { key: "[", code: "BracketLeft" },
  BracketRight: { key: "]", code: "BracketRight" },
  Period: { key: ".", code: "Period" },
  Comma: { key: ",", code: "Comma" },
  Enter: { key: "Enter", code: "Enter" },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft" },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight" },
};

/** Synthesizes a platform-aware KeyboardEvent matching a normalized plugin-frame shortcut chord. */
export function shortcutKeyboardEventInit(chord: string, mac = isMacPlatform()): KeyboardEventInit {
  const parts = chord.split("+");
  const token = parts.at(-1)!;
  const hasMod = parts.includes("Mod");
  const descriptor = KEY_DESCRIPTOR[token] ?? (/^Digit\d$/.test(token) ? { key: token.slice(5), code: token }
    : { key: token, code: token.length === 1 ? "Key" + token : token });
  return {
    key: descriptor.key,
    code: descriptor.code,
    metaKey: hasMod && mac,
    ctrlKey: hasMod && !mac,
    shiftKey: parts.includes("Shift"),
    altKey: parts.includes("Alt"),
    bubbles: true,
    cancelable: true,
  };
}

/**
 * Normalizes a child-frame keydown into a portable chord name.
 * macOS strictly binds `Mod` to `metaKey` (never hijacking readline `ctrlKey` chords like `^K`/`^F`/`^B`).
 * Non-macOS binds `Mod` to `ctrlKey` and also accepts mutually exclusive `metaKey` chords dispatched by host shortcuts or cross-platform tests.
 */
export function normalizeChildShortcut(key: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, mac = isMacPlatform()): string {
  if (mac && key.ctrlKey) return "";
  if (key.ctrlKey && key.metaKey) return "";
  const mod = mac ? key.metaKey : (key.ctrlKey || key.metaKey);
  let named: string;
  if (key.key === "\\") named = "Backslash";
  else if (key.code === "Backslash") named = "";
  else if (key.key === "[") named = "BracketLeft";
  else if (key.key === "]") named = "BracketRight";
  else if (key.key === ".") named = "Period";
  else if (key.key === "Enter" || key.code === "Enter") named = "Enter";
  else if (key.key === "ArrowLeft" || key.key === "ArrowRight") named = key.key;
  else named = key.code.replace(/^Key/, "");
  if (!named) return "";
  return (mod ? "Mod+" : "") + (key.shiftKey ? "Shift+" : "") + (key.altKey ? "Alt+" : "") + named;
}

/** The trusted shell chooses which search, workspace navigation, work line, and declared tool chords can cross this boundary. */
export function pageNavigation(scope: FrameScope, port: MessagePort, side: boolean, frame?: HTMLIFrameElement, isReady: () => boolean = () => true) {
  let owner = document;
  if (parent !== window) {
    try { owner = parent.document; } catch { /* A foreign parent supplies no shell shortcuts. */ }
  }
  const shortcuts = [...owner.querySelectorAll<HTMLElement>("[data-side-keys]")].map(node => node.dataset.sideKeys!).filter(Boolean);
  if (owner.querySelector("[data-global-search-dialog]")) shortcuts.push("Mod+K", "Mod+F");
  // ⌘\ / Ctrl+\ collapses or opens the shell's right side wherever the keyboard is.
  if (owner.querySelector("[data-side-tabs]")) shortcuts.push("Mod+Backslash");
  // Workspace navigation shortcuts forwarded from inside Layer 2 plugin frames (102-1):
  // Advertise only when THIS document owns a tab workspace (top workbench or embedded side pane),
  // so standalone side-view frames do not intercept and silently drop them.
  const WORKSPACE_SHORTCUTS = ["Mod+BracketLeft", "Mod+BracketRight", "Alt+ArrowLeft", "Alt+ArrowRight", "Mod+Shift+T", "Mod+Shift+Enter"];
  const ownsWorkspace = Boolean(document.querySelector("[data-tab-workspace], .workspace-history"));
  // BLIND-23: ⌥[ goes back to the work item before (the mainline switcher's), ⌥L puts the focus on the work bar's card, ⌘W closes the
  // current tab, ⌘1…⌘9 show a tab of the strip and ⌘, opens settings. Like the workspace chords, each is offered only by the document
  // that draws what hears it (an embedded pane page draws no strip, work bar or settings entry), and is answered there.
  const embedded = document.body.hasAttribute("data-pane-embedded");
  const local = [
    ...(ownsWorkspace ? WORKSPACE_SHORTCUTS : []),
    ...(ownsWorkspace && !embedded ? ["Mod+W", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => "Mod+Digit" + n)] : []),
    ...(document.querySelector("[data-corner-mainline]") ? ["Alt+BracketLeft"] : []),
    ...(document.querySelector("[data-work-bar]") && !embedded ? ["Alt+L"] : []),
    ...(document.querySelector('[data-directory-open="settings"]') && !embedded ? ["Mod+Comma"] : []),
  ];
  shortcuts.push(...local);
  // The channel keeps focus after the visibility message, including a previously hidden side view.
  // Hand DOM and WindowProxy focus into the opaque child iframe only after it reports ready so an
  // uncommitted OOPIF swap never drops focus while Chromium 158+ still allows its internal .focus() call.
  // This document may have lost the focus while its side frame is still the shell's focus target: the plugin frame below was
  // mounted again, or the window was not focused when it got ready. The handoff follows the target, so a frame mounted again
  // gets the focus back, and a focus the person moved anywhere else is never taken back. An unreachable shell is no target.
  const targeted = () => {
    if (document.hasFocus()) return true;
    try { return frameElement !== null && parent.document.activeElement === frameElement; } catch { return false; }
  };
  // Within this document the focus may sit on a control of its own, such as the workbench's paste field over the page (C-04 D-19): its
  // window gets the focus when the person clicks there, and that click is where they are typing. Only the frame itself, or nothing,
  // is a focus the frame may take.
  const elsewhere = () => {
    const here = document.activeElement;
    return here !== null && here !== document.body && here !== frame;
  };
  const focus = () => {
    if (!side || !scope.visible || !isReady() || !targeted() || elsewhere()) return;
    if (frame && frame.isConnected) {
      if (document.activeElement !== frame) frame.focus({ preventScroll: true });
      try { frame.contentWindow?.focus(); } catch { /* Ignore cross-origin focus handoff refusal. */ }
    }
    port.postMessage({ type: "focus" } satisfies FrameDown);
  };
  // The shell focuses its side frame from script, and this window's focus event and the shell's focusin both run inside that call,
  // before the browser hears that the side frame holds the focus. A handoff made there reaches a plugin frame in another process
  // first, and the browser then puts the focus back on this frame. So the handoff runs in the next task, after that call, and checks
  // everything again then. When the shell's focus has not reached the side frame yet, it first waits for that focusin. Whatever it
  // waits for is dropped when it hands over, on the next focus, or when hidden; it never waits on time.
  let pending: (() => void) | null = null;
  const settle = () => {
    const stop = pending;
    pending = null;
    stop?.();
  };
  scope.own(settle);
  const handOver = () => {
    const timer = setTimeout(() => {
      pending = null;
      focus();
    });
    pending = () => clearTimeout(timer);
  };
  scope.listen(window, "focus", () => {
    settle();
    if (!side || !scope.visible) return;
    let shell: Document | null = null;
    try { if (frameElement !== null) shell = parent.document; } catch { /* An unreachable shell is no target. */ }
    if (!shell || shell.activeElement === frameElement) return handOver();
    const landed = (event: Event) => {
      if (event.target !== frameElement) return;
      settle();
      handOver();
    };
    shell.addEventListener("focusin", landed, true);
    const hidden = scope.whenVisible(() => settle);
    pending = () => {
      shell.removeEventListener("focusin", landed, true);
      hidden();
    };
  });
  return { shortcuts, focus, receive(message: Extract<FrameUp, { type: "shortcut" | "close-side" }>) {
    if (!scope.visible) return;
    if (message.type === "close-side") {
      if (side && parent !== window) parent.postMessage({ type: "molis:side-close" }, location.origin);
    } else if (shortcuts.includes(message.keys)) {
      if (parent !== window && !local.includes(message.keys)) parent.postMessage({ type: "molis:side-key", keys: message.keys }, location.origin);
      else {
        // Dispatch on `document` with `bubbles: true` so both `document` listeners (tab-workspace, plugin-tab-groups,
        // context-bar, mainline switcher, work bar) and `window` listeners (global-search, side-panel) receive the forwarded shortcut.
        document.dispatchEvent(new KeyboardEvent("keydown", shortcutKeyboardEventInit(message.keys)));
      }
    }
  } };
}

export function childNavigation(port: MessagePort, scope: FrameScope, config: FrameConfig, itemTab: () => FrameConfig["itemTab"]): void {
  const openBehind = (raw: Event) => {
    const event = raw as MouseEvent;
    const behind = event.type === "click" ? event.metaKey || event.ctrlKey : event.button === 1;
    const ordinary = event.type === "click" && event.isTrusted && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (!behind && !ordinary) return;
    const target = event.target instanceof Element ? event.target : null, rowSpec = config.recordRow ?? config.searchRow;
    if (!target || !rowSpec || target.closest("a[href]")) return;
    let row: HTMLElement | null = null;
    try { row = target.closest<HTMLElement>(rowSpec.selector); } catch { return; }
    const id = row?.dataset[rowSpec.idDataset];
    if (!row || !id) return;
    if (ordinary) {
      const current = itemTab();
      if (!current || current.itemId === id) return;
      const control = target.closest('button,a[href],input,select,textarea,summary,[contenteditable="true"],[role="button"]');
      if (control && control !== row && row.contains(control)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      port.postMessage({ type: "ui", name: "openItem", itemTabId: current.tabId,
        args: [config.surface, id, row.getAttribute("data-frame-asset-title") || row.querySelector("strong")?.textContent?.trim() || id] } satisfies FrameUp);
      return;
    }
    if (event.type === "click" && row.closest('[aria-multiselectable="true"]')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    port.postMessage({ type: "open-behind", itemId: id, title: row.getAttribute("data-frame-asset-title") || row.querySelector("strong")?.textContent?.trim() || id } satisfies FrameUp);
  };
  for (const name of ["click", "auxclick"]) {
    window.addEventListener(name, openBehind, true);
    scope.own(() => window.removeEventListener(name, openBehind, true));
  }
  // Only a key the person pressed is handed up: one a script made (`isTrusted` false) stays in the frame. This holds back synthetic
  // events in the frame; a plugin that posts on the port itself is not stopped here, only by what the shell checks on receipt.
  scope.listen(window, "keydown", event => {
    const key = event as KeyboardEvent;
    if (!key.isTrusted || key.repeat || key.isComposing || key.defaultPrevented) return;
    if (document.querySelector("dialog[open],:popover-open")) return;
    const mac = isMacPlatform();
    const chord = normalizeChildShortcut(key, mac);
    const target = key.target instanceof Element ? key.target : null;
    const inTerminal = Boolean(target?.closest(".xterm"));
    const inEditable = inTerminal
      || Boolean(target instanceof HTMLElement && target.isContentEditable)
      || Boolean(target?.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'));
    if (inTerminal && ["Mod+K", "Mod+F", "Mod+BracketLeft", "Mod+BracketRight", "Mod+Shift+T", "Mod+Shift+Enter", "Alt+ArrowLeft", "Alt+ArrowRight", "Alt+BracketLeft", "Alt+L", "Mod+W", "Mod+Comma"].includes(chord)) return;
    // A terminal keeps Ctrl+W (it deletes a word there) and the digit chords too, as it does in the shell.
    if (inTerminal && /^Mod\+Digit[1-9]$/.test(chord)) return;
    // ⌥[ types a character in a field, which keeps it as the shell's own fields do; ⌥L is the shell's everywhere but a terminal.
    if (inEditable && ["Mod+Shift+T", "Mod+Shift+Enter", "Alt+ArrowLeft", "Alt+ArrowRight", "Alt+BracketLeft"].includes(chord)) return;
    if (!mac && (chord === "Mod+BracketLeft" || chord === "Mod+BracketRight")) return;
    if (mac && (chord === "Alt+ArrowLeft" || chord === "Alt+ArrowRight")) return;
    if (chord && config.shortcuts.includes(chord)) { key.preventDefault(); port.postMessage({ type: "shortcut", keys: chord } satisfies FrameUp); }
    else if (config.side && key.key === "Escape") {
      key.preventDefault(); port.postMessage({ type: "close-side" } satisfies FrameUp);
    }
  });
}
