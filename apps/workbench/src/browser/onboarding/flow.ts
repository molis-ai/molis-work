import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { BlueprintAdoptionApplyResult, BlueprintAdoptionPreviewResult, BlueprintAdoptionTarget, BlueprintApplyStep, BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { readEventStream } from "../browser-utils.js";
import { keepFirstTask } from "../first-task.js";
import type { AskHost, Pack } from "./ask.js";
import { heldOf } from "./materials.js";
import { say, type Render } from "./parts.js";
import { chosenParts, folderTaker, keptDrafts, type Adopting, type PlanHost } from "./plan.js";
import { directory, included, invalidateSource, type Sessions } from "./selection.js";
import { api, contextPath, keepFailure, native, type Journey, type Requests, type Saves, type SourceKind, type Space, type Talk } from "./state.js";
import { answersOf, canGoOn, lastRound, questionOf, type TalkHost } from "./talk.js";
import { stageFiles, type Directories, type UploadStore } from "./uploads.js";

const UNDERWAY = "molis-work:onboarding-adopting:";

interface FlowHost extends Pick<AskHost, "selection" | "page" | "progress" | "sources"> {
  choices: PlanHost["choices"];
  render: Render;
  requests: Requests;
  sessions: Sessions;
  directories: Directories;
  saves: Saves;
  store: UploadStore;
  firstRun: boolean;
  installWords(journey: Journey): Promise<boolean>;
}

/**
 * The round's own course. The Host owns the round and its phase, the Assistant its conversation, and the scene service what is adopted;
 * this only takes the person from one step to the next and shows what each of them says.
 */
export function createFlow(host: FlowHost) {
  const { selection, page, progress, choices, render, sources, saves, requests } = host;
  let packs: readonly Pack[] = [], space: Space | null = null, talk: Talk | null = null, preview: BlueprintAdoptionPreviewResult | null = null;
  let adopting: Adopting = { state: "idle", steps: new Map() }, made: BlueprintAdoptionApplyResult | null = null, adopted: BlueprintAdoptionApplyResult | null = null, sending = false, planned = "", timer = 0, turn = 0, applyRequest = crypto.randomUUID();
  const replies: TalkHost["replies"] = new Map();
  const journeyOf = () => selection.journey!;
  const inProject = (id: string) => "/projects/" + encodeURIComponent(id);
  /** Where the scene is previewed and adopted: in the space the person has, or outside every project while its project is not made. */
  const scenes = () => (selection.existing() ? inProject(journeyOf().project_id) : choices.personal ? inProject(PERSONAL_SPACE_PROJECT_ID) : "") + "/api/blueprints/";
  const works = () => (selection.existing() ? inProject(journeyOf().project_id) : "") + "/api/assistant/works/" + encodeURIComponent(journeyOf().arrangement!.work_id!);
  const running = () => { const round = lastRound(talk); return Boolean(round && !isTerminalAgentPhase(round.phase) && !questionOf(talk)); };
  const proposal = () => journeyOf().arrangement?.proposal ?? null;
  const proposalAt = () => { const source = proposal()?.source; return source?.kind === "draft" ? source.draft_id + "@" + source.revision : ""; };
  const pack = () => packs.find(one => one.source.plugin_id === journeyOf().pick?.plugin_id);
  const saidWish = () => talk?.rounds.some(round => round.text === journeyOf().wish?.trim()) ?? false;

  /* ───────── Reading how things stand ───────── */
  function watch(ms: number) {
    clearTimeout(timer);
    if (!document.hidden) timer = window.setTimeout(() => void look(), ms);
  }
  const unsettled = () => { const journey = journeyOf(); return journey.phase === "reading" || journey.phase === "adopting" || journey.oauth_status === "pending" || running() || journey.phase === "arranging" && journey.drafts?.status === "pending"; };
  async function look() {
    const id = selection.journey?.id, mine = ++turn;
    if (!id) return;
    try {
      const latest = await requests.readJourney(id), view = latest.arrangement?.work_id ? await api<Talk>((latest.existing ? inProject(latest.project_id) : "") + "/api/assistant/works/" + encodeURIComponent(latest.arrangement.work_id)) : null;
      if (mine !== turn || selection.journey?.id !== id) return;
      const before = selection.journey.phase;
      // The person's own selection is newer than what was read of it, until it is saved.
      selection.journey = before === "selecting" && latest.phase === "selecting" ? { ...latest, sources: selection.journey.sources, wish: selection.journey.wish, pick: selection.journey.pick } : latest;
      talk = view;
      await settle(before);
    } catch (error) {
      if (mine !== turn) return;
      page.error = keepFailure(error);
    }
    render();
    if (selection.journey && unsettled()) watch(1200);
    if (selection.journey?.drafts?.batches.length && await host.installWords(selection.journey)) render();
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(timer); else if (selection.journey && unsettled()) watch(0); });
  window.addEventListener("pageshow", event => { if (event.persisted) void modelChanged(); });

  /** What the new state calls for, when it is the next step and not a choice. */
  async function settle(before: Journey["phase"]) {
    const journey = journeyOf();
    if (before === "reading" && journey.phase === "arranging") return afterReading();
    // Adopted before this page was opened: the Host went on by itself, and there is no plan here to show it on.
    if (before === "adopting" && !preview) { if (journey.phase === "complete") return land(); if (journey.phase === "failed") adopting = { ...adopting, state: "failed" }; }
    if (page.at !== "talk") return;
    const question = questionOf(talk);
    if (question && page.decide && canGoOn(question.questions!, new Map())) { replies.clear(); return answer(); }
    if (proposal() && proposalAt() !== planned && !running() && !question) await openPlan();
  }
  async function afterReading() {
    if (heldOf({ ...host, packs: () => packs, space: () => space, words: () => "" }).length) { page.at = "materials"; return; }
    if (journeyOf().pick) return openPlan();
    page.at = "talk";
    await tell(journeyOf().wish?.trim() && !saidWish() ? journeyOf().wish! : say("workbench.arrange.from-materials"));
  }

  /* ───────── The conversation ───────── */
  async function tell(text: string) {
    sending = true; page.error = ""; page.decide = false; replies.clear(); render();
    try { selection.journey = { ...await api<Journey>(requests.endpoint("say"), { text, request_id: crypto.randomUUID() }), project_title: journeyOf().project_title }; watch(300); }
    catch (error) { page.error = keepFailure(error); }
    finally { sending = false; }
  }
  async function answer() {
    const question = questionOf(talk), round = lastRound(talk);
    if (!question || !round) return;
    sending = true; render();
    try {
      talk = await api<Talk>(works() + "/answer", { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, answers: answersOf(question.questions!, replies) });
      replies.clear(); watch(300);
    } catch (error) { page.error = keepFailure(error); } finally { sending = false; }
  }

  /* ───────── From the first step to the plan ───────── */
  async function begin() {
    const journey = journeyOf();
    page.error = "";
    if (journey.phase !== "selecting") {
      if (proposal() && saidWish()) return openPlan();
      page.at = "talk";
      return tell(journey.wish?.trim() || say("workbench.arrange.from-materials"));
    }
    delete journey.pick;
    await saves.save();
    if (!selection.picked().length) return onward();
    await toMaterials();
  }
  async function toMaterials() {
    for (const source of selection.picked()) if (directory(source) && native && !source.metadata) await host.directories.metadata(source);
    const closed = selection.picked().find(source => directory(source) && source.error), empty = selection.picked().find(source => directory(source) && source.metadata && !source.metadata.files.length);
    if (closed || empty) page.folder = { state: closed ? "closed" : "empty", kind: (closed ?? empty)!.kind, name: folderOf((closed ?? empty)!.kind) };
    journeyOf().previewed = true;
    page.at = "materials";
    await saves.save();
  }
  const folderOf = (kind: SourceKind) => selection.grants[kind]?.path?.split("/").filter(Boolean).pop() ?? "";
  async function choosePack(id: string) {
    const open = await reopen();
    if (!open) return;
    journeyOf().pick = { plugin_id: id }; page.error = "";
    await saves.save();
    if (selection.picked().length) await toMaterials(); else await openPlan();
  }
  /** Past the materials: the model if a sentence has to be understood and there is none, then what was brought, then the conversation. */
  async function onward() {
    const journey = journeyOf();
    page.error = ""; page.unticked.clear();
    if (!journey.pick && !selection.config.ai_available) { page.at = "model"; return; }
    if (journey.phase === "selecting" && selection.picked().length) return read();
    if (journey.pick) return openPlan();
    page.at = "talk";
    await tell(journey.wish?.trim() && !saidWish() ? journey.wish : say("workbench.arrange.from-materials"));
  }
  async function read() {
    page.at = "talk"; render();
    if (journeyOf().phase === "selecting") {
      if (selection.picked().some(source => !sources.previewReady(source))) throw new Error(say("workbench.context-onboarding.complete-sources-skip-what-don-t-need-time"));
      for (const source of selection.picked()) if (source.metadata && !included(source).length) source.selected = false;
      await stageFiles(selection, progress, render, requests.endpoint);
      await saves.save();
    }
    selection.journey = { ...await api<Journey>(requests.endpoint("start"), {}), project_title: journeyOf().project_title };
    if (journeyOf().phase === "arranging") return afterReading();
    watch(400);
  }
  /** Sources change only while the round is being chosen. Going back to them keeps the conversation and what was read. */
  async function reopen(): Promise<boolean> {
    if (journeyOf().phase === "selecting") return true;
    const { wish, project_title, sources: read } = journeyOf();
    selection.journey = { ...await api<Journey>(requests.endpoint("reopen"), {}), project_title };
    if (wish) journeyOf().wish = wish;
    for (const kind of sources.kinds) if (!selection.source(kind)) journeyOf().sources.push(read.find(one => one.kind === kind) ?? { kind, selected: false, days: 30 });
    return true;
  }

  /* ───────── The plan, and the person's yes ───────── */
  function targetOf(): BlueprintAdoptionTarget {
    return selection.existing() || choices.personal ? { kind: "current_project" } : { kind: "new_project", display_name: title() };
  }
  const title = () => choices.title?.trim() || page.title || proposal()?.title || (pack() ? wordsOf(pack()!.title) : "") || say("workbench.context-onboarding.new-project");
  const wordsOf = (ref: Pack["title"]) => "literal" in ref ? ref.literal : globalThis.say.text({ owner: "workbench", ...ref });
  const firstTask = () => choices.firstTask ?? (journeyOf().pick ? (pack() ? wordsOf(pack()!.first_task) : "") : proposal()?.first_task ?? "");
  async function readPreview() {
    const picked = pack(), at = proposal();
    if (!picked && !at) throw new Error(say("workbench.arrange.plan.gone"));
    const source = picked?.source ?? at!.source;
    const part_ids = picked?.part_ids ?? (source.kind === "draft" ? (await api<{ draft: { blueprint: { parts: { part_id: string }[] } } }>((selection.existing() ? scenes() : "/api/blueprints/") + "draft?id=" + encodeURIComponent(source.draft_id))).draft.blueprint.parts.map(part => part.part_id) : []);
    preview = await api<BlueprintAdoptionPreviewResult>(scenes() + "preview", { source, target: targetOf(), part_ids });
    applyRequest = crypto.randomUUID();
  }
  async function openPlan() {
    page.at = "plan"; planned = proposalAt(); preview = null; choices.left.clear(); choices.title = null; choices.firstTask = null; render();
    await showPlan();
  }
  async function showPlan() {
    page.error = "";
    try { await readPreview(); } catch (error) { page.error = keepFailure(error); }
  }
  function progressOf(at: string, id: string) {
    const following = new AbortController();
    void (async () => {
      const response = await molisWorkRequest<Response>(at + "events?id=" + encodeURIComponent(id), { as: "response", signal: following.signal, headers: { accept: "text/event-stream" } });
      if (response.ok && response.body) await readEventStream(response.body, { message(raw, event) {
        if (event !== "progress") return;
        const { kind, step } = JSON.parse(raw) as { kind: string; step: BlueprintApplyStep };
        if (kind === "apply") { (adopting.steps as Map<string, BlueprintApplyStep>).set(step.part_id, step); render(); }
      } });
    })().catch(() => { /* The whole result comes with the answer; this only shows it sooner. */ });
    return () => following.abort();
  }
  /** From outside every project the first answer only makes the project; the scene is then carried out inside it, by the same request. */
  async function applyScene() {
    const body = { preview_id: preview!.preview_id, part_ids: chosenParts(preview!, choices), request_id: applyRequest };
    if (preview!.target.kind === "new_project") made ??= await api<BlueprintAdoptionApplyResult>(scenes() + "apply", body);
    const at = made?.target.kind === "project" ? inProject(made.target.project_id) + "/api/blueprints/" : scenes(), stop = progressOf(at, body.preview_id);
    try { return await api<BlueprintAdoptionApplyResult>(at + "apply", body); } finally { stop(); }
  }
  /** A reload in the middle goes on with the same request and what the person changed, so nothing is made twice or put back in. */
  function keepUnderway() {
    const { left, drafts, ...rest } = choices;
    try { sessionStorage.setItem(UNDERWAY + journeyOf().id, JSON.stringify({ preview, request: applyRequest, choices: { ...rest, left: [...left], drafts: drafts && [...drafts] } })); } catch { /* Without it a reload shows the plan again. */ }
  }
  const dropUnderway = () => { try { sessionStorage.removeItem(UNDERWAY + journeyOf().id); } catch { /* Nothing was kept. */ } };
  function takeUnderway(): boolean {
    try {
      const kept = JSON.parse(sessionStorage.getItem(UNDERWAY + journeyOf().id) ?? "null");
      if (!kept) return false;
      preview = kept.preview; applyRequest = kept.request; planned = proposalAt();
      Object.assign(choices, kept.choices, { left: new Set(kept.choices.left), drafts: kept.choices.drafts && new Set(kept.choices.drafts) });
      return true;
    } catch { return false; }
  }
  async function adopt() {
    page.error = "";
    if (!adopted) {
      const target = targetOf();
      if (!made && target.kind === "new_project" && preview!.target.kind === "new_project" && preview!.target.display_name !== target.display_name) await readPreview();
      adopting = { state: "scene", steps: new Map() }; keepUnderway(); render();
      try { adopted = await applyScene(); } catch (error) { adopting = { state: "idle", steps: new Map() }; dropUnderway(); throw error; }
    }
    adopting = { state: "materials", steps: new Map(adopted.steps.map(step => [step.part_id, step])) }; render();
    const planHost = { ...host, choices, preview: () => preview, packs: () => packs, space: () => space, words: wordsOf, adopting: () => adopting, firstTask, title } satisfies PlanHost, take = preview ? folderTaker(planHost) : "";
    const done = await api<Journey>(requests.endpoint("adopt"), { adoption_id: adopted.adoption_id, keep: keptDrafts(planHost), ...(choices.personal ? { space: PERSONAL_SPACE_PROJECT_ID } : {}),
      ...(choices.documents ? { documents_taker: choices.documents } : {}), ...(take ? { take } : {}) }).catch(error => { page.error = keepFailure(error); return null; });
    if (done) selection.journey = { ...done, project_title: journeyOf().project_title };
    adopting = { ...adopting, state: done?.phase === "complete" ? "done" : "failed" };
    if (done?.phase !== "complete") return;
    dropUnderway();
    await host.store.clearJourneyUploads(done.id);
    if (!preview) land();
  }
  async function undoTidy() {
    await api(scenes() + "revert", { adoption_id: adopted!.adoption_id, request_id: adopted!.adoption_id + ":revert" });
    adopting = { ...adopting, state: "undone" };
  }
  function land() {
    const journey = journeyOf(), home = inProject(journey.project_id) + "/", task = page.tidy ? "" : firstTask().trim();
    if (task && adopting.state !== "undone") keepFirstTask(journey.project_id, task);
    const take = journey.adoption?.take, opened = journey.take_result?.open;
    location.assign(take && !journey.take_result?.not_taken ? objectLinkAt(home.slice(0, -1), opened ? { surface: take.surface, id: opened.item_id, title: opened.title } : { surface: take.surface }) : home);
  }

  /* ───────── Leaving, and coming back ───────── */
  async function skip() {
    if (selection.existing()) { location.assign(inProject(journeyOf().project_id) + "/"); return; }
    if (host.firstRun || !selection.journey) { await Promise.resolve(saves.flush()).catch(() => {}); location.assign(inProject(PERSONAL_SPACE_PROJECT_ID) + "/"); return; }
    if (adopting.state !== "idle") return land();
    await saves.flush();
    const made = await api<Journey>(requests.endpoint("adopt"), { blank: true, title: choices.title?.trim() || page.title || say("workbench.context-onboarding.new-project") });
    if (made.phase !== "complete") throw new Error(made.error ?? say("workbench.context-onboarding.saving-didn-t-finish-try-again"));
    location.assign(inProject(made.project_id) + "/");
  }
  async function start() {
    const old = selection.journey?.id;
    if (old) await host.store.clearJourneyUploads(old);
    selection.uploads.clear();
    const made = await api<Journey>(contextPath, { id: crypto.randomUUID(), project_id: requests.project || undefined });
    selection.journey = made.existing ? await requests.readJourney(made.id) : made;
    journeyOf().sources = sources.kinds.map(kind => ({ kind, selected: false, days: 30 }));
    const url = new URL(location.href);
    url.searchParams.set("journey", made.id); url.searchParams.delete("oauth");
    history.replaceState(null, "", url);
    page.error = ""; page.at = "ask";
  }
  async function load() {
    const { params } = requests;
    page.tidy = params.has("tidy"); page.title = (params.get("name") ?? "").trim();
    try {
      const [config, library] = await Promise.all([requests.readConfig(), api<BlueprintLibraryResult>("/api/blueprints/library")]);
      selection.config = config; packs = library.packs;
      await host.directories.refreshGrants();
      const id = params.get("journey");
      if (id) selection.journey = await requests.readJourney(id); else await start();
      const journey = journeyOf();
      if (journey.phase === "complete") { location.assign(inProject(journey.project_id) + "/"); return; }
      if (journey.requires_reselection) await start();
      if (journeyOf().phase === "selecting") {
        journeyOf().sources = sources.kinds.map(kind => journeyOf().sources.find(source => source.kind === kind) ?? { kind, selected: false, days: 30 });
        await host.store.restoreUploadFiles();
        for (const source of selection.picked()) if (!directory(source) && source.metadata?.files.length && !sources.ready(source)) {
          invalidateSource(source); delete source.metadata; source.selected = false;
          page.error = say("workbench.context-onboarding.last-time-s-materials-can-t-be-reused");
        }
        mailDefaults();
      }
      await host.sessions.refresh();
      if (journeyOf().existing) void api<Space>(requests.endpoint("space") + "?project=" + encodeURIComponent(journeyOf().project_id)).then(now => { space = now; render(); }, error => { page.error = keepFailure(error); render(); });
      await resume(params.get("oauth"));
    } catch (error) { page.loadError = error; }
    render();
    if (selection.journey && unsettled()) watch(400);
  }
  /** Puts the person back on the step their round had reached. */
  async function resume(oauth: string | null) {
    const journey = journeyOf();
    if (oauth === "failed" || oauth === "cancelled" || journey.oauth_status === "failed") page.error = journey.error || say("workbench.context-onboarding.mail-not-connected-yet", { provider: sources.mailAccountTitle(selection.source("mail")) });
    if (oauth === "connected") { const mail = selection.source("mail"); if (mail) mail.selected = true; await saves.save(); }
    if (takeUnderway()) { page.at = "plan"; void adopt().catch(error => { page.error = keepFailure(error); }).finally(() => render()); return; }
    if (journey.phase === "selecting") { page.at = journey.previewed && selection.picked().length && !page.error ? "materials" : "ask"; return; }
    if (journey.adoption) { page.at = "plan"; adopting = { state: journey.phase === "adopting" ? "materials" : "failed", steps: new Map() }; adopted = { adoption_id: "", steps: [] } as unknown as BlueprintAdoptionApplyResult; return; }
    if (journey.arrangement?.work_id) talk = await api<Talk>(works());
    page.at = "talk";
    if (journey.phase === "arranging" && !talk) { if (journey.pick) await openPlan(); else page.at = selection.config.ai_available ? "ask" : "model"; return; }
    await settle(journey.phase);
  }
  function mailDefaults() {
    const mail = selection.source("mail"), provider = sources.mailProvider(mail);
    if (!mail) return;
    if (!mail.service_id && provider) mail.service_id = provider.service_id;
    const [account] = sources.mailConnections(mail);
    if (!mail.connection_id && account) mail.connection_id = account.connection_id;
  }
  async function modelChanged() {
    const latest = await requests.readConfig().catch(() => null);
    if (latest) { selection.config = latest; mailDefaults(); render(); }
  }
  /** Mail is read through the account's own connection. Without one the person signs in, in the page or in their own browser. */
  async function connectMail() {
    const mail = selection.source("mail")!, provider = sources.mailProvider(mail);
    if (!provider) return;
    mail.selected = true; mail.service_id = provider.service_id;
    await saves.save();
    const { authorization_url } = await api<{ authorization_url: string }>("/api/settings/connectors/methods/oauth/start", { service_id: provider.service_id, display_name: provider.title, onboarding_id: journeyOf().id, onboarding_first_run: host.firstRun });
    if (!globalThis.molisWorkOpenExternalUrl) { location.assign(authorization_url); return; }
    await globalThis.molisWorkOpenExternalUrl(authorization_url);
    journeyOf().oauth_status = "pending";
    watch(1500);
  }
  async function skipMail() {
    selection.source("mail")!.selected = false;
    delete journeyOf().oauth_status;
    await saves.save();
  }
  async function decideSecret(key: string, decision: "strip" | "exclude") {
    selection.journey = { ...await api<Journey>(requests.endpoint("secret"), { key, decision }), project_title: journeyOf().project_title };
    if (journeyOf().phase === "reading") { page.at = "talk"; watch(400); } else await afterReading();
  }
  async function back() {
    const from = page.at;
    page.error = ""; page.folder = null;
    if (from === "materials" && journeyOf().phase === "selecting") { journeyOf().previewed = false; for (const kind of page.unticked) selection.source(kind)!.selected = true; page.unticked.clear(); page.at = "ask"; await saves.save(); return; }
    if (from === "model" && selection.picked().length && journeyOf().phase === "selecting") { page.at = "materials"; return; }
    page.at = "ask";
  }

  return {
    load, start, begin, onward, choosePack, toMaterials, reopen, answer, tell, openPlan, showPlan, adopt, undoTidy, land, skip, back, connectMail, skipMail, decideSecret, modelChanged,
    again: () => talk ? tell(say("workbench.arrange.talk.once-more")) : onward(),
    readAgain: read,
    decide: async () => { page.decide = true; await settle(journeyOf().phase); },
    where: async () => { choices.personal = !choices.personal; await showPlan(); },
    waiting: () => sending || running(),
    packs: () => packs, space: () => space, talk: () => talk, preview: () => preview, adopting: () => adopting, replies, firstTask, title, words: wordsOf,
  };
}
export type Flow = ReturnType<typeof createFlow>;
