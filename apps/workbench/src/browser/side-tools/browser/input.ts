import type { BrowserClientMessage, BrowserPageState, BrowserServerMessage } from "@molis-ai/molis-work-contracts/services/browser";

interface InputHost {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  view: HTMLElement;
  cover: HTMLElement;
  keys: HTMLTextAreaElement;
  current(): BrowserPageState | null;
  connected(): boolean;
  sendRaw(message: BrowserClientMessage): void;
  fail(error: unknown, fallback?: string): void;
}

export function bindPageInput({ root, canvas, view, cover, keys, current, connected, sendRaw, fail }: InputHost) {
  let selection = "",
    copyId = 0;
  let awaitingCopy: { resolve(value: string): void; reject(): void } | null = null;
  const invalidateCopy = () => {
    selection = "";
    copyId++;
    awaitingCopy?.reject();
    awaitingCopy = null;
  };
  const readSelection = () => {
    invalidateCopy();
    sendRaw({ type: "copy", request_id: copyId });
  };
  const copied = (message: Extract<BrowserServerMessage, { type: "copied" }>) => {
    if (message.request_id === copyId) {
      selection = message.text || "";
      if (selection) awaitingCopy?.resolve(selection);
      else awaitingCopy?.reject();
      awaitingCopy = null;
    }
  };
  // Pointer and wheel, in the page's CSS pixels.
  const point = (event: MouseEvent) => {
    const state = current();
    const rect = canvas.getBoundingClientRect(),
      w = state?.viewport.width || rect.width,
      h = state?.viewport.height || rect.height;
    return { x: Math.round(((event.clientX - rect.left) * w) / rect.width), y: Math.round(((event.clientY - rect.top) * h) / rect.height) };
  };
  const modifiers = (event: MouseEvent | KeyboardEvent) =>
    (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
  const buttonName = (value: number) => (value === 0 ? "left" : value === 1 ? "middle" : value === 2 ? "right" : "none");
  let moveFrame = 0,
    lastMove: PointerEvent | null = null,
    down = false;
  canvas.addEventListener("pointerdown", (event) => {
    if (!current() || !cover.hidden) return;
    invalidateCopy();
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    down = true;
    focusPage(event);
    sendRaw({
      type: "mouse",
      event: "down",
      ...point(event),
      button: buttonName(event.button),
      buttons: event.buttons,
      click_count: Math.max(1, event.detail || 1),
      modifiers: modifiers(event),
    });
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!current() || !cover.hidden) return;
    lastMove = event;
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      const e = lastMove;
      if (!e) return;
      sendRaw({
        type: "mouse",
        event: "move",
        ...point(e),
        button: down ? buttonName(0) : "none",
        buttons: e.buttons,
        click_count: 0,
        modifiers: modifiers(e),
      });
    });
  });
  const release = (event: PointerEvent) => {
    if (!down) return;
    down = false;
    sendRaw({
      type: "mouse",
      event: "up",
      ...point(event),
      button: buttonName(event.button),
      buttons: event.buttons,
      click_count: Math.max(1, event.detail || 1),
      modifiers: modifiers(event),
    });
    readSelection();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  view.addEventListener(
    "wheel",
    (event) => {
      if (!current() || !cover.hidden) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientHeight : 1;
      sendRaw({
        type: "mouse",
        event: "wheel",
        ...point(event),
        button: "none",
        buttons: 0,
        click_count: 0,
        modifiers: modifiers(event),
        delta_x: event.deltaX * scale,
        delta_y: event.deltaY * scale,
      });
    },
    { passive: false },
  );
  // Keys and input methods go through a hidden field that stays focused while the person types into the page.
  const focusPage = (event?: PointerEvent) => {
    if (event) {
      const rect = view.getBoundingClientRect();
      keys.style.left = Math.max(0, event.clientX - rect.left) + "px";
      keys.style.top = Math.max(0, event.clientY - rect.top) + "px";
    }
    keys.focus({ preventScroll: true });
  };
  const forwardKey = (event: KeyboardEvent, type: "down" | "up") => {
    const text = type === "down" && event.key.length === 1 ? event.key : type === "down" && event.key === "Enter" ? "\r" : undefined;
    sendRaw({
      type: "key",
      event: type,
      key: event.key,
      code: event.code,
      key_code: event.keyCode || 0,
      text,
      modifiers: modifiers(event),
    });
  };
  let composing = false;
  keys.addEventListener("keydown", (event) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    // Shift+Escape hands the keyboard back to the panel; plain Escape belongs to the page, like every other key.
    if (event.key === "Escape" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      root.querySelector<HTMLElement>('[data-browser-action="reload"]')?.focus();
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key === "v" || event.key === "V")) return; // the paste event below carries the text
    if (mod && ["c", "x"].includes(event.key.toLowerCase())) return;
    if (!["Meta", "Control", "Shift", "Alt"].includes(event.key)) invalidateCopy();
    event.preventDefault();
    event.stopPropagation();
    forwardKey(event, "down");
    if (mod && event.key.toLowerCase() === "a") readSelection();
  });
  keys.addEventListener("keyup", (event) => {
    if (composing || event.isComposing) return;
    event.preventDefault();
    forwardKey(event, "up");
    if (event.shiftKey || event.key.startsWith("Arrow")) readSelection();
  });
  keys.addEventListener("compositionstart", () => {
    composing = true;
  });
  keys.addEventListener("compositionupdate", (event) => sendRaw({ type: "compose", text: event.data || "" }));
  keys.addEventListener("compositionend", (event) => {
    composing = false;
    sendRaw({ type: "compose", text: "" });
    if (event.data) sendRaw({ type: "text", text: event.data });
    keys.value = "";
  });
  keys.addEventListener("input", (event) => {
    if (composing || (event as InputEvent).isComposing) return;
    if (keys.value) {
      sendRaw({ type: "text", text: keys.value });
      keys.value = "";
    }
  });
  keys.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain");
    if (text) sendRaw({ type: "text", text });
  });
  const copyFromPage = async (event: ClipboardEvent) => {
    event.preventDefault();
    if (!connected()) return;
    invalidateCopy();
    const id = copyId;
    try {
      const reply = new Promise<string>((resolve, reject) => {
        awaitingCopy = { resolve, reject };
        sendRaw({ type: "copy", request_id: id });
      });
      if (globalThis.ClipboardItem && typeof navigator.clipboard?.write === "function") {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": reply.then((text) => new Blob([text], { type: "text/plain" })) }),
        ]);
      } else await navigator.clipboard.writeText(await reply);
      if (event.type === "cut" && id === copyId && selection && document.activeElement === keys) {
        const key = { type: "key" as const, key: "x", code: "KeyX", key_code: 88, modifiers: /Mac/.test(navigator.platform) ? 4 : 2 };
        sendRaw({ ...key, event: "down" });
        sendRaw({ ...key, event: "up" });
        invalidateCopy();
      }
    } catch (error) {
      if (id === copyId) fail(error, globalThis.t.text("workbench.plugin-frame.copy-failed"));
    } finally {
      if (id === copyId) awaitingCopy = null;
    }
  };
  keys.addEventListener("copy", copyFromPage);
  keys.addEventListener("cut", copyFromPage);
  return { copied, invalidateCopy, focusPage };
}
