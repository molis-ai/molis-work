import type { Flow } from "./journey.js";
import type { ModelSlide } from "./model-slide.js";
import type { Frame, Welcome } from "./parts.js";
import type { Dialogs } from "./review.js";
import { directories as places, included, invalidateSource, invalidateSourceForEdit, type Sessions, type Sources } from "./selection.js";
import { pickerOf } from "./sources.js";
import {
  api,
  invoke,
  keepFailure,
  native,
  pickedFile,
  type Choices,
  type Page,
  type Progress,
  type Render,
  type Saves,
  type Selection,
  type SourceKind,
  type UploadFile,
} from "./state.js";
import type { Directories, Uploads } from "./uploads.js";

interface ActionHost extends Frame {
  selection: Selection;
  page: Page;
  progress: Progress;
  render: Render;
  directories: Directories;
  uploads: Uploads;
  flow: Flow;
  sessions: Sessions;
  sources: Sources;
  dialogs: Dialogs;
  saves: Saves;
  welcome: Welcome;
  model: ModelSlide;
  exitPath: string;
}

async function runBusy(
  page: Page,
  render: Render,
  work: () => Promise<void>,
  opts?: { keepError?: boolean; clearCounting?: Progress },
) {
  page.busy = true;
  if (!opts?.keepError) page.error = "";
  render();
  try {
    await work();
  } catch (err) {
    page.error = keepFailure(err);
  } finally {
    page.busy = false;
    if (opts?.clearCounting) opts.clearCounting.counting = null;
    render();
  }
}

async function handleScanOrControlClick(host: ActionHost, b: HTMLButtonElement): Promise<boolean> {
  const { page, progress, selection, render, directories, uploads } = host;
  if (b.dataset.detailKind) {
    host.dialogs.showFileDetail(b);
    return true;
  }
  if (b.dataset.action === "stop-scan") {
    uploads.stop();
    directories.stopDirectoryScan();
    return true;
  }
  if (b.dataset.action === "continue-scan") {
    const dirTarget = b.dataset.continueDir ? selection.source(b.dataset.continueDir) : directories.pausedNativeDir();
    if (progress.pausedScan || dirTarget)
      await runBusy(
        page,
        render,
        async () => {
          if (progress.pausedScan) await uploads.resume(progress.pausedScan);
          else if (dirTarget) await directories.metadata(dirTarget, dirTarget.metadata?.total_entries || 0);
          await host.saves.save();
        },
        { clearCounting: progress },
      );
    return true;
  }
  if (b.dataset.action === "continue-upload") {
    const paused = progress.pausedUploads.get(b.dataset.continueUpload!);
    if (paused)
      await runBusy(
        page,
        render,
        async () => {
          await uploads.resume(paused);
          progress.pausedUploads.delete(b.dataset.continueUpload!);
          await host.saves.save();
        },
        { clearCounting: progress },
      );
    return true;
  }
  if (b.dataset.moreFiles) {
    page.scopeVisible[b.dataset.moreFiles] = (page.scopeVisible[b.dataset.moreFiles] || 200) + 400;
    render();
    return true;
  }
  if (b.dataset.mrFilter) {
    page.mrFilter = b.dataset.mrFilter;
    render();
    return true;
  }
  if (b.dataset.secretKey) {
    await runBusy(page, render, () => host.flow.decideSecret(b.dataset.secretKey!, b.dataset.secretDecision));
    return true;
  }
  if (b.dataset.fold) {
    if (page.folded.has(b.dataset.fold)) page.folded.delete(b.dataset.fold);
    else page.folded.add(b.dataset.fold);
    render();
    return true;
  }
  if (b.id === "cx-exit") {
    try {
      await host.saves.pending();
      location.assign(host.exitPath);
    } catch (err) {
      page.error = keepFailure(err);
      render();
    }
    return true;
  }
  return false;
}

async function handleSourceClick(host: ActionHost, b: HTMLButtonElement): Promise<boolean> {
  const { app, arrival, page, selection, render, directories } = host;
  const { source, grants } = selection;
  if (b.dataset.open && pickerOf(b.dataset.open)) {
    document.getElementById("cx-upload-" + pickerOf(b.dataset.open))?.click();
    return true;
  }
  if (b.dataset.open) {
    page.expanded = page.expanded === b.dataset.open ? null : b.dataset.open;
    render();
    arrival.arrive(
      app.querySelector(".ob-source__cfg"),
      [
        { opacity: 0, transform: "translateY(-4px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 250 },
    );
    app.querySelector<HTMLElement>("#cx-browser-text")?.focus({ preventScroll: true });
    return true;
  }
  if (await host.sessions.sessionsAct(b)) return true;
  if (b.dataset.pick) {
    const kind = b.dataset.pick as SourceKind,
      s = source(kind)!;
    await runBusy(page, render, async () => {
      if (s.selected) s.selected = false;
      else if (grants[kind]?.state === "ready") {
        await directories.metadata(s);
        s.selected = Boolean(s.metadata);
      } else {
        await directories.authorize(kind);
        if (grants[kind]?.state === "ready") {
          await directories.metadata(s);
          s.selected = Boolean(s.metadata);
        }
      }
      await host.saves.save();
    });
    return true;
  }
  if (b.dataset.rangePick !== undefined) {
    const days = Number(b.dataset.rangePick);
    await runBusy(page, render, async () => {
      for (const kind of places) {
        const s = source(kind)!;
        if (!s) continue;
        const changed = (s.days ?? 30) !== days;
        s.days = days;
        if (!changed || !s.selected || grants[kind]?.state !== "ready") continue;
        invalidateSource(s);
        delete s.metadata;
        s.excluded = [];
        await directories.metadata(s);
        s.selected = Boolean(s.metadata);
      }
      await host.saves.save();
    });
    return true;
  }
  if (b.dataset.remove) {
    await runBusy(page, render, () => host.flow.removeSource(b.dataset.remove!), { keepError: true });
    return true;
  }
  if (b.dataset.cite) {
    await host.dialogs.cite(b);
    return true;
  }
  if (b.dataset.authorize || b.dataset.forget || b.dataset.refresh || b.dataset.skip || b.dataset.range || b.dataset.add) {
    await runBusy(page, render, async () => {
      if (b.dataset.authorize) {
        const kind = b.dataset.authorize as SourceKind;
        await directories.authorize(kind);
        const s = source(kind)!;
        if (host.sources.ready(s)) {
          await directories.metadata(s);
          s.selected = Boolean(s.metadata);
        }
      } else if (b.dataset.forget) {
        const kind = b.dataset.forget as SourceKind;
        grants[kind] = await invoke("context_directory_forget", { id: kind });
        const s = source(kind)!;
        invalidateSource(s);
        delete s.metadata;
        delete s.path;
        s.selected = false;
      } else if (b.dataset.refresh) {
        const s = source(b.dataset.refresh)!;
        page.folded.delete(s.kind);
        invalidateSource(s);
        await directories.metadata(s);
      } else if (b.dataset.range) {
        const s = source(b.dataset.range)!;
        page.folded.delete(s.kind);
        invalidateSource(s);
        s.days = Number(b.dataset.days);
        s.excluded = [];
        await directories.metadata(s);
      } else if (b.dataset.skip) source(b.dataset.skip)!.selected = false;
      else if (b.dataset.add) {
        selection.journey!.previewed = false;
        page.expanded = b.dataset.add === "directory" ? "folder" : b.dataset.add;
      }
      await host.saves.save();
    });
    return true;
  }
  if (b.dataset.obTemplate) {
    await host.model.pick(b.dataset.obTemplate);
    return true;
  }
  return false;
}

async function handleNamedActionClick(host: ActionHost, b: HTMLButtonElement, action: string) {
  const { page, selection, render, model } = host;
  if (action === "intro-next" || action === "intro-back") {
    if (page.introStep === "opening") {
      await host.welcome.leaveOpening("language");
      return;
    }
    host.welcome.setIntro(
      action === "intro-next"
        ? page.introStep === "language"
          ? "appearance"
          : null
        : page.introStep === "appearance"
          ? "language"
          : "appearance",
    );
    render();
    return;
  }
  if (action === "choose-account") {
    selection.source("mail")!.selected = true;
    page.expanded = "mail";
    render("cx-account");
    try {
      await host.saves.save();
    } catch (err) {
      page.error = keepFailure(err);
      render();
    }
    return;
  }
  if (action === "edit") {
    host.saves.preserveEdits();
    if (page.editing) {
      try {
        await host.saves.saveDraft();
      } catch (err) {
        page.error = keepFailure(err);
        render("cx-summary-editor");
        return;
      }
    }
    page.editing = !page.editing;
    render(page.editing ? "cx-summary-editor" : "cx-project-title");
    return;
  }
  if (action === "blank" || action === "materials-only") {
    page.materialsOnly = action === "materials-only";
    page.blank = true;
    page.error = "";
    render("cx-blank-name");
    return;
  }
  if (action === "back") {
    page.blank = false;
    page.materialsOnly = false;
    page.error = "";
    render();
    return;
  }
  if (action === "personal") {
    page.busy = true;
    render();
    try {
      await host.saves.pending();
      const result = await api<{ path: string }>("/api/onboarding/personal", {});
      location.assign(result.path);
    } catch (err) {
      page.error = keepFailure(err);
      page.busy = false;
      render();
    }
    return;
  }
  if (action === "load-again") {
    selection.journey = null;
    page.loadError = "";
    page.error = "";
    render();
    await host.flow.load();
    return;
  }
  if (action === "model" || action === "model-back" || action === "model-save" || action === "model-test") {
    await model.act(action);
    return;
  }
  if (action === "take-continue") {
    location.assign(host.flow.projectLocation());
    return;
  }
  page.busy = true;
  page.error = "";
  try {
    await window.molisBusy!(b, async () => {
      if (action === "new-journey") await host.flow.restart();
      else if (action === "resume") {
        await host.saves.save();
        const url = new URL(location.href);
        url.searchParams.set("journey", selection.config.resume!.id);
        url.searchParams.delete("oauth");
        location.assign(url);
      } else if (action === "skip-auth") await host.flow.skipAuth();
      else if (action === "sources") {
        selection.journey!.previewed = false;
        await host.saves.save();
      } else if (action === "prepare") await host.flow.prepare();
      else if (action === "connect") await host.flow.connect(selection.journey!.previewed === true);
      else if (action === "start" || action === "retry") await host.flow.start();
      else if (action === "restart") await host.flow.reopen();
      else if (action === "adopt") await host.flow.adopt();
    });
  } catch (err) {
    page.error = keepFailure(err);
  } finally {
    page.busy = false;
    render();
  }
}

export function bindActions(host: ActionHost) {
  host.frame.addEventListener("click", async (e) => {
    if ((e.target as Element).closest('a[href^="/locale"]')) return;
    // Size and “未读取” sit outside the name's label; the whole row is the choice.
    const rowHit = (e.target as Element).closest(".mw-file-row");
    if (rowHit && !(e.target as Element).closest("label,button,a,input")) {
      const box = rowHit.querySelector<HTMLInputElement>("input.mw-check");
      if (box) {
        box.click();
        return;
      }
    }
    const b = (e.target as Element).closest("button");
    if (!b || b.disabled) return;
    if (await handleScanOrControlClick(host, b)) return;
    if (await handleSourceClick(host, b)) return;
    if (b.dataset.action) await handleNamedActionClick(host, b, b.dataset.action);
  });
}

interface Editor {
  root: HTMLElement;
  app: HTMLElement;
  selection: Selection;
  page: Page;
  progress: Progress;
  choices: Choices;
  sources: Sources;
  saves: Saves;
  uploads: Uploads;
  render: Render;
  updateBlankName(field: HTMLInputElement): void;
  refreshSelection(app: HTMLElement, render: Render): void;
}

async function handleEditChange(host: Editor, el: HTMLInputElement) {
  const { app, selection, page, progress, choices, render } = host;
  // The name is kept by input. Redrawing here after an error would replace the form before it can submit again.
  if (!(el instanceof HTMLElement) || !app.contains(el) || el.id === "cx-blank-name") return;
  // Only what changes the selection is saved; leaving the name field, say, must not touch it (a journey already read refuses).
  // Redraw for this change or its own failure only. An earlier failure still on screen must not redraw here: a field's
  // change fires as the press that leaves it lands, and a redraw then replaces the pressed button, so its click never comes.
  let changed = false,
    failed = false;
  try {
    if (el.dataset.draftsTaker !== undefined) {
      choices.draftsPicked = el.dataset.draftsTaker;
      void host.saves.save();
      return;
    }
    if (el.dataset.documentsTaker !== undefined) {
      choices.documentsPicked = el.dataset.documentsTaker;
      return;
    }
    if (el.dataset.take !== undefined) {
      choices.takePicked = el.checked ? el.dataset.take : "";
      document.querySelectorAll<HTMLInputElement>("[data-take]").forEach((box) => {
        if (box !== el) box.checked = false;
      });
      return;
    }
    if (el.dataset.draft) {
      if (el.checked) choices.draftPicked!.add(el.dataset.draft);
      else choices.draftPicked!.delete(el.dataset.draft);
      render();
      return;
    }
    if (el.id === "cx-project-title" || el.id === "cx-summary-editor") {
      host.saves.preserveEdits();
      await host.saves.saveDraft();
      return;
    }
    if (el.dataset.filesAll !== undefined) {
      const s = selection.source(el.dataset.filesAll)!;
      if (!s.metadata!.files.length) s.selected = el.checked;
      else {
        const all = included(s).length === s.metadata!.files.length;
        invalidateSourceForEdit(s);
        s.excluded = all ? s.metadata!.files.map((f) => f.path) : [];
      }
      changed = true;
    } else if (el.dataset.field) {
      if (el.tagName !== "SELECT") {
        const pending = host.saves.flushInput();
        if (pending) await pending;
        return;
      }
      const s = selection.source(el.dataset.kind!)!;
      invalidateSource(s);
      if (el.dataset.field === "days") s.days = Number(el.value);
      else s[el.dataset.field as "service_id" | "connection_id"] = el.value;
      if (el.dataset.field === "service_id") {
        s.connection_id = "";
        const conns = host.sources.mailConnections(s);
        if (conns.length === 1) s.connection_id = conns[0].connection_id;
        s.selected = Boolean(s.connection_id);
      }
      if (el.dataset.field === "connection_id") {
        s.selected = Boolean(el.value);
        if (s.kind === "mail" && !s.service_id && host.sources.mailProvider(s)) s.service_id = host.sources.mailProvider(s)!.service_id;
      }
      changed = true;
    } else if (el.dataset.file || el.dataset.folder) {
      const s = selection.source((el.dataset.file || el.dataset.folder)!)!;
      invalidateSourceForEdit(s);
      const path = el.dataset.folder ? el.dataset.path! : s.metadata!.files[Number(el.dataset.index)].path;
      const excluded = new Set(s.excluded || []);
      if (el.checked) {
        for (const p of excluded) if (p === path || p.startsWith(path + "/")) excluded.delete(p);
        if (el.dataset.file) {
          for (const p of [...excluded])
            if (path.startsWith(p + "/")) {
              excluded.delete(p);
              for (const f of s.metadata!.files) if (f.path.startsWith(p + "/") && f.path !== path) excluded.add(f.path);
            }
        }
      } else excluded.add(path);
      s.excluded = [...excluded];
      changed = true;
    } else if (el.dataset.upload) {
      await host.uploads.acceptUpload(el.dataset.upload, Array.from(el.files!, pickedFile));
      changed = true;
    }
    if (changed) await host.saves.save();
  } catch (e) {
    page.error = keepFailure(e);
    failed = true;
  } finally {
    page.busy = false;
    progress.counting = null;
    if (changed || failed) render(el.id);
  }
}

export function bindEdits(host: Editor) {
  const { root, app, selection, page, render, updateBlankName, refreshSelection } = host;
  root.addEventListener("input", (e) => {
    const field = e.target as HTMLInputElement;
    if (field.id === "cx-project-title" || field.id === "cx-summary-editor") {
      host.saves.preserveEdits();
      const preview = app.querySelector(".ob-project-name");
      if (preview && field.id === "cx-project-title")
        preview.textContent = field.value.trim() || globalThis.t.text("workbench.context-onboarding.new-project");
      return;
    }
    if (field.id === "cx-blank-name") {
      updateBlankName(field);
      return;
    }
    if (field.dataset.field && field.tagName !== "SELECT") {
      const s = selection.source(field.dataset.kind!)!,
        key = field.dataset.field as "text" | "url";
      if (s[key] !== field.value) invalidateSource(s);
      s[key] = field.value;
      if (s.kind === "browser" && key === "text") s.selected = Boolean(s.text?.trim());
      refreshSelection(app, render);
      host.saves.scheduleSave((err) => {
        page.error = keepFailure(err);
        render();
      });
    }
  });
  root.addEventListener("change", (e) => void handleEditChange(host, e.target as HTMLInputElement));
}

type DropItem = { entry: FileSystemEntry | null; file: File | null };
export function bindDrop(
  root: HTMLElement,
  page: Page,
  progress: Progress,
  { acceptUpload }: Uploads,
  render: Render,
  save: () => Promise<unknown>,
) {
  // Files and folders dragged onto the sources are taken like the ones picked (BLIND-16): files join 「选择文件」; a folder, in the web
  // page, is the folder source with its paths kept (the desktop app reads folders where they are, so there its files join the files).
  const dropped = async (items: DropItem[]) => {
    const files: UploadFile[] = [],
      folder: UploadFile[] = [];
    const read = (entry: FileSystemEntry) => new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    const walk = async (entry: FileSystemEntry, into: UploadFile[]): Promise<void> => {
      if (entry.isFile) {
        into.push({ path: entry.fullPath.replace(/^\//, ""), file: await read(entry) });
        return;
      }
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (
        let batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        batch.length;
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      ) {
        for (const child of batch) await walk(child, into);
      }
    };
    // An item with no entry (a browser that gives none) is still its file.
    for (const { entry, file } of items) {
      if (entry?.isDirectory) await walk(entry, native ? files : folder);
      else if (entry) files.push(pickedFile(await read(entry)));
      else if (file) files.push(pickedFile(file));
    }
    if (folder.length) await acceptUpload("directory", folder);
    if (files.length) await acceptUpload("files", files);
    return folder.length + files.length > 0;
  };
  window.molisDropZone?.(".ob-sources", (on) => document.querySelector(".ob-sources")?.toggleAttribute("data-dropping", on));
  root.addEventListener("dragover", (e) => {
    if (!(e.target as Element).closest?.(".ob-sources") || page.busy || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  root.addEventListener("drop", async (e) => {
    if (!(e.target as Element).closest?.(".ob-sources") || page.busy || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    // The items are read now: the drop's list is gone once this handler waits.
    const items = [...e.dataTransfer.items]
      .filter((item) => item.kind === "file")
      .map((item) => ({ entry: item.webkitGetAsEntry?.() || null, file: item.getAsFile() }));
    try {
      page.busy = true;
      render();
      if (await dropped(items)) await save();
    } catch (failure) {
      page.error = keepFailure(failure);
    } finally {
      page.busy = false;
      progress.counting = null;
      render();
    }
  });
}
