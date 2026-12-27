import type { Route } from "./ports.js";

export interface LinkHost { project: { project_id: string; display_name: string }; route: Route }
interface LinkKitClient { open(host: LinkHost): void }
declare global { var molisWorkLinkKit: LinkKitClient | undefined }

/** Keep the editor, its styles and the controller off the startup path. */
export function bindLinkKit(host: LinkHost, closeMenu: () => void, failed: () => void) {
  let loading = false;
  document.addEventListener("click", event => {
    if (!event.isTrusted || !(event.target as Element).closest?.("[data-link-kit-open]") || loading) return;
    closeMenu();
    if (globalThis.molisWorkLinkKit) return globalThis.molisWorkLinkKit.open(host);
    loading = true;
    const script = document.createElement("script");
    script.src = "/assets/molis-work-link-kit.js";
    script.onload = script.onerror = () => {
      loading = false;
      script.remove();
      const client = globalThis.molisWorkLinkKit;
      if (client) client.open(host);
      else failed();
    };
    document.head.append(script);
  });
}
