/**
 * Whether this window is the one in front (decision 63): `html[data-window-active]`, which the resting-state rules read to let the
 * accent and the primary action step back while amber keeps its strength. Focus moving into one of the page's own frames keeps the
 * window in front; the window losing focus (another app, another window) does not. Plugin frames get the same mark with the
 * rest of the page's state (plugin-frame/appearance.ts).
 */
export function trackWindowActive(): void {
  const root = document.documentElement;
  const paint = () => {
    const active = String(document.visibilityState === "visible" && document.hasFocus());
    if (root.dataset.windowActive !== active) root.dataset.windowActive = active;
  };
  // Focus passing into a frame blurs the page for a moment before the frame has it: read once things settle.
  addEventListener("blur", () => setTimeout(paint));
  addEventListener("focus", paint);
  document.addEventListener("visibilitychange", paint);
  paint();
}
