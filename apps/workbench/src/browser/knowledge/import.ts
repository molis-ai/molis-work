import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isSkippedFolder, materialTypeOf } from "@molis-ai/molis-work-contracts/services/materials";
import type { ArtifactImportResult as Imported, ArtifactDocumentSourceOffer } from "@molis-ai/molis-work-module-artifacts";
import type { DropMark } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { el, request } from "./common.js";

const uiText = globalThis.t;

/** What one request carries inline; larger files use the raw upload route to stay within the JSON request buffer. */
const MAX_BYTES = ARTIFACT_ORIGINAL_INLINE_MAX_BYTES;
/** Words and web pages, which the import takes as the version's own text. */
const textFile = (name: string) => { const type = materialTypeOf(name); return type === "text" || type === "html"; };
/** Files the Host recognizes while the import waits (a scanned PDF too), which take seconds to minutes. */
const slowFile = (name: string) => { const type = materialTypeOf(name); return type === "pdf" || type === "image"; };
interface Picked { file: File; path: string }
interface ImportSources { sources?: Record<string, boolean>; offered: ArtifactDocumentSourceOffer[]; connections: Array<{ connection_id: string; service_id: string; display_name: string; state: string }> }

/** A folder's files keep their path inside it; hidden files and the folders never walked for material (`isSkippedFolder`) are left out. */
const wanted = (path: string) => !path.split("/").some((segment, index, all) => index < all.length - 1 ? isSkippedFolder(segment) : segment.startsWith("."));

async function dropped(items: DataTransferItemList): Promise<Picked[]> {
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (!wanted(prefix + entry.name + (entry.isDirectory ? "/" : ""))) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      out.push({ file, path: prefix + file.name });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch.length) break;
      for (const child of batch) await walk(child, prefix + entry.name + "/");
    }
  };
  // The browser protects the drag store when the drop handler returns. Capture every root before awaiting file reads.
  const roots = [...items].map(item => item.webkitGetAsEntry()).filter((entry): entry is FileSystemEntry => entry !== null);
  for (const entry of roots) await walk(entry, "");
  return out;
}

async function bodyOf(file: File): Promise<Record<string, unknown>> {
  const bytes = await file.arrayBuffer();
  if (textFile(file.name)) {
    try { return { source: "file", filename: file.name, content: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; }
    catch { throw new Error(uiText.text("workbench.import.file-cannot-be-read-save-text-files-utf")); }
  }
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let index = 0; index < view.length; index += 0x8000) binary += String.fromCharCode(...view.subarray(index, index + 0x8000));
  return { source: "file", filename: file.name, original_file: { filename: file.name, mime: file.type || "application/octet-stream", data_base64: btoa(binary) } };
}

/** A file too big to carry inline: its raw bytes, with its name in a header. */
const rawOriginal = (file: File) => file.size > MAX_BYTES;
const originalRoute = (base: string) => base + "/import/original";
const originalHeaders = (file: File): Record<string, string> => ({ "x-molis-work-filename": encodeURIComponent(file.name) });

/** A row's note, cut to one line; the whole of it on hover. */
const note = (mark: HTMLElement | null | undefined, text: string) => { if (mark) { mark.textContent = text; mark.title = text; } };
const importWarning = (saved: Imported) => saved.warnings[0] === undefined ? undefined : globalThis.say.text(saved.warnings[0]);
function offerProblemText(problem: NonNullable<ArtifactDocumentSourceOffer["problem"]>): string {
  if (problem.text_key === "common.error.forbidden") return uiText.text("common.error.forbidden");
  if (problem.text_key === "common.error.unavailable") return uiText.text("common.error.unavailable");
  return problem.reason;
}
const FAILED = () => uiText.text("workbench.import.import-failed-check-file-link-document-permissions-connector");
type ImportBatch = { kind: "files" | "online"; phase: "running" | "stopping" };
const stopping = (batch: ImportBatch): boolean => batch.phase === "stopping";

/** Browser file/folder inputs and both drop surfaces feed the import owner's current selection. */
function bindFileSelection(root: HTMLElement, dialog: HTMLDialogElement, take: (items: Picked[]) => void, open: () => void): void {
  const $ = <T extends Element = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  for (const selector of ["[data-knowledge-import-pick]", "[data-knowledge-import-folder]"]) {
    const input = $<HTMLInputElement>(selector);
    input.addEventListener("change", () => {
      take([...input.files ?? []].map(file => ({ file, path: file.webkitRelativePath || file.name })));
      input.value = "";
    });
  }
  // Files dropped on the dialog's area, or on the side panel's list (which opens the dialog with them).
  const drop = $("[data-knowledge-import-drop]");
  const accept = (target: HTMLElement, opens: boolean) => {
    target.addEventListener("dragover", event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); });
    const mark: DropMark = on => target.classList.toggle("is-over", on);
    window.molisDropZone?.(target, mark, undefined, uiText.text("workbench.import.kind-content-can-t-be-dropped-here"));
    target.addEventListener("drop", event => {
      if (!event.dataTransfer?.items.length || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if (opens && !dialog.open) open();
      void dropped(event.dataTransfer.items).then(take).catch(() => undefined);
    });
  };
  accept(drop, false);
  const browse = root.querySelector<HTMLElement>("[data-side-files-browse]");
  if (browse) accept(browse, true);
}

/**
 * The side panel's import (specs/project-knowledge PMAT-14): several files, a folder or files dropped on the list, and online
 * documents through a connected account. Each is saved by the 成果库's import, one at a time, and organized after.
 */
export function bindKnowledgeImport(root: HTMLElement): void {
  const dialog = root.querySelector<HTMLDialogElement>("[data-knowledge-import-dialog]");
  if (!dialog || dialog.dataset.bound === "1") return;
  dialog.dataset.bound = "1";
  const $ = <T extends Element = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const base = (document.body.dataset.routePrefix || "") + "/api/artifacts";
  const status = $("[data-knowledge-import-status]");
  const pickedList = $("[data-knowledge-import-picked]");
  const submit = $<HTMLButtonElement>("[data-knowledge-import-submit]");
  const cancel = $<HTMLButtonElement>("footer [data-knowledge-import-close]");
  let picked: Picked[] = [];

  let active: ImportBatch | null = null;
  let pendingSources: Promise<ImportSources> | undefined;
  let connected = false;
  const kind = () => (dialog.querySelector<HTMLInputElement>("input[name=kind]:checked")?.value ?? "files");
  const controls = () => {
    submit.disabled = !!active || (kind() === "online" ? !connected : !picked.length);
    cancel.disabled = active?.phase === "stopping";
    cancel.textContent = uiText.text(active ? active.kind === "online" ? "workbench.import.hide" : "workbench.import.stop-remaining" : "common.control.cancel");
    if (active) dialog.setAttribute("aria-busy", "true"); else dialog.removeAttribute("aria-busy");
  };
  async function exclusive(batchKind: ImportBatch["kind"], run: (batch: ImportBatch) => Promise<void>) {
    if (active) return;
    const batch: ImportBatch = { kind: batchKind, phase: "running" };
    active = batch; controls();
    try { await run(batch); }
    finally {
      active = null; controls();
      root.querySelector<HTMLButtonElement>("[data-side-files-action=refresh]")?.click();
    }
  }

  const drawPicked = () => {
    const selection = document.createDocumentFragment();
    for (const item of picked) {
      const row = el("li");
      row.append(el("span", "", item.path), el("small"));
      selection.append(row);
    }
    pickedList.replaceChildren(selection);
    if (kind() !== "online") submit.disabled = !!active || !picked.length;
    status.textContent = picked.length ? uiText.text("workbench.import.count-count-chosen", { count: picked.length }) : "";
  };
  const take = (items: Picked[]) => {
    // The import service identifies content; two files may share a display path.
    picked = [...picked, ...items.filter(item => wanted(item.path))];
    // The running batch owns its result rows; new selections wait for the next batch.
    if (!active) drawPicked();
  };
  // Each kind says only its own state: the files picked (and whether there are any to import), or the chosen tool's connection.
  const switchKind = async () => {
    const online = kind() === "online";
    $("[data-knowledge-import-local]").hidden = online;
    $("[data-knowledge-import-online]").hidden = !online;
    if (online) { if (!active) status.textContent = ""; await connections(true); } else if (!active) drawPicked();
  };
  async function connections(refresh = false) {
    const note = $("[data-knowledge-import-connection-note]");
    const picker = $<HTMLSelectElement>("[data-knowledge-import-source]");
    const pending = refresh || !pendingSources ? request()<ImportSources>(base + "/import/sources") : pendingSources;
    pendingSources = pending;
    connected = false;
    controls();
    let sources: ImportSources;
    try { sources = await pending; }
    catch (error) {
      if (pending === pendingSources) {
        pendingSources = undefined;
        note.textContent = request().text(error, uiText.text("workbench.import.connection-state-cannot-be-loaded"));
      }
      return;
    }
    if (pending !== pendingSources) return;
    if (refresh) {
      const selected = picker.value;
      picker.replaceChildren(...sources.offered.map(offer => new Option(globalThis.say.text(offer.label_ref), offer.source)));
      if (sources.offered.some(offer => offer.source === selected)) picker.value = selected;
    }
    const offer = sources.offered.find(item => item.source === picker.value);
    const problem = offer?.problem;
    const service = offer?.service_id;
    const rows = problem ? [] : sources.connections.filter(row => row.service_id === service && row.state === "connected");
    const select = $<HTMLSelectElement>("[data-knowledge-import-connection]");
    select.replaceChildren(...rows.map(row => new Option(row.display_name, row.connection_id)));
    select.disabled = Boolean(problem) || rows.length === 0;
    const ready = offer !== undefined && !problem && rows.length > 0 && sources.sources?.[offer.source] !== false;
    note.textContent = problem
      ? offerProblemText(problem)
      : !offer
        ? uiText.text("common.error.unavailable")
        : ready
          ? uiText.text("workbench.import.document-read-account-needs-read-access")
          : rows.length > 0
            ? uiText.text("common.error.unavailable")
            : uiText.text("workbench.import.document-tool-not-connected-yet-connect-capabilities-connections");
    connected = ready;
    if (kind() === "online") submit.disabled = !!active || !connected;
  }

  const one = async (body: Record<string, unknown>) => request()<Imported>(base + "/import", { body, fallback: FAILED() });
  async function importFiles(batch: ImportBatch) {
    const queue = picked;
    if (!queue.length) return;
    drawPicked();
    let done = 0, failed = 0, attempted = 0;
    const imported = new Set<Picked>();
    const rows = [...pickedList.children] as HTMLElement[];
    for (const [index, item] of queue.entries()) {
      if (stopping(batch)) break;
      attempted++;
      const mark = rows[index]?.querySelector("small");
      status.textContent = slowFile(item.path) ? uiText.text("workbench.import.importing-count-name-recognizing-text-takes-moment", { at: index + 1, count: queue.length, name: item.path })
        : uiText.text("workbench.import.importing-count-name", { at: index + 1, count: queue.length, name: item.path });
      try {
        const raw = rawOriginal(item.file);
        const body = raw ? undefined : await bodyOf(item.file);
        if (stopping(batch)) { attempted--; break; }
        const saved = raw ? await request()<Imported>(originalRoute(base), { file: item.file, headers: originalHeaders(item.file), fallback: FAILED() })
          : await one(body!);
        done += 1;
        imported.add(item);
        rows[index]?.classList.add("is-done");
        note(mark, saved.reused ? uiText.text("workbench.import.unchanged") : importWarning(saved) ?? uiText.text("workbench.import.imported"));
      } catch (error) {
        failed += 1;
        rows[index]?.classList.add("is-failed");
        note(mark, request().text(error));
      }
    }
    // Keep the unattempted tail ahead of failures, so a rejected batch cannot block later files forever.
    picked = [...queue.slice(attempted), ...picked.slice(queue.length), ...queue.slice(0, attempted).filter(item => !imported.has(item))];

    const result = failed ? uiText.text("workbench.import.done-imported-failed-not-imported-reasons-above", { done, failed }) : uiText.text("workbench.import.done-imported-organizing-now", { done });
    const remaining = picked.length - failed;
    status.textContent = batch.phase === "stopping" ? uiText.text("workbench.import.stopped", { done, failed, remaining }) : result + (remaining ? " " + uiText.text("workbench.import.remaining-files", { count: remaining }) : "");
  }

  async function importOnline() {
    const url = $<HTMLInputElement>("[data-knowledge-import-url]").value.trim();
    if (!/^https:\/\//u.test(url)) { status.textContent = uiText.text("workbench.import.enter-document-s-https-url"); return; }
    status.textContent = uiText.text("workbench.import.reading-saving");
    try {
      const saved = await one({ source: $<HTMLSelectElement>("[data-knowledge-import-source]").value, url, connection_id: $<HTMLSelectElement>("[data-knowledge-import-connection]").value });
      status.textContent = uiText.text("workbench.import.imported-title-organizing-now", { title: saved.title });
    } catch (error) {
      status.textContent = request().text(error);
      await connections(true);
    }
  }

  submit.addEventListener("click", () => void (kind() === "online" ? exclusive("online", importOnline) : exclusive("files", importFiles)));
  cancel.addEventListener("click", () => {
    if (!active) {
      picked = [];

      drawPicked();
      dialog.close();
      return;
    }
    if (active.kind === "online") { dialog.close(); return; }
    active.phase = "stopping"; controls();
    status.textContent = uiText.text("workbench.import.stopping");
  });
  dialog.querySelectorAll<HTMLInputElement>("input[name=kind]").forEach(input => input.addEventListener("change", () => void switchKind()));
  $("[data-knowledge-import-source]").addEventListener("change", () => void connections());
  dialog.querySelectorAll("header [data-knowledge-import-close]").forEach(control => control.addEventListener("click", () => dialog.close()));
  const open = () => { if (!active) status.textContent = ""; dialog.showModal(); void switchKind(); };
  bindFileSelection(root, dialog, take, open);
  root.querySelector("[data-knowledge-import-open]")?.addEventListener("click", open);
}
