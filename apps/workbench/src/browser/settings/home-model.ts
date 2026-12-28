import { movedSettingsPath } from "../../platform-settings-registry.js";
import { findPage, load as loadSettingsClient, prepare } from "./elements.js";

// Preserve the settings document and unsaved input when opening another page over Home.
export function mountHomeSettings(DEFAULTS: string, HOME_QUERY_EXTRAS: Readonly<Record<string, string>>) {
  const declared = (table: Readonly<Record<string, string>>, key: string) =>
    Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "";
  const keptQuery = (search: string, path: string) => {
    const allowed = (DEFAULTS + " " + declared(HOME_QUERY_EXTRAS, path)).trim().split(/ +/).filter(Boolean);
    const kept = new URLSearchParams();
    for (const [key, value] of new URLSearchParams(search || "")) if (allowed.includes(key)) kept.append(key, value);
    const text = kept.toString();
    return text ? "?" + text : "";
  };
  const prepareSubscription = () =>
    globalThis.molisWorkBindSubscriptionSettings?.prepare() ?? prepare("subscription");
  const bindSubscription = (scope: HTMLElement) => {
    if (globalThis.molisWorkBindSubscriptionSettings) {
      globalThis.molisWorkBindSubscriptionSettings(scope);
      return;
    }
    const root = findPage(scope, "[data-subscription-settings]");
    if (root) loadSettingsClient("subscription", root, (client) => client.mount(root));
  };
  const dialog = document.querySelector<HTMLDialogElement>("[data-home-model-settings]")!;
  const content = dialog.querySelector<HTMLElement>("[data-home-model-content]")!;
  const status = dialog.querySelector<HTMLElement>("[data-home-model-status]")!;
  const retry = dialog.querySelector<HTMLButtonElement>("[data-home-model-retry]")!;
  const back = dialog.querySelector<HTMLButtonElement>("[data-home-model-back]")!,
    pages = new Map<string, HTMLElement>();
  let address = "/settings/models",
    backdrop = false;
  let pending: AbortController | undefined;
  const load = async (href = address) => {
    pending?.abort();
    const controller = (pending = new AbortController());
    address = href;
    const pathname = new URL(href, location.origin).pathname;
    const models = pathname === "/settings/models";
    const subscription = pathname === "/settings/subscription";
    const key = models ? "models" : subscription ? "subscription" : "connections";
    dialog.querySelector("h2")!.textContent = globalThis.t.text(
      models
        ? "workbench.home-model-settings.models"
        : subscription
          ? "workbench.subscription.title"
          : "workbench.home-model-settings.account-connection",
    );
    back.hidden = models;
    content.replaceChildren();
    retry.hidden = true;
    status.hidden = true;
    content.removeAttribute("aria-busy");
    const cached = pages.get(key);
    const reuse = cached && (models || cached.dataset.cachedHref === href);
    if (reuse) {
      content.append(cached);
      if (subscription) {
        bindSubscription(cached);
        return;
      }
      if (!models) return;
      globalThis.molisWorkBindModelSettings(cached);
    }
    status.hidden = false;
    status.textContent = globalThis.t.text("workbench.home-model-settings.loading");
    content.setAttribute("aria-busy", "true");
    try {
      const url = new URL(href, location.origin);
      url.searchParams.set("embed", "1");
      if (reuse && models) url.searchParams.set("new", "1");
      const html = await molisWorkRequest<string>(url.href, {
        as: "text",
        signal: controller.signal,
        fallback: globalThis.t.text("workbench.home-model-settings.cannot-load-model-settings"),
      });
      const page = new DOMParser().parseFromString(html, "text/html");
      const document = page.querySelector<HTMLElement>(
        models ? "[data-model-settings]" : subscription ? "[data-subscription-settings]" : "[data-connectors-settings]",
      );
      if (!document) throw new Error(globalThis.t.text("workbench.home-model-settings.model-settings-page-incomplete"));
      if (!reuse) {
        if (models) await globalThis.molisWorkBindModelSettings.prepare();
        else if (subscription) await prepareSubscription();
        else await globalThis.molisWorkBindConnectorsSettings.prepare();
      }
      if (controller.signal.aborted) return;
      if (reuse) {
        // Refresh connection choices after managing accounts without replacing unsaved model inputs.
        const current = cached.querySelector<HTMLSelectElement>("[data-model-connection]"),
          fresh = document.querySelector<HTMLSelectElement>("[data-model-connection]");
        if (current) {
          const selected = current.value,
            retained = current.selectedOptions[0]?.cloneNode(true) as HTMLOptionElement | undefined;
          current.replaceChildren(...(fresh ? fresh.childNodes : [current.options[0].cloneNode(true)]));
          if (retained && ![...current.options].some((option) => option.value === selected)) {
            retained.disabled = true;
            retained.textContent = globalThis.t.text(
              "workbench.home-model-settings.previous-connection-unavailable-choose-another",
            );
            current.append(retained);
          }
          current.value = selected;
        }
      } else {
        // Cache a stable wrapper: the existing connections binding can replace its own document.
        const holder = page.createElement("div");
        holder.dataset.cachedHref = href;
        holder.append(document);
        content.replaceChildren(holder);
        if (models)
          globalThis.molisWorkBindModelSettings(document, {
            saved: ({ first, ready }) => {
              if (first || ready) globalThis.document.dispatchEvent(new CustomEvent("molis-work:model-ready"));
            },
          });
        else if (subscription) bindSubscription(document);
        else {
          let connectionAddress = url;
          globalThis.molisWorkBindConnectorsSettings(document, {
            address: () => connectionAddress,
            replace: (next) => {
              connectionAddress = next;
            },
          });
        }
        pages.set(key, holder);
      }
      status.hidden = true;
    } catch (error) {
      if (!controller.signal.aborted) {
        molisWorkRequest.show(status, error);
        status.prepend(globalThis.t.text("workbench.home-model-settings.settings-could-not-load-input-preserved"), " ");
        retry.hidden = false;
        // Let the cached form and the retry row lay out before correcting the dialog's scroll anchor.
        requestAnimationFrame(() => {
          if (pending !== controller || !dialog.open) return;
          const body = status.parentElement!;
          if (status.getBoundingClientRect().top < body.getBoundingClientRect().top) body.scrollTop = 0;
        });
      }
    } finally {
      if (pending === controller) content.removeAttribute("aria-busy");
    }
  };
  // Keep the settings document mounted on close, including any unsaved settings input.
  dialog.querySelector<HTMLButtonElement>("[data-home-model-close]")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("pointerdown", (event) => {
    backdrop = event.target === dialog;
  });
  dialog.addEventListener("click", (event) => {
    if (backdrop && event.target === dialog) dialog.close();
  });
  retry.addEventListener("click", () => void load());
  back.addEventListener("click", () => void load("/settings/models"));
  const openSettings = (href: unknown) => {
    if (typeof href !== "string") return false;
    let url;
    try {
      url = new URL(href, location.origin);
    } catch {
      return false;
    }
    if (url.origin !== location.origin) return false;
    const path = movedSettingsPath(url.pathname, url.searchParams) ?? url.pathname;
    if (!["/settings/models", "/settings/connections", "/settings/subscription"].includes(path)) return false;
    if (!dialog.open) dialog.showModal();
    void load(path + keptQuery(url.search, path));
    return true;
  };
  document.addEventListener("molis-work:open-settings-path", (event) => {
    if (openSettings((event as CustomEvent<{ href?: string }>).detail?.href)) event.preventDefault?.();
  });
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    if (openSettings(link.href)) event.preventDefault();
  });
}
