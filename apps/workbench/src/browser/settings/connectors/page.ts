import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import { setConnectionItemOpen, updateConnectionProgress, type ConnectionProgressState } from "../../service-connection-item.js";
import type { SettingsPage } from "../page.js";
import type { connectorSwitchLeft } from "../../../scripts/connector-replacement.js";

export type SwitchReport = Parameters<typeof connectorSwitchLeft>[0];
export type UsageRead = { usages?: Parameters<typeof connectorSwitchLeft>[1]; issues?: string[] };
export type Field = HTMLInputElement | HTMLSelectElement;
type StateMark = HTMLElement & { molisBefore?: HTMLElement };
type Action = (area: HTMLElement, button: HTMLButtonElement) => Promise<void>;
type Control = HTMLButtonElement | HTMLSelectElement | HTMLInputElement;
export interface Notice {
  id?: string;
  message: string;
  replaces?: string;
}
export interface Connected {
  connection?: { connection_id: string };
  connection_id?: string;
  connectionId?: string;
}
export interface Protocol {
  service_id: string;
  display_name: string;
  settings: Record<string, string>;
  connection_id?: string;
  additional_scopes?: string[];
  setup_id?: string;
  client_id?: string;
  redirect_uri?: string;
  [field: string]: unknown;
}

export type ConnectionPage = ReturnType<typeof createConnectionPage>;
export function createConnectionPage(
  box: HTMLElement,
  page: SettingsPage,
  rebind: (next: HTMLElement, page: SettingsPage) => void,
) {
  let waiting: { authorizationId: string; stop(): void } | null = null;
  function stopWaiting() {
    waiting?.stop();
    waiting = null;
    remember(stateKey, null);
  }
  const click = (selector: string, handler: (button: HTMLButtonElement) => void) =>
    box.querySelectorAll<HTMLButtonElement>(selector).forEach((node) => node.addEventListener("click", () => handler(node)));
  const standalone = () => !page.own || location.pathname.startsWith("/settings/");
  const byData = (selector: string, key: string, value: string) =>
    [...box.querySelectorAll<HTMLElement>(selector)].find((node) => node.dataset[key] === value);
  const panelFor = (id: string) => byData("[data-connector-detail]", "connectorDetail", id);
  const itemFor = (id: string) => byData("[data-connector-item]", "connectorItem", id);
  const rowFor = (id: string) => byData("[data-connection-row]", "connectionRow", id);
  const stateKey = "molis-connectors-pending";
  const noticeKey = "molis-connectors-notice";
  const draftKey = (service: string) => "molis-connectors-draft:" + service;
  const remember = (key: string, value: unknown) => {
    try {
      value ? sessionStorage.setItem(key, JSON.stringify(value)) : sessionStorage.removeItem(key);
    } catch {
      /* Ignore sessionStorage write failure for connector draft state. */
    }
  };
  const recalled = <T>(key: string): T | null => {
    try {
      return JSON.parse(sessionStorage.getItem(key) || "null");
    } catch {
      return null;
    }
  };
  // Sentences the page puts side by side: Chinese runs them on, other languages leave a space; the dictionary's words carry none.
  const glue = (...parts: (string | null)[]) =>
    parts
      .filter((part): part is string => Boolean(part))
      .reduce(
        (first, second) => (first ? globalThis.t.text("workbench.connectors-settings.sentence-pair", { first, second }) : second),
        "",
      );
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Small helpers the page uses often: bring a part into view, the service a node is in, and a new element.
  const reveal = (node?: Element | null) => node?.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
  const itemOf = (node: Element) => node?.closest<HTMLElement>("[data-connector-item]")!,
    detailOf = (node: Element) => node?.closest<HTMLElement>("[data-connector-detail]")!;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.createElement(tag);
  // A connection or an authorization this page finished: the workbench's return trip reads it back and, when it is met, takes the
  // person back (specs/draft-and-return §2.5, R4). Only the settings section in the workbench has a page that hears it.
  const settled = () => {
    void page.saved?.("connection");
    void page.saved?.("setup");
  };
  const busy = (node: Control | null, on: boolean) => {
    if (node) {
      node.disabled = on;
      node.setAttribute("aria-busy", String(on));
    }
  };
  // A result box is shown in place and read out once through the page's one announcer; the box itself is not a live region.
  const say = (message: string | null, urgent = false) => {
    if (message) window.molisAnnounce?.(message, { urgent });
  };
  const output = (node: HTMLElement, message: string, error = false, details?: unknown) => {
    if (!node) return;
    node.hidden = false;
    node.dataset.tone = error ? "error" : "success";
    const text = make("p");
    text.textContent = message;
    node.replaceChildren(text);
    say(message, error);
    if (details !== undefined) {
      const fold = make("details");
      const summary = make("summary");
      summary.textContent = globalThis.t.text("workbench.connectors-settings.technical-details");
      const pre = make("pre");
      pre.className = "settings-connection-output";
      pre.textContent = typeof details === "string" ? details : JSON.stringify(details, null, 2);
      fold.append(summary, pre);
      node.append(fold);
    }
  };
  const fail = (node: HTMLElement, error: unknown) => {
    if (!node) return;
    output(node, "", true);
    const text = node.querySelector("p")!;
    molisWorkRequest.show(text, error, globalThis.t.text("workbench.connectors-settings.that-didn-t-finish-please-retry"));
    say(text.textContent, true);
  };
  const api = <T>(path: string, body: unknown, method: UiRequestInit["method"] = "POST", timeout = 45000) =>
    molisWorkRequest<T>("/api/settings/connectors/" + path, {
      method,
      body,
      signal: AbortSignal.timeout(timeout),
      fallback: globalThis.t.text("workbench.connectors-settings.can-t-reach-service-right-now-please-retry"),
    });
  const template = (name: string) =>
    box
      .querySelector<HTMLTemplateElement>('[data-connector-template="' + name + '"]')
      ?.content.firstElementChild?.cloneNode(true) as StateMark | undefined;
  const pageUrl = (id: string) => {
    const next = new URL("/settings/connections", location.origin);
    const project = page.address().searchParams.get("project");
    if (project) next.searchParams.set("project", project);
    if (id) next.searchParams.set("connector", id);
    if (box.dataset.setupId) next.searchParams.set("setup", box.dataset.setupId);
    return next.pathname + next.search;
  };
  // Who uses an account: read once when its service opens, shared with the offer after a new login (N42～N56); a switch reads again.
  const usagesRead = new Map<string, Promise<UsageRead>>();
  const usagesOf = (id: string, fresh = false) => {
    if (fresh || !usagesRead.has(id))
      usagesRead.set(
        id,
        api<UsageRead>("connections/" + encodeURIComponent(id) + "/usages", undefined, "GET").catch((error) => {
          usagesRead.delete(id);
          throw error;
        }),
      );
    return usagesRead.get(id)!;
  };
  const loadUsages = (item: HTMLElement) =>
    item.querySelectorAll<HTMLElement>("[data-connection-usages]:not([data-loaded])").forEach(async (node) => {
      node.dataset.loaded = "1";
      try {
        const read = await usagesOf(node.dataset.connectionUsages!);
        const titles = (read.usages || []).map((usage) => usage.title).filter(Boolean),
          issues = read.issues || [];
        node.textContent =
          titles.length > 2
            ? globalThis.t.text("workbench.connectors-settings.list-more-count", {
                list: globalThis.listArg(titles.slice(0, 2)),
                count: titles.length,
              })
            : titles.length
              ? globalThis.format.list.text(titles)
              : issues.length
                ? globalThis.t.text("workbench.connectors-settings.couldn-t-check-everywhere")
                : globalThis.t.text("workbench.connectors-settings.nothing-uses-yet");
        node.title = [...titles, ...issues].join("\n");
      } catch {
        node.textContent = globalThis.t.text("workbench.connectors-settings.cannot-be-read-now");
        delete node.dataset.loaded;
      }
    });
  // After a switch (done, failed or timed out: the service may have moved some uses anyway), every account of the service reads again.
  const rereadUsages = (item: HTMLElement) => {
    usagesRead.clear();
    if (!item) return;
    item.querySelectorAll<HTMLElement>("[data-connection-usages]").forEach((node) => delete node.dataset.loaded);
    loadUsages(item);
  };
  const openItem = (item: HTMLElement) => {
    setConnectionItemOpen(item, true);
    loadUsages(item);
  };
  const openService = (id: string, focus = true) => {
    const item = itemFor(id);
    if (!item) return null;
    openItem(item);
    if (standalone()) page.replace(new URL(pageUrl(id), location.origin));
    if (focus)
      requestAnimationFrame(() => {
        item.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" });
        item.querySelector<HTMLElement>("[data-connection-toggle]")?.focus({ preventScroll: true });
      });
    return item;
  };
  // The parts' program has toggled the row by now; an opened service reads its accounts' uses and becomes the address.
  box.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null,
      item = target?.closest<HTMLElement>("[data-connector-item], [data-connector-orphan]");
    if (
      !target ||
      !item ||
      !(
        target.closest<HTMLElement>("[data-connection-toggle]") ||
        target.closest<HTMLElement>(".settings-connection-row")?.parentElement === item
      )
    )
      return;
    if (item.dataset.open !== "true") return;
    // A connection whose service left the catalog is no service the page can open as the address, but its uses are read all the same.
    loadUsages(item);
    if (item.dataset.connectorItem && standalone()) page.replace(new URL(pageUrl(item.dataset.connectorItem), location.origin));
  });
  // The row's state while a connection runs in it, put back as it was if the person stops or the service refuses.
  const stateOf = (item: HTMLElement) =>
    item?.querySelector<StateMark>(":scope > .settings-connection-row > [data-connector-state]")!;
  const showState = (item: HTMLElement, name: string) => {
    const now = stateOf(item),
      next = template(name);
    if (!now || !next) return;
    next.setAttribute("data-connector-state", "");
    next.molisBefore = now.molisBefore || now;
    now.replaceWith(next);
  };
  const restoreState = (item: HTMLElement) => {
    const now = stateOf(item);
    if (now?.molisBefore) now.replaceWith(now.molisBefore);
  };
  // The steps of a login or a key, drawn once from the page's template just above the place its results are said.
  const step = (area: HTMLElement, kind: string, at: number, state: ConnectionProgressState) => {
    let node: HTMLElement | null | undefined = area.querySelector<HTMLElement>("[data-connection-progress]");
    if (!node) {
      node = template("progress-" + kind);
      if (!node) return;
      (area.querySelector<HTMLElement>("[data-protocol-result]") || area.lastElementChild!).before(node);
    }
    updateConnectionProgress(node, { at, state });
  };
  const checkTime = (at: string) => (at ? globalThis.format.date(at, "datetime") : "");
  const recheck = (node: HTMLElement) => {
    const at = Date.parse(node.dataset.connectionRetryAt || ""),
      button = node.closest<HTMLElement>("[data-connection-row]")?.querySelector<HTMLButtonElement>("[data-connection-check]")!;
    if (!button || !(at > Date.now())) return;
    setTimeout(
      () => {
        if (box.isConnected && !button.disabled) button.click();
      },
      Math.min(at - Date.now(), 3600000) + 500,
    );
  };
  const reach = (id: string, kind: string, at: string) => {
    const node = rowFor(id)?.querySelector<HTMLElement>("[data-connection-state]")!,
      mark = template("reach-" + kind);
    if (!node || !mark) return;
    const label = mark.lastElementChild!;
    label.textContent = label.textContent!.replace("{time}", checkTime(at));
    node.replaceChildren(mark);
    if (kind === "limited") {
      node.dataset.connectionRetryAt = at;
      recheck(node);
    } else delete node.dataset.connectionRetryAt;
  };
  const reload = async (id: string, notice?: Notice) => {
    stopWaiting();
    if (notice) {
      remember(noticeKey, { service: id, ...notice });
      remember(draftKey(id), null);
    }
    let locale, html;
    do {
      locale = document.documentElement.dataset.uiLanguageTag;
      html = await molisWorkRequest<string>(pageUrl(id), {
        as: "text",
        headers: { Accept: "text/html" },
        signal: AbortSignal.timeout(45000),
        fallback: globalThis.t.text("workbench.connectors-settings.connection-was-updated-but-page-couldn-t-refresh"),
      });
      if (!box.isConnected) return;
    } while (locale !== document.documentElement.dataset.uiLanguageTag);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const next = doc.querySelector<HTMLElement>("[data-connectors-settings]");
    if (!next) throw new Error(globalThis.t.text("workbench.connectors-settings.page-couldn-t-refresh-reopen-service-connections"));
    next.dataset.openConnector = id;
    page.replaced?.(box, next);
    box.replaceWith(next);
    rebind(next, page);
  };
  const completed = (result: Connected, service: string, message: string, replaces?: string) =>
    reload(service, {
      id: result.connection?.connection_id || result.connectionId || result.connection_id,
      message,
      ...(replaces ? { replaces } : {}),
    });
  const resultFor = (area: HTMLElement) => area.querySelector<HTMLElement>("[data-protocol-result]")!;
  const perform = async (button: Control | null, result: HTMLElement, run: () => Promise<void>, undo?: () => void) => {
    busy(button, true);
    try {
      await run();
    } catch (error) {
      undo?.();
      fail(result, error);
    } finally {
      busy(button, false);
    }
  };
  const action = (selector: string, scope: string, result: string, run: Action) =>
    click(selector, (button) => {
      const area = button.closest<HTMLElement>(scope)!;
      return perform(button, area.querySelector<HTMLElement>(result)!, () => run(area, button));
    });
  const protocolAction = (selector: string, run: Action) => action(selector, "[data-protocol]", "[data-protocol-result]", run);
  const connectionAction = (selector: string, run: Action) =>
    action(selector, "[data-connection-scope]", "[data-connection-result]", run);
  const connectionPath = (id: string) => "connections/" + encodeURIComponent(id);
  const serviceName = (panel: HTMLElement) =>
    (
      itemOf(panel)?.querySelector<HTMLElement>(".settings-connection-row__identity strong") || panel.querySelector("h2")!
    )?.textContent!.trim() || panel.dataset.connectorDetail!;
  const nameFor = (panel: HTMLElement) =>
    panel.querySelector<HTMLInputElement>("[data-connector-new-name]")?.value.trim() || serviceName(panel);
  // A name the page put in for logging in again goes once that login is no longer the one being started, unless the person changed it.
  const unname = (scope: HTMLElement) =>
    scope.querySelectorAll<HTMLInputElement>("[data-connector-new-name][data-prefilled]").forEach((input) => {
      if (input.value === input.dataset.prefilled) input.value = "";
      delete input.dataset.prefilled;
    });
  const protocolBody = (area: HTMLElement) => {
    const body: Protocol = { service_id: area.dataset.protocolService!, display_name: nameFor(detailOf(area)), settings: {} };
    if (area.dataset.connectionId || box.dataset.setupConnection)
      body.connection_id = area.dataset.connectionId || box.dataset.setupConnection;
    if (area.dataset.addScope && area.dataset.connectionId) body.additional_scopes = [area.dataset.addScope];
    if (box.dataset.setupId) body.setup_id = box.dataset.setupId;
    area.querySelectorAll<Field>("[data-protocol-field]").forEach((input) => {
      const key = input.dataset.protocolField!;
      if (key.startsWith("setting:")) body.settings[key.slice(8)] = input.value.trim();
      else body[key] = input.value.trim();
    });
    return body;
  };
  const validate = (area: HTMLElement) =>
    [...area.querySelectorAll<HTMLInputElement>("input[required]")].every(
      (input) => input.checkValidity() || (input.reportValidity(), false),
    );
  const expand = (node: HTMLElement) => {
    for (let p: HTMLElement | null = node; p && p !== box; p = p.parentElement) {
      if (p.tagName === "DETAILS") (p as HTMLDetailsElement).open = true;
      if (p.matches("[data-connector-item]")) openItem(p);
    }
  };
  return {
    box,
    page,
    click,
    byData,
    panelFor,
    stateKey,
    noticeKey,
    draftKey,
    remember,
    recalled,
    glue,
    reveal,
    itemOf,
    detailOf,
    make,
    settled,
    stopWaiting,
    wait(session: NonNullable<typeof waiting>) {
      waiting = session;
    },
    isWaiting: () => Boolean(waiting),
    busy,
    say,
    output,
    fail,
    api,
    template,
    usagesOf,
    rereadUsages,
    openService,
    showState,
    restoreState,
    step,
    recheck,
    reach,
    reload,
    completed,
    resultFor,
    perform,
    protocolAction,
    connectionAction,
    connectionPath,
    nameFor,
    unname,
    protocolBody,
    validate,
    expand,
  };
}
