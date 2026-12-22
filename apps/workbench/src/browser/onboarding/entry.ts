import type { SurfaceHomeText } from "@molis-ai/molis-work-design-system";
import { askView, type AskHost } from "./ask.js";
import { bindActions } from "./actions.js";
import { createFlow } from "./flow.js";
import { heldOf, materialsView } from "./materials.js";
import { createStage, esc, primary, say, spoken, type Step, type StepId } from "./parts.js";
import { planView, type PlanHost } from "./plan.js";
import { createSelection, createSessions } from "./selection.js";
import { api, Choices, createSaves, failureText, journeyRequests, native, Page, Progress, Selection, type Journey } from "./state.js";
import { historyOf, modelView, talkView, type TalkHost } from "./talk.js";
import { createDirectories, createUploads, createUploadStore } from "./uploads.js";
import { createWelcome } from "./welcome.js";

/** The words of the plugin that drafted the to-dos, installed once for each set of drafts; true when there are new ones to show. */
function draftWords(selection: Selection, endpoint: (suffix?: string) => string) {
  let shown = "";
  return async ({ id, drafts }: Journey) => {
    const at = drafts?.plugin_id ? [id, drafts.plugin_id, ...drafts.batches.map(batch => batch.batch_id + "@" + (batch.snapshot?.revision ?? ""))].join(":") : "";
    if (!at || at === shown || !globalThis.molisWorkSurfaceText) return false;
    shown = at;
    try {
      const words = await api<{ surface_text: SurfaceHomeText[] }>(endpoint("words"));
      await globalThis.molisWorkSurfaceText.install("/api/ui/locales", words.surface_text, AbortSignal.timeout(30_000));
      return selection.journey?.id === id;
    } catch { shown = ""; return false; }
  };
}

/** The Host owns the round, the Assistant its conversation and the scene service what is adopted. This page owns the step the person is on. */
function mount() {
  const arrival = window.molisArrival, frame = document.querySelector<HTMLElement>(".arrival"), app = document.getElementById("cx-app"), bar = document.querySelector<HTMLElement>(".arrival-bar");
  if (!arrival || !frame || !app || !bar) return;
  const firstRun = document.body.dataset.onboardingMode === "first_run";
  const page = new Page(), progress = new Progress(), selection = new Selection(), choices = new Choices(), requests = journeyRequests(selection);
  const sources = createSelection(selection, native), saves = createSaves(selection), store = createUploadStore(selection, progress), sessions = createSessions(selection);
  // Back from signing in (also in the desktop's outside browser, which has no record of it) the opening is behind the person.
  const welcome = createWelcome(app, arrival, firstRun && !requests.params.has("oauth"));

  const steps = {
    get ids(): readonly StepId[] { return firstRun && !selection.existing() ? ["language", "appearance", "ask", "materials", "model", "talk", "plan"] : ["ask", "materials", "model", "talk", "plan"]; },
    // A step this round has no use for is passed over: nothing brought, a model already there, a ready-made scene that asks nothing.
    needed: (id: StepId) => id === "materials" ? Boolean(selection.journey && selection.picked().length) : id === "model" ? page.at === "model" || !selection.config.ai_available && !selection.journey?.pick : id === "talk" ? !selection.journey?.pick : true,
  };
  function step(): Step {
    if (welcome.at) return welcome.view();
    if (page.loadError) return { id: null, view: "error", left: spoken(esc(say("workbench.context-onboarding.onboarding-can-t-open-right-now")), failureText(page.loadError)), actions: primary(say("common.control.retry"), "load-again") };
    if (!selection.journey) return { id: null, view: "loading", left: spoken(esc(say("workbench.arrange.loading"))) };
    if (page.at === "ask") return askView(host, directories.pausedNativeDir());
    if (page.at === "materials" && (page.folder || selection.journey.phase === "selecting" || heldOf(host).length)) return materialsView(host, historyOf(host));
    if (page.at === "model") return modelView(host);
    if (page.at === "plan") return planView(host);
    return talkView(host);
  }
  const skip = document.getElementById("cx-skip");
  const render = createStage({ frame, app, bar, arrival }, steps, step, () => page.busy, drawn => {
    if (drawn.view === "opening") welcome.startOpening();
    if (skip) skip.hidden = drawn.view === "opening" || host.adopting().state === "done";
  });
  const directories = createDirectories(selection, progress, render, saves.save), uploads = createUploads(selection, progress, page, render, saves.save, store);
  const flow = createFlow({ selection, page, progress, choices, render, requests, sources, sessions, directories, saves, store, firstRun, installWords: draftWords(selection, requests.endpoint) });
  const host = { selection, page, progress, sources, choices, packs: flow.packs, space: flow.space, words: flow.words, talk: flow.talk, replies: flow.replies, waiting: flow.waiting, preview: flow.preview, adopting: flow.adopting, firstTask: flow.firstTask, title: flow.title } satisfies AskHost & TalkHost & PlanHost;

  bindActions({ ...host, frame, app, render, flow, welcome, directories, uploads, store, sessions, saves });
  // The page's language changes in place: every sentence here is drawn again in the new one.
  new MutationObserver(() => render()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-ui-language-tag", "data-theme", "data-resolved-theme"] });
  // A model connected in the settings while this round is open lets it go on.
  try { new BroadcastChannel("molis-work:model-ready").onmessage = () => void flow.modelChanged(); } catch { /* The page asks again when it is shown. */ }

  arrival.mountCaption(document.querySelector(".arrival-titlebar > [data-caption]"));
  const mark = document.querySelector(".arrival-titlebar [data-wordmark]");
  let arrived: string | null = null;
  try { arrived = sessionStorage.getItem("molis-work:arrived"); sessionStorage.setItem("molis-work:arrived", "1"); } catch { arrived = null; }
  if (welcome.at !== "opening") { if (arrived) arrival.settleWordmark(mark); else arrival.typeWordmark(mark, { pace: "quick", delay: 250 }); }
  render();
  void flow.load();
}

mount();
