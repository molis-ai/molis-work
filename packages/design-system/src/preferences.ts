
export const MOLIS_WORK_THEME_STORAGE_KEY = "molis-work:theme";
export const MOLIS_WORK_DENSITY_STORAGE_KEY = "molis-work:density";
export const MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY = "molis-work:terminal-theme";

export const THEME_BOOTSTRAP_SCRIPT = `
(() => {
  const themeKey = "${MOLIS_WORK_THEME_STORAGE_KEY}";
  const densityKey = "${MOLIS_WORK_DENSITY_STORAGE_KEY}";
  const terminalThemeKey = "${MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY}";
  const validThemes = new Set(["light", "dark", "system"]);
  const validDensities = new Set(["standard", "compact"]);
  const validTerminalThemes = new Set(["auto", "light", "dark"]);
  let theme = "system";
  let density = "standard";
  let terminalTheme = "auto";
  try {
    const storedTheme = localStorage.getItem(themeKey);
    const storedDensity = localStorage.getItem(densityKey);
    const storedTerminalTheme = localStorage.getItem(terminalThemeKey);
    if (storedTheme && validThemes.has(storedTheme)) theme = storedTheme;
    if (storedDensity && validDensities.has(storedDensity)) density = storedDensity;
    if (storedTerminalTheme && validTerminalThemes.has(storedTerminalTheme)) terminalTheme = storedTerminalTheme;
  } catch { /* Fall back to default theme/density when localStorage is unavailable. */ }
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  const resolvedTheme = theme === "system" ? (dark ? "dark" : "light") : theme;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.resolvedTheme = resolvedTheme;
  document.documentElement.dataset.density = density;
  document.documentElement.dataset.terminalTheme = terminalTheme;
  document.documentElement.dataset.resolvedTerminalTheme = terminalTheme === "auto" ? resolvedTheme : terminalTheme;
})();`;

export const DEVICE_PREFERENCES_CLIENT_SCRIPT = `
(() => {
  const boundKey = Symbol.for("molis-work:preferences-bound");
  if (document[boundKey]) {
    globalThis.molisWorkPreferences?.sync?.();
    return;
  }
  document[boundKey] = true;
  const themeKey = "${MOLIS_WORK_THEME_STORAGE_KEY}";
  const densityKey = "${MOLIS_WORK_DENSITY_STORAGE_KEY}";
  const terminalThemeKey = "${MOLIS_WORK_TERMINAL_THEME_STORAGE_KEY}";
  const themeOptions = ["light", "dark", "system"];
  const densityOptions = ["standard", "compact"];
  const terminalThemeOptions = ["auto", "light", "dark"];
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  // A denied write still holds for this document, including settings panels opened later.
  const transient = new Map();
  const showStorageState = () => {
    document.querySelectorAll("[data-appearance-session-only]").forEach(note => { note.hidden = transient.size === 0; });
  };
  const readTheme = () => {
    if (transient.has(themeKey)) return transient.get(themeKey);
    try {
      const value = localStorage.getItem(themeKey);
      return themeOptions.includes(value) ? value : "system";
    } catch {
      return "system";
    }
  };
  const readDensity = () => {
    if (transient.has(densityKey)) return transient.get(densityKey);
    try {
      const value = localStorage.getItem(densityKey);
      return densityOptions.includes(value) ? value : "standard";
    } catch {
      return "standard";
    }
  };
  const readTerminalTheme = () => {
    if (transient.has(terminalThemeKey)) return transient.get(terminalThemeKey);
    try {
      const value = localStorage.getItem(terminalThemeKey);
      return terminalThemeOptions.includes(value) ? value : "auto";
    } catch {
      return "auto";
    }
  };
  const applyTerminalTheme = (preference, persist = false) => {
    const next = terminalThemeOptions.includes(preference) ? preference : "auto";
    if (persist) {
      try { localStorage.setItem(terminalThemeKey, next); transient.delete(terminalThemeKey); }
      catch { transient.set(terminalThemeKey, next); }
      showStorageState();
    }
    const resolved = next === "auto"
      ? (document.documentElement.dataset.resolvedTheme || (media.matches ? "dark" : "light"))
      : next;
    const previousResolved = document.documentElement.dataset.resolvedTerminalTheme;
    if (document.documentElement.dataset.terminalTheme !== next) document.documentElement.dataset.terminalTheme = next;
    if (previousResolved !== resolved) document.documentElement.dataset.resolvedTerminalTheme = resolved;
    document.querySelectorAll("[data-terminal-theme-option]").forEach((button) => {
      const selected = String(button.getAttribute("data-terminal-theme-option") === next);
      if (button.getAttribute("aria-pressed") !== selected) button.setAttribute("aria-pressed", selected);
    });
    if (previousResolved !== resolved) {
      window.dispatchEvent(new CustomEvent("molis-work:terminal-theme-change", { detail: { theme: resolved } }));
    }
  };
  const applyTheme = (preference, persist = false) => {
    const next = themeOptions.includes(preference) ? preference : "system";
    if (persist) {
      try { localStorage.setItem(themeKey, next); transient.delete(themeKey); }
      catch { transient.set(themeKey, next); }
      showStorageState();
    }
    const resolved = next === "system" ? (media.matches ? "dark" : "light") : next;
    if (document.documentElement.dataset.theme !== next) document.documentElement.dataset.theme = next;
    if (document.documentElement.dataset.resolvedTheme !== resolved) document.documentElement.dataset.resolvedTheme = resolved;
    document.querySelectorAll("[data-theme-option]").forEach((button) => {
      const selected = String(button.getAttribute("data-theme-option") === next);
      if (button.getAttribute("aria-pressed") !== selected) button.setAttribute("aria-pressed", selected);
    });
    applyTerminalTheme(readTerminalTheme());
  };
  const applyDensity = (preference, persist = false) => {
    const next = densityOptions.includes(preference) ? preference : "standard";
    if (persist) {
      try { localStorage.setItem(densityKey, next); transient.delete(densityKey); }
      catch { transient.set(densityKey, next); }
      showStorageState();
    }
    if (document.documentElement.dataset.density !== next) document.documentElement.dataset.density = next;
    document.querySelectorAll("[data-density-option]").forEach((button) => {
      const selected = String(button.getAttribute("data-density-option") === next);
      if (button.getAttribute("aria-pressed") !== selected) button.setAttribute("aria-pressed", selected);
    });
  };
  // Delegated, so controls rendered after load (settings panes, onboarding steps) choose the same way.
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const theme = target?.closest("[data-theme-option]");
    if (theme) {
      applyTheme(theme.getAttribute("data-theme-option"), true);
      theme.closest("details")?.removeAttribute("open");
      return;
    }
    const density = target?.closest("[data-density-option]");
    if (density) { applyDensity(density.getAttribute("data-density-option"), true); return; }
    const terminal = target?.closest("[data-terminal-theme-option]");
    if (terminal) applyTerminalTheme(terminal.getAttribute("data-terminal-theme-option"), true);
  });
  globalThis.molisWorkPreferences = Object.freeze({
    theme: readTheme, density: readDensity,
    sync() { applyTheme(readTheme()); applyDensity(readDensity()); showStorageState(); },
  });
  media.addEventListener?.("change", () => {
    if (readTheme() === "system") applyTheme("system");
  });
  window.addEventListener("storage", (event) => {
    if (event.key === themeKey) applyTheme(readTheme());
    if (event.key === densityKey) applyDensity(readDensity());
    if (event.key === terminalThemeKey) applyTerminalTheme(readTerminalTheme());
  });
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target instanceof Element ? event.target : null;
    const anchor = target?.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download") || anchor.getAttribute("target")) return;
    let destination;
    try { destination = new URL(anchor.href, location.href); } catch { return; }
    if (destination.origin !== location.origin) return;
    if (destination.pathname === location.pathname && destination.search === location.search && destination.hash) return;
    document.body.dataset.navigationPending = "true";
    if (!document.querySelector('.mw-navigation-loading')) { const mark = document.createElement('span'); mark.className = 'mw-navigation-loading'; mark.dataset.mwState = 'running'; mark.setAttribute('aria-hidden', 'true'); document.body.append(mark); }
    anchor.setAttribute("aria-busy", "true");
  });
  window.addEventListener("pageshow", () => {
    delete document.body.dataset.navigationPending;
    document.querySelector('.mw-navigation-loading')?.remove();
    document.querySelectorAll('a[aria-busy="true"]').forEach((anchor) => anchor.removeAttribute("aria-busy"));
  });
  applyTheme(readTheme());
  applyDensity(readDensity());
  // A short tactile tick only confirms a direct touch selection on supporting devices.
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let touchSelection = false;
  document.addEventListener("pointerdown", (event) => { touchSelection = event.pointerType === "touch"; }, { passive: true });
  document.addEventListener("keydown", () => { touchSelection = false; }, { passive: true });
  document.addEventListener("change", (event) => {
    if (!touchSelection || reducedMotion.matches || typeof navigator.vibrate !== "function") return;
    if (!event.target.matches?.('input[type="checkbox"], input[type="radio"], select')) return;
    if (event.target.disabled || !event.isTrusted) return;
    navigator.vibrate(8);
    touchSelection = false;
  });
})();`;

