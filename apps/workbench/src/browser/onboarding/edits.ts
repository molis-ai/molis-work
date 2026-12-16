import { keepFailure } from "./api.js";
import { pickedFile } from "./files.js";
import type { Saves } from "./saves.js";
import { included, invalidateSource, invalidateSourceForEdit, type Sources } from "./selection.js";
import type { Choices, Page, Progress, Selection } from "./state.js";
import type { Render } from "./types.js";
import type { Uploads } from "./uploads.js";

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
export function bindEdits(host: Editor) {
  const { root, app, selection, page, progress, choices, render, updateBlankName, refreshSelection } = host;
  const { source } = selection,
    { mailConnections, mailProvider } = host.sources;
  const { save, scheduleSave, flushInput, preserveEdits, saveDraft } = host.saves;
  const { acceptUpload } = host.uploads;
  root.addEventListener("input", (e) => {
    const field = e.target as HTMLInputElement;
    if (field.id === "cx-project-title" || field.id === "cx-summary-editor") {
      preserveEdits();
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
      const s = source(field.dataset.kind!)!,
        key = field.dataset.field as "text" | "url";
      if (s[key] !== field.value) invalidateSource(s);
      s[key] = field.value;
      if (s.kind === "browser" && key === "text") s.selected = Boolean(s.text?.trim());
      refreshSelection(app, render);
      scheduleSave((e) => {
        page.error = keepFailure(e);
        render();
      });
    }
  });
  root.addEventListener("change", async (e) => {
    const el = e.target as HTMLInputElement;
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
        void save();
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
        preserveEdits();
        await saveDraft();
        return;
      }
      if (el.dataset.filesAll !== undefined) {
        const s = source(el.dataset.filesAll)!;
        if (!s.metadata!.files.length) s.selected = el.checked;
        else {
          const all = included(s).length === s.metadata!.files.length;
          invalidateSourceForEdit(s);
          s.excluded = all ? s.metadata!.files.map((f) => f.path) : [];
        }
        changed = true;
      } else if (el.dataset.field) {
        if (el.tagName !== "SELECT") {
          const pending = flushInput();
          if (pending) await pending;
          return;
        }
        const s = source(el.dataset.kind!)!;
        invalidateSource(s);
        if (el.dataset.field === "days") s.days = Number(el.value);
        else s[el.dataset.field as "service_id" | "connection_id"] = el.value;
        if (el.dataset.field === "service_id") {
          s.connection_id = "";
          const conns = mailConnections(s);
          if (conns.length === 1) s.connection_id = conns[0].connection_id;
          s.selected = Boolean(s.connection_id);
        }
        if (el.dataset.field === "connection_id") {
          s.selected = Boolean(el.value);
          if (s.kind === "mail" && !s.service_id && mailProvider(s)) s.service_id = mailProvider(s)!.service_id;
        }
        changed = true;
      } else if (el.dataset.file || el.dataset.folder) {
        const s = source((el.dataset.file || el.dataset.folder)!)!;
        invalidateSourceForEdit(s);
        const path = el.dataset.folder ? el.dataset.path! : s.metadata!.files[Number(el.dataset.index)].path;
        let excluded = new Set(s.excluded || []);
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
        await acceptUpload(el.dataset.upload, Array.from(el.files!, pickedFile));
        changed = true;
      }
      if (changed) await save();
    } catch (e) {
      page.error = keepFailure(e);
      failed = true;
    } finally {
      page.busy = false;
      progress.counting = null;
      if (changed || failed) render(el.id);
    }
  });
}
