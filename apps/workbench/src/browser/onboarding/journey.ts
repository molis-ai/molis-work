import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { api, contextPath, keepFailure, type Requests } from "./api.js";
import type { Directories } from "./directories.js";
import { native } from "./files.js";
import type { ModelSlide } from "./model-slide.js";
import { empty } from "./parts.js";
import type { Saves } from "./saves.js";
import { directory, invalidateSource, type Sources } from "./selection.js";
import type { Sessions } from "./sessions.js";
import { stageFiles } from "./stage.js";
import type { Choices, Page, Progress, Selection } from "./state.js";
import type { Handoff } from "./take.js";
import type { Journey, Render } from "./types.js";
import type { UploadStore } from "./upload-store.js";

interface JourneyHost {
  selection: Selection;
  page: Page;
  progress: Progress;
  choices: Choices;
  app: HTMLElement;
  frame: HTMLElement;
  render: Render;
  requests: Requests;
  sources: Sources;
  sessions: Sessions;
  directories: Directories;
  saves: Saves;
  store: UploadStore;
  model: ModelSlide;
  handoff: Handoff;
  installDraftWords(): Promise<void>;
}

export function createJourney(host: JourneyHost) {
  const { selection, page, progress, choices, frame, app, render, installDraftWords, model } = host;
  const { params, project, endpoint, readConfig, readJourney } = host.requests;
  const { source, uploads, grants, picked } = selection;
  const { ready, previewReady, kinds, mailProvider, mailConfigured, mailAccountTitle, mailConnections } = host.sources;
  const { takeHeld, codeFolder } = host.handoff;
  const { save, pending, preserveEdits } = host.saves;
  const { metadata, refreshGrants, authorize } = host.directories;
  const { clearJourneyUploads, restoreUploadFiles, dropUploadFiles } = host.store;
  const { sessionsNext, refreshSessions, useSessions } = host.sessions;
  const desktop = document.documentElement.dataset.nativeDesktop === "true";
  const missingUpload = () => picked().some((s) => !directory(s) && s.metadata?.files.length && !ready(s));

  let timer = 0,
    authTimer = 0,
    pollGen = 0,
    authGen = 0,
    pausedPoll = false,
    pausedAuth = false;
  const stopPolling = () => {
    pollGen += 1;
    authGen += 1;
    pausedPoll = false;
    pausedAuth = false;
    clearTimeout(timer);
    clearTimeout(authTimer);
    timer = 0;
    authTimer = 0;
  };
  function projectLocation() {
    const journey = selection.journey!;
    const take = journey.adoption?.take,
      opened = journey.take_result?.open,
      home = "/projects/" + encodeURIComponent(journey.project_id); // a folder handed to a plugin: go on there, in what it opened.
    if (take) return objectLinkAt(home, opened ? { surface: take.surface, id: opened.item_id, title: opened.title } : { surface: take.surface });
    // Drafts kept: the drafting plugin's page. Otherwise the summary, where the plugin that kept the documents opens it (contract-design §2.5).
    if (journey.drafts?.surface && journey.drafts.added?.length) return objectLinkAt(home, { surface: journey.drafts.surface });
    if (journey.adoption?.blank) return home;
    const summary = journey.summary_open;
    return summary
      ? objectLinkAt(home, {
          surface: summary.surface,
          id: summary.id,
          title:
            (journey.adoption?.title || journey.summary?.title || globalThis.t.text("workbench.context-onboarding.project")) +
            " · " +
            globalThis.t.text("workbench.context-onboarding.work-summary"),
        })
      : home;
  }
  const schedulePoll = (ms: number) => {
    clearTimeout(timer);
    timer = 0;
    if (document.hidden) { pausedPoll = true; return; }
    pausedPoll = false;
    const gen = ++pollGen;
    timer = window.setTimeout(() => {
      if (gen === pollGen) void poll(gen);
    }, ms);
  };
  const scheduleAuth = (ms: number) => {
    clearTimeout(authTimer);
    authTimer = 0;
    if (document.hidden) { pausedAuth = true; return; }
    pausedAuth = false;
    const gen = ++authGen;
    authTimer = window.setTimeout(() => {
      if (gen === authGen) void pollAuthorization(gen);
    }, ms);
  };
  const pauseTimers = () => {
    if (timer) { clearTimeout(timer); timer = 0; pausedPoll = true; pollGen += 1; }
    if (authTimer) { clearTimeout(authTimer); authTimer = 0; pausedAuth = true; authGen += 1; }
  };
  const resumeTimers = () => {
    if (document.hidden) return;
    if (pausedPoll && (selection.journey?.phase === "reading" || selection.journey?.phase === "adopting")) schedulePoll(0);
    else pausedPoll = false;
    if (pausedAuth && selection.journey?.oauth_status === "pending") scheduleAuth(0);
    else pausedAuth = false;
  };
  document.addEventListener("visibilitychange", () => { if (document.hidden) pauseTimers(); else resumeTimers(); });
  window.addEventListener("pagehide", pauseTimers);
  window.addEventListener("pageshow", resumeTimers);
  async function poll(gen = ++pollGen) {
    clearTimeout(timer);
    timer = 0;
    const id = selection.journey?.id;
    if (!id) return;
    try {
      const latest = await api<Journey>(endpoint());
      if (gen !== pollGen || selection.journey?.id !== id) return;
      selection.journey = latest;
      if (selection.journey.phase === "complete") {
        if (takeHeld()) {
          render();
          return;
        }
        location.assign(projectLocation());
        return;
      }
      render();
      void installDraftWords();
      if (selection.journey.phase === "reading" || selection.journey.phase === "adopting") schedulePoll(1800);
    } catch (e) {
      if (gen !== pollGen || selection.journey?.id !== id) return;
      page.error = keepFailure(e);
      render();
      schedulePoll(5000);
    }
  }
  async function connect(auto = false) {
    const mail = source("mail")!,
      provider = mailProvider(mail);
    if (!provider || !mailConfigured(mail)) {
      page.expanded = "mail";
      page.error = globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider: mailAccountTitle(mail) });
      render();
      return;
    }
    mail.selected = true;
    mail.service_id = provider.service_id;
    selection.journey!.auto_start = auto;
    await save();
    const result = await api<{ authorization_url: string }>("/api/settings/connectors/methods/oauth/start", {
      service_id: provider.service_id,
      display_name: provider.title,
      onboarding_id: selection.journey!.id,
      onboarding_first_run: document.body.dataset.onboardingMode === "first_run",
    });
    if (globalThis.molisWorkOpenExternalUrl) {
      await globalThis.molisWorkOpenExternalUrl(result.authorization_url);
      selection.journey!.oauth_status = "pending";
      render();
      scheduleAuth(1500);
    } else location.assign(result.authorization_url);
  }
  async function pollAuthorization(gen = ++authGen) {
    clearTimeout(authTimer);
    authTimer = 0;
    const id = selection.journey?.id;
    if (!id) return;
    try {
      const latest = await api<Journey>(endpoint());
      if (gen !== authGen || selection.journey?.id !== id) return;
      if (latest.oauth_status === "pending") {
        scheduleAuth(1800);
        return;
      }
      selection.journey = latest;
      selection.config = await readConfig();
      if (gen !== authGen || selection.journey?.id !== id) return;
      if (latest.oauth_status === "connected") {
        page.error = "";
        if (selection.journey.auto_start && selection.journey.phase === "selecting") await prepare();
        else if (selection.journey.phase === "reading" || selection.journey.phase === "adopting") await poll();
      } else
        page.error =
          selection.journey.error ||
          globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(source("mail")) });
      render();
    } catch (e) {
      if (gen !== authGen || selection.journey?.id !== id) return;
      page.error = keepFailure(e);
      render();
      scheduleAuth(5000);
    }
  }
  async function prepare() {
    const wasBusy = page.busy;
    page.busy = true;
    try {
      await pending();
      selection.journey!.auto_start = false;
      await refreshGrants();
      for (const s of picked()) {
        if (directory(s) && native) {
          if (grants[s.kind]?.state !== "ready") await authorize(s.kind);
          if (ready(s) && !s.metadata?.cancelled) await metadata(s);
        }
      }
      selection.journey!.previewed = true;
      page.reviewFiles = missingUpload();
      await save();
      const mail = source("mail");
      if (
        mail?.selected &&
        !ready(mail) &&
        mailConfigured(mail) &&
        !mailConnections(mail).length &&
        selection.journey!.oauth_status !== "pending"
      )
        await connect(true);
    } finally {
      page.busy = wasBusy;
      render();
    }
  }
  async function start() {
    model.close();
    if (selection.journey!.phase === "selecting") {
      if (picked().some((s) => !previewReady(s)))
        throw new Error(globalThis.t.text("workbench.context-onboarding.complete-sources-skip-what-don-t-need-time"));
      await stageFiles(selection, progress, render, endpoint);
      await save();
    }
    stopPolling();
    selection.journey = await api<Journey>(endpoint("start"), {});
    render();
    schedulePoll(800);
  }
  async function restart() {
    stopPolling();
    const oldId = selection.journey?.id,
      previous = selection.journey?.sources || [];
    if (oldId) await clearJourneyUploads(oldId);
    uploads.clear();
    progress.pausedScan = null;
    selection.journey = await api<Journey>(contextPath, { id: crypto.randomUUID(), project_id: project || undefined });
    if (selection.journey.existing) selection.journey = await api<Journey>(endpoint());
    selection.journey.sources = kinds.map((kind) => {
      const old = previous.find((s) => s.kind === kind);
      return {
        kind,
        selected: false,
        days: 30,
        ...(kind === "mail" && old
          ? { ...(old.service_id ? { service_id: old.service_id } : {}), ...(old.connection_id ? { connection_id: old.connection_id } : {}) }
          : {}),
      };
    });
    const url = new URL(location.href);
    url.searchParams.set("journey", selection.journey.id);
    url.searchParams.delete("oauth");
    history.replaceState(null, "", url);
    page.blank = false;
    page.error = "";
    choices.draftPicked = null;
    await save();
  }
  async function reopen() {
    stopPolling();
    await pending();
    selection.journey = await api<Journey>(endpoint("reopen"), {});
    selection.journey.previewed = false;
    page.blank = false;
    page.error = "";
    page.editing = false;
    choices.draftPicked = null;
    render();
  }
  async function adopt(isBlank = false) {
    preserveEdits();
    await pending();
    const { adoption: accepted, summary } = selection.journey!;
    const name = accepted?.title ?? (isBlank ? page.blankName : summary!.title);
    selection.journey = await api<Journey>(endpoint("adopt"), {
      title: name,
      body: accepted?.body ?? (isBlank ? "" : summary!.body),
      blank: isBlank && !page.materialsOnly,
      materials_only: page.materialsOnly,
      keep: !isBlank && choices.draftPicked ? [...choices.draftPicked] : [],
      ...(!accepted && choices.documentsPicked ? { documents_taker: choices.documentsPicked } : {}),
      ...(!isBlank && !accepted && choices.takePicked && codeFolder() ? { take: choices.takePicked } : {}),
    });
    page.blank = false;
    if (selection.journey.phase === "complete") {
      await clearJourneyUploads(selection.journey.id);
      if (takeHeld()) {
        render();
      } else if (sessionsNext()) location.assign("/onboarding?project=" + encodeURIComponent(selection.journey.project_id) + "&sessions=1");
      else location.assign(projectLocation());
    } else {
      page.error = selection.journey.error || globalThis.t.text("workbench.context-onboarding.saving-didn-t-finish-try-again");
      render();
    }
  }
  /** A source taken out of the list: nothing about it stays selected, read or remembered. */
  async function removeSource(kind: string) {
    const s = source(kind)!;
    invalidateSource(s);
    delete s.metadata;
    delete s.text;
    delete s.url;
    s.excluded = [];
    s.selected = false;
    uploads.delete(s.kind);
    await dropUploadFiles(s.kind);
    await save();
  }
  /* ───────── Start ───────── */
  // The journey is read here, and again in place when the person asks after it could not be read (the error page's 「重试」).
  const load = async () => {
    try {
      selection.config = await readConfig();
      await refreshGrants();
      const id = params.get("journey");
      if (id) selection.journey = await readJourney(id);
      else await restart();
      const loaded = selection.journey!;
      if (loaded.phase === "selecting") {
        loaded.sources = kinds.map((kind) => loaded.sources.find((s) => s.kind === kind) || { kind, selected: false, days: 30 });
        await restoreUploadFiles();
        if (missingUpload()) {
          if (loaded.previewed) page.reviewFiles = true;
          else page.error = globalThis.t.text("workbench.context-onboarding.last-time-s-materials-can-t-be-reused");
        }
      }
      await refreshSessions();
      if (selection.journey!.phase === "selecting" && selection.journey!.existing && params.get("sessions") === "1") {
        page.expanded = "sessions";
        await useSessions();
      }
      if (selection.journey!.phase === "selecting") {
        const mail = source("mail");
        if (mail) {
          const provider = mailProvider(mail);
          if (!mail.service_id && provider) mail.service_id = provider.service_id;
          const conns = mailConnections(mail);
          if (!mail.connection_id && conns.length === 1) mail.connection_id = conns[0].connection_id;
        }
      }
      if (params.get("start") === "blank" || params.get("name")) {
        page.blank = true;
        page.blankName = (params.get("name") || "").trim();
      }
      const journey = selection.journey!;
      const oauth = params.get("oauth");
      if (oauth === "failed" || oauth === "cancelled" || journey.oauth_status === "failed") {
        page.error =
          journey.error ||
          globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(source("mail")) });
        page.expanded = "mail";
      }
      render();
      if (desktop && oauth && !globalThis.molisWorkOpenExternalUrl) {
        frame.dataset.screen = "onboard";
        app.innerHTML =
          '<div class="stage-single"><div class="stage-sheet"><div class="ob-error-page">' +
          empty({
            icon: oauth === "connected" ? "check" : "circle-alert",
            title:
              oauth === "connected"
                ? globalThis.t.text("common.presentation.state.connected")
                : globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(source("mail")) }),
            body: globalThis.t.text("workbench.context-onboarding.return-molis-work-import-picks-up-where-was"),
          }) +
          "</div></div></div>";
        return;
      }
      if (journey.oauth_status === "pending" && globalThis.molisWorkOpenExternalUrl) scheduleAuth(1000);
      if (journey.phase === "complete") {
        if (takeHeld()) {
          render();
        } else location.assign(projectLocation());
      } else if (!journey.requires_reselection && (journey.phase === "reading" || journey.phase === "adopting")) await poll();
      else if (oauth === "connected" && journey.auto_start) await prepare();
    } catch (e) {
      page.loadError = e;
      page.error = keepFailure(e);
      render();
    }
  };

  async function skipAuth() {
    authGen += 1;
    clearTimeout(authTimer);
    authTimer = 0;
    source("mail")!.selected = false;
    selection.journey!.auto_start = false;
    selection.journey!.oauth_status = undefined;
    await save();
    if (picked().length) await prepare();
  }
  async function decideSecret(key: string, decision?: string) {
    stopPolling();
    selection.journey = await api<Journey>(endpoint("secret"), { key, decision });
    if (selection.journey.phase === "reading") schedulePoll(800);
  }
  return { load, restart, reopen, prepare, start, connect, skipAuth, decideSecret, adopt, removeSource, projectLocation };
}
export type Flow = ReturnType<typeof createJourney>;
