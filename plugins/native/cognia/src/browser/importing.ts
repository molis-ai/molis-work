import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, renderButton, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { COGNIA_LIMITS, SKIP_REASON, SOURCE_FORMAT } from "../types.js";
import { clearFilters, reload } from "./list.js";
import { ROLE, SKIP_REASON_KEY, STATUS_KEY, cancelButton, dialogFailure, domainOptions, draw, filterValue, grantDirectory, localPath, noticeFailure, part, q, type CogniaPage, type ImportEntry, type Preview, type Receipt, type Source } from "./page.js";
import { fold } from "./reading.js";

const uiText = globalThis.t;

/** One file of an uploaded folder, as the preview route takes it: its data, or the reason it is left out. */
interface UploadedFile { path: string; data?: string; reason?: string }
/** A folder dropped on the page, by its name. A folder inside it that is left out whole stands as one path with no file. */
interface DroppedFolder { readonly name: string; readonly files: readonly { readonly path: string; readonly file: File | null }[] }
/** How a chosen folder is read: where it goes, and whether it is an LLM Wiki (the one layout whose folders say what a file is). */
interface Choice { domain: string; wiki: boolean }
/** A dropped folder, read into memory once: whether it updates a source of the same name or becomes a new one can change after the preview. */
interface Dropped { readonly name: string; readonly files: UploadedFile[]; readonly same: Source | null; update: boolean }
interface Importing { choice: Choice; control: AbortController | null; preview: Preview | null; dropped: Dropped | null; only: ImportEntry["status"] | "" }

const SAME_KEY = { update: "cognia.import.same-update", new: "cognia.import.same-new" } as const;
const ORDER = Object.keys(STATUS_KEY) as ImportEntry["status"][];
const name = (source: Pick<Source, "name">): string => uiText.text("cognia.import.named", { name: source.name });
let now: Importing = { choice: { domain: "", wiki: false }, control: null, preview: null, dropped: null, only: "" };

/** The build supplies only the supported file limits and excluded folders. The host checks each upload again. */
declare const COGNIA_PICKER: { limits: Record<string, number>; skip: string[] };

export function ignoredPath(path: string): boolean {
  return path.split("/").some(part => part.startsWith(".") || COGNIA_PICKER.skip.includes(part));
}

export function skipReason(path: string, size: number, total: number): string {
  if (ignoredPath(path)) return SKIP_REASON.hidden;
  const dot = path.lastIndexOf(".");
  const limit = dot > Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1 && COGNIA_PICKER.limits[path.slice(dot).toLowerCase()];
  if (!limit) return SKIP_REASON.unsupported;
  if (size > limit || total + size > COGNIA_LIMITS.batch_bytes) return SKIP_REASON.tooLarge;
  return "";
}

async function encode(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}

/** Reads a dropped folder for the preview: files beyond the limits are left out with a reason, never cut. `tooMany` is the words for a folder with more files than a batch takes. */
async function uploadFiles(folder: DroppedFolder, tooMany: string, signal?: AbortSignal): Promise<UploadedFile[]> {
  if (folder.files.length > COGNIA_LIMITS.files) throw new Error(tooMany);
  let total = 0;
  const result: UploadedFile[] = [];
  for (const { path, file } of folder.files) {
    signal?.throwIfAborted();
    if (!file) { result.push({ path, reason: SKIP_REASON.hidden }); continue; }
    const reason = skipReason(path, file.size, total);
    if (reason) { result.push({ path, reason }); continue; }
    try { result.push({ path, data: await encode(file) }); total += file.size; } catch { result.push({ path, reason: SKIP_REASON.unreadable }); }
  }
  return result;
}

/** The folder a directory field took, with the paths inside it. What an import never reads (`.git`, caches) counts as one path, however much is in it. */
function droppedFolder(files: readonly File[]): DroppedFolder {
  const inside = new Map<string, File | null>();
  for (const file of files) {
    const parts = file.webkitRelativePath.split("/").slice(1), path = parts.join("/") || file.name;
    const skipped = parts.findIndex((_, index) => ignoredPath(parts.slice(0, index + 1).join("/")));
    if (skipped < 0) inside.set(path, file); else inside.set(parts.slice(0, skipped + 1).join("/"), null);
  }
  return { name: files[0]?.webkitRelativePath.split("/")[0] ?? "", files: Array.from(inside, ([path, file]) => ({ path, file })) };
}

/** First step: a folder, dropped here or chosen in the system's own window. Choosing one is enough to go on. */
export function openImport(page: CogniaPage): void {
  const filed = filterValue(page, "domain");
  now = { choice: { domain: page.state.domains.some(domain => domain.id === filed) ? filed : "", wiki: false }, control: null, preview: null, dropped: null, only: "" };
  drawPick(page);
}

function drawPick(page: CogniaPage): void {
  draw(page, {
    title: uiText.text("cognia.action.import"),
    body: `<div class="cognia-drop">${icon("folder")}<strong>${uiText("cognia.import.drop")}</strong>${renderButton({ label: uiText.text("cognia.import.choose-folder"), attrs: { "data-cognia-action": "choose-folder", autofocus: "" } })}<small>${uiText("cognia.import.hint")}</small></div>`
      + `<label class="cognia-into">${uiText("cognia.import.into")}<select class="mw-select" name="domain_id">${domainOptions(page.state.domains)}</select></label>`
      + `<details class="mw-collapsible"><summary>${uiText("cognia.import.guides-title")}</summary><div class="mw-collapsible__body"><p>${uiText("cognia.import.guide-tools")}</p><p>${uiText("cognia.import.guide-limits")}</p>`
      + `<label class="mw-check-row"><input type="checkbox" class="mw-check" name="wiki"${now.choice.wiki ? " checked" : ""}><span>${uiText("cognia.import.llm-wiki")}</span></label></div></details>`,
    foot: cancelButton(),
  });
  part<HTMLSelectElement>(page.dialog, "[name=domain_id]").value = now.choice.domain;
}

/** Reads what the person set beside the folder, as it is when they choose one. */
function readChoice(page: CogniaPage): void {
  const domain = page.dialog.querySelector<HTMLSelectElement>("[name=domain_id]"), wiki = page.dialog.querySelector<HTMLInputElement>("[name=wiki]");
  if (domain && wiki) now.choice = { domain: domain.value, wiki: wiki.checked };
}

/** Second step: the folder is read, nothing is written yet, and Cancel stops it. `read` answers null when the person closed the system's window. */
async function look(page: CogniaPage, title: string, read: (signal: AbortSignal) => Promise<Preview | null>): Promise<void> {
  const turn = now, control = turn.control = new AbortController(), signal = AbortSignal.any([control.signal, page.host.scope.signal]);
  draw(page, { title, body: `<p class="cognia-busy" role="status">${renderStateRing({ state: "running", size: 16 })}${uiText("cognia.import.reading")}</p>`, foot: cancelButton() });
  const current = () => now === turn && turn.control === control && !signal.aborted && page.dialog.open;
  try {
    const preview = await read(signal);
    if (!current()) { if (preview) void discard(page, preview); return; }
    turn.control = null;
    if (!preview) { drawPick(page); return; }
    turn.preview = preview;
    drawPreview(page);
  } catch (error) {
    if (!current() || isAbort(error)) return;
    turn.control = null;
    drawPick(page);
    dialogFailure(page, error);
  }
}

const discard = (page: CogniaPage, preview: Preview): Promise<unknown> => page.api("/import/cancel", { preview_id: preview.id }).catch(() => undefined);
const kindOf = (): Source["kind"] => now.choice.wiki ? "llm-wiki" : "markdown";

/** A folder of this computer, through the Host's grant: the same folder chosen again updates what it brought before. */
export async function chooseFolder(page: CogniaPage): Promise<void> {
  readChoice(page);
  now.dropped = null;
  await look(page, uiText.text("cognia.action.import"), async signal => {
    const grant = await grantDirectory(page.host, uiText.text("cognia.import.grant-failed"), signal);
    if (grant.status === "cancelled") return null;
    return (await page.api<{ preview: Preview }>("/import/preview", { grant_id: grant.grant_id, path: ".", locator: "local:" + grant.root, kind: kindOf(), domain_id: now.choice.domain || null }, signal)).preview;
  });
}

const sendDropped = async (page: CogniaPage, dropped: Dropped, signal: AbortSignal): Promise<Preview> => (await page.api<{ preview: Preview }>("/import/preview", {
  files: dropped.files, name: dropped.name, kind: kindOf(), domain_id: now.choice.domain || null, ...(dropped.same && dropped.update ? { source_id: dropped.same.id } : {}),
}, signal)).preview;

/** A folder dropped anywhere on the page. One of the same name came before: it updates that one unless the person says it is another. */
async function importDropped(page: CogniaPage, files: readonly File[]): Promise<void> {
  const folder = droppedFolder(files);
  if (page.dialog.open) readChoice(page); else openImport(page);
  await look(page, uiText.text("cognia.import.named", { name: folder.name }), async signal => {
    const same = page.state.sources.find(source => source.locator === "upload" && source.name === folder.name) ?? null;
    const uploaded = await uploadFiles(folder, uiText.text("cognia.import.too-many"), signal);
    signal.throwIfAborted();
    const dropped = now.dropped = { name: folder.name, files: uploaded, same, update: true };
    return sendDropped(page, dropped, signal);
  });
}

const counts = (entries: readonly ImportEntry[]) => ORDER.map(status => [status, entries.filter(entry => entry.status === status).length] as const).filter(([, count]) => count);
const bringing = (entries: readonly ImportEntry[]): number => entries.filter(entry => entry.status === "new" || entry.status === "update").length;

/** Each file and what happens to it, or why it is left out; what changes the library comes first. */
function fileList(entries: readonly ImportEntry[], only: ImportEntry["status"] | ""): string {
  const why = (entry: ImportEntry): string => entry.reason ? " · " + (Object.hasOwn(SKIP_REASON_KEY, entry.reason) ? uiText(SKIP_REASON_KEY[entry.reason]!) : esc(entry.reason)) : "";
  const shown = entries.filter(entry => !only || entry.status === only).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.path.localeCompare(b.path));
  return `<ul class="cognia-files" tabindex="0" aria-label="${uiText("cognia.import.files")}">${shown.map(entry =>
    `<li data-status="${entry.status}"><span title="${esc(entry.path)}">${esc(entry.path)}</span><em>${entry.role ? uiText(ROLE[entry.role][1]) + " · " : ""}${uiText(STATUS_KEY[entry.status])}${why(entry)}</em></li>`).join("")}</ul>`;
}

function drawPreview(page: CogniaPage): void {
  const { preview, dropped, only } = now;
  if (!preview) return;
  const { entries, source, destination } = preview, amount = bringing(entries);
  const target = destination && uiText.text(destination.existing_source ? "cognia.import.updates" : "cognia.import.creates", {
    domain: destination.domain_name ?? uiText.text("cognia.domain.unfiled"), format: SOURCE_FORMAT[source.kind],
  });
  const note = [target, localPath(source)].filter(Boolean).join("\n");
  const same = dropped?.same ? `<div class="cognia-same"><span>${uiText("cognia.import.same-name")}</span><div class="mw-toggle-group" role="group" aria-label="${uiText("cognia.import.same-name")}">${
    (["update", "new"] as const).map(as => {
      const on = dropped.update === (as === "update");
      return `<button type="button" class="mw-toggle${on ? " is-current" : ""}" aria-pressed="${on}" data-cognia-action="import-as" data-update="${as === "update"}">${uiText(SAME_KEY[as])}</button>`;
    }).join("")}</div></div>` : "";
  const filter = `<div class="cognia-counts" data-view-switch role="group" aria-label="${uiText("cognia.import.by-result")}">${([["", entries.length], ...counts(entries)] as const).map(([status, count]) =>
    `<button type="button" aria-pressed="${status === only}" data-cognia-action="import-only" data-status="${status}">${status ? uiText(STATUS_KEY[status]) : uiText("cognia.import.all")}<span>${count}</span></button>`).join("")}</div>`;
  const nothing = amount ? "" : `<p class="cognia-low" role="status">${uiText(entries.some(entry => entry.status !== "skipped") ? "cognia.import.no-change" : "cognia.import.nothing")}</p>`;
  draw(page, {
    title: name(source), note, wide: true, body: same + nothing + filter + fileList(entries, only),
    foot: renderButton({ label: uiText.text("cognia.import.another"), variant: "secondary", attrs: { "data-cognia-action": "import-again" } }) + cancelButton()
      + (amount ? renderButton({ label: uiText.text("cognia.import.confirm", { count: amount }), attrs: { "data-cognia-action": "import-commit", autofocus: "" } }) : ""),
  });
}

/** Shows one kind of result only; the same files, read once. */
export function showOnly(page: CogniaPage, status: string): void {
  now.only = ORDER.find(item => item === status) ?? "";
  drawPreview(page);
  page.dialog.querySelector<HTMLElement>(`[data-cognia-action=import-only][data-status="${now.only}"]`)?.focus();
}

/** Says whether a dropped folder is the one that came before, and looks again at what that does. */
export async function importAs(page: CogniaPage, update: boolean): Promise<void> {
  const { dropped, preview } = now;
  if (!dropped || !preview || dropped.update === update) return;
  dropped.update = update;
  now.only = "";
  now.preview = null;
  void discard(page, preview);
  await look(page, uiText.text("cognia.import.named", { name: dropped.name }), signal => sendDropped(page, dropped, signal));
}

/** Back to the first step; what was read and not brought in is let go. */
export async function importAgain(page: CogniaPage): Promise<void> {
  const { preview } = now;
  now = { ...now, control: null, preview: null, dropped: null, only: "" };
  drawPick(page);
  if (preview) await discard(page, preview);
}

/**
 * Third step: the preview comes in exactly as it was shown, and the dialog says what came of it. Once sent it is no longer the
 * dialog's to let go: closed or begun again meanwhile, the dialog stays as the person left it and a message says it came in.
 */
export async function commitImport(page: CogniaPage, button: HTMLButtonElement): Promise<void> {
  const turn = now, { preview } = turn;
  if (!preview) return;
  turn.preview = null;
  try {
    const { receipt } = await page.work.press(button, () => page.api<{ receipt: Receipt }>("/import/commit", { preview_id: preview.id }));
    const told = ([["new", receipt.added], ["update", receipt.updated], ["kept", receipt.kept], ["skipped", receipt.skipped], ["unchanged", receipt.unchanged]] as const)
      .filter(([, count]) => count).map(([status, count]) => uiText.text("cognia.import.result-part", { status: uiText.text(STATUS_KEY[status]), count }));
    if (now !== turn) {
      page.host.showToast([uiText.text("cognia.import.done"), ...told].join(" · "), { tone: "success" });
      await reload(page);
      return;
    }
    const rest = receipt.entries.filter(entry => entry.status === "skipped" || entry.status === "kept");
    draw(page, {
      title: uiText.text("cognia.import.done"), note: told.join(" · "), wide: rest.length > 0, body: rest.length ? fileList(rest, "") : "",
      foot: cancelButton(uiText.text("cognia.dialog.close")) + renderButton({ label: uiText.text("cognia.import.see-source"), attrs: { "data-cognia-action": "see-source", "data-id": receipt.source_id, autofocus: "" } }),
    });
    await reload(page);
  } catch (error) {
    if (now !== turn) { noticeFailure(page, error, { check_result: () => void reload(page) }); return; }
    turn.preview = preview;
    // A local directory must be chosen again for a fresh preview. Keep the person's choices, never retry the stale commit.
    if (localPath(preview.source) && (error as { code?: string } | null)?.code === "cognia.conflict") {
      void importAgain(page);
      dialogFailure(page, error);
      return;
    }
    dialogFailure(page, error, { retry: () => void commitImport(page, button), check_result: () => { page.dialog.close(); void reload(page); } });
  }
}

/** The list with only what this source brought. */
export async function seeSource(page: CogniaPage, id: string): Promise<void> {
  page.dialog.close();
  fold(page);
  await clearFilters(page, id);
}

/** The dialog closed: a read under way stops, and a preview nobody brought in is let go. */
export function stopImport(page: CogniaPage): void {
  now.control?.abort();
  if (now.preview) void discard(page, now.preview);
  now = { ...now, control: null, preview: null, dropped: null };
}

/**
 * The whole page takes a folder: in the list, or while one is being chosen. A page in its sandboxed frame may not walk a dropped
 * folder itself, but a directory field may take one, so while a drag is over the page an unseen one lies over it.
 */
export function installDrop(page: CogniaPage): void {
  const { root } = page, field = q<HTMLInputElement>(page, "[data-cognia-folder]");
  const takes = () => root.dataset.expanded !== "true" && (!page.dialog.open || Boolean(page.dialog.querySelector(".cognia-drop")));
  let over = false;
  window.molisDropZone?.(root, on => {
    over = on;
    root.toggleAttribute("data-dropping", on);
    if (on) { (page.dialog.open ? page.dialog : root).append(field); field.hidden = false; }
    // The drag ends before the field has taken what was dropped on it.
    else setTimeout(() => { if (!over) field.hidden = true; });
  }, types => types.includes("Files") && takes());
  field.addEventListener("change", () => {
    const files = [...field.files ?? []];
    field.value = "";
    if (files.length) void importDropped(page, files);
  });
}
