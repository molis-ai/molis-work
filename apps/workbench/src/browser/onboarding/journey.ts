import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { ModelSlide } from "./model-slide.js";
import { empty } from "./parts.js";
import type { Handoff } from "./scope.js";
import { directory, invalidateSource, type Sessions, type Sources } from "./selection.js";
import {
  api,
  contextPath,
  keepFailure,
  native,
  type Choices,
  type Journey,
  type Page,
  type Progress,
  type Render,
  type Requests,
  type Saves,
  type Selection,
} from "./state.js";
import { stageFiles, type Directories, type UploadStore } from "./uploads.js";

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

function projectLocationOf(selection: Selection) {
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

const hasMissingUpload = (selection: Selection, ready: Sources["ready"]) =>
  selection.picked().some((s) => !directory(s) && s.metadata?.files.length && !ready(s));

async function connectMailOauth(host: JourneyHost, auto: boolean, scheduleAuth: (ms: number) => void) {
  const { selection, page, render } = host;
  const mail = selection.source("mail")!,
    provider = host.sources.mailProvider(mail);
  if (!provider || !host.sources.mailConfigured(mail)) {
    page.expanded = "mail";
    page.error = globalThis.t.text("workbench.context-onboarding.mail-provider-not-set-up", { provider: host.sources.mailAccountTitle(mail) });
    render();
    return;
  }
  mail.selected = true;
  mail.service_id = provider.service_id;
  selection.journey!.auto_start = auto;
  await host.saves.save();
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

async function prepareJourney(host: JourneyHost, connect: (auto?: boolean) => Promise<void>) {
  const { selection, page, render } = host;
  const { ready, mailConfigured, mailConnections } = host.sources;
  const wasBusy = page.busy;
  page.busy = true;
  try {
    await host.saves.pending();
    selection.journey!.auto_start = false;
    await host.directories.refreshGrants();
    for (const s of selection.picked()) {
      if (directory(s) && native) {
        if (selection.grants[s.kind]?.state !== "ready") await host.directories.authorize(s.kind);
        if (ready(s) && !s.metadata?.cancelled) await host.directories.metadata(s);
      }
    }
    selection.journey!.previewed = true;
    page.reviewFiles = hasMissingUpload(selection, ready);
    await host.saves.save();
    const mail = selection.source("mail");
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

async function restartJourney(host: JourneyHost, stopPolling: () => void) {
  const { selection, page, progress, choices } = host;
  stopPolling();
  const oldId = selection.journey?.id,
    previous = selection.journey?.sources || [];
  if (oldId) await host.store.clearJourneyUploads(oldId);
  selection.uploads.clear();
  progress.pausedScan = null;
  selection.journey = await api<Journey>(contextPath, { id: crypto.randomUUID(), project_id: host.requests.project || undefined });
  if (selection.journey.existing) selection.journey = await api<Journey>(host.requests.endpoint());
  selection.journey.sources = host.sources.kinds.map((kind) => {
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
  await host.saves.save();
}

async function adoptJourney(host: JourneyHost, isBlank: boolean) {
  const { selection, page, choices, render } = host;
  host.saves.preserveEdits();
  await host.saves.pending();
  const { adoption: accepted, summary } = selection.journey!;
  const name = accepted?.title ?? (isBlank ? page.blankName : summary!.title);
  selection.journey = await api<Journey>(host.requests.endpoint("adopt"), {
    title: name,
    body: accepted?.body ?? (isBlank ? "" : summary!.body),
    blank: isBlank && !page.materialsOnly,
    materials_only: page.materialsOnly,
    keep: !isBlank && choices.draftPicked ? [...choices.draftPicked] : [],
    ...(!accepted && choices.documentsPicked ? { documents_taker: choices.documentsPicked } : {}),
    ...(!isBlank && !accepted && choices.takePicked && host.handoff.codeFolder() ? { take: choices.takePicked } : {}),
  });
  page.blank = false;
  if (selection.journey.phase === "complete") {
    await host.store.clearJourneyUploads(selection.journey.id);
    if (host.handoff.takeHeld()) render();
    else if (host.sessions.sessionsNext())
      location.assign("/onboarding?project=" + encodeURIComponent(selection.journey.project_id) + "&sessions=1");
    else location.assign(projectLocationOf(selection));
  } else {
    page.error = selection.journey.error || globalThis.t.text("workbench.context-onboarding.saving-didn-t-finish-try-again");
    render();
  }
}

interface LoadOps {
  desktop: boolean;
  restart(): Promise<void>;
  prepare(): Promise<void>;
  poll(): Promise<void>;
  scheduleAuth(ms: number): void;
}

/* ───────── Start ───────── */
// The journey is read here, and again in place when the person asks after it could not be read (the error page's 「重试」).
async function loadJourney(host: JourneyHost, ops: LoadOps) {
  const { selection, page, frame, app, render } = host;
  const { params, readConfig, readJourney } = host.requests;
  const { kinds, ready, mailProvider, mailConnections, mailAccountTitle } = host.sources;
  try {
    selection.config = await readConfig();
    await host.directories.refreshGrants();
    const id = params.get("journey");
    if (id) selection.journey = await readJourney(id);
    else await ops.restart();
    const loaded = selection.journey!;
    if (loaded.phase === "selecting") {
      loaded.sources = kinds.map((kind) => loaded.sources.find((s) => s.kind === kind) || { kind, selected: false, days: 30 });
      await host.store.restoreUploadFiles();
      if (hasMissingUpload(selection, ready)) {
        if (loaded.previewed) page.reviewFiles = true;
        else page.error = globalThis.t.text("workbench.context-onboarding.last-time-s-materials-can-t-be-reused");
      }
    }
    await host.sessions.refreshSessions();
    if (selection.journey!.phase === "selecting" && selection.journey!.existing && params.get("sessions") === "1") {
      page.expanded = "sessions";
      await host.sessions.useSessions();
    }
    if (selection.journey!.phase === "selecting") {
      const mail = selection.source("mail");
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
        globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(selection.source("mail")) });
      page.expanded = "mail";
    }
    render();
    if (ops.desktop && oauth && !globalThis.molisWorkOpenExternalUrl) {
      frame.dataset.screen = "onboard";
      app.innerHTML =
        '<div class="stage-single"><div class="stage-sheet"><div class="ob-error-page">' +
        empty({
          icon: oauth === "connected" ? "check" : "circle-alert",
          title:
            oauth === "connected"
              ? globalThis.t.text("common.presentation.state.connected")
              : globalThis.t.text("workbench.context-onboarding.mail-not-connected-yet", { provider: mailAccountTitle(selection.source("mail")) }),
          body: globalThis.t.text("workbench.context-onboarding.return-molis-work-import-picks-up-where-was"),
        }) +
        "</div></div></div>";
      return;
    }
    if (journey.oauth_status === "pending" && globalThis.molisWorkOpenExternalUrl) ops.scheduleAuth(1000);
    if (journey.phase === "complete") {
      if (host.handoff.takeHeld()) render();
      else location.assign(projectLocationOf(selection));
    } else if (!journey.requires_reselection && (journey.phase === "reading" || journey.phase === "adopting")) await ops.poll();
    else if (oauth === "connected" && journey.auto_start) await ops.prepare();
  } catch (e) {
    page.loadError = e;
    page.error = keepFailure(e);
    render();
  }
}

function createJourneyTimers(
  selection: Selection,
  onPoll: (gen: number) => void,
  onAuth: (gen: number) => void,
) {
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
  const schedulePoll = (ms: number) => {
    clearTimeout(timer);
    timer = 0;
    if (document.hidden) { pausedPoll = true; return; }
    pausedPoll = false;
    const gen = ++pollGen;
    timer = window.setTimeout(() => {
      if (gen === pollGen) onPoll(gen);
    }, ms);
  };
  const scheduleAuth = (ms: number) => {
    clearTimeout(authTimer);
    authTimer = 0;
    if (document.hidden) { pausedAuth = true; return; }
    pausedAuth = false;
    const gen = ++authGen;
    authTimer = window.setTimeout(() => {
      if (gen === authGen) onAuth(gen);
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
  return {
    stopPolling,
    schedulePoll,
    scheduleAuth,
    clearPoll: () => { clearTimeout(timer); timer = 0; },
    clearAuth: () => { clearTimeout(authTimer); authTimer = 0; },
    nextPollGen: () => ++pollGen,
    nextAuthGen: () => ++authGen,
    isCurrentPoll: (gen: number) => gen === pollGen,
    isCurrentAuth: (gen: number) => gen === authGen,
  };
}

export function createJourney(host: JourneyHost) {
  const { selection, page, progress, choices, render, installDraftWords, model } = host;
  const { endpoint, readConfig } = host.requests;
  const { source, uploads, picked } = selection;
  const { previewReady, mailAccountTitle } = host.sources;
  const { save, pending } = host.saves;
  const desktop = document.documentElement.dataset.nativeDesktop === "true";
  const timers = createJourneyTimers(
    selection,
    (gen) => void poll(gen),
    (gen) => void pollAuthorization(gen),
  );

  async function poll(gen = timers.nextPollGen()) {
    timers.clearPoll();
    const id = selection.journey?.id;
    if (!id) return;
    try {
      const latest = await api<Journey>(endpoint());
      if (!timers.isCurrentPoll(gen) || selection.journey?.id !== id) return;
      selection.journey = latest;
      if (selection.journey.phase === "complete") {
        if (host.handoff.takeHeld()) { render(); return; }
        location.assign(projectLocationOf(selection));
        return;
      }
      render();
      void installDraftWords();
      if (selection.journey.phase === "reading" || selection.journey.phase === "adopting") timers.schedulePoll(1800);
    } catch (e) {
      if (!timers.isCurrentPoll(gen) || selection.journey?.id !== id) return;
      page.error = keepFailure(e);
      render();
      timers.schedulePoll(5000);
    }
  }
  async function pollAuthorization(gen = timers.nextAuthGen()) {
    timers.clearAuth();
    const id = selection.journey?.id;
    if (!id) return;
    try {
      const latest = await api<Journey>(endpoint());
      if (!timers.isCurrentAuth(gen) || selection.journey?.id !== id) return;
      if (latest.oauth_status === "pending") { timers.scheduleAuth(1800); return; }
      selection.journey = latest;
      selection.config = await readConfig();
      if (!timers.isCurrentAuth(gen) || selection.journey?.id !== id) return;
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
      if (!timers.isCurrentAuth(gen) || selection.journey?.id !== id) return;
      page.error = keepFailure(e);
      render();
      timers.scheduleAuth(5000);
    }
  }
  const connect = (auto = false) => connectMailOauth(host, auto, timers.scheduleAuth);
  const prepare = () => prepareJourney(host, connect);
  const restart = () => restartJourney(host, timers.stopPolling);
  async function start() {
    model.close();
    if (selection.journey!.phase === "selecting") {
      if (picked().some((s) => !previewReady(s)))
        throw new Error(globalThis.t.text("workbench.context-onboarding.complete-sources-skip-what-don-t-need-time"));
      await stageFiles(selection, progress, render, endpoint);
      await save();
    }
    timers.stopPolling();
    selection.journey = await api<Journey>(endpoint("start"), {});
    render();
    timers.schedulePoll(800);
  }
  async function reopen() {
    timers.stopPolling();
    await pending();
    selection.journey = await api<Journey>(endpoint("reopen"), {});
    selection.journey.previewed = false;
    page.blank = false;
    page.error = "";
    page.editing = false;
    choices.draftPicked = null;
    render();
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
    await host.store.dropUploadFiles(s.kind);
    await save();
  }
  async function skipAuth() {
    timers.nextAuthGen();
    timers.clearAuth();
    source("mail")!.selected = false;
    selection.journey!.auto_start = false;
    selection.journey!.oauth_status = undefined;
    await save();
    if (picked().length) await prepare();
  }
  async function decideSecret(key: string, decision?: string) {
    timers.stopPolling();
    selection.journey = await api<Journey>(endpoint("secret"), { key, decision });
    if (selection.journey.phase === "reading") timers.schedulePoll(800);
  }
  return {
    load: () => loadJourney(host, { desktop, restart, prepare, poll, scheduleAuth: timers.scheduleAuth }),
    restart,
    reopen,
    prepare,
    start,
    connect,
    skipAuth,
    decideSecret,
    adopt: (isBlank = false) => adoptJourney(host, isBlank),
    removeSource,
    projectLocation: () => projectLocationOf(selection),
  };
}
export type Flow = ReturnType<typeof createJourney>;
