import { renderDetailTrail } from "@molis-ai/molis-work-design-system/capability-pack";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { cardFace } from "../skill-cards.js";
import { act, esc, readText } from "./common.js";
import type { RetainedSettingsPage } from "../settings/elements.js";

export interface LibraryAction {
  kind: "action";
  key: string;
  name: string;
  titleId: string;
  provider: string;
  summary: string;
  status: string;
}

/** The host has already resolved names, scope, alternate-language search and availability. Keep its exact links. */
export function actionLibrary(root: HTMLElement, page?: RetainedSettingsPage) {
  const index = root.querySelector<HTMLElement>(".capability-index")!;
  const actions = new Map<string, LibraryAction>();
  let selected: string | undefined;
  for (const link of index.querySelectorAll<HTMLAnchorElement>("a.capability-row")) {
    const key = link.getAttribute("href")!;
    const title = link.querySelector("strong")!;
    actions.set(key, { kind: "action", key, name: title.textContent, titleId: title.id,
      provider: link.querySelector("small")!.textContent, summary: link.dataset.purpose!,
      status: link.querySelector(".capability-status")!.outerHTML });
    if (link.hasAttribute("aria-current")) selected = key;
  }
  const address = () => page?.address() ?? new URL(location.href);
  return {
    actions, selected, initial: index.querySelector<HTMLElement>(".capability-detail"),
    locate(key?: string) {
      const url = address();
      const action = key && actions.get(key);
      if (!action && !url.searchParams.has("action")) return;
      // A version in a deep link belongs to that action alone.
      for (const field of ["action", "provider", "version"]) url.searchParams.delete(field);
      if (action) {
        const target = new URL(action.key, location.origin);
        for (const field of ["action", "provider"]) url.searchParams.set(field, target.searchParams.get(field)!);
      }
      if (page) page.replace(url, { history: "replace" });
      else history.replaceState(history.state, "", url);
    },
  };
}

export function actionLink(action: LibraryAction, current: boolean, number?: number) {
  const { key, provider, name, titleId, status, summary } = action;
  const face = number
    ? cardFace({ label: provider, name, titleId, summary, footer: status, number })
    : `<small title="${esc(provider)}">${esc(provider)}</small><strong id="${esc(titleId)}">${esc(name)}</strong>`;
  const link = `<a class="capability-row${number ? " kit-row skill-tile" : ""}" href="${esc(key)}" data-kit-act="item" data-kit-v="${esc(key)}"${current ? ' aria-current="true"' : ""}>${face}</a>`;
  return number ? `<li>${link}</li>` : link;
}

export function actionReader(action: LibraryAction) {
  const trail = renderDetailTrail({ up: readText("workbench.ui.back"), path: [readText("workbench.kit.actions")],
    label: readText("workbench.kit.location"), attrs: act("up") });
  return `<section class="kit-detail">${trail}<article class="capability-detail">
    <header><h3 tabindex="-1">${esc(action.name)}</h3><div class="capability-detail-meta kit-source">${action.status}<span>${esc(action.provider)}</span></div></header>
    <div data-action-content><p class="mw-loading" role="status">${esc(readText("workbench.kit.reading"))}</p></div></article></section>`;
}

/** Only the usage and contract of the current action are read. The title keeps keyboard focus during a slow read. */
export function readAction(body: HTMLElement, action: LibraryAction, initial?: HTMLElement | null) {
  const content = body.querySelector<HTMLElement>("[data-action-content]")!;
  const heading = body.querySelector<HTMLElement>(".capability-detail > header")!;
  const load = async () => {
    if (content.hasAttribute("aria-busy")) return;
    content.setAttribute("aria-busy", "true");
    try {
      let detail = initial;
      if (!detail) {
        const url = new URL(action.key, location.origin);
        url.searchParams.set("embed", "1");
        const raw = await molisWorkRequest<string>(url.pathname + url.search, { as: "text", headers: { Accept: "text/html" } });
        if (!content.isConnected) return;
        const doc = new DOMParser().parseFromString(raw, "text/html");
        detail = doc.querySelector<HTMLElement>(".capability-detail");
        if (!detail) {
          const issue = doc.querySelector(".capability-empty p");
          if (!issue) throw new Error(readText("workbench.kit.read-failed"));
          content.replaceChildren(issue);
          return;
        }
      }
      const header = detail.querySelector("header")!;
      const title = heading.querySelector("h3")!;
      const source = header.querySelector("h2")!;
      title.id = source.id;
      title.textContent = source.textContent;
      heading.querySelector(".capability-detail-meta")!.replaceWith(header.querySelector(".capability-detail-meta")!);
      const description = header.querySelector("p");
      if (description) heading.append(description);
      content.replaceChildren(...detail.querySelectorAll(":scope > section, :scope > .capability-unavailable"));
    } catch (error) {
      if (!content.isConnected) return;
      const message = document.createElement("p");
      message.setAttribute("role", "alert");
      content.replaceChildren(message);
      molisWorkRequest.show(message, error, readText("workbench.kit.read-failed"), { retry: load });
      if (!stepOf(error)) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
        retry.textContent = readText("common.control.retry");
        retry.addEventListener("click", load);
        content.append(retry);
      }
    } finally {
      content.removeAttribute("aria-busy");
    }
  };
  void load();
}
