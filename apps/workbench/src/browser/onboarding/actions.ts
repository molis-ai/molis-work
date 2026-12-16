import { api, keepFailure } from "./api.js";
import type { Dialogs } from "./dialogs.js";
import type { Directories } from "./directories.js";
import { invoke } from "./files.js";
import type { Flow } from "./journey.js";
import type { ModelSlide } from "./model-slide.js";
import type { Frame } from "./render.js";
import type { Saves } from "./saves.js";
import { directories as places, invalidateSource, type Sources } from "./selection.js";
import type { Sessions } from "./sessions.js";
import { pickerOf } from "./sources.js";
import type { Page, Progress, Selection } from "./state.js";
import type { Render, SourceKind } from "./types.js";
import type { Uploads } from "./uploads.js";
import { introKey, preferences, type Welcome } from "./welcome.js";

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
}
export function bindActions(host: ActionHost) {
  const { frame: root, app, arrival, firstRun, page, progress, selection, render, directories, uploads, model } = host;
  const { source, grants } = selection,
    { ready } = host.sources;
  const { save, pending, saveDraft, preserveEdits } = host.saves;
  const { metadata, authorize, pausedNativeDir } = directories;
  const { showFileDetail, cite } = host.dialogs,
    { sessionsAct } = host.sessions;
  const { leaveOpening, setIntro } = host.welcome;
  const { decideSecret, removeSource, load, restart, skipAuth, start, connect, prepare, reopen, adopt, projectLocation } = host.flow;
  root.addEventListener("click", async (e) => {
    const link = (e.target as Element).closest('a[href^="/locale"]');
    if (link) {
      return;
    }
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
    if (b.dataset.detailKind) {
      showFileDetail(b);
      return;
    }
    if (b.dataset.action === "stop-scan") {
      uploads.stop();
      directories.stopDirectoryScan();
      return;
    }
    if (b.dataset.action === "continue-scan") {
      const dirTarget = b.dataset.continueDir ? source(b.dataset.continueDir) : pausedNativeDir();
      if (progress.pausedScan || dirTarget) {
        page.busy = true;
        page.error = "";
        render();
        try {
          if (progress.pausedScan) await uploads.resume(progress.pausedScan);
          else if (dirTarget) await metadata(dirTarget, dirTarget.metadata?.total_entries || 0);
          await save();
        } catch (err) {
          page.error = keepFailure(err);
        } finally {
          page.busy = false;
          progress.counting = null;
          render();
        }
      }
      return;
    }
    if (b.dataset.action === "continue-upload") {
      const paused = progress.pausedUploads.get(b.dataset.continueUpload!);
      if (paused) {
        page.busy = true;
        page.error = "";
        render();
        try {
          await uploads.resume(paused);
          progress.pausedUploads.delete(b.dataset.continueUpload!);
          await save();
        } catch (err) {
          page.error = keepFailure(err);
        } finally {
          page.busy = false;
          progress.counting = null;
          render();
        }
      }
      return;
    }
    if (b.dataset.moreFiles) {
      page.scopeVisible[b.dataset.moreFiles] = (page.scopeVisible[b.dataset.moreFiles] || 200) + 400;
      render();
      return;
    }
    if (b.dataset.mrFilter) {
      page.mrFilter = b.dataset.mrFilter;
      render();
      return;
    }
    if (b.dataset.secretKey) {
      page.busy = true;
      page.error = "";
      render();
      try {
        await decideSecret(b.dataset.secretKey, b.dataset.secretDecision);
      } catch (err) {
        page.error = keepFailure(err);
      } finally {
        page.busy = false;
        render();
      }
      return;
    }
    if (b.dataset.fold) {
      if (page.folded.has(b.dataset.fold)) page.folded.delete(b.dataset.fold);
      else page.folded.add(b.dataset.fold);
      render();
      return;
    }
    if (b.id === "cx-exit") {
      try {
        await pending();
        if (firstRun) await api("/api/onboarding/dismiss", { kind: "first_run" });
        try {
          sessionStorage.removeItem(introKey);
        } catch {
          /* Ignore sessionStorage cleanup failure on exit. */
        }
        location.assign("/");
      } catch (err) {
        page.error = keepFailure(err);
        render();
      }
      return;
    }
    if (b.id === "cx-theme") {
      // Let the document's delegated preference handler apply this click like an appearance choice.
      const theme = preferences.theme();
      const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
      b.dataset.themeOption = dark ? "light" : "dark";
      document.addEventListener("click", () => {
        delete b.dataset.themeOption;
        b.removeAttribute("aria-pressed");
      }, { once: true });
      return;
    }
    if (b.dataset.open && pickerOf(b.dataset.open)) {
      document.getElementById("cx-upload-" + pickerOf(b.dataset.open))?.click();
      return;
    }
    if (b.dataset.open) {
      page.expanded = page.expanded === b.dataset.open ? null : b.dataset.open;
      render();
      const cfg = app.querySelector(".ob-source__cfg");
      arrival.arrive(
        cfg,
        [
          { opacity: 0, transform: "translateY(-4px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 250 },
      );
      app.querySelector<HTMLElement>("#cx-browser-text")?.focus({ preventScroll: true });
      return;
    }
    if (await sessionsAct(b)) return;
    if (b.dataset.pick) {
      const kind = b.dataset.pick as SourceKind,
        s = source(kind)!;
      page.busy = true;
      page.error = "";
      render();
      try {
        if (s.selected) s.selected = false;
        else if (grants[kind]?.state === "ready") {
          await metadata(s);
          s.selected = Boolean(s.metadata);
        } else {
          await authorize(kind);
          if (grants[kind]?.state === "ready") {
            await metadata(s);
            s.selected = Boolean(s.metadata);
          }
        }
        await save();
      } catch (err) {
        page.error = keepFailure(err);
      } finally {
        page.busy = false;
        render();
      }
      return;
    }
    if (b.dataset.rangePick !== undefined) {
      const days = Number(b.dataset.rangePick);
      page.busy = true;
      page.error = "";
      render();
      try {
        for (const kind of places) {
          const s = source(kind)!;
          if (!s) continue;
          const changed = (s.days ?? 30) !== days;
          s.days = days;
          if (!changed || !s.selected || grants[kind]?.state !== "ready") continue;
          invalidateSource(s);
          delete s.metadata;
          s.excluded = [];
          await metadata(s);
          s.selected = Boolean(s.metadata);
        }
        await save();
      } catch (err) {
        page.error = keepFailure(err);
      } finally {
        page.busy = false;
        render();
      }
      return;
    }
    if (b.dataset.remove) {
      page.busy = true;
      render();
      try {
        await removeSource(b.dataset.remove);
      } catch (err) {
        page.error = keepFailure(err);
      } finally {
        page.busy = false;
        render();
      }
      return;
    }
    if (b.dataset.cite) {
      await cite(b);
      return;
    }
    if (b.dataset.authorize || b.dataset.forget || b.dataset.refresh || b.dataset.skip || b.dataset.range || b.dataset.add) {
      page.busy = true;
      page.error = "";
      render();
      try {
        if (b.dataset.authorize) {
          const kind = b.dataset.authorize as SourceKind;
          await authorize(kind);
          const s = source(kind)!;
          if (ready(s)) {
            await metadata(s);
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
          await metadata(s);
        } else if (b.dataset.range) {
          const s = source(b.dataset.range)!;
          page.folded.delete(s.kind);
          invalidateSource(s);
          s.days = Number(b.dataset.days);
          s.excluded = [];
          await metadata(s);
        } else if (b.dataset.skip) source(b.dataset.skip)!.selected = false;
        else if (b.dataset.add) {
          selection.journey!.previewed = false;
          page.expanded = b.dataset.add === "directory" ? "folder" : b.dataset.add;
        }
        await save();
      } catch (err) {
        page.error = keepFailure(err);
      } finally {
        page.busy = false;
        render();
      }
      return;
    }
    if (b.dataset.obTemplate) {
      await model.pick(b.dataset.obTemplate);
      return;
    }
    const action = b.dataset.action;
    if (!action) return;
    if (action === "intro-next" || action === "intro-back") {
      if (page.introStep === "opening") {
        await leaveOpening("language");
        return;
      }
      setIntro(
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
      source("mail")!.selected = true;
      page.expanded = "mail";
      render("cx-account");
      try {
        await save();
      } catch (err) {
        page.error = keepFailure(err);
        render();
      }
      return;
    }
    if (action === "edit") {
      preserveEdits();
      if (page.editing) {
        try {
          await saveDraft();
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
        await pending();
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
      await load();
      return;
    }
    if (action === "model" || action === "model-back" || action === "model-save" || action === "model-test") {
      await model.act(action);
      return;
    }
    if (action === "take-continue") {
      location.assign(projectLocation());
      return;
    }
    page.busy = true;
    page.error = "";
    try {
      await window.molisBusy!(b, async () => {
        if (action === "new-journey") await restart();
        else if (action === "resume") {
          await save();
          const url = new URL(location.href);
          url.searchParams.set("journey", selection.config.resume!.id);
          url.searchParams.delete("oauth");
          location.assign(url);
        } else if (action === "skip-auth") await skipAuth();
        else if (action === "sources") {
          selection.journey!.previewed = false;
          await save();
        } else if (action === "prepare") await prepare();
        else if (action === "connect") await connect(selection.journey!.previewed === true);
        else if (action === "start" || action === "retry") await start();
        else if (action === "restart") await reopen();
        else if (action === "adopt") await adopt();
      });
    } catch (err) {
      page.error = keepFailure(err);
    } finally {
      page.busy = false;
      render();
    }
  });
}
