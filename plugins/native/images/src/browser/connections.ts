import { button, parseDimensions, text, type ImageApiFormat, type ImageConnection, type ImagesPage } from "./page.js";
import { paintEmpty } from "./history.js";
import { IMAGES_DIRECTORY_TOPIC } from "../constants.js";
import type { ImageModelTemplate } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { renderChoice } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;
const paintedConnections = new WeakMap<ImagesPage, string>();

/** Matches a catalog choice to the saved destination, protocol and model. */
function presetOf(page: ImagesPage, url: string, model: string, format: ImageApiFormat) {
  return page.s.templates?.find(preset => preset.api_format === format
    && preset.base_url === url.trim().replace(/\/+$/u, "") && preset.model === model.trim());
}

/** The little frame beside a size, in its proportions. The catalogue writes both `1024x1024` and `3:2`; a value like `auto` has none. */
const shapeOf = (size: string): string => {
  const dimensions = parseDimensions(size);
  if (!dimensions) return "";
  const [width, height] = dimensions;
  const unit = 14 / Math.max(width, height);
  return `--shape-w:${(width * unit).toFixed(1)}px;--shape-h:${(height * unit).toFixed(1)}px`;
};

/**
 * The size (or ratio) of the picked service: its model's own values as choices, with the service's default first and the person's own
 * words last. The field under them is the value sent, whatever put it there; it shows for words of one's own, and for a service whose
 * values are its own to know.
 */
function syncSizes(page: ImagesPage, connection: ImageConnection | undefined): void {
  const name = connection?.api_format === "gemini-images" ? "ratio" : "size", input = page.el[name];
  const sizes = connection && presetOf(page, connection.base_url, connection.model, connection.api_format)?.sizes;
  const options = page.field(`${name}-options`);
  const own = !sizes || page.s.ownSize || (input.value !== "" && !sizes.includes(input.value));
  options.hidden = !sizes;
  input.hidden = !own;
  page.field(`${name}-help`).hidden = !!sizes;
  if (!sizes) return;
  const held = options.contains(document.activeElement) ? document.activeElement?.getAttribute("data-images-pick-size") : null;
  const choice = (value: string, label: string, selected: boolean) =>
    renderChoice({ label, role: "radio", selected, attrs: { "data-images-pick-size": value, style: shapeOf(value) } });
  options.innerHTML = choice("", uiText.text("images.compose.size-default"), !own && input.value === "")
    + sizes.map(size => choice(size, size === "auto" ? uiText.text("images.compose.size-auto") : size.replace("x", " × "), !own && input.value === size)).join("")
    + choice(OWN_SIZE, uiText.text("images.compose.size-own"), own);
  if (held != null) options.querySelector<HTMLElement>(`[data-images-pick-size="${CSS.escape(held)}"]`)?.focus();
}

const OWN_SIZE = "own";
export function pickSize(page: ImagesPage, value: string): void {
  const { s, el } = page;
  const input = page.pickedConn()?.api_format === "gemini-images" ? el.ratio : el.size;
  s.ownSize = value === OWN_SIZE;
  if (!s.ownSize) input.value = value;
  syncSizes(page, page.pickedConn());
  if (s.ownSize) input.focus();
  page.saveDraft();
}

export function syncParameters(page: ImagesPage): void {
  const { s, root } = page;
  const connection = page.pickedConn();
  page.field("connected").hidden = !s.cid && !s.conns.length;
  page.field("connection-empty").hidden = s.conns.length > 0;
  paintEmpty(page);
  // Until a service is connected, connecting is the step; the generate row waits.
  const submitFacts = root.querySelector<HTMLElement>("[data-images-submit-facts]");
  if (submitFacts) submitFacts.hidden = !s.conns.length;
  const submitRow = root.querySelector<HTMLElement>(".images-submit-row");
  if (submitRow) submitRow.hidden = !s.conns.length;
  page.field("service-label").textContent = connection ? `${connection.name} · ${connection.model}` : uiText.text("images.service.unavailable");
  const unavailable = page.field("service-unavailable");
  unavailable.hidden = !s.cid || Boolean(connection && connection.available !== false);
  unavailable.textContent = connection?.unavailable_reason || uiText.text("images.service.unavailable");
  page.field("size-field").hidden = !connection || connection.api_format !== "openai-images";
  page.field("ratio-field").hidden = !connection || connection.api_format !== "gemini-images";
  syncSizes(page, connection);
  page.field("service-options").querySelectorAll<HTMLElement>("[data-images-use-connection]")
    .forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.imagesUseConnection === s.cid)));
  page.syncGenerate();
}

export function paintConnections(page: ImagesPage): void {
  const { s } = page;
  paintedConnections.set(page, JSON.stringify(s.conns));
  if (!s.cid) s.cid = s.conns[0]?.id || "";
  page.field("service-options").replaceChildren(...s.conns.map((connection) => {
    const node = button("", "data-images-use-connection", connection.id);
    node.className = "images-service-option";
    node.append(text("span", connection.name), text("small", connection.model + (connection.available === false ? ` · ${uiText.text("images.account.unavailable")}` : "")));
    return node;
  }));
  page.field("saved-connections").replaceChildren(...s.conns.map((connection) => {
    const row = text("div", "", "images-saved-connection");
    const node = button(connection.name, "data-images-edit-connection", connection.id, "secondary");
    node.setAttribute("aria-pressed", String(s.editingId === connection.id));
    row.append(node, button(uiText.text("images.service.delete"), "data-images-delete-connection", connection.id));
    return row;
  }));
  syncParameters(page);
}

/** The dialog's own state: which protocol and service are being edited, and what to tell about its account. */
export function paintConn(page: ImagesPage): void {
  const { s, root, el } = page;
  root.querySelectorAll<HTMLElement>("[data-images-format]").forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.imagesFormat === s.editingFormat)));
  // The service is the choice; what it gives is said under it. A custom one has no answer here, so its 高级 is where it is filled in.
  const preset = presetOf(page, el.connectionUrl.value, el.connectionModel.value, s.editingFormat);
  const picked = preset?.template_id ?? "custom";
  root.querySelectorAll<HTMLElement>("[data-images-preset]").forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.imagesPreset === picked)));
  page.field("offer").textContent = preset ? uiText.text("images.service.offer", { model: preset.model, sizes: preset.sizes.join(" · ") }) : uiText.text("images.service.offer-custom");
  if (!preset) page.field<HTMLDetailsElement>("advanced").open = true;
  root.querySelectorAll<HTMLElement>("[data-images-edit-connection]").forEach((node) => node.setAttribute("aria-pressed", String(node.dataset.imagesEditConnection === s.editingId)));
  const existing = s.conns.find((item) => item.id === s.editingId);
  const changedDestination = existing && (existing.api_format !== s.editingFormat || existing.base_url !== el.connectionUrl.value.trim());
  page.field("key-help").textContent = changedDestination ? uiText.text("images.account.reselect")
    : existing?.available ? uiText.text("images.account.saved") : uiText.text("images.account.key-help");
  page.field("connection-heading").textContent = s.editingId ? uiText.text("images.service.edit") : uiText.text("images.service.add");
}

export function usePreset(page: ImagesPage, preset: string): void {
  const { s, el } = page;
  const known = s.templates?.find(choice => choice.template_id === preset);
  s.editingFormat = known?.api_format ?? "openai-images";
  el.connectionName.value = known?.display_name ?? "";
  el.connectionUrl.value = known?.base_url ?? "";
  el.connectionModel.value = known?.model ?? "";
  page.field<HTMLDetailsElement>("advanced").open = !known;
  paintConn(page);
}

export function editConnection(page: ImagesPage, id: string): void {
  const { s, el } = page;
  const connection = s.conns.find((item) => item.id === id);
  s.creatingId = undefined;
  s.editingId = connection?.id || "";
  if (connection) {
    s.editingFormat = connection.api_format;
    el.connectionName.value = connection.name;
    el.connectionUrl.value = connection.base_url;
    el.connectionModel.value = connection.model;
    page.field<HTMLDetailsElement>("advanced").open = !presetOf(page, connection.base_url, connection.model, connection.api_format);
    paintConn(page);
  } else usePreset(page, s.templates?.[0]?.template_id ?? "custom");
  page.say("", false, "[data-images-connection-note]");
}

export async function loadConnections(page: ImagesPage, signal = page.life.signal): Promise<void> {
  try { await readConnections(page, signal); }
  catch (error) {
    if (!signal.aborted && page.life.alive && !page.s.services) { page.s.services = "failed"; paintEmpty(page); }
    throw error;
  }
}

async function readConnections(page: ImagesPage, signal: AbortSignal): Promise<void> {
  const { s, root } = page;
  const context = page.projectId();
  const seq = ++s.loadSeq;
  const connections: ImageConnection[] = [];
  let cursor: string | null = null;
  do {
    const path: string = cursor === null ? "/connections" : `/connections?${new URLSearchParams({ cursor })}`;
    const batch: { connections: ImageConnection[]; next_cursor: string | null; templates?: readonly ImageModelTemplate[] } = await page.request("GET", path, undefined, signal);
    if (signal.aborted || !page.life.alive || !page.root.isConnected || context !== page.projectId()) return;
    if (cursor === null && !s.templates && batch.templates) {
      const custom = root.querySelector<HTMLElement>('[data-images-preset="custom"]')!;
      custom.insertAdjacentHTML("beforebegin", batch.templates.map(choice =>
        renderChoice({ label: choice.display_name, attrs: { "data-images-preset": choice.template_id } })).join(""));
      s.templates = batch.templates;
    }
    if (seq !== s.loadSeq) return;
    for (const connection of batch.connections) connections.push(connection);
    cursor = batch.next_cursor;
  } while (cursor);
  s.services = "read";
  if (paintedConnections.get(page) === JSON.stringify(connections)) return;
  s.conns = connections;
  paintConnections(page);
  paintConn(page);
}

export async function openConnections(page: ImagesPage): Promise<void> {
  const { s, el } = page;
  const alreadyLoaded = !!s.templates;
  if (!alreadyLoaded) {
    await loadConnections(page);
    if (!s.templates || !page.life.alive) return;
  }
  if (s.resumeConnection !== s.cid) editConnection(page, s.cid);
  s.resumeConnection = null;
  if (!el.dialog.open) el.dialog.showModal();
  page.root.querySelector<HTMLElement>('[data-images-preset][aria-pressed="true"]')?.focus();
  if (!alreadyLoaded) return;
  refreshDialog(page);
}

function refreshDialog(page: ImagesPage): void {
  const { s, el, life } = page;
  const seq = s.loadSeq + 1;
  const current = () => seq === s.loadSeq && life.alive && el.dialog.open;
  void loadConnections(page).then(() => {
    if (current()) page.say("", false, "[data-images-connection-note]");
  }, error => {
    if (current()) page.showFailure(error, uiText.text("images.error.request"), "[data-images-connection-note]", {
      retry: () => { if (current()) refreshDialog(page); },
    });
  });
}

export function syncSaving(page: ImagesPage): void {
  if (!page.life.alive) return;
  const { s, el } = page;
  page.field<HTMLFieldSetElement>("connection-fields").disabled = s.saving;
  el.dialog.querySelectorAll<HTMLButtonElement>("[data-images-edit-connection], [data-images-delete-connection], [data-images-add-connection], [data-images-dialog-close], [data-images-save-connection]")
    .forEach((node) => { node.disabled = s.saving; });
  page.field("save-connection").textContent = s.saving ? uiText.text("images.service.saving") : uiText.text("images.service.save");
}

async function saveConnection(page: ImagesPage): Promise<void> {
  const { s, el } = page;
  // A field left empty may sit in the folded 高级: open it first, so the browser can point at the field.
  if (!s.saving && !el.connectionForm.checkValidity()) page.field<HTMLDetailsElement>("advanced").open = true;
  if (s.saving || !el.connectionForm.reportValidity()) return;
  const input = {
    ...(s.editingId ? { id: s.editingId } : { create_id: s.creatingId ??= crypto.randomUUID() }), name: el.connectionName.value.trim(), api_format: s.editingFormat,
    base_url: el.connectionUrl.value.trim(), model: el.connectionModel.value.trim(),
  };
  s.saving = true;
  syncSaving(page);
  page.say("", false, "[data-images-connection-note]");
  let saved: ImageConnection | undefined;
  try {
    const payload = await page.request<{ connection: ImageConnection }>("POST", "/connections", input);
    saved = payload.connection;
    s.loadSeq += 1;
    const index = s.conns.findIndex((item) => item.id === saved!.id);
    if (index >= 0) s.conns[index] = saved; else s.conns.push(saved);
    s.cid = saved.id;
    s.editingId = s.cid;
    paintConnections(page);
    paintConn(page);
    page.saveDraft();
  } catch (error) {
    await loadConnections(page).catch(() => undefined);
    if (s.creatingId && s.conns.some(connection => connection.id === s.creatingId)) s.editingId = s.creatingId;
    page.showFailure(error, uiText.text("images.error.save"), "[data-images-connection-note]", {
      check_result: () => { if (el.dialog.open) refreshDialog(page); },
    });
  } finally {
    s.saving = false;
    syncSaving(page);
  }
  if (!saved || !page.life.alive) return;
  if (saved.available === false) {
    try {
      const connected = await askAccount(page, saved);
      if (connected !== null && page.life.alive) page.say(uiText.text(connected ? "images.service.saved" : "images.service.saved-connect"));
    } catch (error) {
      if ((error as Error).name !== "AbortError" && page.life.alive) page.showFailure(error);
    }
    return;
  }
  el.dialog.close();
  page.say(uiText.text("images.service.saved"));
}

/** Which service the connection card in the generate area asks for, while it is there. */
const asking = new WeakMap<ImagesPage, { id: string }>();

/**
 * A saved service with no usable account: the platform's connection card, in the generate area, asks for one only for this service's
 * address (ASC-70, §13.5). The person's choice there is what pins an account to the service; Images never binds one itself. A platform
 * card never shows over an open dialog, so the service dialog closes first. While the card is there it is the one thing to do: the
 * earlier note goes and 生成 steps back from primary. Says whether an account was connected; `null` when the card already asks for this
 * service. Asked for another service, the newer ask takes the place: the platform closes the earlier card (its ask ends as an AbortError).
 */
export async function askAccount(page: ImagesPage, connection: ImageConnection): Promise<boolean | null> {
  const place = page.field("connection-need");
  if (!place.hidden && asking.get(page)?.id === connection.id) return null;
  const mine = { id: connection.id };
  asking.set(page, mine);
  if (page.el.dialog.open) page.el.dialog.close();
  place.hidden = false;
  const generate = page.el.generate;
  page.say("");
  generate.classList.replace("mw-btn--primary", "mw-btn--secondary");
  // The card opens where the generate area is, which may be below what the frame shows: once the platform gives the place its
  // height, it is brought into view, since the person has just asked for it and has nothing else to do here.
  const sized = new ResizeObserver(() => { if (place.offsetHeight > 0) { sized.disconnect(); place.scrollIntoView({ block: "nearest" }); } });
  sized.observe(place);
  try {
    const outcome = await page.host.connectionNeed(place, { kind: "image", slot_id: connection.id, base_url: connection.base_url }, { signal: page.s.connectionCardSignal });
    if (!page.life.alive) return false;
    if (outcome.status === "connected") page.host.invalidate?.({ topics: [IMAGES_DIRECTORY_TOPIC], subjects: [{ kind: "image_connection", id: connection.id }] });
    await loadConnections(page).catch(() => undefined);
    return outcome.status === "connected";
  } finally {
    sized.disconnect();
    // A newer ask holds the place now: it puts the place and 生成 back when it ends.
    if (asking.get(page) === mine) {
      asking.delete(page);
      generate.classList.replace("mw-btn--secondary", "mw-btn--primary");
      if (page.life.alive) place.hidden = true;
    }
  }
}

/** The connection dialog's own listeners; the buttons inside it go through the page's command table. */
export function installConnections(page: ImagesPage): void {
  const { life, el, s } = page;
  life.listen(el.connectionForm, "submit", (event) => { event.preventDefault(); void saveConnection(page); });
  life.listen(el.dialog, "cancel", (event) => { if (s.saving) event.preventDefault(); });
  life.listen(el.connectionUrl, "input", () => paintConn(page));
  life.listen(el.connectionModel, "input", () => paintConn(page));
  syncSaving(page);
}
