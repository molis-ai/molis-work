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
export function bindBox({ box, click, openService, resultFor, connectionAddress }: ConnectionPage) {
  const root = box.querySelector<HTMLElement>("[data-connection-box]");
  if (!root) return;
  const part = (name: string) => root.querySelector<HTMLElement>("[data-box-" + name + "]")!;
  const input = root.querySelector<HTMLInputElement>("[data-box-input]")!, mcp = root.querySelector<HTMLElement>("[data-box-mcp]");
  const found = [...root.querySelectorAll<HTMLButtonElement>("[data-box-words]")];
  const field = (key: string) => mcp!.querySelector<HTMLInputElement | HTMLSelectElement>('[data-protocol-field="' + key + '"]')!;
  const header = root.querySelector<HTMLElement>(".connection-box__header")!;
  /** Where the header and its value were typed for; they are for that place only. */
  let origin = "";
  const showBelow = (typed: string, url: URL | null) => {
    const words = typed.toLocaleLowerCase();
    root.querySelectorAll<HTMLElement>("[data-box-flows] > *").forEach((flow) => { flow.hidden = true; });
    for (const button of found) button.hidden = !typed || Boolean(url) || !button.dataset.boxWords!.includes(words);
    const hits = found.some((button) => !button.hidden), none = part("none");
    part("common").hidden = Boolean(typed);
    part("found").hidden = !hits;
    none.hidden = !typed || Boolean(url) || hits;
    if (!none.hidden) none.textContent = globalThis.t.text("workbench.connection-lines.not-found", { name: typed });
    if (!mcp || mcp.hidden === !url) return;
    mcp.hidden = !url;
    // The box is the last thing on the page: what opens below it has to come into view.
    if (url) mcp.scrollIntoView({ block: "nearest" });
  };
  const read = () => {
    const typed = input.value.trim(), url = typedAddress(typed);
    showBelow(typed, url);
    if (!mcp) return;
    if (origin !== (url?.origin ?? "")) field("sign_in_header").value = field("token").value = "";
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
  input.addEventListener("input", read);
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || composing(event)) return;
    event.preventDefault();
    if (mcp && !mcp.hidden) mcp.querySelector<HTMLButtonElement>("[data-protocol-start]")!.click();
    else found.find((button) => !button.hidden)?.click();
  });
  click("[data-box-pick]", (button) => {
    if (openService(button.dataset.boxPick!) instanceof HTMLDialogElement) return;
    input.value = button.textContent!.trim();
  });
  box.addEventListener("connection-flow", () => {
    for (const name of ["common", "found", "none"]) part(name).hidden = true;
    if (mcp) mcp.hidden = true;
  });

  if (!mcp) return;
  const area = mcp.querySelector<HTMLElement>("[data-protocol]")!, start = mcp.querySelector<HTMLButtonElement>("[data-protocol-start]")!;
  // The shared program marks the button busy for exactly as long as the attempt lasts.
  new MutationObserver(() => {
    const on = start.getAttribute("aria-busy") === "true";
    part("trying").hidden = !on || area.dataset.waiting !== undefined;
    start.hidden = on;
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
