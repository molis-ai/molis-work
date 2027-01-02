import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { UiRequestFailure, UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import { createConnectorAuthorizationMonitor as createAuthorizationMonitor } from "../../../scripts/settings-helpers.js";
import type { connectorSwitchLeft } from "../../../scripts/settings-helpers.js";
import { updateConnectionProgress, type ConnectionProgressState } from "../../service-connection-item.js";
import type { SettingsPage } from "../elements.js";

export type SwitchReport = Parameters<typeof connectorSwitchLeft>[0];
export type UsageRead = { usages?: Parameters<typeof connectorSwitchLeft>[1]; issues?: string[] };
export type Field = HTMLInputElement | HTMLSelectElement;
type Action = (area: HTMLElement, button: HTMLButtonElement) => Promise<void>;
type Control = HTMLButtonElement | HTMLSelectElement | HTMLInputElement;
type AuthorizationState = Awaited<ReturnType<Parameters<typeof createAuthorizationMonitor>[0]["read"]>>;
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

const connectorRemember = (key: string, value: unknown) => {
  try {
    value ? sessionStorage.setItem(key, JSON.stringify(value)) : sessionStorage.removeItem(key);
  } catch {
    /* Ignore sessionStorage write failure for connector draft state. */
  }
};
const connectorRecalled = <T>(key: string): T | null => {
  try {
    return JSON.parse(sessionStorage.getItem(key) || "null");
  } catch {
    return null;
  }
};
const connectorGlue = (...parts: (string | null)[]) =>
  parts
    .filter((part): part is string => Boolean(part))
    .reduce(
      (first, second) => (first ? globalThis.t.text("workbench.connectors-settings.sentence-pair", { first, second }) : second),
      "",
    );
const connectorMake = <K extends keyof HTMLElementTagNameMap>(tag: K) => document.createElement(tag);
const connectorBusy = (node: Control | null, on: boolean) => {
  if (node) {
    node.disabled = on;
    node.setAttribute("aria-busy", String(on));
  }
};
const connectorSay = (message: string | null, urgent = false) => {
  if (message) window.molisAnnounce?.(message, { urgent });
};
const connectorApi = <T>(path: string, body: unknown, method: UiRequestInit["method"] = "POST", signal?: AbortSignal) =>
  molisWorkRequest<T>("/api/settings/connectors/" + path, {
    method,
    body,
    ...(signal ? { signal } : {}),
    fallback: globalThis.t.text("workbench.connectors-settings.can-t-reach-service-right-now-please-retry"),
  });
const connectorOutput = (node: HTMLElement, message: string, error = false, details?: unknown) => {
  if (!node) return;
  node.hidden = false;
  node.dataset.tone = error ? "error" : "success";
  const text = connectorMake("p");
  text.textContent = message;
  node.replaceChildren(text);
  connectorSay(message, error);
  if (details !== undefined) {
    const fold = connectorMake("details");
    const summary = connectorMake("summary");
    summary.textContent = globalThis.t.text("workbench.connectors-settings.technical-details");
    const pre = connectorMake("pre");
    pre.className = "settings-connection-output";
    pre.textContent = typeof details === "string" ? details : JSON.stringify(details, null, 2);
    fold.append(summary, pre);
    node.append(fold);
  }
};
const connectorFail = (node: HTMLElement, error: unknown) => {
  if (!node) return;
  connectorOutput(node, "", true);
  const text = node.querySelector("p")!;
  molisWorkRequest.show(text, error, globalThis.t.text("workbench.connectors-settings.that-didn-t-finish-please-retry"));
  connectorSay(text.textContent, true);
};
/** Who uses a connection, in words: the first two and how many in all, and whether some places could not be asked. */
const connectorUsageWords = (read: UsageRead) => {
  const titles = (read.usages || []).flatMap((usage) => usage.title || []), partly = Boolean(read.issues?.length);
  const uses = titles.length > 2
    ? globalThis.t.text("workbench.connectors-settings.list-more-count", { list: globalThis.listArg(titles.slice(0, 2)), count: titles.length })
    : globalThis.format.list.text(titles);
  const words = !titles.length
    ? globalThis.t.text(partly ? "workbench.connectors-settings.couldn-t-check-everywhere" : "workbench.connectors-settings.nothing-uses-yet")
    : partly ? globalThis.t.text("workbench.connection-lines.uses-partly", { uses }) : uses;
  return { uses, words, partly, titles };
};
function createUsageLoader(box: HTMLElement) {
  const usagesRead = new Map<string, Promise<UsageRead>>();
  const usagesOf = (id: string, fresh = false) => {
    const cached = usagesRead.get(id);
    if (!fresh && cached) return cached;
    const pending = connectorApi<UsageRead>("connections/" + encodeURIComponent(id) + "/usages", undefined, "GET");
    usagesRead.set(id, pending);
    void pending.catch(() => { if (usagesRead.get(id) === pending) usagesRead.delete(id); });
    return pending;
  };
  const displayUsages = async (id: string) => {
    const pending = usagesOf(id);
    const read = await pending;
    return usagesRead.get(id) === pending ? read : null;
  };
  const forgetUsages = (id: string) => {
    usagesRead.delete(id);
    const node = box.querySelector<HTMLElement>(`[data-connection-usages="${CSS.escape(id)}"]`);
    if (node) {
      delete node.dataset.loaded;
      node.removeAttribute("title");
      node.textContent = globalThis.t.text("workbench.settings-connector-account.read-when-opened");
    }
  };
  const loadUsages = (item: HTMLElement) =>
    item.querySelectorAll<HTMLElement>("[data-connection-usages]:not([data-loaded])").forEach(async (node) => {
      node.dataset.loaded = "1";
      try {
        const read = await displayUsages(node.dataset.connectionUsages!);
        if (!read) return;
        const { words, titles } = connectorUsageWords(read);
        node.textContent = words;
        node.title = [...titles, ...(read.issues || [])].join("\n");
      } catch {
        if (usagesRead.has(node.dataset.connectionUsages!)) return;
        node.textContent = globalThis.t.text("workbench.connectors-settings.cannot-be-read-now");
        delete node.dataset.loaded;
      }
    });
  const rereadUsages = (item: HTMLElement) => {
    if (!item) return;
    // Other services can still be waiting for their first read.
    item.querySelectorAll<HTMLElement>("[data-connection-usages]").forEach((node) => {
      usagesRead.delete(node.dataset.connectionUsages!);
      delete node.dataset.loaded;
    });
    loadUsages(item);
  };
  return { usagesOf, displayUsages, loadUsages, rereadUsages, forgetUsages };
}

/** The page as the Host draws it now, in the language it is shown in. */
async function readConnectorPage(box: HTMLElement, url: string, updated = false): Promise<HTMLElement | null> {
  let locale, html;
  do {
    locale = document.documentElement.dataset.uiLanguageTag;
    html = await molisWorkRequest<string>(url, {
      as: "text",
      headers: { Accept: "text/html" },
      fallback: globalThis.t.text(updated ? "workbench.connectors-settings.connection-was-updated-but-page-couldn-t-refresh"
        : "workbench.connectors-settings.page-couldn-t-refresh-reopen-service-connections"),
    });
    if (!box.isConnected) return null;
  } while (locale !== document.documentElement.dataset.uiLanguageTag);
  const next = new DOMParser().parseFromString(html, "text/html").querySelector<HTMLElement>("[data-connectors-settings]");
  if (!next) throw new Error(globalThis.t.text("workbench.connectors-settings.page-couldn-t-refresh-reopen-service-connections"));
  return next;
}
async function reloadConnectorPage(
  box: HTMLElement,
  page: SettingsPage,
  pageUrl: (id: string) => string,
  noticeKey: string,
  draftKey: (service: string) => string,
  stopWaiting: () => void,
  rebind: (next: HTMLElement, page: SettingsPage) => void,
  id: string,
  notice?: Notice,
  fresh?: HTMLElement,
) {
  stopWaiting();
  if (notice) {
    connectorRemember(noticeKey, { service: id, ...notice });
    connectorRemember(draftKey(id), null);
  }
  const next = fresh ?? await readConnectorPage(box, pageUrl(id), Boolean(notice));
  if (!next) return;
  next.dataset.openConnector = id;
  page.replaced?.(box, next);
  box.replaceWith(next);
  rebind(next, page);
}

export type ConnectionPage = ReturnType<typeof createConnectionPage>;
export function createConnectionPage(
  box: HTMLElement,
  page: SettingsPage,
  rebind: (next: HTMLElement, page: SettingsPage) => void,
) {
  let waiting: { authorizationId: string; stop(): void } | null = null;
  const stateKey = "molis-connectors-pending";
  const noticeKey = "molis-connectors-notice";
  const draftKey = (service: string) => "molis-connectors-draft:" + service;
  function stopWaiting() {
    waiting?.stop();
    waiting = null;
    connectorRemember(stateKey, null);
  }
  const click = (selector: string, handler: (button: HTMLButtonElement) => void) =>
    box.querySelectorAll<HTMLButtonElement>(selector).forEach((node) => node.addEventListener("click", () => handler(node)));
  const standalone = () => !page.own || location.pathname.startsWith("/settings/");
  const byData = (selector: string, key: string, value: string) =>
    [...box.querySelectorAll<HTMLElement>(selector)].find((node) => node.dataset[key] === value);
  const itemFor = (id: string) => byData("[data-connector-item]", "connectorItem", id);
  // The box has its own form for a typed address, so a service's own part is looked for first.
  const panelFor = (id: string) => itemFor(id)?.querySelector<HTMLElement>("[data-connector-detail]") ?? byData("[data-connector-detail]", "connectorDetail", id);
  const rowFor = (id: string) => byData("[data-connection-row]", "connectionRow", id);
  const reveal = (node?: Element | null) => node?.scrollIntoView({ block: "center", behavior: isCraftStill() ? "auto" : "smooth" });
  const itemOf = (node: Element) => node?.closest<HTMLElement>("[data-connector-item]")!;
  const detailOf = (node: Element) => node?.closest<HTMLElement>("[data-connector-detail]")!;
  const settled = () => { void page.saved?.("connection"); void page.saved?.("setup"); };
  const template = (name: string) =>
    box
      .querySelector<HTMLTemplateElement>('[data-connector-template="' + name + '"]')
      ?.content.firstElementChild?.cloneNode(true) as HTMLElement | undefined;
  const pageUrl = (id: string) => {
    const next = new URL("/settings/connections", location.origin);
    const project = page.address().searchParams.get("project");
    if (project) next.searchParams.set("project", project);
    if (id) next.searchParams.set("connector", id);
    if (box.dataset.setupId) next.searchParams.set("setup", box.dataset.setupId);
    return next.pathname + next.search;
  };
  const leaveService = () => {
    if (standalone() && box.isConnected && page.address().searchParams.has("connector"))
      page.replace(new URL(pageUrl(""), location.origin), { history: "replace" });
  };
  const usages = createUsageLoader(box);
  // A connected service is a dialog over the page; one with no account yet has its way to connect under the box.
  const openItem = (item: HTMLElement) => {
    if (item instanceof HTMLDialogElement) {
      // The workbench can finish restoring a settings tab after the project has taken focus.
      // Even an invisible modal would prevent clicks on the project.
      if (box.closest("[hidden]")) return;
      if (!item.open) item.showModal();
    } else {
      box.querySelectorAll<HTMLElement>("[data-box-flows] > [data-connector-item]").forEach((flow) => { flow.hidden = flow !== item; });
      box.dispatchEvent(new CustomEvent("connection-flow", { detail: item.dataset.connectorItem }));
    }
    usages.loadUsages(item);
  };
  /** `only`: the one account the person came for; the service's other accounts wait behind it. */
  const openService = (id: string, focus = true, only?: string) => {
    const item = itemFor(id);
    if (!item) return null;
    item.querySelectorAll<HTMLElement>("[data-connection-scope]").forEach((scope) => { scope.hidden = Boolean(only) && scope.dataset.connectionScope !== only; });
    openItem(item);
    if (standalone()) page.replace(new URL(pageUrl(id), location.origin));
    if (focus && !(item instanceof HTMLDialogElement))
      requestAnimationFrame(() => {
        if (item.hidden || !item.isConnected) return;
        item.scrollIntoView({ block: "start", behavior: isCraftStill() ? "auto" : "smooth" });
        item.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
      });
    return item;
  };
  box.querySelectorAll<HTMLDialogElement>("dialog").forEach((dialog) => dialog.addEventListener("close", () => {
    if (dialog.dataset.connectorItem) leaveService();
  }));
  const step = (area: HTMLElement, kind: string, at: number, state: ConnectionProgressState) => {
    let node: HTMLElement | null | undefined = area.querySelector<HTMLElement>("[data-connection-progress]");
    if (!node) {
      node = template("progress-" + kind);
      if (!node) return;
      (area.querySelector<HTMLElement>("[data-protocol-result]") || area.lastElementChild!).before(node);
    }
    updateConnectionProgress(node, { at, state });
  };
  const recheck = (node: HTMLElement) => {
    const retry = node.dataset.connectionRetryAt, at = Date.parse(retry || "");
    const button = node.closest<HTMLElement>("[data-connection-row]")?.querySelector<HTMLButtonElement & { molisRecheck?: ReturnType<typeof setTimeout> }>("[data-connection-check]");
    if (!button || !(at > Date.now())) return;
    clearTimeout(button.molisRecheck);
    button.molisRecheck = setTimeout(() => {
      if (node.isConnected && button.isConnected && !button.disabled && node.dataset.connectionRetryAt === retry) button.click();
    }, Math.min(at - Date.now(), 3600000) + 500);
  };
  const reach = (id: string, kind: string, at: string) => {
    const node = rowFor(id)?.querySelector<HTMLElement>("[data-connection-state]")!;
    const mark = template("reach-" + kind);
    if (!node || !mark) return;
    const label = mark.lastElementChild!;
    const time = at ? globalThis.format.date(at, "datetime") : "";
    if (kind === "connected") {
      label.textContent = time
        ? globalThis.t.text("workbench.settings-connectors.reachable-checked-time", { time })
        : globalThis.t.text("workbench.settings-connector-account.reachable");
    } else if (kind === "limited") {
      label.textContent = time
        ? globalThis.t.text("workbench.settings-connectors.rate-limited-service-checks-again-time", { time })
        : globalThis.t.text("workbench.settings-connector-account.check-failed");
    } else {
      label.textContent = time
        ? globalThis.t.text("workbench.settings-connectors.check-failed-time", { time })
        : globalThis.t.text("workbench.settings-connector-account.check-failed");
    }
    node.replaceChildren(mark);
    if (kind === "limited") { node.dataset.connectionRetryAt = at; recheck(node); }
    else delete node.dataset.connectionRetryAt;
    box.dispatchEvent(new CustomEvent("connection-checked", { detail: id }));
  };
  const readPage = (id: string) => readConnectorPage(box, pageUrl(id));
  const reload = (id: string, notice?: Notice, fresh?: HTMLElement) =>
    reloadConnectorPage(box, page, pageUrl, noticeKey, draftKey, stopWaiting, rebind, id, notice, fresh);
  const completed = (result: Connected, service: string, message: string, replaces?: string) =>
    reload(service, { id: result.connection?.connection_id || result.connectionId || result.connection_id, message, ...(replaces ? { replaces } : {}) });
  const resultFor = (area: HTMLElement) => area.querySelector<HTMLElement>("[data-protocol-result]")!;
  const perform = async (button: Control | null, result: HTMLElement, run: () => Promise<void>, undo?: () => void) => {
    connectorBusy(button, true);
    try { await run(); } catch (error) { undo?.(); connectorFail(result, error); } finally { connectorBusy(button, false); }
  };
  const action = (selector: string, scope: string, result: string, run: Action) =>
    click(selector, (button) => {
      const area = button.closest<HTMLElement>(scope)!;
      return perform(button, area.querySelector<HTMLElement>(result)!, () => run(area, button));
    });
  const serviceName = (panel: HTMLElement) =>
    itemOf(panel)?.querySelector("h2")?.textContent?.trim() || panel.querySelector("h2")?.textContent?.trim() || panel.dataset.connectorDetail!;
  const nameFor = (panel: HTMLElement) => panel.querySelector<HTMLInputElement>("[data-connector-new-name]")?.value.trim() || serviceName(panel);
  const unname = (scope: HTMLElement) =>
    scope.querySelectorAll<HTMLInputElement>("[data-connector-new-name][data-prefilled]").forEach((input) => {
      if (input.value === input.dataset.prefilled) input.value = "";
      delete input.dataset.prefilled;
    });
  const protocolBody = (area: HTMLElement) => {
    const body: Protocol = { service_id: area.dataset.protocolService!, display_name: nameFor(detailOf(area)), settings: {} };
    if (area.dataset.connectionId || box.dataset.setupConnection) body.connection_id = area.dataset.connectionId || box.dataset.setupConnection;
    if (area.dataset.connectionRevision && area.dataset.connectionId) body.expected_revision = area.dataset.connectionRevision;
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
    [...area.querySelectorAll<HTMLInputElement>("input[required]")].every((input) => input.checkValidity() || (input.reportValidity(), false));
  const expand = (node: HTMLElement) => {
    for (let p: HTMLElement | null = node; p && p !== box; p = p.parentElement) {
      if (p.tagName === "DETAILS") (p as HTMLDetailsElement).open = true;
      if (p.matches("[data-connector-item]")) openItem(p);
    }
  };
  // Filled in by the box, which owns the form a typed address is signed in with.
  const connectionAddress: { edit?(id: string): boolean } = {};
  return {
    connectionAddress, editAddress: (id: string) => connectionAddress.edit?.(id) ?? false,
    box, page, click, byData, panelFor, openItem, stateKey, noticeKey, draftKey, remember: connectorRemember, recalled: connectorRecalled, glue: connectorGlue,
    reveal, itemOf, detailOf, make: connectorMake, settled, stopWaiting, wait(session: NonNullable<typeof waiting>) { waiting = session; },
    busy: connectorBusy, say: connectorSay, output: connectorOutput, fail: connectorFail, api: connectorApi,
    template, ...usages, usageWords: connectorUsageWords, readPage, openService, leaveService, step, recheck, reach, reload, completed, resultFor, perform,
    protocolAction: (selector: string, run: Action) => action(selector, "[data-protocol]", "[data-protocol-result]", run),
    connectionAction: (selector: string, run: Action) => action(selector, "[data-connection-scope]", "[data-connection-result]", run),
    connectionPath: (id: string) => "connections/" + encodeURIComponent(id),
    nameFor, unname, protocolBody, validate, expand,
  };
}

const reserveBrowser = () => {
  if (globalThis.molisWorkOpenExternalUrl) return null;
  const popup = window.open("", "_blank");
  if (popup) {
    popup.opener = null;
    popup.document.title = globalThis.t.text("workbench.connectors-settings.opening-official-authorization-page");
    popup.document.body.textContent = globalThis.t.text("workbench.connectors-settings.preparing-sign-please-wait");
  }
  return popup;
};
const openAuthorization = async (url: string, popup: Window | null) => {
  const target = new URL(url);
  if ((target.protocol !== "https:" && !isLoopbackHttpUrl(target)) || target.username || target.password)
    throw new Error(globalThis.t.text("workbench.connectors-settings.service-returned-invalid-authorization-address-please-retry"));
  if (globalThis.molisWorkOpenExternalUrl) {
    await globalThis.molisWorkOpenExternalUrl(target.href);
    return true;
  }
  if (popup && !popup.closed) {
    popup.location.replace(target.href);
    return true;
  }
  return false;
};

function createWaitControls(
  context: ConnectionPage,
  area: HTMLElement,
  url: string | null,
  session: { authorizationId: string },
  poll: () => Promise<void>,
) {
  const { api, make, output, resultFor, stopWaiting, reload, fail } = context;
  const result = resultFor(area);
  output(result, globalThis.t.text("workbench.connectors-settings.waiting-sign-browser-after-sign-approve-ll-come"));
  const actions = make("div");
  actions.className = "settings-connector-actions";
  if (url) {
    const link = make("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = globalThis.t.text("workbench.connectors-settings.open-sign-page-again");
    link.className = "mw-btn mw-btn--secondary";
    actions.append(link);
  }
  const check = make("button");
  check.type = "button";
  check.className = "mw-btn mw-btn--secondary";
  check.textContent = globalThis.t.text("workbench.connectors-settings.i-ve-authorized-check-result");
  check.addEventListener("click", () => void poll());
  const cancel = make("button");
  cancel.type = "button";
  cancel.className = "mw-btn mw-btn--secondary";
  cancel.textContent = globalThis.t.text("workbench.connectors-settings.cancel-connection-request");
  cancel.addEventListener("click", async () => {
    try {
      if (session.authorizationId) await api("authorizations/" + session.authorizationId, undefined, "DELETE");
      stopWaiting();
      await reload(area.closest("[data-box-mcp]") ? "" : area.dataset.protocolService!);
    } catch (error) {
      fail(result, error);
    }
  });
  actions.append(check, cancel);
  result.append(actions);
}

function watchConnectorAuthorization(
  context: ConnectionPage,
  area: HTMLElement,
  id: string | undefined,
  url: string | null,
  expires = Date.now() + 600000,
  authorizationId: string,
) {
  const { box, api, stopWaiting, stateKey, remember, wait, output, make, busy, resultFor, reload, step, settled } = context;
  stopWaiting();
  const service = area.dataset.protocolService!;
  const replaces = area.dataset.replaces;
  remember(stateKey, { service, method: area.dataset.protocol, id, expires, authorizationId, url, ...(replaces ? { replaces } : {}) });
  const start = area.querySelector<HTMLButtonElement>("[data-protocol-start]")!;
  // The sign-in page is open now: what is left to do, and the way to cancel, are said with the result.
  area.dataset.waiting = "";
  busy(start, true);
  step(area, "login", 0, "running");
  const finish = () => { stopWaiting(); delete area.dataset.waiting; busy(start, false); };
  const notice = {
    id,
    message: globalThis.t.text("workbench.connectors-settings.signed-below-what-account-can-do-now"),
    ...(replaces ? { replaces } : {}),
  };
  const refreshFailed = (error: unknown, ended?: string) => {
    finish();
    const result = resultFor(area);
    const feedback = box.dataset.setupId && box.querySelector<HTMLElement>("[data-connector-feedback]");
    if (feedback) feedback.textContent = ended ?? notice.message;
    output(result, globalThis.t.text(ended
      ? "workbench.connectors-settings.page-couldn-t-refresh-reopen-service-connections"
      : "workbench.connectors-settings.account-authorized-but-page-failed-refresh-reload-connection"), true);
    if (error) {
      const detail = make("p");
      molisWorkRequest.show(detail, error);
      if (detail.textContent !== result.textContent) result.append(detail);
    }
    const retry = make("button");
    retry.type = "button";
    retry.className = "mw-btn mw-btn--secondary";
    retry.textContent = globalThis.t.text("workbench.connectors-settings.reload-connection-info");
    retry.addEventListener("click", async () => {
      busy(retry, true);
      try { await reload(service, ended ? undefined : notice); } catch (err) { refreshFailed(err, ended); }
    });
    result.append(retry);
  };
  const monitor = createAuthorizationMonitor({
    read: async () => {
      try {
        return (await api<{ status: AuthorizationState }>("authorizations/" + encodeURIComponent(authorizationId), undefined, "GET")).status;
      } catch (error) {
        if ((error as UiRequestFailure).status === 404) return "expired";
        throw error;
      }
    },
    connected: async () => { delete area.dataset.waiting; busy(start, false); step(area, "login", 1, "running"); await reload(service, notice); settled(); },
    ended: (status) => {
      finish();
      step(area, "login", 0, status === "cancelled" ? "cancelled" : "failed");
      const message = globalThis.t.text(status === "cancelled"
        ? "workbench.connectors-settings.not-connected-sign-page-was-closed-cancelled-service"
        : status === "expired"
          ? "workbench.connectors-settings.signing-timed-out-nothing-changed-here-can-connect"
          : "workbench.connectors-settings.sign-didn-t-finish-nothing-changed-here-if");
      if (box.dataset.setupId) { void reload(service).catch(error => refreshFailed(error, message)); return; }
      output(resultFor(area), message, status !== "cancelled");
    },
    refreshFailed,
    alive: () => box.isConnected,
    expires,
    now: Date.now,
    schedule: (run, delay) => setTimeout(run, delay),
    unschedule: (timer) => clearTimeout(timer),
  });
  const session = { authorizationId, stop: () => { monitor.stop(); delete area.dataset.waiting; busy(start, false); } };
  wait(session);
  createWaitControls(context, area, url, session, monitor.check);
}

export function bindAuthorization(context: ConnectionPage) {
  const {
    box, click, protocolAction, api, protocolBody, connectionPath,
    output, make, busy, fail, resultFor, detailOf, step, validate, completed, say,
  } = context;
  const watchConnection = (area: HTMLElement, id: string | undefined, url: string | null, expires: number | undefined, authorizationId: string) =>
    watchConnectorAuthorization(context, area, id, url, expires, authorizationId);
  const deviceFlow = async (area: HTMLElement, body: Protocol, popup: Window | null, name: string) => {
    const started = await api<{ verification_uri: string; expires_in: number; authorization_id: string; user_code: string }>("methods/device/start", body);
    watchConnection(area, undefined, started.verification_uri, Date.now() + started.expires_in * 1000, started.authorization_id);
    const code = make("p");
    code.textContent = globalThis.t.text("workbench.connectors-settings.enter-device-code-name-code", { name, code: started.user_code });
    resultFor(area).prepend(code);
    say(code.textContent);
    await openAuthorization(started.verification_uri, popup);
  };
  click("[data-protocol-start]", async (button) => {
    const area = button.closest<HTMLElement>("[data-protocol]")!;
    const body = protocolBody(area);
    if (!area.dataset.connectionId && !validate(area)) return;
    // A sign-in typed here needs no page of the service's.
    const popup = body.token ? null : reserveBrowser();
    const stop = new AbortController(), stopped = () => stop.abort();
    area.addEventListener("connection-stop", stopped, { once: true });
    busy(button, true);
    // The box says itself what is going on; there the server decides whether a sign-in page follows at all.
    if (area.closest("[data-box-mcp]")) resultFor(area).hidden = true;
    else output(resultFor(area), globalThis.t.text("workbench.connectors-settings.preparing-official-authorization"));
    try {
      let authorizationFlow;
      if (body.connection_id) {
        const existing = await api<{ authorization_flow: string; connection: { display_name: string } }>(connectionPath(body.connection_id), undefined, "GET");
        authorizationFlow = existing.authorization_flow;
        if (!detailOf(area).querySelector<HTMLInputElement>("[data-connector-new-name]")?.value.trim())
          body.display_name = existing.connection.display_name;
      }
      if ("deviceLogin" in button.dataset && !body.client_id && authorizationFlow !== "oauth") {
        await deviceFlow(area, body, popup, button.dataset.deviceLogin!);
        return;
      }
      const payload = await api<Connected & { authorization_url?: string; authorization_id: string; manual_callback?: boolean }>(
        "methods/" + button.dataset.protocolStart + "/start",
        body,
        "POST",
        stop.signal,
      );
      const url = payload.authorization_url;
      const id = payload.connection_id || payload.connection?.connection_id;
      area.querySelectorAll<HTMLInputElement>("input[type=password]").forEach((input) => { input.value = ""; });
      if (url) {
        const opened = await openAuthorization(url, popup);
        watchConnection(area, id, url, undefined, payload.authorization_id);
        if (!opened)
          say((resultFor(area).querySelector("p")!.textContent = globalThis.t.text("workbench.connectors-settings.browser-blocked-new-window-click-open-sign-page")));
        const manual = area.querySelector<HTMLElement>("[data-oauth-return]");
        if (manual) manual.hidden = !(payload.manual_callback || body.redirect_uri);
      } else {
        popup?.close();
        await completed(payload, body.service_id, globalThis.t.text("workbench.connectors-settings.tools-connected-can-now-view-available-tools"), area.dataset.replaces);
      }
    } catch (error) {
      popup?.close();
      if (area.querySelector<HTMLElement>("[data-connection-progress]")!) step(area, "login", 0, "failed");
      resultFor(area).dataset.code = (error as UiRequestFailure).code ?? "";
      if (stop.signal.aborted) resultFor(area).hidden = true;
      else fail(resultFor(area), error);
    } finally {
      area.removeEventListener("connection-stop", stopped);
      if (area.dataset.waiting === undefined) busy(button, false);
    }
  });
  protocolAction("[data-oauth-complete]", async (area) => {
    await completed(
      await api<Connected>("methods/" + area.dataset.protocol + "/complete", protocolBody(area)),
      area.dataset.protocolService!,
      globalThis.t.text("workbench.connectors-settings.authorization-complete"),
      area.dataset.replaces,
    );
  });
  click("[data-copy-code]", async (button) => {
    const code = button.parentElement!.querySelector("code")!;
    if (
      (await window.molisCopy?.(button, code.textContent!, {
        done: globalThis.t.text("workbench.connectors-settings.copied"),
        failed: globalThis.t.text("workbench.connectors-settings.could-not-copy"),
      })) === false
    ) {
      const range = document.createRange();
      range.selectNodeContents(code);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    }
  });
  box.querySelectorAll<HTMLElement>("[data-oauth-callback], [data-mcp-callback]").forEach((node) => {
    const kind = node.hasAttribute("data-mcp-callback") ? "mcp" : "oauth";
    const address = new URL(node.dataset.callbackPath || "/api/settings/connectors/methods/" + kind + "/callback", location.origin);
    address.hostname = node.dataset.callbackHost || address.hostname;
    node.textContent = address.href;
  });
  return watchConnection;
}
