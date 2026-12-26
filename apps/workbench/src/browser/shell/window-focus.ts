interface WindowFocusGlobal {
  molisWorkNativeDesktop?: boolean;
  molisWorkNativeFocusBridged?: boolean;
  molisWorkNativeWindowFocused?: boolean;
  molisWorkWindowFocusChanged?: (focused: boolean) => void;
  __TAURI__?: {
    event?: {
      listen?: (
        event: string,
        handler: (event: { payload?: boolean | { focused?: unknown } }) => void,
      ) => Promise<() => void> | (() => void);
    };
    window?: { getCurrentWindow?: () => { isFocused?: () => Promise<boolean> } };
  };
}

const FRAME_FOCUS_POLL_MS = 150;

function focusPayload(payload: unknown): boolean | null {
  if (typeof payload === "boolean") return payload;
  if (payload && typeof payload === "object" && typeof (payload as { focused?: unknown }).focused === "boolean")
    return (payload as { focused: boolean }).focused;
  return null;
}

function activeIframe(): HTMLIFrameElement | null {
  const el = (document as { activeElement?: unknown }).activeElement as
    | (HTMLIFrameElement & { tagName?: string; getAttribute?: (name: string) => string | null })
    | null
    | undefined;
  return el && el.tagName === "IFRAME" ? el : null;
}

function createFrameFocusWatcher(
  getState: () => { disposed: boolean; nativeFocused: boolean | null; inFrame: boolean },
  setInFrame: (value: boolean) => void,
  paint: () => void,
  scheduleBlurCheck: () => void,
) {
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let frameWindow: Window | null = null;
  const onFrameBlur = () => {
    if (getState().nativeFocused === null) scheduleBlurCheck();
  };
  const onFrameFocus = () => {
    if (getState().nativeFocused !== null) return;
    setInFrame(true);
    paint();
    sync();
  };
  const detachFrameWindow = () => {
    if (!frameWindow) return;
    try {
      frameWindow.removeEventListener("blur", onFrameBlur);
      frameWindow.removeEventListener("focus", onFrameFocus);
    } catch {
      /* Ignore detached or cross-origin frame cleanup errors. */
    }
    frameWindow = null;
  };
  const stop = () => {
    if (pollTimer !== null && typeof clearInterval === "function") clearInterval(pollTimer);
    pollTimer = null;
    detachFrameWindow();
  };
  const attachSameOriginFrame = (iframe: HTMLIFrameElement | null) => {
    if (!iframe) {
      detachFrameWindow();
      return;
    }
    const sandbox = typeof iframe.getAttribute === "function" ? iframe.getAttribute("sandbox") : null;
    if (sandbox !== null && !sandbox.split(/\s+/u).includes("allow-same-origin")) {
      detachFrameWindow();
      return;
    }
    try {
      const cw = iframe.contentWindow;
      if (!cw || cw === frameWindow) return;
      detachFrameWindow();
      cw.addEventListener("blur", onFrameBlur);
      cw.addEventListener("focus", onFrameFocus);
      frameWindow = cw;
    } catch {
      detachFrameWindow();
    }
  };
  const sync = () => {
    const state = getState();
    if (state.disposed || state.nativeFocused !== null || document.visibilityState !== "visible") {
      stop();
      return;
    }
    const iframe = activeIframe();
    if (!state.inFrame && !iframe) {
      stop();
      return;
    }
    attachSameOriginFrame(iframe);
    if (pollTimer === null && typeof setInterval === "function") {
      pollTimer = setInterval(() => {
        if (getState().disposed) {
          stop();
          return;
        }
        paint();
        const currentIframe = activeIframe();
        if (currentIframe) attachSameOriginFrame(currentIframe);
        else if (document.hasFocus()) {
          setInFrame(false);
          stop();
        }
      }, FRAME_FOCUS_POLL_MS);
    }
  };
  return { sync, stop };
}

/** Whether this window is the one in front (decision 63): `html[data-window-active]`. */
export function trackWindowActive(): () => void {
  const host = globalThis as typeof globalThis & WindowFocusGlobal;
  const root = document.documentElement;
  let nativeFocused: boolean | null =
    typeof host.molisWorkNativeWindowFocused === "boolean" ? host.molisWorkNativeWindowFocused : null;
  let inFrame = false,
    disposed = false;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  let unlistenNative: (() => void) | null = null;
  const paint = () => {
    const focused = nativeFocused !== null ? nativeFocused : document.hasFocus();
    const active = String(document.visibilityState === "visible" && focused);
    if (root.dataset.windowActive !== active) root.dataset.windowActive = active;
  };
  const scheduleBlurCheck = () => {
    if (blurTimer !== null && typeof clearTimeout === "function") clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      blurTimer = null;
      if (disposed) return;
      if (nativeFocused === null) inFrame = document.hasFocus() || Boolean(activeIframe());
      paint();
      watcher.sync();
    }, 0);
  };
  const watcher = createFrameFocusWatcher(
    () => ({ disposed, nativeFocused, inFrame }),
    (v) => {
      inFrame = v;
    },
    paint,
    scheduleBlurCheck,
  );
  const applyNativeFocus = (focused: boolean) => {
    if (disposed) return;
    nativeFocused = focused;
    inFrame = false;
    watcher.stop();
    paint();
  };
  const onBlur = () => {
    if (nativeFocused === null) scheduleBlurCheck();
  };
  const onFocus = () => {
    if (nativeFocused !== null) {
      paint();
      return;
    }
    inFrame = Boolean(activeIframe());
    paint();
    watcher.sync();
  };
  const onVisibility = () => {
    paint();
    watcher.sync();
  };
  const onFocusIn = () => {
    if (nativeFocused !== null) return;
    if (!activeIframe()) {
      inFrame = false;
      watcher.sync();
    }
    paint();
  };
  addEventListener("blur", onBlur);
  addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("focusin", onFocusIn);
  const prevHook = host.molisWorkWindowFocusChanged;
  host.molisWorkWindowFocusChanged = applyNativeFocus;
  if (host.molisWorkNativeDesktop === true && !host.molisWorkNativeFocusBridged && host.__TAURI__?.event?.listen) {
    Promise.resolve(
      host.__TAURI__.event.listen("molis:window-focus", (event) => {
        const focused = focusPayload(event?.payload);
        if (focused !== null) applyNativeFocus(focused);
      }),
    ).then(
      (unlisten) => {
        if (typeof unlisten !== "function") return;
        if (disposed) unlisten();
        else unlistenNative = unlisten;
      },
      () => {},
    );
    Promise.resolve(host.__TAURI__.window?.getCurrentWindow?.()?.isFocused?.()).then(
      (focused) => {
        if (typeof focused === "boolean" && nativeFocused === null) applyNativeFocus(focused);
      },
      () => {},
    );
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    watcher.stop();
    if (blurTimer !== null && typeof clearTimeout === "function") clearTimeout(blurTimer);
    blurTimer = null;
    if (typeof removeEventListener === "function") {
      removeEventListener("blur", onBlur);
      removeEventListener("focus", onFocus);
      removeEventListener("pagehide", dispose);
    }
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("focusin", onFocusIn);
    }
    if (host.molisWorkWindowFocusChanged === applyNativeFocus) host.molisWorkWindowFocusChanged = prevHook;
    unlistenNative?.();
    unlistenNative = null;
  };
  addEventListener("pagehide", dispose);
  inFrame = Boolean(activeIframe());
  paint();
  watcher.sync();
  return dispose;
}
