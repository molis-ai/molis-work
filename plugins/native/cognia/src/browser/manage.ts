import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { cancelButton, dialogFailure, draw } from "./dialog.js";
import { ownSource } from "./labels.js";
import { load } from "./list.js";
import { domainName, filterValue, q, type CogniaPage } from "./page.js";
import { fold } from "./reading.js";
import type { Source } from "./types.js";

const uiText = globalThis.t;

/** The domains and imported sources of the library, each renamed where it stands. */
export function openManage(page: CogniaPage, focus?: string): void {
  const row = (kind: "domains" | "sources", id: string, name: string, note: string, remove: string) => `<div class="cognia-manage-row"><input class="mw-input" value="${esc(name)}" data-cognia-rename="${kind}" data-id="${esc(id)}" data-name="${esc(name)}" aria-label="${
    uiText(kind === "domains" ? "cognia.domain.name" : "cognia.source.name")}">${note ? `<small title="${esc(note)}">${esc(note)}</small>` : ""}${
    renderButton({ label: uiText.text(remove, { name }), icon: "trash", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-cognia-action": kind === "domains" ? "delete-domain" : "delete-source", "data-id": id, title: uiText.text(remove, { name }) } })}</div>`;
  const imported = page.state.sources.filter(source => !ownSource(source.id));
  const place = (source: Source) => source.locator.startsWith("local:") ? source.locator.slice("local:".length) : uiText.text("cognia.manage.dropped");
  draw(page, {
    title: uiText.text("cognia.manage.title"),
    body: `<section class="cognia-manage"><h3>${uiText("cognia.manage.domains")}</h3>${page.state.domains.map(domain => row("domains", domain.id, domain.name, "", "cognia.manage.delete-domain")).join("")}`
      + `<div class="cognia-manage-row" data-new>${icon("plus")}<input class="mw-input" data-cognia-new-domain aria-label="${uiText("cognia.manage.add-domain")}" placeholder="${uiText("cognia.manage.add-domain")}"></div></section>`
      + `<section class="cognia-manage"><h3>${uiText("cognia.manage.sources")}</h3>${imported.map(source => row("sources", source.id, source.name, place(source), "cognia.manage.delete-source")).join("") || `<p class="cognia-low">${uiText("cognia.manage.no-sources")}</p>`}</section>`,
    foot: cancelButton(uiText.text("cognia.dialog.done")),
  });
  if (focus) page.dialog.querySelector<HTMLElement>(focus)?.focus();
}

/** Runs one change of the open dialog: the list follows it, and a failure leaves what was typed where it is. */
async function change(page: CogniaPage, run: () => Promise<unknown>, then: () => void): Promise<void> {
  try { await page.work.inTurn(run); await load(page); }
  catch (error) { if (page.dialog.open) dialogFailure(page, error); return; }
  if (page.dialog.open && page.dialog.querySelector(".cognia-manage")) then();
}

export async function deleteDomain(page: CogniaPage, id: string): Promise<void> {
  if (!await page.host.confirm({ title: uiText.text("cognia.confirm.delete-domain", { name: domainName(page, id) }), body: uiText.text("cognia.confirm.delete-domain-note"), confirmLabel: uiText.text("cognia.confirm.delete-domain-action"), tone: "danger" })) return;
  await change(page, async () => {
    await page.api(`/domains/${encodeURIComponent(id)}/delete`, {});
    if (filterValue(page, "domain") === id) q<HTMLSelectElement>(page, "[data-cognia-domain]").value = "";
  }, () => openManage(page, "[data-cognia-new-domain]"));
}

export async function deleteSource(page: CogniaPage, id: string): Promise<void> {
  const source = page.state.sources.find(item => item.id === id);
  if (!source || !await page.host.confirm({ title: uiText.text("cognia.confirm.delete-source", { name: source.name }), body: uiText.text("cognia.confirm.delete-source-note"), confirmLabel: uiText.text("cognia.confirm.delete-source-action"), tone: "danger" })) return;
  await change(page, async () => {
    await page.api(`/sources/${encodeURIComponent(id)}/delete`, {});
    if (filterValue(page, "source") === id) q<HTMLSelectElement>(page, "[data-cognia-source]").value = "";
    if (page.cur?.material.source_id === id) fold(page);
  }, () => openManage(page, "[data-cognia-new-domain]"));
}

export function installManage(page: CogniaPage): void {
  page.dialog.addEventListener("keydown", event => {
    const field = event.target;
    if (event.key !== "Enter" || composing(event) || !(field instanceof HTMLInputElement)) return;
    if (field.matches("[data-cognia-rename]")) { event.preventDefault(); field.blur(); }
    if (!field.matches("[data-cognia-new-domain]")) return;
    event.preventDefault();
    const name = field.value.trim();
    // One press adds one domain: the field takes the next name once this one is in.
    if (!name || field.readOnly) return;
    field.readOnly = true;
    void change(page, () => page.api("/domains", { name }), () => openManage(page, "[data-cognia-new-domain]")).finally(() => { field.readOnly = false; });
  });
  page.dialog.addEventListener("change", event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || !field.matches("[data-cognia-rename]")) return;
    const name = field.value.trim();
    // A name taken away is not a name: the old one is back.
    if (!name || name === field.dataset.name) { field.value = field.dataset.name ?? ""; return; }
    void change(page, () => page.api(`/${field.dataset.cogniaRename}/${encodeURIComponent(field.dataset.id ?? "")}/update`, { name }), () => { field.dataset.name = name; });
  });
}
