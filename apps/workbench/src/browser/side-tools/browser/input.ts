import type {
  BrowserClientMessage,
  BrowserPageState,
  BrowserServerMessage,
} from "@molis-ai/molis-work-contracts/services/browser";
import { SURFACE_LANDING_AT_EVENT, type SurfaceLandingAt } from "@molis-ai/molis-work-contracts/services/contextual";
import type { CarriedHere, CarryDetail } from "../../contextual/carry-source.js";
import { webLink, webWords } from "../../contextual/carry-web.js";

export interface InputHost {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  view: HTMLElement;
  cover: HTMLElement;
  keys: HTMLTextAreaElement;
  current(): BrowserPageState | null;
  connected(): boolean;
  sendRaw(message: BrowserClientMessage): void;
  fail(error: unknown, fallback?: string): void;
  picture(key: string): Promise<File>;
}

export type Lifted = Extract<BrowserServerMessage, { type: "lifted" }>;

/**
 * What the page gave up under the pointer, carried on by the workbench (119-4). Over the page it stays the page's own, which hears every step as
 * before; anywhere else it is let go like anything dragged in the workbench. Which of the two is under the pointer is the workbench's to say:
 * the message box may stand over the panel, so off the page the page is told that the pointer has left it.
 */
function carryFromPage({ view, picture }: Pick<InputHost, "view" | "picture">, putBack: () => void) {
  let held: AbortController | null = null, last = { x: 0, y: 0 };
  const say = (detail: CarryDetail) => view.dispatchEvent(new CustomEvent<CarryDetail>("molis:context-carry", { bubbles: true, detail }));
  const here = ({ text, link, page, picture: key }: Lifted): CarriedHere => ({
    held: link ? webLink(link.url, link.title) : webWords(page, text!), ...(key ? { picture: picture(key) } : {}) });
  const over = ({ x, y }: { readonly x: number; readonly y: number }) => view.contains(document.elementFromPoint(x, y));
  const end = (phase: "drop" | "cancel") => {
    if (!held) return;
    // The page is asked about the point it is let go at before it is nobody's any more.
    say(phase === "drop" ? { phase, ...last } : { phase });
    held.abort();
    held = null;
    view.removeAttribute("data-carry-home");
  };
  const giveUp = () => { if (!held) return; end("cancel"); putBack(); };
  view.addEventListener(SURFACE_LANDING_AT_EVENT, (event) => {
    if (!held) return;
    event.preventDefault();
    const { point, answer } = (event as CustomEvent<SurfaceLandingAt>).detail;
    if (point) answer(null, "");
  });
  return {
    /** Whether the page is to hear of a pointer at this point. */
    leaves: (at: { readonly x: number; readonly y: number }) => !!held && !over(at),
    start(what: Lifted) {
      held?.abort();
      const life = (held = new AbortController());
      view.setAttribute("data-carry-home", "");
      window.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        giveUp();
      }, { capture: true, signal: life.signal });
      window.addEventListener("blur", (event) => { if (event.target === window) giveUp(); }, { capture: true, signal: life.signal });
      window.addEventListener("pagehide", giveUp, { signal: life.signal });
      say({ phase: "start", ...last, ...here(what) });
    },
    moved(event: MouseEvent) {
      last = { x: event.clientX, y: event.clientY };
      if (held) say({ phase: "move", ...last });
    },
    end,
    /** With no pointer: where what is in hand on the page can go. */
    choose(what: Lifted, under: Element) {
      const { left, bottom } = under.getBoundingClientRect();
      say({ phase: "put", at: { x: left, y: bottom }, held: here(what).held });
    },
  };
}

const modifiers = (event: MouseEvent | KeyboardEvent) =>
  (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
const buttonName = (value: number) => (value === 0 ? "left" : value === 1 ? "middle" : value === 2 ? "right" : "none");

function bindCanvasPointer(
  host: InputHost,
  focusPage: (event?: PointerEvent) => void,
  invalidateCopy: () => void,
  readSelection: () => void,
): (what: Lifted) => void {
  const { canvas, view, cover, current, sendRaw } = host;
  const point = (event: MouseEvent) => {
    const state = current(),
      rect = canvas.getBoundingClientRect();
    const w = state?.viewport.width || rect.width,
      h = state?.viewport.height || rect.height;
    return {
      x: Math.round(((event.clientX - rect.left) * w) / rect.width),
      y: Math.round(((event.clientY - rect.top) * h) / rect.height),
    };
  };
  let moveFrame = 0,
    lastMove: PointerEvent | null = null,
    down = false,
    byHand = false;
  const up = (event: MouseEvent, at: { x: number; y: number }) => {
    down = false;
    sendRaw({
      type: "mouse",
      event: "up",
      ...at,
      button: buttonName(event.button),
      buttons: event.buttons,
      click_count: Math.max(1, event.detail || 1),
      modifiers: modifiers(event),
    });
  };
  const away = { x: -1, y: -1 };
  const carried = carryFromPage(host, () => up(new MouseEvent("mouseup"), away));
  canvas.addEventListener("pointerdown", (event) => {
    if (!current() || !cover.hidden) return;
    carried.end("cancel");
    carried.moved(event);
    invalidateCopy();
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    down = true;
    // A finger that moves on the page is no drag of anything out of it.
    byHand = event.pointerType !== "touch";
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
    if (down) carried.moved(event);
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
        ...(carried.leaves({ x: e.clientX, y: e.clientY }) ? away : point(e)),
        button: down ? buttonName(0) : "none",
        buttons: e.buttons,
        click_count: 0,
        modifiers: modifiers(e),
      });
    });
  });
  const release = (event: PointerEvent) => {
    if (!down) return;
    if (event.type === "pointerup") carried.moved(event);
    const gone = event.type === "pointercancel" || carried.leaves({ x: event.clientX, y: event.clientY });
    up(event, gone ? away : point(event));
    carried.end(event.type === "pointercancel" ? "cancel" : "drop");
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
  // Told a moment after the pointer moved: let go meanwhile, it was only a click that slipped.
  return (what) => {
    if (what.held) carried.choose(what, host.root.querySelector('[data-browser-action="give"]')!);
    else if (down && byHand) carried.start(what);
  };
}

const keyOf = (event: KeyboardEvent, type: "down" | "up") => {
  const text =
    type === "down" && event.key.length === 1
      ? event.key
      : type === "down" && event.key === "Enter"
        ? "\r"
        : undefined;
  return {
    type: "key" as const,
    event: type,
    key: event.key,
    code: event.code,
    key_code: event.keyCode || 0,
    text,
    modifiers: modifiers(event),
  };
};

export function bindPageInput(host: InputHost) {
  const { root, view, keys, connected, sendRaw, fail } = host;
  let selection = "",
    copyId = 0,
    composing = false;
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
    if (message.request_id !== copyId) return;
    selection = message.text || "";
    if (selection) awaitingCopy?.resolve(selection);
    else awaitingCopy?.reject();
    awaitingCopy = null;
  };
  const focusPage = (event?: PointerEvent) => {
    if (event) {
      const rect = view.getBoundingClientRect();
      keys.style.left = Math.max(0, event.clientX - rect.left) + "px";
      keys.style.top = Math.max(0, event.clientY - rect.top) + "px";
    }
    keys.focus({ preventScroll: true });
  };
  const lifted = bindCanvasPointer(host, focusPage, invalidateCopy, readSelection);
  const forwardKey = (event: KeyboardEvent, type: "down" | "up") => sendRaw(keyOf(event, type));
  keys.addEventListener("keydown", (event) => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      root.querySelector<HTMLElement>('[data-browser-action="reload"]')?.focus();
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key === "v" || event.key === "V")) return;
    if (mod && event.key === "." && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) sendRaw({ type: "lift", key: keyOf(event, "down") });
      return;
    }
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
    if (composing || (event as InputEvent).isComposing || !keys.value) return;
    sendRaw({ type: "text", text: keys.value });
    keys.value = "";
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
        const key = {
          type: "key" as const,
          key: "x",
          code: "KeyX",
          key_code: 88,
          modifiers: /Mac/.test(navigator.platform) ? 4 : 2,
        };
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
  return { copied, lifted, invalidateCopy, focusPage };
}
