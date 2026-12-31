export function installSideLinks() {
  if (globalThis.__molisSideLinks) return;
  globalThis.__molisSideLinks = true;
  const external = (value: unknown) => {
    try {
      const url = new URL(String(value), location.href);
      return /^https?:$/.test(url.protocol) && url.origin !== location.origin ? url.href : "";
    } catch {
      return "";
    }
  };
  const hasPanel = () => !!document.querySelector<HTMLElement>("[data-side-panel]");
  const own = (value: unknown) => {
    try {
      const url = new URL(String(value), location.href);
      return window.parent === window &&
        hasPanel() &&
        url.origin === location.origin &&
        !/^\/(api|assets)\//.test(url.pathname) &&
        !/\/api\//.test(url.pathname)
        ? url.href
        : "";
    } catch {
      return "";
    }
  };
  const openHere = (href: string) => {
    const link = document.createElement("a");
    link.href = href;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
  };
  const open = (url: string) => {
    if (hasPanel()) {
      const event = new CustomEvent("molis:side-open", {
        detail: { tab: "browser", target: { url } },
        cancelable: true,
      });
      document.dispatchEvent(event);
      return event.defaultPrevented;
    }
    if (window.parent !== window) {
      try {
        window.parent.postMessage({ type: "molis:side-open", tab: "browser", target: { url } }, location.origin);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const link =
      (event.target as HTMLElement)?.nodeType === 1
        ? (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]")
        : null;
    if (!link || link.hasAttribute("download") || link.closest<HTMLElement>("[data-side-links=off]")) return;
    const here =
      link.target === "_blank" && !event.metaKey && !event.ctrlKey && !event.shiftKey
        ? own(link.getAttribute("href"))
        : "";
    if (here) {
      event.preventDefault();
      openHere(here);
      return;
    }
    const url = external(link.getAttribute("href"));
    if (!url || (link.target !== "_blank" && !link.closest<HTMLElement>("[data-side-links=on]"))) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      // The system browser, on purpose. The desktop shell has its own way out; the web keeps the browser's default.
      if (globalThis.molisWorkOpenExternalUrl) {
        event.preventDefault();
        const external = globalThis.molisWorkOpenExternalUrl;
        void (async () => external(url))().catch(error => {
          if (error?.name !== "AbortError") window.molisToast?.(globalThis.t.text("workbench.external.open-failed"));
        });
      }
      return;
    }
    if (open(url)) event.preventDefault();
  });
  const nativeOpen = window.open.bind(window);
  window.open = (value, target, features) => {
    const url = value ? external(value) : "";
    if (url && open(url)) return null;
    const here = value ? own(value) : "";
    if (here) {
      openHere(here);
      return null;
    }
    return nativeOpen(value, target, features);
  };
}

installSideLinks();
