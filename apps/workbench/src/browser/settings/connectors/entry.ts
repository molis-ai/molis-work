import { mountConnectionItems } from "../../service-connection-item.js";
import type { SettingsPage } from "../page.js";
import { createConnectionPage, type Notice } from "./page.js";
import { bindAuthorization } from "./authorization.js";
import { bindAccounts } from "./accounts.js";
import { bindSwitching } from "./switch.js";
import { bindDrafts } from "./drafts.js";
import { bindTools } from "./tools.js";

interface Pending {
  service: string;
  method: string;
  authorizationId: string;
  expires: number;
  replaces?: string;
  id?: string;
  url?: string;
}

export function mount(box: HTMLElement, page: SettingsPage) {
  if (box.dataset.connectorsBound === "1") return;
  box.dataset.connectorsBound = "1";
  mountConnectionItems(box);
  const context = createConnectionPage(box, page, mount);
  const watchConnection = bindAuthorization(context);
  bindAccounts(context);
  const offerReplacement = bindSwitching(context);
  bindDrafts(context);
  bindTools(context);
  const {
    click,
    openService,
    perform,
    api,
    output,
    recheck,
    recalled,
    remember,
    noticeKey,
    stateKey,
    reload,
    panelFor,
    glue,
    reveal,
    expand,
  } = context;
  const search = box.querySelector<HTMLInputElement>("[data-connectors-search]");
  const filter = () => {
    const query = search!.value.trim().toLocaleLowerCase();
    let total = 0;
    box.querySelectorAll<HTMLElement>("[data-connector-subgroup]").forEach((group) => {
      let count = 0;
      group.querySelectorAll<HTMLElement>("[data-connector-search]").forEach((item) => {
        item.hidden = !item.dataset.connectorSearch!.includes(query);
        if (!item.hidden) count++;
      });
      group.hidden = !count;
      total += count;
    });
    box.querySelector<HTMLElement>("[data-connectors-no-results]")!.hidden = total > 0;
  };
  search?.addEventListener("input", filter);
  // 按服务／按用途 (§13.7 ①B): both views are drawn; the switch shows one. A 要先连 mark in the use view opens that service's row.
  const views = [...box.querySelectorAll<HTMLElement>("[data-connectors-view]")];
  const showView = (which: string) => {
    views.forEach((button) => {
      const on = button.dataset.connectorsView === which;
      button.classList.toggle("is-current", on);
      button.setAttribute("aria-pressed", String(on));
    });
    box.querySelectorAll<HTMLElement>("[data-connectors-by-service]").forEach((node) => {
      node.hidden = which !== "service";
    });
    const uses = box.querySelector<HTMLElement>("[data-connectors-uses]");
    if (uses) uses.hidden = which !== "use";
  };
  views.forEach((button) => button.addEventListener("click", () => showView(button.dataset.connectorsView!)));
  box.querySelectorAll<HTMLElement>("[data-connectors-uses] .connection-uses__go").forEach((link) =>
    link.addEventListener("click", (event) => {
      event.preventDefault();
      showView("service");
      openService(link.getAttribute("href")!.slice("#connector-".length));
    }),
  );
  box.querySelector<HTMLElement>("[data-connectors-reset]")?.addEventListener("click", () => {
    search!.value = "";
    filter();
    search!.focus();
  });
  click("[data-connector-open]", (button) => openService(button.dataset.connectorOpen!));
  const slots = box.querySelector<HTMLElement>("[data-plugin-slots]");
  slots?.querySelectorAll<HTMLSelectElement>("[data-plugin-slot-account]").forEach((select) =>
    select.addEventListener("change", () => {
      const row = select.closest<HTMLElement>("[data-plugin-slot]")!,
        result = row.querySelector<HTMLElement>("[data-plugin-slot-result]")!;
      perform(
        select,
        result,
        async () => {
          await api(slots.dataset.pluginSlots!, { ...JSON.parse(row.dataset.pluginSlot!), connection_id: select.value || null });
          select.dataset.saved = select.value;
          const reconnect = select.selectedOptions[0]?.hasAttribute("data-needs-reconnect");
          select.querySelectorAll<HTMLOptionElement>("[data-needs-reconnect]").forEach((option) => {
            option.disabled = option.value !== select.value;
          });
          output(
            result,
            globalThis.t.text(
              reconnect
                ? "workbench.connectors-settings.binding-saved-reconnect-account-confirm-its-site-before"
                : select.value
                  ? "workbench.connectors-settings.saved-plugin-s-requests-now-use-account"
                  : "tenant" in select.dataset
                    ? "workbench.connectors-settings.removed-plugin-can-no-longer-send-requests-service"
                    : "workbench.connectors-settings.removed-plugin-s-requests-now-carry-no-credentials",
            ),
          );
        },
        () => {
          select.value = select.dataset.saved || "";
        },
      );
    }),
  );
  box.querySelectorAll<HTMLElement>("[data-connection-retry-at]").forEach(recheck);
  const params = page.address().searchParams;
  const id = box.dataset.openConnector || params.get("connector") || "";
  const notice = recalled<Notice & { service: string }>(noticeKey);
  const opened = id ? openService(id, !notice) : null;
  click("[data-setup-cancel]", (button) =>
    perform(button, box.querySelector<HTMLElement>("[data-connector-feedback]")!, async () => {
      await api("authorizations/" + box.dataset.setupId, undefined, "DELETE");
      await reload(id);
    }),
  );
  if (notice && panelFor(notice.service)) {
    const panel = panelFor(notice.service)!,
      feedback = panel.querySelector<HTMLElement>("[data-connector-feedback]")!,
      offered = notice.replaces && !box.dataset.setupId && offerReplacement(panel, notice.id, notice.replaces);
    openService(notice.service, false);
    output(
      feedback,
      box.dataset.setupId
        ? glue(feedback.textContent, notice.message)
        : glue(
            notice.message,
            offered ? globalThis.t.text("workbench.connectors-settings.below-can-move-what-used-old-connection-new") : "",
          ),
    );
    remember(noticeKey, null);
    if (!offered)
      requestAnimationFrame(() => {
        reveal(feedback);
        feedback.focus?.({ preventScroll: true });
      });
  } else if (opened && box.dataset.openConnector)
    requestAnimationFrame(() => opened.querySelector<HTMLElement>("[data-connection-toggle]")?.focus({ preventScroll: true }));
  box.querySelectorAll<HTMLAnchorElement>("[data-connector-next-link]").forEach((link) => {
    const project = params.get("project") || /^\/projects\/([^/]+)/.exec(location.pathname)?.[1];
    const plugin = link.dataset.connectorNextLink;
    const next = new URL(link.getAttribute("href")!, location.origin);
    if (project && plugin) {
      next.pathname = "/projects/" + encodeURIComponent(project) + "/";
      next.searchParams.set("openPlugin", plugin);
      if (link.dataset.connectorProjectLabel) link.textContent = link.dataset.connectorProjectLabel;
    } else if (project && next.pathname.startsWith("/settings/")) next.searchParams.set("project", project);
    link.href = next.pathname + next.search;
  });
  const preparedWait = box.querySelector<HTMLElement>("[data-pending-setup]");
  if (preparedWait) {
    watchConnection(preparedWait, undefined, null, Number(preparedWait.dataset.setupExpires), preparedWait.dataset.pendingSetup!);
    return;
  }
  const pending = recalled<Pending>(stateKey);
  if (pending?.authorizationId && pending.expires > Date.now()) {
    const area = panelFor(pending.service)?.querySelector<HTMLElement>('[data-protocol="' + pending.method + '"]');
    if (area) {
      openService(pending.service, false);
      expand(area);
      if (typeof pending.replaces === "string") area.dataset.replaces = pending.replaces;
      watchConnection(area, pending.id, pending.url || null, pending.expires, pending.authorizationId);
    }
  } else if (pending) remember(stateKey, null);
}
