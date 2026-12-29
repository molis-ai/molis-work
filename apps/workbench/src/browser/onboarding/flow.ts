import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { sceneIdOf } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { createAdoption, inProject, wordsOfPack } from "./adoption.js";
import type { AskHost, Pack } from "./ask.js";
import { createSetups } from "./setups.js";
import { heldOf } from "./materials.js";
import { say, type Render } from "./parts.js";
import type { PlanHost } from "./plan.js";
import { directory, hasMaterials, invalidateSource, type Sessions } from "./selection.js";
import { api, contextPath, keepFailure, native, sameJourney, type Journey, type Problem, type Requests, type Saves, type SourceKind, type Space, type Talk } from "./state.js";
import { answersOf, canGoOn, lastRound, packQuestions, questionOf, type Asking, type TalkHost } from "./talk.js";
import { stageFiles, type Directories, type UploadStore } from "./uploads.js";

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

function applyMailDefaults(selection: FlowHost["selection"], sources: FlowHost["sources"]): void {
  const mail = selection.source("mail"), provider = sources.mailProvider(mail);
  if (!mail) return;
  if (!mail.service_id && provider) mail.service_id = provider.service_id;
  const [account] = sources.mailConnections(mail);
  if (!mail.connection_id && account) mail.connection_id = account.connection_id;
}

/** Mail is read through the account's own connection. Without one the person signs in, in the page or in their own browser. */
async function connectMailAccount(host: FlowHost, journey: Journey, watch: (ms: number) => void): Promise<void> {
  const mail = host.selection.source("mail")!, provider = host.sources.mailProvider(mail);
  if (!provider) return;
  mail.selected = true; mail.service_id = provider.service_id;
  await host.saves.save();
  const { authorization_url } = await api<{ authorization_url: string }>("/api/settings/connectors/methods/oauth/start", {
    service_id: provider.service_id, display_name: provider.title, onboarding_id: journey.id, onboarding_first_run: host.firstRun,
  });
  if (!globalThis.molisWorkOpenExternalUrl) { location.assign(authorization_url); return; }
  await globalThis.molisWorkOpenExternalUrl(authorization_url);
  journey.oauth_status = "pending";
  watch(1500);
}

/** The sign-in is over: the account it connected is the Host's to name, and one that did not go through is said. */
async function handleMailSignedIn(host: FlowHost, { oauth_status, error, sources: read }: Journey): Promise<void> {
  host.selection.config = await host.requests.readConfig();
  const mail = host.selection.source("mail"), now = read.find(source => source.kind === "mail");
  if (oauth_status === "connected" && mail) {
    Object.assign(mail, { selected: true, service_id: now?.service_id ?? mail.service_id, connection_id: now?.connection_id ?? mail.connection_id });
    applyMailDefaults(host.selection, host.sources);
    await host.saves.save();
  } else host.page.error = error || say("workbench.context-onboarding.mail-not-connected-yet", { provider: host.sources.mailAccountTitle(mail) });
}

interface PendingMessage {
  id: string;
  project_id: string;
  work?: string;
  before: string;
  edits: number;
  text: string;
  request_id: string;
}

interface FlowState {
  packs: readonly Pack[];
  space: Space | null;
  talk: Talk | null;
  sending: boolean;
  timer: number;
  turn: number;
  pending: PendingMessage | null;
  before: string | null;
  missed: Problem;
}

function createFlowConversation(
  host: FlowHost,
  state: FlowState,
  replies: TalkHost["replies"],
  adoption: ReturnType<typeof createAdoption>,
  helpers: {
    journeyOf(): Journey;
    pack(): Pack | undefined;
    proposal(): NonNullable<Journey["arrangement"]>["proposal"] | null;
    planAt(): string;
    planAhead(): boolean;
    works(): string;
    running(): boolean;
    saidWish(): boolean;
    asking(): Asking | undefined;
    watch(ms: number): void;
  },
) {
  const { selection, page, progress, choices, render, sources, saves, requests } = host;
  const { journeyOf, pack, proposal, planAt, planAhead, works, running, saidWish, asking, watch } = helpers;

  const folderOf = (kind: SourceKind) => selection.grants[kind]?.path?.split("/").filter(Boolean).pop() ?? "";
  function tell(text: string) {
    const { id, project_id, arrangement } = journeyOf();
    return send({ id, project_id, work: arrangement?.work_id, edits: page.wishEdits, before: lastRound(state.talk)?.run_id ?? "", text, request_id: crypto.randomUUID() });
  }
  // Only an explicit retry of the same message uses its receipt, even when the first send started the conversation.
  async function send(message: PendingMessage) {
    const current = (journey = selection.journey) => sameJourney(journey, message) && (!message.work || journey?.arrangement?.work_id === message.work);
    if (!current() || page.wishEdits !== message.edits) { state.pending = null; return; }
    state.sending = true; state.pending = message; page.error = ""; page.decide = false; replies.clear(); render();
    const { project_title, wish } = journeyOf();
    try {
      const latest = await api<Journey>(requests.endpoint("say"), { text: message.text, request_id: message.request_id });
      if (!current()) return;
      if (!current(latest)) { page.error = say("workbench.context-onboarding.request-failed-try-again"); return; }
      selection.journey = { ...latest, project_title, wish };
      state.pending = null; state.before = message.before; watch(300);
    } catch (error) { if (current()) page.error = keepFailure(error); }
    finally { if (!current()) state.pending = null; state.sending = false; }
  }
  function again() {
    if (state.pending) return send(state.pending);
    return state.talk && journeyOf().phase !== "selecting" ? tell(say("workbench.arrange.talk.once-more")) : onward();
  }
  /** Sources change only while the round is being chosen. Going back to them keeps the conversation and what was read. */
  async function reopen(): Promise<boolean> {
    if (journeyOf().phase === "selecting") return true;
    const { id, project_id, project_title, sources: read } = journeyOf();
    const latest = await api<Journey>(requests.endpoint("reopen"), {});
    if (!sameJourney(selection.journey, { id, project_id }) || !sameJourney(latest, { id, project_id })) return false;
    const { wish } = journeyOf();
    selection.journey = { ...latest, project_title, ...(wish !== undefined ? { wish } : {}) };
    for (const kind of sources.kinds) if (!selection.source(kind)) journeyOf().sources.push(read.find(one => one.kind === kind) ?? { kind, selected: false, days: 30 });
    return true;
  }
  async function toMaterials() {
    page.folder = null;
    for (const source of selection.picked()) if (directory(source) && native && !source.metadata) await host.directories.metadata(source);
    const closed = selection.picked().find(source => directory(source) && source.error), empty = selection.picked().find(source => directory(source) && source.metadata && !source.metadata.files.length);
    if (closed || empty) page.folder = { state: closed ? "closed" : "empty", kind: (closed ?? empty)!.kind, name: folderOf((closed ?? empty)!.kind) };
    journeyOf().previewed = true;
    page.at = "materials";
    await saves.save();
  }
  async function afterReading() {
    if (heldOf({ ...host, packs: () => state.packs, space: () => state.space, words: () => "", planAhead }).length) { page.at = "materials"; return; }
    if (planAhead()) return adoption.openPlan();
    page.at = "talk";
    await tell(journeyOf().wish?.trim() && !saidWish() ? journeyOf().wish! : say("workbench.arrange.from-materials"));
  }
  async function read() {
    page.at = "talk"; state.pending = null; render();
    if (journeyOf().phase === "selecting") {
      const chosen = selection.picked().filter(hasMaterials);
      if (!chosen.length) { page.at = "materials"; return; }
      if (chosen.some(source => !sources.previewReady(source))) throw new Error(say("workbench.context-onboarding.complete-sources-skip-what-don-t-need-time"));
      for (const source of selection.picked()) if (!chosen.includes(source)) source.selected = false;
      await stageFiles(selection, progress, render, requests.endpoint);
      await saves.save();
    }
    selection.journey = { ...await api<Journey>(requests.endpoint("start"), {}), project_title: journeyOf().project_title };
    if (journeyOf().phase === "arranging") return afterReading();
    watch(400);
  }
  /** Past the materials: the model if a sentence has to be understood and there is none, then what was brought, then the conversation. */
  async function onward() {
    const journey = journeyOf();
    if (page.at === "materials" && journey.phase === "selecting" && !selection.picked().some(hasMaterials)) return;
    page.error = ""; page.unticked.clear();
    if (!planAhead() && !selection.config.ai_available) { page.at = "model"; return; }
    if (journey.phase === "selecting" && selection.picked().length) return read();
    if (planAhead()) return adoption.openPlan();
    page.at = "talk";
    await tell(journey.wish?.trim() && !saidWish() ? journey.wish : say("workbench.arrange.from-materials"));
  }
  async function answer() {
    const { pick } = journeyOf(), picked = pack();
    if (pick) {
      if (picked && pick.answer === undefined) {
        pick.answer = answersOf(packQuestions(picked, wordsOfPack), replies)[0] ?? null;
        replies.clear();
      }
      await saves.save();
      if (selection.picked().length) await toMaterials(); else await adoption.openPlan();
      return;
    }
    const question = questionOf(state.talk), round = lastRound(state.talk);
    if (!question || !round) return;
    state.sending = true; render();
    try {
      state.talk = await api<Talk>(works() + "/answer", { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, answers: answersOf(question.questions!, replies) });
      replies.clear(); watch(300);
    } catch (error) { page.error = keepFailure(error); } finally { state.sending = false; }
  }
  /** What the new state calls for, when it is the next step and not a choice. */
  async function settle(was: Journey["phase"]) {
    const journey = journeyOf();
    if (was === "reading" && journey.phase === "arranging") return afterReading();
    // Adopted before this page was opened: the Host went on by itself, and there is no plan here to show it on.
    if (was === "adopting" && !adoption.preview()) { if (journey.phase === "complete") return adoption.land(); if (journey.phase === "failed") adoption.markFailed(); }
    if (page.at !== "talk") return;
    const question = questionOf(state.talk);
    if (question && page.decide && canGoOn(question.questions!, new Map())) { replies.clear(); return answer(); }
    // The Assistant's proposal opens by itself, unless the person has picked a scene since.
    if (!journey.pick && proposal() && planAt() !== adoption.planned() && !running() && !question) await adoption.openPlan();
  }
  async function begin() {
    page.error = "";
    const { id, project_id, wish } = journeyOf(), edits = page.wishEdits;
    const current = () => sameJourney(selection.journey, { id, project_id });
    const edited = () => page.wishEdits !== edits || journeyOf().wish !== wish;
    const review = () => { page.at = "ask"; page.error = say("workbench.arrange.ask.changed"); };
    if (journeyOf().phase === "failed" && !await reopen()) return;
    const journey = journeyOf();
    // Their own words take the place of the scene picked before, and of where it was to go. In a conversation the Host drops it as it takes them.
    const same = !journey.pick && proposal() && saidWish();
    if (journey.pick || journey.phase === "selecting" && !same) choices.personal = null;
    if (journey.phase !== "selecting") {
      if (same) return adoption.openPlan();
      page.at = "talk";
      return tell(journey.wish?.trim() || say("workbench.arrange.from-materials"));
    }
    delete journey.pick;
    if (same) journey.previewed = true;
    await saves.save();
    if (!current()) return;
    if (edited()) { review(); await saves.flush(); return; }
    if (!selection.picked().length) return same ? adoption.openPlan() : onward();
    await toMaterials();
    if (current() && edited()) { review(); journeyOf().previewed = false; await saves.save(); }
  }
  async function choosePack(id: string) {
    if (!await reopen()) return;
    journeyOf().pick = { scene_id: id }; page.error = ""; adoption.clearPlanned(); choices.personal = null; choices.left.clear(); replies.clear();
    await saves.save();
    if (asking()) { page.at = "talk"; return; }
    if (selection.picked().length) await toMaterials(); else await adoption.openPlan();
  }
  /** The chosen folder gives nothing to read, or may not be read. The scene goes on without it. */
  async function withoutFolder() {
    for (const source of selection.picked()) if (source.error || source.metadata && !source.metadata.files.length) source.selected = false;
    page.folder = null;
    if (selection.picked().length) return toMaterials();
    await saves.save();
    await adoption.openPlan();
  }
  return { tell, again, reopen, toMaterials, afterReading, read, onward, answer, settle, begin, choosePack, withoutFolder };
}

function createFlowActions(
  host: FlowHost,
  adoption: ReturnType<typeof createAdoption>,
  journeyOf: () => Journey,
  watch: (ms: number) => void,
  afterReading: () => Promise<void>,
) {
  const { selection, page, choices, saves, requests } = host;
  function skipAction() {
    if (adoption.underway()) return { label: say("workbench.arrange.skip-wait"), run: adoption.leave, duringSetup: true };
    const short = say("workbench.arrange.skip");
    if (selection.existing()) return { label: say("workbench.arrange.skip-project"), short, run: () => location.assign(inProject(journeyOf().project_id) + "/") };
    if (host.firstRun || !selection.journey || adoption.adopting().state === "unconfirmed") return { label: say("workbench.arrange.skip-first"), short, run: async () => {
      await Promise.resolve(saves.flush()).catch(() => {});
      location.assign(inProject(PERSONAL_SPACE_PROJECT_ID) + "/");
    } };
    if (adoption.adopting().state !== "idle") return { label: say("workbench.arrange.adopt.enter"), run: adoption.land };
    return { label: say("workbench.arrange.skip-new"), short: say("workbench.arrange.new-empty"), run: createBlank };
  }
  async function createBlank() {
    await saves.flush();
    const made = await api<Journey>(requests.endpoint("adopt"), { blank: true, title: choices.title?.trim() || page.title || say("workbench.context-onboarding.new-project") });
    if (made.phase !== "complete") throw new Error(made.error ?? say("workbench.context-onboarding.saving-didn-t-finish-try-again"));
    location.assign(inProject(made.project_id) + "/");
  }
  async function back() {
    const from = page.at; page.error = ""; page.folder = null;
    const journey = journeyOf(), selecting = journey.phase === "selecting";
    if (from === "model" && selection.picked().length && selecting) { page.at = "materials"; return; }
    page.at = "ask";
    if (!selecting) return;
    journey.previewed = false;
    if (from === "materials") { for (const kind of page.unticked) selection.source(kind)!.selected = true; page.unticked.clear(); }
    delete journey.pick;
    await saves.save();
  }
  const connectMail = () => connectMailAccount(host, journeyOf(), watch);
  const skipMail = async () => { selection.source("mail")!.selected = false; delete journeyOf().oauth_status; await saves.save(); };
  const chooseFolder = async () => { const { code_folder } = await api<{ code_folder: string | null }>(requests.endpoint("folder"), {}); if (code_folder) { journeyOf().code_folder = code_folder; choices.take = null; } };
  const decideSecret = async (key: string, decision: "strip" | "exclude") => {
    selection.journey = { ...await api<Journey>(requests.endpoint("secret"), { key, decision }), project_title: journeyOf().project_title };
    if (journeyOf().phase === "reading") { page.at = "talk"; watch(400); } else await afterReading();
  };
  return { skipAction, back, connectMail, skipMail, chooseFolder, decideSecret };
}

/**
 * The round's own course. The Host owns the round and its phase, the Assistant its conversation, and the scene service what is adopted;
 * this only takes the person from one step to the next and shows what each of them says.
 */
export function createFlow(host: FlowHost) {
  const { selection, page, choices, render, sources, saves, requests } = host;
  const state: FlowState = { packs: [], space: null, talk: null, sending: false, timer: 0, turn: 0, pending: null, before: null, missed: "" };
  const replies: TalkHost["replies"] = new Map();
  const journeyOf = () => selection.journey!;
  const awaited = () => state.before !== null && (lastRound(state.talk)?.run_id ?? "") === state.before;
  const works = () => (selection.existing() ? inProject(journeyOf().project_id) : "") + "/api/assistant/works/" + encodeURIComponent(journeyOf().arrangement!.work_id!);
  const running = () => { const round = lastRound(state.talk); return Boolean(round && !isTerminalAgentPhase(round.phase) && !questionOf(state.talk)); };
  const proposal = () => journeyOf().arrangement?.proposal ?? null;
  const proposalAt = () => { const at = proposal()?.source; return !at ? "" : [at.kind === "draft" ? at.draft_id + "@" + at.revision : sceneIdOf(at), journeyOf().arrangement?.replaced?.change_id].join("#"); };
  const planAt = () => journeyOf().pick ? "pack:" + journeyOf().pick!.scene_id : proposalAt();
  const pack = () => state.packs.find(one => sceneIdOf(one.source) === journeyOf().pick?.scene_id);
  const planAhead = () => Boolean(journeyOf().pick);
  const packAsks = (): Asking | undefined => {
    const picked = pack(), questions = picked ? packQuestions(picked, wordsOfPack) : [];
    return questions.length ? { prompt: "", questions, blankOnSkip: picked?.ask?.first_task_on_skip === "blank" } : undefined;
  };
  const asking = (): Asking | undefined => { const { pick } = journeyOf(), question = questionOf(state.talk); return pick ? (pick.answer === undefined ? packAsks() : undefined) : question && { prompt: question.prompt, questions: question.questions! }; };
  const saidWish = () => state.talk?.rounds.some(round => round.text === journeyOf().wish?.trim()) ?? false;
  const unsettled = () => { const journey = journeyOf(); return awaited() || journey.phase === "reading" || journey.phase === "adopting" || journey.oauth_status === "pending" || running() || journey.phase === "arranging" && journey.drafts?.status === "pending"; };

  const adoption = createAdoption({ ...host, packs: () => state.packs, space: () => state.space, journeyOf, pack, proposal, planAt, planAhead });
  const watch = (ms: number) => { clearTimeout(state.timer); if (!document.hidden) state.timer = window.setTimeout(() => void look(), ms); };
  const conv = createFlowConversation(host, state, replies, adoption, { journeyOf, pack, proposal, planAt, planAhead, works, running, saidWish, asking, watch });

  async function look() {
    const id = selection.journey?.id, mine = ++state.turn;
    if (!id) return;
    try {
      const latest = await requests.readJourney(id), view = latest.arrangement?.work_id ? await api<Talk>((latest.existing ? inProject(latest.project_id) : "") + "/api/assistant/works/" + encodeURIComponent(latest.arrangement.work_id)) : null;
      if (mine !== state.turn || selection.journey?.id !== id) return;
      const { phase, wish, sources: chosen, pick, oauth_status } = selection.journey;
      selection.journey = { ...latest, wish: wish ?? latest.wish, ...(phase === "selecting" && latest.phase === "selecting" ? { sources: chosen, pick } : {}) };
      state.talk = view;
      if (state.missed && page.error === state.missed) page.error = "";
      state.missed = "";
      if (oauth_status === "pending" && latest.oauth_status !== "pending") await handleMailSignedIn(host, latest);
      await conv.settle(phase);
    } catch (error) { if (mine !== state.turn) return; page.error = state.missed = keepFailure(error); }
    render();
    if (selection.journey && unsettled()) watch(1200);
    if (selection.journey?.drafts?.batches.length && await host.installWords(selection.journey)) render();
  }
  const modelChanged = async () => {
    const latest = await requests.readConfig().catch(() => null);
    if (latest) { selection.config = latest; applyMailDefaults(selection, sources); render(); }
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { clearTimeout(state.timer); return; }
    if (selection.journey && unsettled()) watch(0);
    if (page.at === "model") void modelChanged();
  });
  window.addEventListener("pageshow", event => { if (event.persisted) void modelChanged(); });

  const readPacks = async () => { state.packs = (await api<BlueprintLibraryResult>((selection.existing() ? inProject(journeyOf().project_id) : "") + "/api/blueprints/library")).packs; };
  const setups = createSetups({ page, render, packs: () => state.packs, readPacks, words: wordsOfPack });
  async function start() {
    const old = selection.journey?.id;
    if (old) await host.store.clearJourneyUploads(old);
    selection.uploads.clear(); state.talk = null; state.before = null; state.pending = null;
    const made = await api<Journey>(contextPath, { id: crypto.randomUUID(), project_id: requests.project || undefined });
    selection.journey = made.existing ? await requests.readJourney(made.id) : made;
    journeyOf().sources = sources.kinds.map(kind => ({ kind, selected: false, days: 30 }));
    const url = new URL(location.href);
    url.searchParams.set("journey", made.id); url.searchParams.delete("oauth");
    history.replaceState(null, "", url); page.error = ""; page.at = "ask";
  }
  async function resume(oauth: string | null) {
    const journey = journeyOf();
    if (oauth === "failed" || oauth === "cancelled" || journey.oauth_status === "failed") page.error = journey.error || say("workbench.context-onboarding.mail-not-connected-yet", { provider: sources.mailAccountTitle(selection.source("mail")) });
    if (oauth === "connected") { const mail = selection.source("mail"); if (mail) mail.selected = true; await saves.save(); }
    if (adoption.takeUnderway()) { page.at = "plan"; void adoption.adopt().catch(error => { page.error = keepFailure(error); }).finally(() => render()); return; }
    if (journey.phase === "selecting" && pack() && !page.error) { if (asking()) { page.at = "talk"; return; } if (!selection.picked().length) return adoption.openPlan(); }
    if (journey.phase === "selecting" && journey.previewed && !journey.pick && journey.arrangement?.work_id && proposal() && !selection.picked().length && !page.error) {
      state.talk = await api<Talk>(works()); if (saidWish()) return adoption.openPlan();
    }
    if (journey.phase === "selecting") { page.at = journey.previewed && selection.picked().length && !page.error ? "materials" : "ask"; return; }
    if (journey.adoption) { adoption.restoreExistingAdoption(journey.phase); return; }
    if (journey.arrangement?.work_id) state.talk = await api<Talk>(works());
    page.at = "talk";
    if (journey.phase === "arranging" && journey.pick) return adoption.openPlan();
    if (journey.phase === "arranging" && !state.talk) { page.at = selection.config.ai_available ? "ask" : "model"; return; }
    await conv.settle(journey.phase);
  }
  async function load() {
    const { params } = requests;
    page.tidy = params.has("tidy"); page.title = (params.get("name") ?? "").trim();
    try {
      selection.config = await requests.readConfig();
      await host.directories.refreshGrants();
      const id = params.get("journey");
      if (id) selection.journey = await requests.readJourney(id); else await start();
      const journey = journeyOf();
      await readPacks();
      if (journey.phase === "complete") { adoption.landIfComplete(); return; }
      if (journey.requires_reselection) await start();
      if (journeyOf().phase === "selecting") {
        journeyOf().sources = sources.kinds.map(kind => journeyOf().sources.find(source => source.kind === kind) ?? { kind, selected: false, days: 30 });
        await host.store.restoreUploadFiles();
        for (const source of selection.picked()) if (!directory(source) && source.metadata?.files.length && !sources.ready(source)) {
          invalidateSource(source); delete source.metadata; source.selected = false;
          page.error = say("workbench.context-onboarding.last-time-s-materials-can-t-be-reused");
        }
        applyMailDefaults(selection, sources);
      }
      await host.sessions.refresh();
      if (journeyOf().existing) void api<Space>(requests.endpoint("space") + "?project=" + encodeURIComponent(journeyOf().project_id)).then(now => { state.space = now; render(); }, error => { page.error = keepFailure(error); render(); });
      await resume(params.get("oauth"));
    } catch (error) { page.loadError = error; }
    render();
    if (selection.journey && unsettled()) watch(400);
  }
  const actions = createFlowActions(host, adoption, journeyOf, watch, conv.afterReading);
  return {
    load, start, begin: conv.begin, onward: conv.onward, choosePack: conv.choosePack, toMaterials: conv.toMaterials, withoutFolder: conv.withoutFolder,
    reopen: conv.reopen, answer: conv.answer, tell: conv.tell, openPlan: adoption.openPlan, showPlan: adoption.showPlan, adopt: adoption.adopt,
    undoTidy: adoption.undoTidy, land: adoption.land, modelChanged, ...actions,
    again: conv.again,
    readAgain: conv.read,
    decide: async () => { page.decide = true; await conv.settle(journeyOf().phase); },
    where: async () => {
      choices.personal = !adoption.personal();
      await adoption.showPlan();
      const journey = journeyOf();
      if (journey.pick && journey.phase === "selecting") {
        journey.pick.personal = choices.personal;
        await saves.save();
      }
    },
    waiting: () => state.sending || awaited() || running(),
    setups, asking, usesFolder: adoption.usesFolder, planAhead, personal: adoption.personal, packAsks: () => Boolean(packAsks()),
    packs: () => state.packs.filter(one => !one.in_use), space: () => state.space, talk: () => state.talk, preview: adoption.preview,
    adopting: adoption.adopting, replies, firstTask: adoption.firstTask, title: adoption.title, words: wordsOfPack,
  };
}
export type Flow = ReturnType<typeof createFlow>;
