import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { ConnectionPage } from "./page.js";

/** A web address, typed whole or without its scheme. */
function typedAddress(typed: string): URL | null {
  const local = /^(?:localhost|127\.0\.0\.1)(?=[:/]|$)/iu.test(typed), whole = /^https?:\/\//iu.test(typed);
  if (!whole && !local && !/^[\w-]+(?:\.[\w-]+)+(?=[:/]|$)/u.test(typed)) return null;
  const address = whole ? typed : (local ? "http://" : "https://") + typed;
  return URL.canParse(address) ? new URL(address) : null;
}

/** The one box (settings-connection-lines.ts): a name finds a service, an address asks for its header and the two waits. */
export function bindBox({ box, click, openService, leaveService, resultFor, connectionAddress }: ConnectionPage) {
  const root = box.querySelector<HTMLElement>("[data-connection-box]");
  if (!root) return;
  const part = (name: string) => root.querySelector<HTMLElement>("[data-box-" + name + "]")!;
  const input = root.querySelector<HTMLInputElement>("[data-box-input]")!, mcp = root.querySelector<HTMLElement>("[data-box-mcp]");
  const filter = part("filter"), category = root.querySelector<HTMLSelectElement>("[data-box-category]");
  const entries = [...root.querySelectorAll<HTMLElement>("[data-box-entry]")];
  // A service name can itself be a domain. A full address still goes to MCP.
  const exact = (name: string) => entries.find(row => row.dataset.boxName === name || row.dataset.boxEntry === name);
  const groups = root.querySelectorAll<HTMLElement>("[data-box-group]");
  const count = part("count"), back = part("back"), directory = part("found");
  let opener: HTMLButtonElement | undefined;
  const field = (key: string) => mcp!.querySelector<HTMLInputElement | HTMLSelectElement>('[data-protocol-field="' + key + '"]')!;
  const header = root.querySelector<HTMLElement>(".connection-box__header")!;
  /** Where the header and its value were typed for; they are for that place only. */
  let origin = "";
  const showBelow = (typed: string, url: URL | null) => {
    const words = typed.toLowerCase();
    if (!back.hidden) {
      root.querySelectorAll<HTMLElement>("[data-box-flows] > :not([hidden])").forEach(flow => { flow.hidden = true; });
      back.hidden = true;
      leaveService();
    }
    let hits = 0;
    for (const group of groups) {
      const active = !category?.value || group.dataset.boxGroup === category.value;
      const before = hits;
      for (const row of group.querySelectorAll<HTMLElement>("[data-box-entry]")) {
        row.hidden = !active || !row.dataset.boxWords!.includes(words);
        if (!row.hidden) hits++;
      }
      group.hidden = hits === before;
      group.querySelector("h3")!.hidden = Boolean(category?.value);
    }
    filter.hidden = Boolean(url);
    count.hidden = Boolean(url);
    count.textContent = globalThis.t.text("workbench.connection-lines.count", { count: hits });
    directory.hidden = Boolean(url) || !hits;
    const none = part("none");
    none.hidden = Boolean(url) || !!hits;
    if (!none.hidden) {
      part("reset").hidden = !category?.value;
      part("message").textContent = globalThis.t.text(category?.value ? "workbench.connection-lines.category-empty"
        : mcp ? "workbench.connection-lines.not-found" : "workbench.connection-lines.no-match", { name: typed });
    }
    if (mcp) mcp.hidden = !url;
  };
  const read = () => {
    const typed = input.value.trim(), url = mcp && !exact(typed.toLowerCase()) ? typedAddress(typed) : null;
    showBelow(typed, url);
    if (!mcp) return;
    if (origin !== (url?.origin ?? "")) field("sign_in_header").value = field("token").value = "";
    field("token").removeAttribute("aria-invalid");
    const result = resultFor(mcp);
    if (result.dataset.tone === "error") result.hidden = true;
    origin = url?.origin ?? "";
    header.hidden = false;
    if (!url) return;
    field("endpoint").value = url.href;
    mcp.querySelector<HTMLInputElement>("[data-connector-new-name]")!.value = url.host;
    const area = mcp.querySelector<HTMLElement>("[data-protocol]")!;
    delete area.dataset.connectionId;
    delete area.dataset.connectionRevision;
    field("authentication").value = "";
  };
  const updateResults = () => {
    read();
    // Leave room below the field for the matches or address form, above the workbench composer.
    if (root.getBoundingClientRect().top < 0) root.scrollIntoView({ block: "start" });
    else if (input.getBoundingClientRect().top > innerHeight / 2) input.scrollIntoView({ block: "center" });
  };
  input.addEventListener("input", updateResults);
  category?.addEventListener("change", updateResults);
  const allCategories = () => {
    if (category?.value) {
      category.value = "";
      category.dispatchEvent(new Event("change", { bubbles: true }));
    } else read();
  };
  click("[data-box-add]", () => {
    // Keep an address and its in-progress setup intact when jumping back from the accounts.
    if (!mcp || mcp.hidden) {
      input.value = "";
      allCategories();
    }
    root.scrollIntoView({ block: "start" });
    input.focus({ preventScroll: true });
    input.select();
  });
  click("[data-box-reset]", () => {
    allCategories();
    input.focus();
  });
  click("[data-box-clear]", () => {
    input.value = "";
    updateResults();
    input.focus();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || composing(event)) return;
    event.preventDefault();
    if (mcp && !mcp.hidden) mcp.querySelector<HTMLButtonElement>("[data-protocol-start]")!.click();
    else if (input.value.trim() && !directory.hidden) {
      const match = exact(input.value.trim().toLowerCase());
      const row = match && !match.hidden ? match : entries.find(entry => !entry.hidden);
      row?.querySelector<HTMLButtonElement>("[data-box-pick]")?.click();
    }
  });
  click("[data-box-pick], [data-connector-open]", (button) => {
    const item = openService(button.dataset.boxPick ?? button.dataset.connectorOpen!);
    if (item && !(item instanceof HTMLDialogElement)) opener = button;
  });
  const returnToList = () => {
    read();
    (opener ?? input).focus();
    opener = undefined;
  };
  back.addEventListener("click", returnToList);
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || composing(event) || back.hidden || root.querySelector(":popover-open")) return;
    event.preventDefault();
    returnToList();
  });
  box.addEventListener("connection-flow", () => {
    filter.hidden = directory.hidden = count.hidden = part("none").hidden = true;
    back.hidden = false;
    if (mcp) mcp.hidden = true;
  });

  if (!mcp) return;
  const area = mcp.querySelector<HTMLElement>("[data-protocol]")!, start = mcp.querySelector<HTMLButtonElement>("[data-protocol-start]")!;
  // The shared program marks the button busy for exactly as long as the attempt lasts.
  new MutationObserver(() => {
    const on = start.getAttribute("aria-busy") === "true";
    part("trying").hidden = !on || area.dataset.waiting !== undefined;
    start.hidden = on;
    // The Host is checking this particular address and header. Leave Stop and the sign-in controls available.
    input.readOnly = on;
    root.querySelector<HTMLButtonElement>("[data-box-clear]")!.disabled = on;
    for (const node of header.querySelectorAll<HTMLInputElement>("input")) node.readOnly = on;
    for (const wait of area.querySelectorAll<HTMLSelectElement>("select[data-protocol-field]")) wait.disabled = on;
  }).observe(start, { attributes: true, attributeFilter: ["aria-busy"] });
  click("[data-box-stop]", () => area.dispatchEvent(new Event("connection-stop")));
  const value = field("token");
  mcp.addEventListener("input", () => value.removeAttribute("aria-invalid"));
  new MutationObserver(() => {
    const { tone, code } = resultFor(area).dataset;
    if (tone === "error" && code === "connector.mcp.authorization" && field("sign_in_header").value) value.setAttribute("aria-invalid", "true");
    resultFor(area).scrollIntoView({ block: "nearest" });
  }).observe(resultFor(area), { childList: true });

  /** Signing in again to an address the person typed: the same box, with what is known filled in and the same connection kept. */
  connectionAddress.edit = (id) => {
    const row = [...box.querySelectorAll<HTMLElement>("[data-connection-line]")].find((line) => line.dataset.connectionLine === id);
    if (!row?.dataset.lineAddress) return false;
    if (start.disabled) {
      (area.dataset.waiting === undefined ? part("stop") : resultFor(area).querySelector("button"))?.focus();
      return true;
    }
    const saved = JSON.parse(row.dataset.lineAddress) as Record<string, string>;
    box.querySelector<HTMLDialogElement>("dialog[open]")?.close();
    input.value = saved.endpoint!;
    read();
    value.value = "";
    // How a connection signs in stays as it was made; one without a header has nothing to fill in here.
    header.hidden = saved.authentication !== "bearer";
    for (const [key, known] of Object.entries(saved)) field(key).value = known;
    mcp.querySelector<HTMLInputElement>("[data-connector-new-name]")!.value = row.dataset.lineName!;
    area.dataset.connectionId = id;
    area.dataset.connectionRevision = row.dataset.lineRevision;
    input.scrollIntoView({ block: "center" });
    (saved.authentication === "bearer" ? value : start).focus();
    return true;
  };
}
